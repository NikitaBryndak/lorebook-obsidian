"use strict";

const { Component, ItemView, MarkdownRenderer, Menu, Modal, Notice, debounce, setIcon } = require("obsidian");
const { azurHideSecretsFor, azurMayChange, azurRewriteLinks, azurSplitMd } = require("./privacy-model");
const { azurCalendar, azurLoreDateText, LORE_DATE_FORMAT, loreDateValue, loreRangeEnd, loreRangeStart } = require("./calendar");
const { BLOCK_RE, CFG } = require("./config");
const { COVER_IMAGE_RE, coverName } = require("./cover");
const { readFrontmatter } = require("./frontmatter");
const { azurScope } = require("./world-scope");
const { PLOT_LABELS, PLOT_STATES, plotInYears, plotKind, plotLink, plotName, plotText, plotYears } = require("./plot-model");
const { PLOT_CONNECTIONS, NODE_TYPES, RELATION_TONES, buildPlotGraph, layoutPlotGraph, plotConnectionOptions, plotNodeKind, projectPlotScene } = require("./plot-graph");
const { PlotCanvas } = require("./plot-canvas");
const { tidyLayout } = require("./graph-layout");
const { makePlotStore } = require("./plot-store");
const { filePicker, openPlotEditor, plotButton, statusLabel, TEXT_FIELDS } = require("./plot-editor");
const { azurDateFilterValue, azurFoldViewHeader } = require("./view-controls");

const VIEW_TYPE = "azur-plot-planner";
const MODES = [["graph", "Graph"], ["notes", "Notes"], ["chronology", "Chronology"]];
const V2_MODES = { graph: "Board", notes: "Acts", chronology: "On the timeline" };
const canEdit = (node) => !!node?.item && azurMayChange(node.fm);
const plural = (n, noun, many = `${noun}s`) => `${n} ${n === 1 ? noun : many}`;
const calendarDate = (date) => azurCalendar.formatDate(CFG.calendar, CFG.months, date, { weekday: false });

function icon(parent, name) {
  const element = parent.createSpan({ cls: "azur-pg-icon", attr: { "aria-hidden": "true" } });
  setIcon(element, name);
  return element;
}

function atButton(menu, button) {
  const rect = button.getBoundingClientRect();
  menu.showAtPosition({ x: rect.left, y: rect.bottom });
}

function makePlotView(plugin, store) {
  return class PlotView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.plugin = plugin;
      this.store = store;
      this.mode = "graph";
      this.scopePath = "";
      this.query = "";
      this.hidden = new Set();
      this.pins = new Map();
      this.labels = true;
      this.sequence = true;
      this.references = false;
      this.years = {};
      this.refreshSoon = debounce(() => this.refresh(), 170, true);
    }

    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Chronicle Planner"; }
    getIcon() { return "route"; }

    getState() {
      return { scope: this.scopePath, plan: this.project?.plan.id, planPath: this.project?.plan.path, selectionPath: this.selected?.path,
        selected: this.selected?.item?.id, mode: this.mode, years: this.years, pins: Array.from(this.pins, ([id, positions]) => [id, Array.from(positions)]) };
    }

    async setState(state, result) {
      await super.setState(state, result);
      this.scopePath = state?.scope || "";
      this.planKey = state?.plan;
      this.planPath = state?.planPath;
      this.selectionPath = state?.selectionPath;
      this.selectionId = state?.selected;
      this.mode = MODES.some(([mode]) => mode === state?.mode) ? state.mode : "graph";
      const years = state?.years || {};
      this.years = { from: loreDateValue(years.from), to: loreDateValue(years.to), undated: years.undated };
      for (const [id, positions] of Array.isArray(state?.pins) ? state.pins : []) {
        if (Array.isArray(positions)) this.pins.set(id, new Map(positions.filter(([, p]) => Number.isFinite(p?.x) && Number.isFinite(p?.y))));
      }
      this.refresh();
    }

    async onOpen() {
      this.contentEl.addClass("azur-pg-content");
      this.surface = this.contentEl.createEl("main", { cls: "azur-pg" });
      this.registerEvent(this.app.metadataCache.on("changed", (file, data) => { store.changed(file, data); this.refreshSoon(); }));
      this.registerEvent(this.app.metadataCache.on("resolved", () => this.refreshSoon()));
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
        store.forget(oldPath);
        const moved = (path) => path === oldPath || path?.startsWith(`${oldPath}/`) ? file.path + path.slice(oldPath.length) : path;
        this.scopePath = moved(this.scopePath);
        this.planPath = moved(this.planPath);
        this.selectionPath = moved(this.selectionPath);
        for (const positions of this.pins.values()) for (const [path, point] of [...positions]) {
          const next = moved(path);
          if (next !== path) { positions.delete(path); positions.set(next, point); }
        }
        this.refreshSoon();
      }));
      this.registerEvent(this.app.vault.on("delete", (file) => { store.forget(file.path); this.refreshSoon(); }));
      this.refresh();
    }

    async onClose() {
      this.refreshSoon.cancel?.();
      this.preview?.unload();
      this.canvas?.destroy();
      this.surface?.remove();
      this.surface = null;
    }

    saveState() { this.app.workspace.requestSaveLayout?.(); }
    scope() { return azurScope(plugin.settings, this.scopePath); }
    referenceScope() { return store.referenceScope(this.scopePath); }
    plans() { return Array.from(this.index.plans.values()).sort((a, b) => a.plan.title.localeCompare(b.plan.title)); }
    makeGraph(project) {
      const scope = this.referenceScope();
      return buildPlotGraph(project, (target, source) => store.resolve(target, source, scope), this.index);
    }

    refresh() {
      if (!this.surface) return;
      this.index = store.snapshot(this.scopePath);
      this.project = this.index.plans.get(this.index.byId.get(this.planKey)?.path || this.planPath) || this.plans()[0];
      this.graph = this.project ? this.makeGraph(this.project) : null;
      if (this.project) {
        this.planKey = this.project.plan.id;
        this.planPath = this.project.plan.path;
        const path = this.index.byId.get(this.selectionId)?.path || this.selectionPath;
        this.setSelected(this.graph.nodes.get(path) || this.graph.nodes.get(this.planPath));
      } else this.setSelected(null);
      if (this.linkSource && !this.graph?.nodes.has(this.linkSource)) this.linkSource = "";
      this.draw();
    }

    setSelected(node) {
      this.selected = node;
      this.selectionPath = node?.path;
      this.selectionId = node?.item?.id;
      this.item = node?.item;
    }

    showFor(file) {
      if (file?.extension !== "md") return;
      this.scopePath = file.path;
      this.pendingSource = null;
      this.refresh();
      if (!this.scope()(file.path)) return;
      const owned = this.index.byPath.get(file.path);
      const project = owned ? this.index.plans.get(owned.planPath) : this.graph?.nodes.has(file.path) ? this.project
        : this.plans().find((plan) => plan !== this.project && this.makeGraph(plan).nodes.has(file.path));
      if (project) this.choosePlan(project, file.path);
      else if (!plotKind(store.fmOf(file))) { this.pendingSource = file; this.draw(); }
      this.saveState();
    }

    choosePlan(project, path = project.plan.path) {
      if (this.planPath !== project.plan.path) { this.years = {}; this.yearOpen = false; }
      this.planKey = project.plan.id;
      this.planPath = project.plan.path;
      this.selectionId = undefined;
      this.selectionPath = path;
      this.query = "";
      this.focused = false;
      this.references = false;
      this.linkSource = "";
      this.hidden.clear();
      this.resetCamera = true;
      this.refresh();
      this.saveState();
    }

    selectNode(node, connect = true) {
      if (connect && this.linkSource) {
        if (node.path !== this.linkSource) this.connectTo(node);
        return;
      }
      const changed = this.selectionPath !== node.path;
      this.setSelected(this.graph.nodes.get(node.path) || node);
      if (changed && this.canvas) this.drawScene(false, false);
      else this.highlight();
      this.renderInspector();
      if (!this.detailsClosed && this.surface.clientWidth < 720) this.details.scrollIntoView({ block: "nearest" });
      this.saveState();
    }

    openFile(file) {
      if (!file || !this.referenceScope()(file.path)) return;
      this.app.workspace.getLeaf("tab").openFile(file).catch((error) => new Notice(error.message));
    }

    add(kind, seed = {}, options = {}) { openPlotEditor(this, kind, { seed, ...options }); }

    newThread(node) {
      const arc = node?.item?.kind === "arc" ? node.item : node?.item?.arc;
      const seed = arc ? { plot_arc: plotLink(arc.path) } : {};
      if (node?.kind === "thread") seed.plot_connections = [plotLink(node.path)];
      this.add("thread", seed);
    }

    newPoint(node = this.selected) {
      const kind = node?.kind;
      const link = node && plotLink(node.path);
      const fields = node?.period ? { plot_connections: [link] } : kind === "thread" ? { plot_threads: [link] } : kind === "point" ? { plot_depends_on: [link] }
        : kind === "character" ? { plot_characters: [link] } : kind === "event" ? { plot_event: link }
          : kind === "lore" ? { plot_lore: [link] } : kind === "draft" ? { plot_draft: [link] }
            : ["arc", "possibility", "manuscript"].includes(kind) ? { plot_connections: [link] } : {};
      if (node?.path === this.pendingSource?.path && kind !== "character") fields.title = node.title;
      this.add("point", fields, { after: kind === "point" && this.project.positions.has(node.item) ? node.path : undefined });
    }

    captureSource() {
      if (!this.pendingSource || !this.project) return;
      const file = this.pendingSource, fm = store.fmOf(file);
      this.newPoint({ file, path: file.path, kind: plotNodeKind(fm), title: plotName(file, fm) });
    }

    newMenu(button) {
      const menu = new Menu();
      const node = this.selected;
      const anchored = node?.item && ["arc", "thread", "point"].includes(node.kind);
      const threadAction = node?.kind === "thread" ? "New linked thread" : node?.item?.kind === "arc" ? "Thread in this arc" : "Thread";
      const options = [
        [node?.item?.kind === "point" ? "Point after this one" : "Chronicle point", "milestone", () => this.newPoint(node)],
        ["Arc", "git-fork", () => this.add("arc")],
        [threadAction, "git-branch", () => this.newThread(node)],
        ["Possibility", "split", () => this.add("possibility", anchored ? { plot_anchor: plotLink(node.path) } : {})],
        ["Chronicle plan", "route", () => this.add("plan")],
      ];
      for (const [name, glyph, action] of options) menu.addItem((item) => item.setTitle(name).setIcon(glyph).onClick(action));
      atButton(menu, button);
    }

    nodeMenu(node, event) {
      const menu = new Menu();
      menu.addItem((item) => item.setTitle("Open note").setIcon("file-text").onClick(() => this.openFile(node.file)));
      if (node.period) menu.addItem((item) => item.setTitle("Open linked period").setIcon("route").onClick(() => this.choosePlan(this.index.plans.get(node.planPath), node.path)));
      menu.addItem((item) => item.setTitle("New linked plot point").setIcon("milestone").onClick(() => this.newPoint(node)));
      if (node.kind === "thread") menu.addItem((item) => item.setTitle("New linked thread").setIcon("git-branch").onClick(() => this.newThread(node)));
      if (canEdit(node)) {
        menu.addItem((item) => item.setTitle("Connect to a note").setIcon("link-2").onClick(() => this.startLink(node)));
        menu.addItem((item) => item.setTitle("Edit plot note").setIcon("pencil").onClick(() => this.edit(node)));
        menu.addItem((item) => item.setTitle("Delete").setIcon("trash-2").onClick(() => this.confirmDelete(node.item)));
      }
      menu.showAtMouseEvent(event);
    }

    async edit(node) {
      try {
        const original = await this.app.vault.read(node.file), fm = readFrontmatter(original);
        if (plotKind(fm) !== node.kind || !azurMayChange(fm)) throw new Error("This plot note is no longer available to edit.");
        const item = { ...node.item, fm, title: plotName(node.file, fm), status: fm.plot_status };
        this.add(node.kind, {}, { item, original, body: azurSplitMd(original).body.replace(BLOCK_RE, "") });
      } catch (error) { new Notice(error.message); }
    }

    async afterSave(file, kind, place, editing, after) {
      this.refresh();
      const item = this.index.byPath.get(file.path);
      const project = item && this.index.plans.get(item.planPath);
      if (!project) return;
      if (place) {
        const previous = project.order.find((point) => point.path === after);
        try { await store.move(project, item, previous ? "later" : "place", previous); }
        catch (error) { new Notice(`The point was saved as unplaced. ${error.message}`); }
      }
      this.pendingSource = null;
      if (project.plan.path !== this.planPath) this.choosePlan(project, item.path);
      else {
        this.selectionPath = item.path;
        this.selectionId = item.id;
        this.hidden.delete(item.kind);
        if (!editing) this.query = "";
        this.refresh();
      }
      this.saveState();
      new Notice(editing ? "Changes saved" : `${NODE_TYPES[kind].label} created`);
    }

    async changeItem(item, update) {
      try { await store.edit(item, update); }
      catch (error) { new Notice(error.message); }
      this.refresh();
    }

    async movePoint(item, direction, neighbor) {
      try { await store.move(this.project, item, direction, neighbor); }
      catch (error) { new Notice(error.message); }
      this.refresh();
    }

    safeText(text, node) {
      const scope = this.referenceScope();
      return azurRewriteLinks(azurHideSecretsFor(text, node.fm), (target) => {
        const link = store.resolve(target, node.path, scope);
        return !link?.hidden && (!plotKind(link?.fm) || this.index.byPath.has(link.file.path));
      }, () => "").text;
    }

    portrait(node) {
      if (node.kind !== "character" && node.kind !== "lore") return "";
      const name = coverName(node.fm?.cover_image);
      if (!COVER_IMAGE_RE.test(name)) return "";
      const file = this.app.metadataCache.getFirstLinkpathDest(name, node.path);
      return file && azurScope(plugin.settings, node.path)(file.path) ? this.app.vault.getResourcePath(file) : "";
    }

    startLink(node = this.selected) {
      if (!canEdit(node)) return;
      this.setSelected(node);
      this.linkSource = node.path;
      this.focused = false;
      if (this.mode !== "graph") this.setMode("graph");
      else { this.renderConnectBar(); this.drawScene(); this.renderInspector(); }
      this.connectBar.querySelector("button")?.focus({ preventScroll: true });
    }

    cancelLink() { this.linkSource = ""; this.renderConnectBar(); this.highlight(); }

    findTarget() {
      const source = this.graph.nodes.get(this.linkSource), scope = this.referenceScope();
      if (!source) return;
      const files = this.app.vault.getMarkdownFiles().filter((file) => file.path !== source.path && scope(file.path) &&
        (!plotKind(store.fmOf(file)) || this.index.byPath.has(file.path)));
      if (!files.length) { new Notice("There are no other notes in this scope yet."); return; }
      filePicker(this.app, files, (file) => {
        const fm = store.fmOf(file);
        this.connectTo(this.graph.nodes.get(file.path) || { path: file.path, file, fm, title: plotName(file, fm), kind: plotNodeKind(fm),
          planPath: this.index.byPath.get(file.path)?.planPath });
      }, (file) => plotName(file, store.fmOf(file)), "a note or character");
    }

    connectTo(target) {
      const view = this, source = this.graph.nodes.get(this.linkSource);
      if (!source || target.path === source.path) return;
      const direct = plotConnectionOptions(source, target).map(([key, spec]) => ({ key, spec, writer: source, dest: target, label: spec.label }));
      const reverse = canEdit(target) ? plotConnectionOptions(target, source).filter(([key]) => ["plot_arc", "plot_threads", "plot_anchor"].includes(key))
        .map(([key, spec]) => ({ key, spec, writer: target, dest: source, label: spec.edge })) : [];
      const options = [...reverse, ...direct];
      if (!options.length) return;
      class Connect extends Modal {
        onOpen() {
          this.modalEl.addClass("azur-plot-modal");
          this.setTitle("Connect notes");
          this.contentEl.createEl("p", { text: `${source.title} → ${target.title}` });
          const field = this.contentEl.createEl("label", { cls: "azur-plot-field" });
          field.createSpan({ text: "Relationship" });
          const choice = field.createEl("select");
          options.forEach((option, i) => choice.createEl("option", { value: String(i), text: option.label }));
          const hint = this.contentEl.createEl("p", { cls: "azur-plot-muted" });
          const feedback = this.contentEl.createEl("p", { cls: "azur-plot-feedback", attr: { role: "status" } });
          const render = () => {
            const { key, spec, writer } = options[Number(choice.value)];
            hint.empty();
            hint.appendText(spec.single && writer.fm[key] ? "Replaces the existing link in " : "Saves a link in ");
            hint.createEl("code", { text: key });
            hint.appendText(` on ${writer.title}.`);
          };
          choice.addEventListener("change", render);
          render();
          const actions = this.contentEl.createDiv({ cls: "azur-plot-actions azur-plot-delete-actions" });
          plotButton(actions, "Cancel", () => this.close());
          const save = plotButton(actions, "Save connection", async () => {
            const { key, writer, dest } = options[Number(choice.value)];
            save.disabled = true;
            try {
              await store.connection(writer.item, key, dest.file, view.scopePath);
              view.linkSource = "";
              view.hidden.delete(target.kind);
              view.refresh();
              new Notice("Note connection saved");
              this.close();
            } catch (error) { feedback.setText(error.message); save.disabled = false; }
          }, "mod-cta");
          choice.focus();
        }

        onClose() { this.contentEl.empty(); }
      }
      new Connect(this.app).open();
    }

    renderConnectBar() {
      const bar = this.connectBar;
      if (!bar) return;
      bar.empty();
      const source = this.graph?.nodes.get(this.linkSource);
      bar.hidden = !source;
      if (!source) return;
      icon(bar, "link-2");
      bar.createSpan({ text: `Connecting from ${source.title}. Choose a node or find another note.` });
      plotButton(bar, "Find a note", () => this.findTarget(), "mod-cta");
      plotButton(bar, "Cancel", () => this.cancelLink());
    }

    setMode(mode) {
      this.mode = mode;
      if (mode !== "graph") this.linkSource = "";
      this.draw();
      this.surface.querySelector(`[data-plot-mode="${mode}"]`)?.focus({ preventScroll: true });
      this.saveState();
    }

    draw() {
      if (plugin.worldYear != null && this.selected && !this.inYears(this.selected)) {
        this.setSelected(this.graph.nodes.get(this.planPath));
        this.linkSource = "";
      }
      const active = this.surface.ownerDocument.activeElement;
      const searchFocused = this.search === active;
      const focusPath = this.surface.contains(active) && active?.dataset?.plotPath;
      const caret = this.search?.selectionStart;
      const camera = !this.resetCamera && this.canvas && this.canvasPlan === this.planPath ? { auto: this.canvas.autoFit, value: this.canvas.camera } : this.savedCamera;
      this.savedCamera = this.resetCamera ? null : camera;
      this.resetCamera = false;
      this.canvas?.destroy();
      this.canvas = null;
      this.preview?.unload();
      this.surface.empty();
      this.connectBar = null;
      this.search = null;
      const v2 = this.surface.ownerDocument.documentElement.classList.contains("lorebook-v2");
      const header = this.surface.createEl("header", { cls: "azur-pg-header azur-view-bar" });
      const brand = header.createDiv({ cls: "azur-pg-brand" });
      icon(brand, "route");
      brand.createEl("h2", { cls: "azur-view-title", text: "Chronicle Planner" });
      if (!this.project) { this.welcome(); return; }

      const select = header.createEl("select", { cls: "azur-pg-project", attr: { "aria-label": "Chronicle plan or period" } });
      const plans = this.plans().map((project) => ({ ...plotYears(project), plan: project.plan })).sort((a, b) => (a.first ?? Infinity) - (b.first ?? Infinity));
      for (const { plan, first, last } of plans) {
        const duplicate = plans.some((other) => other.plan.path !== plan.path && other.plan.title === plan.title);
        const years = first == null ? "" : ` · ${first === last ? first : `${first}–${last}`}`;
        select.createEl("option", { value: plan.path, text: duplicate ? `${plan.title}${years} · ${plan.path.replace(/\.md$/, "")}` : plan.title + years });
      }
      select.value = this.planPath;
      select.addEventListener("change", () => this.choosePlan(this.index.plans.get(select.value)));
      const tools = v2 ? null : this.surface.createEl("nav", { cls: "azur-pg-toolbar", attr: { "aria-label": "Chronicle tools" } });
      const modeHost = v2 ? header : tools;
      const modes = modeHost.createEl("div", { cls: "azur-pg-modes", attr: { role: "group", "aria-label": "Planner view" } });
      for (const [mode, label] of MODES) {
        const button = plotButton(modes, v2 ? V2_MODES[mode] : label, () => this.setMode(mode));
        button.dataset.plotMode = mode;
        button.setAttribute("aria-pressed", String(this.mode === mode));
      }
      const actions = header.createDiv({ cls: "azur-pg-header-actions" });
      if (plugin.azurOpenTimeline) plotButton(actions, "Timeline", () => plugin.azurOpenTimeline(this.planPath, this.years));
      const add = plotButton(actions, v2 ? "Add a card" : "New note", () => this.newMenu(add), "mod-cta");
      if (this.pendingSource) plotButton(actions, "Plot around this note", () => this.captureSource());

      const toolBar = tools || this.surface.createEl("nav", { cls: "azur-pg-toolbar", attr: { "aria-label": "Chronicle tools" } });
      const search = toolBar.createEl("label", { cls: "azur-pg-search" });
      icon(search, "search");
      this.search = search.createEl("input", { type: "search", placeholder: "Find a note…", attr: { "aria-label": "Find a note" } });
      this.search.value = this.query;
      this.search.addEventListener("input", () => { this.query = this.search.value; this.mode === "graph" ? this.highlight() : this.drawList(); });
      this.search.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !this.query.trim()) return;
        const node = [...this.graph.nodes.values()].find((entry) => !this.hidden.has(entry.kind) && this.inYears(entry) && this.matches(entry));
        if (!node) return;
        this.selectNode(node);
        this.canvas?.centre(this.layout.get(node.path));
      });
      const viewTools = toolBar.createDiv({ cls: "azur-pg-tools" });
      this.renderYears(viewTools);
      if (this.mode === "graph") {
        this.focusButton = plotButton(viewTools, "Focus", () => {
          if (this.linkSource) this.cancelLink();
          this.focused = !this.focused;
          this.focusButton.setAttribute("aria-pressed", String(!!this.focused));
          this.drawScene(true);
        });
        this.focusButton.setAttribute("aria-pressed", String(!!this.focused));
        const references = plotButton(viewTools, "References", () => {
          this.references = !this.references;
          references.setAttribute("aria-pressed", String(this.references));
          this.drawScene(true);
        });
        references.setAttribute("aria-pressed", String(this.references));
        references.title = "Show every linked character, lore, event and draft reference";
        this.filterButton = plotButton(viewTools, this.hidden.size ? `Filters (${this.hidden.size})` : "Filters", () => this.filters());
      }
      this.detailsButton = plotButton(viewTools, "Details", () => {
        this.detailsClosed = !this.detailsClosed;
        this.body.classList.toggle("hide-inspector", this.detailsClosed);
        this.detailsButton.setAttribute("aria-pressed", String(!this.detailsClosed));
      });
      this.detailsButton.setAttribute("aria-pressed", String(!this.detailsClosed));
      this.connectBar = this.surface.createDiv({ cls: "azur-pg-connectbar" });
      this.renderConnectBar();

      this.body = this.surface.createDiv({ cls: `azur-pg-body${this.detailsClosed ? " hide-inspector" : ""}` });
      this.main = this.body.createEl("section", { cls: "azur-pg-main", attr: { "aria-label": this.mode === "graph" ? "Plot graph" : "Plot notes" } });
      this.details = this.body.createEl("aside", { cls: "azur-pg-inspector", attr: { "aria-label": "Selected note" } });
      azurFoldViewHeader(this, plugin, this.surface, header, { panels: [toolBar, this.connectBar, this.details] });
      if (this.mode === "graph") {
        this.renderStage();
        this.canvasPlan = this.planPath;
        if (this.savedCamera?.auto === false) { this.canvas.autoFit = false; this.canvas.camera = this.savedCamera.value; }
        this.drawScene();
      } else this.drawList();
      this.renderInspector();
      if (searchFocused) { this.search.focus({ preventScroll: true }); if (caret != null) this.search.setSelectionRange(caret, caret); }
      else if (focusPath) this.canvas?.nodeEls.get(focusPath)?.focus({ preventScroll: true });
    }

    welcome() {
      const empty = this.surface.createDiv({ cls: "azur-pg-welcome azur-ui-empty" });
      icon(empty, "route");
      empty.createEl("h2", { text: "Start with a period or a story" });
      empty.createEl("p", { text: "Create a plan and connect the events, people, and possibilities that shape it." });
      plotButton(empty, "Create a plan", () => this.add("plan"), "mod-cta");
    }

    inYears(node) {
      const years = plugin.worldYear == null ? this.years : { to: plugin.worldYear, undated: this.years.undated };
      if (node.kind === "point") return plotInYears(node.date, years);
      if (node.kind === "possibility" && node.anchor?.kind === "point") return plotInYears(node.anchor.date, years);
      return true;
    }

    onLorebookYearChange() { if (this.surface) this.draw(); }

    renderYears(tools) {
      if (plugin.worldYear != null) {
        tools.createSpan({ text: "Through " + plugin.worldYear });
        return;
      }
      const button = plotButton(tools, "Dates", () => { this.yearOpen = !this.yearOpen; sync(); });
      const row = this.surface.createDiv({ cls: "azur-pg-years", attr: { role: "group", "aria-label": "Chronicle date range" } });
      const inputs = {};
      for (const [key, label] of [["from", "From"], ["to", "To"]]) {
        inputs[key] = row.createEl("label", { text: label }).createEl("input", { type: "text", attr: { title: LORE_DATE_FORMAT, placeholder: "Any" } });
        inputs[key].addEventListener("change", () => {
          const value = azurDateFilterValue(inputs[key].value);
          if (value === undefined) {
            inputs[key].value = this.years[key] ?? "";
            new Notice(`Use a valid date in ${LORE_DATE_FORMAT} format.`);
            return;
          }
          this.years[key] = value;
          if (loreRangeStart(this.years.from) > loreRangeEnd(this.years.to)) this.years[key === "from" ? "to" : "from"] = value;
          apply();
        });
      }
      const label = row.createEl("label");
      const checkbox = label.createEl("input", { type: "checkbox" });
      label.createSpan({ text: "Include undated" });
      checkbox.addEventListener("change", () => { this.years.undated = checkbox.checked; apply(); });
      plotButton(row, "Clear", () => { this.years = {}; apply(); });
      const sync = () => {
        const { from, to, undated } = this.years;
        inputs.from.value = from ?? "";
        inputs.to.value = to ?? "";
        checkbox.checked = undated !== false;
        button.setText(from == null && to == null ? "Dates" : `${from ?? "…"} to ${to ?? "…"}`);
        button.setAttribute("aria-expanded", String(!!this.yearOpen));
        row.hidden = !this.yearOpen;
      };
      const apply = () => {
        sync();
        if (this.selected && !this.inYears(this.selected)) this.setSelected(this.graph.nodes.get(this.planPath));
        this.mode === "graph" ? this.drawScene(true) : this.drawList();
        this.renderInspector();
        this.saveState();
      };
      sync();
    }

    renderStage() {
      const stage = this.main.createDiv({ cls: "azur-pg-stage", attr: { tabindex: "0", "aria-label": "Plot graph canvas",
        "aria-description": "Use the arrow keys to pan and plus or minus to zoom." } });
      this.canvas = new PlotCanvas(stage, {
        select: (node) => this.selectNode(node), open: (node) => this.openFile(node.file), menu: (node, event) => this.nodeMenu(node, event),
        portrait: (node) => this.portrait(node), pin: (node) => { this.positions().set(node.path, { x: node.x, y: node.y }); this.saveState(); },
      });
      const controls = stage.createDiv({ cls: "azur-pg-controls azur-pg-overlay azur-view-control-panel" });
      plotButton(controls, "−", () => this.canvas.zoom(1 / 1.25)).setAttribute("aria-label", "Zoom out");
      plotButton(controls, "+", () => this.canvas.zoom(1.25)).setAttribute("aria-label", "Zoom in");
      plotButton(controls, "Fit", () => this.canvas.fit());
      plotButton(controls, "Tidy layout", () => this.tidyScene()).title = "Rearrange visible notes to reduce crossed lines and crowding";
      this.legend = stage.createDiv({ cls: "azur-pg-legend azur-pg-overlay azur-view-control-panel", attr: { "aria-label": "Graph legend" } });
      this.relationKey = stage.createDiv({ cls: "azur-pg-relation-key azur-pg-overlay azur-view-control-panel", attr: { "aria-label": "Relationship line types" } });
      this.stageState = stage.createDiv({ cls: "azur-pg-stage-state azur-pg-overlay" });
    }

    positions() {
      const key = this.planKey || this.planPath;
      if (!this.pins.has(key)) this.pins.set(key, new Map());
      return this.pins.get(key);
    }

    tidyScene() {
      const nodes = this.canvas.nodes;
      if (!nodes?.size) return;
      const edges = this.canvas.edgeEls.map(({ pair }) => pair);
      tidyLayout({ nodes }, { nodes: nodes.keys(), edges }, (node) => ({
        frame: node.size / 2 + 2, halfWidth: node.width / 2 + 4, top: node.size / 2 + 4, bottom: node.height - node.size / 2 + 4,
      }));
      const positions = this.positions();
      for (const [id, { x, y }] of nodes) positions.set(id, { x, y });
      this.canvas.place();
      this.canvas.fit();
      this.saveState();
    }

    drawScene(fit = false, automatic = true) {
      if (!this.canvas) return;
      const signature = JSON.stringify([this.planPath, [...this.graph.nodes.values()].map((node) => [node.id, node.name]),
        this.graph.edges.map((pair) => [pair.id, ...pair.links.map((link) => link.key)])]);
      if (signature !== this.layoutSignature) {
        this.layout = layoutPlotGraph(this.graph, this.positions());
        this.layoutSignature = signature;
      }
      const scene = projectPlotScene(this.graph, { hidden: this.hidden, selected: this.selectionPath, focused: this.focused,
        references: this.references, sequence: this.sequence, include: (node) => this.inYears(node) });
      const nodes = new Map([...scene.nodes].map(([path, node]) => {
        const prior = this.layout.get(path);
        Object.assign(prior, node);
        return [path, prior];
      }));
      this.canvas.draw(nodes, scene.edges, automatic);
      if (fit) this.canvas.fit();
      else this.canvas.apply();
      this.highlight();
      this.renderLegend();
      this.renderRelationKey(scene.edges);
      this.stageState.empty();
      this.stageState.hidden = nodes.size > 1;
      if (nodes.size === 1 && !this.focused && this.graph.nodes.size === 1) {
        this.stageState.createEl("strong", { text: "Make the first connection" });
        this.stageState.createEl("p", { text: "Add a plot point or connect this plan to a note you already have." });
        const actions = this.stageState.createDiv({ cls: "azur-plot-actions" });
        plotButton(actions, "New plot point", () => this.newPoint(), "mod-cta");
        if (canEdit(this.selected)) plotButton(actions, "Connect a note", () => this.startLink());
      } else if (!nodes.size) {
        this.stageState.createEl("p", { text: "No notes match these filters." });
        plotButton(this.stageState, "Show all notes", () => { this.hidden.clear(); this.focused = false; this.years = {}; this.draw(); this.saveState(); });
      } else this.stageState.hidden = true;
    }

    matches(node) { return node.title.toLocaleLowerCase().includes(this.query.trim().toLocaleLowerCase()); }

    highlight() {
      this.canvas?.options({ selected: this.selectionPath, query: this.query, labels: this.labels, linking: !!this.linkSource });
    }

    renderLegend() {
      this.legend.empty();
      const counts = new Map();
      for (const node of this.graph.nodes.values()) counts.set(node.kind, (counts.get(node.kind) || 0) + 1);
      for (const [kind, category] of Object.entries(NODE_TYPES)) {
        if (!counts.has(kind)) continue;
        const button = plotButton(this.legend, category.label, () => this.toggleType(kind), "azur-pg-legend-type");
        button.style.setProperty("--pg-node-color", category.color);
        button.dataset.plotLegend = kind;
        button.setAttribute("aria-pressed", String(!this.hidden.has(kind)));
        button.title = `${counts.get(kind)} · click to show or hide`;
      }
    }

    renderRelationKey(edges) {
      this.relationKey.empty();
      const visible = new Set(edges.map((pair) => pair.primary.tone));
      this.relationKey.hidden = !visible.size;
      for (const [tone, label] of Object.entries(RELATION_TONES)) if (visible.has(tone)) {
        const row = this.relationKey.createSpan({ cls: `azur-pg-edge-${tone}` });
        row.createSpan({ cls: `azur-pg-key-line azur-pg-key-line-${tone}`, attr: { "aria-hidden": "true" } });
        row.createSpan({ text: label });
      }
    }

    toggleType(kind) {
      if (!this.hidden.delete(kind)) this.hidden.add(kind);
      this.filterButton?.setText(this.hidden.size ? `Filters (${this.hidden.size})` : "Filters");
      this.drawScene();
      this.legend.querySelector(`[data-plot-legend="${kind}"]`)?.focus({ preventScroll: true });
    }

    filters() {
      const menu = new Menu();
      menu.addItem((item) => item.setTitle("Show all note types").setIcon("layers").onClick(() => { this.hidden.clear(); this.filterButton.setText("Filters"); this.drawScene(true); }));
      menu.addItem((item) => item.setTitle("Relationship labels").setChecked(this.labels).onClick(() => { this.labels = !this.labels; this.highlight(); }));
      menu.addItem((item) => item.setTitle("Story order connections").setChecked(this.sequence).onClick(() => { this.sequence = !this.sequence; this.drawScene(); }));
      atButton(menu, this.filterButton);
    }

    drawList() {
      this.main.empty();
      const v2 = this.main.ownerDocument.documentElement.classList.contains("lorebook-v2");
      this.main.toggleClass("azur-pg-acts", v2 && this.mode === "notes");
      const items = [...this.project.order, ...this.project.unplaced];
      if (this.mode === "chronology") {
        this.listSection("World chronology", items.filter((item) => item.date).sort((a, b) => a.date.ordinal - b.date.ordinal), (item) => calendarDate(item.date));
        this.listSection("Undated", items.filter((item) => !item.date));
      } else if (v2) {
        this.listSection("Linked notes", [...this.graph.nodes.values()].filter((node) => !node.item), null, true);
        this.listSection("Arcs and threads", [...this.project.arcs, ...this.project.threads], null, true);
        this.listSection("Story order", this.project.order, (item) => `Position ${this.project.positions.get(item) + 1}`, true);
        this.listSection("Possibilities and unplaced points", [...this.project.possibilities, ...this.project.unplaced], null, true);
      } else {
        this.listSection("Story order", this.project.order, (item) => String(this.project.positions.get(item) + 1));
        this.listSection("Unplaced plot points", this.project.unplaced);
        this.listSection("Arcs, threads and possibilities", [...this.project.arcs, ...this.project.threads, ...this.project.possibilities]);
        this.listSection("Linked notes", [...this.graph.nodes.values()].filter((node) => !node.item));
      }
      this.showChecks(this.main);
      if (v2) this.boardLegend();
    }

    // Lorebook v2 draws the lists as the columns of a board; its key says what the card edges mean.
    boardLegend() {
      const key = this.main.createDiv({ cls: "azur-pg-board-key", attr: { "aria-label": "Card key" } });
      for (const [cls, text] of [["is-fact", "Fact from your notes"], ["is-possibility", "Possibility"], ["is-yours", "Yours to write"]]) {
        const item = key.createSpan({ cls: "azur-pg-board-key-item" });
        item.createSpan({ cls: "azur-pg-board-swatch " + cls, attr: { "aria-hidden": "true" } });
        item.createSpan({ text });
      }
    }

    listSection(label, items, position, showEmpty = false) {
      const matches = items.map((item) => this.graph.nodes.get(item.path)).filter((node) => this.inYears(node) && this.matches(node));
      if (!matches.length && !showEmpty && label !== "Story order" && label !== "World chronology") return;
      const section = this.main.createEl("section", { cls: "azur-pg-list" });
      section.createEl("h2", { text: label });
      if (!matches.length) { section.createEl("p", { cls: "azur-plot-muted", text: showEmpty ? "No matching cards." : "No matching plot points." }); return; }
      const v2 = section.ownerDocument.documentElement.classList.contains("lorebook-v2");
      for (const node of matches) {
        const row = this.noteButton(section, node, "azur-pg-list-row");
        const status = position ? position(node.item) : node.status ? statusLabel(node.status) : NODE_TYPES[node.kind].label;
        if (v2) {
          const fromNotes = !node.item && !node.period && (node.kind === "character" || node.kind === "event" || node.kind === "lore");
          const type = fromNotes ? "fact" : node.kind === "possibility" ? "possibility" : "draft";
          row.dataset.plotCard = type;
          row.createSpan({ cls: "azur-pg-card-badge", text: { fact: "Fact", possibility: "Possibility", draft: "Draft" }[type] });
          row.createSpan({ cls: "azur-pg-card-status", text: status });
          this.renderCardFaces(row, node);
        } else row.createSpan({ cls: "azur-plot-muted", text: status });
      }
    }

    renderCardFaces(card, node) {
      const related = (this.graph.adj.get(node.path) || []).map(({ to }) => this.graph.nodes.get(to))
        .filter((other) => other.kind === "character" || other.kind === "lore");
      const faces = [node, ...related].map((other) => ({ src: this.portrait(other), name: other.title })).filter(({ src }) => src);
      if (!faces.length) return;
      const gallery = card.createSpan({ cls: "azur-pg-card-faces" });
      for (const { src, name } of faces.slice(0, 6)) {
        const image = gallery.createEl("img", { cls: "azur-pg-face", attr: { src, alt: name, title: name, loading: "lazy" } });
        image.addEventListener("error", () => { image.remove(); if (!gallery.childElementCount) gallery.remove(); }, { once: true });
      }
    }

    noteButton(parent, node, cls) {
      const button = plotButton(parent, "", () => this.selectNode(node), cls);
      button.dataset.plotPath = node.path;
      button.dataset.plotKind = node.kind;
      if (!node.item) button.dataset.plotSource = "note";
      button.setAttribute("aria-pressed", String(node.path === this.selectionPath));
      icon(button, NODE_TYPES[node.kind].icon);
      if (cls !== "azur-pg-list-row" && parent.ownerDocument.documentElement.classList.contains("lorebook-v2")) {
        const face = this.portrait(node);
        if (face) {
          button.addClass("has-face");
          const img = button.createEl("img", { cls: "azur-pg-face", attr: { src: face, alt: "" } });
          img.addEventListener("error", () => { img.remove(); button.removeClass("has-face"); }, { once: true });
        }
      }
      button.createSpan({ text: node.title });
      button.addEventListener("dblclick", () => { if (!this.linkSource) this.openFile(node.file); });
      return button;
    }

    showChecks(parent) {
      const issues = this.index.issues.filter(({ item }) => item.planPath === this.planPath && azurMayChange(item.fm));
      if (!issues.length) return;
      const checks = parent.createEl("details", { cls: "azur-pg-checks" });
      checks.createEl("summary", { text: plural(issues.length, "item to review", "items to review") });
      for (const { item, key, reason } of issues) {
        const row = checks.createDiv();
        this.noteButton(row, this.graph.nodes.get(item.path), "azur-pg-repair-link");
        row.createSpan({ cls: "azur-plot-muted", text: `${key.replace(/^plot_/, "").replaceAll("_", " ")} · ${reason}` });
      }
    }

    renderInspector() {
      this.preview?.unload();
      this.preview = null;
      this.details.empty();
      const node = this.selected;
      if (!node) return;
      for (const button of (this.mode === "graph" ? [] : this.main.querySelectorAll("[data-plot-path]"))) {
        button.setAttribute("aria-pressed", String(button.dataset.plotPath === node.path));
      }
      const item = node.item;
      const head = this.details.createDiv({ cls: "azur-pg-inspector-head" });
      if (this.canvas) plotButton(head, "Back to graph", () => {
        this.canvas.stage.focus({ preventScroll: true });
        this.canvas.stage.scrollIntoView({ block: "start" });
      }, "azur-pg-back");
      const type = head.createDiv({ cls: "azur-pg-type" });
      type.style.setProperty("--pg-node-color", NODE_TYPES[node.kind].color);
      icon(type, NODE_TYPES[node.kind].icon);
      type.createSpan({ text: NODE_TYPES[node.kind].label });
      if (node.date) type.createSpan({ cls: "azur-plot-muted", text: calendarDate(node.date) });
      head.createEl("h2", { text: node.title });
      const actions = head.createDiv({ cls: "azur-plot-actions" });
      plotButton(actions, "Open note", () => this.openFile(node.file));
      if (node.kind === "thread") plotButton(actions, "New linked thread", () => this.newThread(node));
      if (node.period) plotButton(actions, `Go to ${node.period}`, () => this.choosePlan(this.index.plans.get(node.planPath), node.path));
      if (canEdit(node)) plotButton(actions, "Connect", () => this.startLink(node), "mod-cta");
      else if (!item && !node.period) plotButton(actions, "New linked point", () => this.newPoint(node));
      if (item && canEdit(node)) {
        const more = plotButton(actions, "More", () => {
          const menu = new Menu();
          menu.addItem((entry) => entry.setTitle("Edit plot note").setIcon("pencil").onClick(() => this.edit(node)));
          menu.addItem((entry) => entry.setTitle("Delete").setIcon("trash-2").onClick(() => this.confirmDelete(item)));
          atButton(menu, more);
        });
        more.setAttribute("aria-label", "More note actions");
      }
      if (item?.status) this.noteStatus(item);
      const body = this.details.createDiv({ cls: "azur-pg-inspector-body" });
      this.connections(body, node);
      if (item) for (const [key, label] of TEXT_FIELDS[item.kind] || []) {
        const text = this.safeText(plotText(item.fm[key]), node).trim();
        if (!text) continue;
        const fact = body.createEl("section", { cls: "azur-pg-field" });
        fact.createEl("h3", { text: label });
        fact.createEl("p", { text });
      }
      const desc = body.createEl("section", { cls: "azur-pg-preview" });
      const preview = this.preview = new Component();
      preview.load();
      this.app.vault.cachedRead(node.file).then((text) => {
        if (this.preview !== preview) return;
        const prose = this.safeText(azurSplitMd(text).body.replace(BLOCK_RE, ""), node).trim();
        if (!prose) { desc.remove(); return; }
        desc.createEl("h3", { text: item ? "Description" : "Note preview" });
        return MarkdownRenderer.render(this.app, prose, desc.createDiv({ cls: "azur-pg-prose" }), node.path, preview);
      }).catch(() => desc.remove());
      if (item?.kind === "plan" && this.mode === "graph") this.showChecks(body);
    }

    noteStatus(item) {
      const row = this.details.createDiv({ cls: "azur-pg-status" });
      const label = row.createEl("label");
      label.createSpan({ text: "Status" });
      const adopted = this.project.adopted.get(item);
      if (!azurMayChange(item.fm) || adopted) label.createSpan({ text: statusLabel(adopted ? "adopted" : item.status) });
      else {
        const input = label.createEl("select");
        for (const status of PLOT_STATES[item.kind]) input.createEl("option", { value: status, text: statusLabel(status) });
        input.value = item.status;
        input.addEventListener("change", () => this.changeItem(item, { plot_status: input.value }));
      }
      if (item.kind === "point") {
        const position = this.project.positions.get(item);
        const sequence = row.createDiv({ cls: "azur-plot-actions" });
        sequence.createSpan({ cls: "azur-plot-muted", text: position == null ? "Unplaced" : `Story position ${position + 1}` });
        if (azurMayChange(this.project.plan.fm)) {
          if (position == null) plotButton(sequence, "Place at end", () => this.movePoint(item, "place"));
          else {
            const order = this.project.order;
            plotButton(sequence, "←", () => this.movePoint(item, "earlier", order[position - 1])).disabled = position === 0;
            sequence.lastElementChild.setAttribute("aria-label", "Move earlier in story order");
            plotButton(sequence, "→", () => this.movePoint(item, "later", order[position + 1])).disabled = position === order.length - 1;
            sequence.lastElementChild.setAttribute("aria-label", "Move later in story order");
            plotButton(sequence, "Unplace", () => this.movePoint(item, "unplace"));
          }
        }
        if (azurMayChange(item.fm) && item.status === "realized" && !item.fm.plot_event && plugin.azurEntryForm) {
          plotButton(row, "Record a historical event", () => plugin.azurEntryForm.open({ name: item.title, type: "History", category: "Historical Event", historySource: item.path,
            values: item.date ? { start: azurLoreDateText(item.date) } : {}, onCreated: (file) => this.changeItem(item, { plot_event: plotLink(file.path) }) }));
        }
      }
      if (item.kind === "possibility" && item.status === "open" && !adopted && azurMayChange(item.fm)) plotButton(row, "Adopt as plot point", () => this.adopt(item));
      if (["arc", "thread", "point"].includes(item.kind)) plotButton(row, "Add possibility", () => this.add("possibility", { plot_anchor: plotLink(item.path) }));
    }

    connections(parent, node) {
      const section = parent.createEl("section", { cls: "azur-pg-connections" });
      const pairs = this.graph.adj.get(node.path) || [];
      section.createEl("h3", { text: pairs.length ? `Connections · ${pairs.length}` : "Connections" });
      if (!pairs.length) { section.createEl("p", { cls: "azur-plot-muted", text: "This note has no connections yet." }); return; }
      for (const { edge: pair, to } of pairs) {
        const other = this.graph.nodes.get(to);
        const row = section.createDiv({ cls: "azur-pg-connection" });
        this.noteButton(row, other, "azur-pg-connection-name");
        for (const relation of pair.links) {
          const rel = row.createDiv({ cls: `azur-pg-connection-kind azur-pg-relation-${relation.tone}` });
          const spec = PLOT_CONNECTIONS[relation.key];
          const label = relation.owner === node.path && spec ? spec.label : relation.label;
          rel.createSpan({ text: `${relation.arrow ? relation.from === node.path ? "→ " : "← " : ""}${label}` });
          const owner = this.graph.nodes.get(relation.owner);
          if (spec && !spec.required && canEdit(owner)) {
            const destination = this.graph.nodes.get(relation.destination);
            const remove = plotButton(rel, "×", async () => {
              remove.disabled = true;
              try { await store.connection(owner.item, relation.key, destination.file, this.scopePath, true); }
              catch (error) { new Notice(error.message); }
              this.refresh();
            });
            remove.setAttribute("aria-label", `Remove ${spec.label} link to ${destination.title}`);
          }
        }
      }
    }

    async adopt(option) {
      const threads = option.anchor.kind === "thread" ? [option.anchor] : option.anchor.threads || [];
      try {
        const raw = await this.app.vault.cachedRead(option.file);
        this.add("point", { title: option.title, plot_status: "planned", plot_threads: threads.map((thread) => plotLink(thread.path)),
          plot_change: this.safeText(plotText(option.fm.plot_consequence), option) }, { option, place: false, body: this.safeText(azurSplitMd(raw).body, option) });
      } catch (error) { new Notice(error.message); }
    }

    confirmDelete(item) {
      let preview;
      try { preview = store.previewTrash(item); }
      catch (error) { new Notice(error.message); this.refresh(); return; }
      const view = this, kind = PLOT_LABELS[item.kind], related = preview.targets.length - 1;
      class Confirm extends Modal {
        onOpen() {
          this.modalEl.addClass("azur-plot-modal");
          this.setTitle(`Delete ${kind}?`);
          const scope = item.kind === "plan" ? plural(related, "other plot note") : plural(related, "attached possibility", "attached possibilities");
          this.contentEl.createEl("p", { text: `Move “${preview.item.title}”${related ? ` and ${scope}` : ""} to the vault trash?` });
          this.contentEl.createEl("p", { text: "Linked lore, historical events, and drafts stay in your vault." });
          const actions = this.contentEl.createDiv({ cls: "azur-plot-actions azur-plot-delete-actions" });
          const cancel = plotButton(actions, "Cancel", () => this.close());
          const remove = plotButton(actions, "Move to trash", async () => {
            remove.disabled = cancel.disabled = true;
            try { await store.trash(preview); new Notice("Plot note moved to trash"); }
            catch (error) { new Notice(error.message); }
            this.close();
            view.refresh();
            view.saveState();
          }, "mod-warning");
          cancel.focus();
        }
        onClose() { this.contentEl.empty(); }
      }
      new Confirm(this.app).open();
    }
  };
}

function azurPlotPlanner(plugin) {
  if (!ItemView) return;
  const { workspace } = plugin.app;
  const store = makePlotStore(plugin);
  const View = makePlotView(plugin, store);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  async function open(file, create) {
    const leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] || workspace.getLeaf("tab");
    if (leaf.view.getViewType() !== VIEW_TYPE) await leaf.setViewState({ type: VIEW_TYPE, state: { scope: file?.path || "" }, active: true });
    await leaf.loadIfDeferred?.();
    await workspace.revealLeaf(leaf);
    if (file) leaf.view.showFor(file);
    if (create === "plan" || create === "point" && !leaf.view.project) leaf.view.add("plan");
    else if (create === "point" && leaf.view.pendingSource) leaf.view.captureSource();
    else if (create === "point") leaf.view.newPoint();
  }
  const start = (file, create) => open(file, create).catch((error) => new Notice(`Chronicle Planner couldn’t open. ${error.message}`));
  plugin.azurOpenPlot = (path) => start(path ? plugin.app.vault.getAbstractFileByPath(path) : null);
  plugin.register(() => { delete plugin.azurOpenPlot; });
  plugin.addCommand({ id: "open-plot-planner", name: "Open Chronicle Planner", callback: () => start(workspace.getActiveFile()) });
  plugin.addCommand({ id: "new-plot-plan", name: "New Chronicle plan", callback: () => start(workspace.getActiveFile(), "plan") });
  plugin.addCommand({ id: "new-plot-point", name: "New Chronicle point", callback: () => start(workspace.getActiveFile(), "point") });
  plugin.registerEvent(workspace.on("file-menu", (menu, file) => {
    if (file?.extension !== "md" || !azurScope(plugin.settings, file.path)(file.path)) return;
    menu.addItem((item) => item.setTitle(plotKind(store.fmOf(file)) ? "Open in Chronicle Planner" : "Show note in Chronicle Planner").setIcon("route").onClick(() => start(file)));
  }));
}

module.exports = { azurPlotPlanner };

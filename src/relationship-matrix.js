"use strict";

const { loreRangeEnd, loreRangeStart } = require("./calendar");
const { factionRosters } = require("./diplomacy-roster");
const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { VIEW_TYPE: LOCAL_GRAPH } = require("./local-graph");
const { azurAudienceList, azurFmVisible, azurMayChange, azurPathVisible, azurPrivNorm } = require("./privacy-model");
const { rebuildRecord, diplomacyRecordOptions } = require("./record");
const { emptyPeriod, loadRelationships, relationshipChanges } = require("./relationship-editor");
const { CHARACTER_RELATIONSHIPS, characterCategory, relationshipId } = require("./relationship-history");
const { azurIsEntryFm, azurScope } = require("./world-scope");
const { azurFoldViewHeader } = require("./view-controls");
const { buildWorldGraph, filterGraph, flat, presence, targetOf, tieSentence } = require("./world-graph-model");

const VIEW_TYPE = "azur-relationship-matrix";
const LIMIT = 30;
const KINDS = {
  heart: { name: "Heart", glyph: "H", keys: ["spouses", "partners", "lovers", "romantic"], add: "partners" },
  kin: { name: "Kin", glyph: "K", keys: ["parents", "children", "siblings", "family"], add: "family" },
  teach: { name: "Teachers", glyph: "T", keys: ["mentors", "subordinates"], add: "mentors" },
  friend: { name: "Friends", glyph: "F", keys: ["friends"], add: "friends" },
  rival: { name: "Rivals", glyph: "R", keys: ["rivals"], add: "rivals" },
  enemy: { name: "Enemies", glyph: "E", keys: ["enemies", "deep_hatred"], add: "enemies" },
  member: { name: "Membership", glyph: "M", keys: [] },
  other: { name: "Other", glyph: "O", keys: [] },
};
const ADD_KEYS = new Set(Object.values(KINDS).map((kind) => kind.add).filter(Boolean));
const KEY_TONE = new Map(Object.entries(KINDS).flatMap(([tone, { keys }]) => keys.map((key) => [key, tone])));
const TONE_ORDER = Object.keys(KINDS);
const pairId = (a, b) => JSON.stringify([a, b].sort());
const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const groupType = (node) => /^house$/i.test(node.category) ? 0 : 1;

const spanStart = (span) => span.startOrdinal ?? span.s * 10000;
const spanEnd = (span) => span.endOrdinal ?? (span.e ?? Infinity) * 10000 + 9999;

function commonMembership(a, b, year) {
  const from = loreRangeStart(year), to = loreRangeEnd(year);
  let since = Infinity;
  for (const x of a) for (const y of b) {
    const start = Math.max(spanStart(x), spanStart(y));
    if (Math.max(start, from) <= Math.min(spanEnd(x), spanEnd(y), to)) since = Math.min(since, start);
  }
  return since;
}

// Count only visible pairs in the grid. Limit the pair scan before intersecting rosters.
function buildRelationshipMatrix(graph, { group = "", year = null, limit = LIMIT } = {}) {
  const candidates = Array.from(graph.nodes.values()).filter((node) =>
    node.actor === "character" && !node.unresolved && presence(node, year, year) !== "before");
  const characters = new Map(candidates.map((node) => [node.id, node]));
  const links = new Map();
  const degree = new Map(candidates.map((node) => [node.id, 0]));
  for (const edge of filterGraph(graph, { year }).edges) {
    if (!characters.has(edge.a) || !characters.has(edge.b)) continue;
    const seen = new Set();
    const ties = edge.ties.filter((tie) => {
      if (!Object.hasOwn(CHARACTER_RELATIONSHIPS, tie.key)) return false;
      const id = relationshipId(tie);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (!ties.length) continue;
    links.set(pairId(edge.a, edge.b), ties);
    for (const path of [edge.a, edge.b]) degree.set(path, degree.get(path) + 1);
  }
  const byCharacter = new Map(candidates.map((node) => [node.id, new Map()]));
  const groups = [];
  const from = loreRangeStart(year), to = loreRangeEnd(year);
  for (const [id, roster] of factionRosters(graph)) {
    const node = graph.nodes.get(id);
    if (presence(node, year, year) === "before") continue;
    const members = new Map();
    for (const entry of roster.members) {
      if (!characters.has(entry.node.id)) continue;
      const spans = entry.spans.filter((span) => spanStart(span) <= to && spanEnd(span) >= from);
      if (spans.length) {
        members.set(entry.node.id, spans);
        byCharacter.get(entry.node.id).set(id, spans);
      }
    }
    if (members.size) groups.push({ ...node, members });
  }
  groups.sort((a, b) => groupType(a) - groupType(b) || byName(a, b));
  const chosen = groups.find((entry) => entry.id === group);
  const ordering = new Map(groups.map((entry, index) => [entry.id, index]));
  const firstGroup = (id) => Math.min(Infinity, ...Array.from(byCharacter.get(id).keys(), (path) => ordering.get(path)));
  const eligible = chosen ? candidates.filter(({ id }) => chosen.members.has(id)) : candidates;
  const rows = eligible.slice().sort((a, b) => degree.get(b.id) - degree.get(a.id) || byName(a, b)).slice(0, limit)
    .sort((a, b) => firstGroup(a.id) - firstGroup(b.id) || byName(a, b));
  const pairs = new Map(), counts = new Map(rows.map((node) => [node.id, 0]));
  for (const [index, a] of rows.entries()) for (const b of rows.slice(index + 1)) {
    const id = pairId(a.id, b.id);
    const ties = (links.get(id) || []).map((tie) => ({ ...tie, tone: KEY_TONE.get(tie.key) || "other" }));
    const memberships = byCharacter.get(a.id), other = byCharacter.get(b.id);
    for (const [path, spans] of memberships) {
      if (!other.has(path)) continue;
      const since = commonMembership(spans, other.get(path), year);
      if (since < Infinity) ties.push({ tone: "member", organization: graph.nodes.get(path), since: Number.isFinite(since) ? Math.floor(since / 10000) : null });
    }
    if (!ties.length) continue;
    ties.sort((a, b) => TONE_ORDER.indexOf(a.tone) - TONE_ORDER.indexOf(b.tone));
    pairs.set(id, ties);
    for (const path of [a.id, b.id]) counts.set(path, counts.get(path) + 1);
  }
  const top = rows.filter((node) => counts.get(node.id)).slice()
    .sort((a, b) => counts.get(b.id) - counts.get(a.id) || byName(a, b)).slice(0, 5);
  return { rows, pairs, groups, counts, top, eligibleCount: eligible.length, possible: rows.length * (rows.length - 1) / 2 };
}

function audienceKey(fm) {
  const audience = azurAudienceList(fm.visible_to);
  return audience === null ? "public" : JSON.stringify([azurPrivNorm(fm.author), [...new Set(audience)].sort()]);
}

// Use the same drafts and frontmatter changes as Edit relationships. Obsidian processes one
// file at a time, so guard both snapshots and roll back any partial write when still untouched.
async function writeMatrixRelationship(app, from, to, key, { remove = false, inScope = () => true } = {}) {
  if (!ADD_KEYS.has(key) || from === to || ![from, to].every((path) => inScope(path) && azurPathVisible(path))) {
    throw new Error("Choose two visible characters in the same world.");
  }
  const files = [from, to].map((path) => app.vault.getAbstractFileByPath(path));
  if (files.some((file) => file?.extension !== "md")) throw new Error("A character note is unavailable.");
  const states = await Promise.all(files.map(async (file) => {
    const before = await app.vault.read(file);
    return { file, before, fm: readFrontmatter(before) };
  }));
  if (states.some(({ fm }) => !azurIsEntryFm(fm) || !characterCategory(flat(fm.category)[0]) || !azurFmVisible(fm) || !azurMayChange(fm))) {
    throw new Error("Both character notes must be editable and visible.");
  }
  if (audienceKey(states[0].fm) !== audienceKey(states[1].fm)) {
    throw new Error("The character notes have different audiences. Use the relationship editor to review the link.");
  }
  // A mentor is recorded on the student's note. Reciprocal kinds use the same key on both notes.
  const changes = key === "mentors" ? states.slice(0, 1) : states;
  for (const [index, state] of changes.entries()) {
    const { file, fm } = state, other = files[1 - index];
    const wiki = `[[${other.path.replace(/\.md$/i, "")}]]`;
    const identify = (link) => app.metadataCache.getFirstLinkpathDest(targetOf(link), file.path)?.path || targetOf(link);
    if (identify(wiki) !== other.path) throw new Error(`Could not make an unambiguous link to ${other.basename}.`);
    const original = loadRelationships(fm, [key], identify).filter((card) => identify(card.link) === other.path);
    if (remove && (original.length !== 1 || original[0].dated.length || original[0].legacy.length !== 1 || original[0].legacy[0] !== wiki)) {
      throw new Error("The relationship has changed. Review it in the relationship editor.");
    }
    if (!remove && original.length) throw new Error("This relationship already exists. Review it in the relationship editor.");
    const next = remove ? [] : [{ key, link: wiki, periods: [emptyPeriod()] }];
    const value = relationshipChanges(fm, original, next, identify, (_, raw) => raw)[key];
    const lines = value?.length ? [key + ":", ...value.map((row) => "  - " + JSON.stringify(row))] : null;
    const updated = applyFrontmatter(state.before, { [key]: lines, updated: ["updated: " + new Date().toISOString()] });
    state.after = rebuildRecord(updated, file.basename, diplomacyRecordOptions(app, file.path));
  }
  const completed = [];
  try {
    for (const state of changes) {
      const { file, before, after } = state;
      await app.vault.process(file, (current) => {
        if (current !== before || !inScope(file.path) || !azurPathVisible(file.path)) {
          throw new Error(`The note changed while saving: ${file.basename}.`);
        }
        return after;
      });
      completed.push(state);
    }
  } catch (error) {
    const failures = [];
    for (const { file, before, after } of completed.reverse()) {
      try {
        await app.vault.process(file, (text) => {
          if (text !== after && text !== before) throw new Error("Concurrent edit");
          return before;
        });
      } catch (_) { failures.push(file.basename); }
    }
    if (failures.length) throw new Error(`${error.message} Review ${failures.join(", ")} for a partial update.`);
    throw error;
  }
}

function azurRelationshipMatrix(plugin) {
  const { ItemView, Notice } = require("obsidian");
  const { app } = plugin;
  class MatrixView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.group = "";
      this.scopePath = "";
      this.off = new Set();
      this.added = new Map();
      this.cells = [];
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Relationship matrix"; }
    getIcon() { return "layout-grid"; }
    getState() { return { ...super.getState?.(), group: this.group, path: this.scopePath }; }
    async setState(state, result) {
      this.scopePath = typeof state?.path === "string" ? state.path : "";
      this.group = typeof state?.group === "string" ? state.group : "";
      if (super.setState) await super.setState(state, result);
      this.refresh();
    }
    get scope() { return azurScope(plugin.settings, this.scopePath); }
    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-matrix");
      const bar = root.createEl("header", { cls: "azur-view-bar azur-matrix-bar" });
      bar.createEl("h2", { cls: "azur-view-title", text: "Relationship matrix" });
      const legend = bar.createDiv({ cls: "azur-matrix-kinds", attr: { role: "group", "aria-label": "Relationship types" } });
      for (const [tone, kind] of Object.entries(KINDS)) {
        const chip = legend.createEl("button", { cls: "azur-matrix-chip", attr: { type: "button", "data-tone": tone, "aria-pressed": String(!this.off.has(tone)) } });
        chip.createSpan({ cls: "azur-matrix-swatch", attr: { "aria-hidden": "true" } });
        chip.createSpan({ text: kind.name });
        chip.addEventListener("click", () => {
          if (this.off.has(tone)) this.off.delete(tone); else this.off.add(tone);
          chip.setAttribute("aria-pressed", String(!this.off.has(tone)));
          this.updateSelection();
        });
      }
      this.groupSelect = bar.createEl("select", { attr: { "aria-label": "Filter by house or faction" } });
      this.groupSelect.addEventListener("change", () => {
        this.group = this.groupSelect.value;
        this.refresh();
        app.workspace.requestSaveLayout?.();
      });
      const body = root.createDiv({ cls: "azur-matrix-body" });
      this.grid = body.createDiv({ cls: "azur-matrix-grid", attr: { tabindex: "0", "aria-label": "Scroll relationship matrix" } });
      this.panel = body.createEl("aside", { cls: "azur-matrix-panel", attr: { "aria-label": "Selected pair" } });
      azurFoldViewHeader(this, plugin, root, bar, { panels: [this.panel] });
      const queue = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.refresh(), 200); };
      this.registerEvent(app.metadataCache.on("changed", queue));
      this.registerEvent(app.vault.on("delete", queue));
      this.registerEvent(app.vault.on("rename", (file, oldPath) => { if (oldPath === this.scopePath) this.scopePath = file.path; queue(); }));
      this.refresh();
    }
    async onClose() { clearTimeout(this.timer); this.grid = null; }
    onLorebookYearChange() { this.refresh(); }
    refresh() {
      if (!this.grid) return;
      const inScope = this.scope;
      const records = app.vault.getMarkdownFiles().filter((file) => inScope(file.path)).flatMap((file) => {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        return azurIsEntryFm(fm) && azurFmVisible(fm) ? [{ path: file.path, name: file.basename, fm, category: flat(fm.category)[0] || "" }] : [];
      });
      this.graph = buildWorldGraph(records, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path);
      this.model = buildRelationshipMatrix(this.graph, { group: this.group, year: plugin.worldYear });
      const { groups, rows } = this.model;
      if (!groups.some((group) => group.id === this.group)) this.group = "";
      this.groupSelect.replaceChildren();
      this.groupSelect.createEl("option", { text: "All houses and factions", value: "" });
      for (const group of groups) this.groupSelect.createEl("option", { text: group.name, value: group.id });
      this.groupSelect.value = this.group;
      if (!this.selected?.every((path) => rows.some(({ id }) => id === path))) this.selected = null;
      this.renderGrid();
      this.updateSelection();
      this.renderPair();
    }
    portrait(parent, node) {
      const image = flat(node.fm.cover_image)[0];
      const cover = image && app.metadataCache.getFirstLinkpathDest(targetOf(image), node.id);
      if (cover) {
        parent.createEl("img", { cls: "azur-matrix-portrait", attr: { src: app.vault.getResourcePath(cover), alt: "", loading: "lazy" } });
      } else {
        parent.createSpan({ cls: "azur-matrix-portrait azur-matrix-initial", text: Array.from(node.name)[0], attr: { "aria-hidden": "true" } });
      }
    }
    renderGrid() {
      this.grid.replaceChildren();
      const { rows, pairs, possible, eligibleCount } = this.model;
      const status = this.grid.createDiv({ cls: "azur-matrix-status" });
      status.setText(`${pairs.size} of ${possible} pairs tied · ${rows.length}${eligibleCount > rows.length ? ` of ${eligibleCount}` : ""} characters`);
      this.cells = [];
      this.headers = [];
      if (!rows.length) {
        this.grid.createEl("p", { text: "No characters in scope." });
        return;
      }
      const table = this.grid.createEl("table", { cls: "azur-matrix-table", attr: { "aria-label": "Character relationship pairs, ordered by house and faction" } });
      const head = table.createEl("thead").createEl("tr");
      head.createEl("th", { cls: "azur-matrix-corner", text: "House, then faction", attr: { scope: "col" } });
      const header = (row, node, scope) => {
        const th = row.createEl("th", { cls: "azur-matrix-" + scope, attr: { scope } });
        const label = th.createDiv({ cls: "azur-matrix-header" });
        this.portrait(label, node);
        label.createSpan({ text: node.name });
        this.headers.push({ el: th, path: node.id });
      };
      rows.forEach((node) => header(head, node, "col"));
      const body = table.createEl("tbody");
      for (const [r, a] of rows.entries()) {
        const row = body.createEl("tr");
        header(row, a, "row");
        for (const [c, b] of rows.entries()) {
          const cell = row.createEl("td");
          if (r === c) {
            cell.addClass("azur-matrix-diagonal");
            cell.setAttribute("aria-label", "Same character");
            this.cells.push(null);
            continue;
          }
          const id = pairId(a.id, b.id);
          const ties = pairs.get(id) || [];
          const button = cell.createEl("button", { cls: "azur-matrix-cell", attr: { type: "button", tabindex: "-1", "aria-pressed": "false" } });
          const label = `${a.name} and ${b.name}: ${ties.length ? [...new Set(ties.map(({ tone }) => KINDS[tone].name))].join(", ") : "No tie recorded"}`;
          button.setAttribute("aria-label", label);
          button.title = label;
          const index = this.cells.length;
          this.cells.push({ button, id, from: a.id, to: b.id, ties });
          button.addEventListener("click", () => {
            this.selected = [a.id, b.id];
            this.focusIndex = index;
            this.updateSelection();
            this.renderPair();
          });
          button.addEventListener("keydown", (event) => this.moveCell(event, r, c));
        }
      }
      this.focusIndex = this.cells.findIndex((cell) => this.selected && cell?.from === this.selected[0] && cell.to === this.selected[1]);
      if (this.focusIndex < 0) this.focusIndex = this.cells.findIndex(Boolean);
    }
    moveCell(event, row, col) {
      const size = this.model.rows.length;
      const steps = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (!Object.hasOwn(steps, event.key)) return;
      event.preventDefault();
      const [y, x] = steps[event.key];
      do { row += y; col += x; } while (row === col && row >= 0 && row < size);
      if (row < 0 || col < 0 || row >= size || col >= size) return;
      this.focusIndex = row * size + col;
      this.updateSelection();
      this.cells[this.focusIndex]?.button.focus();
    }
    updateSelection() {
      const selected = this.selected ? pairId(...this.selected) : "";
      for (const { el, path } of this.headers || []) el.classList.toggle("is-selected", !!this.selected?.includes(path));
      for (const [i, cell] of this.cells.entries()) if (cell) {
        const { button, id, ties } = cell;
        const tie = ties.find(({ tone }) => !this.off.has(tone)) || ties[0];
        button.tabIndex = i === this.focusIndex ? 0 : -1;
        const glyph = tie ? KINDS[tie.tone].glyph : "";
        if (button.textContent !== glyph) button.textContent = glyph;
        if (tie) button.dataset.tone = tie.tone;
        else delete button.dataset.tone;
        button.classList.toggle("is-ghost", !!tie && this.off.has(tie.tone));
        button.setAttribute("aria-pressed", String(id === selected));
      }
    }
    openFile(path) {
      const file = app.vault.getAbstractFileByPath(path);
      if (file?.extension === "md" && this.scope(path)) app.workspace.getLeaf("tab").openFile(file).catch((error) => new Notice(error.message));
    }
    openGraph(path) {
      if (!this.canOpenGraph || !this.scope(path)) return;
      app.workspace.getLeaf("tab").setViewState({ type: LOCAL_GRAPH, active: true, state: { focus: path } })
        .catch((error) => new Notice(error.message));
    }
    button(parent, text, action, cls) {
      const button = parent.createEl("button", { text, cls, attr: { type: "button" } });
      button.addEventListener("click", action);
      return button;
    }
    get canOpenGraph() { return plugin.settings?.worldGraph !== false; }
    renderPair() {
      const panel = this.panel;
      panel.replaceChildren();
      if (!this.selected) {
        panel.createEl("p", { text: "Select a pair to view its relationships." });
      } else {
        const [a, b] = this.selected.map((id) => this.graph.nodes.get(id));
        const id = pairId(a.id, b.id);
        const ties = this.model.pairs.get(id) || [];
        const title = panel.createEl("h3", { cls: "azur-matrix-pair" });
        this.portrait(title, a);
        title.createSpan({ text: a.name + " · " + b.name });
        this.portrait(title, b);
        const actions = panel.createDiv({ cls: "azur-matrix-actions" });
        for (const node of [a, b]) this.button(actions, "Open " + node.name, () => this.openFile(node.id));
        if (this.canOpenGraph) this.button(actions, "Show local graph", () => this.openGraph(a.id));
        if (ties.length) for (const tie of ties) {
          const box = panel.createDiv({ cls: "azur-matrix-tie", attr: { "data-tone": tie.tone } });
          box.createEl("strong", { text: KINDS[tie.tone].name });
          box.createDiv({ text: tie.organization ? "Shared membership in " + tie.organization.name + (tie.since === null ? "" : " since " + tie.since) :
            tieSentence(tie, (path) => this.graph.nodes.get(path).name) });
        } else {
          const empty = panel.createDiv({ cls: "azur-matrix-tie azur-matrix-empty" });
          empty.createEl("p", { text: "No tie recorded for this pair." });
          const picker = empty.createEl("select", { attr: { "aria-label": "Add relationship type" } });
          for (const kind of Object.values(KINDS)) if (kind.add) {
            const label = kind.add === "mentors" ? `${a.name} is taught by ${b.name}` : CHARACTER_RELATIONSHIPS[kind.add];
            picker.createEl("option", { text: label, value: kind.add });
          }
          picker.value = "friends";
          const add = this.button(empty, "Add the tie", () => this.save(a.id, b.id, picker.value, false), "mod-cta");
          const editable = [a, b].every(({ fm }) => azurMayChange(fm));
          const sharedAudience = audienceKey(a.fm) === audienceKey(b.fm);
          add.disabled = this.saving || !editable || !sharedAudience;
          if (!editable || !sharedAudience) empty.createEl("p", {
            text: !editable ? "Both character notes must be editable to add a tie here." : "These notes have different audiences. Review the tie in the relationship editor.",
          });
        }
        const receipt = this.added.get(id);
        if (receipt) this.button(panel, "Remove the tie just added", () => this.save(...receipt, true)).disabled = this.saving;
      }
      if (this.model.top.length) {
        panel.createEl("h4", { text: "Most tied in this matrix" });
        const list = panel.createEl("ol", { cls: "azur-matrix-top" });
        const maximum = this.model.counts.get(this.model.top[0].id);
        for (const node of this.model.top) {
          const item = list.createEl("li");
          this.portrait(item, node);
          item.createSpan({ text: node.name });
          const count = this.model.counts.get(node.id);
          item.createSpan({ cls: "azur-matrix-count", attr: { "aria-hidden": "true" } }).style.setProperty("--azm-count", `${100 * count / maximum}%`);
          item.createEl("strong", { text: String(count) });
        }
      }
    }
    async save(from, to, key, remove) {
      if (this.saving) return;
      this.saving = true;
      this.renderPair();
      try {
        await writeMatrixRelationship(app, from, to, key, { remove, inScope: this.scope });
        const id = pairId(from, to);
        if (remove) this.added.delete(id); else this.added.set(id, [from, to, key]);
        new Notice(remove ? "Relationship removed." : "Relationship saved.");
      } catch (error) { new Notice(error.message); }
      finally {
        this.saving = false;
        if (this.grid) this.refresh();
      }
    }
  }

  plugin.registerView(VIEW_TYPE, (leaf) => new MatrixView(leaf));
  plugin.addCommand({ id: "open-relationship-matrix", name: "Open relationship matrix", callback: async () => {
    const ws = app.workspace;
    try {
      const existing = ws.getLeavesOfType(VIEW_TYPE)[0];
      const leaf = existing || ws.getLeaf("tab");
      if (!existing) await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { path: ws.getActiveFile()?.path || "" } });
      await ws.revealLeaf(leaf);
    } catch (error) { new Notice(`Could not open the relationship matrix: ${error.message}`); }
  } });
}

module.exports = { azurRelationshipMatrix, buildRelationshipMatrix, writeMatrixRelationship };

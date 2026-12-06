"use strict";

const { azurBoards } = require("./boards");
const { azurCalendar, azurLoreDate, azurLoreDateText, LORE_DATE_FORMAT, loreDateValue, loreRangeEnd, loreRangeStart } = require("./calendar");
const { CFG } = require("./config");
const { datedImagesForYear } = require("./dated-images");
const { layoutDiplomacyClusters, clusterRim, updateClusterContour, territoryColor, inkThread,
  DIPLOMACY_EXPANSION_SCALE, rescaleDiplomacyCamera } = require("./diplomacy-clusters");
const { allianceActor } = require("./alliances");
const { renderDiplomacyDossier } = require("./diplomacy-dossier");
const { TREATY } = require("./diplomacy-entry");
const { openFactionMembershipForm } = require("./faction-membership-form");
const { azurBroadcastFocus, azurFocusLink, azurLinkedFocus, azurMotionOn } = require("./focus-link");
const { panToPoint } = require("./shared-focus");
const { HOUSE_LEADERSHIP, houseLeadership, leadershipInRange } = require("./house-leadership");
const { openHouseLeadership } = require("./house-leadership-form");
const { moodColourOf } = require("./mood-board");
const { azurFmVisible, azurMayChange, azurPathVisible } = require("./privacy-model");
const { azurRelations } = require("./relations-wheel");
const { azurDateFilterValue, azurEntryAsOf, azurFilterToggle, azurFoldViewHeader, azurPinch, azurYearInputs } = require("./view-controls");
const { azurIsEntryFm, azurIsFactionCategory, azurScope } = require("./world-scope");
const { graphAdjacency, graphZoom, graphFit, graphDrag } = require("./graph-core");
const { tidyLayout } = require("./graph-layout");
const { normalizeGraphView, openSavedGraphViews } = require("./world-graph-saved");
const graphModel = require("./world-graph-model");
const {
  KIND_PRIORITY,
  ageText,
  bounds,
  buildWorldGraph,
  catColourVar,
  categoryCentres,
  diplomacyFilter,
  diplomacyWords,
  endedBy,
  filterGraph,
  flat,
  forceLayout,
  groupCardRelationships,
  hash,
  pathBoard,
  radiusOf,
  rosterInRange,
  seedPositions,
  shortestPath,
  sortedTies,
  targetOf,
  threadWords,
  tieSentence,
  yearSpan,
} = graphModel;

// ---------- World graph: the whole world as a network of portraits ----------
// A view of every entry that has a relation, drawn as face-cropped medallions joined by threads in the
// relation colours (the same as the relations wheel). Filter by category and kind, find a name, hover for a
// small dossier, drag a card where you want it, and ask for the shortest chain of relations between two
// entries. Display only: it reads the entries and never writes to a note. A board made from a chain is a
// new .canvas file. The second command colours Obsidian's own graph view by category.
const VIEW_TYPE = "azur-worldgraph";
const MIN_ZOOM = 0.15, CLUSTER_MIN_ZOOM = 0.05, MAX_ZOOM = 3;
const DIP_WORD_ZOOM = 0.55;   // below this zoom the words come off the threads

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const NS = "http://www.w3.org/2000/svg";
  const svg = (parent, tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  };
  const catOf = (fm) => { const c = flat(fm && fm.category)[0]; return c ? String(c) : ""; };
  const kindLabel = (k) => (azurRelations.helpers.radioKinds.find((x) => x.id === k) || { label: k }).label;
  const summaries = new Map();

  let portraitClipSeq = 0;
  function drawPortrait(parent, node, size, x = 0, y = 0, year = null, selections = null) {
    const frame = svg(parent, "svg", { x, y, width: size, height: size, viewBox: "0 0 " + size + " " + size, "aria-hidden": "true" });
    // A round clip the stylesheet can switch on (Lorebook v2, Atlas look): a clip-path on a nested <svg> would be
    // measured against the whole drawing, so the circle is part of the portrait itself.
    const clipId = "azur-wg-clip-" + (++portraitClipSeq);
    const addClip = () => {
      const clip = svg(svg(frame, "defs", {}), "clipPath", { id: clipId, clipPathUnits: "userSpaceOnUse" });
      svg(clip, "circle", { cx: size / 2, cy: size / 2, r: size / 2 });
    };
    frame.style.setProperty("--wg-clip", "url(#" + clipId + ")");
    addClip();
    const drawInitial = () => {
      frame.replaceChildren();
      addClip();
      svg(frame, "rect", { class: "azur-wg-plain", width: size, height: size });
      svg(frame, "text", { class: "azur-wg-initial", x: size / 2, y: size * 0.68, "text-anchor": "middle", "font-size": Math.round(size * 0.55) }, (node.name.trim()[0] || "?").toUpperCase());
    };
    const matches = datedImagesForYear(node.fm.dated_images, year);
    const selected = selections?.get(node.id);
    const cover = matches.find((entry) => entry.image === selected)?.image || matches[0]?.image || flat(node.fm.cover_image)[0];
    const dest = cover && app.metadataCache.getFirstLinkpathDest(targetOf(cover), node.id);
    const src = dest && app.vault.getResourcePath(dest);
    if (!src) {
      drawInitial();
      return frame;
    }
    const focus = plugin.azurFocus;
    let crop;
    try {
      const picture = { ...node.fm, cover_image: cover };
      const natural = focus?.size(picture, node.id);
      if (natural?.w > 0 && natural.h > 0) crop = focus.crop(natural.w, natural.h, size, size, focus.get(picture, node.id));
    } catch (err) { /* use a top-aligned crop until dimensions are available */ }
    const image = svg(frame, "image", crop ? { x: crop.x, y: crop.y, width: crop.w, height: crop.h, preserveAspectRatio: "none" }
      : { width: size, height: size, preserveAspectRatio: "xMidYMin slice" });
    image.addEventListener("error", drawInitial, { once: true });
    image.setAttribute("href", src);
    try { Promise.resolve(focus?.ensure({ ...node.fm, cover_image: cover }, node.id)).catch(() => {}); } catch (err) { /* the default crop still works */ }
    return frame;
  }

  class WorldGraphView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.graph = null;
      this.pinned = new Map();                 // path -> [x, y], the saved world layout
      this.view = { x: 0, y: 0, k: 1 };
      this.hiddenCats = new Set();
      this.showFactions = false;
      this.showUnresolved = true;
      this.hideEnded = false;
      this.expandFactions = false;
      this.clusterMemberPins = new Map();
      this.hiddenKinds = new Set();
      this.query = "";
      this.everyone = false;
      this.pathMode = false;
      this.pathFrom = null;
      this.path = null;
      this.nodeEls = new Map();
      this.edgeEls = new Map();
      this.fitted = false;
      this.timer = 0;
      this.range = null;                       // { from, to }: the years being shown, or null for the whole world at once
      this.imageSelections = new Map();
      this.labelMode = (plugin.settings && plugin.settings.worldGraphLabels) || "hover";   // words on the threads: hover, auto, on or off
      this.threadMode = (plugin.settings && plugin.settings.worldGraphThreads) === "each" ? "each" : "one";   // one thread for a pair, or one for each kind of tie
      this.playTimer = 0;
      this.mode = "world";                     // "world", or "diplomacy": the factions and how they stand to each other
      this.selected = "";
      this.dipPinned = new Map();              // the diplomacy layout, kept while the view is open
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.mode === "diplomacy" ? "Diplomacy web" : "World graph"; }
    getIcon() { return this.mode === "diplomacy" ? "swords" : "share-2"; }
    getState() {
      return { ...super.getState?.(), mode: this.mode, showUnresolved: this.showUnresolved,
        hideEnded: this.hideEnded, expandFactions: this.expandFactions };
    }
    async setState(state, result) {
      const changed = typeof state?.showUnresolved === "boolean" && this.showUnresolved !== state.showUnresolved;
      if (changed) this.showUnresolved = state.showUnresolved;
      const endedChanged = typeof state?.hideEnded === "boolean" && this.hideEnded !== state.hideEnded;
      if (endedChanged) {
        this.hideEnded = state.hideEnded;
        this.pathFrom = this.pathTo = this.path = null;
      }
      const changingMode = state && (state.mode === "diplomacy" || state.mode === "world") && state.mode !== this.mode;
      if (typeof state?.expandFactions === "boolean") {
        if (changingMode) this.expandFactions = state.expandFactions;
        else this.setFactionExpansion(state.expandFactions, !changed);
      }
      if (changingMode) this.setMode(state.mode);
      else if (changed && this.graph) this.refresh(false);
      else if (endedChanged && this.graph) this.render();
      if (super.setState) await super.setState(state, result);
    }
    // Switch between the whole world and the diplomacy web: another graph, so another layout.
    setMode(mode) {
      if (mode !== "diplomacy") mode = "world";
      if (mode === this.mode) return;
      this.stopFactionTransition?.();
      this.mode = mode;
      this.pathMode = false; this.pathFrom = null; this.pathTo = null; this.path = null;
      this.fitted = false;
      if (this.graph) this.refresh(true);   // not opened yet: onOpen draws it in this mode
      try { if (this.leaf && this.leaf.updateHeader) this.leaf.updateHeader(); if (app.workspace.requestSaveLayout) app.workspace.requestSaveLayout(); } catch (err) { /* the tab title is not worth a failure */ }
    }

    setFactionExpansion(expanded, animate = true) {
      if (expanded === this.expandFactions) return;
      this.expandFactions = expanded;
      if (!this.graph || this.mode !== "diplomacy") return;

      this.stopFactionTransition?.();
      const previous = animate && azurMotionOn(this.worldEl) && this.worldEl.animate ? this.worldEl.cloneNode(true) : null;
      if (previous) {
        previous.classList.add("azur-wg-transition-copy");
        previous.setAttribute("aria-hidden", "true");
        for (const child of previous.querySelectorAll("[tabindex]")) child.removeAttribute("tabindex");
        this.svgEl.insertBefore(previous, this.worldEl);
      }
      this.view = rescaleDiplomacyCamera(this.view, expanded);
      this.render();
      if (!previous) return;

      const timing = { duration: 280, easing: "cubic-bezier(.22,.61,.36,1)" };
      const outgoing = previous.animate([{ opacity: 1 }, { opacity: 0 }], timing);
      const incoming = this.worldEl.animate([{ opacity: 0 }, { opacity: 1 }], timing);
      const territories = (expanded ? this.worldEl : previous).querySelectorAll(".azur-wg-cluster-content");
      const unfurl = Array.from(territories, (territory) => territory.animate(
        expanded ? [{ transform: "scale(.78)" }, { transform: "scale(1)" }] :
          [{ transform: "scale(1)" }, { transform: "scale(.78)" }], timing));
      const cleanup = () => {
        previous.remove();
        outgoing.cancel();
        incoming.cancel();
        for (const animation of unfurl) animation.cancel();
        this.stopFactionTransition = null;
      };
      this.stopFactionTransition = cleanup;
      outgoing.onfinish = cleanup;
    }

    snapshot() {
      return normalizeGraphView({
        mode: this.mode, range: this.localRange, hiddenCats: [...this.hiddenCats], hiddenKinds: [...this.hiddenKinds],
        everyone: this.everyone, showFactions: this.showFactions, showUnresolved: this.showUnresolved, selected: this.selected,
        scopePath: this.scopePath, query: this.query, expandFactions: this.expandFactions, hideEnded: this.hideEnded,
      });
    }

    restoreSnapshot(state) {
      clearInterval(this.playTimer);
      this.playTimer = 0;
      this.scopeLocked = true;
      this.scopePath = state.scopePath && azurPathVisible(state.scopePath) ? state.scopePath : "";
      this.hiddenCats = new Set(state.hiddenCats);
      this.hiddenKinds = new Set(state.hiddenKinds);
      this.everyone = state.everyone;
      this.showFactions = state.showFactions;
      this.showUnresolved = state.showUnresolved;
      this.hideEnded = state.hideEnded;
      this.expandFactions = state.expandFactions;
      this.selected = state.selected;
      this.range = state.range;
      this.query = this.searchEl.value = state.query;
      this.pathMode = false;
      this.pathFrom = this.pathTo = this.path = null;
      this.fitted = false;
      if (state.mode !== this.mode) this.setMode(state.mode);
      else this.refresh(true);
    }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-wg");
      const saved = plugin.settings && plugin.settings.worldGraphPos;
      if (saved && typeof saved === "object") for (const p of Object.keys(saved)) if (Array.isArray(saved[p])) this.pinned.set(p, saved[p]);

      const bar = root.createEl("header", { cls: "azur-wg-toolbar azur-view-bar" });
      this.titleEl = bar.createEl("h2", { cls: "azur-wg-title azur-view-title", text: this.mode === "diplomacy" ? "Diplomacy web" : "World graph" });
      this.searchEl = bar.createEl("input", { cls: "azur-wg-search", type: "search", attr: { placeholder: "Find a name", "aria-label": "Find a name" } });
      this.searchEl.value = this.query;
      this.searchEl.addEventListener("input", () => { this.query = this.searchEl.value; this.applyState(); });
      const btn = (text, fn, cls, label, parent) => { const b = (parent || bar).createEl("button", { cls: "azur-wg-btn" + (cls ? " " + cls : ""), text, attr: { type: "button" } }); if (label) b.setAttribute("aria-label", label); b.addEventListener("click", fn); return b; };
      const modes = bar.createDiv({ cls: "azur-wg-modes", attr: { role: "group", "aria-label": "Graph mode" } });
      this.worldBtn = btn("World", () => this.setMode("world"), "", "World graph", modes);
      this.dipBtn = btn("Diplomacy", () => this.setMode("diplomacy"), "", "Diplomacy web", modes);
      this.expandBtn = btn("Expand factions", () => {
        this.setFactionExpansion(!this.expandFactions);
        app.workspace.requestSaveLayout?.();
      }, "azur-wg-expand", "Expand factions to show their members");
      // The filters (categories, kinds, who is shown) fold behind one button; the toolbar keeps what is used all the time.
      this.chipsEl = document.createElement("div");
      this.chipsEl.className = "azur-wg-chips";
      this.filterUi = azurFilterToggle(bar, this.chipsEl, "azur-wg-btn azur-wg-filterbtn");
      this.pathBtn = btn("Path", () => this.togglePath(), "", "Find the shortest chain between two entries");
      this.yearBtn = btn("Date", () => this.toggleYear(), "", "See the world on a date or within a range");
      this.stopLink = azurFocusLink(this, plugin, {
        id: "world", toolbar: bar, cls: "azur-wg-btn",
        onFocus: ({ path }) => this.followCharacter(path),
        onUnlink: () => { this.sharedCharacter = ""; cancelAnimationFrame(this.linkFrame); this.applyState(); },
      });
      const zg = bar.createDiv({ cls: "azur-wg-zoomgroup" });
      btn("Fit", () => this.fit(), "", "", zg);
      btn("−", () => this.zoomStep(1 / 1.25), "azur-wg-zoom", "Zoom out", zg);
      btn("+", () => this.zoomStep(1.25), "azur-wg-zoom", "Zoom in", zg);

      this.chipsEl.setAttribute("role", "region");
      this.chipsEl.setAttribute("aria-label", "Graph filters");
      this.chipsBody = this.chipsEl.appendChild(document.createElement("div"));
      this.chipsBody.className = "azur-wg-chipsbody";
      const view = this.chipsEl.appendChild(document.createElement("div"));
      view.className = "azur-wg-chipgroup";
      const vl = view.appendChild(document.createElement("span"));
      vl.className = "azur-wg-chiplabel"; vl.textContent = "View";
      const vb = (text, fn, label, state) => {
        const b = view.appendChild(document.createElement("button")); b.className = "azur-wg-chip"; b.type = "button"; b.textContent = text; b.setAttribute("aria-label", label);
        // an on/off switch carries its state, which the v2 look draws as a tick box
        const sync = () => { if (state) b.setAttribute("aria-pressed", String(!!state())); };
        if (state) b.classList.add("is-switch");
        sync();
        b.addEventListener("click", () => { fn(); sync(); });
        return b;
      };
      this.everyoneBtn = vb("Show everyone", () => { this.everyone = !this.everyone; this.refresh(true); }, "Also show entries that have no relation yet", () => this.everyone);
      this.hideEndedBtn = vb("Hide ended entries", () => {
        this.hideEnded = !this.hideEnded;
        this.pathFrom = this.pathTo = this.path = null;
        this.render();
        app.workspace.requestSaveLayout?.();
      }, "Hide ended entries", () => this.hideEnded);
      this.hideEndedBtn.title = "In Date view, hide entries that have ended by the start of the selected range.";
      this.unresolvedBtn = vb("Unresolved links", () => {
        this.showUnresolved = !this.showUnresolved;
        this.refresh(false);
        app.workspace.requestSaveLayout?.();
      }, "Show or hide unresolved links in the graph and dossier", () => this.showUnresolved);
      // the same width whatever it says, so the panel never changes height when it is pressed
      const LABELS = { hover: "Words: on hover", auto: "Words: when zoomed in", on: "Words: always", off: "Words: never" };
      if (!LABELS[this.labelMode]) this.labelMode = "hover";
      this.labelBtn = vb(LABELS[this.labelMode], () => {
        const order = ["hover", "auto", "on", "off"];
        this.labelMode = order[(order.indexOf(this.labelMode) + 1) % order.length];
        this.labelBtn.textContent = LABELS[this.labelMode];
        if (plugin.settings) { plugin.settings.worldGraphLabels = this.labelMode; if (plugin.saveSettings) plugin.saveSettings(); }
        this.applyTransform();
      }, "Words on the threads, saying what each tie is: on the ties of the entry you hover, also when zoomed in, always, or never");
      this.labelBtn.classList.add("azur-wg-labelbtn");
      const THREADS = { one: "Ties: one thread a pair", each: "Ties: a thread a kind" };
      this.threadBtn = vb(THREADS[this.threadMode], () => {
        this.threadMode = this.threadMode === "one" ? "each" : "one";
        this.threadBtn.textContent = THREADS[this.threadMode];
        if (plugin.settings) { plugin.settings.worldGraphThreads = this.threadMode; if (plugin.saveSettings) plugin.saveSettings(); }
        this.render();
      }, "A pair tied in several ways gets one thread in its strongest kind, with a coloured square for each kind, or up to three threads side by side");
      this.threadBtn.classList.add("azur-wg-labelbtn");
      vb("Tidy the layout", () => this.tidy(), "Rearrange all visible cards, including cards you dragged, to reduce crossings and crowding.").classList.add("is-action", "is-first-action");
      vb("Saved views", () => openSavedGraphViews(app, this.snapshot(), (state) => this.restoreSnapshot(state)), "Save or open a graph view").classList.add("is-action");
      this.migrationBtn = vb("Review alliances", () => plugin.hubCommands?.get("review-alliance-migration")?.callback(),
        "Review legacy character alliances and unresolved names");
      this.migrationBtn.classList.add("is-action");
      this.yearEl = root.createDiv({ cls: "azur-wg-year" });
      this.statusEl = root.createDiv({ cls: "azur-wg-status" });
      const workspace = root.createDiv({ cls: "azur-wg-workspace" });
      workspace.appendChild(this.chipsEl);
      this.stageEl = workspace.createDiv({ cls: "azur-wg-stage" });
      this.dossierEl = workspace.createEl("aside", { cls: "azur-wg-dossier", attr: { "aria-label": "Diplomacy dossier" } });
      this.dossierEl.hidden = true;
      this.svgEl = svg(null, "svg", { class: "azur-wg-svg", width: "100%", height: "100%" });
      this.stageEl.appendChild(this.svgEl);
      this.worldEl = svg(this.svgEl, "g", { class: "azur-wg-world" });
      this.edgesEl = svg(this.worldEl, "g", { class: "azur-wg-edges" });
      this.nodesEl = svg(this.worldEl, "g", { class: "azur-wg-nodes" });
      this.cardEl = this.stageEl.createDiv({ cls: "azur-wg-card" });
      this.cardEl.addEventListener("pointerenter", () => clearTimeout(this.rosterCloseTimer));
      this.cardEl.addEventListener("pointerleave", () => this.scheduleRosterClose());
      this.emptyEl = this.stageEl.createDiv({ cls: "azur-wg-empty" });
      azurFoldViewHeader(this, plugin, root, bar, {
        panels: [this.chipsEl, this.yearEl, this.statusEl, this.dossierEl, this.cardEl],
        onToggle: () => { cancelAnimationFrame(this.linkFrame); this.fit(); },
      });

      // when the Filters panel, the year strip or the path line opens or wraps, the stage moves down or up: keep the
      // picture where it was on the screen instead of letting it jump
      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => this.keepInPlace());
        ro.observe(this.stageEl);
        this.register(() => ro.disconnect());
      }
      this.registerDomEvent(this.svgEl, "wheel", (ev) => {
        ev.preventDefault();
        this.zoomAt(Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)), ev.clientX, ev.clientY);
      }, { passive: false });
      this.registerDomEvent(this.svgEl, "pointerdown", (ev) => this.onDown(ev));
      azurPinch(this.svgEl, (f, x, y) => this.zoomAt(f, x, y), (el, t, fn, o) => this.registerDomEvent(el, t, fn, o));
      const again = () => { clearTimeout(this.timer); this.timer = setTimeout(() => { if (this.containerEl && this.containerEl.isConnected) this.refresh(false); }, 900); };
      // a picture that has just been measured: draw again once, not every time one is asked about
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") {
          const off = af.onChange(() => { if (this.containerEl && this.containerEl.isConnected) this.focusSoon(); });
          this.register(off);
        }
      } catch (err) { console.error("Lorebook World graph: focus listener failed", err); }
      this.registerEvent(app.metadataCache.on("changed", again));
      this.registerEvent(app.vault.on("delete", again));
      this.registerEvent(app.vault.on("rename", again));
      this.refresh(true);
    }
    async onClose() { this.stopLink?.(); cancelAnimationFrame(this.linkFrame); this.stopFactionTransition?.(); clearTimeout(this.timer); clearTimeout(this.focusTimer); clearTimeout(this.rosterCloseTimer); clearInterval(this.playTimer); this.playTimer = 0; this.savePins(true); }

    // ----- data -----
    collect() {
      const f = app.workspace.getActiveFile();
      if (!this.scopeLocked && f && f.extension === "md") this.scopePath = f.path;
      const inScope = azurScope(plugin.settings, this.scopePath);
      const out = [];
      for (const file of app.vault.getMarkdownFiles()) {
        if (!inScope(file.path)) continue;
        const c = app.metadataCache.getFileCache(file), fm = c && c.frontmatter;
        if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) continue;
        out.push({ path: file.path, name: file.basename, category: catOf(fm), type: String(fm.type || ""), fm });
      }
      return out;
    }
    refresh(relayout) {
      const entries = this.collect();
      const old = this.graph;
      const whole = buildWorldGraph(entries, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path,
        { showUnresolved: this.showUnresolved });
      this.worldNodes = whole.nodes;
      this.graph = this.mode === "diplomacy" ? diplomacyFilter(whole) : whole;
      this.localRange = this.clampRange(this.localRange);
      const pins = this.mode === "diplomacy" ? this.dipPinned : this.pinned;
      for (const n of this.graph.nodes.values()) {
        const p = pins.get(n.id), o = old && old.nodes.get(n.id);
        if (p) { n.x = p[0]; n.y = p[1]; n.fixed = true; } else if (o && !relayout) { n.x = o.x; n.y = o.y; n.placed = true; }
      }
      this.cats = [...new Set([...this.graph.nodes.values()].filter((n) => !n.unresolved).map((n) => n.category))].sort();
      const fresh = Array.from(this.graph.nodes.values()).filter((n) => !n.placed && !n.fixed);
      if (relayout) {
        seedPositions(this.graph);
        forceLayout(this.graph);
      } else if (fresh.length) {
        // a new entry starts beside the entries it is tied to, or on its category's place
        const centre = categoryCentres(this.graph);
        for (const n of fresh) {
          const near = this.graph.adj.get(n.id).map((x) => this.graph.nodes.get(x.to)).filter((x) => x.placed || x.fixed);
          const c = centre.get(n.category) || { x: 0, y: 0 };
          n.x = (near.length ? near.reduce((t, x) => t + x.x, 0) / near.length : c.x) + (hash(n.id) - 0.5) * 80;
          n.y = (near.length ? near.reduce((t, x) => t + x.y, 0) / near.length : c.y) + (hash(n.id + "y") - 0.5) * 80;
        }
        forceLayout(this.graph, { centre, iterations: 80, temp: 14 });
      }
      this.buildChips();
      this.render();
      if (!this.fitted) { this.fitted = true; setTimeout(() => this.fit(), 30); }
    }
    // where the stage sits inside the view, as the top and left edge
    stageOffset() {
      const r = this.stageEl.getBoundingClientRect(), root = this.contentEl.getBoundingClientRect();
      return { top: r.top - root.top, left: r.left - root.left };
    }
    keepInPlace() {
      if (!this.stageEl || !this.stageEl.isConnected || !this.contentEl) return;
      const now = this.stageOffset();
      if (this.stageAt && this.fitted) {
        const dy = now.top - this.stageAt.top, dx = now.left - this.stageAt.left;
        if (dx || dy) { this.view.x -= dx; this.view.y -= dy; this.applyTransform(); }
      }
      this.stageAt = now;
    }
    tidy() {
      if (!this.shown?.nodes.size) return;
      if (this.clusterLayout) {
        this.clusterMemberPins.clear();
      }
      tidyLayout(this.graph, this.shown);
      const positions = this.mode === "diplomacy" ? this.dipPinned : this.pinned;
      for (const id of this.shown.nodes) {
        const node = this.graph.nodes.get(id);
        if (node.unresolved) continue;
        node.fixed = true;
        positions.set(id, [node.x, node.y]);
      }
      if (this.mode === "world") this.savePins(true);
      this.render();
      this.fit();
    }
    savePins(now) {
      const write = () => {
        if (!plugin.settings) return;
        const o = {};
        for (const [p, v] of this.pinned) o[p] = [Math.round(v[0]), Math.round(v[1])];
        plugin.settings.worldGraphPos = o;
        if (plugin.saveSettings) plugin.saveSettings();
      };
      clearTimeout(this.saveTimer);
      if (now) write(); else this.saveTimer = setTimeout(write, 800);
    }

    // ----- toolbar chips: categories and relation kinds, which also act as the legend -----
    buildChips() {
      const el = this.chipsBody;
      el.empty();
      const diplomacy = this.mode === "diplomacy";
      const cg = el.createDiv({ cls: "azur-wg-chipgroup" });
      cg.createSpan({ cls: "azur-wg-chiplabel", text: "Category" });
      for (const c of this.cats) {
        const b = cg.createEl("button", { cls: "azur-wg-chip is-cat", attr: { type: "button" } });
        b.style.setProperty("--wgc", "var(" + catColourVar(c, this.cats) + ")");
        b.createSpan({ cls: "azur-wg-swatch" });
        b.createSpan({ text: c || "Other" });
        b.createSpan({ cls: "azur-wg-count", text: String(Array.from(this.graph.nodes.values()).filter((n) => n.category === c && n.degree > 0).length) });
        b.disabled = diplomacy;
        if (!diplomacy) {
          b.toggleClass("is-off", this.hiddenCats.has(c));
          b.addEventListener("click", () => { if (this.hiddenCats.has(c)) this.hiddenCats.delete(c); else this.hiddenCats.add(c); b.toggleClass("is-off", this.hiddenCats.has(c)); this.render(); });
        }
      }
      if (this.mode === "world") {
        const button = cg.createEl("button", { cls: "azur-wg-chip", text: "Show factions", attr: { type: "button", "aria-pressed": String(this.showFactions) } });
        button.toggleClass("is-off", !this.showFactions);
        button.addEventListener("click", () => {
          this.showFactions = !this.showFactions;
          button.toggleClass("is-off", !this.showFactions);
          button.setAttribute("aria-pressed", String(this.showFactions));
          this.pathFrom = this.pathTo = this.path = null;
          this.render();
        });
      }
      const kg = el.createDiv({ cls: "azur-wg-chipgroup" });
      kg.createSpan({ cls: "azur-wg-chiplabel", text: "Kind" });
      const used = new Set(this.graph.edges.flatMap((e) => e.kinds));
      for (const k of azurRelations.helpers.radioKinds) {
        if (!used.has(k.id)) continue;
        const b = kg.createEl("button", { cls: "azur-wg-chip azur-relations-k-" + k.id, attr: { type: "button" } });
        b.createSpan({ cls: "azur-wg-line" });
        b.createSpan({ text: k.label });
        b.createSpan({ cls: "azur-wg-count", text: String(this.graph.edges.filter((e) => e.kinds.includes(k.id)).length) });
        b.toggleClass("is-off", this.hiddenKinds.has(k.id));
        b.addEventListener("click", () => { if (this.hiddenKinds.has(k.id)) this.hiddenKinds.delete(k.id); else this.hiddenKinds.add(k.id); b.toggleClass("is-off", this.hiddenKinds.has(k.id)); this.render(); });
      }
      this.paintLegend(used);
    }

    // Lorebook v2 only: a small key of the thread colours in a corner of the stage (the board's legend)
    paintLegend(used) {
      if (this.legendEl) { this.legendEl.remove(); this.legendEl = null; }
      if (!this.stageEl || !document.documentElement.classList.contains("lorebook-v2")) return;
      const el = this.legendEl = this.stageEl.createDiv({ cls: "azur-wg-legend", attr: { "aria-hidden": "true" } });
      for (const k of azurRelations.helpers.radioKinds) {
        if (!used.has(k.id)) continue;
        const item = el.createSpan({ cls: "azur-wg-legend-item azur-relations-k-" + k.id });
        item.createSpan({ cls: "azur-wg-legend-sw" });
        item.createSpan({ text: k.label });
      }
      if (!el.childElementCount) { el.remove(); this.legendEl = null; }
    }

    // ----- drawing -----
    render() {
      this.hover(null);
      const g = this.graph;
      const dip = this.mode === "diplomacy";
      const hiddenCategories = dip ? undefined : this.hiddenCats;
      const shown = filterGraph(g, { hiddenCategories, hiddenKinds: this.hiddenKinds, hideFactions: !dip && !this.showFactions,
        hideEnded: this.hideEnded, everyone: this.everyone, query: this.query, year: this.range?.from, yearTo: this.range?.to });
      this.shown = shown;
      this.clusterLayout = dip && this.expandFactions ? layoutDiplomacyClusters(
        [...shown.nodes].map((id) => g.nodes.get(id)),
        (node) => this.rosterColumns(node).flatMap((column, index) => column.entries.map((entry) => ({ ...entry, ally: index === 1 }))),
      ) : null;
      if (this.clusterLayout) {
        const factionIds = [...g.nodes.values()].filter((node) => !node.unresolved).map(({ id }) => id).sort();
        const colors = new Map(factionIds.map((id, index) => [id, territoryColor(index)]));
        for (const [id, cluster] of this.clusterLayout) {
          cluster.color = colors.get(id);
          for (const entry of cluster.members) {
            const saved = this.clusterMemberPins.get(id + "\u0000" + entry.node.id);
            entry.position = saved || { x: entry.x, y: entry.y };
          }
          updateClusterContour(cluster);
        }
      }
      this.svgEl.classList.toggle("is-territory-map", !!this.clusterLayout);
      this.expandBtn.hidden = !dip;
      this.expandBtn.classList.toggle("is-on", !!this.clusterLayout);
      this.expandBtn.setAttribute("aria-pressed", String(!!this.clusterLayout));
      this.edgesEl.replaceChildren();
      this.nodesEl.replaceChildren();
      this.nodeEls.clear();
      this.edgeEls.clear();
      this.emptyEl.toggleClass("is-on", shown.nodes.size === 0);
      this.emptyEl.setText(dip && g.nodes.size === 0 ? "No Faction entries yet. Give a faction allies, rivals, enemies, afraid_of, parent_factions or members and the faction web appears here." : dip && !this.range ? "No factions with visible diplomatic ties or rosters. Add relations or use Show everyone." : g.nodes.size === 0 ? "No entries yet. Add relations such as allies, enemies, parents or lovers to your entries and they appear here." : this.range ? "Nothing is tied to anything in " + (this.range.from === this.range.to ? "the year " + this.range.from : "the years " + this.range.from + " to " + this.range.to) + "." : "Nothing matches the filters.");
      this.everyoneBtn.classList.toggle("is-on", this.everyone);
      this.everyoneBtn.setAttribute("aria-pressed", String(this.everyone));
      this.hideEndedBtn.classList.toggle("is-on", this.hideEnded);
      this.hideEndedBtn.setAttribute("aria-pressed", String(this.hideEnded));
      this.unresolvedBtn.classList.toggle("is-on", this.showUnresolved);
      this.unresolvedBtn.setAttribute("aria-pressed", String(this.showUnresolved));
      this.dipBtn.classList.toggle("is-on", dip);
      this.dipBtn.setAttribute("aria-pressed", String(dip));
      this.worldBtn.classList.toggle("is-on", !dip);
      this.worldBtn.setAttribute("aria-pressed", String(!dip));
      this.migrationBtn.disabled = !plugin.hubCommands?.has("review-alliance-migration");
      this.titleEl.setText(dip ? "Diplomacy web" : "World graph");
      this.filterUi.setCount((hiddenCategories?.size ?? 0) + this.hiddenKinds.size + Number(this.everyone) + Number(this.hideEnded && !!this.range));
      for (const e of shown.edges) this.drawEdge(e);
      const order = Array.from(shown.nodes).map((id) => g.nodes.get(id)).sort((a, b) => a.degree - b.degree);
      for (const n of order) this.drawNode(n);
      this.renderDossier();
      this.applyTransform();
      this.applyState();
      this.renderYear();
    }
    drawEdge(e) {
      const g = this.graph, a = g.nodes.get(e.a), b = g.nodes.get(e.b);
      const gone = this.shown && this.shown.gone && (this.shown.gone.has(e.a) || this.shown.gone.has(e.b));
      const grp = svg(this.edgesEl, "g", { class: "azur-wg-edge azur-relations-k-" + e.kind + (gone ? " is-gone" : "") });
      const dip = this.mode === "diplomacy";
      const alliance = e.ties.some((tie) => tie.key === "allies");
      svg(grp, "title", {}, a.name + " and " + b.name + ": " + (dip ? diplomacyWords(e) : threadWords(e)).join(", "));
      // a pair tied in several ways gets a thread for each kind, side by side, each in its own colour; a marriage is a
      // double rule, a partnership dashes, a lover dots
      const lines = [], inners = [];
      const ink = !!this.clusterLayout && !this.contentEl.closest(".azur-theme-cyberpunk") &&
        !this.contentEl.ownerDocument.documentElement.classList.contains("lorebook-plain");
      const lineTag = ink ? "path" : "line";
      grp.classList.toggle("is-inked", ink);
      const allKinds = KIND_PRIORITY.filter((x) => e.kinds.includes(x));
      const drawn = this.threadMode === "each" ? allKinds.slice(0, 3) : allKinds.slice(0, 1);
      for (const k of drawn) {
        const keys = (e.ties || []).filter((t) => t.kind === k).map((t) => t.key);
        const style = ["allies", "spouses", "partners", "lovers"].find((x) => keys.includes(x)) || "";
        lines.push(svg(grp, lineTag, { class: "azur-wg-thread azur-relations-line azur-relations-k-" + k + (style ? " is-" + style : "") }));
        inners.push(style === "spouses" ? svg(grp, lineTag, { class: "azur-wg-thread-inner" }) : null);
      }
      // a square for each kind the thread does not show on its own, so a pair tied in many ways stays one line
      const pipKinds = this.threadMode === "each" ? allKinds.slice(3) : (allKinds.length > 1 ? allKinds : []);
      let pips = null;
      if (pipKinds.length) {
        pips = svg(grp, "g", { class: "azur-wg-pips" });
        const pw = pipKinds.length * 8 + 4;
        svg(pips, "rect", { class: "azur-wg-pipbg", x: -pw / 2, y: -6, width: pw, height: 12 });
        pipKinds.forEach((k, i) => svg(pips, "rect", { class: "azur-wg-pip azur-relations-k-" + k + (alliance && k === "friends" ? " is-alliance" : ""), x: -pw / 2 + 3 + i * 8, y: -3, width: 6, height: 6 }));
      }
      const hit = svg(grp, lineTag, { class: "azur-wg-hit", fill: "none" });
      let head = null;
      if (e.dir !== "both") head = svg(grp, "path", { class: "azur-wg-arrow azur-relations-arrowhead", d: "M-5 -4 L5 0 L-5 4 Z" });
      let label = null;
      const words = (dip ? diplomacyWords(e) : threadWords(e)).join(" · ");
      if (words) {
        const lg = svg(grp, "g", { class: "azur-wg-elabel" });
        const w = Math.round(words.length * 5.6 + 12);
        svg(lg, "rect", { x: -w / 2, y: -8, width: w, height: 16 });
        svg(lg, "text", { "text-anchor": "middle", y: 3.5 }, words);
        label = lg;
      }
      hit.addEventListener("pointerenter", (ev) => this.hoverEdge(e.id, ev));
      hit.addEventListener("pointermove", (ev) => { if (!this.cardId) this.placeCard(ev); });
      hit.addEventListener("pointerleave", () => { if (!this.cardId) this.hover(null); });
      this.edgeEls.set(e.id, { grp, edge: e, lines, inners, hit, head, label, pips, ink });
      this.placeEdge(this.edgeEls.get(e.id));
    }
    placeEdge(rec) {
      const e = rec.edge, g = this.graph;
      const a = this.clusterLayout?.get(e.a) || g.nodes.get(e.a), b = this.clusterLayout?.get(e.b) || g.nodes.get(e.b);
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      const ar = clusterRim(a, ny, -nx), br = clusterRim(b, -ny, nx);
      const room = ar + br > len - 8 ? Math.max(0, len - 8) / (ar + br) : 1;
      const ax = a.x + ny * ar * room, ay = a.y - nx * ar * room;
      const bx = b.x - ny * br * room, by = b.y + nx * br * room;
      const n = rec.lines.length, GAP = 5;
      const put = (l, o) => {
        const x1 = ax + nx * o, y1 = ay + ny * o, x2 = bx + nx * o, y2 = by + ny * o;
        if (rec.ink) l.setAttribute("d", inkThread(x1, y1, x2, y2, hash(e.id)));
        else { l.setAttribute("x1", x1); l.setAttribute("y1", y1); l.setAttribute("x2", x2); l.setAttribute("y2", y2); }
      };
      rec.lines.forEach((l, i) => { const o = (i - (n - 1) / 2) * GAP; put(l, o); if (rec.inners[i]) put(rec.inners[i], o); });
      put(rec.hit, 0);
      if (rec.head) {
        const to = e.dir === "ab" ? b : a, from = e.dir === "ab" ? a : b;
        const ang = Math.atan2(to.y - from.y, to.x - from.x);
        const r = to.width ? (e.dir === "ab" ? br : ar) * room + 5 : radiusOf(to) + 9;
        const o0 = -((n - 1) / 2) * GAP;
        rec.head.setAttribute("transform", "translate(" + (to.x - Math.cos(ang) * r + nx * o0 * (e.dir === "ab" ? 1 : -1)) + " " + (to.y - Math.sin(ang) * r + ny * o0 * (e.dir === "ab" ? 1 : -1)) + ") rotate(" + (ang * 180 / Math.PI) + ")");
      }
      if (rec.pips) rec.pips.setAttribute("transform", "translate(" + (ax + bx) / 2 + " " + (ay + by) / 2 + ")");
      if (rec.label) rec.label.setAttribute("transform", "translate(" + (ax + bx) / 2 + " " + ((ay + by) / 2 + (rec.pips ? 15 : 0)) + ")");
    }
    drawCluster(grp, faction, cluster) {
      const { height, members } = cluster;
      grp.classList.add("azur-wg-cluster");
      if (cluster.color) grp.style.setProperty("--wgc", cluster.color);
      grp = svg(grp, "g", { class: "azur-wg-cluster-content" });
      const shape = svg(grp, "path", { class: "azur-wg-cluster-shape", d: cluster.contour.path });
      const label = faction.name.length > 34 ? faction.name.slice(0, 33) + "…" : faction.name;
      svg(grp, "text", { class: "azur-wg-cluster-title", y: 31 - height / 2, "text-anchor": "middle" }, label);
      const ruleY = 41 - height / 2;
      svg(grp, "path", { class: "azur-wg-cluster-rubric", transform: "translate(0 " + ruleY + ")",
        d: "M -32 1 Q -21 -1 -8 0 M 9 0 Q 19 1 29 -1 M -4 0 Q -1 -1 0 -3 Q 2 -1 4 0 Q 1 1 0 3 Q -1 1 -4 0 Z", "aria-hidden": "true" });
      svg(grp, "title", {}, faction.name);
      if (!members.length) svg(grp, "text", { class: "azur-wg-cluster-caption", y: 15, "text-anchor": "middle" }, "No members or allies recorded");
      for (const entry of members) {
        const { node, ally, via } = entry;
        const key = faction.id + "\u0000" + node.id;
        let position = entry.position;
        const member = svg(grp, "g", { class: "azur-wg-cluster-member" + (node.unresolved ? " is-unresolved" : ""),
          transform: "translate(" + position.x + " " + position.y + ")", role: "button", tabindex: "0",
          "aria-label": node.name + (ally ? ", ally" : ", member") + (node.unresolved ? ", unresolved" : "") });
        svg(member, "title", {}, node.name + (via?.length ? " · Ally via " + via.map((f) => f.name).join(", ") : ally ? " · Ally" : ""));
        svg(member, "rect", { x: -42, y: -5, width: 84, height: 57, rx: 5 });
        svg(member, "rect", { class: "azur-wg-cluster-portrait-frame", x: -19, y: -2.5, width: 38, height: 38 });
        drawPortrait(member, node, 33, -16.5, 0, this.range?.to, this.imageSelections);
        if (ally) {
          const badge = svg(member, "g", { class: "azur-wg-ally-badge", "aria-hidden": "true" });
          svg(badge, "rect", { x: 7, y: 21, width: 29, height: 14, rx: 4 });
          svg(badge, "text", { x: 21.5, y: 31, "text-anchor": "middle" }, "Ally");
        }
        svg(member, "text", { y: 49, "text-anchor": "middle" }, node.name.length > 15 ? node.name.slice(0, 14) + "…" : node.name);
        const open = () => node.unresolved ? this.openUnresolved(node) : this.showDossier(node.id, true);
        const moveTo = (x, y) => {
          position = entry.position = { x, y };
          this.clusterMemberPins.set(key, position);
          member.setAttribute("transform", "translate(" + position.x + " " + position.y + ")");
          const outline = updateClusterContour(cluster).path;
          shape.setAttribute("d", outline);
          for (const { edge } of this.graph.adj.get(faction.id)) {
            const visible = this.edgeEls.get(edge.id);
            if (visible) this.placeEdge(visible);
          }
        };
        let drag = null, moved = false, frame = 0, next = null;
        const applyPosition = () => {
          frame = 0;
          if (!next) return;
          if (member.isConnected) moveTo(next.x, next.y);
          next = null;
        };
        member.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || !event.isPrimary) return;
          moved = false;
          drag = { id: event.pointerId, x: event.clientX, y: event.clientY, position };
          member.setPointerCapture(event.pointerId);
        });
        member.addEventListener("pointermove", (event) => {
          if (drag?.id !== event.pointerId) return;
          const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
          if (!moved && Math.hypot(dx, dy) < 4) return;
          moved = true;
          member.classList.add("is-dragging");
          next = graphDrag(drag.position, dx, dy, this.view.k);
          if (!frame) frame = requestAnimationFrame(applyPosition);
        });
        member.addEventListener("lostpointercapture", () => {
          if (frame) {
            cancelAnimationFrame(frame);
            applyPosition();
          }
          drag = null;
          member.classList.remove("is-dragging");
        });
        member.addEventListener("click", (event) => {
          event.stopPropagation();
          if (!moved || event.detail === 0) open();
          moved = false;
        });
        member.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open(); }
          const offsets = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] };
          if (Object.hasOwn(offsets, event.key)) {
            event.preventDefault();
            event.stopPropagation();
            const [dx, dy] = offsets[event.key];
            moveTo(position.x + dx, position.y + dy);
          }
        });
      }
    }
    drawNode(n) {
      const r = radiusOf(n), size = r * 2;
      const cluster = this.clusterLayout?.get(n.id), position = cluster || n;
      const grp = svg(this.nodesEl, "g", { class: "azur-wg-node" + (n.unresolved ? " is-unresolved" : "") + (n.temporary ? " is-temporary-faction" : "") + (this.shown && this.shown.gone && this.shown.gone.has(n.id) ? " is-gone" : ""), transform: "translate(" + position.x + " " + position.y + ")", tabindex: "0", role: "link", "aria-label": n.unresolved ? n.name + " (unresolved link)" : n.name });
      grp.style.setProperty("--wgc", n.unresolved ? "var(--az-muted)" : "var(" + catColourVar(n.category, this.cats) + ")");
      const chosen = n.unresolved ? null : moodColourOf(n.fm);   // the colour picked on the entry's mood board
      if (chosen) grp.style.setProperty("--wgc", chosen);
      if (cluster) this.drawCluster(grp, n, cluster);
      else {
        svg(grp, "rect", { class: "azur-wg-frame", x: -r - 3, y: -r - 3, width: size + 6, height: size + 6 });
        drawPortrait(grp, n, size, -r, -r, this.range?.to, this.imageSelections);
        svg(grp, "rect", { class: "azur-wg-edge-line", x: -r, y: -r, width: size, height: size });
        svg(grp, "text", { class: "azur-wg-label", x: 0, y: r + 15, "text-anchor": "middle" }, n.name);
      }
      grp.addEventListener("pointerenter", (ev) => this.hover(n.id, ev));
      grp.addEventListener("pointermove", (ev) => { if (this.mode !== "diplomacy") this.placeCard(ev); });
      grp.addEventListener("pointerleave", () => this.mode === "diplomacy" ? this.scheduleRosterClose() : this.hover(null));
      grp.addEventListener("focus", () => {
        const bounds = grp.getBoundingClientRect();
        this.hover(n.id, { clientX: bounds.right, clientY: bounds.top });
      });
      grp.addEventListener("blur", () => this.hover(null));
      grp.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || (this.mode === "diplomacy" && ev.key === " ")) {
          ev.preventDefault();
          this.choose(n.id, ev);
        }
      });
      if (this.mode === "diplomacy" && !n.unresolved) grp.setAttribute("role", cluster ? "group" : "button");
      this.nodeEls.set(n.id, { grp, node: n });
    }
    // a picture was measured: draw again after things settle, keeping the view
    focusSoon() {
      clearTimeout(this.focusTimer);
      this.focusTimer = setTimeout(() => {
        if (!this.containerEl || !this.containerEl.isConnected) return;
        if (this.dragging) { this.focusSoon(); return; }      // never redraw under a card that is being dragged
        this.render();
      }, 400);
    }

    // classes that depend on the search, the hovered entry and the found chain
    applyState() {
      if (!this.shown) return;
      const q = this.query.trim().toLowerCase();
      const focused = this.mode === "world" && (this.sharedCharacter || azurLinkedFocus(plugin));
      this.svgEl.classList.toggle("has-match", !!q);
      this.svgEl.classList.toggle("has-linked-focus", !!focused && this.nodeEls.has(focused));
      // the ties of the character in focus stay lit with them
      const near = new Set();
      if (focused && this.nodeEls.has(focused)) for (const x of this.graph.adj.get(focused) || []) near.add(x.to);
      for (const [id, rec] of this.nodeEls) {
        const members = this.clusterLayout?.get(id)?.members || [];
        rec.grp.classList.toggle("is-match", !!q && (rec.node.name.toLowerCase().includes(q) ||
          members.some(({ node }) => node.name.toLowerCase().includes(q))));
        rec.grp.classList.toggle("is-path", !!this.path && this.path.nodes.includes(id));
        rec.grp.classList.toggle("is-from", this.pathFrom === id);
        rec.grp.classList.toggle("is-linked-focus", id === focused);
        rec.grp.classList.toggle("is-linked-near", near.has(id));
      }
      const onPath = this.path ? new Set(this.path.edges.map((e) => e.id)) : null;
      for (const [id, rec] of this.edgeEls) {
        rec.grp.classList.toggle("is-path", !!onPath && onPath.has(id));
        rec.grp.classList.toggle("is-linked-focus", rec.edge.a === focused || rec.edge.b === focused);
      }
      this.svgEl.classList.toggle("has-path", !!this.path);
      this.pathBtn.toggleClass("is-on", this.pathMode);
      this.pathBtn.setAttribute("aria-pressed", String(this.pathMode));
      this.renderStatus();
    }
    scheduleRosterClose() {
      clearTimeout(this.rosterCloseTimer);
      this.rosterCloseTimer = setTimeout(() => this.hover(null), 300);
    }

    hover(id, ev) {
      clearTimeout(this.rosterCloseTimer);
      if (this.dragging && id) return;
      const hot = new Set(), hotEdges = new Set();
      if (id) {
        hot.add(id);
        for (const { to, edge } of this.graph.adj.get(id)) {
          if (this.edgeEls.has(edge.id)) { hot.add(to); hotEdges.add(edge.id); }
        }
      }
      this.svgEl.classList.toggle("has-hot", !!id);
      for (const [nid, rec] of this.nodeEls) rec.grp.classList.toggle("is-hot", hot.has(nid));
      for (const [eid, rec] of this.edgeEls) rec.grp.classList.toggle("is-hot", hotEdges.has(eid));
      if (!id || this.dragging || this.clusterLayout) { this.cardEl.classList.remove("is-open"); this.cardId = null; return; }
      this.showCard(id, ev);
    }

    // hovering a thread: the two ends light up and a card says in sentences how they are tied
    hoverEdge(eid, ev) {
      if (this.dragging || (this.mode === "diplomacy" && this.cardId)) return;
      const rec = this.edgeEls.get(eid);
      if (!rec) return;
      const e = rec.edge, g = this.graph, nameOf = (p) => g.nodes.get(p).name;
      this.svgEl.classList.add("has-hot");
      for (const [nid, nr] of this.nodeEls) nr.grp.classList.toggle("is-hot", nid === e.a || nid === e.b);
      for (const [id2, er] of this.edgeEls) er.grp.classList.toggle("is-hot", id2 === eid);
      const c = this.cardEl;
      this.cardId = null;
      c.classList.remove("is-roster");
      c.empty();
      c.createDiv({ cls: "azur-wg-cardname", text: nameOf(e.a) + " and " + nameOf(e.b) });
      c.createDiv({ cls: "azur-wg-cardcat", text: KIND_PRIORITY.filter((k) => e.kinds.includes(k)).map((k) =>
        k === "friends" && e.ties.some((tie) => tie.key === "allies") ? "Alliance" : kindLabel(k)).join(" · ") });
      const rel = c.createDiv({ cls: "azur-wg-cardrel" });
      for (const t of sortedTies(e)) {
        const row = rel.createDiv({ cls: "azur-wg-cardrow azur-relations-k-" + t.kind });
        row.createSpan({ cls: "azur-wg-line" });
        row.createSpan({ text: tieSentence(t, nameOf) });
      }
      c.classList.add("is-open");
      this.placeCard(ev);
    }

    // ----- the world between two dates -----
    get range() {
      const year = plugin.worldYear;
      return year == null ? this.localRange : { from: year, to: year };
    }
    set range(value) { this.localRange = value; }
    onLorebookYearChange() {
      clearInterval(this.playTimer);
      this.playTimer = 0;
      this.pathFrom = this.pathTo = this.path = null;
      if (this.graph && this.yearEl) this.render();
    }
    toggleYear() {
      if (this.range) { this.setRange(null); return; }
      const span = yearSpan(this.graph);
      if (!span) { new obsidian.Notice("No dated entries or diplomatic records to show yet."); return; }
      this.setRange(span.min, span.max);
    }
    clampRange(range) {
      if (!range) return null;
      const span = yearSpan(this.graph);
      const from = loreDateValue(range.from) ?? span?.min, to = loreDateValue(range.to) ?? span?.max;
      if (from == null || to == null) return null;
      return { from: loreRangeStart(from) > loreRangeEnd(to) ? to : from, to };
    }
    // Dates outside the recorded years remain valid filters.
    setRange(from, to) {
      this.pathFrom = this.pathTo = this.path = null;
      if (from === null) { clearInterval(this.playTimer); this.playTimer = 0; }
      this.range = from === null ? null : this.clampRange({ from, to: to ?? from });
      this.app.workspace.requestSaveLayout?.();
      this.render();
    }
    setYear(y) { this.setRange(y, y); }
    setRangeBound(key, value) {
      if (!this.range || plugin.worldYear != null) return;
      const { from, to } = this.range;
      if (key === "from") this.setRange(value, loreRangeStart(value) > loreRangeEnd(to) ? value : to);
      else this.setRange(loreRangeStart(from) > loreRangeEnd(value) ? value : from, value);
    }
    renderYear() {
      const shared = plugin.worldYear;
      const el = this.yearEl, on = !!this.range;
      this.yearBtn.disabled = shared != null;
      this.yearBtn.setText(shared == null ? "Date" : (typeof shared === "number" ? "Year " : "") + shared);
      this.yearBtn.toggleClass("is-on", on);
      this.yearBtn.setAttribute("aria-pressed", String(on));
      el.toggleClass("is-on", on && shared == null);
      if (!on || shared != null) { el.empty(); this.yearUi = null; return; }
      const startYear = azurLoreDate(this.range.from).year, endYear = azurLoreDate(this.range.to).year;
      const dated = yearSpan(this.graph);
      const span = { min: Math.min(dated?.min ?? startYear, startYear), max: Math.max(dated?.max ?? endYear, endYear) };
      if (!this.yearUi || !el.contains(this.yearUi.lo)) {
        el.empty();
        const mk = (text, fn, label) => { const b = el.createEl("button", { cls: "azur-wg-btn azur-wg-zoom", text, attr: { type: "button", "aria-label": label } }); b.addEventListener("click", fn); return b; };
        mk("◀", () => this.shift(-1), "Move the window one year earlier");
        const inputs = azurYearInputs(el);
        const { lo, hi, nFrom, nTo } = inputs;
        mk("▶", () => this.shift(1), "Move the window one year later");
        const play = mk("Play", () => this.togglePlay(), "Slide the window forward through the years");
        const note = el.createSpan({ cls: "azur-wg-yearnote" });
        let raf = 0;
        const later = (fn) => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fn); };
        for (const [key, slider, input] of [["from", lo, nFrom], ["to", hi, nTo]]) {
          slider.addEventListener("input", () => { const year = Number(slider.value); later(() => this.setRangeBound(key, year)); });
          input.addEventListener("change", () => {
            const date = azurDateFilterValue(input.value);
            if (date === undefined) {
              new obsidian.Notice(`Use a valid date in ${LORE_DATE_FORMAT} format.`);
              input.value = String(this.range[key]);
              return;
            }
            const recorded = yearSpan(this.graph);
            this.setRangeBound(key, date ?? (key === "from" ? recorded?.min : recorded?.max) ?? this.range[key]);
          });
        }
        this.yearUi = { ...inputs, play, note };
      }
      const u = this.yearUi, r = this.range;
      u.sync(span, startYear, endYear);
      u.nFrom.value = String(r.from);
      u.nTo.value = String(r.to);
      u.play.setText(this.playTimer ? "Pause" : "Play");
      const undated = Array.from(this.graph.nodes.values()).filter((n) => n.born === null && this.shown.nodes.has(n.id)).length;
      u.note.setText(this.shown.nodes.size + " shown" + (undated ? ", " + undated + " without a start date always appear" : ""));
    }
    // move the whole window, keeping its width
    shift(by) {
      const span = yearSpan(this.graph);
      if (!span || !this.range) return;
      const from = azurLoreDate(this.range.from), to = azurLoreDate(this.range.to);
      const offset = Math.max(Math.min(0, span.min - from.year), Math.min(Math.max(0, span.max - to.year), by));
      const move = (date) => {
        if (date.month === undefined) return date.year + offset;
        const shifted = CFG.calendar?.monthDays ? azurCalendar.addYears(CFG.calendar, date, offset) : { ...date, year: date.year + offset };
        return azurLoreDateText(shifted);
      };
      this.setRange(move(from), move(to));
    }
    togglePlay() {
      if (this.playTimer) { clearInterval(this.playTimer); this.playTimer = 0; this.renderYear(); return; }
      const span = yearSpan(this.graph);
      if (!span || !this.range) return;
      const step = Math.max(1, Math.ceil((span.max - span.min) / 120));
      if (azurLoreDate(this.range.to).year >= span.max) this.shift(span.min - azurLoreDate(this.range.from).year);
      this.playTimer = setInterval(() => {
        if (!this.containerEl || !this.containerEl.isConnected || !this.range || azurLoreDate(this.range.to).year >= span.max) { clearInterval(this.playTimer); this.playTimer = 0; this.renderYear(); return; }
        this.shift(step);
      }, 450);
      this.renderYear();
    }

    // ----- the dossier card -----
    rosterColumns(node) {
      return node.roster ? rosterInRange(node.roster, this.range?.from, this.range?.to, !this.range, this.hideEnded) : [];
    }

    showCard(id, ev) {
      const n = this.graph.nodes.get(id), c = this.cardEl;
      this.cardId = id;
      c.empty();
      c.classList.toggle("is-roster", !!n.roster);
      c.scrollTop = 0;
      c.createDiv({ cls: "azur-wg-cardname", text: n.name });
      const when = [flat(n.fm.start)[0], flat(n.fm.end)[0]].filter(Boolean).join(" to ");
      c.createDiv({ cls: "azur-wg-cardcat", text: [n.temporary ? "Temporary alliance" : n.category || n.type, when, this.range ? ageText(n, this.range.to) + (ageText(n, this.range.to) && this.range.from !== this.range.to ? " in " + this.range.to : "") : ""].filter(Boolean).join(" · ") });
      const adjAll = this.graph.adj.get(id).flatMap(({ to, edge }) => {
        const active = this.edgeEls.get(edge.id)?.edge;
        return active ? [{ to, edge: active }] : [];
      });
      const { groups, count } = groupCardRelationships(id, adjAll, (path) => this.graph.nodes.get(path).name);
      if (count) {
        c.createDiv({ cls: "azur-wg-cardcount", text: count + (count === 1 ? " connected entry" : " connected entries") });
      }
      const sum = c.createDiv({ cls: "azur-wg-cardsum" });
      if (n.roster) {
        const columns = c.createDiv({ cls: "azur-wg-roster" });
        for (const { label, entries } of this.rosterColumns(n)) {
          const column = columns.createDiv({ cls: "azur-wg-roster-column" });
          column.createEl("h4", { text: label + " (" + entries.length + ")" });
          if (!entries.length) column.createDiv({ cls: "azur-wg-roster-empty", text: "None recorded" });
          else {
            const names = column.createEl("ul");
            for (const { node, via } of entries) {
              const row = names.createEl("li", { attr: { title: node.id } });
              row.createSpan({ text: node.name });
              if (via) row.createSpan({ cls: "azur-wg-roster-via", text: "via " + via.map((faction) => faction.name).join(", ") });
            }
          }
        }
      }
      if (groups.length) {
        const rel = c.createDiv({ cls: "azur-wg-cardrel" });
        for (const { kind, role, names } of groups) {
          const row = rel.createDiv({ cls: "azur-wg-cardrow azur-relations-k-" + kind });
          row.createSpan({ cls: "azur-wg-line" });
          const description = row.createSpan({ cls: "azur-wg-cardgroup" });
          description.createEl("strong", { text: role[0].toUpperCase() + role.slice(1) + ": " });
          description.createSpan({ text: names.join(", ") });
        }
      }
      c.classList.add("is-open");
      this.placeCard(ev);
      const set = (t) => { if (this.cardId === id) { sum.setText(t); if (!n.roster) this.placeCard(ev); } };
      if (n.unresolved) return;
      if (summaries.has(id)) { set(summaries.get(id)); return; }
      const file = app.vault.getAbstractFileByPath(id);
      if (!(file instanceof obsidian.TFile)) return;
      app.vault.cachedRead(file).then((md) => {
        const s = azurRelations.helpers.firstSentence(azurRelations.helpers.extractSummary(md), 160) || "";
        summaries.set(id, s);
        set(s);
      }).catch(() => {});
    }
    placeCard(ev) {
      if (!ev || !this.cardEl.classList.contains("is-open")) return;
      const r = this.stageEl.getBoundingClientRect(), c = this.cardEl;
      const gap = c.classList.contains("is-roster") ? 8 : 16;
      let x = ev.clientX - r.left + gap, y = ev.clientY - r.top + gap;
      if (x + c.offsetWidth > r.width) x = Math.max(4, ev.clientX - r.left - c.offsetWidth - gap);
      if (y + c.offsetHeight > r.height) y = Math.max(4, r.height - c.offsetHeight - 4);
      c.style.left = x + "px"; c.style.top = y + "px";
    }

    // ----- choosing: open a note, or take part in a path -----
    followCharacter(path) {
      if (this.mode !== "world" || this.graph?.nodes.get(path)?.actor !== "character") return;
      this.sharedCharacter = path;
      this.applyState();
      cancelAnimationFrame(this.linkFrame);
      if (this.dragging || !this.shown?.nodes.has(path)) return;
      const node = this.graph.nodes.get(path);
      const next = panToPoint(this.view, node, { w: this.stageEl.clientWidth, h: this.stageEl.clientHeight });
      if (!next) return;
      if (!azurMotionOn(this.stageEl)) { this.view = next; this.applyTransform(); return; }
      const from = { ...this.view }, start = performance.now();
      const step = (time) => {
        const t = Math.max(0, Math.min(1, (time - start) / 420));
        const progress = 1 - (1 - t) ** 3;
        this.view = { x: from.x + (next.x - from.x) * progress, y: from.y + (next.y - from.y) * progress, k: from.k + (next.k - from.k) * progress };
        this.applyTransform();
        if (t < 1) this.linkFrame = requestAnimationFrame(step);
      };
      this.linkFrame = requestAnimationFrame(step);
    }

    choose(id, ev) {
      const node = this.graph.nodes.get(id);
      if (node?.unresolved) {
        if (!this.pathMode) this.openUnresolved(node, obsidian.Keymap.isModEvent(ev));
        return;
      }
      if (this.pathMode) return this.pickForPath(id);
      if (this.mode === "diplomacy" && !obsidian.Keymap.isModEvent(ev)) {
        this.showDossier(id, ev.type === "keydown");
        return;
      }
      if (node?.actor === "character" && azurBroadcastFocus(plugin, id, "world")) this.followCharacter(id);
      this.openNote(id, obsidian.Keymap.isModEvent(ev));
    }

    fileAt(path) {
      if (!path || !azurPathVisible(path)) return null;
      const file = app.vault.getAbstractFileByPath(path);
      return file instanceof obsidian.TFile && file.extension === "md" ? file : null;
    }

    openNote(id, newLeaf = false) {
      const file = this.fileAt(id);
      if (!file) return;
      const ws = app.workspace;
      const leaf = ws.getLeaf(newLeaf);
      (leaf === this.leaf ? ws.getLeaf("tab") : leaf).openFile(file).catch((e) => console.error("Lorebook World graph: open failed", e));
    }

    openUnresolved(entry, newLeaf = false) {
      const dest = app.metadataCache.getFirstLinkpathDest(entry.unresolved, entry.sourcePath);
      if (dest) {
        if (this.worldNodes.has(dest.path)) this.openNote(dest.path, newLeaf);
        return;
      }
      app.workspace.openLinkText(entry.unresolved, entry.sourcePath, newLeaf)
        .catch((error) => new obsidian.Notice("Could not open the link: " + error.message));
    }

    showDossier(id, focus = false) {
      this.selected = id;
      this.hover(null);
      this.renderDossier();
      if (focus) this.dossierEl.querySelector("button")?.focus();
    }

    renderDossier() {
      const node = this.graph.nodes.get(this.selected) || this.worldNodes.get(this.selected);
      const cutoff = plugin.worldYear;
      const visible = this.mode === "diplomacy" && !!node?.actor && !!this.fileAt(node.id) &&
        azurEntryAsOf(node.fm, cutoff) && !(this.hideEnded && endedBy(node, this.range?.from));
      const previousStage = visible === this.dossierEl.hidden ? this.stageEl.getBoundingClientRect() : null;
      this.dossierEl.hidden = !visible;
      for (const [id, { grp }] of this.nodeEls) {
        if (this.mode === "diplomacy") {
          const selected = visible && id === this.selected;
          grp.classList.toggle("azur-wg-selection", selected);
          if (!this.clusterLayout) grp.setAttribute("aria-pressed", String(selected));
        }
      }
      if (!visible) {
        this.dossierEl.replaceChildren();
        this.recenterAfterDossier(previousStage);
        return;
      }
      const history = (this.graph.diplomacyHistory?.get(node.id) || []).filter((record) => record.startOrdinal <= loreRangeEnd(cutoff))
        .sort((a, b) => b.startOrdinal - a.startOrdinal || a.name.localeCompare(b.name));
      const dateText = (value) => azurLoreDateText(azurLoreDate(value));
      const range = !this.range ? "Current roster" : this.range.from === this.range.to ? dateText(this.range.to) :
        dateText(this.range.from) + " to " + dateText(this.range.to);
      const startRecord = (category, field, entry) => {
        if (!this.fileAt(entry.id)) return;
        plugin.azurEntryForm?.open({
          type: "History", category, historySource: entry.id,
          values: { [field]: ["[[" + entry.id.replace(/\.md$/i, "") + "]]"] },
        });
      };
      const openRelated = (callback, entry) => {
        const file = this.fileAt(entry.id);
        if (file) callback(file);
      };
      const isHouse = /^house$/i.test(node.category);
      const houseDetails = [];
      let leadershipHistory = [];
      if (isHouse) {
        for (const [key, label] of [["house_type", "Type"], ["house_words", "Words"], ["heraldry", "Heraldry"]]) {
          const value = String(node.fm[key] || "").trim();
          if (value) houseDetails.push({ label, text: value });
        }
        for (const [key, label] of [["house_seat", "Seat"], ["house_head", "Head (undated)"], ["house_heirs", "Heirs (undated)"], ["house_founders", "Founders"]]) {
          const links = flat(node.fm[key]).flatMap((raw) => {
            const target = targetOf(raw);
            const file = app.metadataCache.getFirstLinkpathDest(target, node.id);
            if (!file) return this.showUnresolved && target ? [{ name: target.split("/").pop(), unresolved: target }] : [];
            if (!azurScope(plugin.settings, node.id)(file.path)) return [];
            return [{ id: file.path, name: file.basename }];
          });
          if (links.length) houseDetails.push({ label, links });
        }
        leadershipHistory = houseLeadership(node.fm[HOUSE_LEADERSHIP]).flatMap((entry) => {
          if (entry.start.ordinal > loreRangeEnd(cutoff)) return [];
          const target = targetOf(entry.link);
          const file = app.metadataCache.getFirstLinkpathDest(target, node.id);
          if (!file) return this.showUnresolved && target ? [{ ...entry, person: { name: target.split("/").pop(), unresolved: target } }] : [];
          if (!azurScope(plugin.settings, node.id)(file.path) || !azurFmVisible(app.metadataCache.getFileCache(file)?.frontmatter)) return [];
          return [{ ...entry, person: { id: file.path, name: file.basename } }];
        }).sort((a, b) => b.start.ordinal - a.start.ordinal);
        for (const [role, label] of [["head", "Head for selected years"], ["heir", "Heirs for selected years"]]) {
          const links = leadershipHistory.filter((entry) => entry.role === role && leadershipInRange(entry, this.range)).map((entry) => entry.person);
          if (links.length) houseDetails.push({ label: this.range ? label : role === "head" ? "Open-ended head" : "Open-ended heirs", links });
        }
      }
      renderDiplomacyDossier(this.dossierEl, {
        node, history, range, houseDetails, leadershipHistory,
        columns: this.rosterColumns(node),
        renderPortrait: (holder, entry) => {
          holder.style.setProperty("--wgc", entry.unresolved ? "var(--az-muted)" : "var(" + catColourVar(entry.category, this.cats) + ")");
          drawPortrait(holder, entry, 40, 0, 0, this.range?.to, this.imageSelections);
        },
        openNote: (entry) => entry.unresolved ? this.openUnresolved(entry) : this.openNote(entry.id || entry.path),
        editOrganization: node.actor === "organization" && azurMayChange(app.metadataCache.getFileCache(this.fileAt(node.id))?.frontmatter) && plugin.azurEntryForm
          ? (entry) => openRelated((file) => plugin.azurEntryForm.edit(file).catch((error) => new obsidian.Notice("Could not open the entry editor: " + error.message)), entry) : null,
        editLeadership: isHouse && azurMayChange(app.metadataCache.getFileCache(this.fileAt(node.id))?.frontmatter)
          ? (entry) => openRelated((file) => openHouseLeadership(plugin, file), entry) : null,
        openRanks: plugin.azurOpenFactionChart && azurIsFactionCategory(node.category) ? (entry) => openRelated(plugin.azurOpenFactionChart, entry) : null,
        openThreads: plugin.azurOpenStoryThreads ? (entry) => openRelated(plugin.azurOpenStoryThreads, entry) : null,
        inspectCharacter: (entry) => this.showDossier(entry.id, true),
        openNewTreaty: (entry) => startRecord(TREATY, "treaty_parties", entry),
        openMembershipChange: node.actor === "organization" && azurMayChange(app.metadataCache.getFileCache(this.fileAt(node.id))?.frontmatter)
          ? (action) => openRelated((file) => openFactionMembershipForm(plugin, file, action), node) : null,
        canEditHistory: (record) => {
          const file = this.fileAt(record.path);
          return !!file && azurMayChange(app.metadataCache.getFileCache(file)?.frontmatter);
        },
        openEditHistory: (record) => {
          const file = this.fileAt(record.path);
          if (file && azurMayChange(app.metadataCache.getFileCache(file)?.frontmatter)) {
            plugin.azurEntryForm?.edit(file).catch((error) => new obsidian.Notice("Could not open the history record: " + error.message));
          }
        },
        close: () => {
          const target = this.nodeEls.get(this.selected)?.grp || this.dipBtn;
          this.showDossier("");
          target.focus();
        },
      });
      const photos = datedImagesForYear(node.fm.dated_images, this.range?.to);
      if (photos.length > 1) {
        const container = this.dossierEl.createDiv({ cls: "azur-wg-image-picker" });
        const label = container.createEl("label", { text: "Image for selected year " });
        const select = label.createEl("select", { attr: { "aria-label": "Image for " + node.name } });
        for (const [index, photo] of photos.entries()) select.createEl("option", { value: photo.image, text: (index + 1) + ". " + photo.image });
        select.value = photos.some((photo) => photo.image === this.imageSelections.get(node.id)) ? this.imageSelections.get(node.id) : photos[0].image;
        select.addEventListener("change", () => { this.imageSelections.set(node.id, select.value); this.render(); });
      }
      this.recenterAfterDossier(previousStage);
    }

    recenterAfterDossier(previousStage) {
      if (!previousStage) return;
      const nextStage = this.stageEl.getBoundingClientRect();
      this.view.x += (nextStage.width - previousStage.width) / 2;
      this.view.y += (nextStage.height - previousStage.height) / 2;
      this.applyTransform();
    }
    togglePath() {
      this.pathMode = !this.pathMode;
      this.pathFrom = null;
      this.path = null;
      this.applyState();
    }
    pickForPath(id) {
      if (!this.pathFrom || this.path) { this.pathFrom = id; this.path = null; this.applyState(); return; }
      if (id === this.pathFrom) return;
      const nodes = new Map(Array.from(this.shown.nodes, (node) => [node, this.graph.nodes.get(node)]));
      const adj = graphAdjacency(nodes, this.shown.edges);
      this.path = shortestPath({ nodes, adj }, this.pathFrom, id);
      this.pathTo = id;
      this.applyState();
    }
    renderStatus() {
      const s = this.statusEl;
      s.empty();
      s.toggleClass("is-on", this.pathMode);
      if (!this.pathMode) return;
      const name = (id) => this.graph.nodes.get(id).name;
      if (!this.pathFrom) { s.createSpan({ text: "Click the first entry." }); return; }
      if (!this.path && !this.pathTo) { s.createSpan({ text: "From " + name(this.pathFrom) + ". Click the second entry." }); return; }
      if (!this.path) {
        s.createSpan({ text: "No chain of relations joins " + name(this.pathFrom) + " and " + name(this.pathTo) + "." });
        s.createEl("button", { cls: "azur-wg-btn", text: "Try again", attr: { type: "button" } }).addEventListener("click", () => { this.pathFrom = null; this.pathTo = null; this.applyState(); });
        return;
      }
      const steps = this.path.edges.length;
      s.createSpan({ cls: "azur-wg-chain", text: this.path.nodes.map(name).join("  →  ") });
      s.createSpan({ cls: "azur-wg-steps", text: steps === 1 ? "1 step" : steps + " steps" });
      s.createEl("button", { cls: "azur-wg-btn", text: "Make a board", attr: { type: "button" } }).addEventListener("click", () => this.makeBoard());
      s.createEl("button", { cls: "azur-wg-btn", text: "Clear", attr: { type: "button" } }).addEventListener("click", () => { this.pathFrom = null; this.pathTo = null; this.path = null; this.applyState(); });
    }
    async makeBoard() {
      try {
        const board = pathBoard(this.graph, this.path);
        const a = this.graph.nodes.get(this.path.nodes[0]), b = this.graph.nodes.get(this.path.nodes[this.path.nodes.length - 1]);
        const made = await azurBoards.helpers.writeBoard(plugin, a.id, a.name + " to " + b.name + " chain", board);
        await app.workspace.getLeaf("tab").openFile(made);
        new obsidian.Notice("Made " + made.basename + ". It is an ordinary canvas: change it freely.");
      } catch (e) { console.error("Lorebook World graph: board failed", e); new obsidian.Notice("Could not make the board: " + e.message); }
    }

    // ----- pan, zoom and dragging a card -----
    applyTransform() {
      this.worldEl.setAttribute("transform", "translate(" + this.view.x + " " + this.view.y + ") scale(" + this.view.k + ")");
      this.svgEl.classList.toggle("is-far", this.view.k < 0.55);
      this.svgEl.classList.toggle("show-labels", this.labelMode === "on" || (this.labelMode === "auto" && this.view.k >= 0.85));
      this.svgEl.classList.toggle("labels-hot", this.labelMode === "hover" || this.labelMode === "auto");
      // the diplomacy web puts its short words on every thread, until the picture is too far away to read them
      const dip = this.mode === "diplomacy";
      this.svgEl.classList.toggle("is-diplomacy", dip);
      this.svgEl.classList.toggle("show-dipwords", dip && this.labelMode !== "off" && this.view.k >= DIP_WORD_ZOOM);
    }
    zoomAt(f, cx, cy) {
      cancelAnimationFrame(this.linkFrame);
      const r = this.svgEl.getBoundingClientRect();
      this.view = graphZoom(this.view, f, cx - r.left, cy - r.top, this.clusterLayout ? CLUSTER_MIN_ZOOM : MIN_ZOOM, MAX_ZOOM);
      this.applyTransform();
    }
    zoomStep(f) { const r = this.svgEl.getBoundingClientRect(); this.zoomAt(f, r.left + r.width / 2, r.top + r.height / 2); }
    fit() {
      cancelAnimationFrame(this.linkFrame);
      const r = this.svgEl.getBoundingClientRect(), list = Array.from(this.shown ? this.shown.nodes : []).map((id) => this.graph.nodes.get(id));
      if (!list.length || !r.width) return;
      const b = this.clusterLayout ? [...this.clusterLayout.values()].reduce((extent, cluster) => {
        const local = cluster.contour.bounds;
        return {
          minX: Math.min(extent.minX, cluster.x + local.minX), minY: Math.min(extent.minY, cluster.y + local.minY),
          maxX: Math.max(extent.maxX, cluster.x + local.maxX), maxY: Math.max(extent.maxY, cluster.y + local.maxY),
        };
      }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }) : bounds(list);
      this.view = graphFit(b, r, { paddingX: 40, min: this.clusterLayout ? CLUSTER_MIN_ZOOM : MIN_ZOOM, max: 1.2 });
      this.applyTransform();
      this.stageAt = this.stageOffset();
    }
    onDown(ev) {
      if (ev.button !== 0 || (ev.pointerType === "touch" && ev.isPrimary === false)) return;
      cancelAnimationFrame(this.linkFrame);
      if (ev.target.closest?.(".azur-wg-cluster-member")) return;
      const target = ev.target.closest ? ev.target.closest(".azur-wg-node") : null;
      const rec = target ? Array.from(this.nodeEls.values()).find((r) => r.grp === target) : null;
      const start = { x: ev.clientX, y: ev.clientY }, v0 = { x: this.view.x, y: this.view.y };
      // Resolve the current element on every step because a graph refresh can replace it mid-drag.
      const id = rec?.node.id, expanded = !!this.clusterLayout;
      const position = id && (this.clusterLayout?.get(id) || rec.node);
      const p0 = position && { x: position.x, y: position.y };
      let moved = false, pending = null, raf = 0;
      const apply = () => {
        raf = 0;
        if (!pending) return;
        const { dx, dy } = pending;
        pending = null;
        if (id) {
          const node = expanded ? this.clusterLayout?.get(id) : this.graph.nodes.get(id);
          const cur = this.nodeEls.get(id);
          if (!node) return;
          Object.assign(node, graphDrag(p0, dx, dy, this.view.k));
          if (expanded) {
            const anchor = this.graph.nodes.get(id);
            anchor.x = node.x / DIPLOMACY_EXPANSION_SCALE;
            anchor.y = node.y / DIPLOMACY_EXPANSION_SCALE;
          }
          if (cur) cur.grp.setAttribute("transform", "translate(" + node.x + " " + node.y + ")");
          for (const { edge } of this.graph.adj.get(id)) { const er = this.edgeEls.get(edge.id); if (er) this.placeEdge(er); }
        } else {
          Object.assign(this.view, graphDrag(v0, dx, dy));
          this.applyTransform();
        }
      };
      const move = (e) => {
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
        moved = true;
        if (id) { this.dragging = true; this.cardEl.classList.remove("is-open"); }
        pending = { dx, dy };
        if (!raf) raf = requestAnimationFrame(apply);   // one update per frame, however fast the pointer goes
      };
      const up = (e) => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        if (raf) { cancelAnimationFrame(raf); apply(); }
        this.dragging = false;
        this.stageEl.classList.remove("is-dragging");
        if (!moved && id && e.type !== "pointercancel") this.choose(id, e);
        else if (moved && id) {
          const node = this.graph.nodes.get(id);
          if (node?.unresolved) return;
          if (node && this.mode === "diplomacy") { node.fixed = true; this.dipPinned.set(id, [node.x, node.y]); }
          else if (node) { node.fixed = true; this.pinned.set(id, [node.x, node.y]); this.savePins(false); }
        }
      };
      this.stageEl.classList.add("is-dragging");
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    }
  }
  WorldGraphView.drawPortrait = drawPortrait;
  return WorldGraphView;
}

// ---------- colour Obsidian's own graph by category ----------
function hexToInt(hex) { return parseInt(String(hex).replace("#", ""), 16); }
function cssHex(name) {
  const probe = document.createElement("span");
  probe.style.color = "var(" + name + ")";
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  const m = /(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(rgb);
  return m ? "#" + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, "0")).join("") : null;
}

function azurWorldGraph(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  plugin.worldGraphPortrait = View.drawPortrait;   // the Local graph draws the same medallions
  const openMode = async (mode, file) => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { mode } });
      }
      const view = leaf.view;
      if (file && view instanceof View) {
        view.scopePath = file.path;
        view.scopeLocked = true;
        view.selected = file.path;
        if (view.mode === mode) view.refresh(true);
      }
      if (view instanceof View) view.setMode(mode);
      await ws.revealLeaf(leaf);
      if (file && view instanceof View) view.dossierEl?.querySelector("button")?.focus();
    } catch (e) { console.error("Lorebook World graph: open failed", e); }
  };
  plugin.addCommand({ id: "open-world-graph", name: "Open the world graph", callback: () => openMode("world") });
  plugin.addCommand({ id: "open-diplomacy-web", name: "Open diplomacy web", callback: () => openMode("diplomacy") });
  const isCharacter = (file) => {
    if (!(file instanceof obsidian.TFile) || !azurPathVisible(file.path)) return false;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    return azurIsEntryFm(fm) && allianceActor(fm.category, fm.faction_type) === "character";
  };
  plugin.addCommand({
    id: "open-character-diplomacy-history",
    name: "Open character's faction history",
    checkCallback: (checking) => {
      const file = app.workspace.getActiveFile();
      if (!isCharacter(file)) return false;
      if (!checking) openMode("diplomacy", file);
      return true;
    },
  });
  plugin.registerEvent(app.workspace.on("file-menu", (menu, file) => {
    if (isCharacter(file)) menu.addItem((item) => item.setTitle("Faction history").setIcon("history").onClick(() => openMode("diplomacy", file)));
  }));

  plugin.addCommand({
    id: "colour-graph",
    name: "Colour the graph by category",
    callback: async () => {
      try {
        const ws = app.workspace;
        let leaf = ws.getLeavesOfType("graph")[0];
        if (!leaf && app.commands && app.commands.executeCommandById) {
          app.commands.executeCommandById("graph:open");
          await new Promise((r) => setTimeout(r, 600));
          leaf = ws.getLeavesOfType("graph")[0];
        }
        const engine = leaf && leaf.view && leaf.view.dataEngine;
        if (!engine || typeof engine.getOptions !== "function" || typeof engine.setOptions !== "function") {
          new obsidian.Notice("Open Obsidian's graph view first, then run this command again.");
          return;
        }
        const entries = [];
        for (const f of app.vault.getMarkdownFiles()) {
          const c = app.metadataCache.getFileCache(f), fm = c && c.frontmatter;
          if (azurIsEntryFm(fm) && azurFmVisible(fm)) entries.push(flat(fm.category)[0] || "");
        }
        const cats = Array.from(new Set(entries.filter(Boolean))).sort();
        const groups = cats.map((c) => {
          const hex = cssHex(catColourVar(c, cats));
          return hex ? { query: "[category:" + c + "]", color: { a: 1, rgb: hexToInt(hex) } } : null;
        }).filter(Boolean);
        const opts = engine.getOptions();
        const mine = (g) => /^\[category:/.test(String(g && g.query));
        opts.colorGroups = groups.concat((opts.colorGroups || []).filter((g) => !mine(g)));
        engine.setOptions(opts);
        new obsidian.Notice("Coloured the graph: " + groups.length + " categories. Your own colour groups were kept.");
      } catch (e) { console.error("Lorebook: graph colours failed", e); new obsidian.Notice("Could not colour the graph: " + e.message); }
    },
  });
}

azurWorldGraph.helpers = { ...graphModel, tidyLayout, VIEW_TYPE };

module.exports = { azurWorldGraph };

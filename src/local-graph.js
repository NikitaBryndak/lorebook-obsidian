"use strict";

const { azurBroadcastFocus, azurFocusLink, azurLinkedFocus } = require("./focus-link");
const { azurRelations } = require("./relations-wheel");
const { moodColourOf } = require("./mood-board");
const { azurFmVisible, azurPathVisible } = require("./privacy-model");
const { azurIsEntryFm, azurScope } = require("./world-scope");
const { azurFoldViewHeader } = require("./view-controls");
const { KIND_PRIORITY, buildWorldGraph, catColourVar, flat, hash, threadWords } = require("./world-graph-model");

// ---------- Local graph: one entry at the centre, every tie around it ----------
// A second picture of the world next to the World graph. The entry in focus sits in the middle with each entry it is
// tied to around it, the ties drawn as soft curves in the relation colours and named on small labels. Entries one step
// further out stand back as pale ghosts. Choose a portrait and the picture glides to it: the new centre moves to the
// middle, its circle of ties settles around it, and the rest drifts away. Left alone, everything still sways a little.
// Display only: it reads the entries and never writes to a note.
const VIEW_TYPE = "azur-localgraph";
const BASE = 56;                               // portraits are drawn at this size and scaled for their place
const SCALE = { centre: 1.5, ring1: 0.86, ring2: 0.6 };
const AMP = { centre: 2.2, ring1: 6.5, ring2: 9 };   // how far each sways when left alone, in pixels
const MAX_GHOSTS = 24;

// ---------- layout (pure: the tests use it) ----------

const kindRank = (kind) => { const i = KIND_PRIORITY.indexOf(kind); return i < 0 ? KIND_PRIORITY.length : i; };

// The entries tied to `centre`, grouped by the kind of tie, then the next circle of entries (those tied to them).
// Returns positions on a circle: ring one near the centre, ring two further out. x and y are in picture pixels.
function localLayout(graph, centre, { reach = 2, aspect = 1 } = {}) {
  const nodes = graph.nodes;
  if (!nodes.has(centre)) return { nodes: [], edges: [], radius: 0 };
  const near = new Map();
  for (const { to, edge } of graph.adj.get(centre) || []) {
    if (to === centre) continue;
    const have = near.get(to);
    if (!have || kindRank(edge.kind) < kindRank(have.kind)) near.set(to, edge);
  }
  const name = (id) => String(nodes.get(id)?.name || "");
  const ring1 = [...near.keys()].sort((a, b) => kindRank(near.get(a).kind) - kindRank(near.get(b).kind) || name(a).localeCompare(name(b)));
  const n = ring1.length;
  const base = Math.max(190, Math.min(330, 150 + n * 12));
  const out = [{ id: centre, tier: "centre", x: 0, y: 0 }];
  const angleOf = new Map();
  ring1.forEach((id, i) => {
    const a = -Math.PI / 2 + ((i + 0.5) / n) * Math.PI * 2;
    angleOf.set(id, a);
    // with many ties the ring is staggered so names never sit on top of each other
    const r = n > 9 ? base * (i % 2 ? 1.16 : 0.9) : base;
    out.push({ id, tier: "ring1", x: Math.cos(a) * r, y: Math.sin(a) * r, angle: a, r });
  });
  let outer = base * (n > 9 ? 1.16 : 1);
  if (reach >= 2 && n) {
    const score = new Map();
    for (const id of ring1) for (const { to } of graph.adj.get(id) || []) {
      if (to === centre || near.has(to)) continue;
      const s = score.get(to) || { count: 0, dx: 0, dy: 0 };
      s.count++; s.dx += Math.cos(angleOf.get(id)); s.dy += Math.sin(angleOf.get(id));
      score.set(to, s);
    }
    const limit = n > 20 ? 14 : MAX_GHOSTS;
    const ghosts = [...score.entries()]
      .sort((a, b) => b[1].count - a[1].count || name(a[0]).localeCompare(name(b[0])))
      .slice(0, limit)
      .map(([id, s]) => ({ id, angle: Math.atan2(s.dy, s.dx) || hash(id) * 6.28 }))
      .sort((a, b) => a.angle - b.angle);
    const R = outer + 150, gap = Math.min(Math.PI * 2 / Math.max(1, ghosts.length), (BASE * SCALE.ring2 + 54) / R);
    // push neighbours apart on the circle until none overlap
    for (let pass = 0; pass < 40 && ghosts.length > 1; pass++) {
      let moved = false;
      for (let i = 0; i < ghosts.length; i++) {
        const a = ghosts[i], b = ghosts[(i + 1) % ghosts.length];
        let d = b.angle - a.angle; if (i === ghosts.length - 1) d += Math.PI * 2;
        if (d < gap) { const push = (gap - d) / 2; a.angle -= push; b.angle += push; moved = true; }
      }
      if (!moved) break;
    }
    ghosts.forEach((g, i) => {
      const r = R + (i % 2 ? 36 : 0);
      out.push({ id: g.id, tier: "ring2", x: Math.cos(g.angle) * r, y: Math.sin(g.angle) * r, angle: g.angle, r });
    });
    outer = R + 36;
  }
  // a wide stage gets a wide picture
  const sx = Math.max(1, Math.min(1.7, aspect));
  for (const p of out) p.x *= sx;
  const shown = new Set(out.map((p) => p.id));
  const tierOf = new Map(out.map((p) => [p.id, p.tier]));
  const edges = [];
  for (const e of graph.edges) {
    if (!shown.has(e.a) || !shown.has(e.b)) continue;
    const ta = tierOf.get(e.a), tb = tierOf.get(e.b);
    if (ta === "ring2" && tb === "ring2") continue;
    const tier = ta === "centre" || tb === "centre" ? "centre" : ta === "ring2" || tb === "ring2" ? "ghost" : "cross";
    edges.push({ edge: e, tier });
  }
  return { nodes: out, edges, radius: outer, aspect: sx };
}

// the entry to start from: the one open, else the best connected character, else the best connected entry
function defaultFocus(graph, openPath) {
  if (openPath && graph.nodes.has(openPath)) return openPath;
  let best = null;
  for (const n of graph.nodes.values()) {
    if (n.unresolved || !n.degree) continue;
    const score = n.degree + (/character/i.test(n.category) ? 1000 : 0);
    if (!best || score > best.score || (score === best.score && n.name < best.node.name)) best = { node: n, score };
  }
  return best ? best.node.id : "";
}

// ---------- small pure helpers for the view (the tests use them) ----------

// The entry and every entry tied to it: what lights up when a portrait is pointed at. Built once per pointing, so a hub with
// hundreds of ties costs hundreds of lookups, not hundreds of ties for each of hundreds of portraits.
function neighbourSet(graph, id) {
  const set = new Set([id]);
  for (const { to } of graph.adj.get(id) || []) set.add(to);
  return set;
}

// What the graph reads from a note: its front matter (`position` only says where the block sits in the file).
// "" when it cannot be written out, which never equals a real signature.
function fmSignature(fm) {
  try {
    const copy = { ...fm };
    delete copy.position;
    return JSON.stringify(copy);
  } catch (e) { return ""; }
}
// The signature of a note as the graph sees it, or null when the note is not part of the picture at all
function entrySignature(path, fm, inScope) {
  return inScope(path) && azurIsEntryFm(fm) && azurFmVisible(fm) ? fmSignature(fm) : null;
}
// Whether a changed note changes the picture: only when it joins it, leaves it or its front matter differs.
// Typing in the body of a note, the commonest change by far, leaves the graph as it was.
const changeMatters = (before, after) => (before ?? null) !== (after ?? null) || before === "" || after === "";

// Which drawn portraits a freshly measured picture (the key is the path of the image file) can change. A portrait with
// dated pictures may show any of them, so it is drawn again for any key; one with no picture never is.
// "*" in the keys stands for a picture nobody could name: every portrait with a picture is drawn again.
function portraitNeedsRedraw(rec, keys) {
  if (!keys.size) return false;
  if (rec.dated) return true;
  return !!rec.imageKey && (keys.has("*") || keys.has(rec.imageKey));
}

// The thread between two portraits and where its label sits. a and b: { x, y, dx, dy, s } (place, sway, scale);
// bend: the thread's own bend; phase: its sway phase; fromCentre: how far along it the label sits, counted from the
// middle. Writes into `out` (so the frame loop allocates nothing) and returns it.
function threadGeometry(a, b, bend, phase, t, sway, fromCentre, out = {}) {
  const x1 = a.x + a.dx, y1 = a.y + a.dy, x2 = b.x + b.dx, y2 = b.y + b.dy;
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
  const ra = BASE / 2 * a.s + 6, rb = BASE / 2 * b.s + 6;
  const bow = (bend * 0.16 + Math.sin(t * 0.5 + phase) * 0.02 * sway) * len;
  const cx = (x1 + x2) / 2 + nx * bow, cy = (y1 + y2) / 2 + ny * bow;
  // the thread leaves each portrait on the way to the bend, so it stops at the frame
  const ua = Math.hypot(cx - x1, cy - y1) || 1, ub = Math.hypot(cx - x2, cy - y2) || 1;
  const sx = x1 + (cx - x1) / ua * ra, sy = y1 + (cy - y1) / ua * ra;
  const ex = x2 + (cx - x2) / ub * rb, ey = y2 + (cy - y2) / ub * rb;
  const u = 1 - fromCentre;
  out.sx = sx; out.sy = sy; out.cx = cx; out.cy = cy; out.ex = ex; out.ey = ey;
  out.lx = u * u * sx + 2 * u * fromCentre * cx + fromCentre * fromCentre * ex;
  out.ly = u * u * sy + 2 * u * fromCentre * cy + fromCentre * fromCentre * ey;
  return out;
}

// A value one step nearer its target. Within `eps` of it, it lands on the target, so a picture that has come to rest
// stops asking for frames.
function approach(cur, target, f, eps) {
  const next = cur + (target - cur) * f;
  return Math.abs(target - next) <= eps ? target : next;
}

const DENSE = 90;                  // above this many drawn portraits the picture is "dense": see the frame loop

// ---------- the view ----------

function defineView(plugin, drawPortrait) {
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
  const summaries = new Map();
  const motionAllowed = () => {
    try {
      if (document.body.classList.contains("lb2-still")) return false;
      return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) { return true; }
  };
  let datalistSeq = 0;

  class LocalGraphView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.graph = null;
      this.focus = "";
      this.reach = 2;
      this.follow = true;
      this.drift = !(plugin.settings && plugin.settings.localGraphDrift === false);
      this.history = [];
      this.nodeRecs = new Map();
      this.edgeRecs = new Map();
      this.cam = { x: 0, y: 0, k: 1 };
      this.camT = { x: 0, y: 0, k: 1 };
      this.manual = false;
      this.driftNow = 0;
      this.hot = "";
      this.last = 0;
      this.raf = 0;
      this.visible = true;                 // on screen (the leaf is the one showing, the window is not minimised)
      this.dirty = false;                  // the notes changed while the picture was out of sight
      this.size = null;                    // the stage as last measured, so the frame loop never has to ask
      this.sigs = new Map();               // path -> what the graph read from the note when it was last built
      this.focusKeys = new Set();          // pictures measured since the portraits were last drawn again
      this.camStr = "";
      this.lastWork = 0;
      this.gliding = false;
      this.closed = false;
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Local graph"; }
    getIcon() { return "target"; }
    getState() { return { ...super.getState?.(), focus: this.focus, reach: this.reach }; }
    async setState(state, result) {
      if (state && typeof state.reach === "number") this.reach = state.reach >= 2 ? 2 : 1;
      if (state && typeof state.focus === "string" && state.focus) {
        if (this.graph) this.setFocus(state.focus, { quiet: true }); else this.pendingFocus = state.focus;
      }
      if (super.setState) await super.setState(state, result);
    }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-wg", "azur-lg");
      const bar = root.createEl("header", { cls: "azur-wg-toolbar azur-view-bar" });
      bar.createEl("h2", { cls: "azur-wg-title azur-view-title", text: "Local graph" });
      const listId = "azur-lg-names-" + (++datalistSeq);
      this.searchEl = bar.createEl("input", { cls: "azur-wg-search", type: "search", attr: { placeholder: "Find a name", "aria-label": "Choose the entry to centre", list: listId } });
      this.namesEl = bar.createEl("datalist", { attr: { id: listId } });
      const pick = () => {
        const q = this.searchEl.value.trim().toLowerCase();
        if (!q || !this.graph) return;
        const all = [...this.graph.nodes.values()].filter((n) => !n.unresolved);
        const hit = all.find((n) => n.name.toLowerCase() === q) || all.find((n) => n.name.toLowerCase().startsWith(q)) || all.find((n) => n.name.toLowerCase().includes(q));
        if (hit) { this.setFocus(hit.id); this.searchEl.value = ""; this.searchEl.blur(); }
      };
      this.searchEl.addEventListener("change", pick);
      this.searchEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter") pick(); });
      const btn = (text, fn, label, parent) => {
        const b = (parent || bar).createEl("button", { cls: "azur-wg-btn", text, attr: { type: "button" } });
        if (label) b.setAttribute("aria-label", label);
        b.addEventListener("click", fn);
        return b;
      };
      this.backBtn = btn("Back", () => this.goBack(), "Return to the entry that was in the middle before");
      this.reachBtn = btn("", () => { this.reach = this.reach >= 2 ? 1 : 2; this.syncButtons(); this.relayout(); this.save(); }, "Show the entries one step further out as pale ghosts, or only the direct ties");
      this.driftBtn = btn("Drift", () => {
        this.drift = !this.drift;
        if (plugin.settings) { plugin.settings.localGraphDrift = this.drift; if (plugin.saveSettings) plugin.saveSettings(); }
        this.syncButtons();
        this.wake();
      }, "Let the picture sway gently when you are not touching it");
      this.followBtn = btn("Follow note", () => { this.follow = !this.follow; this.syncButtons(); }, "Move to the entry you open in a tab");
      // Shared focus: a character chosen in another view comes to the middle here, and a portrait chosen here is told to them.
      this.stopLink = azurFocusLink(this, plugin, { id: "local", toolbar: bar, cls: "azur-wg-btn", onFocus: (f) => this.onSharedFocus(f) });
      const zg = bar.createDiv({ cls: "azur-wg-zoomgroup" });
      btn("Centre", () => this.recentre(), "Return to the middle and fit the picture", zg);
      btn("−", () => this.zoomStep(1 / 1.25), "Zoom out", zg).classList.add("azur-wg-zoom");
      btn("+", () => this.zoomStep(1.25), "Zoom in", zg).classList.add("azur-wg-zoom");

      this.stageEl = root.createDiv({ cls: "azur-wg-stage" });
      this.svgEl = svg(null, "svg", { class: "azur-wg-svg azur-lg-svg", width: "100%", height: "100%" });
      this.stageEl.appendChild(this.svgEl);
      this.worldEl = svg(this.svgEl, "g", { class: "azur-wg-world azur-lg-world" });
      this.edgesEl = svg(this.worldEl, "g", { class: "azur-wg-edges" });
      this.nodesEl = svg(this.worldEl, "g", { class: "azur-wg-nodes" });
      this.cardEl = this.stageEl.createDiv({ cls: "azur-wg-card azur-lg-card is-open" });
      this.legendEl = this.stageEl.createDiv({ cls: "azur-wg-legend azur-lg-legend", attr: { "aria-hidden": "true" } });
      this.emptyEl = this.stageEl.createDiv({ cls: "azur-wg-empty" });
      azurFoldViewHeader(this, plugin, root, bar, { panels: [this.cardEl, this.legendEl] });

      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(() => {
          const w = this.stageEl.clientWidth, h = this.stageEl.clientHeight, was = this.size;
          this.size = { w, h };
          if (!w || !h) return;                                   // hidden: the picture is laid out again when it is shown
          this.wake();
          if (was && was.w === w && was.h === h) return;
          clearTimeout(this.sizeTimer); this.sizeTimer = setTimeout(() => this.relayout(), 120);
        });
        ro.observe(this.stageEl);
        this.register(() => ro.disconnect());
      }
      // Nothing moves while the leaf is behind another tab or the window is hidden: the frame loop sleeps and wakes here.
      if (typeof IntersectionObserver !== "undefined") {
        const io = new IntersectionObserver((list) => {
          const now = list[list.length - 1].isIntersecting;
          if (now === this.visible) return;
          this.visible = now;
          if (!now) return;
          if (this.dirty) { this.dirty = false; this.rebuild(false); }
          this.wake();
        });
        io.observe(this.stageEl);
        this.register(() => io.disconnect());
      }
      this.registerDomEvent(this.containerEl.ownerDocument, "visibilitychange", () => this.wake());
      try {
        // the look or the system turning motion on while the picture is at rest
        const mo = new MutationObserver(() => this.wake());
        mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
        this.register(() => mo.disconnect());
        const mq = window.matchMedia("(prefers-reduced-motion: reduce)"), onMotion = () => this.wake();
        if (mq.addEventListener) { mq.addEventListener("change", onMotion); this.register(() => mq.removeEventListener("change", onMotion)); }
      } catch (e) { /* the picture still wakes on every other change */ }
      this.registerDomEvent(this.svgEl, "wheel", (ev) => {
        ev.preventDefault();
        this.zoomAt(Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)), ev.clientX, ev.clientY);
      }, { passive: false });
      this.registerDomEvent(this.svgEl, "pointerdown", (ev) => this.onDown(ev));
      this.registerEvent(app.metadataCache.on("changed", (file, data, cache) => this.onNoteChanged(file, cache)));
      // a picture, a PDF or any other file that is not a note cannot change the graph; a folder moving can
      const onFile = (file) => { if (!(file && typeof file.extension === "string" && file.extension !== "md")) this.rebuildSoon(); };
      this.registerEvent(app.vault.on("delete", onFile));
      this.registerEvent(app.vault.on("rename", onFile));
      this.registerEvent(app.workspace.on("file-open", (file) => {
        if (this.follow && file && this.graph && file.path !== this.focus && this.graph.nodes.has(file.path)) this.setFocus(file.path, { quiet: true });
      }));
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") this.register(af.onChange((key) => { this.focusKeys.add(key ? String(key) : "*"); clearTimeout(this.focusTimer); this.focusTimer = setTimeout(() => this.redraw(), 500); }));
      } catch (e) { console.error("Lorebook Local graph: focus listener failed", e); }
      this.syncButtons();
      this.rebuild(true);
      this.onSharedFocus({ path: azurLinkedFocus(plugin) });
      this.tickBound = (now) => this.tick(now);
      this.wake();
    }
    async onClose() {
      this.closed = true;
      cancelAnimationFrame(this.raf); this.raf = 0;
      clearTimeout(this.timer); clearTimeout(this.sizeTimer); clearTimeout(this.focusTimer);
      if (this.stopLink) { this.stopLink(); this.stopLink = null; }
    }

    // A character chosen in another view (or a note opened) while the views are linked: the camera glides to them.
    // Anything that is not a character, or is not in this picture, is left alone.
    onSharedFocus({ path }) {
      const node = this.graph && this.graph.nodes.get(path);
      if (node?.actor !== "character" || path === this.focus) return;
      this.setFocus(path, { quiet: true });
    }

    syncButtons() {
      this.reachBtn.setText(this.reach >= 2 ? "Circles: 2" : "Circles: 1");
      for (const [b, on] of [[this.driftBtn, this.drift], [this.followBtn, this.follow]]) {
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", String(on));
      }
      this.backBtn.disabled = !this.history.length;
    }
    save() { try { app.workspace.requestSaveLayout?.(); } catch (e) { /* the choice is kept for this session */ } }

    // ----- data -----
    // A note changed. Only a note that is, becomes or stops being an entry, or whose front matter differs from what the
    // graph last read, can change the picture; typing in the body of any note (the commonest change by far) cannot.
    onNoteChanged(file, cache) {
      if (!this.graph || !file) { this.rebuildSoon(); return; }
      const open = app.workspace.getActiveFile();
      const fm = (cache && cache.frontmatter) || app.metadataCache.getFileCache(file)?.frontmatter;
      const now = entrySignature(file.path, fm, azurScope(plugin.settings, this.focus || (open && open.path) || ""));
      if (changeMatters(this.sigs.get(file.path), now)) this.rebuildSoon();
    }
    rebuildSoon() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (this.closed) return;
        if (!this.visible) { this.dirty = true; return; }   // drawn again when the picture is next seen
        this.rebuild(false);
      }, 900);
    }
    rebuild(first) {
      const open = app.workspace.getActiveFile();
      const scope = azurScope(plugin.settings, this.focus || (open && open.path) || "");
      const entries = [], sigs = new Map();
      for (const file of app.vault.getMarkdownFiles()) {
        if (!scope(file.path)) continue;
        const c = app.metadataCache.getFileCache(file), fm = c && c.frontmatter;
        if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) continue;
        entries.push({ path: file.path, name: file.basename, category: catOf(fm), type: String(fm.type || ""), fm });
        sigs.set(file.path, fmSignature(fm));
      }
      this.sigs = sigs;
      this.graph = buildWorldGraph(entries, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path, { showUnresolved: false });
      this.cats = [...new Set([...this.graph.nodes.values()].map((n) => n.category))].sort();
      // the list of names behind the search box only when it is not the one already there
      const names = [...this.graph.nodes.values()].map((n) => n.name).sort((a, b) => a.localeCompare(b));
      const listed = names.join("\u0000");
      if (listed !== this.namesKey) {
        this.namesKey = listed;
        this.namesEl.replaceChildren(...names.map((name) => { const o = document.createElement("option"); o.value = name; return o; }));
      }
      if (first) {
        const want = this.pendingFocus || (open && open.extension === "md" ? open.path : "");
        this.pendingFocus = "";
        this.focus = defaultFocus(this.graph, want);
      } else if (!this.graph.nodes.has(this.focus)) this.focus = defaultFocus(this.graph, "");
      this.relayout(first ? "spawn" : false);
      this.renderCard();
    }
    stageSize() { const s = this.size; return { w: (s && s.w) || this.stageEl.clientWidth || 800, h: (s && s.h) || this.stageEl.clientHeight || 600 }; }
    redraw() {
      // pictures were measured: the portraits that show one of them are drawn again, in place, and no others
      const keys = this.focusKeys;
      this.focusKeys = new Set();
      for (const rec of this.nodeRecs.values()) if (portraitNeedsRedraw(rec, keys)) this.fillPic(rec);
    }

    // ----- layout and the glide from one centre to the next -----
    // from: the id of the entry that was in the middle (new entries come out of it), "spawn" for the first drawing
    relayout(from) {
      if (!this.graph) return;
      const { w, h } = this.stageSize();
      const layout = localLayout(this.graph, this.focus, { reach: this.reach, aspect: w / h });
      // The picture lives in one world: the entry that becomes the middle is where it already was, so the camera pans to it
      // while what is now further than two steps fades out where it stands and what came within two steps fades in.
      if (!this.origin) this.origin = { x: 0, y: 0 };
      if (from && from !== "spawn") {
        const was = this.nodeRecs.get(this.focus);
        if (was) this.origin = { x: was.tx, y: was.ty };
      }
      const o = this.origin;
      for (const p of layout.nodes) { p.x += o.x; p.y += o.y; }
      this.layout = layout;
      this.emptyEl.toggleClass("is-on", !layout.nodes.length);
      this.emptyEl.setText(this.graph.nodes.size ? "Nothing to show for this entry." : "No entries yet. Add relations such as allies, enemies, parents or lovers to your entries and they appear here.");
      const keep = new Set();
      let order = 0;
      for (const p of layout.nodes) {
        keep.add(p.id);
        let rec = this.nodeRecs.get(p.id);
        const fresh = !rec;
        if (fresh) {
          rec = this.makeNode(this.graph.nodes.get(p.id));
          const at = from === "spawn" ? { x: o.x + (p.x - o.x) * 0.25, y: o.y + (p.y - o.y) * 0.25 } : { x: o.x, y: o.y };
          rec.x = at.x; rec.y = at.y;
          rec.op = 0; rec.s = (SCALE[p.tier] || 1) * 0.4;
          rec.delay = from ? Math.min(0.5, 0.05 + order * 0.03) : 0;
          order++;
        }
        rec.leaving = false;
        rec.tier = p.tier; rec.tx = p.x; rec.ty = p.y;
        rec.tscale = SCALE[p.tier];
        if (p.tier === "ring1") rec.tscale = SCALE.ring1 + Math.min(0.2, (rec.node.degree || 0) * 0.015);
        rec.top = p.tier === "ring2" ? 0.5 : 1;
        rec.amp = AMP[p.tier];
        rec.body.classList.toggle("is-centre", p.tier === "centre");
        rec.body.classList.toggle("is-ghost", p.tier === "ring2");
        if (fresh) this.nodesEl.appendChild(rec.outer);
      }
      const centre = this.nodeRecs.get(this.focus);
      for (const [id, rec] of this.nodeRecs) {
        if (keep.has(id)) continue;
        rec.leaving = true; rec.top = 0;
      }
      const edgeKeep = new Set();
      for (const { edge, tier } of layout.edges) {
        edgeKeep.add(edge.id);
        let rec = this.edgeRecs.get(edge.id);
        if (!rec) { rec = this.makeEdge(edge); this.edgesEl.appendChild(rec.grp); }
        rec.leaving = false; rec.tier = tier;
        rec.top = tier === "centre" ? 1 : tier === "cross" ? 0.55 : 0.28;
        rec.grp.classList.toggle("is-cross", tier === "cross");
        rec.grp.classList.toggle("is-ghost", tier === "ghost");
        if (rec.label) rec.label.style.display = tier === "centre" ? "" : "none";
      }
      for (const [id, rec] of this.edgeRecs) if (!edgeKeep.has(id)) { rec.leaving = true; rec.top = 0; }
      const centreEdges = layout.edges.filter((x) => x.tier === "centre").length;
      this.svgEl.classList.toggle("show-labels", centreEdges <= 9);
      this.svgEl.classList.toggle("labels-hot", centreEdges > 9);
      this.svgEl.classList.toggle("is-dense", layout.nodes.length > DENSE);
      this.paintLegend(layout);
      // the camera: fit the whole circle, and keep a hand-made zoom until another entry is chosen
      const R = (layout.radius || 200) + 70;
      const k = Math.max(0.3, Math.min(1.15, Math.min(w / (2 * R * (layout.aspect || 1)), h / (2 * R))));
      if (!this.manual || from) { this.camT = { x: -o.x * k, y: -o.y * k, k }; if (from) this.manual = false; }
      if (from === "spawn") this.cam = { x: -o.x * k * 0.8, y: -o.y * k * 0.8, k: k * 0.8 };
      this.focusRec = centre;
      this.syncButtons();
      this.wake();
    }

    setFocus(id, { quiet } = {}) {
      if (!this.graph || !this.graph.nodes.has(id) || id === this.focus) return;
      const previous = this.focus;
      if (previous) { this.history.push(previous); if (this.history.length > 40) this.history.shift(); }
      this.focus = id;
      this.hot = ""; this.setHot("");
      this.manual = false;
      this.relayout(previous || "spawn");
      this.renderCard();
      this.save();
      if (!quiet && this.graph.nodes.get(id).actor === "character") azurBroadcastFocus(plugin, id, "local");
    }
    goBack() {
      while (this.history.length) {
        const id = this.history.pop();
        if (this.graph.nodes.has(id)) {
          const previous = this.focus;
          this.focus = id; this.manual = false;
          this.relayout(previous);
          this.renderCard();
          this.save();
          if (this.graph.nodes.get(id).actor === "character") azurBroadcastFocus(plugin, id, "local");
          break;
        }
      }
      this.syncButtons();
    }
    recentre() { this.manual = false; this.relayout(this.focus); }

    // ----- drawing the parts -----
    makeNode(node) {
      const outer = svg(null, "g", { class: "azur-lg-slot", opacity: "0" });
      const body = svg(outer, "g", { class: "azur-wg-node azur-lg-node", tabindex: "0", role: "button", "aria-label": node.name });
      body.style.setProperty("--wgc", "var(" + catColourVar(node.category, this.cats) + ")");
      const chosen = moodColourOf(node.fm);   // the colour picked on the entry's mood board
      if (chosen) body.style.setProperty("--wgc", chosen);
      const pic = svg(body, "g", { class: "azur-lg-pic" });
      const label = svg(body, "text", { class: "azur-wg-label azur-lg-label", x: 0, y: BASE / 2 + 16, "text-anchor": "middle" }, node.name);
      const rec = { id: node.id, node, outer, body, pic, label, x: 0, y: 0, tx: 0, ty: 0, s: 1, tscale: 1, op: 0, top: 1, delay: 0, amp: 5,
        ph: [hash(node.id + "a") * 6.283, hash(node.id + "b") * 6.283], w: [0.35 + hash(node.id + "c") * 0.4, 0.7 + hash(node.id + "d") * 0.6], hover: false, leaving: false };
      this.fillPic(rec);
      body.addEventListener("pointerenter", () => { rec.hover = true; this.setHot(rec.id); this.wake(); });
      body.addEventListener("pointerleave", () => { rec.hover = false; this.setHot(""); this.wake(); });
      body.addEventListener("focus", () => this.setHot(rec.id));
      body.addEventListener("blur", () => this.setHot(""));
      body.addEventListener("click", (ev) => {
        if (this.dragged) return;
        ev.stopPropagation();
        if (rec.id === this.focus) this.openNote(rec.id); else this.setFocus(rec.id);
      });
      body.addEventListener("dblclick", (ev) => { ev.stopPropagation(); this.openNote(rec.id, ev.ctrlKey || ev.metaKey); });
      body.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); if (ev.shiftKey || rec.id === this.focus) this.openNote(rec.id); else this.setFocus(rec.id); }
      });
      this.nodeRecs.set(node.id, rec);
      return rec;
    }
    fillPic(rec) {
      // which picture this portrait shows, so that a picture measured later draws only the portraits that use it
      let key = "";
      try { key = String(plugin.azurFocus?.imageFileFor?.(rec.node.fm, rec.node.id)?.path || ""); } catch (e) { /* drawn again for any picture */ }
      rec.imageKey = key; rec.dated = !!(rec.node.fm && rec.node.fm.dated_images);
      rec.pic.replaceChildren();
      const h = BASE / 2;
      svg(rec.pic, "rect", { class: "azur-wg-frame", x: -h - 3, y: -h - 3, width: BASE + 6, height: BASE + 6 });
      if (drawPortrait) drawPortrait(rec.pic, rec.node, BASE, -h, -h, null, null);
      svg(rec.pic, "rect", { class: "azur-wg-edge-line", x: -h, y: -h, width: BASE, height: BASE });
    }
    makeEdge(edge) {
      const grp = svg(null, "g", { class: "azur-wg-edge azur-lg-edge azur-relations-k-" + edge.kind, opacity: "0" });
      const a = this.graph.nodes.get(edge.a), b = this.graph.nodes.get(edge.b);
      svg(grp, "title", {}, a.name + " and " + b.name + ": " + threadWords(edge).join(", "));
      const style = ["allies", "spouses", "partners", "lovers"].find((x) => (edge.ties || []).some((t) => t.key === x)) || "";
      const line = svg(grp, "path", { class: "azur-wg-thread azur-relations-line azur-relations-k-" + edge.kind + (style ? " is-" + style : "") });
      let label = null, text = null, box = null;
      const words = threadWords(edge).join(" · ");
      if (words) {
        label = svg(grp, "g", { class: "azur-wg-elabel" });
        const w = Math.round(words.length * 5.6 + 12);
        box = svg(label, "rect", { x: -w / 2, y: -8, width: w, height: 16 });
        text = svg(label, "text", { "text-anchor": "middle", y: 3.5 }, words);
      }
      const rec = { id: edge.id, edge, grp, line, label, op: 0, top: 1, leaving: false, bend: (hash(edge.id) - 0.5) * 2, ph: hash(edge.id + "p") * 6.283,
        along: 0.4 + hash(edge.id + "t") * 0.2 };
      this.edgeRecs.set(edge.id, rec);
      return rec;
    }
    paintLegend(layout) {
      const used = new Set(layout.edges.filter((x) => x.tier === "centre").flatMap((x) => x.edge.kinds));
      this.legendEl.replaceChildren();
      for (const k of azurRelations.helpers.radioKinds) {
        if (!used.has(k.id)) continue;
        const item = this.legendEl.createSpan({ cls: "azur-wg-legend-item azur-relations-k-" + k.id });
        item.createSpan({ cls: "azur-wg-legend-sw" });
        item.createSpan({ text: k.label });
      }
      this.legendEl.createSpan({ cls: "azur-lg-hint", text: "Choose a portrait to bring it to the middle." });
    }

    setHot(id) {
      this.hot = id;
      this.svgEl.classList.toggle("has-hot", !!id);
      const next = id ? neighbourSet(this.graph, id) : null;
      for (const [nid, rec] of this.nodeRecs) rec.body.classList.toggle("is-hot", !!next && next.has(nid));
      for (const rec of this.edgeRecs.values()) rec.grp.classList.toggle("is-hot", !!id && (rec.edge.a === id || rec.edge.b === id));
    }

    // ----- the focus card, top right -----
    renderCard() {
      const c = this.cardEl, n = this.graph && this.graph.nodes.get(this.focus);
      c.empty();
      if (!n) { c.addClass("is-off"); return; }
      c.removeClass("is-off");
      c.createDiv({ cls: "azur-lg-eyebrow", text: "In focus" });
      c.createDiv({ cls: "azur-wg-cardname", text: n.name });
      const when = [flat(n.fm.start)[0], flat(n.fm.end)[0]].filter(Boolean).join(" to ");
      c.createDiv({ cls: "azur-wg-cardcat", text: [n.category || n.type, when].filter(Boolean).join(" · ") });
      const ties = this.layout ? this.layout.edges.filter((x) => x.tier === "centre").length : 0;
      const ghosts = this.layout ? this.layout.nodes.filter((p) => p.tier === "ring2").length : 0;
      c.createDiv({ cls: "azur-wg-cardcount", text: ties + (ties === 1 ? " tie" : " ties") + (ghosts ? ", " + ghosts + " more one step out" : "") });
      const sum = c.createDiv({ cls: "azur-wg-cardsum" });
      const link = c.createEl("button", { cls: "azur-lg-open", text: "Open the page", attr: { type: "button" } });
      link.addEventListener("click", () => this.openNote(n.id));
      const id = n.id;
      const set = (t) => { if (this.focus === id) sum.setText(t); };
      if (summaries.has(id)) { set(summaries.get(id)); return; }
      const file = app.vault.getAbstractFileByPath(id);
      if (!(file instanceof obsidian.TFile)) return;
      app.vault.cachedRead(file).then((md) => {
        const s = azurRelations.helpers.firstSentence(azurRelations.helpers.extractSummary(md), 200) || "";
        summaries.set(id, s); set(s);
      }).catch(() => {});
    }
    openNote(id, newLeaf = false) {
      if (!id || !azurPathVisible(id)) return;
      const file = app.vault.getAbstractFileByPath(id);
      if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
      const ws = app.workspace, leaf = ws.getLeaf(newLeaf);
      (leaf === this.leaf ? ws.getLeaf("tab") : leaf).openFile(file).catch((e) => console.error("Lorebook Local graph: open failed", e));
    }

    // ----- the camera -----
    applyCamera() {
      const { w, h } = this.stageSize();
      const str = "translate(" + (w / 2 + this.cam.x) + " " + (h / 2 + this.cam.y) + ") scale(" + this.cam.k + ")";
      if (str !== this.camStr) { this.camStr = str; this.worldEl.setAttribute("transform", str); }
    }
    zoomAt(f, cx, cy) {
      const r = this.svgEl.getBoundingClientRect();
      const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      const k = Math.max(0.2, Math.min(3, this.camT.k * f)), ratio = k / this.camT.k;
      this.camT = { k, x: px - (px - this.camT.x) * ratio, y: py - (py - this.camT.y) * ratio };
      this.manual = true;
      this.wake();
    }
    zoomStep(f) { const r = this.svgEl.getBoundingClientRect(); this.zoomAt(f, r.left + r.width / 2, r.top + r.height / 2); }
    onDown(ev) {
      if (ev.button !== 0) return;
      const start = { x: ev.clientX, y: ev.clientY, cx: this.camT.x, cy: this.camT.y };
      this.dragged = false;
      const move = (e) => {
        const dx = e.clientX - start.x, dy = e.clientY - start.y;
        if (!this.dragged && Math.hypot(dx, dy) < 4) return;
        if (!this.dragged) { this.dragged = true; this.stageEl.classList.add("is-dragging"); }
        this.camT = { ...this.camT, x: start.cx + dx, y: start.cy + dy };
        this.cam = { ...this.cam, x: this.camT.x, y: this.camT.y };
        this.manual = true;
        this.wake();
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        this.stageEl.classList.remove("is-dragging");
        setTimeout(() => { this.dragged = false; }, 0);
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    }

    // ----- the frame loop: glide towards the targets, then sway -----
    // The loop runs only while something moves: a glide, a fade, a hover, the sway of drift, or a camera on its way. Once
    // everything has come to rest (drift off, or the look asks for no motion) no frame is requested at all, and the same
    // while the leaf is behind another tab or the window is hidden. wake() starts it again; every change that moves
    // something calls it. Values are written to the page only when they differ from what is already there.
    isShown() {
      if (this.closed || !this.svgEl || !this.containerEl || !this.containerEl.isConnected) return false;
      if (!this.visible || this.containerEl.ownerDocument.hidden) return false;
      return this.size ? this.size.w > 0 : this.svgEl.clientWidth > 0;
    }
    wake() {
      if (this.raf || this.closed || !this.tickBound) return;
      this.last = 0;
      this.raf = requestAnimationFrame(this.tickBound);
    }
    tick(now) {
      this.raf = 0;
      if (!this.isShown()) return;           // asleep: the observers and wake() bring it back
      // a hub's worth of portraits only sways at half rate: every frame would repaint hundreds of images for a few pixels
      if (!this.gliding && this.nodeRecs.size > DENSE && now - this.lastWork < 30) { this.raf = requestAnimationFrame(this.tickBound); return; }
      this.lastWork = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - (this.last || now)) / 1000));
      this.last = now;
      const t = now / 1000;
      const live = motionAllowed();
      const ease = (rate) => 1 - Math.exp(-dt * rate);
      const glide = live ? ease(4.2) : 1, fade = live ? ease(6) : 1, grow = live ? ease(7) : 1;
      let busy = false;                      // something is still on its way
      const to = (cur, target, f, eps) => { const v = approach(cur, target, f, eps); if (v !== target) busy = true; return v; };
      this.driftNow = approach(this.driftNow, this.drift && live ? 1 : 0, ease(1.5), 0.001);
      const sway = this.driftNow;
      // the camera
      const cg = live ? ease(3.4) : 1;
      this.cam.x = to(this.cam.x, this.camT.x, cg, 0.01); this.cam.y = to(this.cam.y, this.camT.y, cg, 0.01); this.cam.k = to(this.cam.k, this.camT.k, cg, 0.0002);
      this.applyCamera();
      for (const [id, rec] of this.nodeRecs) {
        if (rec.delay > 0) { rec.delay -= dt; busy = true; }
        else {
          rec.x = to(rec.x, rec.tx, glide, 0.01); rec.y = to(rec.y, rec.ty, glide, 0.01);
          rec.op = to(rec.op, rec.top, fade, 0.001);
          const want = rec.tscale * (rec.hover ? 1.12 : 1) * (rec.leaving ? 0.6 : 1);
          rec.s = to(rec.s, want, grow, 0.0005);
        }
        if (rec.leaving && rec.op < 0.02) { rec.outer.remove(); this.nodeRecs.delete(id); continue; }
        const a = rec.amp * sway;
        rec.dx = a * (Math.sin(t * rec.w[0] + rec.ph[0]) + 0.5 * Math.sin(t * rec.w[1] + rec.ph[1]));
        rec.dy = a * (Math.cos(t * rec.w[0] * 0.9 + rec.ph[1]) + 0.5 * Math.sin(t * rec.w[1] * 1.1 + rec.ph[0]));
        const place = "translate(" + (rec.x + rec.dx).toFixed(2) + " " + (rec.y + rec.dy).toFixed(2) + ")";
        if (place !== rec.sPlace) { rec.sPlace = place; rec.outer.setAttribute("transform", place); }
        const op = rec.op.toFixed(3);
        if (op !== rec.sOp) { rec.sOp = op; rec.outer.setAttribute("opacity", op); }
        const scale = "scale(" + rec.s.toFixed(3) + ")";
        if (scale !== rec.sScale) { rec.sScale = scale; rec.pic.setAttribute("transform", scale); rec.label.setAttribute("y", (BASE / 2 * rec.s + 16).toFixed(1)); }
      }
      const geo = this.geo || (this.geo = {});
      for (const [id, rec] of this.edgeRecs) {
        const a = this.nodeRecs.get(rec.edge.a), b = this.nodeRecs.get(rec.edge.b);
        const gone = !a || !b;
        rec.op = to(rec.op, gone ? 0 : rec.top * Math.min(a.op, b.op), fade, 0.001);
        if ((rec.leaving || gone) && rec.op < 0.02) { rec.grp.remove(); this.edgeRecs.delete(id); continue; }
        if (gone) continue;
        // from the centre outwards, so the labels fan out rather than stack
        threadGeometry(a, b, rec.bend, rec.ph, t, sway, rec.edge.a === this.focus ? rec.along : 1 - rec.along, geo);
        const d = "M" + geo.sx.toFixed(1) + " " + geo.sy.toFixed(1) + "Q" + geo.cx.toFixed(1) + " " + geo.cy.toFixed(1) + " " + geo.ex.toFixed(1) + " " + geo.ey.toFixed(1);
        if (d !== rec.sD) { rec.sD = d; rec.line.setAttribute("d", d); }
        const op = rec.op.toFixed(3);
        if (op !== rec.sOp) { rec.sOp = op; rec.grp.setAttribute("opacity", op); }
        if (rec.label && rec.tier === "centre") {
          const at = "translate(" + geo.lx.toFixed(1) + " " + geo.ly.toFixed(1) + ")";
          if (at !== rec.sAt) { rec.sAt = at; rec.label.setAttribute("transform", at); }
        }
      }
      this.gliding = busy;
      // still moving, or swaying: another frame; otherwise the loop rests until something wakes it
      if (busy || sway > 0) this.raf = requestAnimationFrame(this.tickBound);
    }
  }
  return LocalGraphView;
}

function azurLocalGraph(plugin, drawPortrait) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const View = defineView(plugin, drawPortrait);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  const open = async (file) => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true, state: file ? { focus: file.path } : {} });
      } else if (file && leaf.view instanceof View) leaf.view.setFocus(file.path);
      await ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook Local graph: open failed", e); }
  };
  plugin.addCommand({ id: "open-local-graph", name: "Open the local graph", callback: () => {
    const f = app.workspace.getActiveFile();
    const fm = f && app.metadataCache.getFileCache(f)?.frontmatter;
    open(f && f.extension === "md" && azurIsEntryFm(fm) && azurPathVisible(f.path) ? f : null);
  } });
  plugin.registerEvent(app.workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof obsidian.TFile) || file.extension !== "md" || !azurPathVisible(file.path)) return;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (azurIsEntryFm(fm)) menu.addItem((item) => item.setTitle("Show in the local graph").setIcon("target").onClick(() => open(file)));
  }));
}

azurLocalGraph.helpers = { localLayout, defaultFocus, VIEW_TYPE, neighbourSet, fmSignature, entrySignature, changeMatters, portraitNeedsRedraw, threadGeometry, approach, DENSE };
module.exports = { azurLocalGraph, localLayout, defaultFocus, VIEW_TYPE };

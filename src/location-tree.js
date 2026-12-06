"use strict";

const { azurHiddenLink, azurPathVisible } = require("./privacy-model");
const { azurEntryAsOf, azurFilterToggle, azurFoldViewHeader } = require("./view-controls");

const azurLocations = (function () {
"use strict";
// Azur Locations: nested, collapsible outline of places with governors and occupants.
// Pure helpers are exported for tests; obsidian is required lazily inside functions.

const VIEW_TYPE = "azur-locations";
const INDENT = 18; // px per depth level, mirrored in locations.css
const ROW_H = 34; // px, fixed row height used by the virtual window
const VIRTUAL_MIN = 400;
const MAX_OCC = 12;
const CAT_ORDER = { kingdom: 0, region: 1, city: 2 };

// ---------- pure helpers ----------

function flat(v) {
  if (v === null || v === undefined || v === "") return [];
  if (Array.isArray(v)) return v.reduce((a, x) => a.concat(flat(x)), []);
  return [String(v)];
}

// "[[Folder/Note#Head|Alias]]" -> "Folder/Note"
function linkTarget(raw) {
  let s = String(raw === null || raw === undefined ? "" : raw).trim();
  // words after the link ("[[Dov Fenn]] m. 0875") are notes about the tie, not part of the name
  const wiki = /^!?\[\[([^\]]*)\]\]/.exec(s);
  s = wiki ? wiki[1] : s.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  s = s.split("|")[0].split("#")[0];
  return s.trim();
}

// "[[Folder/Note#Head|Alias]]" -> "Note"
function linkName(raw) {
  return linkTarget(raw).split("/").pop().replace(/\.md$/i, "").trim();
}

const low = (s) => String(s === null || s === undefined ? "" : s).trim().toLowerCase();

function catRank(c) {
  const k = low(c);
  return Object.prototype.hasOwnProperty.call(CAT_ORDER, k) ? CAT_ORDER[k] : 3;
}

function compareNodes(a, b) {
  return catRank(a.category) - catRank(b.category) || String(a.name).localeCompare(String(b.name));
}

// "17.000.000", "17,000,000", "17000000" -> 17000000; "2.4 million" -> 2400000; else null
function parsePopulation(v) {
  if (typeof v === "number") return isFinite(v) && v >= 0 ? Math.round(v) : null;
  const s = String(flat(v)[0] === undefined ? "" : flat(v)[0]).trim();
  const m = /^~?\s*(\d+(?:[.,]\d+)?)\s*(?:million|mil|m)\b/i.exec(s);
  if (m) return Math.round(parseFloat(m[1].replace(",", ".")) * 1e6);
  const digits = s.replace(/\D/g, "");
  return digits ? parseInt(digits, 10) : null;
}

function formatPopulation(n) {
  if (typeof n !== "number" || !isFinite(n)) return "";
  if (n >= 1e6) return String(parseFloat((n / 1e6).toFixed(1))) + " million";
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Low 1, Medium 2, High 3, anything else 0
function safetyRank(s) {
  const k = low(s);
  if (k.startsWith("low")) return 1;
  if (k.startsWith("med")) return 2;
  if (k.startsWith("high")) return 3;
  return 0;
}

// Sets node.total = {population, below, count, occupants} for node and all descendants.
function rollupInner(node) {
  const occ = new Set((node.occupants || []).map((o) => o.path));
  let count = 0, below = 0, any = false;
  for (const c of node.children || []) {
    rollupInner(c).forEach((p) => occ.add(p));
    count += 1 + c.total.count;
    if (c.total.population !== null) { below += c.total.population; any = true; }
  }
  const own = node.population;
  node.total = { population: own !== null && own !== undefined ? own : (any ? below : null), below: any ? below : 0, count, occupants: occ.size };
  return occ;
}
function rollup(node) { rollupInner(node); return node.total; }

// entries: [{path, name, type, category, fm}] -> {roots, byPath, problems}
function buildLocationTree(entries) {
  const list = (entries || []).filter((e) => e && e.path);
  const isLoc = (e) => low(flat(e.type)[0]) === "location";
  const allByPath = new Map(), allByName = new Map(), locByPath = new Map(), locByName = new Map();
  for (const e of list) {
    allByPath.set(e.path, e);
    if (!allByName.has(low(e.name))) allByName.set(low(e.name), e);
    if (isLoc(e)) {
      locByPath.set(e.path, e);
      if (!locByName.has(low(e.name))) locByName.set(low(e.name), e);
    }
  }
  const resolve = (raw, byPath, byName) => {
    const t = linkTarget(raw);
    if (!t) return null;
    return byPath.get(t) || byPath.get(t + ".md") || byName.get(low(linkName(raw))) || null;
  };
  const problems = [];
  const byPath = new Map();
  for (const e of list) {
    if (!isLoc(e)) continue;
    const fm = e.fm || {};
    const gov = flat(fm.governing_faction).filter((x) => linkName(x));
    byPath.set(e.path, {
      path: e.path,
      name: e.name,
      category: String(e.category || flat(fm.category)[0] || "").trim(),
      parent: null,
      children: [],
      governors: gov.map(linkName),
      governorPaths: gov.map((g) => { const h = resolve(g, allByPath, allByName); return h ? h.path : ""; }),
      population: parsePopulation(fm.population),
      safety: String(flat(fm.safety_rating)[0] || "").trim(),
      cover: String(flat(fm.cover_image)[0] || "").trim(),
      occupants: [],
      total: { population: null, below: 0, count: 0, occupants: 0 },
      _raw: flat(fm.part_of),
    });
  }
  const nodes = Array.from(byPath.values()).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const n of nodes) {
    for (const raw of n._raw) {
      const hit = resolve(raw, locByPath, locByName);
      if (!hit && azurHiddenLink(raw, n.path)) continue;
      if (!hit) { problems.push({ kind: "unresolved", path: n.path, name: n.name, message: n.name + ": part_of target not found (" + linkName(raw) + ")" }); continue; }
      if (hit.path === n.path) { problems.push({ kind: "self", path: n.path, name: n.name, message: n.name + " is listed as part of itself" }); continue; }
      n.parent = byPath.get(hit.path);
      break;
    }
  }
  for (const n of nodes) { // cycle guard: the first node found on a loop is cut loose and becomes a root
    const seen = new Set([n]);
    for (let cur = n.parent; cur; cur = cur.parent) {
      if (cur === n) {
        n.parent = null;
        problems.push({ kind: "cycle", path: n.path, name: n.name, message: n.name + " is part of one of its own descendants" });
        break;
      }
      if (seen.has(cur)) break;
      seen.add(cur);
    }
  }
  for (const n of nodes) { delete n._raw; if (n.parent) n.parent.children.push(n); }
  for (const e of list) { // occupants come from associated_locations on any non-location entry
    if (isLoc(e) || !e.fm) continue;
    const cover = String(flat(e.fm.cover_image)[0] || "").trim();
    for (const raw of flat(e.fm.associated_locations)) {
      const hit = resolve(raw, locByPath, locByName);
      const node = hit && byPath.get(hit.path);
      if (node && !node.occupants.some((o) => o.path === e.path)) {
        node.occupants.push({ path: e.path, name: e.name, category: String(e.category || flat(e.fm.category)[0] || "").trim(), cover });
      }
    }
  }
  const roots = [];
  for (const n of nodes) {
    n.children.sort(compareNodes);
    n.occupants.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    if (!n.parent) roots.push(n);
  }
  roots.sort(compareNodes);
  roots.forEach(rollup);
  return { roots, byPath, problems };
}

// Keeps matching nodes plus their ancestors; returns shallow clones with a `match` flag.
function filterTree(roots, query, opts) {
  const q = low(query), cat = low(opts && opts.category);
  const sr = opts && low(opts.safety) !== "any" ? safetyRank(opts.safety) : 0;
  if (!q && !cat && !sr) return roots;
  const test = (n) => {
    if (cat && low(n.category) !== cat) return false;
    if (sr && safetyRank(n.safety) !== sr) return false;
    if (!q) return true;
    return low(n.name).includes(q) || low(n.category).includes(q) || (n.occupants || []).some((o) => low(o.name).includes(q));
  };
  const walk = (n) => {
    const kids = [];
    for (const c of n.children) { const k = walk(c); if (k) kids.push(k); }
    const m = test(n);
    return m || kids.length ? Object.assign({}, n, { children: kids, match: m }) : null;
  };
  return roots.map(walk).filter(Boolean);
}

// Rows for rendering: {node, depth, guides, isLast, hasChildren, open}
// guides[i] is true when the ancestor at depth i+1 has a later sibling (a vertical line continues).
function flatten(roots, expanded, opts) {
  const force = !!(opts && opts.forceOpen);
  const has = (p) => !!expanded && typeof expanded.has === "function" && expanded.has(p);
  const out = [];
  const walk = (n, depth, guides, isLast) => {
    const hasChildren = n.children.length > 0;
    const open = hasChildren && (force || has(n.path));
    out.push({ node: n, depth, guides, isLast, hasChildren, open });
    if (!open) return;
    const g = depth >= 1 ? guides.concat([!isLast]) : guides;
    n.children.forEach((c, i) => walk(c, depth + 1, g, i === n.children.length - 1));
  };
  roots.forEach((r, i) => walk(r, 0, [], i === roots.length - 1));
  return out;
}

function normState(o) {
  const s = o && typeof o === "object" && !Array.isArray(o) ? o : {};
  if (typeof s.query !== "string") s.query = "";
  if (typeof s.category !== "string") s.category = "";
  if (typeof s.safety !== "string") s.safety = "";
  s.people = !!s.people;
  if (!Array.isArray(s.expanded)) s.expanded = null;
  return s;
}

function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}

// ---------- view ----------
function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const skip = (p) => {
    const ex = plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [];
    return ex.some((x) => x && p.startsWith(x)) || !azurPathVisible(p);
  };
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const isLocFm = (fm) => !!fm && low(flat(fm.type)[0]) === "location";
  const relevantFm = (fm) => !!fm && (isLocFm(fm) || !!fm.associated_locations);
  const isLocationFile = (f) => f instanceof obsidian.TFile && f.extension === "md" && isLocFm(fmOf(f));
  function collect() {
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (skip(f.path)) continue;
      const fm = fmOf(f);
      if (!fm || !(flat(fm.type).length || fm.associated_locations) || !azurEntryAsOf(fm, plugin.worldYear)) continue;
      out.push({ path: f.path, name: f.basename, type: flat(fm.type)[0] || "", category: flat(fm.category)[0] || "", fm });
    }
    return out;
  }
  class LocationView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.tree = null;
      this.rows = []; this.expanded = null; this.itemEls = new Map(); this.paths = new Set();
      this.virtual = false; this.win = [-1, -1]; this.raf = 0; this.dirty = false;
      this.renderSoon = makeDebounce(() => this.render(), 600);
      this.saveSoon = makeDebounce(() => this.saveNow(), 1000);
      this.refreshSoon = makeDebounce(() => this.refresh(), 150);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Locations"; }
    getIcon() { return "map"; }
    get st() {
      const s = plugin.settings || (plugin.settings = {});
      return (s.locationState = normState(s.locationState));
    }
    async onOpen() {
      try {
        const root = this.contentEl;
        root.empty();
        root.addClass("azur-locations");
        this.expanded = this.st.expanded ? new Set(this.st.expanded) : null;
        this.buildToolbar(root);
        this.headEl = root.createDiv({ cls: "azur-locations-head" });
        this.body = root.createDiv({ cls: "azur-locations-body" });
        this.registerDomEvent(this.body, "scroll", () => {
          if (!this.virtual || this.raf) return;
          this.raf = requestAnimationFrame(() => { this.raf = 0; this.paintWindow(false); });
        });
        const mc = app.metadataCache, soon = () => this.renderSoon();
        this.registerEvent(mc.on("changed", (file, data, cache) => {
          if (this.paths.has(file.path) || relevantFm(cache && cache.frontmatter)) this.renderSoon();
        }));
        this.registerEvent(mc.on("resolved", soon));
        this.registerEvent(app.vault.on("delete", soon));
        this.registerEvent(app.vault.on("rename", soon));
        this.render();
      } catch (e) { console.error("Lorebook Locations: open failed", e); }
    }
    async onClose() {
      [this.renderSoon, this.refreshSoon, this.saveSoon].forEach((d) => d.cancel());
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.saveNow();
    }
    persist() {
      this.st.expanded = this.expanded ? Array.from(this.expanded) : null;
      this.dirty = true;
      this.saveSoon();
    }
    saveNow() {
      if (!this.dirty) return;
      this.dirty = false;
      try {
        const r = typeof plugin.saveSettings === "function" ? plugin.saveSettings() : null;
        if (r && typeof r.catch === "function") r.catch((e) => console.error("Lorebook Locations: save failed", e));
      } catch (e) { console.error("Lorebook Locations: save failed", e); }
    }
    openNote(path, ev) {
      const f = app.vault.getAbstractFileByPath(path);
      if (!(f instanceof obsidian.TFile)) return;
      let leaf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (leaf === this.leaf) leaf = app.workspace.getLeaf("tab");
      leaf.openFile(f).catch((e) => console.error("Lorebook Locations: open failed", e));
    }
    coverUrl(cover, fromPath) {
      if (!cover) return null;
      const dest = app.metadataCache.getFirstLinkpathDest(linkTarget(cover), fromPath);
      return dest ? app.vault.getResourcePath(dest) : null;
    }
    buildToolbar(root) {
      const st = this.st;
      const bar = root.createEl("header", { cls: "azur-locations-toolbar azur-view-bar azur-view-bar-stacked" });
      bar.createEl("h2", { cls: "azur-view-title", text: "Location tree" });
      const r1 = bar.createDiv({ cls: "azur-locations-bar" });
      this.search = r1.createEl("input", { cls: "azur-locations-search", attr: { type: "search", placeholder: "Search places, categories, people", spellcheck: "false", "aria-label": "Search places" } });
      this.search.value = st.query;
      this.search.addEventListener("input", () => { st.query = this.search.value; this.persist(); this.refreshSoon(); });
      const fp = bar.createDiv({ cls: "azur-locations-bar azur-locations-filters" });
      fp.createSpan({ cls: "azur-locations-label", text: "Safety" });
      this.safetySel = fp.createEl("select", { cls: "azur-locations-select dropdown", attr: { "aria-label": "Safety rating" } });
      ["Any", "Low", "Medium", "High"].forEach((t) => this.safetySel.createEl("option", { text: t, attr: { value: t === "Any" ? "" : t } }));
      this.safetySel.value = st.safety;
      this.safetySel.addEventListener("change", () => { st.safety = this.safetySel.value; this.persist(); this.refresh(); });
      const setAll = (open) => {
        this.expanded = new Set();
        if (open && this.tree) this.tree.byPath.forEach((n, p) => { if (n.children.length) this.expanded.add(p); });
        this.persist(); this.refresh();
      };
      r1.createEl("button", { cls: "azur-locations-btn", text: "Expand all" }).addEventListener("click", () => setAll(true));
      r1.createEl("button", { cls: "azur-locations-btn", text: "Collapse all" }).addEventListener("click", () => setAll(false));
      this.filterUi = azurFilterToggle(r1, fp, "azur-locations-btn azur-locations-filterbtn");
      const tg = fp.createEl("label", { cls: "azur-locations-toggle" });
      this.peopleBox = tg.createEl("input", { attr: { type: "checkbox" } });
      this.peopleBox.checked = st.people;
      tg.createSpan({ text: "Show people" });
      this.peopleBox.addEventListener("change", () => { st.people = this.peopleBox.checked; this.persist(); this.refresh(); });
      this.chipsEl = fp.createDiv({ cls: "azur-locations-chips", attr: { role: "group", "aria-label": "Category filter" } });
      azurFoldViewHeader(this, plugin, root, bar);
    }
    render() {
      try {
        const tree = buildLocationTree(collect());
        this.tree = tree;
        this.paths = new Set(tree.byPath.keys());
        if (this.expanded === null) this.expanded = new Set(tree.roots.filter((r) => r.children.length).map((r) => r.path));
        this.refresh();
      } catch (e) { console.error("Lorebook Locations: render failed", e); }
    }
    onLorebookYearChange() { this.render(); }
    refresh() {
      try {
        if (!this.tree) return;
        const st = this.st;
        const active = !!(st.query.trim() || st.category || st.safety);
        const roots = active ? filterTree(this.tree.roots, st.query, { category: st.category, safety: st.safety }) : this.tree.roots;
        this.rows = flatten(roots, this.expanded, { forceOpen: active });
        let matches = 0;
        const stack = roots.slice();
        while (stack.length) { const n = stack.pop(); if (n.match !== false) matches++; n.children.forEach((c) => stack.push(c)); }
        this.drawChips();
        if (this.filterUi) this.filterUi.setCount((st.safety ? 1 : 0) + (st.category ? 1 : 0));
        this.drawHead(active, matches);
        this.drawBody(active);
      } catch (e) { console.error("Lorebook Locations: refresh failed", e); }
    }
    drawChips() {
      const st = this.st;
      const cats = Array.from(new Set(Array.from(this.tree.byPath.values()).map((n) => n.category).filter(Boolean)));
      cats.sort((a, b) => catRank(a) - catRank(b) || a.localeCompare(b));
      this.chipsEl.empty();
      cats.forEach((c) => {
        const on = low(st.category) === low(c);
        const b = this.chipsEl.createEl("button", { cls: "azur-locations-cat" + (on ? " is-on" : ""), text: c, attr: { "aria-pressed": String(on) } });
        b.addEventListener("click", () => { st.category = on ? "" : c; this.persist(); this.refresh(); });
      });
    }
    drawHead(active, matches) {
      const h = this.headEl, n = this.tree.byPath.size;
      h.empty();
      if (!n) return;
      const pop = this.tree.roots.reduce((s, r) => s + (r.total.population || 0), 0);
      const places = n === 1 ? "1 place" : n + " places";
      h.createSpan({ cls: "azur-locations-summary", text: (active ? matches + " of " + places + " shown" : places) + ", population " + (pop ? formatPopulation(pop) : "unknown") });
      const pr = this.tree.problems.filter((p) => p.kind !== "unresolved");
      if (pr.length) h.createSpan({ cls: "azur-locations-problems", text: pr.length + (pr.length === 1 ? " link problem" : " link problems"), attr: { title: pr.map((p) => p.message).join("\n") } });
    }
    drawBody(active) {
      const body = this.body, sc = body.scrollTop;
      body.empty(); this.itemEls.clear(); this.win = [-1, -1]; this.virtual = false;
      if (!this.tree.byPath.size) {
        const e = body.createDiv({ cls: "azur-locations-empty azur-ui-empty" });
        e.createEl("h3", { text: "No locations yet" });
        e.createEl("p", { text: "Create notes with type: Location and a category such as Kingdom, Region, City or Landmark. Useful properties:" });
        const ul = e.createEl("ul");
        ["part_of: link to the parent place; places without one become roots of the tree", "governing_faction: links to faction entries that rule the place",
          "population: a number such as 17.000.000 or 17,000,000", "safety_rating: Low, Medium or High"].forEach((t) => ul.createEl("li", { text: t }));
        e.createEl("p", { text: "Characters and factions appear under a place when their associated_locations lists it." });
        return;
      }
      if (!this.rows.length) {
        const e = body.createDiv({ cls: "azur-locations-empty azur-ui-empty" });
        e.createEl("h3", { text: "No place matches" });
        e.createEl("p", { text: "Clear the search, category or safety filter to see the whole tree." });
        return;
      }
      this.list = body.createDiv({ cls: "azur-locations-list" });
      this.virtual = this.rows.length >= VIRTUAL_MIN && !this.st.people;
      if (this.virtual) {
        this.list.addClass("is-virtual");
        this.list.createDiv({ cls: "azur-locations-spacer" }).style.height = this.rows.length * ROW_H + "px";
        body.scrollTop = sc;
        this.paintWindow(true);
      } else {
        this.rows.forEach((r) => this.buildRow(this.list, r));
        body.scrollTop = sc;
      }
    }
    paintWindow(force) {
      const n = this.rows.length, top = this.body.scrollTop, h = this.body.clientHeight || 700;
      const a = Math.max(0, Math.floor(top / ROW_H) - 12), b = Math.min(n, Math.ceil((top + h) / ROW_H) + 12);
      if (!force && a === this.win[0] && b === this.win[1]) return;
      this.win = [a, b];
      this.list.empty(); this.itemEls.clear();
      this.list.createDiv({ cls: "azur-locations-spacer" }).style.height = a * ROW_H + "px";
      for (let i = a; i < b; i++) this.buildRow(this.list, this.rows[i]);
      this.list.createDiv({ cls: "azur-locations-spacer" }).style.height = (n - b) * ROW_H + "px";
    }
    toggle(path) {
      if (this.expanded.has(path)) this.expanded.delete(path); else this.expanded.add(path);
      this.persist();
      this.refresh();
    }
    buildRow(parent, r) {
      const n = r.node;
      const item = parent.createDiv({ cls: "azur-locations-item" + (n.match === false ? " is-context" : ""), attr: { "data-path": n.path } });
      this.itemEls.set(n.path, item);
      if (r.depth > 0) {
        const g = item.createDiv({ cls: "azur-locations-guides" });
        r.guides.forEach((on) => g.createSpan({ cls: "azur-locations-guide" + (on ? " has-line" : "") }));
        g.createSpan({ cls: "azur-locations-elbow" + (r.isLast ? " is-last" : "") });
      }
      const row = item.createDiv({ cls: "azur-locations-row" });
      row.style.paddingLeft = r.depth * INDENT + "px";
      if (r.hasChildren) {
        const forced = !!(this.st.query.trim() || this.st.category || this.st.safety);
        const b = row.createEl("button", { cls: "azur-locations-chev", attr: { "aria-expanded": String(r.open), "aria-label": (r.open ? "Collapse " : "Expand ") + n.name } });
        if (forced) b.disabled = true;
        b.addEventListener("click", () => this.toggle(n.path));
      } else row.createSpan({ cls: "azur-locations-chev-gap" });
      const pt = row.createDiv({ cls: "azur-locations-portrait" });
      const src = this.coverUrl(n.cover, n.path);
      if (src) pt.createEl("img", { attr: { src, alt: "", loading: "lazy" } });
      else pt.createSpan({ text: (n.category.trim()[0] || n.name.trim()[0] || "?").toUpperCase() });
      const nm = row.createEl("button", { cls: "azur-locations-name", text: n.name, attr: { title: "Open " + n.name } });
      nm.addEventListener("click", (ev) => this.openNote(n.path, ev));
      if (n.category) row.createSpan({ cls: "azur-locations-cat-label", text: n.category });
      if (n.governors.length) {
        const gv = row.createDiv({ cls: "azur-locations-govs" });
        n.governors.forEach((name, i) => {
          const p = n.governorPaths[i];
          const b = gv.createEl(p ? "button" : "span", { cls: "azur-locations-faction" + (p ? "" : " is-plain"), text: name, attr: { title: "Governed by " + name } });
          if (p) b.addEventListener("click", (ev) => this.openNote(p, ev));
        });
      }
      row.createDiv({ cls: "azur-locations-fill" });
      const pop = row.createDiv({ cls: "azur-locations-pop" });
      if (n.population !== null) {
        pop.createSpan({ cls: "azur-locations-pop-own", text: formatPopulation(n.population) });
        if (n.total.below > 0 && n.total.below !== n.population) pop.createSpan({ cls: "azur-locations-pop-sum", text: formatPopulation(n.total.below) + " below", attr: { title: "Sum of the places below" } });
      } else if (n.total.population !== null) {
        pop.createSpan({ cls: "azur-locations-pop-sum", text: formatPopulation(n.total.population) + " total", attr: { title: "Sum of the places below" } });
      }
      const rank = safetyRank(n.safety);
      const meter = rank ? row.createSpan({ cls: "azur-locations-safety is-r" + rank, attr: { role: "img", "aria-label": "Safety: " + n.safety } }) : null;
      for (let i = 0; meter && i < 3; i++) meter.createSpan({ cls: "azur-locations-pip" + (i < rank ? " is-on" : "") });
      if (this.st.people && n.occupants.length) {
        const ppl = item.createDiv({ cls: "azur-locations-people" });
        ppl.style.paddingLeft = r.depth * INDENT + 54 + "px";
        n.occupants.slice(0, MAX_OCC).forEach((o) => {
          const b = ppl.createEl("button", { cls: "azur-locations-occ", attr: { title: o.name + (o.category ? " (" + o.category + ")" : ""), "aria-label": o.name } });
          const url = this.coverUrl(o.cover, o.path);
          if (url) b.createEl("img", { attr: { src: url, alt: "", loading: "lazy" } });
          else b.createSpan({ text: (o.name.trim()[0] || "?").toUpperCase() });
          b.addEventListener("click", (ev) => this.openNote(o.path, ev));
        });
        if (n.occupants.length > MAX_OCC) ppl.createDiv({ cls: "azur-locations-more", text: "+" + (n.occupants.length - MAX_OCC), attr: { title: n.occupants.slice(MAX_OCC).map((o) => o.name).join(", ") } });
      }
    }
    // Expand the ancestors of a place, clear filters that would hide it, and scroll to it.
    reveal(path) {
      try {
        const node = this.tree && this.tree.byPath.get(path);
        if (!node) return false;
        Object.assign(this.st, { query: "", category: "", safety: "" });
        this.search.value = ""; this.safetySel.value = "";
        if (!this.expanded) this.expanded = new Set();
        for (let p = node.parent; p; p = p.parent) this.expanded.add(p.path);
        this.persist();
        this.refresh();
        const idx = this.rows.findIndex((r) => r.node.path === path);
        if (idx < 0) return false;
        if (this.virtual) {
          this.body.scrollTop = Math.max(0, idx * ROW_H - (this.body.clientHeight || 600) / 3);
          this.paintWindow(true);
        }
        const el = this.itemEls.get(path);
        if (!el) return true;
        if (!this.virtual) el.scrollIntoView({ block: "center" });
        el.addClass("is-flash");
        setTimeout(() => el.removeClass("is-flash"), 2200);
        return true;
      } catch (e) { console.error("Lorebook Locations: reveal failed", e); return false; }
    }
  }
  return { LocationView, isLocationFile };
}
// ---------- plugin hook ----------

function azurLocations(plugin) {
  try {
    if (plugin.settings && plugin.settings.locationTree === false) return;
    const { LocationView, isLocationFile } = defineView(plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new LocationView(leaf));

    const open = async (file, side) => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        if (!leaf) await (leaf = ws.getLeaf("tab")).setViewState({ type: VIEW_TYPE, active: true });
        ws.revealLeaf(leaf);
        if (file && leaf.view && typeof leaf.view.reveal === "function") leaf.view.reveal(file.path);
      } catch (e) { console.error("Lorebook Locations: open failed", e); }
    };

    plugin.addCommand({ id: "open-location-tree", name: "Open location tree", callback: () => open(null) });

    plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
      try {
        if (!isLocationFile(file)) return;
        menu.addItem((item) => item.setTitle("Location tree").setIcon("map").onClick(() => open(file)));
      } catch (e) { console.error("Lorebook Locations: menu failed", e); }
    }));
  } catch (e) {
    console.error("Lorebook Locations: init failed", e);
  }
}
azurLocations.helpers = { parsePopulation, formatPopulation, safetyRank, buildLocationTree, filterTree, flatten };
return azurLocations;
})();

module.exports = {
  azurLocations,
};

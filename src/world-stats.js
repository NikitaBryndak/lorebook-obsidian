"use strict";

const { azurLoreDate } = require("./calendar");
const { CFG } = require("./config");
const { readSummary } = require("./note-text");
const { azurFmVisible, azurHideSecretsFor } = require("./privacy-model");
const { entryRelationshipHistory, membershipLinks } = require("./relationship-history");
const { azurRelations } = require("./relations-wheel");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");
const { azurEntryAsOf, azurFoldViewHeader } = require("./view-controls");
const finish = require("./world-completeness");

// ---------- World statistics: the state of the world at a glance ----------
// A view with cards of counts: how many entries and words, how far the entries are finished, which ones have no
// summary, no ties, no cover or a link to a note that does not exist, the span of in-world years, the entries
// touched last, and the best tied. Display only: it reads the entries and never writes to a note. The sums are
// made by computeWorldStats, a pure function that the tests call.
const azurWorldStats = (function () {
"use strict";

const VIEW_TYPE = "azur-worldstats";
const SHOW_UNFINISHED = 12, SHOW_GAP = 8, SHOW_RECENT = 5, SHOW_BUSIEST = 8;
const NO_CATEGORY = "No category", NO_TYPE = "No type";

// ---------- pure helpers ----------

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined || v === "" ? [] : [String(v)]);
const byName = (a, b) => String(a.name).localeCompare(String(b.name)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const pct = (done, total) => (total ? Math.round((100 * done) / total) : 0);
const noExt = (s) => String(s).replace(/\.md$/i, "");
const tail = (s) => String(s).split("/").pop();

// A note's text without its frontmatter.
function stripFrontmatter(text) {
  return String(text === null || text === undefined ? "" : text).replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
}
// The Record callout is written by the plugin, so it is not the author's words.
function stripRecord(body) {
  const out = [];
  let inRecord = false;
  for (const line of String(body === null || body === undefined ? "" : body).split(/\r?\n/)) {
    if (/^>\s*\[!azur-auto\]/i.test(line)) { inRecord = true; continue; }
    if (inRecord && /^>/.test(line)) continue;
    inRecord = false;
    out.push(line);
  }
  return out.join("\n");
}
// Words of a note body (frontmatter already taken off): the Record callout, picture embeds and comments are left
// out; a token counts when it has a letter or a digit, so a rule or a lone "#" is not a word.
function countWords(body) {
  const text = stripRecord(body).replace(/<!--[\s\S]*?-->/g, " ").replace(/%%[\s\S]*?%%/g, " ").replace(/!\[\[[^\]]*\]\]/g, " ");
  let n = 0;
  for (const t of text.split(/\s+/)) if (/[\p{L}\p{N}]/u.test(t)) n++;
  return n;
}
// "[[Folder/Note#Head|Alias]] m. 0201" and a list of such -> ["folder/note"]; lower case, without ".md"
function linkKeys(value) {
  const out = [];
  for (const s of flat(value)) {
    const re = /!?\[\[([^\]]*)\]\]/g;
    let m;
    while ((m = re.exec(s))) {
      const t = noExt(m[1].split("|")[0].split("#")[0].trim()).toLowerCase();
      if (t) out.push(t);
    }
  }
  return out;
}
const isDone = (v) => v === true || (typeof v === "string" && /^(?:true|yes)$/i.test(v.trim()));
// The year of an in-world date: "0234-01-01", "0234", or a date that the YAML reader turned into a Date.
function startYear(v) {
  return azurLoreDate(v)?.year ?? null;
}
const yearText = (y) => String(y).padStart(4, "0");
// "updated" as a time in ms and as the day to show, or null
function updatedOf(v) {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === null || x === undefined || x === "") return null;
  if (x instanceof Date) return Number.isFinite(x.getTime()) ? { time: x.getTime(), label: x.toISOString().slice(0, 10) } : null;
  const s = String(x).trim();
  const year = /^\d{1,4}$/.test(s) ? Number(s) : null;
  if (year !== null) {
    const label = String(year).padStart(4, "0");
    return { time: Date.parse(label + "-01-01"), label };
  }
  const time = Date.parse(s);
  if (!Number.isFinite(time)) return null;
  return { time, label: /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s };
}
function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}
const tally = (map) => Array.from(map, ([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));

// entries: [{path, name, type, category, fm, body}], body = the note without its frontmatter.
// relKeys: the property names that hold relation links. known: a Set of lower case note paths (without ".md") and
// names that exist in the vault, to tell a link to a missing note from a link to a note that is not an entry; when
// it is left out, only the entries count as existing.
// A tie is a pair of entries joined by a link in either direction, however many properties name it.
function computeWorldStats(entries, relKeys, known) {
  const list = Array.isArray(entries) ? entries : [];
  const keys = Array.isArray(relKeys) ? relKeys : [];
  const byPath = new Map(), byBase = new Map();
  for (const e of list) {
    byPath.set(noExt(e.path).toLowerCase(), e.path);
    const b = tail(noExt(e.path)).toLowerCase(), n = String(e.name === undefined ? "" : e.name).toLowerCase();
    if (!byBase.has(b)) byBase.set(b, e.path);
    if (n && !byBase.has(n)) byBase.set(n, e.path);
  }
  const resolve = (t) => byPath.get(t) || (t.includes("/") && byBase.get(tail(t))) || byBase.get(t) || null;
  const exists = (t) => !!resolve(t) || !!(known && (known.has(t) || known.has(tail(t))));

  const types = new Map(), cats = new Map(), catDone = new Map();
  const out = new Map(), inn = new Map(), dangling = new Map(), pairs = new Set();
  let words = 0, done = 0;
  const unfinished = [], noSummary = [], noCover = [];
  const years = [], recent = [];
  for (const e of list) {
    const fm = e.fm || {}, cat = flat(e.category)[0] || NO_CATEGORY, type = String(e.type || "").trim() || NO_TYPE;
    types.set(type, (types.get(type) || 0) + 1);
    cats.set(cat, (cats.get(cat) || 0) + 1);
    words += countWords(e.body);
    const item = { path: e.path, name: e.name, category: cat };
    if (isDone(fm.complete)) { done++; catDone.set(cat, (catDone.get(cat) || 0) + 1); } else unfinished.push(item);
    if (!/\S/.test(readSummary(String(e.body === undefined || e.body === null ? "" : e.body)))) noSummary.push(item);
    if (!flat(fm.cover_image).some((x) => x.trim())) noCover.push(item);
    const date = azurLoreDate(fm.start);
    if (date) years.push({ ordinal: date.ordinal, entry: { path: e.path, name: e.name, year: date.year } });
    const u = updatedOf(fm.updated);
    if (u) recent.push({ path: e.path, name: e.name, category: cat, time: u.time, updated: u.label });
    out.set(e.path, new Set()); inn.set(e.path, new Set());
  }
  for (const e of list) {
    const gone = new Set();
    const relationKeys = azurIsItemCategory(e.category || e.fm?.category) ? keys : keys.filter((key) => key !== "owners");
    for (const key of relationKeys) for (const t of linkKeys(key === "members" ? membershipLinks(e.fm, e.category) : e.fm?.[key])) {
      const to = resolve(t);
      if (to) {
        if (to === e.path) continue;
        out.get(e.path).add(to); inn.get(to).add(e.path);
        pairs.add(e.path < to ? e.path + "\u0000" + to : to + "\u0000" + e.path);
      } else if (!exists(t)) gone.add(t);
    }
    if (gone.size) dangling.set(e.path, gone.size);
  }
  const history = entryRelationshipHistory(list, (target) => {
    const key = noExt(target).toLowerCase();
    return byPath.get(key) || (!key.includes("/") ? byBase.get(key) : null);
  });
  for (const { from, to } of history.values()) {
    out.get(from).add(to);
    inn.get(to).add(from);
    pairs.add([from, to].sort().join("\u0000"));
  }
  const degree = (p) => { const s = new Set(out.get(p)); for (const x of inn.get(p)) s.add(x); return s.size; };
  const orphans = list.filter((e) => degree(e.path) === 0).map((e) => ({ path: e.path, name: e.name, category: flat(e.category)[0] || NO_CATEGORY }));
  const busiest = list.map((e) => ({ path: e.path, name: e.name, category: flat(e.category)[0] || NO_CATEGORY, ties: degree(e.path), out: out.get(e.path).size, in: inn.get(e.path).size }))
    .filter((x) => x.ties > 0).sort((a, b) => b.ties - a.ties || byName(a, b)).slice(0, SHOW_BUSIEST);
  const byCat = tally(cats).map((c) => ({ key: c.key, total: c.count, done: catDone.get(c.key) || 0, pct: pct(catDone.get(c.key) || 0, c.count) }));
  years.sort((a, b) => a.ordinal - b.ordinal || byName(a.entry, b.entry));
  const first = years[0]?.entry, last = years.at(-1)?.entry;
  recent.sort((a, b) => b.time - a.time || byName(a, b));
  let danglingLinks = 0;
  for (const n of dangling.values()) danglingLinks += n;
  return {
    total: list.length,
    byType: tally(types),
    byCategory: tally(cats),
    words,
    ties: pairs.size,
    complete: { done, total: list.length, pct: pct(done, list.length), byCategory: byCat },
    unfinished: unfinished.sort(byName),
    gaps: {
      noSummary: noSummary.sort(byName),
      orphans: orphans.sort(byName),
      noCover: noCover.sort(byName),
      dangling: { links: danglingLinks, entries: dangling.size },
    },
    span: first ? { min: first.year, max: last.year, count: years.length, first, last } : null,
    recent: recent.slice(0, SHOW_RECENT).map((r) => ({ path: r.path, name: r.name, category: r.category, updated: r.updated })),
    busiest,
  };
}

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const relKeys = () => Array.from(new Set(Object.keys(azurRelations.helpers.KIND_MAP).concat(Object.keys(CFG.relations || {}))));
  const homes = () => (plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [])
    .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
  // the excluded folder a note lives in is its own world; "" is the main world
  const homeOf = (path) => (path ? homes().find((p) => String(path).startsWith(p)) || "" : "");
  const worldLabel = (path) => { const h = homeOf(path); return h ? h.replace(/\/$/, "").split("/").pop() : (CFG.worldName || "Main world"); };
  const fmt = (n) => Number(n).toLocaleString();
  const plural = (n, one, many) => fmt(n) + " " + (n === 1 ? one : many);

  async function collect(focusPath, stale) {
    const inScope = azurScope(plugin.settings, focusPath), rows = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (azurIsEntryFm(fm) && azurFmVisible(fm) && azurEntryAsOf(fm, plugin.worldYear)) rows.push({ f, fm });
    }
    const entries = [];
    for (let i = 0; i < rows.length; i += 40) {
      const part = await Promise.all(rows.slice(i, i + 40).map(async ({ f, fm }) => {
        let text = "";
        try { text = await app.vault.cachedRead(f); } catch (e) { console.error("Lorebook World statistics: could not read " + f.path, e); }
        return { path: f.path, name: f.basename, type: String(fm.type || ""), category: flat(fm.category)[0] || "", fm, body: azurHideSecretsFor(stripFrontmatter(text), fm) };
      }));
      if (stale()) return null;
      entries.push(...part);
    }
    const known = new Set();
    const files = typeof app.vault.getFiles === "function" ? app.vault.getFiles() : app.vault.getMarkdownFiles();
    for (const f of files) {
      known.add(noExt(f.path).toLowerCase()); known.add(String(f.name || tail(f.path)).toLowerCase());
      if (f.basename) known.add(String(f.basename).toLowerCase());
    }
    return computeWorldStats(entries, relKeys(), known);
  }

  class StatsView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      Object.assign(this, { focusPath: null, token: 0, closed: false, shown: false });
      this.renderSoon = makeDebounce(() => this.render(), 800);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "World statistics"; }
    getIcon() { return "bar-chart-3"; }
    async onOpen() {
      const root = this.contentEl;
      root.addClass("azur-wstats");
      const bar = root.createEl("header", { cls: "azur-wstats-toolbar azur-view-bar" });
      this.titleEl2 = bar.createEl("h2", { cls: "azur-wstats-title azur-view-title", text: "World statistics" });
      this.worldEl = bar.createDiv({ cls: "azur-wstats-world" });
      const btn = bar.createEl("button", { cls: "azur-wstats-btn", text: "Refresh" });
      btn.setAttribute("aria-label", "Count the world again");
      btn.addEventListener("click", () => { this.renderSoon.cancel(); this.render(); });
      this.bodyEl = root.createDiv({ cls: "azur-wstats-body" });
      azurFoldViewHeader(this, plugin, root, bar);
      this.follow();
      this.registerEvent(app.workspace.on("file-open", () => this.follow()));
      this.registerEvent(app.workspace.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.follow(); }));
      this.registerEvent(app.metadataCache.on("changed", (file) => { if (file && file.extension === "md") this.renderSoon(); }));
      this.registerEvent(app.metadataCache.on("deleted", () => this.renderSoon()));
      this.registerEvent(app.vault.on("rename", () => this.renderSoon()));
      this.render();
    }
    async onClose() {
      this.closed = true;
      this.token++;
      this.renderSoon.cancel();
    }
    // The world is the one of the note that is open; with no note open yet, the main world.
    follow() {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView), f = mv && mv.file;
        if (!f || f.path === this.focusPath) return;
        const before = homeOf(this.focusPath);
        this.focusPath = f.path;
        if (this.shown && homeOf(f.path) !== before) this.renderSoon();
      } catch (e) { console.error("Lorebook World statistics: follow failed", e); }
    }
    openEntry(path, ev) {
      const f = app.vault.getAbstractFileByPath(path), lf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (!(f instanceof obsidian.TFile)) return;
      (lf === this.leaf ? app.workspace.getLeaf("tab") : lf).openFile(f).catch((e) => console.error("Lorebook World statistics: open failed", e));
    }
    onLorebookYearChange() { this.render(); }
    async render() {
      const my = ++this.token;
      try {
        if (!this.bodyEl) return;
        if (!this.shown) { this.bodyEl.empty(); this.bodyEl.createDiv({ cls: "azur-wstats-note", text: "Counting the world…" }); }
        const stats = await collect(this.focusPath, () => this.closed || my !== this.token);
        if (!stats || this.closed || my !== this.token) return;
        this.shown = true;
        this.worldEl.setText(worldLabel(this.focusPath));
        this.draw(stats);
      } catch (e) {
        console.error("Lorebook World statistics: render failed", e);
        if (!this.closed && this.bodyEl && my === this.token) { this.bodyEl.empty(); this.bodyEl.createDiv({ cls: "azur-wstats-note", text: "The statistics could not be counted. See the developer console." }); }
      }
    }
    draw(s) {
      const body = this.bodyEl;
      body.empty();
      if (!s.total) {
        body.createDiv({ cls: "azur-wstats-note", text: "This world has no entries yet. Create one with New entry in the Lorebook menu." });
        return;
      }
      const cards = body.createDiv({ cls: "azur-wstats-cards" });
      const card = (title, wide) => {
        const c = cards.createDiv({ cls: "azur-wstats-card" + (wide ? " is-wide" : "") });
        c.createDiv({ cls: "azur-wstats-card-title", text: title });
        return c;
      };
      const sub = (parent, text) => parent.createDiv({ cls: "azur-wstats-sub", text });
      const bars = (parent, rows, max, label) => {
        const box = parent.createDiv({ cls: "azur-wstats-bars" });
        for (const r of rows) {
          const row = box.createDiv({ cls: "azur-wstats-bar" });
          row.createSpan({ cls: "azur-wstats-bar-label", text: r.key });
          const track = row.createDiv({ cls: "azur-wstats-track" });
          track.createDiv({ cls: "azur-wstats-fill" }).style.width = (max ? Math.max(2, Math.round((100 * r.value) / max)) : 0) + "%";
          row.createSpan({ cls: "azur-wstats-bar-val", text: label(r) });
        }
      };
      const links = (parent, items, limit, note) => {
        if (!items.length) { parent.createDiv({ cls: "azur-wstats-ok", text: "None. Nothing to fix here." }); return; }
        const ul = parent.createEl("ul", { cls: "azur-wstats-list" });
        for (const it of items.slice(0, limit)) {
          const a = ul.createEl("li").createEl("a", { cls: "azur-wstats-link", text: it.name, href: "#" });
          const more = note && note(it);
          if (more) a.parentElement.createSpan({ cls: "azur-wstats-aside", text: more });
          a.addEventListener("click", (ev) => { ev.preventDefault(); this.openEntry(it.path, ev); });
        }
        if (items.length > limit) ul.createEl("li", { cls: "azur-wstats-more", text: "and " + fmt(items.length - limit) + " more" });
      };

      const t = card("Totals", true);
      const nums = t.createDiv({ cls: "azur-wstats-nums" });
      [[s.total, "entries"], [s.words, "words"], [s.ties, "ties"]].forEach(([n, l]) => {
        const d = nums.createDiv({ cls: "azur-wstats-num" });
        d.createDiv({ cls: "azur-wstats-big", text: fmt(n) });
        d.createDiv({ cls: "azur-wstats-numlabel", text: l });
      });
      const two = t.createDiv({ cls: "azur-wstats-two" });
      const left = two.createDiv(), right = two.createDiv();
      sub(left, "By type");
      bars(left, s.byType.map((r) => ({ key: r.key, value: r.count })), s.byType[0].count, (r) => fmt(r.value));
      sub(right, "By category");
      bars(right, s.byCategory.map((r) => ({ key: r.key, value: r.count })), s.byCategory[0].count, (r) => fmt(r.value));

      const c = card("Completion");
      const big = c.createDiv({ cls: "azur-wstats-nums" }).createDiv({ cls: "azur-wstats-num" });
      big.createDiv({ cls: "azur-wstats-big", text: s.complete.pct + "%" });
      big.createDiv({ cls: "azur-wstats-numlabel", text: fmt(s.complete.done) + " of " + plural(s.complete.total, "entry", "entries") + " finished" });
      bars(c, [{ key: "All entries", value: s.complete.pct, raw: s.complete }].concat(s.complete.byCategory.map((r) => ({ key: r.key, value: r.pct, raw: r }))), 100, (r) => r.raw.pct + "%  (" + r.raw.done + "/" + r.raw.total + ")");
      sub(c, s.unfinished.length ? "Unfinished" : "Every entry is finished");
      if (s.unfinished.length) links(c, s.unfinished, SHOW_UNFINISHED, (it) => it.category);

      const g = card("Gaps worth fixing");
      sub(g, "No summary (" + fmt(s.gaps.noSummary.length) + ")");
      links(g, s.gaps.noSummary, SHOW_GAP);
      sub(g, "No ties at all (" + fmt(s.gaps.orphans.length) + ")");
      links(g, s.gaps.orphans, SHOW_GAP);
      sub(g, "No cover picture (" + fmt(s.gaps.noCover.length) + ")");
      links(g, s.gaps.noCover, SHOW_GAP);
      sub(g, "Links to notes that do not exist");
      const d = s.gaps.dangling;
      g.createDiv({ cls: d.links ? "azur-wstats-warn" : "azur-wstats-ok", text: d.links ? plural(d.links, "link", "links") + " in " + plural(d.entries, "entry", "entries") + ". The Missing names list shows them." : "None. Every link leads somewhere." });

      const tm = card("Time");
      sub(tm, "In-world years");
      if (s.span) {
        tm.createDiv({ cls: "azur-wstats-span", text: yearText(s.span.min) + (s.span.max !== s.span.min ? " to " + yearText(s.span.max) : "") });
        tm.createDiv({ cls: "azur-wstats-aside", text: plural(s.span.count, "entry has", "entries have") + " a start date" + (s.span.max !== s.span.min ? ", from " + s.span.first.name + " to " + s.span.last.name : "") });
      } else tm.createDiv({ cls: "azur-wstats-note", text: "No entry has a start date yet." });
      sub(tm, "Touched last");
      if (s.recent.length) links(tm, s.recent, SHOW_RECENT, (it) => it.updated);
      else tm.createDiv({ cls: "azur-wstats-note", text: "No entry has an updated date." });

      const b = card("Busiest entries");
      if (s.busiest.length) {
        const rows = s.busiest.map((r) => ({ key: r.name, value: r.ties, raw: r }));
        const box = b.createDiv({ cls: "azur-wstats-bars" });
        for (const r of rows) {
          const row = box.createDiv({ cls: "azur-wstats-bar" });
          const a = row.createEl("a", { cls: "azur-wstats-link azur-wstats-bar-label", text: r.key, href: "#" });
          a.addEventListener("click", (ev) => { ev.preventDefault(); this.openEntry(r.raw.path, ev); });
          row.createDiv({ cls: "azur-wstats-track" }).createDiv({ cls: "azur-wstats-fill" }).style.width = Math.max(2, Math.round((100 * r.value) / rows[0].value)) + "%";
          const val = row.createSpan({ cls: "azur-wstats-bar-val", text: fmt(r.value) });
          val.setAttribute("title", r.raw.out + " outgoing, " + r.raw.in + " incoming");
        }
      } else b.createDiv({ cls: "azur-wstats-note", text: "No entry is tied to another yet." });
    }
  }
  return { StatsView };
}

// ---------- plugin hook ----------

function azurWorldStats(plugin) {
  try {
    if (plugin.settings && plugin.settings.worldStats === false) return;
    const { StatsView } = defineView(plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new StatsView(leaf));
    const open = async () => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        if (!leaf) await (leaf = ws.getLeaf("tab")).setViewState({ type: VIEW_TYPE, active: true });
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook World statistics: open failed", e); }
    };
    plugin.addCommand({ id: "open-world-stats", name: "Open world statistics", callback: () => open() });
  } catch (e) { console.error("Lorebook World statistics: init failed", e); }
}
azurWorldStats.helpers = { computeWorldStats, countWords, stripFrontmatter, stripRecord, linkKeys, startYear, completeness: finish.completeness, buildFinish: finish.buildFinish, orderEntries: finish.orderEntries, wantedNames: finish.wantedNames, finishKinds: finish.KINDS };
return azurWorldStats;
})();

module.exports = {
  azurWorldStats,
};

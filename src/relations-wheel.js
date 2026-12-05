"use strict";

const { LORE_DATE_FORMAT } = require("./calendar");
const { azurLoreLinkTarget } = require("./world-history");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");
const { entryRelationshipHistory, membershipLinks, periodOverlaps, relationshipId, relationshipPeriodText } = require("./relationship-history");
const { azurDateFilterValue, azurEntryAsOf } = require("./view-controls");

const azurRelations = (function () {
"use strict";
// Lorebook relations wheel: radial diagram of how one entry relates to the others.
// Pure logic lives at the top (testable in node); the Obsidian view is built lazily.

const VIEW_TYPE = "azur-relations";
const SVG_NS = "http://www.w3.org/2000/svg";

const radioKinds = [
  { id: "enemies", label: "Enemies" },
  { id: "deep_hatred", label: "Deep hatred" },
  { id: "respect", label: "Respect" },
  { id: "family", label: "Family" },
  { id: "friends", label: "Friends" },
  { id: "afraid_of", label: "Afraid of" },
  { id: "romantic", label: "Romantic" },
  { id: "ownership", label: "Ownership" },
  { id: "complicated", label: "Complicated" },
];
// Lorebook v2 is checked every time the wheel is drawn, so switching the styling on needs no reload.
const v2On = () => typeof document !== "undefined" && document.documentElement.classList.contains("lorebook-v2");
const KIND_LABEL = Object.fromEntries(radioKinds.map((k) => [k.id, k.label]));

// Single place where relation property keys map to a colour kind.
const KIND_MAP = {
  allies: "friends", friends: "friends",
  rivals: "enemies", enemies: "enemies",
  deep_hatred: "deep_hatred",
  family: "family", parents: "family", children: "family", siblings: "family", spouses: "family", partners: "family",
  lovers: "romantic",
  mentors: "respect", subordinates: "respect", respect: "respect",
  parent_factions: "respect", members: "respect",
  afraid_of: "afraid_of",
  romantic: "romantic",
  owners: "ownership",
  creators: "complicated", counterparts: "complicated", complicated: "complicated",
};
// When A lists B under key K, the arrow B->A (if B does not list A) gets this kind.
const INVERSE_KIND = {
  mentors: "respect", subordinates: "respect", respect: "respect",
  creators: "complicated", complicated: "complicated",
  parents: "family", children: "family", siblings: "family", spouses: "family", partners: "family", lovers: "romantic",
};
// Tooltip phrases: "<source> <phrase> <target>".
const PHRASE = {
  allies: "is allied with", friends: "is friends with", rivals: "rivals", enemies: "is the enemy of",
  deep_hatred: "deeply hates", family: "is family of", siblings: "is a sibling of", mentors: "is mentored by", subordinates: "commands",
  respect: "respects", parent_factions: "belongs to", members: "has as member", afraid_of: "fears",
  romantic: "has romantic interest in", creators: "was created by", counterparts: "is the counterpart of",
  owners: "is owned by",
  complicated: "has a complicated bond with", lovers: "is the lover of",
};
const INV_PHRASE = {
  mentors: "mentors", subordinates: "serves", respect: "is respected by",
  creators: "created", complicated: "has a complicated bond with",
};

function relationKind(key) {
  return Object.prototype.hasOwnProperty.call(KIND_MAP, key) ? KIND_MAP[key] : null;
}

function flatten(v, out) {
  if (v == null) return out;
  if (Array.isArray(v)) v.forEach((x) => flatten(x, out));
  else if (typeof v === "string" || typeof v === "number") out.push(String(v));
  return out;
}

// "[[Folder/Name#Head|Alias]]" -> "Name"
function linkName(s) {
  let t = String(s == null ? "" : s).trim();
  const m = t.match(/\[\[([^\]]*)\]\]/);
  if (m) t = m[1];
  t = t.split("|")[0].split("#")[0].trim();
  const i = t.lastIndexOf("/");
  if (i >= 0) t = t.slice(i + 1);
  return t.replace(/\.md$/i, "").trim();
}

function makeResolver(entries, resolvePath) {
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const byName = new Map();
  const byAlias = new Map();
  for (const e of entries) {
    const n = String(e.name || "").toLowerCase();
    if (n && !byName.has(n)) byName.set(n, e);
    const fm = e.fm || {};
    for (const a of flatten(fm.aliases != null ? fm.aliases : fm.alias, [])) {
      const k = a.trim().toLowerCase();
      if (k && !byAlias.has(k)) byAlias.set(k, e);
    }
  }
  return (raw, sourcePath) => {
    const target = azurLoreLinkTarget(raw);
    const path = target && resolvePath(target, sourcePath);
    if (path) return byPath.get(path) || null;
    if (target.includes("/")) return null;
    const n = linkName(raw).toLowerCase();
    return n ? byName.get(n) || byAlias.get(n) || null : null;
  };
}

function firstSentence(text, maxChars) {
  let t = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  if (!t) return "";
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  if (m) t = m[0];
  const max = maxChars > 0 ? maxChars : 140;
  if (t.length > max) {
    let cut = t.slice(0, max - 1);
    const sp = cut.lastIndexOf(" ");
    if (sp > max * 0.5) cut = cut.slice(0, sp);
    t = cut.replace(/[\s,;:.]+$/, "") + "…";
  }
  return t;
}

function cleanMd(t) {
  return String(t)
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2").replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*`]+/g, "").replace(/\s+/g, " ").trim();
}

// Body of the first "> [!summary]" callout (or its title when the body is empty).
function extractSummary(content) {
  const lines = String(content || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*>\s*\[!summary\][+-]?\s*(.*)$/i);
    if (!m) continue;
    const body = [];
    for (let j = i + 1; j < lines.length && /^\s*>/.test(lines[j]); j++) body.push(lines[j].replace(/^\s*>\s?/, ""));
    return cleanMd(body.join(" ").trim() || m[1]);
  }
  return "";
}

function wrapText(text, maxChars, maxLines) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (cur && (cur + " " + w).length > maxChars) { lines.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/[\s,;:.]+$/, "").slice(0, Math.max(1, maxChars - 1)) + "…";
    return kept;
  }
  return lines;
}

function layoutRing(count, cx, cy, r, ry) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / count; // top, then clockwise on screen
    out.push({ i, angle, x: cx + r * Math.cos(angle), y: cy + (ry || r) * Math.sin(angle) });
  }
  return out;
}

function buildWheel(centerPath, entries, opts) {
  opts = opts || {};
  const max = opts.max > 0 ? opts.max : 24;
  const list = (entries || []).filter((entry) => azurEntryAsOf(entry.fm, opts.year));
  const center = list.find((e) => e.path === centerPath);
  if (!center) return { center: null, nodes: [], bubbles: [] };
  const resolve = makeResolver(list, opts.resolvePath);
  const byPath = new Map(list.map((e) => [e.path, e]));
  const edges = new Map(), periodsByPath = new Map();
  const history = entryRelationshipHistory(list, (target, source) => resolve(target, source)?.path);
  for (const { from, to, key, periods } of history.values()) {
    if (from !== centerPath && to !== centerPath) continue;
    const active = periods.filter((period) => periodOverlaps(period, opts.year, opts.yearTo));
    if (!active.length) continue;
    const other = from === centerPath ? to : from;
    if (!periodsByPath.has(other)) periodsByPath.set(other, []);
    periodsByPath.get(other).push({ key, from: byPath.get(from).name, to: byPath.get(to).name, periods: active });
    const id = from + "\u0000" + to;
    if (!edges.has(id)) edges.set(id, { key, kind: KIND_MAP[key] });
  }
  for (const e of list) {
    for (const key of Object.keys(KIND_MAP)) {
      if (key === "owners" && !azurIsItemCategory(e.category || e.fm?.category)) continue;
      const raw = key === "members" ? membershipLinks(e.fm, e.category) : e.fm?.[key];
      if (raw == null) continue;
      for (const item of flatten(raw, [])) {
        const t = resolve(item, e.path);
        if (!t || t.path === e.path || history.has(relationshipId({ key, from: e.path, to: t.path }))) continue;
        const k = e.path + "\u0000" + t.path;
        if (!edges.has(k)) edges.set(k, { key, kind: KIND_MAP[key] });
      }
    }
  }
  const nodes = [];
  for (const o of list) {
    if (o.path === center.path) continue;
    if (opts.category && o.category !== opts.category) continue;
    const eo = edges.get(center.path + "\u0000" + o.path);
    const ei = edges.get(o.path + "\u0000" + center.path);
    const n = {
      path: o.path, name: o.name, category: o.category || "", out: null, in: null,
      outKey: null, inKey: null, outInferred: false, inInferred: false, strength: (eo ? 1 : 0) + (ei ? 1 : 0),
    };
    if (periodsByPath.has(o.path)) n.periods = periodsByPath.get(o.path);
    if (eo) { n.out = eo.kind; n.outKey = eo.key; }
    else if (ei && INVERSE_KIND[ei.key]) { n.out = INVERSE_KIND[ei.key]; n.outKey = ei.key; n.outInferred = true; }
    if (ei) { n.in = ei.kind; n.inKey = ei.key; }
    else if (eo && INVERSE_KIND[eo.key]) { n.in = INVERSE_KIND[eo.key]; n.inKey = eo.key; n.inInferred = true; }
    if (!n.out && !n.in && !opts.showAll) continue;
    nodes.push(n);
  }
  nodes.sort((a, b) => b.strength - a.strength || String(a.name).localeCompare(String(b.name)));
  nodes.length = Math.min(nodes.length, max);
  const cand = [];
  for (const n of nodes) {
    const e = byPath.get(n.path);
    const kind = n.out || n.in;
    if (!e || !kind) continue;
    const quote = String(e.quote || "").trim();
    const text = quote || firstSentence(e.summary, 110);
    if (text) cand.push({ path: n.path, name: n.name, kind, text, q: quote ? 0 : 1 });
  }
  cand.sort((a, b) => a.q - b.q);
  const bubbles = cand.slice(0, 3).map(({ path, name, kind, text }) => ({ path, name, kind, text }));
  return { center: { path: center.path, name: center.name, category: center.category || "" }, nodes, bubbles };
}

// Tooltip lines naming both directions.
function describeEdges(centerName, node) {
  const lines = [];
  const describe = (from, key, to, inferred) => {
    const phrase = (inferred ? INV_PHRASE[key] : PHRASE[key]) || PHRASE[key] || "is related to";
    return from + " " + phrase + " " + to;
  };
  const dated = (node.periods || []).map((tie) => {
    const description = tie.key === "members" ? tie.from + " is a member of " + tie.to : describe(tie.from, tie.key, tie.to);
    return description + " (" + tie.periods.map(relationshipPeriodText).join(", ") + ")";
  });
  if (node.out && !node.periods?.some((tie) => tie.key === node.outKey)) lines.push(describe(centerName, node.outKey, node.name, node.outInferred));
  if (node.in && !node.periods?.some((tie) => tie.key === node.inKey)) lines.push(describe(node.name, node.inKey, centerName, node.inInferred));
  lines.push(...dated);
  return lines;
}

// ---------------------------------------------------------------- view side

const summaryCache = new Map(); // path -> {mtime, text}

function svgEl(tag, attrs, parent, text) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
  if (text != null) n.textContent = text;
  if (parent) parent.appendChild(n);
  return n;
}
const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));
const logErr = (msg, e) => console.error("Lorebook Relations: " + msg, e);

function entryCategory(fm) {
  const c = flatten(fm.category, [])[0];
  return c ? String(c) : "";
}
const isEntryFm = azurIsEntryFm;
function excludedPrefixes(plugin) {
  const ex = plugin.settings && plugin.settings.excludedFolders;
  return Array.isArray(ex) ? ex.filter(Boolean).map((p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "") + "/") : [];
}
function isExcluded(plugin, path) { return excludedPrefixes(plugin).some((p) => path.startsWith(p)); }

function makeViewClass() {
  const obsidian = require("obsidian");
  return class RelationsView extends obsidian.ItemView {
    constructor(leaf, plugin) {
      super(leaf);
      this.plugin = plugin;
      this.centerPath = null;
      this.history = [];
      this.showAll = false;
      this.category = "";
      this.year = null;
      this.timers = {};
      this.involved = new Set();
      this.ignorePath = null;
      this.token = 0;
      this.catKey = null;
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Relations"; }
    getIcon() { return "network"; }

    later(name, ms, fn) {
      clearTimeout(this.timers[name]);
      this.timers[name] = setTimeout(() => {
        try { const r = fn(); if (r && r.catch) r.catch((e) => logErr("task failed", e)); } catch (e) { logErr("task failed", e); }
      }, ms);
    }

    async onOpen() {
      try {
        const root = this.contentEl;
        root.empty();
        root.addClass("azur-relations-root");
        this.buildToolbar(root);
        this.boardEl = root.createDiv({ cls: "azur-relations-board" });
        const ws = this.app.workspace;
        this.registerEvent(ws.on("active-leaf-change", (leaf) => {
          const v = leaf && leaf.view;
          if (v === this) return;
          if (v instanceof obsidian.MarkdownView && v.file) this.queueFollow(v.file);
        }));
        this.registerEvent(ws.on("file-open", (file) => {
          if (file && ws.getActiveViewOfType(obsidian.ItemView) !== this) this.queueFollow(file);
        }));
        this.registerEvent(this.app.metadataCache.on("changed", (file) => {
          if (this.involved.has(file.path) || this.isEntry(file)) this.later("render", 500, () => this.render());
        }));
        const f = ws.getActiveFile();
        if (f && !this.centerPath && this.isEntry(f)) this.centerPath = f.path;
        await this.render();
      } catch (e) { logErr("open failed", e); }
    }
    async onClose() {
      for (const k in this.timers) clearTimeout(this.timers[k]);
      this.token++;
    }

    isEntry(file) {
      if (!file || file.extension !== "md") return false;
      const c = this.app.metadataCache.getFileCache(file);
      return isEntryFm(c && c.frontmatter);
    }
    queueFollow(file) {
      this.later("follow", 300, () => {
        if (!file || this.ignorePath === file.path) { this.ignorePath = null; return; }
        if (this.isEntry(file) && file.path !== this.centerPath) return this.goTo(file.path);
      });
    }
    goTo(path) {
      if (this.centerPath && this.centerPath !== path) {
        this.history.push(this.centerPath);
        if (this.history.length > 20) this.history.shift();
      }
      this.centerPath = path;
      return this.render();
    }
    setCenter(path) { return this.goTo(path); }
    back() {
      const p = this.history.pop();
      if (p) { this.centerPath = p; return this.render(); }
    }

    buildToolbar(root) {
      const bar = root.createEl("header", { cls: "azur-relations-toolbar azur-view-bar" });
      bar.createEl("h2", { cls: "azur-view-title", text: "Relations wheel" });
      this.backBtn = bar.createEl("button", { text: "Back", cls: "azur-relations-btn" });
      this.backBtn.addEventListener("click", () => this.back());
      const lbl = bar.createEl("label", { cls: "azur-relations-toggle" });
      const cb = lbl.createEl("input", { type: "checkbox" });
      lbl.createSpan({ text: "Show everyone" });
      cb.addEventListener("change", () => { this.showAll = cb.checked; this.render(); });
      this.catSel = bar.createEl("select", { cls: "azur-relations-select", attr: { "aria-label": "Category" } });
      this.catSel.addEventListener("change", () => { this.category = this.catSel.value; this.render(); });
      const year = this.yearInput = bar.createEl("input", { cls: "azur-relations-select azur-relations-year", type: "text",
        attr: { placeholder: "All dates", "aria-label": "Relationship date", title: LORE_DATE_FORMAT } });
      year.addEventListener("change", () => {
        const value = azurDateFilterValue(year.value);
        if (value !== undefined) this.year = value;
        year.value = this.year ?? "";
        this.render();
      });
      this.syncYear();
    }
    syncYear() {
      if (!this.yearInput) return;
      this.yearInput.disabled = plugin.worldYear != null;
      this.yearInput.value = plugin.worldYear ?? this.year ?? "";
    }
    onLorebookYearChange() {
      this.syncYear();
      this.render();
    }
    refreshToolbar(entries) {
      this.backBtn.disabled = !this.history.length;
      const cats = [...new Set(entries.map((e) => e.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      const key = cats.join("\u0000");
      if (key !== this.catKey) {
        this.catKey = key;
        this.catSel.empty();
        this.catSel.createEl("option", { value: "", text: "All categories" });
        for (const c of cats) this.catSel.createEl("option", { value: c, text: c });
      }
      this.catSel.value = cats.includes(this.category) ? this.category : "";
      if (this.catSel.value !== this.category) this.category = "";
    }

    collectEntries() {
      const out = [];
      const inScope = azurScope(this.plugin.settings, this.centerPath);
      for (const f of this.app.vault.getMarkdownFiles()) {
        if (!inScope(f.path)) continue;
        const c = this.app.metadataCache.getFileCache(f);
        const fm = c && c.frontmatter;
        if (!isEntryFm(fm)) continue;
        out.push({ path: f.path, name: f.basename, category: entryCategory(fm), type: String(fm.type), fm, summary: "", quote: fm.quote ? String(fm.quote) : "", file: f });
      }
      return out;
    }
    async loadSummaries(list) {
      for (const e of list.slice(0, 30)) {
        if (!e || !e.file) continue;
        const mtime = e.file.stat ? e.file.stat.mtime : 0;
        let hit = summaryCache.get(e.path);
        if (!hit || hit.mtime !== mtime) {
          let text = "";
          try { text = extractSummary(await this.app.vault.cachedRead(e.file)); } catch (err) { logErr("read failed " + e.path, err); }
          hit = { mtime, text };
          summaryCache.set(e.path, hit);
        }
        e.summary = hit.text;
      }
    }

    async render() {
      const tok = ++this.token;
      try {
        const entries = this.collectEntries().filter((entry) => azurEntryAsOf(entry.fm, plugin.worldYear ?? this.year));
        this.refreshToolbar(entries);
        const byPath = new Map(entries.map((e) => [e.path, e]));
        if (!this.centerPath || !byPath.has(this.centerPath)) {
          this.involved = new Set();
          this.boardEl.empty();
          this.boardEl.createDiv({ cls: "azur-relations-empty azur-ui-empty", text: "Open a Lorebook entry to see its relations." });
          return;
        }
        const opts = { max: 24, showAll: this.showAll, category: this.category || null, year: plugin.worldYear ?? this.year,
          resolvePath: (target, sourcePath) => this.app.metadataCache.getFirstLinkpathDest(target, sourcePath)?.path };
        let wheel = buildWheel(this.centerPath, entries, opts);
        await this.loadSummaries(wheel.nodes.map((n) => byPath.get(n.path)));
        if (tok !== this.token) return;
        wheel = buildWheel(this.centerPath, entries, opts);
        this.involved = new Set([wheel.center.path, ...wheel.nodes.map((n) => n.path)]);
        this.draw(wheel, byPath);
      } catch (e) { logErr("render failed", e); }
    }

    portrait(e) {
      try {
        const raw = e && e.fm && flatten(e.fm.cover_image, [])[0];
        if (!raw) return null;
        const name = String(raw).replace(/^!?\[\[|\]\]$/g, "").split("|")[0].trim();
        const f = this.app.metadataCache.getFirstLinkpathDest(name, e.path);
        return f ? this.app.vault.getResourcePath(f) : null;
      } catch (err) { logErr("portrait failed", err); return null; }
    }

    // Ask once for the face position of this entry's picture; draw again when it is known.
    wantFocus(entry) {
      const pf = this.plugin && this.plugin.azurFocus;
      if (!pf || !entry) return;
      if (!this._focusAsked) this._focusAsked = new Set();
      if (this._focusAsked.has(entry.path)) return;
      this._focusAsked.add(entry.path);
      pf.ensure(entry.fm, entry.path).then(() => {
        clearTimeout(this._focusTimer);
        this._focusTimer = setTimeout(() => {
          if (this.containerEl && this.containerEl.isConnected) this.render();
        }, 200);
      }).catch(() => {});
    }

    medallion(parent, cx, cy, size, name, url, cls, entry) {
      const g = svgEl("g", { class: cls, transform: `translate(${cx} ${cy})` }, parent);
      const h = size / 2;
      svgEl("rect", { class: "azur-relations-frame-outer", x: -h - 5, y: -h - 5, width: size + 10, height: size + 10 }, g);
      svgEl("rect", { class: "azur-relations-frame-inner", x: -h - 2, y: -h - 2, width: size + 4, height: size + 4 }, g);
      if (url) {
        const s = svgEl("svg", { x: -h, y: -h, width: size, height: size }, g);
        s.style.setProperty("--lb2-clip", `url(#azur-relations-clip-${size})`);
        // Crop on the face: a manual cover_focus, a detected face, or a default
        // that keeps the top of tall pictures.
        let img = { href: url, width: size, height: size, preserveAspectRatio: "xMidYMid slice" };
        const pf = this.plugin && this.plugin.azurFocus;
        if (pf && entry) {
          const nat = pf.size(entry.fm, entry.path);
          if (nat) {
            const c = pf.crop(nat.w, nat.h, size, size, pf.get(entry.fm, entry.path));
            img = { href: url, x: c.x, y: c.y, width: c.w, height: c.h, preserveAspectRatio: "none" };
          } else {
            img.preserveAspectRatio = "xMidYMin slice";
          }
          this.wantFocus(entry);
        }
        svgEl("image", img, s);
      } else {
        svgEl("rect", { class: "azur-relations-plain", x: -h, y: -h, width: size, height: size }, g);
        svgEl("text", { class: "azur-relations-initial", x: 0, y: size * 0.18, "text-anchor": "middle", "font-size": Math.round(size * 0.5) }, g, (String(name).trim()[0] || "?").toUpperCase());
      }
      return g;
    }

    // Make a group focusable and clickable. Ctrl/Cmd/Shift re-centres, plain opens the note.
    wire(g, path, label, allowRecentre) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "link");
      g.setAttribute("aria-label", label);
      const act = (re) => (re && allowRecentre ? this.goTo(path) : this.openNote(path));
      g.addEventListener("click", (ev) => act(ev.ctrlKey || ev.metaKey));
      g.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); act(ev.ctrlKey || ev.metaKey || ev.shiftKey); }
      });
      g.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        const m = new obsidian.Menu();
        m.addItem((i) => i.setTitle("Open note").setIcon("file").onClick(() => this.openNote(path)));
        if (allowRecentre) m.addItem((i) => i.setTitle("Re-centre").setIcon("network").onClick(() => this.goTo(path)));
        m.showAtMouseEvent(ev);
      });
    }

    async openNote(path) {
      try {
        const f = this.app.vault.getAbstractFileByPath(path);
        if (!(f instanceof obsidian.TFile)) return;
        const ws = this.app.workspace;
        this.ignorePath = path;
        this.later("ign", 1000, () => { this.ignorePath = null; });
        const leaf = ws.getLeavesOfType("markdown")[0] || ws.getLeaf("tab");
        await leaf.openFile(f);
        ws.revealLeaf(leaf);
      } catch (e) { logErr("open note failed", e); }
    }

    draw(wheel, byPath) {
      const W = 1000, H = 760, cx = 370, cy = 402, R = 270;
      const c = wheel.center;
      this.boardEl.empty();
      const svg = svgEl("svg", { class: "azur-relations-svg", viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": `Relations of ${c.name}` }, this.boardEl);
      const defs = svgEl("defs", {}, svg);
      for (const k of radioKinds) {
        const mk = svgEl("marker", { id: `azur-relations-mk-${k.id}`, viewBox: "0 0 10 10", refX: 10, refY: 5, markerWidth: 11, markerHeight: 11, markerUnits: "userSpaceOnUse", orient: "auto" }, defs);
        svgEl("path", { d: "M0,0 L10,5 L0,10 z", class: `azur-relations-arrowhead azur-relations-k-${k.id}` }, mk);
      }
      if (v2On()) {
        // round clips for the Atlas look; the dotted rings are hidden until the v2 style sheet shows them
        for (const size of [150, 62, 40]) svgEl("circle", { cx: size / 2, cy: size / 2, r: size / 2 }, svgEl("clipPath", { id: `azur-relations-clip-${size}`, clipPathUnits: "userSpaceOnUse" }, defs));
      }
      svgEl("rect", { class: "azur-relations-bg", x: 0, y: 0, width: W, height: H }, svg);
      if (v2On()) for (const r of [R, R * 0.6]) svgEl("circle", { class: "azur-relations-ring", display: "none", cx, cy, r }, svg);
      svgEl("rect", { class: "azur-relations-rule", x: 14, y: 14, width: W - 28, height: H - 28 }, svg);
      svgEl("rect", { class: "azur-relations-rule", x: 22, y: 22, width: W - 44, height: H - 44 }, svg);
      svgEl("text", { class: "azur-relations-title", x: W / 2, y: 68, "text-anchor": "middle" }, svg, clip(`Relations of ${c.name}`, 44));

      // Wreath of hard-edged leaves behind the centre medallion.
      for (let i = 0; i < 36; i++) {
        const a = (2 * Math.PI * i) / 36;
        svgEl("rect", { class: "azur-relations-leaf", x: -8, y: -2.5, width: 16, height: 5,
          transform: `translate(${(cx + Math.cos(a) * 116).toFixed(1)} ${(cy + Math.sin(a) * 116).toFixed(1)}) rotate(${((a * 180) / Math.PI + 90 + (i % 2 ? 30 : -30)).toFixed(1)})` }, svg);
      }

      const pos = layoutRing(wheel.nodes.length, cx, cy, R);
      const arrows = svgEl("g", { class: "azur-relations-arrows" }, svg);
      const line = (a, b, kind) => svgEl("line", { class: `azur-relations-line azur-relations-k-${kind}`, x1: a.x.toFixed(1), y1: a.y.toFixed(1), x2: b.x.toFixed(1), y2: b.y.toFixed(1), "marker-end": `url(#azur-relations-mk-${kind})` }, arrows);
      wheel.nodes.forEach((n, i) => {
        const p = pos[i];
        const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy) || 1;
        const ux = dx / d, uy = dy / d, nx = -uy, ny = ux;
        const s1 = 36 / Math.max(Math.abs(ux), Math.abs(uy)) + 3;
        const off = n.out && n.in ? 4.5 : 0;
        const a = { x: cx + ux * 128, y: cy + uy * 128 }, b = { x: p.x - ux * s1, y: p.y - uy * s1 };
        if (n.out) line({ x: a.x + nx * off, y: a.y + ny * off }, { x: b.x + nx * off, y: b.y + ny * off }, n.out);
        if (n.in) line({ x: b.x - nx * off, y: b.y - ny * off }, { x: a.x - nx * off, y: a.y - ny * off }, n.in);
      });

      wheel.nodes.forEach((n, i) => {
        const g = this.medallion(svg, pos[i].x, pos[i].y, 62, n.name, this.portrait(byPath.get(n.path)), "azur-relations-node", byPath.get(n.path));
        const tip = describeEdges(c.name, n);
        const title = [n.name + (n.category ? ` (${n.category})` : ""), ...(tip.length ? tip : ["No recorded relation"]), "Ctrl-click re-centres"].join("\n");
        svgEl("title", {}, g, title);
        // The arrows come from the centre, so the name goes on the outer side of the portrait.
        const above = pos[i].y < cy - 40, word = KIND_LABEL[n.out || n.in];
        svgEl("text", { class: "azur-relations-label", x: 0, y: above ? (v2On() && word ? -55 : -41) : 49, "text-anchor": "middle" }, g, clip(n.name, 15));
        // v2 names the tie in its colour under the name; hidden until the v2 style sheet shows it
        if (v2On() && word) svgEl("text", { class: `azur-relations-word azur-relations-k-${n.out || n.in}`, display: "none", x: 0, y: above ? -42 : 62, "text-anchor": "middle" }, g, word);
        this.wire(g, n.path, title.replace(/\n/g, ". "), true);
      });

      const cg = this.medallion(svg, cx, cy, 150, c.name, this.portrait(byPath.get(c.path)), "azur-relations-node azur-relations-center", byPath.get(c.path));
      svgEl("title", {}, cg, `${c.name}\nClick opens the note`);
      svgEl("rect", { class: "azur-relations-plate", x: -75, y: 46, width: 150, height: 26 }, cg);
      svgEl("text", { class: "azur-relations-plate-text", x: 0, y: 64, "text-anchor": "middle" }, cg, clip(c.name, 20));
      this.wire(cg, c.path, `Open ${c.name}`, false);

      // Speech bubbles on the right.
      const bx = 700, bw = 262, bh = 120;
      wheel.bubbles.forEach((b, i) => {
        const by = 92 + i * 130;
        const g = svgEl("g", { class: `azur-relations-bubble azur-relations-k-${b.kind}` }, svg);
        svgEl("polygon", { class: "azur-relations-bubble-box", points: `${bx},${by + 34} ${bx - 14},${by + 46} ${bx},${by + 58}` }, g);
        svgEl("rect", { class: "azur-relations-bubble-box", x: bx, y: by, width: bw, height: bh }, g);
        this.medallion(g, bx + 32, by + 34, 40, b.name, this.portrait(byPath.get(b.path)), "azur-relations-mini", byPath.get(b.path));
        svgEl("text", { class: "azur-relations-bubble-name", x: bx + 66, y: by + 32 }, g, clip(b.name, 24));
        svgEl("text", { class: "azur-relations-bubble-kind", x: bx + 66, y: by + 48 }, g, KIND_LABEL[b.kind]);
        wrapText(`“${b.text}”`, 36, 3).forEach((ln, j) => svgEl("text", { class: "azur-relations-quote", x: bx + 14, y: by + 78 + j * 15 }, g, ln));
        svgEl("title", {}, g, `${b.name}: ${b.text}`);
        this.wire(g, b.path, `Open ${b.name}`, true);
      });

      // Legend: only kinds that occur.
      const used = radioKinds.filter((k) => wheel.nodes.some((n) => n.out === k.id || n.in === k.id));
      if (used.length) {
        const ly = 92 + wheel.bubbles.length * 130 + 14;
        svgEl("text", { class: "azur-relations-legend-title", x: bx, y: ly }, svg, "Legend");
        used.forEach((k, i) => {
          const y = ly + 22 + i * 22;
          svgEl("line", { class: `azur-relations-line azur-relations-k-${k.id}`, x1: bx, y1: y - 4, x2: bx + 40, y2: y - 4, "marker-end": `url(#azur-relations-mk-${k.id})` }, svg);
          svgEl("text", { class: "azur-relations-legend-text", x: bx + 54, y }, svg, k.label);
        });
      }
    }
  };
}

async function activateView(plugin, path) {
  try {
    const ws = plugin.app.workspace;
    const active = path ? null : ws.getActiveFile();
    let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = ws.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    ws.revealLeaf(leaf);
    const v = leaf.view;
    if (!v || typeof v.setCenter !== "function") return;
    const target = path || (active && active.path);
    const f = target && plugin.app.vault.getAbstractFileByPath(target);
    if (f && v.isEntry(f)) await v.setCenter(f.path);
    else await v.render();
  } catch (e) { logErr("activate failed", e); }
}

function azurRelations(plugin) {
  try {
    if (plugin.settings && plugin.settings.relations === false) return;
    const obsidian = require("obsidian");
    const View = makeViewClass();
    plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf, plugin));
    plugin.addCommand({ id: "open-relations", name: "Open relations wheel", callback: () => activateView(plugin) });
    plugin.addRibbonIcon("network", "Relations wheel", () => activateView(plugin));
    plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
      try {
        if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
        const c = plugin.app.metadataCache.getFileCache(file);
        if (!isEntryFm(c && c.frontmatter)) return;
        menu.addItem((i) => i.setTitle("Relations wheel").setIcon("network").onClick(() => activateView(plugin, file.path)));
      } catch (e) { logErr("file menu failed", e); }
    }));
  } catch (e) { logErr("setup failed", e); }
}


azurRelations.helpers = {
  azurRelations, radioKinds, relationKind, buildWheel, layoutRing, firstSentence,
  extractSummary, wrapText, describeEdges, KIND_MAP, VIEW_TYPE, PHRASE, INV_PHRASE,
};
return azurRelations;
})();

module.exports = {
  azurRelations,
};

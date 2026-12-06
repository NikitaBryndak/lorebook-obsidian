"use strict";

const { azurCalendar, azurLoreDate, LORE_DATE_FORMAT } = require("./calendar");
const { CFG } = require("./config");
const { azurHiddenLink, azurHideSecretsFor } = require("./privacy-model");
const { azurLoreLinkTarget } = require("./world-history");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");
const { entryRelationshipHistory, membershipLinks, periodOverlaps, relationshipId, relationshipKeysForCategory, relationshipPeriodText } = require("./relationship-history");
const { azurDateFilterValue, azurEntryAsOf, azurFoldViewHeader, azurWatchV2 } = require("./view-controls");
const { hash } = require("./graph-core");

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
const KIND_LABEL = Object.fromEntries(radioKinds.map((k) => [k.id, k.label]));
const RELATION_PRESENTATION = {
  allies: ["Ally", "friend"], friends: ["Friend", "friend"], rivals: ["Rival", "rival"], enemies: ["Enemy", "enemy"],
  deep_hatred: ["Hatred", "enemy", "Hated by"], afraid_of: ["Fears", "rival", "Feared by"],
  romantic: ["Romantic interest", "heart", "Admirer"], lovers: ["Lover", "heart"],
  spouses: ["Spouse", "heart"], partners: ["Partner", "heart"], siblings: ["Sibling", "kin"],
  parents: ["Parent", "kin", "Child"], children: ["Child", "kin", "Parent"], family: ["Kin", "kin"],
  mentors: ["Teacher", "teach", "Student"], subordinates: ["Subordinate", "teach", "Commands"],
  respect: ["Respects", "kin", "Respected by"], members: ["Membership", "member"], parent_factions: ["Parent faction", "member"],
  owners: ["Owner", "member", "Owned item"], creators: ["Creator", "teach", "Creation"],
  counterparts: ["Counterpart", "rival"], complicated: ["Complicated bond", "rival"],
};
const TONE_LABELS = { heart: "Romance", kin: "Family and respect", teach: "Teachers and command", friend: "Friends and allies",
  rival: "Rivalry and fears", enemy: "Enemies and hatred", member: "Membership and ownership" };

function relationPresentation(key, incoming = false) {
  const [word, tone, reverse] = RELATION_PRESENTATION[key] || ["", ""];
  return { word: incoming && reverse ? reverse : word, tone };
}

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
    const path = target && resolvePath?.(target, sourcePath);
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
  const edges = new Map(), periodsByPath = new Map(), unresolved = new Map();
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
        if (!t) {
          if (!opts.showUnresolved || opts.category || e.path !== centerPath || !/^\s*\[\[[^\]]+\]\]\s*$/.test(item)) continue;
          const target = azurLoreLinkTarget(item);
          if (!target || opts.resolvePath?.(target, e.path) || unresolved.has(target.toLowerCase())) continue;
          unresolved.set(target.toLowerCase(), { path: null, name: linkName(item), out: KIND_MAP[key], outKey: key });
          continue;
        }
        if (t.path === e.path || history.has(relationshipId({ key, from: e.path, to: t.path }))) continue;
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
  nodes.push(...Array.from(unresolved.values()).sort((a, b) => a.name.localeCompare(b.name)));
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

function wheelHistory(centerPath, entries, resolvePath, year) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const resolve = makeResolver(entries, resolvePath);
  const groups = new Map(), years = [];
  for (const { from, to, key, periods } of entryRelationshipHistory(entries, (target, source) => resolve(target, source)?.path).values()) {
    if (from !== centerPath && to !== centerPath) continue;
    const incoming = from !== centerPath;
    const other = byPath.get(incoming ? from : to);
    if (!groups.has(other.path)) groups.set(other.path, { other, tracks: [] });
    groups.get(other.path).tracks.push({ key, periods, ...relationPresentation(key, incoming) });
    for (const period of periods) {
      for (const value of [period.from, period.to]) {
        const date = azurLoreDate(value);
        if (date) years.push(date.year);
      }
    }
  }
  const selected = azurLoreDate(year);
  if (selected) years.push(selected.year);
  return {
    groups: [...groups.values()].sort((a, b) => a.other.name.localeCompare(b.other.name) || a.other.path.localeCompare(b.other.path)),
    first: years.reduce((a, b) => Math.min(a, b), Infinity),
    last: years.reduce((a, b) => Math.max(a, b), -Infinity),
  };
}

function wheelPeriodPosition(value, includeLastDay, cal) {
  const date = azurLoreDate(value, cal);
  if (!date) return includeLastDay ? Infinity : -Infinity;
  const dayOffset = includeLastDay ? 1 : 0;
  if (date.month === undefined) return date.year + dayOffset;
  if (!cal?.monthDays) return date.year + ((date.month - 1) * 31 + date.day - 1 + dayOffset) / (12 * 31);
  const first = azurCalendar.toDayNumber(cal, { year: date.year, month: 1, day: 1 });
  return date.year + (azurCalendar.toDayNumber(cal, date) - first + dayOffset) / azurCalendar.daysInYear(cal, date.year);
}

function wheelHistoryLanes(tracks, begin, finish, calendar) {
  const byStart = tracks.flatMap(({ word, tone, periods }) => periods.map((period) => ({ word, tone, period,
    left: Math.max(wheelPeriodPosition(period.from, false, calendar), begin),
    right: Math.min(wheelPeriodPosition(period.to, true, calendar), finish),
  }))).sort((a, b) => a.left - b.left || a.right - b.right);
  const lanes = [];
  for (const span of byStart) {
    let lane = lanes.find((entries) => entries.at(-1).right <= span.left);
    if (!lane) { lane = []; lanes.push(lane); }
    lane.push(span);
  }
  return lanes;
}

// ---------------------------------------------------------------- view side

const summaryCache = new Map(); // path -> {mtime, text}

function svgEl(tag, attrs, parent, text) {
  const n = (parent?.ownerDocument || document).createElementNS(SVG_NS, tag);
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
      this.drift = plugin.settings?.relationsWheelDrift !== false;
      this.driftNodes = [];
      this.driftFrame = null;
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Relations"; }
    getIcon() { return "network"; }
    isV2() { return this.contentEl.ownerDocument.documentElement.classList.contains("lorebook-v2"); }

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
        azurWatchV2(this, () => this.render());
        this.buildToolbar(root);
        this.boardEl = root.createDiv({ cls: "azur-relations-board" });
        this.watchDrift(root.ownerDocument);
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
      clearTimeout(this._focusTimer);
      this.token++;
      this.stopDrift();
      this.driftNodes = [];
    }

    watchDrift(doc) {
      this.driftWindow = doc.defaultView;
      this.reducedMotion = this.driftWindow.matchMedia("(prefers-reduced-motion: reduce)");
      const update = () => this.syncDrift();
      this.reducedMotion.addEventListener("change", update);
      this.register(() => this.reducedMotion.removeEventListener("change", update));
      this.registerDomEvent(doc, "visibilitychange", update);
      const observer = new this.driftWindow.MutationObserver(update);
      observer.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
      this.register(() => observer.disconnect());
    }

    syncDrift() {
      this.driftBtn?.setAttribute("aria-pressed", String(this.drift));
      const doc = this.contentEl.ownerDocument;
      if (!this.drift || !this.driftNodes.length || doc.hidden || this.reducedMotion?.matches || doc.body.classList.contains("lb2-still")) {
        this.stopDrift();
        return;
      }
      if (this.driftFrame !== null || !this.driftWindow) return;
      let start;
      const tick = (now) => {
        this.driftFrame = null;
        if (!this.boardEl.isConnected) return;
        this.driftFrame = this.driftWindow.requestAnimationFrame(tick);
        if (!this.boardEl.clientWidth) return;
        start ??= now;
        const time = (now - start) / 1000;
        const amplitude = 4 * (1 - Math.exp(-1.5 * time));
        for (const node of this.driftNodes) {
          const t = time * node.speed;
          const dx = amplitude * (Math.sin(t + node.phase) + .5 * Math.sin(t * 1.7 + node.phase2));
          const dy = amplitude * (Math.cos(t * .9 + node.phase2) + .5 * Math.sin(t * 1.9 + node.phase));
          this.positionDriftNode(node, dx, dy);
        }
      };
      this.driftFrame = this.driftWindow.requestAnimationFrame(tick);
    }

    positionDriftNode({ group, point, links }, dx, dy) {
      group.setAttribute("transform", `translate(${(point.x + dx).toFixed(2)} ${(point.y + dy).toFixed(2)})`);
      for (const { line, end, x, y } of links) {
        line.setAttribute(`x${end}`, (x + dx).toFixed(2));
        line.setAttribute(`y${end}`, (y + dy).toFixed(2));
      }
    }

    stopDrift() {
      if (this.driftFrame === null) return;
      this.driftWindow.cancelAnimationFrame(this.driftFrame);
      this.driftFrame = null;
      for (const node of this.driftNodes) this.positionDriftNode(node, 0, 0);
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
      this.centerName = bar.createSpan({ cls: "azur-relations-current", attr: { hidden: "" } });
      this.backBtn = bar.createEl("button", { text: "Back", cls: "azur-relations-btn" });
      this.backBtn.addEventListener("click", () => this.back());
      this.driftBtn = bar.createEl("button", { text: "Drift", cls: "azur-relations-btn azur-relations-drift", attr: {
        type: "button", "aria-pressed": String(this.drift), title: "Let the portraits drift gently around the wheel",
      } });
      this.driftBtn.addEventListener("click", () => {
        this.drift = !this.drift;
        this.syncDrift();
        if (!this.plugin.settings) return;
        this.plugin.settings.relationsWheelDrift = this.drift;
        Promise.resolve(this.plugin.saveSettings?.()).catch((error) => logErr("saving drift preference failed", error));
      });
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
      azurFoldViewHeader(this, this.plugin, root, bar, { onToggle: () => this.fitWheel() });
    }
    fitWheel() {
      const svg = this.boardEl?.querySelector(".azur-relations-svg");
      if (!svg || this.isV2()) return;
      const folded = this.contentEl.classList.contains("azur-view-controls-folded");
      svg.setAttribute("viewBox", folded ? "0 0 740 760" : "0 0 1000 760");
    }
    syncYear() {
      if (!this.yearInput) return;
      this.yearInput.disabled = this.plugin.worldYear != null;
      this.yearInput.value = this.plugin.worldYear ?? this.year ?? "";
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
          let md = "";
          try { md = await this.app.vault.cachedRead(e.file); } catch (err) { logErr("read failed " + e.path, err); }
          hit = { mtime, md };
          summaryCache.set(e.path, hit);
        }
        const hideLinks = (content) => content.replace(/!?\[\[[^\]]+\]\]/g, (link) => azurHiddenLink(link, e.path) ? "" : link);
        e.summary = extractSummary(hideLinks(azurHideSecretsFor(hit.md, e.fm)));
        e.quote = hideLinks(e.quote);
      }
    }

    async render() {
      const tok = ++this.token;
      try {
        const allEntries = this.collectEntries();
        const year = this.plugin.worldYear ?? this.year;
        const entries = allEntries.filter((entry) => azurEntryAsOf(entry.fm, year));
        this.refreshToolbar(entries);
        const byPath = new Map(entries.map((e) => [e.path, e]));
        const subject = byPath.get(this.centerPath);
        this.centerName.hidden = !this.isV2() || !subject;
        this.centerName.setText(subject?.name || "");
        if (!this.centerPath || !byPath.has(this.centerPath)) {
          this.involved = new Set();
          this.stopDrift();
          this.driftNodes = [];
          this.boardEl.empty();
          this.boardEl.createDiv({ cls: "azur-relations-empty azur-ui-empty", text: "Open a Lorebook entry to see its relations." });
          return;
        }
        const opts = { max: 24, showAll: this.showAll, showUnresolved: this.isV2(), category: this.category || null, year,
          resolvePath: (target, sourcePath) => this.app.metadataCache.getFirstLinkpathDest(target, sourcePath)?.path };
        let wheel = buildWheel(this.centerPath, entries, opts);
        await this.loadSummaries(wheel.nodes.map((n) => byPath.get(n.path)));
        if (tok !== this.token) return;
        wheel = buildWheel(this.centerPath, entries, opts);
        this.involved = new Set([wheel.center.path, ...wheel.nodes.map((n) => n.path)]);
        const history = this.isV2() ? wheelHistory(this.centerPath, allEntries, opts.resolvePath, year) : null;
        this.draw(wheel, byPath, history);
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
        if (!azurScope(this.plugin.settings, this.centerPath)(path)) return;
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

    drawHistory(wheel, byPath, { groups, first, last }) {
      const panel = this.boardEl.createEl("aside", { cls: "azur-relations-history azur-view-control-panel", attr: { "aria-label": "Relationship history" } });
      panel.createEl("h3", { cls: "azur-relations-history-title", text: "How each tie changed" });
      const begin = first, finish = last + 1, range = finish - begin;
      if (!groups.length) panel.createEl("p", { cls: "azur-relations-history-empty", text: "No dated relationship periods recorded." });
      for (const { other, tracks } of groups) {
        const group = panel.createEl("section", { cls: "azur-relations-history-pair" });
        const btn = group.createEl("button", { cls: "azur-relations-history-person", attr: { type: "button" } });
        const portrait = this.portrait(other);
        if (portrait) btn.createEl("img", { cls: "azur-relations-history-portrait", attr: { src: portrait, alt: "", loading: "lazy" } });
        else btn.createSpan({ cls: "azur-relations-history-portrait is-initial", text: Array.from(other.name)[0]?.toUpperCase() || "?", attr: { "aria-hidden": "true" } });
        btn.createSpan({ text: `${wheel.center.name} and ${other.name}` });
        btn.addEventListener("click", () => this.openNote(other.path));
        for (const lane of wheelHistoryLanes(tracks, begin, finish, CFG.calendar)) {
          const track = group.createDiv({ cls: "azur-relations-history-track", attr: { "aria-hidden": "true" } });
          for (const { word, tone, period, left, right } of lane) {
            const span = track.createSpan({ cls: "azur-relations-history-segment", attr: { "data-tone": tone, title: `${word} ${relationshipPeriodText(period)}` } });
            span.style.insetInlineStart = `${(left - begin) / range * 100}%`;
            span.style.inlineSize = `${(right - left) / range * 100}%`;
            span.classList.toggle("is-open-start", period.from == null);
            span.classList.toggle("is-open-end", period.to == null);
            if ((right - left) / range >= .23) span.setText(word);
          }
        }
        group.createDiv({ cls: "azur-relations-history-note", text: tracks.map(({ word, periods }) => `${word} · ${periods.map(relationshipPeriodText).join(", ")}`).join(" · ") });
      }
      if (groups.length) {
        const axis = panel.createDiv({ cls: "azur-relations-history-axis", attr: { "aria-hidden": "true" } });
        const years = new Set(Array.from({ length: 4 }, (_, i) => Math.round(first + (last - first) * i / 3)));
        for (const year of years) axis.createSpan({ text: String(year) });
      }
      const file = byPath.get(wheel.center.path)?.file, entryForm = this.plugin.azurEntryForm;
      if (file && entryForm?.canEdit?.(file) && relationshipKeysForCategory(wheel.center.category).length) {
        panel.createEl("button", { cls: "azur-relations-history-add", text: "Add a period", attr: { type: "button" } })
          .addEventListener("click", () => entryForm.edit(file, { focusRelationships: true }).catch((error) => logErr("open the relationship editor failed", error)));
      }
      if (wheel.bubbles.length) {
        const summaries = panel.createEl("details", { cls: "azur-relations-history-summaries" });
        summaries.createEl("summary", { text: "Related notes" });
        for (const bubble of wheel.bubbles) {
          const row = summaries.createDiv({ cls: "azur-relations-history-summary" });
          row.createEl("button", { cls: "azur-relations-history-person", text: bubble.name, attr: { type: "button" } })
            .addEventListener("click", () => this.openNote(bubble.path));
          row.createEl("p", { text: bubble.text });
        }
      }
      const tones = new Set(wheel.nodes.flatMap(({ outKey, inKey }) => [outKey, inKey].map((key) => relationPresentation(key).tone)).filter(Boolean));
      if (tones.size) {
        const legend = panel.createEl("details", { cls: "azur-relations-history-summaries" });
        legend.createEl("summary", { text: "Relation colors" });
        const list = legend.createEl("ul", { cls: "azur-relations-history-legend" });
        for (const tone of tones) list.createEl("li", { text: TONE_LABELS[tone], attr: { "data-tone": tone } });
      }
    }

    draw(wheel, byPath, history) {
      const v2 = !!history;
      const W = v2 ? 880 : 1000, H = 760, cx = v2 ? 440 : 370, cy = v2 ? 366 : 402, R = v2 ? 250 : 270;
      const centerSize = v2 ? 100 : 150, nodeSize = v2 ? 50 : 62;
      const c = wheel.center;
      this.stopDrift();
      this.driftNodes = [];
      this.boardEl.empty();
      const svg = svgEl("svg", { class: "azur-relations-svg", viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": `Relations of ${c.name}` }, this.boardEl);
      const defs = svgEl("defs", {}, svg);
      for (const k of radioKinds) {
        const mk = svgEl("marker", { id: `azur-relations-mk-${k.id}`, viewBox: "0 0 10 10", refX: 10, refY: 5, markerWidth: 11, markerHeight: 11, markerUnits: "userSpaceOnUse", orient: "auto" }, defs);
        svgEl("path", { d: "M0,0 L10,5 L0,10 z", class: `azur-relations-arrowhead azur-relations-k-${k.id}` }, mk);
      }
      if (v2) {
        // round clips for the Atlas look; the dotted rings are hidden until the v2 style sheet shows them
        for (const size of [centerSize, nodeSize]) svgEl("circle", { cx: size / 2, cy: size / 2, r: size / 2 }, svgEl("clipPath", { id: `azur-relations-clip-${size}`, clipPathUnits: "userSpaceOnUse" }, defs));
      }
      svgEl("rect", { class: "azur-relations-bg", x: 0, y: 0, width: W, height: H }, svg);
      if (v2) for (const r of [R, R * 0.68]) svgEl("circle", { class: "azur-relations-ring", display: "none", cx, cy, r }, svg);
      svgEl("rect", { class: "azur-relations-rule", x: 14, y: 14, width: W - 28, height: H - 28 }, svg);
      svgEl("rect", { class: "azur-relations-rule", x: 22, y: 22, width: W - 44, height: H - 44 }, svg);
      svgEl("text", { class: "azur-relations-title", x: W / 2, y: 68, "text-anchor": "middle" }, svg, clip(`Relations of ${c.name}`, 44));

      // Wreath of hard-edged leaves behind the centre medallion.
      for (let i = 0; i < 36; i++) {
        const a = (2 * Math.PI * i) / 36;
        svgEl("rect", { class: "azur-relations-leaf", x: -8, y: -2.5, width: 16, height: 5,
          transform: `translate(${(cx + Math.cos(a) * 116).toFixed(1)} ${(cy + Math.sin(a) * 116).toFixed(1)}) rotate(${((a * 180) / Math.PI + 90 + (i % 2 ? 30 : -30)).toFixed(1)})` }, svg);
      }

      const pos = layoutRing(wheel.nodes.length, cx, cy, R).map((point, i) =>
        v2 && i % 2 === 0 ? { ...point, x: cx + (point.x - cx) * .68, y: cy + (point.y - cy) * .68 } : point);
      const arrows = svgEl("g", { class: "azur-relations-arrows" }, svg);
      const movingEnds = wheel.nodes.map(() => []);
      const line = (a, b, kind, key) => svgEl("line", {
        class: `azur-relations-line azur-relations-k-${kind}`, x1: a.x.toFixed(1), y1: a.y.toFixed(1), x2: b.x.toFixed(1), y2: b.y.toFixed(1),
        "marker-end": v2 ? null : `url(#azur-relations-mk-${kind})`,
        "data-tone": v2 ? relationPresentation(key).tone : null,
        "data-relation": v2 ? key : null,
      }, arrows);
      wheel.nodes.forEach((n, i) => {
        const p = pos[i];
        const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy) || 1;
        const ux = dx / d, uy = dy / d, nx = -uy, ny = ux;
        const s1 = (v2 ? nodeSize / 2 + 2 : 36) / Math.max(Math.abs(ux), Math.abs(uy)) + 3;
        const centerOffset = v2 ? centerSize / 2 + 3 : 128;
        const distinct = n.out && n.in && (!v2 || n.outKey !== n.inKey);
        const off = distinct ? 4.5 : 0;
        const a = { x: cx + ux * centerOffset, y: cy + uy * centerOffset }, b = { x: p.x - ux * s1, y: p.y - uy * s1 };
        if (n.out) {
          const point = { x: b.x + nx * off, y: b.y + ny * off };
          const edge = line({ x: a.x + nx * off, y: a.y + ny * off }, point, n.out, n.outKey);
          movingEnds[i].push({ line: edge, end: 2, ...point });
        }
        if (n.in && (!v2 || !n.out || distinct)) {
          const point = { x: b.x - nx * off, y: b.y - ny * off };
          const edge = line(point, { x: a.x - nx * off, y: a.y - ny * off }, n.in, n.inKey);
          movingEnds[i].push({ line: edge, end: 1, ...point });
        }
      });

      wheel.nodes.forEach((n, i) => {
        const g = this.medallion(svg, pos[i].x, pos[i].y, nodeSize, n.name, this.portrait(byPath.get(n.path)), "azur-relations-node", byPath.get(n.path));
        const id = n.path || n.name;
        this.driftNodes.push({
          group: g, point: pos[i], links: movingEnds[i], speed: .32 + .25 * hash(id + "speed"),
          phase: 2 * Math.PI * hash(id + "x"), phase2: 2 * Math.PI * hash(id + "y"),
        });
        const tip = describeEdges(c.name, n);
        const title = [n.name + (n.category ? ` (${n.category})` : ""), ...(tip.length ? tip : ["No recorded relation"]), n.path ? "Ctrl-click re-centres" : "No note yet"].join("\n");
        svgEl("title", {}, g, title);
        // The arrows come from the centre, so the name goes on the outer side of the portrait.
        const above = pos[i].y < cy - 40;
        const { word, tone } = relationPresentation(n.outKey || n.inKey, !n.outKey || n.outInferred);
        g.setAttribute("data-tone", tone);
        svgEl("text", { class: "azur-relations-label", x: 0, y: above ? (v2 && word ? -48 : -41) : 49, "text-anchor": "middle" }, g, clip(n.name, 15));
        // v2 names the tie in its colour under the name; hidden until the v2 style sheet shows it
        if (v2 && word) svgEl("text", { class: "azur-relations-word", display: "none", x: 0, y: above ? -35 : 62, "text-anchor": "middle" }, g, n.path ? word : `${word} · no note`);
        if (n.path) this.wire(g, n.path, title.replace(/\n/g, ". "), true);
        else g.classList.add("azur-relations-missing");
      });

      const cg = this.medallion(svg, cx, cy, centerSize, c.name, this.portrait(byPath.get(c.path)), "azur-relations-node azur-relations-center", byPath.get(c.path));
      svgEl("title", {}, cg, `${c.name}\nClick opens the note`);
      svgEl("rect", { class: "azur-relations-plate", x: -75, y: 46, width: 150, height: 26 }, cg);
      svgEl("text", { class: "azur-relations-plate-text", x: 0, y: v2 ? 80 : 64, "text-anchor": "middle" }, cg, clip(c.name, 20));
      this.wire(cg, c.path, `Open ${c.name}`, false);
      this.syncDrift();
      if (v2) { this.drawHistory(wheel, byPath, history); return; }

      // Speech bubbles on the right.
      const bx = 700, bw = 262, bh = 120;
      wheel.bubbles.forEach((b, i) => {
        const by = 92 + i * 130;
        const g = svgEl("g", { class: `azur-relations-bubble azur-view-control-panel azur-relations-k-${b.kind}` }, svg);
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
        const legend = svgEl("g", { class: "azur-view-control-panel" }, svg);
        svgEl("text", { class: "azur-relations-legend-title", x: bx, y: ly }, legend, "Legend");
        used.forEach((k, i) => {
          const y = ly + 22 + i * 22;
          svgEl("line", { class: `azur-relations-line azur-relations-k-${k.id}`, x1: bx, y1: y - 4, x2: bx + 40, y2: y - 4, "marker-end": `url(#azur-relations-mk-${k.id})` }, legend);
          svgEl("text", { class: "azur-relations-legend-text", x: bx + 54, y }, legend, k.label);
        });
      }
      this.fitWheel();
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
  extractSummary, wrapText, describeEdges, wheelHistory, wheelHistoryLanes, KIND_MAP, VIEW_TYPE, PHRASE, INV_PHRASE,
};
return azurRelations;
})();

module.exports = {
  azurRelations,
};

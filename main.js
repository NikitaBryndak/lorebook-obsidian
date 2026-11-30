/*
 * Lorebook
 *
 * Worldbuilding tools for Obsidian. Notes are free-form apart from two things:
 * a summary callout that the author writes, and a "Record" callout that this plugin generates
 * from the note's properties. The Record is plain sentences with [[links]], so
 * relations that only exist as properties are also present in the note text,
 * where search and AI tools can read them.
 *
 * CSS class names, data attributes and the `azur-auto` callout type keep their
 * "azur" prefix on purpose: the Lorebook theme styles them.
 *
 * The block is a collapsed callout of type `azur-auto`. It is rebuilt in place
 * whenever the properties change, and appended to the end of the note the first
 * time. Everything else in the note is left alone.
 *
 * Visual tagging: each open markdown view gets CSS classes taken from its
 * frontmatter (category, status, threat_level), for example
 * `azur-category-faction`, `azur-status-active`, `azur-threat-high`. Only the
 * view's container element is touched; note files are never modified for this.
 *
 * Display features: Ties panel (two-way relations), "Audit the
 * chronicle" command, automatic cover shape, in-world dates beside start/end,
 * category marks in the file list, and margin contents. None write to notes.
 */
const { Plugin, TFile, Notice, parseYaml } = require("obsidian");

// ---------- filters stay out of the way ----------
// A "Filters" button that carries a count of what is switched on, and a panel that stays folded until it is
// pressed. Every view keeps its search and its main actions in view; the rest of the controls sit behind this.
function azurFilterToggle(parent, panel, cls) {
  const b = parent.createEl("button", { cls: cls || "", attr: { type: "button", "aria-expanded": "false", "aria-label": "Filters" } });
  b.createSpan({ text: "Filters" });
  const badge = b.createSpan({ cls: "azur-filter-count" });
  panel.classList.add("azur-fold");
  const open = (on) => { panel.classList.toggle("is-open", on); b.classList.toggle("is-on", on); b.setAttribute("aria-expanded", String(on)); };
  b.addEventListener("click", () => open(!panel.classList.contains("is-open")));
  return {
    button: b, open,
    setCount: (n) => { badge.textContent = n ? String(n) : ""; b.setAttribute("aria-label", n ? "Filters, " + n + " on" : "Filters"); },
  };
}

// ---------- touch helpers ----------
// A phone has no hover and no wheel: pictures and charts are zoomed by pinching.
function azurIsTouch() {
  try { return !!(window.matchMedia && window.matchMedia("(hover: none)").matches); } catch (e) { return false; }
}
// Two-finger pinch on an element. onPinch(factor, centreX, centreY) is called for every small step,
// with the factor relative to the previous step. reg is the view's registerDomEvent.
function azurPinch(el, onPinch, reg) {
  let last = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  reg(el, "touchstart", (e) => { last = e.touches.length === 2 ? dist(e.touches) : 0; }, { passive: true });
  reg(el, "touchmove", (e) => {
    if (e.touches.length !== 2 || !last) return;
    e.preventDefault();
    const d = dist(e.touches);
    if (d > 0) onPinch(d / last, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
    last = d;
  }, { passive: false });
  reg(el, "touchend", (e) => { last = e.touches.length === 2 ? dist(e.touches) : 0; }, { passive: true });
  reg(el, "touchcancel", () => { last = 0; }, { passive: true });
}

const BLOCK_RE = /^> \[!azur-auto\][^\n]*(?:\n>[^\n]*)*\n?/m;
const DEBOUNCE_MS = 1500;
const LOREBOOK_ATLAS_FOLDER = "03 - Atlas";
const LOREBOOK_HISTORY_FOLDER = "05 - Chronicle";
const LOREBOOK_FILES_FOLDER = "06 - FILES";
const LOREBOOK_DEMO_FOLDER = "00 - Theme demo";

const RELATION_PHRASES = {
  allies: "is allied with",
  rivals: "is a rival of",
  mentors: "was mentored by",
  family: "is family of",
  subordinates: "has as subordinates",
  creators: "was created by",
  parent_factions: "is part of",
  owners: "is owned by",
  counterparts: "is the counterpart of",
  derived_from: "is derived from",
  used_by: "is used by",
  participants: "involved the participants",
  factions_involved: "involved the factions",
  caused_by: "was caused by",
  led_to: "led to",
  related_to: "is related to",
  other_relations: "is related to",
  enemies: "is an enemy of",
  deep_hatred: "deeply hates",
  respect: "respects",
  friends: "is friends with",
  afraid_of: "is afraid of",
  romantic: "is romantically involved with",
  complicated: "has a complicated bond with",
  parents: "has as parents",
  children: "has as children",
  spouses: "is married to",
  partners: "is partnered with",
  lovers: "is the lover of",
};

// Short on purpose: it is the callout title, shown in a narrow column. The block is rebuilt from properties, so edit those, not this.
const DEFAULT_STATUSES = new Set(["alive", "active"]);
const TITLE = "Record (auto-generated)";

// ===== configuration =====
// Settings that the display modules read at run time. CFG is rebuilt from
// plugin.settings by lorebookApplyConfig(), which runs in onload and again after
// every change in the settings tab, so edits apply without a reload.
const LOREBOOK_DEFAULT_MONTHS = [
  "Prosinets", "Sechen", "Berezozol", "Kveten", "Traven", "Cherven",
  "Lipets", "Serpen", "Veresen", "Listopad", "Gruden", "Studen",
];

let CFG = {
  entryTypes: new Set(["Encyclopedia", "Location", "History"]),
  excludedFolders: [LOREBOOK_DEMO_FOLDER + "/"],
  months: LOREBOOK_DEFAULT_MONTHS.slice(),
  monthsEnabled: true,
  dateKeys: ["start", "end"],
  calendar: null, // the cleaned calendar (azurCalendar); null = nothing configured
  relations: Object.assign({}, RELATION_PHRASES),
  worldName: "",
};

const lbStrings = (value) =>
  (Array.isArray(value) ? value : []).map((v) => String(v == null ? "" : v).trim()).filter(Boolean);

/** Split "a, b ,c" into ["a", "b", "c"]. */
function lbSplitList(raw) {
  return String(raw == null ? "" : raw).split(",").map((v) => v.trim()).filter(Boolean);
}

/** Return the extra relations as a clean { key: phrase } object, or null if the value is unusable. */
function lbCleanRelations(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const [key, phrase] of Object.entries(value)) {
    if (typeof phrase !== "string") return null;
    const k = key.trim();
    const p = phrase.trim();
    if (!k || !p) return null;
    out[k] = p;
  }
  return out;
}

function lorebookApplyConfig(settings) {
  const st = settings || {};
  const types = new Set(lbStrings(st.entryTypes));
  if (!types.size) for (const type of LOREBOOK_DEFAULT_SETTINGS.entryTypes) types.add(type);
  types.add("History");
  for (const { type } of azurConfiguredTemplates(st)) types.add(type);
  for (const type of Object.keys(st.schema?.types || {})) {
    if (!Object.hasOwn(AZUR_DEFAULT_SCHEMA.types, type)) types.add(type);
  }
  const folders = lbStrings(st.excludedFolders)
    .map((f) => f.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .map((f) => f + "/");
  const months = lbStrings(st.months);
  CFG = {
    entryTypes: types,
    excludedFolders: folders,
    months: months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS.slice(),
    monthsEnabled: st.monthsEnabled !== false,
    dateKeys: lbStrings(st.dateKeys),
    calendar: azurCalendar.clean(st.calendar),
    relations: Object.assign({}, RELATION_PHRASES, lbCleanRelations(st.extraRelations) || {}),
    worldName: typeof st.worldName === "string" ? st.worldName.trim() : "",
  };
}

// ===== privacy and player export: pure helpers =====
// Who may see a note, how a secret callout is read, and how a note is cleaned for a group of players.
// Nothing here touches Obsidian. This layer is trust based: a hidden note is left out of Lorebook's views and the
// file explorer, but the file itself is still in the vault.

const AZUR_AUTHOR_KEY = "lorebook-author";

/** "[[Alex|x]]", " Alex " -> "alex". */
function azurPrivNorm(value) {
  return String(value == null ? "" : value).replace(/^\s*!?\[\[|\]\]\s*$/g, "").split("|")[0].trim().toLowerCase();
}

/**
 * Who a visible_to value names. null: everyone (missing, empty text, or "everyone").
 * A list is the people and groups it names; an empty list is only the author.
 */
function azurAudienceList(value) {
  if (value == null) return null;
  const out = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    if (item == null) continue;
    for (const part of typeof item === "string" ? item.split(",") : [item]) {
      const n = azurPrivNorm(part);
      if (n && n !== "[]") out.push(n);
    }
  }
  if (out.includes("everyone")) return null;
  if (Array.isArray(value)) return out;
  return out.length ? out : null;
}

/** { "Players": ["Alex"] } -> Map("players" -> Set("alex")). A Map passes through. */
function azurNormGroups(groups) {
  if (groups instanceof Map) return groups;
  const map = new Map();
  if (groups && typeof groups === "object") {
    for (const [name, members] of Object.entries(groups)) {
      const key = azurPrivNorm(name);
      if (!key) continue;
      const set = map.get(key) || new Set();
      for (const m of Array.isArray(members) ? members : [members]) {
        const n = azurPrivNorm(m);
        if (n) set.add(n);
      }
      map.set(key, set);
    }
  }
  return map;
}

/** True when the person `me` (already normalised) is named in the list, directly or through a group. */
function azurAudienceHas(list, me, groups) {
  const gm = azurNormGroups(groups);
  for (const x of list) {
    if (x === me) return true;
    const g = gm.get(x);
    if (g && g.has(me)) return true;
  }
  return false;
}

function azurAuthorIs(author, me) {
  for (const a of Array.isArray(author) ? author : [author]) if (a != null && azurPrivNorm(a) === me) return true;
  return false;
}

/**
 * The one rule of who sees a note. note: { author, visibleTo }. No viewer (no name on this device) means
 * privacy is off and everything is visible.
 */
function azurCanSee(note, viewer, groups) {
  const me = azurPrivNorm(viewer);
  if (!me) return true;
  const list = azurAudienceList(note ? note.visibleTo : undefined);
  if (list === null) return true;
  if (azurAuthorIs(note ? note.author : undefined, me)) return true;
  return azurAudienceHas(list, me, groups);
}

const AZUR_SECRET_HEAD = /^\s*((?:>\s?)+)\[!secret(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/i;

/** Who a secret callout is for. null: everyone; a list of names and groups; [] is only the author. */
function azurSecretAudience(meta, title) {
  const t = String(meta || "").trim() || String(title || "").trim();
  if (!t || /^secret$/i.test(t)) return [];
  const list = azurAudienceList(t);
  if (list === null) return /everyone/i.test(t) ? null : [];
  return list;
}

/** Split a note into its frontmatter text and the rest. */
function azurSplitMd(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md);
  if (!m) return { fm: null, head: "", body: md };
  return { fm: m[1], head: m[0], body: md.slice(m[0].length) };
}

function azurQuoteDepth(line) {
  const m = /^\s*((?:>\s?)+)/.exec(line);
  return m ? m[1].replace(/\s/g, "").length : 0;
}

/**
 * Take the secret callouts the reader may not see out of a note. canSee(list) gets the audience of one callout
 * (null for everyone, [] for the author only) and says whether the reader is in it.
 * Returns { text, removed }.
 */
function azurStripSecrets(md, canSee) {
  const { head, body } = azurSplitMd(String(md));
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const out = [];
  let removed = 0, fence = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ""; out.push(line); continue; }
    const h = fence ? null : AZUR_SECRET_HEAD.exec(line);
    if (!h) { out.push(line); continue; }
    const depth = h[1].replace(/\s/g, "").length;
    let j = i + 1;
    while (j < lines.length && azurQuoteDepth(lines[j]) >= depth) j++;
    const aud = azurSecretAudience(h[2], h[3]);
    if (aud === null || canSee(aud)) { out.push(line); continue; }
    removed++;
    if (out.length && out[out.length - 1].trim() === "" && (j >= lines.length || lines[j].trim() === "")) out.pop();
    i = j - 1;
  }
  return { text: head + out.join(eol), removed };
}

const AZUR_WIKI = /(!?)\[\[([^\]\n]*?)\]\]/g;
const AZUR_MDLINK = /(!?)\[([^\]\n]*)\]\(([^)\n]+)\)/g;

/** The words shown for a link that is taken out: its alias, else the note name. */
function azurLinkLabel(target, alias, embed) {
  const a = String(alias || "").trim();
  if (a && !(embed && /^\d+(?:x\d+)?$/.test(a))) return a;
  const name = String(target).split("#")[0].trim().split("/").pop().replace(/\.md$/i, "");
  return name || String(target).trim();
}

/**
 * Turn the links to left-out notes into plain text. isKept(target, isEmbed) says whether a link target (the text
 * between the brackets, without alias) stays a link. The frontmatter is not touched.
 * Returns { text, changed }.
 */
function azurRewriteLinks(md, isKept) {
  const { head, body } = azurSplitMd(String(md));
  let changed = 0, fence = "";
  const plainWiki = (s) => s.replace(AZUR_WIKI, (all, bang, inner) => {
    const bar = inner.indexOf("|");
    const target = (bar < 0 ? inner : inner.slice(0, bar)).trim();
    const alias = bar < 0 ? "" : inner.slice(bar + 1);
    const path = target.split("#")[0].trim();
    if (!path || path.startsWith("^") || isKept(path, !!bang)) return all;
    changed++;
    return azurLinkLabel(target, alias, !!bang);
  }).replace(AZUR_MDLINK, (all, bang, label, href) => {
    let raw = href.trim().replace(/^<|>$/g, "").replace(/\s+"[^"]*"$/, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#")) return all;
    try { raw = decodeURIComponent(raw); } catch (e) { /* keep as written */ }
    const path = raw.split("#")[0].trim();
    if (!path || isKept(path, !!bang)) return all;
    changed++;
    return label.trim() || azurLinkLabel(path, "", false);
  });
  const lines = body.split("\n").map((line) => {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ""; return line; }
    if (fence) return line;
    return line.split(/(`[^`]*`)/).map((seg, i) => (i % 2 ? seg : plainWiki(seg))).join("");
  });
  return { text: head + lines.join("\n"), changed };
}

const AZUR_FM_KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#:\-"'[\]{}][^:]*?):(?=\s|$)/;

function azurSplitFlow(s) {
  const out = [];
  let cur = "", q = "", depth = 0;
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = ""; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === "[" || ch === "{") depth++;
    if (ch === "]" || ch === "}") depth--;
    if (ch === "," && depth <= 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Clean the frontmatter text of a note for players. Properties named in `drop` go. A link to a left-out note
 * becomes plain text; in a list it is dropped (a list left empty goes too). Other formatting stays as it was.
 * Returns { text, dropped } (dropped: the keys that were removed).
 */
function azurRewriteFrontmatter(fmText, isKept, drop) {
  const dropSet = new Set((drop || []).map(azurPrivNorm));
  const blocks = [];
  let cur = null;
  for (const line of String(fmText).split(/\r?\n/)) {
    const m = /^\s/.test(line) ? null : AZUR_FM_KEY.exec(line);
    if (m) { cur = { key: m[1].replace(/^["']|["']$/g, ""), head: m[0], lines: [line] }; blocks.push(cur); }
    else if (cur) cur.lines.push(line);
    else blocks.push({ key: null, lines: [line] });
  }
  const bad = (inner) => {
    const t = inner.split("|")[0].split("#")[0].trim();
    return !!t && !t.startsWith("^") && !isKept(t, false);
  };
  const hasBad = (s) => { AZUR_WIKI.lastIndex = 0; let m; while ((m = AZUR_WIKI.exec(s))) if (bad(m[2])) return true; return false; };
  const plain = (s) => s.replace(AZUR_WIKI, (all, bang, inner) => {
    if (!bad(inner)) return all;
    const bar = inner.indexOf("|");
    return azurLinkLabel(bar < 0 ? inner : inner.slice(0, bar), bar < 0 ? "" : inner.slice(bar + 1), false);
  });
  const out = [], dropped = [];
  for (const b of blocks) {
    if (b.key === null) { out.push(...b.lines); continue; }
    if (dropSet.has(azurPrivNorm(b.key))) { dropped.push(b.key); continue; }
    const rest = b.lines[0].slice(b.head.length);
    if (!hasBad(b.lines.join("\n"))) { out.push(...b.lines); continue; }
    if (rest.trim() === "" || rest.trim().startsWith("#")) {
      // a block list
      let gone = 0, left = 0;
      const keep = [b.lines[0]];
      for (const l of b.lines.slice(1)) {
        const item = /^\s*-\s+(.*)$/.exec(l);
        if (item && hasBad(item[1])) { gone++; continue; }
        if (item) left++;
        keep.push(l);
      }
      if (gone && !left) { dropped.push(b.key); continue; }
      out.push(...keep);
      continue;
    }
    const t = rest.trim();
    if (t.startsWith("[") && !t.startsWith("[[") && t.endsWith("]")) {
      // a list written on one line
      const items = azurSplitFlow(t.slice(1, -1));
      const keep = items.filter((x) => !hasBad(x));
      if (!keep.length) { dropped.push(b.key); continue; }
      out.push(b.head + " [" + keep.join(", ") + "]", ...b.lines.slice(1));
      continue;
    }
    const whole = /^(["']?)\[\[([^\]]*)\]\]\1\s*(#.*)?$/.exec(t);
    if (whole && bad(whole[2])) {
      const bar = whole[2].indexOf("|");
      const label = azurLinkLabel(bar < 0 ? whole[2] : whole[2].slice(0, bar), bar < 0 ? "" : whole[2].slice(bar + 1), false);
      out.push(b.head + " " + JSON.stringify(label), ...b.lines.slice(1));
      continue;
    }
    out.push(plain(b.lines[0]), ...b.lines.slice(1).map(plain));
  }
  return { text: out.join(/\r\n/.test(fmText) ? "\r\n" : "\n"), dropped };
}

/** Every link target in a note's text (wikilinks, embeds, markdown links): [{ target, embed }]. */
function azurUsedTargets(text) {
  const out = [];
  let m;
  const wiki = new RegExp(AZUR_WIKI.source, "g");
  while ((m = wiki.exec(text))) {
    const target = m[2].split("|")[0].split("#")[0].trim();
    if (target) out.push({ target, embed: !!m[1] });
  }
  const md = new RegExp(AZUR_MDLINK.source, "g");
  while ((m = md.exec(text))) {
    let raw = m[3].trim().replace(/^<|>$/g, "").replace(/\s+"[^"]*"$/, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#")) continue;
    try { raw = decodeURIComponent(raw); } catch (e) { /* keep as written */ }
    raw = raw.split("#")[0].trim();
    if (raw) out.push({ target: raw, embed: !!m[1] });
  }
  return out;
}

/** What a group, or one person, is for an export: { label, name, isGroup, members }. null when it does not exist. */
function azurExportAudience(choice, groups) {
  if (!choice || !choice.name) return null;
  if (choice.type === "group") {
    const key = Object.keys(groups || {}).find((k) => azurPrivNorm(k) === azurPrivNorm(choice.name));
    if (key === undefined) return null;
    const members = (Array.isArray(groups[key]) ? groups[key] : []).map((x) => String(x).trim()).filter(Boolean);
    return { label: key, name: key, isGroup: true, members };
  }
  return { label: String(choice.name).trim(), name: String(choice.name).trim(), isGroup: false, members: [String(choice.name).trim()] };
}

/**
 * Whether a whole audience may see something with this visible_to value and author. A group sees it when it
 * is named, or when every member can see it; the exporting author is not part of the audience.
 */
function azurExportCanSee(visibleTo, author, audience, groups) {
  const list = azurAudienceList(visibleTo);
  if (list === null) return true;
  if (audience.isGroup && list.includes(azurPrivNorm(audience.name))) return true;
  const gm = azurNormGroups(groups);
  const members = audience.members.map(azurPrivNorm).filter(Boolean);
  if (!members.length) return false;
  return members.every((m) => azurAuthorIs(author, m) || azurAudienceHas(list, m, gm));
}

/**
 * Which notes go in an export for an audience. notes: [{ path, fm }]; opts.skip(path) leaves a note out whatever
 * its properties say (excluded folders). Returns { kept, left } (lists of paths).
 */
function azurExportPlan(notes, audience, groups, opts) {
  const kept = [], left = [];
  for (const n of notes) {
    const fm = n.fm || {};
    const skip = opts && opts.skip && opts.skip(n.path);
    if (!skip && azurExportCanSee(fm.visible_to, fm.author, audience, groups)) kept.push(n.path);
    else left.push(n.path);
  }
  return { kept, left };
}

/** The auto-generated Record callout out of a note. It is written from the properties of whoever refreshed it, so it can
 *  name a note the audience may not see; the plugin writes it again from the cleaned properties in the players' vault. */
function azurStripRecord(md) {
  const lines = String(md).split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^>\s*\[!azur-auto\]/.test(lines[i])) {
      while (i + 1 < lines.length && /^>/.test(lines[i + 1])) i++;
      continue;
    }
    out.push(lines[i]);
  }
  while (out.length > 1 && out[out.length - 1].trim() === "" && out[out.length - 2].trim() === "") out.pop();
  return out.join("\n");
}

/**
 * Clean the text of one note for an audience: secrets out, properties dropped, links to left-out notes made plain.
 * isKept(target, isEmbed) as for azurRewriteLinks. Returns { text, secrets, links, dropped }.
 */
function azurCleanNote(md, audience, groups, isKept, drop) {
  const text = String(md);
  const { fm } = azurSplitMd(text);
  let author;
  const a = fm == null ? null : /^author:[ \t]*(.*)$/m.exec(fm);
  if (a) author = a[1].trim().replace(/^["']|["']$/g, "");
  const stripped = azurStripSecrets(azurStripRecord(text), (aud) => azurExportCanSee(aud, author, audience, groups));
  const linked = azurRewriteLinks(stripped.text, isKept);
  const parts = azurSplitMd(linked.text);
  let out = linked.text, dropped = [];
  if (parts.fm != null) {
    const r = azurRewriteFrontmatter(parts.fm, isKept, ["visible_to"].concat(drop || []));
    dropped = r.dropped;
    const eol = /\r\n/.test(parts.head) ? "\r\n" : "\n";
    const tail = /(\r?\n|)$/.exec(parts.head)[1];
    out = "---" + eol + r.text + eol + "---" + tail + parts.body;
  }
  return { text: out, secrets: stripped.removed, links: linked.changed, dropped };
}

/** A canvas without the cards for left-out notes (and the lines to them). Returns { text, removed } or null. */
function azurFilterCanvas(json, isKeptFile, cleanText) {
  let doc;
  try { doc = JSON.parse(json); } catch (e) { return null; }
  if (!doc || typeof doc !== "object") return null;
  const gone = new Set();
  if (Array.isArray(doc.nodes)) {
    doc.nodes = doc.nodes.filter((n) => {
      if (n && n.type === "file" && typeof n.file === "string" && !isKeptFile(n.file)) { gone.add(n.id); return false; }
      return true;
    });
    if (cleanText) for (const n of doc.nodes) if (n && n.type === "text" && typeof n.text === "string") n.text = cleanText(n.text);
  }
  if (Array.isArray(doc.edges)) doc.edges = doc.edges.filter((e) => !(e && (gone.has(e.fromNode) || gone.has(e.toNode))));
  return { text: JSON.stringify(doc, null, "\t"), removed: gone.size };
}

/**
 * The groups field of the settings: one group per line ("Players: Alex, Mira"), or a JSON object.
 * Returns an object of name -> list of names, or null when the text does not make sense.
 */
function azurParseGroups(text) {
  const raw = String(text == null ? "" : text).trim();
  if (!raw) return {};
  let obj;
  if (raw[0] === "{") {
    try { obj = JSON.parse(raw); } catch (e) { return null; }
  } else {
    obj = {};
    for (const line of raw.split(/\r?\n/)) {
      const l = line.trim();
      if (!l || l.startsWith("#")) continue;
      const i = l.indexOf(":");
      if (i < 1) return null;
      obj[l.slice(0, i).trim()] = l.slice(i + 1).split(",");
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const name = k.trim();
    const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : null;
    if (!name || !arr) return null;
    const members = [];
    for (const m of arr) {
      if (typeof m !== "string") return null;
      if (m.trim()) members.push(m.trim());
    }
    out[name] = members;
  }
  return out;
}

function azurGroupsText(groups) {
  return Object.entries(groups || {}).map(([k, v]) => k + ": " + (Array.isArray(v) ? v : []).join(", ")).join("\n");
}

// ===== privacy: the viewer of this device =====
// The name lives in this device's own storage, never in data.json (which syncs with the vault).
const AZUR_PRIVACY = { viewer: "", groups: new Map(), groupsRaw: {}, app: null };

function azurAuthorFallbackKey(app) {
  let vault = "";
  try { vault = app && app.vault && typeof app.vault.getName === "function" ? app.vault.getName() : ""; } catch (e) { /* none */ }
  return AZUR_AUTHOR_KEY + ":" + vault;
}

function azurAuthorLoad(app) {
  try {
    if (app && typeof app.loadLocalStorage === "function") return String(app.loadLocalStorage(AZUR_AUTHOR_KEY) || "").trim();
  } catch (e) { /* fall back */ }
  try { return String(window.localStorage.getItem(azurAuthorFallbackKey(app)) || "").trim(); } catch (e) { return ""; }
}

function azurAuthorSave(app, name) {
  const value = String(name || "").trim();
  try {
    if (app && typeof app.saveLocalStorage === "function") { app.saveLocalStorage(AZUR_AUTHOR_KEY, value || null); return; }
  } catch (e) { /* fall back */ }
  try {
    if (value) window.localStorage.setItem(azurAuthorFallbackKey(app), value);
    else window.localStorage.removeItem(azurAuthorFallbackKey(app));
  } catch (e) { /* storage is blocked */ }
}

const azurViewer = () => AZUR_PRIVACY.viewer;

function azurFmVisible(fm) {
  if (!AZUR_PRIVACY.viewer || !fm) return true;
  return azurCanSee({ author: fm.author, visibleTo: fm.visible_to }, AZUR_PRIVACY.viewer, AZUR_PRIVACY.groups);
}

/** Whether the viewer of this device may see the note at this path. Anything that is not a note is visible. */
function azurPathVisible(path) {
  const app = AZUR_PRIVACY.app;
  if (!AZUR_PRIVACY.viewer || !app) return true;
  const file = app.vault.getAbstractFileByPath(path);
  if (!file || file.extension !== "md") return true;
  const cache = app.metadataCache.getFileCache(file);
  return azurFmVisible(cache && cache.frontmatter);
}

/** The frontmatter lines of a visible_to value (names, or [] for only the author). */
function azurVisibleLines(list) {
  return list.length ? ["visible_to:"].concat(list.map((n) => "  - " + JSON.stringify(n))) : ["visible_to: []"];
}

/** The author may change who sees a note; so may anyone while the note has no author or privacy is off. */
function azurMayChange(fm) {
  return !AZUR_PRIVACY.viewer || !fm || fm.author == null || String(fm.author).trim() === "" || azurAuthorIs(fm.author, azurPrivNorm(AZUR_PRIVACY.viewer));
}

/** True when a link points at a note this viewer may not see. */
function azurHiddenLink(raw, sourcePath) {
  const app = AZUR_PRIVACY.app;
  if (!AZUR_PRIVACY.viewer || !app) return false;
  const m = /\[\[([^\]|#]+)/.exec(String(raw));
  const target = (m ? m[1] : String(raw)).trim();
  if (!target) return false;
  const dest = app.metadataCache.getFirstLinkpathDest(target, sourcePath || "");
  return !!dest && dest.extension === "md" && !azurPathVisible(dest.path);
}

// Bases (the core plugin) lists notes by a query Lorebook does not control, so hidden notes are hidden
// on screen. A rendered item (table row, card, list item, kanban card) carries no path of its own; the
// note it stands for is the file link in its `file.name` cell. cands are the links found inside one
// item, in page order: { prop: the data-property of the cell holding the link, href, isPath: href is
// the exact path of a file }. The `file.name` link wins; without that column the first link that is a
// file's exact path (a plain link property holds link text, not a path) stands in. null: unknown.
function azurBasesPick(cands) {
  const list = Array.isArray(cands) ? cands : [];
  const named = list.find((c) => c && c.href && c.prop === "file.name");
  if (named) return named.href;
  const pathed = list.find((c) => c && c.href && c.isPath);
  if (pathed) return pathed.href;
  // Cards (and lists) often show the note's name as plain text, not a link: the name is then all there is, and it
  // is marked with a leading NUL so it is looked up by file name instead of by path
  const plain = list.find((c) => c && !c.href && c.name && c.prop === "file.name");
  return plain ? "\u0000" + String(plain.name).trim() : null;
}

/**
 * What to do with each rendered Bases item: "hide", "show", or "keep" (the item could not be tied to a
 * note, so its mark stays as it was). hrefs: one per item (null when unknown). pathOf turns an href into
 * a note path (or null), canSee says whether the viewer may see that path. No viewer: nothing is hidden.
 */
function azurBasesVerdicts(hrefs, viewer, pathOf, canSee) {
  return (hrefs || []).map((href) => {
    if (!azurPrivNorm(viewer)) return "show";
    if (href == null || href === "") return "keep";
    const path = pathOf(href);
    if (!path) return "keep";
    return canSee(path) ? "show" : "hide";
  });
}

/** A note's text as this viewer may read it: the secret callouts meant for others are taken out. */
function azurHideSecretsFor(md, fm) {
  if (!AZUR_PRIVACY.viewer) return md;
  return azurStripSecrets(md, (aud) => azurCanSee({ author: fm && fm.author, visibleTo: aud }, AZUR_PRIVACY.viewer, AZUR_PRIVACY.groups)).text;
}

// Files in an excluded folder (by default the theme demo) are not part of the
// world, so the Ties index and the audit leave them out.

// Notes in an excluded folder (by default the theme demo) are kept out of the world. When the note
// a view is about lives in one, that folder is the world for the view, so the demo stays usable.
function azurScope(settings, focusPath) {
  const ex = (settings && Array.isArray(settings.excludedFolders) ? settings.excludedFolders : [])
    .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
  const home = focusPath ? ex.find((p) => String(focusPath).startsWith(p)) : "";
  return (path) => (home ? String(path).startsWith(home) : !ex.some((p) => String(path).startsWith(p))) && azurPathVisible(path);
}
// Boards and folios are saved under the pictures folder (06 - FILES by default), in a folder of their own. A
// value saved by an earlier version ("Boards", "Folios" on their own) counts as not chosen.
function azurOutputFolder(settings, key, sub) {
  const set = settings && typeof settings[key] === "string" ? settings[key].trim() : "";
  if (set && set !== sub) return set;
  return ((settings && settings.imageFolder) || LOREBOOK_FILES_FOLDER) + "/" + sub;
}
const isWorldFile = (file) => isWorldPath(String(file?.path)) && azurPathVisible(String(file?.path));
function isWorldPath(path) {
  return !CFG.excludedFolders.some((folder) => path.startsWith(folder));
}

function azurIsEntryFm(fm) {
  return !!fm && CFG.entryTypes.has(String(fm.type ?? "").trim());
}

function azurIsHistoricalEvent(record) {
  return !!record && /^(?:event|historical event)$/i.test(record.category);
}

function azurIsLoreLocation(record) {
  return !!record && /^location$/i.test(record.type);
}

function azurLorePathInScope(_plugin, sourceFile, path) {
  const demo = LOREBOOK_DEMO_FOLDER + "/";
  if (sourceFile?.path.startsWith(demo)) return path.startsWith(demo) && azurPathVisible(path);
  return !path.startsWith(demo) && isWorldPath(path) && azurPathVisible(path);
}

// Read the fictional date components without applying Gregorian month lengths.
function azurLoreDate(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    value = value.toISOString().slice(0, 10);
  }
  const m = /^(\d{3,4})-(\d{2})-(\d{2})$/.exec(String(value ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > (CFG.calendar?.monthDays ? azurCalendar.maxDay(CFG.calendar) : 31)) return null;
  return { year, month, day, ordinal: year * 10000 + month * 100 + day };
}

function azurLoreDateText(date) {
  return [date.year, date.month, date.day].map((n, i) => String(n).padStart(i ? 2 : 4, "0")).join("-");
}

// ===== calendar and eras =====
// An optional in-world calendar: weekday names, month lengths, a leap rule and eras. Pure helpers, no Obsidian.
// With nothing configured every helper behaves as before: no weekday, no era, any day 1-31, and the plain
// "D Month (MM), Y" text. A date is { year, month, day }. The year may be zero or negative here (an era can
// start before year 1); the YYYY-MM-DD property format itself is unchanged.
// Day numbers count days from year 1, month 1, day 1 (which is day 0). The leap rule only applies to years
// above zero; years zero and below use the plain month lengths. While no month lengths are set, arithmetic
// assumes 30 days a month (the date text and the audit still accept any day 1-31).
const azurCalendar = (function () {
  const PLAIN_MONTH = 30, MAX_DAY = 99, MAX_WEEKDAYS = 30, MAX_ERAS = 40, MAX_YEAR = 1e7;
  const cleaned = new WeakSet();
  let plain = null;

  const toInt = (v) => {
    if (typeof v === "string" && /^\s*[+-]?\d+\s*$/.test(v)) v = Number(v);
    return typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= MAX_YEAR ? v : null;
  };
  const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
  const defaultLeap = () => ({ every: 0, month: 1, extraDays: 1 });

  // Each check returns { value, problem }: the usable value (or the default) and a short reason when the input is bad.
  function checkWeekdays(raw) {
    if (raw == null || raw === "") return { value: [], problem: "" };
    if (!Array.isArray(raw)) return { value: [], problem: "Weekday names must be a list." };
    const names = raw.map(text).filter(Boolean);
    if (names.length > MAX_WEEKDAYS) return { value: [], problem: `Use at most ${MAX_WEEKDAYS} weekday names.` };
    return { value: names, problem: "" };
  }

  function checkMonthDays(raw) {
    if (raw == null || raw === "" || (Array.isArray(raw) && !raw.length)) return { value: null, problem: "" };
    const bad = { value: null, problem: `Days per month need exactly 12 whole numbers from 1 to ${MAX_DAY}.` };
    if (!Array.isArray(raw) || raw.length !== 12) return bad;
    const days = raw.map(toInt);
    if (days.some((d) => d === null || d < 1 || d > MAX_DAY)) return bad;
    return { value: days, problem: "" };
  }

  function checkLeap(raw, monthDays) {
    if (raw == null) return { value: defaultLeap(), problem: "" };
    const bad = (problem) => ({ value: defaultLeap(), problem });
    if (typeof raw !== "object" || Array.isArray(raw)) return bad("The leap rule is not valid.");
    const every = raw.every == null || raw.every === "" ? 0 : toInt(raw.every);
    if (every === null || every < 0) return bad("A leap year comes every N years: use a whole number, or 0 for none.");
    if (every === 0) return { value: defaultLeap(), problem: "" };
    const month = raw.month == null || raw.month === "" ? 1 : toInt(raw.month);
    if (month === null || month < 1 || month > 12) return bad("The leap month must be a number from 1 to 12.");
    const extraDays = raw.extraDays == null || raw.extraDays === "" ? 1 : toInt(raw.extraDays);
    if (extraDays === null || extraDays < 1 || extraDays > MAX_DAY) return bad("Extra days must be a whole number of at least 1.");
    const base = monthDays ? monthDays[month - 1] : PLAIN_MONTH;
    if (base + extraDays > MAX_DAY) return bad(`A month cannot be longer than ${MAX_DAY} days.`);
    return { value: { every, month, extraDays }, problem: "" };
  }

  // Bad items are dropped from the value; the problem names the first one.
  function checkEras(raw) {
    if (raw == null || raw === "") return { value: [], problem: "" };
    if (!Array.isArray(raw)) return { value: [], problem: "Eras must be a list." };
    let problem = "";
    const eras = [];
    raw.forEach((item, i) => {
      const o = item && typeof item === "object" && !Array.isArray(item) ? item : null;
      const name = o ? text(o.name) : "";
      const start = o ? toInt(o.start) : null;
      if (!name || start === null) { problem = problem || `Era ${i + 1} needs a name and a whole start year.`; return; }
      if (eras.some((e) => e.start === start)) { problem = problem || `Two eras start in year ${start}.`; return; }
      eras.push({ name, short: text(o.short) || name, start });
    });
    if (eras.length > MAX_ERAS) return { value: eras.slice(0, MAX_ERAS), problem: `Use at most ${MAX_ERAS} eras.` };
    eras.sort((a, b) => a.start - b.start);
    return { value: eras, problem };
  }

  function checkFirstWeekday(raw, weekdays) {
    if (!weekdays.length || raw == null || raw === "") return { value: 0, problem: "" };
    const n = toInt(raw);
    if (n === null || n < 0 || n >= weekdays.length) return { value: 0, problem: "Choose one of the weekdays." };
    return { value: n, problem: "" };
  }

  /** Any value in, a complete and valid calendar out. Missing or bad parts fall back to "nothing configured". */
  function cleanCalendar(raw) {
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const weekdays = checkWeekdays(r.weekdays).value;
    const monthDays = checkMonthDays(r.monthDays).value;
    const cal = {
      weekdays,
      monthDays,
      leap: checkLeap(r.leap, monthDays).value,
      eras: checkEras(r.eras).value,
      firstWeekday: checkFirstWeekday(r.firstWeekday, weekdays).value,
    };
    cleaned.add(cal);
    return cal;
  }

  // Every helper accepts a raw or missing calendar too.
  function norm(cal) {
    if (cal && cleaned.has(cal)) return cal;
    if (cal == null) return plain || (plain = cleanCalendar(null));
    return cleanCalendar(cal);
  }

  const validMonth = (m) => Number.isInteger(m) && m >= 1 && m <= 12;
  const validDate = (d) => !!d && Number.isInteger(d.year) && validMonth(d.month) && Number.isInteger(d.day) && d.day >= 1;
  const baseLength = (c, month) => (c.monthDays ? c.monthDays[month - 1] : PLAIN_MONTH);
  const baseYear = (c) => { let n = 0; for (let m = 1; m <= 12; m++) n += baseLength(c, m); return n; };

  function isLeapYear(cal, year) {
    const c = norm(cal);
    return c.leap.every > 0 && Number.isInteger(year) && year > 0 && year % c.leap.every === 0;
  }

  function daysInMonth(cal, year, month) {
    const c = norm(cal);
    if (!validMonth(month)) return 0;
    return baseLength(c, month) + (month === c.leap.month && isLeapYear(c, year) ? c.leap.extraDays : 0);
  }

  function daysInYear(cal, year) {
    const c = norm(cal);
    return baseYear(c) + (isLeapYear(c, year) ? c.leap.extraDays : 0);
  }

  // Days from the start of year 1 to the start of `year` (negative before year 1). Closed form: leap years are the
  // multiples of `every` among 1..year-1, and years of zero and below are never leap.
  function daysBeforeYear(c, year) {
    const yb = baseYear(c);
    if (year >= 1) return (year - 1) * yb + (c.leap.every > 0 ? c.leap.extraDays * Math.floor((year - 1) / c.leap.every) : 0);
    return -(1 - year) * yb;
  }

  /** Whole days from 1/1/1 to the date (day 0 is year 1, month 1, day 1). null for an unusable date. */
  function toDayNumber(cal, date) {
    const c = norm(cal);
    if (!validDate(date)) return null;
    let n = daysBeforeYear(c, date.year);
    for (let m = 1; m < date.month; m++) n += daysInMonth(c, date.year, m);
    return n + date.day - 1;
  }

  /** The inverse of toDayNumber: { year, month, day }, or null when n is not a whole number. */
  function fromDayNumber(cal, n) {
    const c = norm(cal);
    if (!Number.isSafeInteger(n)) return null;
    const yb = baseYear(c);
    const average = yb + (c.leap.every > 0 ? c.leap.extraDays / c.leap.every : 0);
    let year = Math.floor(n / (n < 0 ? yb : average)) + 1;
    while (daysBeforeYear(c, year) > n) year--;
    while (daysBeforeYear(c, year + 1) <= n) year++;
    let rest = n - daysBeforeYear(c, year);
    for (let month = 1; month <= 12; month++) {
      const length = daysInMonth(c, year, month);
      if (rest < length) return { year, month, day: rest + 1 };
      rest -= length;
    }
    return null;
  }

  /** { index, name } of the weekday, or null when the calendar has no weekdays (or the date is unusable). */
  function weekdayOf(cal, date) {
    const c = norm(cal);
    const w = c.weekdays.length;
    const n = w ? toDayNumber(c, date) : null;
    if (n === null) return null;
    const index = (((c.firstWeekday + n) % w) + w) % w;
    return { index, name: c.weekdays[index] };
  }

  function addDays(cal, date, n) {
    const dn = toDayNumber(cal, date);
    return dn === null || !Number.isSafeInteger(n) ? null : fromDayNumber(cal, dn + n);
  }

  // Months and years keep the day, cut back to the length of the month they land in (31 Veresen + 1 month -> 30 Listopad).
  function addMonths(cal, date, n) {
    const c = norm(cal);
    if (!validDate(date) || !Number.isSafeInteger(n)) return null;
    const total = date.year * 12 + (date.month - 1) + n;
    const year = Math.floor(total / 12), month = total - year * 12 + 1;
    return { year, month, day: Math.min(date.day, daysInMonth(c, year, month)) };
  }

  function addYears(cal, date, n) {
    const c = norm(cal);
    if (!validDate(date) || !Number.isSafeInteger(n)) return null;
    const year = date.year + n;
    return { year, month: date.month, day: Math.min(date.day, daysInMonth(c, year, date.month)) };
  }

  /** Days from a to b: positive when b is later. null for an unusable date. */
  function diffDays(cal, a, b) {
    const x = toDayNumber(cal, a), y = toDayNumber(cal, b);
    return x === null || y === null ? null : y - x;
  }

  /** Whole years, months and days from `birth` to `on`, with the calendar's own month lengths. null when `on` is earlier. */
  function age(cal, birth, on) {
    const c = norm(cal);
    const from = toDayNumber(c, birth), to = toDayNumber(c, on);
    if (from === null || to === null || to < from) return null;
    let k = (on.year - birth.year) * 12 + (on.month - birth.month);
    if (toDayNumber(c, addMonths(c, birth, k)) > to) k--;
    const years = Math.floor(k / 12);
    return { years, months: k - years * 12, days: to - toDayNumber(c, addMonths(c, birth, k)) };
  }

  /** The era a year falls in: { name, short, start, yearInEra } (the era's first year is year 1 of it), or null before the first era. */
  function eraOf(cal, year) {
    const c = norm(cal);
    let found = null;
    for (const era of c.eras) if (era.start <= year) found = era;
    return found ? { name: found.name, short: found.short, start: found.start, yearInEra: year - found.start + 1 } : null;
  }

  /** "853 AS" with an era; the plain year without one. */
  function eraLabel(cal, year) {
    const era = eraOf(cal, year);
    return era ? `${era.yearInEra} ${era.short}` : String(year);
  }

  /** The pieces of the date text: { weekday, day, month, mm, year }. opts: { weekday: false } or { era: false } leave a part out. */
  function formatDateParts(cal, months, date, opts) {
    const c = norm(cal);
    const names = Array.isArray(months) && months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS;
    const o = opts || {};
    const weekday = o.weekday === false ? null : weekdayOf(c, date);
    return {
      weekday: weekday ? weekday.name : "",
      day: date.day,
      month: names[date.month - 1],
      mm: String(date.month).padStart(2, "0"),
      year: o.era === false ? String(date.year) : eraLabel(c, date.year),
    };
  }

  /** "Quintday, 19 Veresen (09), 853 AS". With nothing configured: "19 Veresen (09), 853", the text used until now. */
  function formatDate(cal, months, date, opts) {
    const p = formatDateParts(cal, months, date, opts);
    return `${p.weekday ? p.weekday + ", " : ""}${p.day} ${p.month} (${p.mm}), ${p.year}`;
  }

  /**
   * What is wrong with the day of a date, or null. Only checks when month lengths are configured.
   * { code: "past-end", length } or { code: "leap-day", every } (a leap day in a year that is not a leap year).
   */
  function dayProblem(cal, date) {
    const c = norm(cal);
    if (!c.monthDays || !validDate(date)) return null;
    const length = daysInMonth(c, date.year, date.month);
    if (date.day <= length) return null;
    if (c.leap.every > 0 && date.month === c.leap.month && !isLeapYear(c, date.year) && date.day <= length + c.leap.extraDays) {
      return { code: "leap-day", every: c.leap.every, length };
    }
    return { code: "past-end", length };
  }

  /** The longest day a date may have: 31 while no month lengths are set, else the longest month (at least 31). */
  function maxDay(cal) {
    const c = norm(cal);
    if (!c.monthDays) return 31;
    let longest = 31;
    for (let m = 1; m <= 12; m++) longest = Math.max(longest, baseLength(c, m) + (m === c.leap.month && c.leap.every > 0 ? c.leap.extraDays : 0));
    return longest;
  }

  // Settings text <-> calendar parts. Each parser returns { value, problem }.
  const parseWeekdaysText = (s) => checkWeekdays(String(s == null ? "" : s).split(",").map((v) => v.trim()).filter(Boolean));
  const parseMonthDaysText = (s) => checkMonthDays(String(s == null ? "" : s).split(/[\s,;]+/).filter(Boolean));
  function parseErasText(s) {
    const eras = [];
    let problem = "";
    String(s == null ? "" : s).split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const parts = line.split("|").map((p) => p.trim());
      const start = toInt(parts[parts.length - 1]);
      if (parts.length < 2 || parts.length > 3 || !parts[0] || start === null) {
        problem = problem || `Line ${i + 1}: write Name | short | start year, for example Age of Sails | AS | 1.`;
        return;
      }
      eras.push({ name: parts[0], short: parts.length === 3 ? parts[1] : "", start });
    });
    const checked = checkEras(eras);
    return { value: checked.value, problem: problem || checked.problem };
  }
  const weekdaysText = (cal) => norm(cal).weekdays.join(", ");
  const monthDaysText = (cal) => (norm(cal).monthDays || []).join(", ");
  const erasText = (cal) => norm(cal).eras.map((e) => `${e.name} | ${e.short} | ${e.start}`).join("\n");

  return {
    clean: cleanCalendar, cleanCalendar, checkLeap, checkFirstWeekday, isLeapYear, daysInMonth, daysInYear, toDayNumber, fromDayNumber,
    weekdayOf, addDays, addMonths, addYears, diffDays, age, eraOf, eraLabel, formatDate, formatDateParts, dayProblem, maxDay,
    parseWeekdaysText, parseMonthDaysText, parseErasText, weekdaysText, monthDaysText, erasText,
  };
})();

/** Audit messages for the start and end of a note whose day does not exist in the configured calendar. Empty unless month lengths are set. */
function azurAuditCalendarDays(fm) {
  const out = [];
  if (!CFG.calendar || !CFG.calendar.monthDays || !fm) return out;
  for (const key of ["start", "end"]) {
    const date = azurLoreDate(fm[key]);
    const problem = date && azurCalendar.dayProblem(CFG.calendar, date);
    if (!problem) continue;
    const month = CFG.months[date.month - 1];
    out.push(problem.code === "leap-day"
      ? `${key}: invalid leap day, ${date.day} ${month} in year ${date.year}, but year ${date.year} is not a leap year (one comes every ${problem.every} years).`
      : `${key}: day ${date.day} is past the end of ${month} in year ${date.year}, which has ${problem.length} days.`);
  }
  return out;
}

function azurLoreLinkTarget(value) {
  if (typeof value !== "string") return "";
  const link = /^\s*!?\[\[([^\]]+)\]\]\s*$/.exec(value);
  return (link ? link[1].split("|", 1)[0] : value).split("#", 1)[0].trim();
}

function azurLoreGraph(records, resolve) {
  const byPath = new Map(records.map((record) => [record.path, record]));
  const indexes = new Map(), empty = Object.freeze([]);
  function index(key) {
    let result = indexes.get(key);
    if (result) return result;
    const out = new Map(), into = new Map();
    for (const source of records) {
      const raw = source.fm[key];
      if (raw == null) continue;
      const seen = new Set();
      for (const item of Array.isArray(raw) ? raw : [raw]) {
        const target = azurLoreLinkTarget(item);
        if (!target) continue;
        const destination = byPath.get(resolve(target, source.path));
        if (!destination || seen.has(destination.path)) continue;
        seen.add(destination.path);
        if (!out.has(source.path)) out.set(source.path, []);
        if (!into.has(destination.path)) into.set(destination.path, []);
        out.get(source.path).push(destination);
        into.get(destination.path).push(source);
      }
    }
    result = { out, into };
    indexes.set(key, result);
    return result;
  }
  return {
    records, byPath,
    outgoing: (path, key) => index(key).out.get(path) || empty,
    incoming: (path, key) => index(key).into.get(path) || empty,
  };
}

function azurLoreGraphFor(plugin, sourceFile = null) {
  const { vault, metadataCache } = plugin.app;
  const records = [];
  for (const file of vault.getMarkdownFiles()) {
    if (!azurLorePathInScope(plugin, sourceFile, file.path)) continue;
    const fm = metadataCache.getFileCache(file)?.frontmatter;
    if (!fm || !(azurIsEntryFm(fm) || Object.hasOwn(fm, "atlas_image"))) continue;
    records.push({ path: file.path, name: file.basename, type: String(fm.type ?? "").trim(),
      category: String(fm.category ?? "").trim(), fm, file });
  }
  return azurLoreGraph(records, (target, sourcePath) => metadataCache.getFirstLinkpathDest(target, sourcePath)?.path);
}

function azurCausalEvents(graph, path, direction) {
  const causes = direction === "causes";
  const found = new Map();
  for (const record of graph.outgoing(path, causes ? "caused_by" : "led_to")) {
    if (azurIsHistoricalEvent(record)) found.set(record.path, record);
  }
  for (const record of graph.incoming(path, causes ? "led_to" : "caused_by")) {
    if (azurIsHistoricalEvent(record)) found.set(record.path, record);
  }
  return Array.from(found.values());
}

function azurContinuityIssues(graph) {
  const issues = [], dates = new Map();
  const range = (entry) => {
    if (!dates.has(entry.path)) {
      const start = azurLoreDate(entry.fm.start), end = azurLoreDate(entry.fm.end);
      dates.set(entry.path, { start, end, valid: !start || !end || end.ordinal >= start.ordinal });
    }
    return dates.get(entry.path);
  };
  const warn = (code, note, related, message) => issues.push({
    kind: "continuity", code, severity: "warn", note, related, message,
  });
  for (const event of graph.records) {
    if (!azurIsHistoricalEvent(event)) continue;
    const time = range(event);
    if (!time.valid) continue;
    for (const cause of azurCausalEvents(graph, event.path, "causes")) {
      if (cause.path === event.path) {
        warn("event-causes-itself", event, [], `${event.name} is listed as its own cause.`);
      } else {
        const prior = range(cause);
        if (time.start && prior.start && prior.valid && time.start.ordinal < prior.start.ordinal) {
          warn("cause-starts-later", event, [cause], `${event.name} starts on ${azurLoreDateText(time.start)}, before its cause ${cause.name} (${azurLoreDateText(prior.start)}).`);
        }
      }
    }
    if (!time.start) continue;
    for (const person of graph.outgoing(event.path, "participants")) {
      if (!/^character$/i.test(person.category)) continue;
      const life = range(person);
      if (!life.valid) continue;
      const last = time.end || (asText(event.fm.end) ? null : time.start);
      if (life.end && time.start.ordinal > life.end.ordinal) {
        warn("participant-after-death", event, [person], `${person.name} takes part in ${event.name} (${azurLoreDateText(time.start)}), after their recorded death (${azurLoreDateText(life.end)}).`);
      } else if (life.start && last && last.ordinal < life.start.ordinal) {
        warn("participant-before-birth", event, [person], `${person.name} takes part in ${event.name} before their recorded birth (${azurLoreDateText(life.start)}).`);
      }
    }
  }

  // Walk every part_of edge, not just the first parent the location tree displays.
  const done = new Set(), active = new Map(), stack = [];
  const push = (place) => {
    active.set(place.path, stack.length);
    stack.push({ place, parents: graph.outgoing(place.path, "part_of"), next: 0 });
  };
  for (const place of graph.records) {
    if (!azurIsLoreLocation(place) || done.has(place.path)) continue;
    push(place);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.next === frame.parents.length) {
        stack.pop();
        active.delete(frame.place.path);
        done.add(frame.place.path);
        continue;
      }
      const parent = frame.parents[frame.next++];
      if (!azurIsLoreLocation(parent) || done.has(parent.path)) continue;
      const start = active.get(parent.path);
      if (start === undefined) {
        push(parent);
      } else {
        const cycle = stack.slice(start).map(({ place: member }) => member);
        const chain = [...cycle, parent].map(({ name }) => name).join(" → ");
        warn("location-cycle", parent, cycle.slice(1), `Circular location hierarchy: ${chain}.`);
      }
    }
  }
  return issues;
}

// Frontmatter field -> CSS class prefix for the open note's view.
const TAG_FIELDS = [
  ["category", "azur-category-"],
  ["status", "azur-status-"],
  ["threat_level", "azur-threat-"],
];
const TAG_PREFIXES = TAG_FIELDS.map(([, prefix]) => prefix);

function asList(value) {
  if (value === null || value === undefined) return [];
  const raw = Array.isArray(value) ? value : [value];
  // A value that spans lines is folded to one line, so the block stays a single stable line.
  return raw.map((v) => String(v).replace(/\s*\r?\n\s*/g, " ").trim()).filter((v) => v && v !== "[]");
}
function asText(value) {
  const list = asList(value);
  return list.length ? list.join(", ") : "";
}
function article(word) {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}
function cleanLink(value) {
  return String(value).trim().replace(/^"+|"+$/g, "");
}

/** "A", "A and B", "A, B and C" */
function joinNames(names) {
  if (names.length <= 1) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

/**
 * Build the sentences for one note from its properties.
 *
 * Written for retrieval: every sentence is complete and self-contained (the subject is always named, never
 * "it" or "this"), states one thing, uses the exact names that appear in the world, and carries no
 * bookkeeping words. Values are never reinterpreted: a start date is reported as a start date.
 */
function generate(fm, title) {
  const lines = [];
  const category = asText(fm.category).toLowerCase();
  const isLocation = fm.type === "Location";
  const names = (key) => asList(fm[key]).map(cleanLink);

  // what the entry is
  if (isLocation) {
    let sentence = `${title} is ${article(category || "place")} ${category || "place"} location`;
    if (CFG.worldName) sentence += ` in ${CFG.worldName}`;
    if (asText(fm.population)) sentence += ` with a population of ${asText(fm.population)}`;
    lines.push(sentence + ".");
    if (asText(fm.safety_rating)) lines.push(`${title} has a safety rating of ${asText(fm.safety_rating)}.`);
  } else if (category === "language" || category === "word") {
    // an entry of the dictionary of an invented language says what it is in its own words
    if (category === "language") {
      lines.push(`${title} is a language${CFG.worldName ? ` in ${CFG.worldName}` : ""}.`);
      if (asText(fm.family)) lines.push(`${title} belongs to the language family ${asText(fm.family)}.`);
      if (asText(fm.script)) lines.push(`${title} is written in this script: ${asText(fm.script)}.`);
      if (asText(fm.alphabet)) lines.push(`${title} has the alphabet ${asList(fm.alphabet).join(" ")}.`);
      if (names("speakers").length) lines.push(`${title} is spoken by ${joinNames(names("speakers"))}.`);
      if (/^no$/i.test(asText(fm.hover_definitions))) lines.push(`${title} does not show definitions on hover.`);
    } else {
      const language = names("language")[0];
      lines.push(`${title} is a word${language ? ` of the language ${language}` : ""}.`);
      const speech = asText(fm.part_of_speech);
      if (speech && !/^other$/i.test(speech)) lines.push(`${title} is ${article(speech)} ${speech.toLowerCase()}.`);
      const meaning = asText(fm.meaning).replace(/[.\s]+$/, "");
      if (meaning) lines.push(`${title} means ${meaning}.`);
      const sound = asText(fm.pronunciation);
      if (sound) lines.push(`${title} is pronounced ${/^[\/\[].*[\/\]]$/.test(sound) ? sound : `/${sound}/`}.`);
      if (asList(fm.forms).length) lines.push(`${title} also appears as ${joinNames(asList(fm.forms))}.`);
      const origin = asText(fm.etymology).replace(/[.\s]+$/, "");
      if (origin) lines.push(`${title} has this etymology: ${origin}.`);
      if (names("related_words").length) lines.push(`${title} is related to the words ${joinNames(names("related_words"))}.`);
    }
    if (asText(fm.status) && !DEFAULT_STATUSES.has(asText(fm.status).toLowerCase())) lines.push(`${title} has the status ${asText(fm.status)}.`);
    if (asText(fm.era)) lines.push(`${title} belongs to the era ${joinNames(asList(fm.era))}.`);
    if (asText(fm.start)) lines.push(`${title} has the start date ${asText(fm.start)} in the world's calendar.`);
    if (asText(fm.end)) lines.push(`${title} has the end date ${asText(fm.end)} in the world's calendar.`);
  } else {
    let sentence = `${title} is ${article(category || "entry")} ${category || "entry"}`;
    const kinds = [asText(fm.faction_type), asText(fm.item_type), asText(fm.tech_type), asText(fm.subtype)].filter(Boolean);
    if (kinds.length) sentence += ` of type ${kinds.join(", ")}`;
    if (asText(fm.species)) sentence += `${kinds.length ? " and" : ""} of species ${cleanLink(asText(fm.species))}`;
    lines.push(sentence + ".");
    if (asText(fm.role)) lines.push(`${title} has the role of ${joinNames(asList(fm.role))}.`);
    if (asText(fm.rarity)) lines.push(`${title} has ${asText(fm.rarity)} rarity.`);
    if (asText(fm.availability)) lines.push(`${title} has ${asText(fm.availability).toLowerCase()} availability.`);
    // Only report a status that tells something: "Alive" and "Active" are the default state, and the threat
    // level is a game-balance rating; neither adds a fact worth a memory.
    if (asText(fm.status) && !DEFAULT_STATUSES.has(asText(fm.status).toLowerCase())) {
      lines.push(`${title} has the status ${asText(fm.status)}.`);
    }
    if (asText(fm.era)) lines.push(`${title} belongs to the era ${joinNames(asList(fm.era))}.`);
    // dates are reported exactly as written, in the world's own calendar
    if (asText(fm.start)) lines.push(`${title} has the start date ${asText(fm.start)} in the world's calendar.`);
    if (asText(fm.end)) lines.push(`${title} has the end date ${asText(fm.end)} in the world's calendar.`);
  }

  // location structure
  if (names("part_of").length) lines.push(`${title} is part of ${joinNames(names("part_of"))}.`);
  if (names("governing_faction").length) lines.push(`${title} is governed by ${joinNames(names("governing_faction"))}.`);
  if (asText(fm.start_point) && asText(fm.end_point)) {
    lines.push(`${title} runs from ${cleanLink(asText(fm.start_point))} to ${cleanLink(asText(fm.end_point))}.`);
  }
  if (names("access_point").length) lines.push(`${title} can be reached from ${joinNames(names("access_point"))}.`);

  // typed relations: one sentence per relation, direction preserved
  if (names("members").length) {
    const phrase = asText(fm.category) === "Faction" ? "has as members" : "is a member of";
    lines.push(`${title} ${phrase} ${joinNames(names("members"))}.`);
  }
  // family ties carry what the note says about them (dates, adopted, step, foster) in brackets after the name:
  // from its tie_details list, or from words written after the link in an older note
  const said = azurTieDetails(fm);
  const tieNames = (key) => asList(fm[key]).map((raw) => {
    const sp = azurTieSplit(cleanLink(raw)), text = sp.text || azurTieFor(said, sp.link);
    return sp.link + (text ? ` (${text})` : "");
  });
  for (const [key, phrase] of Object.entries(CFG.relations)) {
    if (key === "family" && category === "language") continue; // a language's family is text, not a tie
    const list = AZUR_TIE_KEYS.includes(key) ? tieNames(key) : names(key);
    if (list.length) lines.push(`${title} ${phrase} ${joinNames(list)}.`);
  }
  if (names("associated_locations").length) lines.push(`${title} is associated with ${joinNames(names("associated_locations"))}.`);

  return lines;
}

function readFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  try {
    return parseYaml(m[1]) || null;
  } catch (e) {
    return null;
  }
}

// Set from the plugin settings. When on, the picture under the title follows the
// cover_image property.
let AZUR_COVER_SYNC = true;
const COVER_IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const COVER_WIDTH = 300;

/** "[[Shah.png|200]]", "Shah.png" or ["Shah.png"] -> "Shah.png". */
function coverName(value) {
  if (Array.isArray(value)) value = value[0];
  if (value === null || value === undefined) return "";
  return String(value).trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim();
}

/**
 * Keeps the picture directly under the "# Title" line in step with the cover_image
 * property: adds it when missing, swaps the file when the property changes (the
 * width is kept). An empty cover_image leaves the note alone, so a note without a
 * picture stays without one. A note whose first content line is not a title is
 * left untouched.
 */
function syncCover(text, fm) {
  if (!AZUR_COVER_SYNC) return text;
  const name = coverName(fm.cover_image);
  if (!name || !COVER_IMAGE_RE.test(name)) return text;
  const head = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!head) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.slice(head[0].length).split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || !/^#\s+\S/.test(lines[first])) return text;
  const next = lines.findIndex((l, i) => i > first && l.trim() !== "");
  const embed = next > 0 ? lines[next].match(/^!\[\[([^\]|#]+)((?:\|[^\]]*)?)\]\]\s*$/) : null;
  if (embed && COVER_IMAGE_RE.test(embed[1].trim())) {
    if (embed[1].trim() === name) return text;
    lines[next] = `![[${name}${embed[2]}]]`;
  } else {
    lines.splice(first + 1, 0, `![[${name}|${COVER_WIDTH}]]`);
  }
  return text.slice(0, head[0].length) + lines.join(eol);
}

/** Return the note text with its Record block rebuilt (or the same text if nothing changes). */
function rebuild(text, title) {
  const fm = readFrontmatter(text);
  if (!azurIsEntryFm(fm)) return text;
  text = syncCover(text, fm);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = generate(fm, title);
  if (!lines.length) return text;
  const block = ["> [!azur-auto]- " + TITLE, ...lines.map((l) => "> - " + l)].join(eol);

  const existing = text.match(BLOCK_RE);
  if (existing) {
    const trailing = /\n$/.test(existing[0]) ? eol : "";
    return text.replace(BLOCK_RE, () => block + trailing);
  }
  return text.replace(/\s*$/, "") + eol + eol + block + eol;
}

/** "Faction" -> "faction", "  High Risk!  " -> "high-risk" */
function slugify(value) {
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The classes a note's frontmatter asks for. Arrays use their first item; empty values are skipped. */
function tagClasses(fm) {
  const classes = [];
  if (!fm || typeof fm !== "object") return classes;
  for (const [key, prefix] of TAG_FIELDS) {
    let value = fm[key];
    if (Array.isArray(value)) value = value[0];
    if (value === null || value === undefined || typeof value === "object") continue;
    const slug = slugify(value);
    if (slug) classes.push(prefix + slug);
  }
  return classes;
}

/** Remove only the tag classes this feature adds, leaving every other class alone. */
function clearTagClasses(el) {
  for (const cls of Array.from(el.classList)) {
    if (TAG_PREFIXES.some((prefix) => cls.startsWith(prefix))) el.classList.remove(cls);
  }
}

/** Re-tag one markdown leaf's container from its file's frontmatter. */
function applyTags(leaf, app) {
  const view = leaf && leaf.view;
  const el = view && view.containerEl;
  if (!el || !el.classList) return;
  clearTagClasses(el);
  const file = view.file;
  if (!(file instanceof TFile)) return;
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  for (const cls of tagClasses(fm)) el.classList.add(cls);
}

// ===== module: ties =====
/*
 * Ties panel
 *
 * Shows an open entry's relations in both directions: the ties its own
 * properties name, and the ties other notes name back to it. It is read-only
 * and never writes a note file. It uses the relation keys from this plugin file plus any extra relations from the settings.
 */
function azurTies(plugin) {
  const obsidian = require("obsidian");
  const { MarkdownView, TFile, Notice } = obsidian;
  const app = plugin.app;

  const NODE_CLASS = "azur-ties";
  const DEBOUNCE_MS = 300;

  // Relation keys read from frontmatter, in display order. Read from the settings each time,
  // so relations added in the settings tab take effect without a reload.
  const forwardKeys = () => ["members"]
    .concat(Object.keys(CFG.relations))
    .concat(["associated_locations"]);

  // Display titles for forward rows. Other keys get a title-cased fallback.
  const FORWARD_TITLES = {
    associated_locations: "Locations",
    parent_factions: "Parent Factions",
    factions_involved: "Factions Involved",
    derived_from: "Derived From",
    used_by: "Used By",
    led_to: "Led To",
    caused_by: "Caused By",
    related_to: "Related",
    other_relations: "Related",
  };

  // Labels for the same tie read from the other note. "Created" means: the other note lists this one under creators.
  const INVERSE_LABELS = {
    creators: "Created",
    members: "Member of",
    mentors: "Mentor of",
    allies: "Allied with",
    rivals: "Rival of",
    family: "Family of",
    subordinates: "Answers to",
    parent_factions: "Contains",
    owners: "Owns",
    associated_locations: "Associated with",
    counterparts: "Counterpart of",
    derived_from: "Source of",
    used_by: "Uses",
    participants: "Took part in",
    factions_involved: "Took part in",
    caused_by: "Caused",
    led_to: "Followed from",
    related_to: "Related",
    other_relations: "Related",
    enemies: "Enemy of",
    deep_hatred: "Hated by",
    respect: "Respected by",
    friends: "Friends with",
    afraid_of: "Feared by",
    romantic: "Romantically tied to",
    complicated: "Complicated with",
    parents: "Parent of",
    children: "Child of",
    spouses: "Married to",
    partners: "Partner of",
    lovers: "Lover of",
  };

  // Set by the toggle command. Default: shown.
  if (plugin.azurTiesVisible === undefined) plugin.azurTiesVisible = true;

  // One index per world: the main one (key "") and one for each excluded folder, such as the theme demo, which is
  // a small world of its own. Each is a Map<targetPath, Array<{ key, file }>>, rebuilt when the vault changes.
  const reverseIndexes = new Map();
  let timer = null;

  function ties_title(key) {
    if (FORWARD_TITLES[key]) return FORWARD_TITLES[key];
    return key
      .split("_")
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(" ");
  }

  function ties_list(value) {
    if (value === null || value === undefined) return [];
    const raw = Array.isArray(value) ? value : [value];
    return raw.map((v) => String(v).trim()).filter((v) => v && v !== "[]");
  }

  // "[[Shah|alias]]" -> "Shah". Drops quotes, aliases and heading suffixes.
  function ties_linkpath(raw) {
    let s = String(raw).trim().replace(/^"+|"+$/g, "");
    // words after the link ("[[Dov Fenn]] m. 0875") are notes about the tie, not part of the name
    const m = s.match(/^\[\[([^\]]*)\]\]/);
    if (m) s = m[1];
    return s.split("|")[0].split("#")[0].trim();
  }

  function ties_resolve(linkpath, sourcePath) {
    if (!linkpath) return null;
    try {
      return app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath) || null;
    } catch (e) {
      return null;
    }
  }

  // The excluded folder a note sits in ("" for a note of the main world).
  function ties_home(path) {
    const ex = (plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [])
      .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
    return ex.find((p) => String(path).startsWith(p)) || "";
  }

  // Scan the notes of one world once and record which notes name each target.
  function ties_buildReverse(home) {
    const index = new Map(), inScope = azurScope(plugin.settings, home);
    for (const file of app.vault.getMarkdownFiles().filter((f) => inScope(f.path))) {
      const fm = app.metadataCache.getFileCache(file)?.frontmatter;
      if (!fm) continue;
      for (const key of forwardKeys()) {
        for (const raw of ties_list(fm[key])) {
          const target = ties_resolve(ties_linkpath(raw), file.path);
          if (!target || target.path === file.path) continue;
          if (!index.has(target.path)) index.set(target.path, []);
          index.get(target.path).push({ key, file });
        }
      }
    }
    return index;
  }

  function ties_getReverse(path) {
    const home = ties_home(path);
    if (!reverseIndexes.has(home)) reverseIndexes.set(home, ties_buildReverse(home));
    return reverseIndexes.get(home);
  }

  // Build the groups for one note: label -> entries. Forward ties come first.
  function ties_groups(file, fm) {
    const entries = [];

    for (const key of forwardKeys()) {
      for (const raw of ties_list(fm[key])) {
        const linkpath = ties_linkpath(raw);
        if (!linkpath) continue;
        let target = ties_resolve(linkpath, file.path);
        if (target && target.path === file.path) continue;
        // a note this viewer may not see shows as plain text
        const plain = !!target && !azurPathVisible(target.path);
        if (plain) target = null;
        entries.push({
          label: ties_title(key),
          dedupe: key + "|" + (target ? target.path : "?" + linkpath),
          target,
          linkpath,
          plain,
        });
      }
    }

    for (const rel of ties_getReverse(file.path).get(file.path) || []) {
      entries.push({
        label: INVERSE_LABELS[rel.key] || ties_title(rel.key),
        dedupe: rel.key + "|" + rel.file.path,
        target: rel.file,
        linkpath: rel.file.path,
      });
    }

    // A tie that both notes name shows once. The first entry (forward) wins.
    const seen = new Set();
    const groups = new Map();
    for (const e of entries) {
      if (seen.has(e.dedupe)) continue;
      seen.add(e.dedupe);
      const id = e.target ? e.target.path : "?" + e.linkpath;
      if (!groups.has(e.label)) groups.set(e.label, { ids: new Set(), items: [] });
      const g = groups.get(e.label);
      if (g.ids.has(id)) continue;
      g.ids.add(id);
      g.items.push(e);
    }
    return groups;
  }

  function ties_signature(file, groups) {
    const parts = [];
    for (const [label, g] of groups) {
      parts.push(label + ":" + g.items.map((e) => (e.target ? e.target.path : "?" + e.linkpath)).join(","));
    }
    return file.path + "|" + parts.join(";");
  }

  function ties_makeLink(e, sourcePath) {
    if (e.plain) {
      const t = document.createElement("span");
      t.className = "azur-ties-plain";
      t.textContent = e.linkpath.split("/").pop();
      return t;
    }
    const a = document.createElement("a");
    a.className = "internal-link";
    if (e.target) {
      const href = e.target.path.replace(/\.md$/, "");
      a.setAttribute("data-href", href);
      a.setAttribute("href", href);
      a.textContent = e.target.basename;
      a.addEventListener("click", (evt) => {
        // Stop the event here so Obsidian does not open the link a second time.
        evt.preventDefault();
        evt.stopPropagation();
        try {
          app.workspace.openLinkText(href, sourcePath, evt.ctrlKey || evt.metaKey);
        } catch (err) {
          console.error("Lorebook ties: could not open link", err);
        }
      });
      // Show the page preview on hover, like any other link.
      a.addEventListener("mouseover", (evt) => {
        try {
          app.workspace.trigger("hover-link", {
            event: evt, source: "preview", hoverParent: a, targetEl: a,
            linktext: href, sourcePath,
          });
        } catch (err) { /* preview is optional */ }
      });
    } else {
      // Unresolved targets get no click handler. Opening one would create the note.
      const base = e.linkpath.split("/").pop();
      a.classList.add("is-unresolved");
      a.setAttribute("data-href", e.linkpath);
      a.setAttribute("href", e.linkpath);
      a.textContent = base;
    }
    return a;
  }

  function ties_buildNode(groups, sourcePath, sig) {
    const root = document.createElement("div");
    root.className = NODE_CLASS;
    root.dataset.azurSig = sig;

    // The heading folds the panel, like the Properties heading. The choice is
    // remembered on this device, and applies to every note.
    // Folded unless the reader has opened it ("0").
    const collapsed = () => { const v = window.localStorage.getItem("azur-ties-state"); return v === null ? plugin.settings.foldTies !== false : v === "folded"; };
    const heading = document.createElement("div");
    heading.className = "azur-ties-heading";
    heading.setAttribute("role", "button");
    heading.setAttribute("tabindex", "0");
    const chevron = document.createElement("span");
    chevron.className = "azur-ties-chevron";
    try { require("obsidian").setIcon(chevron, "chevron-down"); } catch (e) { chevron.textContent = "\u203A"; }
    const htext = document.createElement("span");
    htext.textContent = "Ties";
    heading.append(chevron, htext);
    const apply = () => {
      const c = collapsed();
      root.classList.toggle("is-collapsed", c);
      heading.setAttribute("aria-expanded", c ? "false" : "true");
    };
    const toggle = (evt) => {
      evt.preventDefault();
      window.localStorage.setItem("azur-ties-state", collapsed() ? "open" : "folded");
      // fold every open Ties panel together
      document.querySelectorAll("." + NODE_CLASS).forEach((n) => {
        n.classList.toggle("is-collapsed", collapsed());
        const h = n.querySelector(".azur-ties-heading");
        if (h) h.setAttribute("aria-expanded", collapsed() ? "false" : "true");
      });
    };
    heading.addEventListener("click", toggle);
    heading.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") toggle(evt);
    });
    root.appendChild(heading);
    apply();

    for (const [label, g] of groups) {
      const row = document.createElement("div");
      row.className = "azur-ties-row";

      const lab = document.createElement("span");
      lab.className = "azur-ties-label";
      lab.textContent = label;

      const links = document.createElement("span");
      links.className = "azur-ties-links";
      g.items.forEach((e, i) => {
        if (i) links.appendChild(document.createTextNode(", "));
        links.appendChild(ties_makeLink(e, sourcePath));
      });

      row.append(lab, links);
      root.appendChild(row);
    }
    return root;
  }

  function ties_removeAll(el) {
    el.querySelectorAll("." + NODE_CLASS).forEach((n) => n.remove());
  }

  // Put one panel after each properties block. Reading view falls back to the top of the sizer.
  function ties_renderView(view) {
    const el = view.containerEl;
    if (!el) return;
    const file = view.file;

    if (!plugin.azurTiesVisible || !(file instanceof TFile) || file.extension !== "md") {
      ties_removeAll(el);
      return;
    }
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) {
      ties_removeAll(el);
      return;
    }

    const groups = ties_groups(file, fm);
    if (!groups.size) {
      ties_removeAll(el);
      return;
    }

    const sig = ties_signature(file, groups);
    const targets = [];
    el.querySelectorAll(".metadata-container").forEach((c) => targets.push({ after: c }));
    if (!targets.length) {
      const sizer = el.querySelector(".markdown-preview-sizer");
      if (sizer) targets.push({ first: sizer });
    }

    const keep = new Set();
    for (const t of targets) {
      const existing = t.after ? t.after.nextElementSibling : t.first.firstElementChild;
      if (existing && existing.classList.contains(NODE_CLASS) && existing.dataset.azurSig === sig) {
        keep.add(existing);
        continue;
      }
      const node = ties_buildNode(groups, file.path, sig);
      if (t.after) t.after.parentNode.insertBefore(node, t.after.nextSibling);
      else t.first.insertBefore(node, t.first.firstChild);
      keep.add(node);
    }
    // Remove panels that are stale or were displaced by Obsidian.
    el.querySelectorAll("." + NODE_CLASS).forEach((n) => {
      if (!keep.has(n)) n.remove();
    });
  }

  function ties_renderAll() {
    try {
      for (const leaf of app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view;
        if (!(view instanceof MarkdownView)) continue;
        ties_renderView(view);
      }
    } catch (e) {
      console.error("Lorebook ties: render failed", e);
    }
  }

  function ties_schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      ties_renderAll();
    }, DEBOUNCE_MS);
  }

  // Changes to the vault or to links invalidate the reverse index.
  function ties_invalidate() {
    reverseIndexes.clear();
    ties_schedule();
  }

  app.workspace.onLayoutReady(() => ties_schedule());
  plugin.registerEvent(app.workspace.on("file-open", ties_schedule));
  plugin.registerEvent(app.workspace.on("active-leaf-change", ties_schedule));
  plugin.registerEvent(app.workspace.on("layout-change", ties_schedule));
  plugin.registerEvent(app.metadataCache.on("changed", ties_invalidate));
  plugin.registerEvent(app.metadataCache.on("resolved", ties_invalidate));
  plugin.registerEvent(app.vault.on("create", ties_invalidate));
  plugin.registerEvent(app.vault.on("delete", ties_invalidate));
  plugin.registerEvent(app.vault.on("rename", ties_invalidate));

  plugin.addCommand({
    id: "toggle-ties-panel",
    name: "Toggle Ties panel",
    callback: () => {
      plugin.azurTiesVisible = !plugin.azurTiesVisible;
      ties_renderAll();
      new Notice(`Lorebook Ties: ${plugin.azurTiesVisible ? "shown" : "hidden"}.`);
    },
  });

  // The settings tab calls this after the entry types, excluded folders or relations change.
  plugin.refreshTies = ties_invalidate;

  // Remove every panel and pending timer on unload.
  plugin.register(() => {
    clearTimeout(timer);
    plugin.refreshTies = null;
    for (const leaf of app.workspace.getLeavesOfType("markdown")) {
      const el = leaf.view && leaf.view.containerEl;
      if (el) ties_removeAll(el);
    }
  });
}

// ===== module: audit =====
function azurAudit(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice, TFile } = obsidian;

  // Keys where "A lists B" should mean "B lists A back".
  const audit_SYMMETRIC_KEYS = ["allies", "rivals", "family", "counterparts"];
  // Section order in the modal, with the heading text shown.
  const audit_SECTIONS = [
    { kind: "missing", title: "Missing entries" },
    { kind: "ties", title: "One-sided ties" },
    { kind: "dates", title: "Dates" },
    { kind: "continuity", title: "Continuity" },
    { kind: "unfinished", title: "Unfinished entries" },
    { kind: "pieces", title: "Missing pieces" },
  ];

  // Strip the [[ ]] brackets, alias and heading parts, leaving the note name.
  function audit_cleanLink(raw) {
    let s = String(raw == null ? "" : raw).trim();
    const m = s.match(/^!?\[\[([^\]]*)\]\]/);
    if (m) s = m[1];
    return s.split("|")[0].split("#")[0].trim();
  }

  // Collect every wiki-link target inside a frontmatter value (string or array).
  function audit_wikiLinks(value, out) {
    if (value === null || value === undefined) return out;
    if (Array.isArray(value)) {
      for (const v of value) audit_wikiLinks(v, out);
      return out;
    }
    if (typeof value !== "string") return out;
    const re = /\[\[([^\]]+)\]\]/g;
    let m;
    while ((m = re.exec(value)) !== null) {
      const target = audit_cleanLink(m[1]);
      if (target) out.push(target);
    }
    return out;
  }

  // Plain non-empty strings from a frontmatter value.
  function audit_items(value) {
    if (value === null || value === undefined) return [];
    const raw = Array.isArray(value) ? value : [value];
    return raw
      .map((v) => String(v == null ? "" : v).trim())
      .filter((v) => v && v !== "[]");
  }

  // Returns { empty: true }, { bad: raw } or { value: "YYYY-MM-DD" }.
  function audit_date(value) {
    if (value == null || ["", "[]"].includes(String(value).trim())) return { empty: true };
    const date = azurLoreDate(value);
    return date ? { value: azurLoreDateText(date) } : { bad: String(value).trim() };
  }

  function audit_fm(file) {
    const cache = plugin.app.metadataCache.getFileCache(file);
    return (cache && cache.frontmatter) || null;
  }

  function audit_resolve(link, sourcePath) {
    if (!link) return null;
    return plugin.app.metadataCache.getFirstLinkpathDest(link, sourcePath) || null;
  }

  // Walk every entry and collect issues. Read-only: nothing is written.
  async function audit_scan(sourceFile) {
    const app = plugin.app;
    const graph = azurLoreGraphFor(plugin, sourceFile);
    const entries = graph.records.filter(({ fm }) => azurIsEntryFm(fm)).map(({ file }) => file);
    const missing = new Map(); // name -> { name, notes: Map(path -> TFile) }
    const issues = [];

    for (const file of entries) {
      const fm = audit_fm(file) || {};
      const cache = app.metadataCache.getFileCache(file) || {};

      // Relation targets: wiki-links in any frontmatter property, plus body links.
      const refs = new Set();
      for (const key of Object.keys(fm)) {
        for (const r of audit_wikiLinks(fm[key], [])) refs.add(r);
      }
      for (const l of cache.links || []) {
        const t = audit_cleanLink(l.link);
        if (t) refs.add(t);
      }
      for (const ref of refs) {
        if (audit_resolve(ref, file.path)) continue;
        if (!missing.has(ref)) missing.set(ref, { name: ref, notes: new Map() });
        missing.get(ref).notes.set(file.path, file);
      }

      // One-sided ties: A lists B under a symmetric key, but B does not list A back.
      for (const key of audit_SYMMETRIC_KEYS) {
        const targets = new Set(audit_wikiLinks(fm[key], []));
        for (const ref of targets) {
          const other = audit_resolve(ref, file.path);
          if (!other || !(other instanceof TFile) || other.path === file.path || !azurPathVisible(other.path)) continue;
          const otherFm = audit_fm(other) || {};
          const back = audit_wikiLinks(otherFm[key], []).some((r) => {
            const t = audit_resolve(r, other.path);
            return !!t && t.path === file.path;
          });
          if (!back) {
            issues.push({
              kind: "ties",
              severity: "info",
              note: file,
              message: `${key}: lists [[${other.basename}]], which does not list this note back under ${key}.`,
            });
          }
        }
      }

      // Dates: malformed values, and an end that falls before the start.
      const start = audit_date(fm.start);
      const end = audit_date(fm.end);
      if (start.bad !== undefined) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `start is not a valid date: "${start.bad}". Use YYYY-MM-DD.` });
      }
      if (end.bad !== undefined) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `end is not a valid date: "${end.bad}". Use YYYY-MM-DD.` });
      }
      if (start.value && end.value && end.value < start.value) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `end (${end.value}) is earlier than start (${start.value}).` });
      }
      // Days that do not exist in the calendar: checked only when the calendar sets the length of each month.
      for (const message of azurAuditCalendarDays(fm)) issues.push({ kind: "dates", severity: "error", note: file, message });

      // Unfinished entries.
      const complete = fm.complete;
      if (complete === false || (typeof complete === "string" && complete.trim().toLowerCase() === "false")) {
        issues.push({ kind: "unfinished", severity: "info", note: file, message: "Marked complete: false." });
      }

      // Missing pieces: cover image, summary callout, category.
      const cover = audit_items(fm.cover_image)[0];
      if (!cover) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: "No cover_image set." });
      } else if (!audit_resolve(audit_cleanLink(cover), file.path)) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: `Cover file "${cover}" was not found.` });
      }
      if (audit_items(fm.category).length === 0) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: "Category is empty." });
      }
      try {
        const text = await app.vault.cachedRead(file);
        if (!/^>\s*\[!summary\]/im.test(text)) {
          issues.push({ kind: "pieces", severity: "info", note: file, message: "No > [!summary] callout." });
        }
      } catch (err) {
        console.error("Lorebook audit: could not read " + file.path, err);
      }
    }

    // Missing entries, most wanted first.
    const missingList = [...missing.values()].sort(
      (a, b) => b.notes.size - a.notes.size || a.name.localeCompare(b.name)
    );
    const missingItems = missingList.map((m) => ({
      kind: "missing",
      severity: "warn",
      name: m.name,
      notes: [...m.notes.values()].sort((a, b) => a.path.localeCompare(b.path)),
    }));

    return {
      entryCount: entries.length,
      items: [...missingItems, ...issues, ...azurContinuityIssues(graph)],
    };
  }

  // Open a note by path, then close the report.
  function audit_openNote(modal, path) {
    Promise.resolve(plugin.app.workspace.openLinkText(path, "", false)).catch((err) => {
      console.error("Lorebook audit: could not open " + path, err);
    });
    modal.close();
  }

  // Clickable note name. Clicking opens the note and closes the report.
  function audit_link(modal, parent, file) {
    const a = parent.createEl("a", { cls: "azur-audit-link", text: file.basename, href: "#" });
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      audit_openNote(modal, file.path);
    });
    return a;
  }

  // Create the missing note in the vault root. Runs only on a click.
  async function audit_create(modal, name, btn) {
    const path = name + ".md";
    btn.disabled = true;
    try {
      const file = await plugin.app.vault.create(path, "");
      btn.setText("Created");
      await plugin.app.workspace.openLinkText(file.path, "", false);
      modal.close();
    } catch (err) {
      console.error("Lorebook audit: could not create " + path, err);
      btn.disabled = false;
      new Notice(`Could not create "${path}". The name may already exist or contain characters a file name cannot use.`);
    }
  }

  class AuditModal extends Modal {
    constructor(app, report) {
      super(app);
      this.report = report;
    }

    onOpen() {
      const { contentEl, modalEl } = this;
      const report = this.report;
      this.setTitle("Chronicle audit");
      modalEl.addClass("azur-audit-modal");
      contentEl.addClass("azur-audit");

      const total = report.items.length;
      const summary = contentEl.createDiv({ cls: "azur-audit-summary" });
      summary.createSpan({
        cls: "azur-audit-count",
        text: `${report.entryCount} entries checked, ${total} ${total === 1 ? "issue" : "issues"}`,
      });

      if (total === 0) {
        contentEl.createDiv({ cls: "azur-audit-empty", text: "Nothing to report" });
        return;
      }

      for (const section of audit_SECTIONS) {
        const items = report.items.filter((it) => it.kind === section.kind);
        if (items.length === 0) continue;

        const heading = contentEl.createEl("h3", { cls: "azur-audit-heading" });
        heading.createSpan({ text: section.title });
        heading.createSpan({ cls: "azur-audit-count", text: String(items.length) });

        const list = contentEl.createEl("ul", { cls: "azur-audit-list" });
        for (const item of items) {
          const li = list.createEl("li", { cls: "azur-audit-row" });
          if (item.kind === "missing") {
            const head = li.createDiv({ cls: "azur-audit-row-head" });
            head.createSpan({ cls: "azur-audit-name", text: item.name });
            const n = item.notes.length;
            head.createSpan({ cls: "azur-audit-count", text: `${n} ${n === 1 ? "mention" : "mentions"}` });
            const btn = head.createEl("button", { cls: "azur-audit-button", text: "Create" });
            btn.addEventListener("click", () => {
              audit_create(this, item.name, btn);
            });
            const refs = li.createDiv({ cls: "azur-audit-refs" });
            refs.createSpan({ cls: "azur-audit-message", text: "Linked from " });
            item.notes.forEach((file, i) => {
              if (i > 0) refs.appendText(", ");
              audit_link(this, refs, file);
            });
          } else {
            const head = li.createDiv({ cls: "azur-audit-row-head" });
            audit_link(this, head, item.note);
            head.createSpan({ cls: "azur-audit-severity", text: item.severity });
            li.createDiv({ cls: "azur-audit-message", text: item.message });
            if (item.related?.length) {
              const refs = li.createDiv({ cls: "azur-audit-refs" });
              refs.createSpan({ cls: "azur-audit-message", text: "Related: " });
              item.related.forEach(({ file }, index) => {
                if (index) refs.appendText(", ");
                audit_link(this, refs, file);
              });
            }
          }
        }
      }
    }

    onClose() {
      this.contentEl.empty();
    }
  }

  plugin.addCommand({
    id: "audit-chronicle",
    name: "Audit the chronicle",
    callback: () => {
      audit_scan(plugin.app.workspace.getActiveFile())
        .then((report) => new AuditModal(plugin.app, report).open())
        .catch((err) => {
          console.error("Lorebook audit failed", err);
          new Notice("Chronicle audit failed. See the console.");
        });
    },
  });
}

// ===== module: cover-dates =====
// Cover shape and in-world dates for the Lorebook theme.
// Both functions are display only. They never write to a note.

// Sets azur-cover-landscape, -portrait or -square on the note view, based on the cover image's shape.
function azurCoverShape(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  // Attribute that marks the classes this code added, so only those are removed.
  const AUTO = "data-azur-cover-auto";
  const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

  // Turns "[[cover.png|200]]" or ["[[cover.png]]"] into "cover.png".
  const cleanLink = (raw) => {
    if (Array.isArray(raw)) raw = raw[0];
    if (raw == null) return "";
    return String(raw)
      .trim()
      .replace(/^!?\[\[/, "")
      .replace(/\]\]$/, "")
      .split("|")[0]
      .split("#")[0]
      .trim();
  };

  // Maps a width/height ratio to one of the three layout classes.
  const ratioClass = (ratio) => {
    if (ratio > 1.15) return "azur-cover-landscape";
    if (ratio < 0.87) return "azur-cover-portrait";
    return "azur-cover-square";
  };

  // Cache of measured images, keyed by image path and checked against its mtime.
  const measured = new Map();

  // Loads the image once per version and reads its natural size.
  const measure = (imgFile) => {
    const mtime = imgFile.stat ? imgFile.stat.mtime : 0;
    const hit = measured.get(imgFile.path);
    if (hit && hit.mtime === mtime) return hit.promise;
    const promise = new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          const w = img.naturalWidth;
          const h = img.naturalHeight;
          resolve(w && h ? ratioClass(w / h) : null);
        };
        img.onerror = () => resolve(null);
        img.src = app.vault.getResourcePath(imgFile);
      } catch (e) {
        console.error("Lorebook cover shape: could not load image", e);
        resolve(null);
      }
    });
    measured.set(imgFile.path, { mtime, promise });
    return promise;
  };

  // Finds the cover image file: frontmatter cover_image first, then the first image embed.
  const coverImageFile = (file, cache) => {
    const fm = cache && cache.frontmatter;
    const fromFm = fm ? cleanLink(fm.cover_image) : "";
    if (fromFm) {
      return app.metadataCache.getFirstLinkpathDest(fromFm, file.path);
    }
    const embeds = (cache && cache.embeds) || [];
    for (const embed of embeds) {
      const link = cleanLink(embed.link);
      if (!IMAGE_RE.test(link)) continue;
      const target = app.metadataCache.getFirstLinkpathDest(link, file.path);
      if (target) return target;
    }
    return null;
  };

  // Returns the class a note should get, or null when none should be added.
  const classForFile = async (file) => {
    if (!(file instanceof obsidian.TFile)) return null;
    const cache = app.metadataCache.getFileCache(file);
    const css = cache && cache.frontmatter ? cache.frontmatter.cssclasses : null;
    const userClasses = Array.isArray(css) ? css : css ? [css] : [];
    if (userClasses.some((c) => String(c).startsWith("azur-cover-"))) return null;
    const imgFile = coverImageFile(file, cache);
    if (!imgFile) return null;
    return measure(imgFile);
  };

  let seq = 0;
  let timer = null;

  // Recomputes the classes for every open markdown view.
  const run = async () => {
    const token = ++seq;
    try {
      const views = [];
      app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof obsidian.MarkdownView) views.push(leaf.view);
      });
      const plans = await Promise.all(
        views.map(async (view) => ({ view, cls: await classForFile(view.file) }))
      );
      // A newer run has started, so let it apply its result instead.
      if (token !== seq) return;

      for (const { view, cls } of plans) {
        const root = view.containerEl;
        if (!root) continue;
        // Remove only the classes this code added earlier, never one the note
        // itself asks for in cssclasses (Obsidian may have added the same class).
        const fcache = view.file ? app.metadataCache.getFileCache(view.file) : null;
        const fcss = fcache && fcache.frontmatter ? fcache.frontmatter.cssclasses : null;
        const own = new Set((Array.isArray(fcss) ? fcss : fcss ? [fcss] : []).map(String));
        root.querySelectorAll(`[${AUTO}]`).forEach((el) => {
          const added = el.getAttribute(AUTO);
          if (added !== cls && !own.has(added)) el.classList.remove(added);
          el.removeAttribute(AUTO);
        });
        if (!cls) continue;
        root.querySelectorAll(".markdown-preview-view, .markdown-source-view").forEach((el) => {
          el.classList.add(cls);
          el.setAttribute(AUTO, cls);
        });
      }
    } catch (e) {
      console.error("Lorebook cover shape: pass failed", e);
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  };

  plugin.registerEvent(app.workspace.on("file-open", schedule));
  plugin.registerEvent(app.workspace.on("active-leaf-change", schedule));
  plugin.registerEvent(app.workspace.on("layout-change", schedule));
  plugin.registerEvent(app.metadataCache.on("changed", schedule));

  plugin.register(() => {
    clearTimeout(timer);
    seq++;
    document.querySelectorAll(`[${AUTO}]`).forEach((el) => {
      el.classList.remove(el.getAttribute(AUTO));
      el.removeAttribute(AUTO);
    });
  });

  schedule();
}

// Shows the in-world date beside start and end properties. Display only.
function azurWorldDates(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  // The month names and the property keys come from the settings (CFG), read on every pass.

  // Builds the pieces of "D Month (MM), Y" (with the weekday and the era when the calendar has them), or returns null for an empty or invalid value.
  const worldDateText = (raw) => {
    if (!CFG.monthsEnabled) return null;
    const date = azurLoreDate(raw);
    if (!date) return null;
    return azurCalendar.formatDateParts(CFG.calendar, CFG.months, date);
  };

  // Puts a fresh span into the value cell, replacing any older one.
  const renderRow = (row, parts) => {
    const valueEl = row.querySelector(".metadata-property-value");
    if (!valueEl) return;
    const existing = valueEl.querySelector(":scope > .azur-world-date");
    if (!parts) {
      if (existing) existing.remove();
      return;
    }
    const lead = parts.weekday ? parts.weekday + ", " : "";
    const text = `${lead}${parts.day} ${parts.month} (${parts.mm}), ${parts.year}`;
    if (existing && existing.textContent === text) return;

    // Build a new span rather than edit the old one, so our own changes do not re-trigger the observer.
    const span = document.createElement("span");
    span.className = "azur-world-date";
    span.appendChild(document.createTextNode(`${lead}${parts.day} ${parts.month} `));
    const num = document.createElement("span");
    num.className = "azur-world-date-num";
    num.textContent = `(${parts.mm})`;
    span.appendChild(num);
    span.appendChild(document.createTextNode(`, ${parts.year}`));

    if (existing) existing.replaceWith(span);
    else valueEl.appendChild(span);
  };

  // Reads start and end from frontmatter (not the input) and renders them in one view.
  const renderView = (view) => {
    const file = view.file;
    if (!file || !view.containerEl) return;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter || {};
    // Remove text left on rows whose key is no longer listed in the settings.
    view.containerEl.querySelectorAll(".azur-world-date").forEach((el) => {
      const row = el.closest(".metadata-property");
      const key = row && row.getAttribute("data-property-key");
      if (!key || !CFG.dateKeys.includes(key)) el.remove();
    });
    if (!CFG.dateKeys.length) return;
    const selector = CFG.dateKeys
      .map((k) => `.metadata-property[data-property-key="${String(k).replace(/["\\]/g, "")}"]`)
      .join(", ");
    view.containerEl.querySelectorAll(selector).forEach((row) => {
      const key = row.getAttribute("data-property-key");
      renderRow(row, worldDateText(fm[key]));
    });
  };

  // Ignores our own span changes and changes outside the properties panel.
  const isRelevant = (rec) => {
    // Typing in the editor body is never relevant, and this is the hot path.
    const tgt = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
    if (tgt && tgt.closest && tgt.closest(".cm-content") && !tgt.closest(".metadata-container")) return false;
    const nodes = [...rec.addedNodes, ...rec.removedNodes];
    if (nodes.length && nodes.every((n) => n.nodeType === 1 && n.classList.contains("azur-world-date"))) {
      return false;
    }
    const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
    if (t && t.closest && t.closest(".metadata-container")) return true;
    return nodes.some(
      (n) => n.nodeType === 1 && (n.matches(".metadata-container") || n.querySelector(".metadata-container"))
    );
  };

  const observers = new Map();
  let timer = null;

  // Watches each view's properties panel so panel re-renders are caught.
  const ensureObserver = (root) => {
    if (observers.has(root)) return;
    const mo = new MutationObserver((records) => {
      try {
        if (records.some(isRelevant)) schedule();
      } catch (e) {
        console.error("Lorebook world dates: observer failed", e);
      }
    });
    mo.observe(root, { childList: true, subtree: true });
    observers.set(root, mo);
  };

  const run = () => {
    try {
      const views = [];
      app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof obsidian.MarkdownView) views.push(leaf.view);
      });
      // Drop observers for views that were closed.
      for (const [root, mo] of observers) {
        if (!root.isConnected) {
          mo.disconnect();
          observers.delete(root);
        }
      }
      for (const view of views) {
        if (!view.containerEl) continue;
        ensureObserver(view.containerEl);
        renderView(view);
      }
    } catch (e) {
      console.error("Lorebook world dates: pass failed", e);
    }
  };

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  }

  plugin.registerEvent(app.workspace.on("file-open", schedule));
  plugin.registerEvent(app.workspace.on("active-leaf-change", schedule));
  plugin.registerEvent(app.workspace.on("layout-change", schedule));
  plugin.registerEvent(app.metadataCache.on("changed", schedule));

  // The settings tab calls this after the month names or date keys change.
  plugin.refreshWorldDates = schedule;

  plugin.register(() => {
    clearTimeout(timer);
    plugin.refreshWorldDates = null;
    observers.forEach((mo) => mo.disconnect());
    observers.clear();
    document.querySelectorAll(".azur-world-date").forEach((el) => el.remove());
  });

  schedule();
}

// ===== module: explorer =====
/**
 * Adds a category or file-kind mark before the name in the File Explorer.
 * The mark is drawn by CSS from data attributes, so no text is added to the tree.
 */
function azurExplorerMarks(plugin) {
  const obsidian = require("obsidian");
  const app = plugin && plugin.app;
  if (!app) return;

  const ATTR_CATEGORY = "data-azur-category";
  const ATTR_MARK = "data-azur-mark";
  const DEBOUNCE_MS = 250;

  let timer = null;
  let stopped = false;

  // Turn "Faction" into "faction" and "  High Risk!  " into "high-risk". Empty results become "other".
  const explorer_slug = (value) =>
    String(value)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "other";

  const firstText = (value) => {
    if (Array.isArray(value)) value = value.find((item) => typeof item === "string" && item.trim());
    return typeof value === "string" ? value.trim() : "";
  };

  const explorer_markFor = (file) => {
    if (!(file instanceof obsidian.TFile)) return "";
    if (file.extension.toLowerCase() !== "md") return COVER_IMAGE_RE.test(file.name) ? "Image" : "";
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (fm && Object.hasOwn(fm, "atlas_image")) return "Map";
    return firstText(fm?.category) || firstText(fm?.type) || "Note";
  };

  // Set or clear the two attributes on one explorer row.
  const explorer_setRow = (el, category) => {
    if (!category) {
      el.removeAttribute(ATTR_CATEGORY);
      el.removeAttribute(ATTR_MARK);
      return;
    }
    // Use the name's initial, whether it describes a category or a file kind.
    el.setAttribute(ATTR_CATEGORY, explorer_slug(category));
    el.setAttribute(ATTR_MARK, Array.from(category)[0].toUpperCase());
  };

  // Walk every explorer leaf and mark its file rows. Does nothing if the private fileItems list is missing.
  const explorer_applyAll = () => {
    if (stopped) return;
    try {
      app.workspace.getLeavesOfType("file-explorer").forEach((leaf) => {
        const view = leaf && leaf.view;
        const items = view && view.fileItems;
        if (!items || typeof items !== "object") return;
        Object.keys(items).forEach((path) => {
          const item = items[path];
          const row = item && item.selfEl;
          if (!row) return;
          explorer_setRow(row, explorer_markFor(app.vault.getAbstractFileByPath(path)));
        });
      });
    } catch (err) {
      console.error("Lorebook explorer marks: could not apply marks", err);
    }
  };

  // Collapse bursts of events into one pass, 250 ms after the last one.
  const explorer_schedule = () => {
    if (stopped) return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      explorer_applyAll();
    }, DEBOUNCE_MS);
  };

  const ws = app.workspace;
  const mc = app.metadataCache;
  const vault = app.vault;
  plugin.registerEvent(ws.on("layout-ready", explorer_schedule));
  plugin.registerEvent(ws.on("layout-change", explorer_schedule));
  plugin.registerEvent(mc.on("changed", explorer_schedule));
  plugin.registerEvent(mc.on("resolved", explorer_schedule));
  plugin.registerEvent(vault.on("rename", explorer_schedule));
  plugin.registerEvent(vault.on("create", explorer_schedule));

  // Layout-ready may already have fired when the plugin loads, so run one pass now.
  explorer_schedule();

  // On unload, stop pending passes and remove every attribute this feature added.
  plugin.register(() => {
    stopped = true;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    try {
      app.workspace.getLeavesOfType("file-explorer").forEach((leaf) => {
        const root = leaf && leaf.view ? leaf.view.containerEl : null;
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll("[" + ATTR_MARK + "], [" + ATTR_CATEGORY + "]").forEach((el) => {
          el.removeAttribute(ATTR_MARK);
          el.removeAttribute(ATTR_CATEGORY);
        });
      });
    } catch (err) {
      console.error("Lorebook explorer marks: could not clean up", err);
    }
  });
}

// ===== module: contents =====
// Folds the Properties panel when a note is opened. Display only: the reader can
// still open it, and it stays open until they switch to another note.
function azurFoldProperties(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const handled = new WeakMap(); // view -> path already folded
  const timers = [];

  const pass = () => {
    app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof obsidian.MarkdownView) || !view.file) return;
      if (handled.get(view) === view.file.path) return;
      const box = view.containerEl.querySelector(".metadata-container");
      if (!box) return;
      const head = box.querySelector(".metadata-properties-heading");
      if (!head) return;
      handled.set(view, view.file.path);
      if (!box.classList.contains("is-collapsed")) head.click();
    });
  };
  const run = () => {
    timers.splice(0).forEach(clearTimeout);
    [0, 250, 800].forEach((ms) => timers.push(setTimeout(() => { try { pass(); } catch (e) { console.error("[lorebook] fold properties", e); } }, ms)));
  };

  plugin.registerEvent(app.workspace.on("file-open", run));
  plugin.registerEvent(app.workspace.on("active-leaf-change", run));
  plugin.registerEvent(app.workspace.on("layout-change", run));
  plugin.register(() => timers.forEach(clearTimeout));
  run();
}

function azurMarginContents(plugin) {
  // Contents list in the left margin of reading view, on wide panes only.
  // It is a visual aid: it never writes to note files.
  const obsidian = require("obsidian");
  const MarkdownView = obsidian.MarkdownView;
  const app = plugin.app;

  // The additive table from @counter-style azur-cyrillic (theme.css, section 19).
  // Largest symbol first, so the letters run from the hundreds down to the units.
  const CYRILLIC_TABLE = [
    [900, "ц"], [800, "ѿ"], [700, "ѱ"], [600, "х"], [500, "ф"], [400, "у"],
    [300, "т"], [200, "с"], [100, "р"], [90, "ч"], [80, "п"], [70, "о"],
    [60, "ѯ"], [50, "н"], [40, "м"], [30, "л"], [20, "к"], [10, "і"],
    [9, "ѳ"], [8, "и"], [7, "з"], [6, "ѕ"], [5, "є"], [4, "д"], [3, "г"],
    [2, "в"], [1, "а"]
  ];

  // Space the margin needs beyond the text column: 30rem (about 480px).
  const MARGIN_REM = 27;
  // The text column width when the theme does not set --file-line-width: 44rem.
  const DEFAULT_LINE_REM = 44;
  // A heading counts as current when it is this many pixels from the top.
  const CURRENT_OFFSET = 80;

  let state = null;   // what is mounted right now, or null
  let timer = null;   // debounce timer for re-renders
  let frame = 0;      // pending scroll frame

  // Old Cyrillic numeral for n (1 to 999), with the titlo after it.
  function numeral(n) {
    if (!(n >= 1 && n <= 999)) return String(n) + "҃";
    let out = "";
    let left = n;
    for (const [value, letter] of CYRILLIC_TABLE) {
      while (left >= value) {
        out += letter;
        left -= value;
      }
    }
    return out + "҃";
  }

  // Heading text as the reader sees it, with whitespace collapsed.
  function domText(el) {
    return (el.textContent || "").replace(/\s+/g, " ").trim();
  }

  // Strip the simple markdown a cached heading can carry, so it matches the rendered text.
  function cleanHeading(raw) {
    return String(raw || "")
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Root font size in px, used to turn rem values into px.
  function rootPx() {
    const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return isFinite(fs) && fs > 0 ? fs : 16;
  }

  // Turn a CSS length (px, rem or em) into px. Anything else gets the default width.
  function lengthPx(raw) {
    const v = String(raw || "").trim();
    const num = parseFloat(v);
    if (!isFinite(num)) return DEFAULT_LINE_REM * rootPx();
    if (v.endsWith("px")) return num;
    if (v.endsWith("rem") || v.endsWith("em")) return num * rootPx();
    return DEFAULT_LINE_REM * rootPx();
  }

  // True when the pane is wide enough to leave a margin for the list.
  function isWide(view) {
    const el = view.containerEl;
    const lineRaw = getComputedStyle(el).getPropertyValue("--file-line-width");
    const need = lengthPx(lineRaw) + MARGIN_REM * rootPx();
    return el.clientWidth >= need;
  }

  // Highlight the last section whose heading has reached the top area.
  function markCurrent(scrollEl, entries, buttons) {
    let current = -1;
    entries.forEach((entry, i) => {
      const t = entry.topOf();
      if (t !== null && t - scrollEl.scrollTop <= CURRENT_OFFSET) current = i;
    });
    buttons.forEach((btn, i) => {
      const on = i === current;
      btn.classList.toggle("azur-contents-current", on);
      if (on) btn.setAttribute("aria-current", "location");
      else btn.removeAttribute("aria-current");
    });
  }

  // Scroll the reader to a section. Falls back to the link system if the heading was not found.
  function goTo(view, scrollEl, entry, heading) {
    try {
      const pos = entry.topOf();
      if (pos !== null) {
        // Animated by hand: the browser's own smooth scroll is switched off when
        // Windows has animations turned off, and a click here should always glide.
        const target = Math.max(0, pos - 24);
        const from = scrollEl.scrollTop;
        const dist = target - from;
        if (state && state.cancelGlide) state.cancelGlide();
        if (Math.abs(dist) < 2) return;
        const duration = Math.min(900, 350 + Math.abs(dist) * 0.25);
        const t0 = performance.now();
        let raf = 0;
        const stop = () => {
          cancelAnimationFrame(raf);
          scrollEl.removeEventListener("wheel", stop);
          scrollEl.removeEventListener("touchstart", stop);
          if (state) state.cancelGlide = null;
        };
        const step = (now) => {
          const p = Math.min(1, (now - t0) / duration);
          const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; // ease in-out
          scrollEl.scrollTop = from + dist * e;
          if (p < 1) raf = requestAnimationFrame(step); else stop();
        };
        scrollEl.addEventListener("wheel", stop, { passive: true });
        scrollEl.addEventListener("touchstart", stop, { passive: true });
        if (state) state.cancelGlide = stop;
        raf = requestAnimationFrame(step);
      } else {
        view.setEphemeralState({ subpath: "#" + heading });
      }
    } catch (e) {
      console.error("[lorebook] contents: could not scroll to heading", e);
    }
  }

  // Remove the list and its listener, and undo any position we set.
  function teardown() {
    if (!state) return;
    try {
      if (state.scrollEl && state.onScroll) state.scrollEl.removeEventListener("scroll", state.onScroll);
      if (state.nav) state.nav.remove();
      if (state.fixedPosition && state.containerEl) state.containerEl.style.position = "";
    } catch (e) {
      console.error("[lorebook] contents: teardown failed", e);
    }
    state = null;
  }

  // Build the list for the active reading view, or leave it off.
  function render() {
    try {
      teardown();
      const view = app.workspace.getActiveViewOfType(MarkdownView);
      if (!view || !view.file || !view.containerEl) return;
      const sourceMode = typeof view.getMode === "function" && view.getMode() === "source";
      if (typeof view.getMode === "function" && view.getMode() !== "preview" && !sourceMode) return;
      const wide = isWide(view);

      const cache = app.metadataCache.getFileCache(view.file);
      const heads = ((cache && cache.headings) || []).filter((h) => h.level === 2);
      if (heads.length < 3) return;

      // Reading view scrolls the preview pane. The editor (Live Preview or source)
      // scrolls CodeMirror's own scroller, and draws only the lines on screen, so
      // positions there come from CodeMirror's height map.
      const cm = sourceMode && view.editor ? view.editor.cm : null;
      const scrollEl = sourceMode
        ? (cm && cm.scrollDOM)
        : (view.containerEl.querySelector(".markdown-reading-view > .markdown-preview-view") ||
           view.containerEl.querySelector(".markdown-preview-view"));
      if (!scrollEl) return;
      const sizer = scrollEl.querySelector(".markdown-preview-sizer") || scrollEl;

      // Every cached section heading is listed. Reading view draws sections
      // lazily, so the heading element is looked up when it is needed.
      const findEl = (want, index) => {
        const domHeads = Array.from(sizer.querySelectorAll("h2"))
          .filter((h) => !h.closest(".callout, .markdown-embed"));
        return domHeads.find((d) => domText(d) === want) || null;
      };
      const matched = heads.map((h, i) => {
        const want = cleanHeading(h.heading);
        if (cm) {
          return {
            h, want,
            topOf() {
              try {
                const doc = cm.state.doc;
                const line = Math.min(h.position.start.line + 1, doc.lines);
                const block = cm.lineBlockAt(doc.line(line).from);
                const pad = cm.documentPadding ? cm.documentPadding.top : 0;
                return block.top + pad;
              } catch (e) { return null; }
            },
          };
        }
        return {
          h, want,
          topOf() {
            const el = findEl(want, i);
            return el ? el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop : null;
          },
        };
      });
      if (matched.length < 3) return;

      const containerEl = view.containerEl;
      let fixedPosition = false;
      if (getComputedStyle(containerEl).position === "static") {
        containerEl.style.position = "relative";
        fixedPosition = true;
      }

      const nav = document.createElement("nav");
      nav.className = "azur-contents" + (wide ? "" : " is-compact");
      nav.setAttribute("aria-label", "Contents");

      // On a pane too narrow for the margin the list becomes a small drop-down.
      const title = document.createElement(wide ? "div" : "button");
      title.className = "azur-contents-title";
      title.textContent = "Contents";
      if (!wide) {
        title.type = "button";
        title.setAttribute("aria-expanded", "false");
        title.addEventListener("click", (ev) => {
          ev.preventDefault();
          const open = nav.classList.toggle("is-open");
          title.setAttribute("aria-expanded", open ? "true" : "false");
        });
      }

      const list = document.createElement("ol");
      list.className = "azur-contents-list";

      const buttons = [];
      matched.forEach((entry, i) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "azur-contents-item";

        const num = document.createElement("span");
        num.className = "azur-contents-num";
        num.textContent = numeral(i + 1);

        const label = document.createElement("span");
        label.className = "azur-contents-text";
        label.textContent = entry.want;

        btn.append(num, label);
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          goTo(view, scrollEl, entry, cleanHeading(entry.h.heading));
          if (!wide) nav.classList.remove("is-open");
        });
        li.appendChild(btn);
        list.appendChild(li);
        buttons.push(btn);
      });

      nav.append(title, list);
      containerEl.appendChild(nav);

      const onScroll = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (state && state.scrollEl === scrollEl) markCurrent(scrollEl, matched, buttons);
        });
      };
      scrollEl.addEventListener("scroll", onScroll, { passive: true });

      state = { nav, scrollEl, onScroll, containerEl, fixedPosition };
      markCurrent(scrollEl, matched, buttons);
    } catch (e) {
      console.error("[lorebook] contents: render failed", e);
    }
  }

  // Debounced re-render, so bursts of events cost one pass.
  function scheduleRender() {
    clearTimeout(timer);
    timer = setTimeout(render, 300);
  }

  // Metadata changes only matter for the note on screen.
  function onCacheChanged(file) {
    try {
      const active = app.workspace.getActiveFile();
      if (active && file && file.path === active.path) scheduleRender();
    } catch (e) {
      console.error("[lorebook] contents: cache handler failed", e);
    }
  }

  const ws = app.workspace;
  plugin.registerEvent(ws.on("file-open", () => scheduleRender()));
  plugin.registerEvent(ws.on("active-leaf-change", () => scheduleRender()));
  plugin.registerEvent(ws.on("layout-change", () => scheduleRender()));
  plugin.registerEvent(app.metadataCache.on("changed", onCacheChanged));
  plugin.registerDomEvent(window, "resize", () => scheduleRender());

  plugin.register(() => {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    teardown();
  });

  scheduleRender();
}

const LOREBOOK_DEFAULT_SETTINGS = {
  paperLight: "", paperDark: "", accentLight: "", accentDark: "",   // "" = theme default
  spotifyCards: true, foldProperties: true, foldTies: true,
  contents: true, explorerMarks: true, worldDates: true, coverShape: true, ties: true,
  menuRecent: [], menuCollapsed: {}, lastEntryType: "", lastEntryCategory: "", livePreviewCover: true, boardFolder: "", worldGraph: true, worldGraphPos: {}, worldGraphLabels: "hover", worldGraphThreads: "one", hoverCard: true, folioFolder: "", relations: true, mentions: true, timeline: true, factionChart: true, familyTree: true, locationTree: true, worldStats: true, dictionary: true, manuscripts: true, manuscriptFolder: "", manuscriptLast: null, allCommands: false, themePreset: "azur", lookEnabled: true,
  coverSync: true, imageFolder: LOREBOOK_FILES_FOLDER,
  radio: false, radioOpen: false, radioStation: "all", radioShuffle: true, radioMini: false, radioPos: null,
  radioEngine: "app", spotifyClientId: "", spotifyAuth: null,
  entryFolders: { Encyclopedia: "04 - Encyclopedia", Location: LOREBOOK_ATLAS_FOLDER, History: LOREBOOK_HISTORY_FOLDER },
  songCache: {},
  // Which `type` values count as entries (Record block, Ties panel, audit).
  entryTypes: ["Encyclopedia", "Location", "History"],
  // Folders whose notes are left out of the Ties index and the audit.
  excludedFolders: [LOREBOOK_DEMO_FOLDER],
  // In-world calendar: twelve month names, a switch, and the properties that get the date text.
  months: LOREBOOK_DEFAULT_MONTHS.slice(),
  monthsEnabled: true,
  dateKeys: ["start", "end"],
  // Optional calendar: weekdays, days per month, a leap rule, eras. Nothing set = the plain dates used until now.
  calendar: azurCalendar.clean(null),
  // Extra relation properties, as { key: "sentence phrase" }, added to the built-in ones.
  extraRelations: {},
  // Name of the world, used in the Record sentence for locations ("... location in <name>"). Empty = omitted.
  worldName: "",
  // Privacy: groups of people (shared, synced), the properties an export strips, and the last export folder.
  // The name of the person using this device is NOT here: it is kept in this device's own storage.
  groups: {},
  privateProperties: [],
  exportFolder: ""
};

const AZUR_THEME_COLOURS = {
  paperLight: "#eedfb4",
  paperDark: "#16110c",
  accentLight: "#a02616",
  accentDark: "#e0654a"
};

// Each colour gets its own body class so a mode without a custom value
// keeps the theme's own rule for that mode.
const AZUR_COLOUR_KEYS = [
  { key: "paperLight", cls: "azur-custom-paper-light", prop: "--az-cp-light" },
  { key: "paperDark", cls: "azur-custom-paper-dark", prop: "--az-cp-dark" },
  { key: "accentLight", cls: "azur-custom-accent-light", prop: "--az-ca-light" },
  { key: "accentDark", cls: "azur-custom-accent-dark", prop: "--az-ca-dark" }
];

function azurIsHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

const AZUR_PRESETS = {
  azur: { name: "Azur vellum (default)", desc: "Cream vellum and blood red. The original look.", paperLight: "#eedfb4", paperDark: "#16110c", accentLight: "#a02616", accentDark: "#e0654a" },
  birch: { name: "Birch bark", desc: "Cool grey paper, teal ink. Calm and modern.", paperLight: "#e8e5dc", paperDark: "#15181a", accentLight: "#1f5f66", accentDark: "#6fc0c8" },
  lapis: { name: "Lapis", desc: "Pale blue paper with lapis lazuli and gold.", paperLight: "#e1e6ee", paperDark: "#0f1521", accentLight: "#274b87", accentDark: "#8fb0ec" },
  cloister: { name: "Cloister", desc: "Sage paper, verdigris green.", paperLight: "#dde5d0", paperDark: "#0f1612", accentLight: "#2f5f3f", accentDark: "#7dc29a" },
  madder: { name: "Madder rose", desc: "Blush paper, madder red.", paperLight: "#efdcd2", paperDark: "#1a1013", accentLight: "#8f3247", accentDark: "#e8909f" },
  ink: { name: "Ink and silver", desc: "Neutral paper and near-black ink. No colour at all.", paperLight: "#e7e5e0", paperDark: "#121214", accentLight: "#2b2b30", accentDark: "#d0d0d6" },
  ember: { name: "Ember", desc: "Warm charcoal in the dark, burnt orange accent.", paperLight: "#ead9c2", paperDark: "#1a1410", accentLight: "#b4561a", accentDark: "#f0904a" },
};

function azurColours(plugin) {
  const apply = () => {
    const body = document.body;
    const settings = plugin.settings || {};
    // A preset theme is a body class; the default look has none.
    // Switching the look off adds a class to <html>; the stylesheet then stops applying the look.
    const lookOn = settings.lookEnabled !== false;
    // the Live Preview cover float can be turned off if the editor scrolls oddly
    body.classList.toggle("azur-lp-no-float", settings.livePreviewCover === false);
    document.documentElement.classList.toggle("lorebook-plain", !lookOn);
    const chosen = lookOn && typeof settings.themePreset === "string" && settings.themePreset !== "azur" && AZUR_PRESETS[settings.themePreset] ? settings.themePreset : "";
    for (const id of Object.keys(AZUR_PRESETS)) body.classList.toggle("azur-theme-" + id, id === chosen);
    for (const { key, cls, prop } of AZUR_COLOUR_KEYS) {
      const value = settings[key];
      if (azurIsHex(value)) {
        body.classList.add(cls);
        body.style.setProperty(prop, value);
      } else {
        body.classList.remove(cls);
        body.style.removeProperty(prop);
      }
    }
  };

  plugin.applyColours = apply;
  apply();

  // The look is optional but recommended: one switch, in the settings, the menu and the palette.
  plugin.setLook = async (on) => {
    plugin.settings.lookEnabled = !!on;
    await plugin.saveSettings();
    apply();
  };
  plugin.addCommand({
    id: "toggle-look",
    name: "Switch the Lorebook look on or off",
    callback: async () => {
      const on = plugin.settings.lookEnabled === false;
      await plugin.setLook(on);
      new Notice(on ? "The Lorebook look is on." : "The Lorebook look is off. Run this command again to bring it back; it is the recommended way to use Lorebook.");
    }
  });

  plugin.register(() => {
    document.documentElement.classList.remove("lorebook-plain");
    document.body.classList.remove("azur-lp-no-float");
    for (const { cls, prop } of AZUR_COLOUR_KEYS) {
      document.body.classList.remove(cls);
      document.body.style.removeProperty(prop);
    }
    for (const id of Object.keys(AZUR_PRESETS)) document.body.classList.remove("azur-theme-" + id);
  });
}

function azurMakeSettingTab(plugin) {
  const obsidian = require("obsidian");

  const COLOUR_ROWS = [
    { key: "paperLight", name: "Paper, light mode" },
    { key: "paperDark", name: "Paper, dark mode" },
    { key: "accentLight", name: "Accent, light mode" },
    { key: "accentDark", name: "Accent, dark mode" }
  ];

  const TOGGLES = [
    { key: "storyThreads", name: "Story Threads", desc: "Causes, consequences, participants and places behind an event." },
    { key: "livingAtlas", name: "Living Atlas", desc: "Offline maps with location pins and linked lore." },
    { key: "worldGraph", name: "World graph", desc: "The whole world as a network of portraits, with filters, hover dossiers and chains between two entries." },
    { key: "hoverCard", name: "Entry hover card", desc: "Hover a link to an entry for a small card with its portrait, summary and ties. Hold Ctrl (Cmd) for Obsidian's full page preview." },
    { key: "familyTree", name: "Family tree", desc: "Parents, children and partners of an entry, drawn as a tree." },
    { key: "locationTree", name: "Location tree", desc: "Places nested by what they belong to, with the people in each." },
    { key: "worldStats", name: "World statistics", desc: "Counts, completion and gaps of the whole world: words, ties, unfinished entries, missing summaries and covers." },
    { key: "dictionary", name: "Dictionary", desc: "A dictionary for invented languages: words show their definition on hover in Reading view, a Dictionary tab lists them in the order of the alphabet, and a selected word can be looked up or added." },
    { key: "manuscripts", name: "Manuscripts", desc: "Chapter notes compiled into one book, as a Markdown note, a print-ready HTML file or an EPUB, with a contents page, drop caps and scene breaks." },
    { key: "factionChart", name: "Faction chart", desc: "A chain-of-command pyramid built from a faction's Ranks table." },
    { key: "timeline", name: "In-world timeline", desc: "A chronological chart of every entry with a start date." },
    { key: "mentions", name: "Mentions as you type", desc: "Offers a link when you type the name of an entry. Nothing changes until you accept." },
    { key: "relations", name: "Relations wheel", desc: "A radial diagram of how an entry relates to the others. Open it from the command palette." },
    { key: "spotifyCards", name: "Spotify cards", desc: "Replaces embedded Spotify players with a light card. The player loads when you press Play." },
    { key: "livePreviewCover", name: "Float the cover picture in Live Preview", desc: "Puts the cover beside the Argumentum, as reading view does. Turn it off if the editor scrolls oddly.", live: true },
    { key: "foldProperties", name: "Fold Properties when a note opens" },
    { key: "foldTies", name: "Start the Ties panel folded" },
    { key: "contents", name: "Contents list" },
    { key: "explorerMarks", name: "File explorer marks", desc: "Shows category initials on lore entries and marks for maps, other notes and images." },
    { key: "worldDates", name: "In-world dates beside start and end" },
    { key: "coverShape", name: "Detect cover picture shape" },
    { key: "ties", name: "Ties panel" }
  ];

  class LookOffModal extends obsidian.Modal {
    constructor(app, onConfirm) { super(app); this.onConfirm = onConfirm; }
    onOpen() {
      const { contentEl } = this;
      contentEl.createEl("h3", { text: "Turn the Lorebook look off?" });
      contentEl.createEl("p", { text: "Lorebook is designed around its parchment look. Every view is drawn to match it, and it is what makes the plugin feel finished." });
      contentEl.createEl("p", { text: "Without it, the panels borrow the colours and fonts of your own theme. All features keep working, and you can turn the look back on at any time." });
      new obsidian.Setting(contentEl)
        .addButton((b) => b.setButtonText("Keep the look").setCta().onClick(() => this.close()))
        .addButton((b) => b.setButtonText("Turn it off").onClick(() => { this.close(); this.onConfirm(); }));
    }
    onClose() { this.contentEl.empty(); }
  }

  class LorebookSettingTab extends obsidian.PluginSettingTab {
    constructor(app, pluginRef) {
      super(app, pluginRef);
    }

    display() {
      const containerEl = this.containerEl;
      containerEl.empty();

      // Theme presets
      new obsidian.Setting(containerEl).setName("Theme").setHeading();
      const lookOn = plugin.settings.lookEnabled !== false;
      const banner = containerEl.createDiv({ cls: "azur-look-banner" + (lookOn ? "" : " is-off") });
      banner.createEl("strong", { text: lookOn ? "Recommended: keep the Lorebook look on." : "The Lorebook look is off." });
      banner.createDiv({ text: lookOn
        ? "Lorebook is designed around its parchment look: the typography, the colours and every view are made to go together. You can switch it off if you prefer your own theme."
        : "The panels borrow your theme's colours and fonts. Everything still works, but Lorebook is at its best with the look on." });
      new obsidian.Setting(containerEl)
        .setName("Use the Lorebook look")
        .setDesc("On by default and highly recommended. Off keeps every feature and uses your own theme.")
        .addToggle((t) => t.setValue(lookOn).onChange(async (value) => {
          if (value) { await plugin.setLook(true); this.display(); return; }
          // ask before turning it off; the switch snaps back if the person keeps the look
          new LookOffModal(plugin.app, async () => { await plugin.setLook(false); new Notice("The Lorebook look is off. Turn it back on in the settings or from the Lorebook menu."); this.display(); }).open();
          this.display();
        }));
      const presetNow = AZUR_PRESETS[plugin.settings.themePreset] ? plugin.settings.themePreset : "azur";
      if (lookOn) {
      const themeSetting = new obsidian.Setting(containerEl)
        .setName("Look")
        .setDesc(AZUR_PRESETS[presetNow].desc)
        .addDropdown((dd) => {
          for (const id of Object.keys(AZUR_PRESETS)) dd.addOption(id, AZUR_PRESETS[id].name);
          dd.setValue(presetNow).onChange(async (value) => {
            plugin.settings.themePreset = value;
            await plugin.saveSettings();
            plugin.applyColours();
            this.display();
          });
        });
      // a row of swatches: paper and accent, light mode then dark mode
      const swatches = themeSetting.descEl.createDiv({ cls: "azur-preset-swatches" });
      for (const id of Object.keys(AZUR_PRESETS)) {
        const p = AZUR_PRESETS[id];
        const chip = swatches.createEl("button", { cls: "azur-preset-chip" + (id === presetNow ? " is-on" : "") });
        chip.setAttribute("aria-label", p.name);
        chip.setAttribute("title", p.name);
        chip.type = "button";
        for (const c of [p.paperLight, p.accentLight, p.paperDark, p.accentDark]) {
          chip.createSpan({ cls: "azur-preset-swatch" }).style.background = c;
        }
        chip.addEventListener("click", async () => {
          plugin.settings.themePreset = id;
          await plugin.saveSettings();
          plugin.applyColours();
          this.display();
        });
      }
      }

      if (lookOn) {
      // Colours
      new obsidian.Setting(containerEl).setName("Colours").setHeading();

      for (const row of COLOUR_ROWS) {
        const saved = plugin.settings[row.key];
        const preset = AZUR_PRESETS[presetNow];
        const current = azurIsHex(saved) ? saved : (preset && preset[row.key]) || AZUR_THEME_COLOURS[row.key];

        new obsidian.Setting(containerEl)
          .setName(row.name)
          .setDesc("Pick a colour or reset to the theme default (paper and blood red).")
          .addColorPicker((picker) =>
            picker.setValue(current).onChange(async (value) => {
              plugin.settings[row.key] = value;
              await plugin.saveSettings();
              plugin.applyColours();
            })
          )
          .addButton((button) =>
            button.setButtonText("Reset").onClick(async () => {
              plugin.settings[row.key] = "";
              await plugin.saveSettings();
              plugin.applyColours();
              this.display();
            })
          );
      }
      }

      // Features
      new obsidian.Setting(containerEl).setName("Features").setHeading();

      for (const toggle of TOGGLES) {
        const setting = new obsidian.Setting(containerEl).setName(toggle.name);
        if (toggle.desc) setting.setDesc(toggle.desc);
        setting.addToggle((t) =>
          t.setValue(plugin.settings[toggle.key] !== false).onChange(async (value) => {
            plugin.settings[toggle.key] = value;
            await plugin.saveSettings();
            if (toggle.live) plugin.applyColours();
            else new obsidian.Notice("Reload Obsidian to apply");
          })
        );
      }

      new obsidian.Setting(containerEl)
        .setName("Show every command in the command palette")
        .setDesc("Off by default: the palette lists the common actions, including Living Atlas. Everything else is in the Lorebook menu. Turn on to list every command and ribbon icon; reload to apply.")
        .addToggle((t) =>
          t.setValue(plugin.settings.allCommands === true).onChange(async (value) => {
            plugin.settings.allCommands = value;
            await plugin.saveSettings();
            new obsidian.Notice("Reload Obsidian to apply");
          })
        );

      // New entries
      new obsidian.Setting(containerEl).setName("New entries").setHeading();

      if (!plugin.settings.entryFolders || typeof plugin.settings.entryFolders !== "object") {
        plugin.settings.entryFolders = { ...LOREBOOK_DEFAULT_SETTINGS.entryFolders };
      }

      // One folder per entry type of the guided form. Created when missing.
      const types = new Set([...Object.keys(AZUR_DEFAULT_SCHEMA.types), ...Object.keys(plugin.settings.schema?.types || {})]);
      for (const typeName of types) {
        new obsidian.Setting(containerEl)
          .setName(`Folder for ${typeName} entries`)
          .setDesc("Where the guided command saves new notes of this type. The folder is created if it does not exist.")
          .addText((text) =>
            text
              .setPlaceholder(LOREBOOK_DEFAULT_SETTINGS.entryFolders[typeName] || typeName)
              .setValue(plugin.settings.entryFolders[typeName] || "")
              .onChange(async (value) => {
                plugin.settings.entryFolders[typeName] = value;
                await plugin.saveSettings();
              })
          );
      }

      new obsidian.Setting(containerEl)
        .setName("Files folder")
        .setDesc("Pictures imported from your device go in an Images folder under this one, boards in Boards and folios in Folios.")
        .addText((text) =>
          text
            .setPlaceholder(LOREBOOK_DEFAULT_SETTINGS.imageFolder)
            .setValue(plugin.settings.imageFolder || "")
            .onChange(async (value) => {
              plugin.settings.imageFolder = value;
              await plugin.saveSettings();
            })
        );

      new obsidian.Setting(containerEl)
        .setName("Keep the cover picture in step with the property")
        .setDesc("When cover_image is set or changed, the picture under the note title is added or swapped to match. A note with no cover_image is left alone.")
        .addToggle((t) =>
          t.setValue(plugin.settings.coverSync !== false).onChange(async (value) => {
            plugin.settings.coverSync = value;
            AZUR_COVER_SYNC = value;
            await plugin.saveSettings();
          })
        );

      new obsidian.Setting(containerEl)
        .setName("Custom entry templates")
        .setDesc("Choose the category, fields, folder and starter Markdown for a new kind of entry.")
        .addButton((button) => button.setButtonText("Manage").onClick(() =>
          plugin.hubCommands.get("manage-entry-templates")?.callback()
        ));

      // World
      new obsidian.Setting(containerEl).setName("World").setHeading();

      // A comma separated text field. A valid value is saved as you type; an invalid one is
      // not saved, and when you leave the field it is replaced by the last good value with a notice.
      const addListSetting = ({ key, name, desc, placeholder, problemFor }) => {
        new obsidian.Setting(containerEl).setName(name).setDesc(desc).addText((text) => {
          const shown = () => (plugin.settings[key] || []).join(", ");
          const problem = (raw) => (problemFor ? problemFor(lbSplitList(raw)) : "");
          text.setPlaceholder(placeholder).setValue(shown()).onChange(async (raw) => {
            if (problem(raw)) return;
            plugin.settings[key] = lbSplitList(raw);
            await plugin.saveSettings();
            plugin.applyConfig();
          });
          text.inputEl.addEventListener("blur", () => {
            const message = problem(text.getValue());
            if (!message) return;
            new obsidian.Notice(`${message} The previous value was kept.`);
            text.setValue(shown());
          });
        });
      };

      addListSetting({
        key: "entryTypes",
        name: "Entry types",
        desc: "Additional values of the type property that mark notes as entries. History and custom template types are included automatically.",
        placeholder: "Encyclopedia, Location, History",
        problemFor: (list) => (list.length ? "" : "Add at least one entry type."),
      });

      addListSetting({
        key: "excludedFolders",
        name: "Excluded folders",
        desc: "Notes in these folders are left out of the Ties panel and the audit, for example a folder of theme demos or templates. Separate with commas.",
        placeholder: "Templates, Drafts",
      });

      new obsidian.Setting(containerEl)
        .setName("World name")
        .setDesc("Optional. Added to the Record sentence for locations, as in \"X is a city location in <name>\". Run the refresh command to rewrite existing Record blocks.")
        .addText((text) =>
          text.setPlaceholder("Leave empty to omit").setValue(plugin.settings.worldName || "").onChange(async (value) => {
            plugin.settings.worldName = value;
            await plugin.saveSettings();
            plugin.applyConfig();
          })
        );

      new obsidian.Setting(containerEl)
        .setName("Use month names for in-world dates")
        .setDesc("When on, a date such as 1204-03-15 is shown beside the property as 15 Month (03), 1204. When off, no extra text is added and dates appear as written.")
        .addToggle((t) =>
          t.setValue(plugin.settings.monthsEnabled !== false).onChange(async (value) => {
            plugin.settings.monthsEnabled = value;
            await plugin.saveSettings();
            plugin.applyConfig();
          })
        );

      addListSetting({
        key: "months",
        name: "Month names",
        desc: "Exactly twelve names, from the first month to the last, separated by commas.",
        placeholder: LOREBOOK_DEFAULT_MONTHS.join(", "),
        problemFor: (list) => (list.length === 12 ? "" : `Month names need exactly 12 entries, but ${list.length} were given.`),
      });

      addListSetting({
        key: "dateKeys",
        name: "Date properties",
        desc: "Properties that get the in-world date text. Values must be written as YYYY-MM-DD. Separate with commas.",
        placeholder: "start, end",
      });

      // Extra relation keys, as JSON.
      const relationsText = (value) =>
        value && Object.keys(value).length ? JSON.stringify(value, null, 2) : "";
      const parseRelations = (raw) => {
        const trimmed = String(raw || "").trim();
        if (!trimmed) return {};
        try { return lbCleanRelations(JSON.parse(trimmed)); } catch (e) { return null; }
      };
      new obsidian.Setting(containerEl)
        .setName("Extra relations")
        .setDesc("Add your own relation properties as a JSON object, from property name to the phrase used in the Record sentence, for example {\"patrons\": \"is supported by\"}. They also appear in the Ties panel. Leave empty for none.")
        .addTextArea((ta) => {
          ta.inputEl.rows = 5;
          ta.inputEl.style.width = "100%";
          ta.setPlaceholder("{\"patrons\": \"is supported by\"}").setValue(relationsText(plugin.settings.extraRelations));
          ta.onChange(async (raw) => {
            const parsed = parseRelations(raw);
            if (!parsed) return;
            plugin.settings.extraRelations = parsed;
            await plugin.saveSettings();
            plugin.applyConfig();
          });
          ta.inputEl.addEventListener("blur", () => {
            if (parseRelations(ta.getValue())) return;
            new obsidian.Notice("Extra relations must be a JSON object of text values. The previous value was kept.");
            ta.setValue(relationsText(plugin.settings.extraRelations));
          });
        });

      // Calendar: weekdays, days per month, a leap rule, eras. Every field is optional; empty = dates as they are today.
      new obsidian.Setting(containerEl).setName("Calendar").setHeading();
      containerEl.createDiv({
        cls: "setting-item-description azur-cal-intro",
        text: "Optional. Give your world weekdays, month lengths, leap years and eras. Leave everything empty and dates look and behave exactly as before. A change applies at once; an entry that is not valid is not saved.",
      });
      const saveCalendar = async (patch) => {
        plugin.settings.calendar = azurCalendar.clean(Object.assign({}, plugin.settings.calendar, patch));
        await plugin.saveSettings();
        plugin.applyConfig();
      };
      // A short line under a setting's description, empty while the input is fine.
      const hintFor = (setting) => {
        const el = setting.descEl.createDiv({ cls: "azur-cal-hint" });
        return (message) => el.setText(message || "");
      };

      let firstWeekdayDropdown = null;
      const fillFirstWeekday = () => {
        const dd = firstWeekdayDropdown;
        if (!dd) return;
        const cal = plugin.settings.calendar;
        dd.selectEl.empty();
        if (!cal.weekdays.length) dd.addOption("0", "Add weekday names first");
        cal.weekdays.forEach((name, i) => dd.addOption(String(i), name));
        dd.setValue(String(cal.firstWeekday));
        dd.selectEl.disabled = !cal.weekdays.length;
      };

      const weekdaysSetting = new obsidian.Setting(containerEl)
        .setName("Weekday names")
        .setDesc("Separated by commas, in order. Empty for no weekdays.");
      const weekdaysHint = hintFor(weekdaysSetting);
      weekdaysSetting.addText((text) => {
        text.setPlaceholder("Moonday, Fireday, Waterday, Windday, Earthday").setValue(azurCalendar.weekdaysText(plugin.settings.calendar)).onChange(async (raw) => {
          const parsed = azurCalendar.parseWeekdaysText(raw);
          weekdaysHint(parsed.problem);
          if (parsed.problem) return;
          await saveCalendar({ weekdays: parsed.value });
          fillFirstWeekday();
        });
        text.inputEl.addEventListener("blur", () => {
          text.setValue(azurCalendar.weekdaysText(plugin.settings.calendar));
          weekdaysHint("");
        });
      });

      new obsidian.Setting(containerEl)
        .setName("First weekday")
        .setDesc("The weekday of day 1 of month 1 in year 1.")
        .addDropdown((dd) => {
          firstWeekdayDropdown = dd;
          fillFirstWeekday();
          dd.onChange(async (value) => {
            await saveCalendar({ firstWeekday: Number(value) });
          });
        });

      const monthDaysSetting = new obsidian.Setting(containerEl)
        .setName("Days in each month")
        .setDesc("Twelve numbers, one per month, separated by commas. Empty for no limits: any day from 1 to 31 is accepted, and the date calculator counts 30 days to a month.");
      const monthDaysHint = hintFor(monthDaysSetting);
      monthDaysSetting.addText((text) => {
        text.setPlaceholder("30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35").setValue(azurCalendar.monthDaysText(plugin.settings.calendar)).onChange(async (raw) => {
          const parsed = azurCalendar.parseMonthDaysText(raw);
          monthDaysHint(parsed.problem);
          if (parsed.problem) return;
          await saveCalendar({ monthDays: parsed.value });
        });
        text.inputEl.addEventListener("blur", () => {
          text.setValue(azurCalendar.monthDaysText(plugin.settings.calendar));
          monthDaysHint("");
        });
      });

      const leapSetting = new obsidian.Setting(containerEl)
        .setName("Leap years")
        .setDesc("Every N years (a year divisible by N, from year 1) the chosen month gets extra days. N = 0 for none.");
      const leapHint = hintFor(leapSetting);
      const leapDraft = Object.assign({}, plugin.settings.calendar.leap);
      const saveLeap = async () => {
        const checked = azurCalendar.checkLeap(leapDraft, plugin.settings.calendar.monthDays);
        leapHint(checked.problem);
        if (checked.problem) return;
        await saveCalendar({ leap: checked.value });
      };
      leapSetting.addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.style.width = "5em";
        text.inputEl.setAttribute("aria-label", "Every N years");
        text.setPlaceholder("every N").setValue(String(leapDraft.every)).onChange(async (raw) => {
          leapDraft.every = raw;
          await saveLeap();
        });
      });
      leapSetting.addDropdown((dd) => {
        dd.selectEl.setAttribute("aria-label", "Leap month");
        CFG.months.forEach((name, i) => dd.addOption(String(i + 1), name));
        dd.setValue(String(leapDraft.month));
        dd.onChange(async (value) => {
          leapDraft.month = value;
          await saveLeap();
        });
      });
      leapSetting.addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.style.width = "5em";
        text.inputEl.setAttribute("aria-label", "Extra days");
        text.setPlaceholder("days").setValue(String(leapDraft.extraDays)).onChange(async (raw) => {
          leapDraft.extraDays = raw;
          await saveLeap();
        });
      });

      const erasSetting = new obsidian.Setting(containerEl)
        .setName("Eras")
        .setDesc("One per line: Name | short | start year. The short form labels the year (853 AS). The first year of an era is year 1 of it; a year before the first era shows as a plain number.");
      const erasHint = hintFor(erasSetting);
      erasSetting.addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.setPlaceholder("Age of Sails | AS | 1\nAge of Ash | AA | 700").setValue(azurCalendar.erasText(plugin.settings.calendar));
        ta.onChange(async (raw) => {
          const parsed = azurCalendar.parseErasText(raw);
          erasHint(parsed.problem);
          if (parsed.problem) return;
          await saveCalendar({ eras: parsed.value });
        });
        ta.inputEl.addEventListener("blur", () => {
          if (!azurCalendar.parseErasText(ta.getValue()).problem) return;
          new obsidian.Notice("An era line is not valid. The previous eras were kept.");
          ta.setValue(azurCalendar.erasText(plugin.settings.calendar));
          erasHint("");
        });
      });

      // Privacy
      new obsidian.Setting(containerEl).setName("Privacy").setHeading();
      const privacyLine = containerEl.createDiv({ cls: "azur-privacy-line" });
      const showPrivacy = () => {
        privacyLine.empty();
        privacyLine.toggleClass("is-off", !azurViewer());
        privacyLine.setText(azurViewer() ? "Privacy is on. Private notes of other people are hidden from you." : "Privacy is off: no name set on this device");
      };
      showPrivacy();
      new obsidian.Setting(containerEl)
        .setName("Your name (this device only)")
        .setDesc("Each person sets their own name on their own device. It is kept on this device, not in the vault, so it never syncs. New notes get it as their author. Leave it empty to turn privacy off on this device: every note and secret is then visible. This is trust based: files can still be opened directly.")
        .addText((text) => {
          text.setPlaceholder("For example Nikita").setValue(azurViewer());
          const apply = () => {
            const v = text.getValue().trim();
            if (v === azurViewer()) return;
            plugin.setViewer(v);
            showPrivacy();
          };
          text.inputEl.addEventListener("change", apply);
          text.inputEl.addEventListener("blur", apply);
          text.inputEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter") apply(); });
        });
      new obsidian.Setting(containerEl)
        .setName("Groups")
        .setDesc("Shared with everyone who uses this vault. One group per line, like Players: Alex, Mira. A note's visible_to property can name groups and people.")
        .addTextArea((ta) => {
          ta.inputEl.rows = 4;
          ta.inputEl.style.width = "100%";
          ta.setPlaceholder("Players: Alex, Mira\nCo-writers: Nikita, Sam").setValue(azurGroupsText(plugin.settings.groups));
          const apply = async () => {
            const parsed = azurParseGroups(ta.getValue());
            if (!parsed) {
              new obsidian.Notice("Groups need a name, a colon and a list of names on each line. The previous value was kept.");
              ta.setValue(azurGroupsText(plugin.settings.groups));
              return;
            }
            if (JSON.stringify(parsed) === JSON.stringify(plugin.settings.groups)) return;
            await plugin.setGroups(parsed);
          };
          ta.inputEl.addEventListener("change", apply);
          ta.inputEl.addEventListener("blur", apply);
        });
      new obsidian.Setting(containerEl)
        .setName("Private properties")
        .setDesc("Properties that an export leaves out of every note, such as gm_notes. Separate with commas. Empty for none.")
        .addText((text) => text.setPlaceholder("gm_notes, plot_hooks").setValue((plugin.settings.privateProperties || []).join(", ")).onChange(async (raw) => {
          plugin.settings.privateProperties = lbSplitList(raw);
          await plugin.saveSettings();
        }));
      new obsidian.Setting(containerEl)
        .setName("Export for a group")
        .setDesc("Makes a vault folder for your players, outside this vault, with only the notes they may see. Last folder: " + (plugin.settings.exportFolder || "none yet") + ".")
        .addButton((b) => b.setButtonText("Export…").onClick(() => plugin.hubCommands.get("export-for-group")?.callback()));

      // Radio
      new obsidian.Setting(containerEl).setName("Radio").setHeading();
      new obsidian.Setting(containerEl)
        .setName("Open the radio at start")
        .setDesc("A docked player that plays the Spotify songs from the notes' Theme song sections, shuffled and looping. You can also open it from the Radio item in the status bar.")
        .addToggle((t) =>
          t.setValue(plugin.settings.radio === true).onChange(async (value) => {
            plugin.settings.radio = value;
            await plugin.saveSettings();
            new obsidian.Notice("Reload Obsidian to apply");
          })
        );
      new obsidian.Setting(containerEl)
        .setName("Spotify app (full tracks)")
        .setDesc("Obsidian cannot play full Spotify tracks itself, so the radio can control your Spotify app instead. This needs Spotify Premium and the Spotify app open on this computer. Create a free app at developer.spotify.com/dashboard, add this redirect address to it: obsidian://lorebook-spotify , then paste its Client ID here and press Connect.")
        .addText((text) =>
          text
            .setPlaceholder("Client ID")
            .setValue(plugin.settings.spotifyClientId || "")
            .onChange(async (value) => {
              plugin.settings.spotifyClientId = value.trim();
              await plugin.saveSettings();
            })
        )
        .addButton((b) =>
          b.setButtonText(plugin.spotifyConnected && plugin.spotifyConnected() ? "Disconnect" : "Connect").setCta().onClick(async () => {
            if (plugin.spotifyConnected && plugin.spotifyConnected()) {
              if (plugin.disconnectSpotify) plugin.disconnectSpotify();
            } else if (plugin.connectSpotify) {
              await plugin.connectSpotify();
            }
            this.display();
          })
        );
      new obsidian.Setting(containerEl)
        .setName("Spotify login (Preview only)")
        .setDesc("Sign in to Spotify in the radio panel. The login is kept in the player's own storage. Full tracks also need an Obsidian build with audio decryption support; without it Spotify plays previews.")
        .addButton((b) =>
          b.setButtonText("Log in").onClick(async () => {
            if (plugin.radioLogin) await plugin.radioLogin();
          })
        );

      // Vault setup
      new obsidian.Setting(containerEl).setName("Vault setup").setHeading();
      new obsidian.Setting(containerEl)
        .setName("Create folders and default bases")
        .setDesc("Creates the standard folders and the Encyclopedia, Atlas, Timeline and Here bases. Anything that already exists is left as it is.")
        .addButton((b) =>
          b.setButtonText("Create").setCta().onClick(async () => {
            await azurSetupVault(plugin);
          })
        );
    }
  }

  return new LorebookSettingTab(plugin.app, plugin);
}


function azurSpotify(plugin) {
  const obsidian = require("obsidian");

  // Enabled unless the user switched it off explicitly.
  if (!plugin.settings) plugin.settings = {};
  if (plugin.settings.spotifyCards === false) return;
  if (!plugin.settings.songCache || typeof plugin.settings.songCache !== "object") {
    plugin.settings.songCache = {};
  }
  const cache = plugin.settings.songCache;

  const SELECTOR = 'iframe[src*="open.spotify.com/embed/"]';
  const SRC_RE = /open\.spotify\.com\/embed\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/;
  const LABELS = { track: "Song", album: "Album", playlist: "Playlist", episode: "Episode", show: "Show", artist: "Artist" };
  const OEMBED = "https://open.spotify.com/oembed?url=";
  const SAVE_DELAY = 2000;

  const inflight = new Map(); // public url -> promise, so each url is requested once
  let observer = null;
  let sweepFrame = 0;
  let saveTimer = 0;
  let saveDirty = false;
  let unloaded = false;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Save settings at most once per SAVE_DELAY after new cache entries.
  function scheduleSave() {
    saveDirty = true;
    if (saveTimer) return;
    saveTimer = window.setTimeout(flushSave, SAVE_DELAY);
  }

  function flushSave() {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = 0;
    if (!saveDirty) return;
    saveDirty = false;
    Promise.resolve()
      .then(() => plugin.saveSettings())
      .catch(() => {});
  }

  // Title and thumbnail from Spotify's public oEmbed. Never throws.
  function fetchMeta(pub) {
    if (cache[pub]) return Promise.resolve(cache[pub]);
    if (inflight.has(pub)) return inflight.get(pub);
    const p = Promise.resolve()
      .then(() => obsidian.requestUrl({
        url: OEMBED + encodeURIComponent(pub),
        method: "GET",
        throw: false,
      }))
      .then((res) => {
        if (!res || res.status !== 200) return null;
        let data = null;
        try { data = JSON.parse(res.text); } catch (e) { return null; }
        if (!data || !data.title) return null;
        const entry = {
          title: String(data.title),
          thumb: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
        };
        cache[pub] = entry;
        scheduleSave();
        return entry;
      })
      .catch(() => null)
      .finally(() => { inflight.delete(pub); });
    inflight.set(pub, p);
    return p;
  }

  const thumbs = new Map(); // thumbnail url -> promise of a data URL (kept for this session)
  function thumbData(url) {
    if (thumbs.has(url)) return thumbs.get(url);
    const p = Promise.resolve()
      .then(() => obsidian.requestUrl({ url, method: "GET", throw: false }))
      .then((res) => {
        if (!res || res.status !== 200 || !res.arrayBuffer) return null;
        const bytes = new Uint8Array(res.arrayBuffer);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        const type = (res.headers && (res.headers["content-type"] || res.headers["Content-Type"])) || "image/jpeg";
        return "data:" + type + ";base64," + btoa(bin);
      })
      .catch(() => null);
    thumbs.set(url, p);
    return p;
  }

  function buildCard(kind, id, src) {
    const pub = `https://open.spotify.com/${kind}/${id}`;
    const height = kind === "track" || kind === "episode" ? 152 : 352;

    const card = el("div", "azur-song");
    card.dataset.kind = kind;

    const cover = el("div", "azur-song-cover", "Spotify");
    const info = el("div", "azur-song-info");
    const label = el("span", "azur-song-label", LABELS[kind] || "Album");
    const title = el("span", "azur-song-title", "Loading...");
    info.append(label, title);

    const actions = el("div", "azur-song-actions");
    const play = el("button", "azur-song-play", "Play");
    play.type = "button";
    const open = el("a", "azur-song-open", "Open");
    open.href = pub;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    actions.append(play, open);

    card.append(cover, info, actions);

    // Keep editor clicks on the card from moving the cursor in Live Preview.
    card.addEventListener("mousedown", (e) => e.stopPropagation());

    // Player state: saved holds the card's own children while a player is shown.
    let saved = null;

    function closePlayer(refocus) {
      if (!saved) return;
      const nodes = saved;
      saved = null;
      card.classList.remove("is-playing");
      card.replaceChildren(...nodes);
      if (refocus) play.focus();
    }
    card._azurClose = closePlayer;

    play.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (saved) return;

      // Play starts the radio with this song, so it looks and behaves like the
      // radio everywhere. The small inline player below is only a fallback.
      if (typeof plugin.radioPlaySong === "function") {
        const activeNote = plugin.app.workspace.getActiveFile();
        plugin.radioPlaySong({ kind, id }, activeNote ? activeNote.path : "");
        return;
      }

      // Only one player at a time.
      document.querySelectorAll(".azur-song.is-playing").forEach((other) => {
        if (other !== card && typeof other._azurClose === "function") other._azurClose(false);
      });

      saved = Array.from(card.childNodes);

      const frame = azurSpotifyView(src, height);
      frame.setAttribute("title", "Spotify player");
      frame.setAttribute("title", "Spotify player");

      const closeBtn = el("button", "azur-song-close", "Close");
      closeBtn.type = "button";
      closeBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closePlayer(true);
      });

      card.classList.add("is-playing");
      card.replaceChildren(closeBtn, frame);
    });

    fetchMeta(pub).then((meta) => {
      if (!meta) {
        title.textContent = "Open in Spotify";
        return;
      }
      title.textContent = meta.title;
      if (meta.thumb) {
        const img = el("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.onerror = () => {
          img.remove();
          cover.classList.remove("has-img");
          cover.textContent = "Spotify";
        };
        cover.textContent = "";
        cover.append(img);
        cover.classList.add("has-img");
        // Obsidian blocks remote images, so the picture is fetched by the app and
        // shown as a data URL.
        thumbData(meta.thumb).then((data) => {
          if (data) img.src = data; else img.onerror();
        });
      }
    });

    return card;
  }

  function convert(iframe) {
    const src = iframe.getAttribute("src") || "";
    const m = SRC_RE.exec(src);
    if (!m) return;
    iframe.replaceWith(buildCard(m[1], m[2], src));
  }

  function sweep() {
    if (unloaded) return;
    const frames = document.querySelectorAll(SELECTOR);
    for (const f of frames) {
      if (f.closest(".azur-song")) continue; // our own player
      try { convert(f); } catch (e) { /* leave this one alone */ }
    }
  }

  // Cheap callback: only schedules one sweep per frame.
  function onMutations(records) {
    if (sweepFrame) return;
    let hit = false;
    for (const rec of records) {
      const nodes = rec.addedNodes;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.nodeType !== 1) continue;
        if (n.tagName === "IFRAME" || (n.querySelector && n.querySelector(SELECTOR))) {
          hit = true;
          break;
        }
      }
      if (hit) break;
    }
    if (!hit) return;
    sweepFrame = requestAnimationFrame(() => {
      sweepFrame = 0;
      sweep();
    });
  }

  observer = new MutationObserver(onMutations);
  observer.observe(document.body, { childList: true, subtree: true });

  plugin.app.workspace.onLayoutReady(() => sweep());

  plugin.register(() => {
    unloaded = true;
    observer.disconnect();
    if (sweepFrame) {
      cancelAnimationFrame(sweepFrame);
      sweepFrame = 0;
    }
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    flushSave();
  });
}

// Default schema for worldbuilding notes.
// A field is { key, label, kind, options? }. Kinds: text, select, list, link, links, date, number.
// For select fields the first option is blank ("") and means unset.
const AZUR_EVENT_COMMON = [
  { key: "era", label: "Era", kind: "list" },
  { key: "start", label: "Start", kind: "date", hint: "In-world date, YYYY-MM-DD. Use this for a single date." },
  { key: "end", label: "End", kind: "date", hint: "Optional last day of an in-world date range, YYYY-MM-DD." },
  { key: "associated_locations", label: "Associated locations", kind: "links" },
];
const AZUR_EVENT_FIELDS = [
  { key: "participants", label: "Participants", kind: "links" },
  { key: "factions_involved", label: "Factions involved", kind: "links" },
  { key: "caused_by", label: "Caused by", kind: "links" },
  { key: "led_to", label: "Led to", kind: "links" },
];

const AZUR_DEFAULT_SCHEMA = {
  types: {
    Encyclopedia: {
      // Common fields are written after the category fields in the note.
      common: AZUR_EVENT_COMMON,
      categories: {
        Character: { fields: [
          { key: "species", label: "Species", kind: "link" },
          { key: "role", label: "Role", kind: "list" },
          { key: "status", label: "Status", kind: "select", options: ["", "Alive", "Dead", "Missing", "Unknown"] },
          { key: "threat_level", label: "Threat level", kind: "select", options: ["", "Low", "Medium", "High", "Extreme"] },
          { key: "family", label: "Family", kind: "links", hint: "Related by blood. Shown purple on the relations wheel.", section: "Relations" },
          { key: "parents", label: "Parents", kind: "links", hint: "Used by the family tree. Shown purple. Use the menu beside a name for adopted, step or foster." },
          { key: "children", label: "Children", kind: "links", hint: "Used by the family tree. Shown purple. Use the menu beside a name for adopted, step or foster." },
          { key: "spouses", label: "Spouses", kind: "links", hint: "Married, in the order they married. Write the dates beside each name, for example: m. 0192, d. 0210. Used by the family tree. Shown purple." },
          { key: "partners", label: "Partners", kind: "links", hint: "Unmarried partners, in order. Used by the family tree. Shown purple." },
          { key: "lovers", label: "Lovers", kind: "links", hint: "Lovers who are neither married nor partnered, for example a secret affair. Used by the family tree. Shown pink." },
          { key: "allies", label: "Allies", kind: "links", hint: "Allies. Shown green." },
          { key: "friends", label: "Friends", kind: "links", hint: "Friends. Shown green." },
          { key: "respect", label: "Respect", kind: "links", hint: "Admired or followed. Shown gold." },
          { key: "mentors", label: "Mentors", kind: "links", hint: "Teachers of this entry. Shown gold." },
          { key: "subordinates", label: "Subordinates", kind: "links", hint: "Those this entry commands. Shown gold." },
          { key: "members", label: "Member of", kind: "links", hint: "Groups this entry belongs to. Shown gold." },
          { key: "rivals", label: "Rivals", kind: "links", hint: "Opponents. Shown red." },
          { key: "enemies", label: "Enemies", kind: "links", hint: "Open enemies. Shown red." },
          { key: "deep_hatred", label: "Deep hatred", kind: "links", hint: "Bitter, personal hatred. Shown black." },
          { key: "afraid_of", label: "Afraid of", kind: "links", hint: "Feared. Shown orange." },
          { key: "romantic", label: "Romantic", kind: "links", hint: "Loved ones and lovers. Shown pink." },
          { key: "complicated", label: "Complicated", kind: "links", hint: "A bond that is none of the above. Shown blue." },
        ] },
        Faction: { fields: [
          { key: "faction_type", label: "Faction type", kind: "select", options: ["", "Guild", "Order", "Cult", "Company", "Government", "Family", "Other"] },
          { key: "status", label: "Status", kind: "select", options: ["", "Active", "Disbanded", "Hidden", "Unknown"] },
          { key: "threat_level", label: "Threat level", kind: "select", options: ["", "Low", "Medium", "High", "Extreme"] },
          { key: "allies", label: "Allies", kind: "links", hint: "Allied factions. Shown green.", section: "Relations" },
          { key: "friends", label: "Friends", kind: "links", hint: "Friendly factions. Shown green." },
          { key: "respect", label: "Respect", kind: "links", hint: "Factions it admires or follows. Shown gold." },
          { key: "parent_factions", label: "Parent factions", kind: "links", hint: "Larger bodies it belongs to. Shown gold." },
          { key: "rivals", label: "Rivals", kind: "links", hint: "Opposing factions. Shown red." },
          { key: "enemies", label: "Enemies", kind: "links", hint: "Open enemies. Shown red." },
          { key: "deep_hatred", label: "Deep hatred", kind: "links", hint: "Bitter hatred. Shown black." },
          { key: "afraid_of", label: "Afraid of", kind: "links", hint: "Feared. Shown orange." },
          { key: "creators", label: "Creators", kind: "links", hint: "Who made it. Shown blue." },
          { key: "complicated", label: "Complicated", kind: "links", hint: "A bond that is none of the above. Shown blue." },
        ] },
        Species: { fields: [
          { key: "status", label: "Status", kind: "select", options: ["", "Extant", "Extinct", "Rare", "Unknown"] },
          { key: "related_to", label: "Related to", kind: "links" },
        ] },
        Item: { fields: [
          { key: "owners", label: "Owners", kind: "links" },
          { key: "derived_from", label: "Derived from", kind: "links" },
          { key: "used_by", label: "Used by", kind: "links" },
        ] },
        Event: { fields: AZUR_EVENT_FIELDS },
        Concept: { fields: [
          { key: "related_to", label: "Related to", kind: "links" },
        ] },
        // The dictionary of an invented language: a Language, and its Words (see azurDictionary). Added last, so
        // the order of the older categories is unchanged. Both live in the Encyclopedia folder.
        Language: { fields: [
          { key: "family", label: "Language family", kind: "text", hint: "The family it belongs to, as text. Not a link." },
          { key: "script", label: "Script", kind: "text", hint: "Describes the writing system." },
          { key: "alphabet", label: "Alphabet", kind: "text", hint: "The letters in sort order, separated by spaces, for example: a b c č d. A digraph such as ch counts as one letter when you list it. The dictionary is sorted by it." },
          { key: "speakers", label: "Speakers", kind: "links", hint: "Peoples, factions or species that speak it." },
          { key: "hover_definitions", label: "Definitions on hover", kind: "select", options: ["", "Yes", "No"], hint: "Whether its words show their meaning when you hover them in Reading view. Left empty it counts as Yes." },
        ] },
        Word: { fields: [
          { key: "language", label: "Language", kind: "link", hint: "The Language entry this word belongs to." },
          { key: "meaning", label: "Meaning", kind: "text" },
          { key: "pronunciation", label: "Pronunciation", kind: "text", hint: "IPA or a respelling, written without the slashes." },
          { key: "part_of_speech", label: "Part of speech", kind: "select", options: ["", "noun", "verb", "adjective", "adverb", "pronoun", "particle", "other"] },
          { key: "forms", label: "Forms", kind: "list", hint: "Inflected or alternative spellings that count as this word too, separated by commas." },
          { key: "etymology", label: "Etymology", kind: "text" },
          { key: "related_words", label: "Related words", kind: "links" },
        ] },
      },
    },
    History: {
      common: AZUR_EVENT_COMMON,
      categories: {
        "Historical Event": { fields: AZUR_EVENT_FIELDS },
      },
    },
    Location: {
      // Location has no common fields; the automatic keys are added by the code.
      common: [],
      categories: {
        Kingdom: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        Region: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        City: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        Landmark: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
      },
    },
  },
};

const AZUR_TEMPLATE_KINDS = {
  text: "Text",
  number: "Number",
  date: "In-world date",
  select: "Select",
  list: "Text list",
  link: "Note link",
  links: "Note links",
};
const AZUR_TEMPLATE_RESERVED_KEYS = new Set([
  "type", "category", "cover_image", "cover_focus", "complete", "created", "updated",
]);

function azurTemplateName(value) {
  return typeof value === "string" && value === value.trim() && value !== "" &&
    !/[\x00-\x1f\x7f]/.test(value) && !Object.prototype.hasOwnProperty.call(Object.prototype, value);
}

function azurTemplateFolder(value) {
  return typeof value === "string" && value === value.trim() && (value === "" || value === "/" ||
    value.split("/").every((part) => part.trim() === part && part !== "" &&
      !part.endsWith(".") && !/[\\:*?"<>|\x00-\x1f\x7f]/.test(part)));
}

// Legacy overrides still supply their own fields; built-in fields remain available
// when older saved schemas predate them. A matching key uses the saved definition.
function azurBaseEntrySchema(settings) {
  const types = Object.create(null);
  const legacy = settings && settings.schema && settings.schema.types;
  const mergeFields = (builtIn, saved) => {
    const fields = new Map();
    for (const field of [...(builtIn || []), ...(Array.isArray(saved) ? saved : [])]) {
      if (field && typeof field.key === "string" && field.key) fields.set(field.key, field);
    }
    return [...fields.values()];
  };
  for (const type of new Set([...Object.keys(AZUR_DEFAULT_SCHEMA.types), ...Object.keys(legacy || {})])) {
    const base = Object.prototype.hasOwnProperty.call(AZUR_DEFAULT_SCHEMA.types, type) ? AZUR_DEFAULT_SCHEMA.types[type] : {};
    const saved = legacy && Object.prototype.hasOwnProperty.call(legacy, type) ? legacy[type] || {} : {};
    const categories = Object.create(null);
    for (const category of new Set([...Object.keys(base.categories || {}), ...Object.keys(saved.categories || {})])) {
      const baseCategory = Object.prototype.hasOwnProperty.call(base.categories || {}, category) ? base.categories[category] : {};
      const savedCategory = Object.prototype.hasOwnProperty.call(saved.categories || {}, category) ? saved.categories[category] || {} : {};
      categories[category] = { ...baseCategory, ...savedCategory, fields: mergeFields(baseCategory.fields, savedCategory.fields) };
    }
    types[type] = { common: mergeFields(base.common, saved.common), categories };
  }
  return { types };
}

function azurTemplateProblem(template, base, otherTemplates) {
  const { type, category, folder, fields } = template;
  if (!azurTemplateName(type) || !azurTemplateName(category)) return "Enter a name for both the entry type and the category.";
  if (!azurTemplateFolder(folder) || (!folder && !azurTemplateFolder(type))) {
    return "Enter a vault-relative target folder, such as 04 - Encyclopedia/Orders.";
  }
  const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
  const existingType = [...Object.keys(base.types), ...otherTemplates.map((entry) => entry.type)]
    .find((name) => sameName(type, name));
  if (existingType && existingType !== type) return `Use the existing spelling “${existingType}” for this entry type.`;
  const builtIn = base.types[type];
  if ((builtIn && Object.keys(builtIn.categories).some((name) => sameName(name, category))) ||
      otherTemplates.some((entry) => entry.type === type && sameName(entry.category, category))) {
    return "That type already has a category with this name.";
  }
  const keys = new Set([...(builtIn?.common || []).map((field) => field.key), ...AZUR_TEMPLATE_RESERVED_KEYS]);
  for (const field of fields) {
    if (!azurTemplateName(field.key) || !/^[A-Za-z_][\w-]*$/.test(field.key) || !azurTemplateName(field.label)) {
      return "Every field needs a label and a property key made of letters, digits, underscores or hyphens, starting with a letter or underscore.";
    }
    if (keys.has(field.key)) return `Property key “${field.key}” is already in use or reserved.`;
    keys.add(field.key);
    if (!Object.prototype.hasOwnProperty.call(AZUR_TEMPLATE_KINDS, field.kind)) return "Choose a field kind for each property.";
    if (field.kind === "select") {
      const options = field.options.filter((option) => option !== "");
      if (!options.length || new Set(options).size !== options.length) {
        return `Enter at least one option for “${field.label}”, without repeating any options.`;
      }
    }
  }
  return "";
}

function azurConfiguredTemplates(settings, base = azurBaseEntrySchema(settings)) {
  if (!Array.isArray(settings?.entryTemplates)) return [];
  const templates = [];
  for (const saved of settings.entryTemplates) {
    if (!saved || typeof saved !== "object" || (saved.fields != null && !Array.isArray(saved.fields))) continue;
    if (saved.fields && saved.fields.some((field) => !field || typeof field !== "object")) continue;
    const fields = (saved.fields || []).map(({ key, label, kind, options }) => ({
      key, label, kind,
      ...(kind === "select" ? { options: ["", ...(Array.isArray(options)
        ? options.filter((option) => typeof option === "string" && option.trim()).map((option) => option.trim()) : [])] } : {}),
    }));
    const template = {
      type: saved.type,
      category: saved.category,
      folder: saved.folder ?? "",
      fields,
      body: typeof saved.body === "string" ? saved.body : "",
    };
    if (!azurTemplateProblem(template, base, templates)) templates.push(template);
  }
  return templates;
}

function azurEntrySchema(settings) {
  const schema = azurBaseEntrySchema(settings);
  for (const template of azurConfiguredTemplates(settings, schema)) {
    const type = schema.types[template.type] ??= { common: [], categories: Object.create(null) };
    type.categories[template.category] = { fields: template.fields, template };
  }
  return schema;
}

// ---- Helpers for the guided editor: songs, summary, frontmatter edits ----
// Pure text functions: each takes the note text and returns the new text.

const SONG_HEADING_RE = /^##\s+(?:theme\s+songs?|songs?)\s*$/i;
const SONG_IFRAME_RE = /<iframe[^>]*open\.spotify\.com\/embed/i;
const RECORD_START_RE = /^>\s*\[!azur-auto\]/;

/** Spotify link, embed link or URI -> {kind, id}, or null. */
function songParse(input) {
  const s = String(input || "").trim();
  let m = s.match(/open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/);
  if (!m) m = s.match(/^spotify:(track|album|playlist|episode|show|artist):([A-Za-z0-9]+)$/);
  return m ? { kind: m[1], id: m[2] } : null;
}

function songPublicUrl(song) {
  return `https://open.spotify.com/${song.kind}/${song.id}`;
}

function songIframe(song) {
  const height = song.kind === "track" || song.kind === "episode" ? 152 : 352;
  return `<iframe src="https://open.spotify.com/embed/${song.kind}/${song.id}" width="100%" height="${height}" frameborder="0" allow="encrypted-media" loading="lazy"></iframe>`;
}

/** Split a note into its front part (frontmatter), body lines and line ending. */
function splitNote(text) {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  const head = m ? m[0] : "";
  return {
    head,
    lines: text.slice(head.length).split(/\r?\n/),
    eol: text.includes("\r\n") ? "\r\n" : "\n",
  };
}

/** Where the Theme song section sits: heading line and the line after its last one. */
function songSection(lines) {
  const start = lines.findIndex((l) => SONG_HEADING_RE.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,6}\s/.test(lines[end]) && !RECORD_START_RE.test(lines[end])) end++;
  return { start, end };
}

/** The Spotify links in the Theme song section, as public URLs. */
function readSongs(text) {
  const { lines } = splitNote(text);
  const sec = songSection(lines);
  if (!sec) return [];
  const urls = [];
  for (const l of lines.slice(sec.start + 1, sec.end)) {
    if (!SONG_IFRAME_RE.test(l)) continue;
    const song = songParse(l);
    if (song) urls.push(songPublicUrl(song));
  }
  return urls;
}

/** Replace the Spotify players in the Theme song section with the given links. */
function applySongs(text, urls) {
  const { head, lines, eol } = splitNote(text);
  const iframes = [];
  const seen = new Set();
  for (const u of urls) {
    const song = songParse(u);
    if (!song || seen.has(song.kind + song.id)) continue;
    seen.add(song.kind + song.id);
    iframes.push(songIframe(song));
  }
  const sec = songSection(lines);
  if (sec) {
    const kept = lines.slice(sec.start + 1, sec.end).filter((l) => !SONG_IFRAME_RE.test(l));
    while (kept.length && kept[0].trim() === "") kept.shift();
    while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
    if (!iframes.length && !kept.length) {
      lines.splice(sec.start, sec.end - sec.start);
      // do not leave two blank lines where the section was
      if (lines[sec.start - 1] !== undefined && lines[sec.start - 1].trim() === "" &&
          lines[sec.start] !== undefined && lines[sec.start].trim() === "") lines.splice(sec.start, 1);
    } else {
      const inner = ["", ...(kept.length ? [...kept, ""] : []), ...iframes, ""];
      lines.splice(sec.start + 1, sec.end - sec.start - 1, ...inner);
    }
  } else if (iframes.length) {
    const rec = lines.findIndex((l) => RECORD_START_RE.test(l));
    const block = ["## Theme song", "", ...iframes, ""];
    if (rec >= 0) {
      if (rec > 0 && lines[rec - 1].trim() !== "") block.unshift("");
      lines.splice(rec, 0, ...block);
    } else {
      while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
      lines.push("", ...block);
    }
  }
  return head + lines.join(eol);
}

/** The summary callout: where it is and its text without the "> " marks. */
function summaryBlock(lines) {
  const start = lines.findIndex((l) => /^>\s*\[!summary\]/i.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && /^>/.test(lines[end])) end++;
  const body = lines.slice(start + 1, end).map((l) => l.replace(/^>\s?/, ""));
  return { start, end, text: body.join("\n").trim() };
}

function readSummary(text) {
  const b = summaryBlock(splitNote(text).lines);
  return b ? b.text : "";
}

/** Set, replace or remove the summary callout (the Argumentum). */
function applySummary(text, summary) {
  const { head, lines, eol } = splitNote(text);
  const arg = String(summary || "").trim();
  const block = summaryBlock(lines);
  const quoted = arg ? arg.split(/\r?\n/).map((l) => ("> " + l).trimEnd()) : [];
  if (block) {
    if (arg) {
      lines.splice(block.start + 1, block.end - block.start - 1, ...quoted);
    } else {
      lines.splice(block.start, block.end - block.start);
      if (lines[block.start] !== undefined && lines[block.start].trim() === "" &&
          (block.start === 0 || lines[block.start - 1].trim() === "")) lines.splice(block.start, 1);
    }
  } else if (arg) {
    let at = lines.findIndex((l) => l.trim() !== "");
    if (at >= 0 && /^#\s+\S/.test(lines[at])) {
      at++;
      if (lines[at] !== undefined && /^!\[\[[^\]]+\]\]\s*$/.test(lines[at])) at++;
    } else {
      at = 0;
    }
    const ins = ["", "> [!summary]", ...quoted];
    if (lines[at] !== undefined && lines[at].trim() !== "") ins.push("");
    lines.splice(at, 0, ...ins);
  }
  return head + lines.join(eol);
}

/** Remove the picture line directly under the title, when there is one. */
function removeCover(text) {
  const { head, lines, eol } = splitNote(text);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || !/^#\s+\S/.test(lines[first])) return text;
  const next = lines.findIndex((l, i) => i > first && l.trim() !== "");
  if (next < 0) return text;
  const m = lines[next].match(/^!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]\s*$/);
  if (!m || !COVER_IMAGE_RE.test(m[1].trim())) return text;
  lines.splice(next, 1);
  return head + lines.join(eol);
}

// ---------- Family tie details ----------
// parents, children, spouses, partners and lovers hold plain [[links]], so Obsidian's Properties panel can open
// them. What is said about a tie (marriage dates, adopted, step, foster) is kept in one list, tie_details, with a
// line for each person: "[[Dov Fenn]]: m. 0875, d. 0890". The link inside the line makes Obsidian follow a
// rename. The Edit entry form manages the list; older notes that wrote the words after the link still work.
const AZUR_TIE_KEYS = ["parents", "children", "spouses", "partners", "lovers"];
const AZUR_TIE_DETAILS = "tie_details";
// "[[Dov Fenn]] m. 0875" or "[[Dov Fenn]]: m. 0875" -> { link: "[[Dov Fenn]]", text: "m. 0875" }
function azurTieSplit(raw) {
  const s = String(raw === null || raw === undefined ? "" : raw).trim(), m = /^!?\[\[[^\]]*\]\]/.exec(s);
  if (!m) return { link: s, text: "" };
  return { link: m[0], text: s.slice(m[0].length).replace(/^\s*:\s*/, "").trim() };
}
// the note a link points at, as a lower case key: "[[People/Dov Fenn#x|Dov]]" -> "people/dov fenn"
function azurTieNorm(link) {
  return azurTieSplit(link).link.replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim().replace(/\.md$/i, "").toLowerCase();
}
const azurTieList = (v) => (v === null || v === undefined || v === "" ? [] : Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter((x) => x && x !== "[]");
// frontmatter -> Map(note key -> text) from its tie_details; each person is found by full path and by name
function azurTieDetails(fm) {
  const map = new Map();
  for (const raw of azurTieList(fm && fm[AZUR_TIE_DETAILS])) {
    const sp = azurTieSplit(raw), n = azurTieNorm(sp.link);
    if (!n || !sp.text) continue;
    map.set(n, sp.text);
    const base = n.split("/").pop();
    if (!map.has(base)) map.set(base, sp.text);
  }
  return map;
}
const azurTieFor = (map, link) => { const n = azurTieNorm(link); return n ? map.get(n) || map.get(n.split("/").pop()) || "" : ""; };
// groups: lists of links in order; details: Map(note key -> text). The "[[Link]]: text" lines to store, one per person.
function azurTieStrings(groups, details) {
  const out = [], seen = new Set();
  for (const g of groups) for (const raw of g) {
    const sp = azurTieSplit(raw), n = azurTieNorm(sp.link);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    const text = String(details.get(n) || "").trim();
    if (text) out.push(sp.link + ": " + text);
  }
  return out;
}
// "adopted", "step" or "foster" when the words say the tie is not by birth, else null
function azurTieBond(text) {
  const s = String(text === null || text === undefined ? "" : text).toLowerCase();
  if (/\badopt/.test(s)) return "adopted";
  if (/\bstep/.test(s)) return "step";
  if (/\bfoster/.test(s)) return "foster";
  return null;
}
const azurTieYaml = (strings) => (strings.length ? [AZUR_TIE_DETAILS + ":", ...strings.map((s) => "  - " + JSON.stringify(s))] : null);
// A note's text with its family links made plain and the words written after them moved into tie_details, or
// null when no link has words after it. Nothing else in the note changes.
function azurTieTidyText(text) {
  const fm = readFrontmatter(text);
  if (!fm) return null;
  const legacy = AZUR_TIE_KEYS.filter((k) => azurTieList(fm[k]).some((x) => azurTieSplit(x).text));
  if (!legacy.length) return null;
  const said = azurTieDetails(fm), details = new Map(), groups = AZUR_TIE_KEYS.map((key) => {
    const links = [];
    for (const raw of azurTieList(fm[key])) {
      const sp = azurTieSplit(raw), n = azurTieNorm(sp.link);
      if (!n) continue;
      links.push(sp.link);
      const t = sp.text || azurTieFor(said, sp.link);
      if (t) details.set(n, t);
    }
    return links;
  });
  const edits = Object.create(null);
  for (const key of legacy) {
    const links = groups[AZUR_TIE_KEYS.indexOf(key)];
    edits[key] = links.length ? [key + ":", ...links.map((v) => "  - " + JSON.stringify(v))] : [key + ": []"];
  }
  const lines = azurTieYaml(azurTieStrings(groups, details));
  if (lines) edits[AZUR_TIE_DETAILS] = lines;
  return applyFrontmatter(text, edits);
}

/**
 * Change top level keys in the frontmatter and leave everything else as it was.
 * edits maps a key to its new lines (an array), or to null to remove the key.
 * Keys that are not in the note yet are added at the end.
 */
function applyFrontmatter(text, edits) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const blocks = [];
  let cur = null;
  for (const line of m[1].split(/\r?\n/)) {
    const match = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#:-][^:]*):(?=\s|$)/.exec(line);
    if (match) {
      const literal = match[0].slice(0, -1).trim();
      const key = /^["']/.test(literal) ? Object.keys(parseYaml(`${literal}: null`) || {})[0] : literal;
      cur = { key, lines: [line] };
      blocks.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    } else {
      blocks.push({ key: null, lines: [line] });
    }
  }
  const done = new Set();
  const kept = [];
  for (const b of blocks) {
    if (b.key !== null && Object.prototype.hasOwnProperty.call(edits, b.key)) {
      done.add(b.key);
      let end = b.lines.length;
      while (end > 1 && (/^\s*$/.test(b.lines[end - 1]) || /^#/.test(b.lines[end - 1]))) end--;
      const lines = [...(edits[b.key] || []), ...b.lines.slice(end)];
      if (lines.length) kept.push({ key: edits[b.key] ? b.key : null, lines });
    } else {
      kept.push(b);
    }
  }
  // A key the note does not have yet goes before the bookkeeping keys
  // (cover_image, complete, created, updated), not after them.
  const tail = ["cover_image", "complete", "created", "updated"];
  for (const [key, lines] of Object.entries(edits)) {
    if (done.has(key) || !lines) continue;
    const at = kept.findIndex((b) => b.key !== null && tail.includes(b.key));
    if (at < 0 || tail.includes(key)) kept.push({ key, lines });
    else kept.splice(at, 0, { key, lines });
  }
  const out = [];
  for (const b of kept) out.push(...b.lines);
  return "---" + eol + out.join(eol) + eol + "---" + m[2] + text.slice(m[0].length);
}

// Registers the guided entry and template commands and the new-entry ribbon icon.
function azurNewEntry(plugin) {
  // Load the Obsidian API inside the function, not at file top.
  const obsidian = require("obsidian");

  // Remove characters that are illegal in file names and in [[links]].
  const cleanName = (s) => String(s || "").replace(/[\\\/:*?"<>|#^[\]]/g, "").trim();

  // Split a comma separated string into trimmed, non-empty parts.
  const parseList = (raw) =>
    String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
  const isLink = (field) => field.kind === "link" || field.kind === "links";
  const linkValues = (value) => Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
  const valueChanged = (field, before, after) => {
    if (!isLink(field)) return String(before ?? "").trim() !== String(after ?? "").trim();
    if (before === after) return false;
    const a = linkValues(before), b = linkValues(after);
    return a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]));
  };

  const linkParts = (raw) => {
    const text = String(raw ?? "").trim();
    const wiki = /^!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(text);
    if (wiki) return { path: wiki[1].split("#")[0].trim(), alias: wiki[2] };
    const markdown = /^!?\[([^\]]+)\]\((?:<([^>]+)>|(.+))\)$/.exec(text);
    if (markdown) {
      let path = (markdown[2] || markdown[3]).split("#")[0];
      try { path = decodeURIComponent(path); } catch (e) { /* keep the original path */ }
      return { path, alias: markdown[1] };
    }
    return { path: text.split("#")[0].trim() };
  };
  const linkFile = (raw, sourcePath) => {
    const { path } = linkParts(raw);
    return path && !/^(?:[a-z]+:|\/\/)/i.test(path)
      ? plugin.app.metadataCache.getFirstLinkpathDest(path, sourcePath) : null;
  };
  const noteLink = (file, sourcePath) => {
    const target = file.path.replace(/\.md$/i, "");
    const canonical = `[[${target}]]`;
    const resolvesToFile = (link) => linkFile(link, sourcePath)?.path === file.path;
    const isRootDuplicate = !target.includes("/") && plugin.app.vault.getMarkdownFiles().some(
      (other) => other.path !== file.path && other.basename.toLowerCase() === file.basename.toLowerCase(),
    );
    if (!isRootDuplicate && resolvesToFile(canonical)) return canonical;
    const from = sourcePath.split("/").slice(0, -1);
    const to = target.split("/");
    let shared = 0;
    while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
    const relative = "../".repeat(from.length - shared) + to.slice(shared).join("/");
    const generated = plugin.app.fileManager.generateMarkdownLink(file, sourcePath);
    const candidates = [`[[/${target}]]`, `[[${from.length === shared ? "./" : ""}${relative}]]`,
      /^\[\[/.test(generated) ? generated : null, `[[${file.path}]]`, canonical];
    return candidates.find((candidate) => candidate && resolvesToFile(candidate)) || null;
  };

  const textLabel = (component, label) => {
    (component.inputEl || component.selectEl).setAttribute("aria-label", label);
    return component;
  };

  // Quote a plain YAML value only when YAML would misread it.
  const yamlScalar = (value, asString = false) => {
    const s = String(value);
    const risky =
      (asString && /^[-+]?(?:\d|\.\d)/.test(s)) ||
      /[\x00-\x1f\x7f]/.test(s) ||
      /[:#"'\\]/.test(s) ||
      s !== s.trim() ||
      /^[\[\]{}&*!|>%@`,?-]/.test(s) ||
      /^(true|false|null|yes|no|on|off|~)$/i.test(s);
    return risky ? JSON.stringify(s) : s;
  };

  // Build the YAML lines for one field, following the rule for its kind.
  const fieldLines = (field, raw) => {
    const key = /^[A-Za-z_][\w-]*$/.test(field.key) ? field.key : JSON.stringify(field.key);
    if (field.kind === "list") {
      const items = parseList(raw);
      return items.length
        ? [`${key}:`, ...items.map((i) => `  - ${yamlScalar(i, true)}`)]
        : [`${key}: []`];
    }
    if (field.kind === "links") {
      const items = linkValues(raw);
      return items.length
        ? [`${key}:`, ...items.map((value) => "  - " + JSON.stringify(value))]
        : [`${key}: []`];
    }
    if (field.kind === "link") {
      const [value] = linkValues(raw);
      return [value != null ? `${key}: ${JSON.stringify(value)}` : `${key}:`];
    }
    // Quoted dates keep the in-world calendar independent of YAML date coercion.
    const v = String(raw ?? "").trim();
    const value = field.kind === "date" ? JSON.stringify(v) : yamlScalar(v, field.kind !== "number");
    return [v ? `${key}: ${value}` : `${key}:`];
  };

  // Local time formatted as YYYY-MM-DDTHH:mm.
  const timestamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
      `T${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  // Assemble the note text: frontmatter, heading and optional summary callout.
  const buildNote = (entry) => {
    const { name, type, category, own, common, values, argument, cover, songs, complete, body } = entry;
    const lines = ["---", `type: ${yamlScalar(type, true)}`, `category: ${yamlScalar(category, true)}`];
    // Category fields come first, then the common fields.
    for (const f of [...own, ...common]) lines.push(...fieldLines(f, values[f.key]));
    if (entry.tie && entry.tie.length) lines.push(...azurTieYaml(entry.tie));
    // who wrote it and who may see it (only when a name is set on this device)
    if (entry.author) lines.push(`author: ${yamlScalar(entry.author, true)}`);
    if (Array.isArray(entry.visibleTo)) lines.push(...azurVisibleLines(entry.visibleTo));
    const now = timestamp();
    lines.push(cover ? `cover_image: ${yamlScalar(cover)}` : 'cover_image: ""', ...(cover && entry.focus ? [`cover_focus: ${JSON.stringify(entry.focus)}`] : []), `complete: ${complete ? "true" : "false"}`, `created: ${now}`, `updated: ${now}`, "---");
    lines.push("", `# ${name}`);
    if (cover) lines.push(`![[${cover}|${COVER_WIDTH}]]`);
    const arg = String(argument || "").trim();
    if (arg) {
      lines.push("", "> [!summary]", ...arg.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
    }
    const iframes = [];
    for (const u of String(songs || "").split(/\r?\n/)) {
      const song = songParse(u);
      if (song) iframes.push(songIframe(song));
    }
    if (iframes.length) lines.push("", "## Theme song", "", ...iframes);
    if (body.trim()) return lines.join("\n") + "\n\n" + body + (body.endsWith("\n") ? "" : "\n");
    return lines.join("\n") + "\n";
  };

  // Lists the pictures in the vault, searchable by name.
  class AzurImagePicker extends obsidian.FuzzySuggestModal {
    constructor(app, onChoose) {
      super(app);
      this.onChoose = onChoose;
      this.setPlaceholder("Search pictures");
    }
    getItems() {
      return this.app.vault.getFiles().filter((f) => COVER_IMAGE_RE.test(f.name));
    }
    getItemText(file) { return file.path; }
    onChooseItem(file) { this.onChoose(file); }
  }

  class AzurNotePicker extends obsidian.FuzzySuggestModal {
    constructor(app, sourcePath, selected, onChoose) {
      super(app);
      this.sourcePath = sourcePath;
      this.onChoose = onChoose;
      this.setPlaceholder("Search titles, aliases, or paths");
      this.setInstructions([{ command: "↑ ↓", purpose: "choose" }, { command: "↵", purpose: "select" }, { command: "esc", purpose: "cancel" }]);
      this.choices = app.vault.getMarkdownFiles().filter((file) => !selected.has(file.path) && azurPathVisible(file.path)).map((file) => {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        const aliases = [...linkValues(fm?.aliases), ...linkValues(fm?.alias)].filter((alias) => typeof alias === "string");
        const title = typeof fm?.title === "string" && fm.title.trim() ? fm.title.trim() : file.basename;
        return { file, title, aliases, search: [title, ...aliases, file.path].join(" ") };
      });
    }
    getItems() { return this.choices; }
    getItemText(choice) { return choice.search; }
    getSuggestions(query) {
      const text = query.trim();
      const matches = super.getSuggestions(text);
      const target = (/^\[\[([^\]|]+)\]\]$/.exec(text)?.[1] || text).trim();
      if (target && !/[\[\]|\\\x00-\x1f\x7f]/.test(target) && !/^(?:[a-z]+:|\/\/|#)/i.test(target) &&
          !linkFile(target, this.sourcePath)) {
        return [...matches.slice(0, Math.max(0, this.limit - 1)), {
          item: { target }, match: { score: 0, matches: [] },
        }];
      }
      return matches;
    }
    renderSuggestion({ item }, el) {
      if (!item.file) {
        el.createDiv({ text: `Add unresolved link: ${item.target}` });
        return;
      }
      el.createDiv({ text: item.title });
      el.createDiv({ cls: "azur-editor-note-detail", text: item.file.path });
      if (item.aliases.length) el.createDiv({ cls: "azur-editor-note-detail", text: `Aliases: ${item.aliases.join(" · ")}` });
    }
    onChooseItem(item) { this.onChoose(item); }
  }

  class EntryTemplatesModal extends obsidian.Modal {
    onOpen() { this.renderList(); }
    onClose() { this.contentEl.empty(); }

    heading(title) {
      this.contentEl.empty();
      this.contentEl.createEl("h2", { text: title });
    }

    renderList() {
      this.heading("Entry templates");
      this.contentEl.createEl("p", { cls: "setting-item-description", text: "Custom templates add categories to the guided entry form. Built-in and legacy schema categories are unchanged." });
      const templates = azurConfiguredTemplates(plugin.settings);
      if (!templates.length) this.contentEl.createEl("p", { text: "No custom templates yet." });
      for (const template of templates) {
        new obsidian.Setting(this.contentEl)
          .setName(`${template.type} / ${template.category}`)
          .setDesc(template.folder || "Uses the entry type’s default folder")
          .addButton((b) => b.setButtonText("Edit").setTooltip(`Edit ${template.category}`).onClick(() => this.renderEditor(template)))
          .addButton((b) => b.setButtonText("Delete").setTooltip(`Delete ${template.category}`).onClick(() => this.confirmDelete(template)));
      }
      new obsidian.Setting(this.contentEl).addButton((b) => b.setButtonText("New template").setCta()
        .onClick(() => this.renderEditor(null)));
    }

    confirmDelete(template) {
      this.heading("Delete entry template?");
      this.contentEl.createEl("p", { text: `“${template.type} / ${template.category}” will no longer be available for new entries. Existing notes will not be changed or deleted.` });
      const error = this.contentEl.createDiv({ cls: "azur-editor-template-error", attr: { role: "status" } });
      new obsidian.Setting(this.contentEl)
        .addButton((b) => { b.setButtonText("Cancel").onClick(() => this.renderList()); b.buttonEl.focus(); })
        .addButton((b) => b.setButtonText("Delete template").setWarning().onClick(() => this.persist(template, null, error)));
    }

    renderEditor(original) {
      this.heading(original ? "Edit entry template" : "New entry template");
      const { contentEl } = this;
      const base = azurBaseEntrySchema(plugin.settings);
      const knownTypes = new Set([
        ...Object.keys(base.types), ...azurConfiguredTemplates(plugin.settings, base).map((entry) => entry.type),
      ]);
      const draft = original ? { ...original } : { type: knownTypes.values().next().value, category: "", folder: "", body: "" };
      draft.fields = original ? original.fields.map((field) => ({
        ...field, choices: (field.options || []).filter(Boolean).join("\n"),
      })) : [];
      const newTypeChoice = "new";
      const typeSetting = new obsidian.Setting(contentEl).setName("Entry type");
      const newType = contentEl.createDiv();
      let customTypeInput;
      new obsidian.Setting(newType).setName("New type name").addText((input) => {
        customTypeInput = textLabel(input, "New type name");
        input.setPlaceholder("Type name").onChange((value) => { draft.type = value; });
      });
      newType.hidden = true;
      typeSetting.addDropdown((input) => {
        for (const type of knownTypes) input.addOption(`type:${type}`, type);
        textLabel(input, "Entry type").addOption(newTypeChoice, "New type…")
          .setValue(`type:${draft.type}`).onChange((value) => {
            newType.hidden = value !== newTypeChoice;
            draft.type = newType.hidden ? value.slice(5) : customTypeInput.getValue();
            if (!newType.hidden) customTypeInput.inputEl.focus();
          });
      });
      new obsidian.Setting(contentEl).setName("Category")
        .setDesc(original ? "Renaming or changing the type does not migrate existing notes." : "Required. Appears in the guided entry form.")
        .addText((input) => {
          textLabel(input, "Category").setValue(draft.category).onChange((value) => { draft.category = value; });
          input.inputEl.focus();
        });
      new obsidian.Setting(contentEl).setName("Target folder (optional)")
        .setDesc("Vault-relative path. Use / for the vault root, or leave blank for the entry type’s default folder.")
        .addText((input) => textLabel(input, "Target folder").setValue(draft.folder).onChange((value) => { draft.folder = value; }));
      const starter = new obsidian.Setting(contentEl).setName("Starter Markdown (optional)");
      starter.settingEl.addClass("azur-editor-starter");
      starter
        .setDesc("Included only in new notes. Editable before a note is created.")
        .addTextArea((input) => {
          textLabel(input, "Starter Markdown").setValue(draft.body).onChange((value) => { draft.body = value; });
          input.inputEl.rows = 5;
        });
      new obsidian.Setting(contentEl).setName("Fields").setHeading();
      const fieldsEl = contentEl.createDiv();
      let addFieldButton;
      const renderFields = () => {
        fieldsEl.empty();
        const inputs = [];
        for (const [index, field] of draft.fields.entries()) {
          const number = index + 1;
          const row = fieldsEl.createDiv({ cls: "azur-editor-template-field" });
          new obsidian.Setting(row).setName(`Field ${number}`).setHeading()
            .addButton((b) => b.setButtonText("Remove").setTooltip(`Remove field ${number}`).onClick(() => {
              draft.fields.splice(index, 1);
              const remaining = renderFields();
              (remaining[index] || remaining.at(-1) || addFieldButton).focus();
            }));
          new obsidian.Setting(row).setName("Property key").addText((input) => {
            textLabel(input, `Property key for field ${number}`).setPlaceholder("e.g. related_to")
              .setValue(field.key).onChange((value) => { field.key = value; });
            inputs.push(input.inputEl);
          });
          new obsidian.Setting(row).setName("Label").addText((input) =>
            textLabel(input, `Label for field ${number}`).setValue(field.label).onChange((value) => { field.label = value; }));
          const kind = new obsidian.Setting(row).setName("Kind");
          const options = row.createDiv();
          kind.addDropdown((input) =>
            textLabel(input, `Kind for field ${number}`).addOptions(AZUR_TEMPLATE_KINDS).setValue(field.kind).onChange((value) => {
              field.kind = value;
              options.hidden = value !== "select";
            }));
          new obsidian.Setting(options).setName("Options").setDesc("One option per line.")
            .addTextArea((input) => textLabel(input, `Options for field ${number}`).setValue(field.choices)
              .onChange((value) => { field.choices = value; }));
          options.hidden = field.kind !== "select";
        }
        return inputs;
      };
      new obsidian.Setting(contentEl).addButton((b) => {
        addFieldButton = b.buttonEl;
        b.setButtonText("Add field").onClick(() => {
          draft.fields.push({ key: "", label: "", kind: "text", choices: "" });
          renderFields().at(-1).focus();
        });
      });
      renderFields();
      const error = contentEl.createDiv({ cls: "azur-editor-template-error", attr: { role: "status" } });
      new obsidian.Setting(contentEl)
        .addButton((b) => b.setButtonText("Cancel").onClick(() => this.renderList()))
        .addButton((b) => b.setButtonText("Save template").setCta().onClick(() => {
          const template = {
            type: draft.type.trim(),
            category: draft.category.trim(),
            folder: draft.folder.trim(),
            body: draft.body,
            fields: draft.fields.map(({ key, label, kind, choices }) => ({
              key: key.trim(), label: label.trim(), kind,
              ...(kind === "select" ? { options: ["", ...choices.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)] } : {}),
            })),
          };
          this.persist(original, template, error);
        }));
    }

    async persist(original, template, error) {
      if (this.saving) return;
      const base = azurBaseEntrySchema(plugin.settings);
      const templates = azurConfiguredTemplates(plugin.settings, base);
      const index = original ? templates.findIndex(({ type, category }) => type === original.type && category === original.category) : -1;
      if (original && index < 0) { error.setText("This template no longer exists. Reopen the template list."); return; }
      if (template) {
        const problem = azurTemplateProblem(template, base, templates.filter((_, at) => index !== at));
        if (problem) { error.setText(problem); return; }
        if (template.folder && this.app.vault.getAbstractFileByPath(template.folder) instanceof obsidian.TFile) {
          error.setText("The target folder points to a file. Enter a folder path.");
          return;
        }
      }
      templates.splice(index < 0 ? templates.length : index, index < 0 ? 0 : 1, ...(template ? [template] : []));
      const old = plugin.settings.entryTemplates;
      this.saving = true;
      plugin.settings.entryTemplates = templates;
      error.setText("");
      try {
        await plugin.saveSettings();
      } catch (e) {
        plugin.settings.entryTemplates = old;
        error.setText(`Could not save templates: ${e.message}`);
        return;
      } finally {
        this.saving = false;
      }
      plugin.applyConfig();
      this.renderList();
      new obsidian.Notice(template ? "Entry template saved" : "Entry template deleted");
    }
  }

  // Modal that collects type, category, name, fields and the optional summary.
  class NewEntryModal extends obsidian.Modal {
    // `seed` ({ name, type, category, values }) starts a new entry on a given type, category and name, with some properties filled in.
    constructor(app, init, seed) {
      super(app);
      this.file = (init && init.file) || null;      // set when editing an existing note
      this.schema = init?.schema || azurEntrySchema(plugin.settings);
      this.typeNames = Object.keys(this.schema.types).filter((type) => this.categoriesFor(type).length || type === init?.type);
      this.type = this.typeNames[0];
      this.category = this.categoriesFor(this.type)[0];
      if (!init) {
        // start where the last new entry was made
        const lt = plugin.settings && plugin.settings.lastEntryType, lc = plugin.settings && plugin.settings.lastEntryCategory;
        if (lt && this.typeNames.includes(lt)) {
          this.type = lt;
          const cats = this.categoriesFor(lt);
          this.category = cats.includes(lc) ? lc : cats[0];
        }
      }
      this.name = "";
      this.argument = "";
      this.cover = "";
      this.focus = "";
      this.songs = "";
      this.complete = false;
      this.values = Object.create(null);
      // what is said about each family tie (marriage dates, adopted, step, foster), by the note the link points at
      this.details = new Map();
      this.legacyTieKeys = new Set();   // family fields whose links still carry words after them
      this.initialTie = [];             // the tie_details lines the note has now
      this.body = this.template()?.body || "";
      this.busy = false;
      if (init) {
        this.type = init.type;
        this.category = init.category;
        this.name = init.name || "";
        this.argument = init.argument || "";
        this.cover = init.cover || "";
        this.focus = init.focus || "";
        this.songs = init.songs || "";
        this.complete = !!init.complete;
        this.initial = { frontmatter: init.frontmatter || {}, argument: this.argument,
          cover: this.cover, focus: this.focus, songs: this.songs, complete: this.complete, category: this.category };
        this.loadTies(init.frontmatter || {});
      }
      if (seed && !init) {
        if (seed.type && this.typeNames.includes(seed.type)) {
          this.type = seed.type;
          const cats = this.categoriesFor(seed.type);
          this.category = cats.includes(seed.category) ? seed.category : cats[0];
        }
        this.name = cleanName(seed.name);
        // properties to start with, by key: { language: ["[[Kelvic]]"] }
        if (seed.values && typeof seed.values === "object") Object.assign(this.values, seed.values);
        this.body = this.template()?.body || "";
      }
    }

    categoriesFor(type) {
      return Object.keys(this.schema.types[type].categories).filter((category) =>
        this.file || type !== "Encyclopedia" || category !== "Event");
    }

    template() { return this.schema.types[this.type].categories[this.category]?.template; }

    folder() {
      const folders = plugin.settings?.entryFolders || {};
      const folder = this.template()?.folder || (Object.prototype.hasOwnProperty.call(folders, this.type) && folders[this.type]) ||
        (this.type === "History" ? LOREBOOK_HISTORY_FOLDER : this.type);
      return obsidian.normalizePath(folder);
    }

    targetPath(name) {
      const folder = this.folder();
      return folder === "/" || !folder ? `${name}.md` : `${folder}/${name}.md`;
    }

    initialValue(field) {
      return readValue(field, this.initial?.frontmatter[field.key]);
    }

    // Read what the note says about its family ties: its tie_details list, or words written after a link in an
    // older note. Those words are moved into tie_details the next time the entry is saved.
    loadTies(fm) {
      const said = azurTieDetails(fm);
      for (const key of AZUR_TIE_KEYS) for (const raw of linkValues(fm[key])) {
        const sp = azurTieSplit(raw), n = azurTieNorm(sp.link);
        if (!n) continue;
        if (sp.text) this.legacyTieKeys.add(key);
        const text = azurTieFor(said, sp.link) || sp.text;
        if (text) this.details.set(n, text);
      }
      this.initialTie = azurTieList(fm[AZUR_TIE_DETAILS]);
    }

    // The family fields of this form, and the tie_details lines for the links they hold now.
    tieFields(own, common) { return [...own, ...common].filter((f) => f.kind === "links" && AZUR_TIE_KEYS.includes(f.key)); }
    tieStrings(fields) { return azurTieStrings(fields.map((f) => linkValues(this.valueFor(f))), this.details); }

    valueFor(field) {
      return Object.hasOwn(this.values, field.key) ? this.values[field.key] : this.initialValue(field);
    }

    // Category fields take precedence when a legacy schema repeats a common key.
    fieldsFor() {
      const t = this.schema.types[this.type];
      const own = t.categories[this.category]?.fields || [];
      const ownKeys = new Set(own.map((field) => field.key));
      return { common: (t.common || []).filter((field) => !ownKeys.has(field.key)), own };
    }

    onOpen() {
      const { contentEl } = this;
      contentEl.empty();
      contentEl.addClass("azur-entry-form");
      contentEl.createEl("h2", { text: this.file ? "Edit entry" : "New entry" });
      // where the note will be saved, kept up to date as the name and category change
      this.pathEl = contentEl.createDiv({ cls: "azur-entry-path" });
      const scroll = contentEl.createDiv({ cls: "azur-entry-body" });

      // 1. What is it: type and category as choices, then the name
      const basics = scroll.createDiv({ cls: "azur-entry-basics" });
      this.typeEl = basics.createDiv();
      this.categoryEl = basics.createDiv();
      this.renderType();
      this.renderCategory();

      // Name: required, and Enter submits.
      new obsidian.Setting(basics)
        .setName("Name")
        .setDesc(this.file ? "To rename the entry, rename the note itself." : "Required. Characters illegal in file names are removed.")
        .addText((t) => {
          if (this.file) { t.setValue(this.name); t.setDisabled(true); return; }
          t.setPlaceholder("Entry name");
          if (this.name) t.setValue(this.name);
          t.onChange((v) => { this.name = v; this.updatePath(); });
          t.inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              this.submit();
            }
          });
          setTimeout(() => t.inputEl.focus(), 0);
        });

      // Who may see the entry: only when a name is set on this device, and for the author
      this.audience = null;
      if (AZUR_PRIVACY.viewer && azurMayChange(this.initial?.frontmatter)) {
        new obsidian.Setting(basics)
          .setName("Visible to")
          .setDesc("Everyone, only you, or chosen groups and people. Others do not see the entry in Lorebook.");
        const fmNow = this.initial?.frontmatter;
        this.audience = azurAudienceControl(plugin, basics, fmNow && Object.hasOwn(fmNow, "visible_to") ? fmNow.visible_to : null);
      }

      // 2. The properties of this category
      const props = this.makeSection(scroll, "Properties", true);
      this.fieldsEl = props.body;
      this.renderFields();

      // 3. Optional extras, folded until needed (open when they already hold something)
      const picSec = this.makeSection(scroll, "Picture", !!this.cover);
      const picBody = picSec.body;
      // Optional cover picture: one already in the vault, or a file from the computer.
      const pic = new obsidian.Setting(picBody)
        .setName("Cover picture (optional)")
        .setDesc("Shown under the title. Leave it empty for a note without a picture.");
      const chosen = pic.descEl.createDiv({ text: "No picture chosen" });
      const showCover = () => {
        chosen.setText(this.cover ? "Chosen: " + this.cover : "No picture chosen");
        if (typeof this.refreshFocus === "function") this.refreshFocus();
        if (typeof this.badges === "function") this.badges();
      };
      showCover();
      pic.addButton((b) => b.setButtonText("Choose from vault").onClick(() => {
        new AzurImagePicker(this.app, (file) => {
          this.cover = this.app.metadataCache.fileToLinktext(file, "");
          showCover();
        }).open();
      }));
      pic.addButton((b) => b.setButtonText("Add from computer").onClick(() => this.addFromComputer(showCover)));
      pic.addButton((b) => b.setButtonText("Clear").onClick(() => { this.cover = ""; showCover(); }));

      // Face position: click on the face so small square crops (family tree, relations
      // wheel) centre on it. Left empty, the plugin finds the face by itself.
      const focusSetting = new obsidian.Setting(picBody)
        .setName("Face position (optional)")
        .setDesc("Click on the face in the picture, and slide the zoom to choose how close the crop is. Left empty, the face is found automatically.");
      const picker = picBody.createDiv({ cls: "azur-focus-picker" });
      // the dot is positioned in percent of the picture, so both sit in a frame around the picture only
      const frame = picker.createDiv({ cls: "azur-focus-frame" });
      const pickImg = frame.createEl("img", { cls: "azur-focus-img" });
      const pickDot = frame.createDiv({ cls: "azur-focus-dot" });
      const pickCrop = picker.createDiv({ cls: "azur-focus-crop" });
      const cropImg = pickCrop.createEl("img");
      // the zoom: a vertical slider, close at the top, the whole picture at the bottom
      const zoomCol = picker.createDiv({ cls: "azur-focus-zoom" });
      zoomCol.createSpan({ cls: "azur-focus-zlabel", text: "Zoom" });
      const zIn = zoomCol.createEl("button", { cls: "azur-focus-zbtn", text: "+", attr: { type: "button", "aria-label": "Zoom in" } });
      const zRange = zoomCol.createDiv({ cls: "azur-focus-zslider" }).createEl("input", { cls: "azur-focus-zrange", type: "range", attr: { min: "100", max: "400", step: "5", value: "100", "aria-label": "Zoom" } });
      const zOut = zoomCol.createEl("button", { cls: "azur-focus-zbtn", text: "−", attr: { type: "button", "aria-label": "Zoom out" } });
      const zVal = zoomCol.createSpan({ cls: "azur-focus-zval", text: "100%" });
      const pf = () => plugin.azurFocus;
      const place = () => {
        const f = pf() && pf().parse(this.focus);
        pickDot.style.display = f ? "block" : "none";
        if (f) { pickDot.style.left = f.x + "%"; pickDot.style.top = f.y + "%"; }
        const pct = Math.round(((f && f.z) || 1) * 100);
        zRange.value = String(pct);
        zVal.setText(pct + "%");
        // a live preview of the crop with the chosen point and zoom
        const nw = pickImg.naturalWidth, nh = pickImg.naturalHeight;
        if (nw && nh && pf()) {
          // the crop is worked out for the box as it really is on the screen, so the point stays in the middle of it
          const bw = pickCrop.clientWidth || 96, bh = pickCrop.clientHeight || 96;
          const c = pf().crop(nw, nh, bw, bh, f || { x: 50, y: 50 });
          cropImg.style.cssText = `position:absolute;left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px`;
          cropImg.src = pickImg.src;
        }
      };
      const curZoom = () => { const f = pf() && pf().parse(this.focus); return (f && f.z) || 1; };
      // the point to zoom on: the one chosen, else the one the plugin finds for this picture
      const setZoom = (z) => {
        if (!pf()) return;
        const f = pf().parse(this.focus) || pf().get({ cover_image: this.cover }, "");
        this.focus = pf().format({ x: f.x, y: f.y, z: Math.max(1, Math.min(4, z)) });
        place();
      };
      zRange.addEventListener("input", () => setZoom(Number(zRange.value) / 100));
      zIn.addEventListener("click", () => setZoom(curZoom() + 0.25));
      zOut.addEventListener("click", () => setZoom(curZoom() - 0.25));
      pickImg.addEventListener("load", place);
      pickImg.addEventListener("click", (ev) => {
        if (!pf()) return;
        const r = pickImg.getBoundingClientRect();
        if (!r.width || !r.height) return;
        this.focus = pf().format({ x: ((ev.clientX - r.left) / r.width) * 100, y: ((ev.clientY - r.top) / r.height) * 100, z: curZoom() });
        place();
      });
      this.refreshFocus = () => {
        const file = pf() && this.cover ? pf().imageFileFor({ cover_image: this.cover }, "") : null;
        if (this._focusFor !== undefined && this._focusFor !== this.cover) this.focus = "";
        this._focusFor = this.cover;
        picker.style.display = file ? "flex" : "none";
        if (file) {
          const src = this.app.vault.getResourcePath(file);
          if (pickImg.getAttribute("src") !== src) pickImg.setAttribute("src", src);
          place();
        }
      };
      focusSetting.addButton((b) => b.setButtonText("Find face").onClick(async () => {
        const file = pf() && this.cover ? pf().imageFileFor({ cover_image: this.cover }, "") : null;
        if (!file) { new obsidian.Notice("Choose a picture first."); return; }
        try { const found = await pf().detect(file); this.focus = pf().format({ x: found.x, y: found.y, z: curZoom() }); place(); } catch (e) { new obsidian.Notice("Could not find a face in that picture."); }
      }));
      focusSetting.addButton((b) => b.setButtonText("Reset").onClick(() => { this.focus = ""; place(); }));
      this.refreshFocus();


      const textSec = this.makeSection(scroll, "Summary and songs", !!(this.argument || this.songs));
      const textBody = textSec.body;
      // Optional one or two sentence summary, written as a callout.
      const argSetting = new obsidian.Setting(textBody)
        .setName("Argumentum (one or two sentences, optional)")
        .addTextArea((ta) => {
          ta.setPlaceholder("Short summary shown in a callout").setValue(this.argument);
          ta.onChange((v) => { this.argument = v; if (this.badges) this.badges(); });
          ta.inputEl.rows = 6;
        });
      argSetting.settingEl.addClass("azur-entry-wide");

      // Theme songs: one Spotify link per row. They become a Theme song section.
      const songSetting = new obsidian.Setting(textBody)
        .setName("Theme songs (optional)")
        .setDesc("Spotify links, one per line. Each shows as a song card under a Theme song heading.");
      songSetting.settingEl.addClass("azur-entry-wide");
      const songList = songSetting.controlEl.createDiv({ cls: "azur-entry-songs" });
      // this.songs keeps the non-empty links, one per line
      const syncSongs = () => {
        this.songs = [...songList.querySelectorAll(".azur-entry-song-input")]
          .map((input) => input.value.trim()).filter(Boolean).join("\n");
        if (this.badges) this.badges();
      };
      const addSongRow = (value) => {
        const row = songList.createDiv({ cls: "azur-entry-song-row" });
        const input = row.createEl("input", {
          cls: "azur-entry-song-input", type: "text",
          attr: { placeholder: "https://open.spotify.com/track/...", "aria-label": "Spotify link" },
        });
        input.value = value;
        input.addEventListener("input", syncSongs);
        const remove = row.createEl("button", { cls: "azur-entry-song-remove", text: "Remove", attr: { type: "button" } });
        remove.addEventListener("click", () => {
          row.remove();
          if (!songList.querySelector(".azur-entry-song-row")) addSongRow("");
          syncSongs();
        });
        return input;
      };
      const firstSongs = String(this.songs || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (firstSongs.length) firstSongs.forEach((s) => addSongRow(s));
      else addSongRow("");
      const addSong = songSetting.controlEl.createEl("button", { cls: "azur-entry-song-add", text: "+ Add song", attr: { type: "button" } });
      addSong.addEventListener("click", () => { addSongRow("").focus(); });


      this.starterSec = this.makeSection(scroll, "Starter Markdown", false);
      this.starterEl = this.starterSec.body;
      this.renderStarter();

      this.badges = () => {
        picSec.setBadge(this.cover ? "added" : "");
        textSec.setBadge([this.argument.trim() && "summary", this.songs.trim() && "songs"].filter(Boolean).join(", "));
      };
      this.badges();

      // The footer stays in view however long the form is.
      const foot = contentEl.createDiv({ cls: "azur-entry-foot" });
      const fin = foot.createEl("label", { cls: "azur-entry-finished", attr: { title: "Tick when the entry is complete. Unfinished entries show faded in the bases." } });
      const finBox = fin.createEl("input", { type: "checkbox" });
      finBox.checked = !!this.complete;
      finBox.addEventListener("change", () => { this.complete = finBox.checked; });
      fin.createSpan({ text: "Finished" });
      const actions = foot.createDiv({ cls: "azur-entry-actions" });
      actions.createEl("button", { text: "Cancel", attr: { type: "button" } }).addEventListener("click", () => this.close());
      if (!this.file) {
        const more = actions.createEl("button", { text: "Create and add another", attr: { type: "button" } });
        more.addEventListener("click", () => this.submit(true));
      }
      const main = actions.createEl("button", { cls: "mod-cta", text: this.file ? "Save" : "Create", attr: { type: "button" } });
      main.addEventListener("click", () => this.submit());
      contentEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target && e.target.tagName !== "BUTTON") { e.preventDefault(); this.submit(); }
      });
      this.updatePath();
    }

    // A folded section with a header button and a small badge.
    makeSection(parent, title, open) {
      const wrap = parent.createDiv({ cls: "azur-entry-section" });
      const head = wrap.createEl("button", { cls: "azur-entry-section-head", attr: { type: "button" } });
      obsidian.setIcon(head.createSpan({ cls: "azur-entry-chevron" }), "chevron-down");
      head.createSpan({ cls: "azur-entry-section-title", text: title });
      const badge = head.createSpan({ cls: "azur-entry-badge" });
      const body = wrap.createDiv({ cls: "azur-entry-section-body" });
      const set = (on) => { wrap.toggleClass("is-collapsed", !on); head.setAttribute("aria-expanded", String(on)); };
      set(!!open);
      head.addEventListener("click", () => set(wrap.hasClass("is-collapsed")));
      return { wrap, body, setBadge: (t) => badge.setText(t || ""), open: () => set(true) };
    }

    // A row of choices (type, category) instead of a dropdown.
    chipRow(parent, label, names, current, onPick, disabled) {
      const row = parent.createDiv({ cls: "azur-entry-row" });
      row.createSpan({ cls: "azur-entry-rowlabel", text: label });
      const chips = row.createDiv({ cls: "azur-entry-chips", attr: { role: "radiogroup", "aria-label": label } });
      for (const n of names) {
        const on = n === current;
        const b = chips.createEl("button", { cls: "azur-entry-chip" + (on ? " is-on" : ""), text: n, attr: { type: "button", role: "radio", "aria-checked": String(on) } });
        b.disabled = !!disabled;
        b.addEventListener("click", () => onPick(n));
      }
    }

    renderType() {
      this.typeEl.empty();
      this.chipRow(this.typeEl, "Type", this.typeNames, this.type, (v) => {
        this.type = v;
        this.category = this.categoriesFor(v)[0];
        this.values = Object.create(null);
        this.body = this.template()?.body || "";
        this.renderType();
        this.renderCategory();
        this.renderFields();
        this.updatePath();
      }, !!this.file);   // moving a note to another type is done by hand
    }

    // Where the new note will be saved, and a warning when a note of that name exists.
    updatePath() {
      if (!this.pathEl) return;
      if (this.file) { this.pathEl.setText(this.file.path); this.pathEl.removeClass("is-warn"); return; }
      const name = cleanName(this.name);
      const path = this.targetPath(name || "Name");
      const exists = !!name && !!this.app.vault.getAbstractFileByPath(path);
      this.pathEl.setText(exists ? "Already exists, it will be opened: " + path : "Saves to " + path);
      this.pathEl.toggleClass("is-warn", exists);
    }

    renderStarter() {
      if (!this.starterEl) return;
      this.starterEl.empty();
      const show = !this.file && !!this.template();
      this.starterSec.wrap.toggleClass("is-hidden", !show);
      if (!show) return;
      const starter = new obsidian.Setting(this.starterEl).setName("Starter Markdown (optional)");
      starter.settingEl.addClass("azur-editor-starter");
      starter
        .setDesc("Included after the entry’s heading and optional summary and theme songs.")
        .addTextArea((input) => {
          textLabel(input, "Starter Markdown").setValue(this.body).onChange((value) => { this.body = value; });
          input.inputEl.rows = 6;
        });
    }

    onClose() {
      this.contentEl.empty();
    }

    // Copy a picture from the computer into the vault's image folder and choose it.
    addFromComputer(done) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.addEventListener("change", async () => {
        const f = input.files && input.files[0];
        if (!f) return;
        try {
          const { vault } = this.app;
          const folder = azurOutputFolder(plugin.settings, "picturesFolder", "Images").replace(/[/]+$/, "");
          await azurEnsureFolder(vault, folder, { foldersCreated: [] }, []);
          const dot = f.name.lastIndexOf(".");
          const base = dot > 0 ? f.name.slice(0, dot) : f.name;
          const ext = dot > 0 ? f.name.slice(dot) : "";
          let path = (folder ? folder + "/" : "") + f.name;
          for (let i = 1; vault.getAbstractFileByPath(path); i++) {
            path = (folder ? folder + "/" : "") + base + " " + i + ext;
          }
          const file = await vault.createBinary(path, await f.arrayBuffer());
          this.cover = this.app.metadataCache.fileToLinktext(file, "");
          done();
        } catch (e) {
          new obsidian.Notice("Could not add the picture: " + e.message);
        }
      });
      input.click();
    }

    // Rebuild the category choices for the current type.
    renderCategory() {
      this.categoryEl.empty();
      const cats = this.categoriesFor(this.type);
      if (this.category && !cats.includes(this.category)) cats.push(this.category);
      const pick = (v) => {
        this.category = v;
        if (!this.file) {
          this.values = Object.create(null);
          this.body = this.template()?.body || "";
        }
        this.renderCategory();
        this.renderFields();
        this.updatePath();
      };
      if (cats.length <= 8) { this.chipRow(this.categoryEl, "Category", cats, this.category, pick); return; }
      new obsidian.Setting(this.categoryEl).setName("Category").addDropdown((dd) => {
        for (const c of cats) dd.addOption(c, c);
        dd.setValue(this.category).onChange(pick);
      });
    }

    // Short help text shown under a field.
    hintFor(f) {
      if (f.hint) return f.hint;
      switch (f.kind) {
        case "date": return "In-world date, YYYY-MM-DD.";
        case "list": return "Comma separated words.";
        case "links": return "Choose notes or add unresolved links.";
        case "link": return "Choose one note or add an unresolved link.";
        case "number": return "Stored as written.";
        default: return "";
      }
    }

    renderLinks(setting, field) {
      setting.settingEl.addClass("azur-editor-links");
      const body = setting.controlEl.createDiv({ cls: "azur-editor-link-body" });
      const fieldLabel = field.label || field.key;
      const list = body.createEl("ul", { cls: "azur-editor-link-list", attr: { "aria-label": fieldLabel } });
      const add = body.createEl("button", { attr: { type: "button" } });
      const render = () => {
        const values = linkValues(this.valueFor(field));
        const sourcePath = this.file?.path || this.targetPath(cleanName(this.name) || "New entry");
        const excluded = new Set();
        list.empty();
        const removeButtons = values.map((raw, index) => {
          const file = linkFile(raw, sourcePath);
          if (file) excluded.add(file.path);
          const { path, alias } = linkParts(raw);
          const label = alias || file?.basename || path || String(raw ?? "");
          const row = list.createEl("li", { cls: "azur-editor-link-row" });
          const text = row.createDiv();
          text.createDiv({ text: label });
          text.createDiv({ cls: "azur-editor-note-detail", text: file ? file.path : "Unresolved" });
          // family ties: how the person is tied (a menu for parents and children), or the dates (a text box for unions)
          if (AZUR_TIE_KEYS.includes(field.key) && field.kind === "links") {
            row.addClass("has-tie-detail");
            const key = azurTieNorm(raw), now = this.details.get(key) || "";
            const save = (v) => { if (String(v).trim()) this.details.set(key, String(v).trim()); else this.details.delete(key); };
            if (field.key === "parents" || field.key === "children") {
              const pick = row.createEl("select", { cls: "azur-editor-tie-detail", attr: { "aria-label": `How ${label} is tied` } });
              [["", "By birth"], ["adopted", "Adopted"], ["step", "Step"], ["foster", "Foster"]].forEach(([v, t]) => pick.createEl("option", { value: v, text: t }));
              pick.value = azurTieBond(now) || "";
              pick.addEventListener("change", () => save(pick.value));
            } else {
              const when = row.createEl("input", { cls: "azur-editor-tie-detail", attr: { type: "text", placeholder: "m. 0875, d. 0890", "aria-label": `Dates of ${label}` } });
              when.value = now;
              when.addEventListener("input", () => save(when.value));
            }
          }
          const remove = row.createEl("button", {
            text: "Remove", attr: { type: "button", "aria-label": `Remove ${label} from ${fieldLabel}` },
          });
          remove.addEventListener("click", () => {
            this.values[field.key] = values.filter((_, at) => at !== index);
            const remaining = render();
            (remaining[index] || remaining.at(-1) || add).focus();
          });
          return remove;
        });
        list.hidden = !values.length;
        const action = field.kind === "link" && values.length ? "Replace link" : "Add link";
        add.setText(action);
        add.setAttribute("aria-label", `${action}: ${fieldLabel}`);
        add.onclick = () => {
          const currentSource = this.file?.path || this.targetPath(cleanName(this.name) || "New entry");
          new AzurNotePicker(this.app, currentSource, excluded, ({ file, target }) => {
            const value = file ? noteLink(file, currentSource) : `[[${target}]]`;
            if (!value) { new obsidian.Notice(`Could not make an unambiguous link to ${file.path}`); return; }
            if (values.includes(value)) { new obsidian.Notice("This link is already added"); return; }
            this.values[field.key] = field.kind === "link" ? [value] : [...values, value];
            render();
            add.focus();
          }).open();
        };
        return removeButtons;
      };
      render();
    }

    // A collapsible group of property fields. Open when one of its fields holds a value.
    makeFieldGroup(parent, title, members) {
      const group = parent.createDiv({ cls: "azur-entry-group" });
      const head = group.createEl("button", { cls: "azur-entry-group-head", attr: { type: "button" } });
      obsidian.setIcon(head.createSpan({ cls: "azur-entry-chevron" }), "chevron-down");
      head.createSpan({ cls: "azur-entry-group-title", text: title });
      const filled = members.filter((f) => {
        const v = this.valueFor(f);
        return Array.isArray(v) ? v.length > 0 : String(v ?? "").trim() !== "";
      }).length;
      head.createSpan({ cls: "azur-entry-badge", text: filled ? `${filled} filled` : "" });
      const body = group.createDiv({ cls: "azur-entry-group-body" });
      const set = (on) => { group.toggleClass("is-collapsed", !on); head.setAttribute("aria-expanded", String(on)); };
      set(filled > 0);
      head.addEventListener("click", () => set(group.hasClass("is-collapsed")));
      return body;
    }

    // Rebuild the input list for the current category.
    renderFields() {
      this.fieldsEl.empty();
      const { common, own } = this.fieldsFor();
      // Era, start, end and associated locations come before the first section (Relations)
      const firstSection = own.findIndex((field) => field.section);
      const ordered = firstSection < 0 ? [...own, ...common]
        : [...own.slice(0, firstSection), ...common, ...own.slice(firstSection)];
      let lastSection = "";
      let body = this.fieldsEl;
      for (let i = 0; i < ordered.length; i++) {
        const f = ordered[i];
        if (f.section && f.section !== lastSection) {
          // the group runs up to the next section heading
          const members = [];
          for (const m of ordered.slice(i)) {
            if (m.section && m.section !== f.section) break;
            members.push(m);
          }
          body = this.makeFieldGroup(this.fieldsEl, f.section, members);
          lastSection = f.section;
        }
        const current = this.valueFor(f);
        const setting = new obsidian.Setting(body).setName(f.label || f.key);
        const hint = this.hintFor(f);
        if (hint) setting.setDesc(hint);
        if (isLink(f)) {
          this.renderLinks(setting, f);
        } else if (f.kind === "select") {
          setting.addDropdown((dd) => {
            for (const o of f.options || []) dd.addOption(o, o);
            if (current && !(f.options || []).includes(current)) dd.addOption(current, current);
            textLabel(dd, f.label || f.key).setValue(current).onChange((v) => (this.values[f.key] = v));
          });
        } else {
          setting.addText((t) => {
            textLabel(t, f.label || f.key).setPlaceholder(f.kind === "date" ? "YYYY-MM-DD" : "")
              .setValue(current)
              .onChange((v) => (this.values[f.key] = v));
          });
        }
      }
      if (this.starterEl) this.renderStarter();
    }

    // Validate the form, then create the note.
    submit(another) {
      if (this.busy) return;
      const name = this.file ? this.file.basename : cleanName(this.name);
      if (!name) {
        new obsidian.Notice("Name is required");
        return;
      }
      const { common, own } = this.fieldsFor();
      for (const f of [...own, ...common]) {
        if (f.kind !== "date" || (this.file && !Object.hasOwn(this.values, f.key))) continue;
        const v = String(this.valueFor(f) ?? "").trim();
        if (this.file && !valueChanged(f, this.initialValue(f), v)) continue;
        if (v && !azurLoreDate(v)) {
          new obsidian.Notice(`${f.label} must be YYYY-MM-DD or empty`);
          return;
        }
      }
      this.busy = true;
      if (this.file) {
        this.saveNote(own, common).catch((e) => {
          this.busy = false;
          new obsidian.Notice(`Could not save: ${e.message}`);
        });
        return;
      }
      this.createNote(name, own, common, another === true).catch((e) => {
        this.busy = false;
        new obsidian.Notice(`Could not create note: ${e.message}`);
      });
    }

    // Write only what changed to the existing note: touched properties, the
    // summary, the cover picture and the song section. Everything else stays.
    async saveNote(own, common) {
      const init = this.initial;
      const edits = Object.create(null);
      for (const f of [...own, ...common]) {
        if (Object.hasOwn(this.values, f.key) && valueChanged(f, this.initialValue(f), this.values[f.key])) {
          edits[f.key] = fieldLines(f, this.values[f.key]);
        }
      }
      // Family ties: the links stay plain, what is said about them goes to tie_details. Words an older note wrote
      // after a link are moved out of it here, so saving an entry tidies it.
      const tieFields = this.tieFields(own, common);
      if (tieFields.length) {
        for (const f of tieFields) if (this.legacyTieKeys.has(f.key) && !Object.hasOwn(edits, f.key)) edits[f.key] = fieldLines(f, this.valueFor(f));
        const now = this.tieStrings(tieFields);
        if (JSON.stringify(now) !== JSON.stringify(this.initialTie)) edits[AZUR_TIE_DETAILS] = azurTieYaml(now);
      }
      if (this.category !== init.category) edits.category = [`category: ${yamlScalar(this.category, true)}`];
      if (this.cover !== init.cover) edits.cover_image = [this.cover ? `cover_image: ${yamlScalar(this.cover)}` : 'cover_image: ""'];
      if (this.focus !== init.focus || (this.cover !== init.cover && init.focus)) {
        edits.cover_focus = this.cover && this.focus ? [`cover_focus: ${JSON.stringify(this.focus)}`] : null;
      }
      if (this.complete !== init.complete) edits.complete = [`complete: ${this.complete ? "true" : "false"}`];
      if (this.audience) {
        const was = Object.hasOwn(init.frontmatter, "visible_to") ? azurAudienceRaw(init.frontmatter.visible_to) : null;
        const now = this.audience.value();
        if (JSON.stringify(now) !== JSON.stringify(was)) {
          edits.visible_to = now === null ? null : azurVisibleLines(now);
          const a = init.frontmatter.author;
          if (now !== null && (a == null || String(a).trim() === "")) edits.author = [`author: ${yamlScalar(AZUR_PRIVACY.viewer, true)}`];
        }
      }
      const bodyChanged = this.argument.trim() !== init.argument.trim() ||
        this.songs.trim() !== init.songs.trim() || this.cover !== init.cover || this.focus !== init.focus;
      if (!Object.keys(edits).length && !bodyChanged) {
        this.close();
        new obsidian.Notice("Nothing to change");
        return;
      }
      edits.updated = [`updated: ${timestamp()}`];

      let changed = false;
      await this.app.vault.process(this.file, (text) => {
        let next = text;
        if (Object.keys(edits).length) next = applyFrontmatter(next, edits);
        if (this.cover !== init.cover) {
          next = this.cover ? syncCover(next, { cover_image: this.cover }) : removeCover(next);
        }
        if (this.argument.trim() !== init.argument.trim()) next = applySummary(next, this.argument);
        if (this.songs.trim() !== init.songs.trim()) next = applySongs(next, this.songs.split(/\r?\n/));
        changed = next !== text;
        return next;
      });
      this.close();
      new obsidian.Notice(changed ? `Saved ${this.file.basename}` : "Nothing to change");
    }

    // Create the target folder when it is missing, ignoring "already exists".
    async ensureFolder() {
      const { vault } = this.app;
      const folder = this.folder();
      const destination = folder && folder !== "/" ? vault.getAbstractFileByPath(folder) : null;
      if (destination instanceof obsidian.TFile) throw new Error(`The target folder “${folder}” is a file`);
      if (folder && folder !== "/" && !destination) {
        try {
          await vault.createFolder(folder);
        } catch (e) {
          if (!String(e && e.message).includes("already exists")) throw e;
        }
      }
    }

    // Create the folder and file, or open the note if it already exists.
    async createNote(name, own, common, another) {
      const { vault, workspace } = this.app;
      const path = this.targetPath(name);
      await this.ensureFolder();

      // Never overwrite an existing note; open it instead.
      const existing = vault.getAbstractFileByPath(path);
      if (existing) {
        if (!(existing instanceof obsidian.TFile)) throw new Error(`A folder already exists at “${path}”`);
        new obsidian.Notice(`${name} already exists`);
        this.close();
        await workspace.getLeaf(false).openFile(existing);
        return;
      }

      const content = buildNote({
        name,
        type: this.type,
        category: this.category,
        own,
        common,
        values: this.values,
        argument: this.argument,
        cover: this.cover,
        focus: this.focus,
        songs: this.songs,
        complete: this.complete,
        body: this.body,
        tie: this.tieStrings(this.tieFields(own, common)),
        author: AZUR_PRIVACY.viewer || "",
        visibleTo: this.audience ? this.audience.value() : null,
      });
      const file = await vault.create(path, content);
      if (plugin.settings) {
        plugin.settings.lastEntryType = this.type;
        plugin.settings.lastEntryCategory = this.category;
        if (plugin.saveSettings) plugin.saveSettings();
      }
      this.close();
      if (another) {
        // stay in the form, on the same type and category, for the next entry
        new obsidian.Notice(`Created ${name}`);
        const next = new NewEntryModal(this.app);
        next.type = this.type;
        next.category = this.category;
        next.body = next.template()?.body || "";
        next.open();
        return;
      }
      await workspace.getLeaf(false).openFile(file);
      new obsidian.Notice(`Created ${name}`);
    }
  }

  // Open the modal from the command palette or the ribbon icon.
  const openModal = () => new NewEntryModal(plugin.app).open();
  plugin.addCommand({ id: "new-entry", name: "New entry (guided)", callback: openModal });
  plugin.addCommand({ id: "manage-entry-templates", name: "Manage entry templates", callback: () => new EntryTemplatesModal(plugin.app).open() });

  // Open the same form filled with the data of an existing entry.
  const dateText = (v) => v instanceof Date && Number.isFinite(v.getTime()) ? v.toISOString().slice(0, 10) : String(v ?? "");
  const readValue = (f, raw) => {
    // a family link keeps only the link: words written after it are read into the tie details by the form
    if (isLink(f)) return AZUR_TIE_KEYS.includes(f.key) ? linkValues(raw).map((x) => azurTieSplit(x).link) : linkValues(raw);
    if (raw === null || raw === undefined) return "";
    const arr = Array.isArray(raw) ? raw : [raw];
    if (f.kind === "list") return arr.map((x) => String(x).trim()).filter((x) => x && x !== "[]").join(", ");
    if (f.kind === "date") return dateText(raw);
    return String(raw);
  };
  const editEntry = async (file) => {
    const text = await plugin.app.vault.read(file);
    const fm = readFrontmatter(text);
    const schema = azurEntrySchema(plugin.settings);
    if (!fm || !schema.types[fm.type]) {
      new obsidian.Notice("This note is not an entry (no known type in its properties).");
      return;
    }
    const t = schema.types[fm.type];
    const category = fm.category ? String(fm.category) : Object.keys(t.categories)[0];
    new NewEntryModal(plugin.app, {
      file, schema, type: fm.type, category, frontmatter: fm, name: file.basename,
      argument: readSummary(text),
      cover: coverName(fm.cover_image),
      focus: fm.cover_focus ? String(fm.cover_focus) : "",
      songs: readSongs(text).join("\n"),
      complete: fm.complete === true || String(fm.complete).toLowerCase() === "true",
    }).open();
  };
  plugin.addCommand({
    id: "edit-entry",
    name: "Edit this entry (guided)",
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || file.extension !== "md") return false;
      if (!checking) editEntry(file);
      return true;
    },
  });
  // Older notes wrote marriage dates and adopted/step/foster after a family link ("[[Mira]] m. 0201"), which
  // stops Obsidian from showing it as a link. This moves those words into tie_details and leaves plain links.
  const tieCandidates = () => plugin.app.vault.getMarkdownFiles().filter((f) => {
    const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
    return !!fm && AZUR_TIE_KEYS.some((k) => azurTieList(fm[k]).some((x) => azurTieSplit(x).text));
  });
  const tieTidy = async (files) => {
    let changed = 0;
    for (const file of files) {
      const next = azurTieTidyText(await plugin.app.vault.read(file));
      if (next === null) continue;
      await plugin.app.vault.process(file, (t) => azurTieTidyText(t) ?? t);
      changed++;
    }
    return changed;
  };
  class TidyTiesModal extends obsidian.Modal {
    constructor(app, count, done) { super(app); this.count = count; this.done = done; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.createEl("h2", { text: "Tidy family links" });
      el.createDiv({ text: `${this.count} ${this.count === 1 ? "entry has" : "entries have"} dates or adopted, step or foster words written after a family link. They will be moved into the tie_details property and the links left plain, so Obsidian can open them. Nothing else in the notes changes.` });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const yes = bar.createEl("button", { cls: "mod-cta", text: `Tidy ${this.count}`, attr: { type: "button" } });
      const no = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      yes.addEventListener("click", () => { this.close(); this.done(); });
      no.addEventListener("click", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }
  plugin.addCommand({
    id: "tidy-ties",
    name: "Tidy family links of this entry",
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || file.extension !== "md") return false;
      if (!checking) tieTidy([file]).then((n) => new obsidian.Notice(n ? `Tidied the family links of ${file.basename}` : "Nothing to tidy: the family links are already plain"))
        .catch((e) => new obsidian.Notice(`Could not tidy: ${e.message}`));
      return true;
    },
  });
  plugin.addCommand({
    id: "tidy-ties-all",
    name: "Tidy family links in every entry",
    callback: () => {
      const files = tieCandidates();
      if (!files.length) { new obsidian.Notice("Nothing to tidy: no family link has words after it"); return; }
      new TidyTiesModal(plugin.app, files.length, () => tieTidy(files)
        .then((n) => new obsidian.Notice(`Tidied the family links of ${n} ${n === 1 ? "entry" : "entries"}`))
        .catch((e) => new obsidian.Notice(`Could not tidy: ${e.message}`))).open();
    },
  });
  plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
    menu.addItem((item) => item.setTitle("Edit entry").setIcon("pencil").onClick(() => editEntry(file)));
  }));
  plugin.addRibbonIcon("feather", "New entry", openModal);

  // For the other views: the same form started on a given name, type and category, and a quick stub
  // that writes the note without asking (properties empty, not marked finished). Never overwrites.
  const entryChoices = () => {
    const schema = azurEntrySchema(plugin.settings), out = [];
    for (const type of Object.keys(schema.types)) for (const category of Object.keys(schema.types[type].categories)) {
      if (type === "Encyclopedia" && category === "Event") continue; // events are written as History
      out.push({ type, category });
    }
    return out;
  };
  const writeStub = async (seed) => {
    const modal = new NewEntryModal(plugin.app, null, seed);
    const name = cleanName(seed && seed.name);
    if (!name) throw new Error("A stub needs a name");
    const path = modal.targetPath(name);
    const existing = plugin.app.vault.getAbstractFileByPath(path);
    if (existing) return existing;
    await modal.ensureFolder();
    const { own, common } = modal.fieldsFor();
    return plugin.app.vault.create(path, buildNote({
      name, type: modal.type, category: modal.category, own, common, values: modal.values,
      argument: "", cover: "", focus: "", songs: "", complete: false, body: modal.body, author: AZUR_PRIVACY.viewer || "",
    }));
  };
  plugin.azurEntryForm = { open: (seed) => new NewEntryModal(plugin.app, null, seed).open(), stub: writeStub, choices: entryChoices };
  plugin.register(() => { delete plugin.azurEntryForm; });
}


// Vault setup: creates the default folders and Bases files.
// Existing folders and files are never overwritten or modified.

// Default layout of a Lorebook vault. Folder paths are relative to the vault root.
const AZUR_VAULT_LAYOUT = {
  folders: ["01 - Campaigns", "02 - MOC", LOREBOOK_ATLAS_FOLDER, "04 - Encyclopedia", LOREBOOK_HISTORY_FOLDER],
  basesFolder: "02 - MOC",
  bases: {
    "Encyclopedia.base": `properties:
  note.category:
    displayName: Category
views:
  - type: cards
    name: Ency
    filters:
      and:
        - file.folder.endsWith("04 - Encyclopedia")
    order:
      - file.name
    cardSize: 220
    imageAspectRatio: 1.25
    image: note.cover_image
  - type: table
    name: View
    filters:
      and:
        - file.folder.endsWith("04 - Encyclopedia")
`,
    "Atlas.base": `views:
  - type: cards
    name: Table
    filters:
      and:
        - file.folder.endsWith("03 - Atlas")
    order:
      - file.name
    cardSize: 220
    imageAspectRatio: 1.25
    image: note.cover_image
`,
    "Timeline.base": `views:
  - type: chronos-timeline-view
    name: Timeline
    filters:
      and:
        - file.inFolder("04 - Encyclopedia")
    order:
      - file.name
      - type
      - end
      - start
  - type: chronos-timeline-view
    name: View
`,
    "Here.base": `filters:
  and:
    - file.hasLink(this.file)
    - file.ext == "md"
properties:
  note.category:
    displayName: Category
views:
  - type: table
    name: What's here
    groupBy:
      property: type
      direction: ASC
    order:
      - file.name
      - category
      - type
`
  }
};

// Create one folder, creating any missing parent folders first.
// Records the outcome in the result object and the failures list.
async function azurEnsureFolder(vault, path, result, failures) {
  const parts = path.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    // Already exists: note it once for the top-level target only.
    if (vault.getAbstractFileByPath(current) !== null) {
      continue;
    }
    try {
      await vault.createFolder(current);
      result.foldersCreated.push(current);
    } catch (err) {
      // "Already exists" errors are harmless. Anything else is a real failure.
      if (vault.getAbstractFileByPath(current) === null) {
        failures.push(`folder ${current}: ${err && err.message ? err.message : err}`);
        console.error(`[Lorebook setup] Could not create folder ${current}`, err);
        // Stop here, because deeper levels cannot be created without this one.
        return;
      }
    }
  }
}

// Run the vault setup. Creates missing folders and base files only.
async function azurSetupVault(plugin) {
  const obsidian = require("obsidian");
  const vault = plugin.app.vault;
  const layout = AZUR_VAULT_LAYOUT;

  const result = { foldersCreated: [], basesCreated: [], skipped: [] };
  const failures = [];

  // Build the folder list: layout folders plus any user-configured folders.
  const folders = [...layout.folders];

  const entryFolders = plugin.settings && plugin.settings.entryFolders;
  if (entryFolders && typeof entryFolders === "object") {
    for (const value of Object.values(entryFolders)) {
      if (typeof value === "string" && value.trim() !== "") {
        folders.push(value);
      }
    }
  }
  for (const { folder } of azurConfiguredTemplates(plugin.settings)) if (folder) folders.push(folder);

  const imageFolder = plugin.settings && plugin.settings.imageFolder;
  if (typeof imageFolder === "string" && imageFolder.trim() !== "") {
    folders.push(imageFolder);
    folders.push(azurOutputFolder(plugin.settings, "picturesFolder", "Images"));
  }

  // Ensure the bases folder exists even if it is not in the layout list.
  folders.push(layout.basesFolder);

  // Create each unique folder once.
  const seen = new Set();
  for (const folder of folders) {
    const cleanPath = folder.replace(/^\/+|\/+$/g, "");
    if (cleanPath === "" || seen.has(cleanPath)) continue;
    seen.add(cleanPath);

    try {
      if (vault.getAbstractFileByPath(cleanPath) !== null) {
        result.skipped.push(cleanPath);
      } else {
        await azurEnsureFolder(vault, cleanPath, result, failures);
      }
    } catch (err) {
      failures.push(`folder ${cleanPath}: ${err && err.message ? err.message : err}`);
      console.error(`[Lorebook setup] Folder step failed for ${cleanPath}`, err);
    }
  }

  // Create each base file only if it is missing.
  for (const [name, content] of Object.entries(layout.bases)) {
    const path = `${layout.basesFolder}/${name}`;
    try {
      if (vault.getAbstractFileByPath(path) !== null) {
        result.skipped.push(path);
        continue;
      }
      // The bases follow the folders chosen in the settings.
      const ef = (plugin.settings && plugin.settings.entryFolders) || {};
      const trimSlashes = (s) => String(s || "").replace(/^\/+|\/+$/g, "");
      const enc = trimSlashes(ef.Encyclopedia);
      const atlas = trimSlashes(ef.Location);
      let body = content;
      if (enc) body = body.split("04 - Encyclopedia").join(enc);
      if (atlas) body = body.split("03 - Atlas").join(atlas);
      await vault.create(path, body);
      result.basesCreated.push(path);
    } catch (err) {
      failures.push(`base ${path}: ${err && err.message ? err.message : err}`);
      console.error(`[Lorebook setup] Could not create base ${path}`, err);
    }
  }

  // Build the summary notice.
  const created = result.foldersCreated.length + result.basesCreated.length;
  let message;
  if (created === 0 && result.skipped.length > 0 && failures.length === 0) {
    message = "Everything was already in place.";
  } else {
    message = `Set up: ${result.foldersCreated.length} folders and ${result.basesCreated.length} bases created, ${result.skipped.length} already there.`;
  }
  if (failures.length > 0) {
    message += ` ${failures.length} failed, see console.`;
  }
  new obsidian.Notice(message);

  return result;
}

// Register the command that runs the vault setup.
function azurSetupVaultCommand(plugin) {
  plugin.addCommand({
    id: "setup-vault",
    name: "Create folders and default bases",
    callback: () => azurSetupVault(plugin)
  });
}


"use strict";

/*
 * Lorebook Radio: a docked player for the Spotify songs listed in the "Theme song"
 * sections of your notes. Everything the user sees is our own UI (parchment dock,
 * stations, queue, progress). Spotify's embed is only the audio engine and stays
 * hidden unless the user logs in or turns on "Show player".
 *
 * Honest limits:
 * - Spotify embeds play full tracks only for a logged in Spotify account (Premium
 *   or free) and an Obsidian/Chromium build with Widevine. Otherwise they play
 *   30 second previews.
 * - The engine is a hidden Electron <webview>. We read its play state from media
 *   events and click Spotify's own play button. The button selectors are guesses
 *   (RADIO_PLAY_SELECTORS) and may break whenever Spotify changes the embed page.
 *   If no button is found the user gets a Notice and can use "Show player".
 * - Auto advance on the "ended" event applies to tracks and episodes. For albums,
 *   playlists and shows the embed itself moves between tracks, so use Next.
 * - Mobile has no webview: an iframe is shown visibly with no remote control, no
 *   progress and no auto advance. Our transport buttons are hidden there.
 * - Closing the dock removes the player view, which stops playback. Use the mini
 *   strip to keep music going while the dock is out of the way.
 * - Display only. This module never writes to notes.
 * - No polling and no observers. Updates come from vault and workspace events,
 *   webview events, and a few single shot timers (all cleaned up on unload).
 */

const RADIO_SPOTIFY_RE = /open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/g;
const RADIO_HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const RADIO_SECTION_NAMES = ["theme song", "theme songs", "song", "songs"];
const RADIO_AUTO_RE = /^>\s*\[!azur-auto\]/i;

// GUESSES about Spotify's embed page. Kept in one place so they are easy to fix.
const RADIO_PLAY_SELECTORS = [
  '[data-testid="play-pause-button"]',
  'button[aria-label^="Play"]',
  'button[aria-label*="play" i]',
];

const RADIO_EMBED_PREFIX = "https://open.spotify.com/embed/";
const RADIO_UPNEXT_COUNT = 6;

// Returns unique {kind, id} pairs from the song sections of a note's text.
// Handles plain links, embed urls and the src of pasted embed iframes.
function radioParseSongs(text) {
  const lines = String(text || "").split(/\r?\n/);
  const body = [];
  let inSection = false;
  for (const line of lines) {
    const heading = RADIO_HEADING_RE.exec(line);
    if (heading) {
      // Any heading ends the previous section; a song heading starts a new one.
      inSection = RADIO_SECTION_NAMES.includes(heading[1].trim().toLowerCase());
      continue;
    }
    if (RADIO_AUTO_RE.test(line)) {
      inSection = false;
      continue;
    }
    if (inSection) body.push(line);
  }

  const songs = [];
  const seen = new Set();
  for (const match of body.join("\n").matchAll(RADIO_SPOTIFY_RE)) {
    const kind = match[1];
    const id = match[2];
    const key = kind + "/" + id;
    if (seen.has(key)) continue;
    seen.add(key);
    songs.push({ kind: kind, id: id });
  }
  return songs;
}

function radioHeight(kind) {
  return kind === "track" || kind === "episode" ? 152 : 352;
}

function radioEmbedUrl(song) {
  return RADIO_EMBED_PREFIX + song.kind + "/" + song.id;
}

function radioPublicUrl(song) {
  return "https://open.spotify.com/" + song.kind + "/" + song.id;
}

function radioSongKey(song) {
  return song.kind + "/" + song.id;
}

function radioSameSong(a, b) {
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

function radioNoteName(path) {
  return String(path || "").split("/").pop().replace(/\.md$/i, "");
}

// m:ss, or h:mm:ss from one hour up. Unknown values show as 0:00.
function radioFormatTime(sec) {
  let s = Math.floor(Number(sec));
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = (r < 10 ? "0" : "") + r;
  if (h > 0) return h + ":" + (m < 10 ? "0" : "") + m + ":" + ss;
  return m + ":" + ss;
}

function radioTruncate(text, max) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, Math.max(0, max - 1)).trimEnd() + "…" : s;
}

// True when path equals or lies under any excluded folder entry.
function radioExcluded(path, folders) {
  if (!Array.isArray(folders)) return false;
  const p = String(path || "");
  for (const raw of folders) {
    const f = String(raw || "").replace(/^\/+|\/+$/g, "");
    if (!f) continue;
    if (p === f || p.startsWith(f + "/")) return true;
  }
  return false;
}

// Frontmatter category as a plain string ("" when missing).
function radioCategory(value) {
  let v = Array.isArray(value) ? value[0] : value;
  if (v === undefined || v === null) return "";
  v = String(v).replace(/^\[\[|\]\]$/g, "").trim();
  return v;
}

// Small seeded generator (mulberry32). Used by tests; the dock uses Math.random.
function radioMakeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates. Returns a new array; rng must return numbers in [0, 1).
function radioShuffle(list, rng) {
  const random = typeof rng === "function" ? rng : Math.random;
  const a = Array.from(list || []);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

/*
 * Builds a play queue from index entries.
 * entries: [{kind, id, path (or sourcePath/source), category}]
 * opts: {station: "note" | "all" | "cat:<Category>", notePath (for "note"),
 *        shuffle (default true), rng, avoidFirst ({kind,id} or "kind/id")}
 * Returns unique songs as [{kind, id, source, sourcePath}] (source and sourcePath
 * both hold the note path). Without shuffle the order is sorted by note path, then
 * by order inside the note. With shuffle, avoidFirst keeps the previous round's
 * last song from opening the new round when more than one song exists.
 */
function radioBuildQueue(entries, opts) {
  const o = opts || {};
  const station = o.station || "all";
  const random = typeof o.rng === "function" ? o.rng : Math.random;
  const shuffle = o.shuffle !== false;

  let list = [];
  for (const e of entries || []) {
    if (!e || !e.kind || !e.id) continue;
    list.push({
      kind: e.kind,
      id: e.id,
      path: String(e.sourcePath || e.source || e.path || ""),
      category: e.category,
    });
  }

  if (station === "note") {
    if (o.notePath) list = list.filter((e) => e.path === o.notePath);
  } else if (station.startsWith("cat:")) {
    const cat = station.slice(4);
    list = list.filter((e) => e.category === cat);
  }

  // Array.prototype.sort is stable, so songs keep their order inside a note.
  list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const seen = new Set();
  let out = [];
  for (const e of list) {
    const key = radioSongKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: e.kind, id: e.id, source: e.path, sourcePath: e.path });
  }

  if (shuffle) {
    out = radioShuffle(out, random);
    const avoid = o.avoidFirst
      ? (typeof o.avoidFirst === "string" ? o.avoidFirst : radioSongKey(o.avoidFirst))
      : "";
    if (avoid && out.length > 1 && radioSongKey(out[0]) === avoid) {
      const j = 1 + Math.floor(random() * (out.length - 1));
      const tmp = out[0];
      out[0] = out[j];
      out[j] = tmp;
    }
  }
  return out;
}

// Script injected into the Spotify embed page. It reports media events through
// console.log (read by the dock via the webview console-message event), exposes a
// play/pause click, and starts playback shortly after load when asked to.
function radioInjectedScript(selectors, autoplay) {
  if (window.__azurRadioInstalled) return;
  window.__azurRadioInstalled = true;
  var lastTick = 0;
  function send(name, el) {
    try {
      console.log("azur-radio:" + JSON.stringify({ e: name, t: el.currentTime, d: el.duration }));
    } catch (err) { /* ignore */ }
  }
  ["play", "pause", "ended", "timeupdate", "loadedmetadata"].forEach(function (name) {
    // Media events do not bubble, so listen in the capture phase.
    document.addEventListener(name, function (ev) {
      var el = ev.target;
      if (!el || (el.tagName !== "AUDIO" && el.tagName !== "VIDEO")) return;
      if (name === "timeupdate") {
        var now = Date.now();
        if (now - lastTick < 1000) return;
        lastTick = now;
      }
      send(name, el);
    }, true);
  });
  function findButton() {
    for (var i = 0; i < selectors.length; i++) {
      var b = document.querySelector(selectors[i]);
      if (b) return b;
    }
    return null;
  }
  window.__azurRadioToggle = function () {
    var b = findButton();
    if (!b) return false;
    b.click();
    return true;
  };
  if (autoplay) {
    setTimeout(function () {
      var media = document.querySelectorAll("audio,video");
      var playing = false;
      for (var i = 0; i < media.length; i++) {
        if (!media[i].paused) playing = true;
      }
      if (!playing) window.__azurRadioToggle();
    }, 1200);
  }
}

function radioInjectCode(autoplay) {
  return "(" + radioInjectedScript.toString() + ")(" + JSON.stringify(RADIO_PLAY_SELECTORS) + "," + (autoplay ? "true" : "false") + ")";
}

// One place that makes a Spotify player view. On desktop it is an Electron
// <webview> with its own saved cookie jar, so a Spotify login is remembered and
// the player runs in its own process. On mobile, or when webviews are missing, it
// falls back to a plain iframe.
const AZUR_SPOTIFY_PARTITION = "persist:lorebook-spotify";
function azurSpotifyView(src, height) {
  const hasWebview = typeof window !== "undefined" && !!(window.process && window.process.versions && window.process.versions.electron);
  let view;
  if (hasWebview) {
    view = document.createElement("webview");
    view.setAttribute("partition", AZUR_SPOTIFY_PARTITION);
    view.setAttribute("webpreferences", "autoplayPolicy=no-user-gesture-required");
    view.setAttribute("allowpopups", "");
    view.style.display = "block";
    view.style.width = "100%";
    view.style.height = height + "px";
  } else {
    view = document.createElement("iframe");
    view.setAttribute("width", "100%");
    view.setAttribute("height", String(height));
    view.setAttribute("allow", "encrypted-media; autoplay");
    view.style.border = "0";
  }
  view.setAttribute("src", src);
  view.dataset.azurWebview = hasWebview ? "1" : "";
  return view;
}
function azurSetSpotifyViewHeight(view, height) {
  if (view.dataset.azurWebview) view.style.height = height + "px";
  else view.setAttribute("height", String(height));
}

// ---------- Spotify app engine: pure helpers ----------

const RADIO_APP_REDIRECT = "obsidian://lorebook-spotify";
const RADIO_APP_SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing";
const RADIO_APP_WINDOW = 100;

/** Random PKCE code verifier, 64 characters from the unreserved set. */
function radioPkceVerifier() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = new Uint8Array(64);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

/** base64url(SHA-256(verifier)), as the PKCE S256 method asks. */
async function radioPkceChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  let bin = "";
  for (let i = 0; i < digest.length; i++) bin += String.fromCharCode(digest[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The Spotify URI of a song: spotify:track:ID and so on. */
function radioSpotifyUri(song) {
  return "spotify:" + song.kind + ":" + song.id;
}

/**
 * The body of PUT /me/player/play for a queue. Tracks and episodes go out as a
 * window of up to `max` uris starting at `index`. Albums, playlists, shows and
 * artists play on their own as a context.
 */
function radioBuildPlayBody(queue, index, max) {
  const cur = queue[index];
  if (!cur) return null;
  if (cur.kind !== "track" && cur.kind !== "episode") return { context_uri: radioSpotifyUri(cur) };
  const uris = [];
  for (let i = index; i < queue.length && uris.length < (max || RADIO_APP_WINDOW); i++) {
    const s = queue[i];
    if (s.kind === "track" || s.kind === "episode") uris.push(radioSpotifyUri(s));
  }
  return { uris };
}

/** The `reason` of a Spotify API error body, e.g. NO_ACTIVE_DEVICE or PREMIUM_REQUIRED. */
function radioParseApiReason(json) {
  if (!json || typeof json !== "object") return "";
  const err = json.error;
  if (err && typeof err === "object" && typeof err.reason === "string") return err.reason;
  return "";
}

function azurRadio(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  const state = {
    disposed: false,
    open: false,
    mini: plugin.settings.radioMini === true,
    station: typeof plugin.settings.radioStation === "string" ? plugin.settings.radioStation : "",
    shuffle: plugin.settings.radioShuffle !== false,
    index: new Map(), // path -> { file, songs }
    indexed: false,
    indexing: false,
    indexPromise: null,
    queue: [],
    pos: -1,
    current: null, // { kind, id, source, sourcePath }
    playing: false,
    position: 0,
    duration: 0,
    showPlayer: false,
    login: false,
    ready: false, // webview dom-ready seen at least once
    autoplay: false, // autoplay flag for the next injection
    lastEnded: 0,
    upOpen: false,
    noteHasSongs: false,
    qseq: 0,
    bseq: 0,
    dock: null,
    view: null,
    webview: false,
    els: {},
    statusEl: null,
    timers: { save: null, render: null, note: null, index: null, poll: null, tick: null },
    appSeq: 0, // newest play request of the Spotify app engine
    appStart: 0, // queue index where the window sent to Spotify starts
    appLoaded: false, // the Spotify app holds our queue
    pkce: "",
    pending: new Set(),
    thumbs: new Map(), // public url -> data url
    metaSeen: new Set(),
    oembedTried: new Set(),
    metaQueue: [],
    metaActive: 0,
  };

  function fail(where, err) {
    console.error("Lorebook Radio: " + where, err);
  }

  // Wraps a handler so an error or a rejected promise is logged, never thrown.
  function safe(fn, where) {
    return function () {
      try {
        const r = fn.apply(null, arguments);
        if (r && typeof r.catch === "function") r.catch((e) => fail(where || "handler failed", e));
      } catch (e) {
        fail(where || "handler failed", e);
      }
    };
  }

  function activeFile() {
    const file = app.workspace.getActiveFile();
    return file && file.extension === "md" ? file : null;
  }

  function excludedFolders() {
    return CFG.excludedFolders;
  }

  // ---------- settings ----------

  function flushSave() {
    Promise.resolve()
      .then(() => plugin.saveSettings())
      .catch((e) => fail("could not save settings", e));
  }

  function saveSoon() {
    if (state.disposed) return;
    if (state.timers.save) clearTimeout(state.timers.save);
    state.timers.save = setTimeout(() => {
      state.timers.save = null;
      flushSave();
    }, 2000);
  }

  function persistOpen(open) {
    if (plugin.settings.radio !== true) return;
    plugin.settings.radioOpen = open;
    saveSoon();
  }

  function songCache() {
    if (!plugin.settings.songCache || typeof plugin.settings.songCache !== "object") plugin.settings.songCache = {};
    return plugin.settings.songCache;
  }

  // ---------- song data: titles and covers ----------

  function cachedMeta(song) {
    const c = plugin.settings.songCache;
    return (c && song && c[radioPublicUrl(song)]) || null;
  }

  function titleOf(song) {
    const m = cachedMeta(song);
    return m && m.title ? String(m.title) : "Song";
  }

  function thumbOf(song) {
    return song ? state.thumbs.get(radioPublicUrl(song)) || "" : "";
  }

  function categoryOfPath(path) {
    try {
      const rec = state.index.get(path);
      const file = rec ? rec.file : app.vault.getAbstractFileByPath(path);
      if (!file) return "";
      const cache = app.metadataCache.getFileCache(file);
      return radioCategory(cache && cache.frontmatter && cache.frontmatter.category);
    } catch (e) {
      return "";
    }
  }

  function pumpMeta() {
    while (!state.disposed && state.metaActive < 2 && state.metaQueue.length) {
      const job = state.metaQueue.shift();
      state.metaActive++;
      job()
        .catch((e) => fail("song info failed", e))
        .finally(() => {
          state.metaActive--;
          pumpMeta();
        });
    }
  }

  function arrayBufferToBase64(buf) {
    if (typeof obsidian.arrayBufferToBase64 === "function") return obsidian.arrayBufferToBase64(buf);
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function loadMeta(song, wantThumb) {
    const url = radioPublicUrl(song);
    const store = songCache();
    let entry = store[url];
    if ((!entry || !entry.title || (wantThumb && !entry.thumb)) && !state.oembedTried.has(url)) {
      state.oembedTried.add(url);
      const res = await obsidian.requestUrl({
        url: "https://open.spotify.com/oembed?url=" + encodeURIComponent(url),
        throw: false,
      });
      if (res && res.status === 200) {
        let data = null;
        try {
          data = res.json;
        } catch (e) {
          data = null;
        }
        if (data && typeof data.title === "string" && data.title) {
          entry = Object.assign({}, entry, {
            title: data.title,
            thumb: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
          });
          store[url] = entry;
          saveSoon();
        }
      }
    }
    if (wantThumb && entry && entry.thumb && !state.thumbs.has(url) && !state.disposed) {
      // Obsidian's CSP blocks remote images, so the cover becomes a data url.
      const res = await obsidian.requestUrl({ url: entry.thumb, throw: false });
      if (res && res.status === 200 && res.arrayBuffer) {
        let mime = "image/jpeg";
        const headers = res.headers || {};
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === "content-type" && /^image\//i.test(headers[k])) mime = String(headers[k]).split(";")[0];
        }
        if (state.thumbs.size >= 40) state.thumbs.delete(state.thumbs.keys().next().value);
        state.thumbs.set(url, "data:" + mime + ";base64," + arrayBufferToBase64(res.arrayBuffer));
      }
    }
    scheduleRender();
  }

  // Asks for a song's title (and optionally cover). Never blocks; failures only
  // leave the "Song" fallback in place.
  function wantMeta(song, wantThumb) {
    if (state.disposed || !song) return;
    const url = radioPublicUrl(song);
    const key = url + (wantThumb ? "#t" : "");
    if (state.metaSeen.has(key)) return;
    const cached = cachedMeta(song);
    const needText = !cached || !cached.title;
    const needThumb = wantThumb && (!cached || !cached.thumb || !state.thumbs.has(url));
    if (!needText && !needThumb) return;
    state.metaSeen.add(key);
    state.metaQueue.push(() => loadMeta(song, wantThumb));
    pumpMeta();
  }

  // ---------- index ----------

  function mayHaveSongs(file) {
    const cache = app.metadataCache.getFileCache(file);
    if (!cache) return true; // not cached yet: read it to be sure
    const heads = cache.headings;
    if (!heads) return false;
    return heads.some((h) => RADIO_SECTION_NAMES.includes(String(h.heading || "").trim().toLowerCase()));
  }

  async function indexFile(file, fresh) {
    if (!file || file.extension !== "md" || radioExcluded(file.path, excludedFolders())) {
      if (file) state.index.delete(file.path);
      return;
    }
    let text;
    try {
      text = fresh ? await app.vault.read(file) : await app.vault.cachedRead(file);
    } catch (e) {
      fail("could not read " + file.path, e);
      return;
    }
    const songs = radioParseSongs(azurHideSecretsFor(text, app.metadataCache.getFileCache(file)?.frontmatter));
    if (songs.length) state.index.set(file.path, { file: file, songs: songs });
    else state.index.delete(file.path);
  }

  // a new name on this device or new groups: what was indexed may now be seen differently
  if (plugin.privacyListeners) plugin.privacyListeners.push(() => { state.index.clear(); if (state.indexPromise) { state.indexPromise = null; state.indexed = false; ensureIndexed(); } });

  function ensureIndexed() {
    if (state.indexPromise) return state.indexPromise;
    state.indexing = true;
    state.indexPromise = (async () => {
      const files = app.vault.getMarkdownFiles();
      let n = 0;
      for (const file of files) {
        if (state.disposed) return;
        if (radioExcluded(file.path, excludedFolders())) continue;
        if (!mayHaveSongs(file)) continue;
        await indexFile(file, false);
        // Yield now and then so a large vault never freezes the window.
        if (++n % 40 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      state.indexed = true;
    })()
      .catch((e) => fail("indexing failed", e))
      .finally(() => {
        state.indexing = false;
        onIndexChanged();
      });
    return state.indexPromise;
  }

  function onIndexChanged() {
    scheduleRender();
  }

  function indexEntries() {
    const out = [];
    for (const [path, rec] of state.index) {
      if (!azurPathVisible(path)) continue;
      const category = categoryOfPath(path);
      for (const s of rec.songs) out.push({ kind: s.kind, id: s.id, path: path, category: category });
    }
    return out;
  }

  // Incremental refresh: one timer, only the files that changed.
  function queueIndexPath(path) {
    if (state.disposed || !state.indexPromise) return;
    state.pending.add(path);
    if (state.timers.index) clearTimeout(state.timers.index);
    state.timers.index = setTimeout(() => {
      state.timers.index = null;
      const paths = Array.from(state.pending);
      state.pending.clear();
      (async () => {
        for (const p of paths) {
          if (state.disposed) return;
          const f = app.vault.getAbstractFileByPath(p);
          if (f && f.extension === "md") await indexFile(f, true);
          else state.index.delete(p);
        }
        onIndexChanged();
        refreshNoteDot();
      })().catch((e) => fail("index update failed", e));
    }, 800);
  }

  function onVaultChange(file, oldPath) {
    if (!file) return;
    if (typeof oldPath === "string") queueIndexPath(oldPath);
    if (file.extension === "md") {
      queueIndexPath(file.path);
    } else if (file.extension === undefined) {
      // A folder was removed or renamed: refresh every indexed note under it.
      const prefix = (typeof oldPath === "string" ? oldPath : file.path) + "/";
      for (const p of Array.from(state.index.keys())) {
        if (p.startsWith(prefix)) queueIndexPath(p);
      }
    }
  }

  // ---------- stations and queue ----------

  async function songsOf(file) {
    if (!file) return [];
    try {
      if (!azurPathVisible(file.path)) return [];
      return radioParseSongs(azurHideSecretsFor(await app.vault.cachedRead(file), app.metadataCache.getFileCache(file)?.frontmatter));
    } catch (e) {
      fail("could not read note songs", e);
      return [];
    }
  }

  function stationList() {
    const cats = new Set();
    if (state.indexed) {
      for (const e of indexEntries()) if (e.category) cats.add(e.category);
    }
    const list = [
      { value: "note", label: "This note" },
      { value: "all", label: "All songs" },
    ];
    Array.from(cats).sort((a, b) => a.localeCompare(b)).forEach((c) => list.push({ value: "cat:" + c, label: "Category: " + c }));
    return list;
  }

  function resolveStation() {
    const saved = plugin.settings.radioStation;
    const entries = indexEntries();
    if (typeof saved === "string") {
      if (saved === "note") return "note";
      if (saved === "all" && entries.length) return "all";
      if (saved.startsWith("cat:") && entries.some((e) => e.category === saved.slice(4))) return saved;
    }
    return entries.length ? "all" : "note";
  }

  async function buildQueueNow(avoidFirst) {
    let entries = [];
    let notePath;
    if (state.station === "note") {
      const file = activeFile();
      notePath = file ? file.path : undefined;
      const cat = file ? categoryOfPath(file.path) : "";
      entries = (await songsOf(file)).map((s) => ({ kind: s.kind, id: s.id, path: file.path, category: cat }));
    } else {
      await ensureIndexed();
      entries = indexEntries();
    }
    return radioBuildQueue(entries, {
      station: state.station,
      shuffle: state.shuffle,
      rng: Math.random,
      avoidFirst: avoidFirst,
      notePath: notePath,
    });
  }

  // Builds the queue for the current station and plays its first song.
  async function startStation(autoplay) {
    const token = ++state.qseq;
    const q = await buildQueueNow(null);
    if (token !== state.qseq || state.disposed) return false;
    if (!q.length) {
      renderAll();
      return false;
    }
    state.queue = q;
    state.pos = 0;
    state.current = q[0];
    loadCurrent(autoplay);
    return true;
  }

  async function setStation(value, persist) {
    const prev = state.station;
    state.station = value;
    const ok = await startStation(true);
    if (!ok) {
      state.station = prev;
      new obsidian.Notice("Radio: no songs found for that station.");
      renderStations();
      return;
    }
    if (persist) {
      plugin.settings.radioStation = value;
      saveSoon();
    }
    renderAll();
  }

  async function setShuffle(on) {
    state.shuffle = !!on;
    plugin.settings.radioShuffle = state.shuffle;
    saveSoon();
    const cur = state.current;
    if (cur) {
      const q = await buildQueueNow(null);
      const i = q.findIndex((s) => radioSameSong(s, cur));
      if (state.shuffle) {
        // Keep the playing song first and reorder the rest.
        if (i >= 0) q.splice(i, 1);
        q.unshift(cur);
        state.queue = q;
        state.pos = 0;
      } else if (i >= 0) {
        state.queue = q;
        state.pos = i;
      } else {
        q.unshift(cur);
        state.queue = q;
        state.pos = 0;
      }
    }
    renderAll();
  }

  async function goNext(autoplay) {
    if (!state.queue.length || state.pos < 0) {
      await startStation(true);
      return;
    }
    if (state.pos + 1 < state.queue.length) {
      state.pos++;
    } else {
      // Loop: rebuild (reshuffled) and avoid opening with the song that just played.
      const last = state.current;
      let q = await buildQueueNow(last);
      if (!q.length) {
        q = radioBuildQueue(
          state.queue.map((s) => ({ kind: s.kind, id: s.id, path: s.sourcePath })),
          { station: "all", shuffle: state.shuffle, rng: Math.random, avoidFirst: last }
        );
      }
      if (!q.length) return;
      state.queue = q;
      state.pos = 0;
    }
    state.current = state.queue[state.pos];
    loadCurrent(autoplay !== false);
  }

  function goPrevious() {
    if (!state.queue.length || state.pos < 0) {
      startStation(true).catch((e) => fail("start failed", e));
      return;
    }
    // Like a CD player: late in a song, Previous restarts it first.
    if (state.pos > 0 && !(state.position > 3)) state.pos--;
    state.current = state.queue[state.pos];
    loadCurrent(true);
  }

  function jumpTo(index) {
    if (index < 0 || index >= state.queue.length) return;
    state.pos = index;
    state.current = state.queue[index];
    loadCurrent(true);
  }

  // ---------- engine ----------

  function execView(code) {
    if (!state.webview || !state.view || !state.ready) return Promise.resolve(undefined);
    try {
      return Promise.resolve(state.view.executeJavaScript(code)).catch(() => undefined);
    } catch (e) {
      return Promise.resolve(undefined);
    }
  }

  function navigate(url) {
    const v = state.view;
    if (!v) return;
    if (state.webview && state.ready) {
      try {
        const p = v.loadURL(url);
        if (p && typeof p.catch === "function") p.catch(() => {});
        return;
      } catch (e) {
        // fall through to the src attribute
      }
    }
    v.setAttribute("src", url);
  }

  function loadCurrent(autoplay) {
    const song = state.current;
    if (!song) return;
    if (appMode()) {
      // The Spotify app plays it; this panel is the remote control.
      state.position = 0;
      state.duration = 0;
      if (autoplay) state.playing = true;
      wantMeta(song, true);
      renderAll();
      appPlayCurrent(!!autoplay).catch((e) => fail("play failed", e));
      if (!autoplay) appPollSoon(600);
      return;
    }
    if (!state.view) return;
    state.autoplay = !!autoplay;
    state.playing = false;
    state.position = 0;
    state.duration = 0;
    wantMeta(song, true);
    if (!state.login) navigate(radioEmbedUrl(song));
    renderAll();
  }

  function setPlaying(p) {
    if (state.playing === p) return;
    state.playing = p;
    renderPlayState();
    renderStatus();
  }

  function onEnded() {
    const now = Date.now();
    if (now - state.lastEnded < 3000) return; // ignore a second ended right after
    state.lastEnded = now;
    const cur = state.current;
    if (!cur || (cur.kind !== "track" && cur.kind !== "episode")) return;
    goNext(true).catch((e) => fail("advance failed", e));
  }

  function onConsole(ev) {
    const msg = ev && typeof ev.message === "string" ? ev.message : "";
    if (msg.lastIndexOf("azur-radio:", 0) !== 0) return;
    if (state.login) return;
    let data;
    try {
      data = JSON.parse(msg.slice("azur-radio:".length));
    } catch (e) {
      return;
    }
    if (!data) return;
    const t = Number(data.t);
    const d = Number(data.d);
    if (isFinite(t)) state.position = t;
    if (isFinite(d) && d > 0) state.duration = d;
    if (data.e === "play") setPlaying(true);
    else if (data.e === "pause") setPlaying(false);
    else if (data.e === "ended") {
      setPlaying(false);
      onEnded();
    }
    renderProgress();
  }

  function finishLogin() {
    state.login = false;
    applyViewMode();
    renderButtons();
  }

  function onDomReady() {
    state.ready = true;
    const view = state.view;
    if (!view) return;
    let url = "";
    try {
      url = String(view.getURL());
    } catch (e) {
      url = "";
    }
    const isEmbed = url.indexOf("https://open.spotify.com/embed/") === 0;
    if (state.login) {
      // While the login page is shown: no injection, no auto advance.
      if (isEmbed) {
        finishLogin();
        state.autoplay = true;
      } else if (url.indexOf("https://open.spotify.com/") === 0) {
        finishLogin();
        if (state.current) {
          state.autoplay = true;
          navigate(radioEmbedUrl(state.current));
        }
        return;
      } else {
        return;
      }
    } else if (!isEmbed) {
      return;
    }
    const code = radioInjectCode(state.autoplay);
    try {
      Promise.resolve(view.executeJavaScript(code)).catch(() => {});
    } catch (e) {
      fail("inject failed", e);
    }
  }

  async function togglePlay() {
    if (!state.open) {
      await setOpen(true, false, true);
      return;
    }
    if (!state.current) {
      await startStation(true);
      return;
    }
    if (appMode()) {
      await appToggle();
      return;
    }
    if (!state.webview || state.login) return;
    const ok = await execView("!!(window.__azurRadioToggle && window.__azurRadioToggle())");
    if (ok !== true) {
      new obsidian.Notice("Radio: could not find the play button yet. Try Show player and press play there.");
    }
  }

  // Spotify login: the same view goes to Spotify's own login page and, once the
  // user is signed in, on to the player. The login lives in the view's own cookie
  // jar. Full tracks also need Widevine support in the Obsidian build.
  async function radioLogin() {
    if (appMode()) {
      new obsidian.Notice("Radio: the Spotify app is already connected, so no login is needed here.");
      return;
    }
    if (!state.open) await setOpen(true, false, false);
    if (!state.view) return;
    if (!state.webview) {
      new obsidian.Notice("Spotify login needs the desktop app.");
      return;
    }
    if (state.login) {
      // Second press cancels the login and returns to the player.
      finishLogin();
      if (state.current) loadCurrent(false);
      return;
    }
    state.login = true;
    state.playing = false;
    if (state.mini) setMini(false);
    const target = state.current ? radioEmbedUrl(state.current) : "https://open.spotify.com/";
    applyViewMode();
    renderAll();
    navigate("https://accounts.spotify.com/en/login?continue=" + encodeURIComponent(target));
    new obsidian.Notice("Sign in to Spotify in the radio panel. It hides again once the player loads.");
  }
  plugin.radioLogin = radioLogin;

  // Plays one song now, from a song card in a note. The radio opens if it is
  // closed. If the song is in the current queue the radio jumps to it, otherwise
  // the song goes to the front of the queue and the rest follows.
  async function playSong(song, sourcePath) {
    if (!song || !song.id) return;
    if (!state.open) await setOpen(true, false, false);
    if (!state.queue.length) {
      try {
        state.queue = await buildQueueNow(null);
      } catch (e) {
        state.queue = [];
      }
    }
    const q = state.queue.slice();
    const i = q.findIndex((s) => radioSameSong(s, song));
    if (i >= 0) {
      state.queue = q;
      state.pos = i;
      state.current = q[i];
    } else {
      const item = { kind: song.kind, id: song.id, source: sourcePath || "", sourcePath: sourcePath || "" };
      state.queue = [item].concat(q);
      state.pos = 0;
      state.current = item;
    }
    loadCurrent(true);
  }
  plugin.radioPlaySong = playSong;

  // ---------- Spotify app engine ----------
  // Controls the user's own Spotify app through the Spotify Web API. Obsidian has
  // no Widevine, so full tracks cannot play in the Preview engine; here the sound
  // comes from the Spotify app, and this panel is only the remote control.
  // Needs Spotify Premium (the API refuses playback control otherwise).

  function appSettings() {
    return plugin.settings;
  }

  function spotifyConnected() {
    const a = appSettings().spotifyAuth;
    return !!(a && a.refresh);
  }

  function appMode() {
    return appSettings().radioEngine !== "preview" && spotifyConnected();
  }

  function openExternal(url) {
    try {
      const electron = window.require && window.require("electron");
      if (electron && electron.shell) {
        electron.shell.openExternal(url);
        return;
      }
    } catch (e) {
      // fall through
    }
    window.open(url);
  }

  async function tokenRequest(params) {
    const res = await obsidian.requestUrl({
      url: "https://accounts.spotify.com/api/token",
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams(params).toString(),
      throw: false,
    });
    return { status: res.status, json: res.json };
  }

  function storeTokens(json, keepRefresh) {
    const prev = appSettings().spotifyAuth || {};
    appSettings().spotifyAuth = {
      access: json.access_token,
      refresh: json.refresh_token || keepRefresh || prev.refresh || "",
      expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    };
    saveSoon();
  }

  async function ensureToken() {
    const a = appSettings().spotifyAuth;
    if (!a || !a.refresh) return "";
    if (a.access && a.expires - Date.now() > 60000) return a.access;
    const r = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: a.refresh,
      client_id: appSettings().spotifyClientId || "",
    });
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      if (r.status === 400 || r.status === 401) {
        appSettings().spotifyAuth = null;
        saveSoon();
        new obsidian.Notice("Radio: the Spotify connection ended. Connect again in the plugin settings.");
        rebuildForEngine();
      }
      return "";
    }
    storeTokens(r.json, a.refresh);
    return appSettings().spotifyAuth.access;
  }

  // One API call with the bearer token. Refreshes once on 401 and waits once on 429.
  async function spotifyApi(method, path, opts) {
    const o = opts || {};
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await ensureToken();
      if (!token) return { status: 0, json: null };
      let url = "https://api.spotify.com/v1" + path;
      if (o.query) url += "?" + new URLSearchParams(o.query).toString();
      const req = { url, method, headers: { Authorization: "Bearer " + token }, throw: false };
      if (o.body !== undefined) {
        req.contentType = "application/json";
        req.body = JSON.stringify(o.body);
      }
      const res = await obsidian.requestUrl(req);
      if (res.status === 401 && attempt === 0) {
        const a = appSettings().spotifyAuth;
        if (a) a.expires = 0;
        continue;
      }
      if (res.status === 429 && attempt === 0) {
        const wait = Math.min(5, Number(res.headers && res.headers["retry-after"]) || 1);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      let json = null;
      try {
        json = res.text ? res.json : null;
      } catch (e) {
        json = null;
      }
      return { status: res.status, json };
    }
    return { status: 0, json: null };
  }

  async function connectSpotify() {
    const clientId = (appSettings().spotifyClientId || "").trim();
    if (!clientId) {
      new obsidian.Notice("Radio: paste your Spotify Client ID in the plugin settings first.");
      return;
    }
    const verifier = radioPkceVerifier();
    try {
      window.localStorage.setItem("azur-spotify-verifier", verifier);
    } catch (e) {
      // memory only
    }
    state.pkce = verifier;
    const challenge = await radioPkceChallenge(verifier);
    const url = "https://accounts.spotify.com/authorize?" + new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: RADIO_APP_REDIRECT,
      code_challenge_method: "S256",
      code_challenge: challenge,
      scope: RADIO_APP_SCOPES,
    }).toString();
    openExternal(url);
    new obsidian.Notice("Radio: approve access in your browser. Obsidian will take you back.");
  }

  async function onSpotifyRedirect(params) {
    let verifier = state.pkce;
    if (!verifier) {
      try {
        verifier = window.localStorage.getItem("azur-spotify-verifier") || "";
      } catch (e) {
        verifier = "";
      }
    }
    if (!params || !params.code || !verifier) {
      new obsidian.Notice("Radio: Spotify did not return a code. Try Connect again.");
      return;
    }
    const r = await tokenRequest({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: RADIO_APP_REDIRECT,
      client_id: (appSettings().spotifyClientId || "").trim(),
      code_verifier: verifier,
    });
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      new obsidian.Notice("Radio: Spotify refused the connection. Check the Client ID and the redirect address.");
      return;
    }
    storeTokens(r.json, "");
    state.pkce = "";
    try {
      window.localStorage.removeItem("azur-spotify-verifier");
    } catch (e) {
      // ignore
    }
    appSettings().radioEngine = "app";
    saveSoon();
    new obsidian.Notice("Radio: Spotify connected.");
    rebuildForEngine();
  }

  function disconnectSpotify() {
    appSettings().spotifyAuth = null;
    appSettings().radioEngine = "preview";
    saveSoon();
    appPollStop();
    new obsidian.Notice("Radio: Spotify disconnected.");
    rebuildForEngine();
  }

  plugin.connectSpotify = connectSpotify;
  plugin.disconnectSpotify = disconnectSpotify;
  plugin.spotifyConnected = spotifyConnected;
  try {
    plugin.registerObsidianProtocolHandler("lorebook-spotify", safe(onSpotifyRedirect, "spotify redirect failed"));
  } catch (e) {
    fail("could not register the Spotify redirect handler", e);
  }

  // Switch engines: rebuild the dock so the webview exists only in Preview.
  function rebuildForEngine() {
    if (state.disposed) return;
    appPollStop();
    const wasOpen = state.open;
    if (state.dock) destroyDock();
    if (wasOpen) {
      buildDock();
      renderAll();
      if (appMode()) appPollStart();
      else if (state.current) loadCurrent(false);
    }
  }

  async function setEngine(engine) {
    if (engine === "app" && !spotifyConnected()) {
      new obsidian.Notice("Radio: connect Spotify in the plugin settings to use the Spotify app.");
      return;
    }
    appSettings().radioEngine = engine;
    saveSoon();
    rebuildForEngine();
  }

  // ----- device handling and playback -----

  async function findDevice() {
    const r = await spotifyApi("GET", "/me/player/devices");
    const list = r.json && Array.isArray(r.json.devices) ? r.json.devices : [];
    const usable = list.filter((d) => !d.is_restricted);
    return usable.find((d) => d.is_active) || usable.find((d) => d.type === "Computer") || usable[0] || null;
  }

  function handlePlayError(res) {
    const reason = radioParseApiReason(res.json);
    if (res.status === 403 && reason === "PREMIUM_REQUIRED") {
      new obsidian.Notice("Radio: Spotify Premium is needed to control playback. Using Preview instead.");
      appSettings().radioEngine = "preview";
      saveSoon();
      rebuildForEngine();
      return true;
    }
    return false;
  }

  // Sends the queue (from the current song) to the Spotify app.
  async function appPlayCurrent(autoplay) {
    const seq = ++state.appSeq;
    const body = radioBuildPlayBody(state.queue, state.pos, RADIO_APP_WINDOW);
    if (!body) return;
    state.appStart = state.pos;
    if (autoplay === false) {
      // Not asked to start sound: only make sure the queue is ready on the next play.
      state.appLoaded = false;
      return;
    }
    let res = await spotifyApi("PUT", "/me/player/play", { body });
    if (seq !== state.appSeq) return;
    if (res.status === 404 && radioParseApiReason(res.json) === "NO_ACTIVE_DEVICE") {
      const dev = await findDevice();
      if (!dev) {
        new obsidian.Notice("Radio: open the Spotify app on this computer once, then press play again.");
        return;
      }
      await spotifyApi("PUT", "/me/player", { body: { device_ids: [dev.id], play: false } });
      res = await spotifyApi("PUT", "/me/player/play", { query: { device_id: dev.id }, body });
      if (seq !== state.appSeq) return;
    }
    if (res.status >= 400) {
      if (!handlePlayError(res)) new obsidian.Notice("Radio: Spotify could not start playback (" + res.status + ").");
      return;
    }
    state.appLoaded = true;
    state.playing = true;
    renderPlayState();
    renderStatus();
    // The queue is already shuffled here, so Spotify must not shuffle again, and
    // repeat keeps the window looping.
    await spotifyApi("PUT", "/me/player/shuffle", { query: { state: "false" } });
    await spotifyApi("PUT", "/me/player/repeat", { query: { state: "context" } });
    appPollSoon(900);
  }

  async function appToggle() {
    if (!state.current) {
      await startStation(true);
      return;
    }
    if (!state.appLoaded) {
      await appPlayCurrent(true);
      return;
    }
    const wasPlaying = state.playing;
    state.playing = !wasPlaying;
    renderPlayState();
    renderStatus();
    const res = await spotifyApi("PUT", wasPlaying ? "/me/player/pause" : "/me/player/play");
    if (res.status >= 400 && !handlePlayError(res)) {
      state.playing = wasPlaying;
      renderPlayState();
      renderStatus();
    }
    appPollSoon(700);
  }

  // ----- state polling: chained timeouts, only while the dock is open -----

  function appPollStop() {
    if (state.timers.poll) clearTimeout(state.timers.poll);
    state.timers.poll = null;
    if (state.timers.tick) clearTimeout(state.timers.tick);
    state.timers.tick = null;
  }

  function appPollStart() {
    appPollSoon(800);
  }

  function appPollSoon(ms) {
    if (state.disposed || !state.open || !appMode()) return;
    if (state.timers.poll) clearTimeout(state.timers.poll);
    state.timers.poll = setTimeout(safe(appPoll, "poll failed"), ms);
  }

  function appTick() {
    state.timers.tick = null;
    if (state.disposed || !state.open || !state.playing || !appMode()) return;
    if (state.dock && state.dock.dataset.state !== "mini") {
      state.position += 1;
      renderProgress();
    }
    state.timers.tick = setTimeout(appTick, 1000);
  }

  async function appPoll() {
    state.timers.poll = null;
    if (state.disposed || !state.open || !appMode()) return;
    const res = await spotifyApi("GET", "/me/player");
    if (state.disposed || !state.open || !appMode()) return;
    const data = res.status === 200 ? res.json : null;
    if (data && data.item) {
      const id = data.item.id;
      let j = state.queue.findIndex((s, i) => s.id === id && i >= Math.max(0, state.pos - 1));
      if (j < 0) j = state.queue.findIndex((s) => s.id === id);
      if (j >= 0 && j !== state.pos) {
        state.pos = j;
        state.current = state.queue[j];
        wantMeta(state.current, true);
        renderAll();
        // a long queue is sent in windows: send the next one before this one runs out
        if (state.pos - state.appStart >= RADIO_APP_WINDOW - 10) appPlayCurrent(true).catch((e) => fail("window failed", e));
      }
      state.duration = (Number(data.item.duration_ms) || 0) / 1000;
      state.position = (Number(data.progress_ms) || 0) / 1000;
      state.playing = !!data.is_playing;
      state.appLoaded = true;
      renderPlayState();
      renderProgress();
      renderStatus();
      if (state.playing && !state.timers.tick) state.timers.tick = setTimeout(appTick, 1000);
    } else if (data === null && res.status === 204) {
      state.playing = false;
      renderPlayState();
      renderStatus();
    }
    appPollSoon(state.playing ? 4000 : 12000);
  }

  function openInSpotify() {
    const song = state.current;
    if (!song) return;
    openExternal(radioSpotifyUri(song));
  }

  // ---------- DOM helpers ----------

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function setIconOnce(el, name) {
    if (!el || el.dataset.icon === name) return;
    el.dataset.icon = name;
    obsidian.setIcon(el, name);
  }

  function makeBtn(icon, label, onClick, cls) {
    const b = h("button", "azur-radio-btn" + (cls ? " " + cls : ""));
    b.type = "button";
    b.setAttribute("aria-label", label);
    setIconOnce(b, icon);
    b.addEventListener("click", safe(onClick, label + " failed"));
    return b;
  }

  function setLabel(btn, label) {
    if (btn && btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
  }

  function setCover(box, url) {
    if (!box) return;
    const img = box.querySelector("img");
    if (box.dataset.url === url) return;
    box.dataset.url = url;
    box.classList.toggle("has-img", !!url);
    if (img) {
      if (url) img.setAttribute("src", url);
      else img.removeAttribute("src");
    }
  }

  function makeCover(cls) {
    const box = h("div", "azur-radio-cover " + cls);
    const ph = h("span", "azur-radio-cover-ph");
    setIconOnce(ph, "music");
    const img = h("img", "azur-radio-img");
    img.alt = "";
    box.append(ph, img);
    return box;
  }

  // ---------- dock ----------

  // The dock can be dragged by its header or mini strip, and the drop point
  // is kept in plugin.settings.radioPos. Controls inside them never start a drag.
  const DOCK_NO_DRAG = "button, select, a, input, [role='progressbar']";

  function dockGripHit(target) {
    if (!target || typeof target.closest !== "function") return false;
    if (target.closest(DOCK_NO_DRAG)) return false;
    return !!target.closest(".azur-radio-head, .azur-radio-mini");
  }

  function setDockXY(dock, x, y) {
    dock.style.left = x + "px";
    dock.style.top = y + "px";
    dock.style.right = "auto";
    dock.style.bottom = "auto";
  }

  // Keeps a left/top pair inside the window. A panel bigger than the window pins to 0.
  function clampDockXY(dock, x, y) {
    const maxX = Math.max(0, window.innerWidth - (dock.offsetWidth || 0));
    const maxY = Math.max(0, window.innerHeight - (dock.offsetHeight || 0));
    return {
      x: Math.round(Math.min(Math.max(0, x), maxX)),
      y: Math.round(Math.min(Math.max(0, y), maxY)),
    };
  }

  function applyDockPos() {
    const dock = state.dock;
    const pos = plugin.settings.radioPos;
    if (!dock || !pos || document.body.classList.contains("is-phone")) return;
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
    const p = clampDockXY(dock, pos.x, pos.y);
    setDockXY(dock, p.x, p.y);
  }

  function resetDockPos() {
    const dock = state.dock;
    if (dock) {
      dock.style.left = "";
      dock.style.top = "";
      dock.style.right = "";
      dock.style.bottom = "";
    }
    plugin.settings.radioPos = null;
    saveSoon();
  }

  function makeDockDraggable(dock) {
    dock.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || document.body.classList.contains("is-phone")) return;
      if (!dockGripHit(ev.target)) return;
      const rect = dock.getBoundingClientRect();
      const offX = ev.clientX - rect.left;
      const offY = ev.clientY - rect.top;
      const startX = ev.clientX;
      const startY = ev.clientY;
      let dragging = false;
      let lastX = 0;
      let lastY = 0;

      const onMove = (e) => {
        if (!dragging) {
          if (Math.hypot(e.clientX - startX, e.clientY - startY) <= 4) return;
          dragging = true;
          dock.classList.add("is-dragging");
        }
        const p = clampDockXY(dock, e.clientX - offX, e.clientY - offY);
        lastX = p.x;
        lastY = p.y;
        setDockXY(dock, p.x, p.y);
      };
      const onEnd = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
        if (!dragging) return;
        dock.classList.remove("is-dragging");
        plugin.settings.radioPos = { x: lastX, y: lastY };
        saveSoon();
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });

    dock.addEventListener("dblclick", (ev) => {
      if (document.body.classList.contains("is-phone")) return;
      if (dockGripHit(ev.target)) resetDockPos();
    });
  }

  function buildDock() {
    if (state.dock) return;
    const els = {};
    state.els = els;

    const dock = h("div", "azur-radio");
    dock.setAttribute("role", "region");
    dock.setAttribute("aria-label", "Radio");
    dock.dataset.state = state.mini ? "mini" : "full";

    // The player view exists only in the Preview engine. In Spotify app mode
    // there is no web page at all, which saves a whole browser process.
    const appModeNow = appMode();
    dock.dataset.engine = appModeNow ? "app" : "preview";
    let view = null;
    if (appModeNow) {
      state.view = null;
      state.webview = false;
    } else {
      view = azurSpotifyView("about:blank", 1);
      view.classList.add("azur-radio-view");
      view.setAttribute("title", "Spotify player");
      state.view = view;
      state.webview = !!view.dataset.azurWebview;
      if (!state.webview) dock.classList.add("is-embed");
    }
    state.ready = false;

    // Mini strip.
    const mini = h("div", "azur-radio-mini");
    els.miniCover = makeCover("azur-radio-cover-mini");
    els.miniTitle = h("span", "azur-radio-mini-title", "Radio");
    els.miniPlay = makeBtn("play", "Play", togglePlay, "azur-radio-engine");
    els.miniNext = makeBtn("skip-forward", "Next song", () => goNext(true), "azur-radio-engine");
    els.miniExpand = makeBtn("chevron-up", "Expand radio", () => setMini(false), "azur-radio-collapse");
    mini.append(els.miniCover, els.miniTitle, els.miniPlay, els.miniNext, els.miniExpand);

    // Expanded layout.
    const full = h("div", "azur-radio-full");

    const head = h("div", "azur-radio-head");
    head.append(h("span", "azur-radio-label", "Radio"));
    const select = h("select", "azur-radio-select");
    select.setAttribute("aria-label", "Station");
    select.addEventListener("change", safe(() => setStation(select.value, true), "station change failed"));
    els.select = select;
    els.collapse = makeBtn("chevron-down", "Minimise radio", () => setMini(true), "azur-radio-collapse");
    head.append(select, els.collapse);

    const now = h("div", "azur-radio-now");
    els.cover = makeCover("azur-radio-cover-main");
    const info = h("div", "azur-radio-info");
    els.title = h("div", "azur-radio-title", "No song yet");
    els.from = h("div", "azur-radio-from");
    els.fromWord = h("span", "azur-radio-from-word", "from ");
    els.fromLink = h("a", "azur-radio-link");
    els.fromLink.setAttribute("href", "#");
    els.fromLink.addEventListener("click", safe((ev) => {
      ev.preventDefault();
      if (state.current) return openNote(state.current);
    }, "open note failed"));
    els.from.append(els.fromWord, els.fromLink);
    els.cat = h("div", "azur-radio-cat");
    info.append(els.title, els.from, els.cat);
    now.append(els.cover, info);

    const progress = h("div", "azur-radio-progress azur-radio-engine");
    els.elapsed = h("span", "azur-radio-time", "0:00");
    els.bar = h("div", "azur-radio-bar");
    els.bar.setAttribute("role", "progressbar");
    els.bar.setAttribute("aria-label", "Playback position");
    els.bar.setAttribute("aria-valuemin", "0");
    els.bar.setAttribute("aria-valuemax", "100");
    els.bar.setAttribute("aria-valuenow", "0");
    els.fill = h("div", "azur-radio-fill");
    els.bar.appendChild(els.fill);
    els.total = h("span", "azur-radio-time azur-radio-time-total", "0:00");
    progress.append(els.elapsed, els.bar, els.total);

    const transport = h("div", "azur-radio-transport");
    const left = h("div", "azur-radio-tgroup azur-radio-engine");
    els.prev = makeBtn("skip-back", "Previous song", goPrevious);
    els.play = makeBtn("play", "Play", togglePlay, "azur-radio-btn-play");
    els.next = makeBtn("skip-forward", "Next song", () => goNext(true));
    left.append(els.prev, els.play, els.next);
    const right = h("div", "azur-radio-tgroup azur-radio-tright");
    els.shuffle = makeBtn("shuffle", "Shuffle", () => setShuffle(!state.shuffle));
    els.eye = makeBtn("eye", "Show player", () => {
      state.showPlayer = !state.showPlayer;
      applyViewMode();
      renderButtons();
    }, "azur-radio-engine azur-radio-preview-only");
    els.login = makeBtn("log-in", "Log in to Spotify", radioLogin, "azur-radio-engine azur-radio-preview-only");
    els.external = makeBtn("external-link", "Open this song in the Spotify app", safe(openInSpotify, "open in spotify failed"));
    els.engine = makeBtn("headphones", "Engine", safe(() => setEngine(appMode() ? "preview" : "app"), "engine switch failed"));
    els.close = makeBtn("x", "Close radio", () => setOpen(false, true, false));
    right.append(els.shuffle, els.external, els.engine, els.eye, els.login, els.close);
    transport.append(left, right);

    const up = h("div", "azur-radio-upnext");
    els.disclose = h("button", "azur-radio-disclose");
    els.disclose.type = "button";
    els.discloseIcon = h("span", "azur-radio-disclose-icon");
    setIconOnce(els.discloseIcon, "list-music");
    els.discloseText = h("span", "azur-radio-disclose-text", "Up next");
    els.discloseChevron = h("span", "azur-radio-disclose-chevron");
    setIconOnce(els.discloseChevron, "chevron-down");
    els.disclose.append(els.discloseIcon, els.discloseText, els.discloseChevron);
    els.disclose.addEventListener("click", safe(() => {
      state.upOpen = !state.upOpen;
      renderUpNext();
    }));
    els.list = h("ol", "azur-radio-list");
    els.list.hidden = true;
    up.append(els.disclose, els.list);

    full.append(head, now, progress, transport, up);
    dock.append(mini, full);
    if (view) dock.append(view);

    if (state.webview) {
      view.addEventListener("dom-ready", safe(onDomReady, "dom-ready failed"));
      view.addEventListener("console-message", safe(onConsole, "console message failed"));
    } else if (!appModeNow) {
      // Mobile fallback: iframe only, shown visibly, no remote control.
      state.mini = false;
      dock.dataset.state = "full";
    }

    makeDockDraggable(dock);
    document.body.appendChild(dock);
    state.dock = dock;
    applyDockPos();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => applyDockPos());
    applyViewMode();
  }

  function destroyDock() {
    appPollStop();
    if (state.dock) state.dock.remove();
    state.dock = null;
    state.view = null;
    state.els = {};
    state.ready = false;
    state.playing = false;
    state.login = false;
    state.showPlayer = false;
  }

  function setMini(mini) {
    if (!state.dock || (!state.webview && state.dock.dataset.engine !== "app")) return;
    state.mini = !!mini;
    state.dock.dataset.state = state.mini ? "mini" : "full";
    plugin.settings.radioMini = state.mini;
    saveSoon();
    applyViewMode();
    applyDockPos();   // the panel changes size: keep a dragged one inside the window
  }

  // The engine view is hidden unless logging in or "Show player" is on.
  function applyViewMode() {
    const v = state.view;
    if (!v || !state.dock) return;
    const full = state.dock.dataset.state !== "mini";
    const visible = !state.webview || ((state.login || state.showPlayer) && full);
    v.classList.toggle("is-hidden", !visible);
    v.classList.toggle("is-peek", visible && !state.login);
    const kind = state.current ? state.current.kind : "track";
    azurSetSpotifyViewHeight(v, visible ? (state.login ? 520 : radioHeight(kind)) : 1);
  }

  async function openNote(song) {
    const path = song.sourcePath || song.source;
    let file = path ? app.vault.getAbstractFileByPath(path) : null;
    if (!file || file.extension !== "md") file = app.metadataCache.getFirstLinkpathDest(radioNoteName(path), "");
    if (file) await app.workspace.getLeaf(false).openFile(file);
  }

  // ---------- rendering ----------

  function scheduleRender() {
    if (state.disposed || state.timers.render) return;
    state.timers.render = setTimeout(() => {
      state.timers.render = null;
      try {
        renderAll();
      } catch (e) {
        fail("render failed", e);
      }
    }, 60);
  }

  function renderAll() {
    if (state.disposed) return;
    renderNow();
    renderPlayState();
    renderProgress();
    renderStations();
    renderButtons();
    renderUpNext();
    renderStatus();
  }

  function renderNow() {
    const els = state.els;
    if (!state.dock) return;
    const cur = state.current;
    let title;
    if (cur) title = titleOf(cur);
    else if (state.indexing) title = "Gathering songs...";
    else title = "No song yet";
    setText(els.title, title);
    els.title.setAttribute("title", title);
    setText(els.miniTitle, title);
    if (cur) {
      setText(els.fromLink, radioNoteName(cur.sourcePath || cur.source));
      els.from.hidden = false;
      setText(els.cat, categoryOfPath(cur.sourcePath || cur.source));
      wantMeta(cur, true);
    } else {
      els.from.hidden = true;
      setText(els.cat, "");
    }
    const thumb = thumbOf(cur);
    setCover(els.cover, thumb);
    setCover(els.miniCover, thumb);
  }

  function renderPlayState() {
    const els = state.els;
    if (!state.dock) return;
    const icon = state.playing ? "pause" : "play";
    const label = state.playing ? "Pause" : "Play";
    setIconOnce(els.play, icon);
    setLabel(els.play, label);
    setIconOnce(els.miniPlay, icon);
    setLabel(els.miniPlay, label);
    state.dock.classList.toggle("is-playing", state.playing);
  }

  function renderProgress() {
    const els = state.els;
    if (!state.dock) return;
    const d = state.duration;
    const pct = d > 0 ? Math.max(0, Math.min(100, (state.position / d) * 100)) : 0;
    els.fill.style.width = pct.toFixed(1) + "%";
    els.bar.setAttribute("aria-valuenow", String(Math.round(pct)));
    setText(els.elapsed, radioFormatTime(state.position));
    setText(els.total, radioFormatTime(d));
  }

  function renderStations() {
    const els = state.els;
    if (!state.dock || !els.select) return;
    const list = stationList();
    const want = state.station || "note";
    if (!list.some((s) => s.value === want)) list.push({ value: want, label: want.startsWith("cat:") ? "Category: " + want.slice(4) : want });
    const sig = list.map((s) => s.value + "|" + s.label).join("\n");
    if (els.select.dataset.sig !== sig) {
      els.select.dataset.sig = sig;
      els.select.textContent = "";
      for (const s of list) {
        const opt = document.createElement("option");
        opt.value = s.value;
        opt.textContent = s.label;
        els.select.appendChild(opt);
      }
    }
    if (els.select.value !== want) els.select.value = want;
  }

  function renderButtons() {
    const els = state.els;
    if (!state.dock) return;
    els.shuffle.setAttribute("aria-pressed", String(state.shuffle));
    els.eye.setAttribute("aria-pressed", String(state.showPlayer));
    els.login.setAttribute("aria-pressed", String(state.login));
    const viaApp = appMode();
    setIconOnce(els.engine, viaApp ? "monitor-speaker" : "headphones");
    setLabel(els.engine, viaApp ? "Playing through the Spotify app. Switch to Preview" : "Preview only. Switch to the Spotify app");
    els.engine.setAttribute("aria-pressed", String(viaApp));
    setLabel(els.login, state.login ? "Cancel Spotify login" : "Log in to Spotify");
    state.dock.classList.toggle("is-login", state.login);
  }

  function renderUpNext() {
    const els = state.els;
    if (!state.dock || !els.list) return;
    els.disclose.setAttribute("aria-expanded", String(state.upOpen));
    els.disclose.classList.toggle("is-open", state.upOpen);
    els.list.hidden = !state.upOpen;
    if (!state.upOpen) return;
    const items = state.pos >= 0 ? state.queue.slice(state.pos + 1, state.pos + 1 + RADIO_UPNEXT_COUNT) : [];
    els.list.textContent = "";
    if (!items.length) {
      const empty = h("li", "azur-radio-empty", state.queue.length ? "The round ends here and restarts in a new order." : "No songs queued yet.");
      els.list.appendChild(empty);
      return;
    }
    items.forEach((song, i) => {
      wantMeta(song, false);
      const li = h("li", "azur-radio-li");
      const b = h("button", "azur-radio-item");
      b.type = "button";
      const num = h("span", "azur-radio-num", String(i + 1));
      const text = h("span", "azur-radio-item-text");
      text.append(
        h("span", "azur-radio-item-title", titleOf(song)),
        h("span", "azur-radio-item-note", radioNoteName(song.sourcePath || song.source))
      );
      b.append(num, text);
      const target = state.pos + 1 + i;
      b.addEventListener("click", safe(() => jumpTo(target), "jump failed"));
      li.appendChild(b);
      els.list.appendChild(li);
    });
  }

  function renderStatus() {
    const st = state.statusEl;
    if (!st) return;
    const text = state.statusText;
    let label = "Radio";
    if (state.playing && state.current) label = radioTruncate(titleOf(state.current), 24);
    setText(text, label);
    st.classList.toggle("is-playing", state.playing);
    st.classList.toggle("has-songs", !state.open && state.noteHasSongs);
  }

  // ---------- following the active note ----------

  function refreshNoteDot() {
    songsOf(activeFile())
      .then((songs) => {
        state.noteHasSongs = songs.length > 0;
        renderStatus();
      })
      .catch((e) => fail("dot refresh failed", e));
  }

  async function syncNote() {
    const file = activeFile();
    const songs = await songsOf(file);
    if (state.disposed) return;
    state.noteHasSongs = songs.length > 0;
    renderStatus();
    if (!state.open || state.station !== "note" || !songs.length) return;
    if (state.current && songs.some((s) => radioSameSong(s, state.current))) return;
    // The "This note" station follows the note being read. Keep playing if music
    // was already on; otherwise just line the first song up.
    await startStation(state.playing);
  }

  function scheduleNoteSync() {
    if (state.disposed) return;
    if (state.timers.note) clearTimeout(state.timers.note);
    state.timers.note = setTimeout(() => {
      state.timers.note = null;
      syncNote().catch((e) => fail("sync failed", e));
    }, 400);
  }

  // ---------- open and close ----------

  async function begin(autoplay) {
    const token = ++state.bseq;
    if (state.current) {
      loadCurrent(autoplay);
      ensureIndexed();
      return;
    }
    if (plugin.settings.radioStation === "note") {
      state.station = "note";
      ensureIndexed(); // in the background, for the station list
    } else {
      renderAll();
      await ensureIndexed();
      if (token !== state.bseq || !state.open) return;
      state.station = resolveStation();
    }
    if (token !== state.bseq || !state.open) return;
    renderStations();
    await startStation(autoplay);
  }

  async function setOpen(open, persist, autoplay) {
    const was = state.open;
    state.open = !!open;
    if (state.open && !was) {
      buildDock();
      renderAll();
      if (persist) persistOpen(true);
      if (appMode()) appPollSoon(1200);
      await begin(!!autoplay);
    } else if (!state.open && was) {
      state.bseq++;
      state.qseq++;
      destroyDock();
      if (persist) persistOpen(false);
    }
    renderStatus();
  }

  // ---------- status bar item ----------

  const statusEl = plugin.addStatusBarItem();
  statusEl.classList.add("azur-radio-status");
  statusEl.setAttribute("aria-label", "Toggle radio");
  const statusIcon = document.createElement("span");
  statusIcon.className = "azur-radio-status-icon";
  obsidian.setIcon(statusIcon, "music");
  const statusText = document.createElement("span");
  statusText.className = "azur-radio-status-text";
  statusText.textContent = "Radio";
  statusEl.append(statusIcon, statusText);
  statusEl.addEventListener("click", safe(() => setOpen(!state.open, true, true), "status click failed"));
  state.statusEl = statusEl;
  state.statusText = statusText;

  // ---------- events and commands ----------

  plugin.registerEvent(app.workspace.on("file-open", scheduleNoteSync));
  plugin.registerEvent(app.workspace.on("active-leaf-change", scheduleNoteSync));
  plugin.registerEvent(app.vault.on("modify", safe((f) => onVaultChange(f), "modify handler failed")));
  plugin.registerEvent(app.vault.on("delete", safe((f) => onVaultChange(f), "delete handler failed")));
  plugin.registerEvent(app.vault.on("rename", safe((f, oldPath) => onVaultChange(f, oldPath), "rename handler failed")));
  plugin.registerDomEvent(window, "resize", () => { if (state.dock && plugin.settings.radioPos) applyDockPos(); });

  async function ensureOpen() {
    if (!state.open) await setOpen(true, false, true);
  }

  // Always available, regardless of plugin.settings.radio.
  plugin.addCommand({
    id: "toggle-radio",
    name: "Toggle radio",
    callback: safe(() => setOpen(!state.open, false, true)),
  });
  plugin.addCommand({
    id: "radio-play-pause",
    name: "Radio: play or pause",
    callback: safe(() => togglePlay()),
  });
  plugin.addCommand({
    id: "radio-next",
    name: "Radio: next song",
    callback: safe(async () => {
      const wasOpen = state.open;
      await ensureOpen();
      if (wasOpen) await goNext(true);
    }),
  });
  plugin.addCommand({
    id: "radio-previous",
    name: "Radio: previous song",
    callback: safe(async () => {
      const wasOpen = state.open;
      await ensureOpen();
      if (wasOpen) goPrevious();
    }),
  });
  plugin.addCommand({
    id: "radio-shuffle-all",
    name: "Radio: shuffle all songs",
    callback: safe(async () => {
      await ensureOpen();
      state.shuffle = true;
      plugin.settings.radioShuffle = true;
      state.station = "all";
      plugin.settings.radioStation = "all";
      saveSoon();
      await ensureIndexed();
      await startStation(true);
      renderAll();
    }),
  });
  plugin.addCommand({
    id: "radio-connect",
    name: "Connect Spotify (radio)",
    callback: safe(() => connectSpotify()),
  });
  plugin.addCommand({
    id: "radio-disconnect",
    name: "Disconnect Spotify (radio)",
    callback: safe(() => disconnectSpotify()),
  });
  plugin.addCommand({
    id: "radio-open-in-spotify",
    name: "Radio: open this song in the Spotify app",
    callback: safe(() => openInSpotify()),
  });
  plugin.addCommand({
    id: "radio-login",
    name: "Log in to Spotify (radio)",
    callback: safe(() => radioLogin()),
  });

  // Reopen at startup only when the feature is enabled and the dock was left
  // open. A passive reopen lines up a song but does not start playing it.
  app.workspace.onLayoutReady(() => {
    if (state.disposed) return;
    if (plugin.settings.radio === true && plugin.settings.radioOpen === true) {
      setOpen(true, false, false).catch((e) => fail("startup open failed", e));
    }
    refreshNoteDot();
  });

  plugin.register(() => {
    state.disposed = true;
    const pendingSave = !!state.timers.save;
    for (const k of Object.keys(state.timers)) {
      if (state.timers[k]) clearTimeout(state.timers[k]);
      state.timers[k] = null;
    }
    if (pendingSave) flushSave();
    state.open = false;
    destroyDock();
    statusEl.remove();
    state.statusEl = null;
    state.index.clear();
    state.thumbs.clear();
    state.metaQueue.length = 0;
    state.pending.clear();
    state.queue = [];
    state.current = null;
    if (plugin.radioLogin === radioLogin) delete plugin.radioLogin;
    if (plugin.radioPlaySong === playSong) delete plugin.radioPlaySong;
  });
}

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
  { id: "complicated", label: "Complicated" },
];
const KIND_LABEL = Object.fromEntries(radioKinds.map((k) => [k.id, k.label]));

// Single place where relation property keys map to a colour kind.
const KIND_MAP = {
  allies: "friends", friends: "friends",
  rivals: "enemies", enemies: "enemies",
  deep_hatred: "deep_hatred",
  family: "family", parents: "family", children: "family", spouses: "family", partners: "family",
  lovers: "romantic",
  mentors: "respect", subordinates: "respect", respect: "respect",
  parent_factions: "respect", members: "respect",
  afraid_of: "afraid_of",
  romantic: "romantic",
  creators: "complicated", counterparts: "complicated", complicated: "complicated",
};
// When A lists B under key K, the arrow B->A (if B does not list A) gets this kind.
const INVERSE_KIND = {
  mentors: "respect", subordinates: "respect", respect: "respect",
  creators: "complicated", complicated: "complicated",
  parents: "family", children: "family", spouses: "family", partners: "family", lovers: "romantic",
};
// Tooltip phrases: "<source> <phrase> <target>".
const PHRASE = {
  allies: "is allied with", friends: "is friends with", rivals: "rivals", enemies: "is the enemy of",
  deep_hatred: "deeply hates", family: "is family of", mentors: "is mentored by", subordinates: "commands",
  respect: "respects", parent_factions: "belongs to", members: "has as member", afraid_of: "fears",
  romantic: "is romantically tied to", creators: "was created by", counterparts: "is the counterpart of",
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
  const list = entries || [];
  const center = list.find((e) => e.path === centerPath);
  if (!center) return { center: null, nodes: [], bubbles: [] };
  const resolve = makeResolver(list, opts.resolvePath);
  const byPath = new Map(list.map((e) => [e.path, e]));
  const edges = new Map();
  for (const e of list) {
    for (const key of Object.keys(KIND_MAP)) {
      const raw = e.fm && e.fm[key];
      if (raw == null) continue;
      for (const item of flatten(raw, [])) {
        const t = resolve(item, e.path);
        if (!t || t.path === e.path) continue;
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
  if (node.out) lines.push(`${centerName} ${(node.outInferred ? INV_PHRASE : PHRASE)[node.outKey]} ${node.name}`);
  if (node.in) lines.push(`${node.name} ${(node.inInferred ? INV_PHRASE : PHRASE)[node.inKey]} ${centerName}`);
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
          if (this.involved.has(file.path)) this.later("render", 500, () => this.render());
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
      const bar = root.createDiv({ cls: "azur-relations-toolbar" });
      this.backBtn = bar.createEl("button", { text: "Back", cls: "azur-relations-btn" });
      this.backBtn.addEventListener("click", () => this.back());
      const lbl = bar.createEl("label", { cls: "azur-relations-toggle" });
      const cb = lbl.createEl("input", { type: "checkbox" });
      lbl.createSpan({ text: "Show everyone" });
      cb.addEventListener("change", () => { this.showAll = cb.checked; this.render(); });
      this.catSel = bar.createEl("select", { cls: "azur-relations-select" });
      this.catSel.addEventListener("change", () => { this.category = this.catSel.value; this.render(); });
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
        const entries = this.collectEntries();
        this.refreshToolbar(entries);
        const byPath = new Map(entries.map((e) => [e.path, e]));
        if (!this.centerPath || !byPath.has(this.centerPath)) {
          this.involved = new Set();
          this.boardEl.empty();
          this.boardEl.createDiv({ cls: "azur-relations-empty", text: "Open a Lorebook entry to see its relations." });
          return;
        }
        const opts = { max: 24, showAll: this.showAll, category: this.category || null,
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
      svgEl("rect", { class: "azur-relations-bg", x: 0, y: 0, width: W, height: H }, svg);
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
        const above = pos[i].y < cy - 40;
        svgEl("text", { class: "azur-relations-label", x: 0, y: above ? -41 : 49, "text-anchor": "middle" }, g, clip(n.name, 15));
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

const azurMentions = (function () {
// Lorebook Mentions: while typing, offer to turn the name of an existing
// Encyclopedia or Location note into a [[link]]. It only offers; nothing
// changes until the user accepts a suggestion (Enter or click).
// CommonJS, no build step. `obsidian` is required inside functions only,
// so the pure helpers load and test in plain node.

const WORD = "[\\p{L}\\p{N}][\\p{L}\\p{N}'’-]*";
const MAX_WORDS = 4;
const MIN_NAME = 3;
const MIN_PREFIX = 4;
const MAX_SUGGESTIONS = 4;
const DEBOUNCE_MS = 800;

// WORD_GROUPS[n - 1] matches the last n words before the cursor, preceded by
// a non-letter or the line start. Words are separated by single spaces, so a
// trailing space never matches.
const WORD_GROUPS = [];
for (let n = 1; n <= MAX_WORDS; n++) {
  WORD_GROUPS.push(new RegExp("(?:^|[^\\p{L}])(" + WORD + "(?: " + WORD + "){" + (n - 1) + "})$", "iu"));
}

// Pure. names: array of lowercased names. The longest word group wins.
// Returns { text, start } (text keeps the user's casing, start is an index
// into linePrefix) or null.
function findMention(linePrefix, names) {
  if (typeof linePrefix !== "string" || !linePrefix || !Array.isArray(names) || !names.length) return null;
  if (/\s$/.test(linePrefix)) return null;
  for (let i = MAX_WORDS - 1; i >= 0; i--) {
    const m = WORD_GROUPS[i].exec(linePrefix);
    if (!m) continue;
    const text = m[1];
    const key = text.toLowerCase();
    const exact = names.includes(key);
    const prefix = !exact && key.length >= MIN_PREFIX &&
      names.some(nm => nm.length > key.length && nm.startsWith(key));
    if (exact || prefix) return { text, start: m.index + m[0].length - text.length };
  }
  return null;
}

// Pure. True when the cursor sits inside a [[wiki link]], inline code,
// a markdown link target, or on a code fence line.
function isSkippedContext(linePrefix, lineText) {
  const line = typeof lineText === "string" ? lineText : linePrefix;
  if (/^\s*(```|~~~)/.test(line)) return true;
  if (linePrefix.lastIndexOf("[[") > linePrefix.lastIndexOf("]]")) return true;
  if ((linePrefix.match(/`/g) || []).length % 2 === 1) return true;
  if (linePrefix.lastIndexOf("](") > linePrefix.lastIndexOf(")")) return true;
  return false;
}

// Pure. getLine(i) returns line i. True when lineNo is inside a frontmatter
// block: line 0 is "---" and no closing "---" appears before lineNo.
function inFrontmatter(getLine, lineNo) {
  if (lineNo < 1 || getLine(0).trim() !== "---") return false;
  for (let i = 1; i < lineNo; i++) {
    if (getLine(i).trim() === "---") return false;
  }
  return true;
}

// Names index: lowercased name or alias -> { name, path, category }.
// Built lazily on first use. Changed files are re-read per path after one
// debounce timer (800 ms) on metadataCache changed, vault rename and delete.
function createIndex(plugin) {
  const entries = new Map();  // key -> entry
  const byPath = new Map();   // path -> Set of keys owned by that file
  const pending = new Set();  // paths to re-read after the debounce
  let keys = null;            // cached key array for findMention
  let built = false;
  let timer = null;

  const excluded = (path) => !azurLorePathInScope(plugin, null, path);

  function namesOf(file) {
    if (!file || file.extension !== "md" || excluded(file.path)) return [];
    const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
    if (!azurIsEntryFm(fm)) return [];
    const category = String(fm.category || fm.type).trim();
    const aliases = Array.isArray(fm.aliases) ? fm.aliases : [fm.aliases];
    const out = [];
    for (const raw of [file.basename, ...aliases]) {
      if (typeof raw !== "string") continue;
      const key = raw.trim().toLowerCase();
      if (key.length >= MIN_NAME) out.push([key, { name: file.basename, path: file.path, category }]);
    }
    return out;
  }

  function setPath(path, file) {
    const old = byPath.get(path);
    if (old) {
      for (const k of old) {
        const e = entries.get(k);
        if (e && e.path === path) entries.delete(k);
      }
    }
    byPath.delete(path);
    const mine = new Set();
    for (const [k, e] of namesOf(file)) {
      if (!entries.has(k)) {
        entries.set(k, e);
        mine.add(k);
      }
    }
    if (mine.size) byPath.set(path, mine);
    keys = null;
  }

  function ensureBuilt() {
    if (built) return;
    built = true;
    pending.clear();
    for (const f of plugin.app.vault.getMarkdownFiles()) setPath(f.path, f);
  }

  function flush() {
    timer = null;
    if (!built) {
      pending.clear();
      return;
    }
    for (const p of pending) setPath(p, plugin.app.vault.getAbstractFileByPath(p));
    pending.clear();
  }

  function schedule(...paths) {
    for (const p of paths) {
      if (typeof p === "string") pending.add(p);
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
  }

  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function names() {
    ensureBuilt();
    if (!keys) keys = Array.from(entries.keys());
    return keys;
  }

  function map() {
    ensureBuilt();
    return entries;
  }

  // a new name on this device or new groups: start again from the notes this viewer may see
  function reset() {
    entries.clear(); byPath.clear(); pending.clear();
    keys = null; built = false;
  }

  return { names, map, schedule, cancel, reset };
}

function azurMentions(plugin) {
  if (!plugin || (plugin.settings && plugin.settings.mentions === false)) return;
  const obsidian = require("obsidian");
  const app = plugin.app;
  const index = createIndex(plugin);
  const guard = (label, fn) => (...args) => {
    try {
      fn(...args);
    } catch (err) {
      console.error("Lorebook Mentions: " + label + " failed", err);
    }
  };

  plugin.registerEvent(app.metadataCache.on("changed", guard("changed", f => index.schedule(f.path))));
  plugin.registerEvent(app.vault.on("rename", guard("rename", (f, oldPath) => index.schedule(oldPath, f.path))));
  plugin.registerEvent(app.vault.on("delete", guard("delete", f => index.schedule(f.path))));
  plugin.register(() => index.cancel());
  if (plugin.privacyListeners) plugin.privacyListeners.push(() => index.reset());

  class MentionSuggest extends obsidian.EditorSuggest {
    constructor(appRef, pluginRef) {
      super(appRef);
      this.plugin = pluginRef;
    }

    onTrigger(cursor, editor, file) {
      try {
        const line = editor.getLine(cursor.line);
        const prefix = line.slice(0, cursor.ch);
        if (isSkippedContext(prefix, line)) return null;
        if (inFrontmatter(i => editor.getLine(i), cursor.line)) return null;
        const m = findMention(prefix, index.names());
        if (!m) return null;
        if (file && file.basename && m.text.toLowerCase() === file.basename.toLowerCase()) return null;
        return { start: { line: cursor.line, ch: m.start }, end: cursor, query: m.text };
      } catch (err) {
        console.error("Lorebook Mentions: onTrigger failed", err);
        return null;
      }
    }

    getSuggestions(ctx) {
      try {
        const q = ctx.query.toLowerCase();
        const entries = index.map();
        const out = [];
        const seen = new Set();
        const exact = entries.get(q);
        if (exact) {
          out.push(exact);
          seen.add(exact.path);
        }
        if (q.length >= MIN_PREFIX) {
          const longer = [];
          for (const [k, e] of entries) {
            if (k !== q && k.startsWith(q)) longer.push([k, e]);
          }
          longer.sort((a, b) => (a[0].length - b[0].length) || (a[0] < b[0] ? -1 : 1));
          for (const [, e] of longer) {
            if (!seen.has(e.path)) {
              out.push(e);
              seen.add(e.path);
            }
          }
        }
        return out.slice(0, MAX_SUGGESTIONS).map(e => ({ name: e.name, path: e.path, category: e.category }));
      } catch (err) {
        console.error("Lorebook Mentions: getSuggestions failed", err);
        return [];
      }
    }

    renderSuggestion(s, el) {
      el.createEl("b", { text: s.name });
      el.createEl("span", { text: "  " + s.category, attr: { style: "opacity:0.6;font-size:0.85em" } });
    }

    selectSuggestion(s) {
      try {
        const ctx = this.context;
        if (!ctx || !ctx.editor) return;
        const typed = ctx.query;
        const link = typed === s.name ? "[[" + s.name + "]]" : "[[" + s.name + "|" + typed + "]]";
        ctx.editor.replaceRange(link, ctx.start, ctx.end);
        ctx.editor.setCursor({ line: ctx.start.line, ch: ctx.start.ch + link.length });
      } catch (err) {
        console.error("Lorebook Mentions: selectSuggestion failed", err);
      }
    }
  }

  plugin.registerEditorSuggest(new MentionSuggest(app, plugin));
}
azurMentions.helpers = { findMention, isSkippedContext, inFrontmatter };
return azurMentions;
})();

const azurTimeline = (function () {
"use strict";
// Lorebook Timeline module. Pure helpers are exported for tests; obsidian is required inside functions only.

const VIEW_TYPE = "azur-timeline";
const DEFAULT_MONTHS = ["Prosinets", "Sechen", "Berezozol", "Kveten", "Traven", "Cherven", "Lipets", "Serpen", "Veresen", "Listopad", "Gruden", "Studen"];
const ROW_H = 26, BAR_H = 22, LABEL_W = 120, AXIS_H = 30, POINT = 10, MARGIN = 400, LANE_PAD = 6;

// ---------- pure helpers ----------

function parseWorldDate(str) {
  const date = azurLoreDate(str);
  if (!date) return null;
  const { year, month, day } = date;
  return { year, month, day, t: year + (month - 1) / 12 + (day - 1) / 365 };
}

// With a calendar (the third argument) the year is shown as its era label, such as "853 AS"; without one it is the plain year.
function formatWorldDate(d, months, calendar) {
  if (!d) return "";
  const names = Array.isArray(months) && months.length === 12 ? months : DEFAULT_MONTHS;
  const year = calendar ? azurCalendar.eraLabel(calendar, d.year) : d.year;
  return `${d.day} ${names[d.month - 1]} (${String(d.month).padStart(2, "0")}), ${year}`;
}

function flatList(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v.flat(Infinity) : [v]).filter((x) => x != null);
}


// Resolve note links by canonical path and retain unmatched names for filtering.
function linkSet(fm, sourcePath, resolvePath) {
  const out = new Set();
  for (const v of Object.values(fm || {})) {
    for (const x of flatList(v)) {
      const re = /\[\[([^\]|#]+)/g;
      let m;
      const str = String(x);
      while ((m = re.exec(str)) !== null) {
        const target = m[1].trim();
        out.add(resolvePath(target, sourcePath) || target.toLowerCase());
      }
    }
  }
  return out;
}

// The names that some properties point at, as labels for lanes: the note's name when a link resolves, otherwise the
// text of the link, once each however often it is written.
function linkLabels(fm, keys, sourcePath, resolvePath) {
  const out = [], seen = new Set();
  const add = (target) => {
    const path = resolvePath ? resolvePath(target, sourcePath) : undefined;
    const label = (path ? String(path).split("/").pop().replace(/\.md$/i, "") : target).trim();
    if (label && !seen.has(label.toLowerCase())) { seen.add(label.toLowerCase()); out.push(label); }
  };
  for (const key of keys) {
    for (const x of flatList((fm || {})[key])) {
      const str = String(x), re = /\[\[([^\]|#]+)/g;
      let m, found = false;
      while ((m = re.exec(str)) !== null) { found = true; add(m[1].trim()); }
      if (!found && str.trim()) add(str.trim());
    }
  }
  return out;
}
const PLACE_KEYS = ["associated_locations", "part_of"];
// Which factions an entry belongs to or acts for. `members` names the factions of anyone but a faction, whose
// members are its people; a faction is placed by its parent factions.
const factionKeys = (category) => ["factions_involved", "parent_factions", "governing_faction"].concat(category === "Faction" ? [] : ["members"]);

// ---------- lanes: the chart split into bands ----------
// assignLanes(items, mode) -> [{ label, items }]. mode is "none" (one lane, "All entries"), "category", "place" (an
// item's `places`) or "faction" (its `factions`). An item with several values is in each of those lanes, once per
// lane. Lanes come in order of how many items they hold, most first, then by name (case blind, then letter by letter, so
// the order never depends on the order of the notes); the last lane is "Other" for the items with no value, whatever its
// size. Inside a lane the items keep the order they came in. Nothing in, nothing out: no items give no lanes.
const LANE_MODES = ["none", "category", "place", "faction"];
const OTHER_LANE = "Other";
function laneValues(it, mode) {
  if (mode === "category") return [String(it.category == null ? "" : it.category).trim()];
  const list = mode === "place" ? it.places : it.factions;
  return Array.isArray(list) ? list.map((v) => String(v == null ? "" : v).trim()) : [];
}
function assignLanes(entries, mode) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return [];
  if (mode !== "category" && mode !== "place" && mode !== "faction") return [{ label: "All entries", items: list.slice() }];
  const lanes = new Map(), other = [];
  for (const it of list) {
    const seen = new Set();
    for (const v of laneValues(it, mode)) {
      const key = v.toLowerCase();
      if (!v) continue;
      if (key === OTHER_LANE.toLowerCase()) { seen.add("\u0000other"); continue; }
      if (seen.has(key)) continue;
      seen.add(key);
      if (!lanes.has(key)) lanes.set(key, { label: v, items: [] });
      lanes.get(key).items.push(it);
    }
    if (!seen.size || seen.has("\u0000other")) other.push(it);
  }
  const out = Array.from(lanes.values()).sort((a, b) => b.items.length - a.items.length || a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  if (other.length) out.push({ label: OTHER_LANE, items: other });
  return out;
}

function categoryRank(c) {
  return c === "Faction" ? 0 : c === "Character" ? 1 : 2;
}

function buildTimeline(entries, resolvePath) {
  const problems = [], recs = [], byPath = new Map();
  for (const e of entries || []) {
    const fm = e.fm || {};
    if (fm.start == null || fm.start === "") continue;
    const start = parseWorldDate(fm.start);
    if (!start) {
      problems.push({ kind: "malformed", path: e.path, message: `${e.name}: malformed start date "${fm.start}"` });
      continue;
    }
    const hasEnd = fm.end != null && fm.end !== "";
    let end = null;
    if (hasEnd) {
      end = parseWorldDate(fm.end);
      if (!end) problems.push({ kind: "malformed", path: e.path, message: `${e.name}: malformed end date "${fm.end}"` });
      else if (end.t < start.t) {
        problems.push({ kind: "end-before-start", path: e.path, message: `${e.name}: end is before start` });
        end = null;
      }
    }
    const status = fm.status == null ? "" : String(fm.status);
    const item = {
      path: e.path, name: e.name, category: e.category || "Other",
      start, end, open: !hasEnd && /^(alive|active)$/i.test(status.trim()), status,
      type: e.type || "", links: linkSet(fm, e.path, resolvePath),
      places: linkLabels(fm, PLACE_KEYS, e.path, resolvePath), factions: linkLabels(fm, factionKeys(e.category || "Other"), e.path, resolvePath),
    };
    recs.push({ item, fm });
    byPath.set(item.path, item);
  }
  const items = recs.map((r) => r.item).sort((a, b) => a.start.t - b.start.t || a.name.localeCompare(b.name));
  for (const r of recs) {
    const it = r.item;
    for (const l of flatList(r.fm.mentors)) {
      const target = azurLoreLinkTarget(l);
      const mentor = target && byPath.get(resolvePath(target, it.path));
      // For a character the start date is the birth date, so this only says the
      // mentor is younger than the student. Entries of other kinds are not compared.
      if (mentor && mentor.category === "Character" && it.category === "Character" && mentor.start.t > it.start.t) {
        problems.push({ kind: "mentor-younger-than-student", severity: "warning", path: it.path, message: `${mentor.name} is younger than ${it.name}, who lists them as a mentor` });
      }
    }
  }
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.category)) groups.set(it.category, []);
    groups.get(it.category).push(it);
  }
  const lanes = [...groups.keys()]
    .sort((a, b) => categoryRank(a) - categoryRank(b) || a.localeCompare(b))
    .map((category) => ({ category, items: groups.get(category) }));
  let min = 0, max = 0;
  if (items.length) {
    min = Math.min(...items.map((i) => i.start.t));
    max = Math.max(...items.map((i) => (i.end ? i.end.t : i.start.t)));
  }
  return { items, lanes, min, max, problems };
}


function scale(min, max, width) {
  const span = max - min || 1;
  return (t) => ((t - min) / span) * width;
}

function niceTicks(min, max, maxTicks) {
  if (!(max > min) || !(maxTicks >= 1)) return [Math.ceil(min)];
  for (let k = 0; k < 15; k++) {
    for (const m of [1, 2, 5]) {
      const step = m * Math.pow(10, k);
      const first = Math.ceil(min / step);
      const last = Math.floor(max / step);
      if (last - first + 1 <= maxTicks) {
        const out = [];
        for (let i = first; i <= last; i++) out.push(i * step);
        return out;
      }
    }
  }
  return [];
}

function packLane(items, rangeOf, gap) {
  const rg = rangeOf || ((it) => [it.start.t, it.end ? it.end.t : it.open ? Infinity : it.start.t]);
  const g = gap || 0;
  const order = items.map((_, i) => i).sort((a, b) => rg(items[a])[0] - rg(items[b])[0]);
  const ends = [], rows = new Array(items.length);
  for (const i of order) {
    const [lo, hi] = rg(items[i]);
    let r = ends.findIndex((e) => e + g <= lo);
    if (r < 0) { r = ends.length; ends.push(hi); } else ends[r] = hi;
    rows[i] = r;
  }
  return rows;
}

function extractSummary(md) {
  const body = String(md || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const callouts = [];
  let cur = null;
  for (const ln of body.split(/\r?\n/)) {
    const h = /^>\s*\[!([\w-]+)\][+-]?\s*(.*)$/.exec(ln);
    if (h) { cur = { type: h[1].toLowerCase(), text: [] }; callouts.push(cur); if (h[2]) cur.text.push(h[2]); }
    else if (cur && /^>/.test(ln)) cur.text.push(ln.replace(/^>\s?/, ""));
    else cur = null;
  }
  const shown = callouts.filter((c) => c.type !== "secret");
  const pick = shown.find((c) => /^(summary|abstract|tldr)$/.test(c.type)) || shown[0];
  if (!pick) return "";
  const text = pick.text.join(" ").replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  const s = /^.*?[.!?](\s|$)/.exec(text);
  const out = (s ? s[0] : text).trim();
  return out.length > 240 ? out.slice(0, 237) + "..." : out;
}

// ---------- obsidian layer ----------

// What the start and end dates mean depends on the kind of entry.
function dateWords(category) {
  if (category === "Character") return ["Born", "Died"];
  if (category === "Faction") return ["Founded", "Ended"];
  return ["Start", "End"];
}
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function ckey(c) { return c === "Faction" ? "faction" : c === "Character" ? "character" : c === "Kingdom" || c === "Location" ? "kingdom" : "other"; }

function makeView(obsidian, plugin) {
  const { ItemView, TFile, debounce } = obsidian;
  return class TimelineView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.model = null; this.lanes = null; this.raf = 0; this.zf = 1; this.dragged = false;
      this.showProblems = false; this.summaries = new Map(); this.cardPath = null;
      this.state = Object.assign({ ppy: 0, cats: [], text: "", sort: "packed", group: "category", lanes: "none", statuses: [], type: "", show: "", from: "", to: "", related: "" }, plugin.settings.timelineState || {});
      if (!LANE_MODES.includes(this.state.lanes)) this.state.lanes = "none";
      this.saveSoon = debounce(() => {
        try { plugin.settings.timelineState = this.state; plugin.saveSettings(); } catch (e) { console.error("Lorebook Timeline: save failed", e); }
      }, 1000, true);
      this.refreshSoon = debounce(() => this.refresh(), 600, true);
      this.relayoutSoon = debounce(() => this.safe(() => this.relayout()), 150, true);
      this.afterFilterSoon = debounce(() => this.afterFilter(), 250, true);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Timeline"; }
    getIcon() { return "gantt-chart"; }
    // The lane mode is part of the view's state, so it comes back with the workspace and survives a redraw.
    getState() { return Object.assign({}, super.getState ? super.getState() : {}, { lanes: this.state.lanes }); }
    async setState(state, result) {
      if (state && LANE_MODES.includes(state.lanes) && state.lanes !== this.state.lanes) {
        this.state.lanes = state.lanes;
        if (this.controls && this.controls.lanes) { this.syncLanes(); this.afterFilter(); }
      }
      if (super.setState) await super.setState(state, result);
    }
    // the Lanes control and the Group control are two ways to split the chart: while lanes are on, Group rests
    syncLanes() {
      const c = this.controls;
      if (!c || !c.lanes) return;
      c.lanes.value = this.state.lanes;
      c.group.disabled = this.state.lanes !== "none";
      c.group.title = this.state.lanes !== "none" ? "Lanes are on: set Lanes to None to group by this" : "";
    }
    safe(fn) { try { fn(); } catch (e) { console.error("Lorebook Timeline: render failed", e); } }
    months() {
      const m = plugin.settings && plugin.settings.months;
      return Array.isArray(m) && m.length === 12 && m.every((x) => typeof x === "string") ? m : DEFAULT_MONTHS;
    }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-timeline");
      this.buildHeader(root);
      this.problemsEl = root.createDiv({ cls: "azur-timeline-problems" });
      this.body = root.createDiv({ cls: "azur-timeline-body" });
      this.inner = this.body.createDiv({ cls: "azur-timeline-inner" });
      this.card = root.createDiv({ cls: "azur-timeline-card" });
      this.registerDomEvent(this.body, "scroll", () => this.schedule());
      this.registerDomEvent(this.body, "wheel", (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        this.zf *= Math.exp(-ev.deltaY * 0.0015);
        this.za = ev.clientX - this.body.getBoundingClientRect().left;
        this.schedule();
      }, { passive: false });
      this.registerDomEvent(this.body, "mousedown", (ev) => this.startDrag(ev));
      azurPinch(this.body, (f, x) => {
        this.zf *= f;
        this.za = x - this.body.getBoundingClientRect().left;
        this.schedule();
      }, (el, t, fn, o) => this.registerDomEvent(el, t, fn, o));
      const app = plugin.app;
      this.registerEvent(app.metadataCache.on("changed", () => this.refreshSoon()));
      this.registerEvent(app.vault.on("delete", () => this.refreshSoon()));
      this.registerEvent(app.vault.on("rename", () => this.refreshSoon()));
      this.refresh();
    }
    async onClose() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
    onResize() { if (!this.state.ppy) this.relayoutSoon(); else this.schedule(); }

    buildHeader(root) {
      const h = root.createDiv({ cls: "azur-timeline-head" });
      // Sorting, grouping and every filter sit in one panel that stays folded until the Filters button is pressed.
      const f = root.createDiv({ cls: "azur-timeline-filters" });
      h.createDiv({ cls: "azur-timeline-title", text: "Timeline" });
      const z = h.createDiv({ cls: "azur-timeline-zoom" });
      const btn = (parent, text, fn, cls) => {
        const b = parent.createEl("button", { cls: "azur-timeline-btn" + (cls ? " " + cls : ""), text });
        b.setAttribute("aria-label", text);
        b.addEventListener("click", fn);
        return b;
      };
      btn(z, "−", () => this.zoom(1 / 1.5)).setAttribute("aria-label", "Zoom out");
      btn(z, "+", () => this.zoom(1.5)).setAttribute("aria-label", "Zoom in");
      btn(z, "Fit", () => { this.state.ppy = 0; this.safe(() => { this.relayout(); this.body.scrollLeft = 0; this.renderVisible(); }); this.saveSoon(); });
      const s = h.createEl("input", { cls: "azur-timeline-search", type: "search", attr: { placeholder: "Filter by name" } });
      s.value = this.state.text || "";
      s.addEventListener("input", () => { this.state.text = s.value; this.relayoutSoon(); this.saveSoon(); });
      this.filterUi = azurFilterToggle(h, f, "azur-timeline-btn azur-timeline-filterbtn");
      this.probBtn = btn(h, "Problems (0)", () => {
        this.showProblems = !this.showProblems;
        this.problemsEl.toggleClass("is-open", this.showProblems);
      }, "azur-timeline-probbtn");
      this.chipsEl = f.createDiv({ cls: "azur-timeline-chips" });
      const field = (label) => {
        const w = f.createDiv({ cls: "azur-timeline-field" });
        w.createSpan({ cls: "azur-timeline-fieldlabel", text: label });
        return w;
      };
      const select = (label, key, options) => {
        const w = field(label);
        const el = w.createEl("select", { cls: "azur-timeline-select" });
        for (const [v, text] of options) el.createEl("option", { value: v, text });
        el.value = this.state[key] || options[0][0];
        el.addEventListener("change", () => { this.state[key] = el.value; this.afterFilter(); });
        return el;
      };
      this.controls = {};
      this.controls.sort = select("Sort", "sort", [
        ["packed", "Packed by date"], ["start", "Start, oldest first"], ["start-desc", "Start, newest first"],
        ["end", "End, earliest first"], ["name", "Name A to Z"], ["name-desc", "Name Z to A"],
        ["span", "Longest span first"], ["links", "Most linked first"],
      ]);
      this.controls.group = select("Group", "group", [["category", "Category"], ["status", "Status"], ["type", "Type"], ["none", "No grouping"]]);
      this.controls.lanes = select("Lanes", "lanes", [["none", "None"], ["category", "Category"], ["place", "Place"], ["faction", "Faction"]]);
      this.controls.lanes.addEventListener("change", () => { this.syncLanes(); try { this.app.workspace.requestSaveLayout(); } catch (e) { /* the layout is saved at the next change */ } });
      this.syncLanes();
      this.controls.type = select("Type", "type", [["", "All types"]]);
      this.controls.show = select("Show", "show", [["", "All entries"], ["ongoing", "No end date"], ["ended", "With end date"]]);
      const year = (label, key) => {
        const w = field(label);
        const el = w.createEl("input", { cls: "azur-timeline-year", type: "number", attr: { placeholder: "year" } });
        el.value = this.state[key] === "" || this.state[key] == null ? "" : String(this.state[key]);
        el.addEventListener("input", () => { this.state[key] = el.value === "" ? "" : Number(el.value); this.afterFilterSoon(); });
        return el;
      };
      this.controls.from = year("From year", "from");
      this.controls.to = year("To year", "to");
      const rw = field("Linked to");
      this.relatedInput = rw.createEl("input", { cls: "azur-timeline-related", type: "text", attr: { placeholder: "entry name", list: "azur-timeline-names" } });
      this.relatedInput.value = this.state.related || "";
      this.relatedInput.addEventListener("input", () => { this.state.related = this.relatedInput.value; this.afterFilterSoon(); });
      this.namesList = rw.createEl("datalist", { attr: { id: "azur-timeline-names" } });
      this.statusEl = f.createDiv({ cls: "azur-timeline-chips azur-timeline-statuses" });
      btn(f, "Reset filters", () => this.resetFilters(), "azur-timeline-reset");
      this.countFilters();
    }

    // how many filters are switched on, for the badge on the Filters button
    countFilters() {
      const s = this.state, set = (v) => v !== "" && v !== null && v !== undefined;
      const n = s.cats.length + s.statuses.length + (s.type ? 1 : 0) + (s.show ? 1 : 0) + (set(s.from) ? 1 : 0) + (set(s.to) ? 1 : 0) + (s.related ? 1 : 0) + (s.sort !== "packed" ? 1 : 0) + (s.group !== "category" ? 1 : 0) + (s.lanes && s.lanes !== "none" ? 1 : 0);
      if (this.filterUi) this.filterUi.setCount(n);
    }

    afterFilter() {
      this.safe(() => this.relayout());
      this.countFilters();
      this.saveSoon();
    }

    resetFilters() {
      Object.assign(this.state, { cats: [], text: "", sort: "packed", group: "category", lanes: "none", statuses: [], type: "", show: "", from: "", to: "", related: "" });
      for (const k of ["sort", "group", "lanes", "type", "show"]) this.controls[k].value = this.state[k];
      this.syncLanes();
      this.controls.from.value = ""; this.controls.to.value = ""; this.relatedInput.value = "";
      const search = this.contentEl.querySelector(".azur-timeline-search");
      if (search) search.value = "";
      this.updateChips();
      this.updateExtra();
      this.afterFilter();
    }

    collect() {
      const app = plugin.app, out = [];
      for (const f of app.vault.getMarkdownFiles()) {
        if (!azurLorePathInScope(plugin, null, f.path)) continue;
        const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter;
        if (!fm) continue;
        if (!azurIsEntryFm(fm)) continue;
        const type = String(fm.type).trim().toLowerCase();
        if (fm.start == null || fm.start === "") continue;
        const cat = flatList(fm.category)[0];
        out.push({ path: f.path, name: f.basename, category: cat ? String(cat) : (type === "location" ? "Location" : "Other"), type, fm });
      }
      return out;
    }

    refresh() {
      this.safe(() => {
        this.model = buildTimeline(this.collect(), (target, sourcePath) =>
          this.app.metadataCache.getFirstLinkpathDest(target, sourcePath)?.path);
        this.updateChips();
        this.updateExtra();
        this.updateProblems();
        this.relayout();
      });
    }

    updateChips() {
      this.chipsEl.empty();
      for (const lane of this.model.lanes) {
        const c = this.chipsEl.createEl("button", { cls: "azur-timeline-chip", text: lane.category });
        c.dataset.ck = ckey(lane.category);
        c.toggleClass("is-on", this.state.cats.includes(lane.category));
        c.addEventListener("click", () => {
          const i = this.state.cats.indexOf(lane.category);
          if (i >= 0) this.state.cats.splice(i, 1); else this.state.cats.push(lane.category);
          c.toggleClass("is-on", i < 0);
          this.safe(() => this.relayout());
          this.countFilters();
          this.saveSoon();
        });
      }
    }

    // Status chips and the list of entry names, rebuilt when the data changes.
    updateExtra() {
      const items = this.model.items;
      const types = [...CFG.entryTypes].sort((a, b) => a.localeCompare(b));
      const typeSelect = this.controls.type;
      typeSelect.empty();
      typeSelect.createEl("option", { value: "", text: "All types" });
      for (const type of types) typeSelect.createEl("option", { value: type.toLowerCase(), text: type });
      typeSelect.value = this.state.type || "";
      if (typeSelect.selectedIndex === -1) typeSelect.selectedIndex = 0;
      this.state.type = typeSelect.value;
      this.statusEl.empty();
      const statuses = [...new Set(items.map((it) => it.status || "(none)"))].sort((a, b) => a.localeCompare(b));
      for (const name of statuses) {
        const c = this.statusEl.createEl("button", { cls: "azur-timeline-chip azur-timeline-statuschip", text: name });
        c.toggleClass("is-on", this.state.statuses.includes(name));
        c.addEventListener("click", () => {
          const i = this.state.statuses.indexOf(name);
          if (i >= 0) this.state.statuses.splice(i, 1); else this.state.statuses.push(name);
          c.toggleClass("is-on", i < 0);
          this.afterFilter();
        });
      }
      this.namesList.empty();
      const counts = new Map();
      for (const { name } of items) {
        const key = name.toLowerCase();
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      for (const it of items) {
        this.namesList.createEl("option", { value: counts.get(it.name.toLowerCase()) > 1 ? it.path : it.name });
      }
    }

    updateProblems() {
      const ps = this.model.problems;
      this.probBtn.setText(`Problems (${ps.length})`);
      this.problemsEl.empty();
      if (!ps.length) this.problemsEl.createDiv({ cls: "azur-timeline-empty", text: "No problems found." });
      for (const p of ps) {
        const row = this.problemsEl.createDiv({ cls: "azur-timeline-problem" });
        row.createSpan({ cls: "azur-timeline-kind", text: p.kind });
        row.createSpan({ text: p.message });
        const a = row.createEl("a", { text: "open", cls: "azur-timeline-link" });
        a.addEventListener("click", (ev) => { ev.preventDefault(); this.openNote(p.path, ev.ctrlKey || ev.metaKey); });
      }
    }

    // The entries that pass every filter.
    filtered() {
      const st = this.state, m = this.model;
      const text = (st.text || "").trim().toLowerCase();
      const cats = st.cats || [], sts = st.statuses || [];
      const from = st.from === "" || st.from == null ? null : Number(st.from);
      const to = st.to === "" || st.to == null ? null : Number(st.to);
      const rel = (st.related || "").trim();
      const relatedPath = rel && this.app.metadataCache.getFirstLinkpathDest(rel, this.app.workspace.getActiveFile()?.path || "")?.path;
      const relItem = relatedPath && m.items.find((x) => x.path === relatedPath);
      return m.items.filter((it) => {
        if (text && !it.name.toLowerCase().includes(text)) return false;
        if (cats.length && !cats.includes(it.category)) return false;
        if (sts.length && !sts.includes(it.status || "(none)")) return false;
        if (st.type && it.type !== st.type) return false;
        if (st.show === "ongoing" && it.end) return false;
        if (st.show === "ended" && !it.end) return false;
        const last = it.end ? it.end.t : it.open ? Infinity : it.start.t;
        if (from !== null && last < from) return false;
        if (to !== null && it.start.t > to + 1) return false;
        if (rel) {
          const self = it.path === relatedPath;
          const linked = it.links.has(relatedPath || rel.toLowerCase()) || relItem?.links.has(it.path);
          if (!self && !linked) return false;
        }
        return true;
      });
    }

    groupKey(it) {
      const g = this.state.group;
      if (g === "status") return it.status || "(none)";
      if (g === "type") return it.type ? it.type.charAt(0).toUpperCase() + it.type.slice(1) : "Other";
      if (g === "none") return "All entries";
      return it.category;
    }

    sortItems(list) {
      const span = (it) => (it.end ? it.end.t - it.start.t : it.open ? 1e6 : 0);
      const by = {
        packed: (a, b) => a.start.t - b.start.t || a.name.localeCompare(b.name),
        start: (a, b) => a.start.t - b.start.t || a.name.localeCompare(b.name),
        "start-desc": (a, b) => b.start.t - a.start.t || a.name.localeCompare(b.name),
        end: (a, b) => (a.end ? a.end.t : Infinity) - (b.end ? b.end.t : Infinity) || a.name.localeCompare(b.name),
        name: (a, b) => a.name.localeCompare(b.name),
        "name-desc": (a, b) => b.name.localeCompare(a.name),
        span: (a, b) => span(b) - span(a) || a.name.localeCompare(b.name),
        links: (a, b) => b.links.size - a.links.size || a.name.localeCompare(b.name),
      };
      return list.slice().sort(by[this.state.sort] || by.packed);
    }

    // Build the lane skeleton and per-item pixel geometry; items themselves are created lazily.
    relayout() {
      const m = this.model, st = this.state;
      if (!m || !this.body) return;
      const shown = this.filtered();
      let lo = m.min, hi = m.max;
      if (shown.length) {
        lo = Math.min(...shown.map((i) => i.start.t));
        hi = Math.max(...shown.map((i) => (i.end ? i.end.t : i.start.t)));
      }
      if (st.from !== "" && st.from != null) lo = Number(st.from);
      if (st.to !== "" && st.to != null) hi = Number(st.to) + 1;
      if (!(hi > lo)) hi = lo + 1;
      const pad = Math.max((hi - lo) * 0.03, 1);
      this.dMin = lo - pad; this.dMax = hi + pad;
      const span = this.dMax - this.dMin;
      this.fitPpy = Math.max((this.body.clientWidth || 900) - LABEL_W - 30, 200) / span;
      this.ppy = clamp(st.ppy || this.fitPpy, this.fitPpy, Math.max(this.fitPpy, 4000));
      const ppy = this.ppy, contentW = Math.ceil(span * ppy);
      this.sx = (t) => (t - this.dMin) * ppy;
      this.inner.empty();
      this.inner.style.width = LABEL_W + contentW + "px";
      const axis = this.inner.createDiv({ cls: "azur-timeline-axis" });
      axis.style.height = AXIS_H + "px";
      axis.createDiv({ cls: "azur-timeline-corner", text: "Year" }).style.width = LABEL_W + "px";
      this.axisTrack = axis.createDiv({ cls: "azur-timeline-axistrack" });
      this.axisTrack.style.width = contentW + "px";
      this.grid = this.inner.createDiv({ cls: "azur-timeline-grid" });
      this.grid.style.left = LABEL_W + "px";
      this.grid.style.width = contentW + "px";
      this.ticks = niceTicks(this.dMin, this.dMax, Math.max(2, Math.floor(contentW / 90)));
      this.lanes = [];
      // The bands: lanes (by category, place or faction; an entry in several is drawn in each) or the plain Group.
      const laneMode = LANE_MODES.includes(st.lanes) ? st.lanes : "none";
      let bands;
      if (laneMode !== "none") bands = assignLanes(shown, laneMode).map((l) => ({ key: l.label, items: l.items }));
      else {
        const groups = new Map();
        for (const it of shown) {
          const key = this.groupKey(it);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(it);
        }
        const keys = [...groups.keys()].sort((a, b) =>
          st.group === "category" ? categoryRank(a) - categoryRank(b) || a.localeCompare(b) : a.localeCompare(b));
        bands = keys.map((key) => ({ key, items: groups.get(key) }));
      }
      const byCategory = laneMode === "category" || (laneMode === "none" && st.group === "category");
      for (const { key, items: band } of bands) {
        const list = this.sortItems(band);
        const entries = list.map((it) => {
          const x = this.sx(it.start.t);
          const bar = !!it.end || it.open;
          let w = POINT;
          if (it.end) w = Math.max(this.sx(it.end.t) - x, 6);
          else if (it.open) w = Math.max(contentW - x, POINT);
          const lab = Math.ceil(it.name.length * 6.8) + 4;
          const inside = bar && w >= lab + 12;
          return { it, x, w, bar, inside, hi: inside ? x + w : x + w + 8 + lab };
        });
        // Packed: share rows when entries do not overlap. Any other sort puts each
        // entry on its own row, in the chosen order.
        const rows = st.sort === "packed" ? packLane(entries, (e) => [e.x, e.hi], 4) : entries.map((_, i) => i);
        entries.forEach((e, i) => { e.row = rows[i]; });
        const nrows = Math.max(1, ...rows.map((r) => r + 1));
        const el = this.inner.createDiv({ cls: "azur-timeline-lane" });
        el.dataset.ck = byCategory ? ckey(key) : "other";
        el.style.height = nrows * ROW_H + LANE_PAD * 2 + "px";
        const label = el.createDiv({ cls: "azur-timeline-label" });
        label.style.width = LABEL_W + "px";
        label.createDiv({ cls: "azur-timeline-labelname", text: key });
        label.createDiv({ cls: "azur-timeline-labelcount", text: String(list.length) });
        const track = el.createDiv({ cls: "azur-timeline-track" });
        track.style.width = contentW + "px";
        this.lanes.push({ el, track, entries, els: new Map(), ck: ckey(key) });
      }
      if (!this.lanes.length) this.inner.createDiv({ cls: "azur-timeline-empty", text: "No entries match these filters." });
      this.renderVisible();
    }

    schedule() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.safe(() => {
          if (this.zf !== 1) { const f = this.zf; this.zf = 1; this.zoom(f, this.za); } else this.renderVisible();
        });
      });
    }

    renderVisible() {
      if (!this.lanes) return;
      const b = this.body;
      const lo = b.scrollLeft - LABEL_W - MARGIN, hi = b.scrollLeft + b.clientWidth + MARGIN;
      this.axisTrack.empty(); this.grid.empty();
      for (const y of this.ticks) {
        const x = this.sx(y);
        if (x < lo || x > hi) continue;
        this.axisTrack.createDiv({ cls: "azur-timeline-tick" }).style.left = x + "px";
        this.axisTrack.lastChild.createSpan({ text: String(y) });
        this.grid.createDiv({ cls: "azur-timeline-gridline" }).style.left = x + "px";
      }
      for (const L of this.lanes) {
        const want = new Set();
        for (const e of L.entries) {
          if (e.hi < lo || e.x > hi) continue;
          want.add(e);
          if (!L.els.has(e)) L.els.set(e, this.makeItem(L, e));
        }
        for (const [e, el] of L.els) if (!want.has(e)) { el.remove(); L.els.delete(e); }
      }
    }

    makeItem(L, e) {
      const it = e.it;
      const el = L.track.createDiv({ cls: "azur-timeline-item " + (e.bar ? "is-bar" : "is-point") + (e.inside ? " is-inside" : "") });
      el.dataset.ck = ckey(it.category);
      el.style.left = e.x + "px"; el.style.width = e.w + "px";
      el.style.top = LANE_PAD + e.row * ROW_H + "px";
      el.createDiv({ cls: "azur-timeline-mark" });
      el.createSpan({ cls: "azur-timeline-name", text: it.name });
      el.addEventListener("mouseenter", (ev) => this.showCard(it, ev));
      el.addEventListener("mousemove", (ev) => this.placeCard(ev));
      el.addEventListener("mouseleave", () => { this.cardPath = null; this.cardTapped = null; this.card.removeClass("is-open"); });
      el.addEventListener("click", (ev) => {
        if (this.dragged) return;
        // on a touch screen the first tap shows the card, the second tap opens the note
        if (azurIsTouch() && this.cardTapped !== it.path) { this.cardTapped = it.path; this.showCard(it, ev); return; }
        this.openNote(it.path, ev.ctrlKey || ev.metaKey);
      });
      return el;
    }

    zoom(factor, anchorX) {
      const b = this.body;
      if (!this.ppy) return;
      const ax = anchorX == null ? b.clientWidth / 2 : anchorX;
      const t = this.dMin + (b.scrollLeft + ax - LABEL_W) / this.ppy;
      this.state.ppy = clamp(this.ppy * factor, this.fitPpy, Math.max(this.fitPpy, 4000));
      this.relayout();
      b.scrollLeft = (t - this.dMin) * this.ppy + LABEL_W - ax;
      this.renderVisible();
      this.saveSoon();
    }

    startDrag(ev) {
      if (ev.button !== 0 || ev.target === this.body) return;
      const x0 = ev.clientX, l0 = this.body.scrollLeft;
      this.dragged = false;
      const mv = (e) => {
        if (Math.abs(e.clientX - x0) > 4) { this.dragged = true; this.body.addClass("is-dragging"); }
        if (this.dragged) this.body.scrollLeft = l0 - (e.clientX - x0);
      };
      const up = () => {
        document.removeEventListener("mousemove", mv);
        document.removeEventListener("mouseup", up);
        this.body.removeClass("is-dragging");
        setTimeout(() => { this.dragged = false; }, 0);
      };
      document.addEventListener("mousemove", mv);
      document.addEventListener("mouseup", up);
    }

    showCard(it, ev) {
      if (this.dragged) return;
      const c = this.card, mo = this.months();
      c.empty();
      c.createDiv({ cls: "azur-timeline-cardname", text: it.name });
      c.createDiv({ cls: "azur-timeline-cardcat", text: it.category + (it.status ? " / " + it.status : "") });
      const words = dateWords(it.category);
      c.createDiv({ cls: "azur-timeline-carddate", text: words[0] + ": " + formatWorldDate(it.start, mo, CFG.calendar) });
      if (it.end) c.createDiv({ cls: "azur-timeline-carddate", text: words[1] + ": " + formatWorldDate(it.end, mo, CFG.calendar) });
      const sum = c.createDiv({ cls: "azur-timeline-cardsum" });
      this.cardPath = it.path;
      c.addClass("is-open");
      this.placeCard(ev);
      if (this.summaries.has(it.path)) { sum.setText(this.summaries.get(it.path)); return; }
      const file = plugin.app.vault.getAbstractFileByPath(it.path);
      if (!(file instanceof TFile)) return;
      plugin.app.vault.cachedRead(file).then((md) => {
        const s = extractSummary(md);
        this.summaries.set(it.path, s);
        if (this.cardPath === it.path) { sum.setText(s); this.placeCard(ev); }
      }).catch((e) => console.error("Lorebook Timeline: summary read failed", e));
    }

    placeCard(ev) {
      const r = this.contentEl.getBoundingClientRect(), c = this.card;
      let x = ev.clientX - r.left + 14;
      const y = ev.clientY - r.top + 16;
      if (x + c.offsetWidth > r.width) x = Math.max(0, ev.clientX - r.left - c.offsetWidth - 14);
      c.style.left = x + "px";
      c.style.top = Math.min(y, Math.max(0, r.height - c.offsetHeight - 4)) + "px";
    }

    openNote(path, newTab) {
      const ws = plugin.app.workspace;
      const file = plugin.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return;
      const leaf = newTab ? ws.getLeaf("tab") : (ws.getLeavesOfType("markdown")[0] || ws.getLeaf("tab"));
      leaf.openFile(file).catch((e) => console.error("Lorebook Timeline: open failed", e));
    }
  };
}

async function openTimeline(plugin) {
  const ws = plugin.app.workspace;
  let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
  if (!leaf) {
    leaf = ws.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
  }
  ws.revealLeaf(leaf);
}

function azurTimeline(plugin) {
  try {
    const obsidian = require("obsidian");
    if (plugin.settings && plugin.settings.timeline === false) return;
    const View = makeView(obsidian, plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
    plugin.addCommand({ id: "open-timeline", name: "Open timeline", callback: () => openTimeline(plugin).catch((e) => console.error("Lorebook Timeline: open failed", e)) });
    plugin.addRibbonIcon("gantt-chart", "Open timeline", () => openTimeline(plugin).catch((e) => console.error("Lorebook Timeline: open failed", e)));
  } catch (e) {
    console.error("Lorebook Timeline: setup failed", e);
  }
}
azurTimeline.helpers = { parseWorldDate, formatWorldDate, buildTimeline, linkSet, dateWords, assignLanes, linkLabels, LANE_MODES };
return azurTimeline;
})();

const azurFactions = (function () {
"use strict";
// Lorebook Factions: chain-of-command chart for faction entries.
// Pure helpers are exported for tests; obsidian is required lazily inside functions.

const VIEW_TYPE = "azur-faction";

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
  const t = linkTarget(raw);
  const base = t.split("/").pop();
  return base.replace(/\.md$/i, "").trim();
}

function cleanCell(c) {
  return String(c || "")
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .trim();
}

// "~2000", "2,000", "17.000", "1 200" -> number; anything else -> null
function parseCount(cell) {
  let t = cleanCell(cell).replace(/^[~≈><≥≤]+\s*/, "").trim();
  t = t.replace(/(\d)[\s ](?=\d{3}(\D|$))/g, "$1");
  if (!/^\d[\d.,]*$/.test(t)) return null;
  if (/^\d{1,3}([.,]\d{3})+$/.test(t)) return parseInt(t.replace(/[.,]/g, ""), 10);
  if (/^\d+([.,]\d+)?$/.test(t)) return parseFloat(t.replace(",", "."));
  return null;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isSepRow(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || "") && /-/.test(line);
}

function parseRankTable(markdownText) {
  let lines = String(markdownText || "").replace(/\r/g, "").split("\n");
  if (lines.length && lines[0].trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---") { lines = lines.slice(i + 1); break; }
    }
  }
  const isRow = (l) => /^\s*\|/.test(l || "");
  const headingRe = /^(#{1,6})\s+(.*)$/;
  const tableAt = (i) => {
    if (!isRow(lines[i]) || i + 1 >= lines.length || !isSepRow(lines[i + 1])) return null;
    const rows = [];
    let j = i + 2;
    while (j < lines.length && isRow(lines[j])) { rows.push(splitRow(lines[j])); j++; }
    return { header: splitRow(lines[i]), rows };
  };
  let table = null;
  for (let i = 0; i < lines.length && !table; i++) {
    const m = headingRe.exec(lines[i]);
    if (!m || !/rank/i.test(m[2])) continue;
    for (let k = i + 1; k < lines.length; k++) {
      const hm = headingRe.exec(lines[k]);
      if (hm && hm[1].length <= m[1].length) break;
      const t = tableAt(k);
      if (t) { table = t; break; }
    }
  }
  if (!table) {
    for (let k = 0; k < lines.length; k++) {
      const t = tableAt(k);
      if (t && /^ranks?$/i.test(cleanCell(t.header[0]))) { table = t; break; }
    }
  }
  if (!table) return [];
  const out = [];
  for (const cells of table.rows) {
    const rank = cleanCell(cells[0]);
    if (!rank) continue;
    const count = parseCount(cells[1]);
    const rest = cells.slice(count === null ? 1 : 2).map(cleanCell).filter(Boolean);
    out.push({ rank, count, extra: rest.join(", ") });
  }
  return out;
}

function assignMembers(ranks, members) {
  const byRank = new Map();
  for (const r of ranks || []) byRank.set(String(r.rank).toLowerCase(), []);
  const unranked = [];
  for (const m of members || []) {
    const roles = (m.roles || []).map((x) => linkName(x).toLowerCase());
    let hit = null;
    for (const r of ranks || []) {
      const k = String(r.rank).toLowerCase();
      if (roles.includes(k)) { hit = k; break; } // highest matching rank wins
    }
    if (hit) byRank.get(hit).push(m);
    else unranked.push(m);
  }
  return { byRank, unranked };
}

function chartRows(ranks, assigned, opts) {
  const maxNames = opts && opts.maxNames > 0 ? opts.maxNames : 8;
  const counts = (ranks || []).map((r) => r.count).filter((c) => typeof c === "number" && c > 0);
  const hi = counts.length ? Math.log10(Math.max.apply(null, counts)) : 0;
  return (ranks || []).map((r) => {
    const list = (assigned && assigned.byRank.get(String(r.rank).toLowerCase())) || [];
    let w;
    if (typeof r.count !== "number" || !(r.count > 0)) w = 40;
    else if (hi <= 0) w = 100;
    else w = 28 + 72 * (Math.log10(Math.max(r.count, 1)) / hi);
    w = Math.max(28, Math.min(100, w));
    return {
      rank: r.rank,
      count: r.count,
      extra: r.extra || "",
      shown: list.slice(0, maxNames),
      more: Math.max(0, list.length - maxNames),
      widthPct: Math.round(w * 10) / 10,
    };
  });
}

// entries: [{path, name, parents:[raw links]}] -> [{path,name}] nearest parent first
function parentChain(path, entries) {
  const byPath = new Map();
  const byName = new Map();
  for (const e of entries || []) {
    byPath.set(e.path, e);
    const k = String(e.name || "").toLowerCase();
    if (!byName.has(k)) byName.set(k, e);
  }
  const out = [];
  const seen = new Set([path]);
  let cur = byPath.get(path);
  while (cur && out.length < 4) {
    let next = null;
    for (const raw of cur.parents || []) {
      const n = linkName(raw).toLowerCase();
      const hit = n && byName.get(n);
      if (hit && !seen.has(hit.path)) { next = hit; break; }
    }
    if (!next) break;
    seen.add(next.path);
    out.push({ path: next.path, name: next.name });
    cur = next;
  }
  return out;
}

function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}

function fmtCount(n) {
  return typeof n === "number" ? n.toLocaleString("en-US") : "?";
}

// ---------- view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const excluded = () => {
    const ex = plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [];
    return (p) => ex.some((x) => x && p.startsWith(x)) || !azurPathVisible(p);
  };
  const fmOf = (f) => {
    const c = app.metadataCache.getFileCache(f);
    return (c && c.frontmatter) || null;
  };
  const isFactionFm = (fm) => !!fm && flat(fm.category).some((c) => c.trim().toLowerCase() === "faction");
  const isFactionFile = (f) => f instanceof obsidian.TFile && f.extension === "md" && isFactionFm(fmOf(f));

  function collectFactions(focusPath) {
    const inScope = azurScope(plugin.settings, focusPath);
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (!isFactionFm(fm)) continue;
      out.push({ file: f, path: f.path, name: f.basename, parents: flat(fm.parent_factions), fm });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  function scanMembers(faction) {
    const skip = excluded();
    const want = faction.basename.toLowerCase();
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (f.path === faction.path || skip(f.path)) continue;
      const fm = fmOf(f);
      if (!fm || !fm.members) continue;
      const hit = flat(fm.members).some((m) => {
        const dest = app.metadataCache.getFirstLinkpathDest(linkTarget(m), f.path);
        return dest ? dest.path === faction.path : linkName(m).toLowerCase() === want;
      });
      if (!hit) continue;
      out.push({
        path: f.path,
        name: f.basename,
        roles: flat(fm.role).map((x) => linkName(x)).filter(Boolean),
        cover: fm.cover_image ? flat(fm.cover_image)[0] : "",
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  class FactionView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = null;
      this.tok = 0;
      this.memberPaths = new Set();
      this.followSoon = makeDebounce(() => this.follow(), 300);
      this.renderSoon = makeDebounce(() => this.render(), 600);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Faction chart"; }
    getIcon() { return "network"; }
    getState() { return { path: this.file ? this.file.path : null }; }

    async setState(state, result) {
      if (state && state.path) {
        const f = app.vault.getAbstractFileByPath(state.path);
        if (f instanceof obsidian.TFile) this.file = f;
      }
      await super.setState(state, result);
      this.render();
    }

    async onOpen() {
      this.contentEl.addClass("azur-faction");
      const ws = app.workspace;
      this.registerEvent(ws.on("file-open", () => this.followSoon()));
      this.registerEvent(ws.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.followSoon(); }));
      this.registerEvent(app.metadataCache.on("changed", (file, data, cache) => {
        if (!this.file) return;
        const fm = cache && cache.frontmatter;
        if (file.path === this.file.path || this.memberPaths.has(file.path) || (fm && (fm.members || fm.parent_factions))) this.renderSoon();
      }));
      if (!this.file) this.follow(true);
      this.render();
    }

    async onClose() {
      this.followSoon.cancel();
      this.renderSoon.cancel();
      this.tok++;
    }

    follow(silent) {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        const f = mv && mv.file;
        if (!f || !isFactionFile(f)) return;
        if (this.file && this.file.path === f.path) return;
        this.file = f;
        if (!silent) this.render();
      } catch (e) { console.error("Lorebook Factions: follow failed", e); }
    }

    setFile(f) { this.file = f; this.render(); }

    openNote(path, ev) {
      const f = app.vault.getAbstractFileByPath(path);
      if (!(f instanceof obsidian.TFile)) return;
      let leaf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (leaf === this.leaf) leaf = app.workspace.getLeaf("tab");
      leaf.openFile(f).catch((e) => console.error("Lorebook Factions: open failed", e));
    }

    gotoFaction(path, ev) {
      if (obsidian.Keymap.isModEvent(ev)) return this.openNote(path, ev);
      const f = app.vault.getAbstractFileByPath(path);
      if (f instanceof obsidian.TFile) this.setFile(f);
    }

    coverUrl(m) {
      if (!m.cover) return null;
      const dest = app.metadataCache.getFirstLinkpathDest(linkTarget(m.cover), m.path);
      return dest ? app.vault.getResourcePath(dest) : null;
    }

    chip(parent, m) {
      const b = parent.createEl("button", { cls: "azur-faction-chip", attr: { title: m.name, "aria-label": m.name } });
      const p = b.createDiv({ cls: "azur-faction-portrait" });
      const src = this.coverUrl(m);
      if (src) p.createEl("img", { attr: { src, alt: "", loading: "lazy" } });
      else p.createSpan({ text: (m.name.trim()[0] || "?").toUpperCase() });
      b.createDiv({ cls: "azur-faction-cname", text: m.name });
      b.addEventListener("click", (ev) => this.openNote(m.path, ev));
    }

    async render() {
      const token = ++this.tok;
      const root = this.contentEl;
      try {
        const file = this.file;
        const ents = collectFactions(file && file.path);
        let text = "";
        if (file) text = azurHideSecretsFor(await app.vault.cachedRead(file), fmOf(file));
        if (token !== this.tok) return;
        const scroll = root.scrollTop;
        root.empty();
        root.addClass("azur-faction");
        this.buildToolbar(root, ents, file);
        if (!file) {
          const e = root.createDiv({ cls: "azur-faction-empty" });
          e.createEl("h3", { text: "No faction selected" });
          e.createEl("p", { text: "Open a faction entry, or pick one from the list above." });
          return;
        }
        const fm = fmOf(file) || {};
        const members = scanMembers(file);
        this.memberPaths = new Set(members.map((m) => m.path));
        const ranks = parseRankTable(text);
        const assigned = assignMembers(ranks, members);
        const rows = chartRows(ranks, assigned, { maxNames: 8 });
        const chain = parentChain(file.path, ents.map((e) => ({ path: e.path, name: e.name, parents: e.parents })));
        const subs = ents.filter((e) => e.path !== file.path && e.parents.some((p) => linkName(p).toLowerCase() === file.basename.toLowerCase()));

        const head = root.createDiv({ cls: "azur-faction-head" });
        if (chain.length) {
          const bc = head.createDiv({ cls: "azur-faction-crumbs" });
          chain.slice().reverse().forEach((c) => {
            const a = bc.createEl("button", { cls: "azur-faction-crumb", text: c.name });
            a.addEventListener("click", (ev) => this.gotoFaction(c.path, ev));
          });
        }
        const title = head.createEl("h2", { cls: "azur-faction-title", text: file.basename });
        title.addEventListener("click", (ev) => this.openNote(file.path, ev));
        const meta = [fm.faction_type, fm.status].filter((x) => x).map(String);
        if (meta.length) head.createDiv({ cls: "azur-faction-meta", text: meta.join("  /  ") });

        if (!ranks.length) {
          const e = root.createDiv({ cls: "azur-faction-empty" });
          e.createEl("h3", { text: "No ranks table found" });
          e.createEl("p", { text: "Add a Ranks section to this note, listing ranks from highest to lowest. Members join a rank through the role field in their own frontmatter." });
          e.createEl("pre", { text: "### Ranks\n\n| Rank | Number of Members |\n| ---- | ----------------- |\n| Core | 1                 |\n| Link | 10                |" });
        } else {
          const pyr = root.createDiv({ cls: "azur-faction-pyramid" });
          rows.forEach((r, i) => {
            if (i > 0) pyr.createDiv({ cls: "azur-faction-link" });
            const tier = pyr.createDiv({ cls: "azur-faction-tier" });
            const bar = tier.createDiv({ cls: "azur-faction-bar" + (i % 2 ? " is-alt" : "") });
            bar.style.width = r.widthPct + "%";
            const top = bar.createDiv({ cls: "azur-faction-bar-head" });
            top.createSpan({ cls: "azur-faction-rank", text: r.rank });
            top.createSpan({ cls: "azur-faction-count", text: fmtCount(r.count) });
            if (r.extra) bar.createDiv({ cls: "azur-faction-extra", text: r.extra });
            if (r.shown.length) {
              const chips = bar.createDiv({ cls: "azur-faction-chips" });
              r.shown.forEach((m) => this.chip(chips, m));
              if (r.more) chips.createDiv({ cls: "azur-faction-more", text: "+" + r.more + " more" });
            }
          });
        }

        if (assigned.unranked.length) {
          const sec = root.createDiv({ cls: "azur-faction-section" });
          sec.createEl("h3", { text: "Unranked members" });
          const chips = sec.createDiv({ cls: "azur-faction-chips" });
          assigned.unranked.forEach((m) => this.chip(chips, m));
        }
        if (subs.length) {
          const sec = root.createDiv({ cls: "azur-faction-section" });
          sec.createEl("h3", { text: "Sub-factions" });
          const list = sec.createDiv({ cls: "azur-faction-subs" });
          subs.forEach((s) => {
            const b = list.createEl("button", { cls: "azur-faction-sub" });
            b.createSpan({ cls: "azur-faction-subname", text: s.name });
            if (s.fm.faction_type) b.createSpan({ cls: "azur-faction-subtype", text: String(s.fm.faction_type) });
            b.addEventListener("click", (ev) => this.gotoFaction(s.path, ev));
          });
        }
        root.scrollTop = scroll;
      } catch (e) {
        console.error("Lorebook Factions: render failed", e);
      }
    }

    buildToolbar(root, ents, file) {
      const bar = root.createDiv({ cls: "azur-faction-toolbar" });
      bar.createSpan({ cls: "azur-faction-toolbar-label", text: "Faction" });
      const sel = bar.createEl("select", { cls: "azur-faction-select dropdown" });
      sel.createEl("option", { text: "Choose a faction", attr: { value: "" } });
      ents.forEach((e) => sel.createEl("option", { text: e.name, attr: { value: e.path } }));
      if (file && !ents.some((e) => e.path === file.path)) sel.createEl("option", { text: file.basename, attr: { value: file.path } });
      sel.value = file ? file.path : "";
      sel.addEventListener("change", () => {
        const f = app.vault.getAbstractFileByPath(sel.value);
        if (f instanceof obsidian.TFile) this.setFile(f);
      });
    }
  }
  return { FactionView, isFactionFile };
}

// ---------- plugin hook ----------

function azurFactions(plugin) {
  try {
    if (plugin.settings && plugin.settings.factionChart === false) return;
    const obsidian = require("obsidian");
    const { FactionView, isFactionFile } = defineView(plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new FactionView(leaf));

    const open = async (file, side) => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        // One view, two places: a full tab (the default) or the right side panel.
        // Asking for the other place moves the view there.
        const inSide = !!leaf && typeof leaf.getRoot === "function" && leaf.getRoot() === ws.rightSplit;
        if (leaf && !!side !== inSide) { leaf.detach(); leaf = null; }
        if (!leaf) {
          leaf = (side ? ws.getRightLeaf(false) : null) || ws.getLeaf("tab");
          await leaf.setViewState({ type: VIEW_TYPE, active: true, state: file ? { path: file.path } : {} });
        } else if (file && leaf.view && typeof leaf.view.setFile === "function") {
          leaf.view.setFile(file);
        }
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Factions: open failed", e); }
    };

    plugin.addCommand({
      id: "open-faction-chart",
      name: "Open faction chart",
      callback: () => {
        const f = plugin.app.workspace.getActiveFile();
        open(f && isFactionFile(f) ? f : null);
      },
    });
    plugin.addCommand({
      id: "open-faction-chart-side",
      name: "Open faction chart in the side panel",
      callback: () => {
        const f = plugin.app.workspace.getActiveFile();
        open(f && isFactionFile(f) ? f : null, true);
      },
    });

    plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
      try {
        if (!isFactionFile(file)) return;
        menu.addItem((item) => item.setTitle("Faction chart").setIcon("network").onClick(() => open(file)));
        menu.addItem((item) => item.setTitle("Faction chart in side panel").setIcon("panel-right").onClick(() => open(file, true)));
      } catch (e) { console.error("Lorebook Factions: menu failed", e); }
    }));
    void obsidian;
  } catch (e) {
    console.error("Lorebook Factions: init failed", e);
  }
}
azurFactions.helpers = { parseRankTable };
return azurFactions;
})();

// ---------- Date calculator ----------
// Three small tools for your calendar: the difference between two dates, a date plus some days, months or
// years, and the age of an entry on a date. The answers are text; no note is written. The pure helpers
// (parseDate and the *Lines functions) are exposed for test/smoke.js.
const azurDateCalculator = (function () {
"use strict";

const plural = (n, word) => `${n} ${word}${Math.abs(n) === 1 ? "" : "s"}`;
const pad2 = (n) => String(n).padStart(2, "0");

/** YYYY-MM-DD as a property would hold it. A year below zero has no property form (empty text). */
function isoText(date) {
  return date.year < 0 ? "" : `${String(date.year).padStart(4, "0")}-${pad2(date.month)}-${pad2(date.day)}`;
}

/** { date } for a valid YYYY-MM-DD, { error } with a short reason otherwise ("" while the text is empty). */
function parseDate(cal, months, text) {
  const raw = String(text == null ? "" : text).trim();
  if (!raw) return { error: "" };
  const date = azurLoreDate(raw);
  if (!date) return { error: "Write the date as YYYY-MM-DD, for example 0853-09-19." };
  const problem = azurCalendar.dayProblem(cal, date);
  const name = (Array.isArray(months) && months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS)[date.month - 1];
  if (problem) {
    return { error: problem.code === "leap-day"
      ? `${date.day} ${name} is a leap day, and year ${date.year} is not a leap year.`
      : `${name} has only ${problem.length} days in year ${date.year}.` };
  }
  return { date: { year: date.year, month: date.month, day: date.day } };
}

/** A whole number from text (a leading + or - is fine), or null. */
function parseAmount(text) {
  const raw = String(text == null ? "" : text).trim();
  return /^[+-]?\d{1,9}$/.test(raw) ? Number(raw) : null;
}

const show = (cal, months, date) => azurCalendar.formatDate(cal, months, date);

/** Lines for "Difference between two dates". */
function differenceLines(cal, months, a, b) {
  const n = azurCalendar.diffDays(cal, a, b);
  const earlier = n < 0;
  const span = earlier ? azurCalendar.age(cal, b, a) : azurCalendar.age(cal, a, b);
  return [
    `${show(cal, months, a)} to ${show(cal, months, b)}`,
    plural(Math.abs(n), "day") + (earlier ? " (the second date is earlier)" : ""),
    `${plural(span.years, "year")}, ${plural(span.months, "month")}, ${plural(span.days, "day")}`,
  ];
}

const UNITS = { days: "day", months: "month", years: "year" };

/** Lines for "Add to a date": amount may be negative; unit is days, months or years. */
function addLines(cal, months, date, amount, unit) {
  const word = UNITS[unit];
  if (!word) return [];
  const fn = unit === "days" ? azurCalendar.addDays : unit === "months" ? azurCalendar.addMonths : azurCalendar.addYears;
  const result = fn(cal, date, amount);
  if (!result) return ["That is too far away to work out."];
  const lines = [
    `${plural(Math.abs(amount), word)} ${amount < 0 ? "before" : "after"} ${show(cal, months, date)}`,
    show(cal, months, result),
  ];
  const iso = isoText(result);
  lines.push(iso ? `As a property: ${iso}` : "A year below zero cannot be written as a date property.");
  if (unit !== "days" && result.day !== date.day) lines.push(`Day ${date.day} is cut back to ${result.day}, the end of that month.`);
  return lines;
}

/** Lines for "Age on a date". birth is the entry's start date. */
function ageLines(cal, months, name, birth, on) {
  const span = azurCalendar.age(cal, birth, on);
  if (!span) return [`${show(cal, months, on)} is before the start of ${name}.`];
  const total = azurCalendar.diffDays(cal, birth, on);
  return [
    `${name}, from ${show(cal, months, birth)}`,
    `On ${show(cal, months, on)}: ${plural(span.years, "year")}, ${plural(span.months, "month")}, ${plural(span.days, "day")}`,
    `${plural(total, "day")} in all`,
  ];
}

function azurDateCalculator(plugin) {
  const obsidian = require("obsidian");

  class EntryPicker extends obsidian.FuzzySuggestModal {
    constructor(app, items, onChoose) {
      super(app);
      this.items = items;
      this.onChoose = onChoose;
      this.setPlaceholder("Choose an entry that has a start date");
    }
    getItems() { return this.items; }
    getItemText(item) { return `${item.name} ${item.category} ${item.startText}`; }
    renderSuggestion({ item }, el) {
      el.createDiv({ text: item.name });
      el.createEl("small", { text: [item.category, item.startText].filter(Boolean).join(", ") });
    }
    onChooseItem(item) { this.onChoose(item); }
  }

  // Every entry with a readable start date, by name.
  const datedEntries = () => {
    const graph = azurLoreGraphFor(plugin, plugin.app.workspace.getActiveFile());
    return graph.records
      .filter((r) => azurIsEntryFm(r.fm) && azurLoreDate(r.fm.start))
      .map((r) => {
        const d = azurLoreDate(r.fm.start);
        return { name: r.name, category: r.category, startText: azurLoreDateText(d), date: { year: d.year, month: d.month, day: d.day } };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  class DateCalculatorModal extends obsidian.Modal {
    onOpen() {
      const { contentEl, modalEl } = this;
      this.setTitle("Date calculator");
      modalEl.addClass("azur-datecalc-modal");
      contentEl.addClass("azur-datecalc");
      const cal = () => CFG.calendar;
      const months = () => CFG.months;

      if (!cal() || !cal().monthDays) {
        contentEl.createDiv({ cls: "azur-datecalc-note", text: "No month lengths are set in the Calendar settings, so every month counts as 30 days here." });
      }

      const tool = (title) => {
        const box = contentEl.createDiv({ cls: "azur-datecalc-tool" });
        box.createEl("h4", { cls: "azur-datecalc-title", text: title });
        return box;
      };
      const input = (box, label, placeholder, extra) => {
        const row = box.createDiv({ cls: "azur-datecalc-field" });
        row.createEl("label", { text: label });
        return row.createEl("input", { cls: "azur-datecalc-input", attr: Object.assign({
          type: "text", placeholder: placeholder || "YYYY-MM-DD", "aria-label": label, autocomplete: "off", spellcheck: "false",
        }, extra || {}) });
      };
      const resultBox = (box) => box.createDiv({ cls: "azur-datecalc-result", attr: { "aria-live": "polite" } });
      const say = (el, lines, isError) => {
        el.empty();
        el.toggleClass("is-error", !!isError);
        for (const line of lines) el.createDiv({ text: line });
      };
      // When one of the parsed dates is empty or wrong, say so (nothing while it is merely empty) and return true.
      const settle = (el, parsed) => {
        const bad = parsed.find((p) => p.error !== undefined);
        if (!bad) return false;
        say(el, bad.error ? [bad.error] : [], !!bad.error);
        return true;
      };

      // (a) difference between two dates
      const diff = tool("Difference between two dates");
      const diffA = input(diff, "From");
      const diffB = input(diff, "To");
      const diffOut = resultBox(diff);
      const updateDiff = () => {
        const parsed = [parseDate(cal(), months(), diffA.value), parseDate(cal(), months(), diffB.value)];
        if (settle(diffOut, parsed)) return;
        say(diffOut, differenceLines(cal(), months(), parsed[0].date, parsed[1].date));
      };
      diffA.addEventListener("input", updateDiff);
      diffB.addEventListener("input", updateDiff);

      // (b) add to a date
      const add = tool("Add to a date");
      const addDate = input(add, "Date");
      const addAmount = input(add, "Add", "for example 90, or -3", { inputmode: "numeric" });
      const unitRow = add.createDiv({ cls: "azur-datecalc-field" });
      unitRow.createEl("label", { text: "Unit" });
      const unit = unitRow.createEl("select", { cls: "dropdown azur-datecalc-input", attr: { "aria-label": "Unit" } });
      for (const u of Object.keys(UNITS)) unit.createEl("option", { value: u, text: u });
      const addOut = resultBox(add);
      const updateAdd = () => {
        const parsed = parseDate(cal(), months(), addDate.value);
        if (settle(addOut, [parsed])) return;
        const raw = addAmount.value.trim();
        if (!raw) { say(addOut, []); return; }
        const amount = parseAmount(raw);
        if (amount === null) { say(addOut, ["Write the amount as a whole number."], true); return; }
        say(addOut, addLines(cal(), months(), parsed.date, amount, unit.value));
      };
      addDate.addEventListener("input", updateAdd);
      addAmount.addEventListener("input", updateAdd);
      unit.addEventListener("change", updateAdd);

      // (c) age of an entry on a date
      const ageBox = tool("Age on a date");
      let chosen = null;
      const pickRow = ageBox.createDiv({ cls: "azur-datecalc-field" });
      pickRow.createEl("label", { text: "Entry" });
      const pick = pickRow.createEl("button", { cls: "azur-datecalc-pick", text: "Choose an entry…", attr: { type: "button" } });
      const ageOn = input(ageBox, "On");
      const ageOut = resultBox(ageBox);
      const updateAge = () => {
        if (!chosen) { say(ageOut, ["Choose an entry that has a start date."]); return; }
        const parsed = parseDate(cal(), months(), ageOn.value);
        if (settle(ageOut, [parsed])) return;
        say(ageOut, ageLines(cal(), months(), chosen.name, chosen.date, parsed.date));
      };
      pick.addEventListener("click", () => {
        const items = datedEntries();
        if (!items.length) { new obsidian.Notice("No entry has a valid start date yet."); return; }
        new EntryPicker(this.app, items, (item) => {
          chosen = item;
          pick.setText(`${item.name} (${item.startText})`);
          updateAge();
        }).open();
      });
      ageOn.addEventListener("input", updateAge);
      updateAge();
    }
    onClose() { this.contentEl.empty(); }
  }

  plugin.addCommand({ id: "date-calculator", name: "Date calculator", callback: () => new DateCalculatorModal(plugin.app).open() });
}
azurDateCalculator.helpers = { parseDate, parseAmount, differenceLines, addLines, ageLines, isoText };
return azurDateCalculator;
})();

// ---------- The Lorebook menu: one place for every function ----------
// Common commands have palette shortcuts. The Lorebook menu reaches all actions.

const LOREBOOK_PALETTE = new Set(["menu", "new-entry", "edit-entry", "toggle-radio", "open-living-atlas", "look-up-word"]);

// Called first in onload: keeps a record of every command and ribbon icon, and
// hands only the chosen few on to Obsidian.
function azurHubSetup(plugin) {
  plugin.hubCommands = new Map();
  const realAdd = plugin.addCommand.bind(plugin);
  plugin.addCommand = (cmd) => {
    plugin.hubCommands.set(cmd.id, cmd);
    if (plugin.settings.allCommands === true || LOREBOOK_PALETTE.has(cmd.id)) return realAdd(cmd);
    return cmd;
  };
  const realRibbon = plugin.addRibbonIcon.bind(plugin);
  plugin.addRibbonIcon = (icon, title, cb) => {
    if (plugin.settings.allCommands === true || title === "Lorebook") return realRibbon(icon, title, cb);
    return null;
  };
}

// Where each function lives in the Lorebook menu.
//   sec    the section it is listed under
//   ctx    while a lore entry is open, it moves up into "This note"
//   alt    a second command shown as a small button on the same card (the side panel variant)
//   strip  shown as a small button in the row of the section instead of a line of its own
//   chip   a strip button that also shows its label (the others are icons only)
//   entryOnly  listed only while an entry is open
//   vis    one of the three choices of the "Visible to" control: private, public or show
//   when   only listed while Spotify is connected or disconnected
const LOREBOOK_HUB_SECTIONS = ["This note", "Create", "Explore", "Radio", "Tools", "Set up"];
const LOREBOOK_HUB_COLLAPSED = { "Radio": true, "Tools": true, "Set up": true }; // folded until the reader opens them
const LOREBOOK_HUB_ITEMS = [
  { sec: "Create", id: "new-entry", icon: "feather", label: "New entry", desc: "A note with the right properties, in the right folder" },
  { sec: "Create", id: "edit-entry", ctx: true, icon: "pencil", label: "Edit this entry", desc: "Properties, summary, picture, songs and face position" },
  { sec: "Create", id: "make-folio", ctx: true, icon: "scroll-text", label: "Folio of this entry", desc: "One illuminated page as a picture, to share or print" },
  { sec: "Create", id: "new-manuscript", icon: "book-open", label: "New manuscript", desc: "A book made of your chapter notes" },
  { sec: "Create", id: "manage-entry-templates", icon: "layout-template", label: "Entry templates", desc: "Custom categories, fields and starter Markdown" },
  { sec: "Explore", id: "open-relations", ctx: true, icon: "network", label: "Relations wheel", desc: "How an entry relates to the others" },
  { sec: "Explore", id: "open-family-tree", alt: "open-family-tree-side", ctx: true, icon: "git-branch", label: "Family tree", desc: "Parents, partners and children" },
  { sec: "Explore", id: "open-command-tree", ctx: true, icon: "git-fork", label: "Chain of command", desc: "Who answers to whom" },
  { sec: "Explore", id: "open-world-graph", icon: "share-2", label: "World graph", desc: "Every relation as a network of portraits, and the chain between two entries" },
  { sec: "Explore", id: "board-from-entry", ctx: true, icon: "layout-dashboard", label: "Board from relations", desc: "An editable canvas of who this entry is tied to" },
  { sec: "Explore", id: "board-from-family", ctx: true, icon: "network", label: "Board from family", desc: "An editable canvas of the family, by generation" },
  { sec: "Explore", id: "open-faction-chart", alt: "open-faction-chart-side", icon: "git-fork", label: "Faction chart", desc: "A chain of command, as a pyramid" },
  { sec: "Explore", id: "open-timeline", icon: "gantt-chart", label: "Timeline", desc: "Every dated entry on one chart" },
  { sec: "Explore", id: "open-location-tree", icon: "map", label: "Location tree", desc: "Places nested by what they belong to, with people" },
  { sec: "Explore", id: "open-story-threads", icon: "milestone", label: "Story Threads", desc: "Causes, cast, places and consequences of an event" },
  { sec: "Explore", id: "open-living-atlas", icon: "map-pin", label: "Living Atlas", desc: "Maps, and the lore behind each place" },
  { sec: "Explore", id: "open-diplomacy-web", icon: "swords", label: "Diplomacy web", desc: "How the factions stand to each other" },
  { sec: "Explore", id: "open-world-stats", icon: "bar-chart-3", label: "World statistics", desc: "Counts, completion and gaps" },
  { sec: "Explore", id: "open-dictionary", icon: "book-a", label: "Dictionary", desc: "Words of your invented languages" },
  { sec: "Radio", id: "toggle-radio", strip: true, chip: true, icon: "music", label: "Radio", desc: "Open or close the docked song player" },
  { sec: "Radio", id: "radio-previous", strip: true, icon: "skip-back", label: "Previous song", desc: "" },
  { sec: "Radio", id: "radio-play-pause", strip: true, icon: "play", label: "Play or pause", desc: "" },
  { sec: "Radio", id: "radio-next", strip: true, icon: "skip-forward", label: "Next song", desc: "" },
  { sec: "Radio", id: "radio-shuffle-all", strip: true, icon: "shuffle", label: "Play every song, shuffled", desc: "" },
  { sec: "Radio", id: "radio-open-in-spotify", strip: true, icon: "external-link", label: "Open this song in Spotify", desc: "" },
  { sec: "Radio", id: "radio-connect", strip: true, chip: true, icon: "link", label: "Connect Spotify", desc: "Let the radio control your Spotify app", when: "disconnected" },
  { sec: "Radio", id: "radio-disconnect", strip: true, chip: true, icon: "unlink", label: "Disconnect Spotify", desc: "Stop the radio controlling your Spotify app", when: "connected" },
  { sec: "Tools", id: "wanted-entries", icon: "file-plus", label: "Write the missing names", desc: "Names that are linked but have no note yet, ready to write" },
  { sec: "Tools", id: "tidy-ties-all", icon: "git-merge", label: "Tidy family links", desc: "Move dates and adopted/step/foster words out of the links, so Obsidian can open them" },
  { sec: "Tools", id: "compile-manuscript", ctx: true, icon: "book-marked", label: "Compile manuscript", desc: "Chapters into one book: Markdown, HTML or EPUB" },
  { sec: "Tools", id: "audit-chronicle", icon: "clipboard-check", label: "Audit the chronicle", desc: "Missing entries, dates and continuity contradictions" },
  { sec: "Tools", id: "date-calculator", icon: "calendar-days", label: "Date calculator", desc: "Weekdays, ages and differences in your calendar" },
  { sec: "Tools", id: "refresh-record", ctx: true, icon: "refresh-cw", label: "Refresh this Record", desc: "Rebuild the Record block of the open note" },
  { sec: "Tools", id: "refresh-all-records", icon: "refresh-ccw", label: "Refresh every Record", desc: "Rebuild the Record blocks in all notes" },
  { sec: "Tools", id: "make-note-private", ctx: true, entryOnly: true, vis: "private", icon: "lock", label: "Make this note private", desc: "Only you can see it" },
  { sec: "Tools", id: "make-note-public", ctx: true, entryOnly: true, vis: "public", icon: "unlock", label: "Make this note public", desc: "Everyone can see it again" },
  { sec: "Tools", id: "show-note-to", ctx: true, entryOnly: true, vis: "show", icon: "users", label: "Show this note to…", desc: "Pick groups or people" },
  { sec: "Tools", id: "export-for-group", icon: "package", label: "Export for a group…", desc: "A vault folder for your players, without what they may not see" },
  { sec: "Tools", id: "toggle-ties-panel", icon: "eye", label: "Show or hide Ties", desc: "The two-way relations panel" },
  { sec: "Set up", id: "colour-graph", icon: "palette", label: "Colour the graph by category", desc: "Colours Obsidian’s own graph view by entry category" },
  { sec: "Set up", id: "toggle-look", icon: "palette", label: "Switch the look on or off", desc: "The parchment look is recommended" },
  { sec: "Set up", id: "open-lorebook-settings", icon: "settings", label: "Lorebook settings", desc: "Themes, colours, features and the radio" },
  { sec: "Set up", id: "setup-vault", icon: "folder-plus", label: "Create folders and default bases", desc: "Sets up a new vault; never overwrites" },
];

function azurHub(plugin) {
  const obsidian = require("obsidian");

  const connected = () => !!(plugin.spotifyConnected && plugin.spotifyConnected());

  function run(cmd) {
    try {
      if (typeof cmd.callback === "function") cmd.callback();
      else if (typeof cmd.checkCallback === "function") cmd.checkCallback(false);
    } catch (e) {
      console.error("Lorebook: menu command failed", e);
    }
  }

  function usable(cmd) {
    try {
      if (typeof cmd.callback === "function") return true;
      if (typeof cmd.checkCallback === "function") return cmd.checkCallback(true) !== false;
    } catch (e) {
      return false;
    }
    return false;
  }

  // the lore entry that is open, if any: its functions are gathered at the top of the menu
  function openEntry() {
    try {
      const f = plugin.app.workspace.getActiveFile();
      if (!f || f.extension !== "md") return null;
      const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
      return azurIsEntryFm(fm) ? { file: f, fm } : null;
    } catch (e) {
      return null;
    }
  }

  plugin.addCommand({
    id: "open-lorebook-settings",
    name: "Open the Lorebook settings",
    callback: () => {
      const st = plugin.app.setting;
      if (st && typeof st.open === "function") { st.open(); if (typeof st.openTabById === "function") st.openTabById(plugin.manifest.id); }
      else new obsidian.Notice("Open Settings, then Lorebook.");
    }
  });

  class HubModal extends obsidian.Modal {
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-hub");
      const s = plugin.settings;
      const entry = openEntry();
      const head = el.createDiv({ cls: "azur-hub-head" });
      head.createEl("h2", { cls: "azur-hub-title", text: "Lorebook" });
      if (entry) {
        const cat = [entry.fm.category, entry.fm.type].filter((x) => typeof x === "string" && x)[0];
        head.createDiv({ cls: "azur-hub-context", text: "Open: " + entry.file.basename + (cat ? " · " + cat : "") });
      }
      head.createDiv({
        cls: "azur-hub-privacy" + (AZUR_PRIVACY.viewer ? "" : " is-off"),
        text: AZUR_PRIVACY.viewer ? "You: " + AZUR_PRIVACY.viewer : "Privacy off",
        attr: { title: AZUR_PRIVACY.viewer ? "Private notes of other people are hidden from you" : "Privacy is off: no name set on this device, so every note is visible" },
      });
      const search = el.createEl("input", { cls: "azur-hub-search", type: "search", attr: { placeholder: "Find a function" } });
      const recentEl = el.createDiv({ cls: "azur-hub-recent" });
      const body = el.createDiv({ cls: "azur-hub-body" });
      // what the hovered function does: one line under the list, in place of a description on every button
      const hintEl = el.createDiv({ cls: "azur-hub-hint" });
      const showHint = (ev) => {
        const t = ev.target && ev.target.closest ? ev.target.closest("[data-hint]") : null;
        hintEl.setText(t ? t.dataset.hint : "");
      };
      el.addEventListener("mouseover", showHint);
      el.addEventListener("focusin", showHint);
      el.addEventListener("mouseleave", () => hintEl.setText(""));
      this.buttons = [];

      const listed = LOREBOOK_HUB_ITEMS.filter((it) => {
        if (!plugin.hubCommands.has(it.id)) return false;
        if (it.when === "connected") return connected();
        if (it.when === "disconnected") return !connected();
        if (it.entryOnly && !entry) return false;
        return true;
      });
      // who may see the open note, for the "Visible to" control
      const visState = (fm) => {
        const v = fm && fm.visible_to;
        const list = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : v === undefined || v === null ? null : [String(v).trim()].filter(Boolean);
        if (list === null || (list.length === 1 && /^everyone$/i.test(list[0])) || (typeof v === "string" && !v.trim())) return { key: "public", text: "Everyone" };
        if (!list.length) return { key: "private", text: "Only the author" };
        return { key: "show", text: list.join(", ") };
      };
      // an open entry pulls its own functions up into "This note"
      const home = (it) => (entry && it.ctx ? "This note" : it.sec);
      const collapsed = (sec) => {
        const saved = s.menuCollapsed && typeof s.menuCollapsed === "object" ? s.menuCollapsed[sec] : undefined;
        return typeof saved === "boolean" ? saved : LOREBOOK_HUB_COLLAPSED[sec] === true;
      };

      const run1 = (it, cmd) => {
        // remember what was used, for the recent row
        if (!it.strip) {
          const rec = (Array.isArray(s.menuRecent) ? s.menuRecent : []).filter((x) => x !== it.id);
          s.menuRecent = [it.id].concat(rec).slice(0, 4);
          plugin.saveSettings && plugin.saveSettings();
        }
        this.close();
        setTimeout(() => run(cmd), 40);
      };
      const mkButton = (parent, it, cls) => {
        const cmd = plugin.hubCommands.get(it.id);
        const b = parent.createEl("button", { cls });
        b.type = "button";
        b.disabled = !usable(cmd);
        b.addEventListener("click", () => run1(it, cmd));
        if (it.desc) b.dataset.hint = it.desc;   // shown on the line under the list, so no tooltip as well
        return b;
      };

      for (const sec of LOREBOOK_HUB_SECTIONS) {
        const mine = listed.filter((it) => home(it) === sec);
        if (!mine.length) continue;
        const block = body.createDiv({ cls: "azur-hub-section" });
        const heading = block.createDiv({ cls: "azur-hub-heading" });
        const chev = heading.createSpan({ cls: "azur-hub-chevron" });
        obsidian.setIcon(chev, "chevron-down");
        heading.createSpan({ text: sec });
        heading.tabIndex = 0;
        heading.setAttribute("role", "button");
        const grid = block.createDiv({ cls: "azur-hub-grid" });
        const setFolded = (on) => { block.toggleClass("is-collapsed", on); heading.setAttribute("aria-expanded", String(!on)); };
        setFolded(sec !== "This note" && collapsed(sec));
        const toggle = () => {
          const on = !block.hasClass("is-collapsed");
          setFolded(on);
          s.menuCollapsed = Object.assign({}, s.menuCollapsed, { [sec]: on });
          plugin.saveSettings && plugin.saveSettings();
        };
        heading.addEventListener("click", toggle);
        heading.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); } });

        const strip = mine.filter((it) => it.strip);
        if (strip.length) {
          const row = grid.createDiv({ cls: "azur-hub-strip" });
          for (const it of strip) {
            const b = mkButton(row, it, "azur-hub-item azur-hub-chip");
            b.setAttribute("aria-label", it.label);
            if (!it.desc) b.setAttribute("title", it.label);
            if (!b.dataset.hint) b.dataset.hint = it.label;
            obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
            if (it.chip) b.createSpan({ cls: "azur-hub-label", text: it.label });
            b.dataset.find = (it.label + " " + (it.desc || "") + " " + sec).toLowerCase();
            this.buttons.push(b);
          }
        }
        for (const it of mine.filter((x) => !x.strip && !x.vis)) {
          const card = grid.createDiv({ cls: "azur-hub-card" });
          const b = mkButton(card, it, "azur-hub-item");
          obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
          b.createSpan({ cls: "azur-hub-label", text: it.label });
          b.dataset.find = (it.label + " " + it.desc + " " + sec).toLowerCase();
          this.buttons.push(b);
          const altCmd = it.alt && plugin.hubCommands.get(it.alt);
          if (altCmd) {
            const a = mkButton(card, { id: it.alt, strip: true }, "azur-hub-alt");
            a.setAttribute("aria-label", it.label + ", small, in the side panel");
            a.setAttribute("title", "Open small, in the side panel");
            obsidian.setIcon(a, "panel-right");
          }
        }
        // the three privacy actions are one control: who may see the open note, and a way to change it
        const visItems = mine.filter((x) => x.vis);
        if (visItems.length && entry) {
          const st = visState(entry.fm);
          const row = grid.createDiv({ cls: "azur-hub-vis" });
          row.createSpan({ cls: "azur-hub-vis-label", text: "Visible to" });
          const seg = row.createDiv({ cls: "azur-hub-seg", attr: { role: "group", "aria-label": "Who can see this note" } });
          const names = { private: "Only me", public: "Everyone", show: "Choose…" };
          for (const key of ["private", "public", "show"]) {
            const it = visItems.find((x) => x.vis === key);
            if (!it) continue;
            const b = mkButton(seg, it, "azur-hub-item azur-hub-segbtn");
            obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
            b.createSpan({ cls: "azur-hub-label", text: names[key] });
            b.setAttribute("aria-pressed", String(st.key === key));
            b.toggleClass("is-current", st.key === key);
            b.dataset.find = (it.label + " " + it.desc + " " + sec + " visible private public share").toLowerCase();
            this.buttons.push(b);
          }
          row.createSpan({ cls: "azur-hub-vis-now", text: st.text });
        }
      }

      // the last few functions used, as small buttons above the sections
      const recents = (Array.isArray(s.menuRecent) ? s.menuRecent : [])
        .map((id) => listed.find((it) => it.id === id && !it.strip)).filter(Boolean);
      if (recents.length) {
        recentEl.createSpan({ cls: "azur-hub-recent-label", text: "Recent" });
        for (const it of recents) {
          const b = mkButton(recentEl, it, "azur-hub-chip azur-hub-recent-chip");
          obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
          b.createSpan({ text: it.label });
        }
      }

      const filter = () => {
        const q = search.value.trim().toLowerCase();
        el.toggleClass("is-searching", !!q);
        for (const b of this.buttons) {
          const hide = !!q && !b.dataset.find.includes(q);
          b.toggleClass("is-hidden", hide);
          const card = b.closest(".azur-hub-card");
          if (card) card.toggleClass("is-hidden", hide);
        }
        for (const st of body.querySelectorAll(".azur-hub-strip")) st.toggleClass("is-hidden", !st.querySelector(".azur-hub-item:not(.is-hidden)"));
        for (const v of body.querySelectorAll(".azur-hub-vis")) v.toggleClass("is-hidden", !v.querySelector(".azur-hub-item:not(.is-hidden)"));
        for (const sc of body.querySelectorAll(".azur-hub-section")) {
          sc.toggleClass("is-hidden", !sc.querySelector(".azur-hub-item:not(.is-hidden)"));
        }
        recentEl.toggleClass("is-hidden", !!q);
      };
      search.addEventListener("input", filter);

      // arrow keys walk through the visible buttons; the search box sits before the first one
      const walkable = () => [search].concat([...el.querySelectorAll("button.azur-hub-item, button.azur-hub-alt, .azur-hub-recent-chip, .azur-hub-heading")]
        .filter((b) => !b.disabled && !b.closest(".is-hidden") && !(b.closest(".is-collapsed") && !b.classList.contains("azur-hub-heading") && !el.hasClass("is-searching"))));
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && ev.target === search) {
          ev.preventDefault();
          const first = this.buttons.find((b) => !b.hasClass("is-hidden") && !b.disabled);
          if (first) first.click();
          return;
        }
        const dir = ev.key === "ArrowDown" || ev.key === "ArrowRight" ? 1 : ev.key === "ArrowUp" || ev.key === "ArrowLeft" ? -1 : 0;
        if (!dir || (ev.target === search && (ev.key === "ArrowLeft" || ev.key === "ArrowRight"))) return;
        const list = walkable();
        const i = list.indexOf(ev.target);
        const next = list[Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + dir))];
        if (next) { ev.preventDefault(); next.focus(); }
      });
      setTimeout(() => search.focus(), 0);
    }

    onClose() {
      this.contentEl.empty();
    }
  }

  const open = () => new HubModal(plugin.app).open();
  // Ctrl + [ (Cmd + [ on a Mac) opens the menu; it can be changed under Settings, Hotkeys
  plugin.addCommand({ id: "menu", name: "Lorebook menu", hotkeys: [{ modifiers: ["Mod"], key: "[" }], callback: open });
  plugin.addRibbonIcon("library", "Lorebook", open);

  // A button at the top right of every note (and of the Lorebook views), next to
  // the usual note buttons, so the menu is always one click away.
  const app = plugin.app;
  const acted = new WeakSet();
  const actionEls = [];
  function ensureActions() {
    try {
      app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view;
        if (!v || acted.has(v) || typeof v.addAction !== "function") return;
        const type = typeof v.getViewType === "function" ? String(v.getViewType()) : "";
        if (type !== "markdown" && type.indexOf("azur-") !== 0) return;
        acted.add(v);
        const el = v.addAction("library", "Lorebook menu", open);
        if (el) actionEls.push(el);
      });
    } catch (e) {
      console.error("Azur: menu button failed", e);
    }
  }
  plugin.registerEvent(app.workspace.on("layout-change", ensureActions));
  plugin.registerEvent(app.workspace.on("active-leaf-change", ensureActions));
  plugin.registerEvent(app.workspace.on("file-open", ensureActions));
  app.workspace.onLayoutReady(ensureActions);

  // And one in the status bar, beside the radio.
  const status = plugin.addStatusBarItem();
  status.addClass("azur-hub-status");
  status.setAttribute("aria-label", "Lorebook menu");
  const sIcon = document.createElement("span");
  sIcon.className = "azur-hub-status-icon";
  obsidian.setIcon(sIcon, "library");
  const sText = document.createElement("span");
  sText.textContent = "Lorebook";
  status.append(sIcon, sText);
  status.addEventListener("click", open);

  plugin.register(() => {
    for (const el of actionEls) el.remove();
    status.remove();
  });
}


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
      if (!fm || !(flat(fm.type).length || fm.associated_locations)) continue;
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
      const bar = root.createDiv({ cls: "azur-locations-toolbar" });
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
        const e = body.createDiv({ cls: "azur-locations-empty" });
        e.createEl("h3", { text: "No locations yet" });
        e.createEl("p", { text: "Create notes with type: Location and a category such as Kingdom, Region, City or Landmark. Useful properties:" });
        const ul = e.createEl("ul");
        ["part_of: link to the parent place; places without one become roots of the tree", "governing_faction: links to faction entries that rule the place",
          "population: a number such as 17.000.000 or 17,000,000", "safety_rating: Low, Medium or High"].forEach((t) => ul.createEl("li", { text: t }));
        e.createEl("p", { text: "Characters and factions appear under a place when their associated_locations lists it." });
        return;
      }
      if (!this.rows.length) {
        const e = body.createDiv({ cls: "azur-locations-empty" });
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

const azurFamily = (function () {
"use strict";
// Lorebook Family: classic family tree (SVG) for the active character entry.
// Pure helpers are exported for tests; obsidian is required lazily inside functions.

const VIEW_TYPE = "azur-family";
const ENTRY_TYPES = ["encyclopedia", "location"];
const REL_KEYS = ["parents", "children", "spouses", "partners", "lovers", "family"];
const ELL = "…";
// the four mode buttons, in the family and in the other tree kinds
const MODE_WORDS = {
  family: { lineage: "Lineage", ancestors: "Ancestors", descendants: "Descendants", whole: "Whole family" },
  kind: { lineage: "Line", ancestors: "Above", descendants: "Below", whole: "Whole tree" },
};

// ---------- pure helpers ----------
function flat(v) {
  if (v === null || v === undefined || v === "") return [];
  return Array.isArray(v) ? v.reduce((a, x) => a.concat(flat(x)), []) : [String(v)];
}
// "[[Folder/Note#Head|Alias]]" -> "Folder/Note"
function linkTarget(raw) {
  const t = String(raw === null || raw === undefined ? "" : raw).trim(), wiki = /^!?\[\[([^\]]*)\]\]/.exec(t);
  const s = wiki ? wiki[1] : t.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  return s.split("|")[0].split("#")[0].trim();
}
const linkName = (raw) => linkTarget(raw).split("/").pop().replace(/\.md$/i, "").trim();
function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}
// "0912-05-03" / "912-05" / "912" -> sortable number (year*10000 + month*100 + day), else null
function dateKey(v) {
  if (v instanceof Date && !isNaN(v)) v = v.toISOString().slice(0, 10);
  const m = v === null || v === undefined ? null : /^\s*(\d{3,4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/.exec(String(v));
  return m ? parseInt(m[1], 10) * 10000 + (m[2] ? parseInt(m[2], 10) : 0) * 100 + (m[3] ? parseInt(m[3], 10) : 0) : null;
}
const yearOf = (v) => { const k = dateKey(v); return k === null ? null : Math.floor(k / 10000); };
function dateLabel(fm, kind) {
  const b = yearOf(flat(fm && fm.start)[0]), d = yearOf(flat(fm && fm.end)[0]);
  // outside the family a card may be a group: "912 to 990", not "b. 912"
  if (isKindTree(kind)) return b !== null && d !== null ? b + " to " + d : b !== null ? "from " + b : d !== null ? "until " + d : "";
  return [b !== null ? "b. " + b : "", d !== null ? "d. " + d : ""].filter(Boolean).join("  ");
}
// Greedy word wrap for the card name; the last line is truncated with an ellipsis.
function wrapName(name, max, maxLines) {
  const lines = [];
  for (const w of String(name || "").trim().split(/\s+/).filter(Boolean)) {
    if (lines.length && (lines[lines.length - 1] + " " + w).length <= max) lines[lines.length - 1] += " " + w;
    else lines.push(w);
  }
  const out = lines.slice(0, maxLines);
  if (lines.length > maxLines) out[maxLines - 1] += ELL;
  const fit = out.map((l) => (l.length > max ? l.slice(0, max - 1) + ELL : l));
  return fit.length ? fit : [""];
}
const birthOf = (graph, p) => dateKey(flat(graph.nodes.get(p).fm.start)[0]);
function cmpPeople(graph, a, b) {
  const ka = birthOf(graph, a), kb = birthOf(graph, b);
  if (ka !== kb) return ka === null ? 1 : kb === null ? -1 : ka - kb;
  return graph.nodes.get(a).name.localeCompare(graph.nodes.get(b).name) || (a < b ? -1 : a > b ? 1 : 0);
}
const sortedPaths = (graph, it) => Array.from(it).sort((a, b) => cmpPeople(graph, a, b));
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// A list item may carry free text after its link: "[[Kazimir Orlin]] m. 0192".
function splitItem(raw) {
  const s = String(raw === null || raw === undefined ? "" : raw), m = /!?\[\[[^\]]*\]\]/.exec(s);
  if (!m) return { link: s, text: "" };
  return { link: m[0], text: s.slice(m.index + m[0].length).trim() };
}
// Dates of a marriage written after the link. A year of 3 or 4 digits (or YYYY-MM-DD) after "m." or on its own
// is the start; a second year, or one after "div.", "d.", "end", "ended" or "until", is the end. The word
// "div" or "divorced" says the marriage ended by divorce.
function parseMarriageText(text) {
  const out = { start: null, end: null, startKey: null, endKey: null, divorced: false };
  const re = /(\bdivorced\b|\bdiv\b\.?|\bended\b|\bend\b|\buntil\b|\bd\.|\bm\.|\bmarried\b)|(?<!\d)(\d{3,4})(?:-(\d{2})-(\d{2}))?(?!\d)/gi;
  let mode = null, m;
  const s = String(text === null || text === undefined ? "" : text);
  while ((m = re.exec(s))) {
    if (m[1]) {
      const w = m[1].toLowerCase();
      if (w[0] === "m") mode = "start";
      else { if (w.indexOf("div") === 0) out.divorced = true; mode = "end"; }
      continue;
    }
    const y = parseInt(m[2], 10), key = y * 10000 + (m[3] ? parseInt(m[3], 10) * 100 : 0) + (m[4] ? parseInt(m[4], 10) : 0);
    if (mode === "end" || (out.startKey !== null && out.endKey === null)) { if (out.endKey === null) { out.end = y; out.endKey = key; } }
    else if (out.startKey === null) { out.start = y; out.startKey = key; }
    mode = null;
  }
  return out;
}
// A word after a parent or child link says the tie is not by birth: "[[Mira]] adopted", "step" or "foster".
const parseBond = azurTieBond;
const BOND_WORDS = {
  adopted: { parent: "adoptive parent", child: "adopted child" },
  step: { parent: "stepparent", child: "stepchild" },
  foster: { parent: "foster parent", child: "foster child" },
};
// How a parent is tied to a child: "adopted", "step", "foster", or null for birth.
const bondOf = (graph, parent, child) => (graph.bonds && graph.bonds.get(parent + "|" + child)) || null;
const pairKey = (a, b) => (a < b ? a + "|" + b : b + "|" + a);
const unionOf = (graph, a, b) => (graph.unions && graph.unions.get(pairKey(a, b))) || null;
function roman(n) {
  let s = "";
  for (const [v, r] of [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]) while (n >= v) { s += r; n -= v; }
  return s;
}

// ---------- tree kinds ----------
// The same drawing engine shows other hierarchies. A kind is data: { id, label, upKeys, downKeys, upWord, downWord }.
// A property in `upKeys` lists the SUPERIORS of the entry that holds it (the target sits above the entry); one in
// `downKeys` lists its SUBORDINATES (the target sits below). `upWord` is what a subordinate does towards its
// superior ("reports to"), `downWord` what a superior does ("commands"); both are used in tooltips and the legend.
// Each listed link becomes a synthetic parent -> child edge, symmetric like the family graph: once one note names
// another the edge exists from both sides. The `family` kind has no keys of its own; it is the family graph.
// `members` keeps its meaning in the vault whatever list it is in: on a Faction it names the faction's people
// (below it), on any other entry it names the groups the entry belongs to (above it).
const TREE_KINDS = [
  { id: "family", label: "Family tree", upKeys: [], downKeys: [], upWord: "child of", downWord: "parent of" },
  { id: "command", label: "Chain of command", upKeys: [], downKeys: ["subordinates"], upWord: "reports to", downWord: "commands" },
  { id: "membership", label: "Membership", upKeys: ["members", "parent_factions"], downKeys: [], upWord: "belongs to", downWord: "contains" },
  { id: "mentorship", label: "Mentorship", upKeys: ["mentors"], downKeys: [], upWord: "taught by", downWord: "teaches" },
];
const isKindTree = (kind) => !!kind && kind.id !== "family";
const capFirst = (s) => String(s === null || s === undefined ? "" : s).replace(/^./, (c) => c.toUpperCase());
// The kinds on offer: the built-in ones, then `settings.treeKinds` merged over them by id (a custom id adds a kind).
// A custom entry may leave any field out; the family kind can only be renamed.
function treeKinds(settings) {
  const out = TREE_KINDS.map((k) => Object.assign({}, k, { upKeys: k.upKeys.slice(), downKeys: k.downKeys.slice() }));
  const custom = settings && Array.isArray(settings.treeKinds) ? settings.treeKinds : [];
  const word = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const keys = (v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((x) => String(x).trim()).filter(Boolean);
  for (const c of custom) {
    if (!c || typeof c !== "object") continue;
    const id = String(c.id === undefined || c.id === null ? "" : c.id).trim().toLowerCase();
    if (!id) continue;
    let k = out.find((x) => x.id === id);
    if (!k) { k = { id, label: id, upKeys: [], downKeys: [], upWord: "reports to", downWord: "commands" }; out.push(k); }
    if (word(c.label)) k.label = word(c.label);
    if (word(c.upWord)) k.upWord = word(c.upWord);
    if (word(c.downWord)) k.downWord = word(c.downWord);
    if (id === "family") continue;
    if (c.upKeys !== undefined) k.upKeys = keys(c.upKeys);
    if (c.downKeys !== undefined) k.downKeys = keys(c.downKeys);
  }
  return out.filter((k) => k.id === "family" || k.upKeys.length || k.downKeys.length);
}
const treeKindById = (settings, id) => { const all = treeKinds(settings); return all.find((k) => k.id === String(id || "").trim().toLowerCase()) || all[0]; };

// entries: [{path, name, category, fm}] -> {nodes: Map path -> node, unions: Map, unresolved: [{path,key,name}]}
// `spouses` and `partners` both make a union (stored in node.spouses, so generations and ordering treat them alike);
// graph.unions tells them apart and keeps the dates from the free text.
// With a `kind` other than family (see treeKinds) the edges come from that kind's properties instead, there are no
// unions, and the graph carries `kind`; without one, nothing differs from the family graph.
function buildFamilyGraph(entries, kind) {
  const nodes = new Map(), byPath = new Map(), byName = new Map(), unresolved = [], unions = new Map(), bonds = new Map();
  const setBond = (parent, child, text) => { const k = parseBond(text); if (k && !bonds.has(parent + "|" + child)) bonds.set(parent + "|" + child, k); };
  const mk =(path, name, category, fm, missing) => {
    const n = { path, name, category: category || "", fm: fm || {}, parents: new Set(), children: new Set(), spouses: new Set(), kin: new Set(), listed: new Map() };
    if (missing) n.missing = true;
    return n;
  };
  for (const e of entries || []) {
    nodes.set(e.path, mk(e.path, e.name, e.category, e.fm));
    byPath.set(e.path.replace(/\.md$/i, "").toLowerCase(), e.path);
    if (!byName.has(String(e.name || "").toLowerCase())) byName.set(String(e.name || "").toLowerCase(), e.path);
  }
  const resolve = (raw) => byPath.get(linkTarget(raw).replace(/\.md$/i, "").toLowerCase()) || byName.get(linkName(raw).toLowerCase()) || null;
  const addUnion = (a, b, kind, text) => {
    a.spouses.add(b.path); b.spouses.add(a.path);
    if (!a.listed.has(b.path)) a.listed.set(b.path, a.listed.size);
    const key = pairKey(a.path, b.path), info = parseMarriageText(text);
    let u = unions.get(key);
    if (!u) { u = { a: a.path < b.path ? a.path : b.path, b: a.path < b.path ? b.path : a.path, kind, start: null, end: null, startKey: null, endKey: null, divorced: false }; unions.set(key, u); }
    if (kind === "marriage") u.kind = "marriage";
    else if (kind === "partner" && u.kind === "lover") u.kind = "partner";
    if (u.startKey === null && info.startKey !== null) { u.start = info.start; u.startKey = info.startKey; }
    if (u.endKey === null && info.endKey !== null) { u.end = info.end; u.endKey = info.endKey; }
    if (info.divorced) u.divorced = true;
  };
  const link = {
    parents: (a, b, t) => { a.parents.add(b.path); b.children.add(a.path); setBond(b.path, a.path, t); },
    children: (a, b, t) => { a.children.add(b.path); b.parents.add(a.path); setBond(a.path, b.path, t); },
    spouses: (a, b, t) => addUnion(a, b, "marriage", t),
    partners: (a, b, t) => addUnion(a, b, "partner", t),
    lovers: (a, b, t) => addUnion(a, b, "lover", t),
    family: (a, b) => { a.kin.add(b.path); b.kin.add(a.path); },
  };
  // A name that has no note yet still appears in the tree, as a "missing" card, so
  // the family stays whole. It is also listed under the notes on the data.
  const ghosts = new Map();
  const ghostFor = (name) => {
    const id = "?missing:" + name.toLowerCase();
    if (!ghosts.has(id)) ghosts.set(id, mk(id, name, "", {}, true));
    return ghosts.get(id);
  };
  const asKind = isKindTree(kind) ? kind : null;
  const kindLinks = (n) => {
    const faction = String(n.category || "").trim().toLowerCase() === "faction";
    for (const [keys, side] of [[asKind.upKeys, "up"], [asKind.downKeys, "down"]]) for (const key of keys) {
      const dir = key === "members" ? (faction ? "down" : "up") : side;
      for (const raw of flat(n.fm[key])) {
        const it = splitItem(raw), name = linkName(it.link), p = name ? resolve(it.link) : null;
        let other = null;
        if (name && !p) {
          if (azurHiddenLink(it.link, n.path)) continue;
          unresolved.push({ path: n.path, key, name });
          other = ghostFor(name);
        } else if (p && p !== n.path) other = nodes.get(p);
        if (!other) continue;
        const [above, below] = dir === "up" ? [other, n] : [n, other];
        above.children.add(below.path); below.parents.add(above.path);
      }
    }
  };
  for (const n of Array.from(nodes.values())) {
    if (asKind) { kindLinks(n); continue; }
    // what the note says about each tie: words after the link (older notes) or its tie_details list
    const said = azurTieDetails(n.fm);
    for (const key of REL_KEYS) for (const raw of flat(n.fm[key])) {
      const it = splitItem(raw), name = linkName(it.link), p = name ? resolve(it.link) : null;
      const text = it.text || azurTieFor(said, it.link);
      if (name && !p && azurHiddenLink(it.link, n.path)) continue;
      if (name && !p) {
        unresolved.push({ path: n.path, key, name });
        link[key](n, ghostFor(name), text);
      } else if (p && p !== n.path) link[key](n, nodes.get(p), text);
    }
  }
  for (const [id, g] of ghosts) nodes.set(id, g);
  return asKind ? { nodes, unresolved, unions, bonds, kind: asKind } : { nodes, unresolved, unions, bonds };
}
// The graph of a tree kind from entries (see treeKinds); kind `family` or none gives the family graph.
const buildKindGraph = (entries, kind) => buildFamilyGraph(entries, kind);

// The partners of a person in life order: by marriage start when written, else as listed in the person's own
// `spouses` / `partners` (listing order counts as time), else by the partner's birth. A dated partner keeps to
// the slots of the dated ones, so undated ones stay where the list puts them. Each record says how the
// union ended: "divorce", "death" (written end in the partner's death year, or the partner died before the
// next marriage began), "end" (some other written end) or null. `only` limits the partners to a set of paths.
function orderPartners(graph, p, only) {
  const n = graph.nodes.get(p);
  if (!n) return [];
  const list = Array.from(n.spouses).filter((q) => graph.nodes.has(q) && (!only || only.has(q)));
  const listed = (q) => (n.listed && n.listed.has(q) ? n.listed.get(q) : Infinity);
  list.sort((a, b) => (listed(a) === listed(b) ? 0 : listed(a) < listed(b) ? -1 : 1) || cmpPeople(graph, a, b));
  const sk = (q) => { const u = unionOf(graph, p, q); return u ? u.startKey : null; };
  const slots = [];
  list.forEach((q, i) => { if (sk(q) !== null) slots.push(i); });
  const dated = slots.map((i) => list[i]).sort((a, b) => sk(a) - sk(b));
  slots.forEach((i, k) => { list[i] = dated[k]; });
  const yr = (k) => (k === null ? null : Math.floor(k / 10000));
  return list.map((q, i) => {
    const u = unionOf(graph, p, q) || {}, death = dateKey(flat(graph.nodes.get(q).fm.end)[0]);
    let endKey = u.endKey === undefined ? null : u.endKey, endKind = null;
    if (u.divorced) endKind = "divorce";
    else if (endKey !== null) endKind = death !== null && yr(death) === yr(endKey) ? "death" : "end";
    else {
      const nk = i + 1 < list.length ? sk(list[i + 1]) : null;
      if (death !== null && nk !== null && death < nk) { endKind = "death"; endKey = death; }
    }
    return { path: q, union: u, kind: u.kind || "marriage", startKey: sk(q), start: yr(sk(q)), endKey, end: yr(endKey), endKind };
  });
}
// What a union line needs to say: kind, years, how it ended, and the ordinal numbers (ordL for `a`, ordR for `b`)
// that show when that person has two or more partners.
function describeUnion(graph, a, b, only) {
  const u = unionOf(graph, a, b), ra = orderPartners(graph, a, only), rb = orderPartners(graph, b, only);
  const fa = ra.find((r) => r.path === b), fb = rb.find((r) => r.path === a), e = [fa, fb].find((r) => r && r.endKind);
  return {
    kind: u ? u.kind : "marriage", start: u && u.start !== null && u.start !== undefined ? u.start : null,
    end: e ? e.end : null, endKind: e ? e.endKind : null,
    ordL: fa && ra.length >= 2 ? ra.indexOf(fa) + 1 : null, ordR: fb && rb.length >= 2 ? rb.indexOf(fb) + 1 : null,
  };
}
// Lines of small text for a bar: ["m. 170", "to 190"]
function unionYears(u) {
  if (!u) return [];
  const out = [];
  if (u.start !== null && u.start !== undefined) out.push((u.kind === "partner" ? "p. " : u.kind === "lover" ? "l. " : "m. ") + u.start);
  if (u.end !== null && u.end !== undefined) out.push("to " + u.end + (u.endKind === "divorce" ? " div." : ""));
  else if (u.endKind === "divorce") out.push("div.");
  return out;
}
// Children of one person by a different partner: they share a parent, and each has a parent the other lacks.
function halfSiblings(graph, path, only) {
  const n = graph.nodes.get(path), out = new Set();
  if (!n) return [];
  for (const par of n.parents) for (const sib of graph.nodes.get(par).children) {
    if (sib === path || (only && !only.has(sib))) continue;
    const s = graph.nodes.get(sib), common = Array.from(n.parents).filter((x) => s.parents.has(x)).length;
    if (common && common < n.parents.size && common < s.parents.size) out.add(sib);
  }
  return sortedPaths(graph, out);
}
// Words for the tooltip of a line
function describeEdge(graph, e) {
  const nm = (p) => (graph.nodes.has(p) ? graph.nodes.get(p).name : String(p));
  const pad = (y) => String(y).padStart(4, "0");
  if (e.kind === "couple") {
    const u = e.u || {}, s = u.start !== null && u.start !== undefined ? pad(u.start) : "", en = u.end !== null && u.end !== undefined ? pad(u.end) : "";
    const when = s && en ? s + " to " + en : s ? "from " + s : en ? "until " + en : "";
    const how = u.endKind === "divorce" ? "divorced" : u.endKind === "death" ? "ended by death" : "";
    return (u.kind === "partner" ? "Partners: " : u.kind === "lover" ? "Lovers: " : "Marriage: ") + nm(e.from) + " and " + nm(e.to) + (when ? ", " + when : "") + (how ? ", " + how : "");
  }
  if (e.kind === "kin") return "Kin: " + nm(e.from) + " and " + nm(e.to);
  const ps = (e.parents || []).map(nm).join(" and ");
  if (graph.kind) return e.kind === "leg" ? nm(e.to) + " " + graph.kind.upWord + " " + ps : ps + " " + graph.kind.downWord + " the ones below";
  if (e.kind === "leg") return (e.bond ? BOND_WORDS[e.bond].parent.replace(/^./, (c) => c.toUpperCase()) : "Parent") + ": " + ps + " to " + nm(e.to);
  return "Parent: " + ps + ", to the children below";
}

function walk(graph, seeds, next) {
  const seen = new Set(seeds), q = Array.from(seeds);
  for (let i = 0; i < q.length; i++) {
    const n = graph.nodes.get(q[i]);
    if (n) for (const x of next(n)) if (!seen.has(x) && graph.nodes.has(x)) { seen.add(x); q.push(x); }
  }
  return seen;
}
// "lineage": ancestors, descendants, siblings and spouses; "whole": the connected component
function familyComponent(graph, startPath, mode) {
  if (!graph.nodes.has(startPath)) return new Set();
  if (mode === "whole") return walk(graph, [startPath], (n) => [...n.parents, ...n.children, ...n.spouses]);
  // "ancestors" and "descendants" follow one direction only, and add the partners so every union shows
  if (mode === "ancestors" || mode === "descendants") {
    const line = walk(graph, [startPath], mode === "ancestors" ? (n) => n.parents : (n) => n.children);
    for (const p of Array.from(line)) for (const s of graph.nodes.get(p).spouses) line.add(s);
    return line;
  }
  const set = new Set([...walk(graph, [startPath], (n) => n.parents), ...walk(graph, [startPath], (n) => n.children)]);
  for (const p of Array.from(set)) for (const par of graph.nodes.get(p).parents) for (const sib of graph.nodes.get(par).children) set.add(sib);
  for (const p of Array.from(set)) for (const s of graph.nodes.get(p).spouses) set.add(s);
  return set;
}

// Cycles along parent -> child edges (someone is their own ancestor): arrays of paths.
function findCycles(graph, only) {
  const color = new Map(), stack = [], out = [], keys = new Set();
  const inScope = (p) => graph.nodes.has(p) && (!only || only.has(p));
  const visit = (p) => {
    color.set(p, 1);
    stack.push(p);
    for (const c of sortedPaths(graph, graph.nodes.get(p).children)) {
      if (!inScope(c)) continue;
      if (!color.get(c)) visit(c);
      else if (color.get(c) === 1) {
        const cyc = stack.slice(stack.indexOf(c)), key = cyc.slice().sort().join("|");
        if (!keys.has(key)) { keys.add(key); out.push(cyc); }
      }
    }
    stack.pop();
    color.set(p, 2);
  };
  for (const p of sortedPaths(graph, Array.from(graph.nodes.keys()).filter(inScope))) if (!color.get(p)) visit(p);
  return out;
}
// BFS from the start node: parent = gen-1, child = gen+1, spouse = same. First assignment wins, so
// contradictory data cannot loop; contradictions are reported in `conflicts`, cycles in `cycles`.
function assignGenerations(nodeSet, graph, startPath) {
  const set = nodeSet instanceof Set ? nodeSet : new Set(nodeSet), gen = new Map();
  const roots = (startPath && set.has(startPath) ? [startPath] : []).concat(sortedPaths(graph, set));
  for (const r of roots) {
    if (gen.has(r)) continue;
    gen.set(r, 0);
    const q = [r];
    for (let i = 0; i < q.length; i++) {
      const n = graph.nodes.get(q[i]), g = gen.get(q[i]);
      const nb = [[n.parents, -1], [n.spouses, 0], [n.children, 1]];
      for (const [s, d] of nb) for (const x of sortedPaths(graph, s)) if (set.has(x) && !gen.has(x)) { gen.set(x, g + d); q.push(x); }
    }
  }
  const conflicts = [];
  for (const p of set) {
    const n = graph.nodes.get(p);
    for (const q of n.parents) if (set.has(q) && gen.get(q) >= gen.get(p)) conflicts.push({ a: q, b: p, kind: "parent" });
    for (const q of n.spouses) if (set.has(q) && p < q && gen.get(q) !== gen.get(p)) conflicts.push({ a: p, b: q, kind: "spouse" });
  }
  const vals = Array.from(new Set(gen.values())).sort((a, b) => a - b);
  const dense = new Map(), layers = vals.map(() => []);
  for (const p of sortedPaths(graph, set)) { dense.set(p, vals.indexOf(gen.get(p))); layers[dense.get(p)].push(p); }
  return { gen: dense, layers, conflicts, cycles: findCycles(graph, set) };
}
// One row of connected partners, in a good left to right order. A person with two partners sits between them
// (first partner left, second right); a person with three or more sits at the left end with the partners to
// the right in order. Every card of the row is tried as the first card and the order with the fewest broken
// rules wins; `pref` breaks ties (the default start).
function arrangeCluster(comp, graph, pref) {
  if (comp.length < 2) return comp.slice();
  const set = new Set(comp), pl = new Map(comp.map((x) => [x, orderPartners(graph, x, set).map((r) => r.path)]));
  const build = (s) => {
    const seq = [s], done = new Set([s]);
    const place = (x) => {
      const ps = pl.get(x), fresh = ps.filter((q) => !done.has(q));
      if (!fresh.length) return;
      const left = ps.length === 2 && ps[0] === fresh[0] ? [fresh[0]] : [], right = fresh.filter((q) => !left.includes(q));
      seq.splice(seq.indexOf(x), 0, ...left);
      seq.splice(seq.indexOf(x) + 1, 0, ...right);
      left.concat(right).forEach((q) => done.add(q));
      left.concat(right).forEach(place);
    };
    place(s);
    return seq;
  };
  const penalty = (seq) => {
    const pos = new Map(seq.map((x, i) => [x, i]));
    let pen = 0;
    for (const x of comp) {
      const ps = pl.get(x);
      if (ps.length === 2 && !(pos.get(ps[0]) < pos.get(x) && pos.get(x) < pos.get(ps[1]))) pen += 1;
      if (ps.length >= 3) ps.forEach((q, i) => { if (pos.get(q) < pos.get(x)) pen += 1; if (i && pos.get(q) < pos.get(ps[i - 1])) pen += 1; });
      ps.forEach((q) => { pen += 0.01 * (Math.abs(pos.get(q) - pos.get(x)) - 1); });
    }
    return pen;
  };
  let best = null, bestPen = Infinity;
  for (const s of comp.slice().sort(pref)) {
    const seq = build(s), pen = penalty(seq);
    if (seq.length === comp.length && pen < bestPen - 1e-9) { best = seq; bestPen = pen; }
  }
  return best || comp.slice().sort(pref);
}
// Reduce crossings: couples adjacent, siblings together (by birth), then barycenter sweeps.
function orderGenerations(layers, graph, opts) {
  const sweeps = opts && opts.sweeps > 0 ? opts.sweeps : 4, layerOf = new Map();
  layers.forEach((l, i) => l.forEach((p) => layerOf.set(p, i)));
  const cmp = (a, b) => cmpPeople(graph, a, b), above = (p, li) => Array.from(graph.nodes.get(p).parents).filter((x) => layerOf.get(x) === li - 1);
  const unitsOf = (layer, li) => {
    const seen = new Set(), units = [];
    for (const p of sortedPaths(graph, layer)) {
      if (seen.has(p)) continue;
      const comp = [p];
      seen.add(p);
      for (let i = 0; i < comp.length; i++) for (const s of graph.nodes.get(comp[i]).spouses) if (layer.includes(s) && !seen.has(s)) { seen.add(s); comp.push(s); }
      const deg = (x) => Array.from(graph.nodes.get(x).spouses).filter((s) => comp.includes(s)).length;
      const hp = (x) => (above(x, li).length ? 1 : 0);
      units.push(arrangeCluster(comp, graph, (a, b) => deg(a) - deg(b) || hp(b) - hp(a) || cmp(a, b)));
    }
    return units;
  };
  const blocksOf = (layer, li) => {
    const groups = new Map(), out = [];
    for (const u of unitsOf(layer, li)) {
      const a = u.find((m) => above(m, li).length) || u[0], key = above(a, li).length ? above(a, li).sort().join("|") : null;
      if (key !== null && groups.has(key)) groups.get(key).items.push({ u, a });
      else { const b = { items: [{ u, a }] }; out.push(b); if (key !== null) groups.set(key, b); }
    }
    out.forEach((b) => b.items.sort((x, y) => cmp(x.a, y.a)));
    return out;
  };
  const members = (b) => b.items.reduce((a, it) => a.concat(it.u), []);
  const order = layers.map((l, i) => blocksOf(l, i));
  if (order.length) order[0].sort((a, b) => cmp(a.items[0].a, b.items[0].a));
  const pos = new Map();
  const reindex = (li) => { let i = 0; order[li].forEach((b) => members(b).forEach((p) => pos.set(p, (i++ + 0.5) / layers[li].length))); };
  order.forEach((_, i) => reindex(i));
  const sortLayer = (li, ref, up) => {
    const rows = order[li].map((b) => {
      const ms = members(b), refs = [];
      for (const m of ms) for (const x of up ? graph.nodes.get(m).parents : graph.nodes.get(m).children) if (layerOf.get(x) === ref) refs.push(pos.get(x));
      const cur = mean(ms.map((m) => pos.get(m)));
      return { b, cur, k: refs.length ? mean(refs) : cur };
    });
    order[li] = rows.sort((a, c) => a.k - c.k || a.cur - c.cur).map((r) => r.b);
    reindex(li);
  };
  for (let s = 0; s < sweeps; s++) {
    for (let i = 1; i < order.length; i++) sortLayer(i, i - 1, true);
    for (let i = order.length - 2; i >= 0; i--) sortLayer(i, i + 1, false);
  }
  return order.map((bs) => bs.reduce((a, b) => a.concat(members(b)), []));
}
// layers: ordered arrays of paths. Returns {nodes: Map path -> {x,y,w,h,kin?}, edges, width, height, rows}.
// edges: {kind: "couple"|"drop"|"rail"|"leg"|"kin", pts: [[x,y],...]}
//  couple: style "line" (straight between neighbours), "bracket" (a rectangular arc below the cards), "arc" (over the
//          cards, for partners not next to each other) or "line" vertical; `mid` is the middle of the bar, `u` says
//          what kind of union it is and how it ended (see describeUnion). A couple's children hang from `mid`.
//  drop, rail, leg: parent to child lines, `parents` lists the parents; a leg also has `to` (the child).
// Partners sit in a cluster (a run of cards in a row). Partners of a person with three or more partners are joined
// by brackets at growing depth, so bars never cross each other or a card. A row gets taller by its deepest bracket.
function layoutTree(layers, opts) {
  const o = Object.assign({ w: 124, h: 64, gapX: 28, coupleGap: 64, gapY: 64, pad: 24, graph: null, kin: null, rounds: 3, lvl0: 16, lvlH: 14, railH: 8 }, opts || {});
  const g = o.graph, step = o.w + o.coupleGap;
  const isSp = (a, b) => !!(g && g.nodes.has(a) && g.nodes.get(a).spouses.has(b));
  const layerOf = new Map(), clOf = new Map();
  layers.forEach((l, i) => l.forEach((p) => layerOf.set(p, i)));
  const cls = layers.map((layer, li) => {
    const out = [];
    layer.forEach((p) => {
      const last = out[out.length - 1];
      if (last && last.m.some((q) => isSp(q, p))) { last.m.push(p); last.wd += step; }
      else out.push({ m: [p], x: 0, wd: o.w, li });
    });
    return out;
  });
  const off = (p) => clOf.get(p).m.indexOf(p) * step + o.w / 2;
  const cxAbs = (p) => clOf.get(p).x + off(p);
  // the unions inside one cluster, in cluster coordinates: straight between neighbours, else a bracket
  const planUnions = (c) => {
    c.us = []; c.levels = 0;
    const ctr = (i) => i * step + o.w / 2;
    for (let i = 0; i < c.m.length; i++) for (let j = i + 1; j < c.m.length; j++) if (isSp(c.m[i], c.m[j])) c.us.push({ l: c.m[i], r: c.m[j], i, j });
    const cnt = (p) => c.m.filter((q) => isSp(p, q)).length;
    c.us.forEach((u) => { u.bracket = u.j - u.i > 1 || cnt(u.l) >= 3 || cnt(u.r) >= 3; u.mx = (u.i * step + o.w + u.j * step) / 2; });
    const br = c.us.filter((u) => u.bracket), ends = new Map();
    const add = (idx, u, key, other) => { if (!ends.has(idx)) ends.set(idx, []); ends.get(idx).push({ u, key, other }); };
    br.forEach((u) => { add(u.i, u, "lx", ctr(u.j)); add(u.j, u, "rx", ctr(u.i)); });
    // on a card's lower edge: bars going left (nearest first), then bars going right (farthest first)
    ends.forEach((list, idx) => {
      const L = list.filter((e) => e.other < ctr(idx)).sort((a, b) => b.other - a.other), R = list.filter((e) => e.other > ctr(idx)).sort((a, b) => b.other - a.other), all = L.concat(R);
      all.forEach((e, s) => { e.u[e.key] = idx * step + (o.w * (s + 1)) / (all.length + 1); });
    });
    br.sort((a, b) => (a.rx - a.lx) - (b.rx - b.lx) || a.lx - b.lx);
    const done = [];
    br.forEach((u) => {
      u.level = 1 + Math.max(0, ...done.filter((v) => Math.max(u.lx, v.lx) < Math.min(u.rx, v.rx)).map((v) => v.level));
      u.mx = (u.lx + u.rx) / 2;
      done.push(u);
      c.levels = Math.max(c.levels, u.level);
    });
  };
  cls.forEach((l) => l.forEach((c) => { c.m.forEach((p) => clOf.set(p, c)); planUnions(c); }));
  cls.forEach((l) => {
    let x = -(l.reduce((s, c) => s + c.wd, 0) + o.gapX * Math.max(0, l.length - 1)) / 2;
    l.forEach((c) => { c.x = x; x += c.wd + o.gapX; });
  });
  // child groups: children with the same parents. A group of two partners hangs from the middle of their bar.
  const gl = [], gof = new Map();
  if (g) {
    const by = new Map();
    layerOf.forEach((_, p) => {
      const ps = g.nodes.has(p) ? Array.from(g.nodes.get(p).parents).filter((x) => layerOf.has(x)).sort() : [];
      if (!ps.length) return;
      const key = ps.join("|");
      if (!by.has(key)) { const gr = { ps, cs: [], row: Math.max.apply(null, ps.map((x) => layerOf.get(x))) }; by.set(key, gr); gl.push(gr); }
      by.get(key).cs.push(p);
      gof.set(p, by.get(key));
    });
    gl.forEach((gr) => {
      const c0 = clOf.get(gr.ps[0]);
      gr.u = gr.ps.length === 2 && isSp(gr.ps[0], gr.ps[1]) && clOf.get(gr.ps[1]) === c0 ? c0.us.find((v) => (v.l === gr.ps[0] && v.r === gr.ps[1]) || (v.l === gr.ps[1] && v.r === gr.ps[0])) || null : null;
      gr.anchors = gr.u ? [{ c: c0, dx: gr.u.mx }] : gr.ps.map((p) => ({ c: clOf.get(p), dx: off(p) }));
    });
  }
  const byCl = new Map();
  gl.forEach((gr) => gr.anchors.forEach((a) => { if (!byCl.has(a.c)) byCl.set(a.c, []); byCl.get(a.c).push({ gr, a }); }));
  const pack = (row, want) => {
    const f = [], b = [];
    for (let i = 0; i < row.length; i++) f[i] = Math.max(want[i], i ? f[i - 1] + row[i - 1].wd + o.gapX : -Infinity);
    for (let i = row.length - 1; i >= 0; i--) b[i] = Math.min(want[i], i < row.length - 1 ? b[i + 1] - row[i].wd - o.gapX : Infinity);
    row.forEach((c, i) => { c.x = (f[i] + b[i]) / 2; });
  };
  const retarget = (li, up) => pack(cls[li], cls[li].map((c) => {
    const cand = [];
    if (up) {
      (byCl.get(c) || []).forEach(({ gr, a }) => {
        const ks = gr.cs.filter((k) => layerOf.get(k) === li + 1);
        if (ks.length) cand.push(mean(ks.map(cxAbs)) - a.dx);
      });
    } else {
      c.m.forEach((p) => {
        const gr = gof.get(p), as = gr ? gr.anchors.filter((a) => a.c.li === li - 1) : [];
        if (as.length) cand.push(mean(as.map((a) => a.c.x + a.dx)) - off(p));
      });
    }
    return cand.length ? mean(cand) : c.x;
  }));
  for (let r = 0; g && r < o.rounds; r++) {
    for (let li = 1; li < layers.length; li++) retarget(li, false);
    for (let li = layers.length - 2; li >= 0; li--) retarget(li, true);
  }
  // kin row and the shift that puts the leftmost card at the padding
  const kinNames = o.kin && layerOf.has(o.kin.focus) ? o.kin.paths.filter((p) => !layerOf.has(p)) : [];
  const kinX = [];
  if (kinNames.length) {
    let kx = cxAbs(o.kin.focus) - (kinNames.length * o.w + (kinNames.length - 1) * o.gapX) / 2;
    kinNames.forEach(() => { kinX.push(kx); kx += o.w + o.gapX; });
  }
  let minX = Infinity;
  cls.forEach((l) => l.forEach((c) => { minX = Math.min(minX, c.x); }));
  kinX.forEach((x) => { minX = Math.min(minX, x); });
  const shift = o.pad - (isFinite(minX) ? minX : 0);
  cls.forEach((l) => l.forEach((c) => { c.x += shift; }));
  // rails of the groups of one row at different heights when their spans meet
  const abs = (a) => a.c.x + a.dx;
  gl.forEach((gr) => {
    const xs = gr.anchors.map(abs).concat(gr.cs.map(cxAbs));
    gr.lo = Math.min.apply(null, xs); gr.hi = Math.max.apply(null, xs);
  });
  const slotsN = layers.map(() => 0), placed = layers.map(() => []);
  gl.slice().sort((a, b) => a.lo - b.lo || a.hi - b.hi).forEach((gr) => {
    const used = new Set(placed[gr.row].filter((v) => Math.max(v.lo, gr.lo) < Math.min(v.hi, gr.hi) + 6).map((v) => v.slot));
    let s = 0;
    while (used.has(s)) s++;
    gr.slot = s; placed[gr.row].push(gr); slotsN[gr.row] = Math.max(slotsN[gr.row], s + 1);
  });
  const zone = layers.map((_, li) => { const lv = Math.max(0, ...cls[li].map((c) => c.levels)); return lv ? o.lvl0 + (lv - 1) * o.lvlH + 8 : 0; });
  const gapEff = layers.map((_, li) => Math.max(o.gapY, 30 + slotsN[li] * o.railH));
  const ys = [];
  let yy = o.pad;
  layers.forEach((_, li) => { ys[li] = yy; yy += o.h + zone[li] + gapEff[li]; });
  const nodes = new Map();
  cls.forEach((l, li) => l.forEach((c) => c.m.forEach((p, i) => nodes.set(p, { x: c.x + i * step, y: ys[li], w: o.w, h: o.h }))));
  const last = layers.length - 1, kinY = last >= 0 ? ys[last] + o.h + zone[last] + o.gapY * 1.2 : o.pad;
  kinNames.forEach((p, i) => nodes.set(p, { x: kinX[i] + shift, y: kinY, w: o.w, h: o.h, kin: true }));
  let W = 0, H = last >= 0 ? ys[last] + o.h + zone[last] : 0;
  nodes.forEach((b) => { W = Math.max(W, b.x + b.w); H = Math.max(H, b.y + b.h); });

  const edges = [], seen = new Set(), bottom = (b) => b.y + b.h, mid = (b) => b.x + b.w / 2, only = new Set(layerOf.keys());
  const lvlY = (row, level) => ys[row] + o.h + o.lvl0 + (level - 1) * o.lvlH;
  if (g) {
    for (const [a, A] of nodes) {
      if (A.kin) continue;
      for (const b of g.nodes.get(a).spouses) {
        const B = nodes.get(b), key = pairKey(a, b);
        if (!B || B.kin || seen.has(key)) continue;
        seen.add(key);
        const [l, r] = A.x <= B.x ? [a, b] : [b, a], L = nodes.get(l), R = nodes.get(r), ca = clOf.get(l), cb = clOf.get(r);
        let e;
        if (L.y === R.y && ca === cb) {
          const u = ca.us.find((v) => v.l === l && v.r === r);
          if (u && u.bracket) {
            const ly = lvlY(ca.li, u.level), ax = ca.x + u.lx, bx = ca.x + u.rx;
            e = { style: "bracket", pts: [[ax, bottom(L)], [ax, ly], [bx, ly], [bx, bottom(R)]], mid: [(ax + bx) / 2, ly] };
          } else e = { style: "line", pts: [[L.x + o.w, L.y + o.h / 2], [R.x, R.y + o.h / 2]], mid: [(L.x + o.w + R.x) / 2, L.y + o.h / 2] };
        } else if (L.y === R.y) {
          e = { style: "arc", pts: [[mid(L), L.y], [mid(L), L.y - 12], [mid(R), R.y - 12], [mid(R), R.y]], mid: [(mid(L) + mid(R)) / 2, L.y - 12] };
        } else {
          const [u, d] = L.y <= R.y ? [L, R] : [R, L];
          e = { style: "line", pts: [[mid(u), bottom(u)], [mid(d), d.y]], mid: [(mid(u) + mid(d)) / 2, (bottom(u) + d.y) / 2] };
        }
        edges.push(Object.assign({ kind: "couple", from: l, to: r, u: describeUnion(g, l, r, only) }, e));
      }
    }
    for (const gr of gl) {
      const P = gr.ps.map((p) => nodes.get(p)), C = gr.cs.map((c) => nodes.get(c)), row = gr.row;
      const pb = Math.max.apply(null, P.map(bottom)), ct = Math.min.apply(null, C.map((b) => b.y));
      const rail = ct - pb - zone[row] > 24 ? pb + zone[row] + gapEff[row] / 2 + (gr.slot - (slotsN[row] - 1) / 2) * o.railH : pb + 10;
      let anchors;
      if (gr.u) {
        const c0 = gr.anchors[0].c, L = nodes.get(gr.u.l);
        anchors = [[c0.x + gr.u.mx, gr.u.bracket ? lvlY(c0.li, gr.u.level) : L.y + o.h / 2]];
      } else anchors = P.map((b) => [mid(b), bottom(b)]);
      anchors.forEach((a) => edges.push({ kind: "drop", pts: [a, [a[0], rail]], parents: gr.ps }));
      const xs = anchors.map((a) => a[0]).concat(C.map(mid)), lo = Math.min.apply(null, xs), hi = Math.max.apply(null, xs);
      if (hi > lo) edges.push({ kind: "rail", pts: [[lo, rail], [hi, rail]], parents: gr.ps });
      // a leg is drawn as adopted, step or foster only when every parent of the group is tied to the child that way
      const legBond = (c) => { const bs = gr.ps.map((p) => bondOf(g, p, c)); return bs.every(Boolean) ? bs[0] : null; };
      gr.cs.forEach((c, i) => edges.push({ kind: "leg", pts: [[mid(C[i]), rail], [mid(C[i]), C[i].y]], to: c, parents: gr.ps, bond: legBond(c) }));
    }
  }
  const F = kinNames.length && nodes.get(o.kin.focus);
  kinNames.forEach((p) => edges.push({ kind: "kin", pts: [[mid(F), bottom(F)], [mid(nodes.get(p)), nodes.get(p).y]], from: o.kin.focus, to: p }));
  return { nodes, edges, width: W + o.pad, height: H + o.pad, rows: ys };
}
// One row of people and their marriages: the best order for them and the bars between them (no children).
function layoutMarriages(graph, paths, opts) {
  const order = orderGenerations([sortedPaths(graph, paths)], graph)[0];
  return Object.assign({ order }, layoutTree([order], Object.assign({ graph }, opts || {})));
}
// Messages about data problems; `only` (a Set of paths) limits them to people on screen.
function findProblems(graph, only) {
  const found = [], nm = (p) => graph.nodes.get(p).name, yr = (k) => Math.floor(k / 10000);
  for (const cyc of findCycles(graph)) found.push({ paths: cyc, msg: nm(cyc[0]) + (graph.kind ? " is above themselves (" : " is their own ancestor (") + cyc.map(nm).concat(nm(cyc[0])).join(" > ") + ")" });
  // births, parent counts and bonds are about families only
  if (!graph.kind) for (const n of graph.nodes.values()) {
    const cb = birthOf(graph, n.path);
    for (const p of n.parents) {
      const pb = birthOf(graph, p);
      if (cb !== null && pb !== null && pb > cb) found.push({ paths: [n.path, p], msg: nm(p) + " (b. " + yr(pb) + ") is a parent of " + n.name + " (b. " + yr(cb) + ") but was born later" });
    }
    // adoptive, step and foster parents do not count: a child may have two birth parents and more besides
    const birth = Array.from(n.parents).filter((p) => !bondOf(graph, p, n.path));
    if (birth.length > 2) found.push({ paths: [n.path], msg: n.name + " has " + birth.length + " parents listed (" + sortedPaths(graph, birth).map(nm).join(", ") + ")" });
  }
  for (const u of graph.unresolved || []) if (graph.nodes.has(u.path)) found.push({ paths: [u.path], msg: "No note yet for \"" + u.name + "\" (" + u.key + " of " + nm(u.path) + ")" });
  return found.filter((f) => !only || f.paths.some((p) => only.has(p))).map((f) => f.msg);
}
// "parent", "child", "spouse", "sibling", "kin", then wider labels
function relationOf(graph, focusPath, path, ctx) {
  const f = graph.nodes.get(focusPath), n = graph.nodes.get(path);
  if (!f || !n) return "";
  if (focusPath === path) return "focus";
  if (f.parents.has(path)) { const b = bondOf(graph, path, focusPath); if (b) return BOND_WORDS[b].parent; }
  if (f.children.has(path)) { const b = bondOf(graph, focusPath, path); if (b) return BOND_WORDS[b].child; }
  for (const [set, label] of [[f.parents, "parent"], [f.children, "child"], [f.spouses, "spouse"]]) if (set.has(path)) return label === "spouse" ? (["partner", "lover"].includes((unionOf(graph, focusPath, path) || {}).kind) ? unionOf(graph, focusPath, path).kind : label) : label;
  if (Array.from(f.parents).some((p) => n.parents.has(p))) return "sibling";
  if (f.kin.has(path)) return "kin";
  if (((ctx && ctx.up) || walk(graph, [focusPath], (x) => x.parents)).has(path)) return "ancestor";
  if (((ctx && ctx.down) || walk(graph, [focusPath], (x) => x.children)).has(path)) return "descendant";
  return "relative";
}
// What a card says about its place next to the focus in a tree kind, in the kind's words ("commands Mira",
// "reports to Mira", "above Mira"); "" for the focus and for a graph without a kind.
function kindRelation(graph, focusPath, path, rel) {
  const k = graph && graph.kind, f = graph && graph.nodes.get(focusPath);
  if (!k || !f || !rel || rel === "focus") return "";
  const fn = f.name;
  if (rel === "parent") return k.downWord + " " + fn;
  if (rel === "child") return k.upWord + " " + fn;
  if (rel === "ancestor") return "above " + fn;
  if (rel === "descendant") return "below " + fn;
  if (rel === "sibling") return "same level as " + fn;
  return "";
}
// Whole pipeline, pure: entries + focus -> everything the view draws. `kind` (see treeKinds) picks another
// hierarchy than the family; kin and unions never appear in it.
function computeTree(entries, focusPath, mode, showKin, kind) {
  const graph = buildFamilyGraph(entries, kind), focus = graph.nodes.get(focusPath);
  if (!focus) return { graph, empty: true, set: new Set(), problems: [] };
  const set = familyComponent(graph, focusPath, mode);
  const kin = showKin && !graph.kind ? sortedPaths(graph, focus.kin).filter((k) => !set.has(k)) : [];
  const problems = findProblems(graph, set);
  if (set.size <= 1 && !kin.length) return { graph, empty: true, set, problems };
  const ag = assignGenerations(set, graph, focusPath);
  ag.conflicts.forEach((c) => problems.push(graph.nodes.get(c.a).name + " and " + graph.nodes.get(c.b).name + ": generations contradict each other (" + c.kind + ")"));
  const layers = orderGenerations(ag.layers, graph);
  const layout = layoutTree(layers, { graph, kin: kin.length ? { focus: focusPath, paths: kin } : null });
  return { graph, set, layers, layout, ag, problems, empty: false };
}
// ---------- view ----------
function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const NS = "http://www.w3.org/2000/svg";
  const excluded = () => {
    const ex = plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [];
    return (p) => ex.some((x) => x && p.startsWith(x)) || !azurPathVisible(p);
  };
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const isEntryFm = (fm) => !!fm && ENTRY_TYPES.includes(String(flat(fm.type)[0] || "").trim().toLowerCase());
  const isEntryFile = (f) => f instanceof obsidian.TFile && f.extension === "md" && isEntryFm(fmOf(f));
  const svg = (parent, tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    parent.appendChild(e);
    return e;
  };
  const pathD = (pts) => pts.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ");
  // The small sign in the middle of a bar: two interlocked rings for a marriage, a filled dot for partners.
  function glyph(parent, kind) {
    if (kind === "lover") {
      svg(parent, "rect", { class: "azur-family-mark-bg", x: -6, y: -5.5, width: 12, height: 11 });
      svg(parent, "path", { class: "azur-family-heart", d: "M0 3.6 C-.3 2 -4 1.4 -4 -1.2 C-4 -2.9 -1.6 -3.8 0 -1.8 C1.6 -3.8 4 -2.9 4 -1.2 C4 1.4 .3 2 0 3.6 Z" });
    } else if (kind === "partner") {
      svg(parent, "rect", { class: "azur-family-mark-bg", x: -5, y: -5, width: 10, height: 10 });
      svg(parent, "circle", { class: "azur-family-dot", cx: 0, cy: 0, r: 3 });
    } else {
      svg(parent, "rect", { class: "azur-family-mark-bg", x: -8, y: -5.5, width: 16, height: 11 });
      svg(parent, "circle", { class: "azur-family-ring", cx: -2.8, cy: 0, r: 3.8 });
      svg(parent, "circle", { class: "azur-family-ring", cx: 2.8, cy: 0, r: 3.8 });
    }
  }
  function collectEntries(focusPath) {
    const inScope = azurScope(plugin.settings, focusPath);
    return app.vault.getMarkdownFiles().map((f) => ({ f, fm: inScope(f.path) ? fmOf(f) : null })).filter((x) => isEntryFm(x.fm))
      .map((x) => ({ path: x.f.path, name: x.f.basename, category: flat(x.fm.category)[0] || "", fm: x.fm }));
  }

  class FamilyView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      Object.assign(this, { file: null, kindId: "family", kindSig: "", headerLabel: "", mode: "lineage", showKin: false, legend: false, history: [], scale: 1, autoFit: true, tree: null, svgEl: null, shown: new Set(), dragged: false, endDrag: null, closed: false, unsubFocus: null, focusSeen: new Map() });
      this.followSoon = makeDebounce(() => this.follow(), 300);
      this.renderSoon = makeDebounce(() => this.render(), 500);
      // a picture was measured: draw again, keeping the zoom and the place in the canvas
      this.focusSoon = makeDebounce(() => {
        if (this.closed || !this.canvasEl) return;
        const fit = this.autoFit;
        this.autoFit = false;
        this.render();
        this.autoFit = fit;
      }, 200);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.kind().label; }
    getIcon() { return this.isKindTree() ? "git-fork" : "git-branch"; }
    getState() { return { path: this.file ? this.file.path : null, mode: this.mode, kin: this.showKin, legend: this.legend, kind: this.kindId }; }
    // the tree kinds on offer (built in, with the user's own from the settings) and the one in use
    kinds() { return treeKinds(plugin.settings); }
    kind() { return treeKindById(plugin.settings, this.kindId); }
    isKindTree() { return isKindTree(this.kind()); }
    setKind(id, silent) {
      const k = String(id || "family");
      if (k === this.kindId) return;
      this.kindId = k; this.autoFit = true;
      if (!silent) this.render();
    }
    // used by the open commands: another kind and/or another entry, drawn once
    showKind(id, file) {
      if (id) this.setKind(id, true);
      if (file) this.setFile(file, true);
      this.autoFit = true; this.render();
    }
    async setState(state, result) {
      if (state) {
        const f = state.path ? app.vault.getAbstractFileByPath(state.path) : null;
        if (f instanceof obsidian.TFile) this.file = f;
        if (["lineage", "ancestors", "descendants", "whole"].includes(state.mode)) this.mode = state.mode;
        if (typeof state.kin === "boolean") this.showKin = state.kin;
        if (typeof state.legend === "boolean") this.legend = state.legend;
        if (typeof state.kind === "string" && state.kind) this.kindId = state.kind;
      }
      await super.setState(state, result);
      this.autoFit = true; this.render();
    }
    async onOpen() {
      const root = this.contentEl;
      root.addClass("azur-family");
      const bar = root.createDiv({ cls: "azur-family-toolbar" });
      const btn = (parent, text, fn) => { const b = parent.createEl("button", { cls: "azur-family-btn", text }); b.addEventListener("click", fn); return b; };
      this.backBtn = btn(bar, "Back", () => this.goBack());
      this.titleEl = bar.createDiv({ cls: "azur-family-title" });
      this.kindSel = bar.createEl("select", { cls: "azur-family-select" });
      this.kindSel.setAttribute("aria-label", "Kind of tree");
      this.kindSel.addEventListener("change", () => {
        this.setKind(this.kindSel.value);
        try { app.workspace.requestSaveLayout(); } catch (e) { /* the kind is kept for this session */ }
      });
      const seg = bar.createDiv({ cls: "azur-family-seg" });
      this.modeBtns = {};
      [["lineage", MODE_WORDS.family.lineage], ["ancestors", MODE_WORDS.family.ancestors], ["descendants", MODE_WORDS.family.descendants], ["whole", MODE_WORDS.family.whole]].forEach(([k, t]) => { this.modeBtns[k] = btn(seg, t, () => { this.mode = k; this.autoFit = true; this.render(); }); });
      this.kinBtn = btn(bar, "Show kin", () => { this.showKin = !this.showKin; this.autoFit = true; this.render(); });
      this.legendBtn = btn(bar, "Legend", () => { this.legend = !this.legend; this.updateToolbar(); this.updateLegend(); });
      btn(bar, "Fit", () => { this.autoFit = true; this.fit(); this.centerFocus(); });
      this.saveBtn = btn(bar, "Save picture", () => this.savePicture());
      const zoomOut = btn(bar, "−", () => this.zoomStep(1 / 1.25)); zoomOut.setAttribute("aria-label", "Zoom out"); zoomOut.addClass("azur-family-zoom");
      const zoomIn = btn(bar, "+", () => this.zoomStep(1.25)); zoomIn.setAttribute("aria-label", "Zoom in"); zoomIn.addClass("azur-family-zoom");
      if (azurIsTouch()) bar.createSpan({ cls: "azur-family-hint", text: "Pinch to zoom, drag to pan" });
      this.areaEl = root.createDiv({ cls: "azur-family-area" });
      this.canvasEl = this.areaEl.createDiv({ cls: "azur-family-canvas" });
      this.legendEl = this.areaEl.createDiv({ cls: "azur-family-legend" });
      this.footEl = root.createDiv({ cls: "azur-family-foot" });
      this.registerDomEvent(this.canvasEl, "wheel", (ev) => this.onWheel(ev), { passive: false });
      this.registerDomEvent(this.canvasEl, "mousedown", (ev) => this.onDown(ev));
      azurPinch(this.canvasEl, (f, x, y) => this.zoomAt(f, x, y), (el, t, fn, o) => this.registerDomEvent(el, t, fn, o));
      this.registerEvent(app.workspace.on("file-open", () => this.followSoon()));
      this.registerEvent(app.workspace.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.followSoon(); }));
      this.registerEvent(app.metadataCache.on("changed", (file, data, cache) => {
        const fm = cache && cache.frontmatter;
        if (this.file && (this.shown.has(file.path) || (fm && REL_KEYS.concat(this.kind().upKeys, this.kind().downKeys).some((k) => fm[k])))) this.renderSoon();
      }));
      this.registerEvent(app.metadataCache.on("deleted", (file) => { if (this.shown.has(file.path)) this.renderSoon(); }));
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") {
          // each picture can report a few times (size, then face); a limit keeps a misbehaving helper from looping
          this.unsubFocus = af.onChange((key) => {
            const k = String(key), n = (this.focusSeen.get(k) || 0) + 1;
            this.focusSeen.set(k, n);
            if (n <= 4 && !this.closed) this.focusSoon();
          });
        }
      } catch (e) { console.error("Lorebook Family: focus listener failed", e); }
      if (!this.file) this.follow(true);
      this.render();
    }
    async onClose() {
      this.closed = true;
      this.followSoon.cancel(); this.renderSoon.cancel(); this.focusSoon.cancel();
      try { if (typeof this.unsubFocus === "function") this.unsubFocus(); } catch (e) { console.error("Lorebook Family: focus unsubscribe failed", e); }
      this.unsubFocus = null;
      if (this.endDrag) this.endDrag();
    }
    onResize() { if (this.autoFit && this.tree) this.fit(); }
    follow(silent) {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView), f = mv && mv.file;
        if (f && isEntryFile(f)) this.setFile(f, silent);
      } catch (e) { console.error("Lorebook Family: follow failed", e); }
    }
    setFile(f, silent, noHistory) {
      if (this.file && this.file.path === f.path) return;
      if (this.file && !noHistory) { this.history.push(this.file.path); if (this.history.length > 40) this.history.shift(); }
      this.file = f;
      this.autoFit = true;
      if (!silent) this.render();
    }
    goBack() {
      while (this.history.length) {
        const f = app.vault.getAbstractFileByPath(this.history.pop());
        if (f instanceof obsidian.TFile) { this.setFile(f, false, true); return; }
      }
    }
    openNote(path, ev) {
      const f = app.vault.getAbstractFileByPath(path), lf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (!(f instanceof obsidian.TFile)) return;
      (lf === this.leaf ? app.workspace.getLeaf("tab") : lf).openFile(f).catch((e) => console.error("Lorebook Family: open failed", e));
    }
    // a person named in a note who has no note of their own
    missingNote(n) {
      if (this.dragged) { this.dragged = false; return; }
      new obsidian.Notice('There is no note for "' + n.name + '" yet. Create one with New entry in the Lorebook menu.');
    }
    // click opens the note, Ctrl/Cmd-click re-centres the tree on that person
    activate(path, ev) {
      if (this.dragged) { this.dragged = false; return; }
      const f = app.vault.getAbstractFileByPath(path);
      if ((ev.ctrlKey || ev.metaKey) && f instanceof obsidian.TFile) this.setFile(f);
      else this.openNote(path, ev);
    }
    // The drawing as a PNG in the vault, to share or print. A picture made from an svg cannot see the page's
    // stylesheet, so the svg is cloned with every style written into it, the portraits are inlined as data and
    // the fonts in use are embedded.
    async savePicture() {
      if (!this.svgEl || !this.tree || !this.file) { new obsidian.Notice("Open an entry with a family first."); return; }
      const notice = new obsidian.Notice("Drawing the " + this.kind().label.toLowerCase() + " of " + this.file.basename + "…", 0);
      let url = null;
      try {
        const L = this.tree.layout, src = this.svgEl, clone = src.cloneNode(true);
        const PROPS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor", "visibility", "display"];
        const live = [src].concat(Array.from(src.querySelectorAll("*"))), copy = [clone].concat(Array.from(clone.querySelectorAll("*")));
        const families = new Set();
        live.forEach((el, i) => {
          const cs = getComputedStyle(el);
          copy[i].setAttribute("style", PROPS.map((p) => p + ":" + cs.getPropertyValue(p)).join(";"));
          copy[i].removeAttribute("class"); copy[i].removeAttribute("tabindex");
          if (el.tagName.toLowerCase() === "text") cs.getPropertyValue("font-family").split(",").forEach((f) => families.add(f.replace(/["']/g, "").trim().toLowerCase()));
        });
        clone.querySelectorAll("title").forEach((t) => t.remove());
        const dataUrl = async (href) => {
          const blob = await (await fetch(href)).blob();
          return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
        };
        for (const img of Array.from(clone.querySelectorAll("image"))) {
          const href = img.getAttribute("href");
          if (href && !/^data:/.test(href)) { try { img.setAttribute("href", await dataUrl(href)); } catch (e) { img.remove(); } }
        }
        let fonts = "";
        for (const sheet of Array.from(document.styleSheets)) {
          let rules; try { rules = Array.from(sheet.cssRules); } catch (e) { continue; }
          for (const r of rules) {
            if (r.type !== CSSRule.FONT_FACE_RULE || !families.has(r.style.getPropertyValue("font-family").replace(/["']/g, "").trim().toLowerCase())) continue;
            let css = r.cssText;
            const urls = Array.from(new Set(Array.from(css.matchAll(/url\(["']?([^"')]+)["']?\)/g)).map((m) => m[1]))).filter((u) => !/^data:/.test(u));
            for (const u of urls) { try { css = css.split(u).join(await dataUrl(new URL(u, sheet.href || document.baseURI).href)); } catch (e) { /* the face stays as it was */ } }
            fonts += css + "\n";
          }
        }
        let bg = getComputedStyle(this.canvasEl).backgroundColor;
        if (!bg || bg === "transparent" || /rgba\(.*,\s*0\)$/.test(bg)) bg = (getComputedStyle(document.body).getPropertyValue("--az-paper") || "").trim() || "#eedfb4";
        clone.setAttribute("width", String(L.width)); clone.setAttribute("height", String(L.height));
        clone.removeAttribute("style"); clone.removeAttribute("role"); clone.removeAttribute("aria-label");
        const back = document.createElementNS(NS, "rect");
        [["width", L.width], ["height", L.height], ["fill", bg]].forEach(([k, v]) => back.setAttribute(k, String(v)));
        clone.insertBefore(back, clone.firstChild);
        if (fonts) { const st = document.createElementNS(NS, "style"); st.textContent = fonts; clone.insertBefore(st, clone.firstChild); }
        url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" }));
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("The browser could not draw the tree")); img.src = url; });
        const k = Math.min(2, 8000 / Math.max(L.width, L.height)), canvas = document.createElement("canvas");
        canvas.width = Math.round(L.width * k); canvas.height = Math.round(L.height * k);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
        if (!blob) throw new Error("The browser could not make the picture");
        const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
        const folder = ex.find((p) => this.file.path.startsWith(p + "/")) || azurOutputFolder(plugin.settings, "folioFolder", "Folios");
        if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
        const base = this.file.basename + " " + this.kind().label.toLowerCase() + (this.mode === "lineage" ? "" : " (" + this.mode + ")");
        let path = folder + "/" + base + ".png";
        for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + base + " " + i + ".png";
        const made = await app.vault.createBinary(path, await blob.arrayBuffer());
        let copied = false;
        try { if (navigator.clipboard && window.ClipboardItem) { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); copied = true; } } catch (e) { copied = false; }
        notice.hide();
        new obsidian.Notice("Saved " + made.path + (copied ? " and copied it to the clipboard." : "."));
      } catch (e) {
        notice.hide();
        console.error("Lorebook Family: save picture failed", e);
        new obsidian.Notice("Could not save the picture: " + (e && e.message ? e.message : e));
      } finally { if (url) URL.revokeObjectURL(url); }
    }
    // zoom and pan: the viewBox stays fixed, only the pixel size of the svg changes
    applySize() {
      if (!this.svgEl || !this.tree) return;
      this.svgEl.setAttribute("width", String(Math.round(this.tree.layout.width * this.scale)));
      this.svgEl.setAttribute("height", String(Math.round(this.tree.layout.height * this.scale)));
    }
    fit() {
      const c = this.canvasEl;
      if (!c || !this.tree || !c.clientWidth || !c.clientHeight) return;
      const L = this.tree.layout;
      this.scale = Math.max(document.body.classList.contains("is-phone") ? 0.5 : 0.15, Math.min(1, (c.clientWidth - 16) / L.width, (c.clientHeight - 16) / L.height)); this.applySize();
    }
    centerFocus() {
      const c = this.canvasEl, b = this.tree && this.file && this.tree.layout.nodes.get(this.file.path);
      if (!c || !b) return;
      c.scrollLeft = Math.max(0, (b.x + b.w / 2) * this.scale - c.clientWidth / 2);
      c.scrollTop = Math.max(0, (b.y + b.h / 2) * this.scale - c.clientHeight / 2);
    }
    // zoom by a factor, keeping the point under (clientX, clientY) where it is
    zoomAt(factor, clientX, clientY) {
      if (!this.tree || !this.canvasEl) return;
      const c = this.canvasEl, old = this.scale, r = c.getBoundingClientRect();
      const px = clientX - r.left, py = clientY - r.top;
      const ux = (c.scrollLeft + px) / old, uy = (c.scrollTop + py) / old;
      this.scale = Math.max(0.15, Math.min(3, old * factor));
      this.autoFit = false; this.applySize();
      c.scrollLeft = ux * this.scale - px; c.scrollTop = uy * this.scale - py;
    }
    zoomStep(factor) {
      const r = this.canvasEl.getBoundingClientRect();
      this.zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2);
    }
    onWheel(ev) {
      if (!(ev.ctrlKey || ev.metaKey) || !this.tree) return;
      ev.preventDefault();
      this.zoomAt(Math.exp(-ev.deltaY * 0.0015), ev.clientX, ev.clientY);
    }
    onDown(ev) {
      if (ev.button !== 0) return;
      const c = this.canvasEl, s = { x: ev.clientX, y: ev.clientY, l: c.scrollLeft, t: c.scrollTop };
      this.dragged = false;
      const move = (e) => {
        if (!this.dragged && Math.abs(e.clientX - s.x) + Math.abs(e.clientY - s.y) < 4) return;
        this.dragged = true;
        c.addClass("is-dragging");
        c.scrollLeft = s.l - (e.clientX - s.x); c.scrollTop = s.t - (e.clientY - s.y);
      };
      const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); c.removeClass("is-dragging"); this.endDrag = null; };
      this.endDrag = up;
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    }
    updateToolbar() {
      this.backBtn.disabled = !this.history.length;
      this.titleEl.setText(this.file ? this.file.basename : "");
      const pressed = (b, on) => { b.classList.toggle("is-on", on); b.setAttribute("aria-pressed", String(on)); };
      const kd = this.kind(), words = isKindTree(kd) ? MODE_WORDS.kind : MODE_WORDS.family;
      const sig = this.kinds().map((k) => k.id + ":" + k.label).join("|");
      if (this.kindSel && this.kindSig !== sig) {
        this.kindSel.empty();
        this.kinds().forEach((k) => this.kindSel.createEl("option", { value: k.id, text: k.label }));
        this.kindSig = sig;
      }
      if (this.kindSel) this.kindSel.value = kd.id;
      for (const k in this.modeBtns) { pressed(this.modeBtns[k], this.mode === k); this.modeBtns[k].setText(words[k]); }
      this.kinBtn.toggleClass("is-hidden", isKindTree(kd));
      pressed(this.kinBtn, this.showKin);
      if (this.headerLabel !== kd.label) {
        this.headerLabel = kd.label;
        try { if (this.leaf && typeof this.leaf.updateHeader === "function") this.leaf.updateHeader(); } catch (e) { /* the tab keeps its old name */ }
      }
      if (this.legendBtn) pressed(this.legendBtn, this.legend);
    }
    // the legend: a small sample of every kind of line, top right of the drawing area
    updateLegend() {
      try {
        const el = this.legendEl;
        if (!el) return;
        el.empty();
        if (!this.legend) return;
        el.createDiv({ cls: "azur-family-legend-title", text: "Lines" });
        // another kind of tree has one kind of line: the superior to the one below, named by the kind's word
        const rows = this.isKindTree() ? [["parent", capFirst(this.kind().downWord)]] : [["marriage", "Marriage"], ["partner", "Partners"], ["lover", "Lovers"], ["death", "Ended by death"], ["parent", "Parent to child"]];
        if (!this.isKindTree()) {
          // adopted, step and foster lines are listed only when the drawing has one
          const bonds = new Set(((this.tree && this.tree.layout && this.tree.layout.edges) || []).filter((e) => e.bond).map((e) => e.bond));
          [["adopted", "Adopted"], ["step", "Stepchild"], ["foster", "Foster child"]].forEach(([k, t]) => { if (bonds.has(k)) rows.push([k, t]); });
          if (this.showKin) rows.push(["kin", "Kin"]);
        }
        rows.forEach(([k, t]) => {
          const row = el.createDiv({ cls: "azur-family-legend-row" });
          const s = svg(row, "svg", { class: "azur-family-legend-icon", width: 52, height: 16, viewBox: "0 0 52 16" });
          if (k === "marriage" || k === "death") {
            svg(s, "path", { class: "azur-family-edge is-couple is-marriage", d: "M2 8 H50" });
            svg(s, "path", { class: "azur-family-edge-core", d: "M2 8 H50" });
            glyph(svg(s, "g", { transform: "translate(" + (k === "death" ? 20 : 26) + " 8)" }), "marriage");
            if (k === "death") svg(s, "path", { class: "azur-family-break", d: "M33 13 L37 3" });
          } else if (k === "partner") {
            svg(s, "path", { class: "azur-family-edge is-couple is-partner", d: "M2 8 H50" });
            glyph(svg(s, "g", { transform: "translate(26 8)" }), "partner");
          } else if (k === "lover") {
            svg(s, "path", { class: "azur-family-edge is-couple is-lover", d: "M2 8 H50" });
            glyph(svg(s, "g", { transform: "translate(26 8)" }), "lover");
          } else if (k === "parent" || k === "adopted" || k === "step" || k === "foster") {
            svg(s, "path", { class: "azur-family-edge is-leg" + (k === "parent" ? "" : " is-bond is-" + k), d: "M26 1 V10" });
            svg(s, "path", { class: "azur-family-arrow", d: "M22.5 9 L29.5 9 L26 15 Z" });
          } else svg(s, "path", { class: "azur-family-edge is-kin", d: "M2 8 H50" });
          row.createSpan({ cls: "azur-family-legend-name", text: t });
        });
      } catch (e) { console.error("Lorebook Family: legend failed", e); }
    }
    message(h, paras, example) {
      const e = this.canvasEl.createDiv({ cls: "azur-family-empty" });
      e.createEl("h3", { text: h });
      paras.forEach((t) => e.createEl("p", { text: t }));
      if (example) e.createEl("pre", { text: example });
    }
    render() {
      try {
        const c = this.canvasEl;
        if (!c) return;
        const keepL = c.scrollLeft, keepT = c.scrollTop; this.updateToolbar(); this.updateLegend();
        c.empty(); this.footEl.empty();
        this.svgEl = this.tree = null;
        this.shown = new Set(this.file ? [this.file.path] : []);
        const kd = this.isKindTree() ? this.kind() : null;
        if (!this.file) return this.message("No entry selected", [kd ? "Open an entry and its " + kd.label.toLowerCase() + " appears here." : "Open a character entry and its family tree appears here."]);
        const t = computeTree(collectEntries(this.file.path), this.file.path, this.mode, this.showKin, kd);
        this.drawProblems(t.problems);
        if (t.empty && kd) return this.kindMessage(kd);
        if (t.empty && (this.mode === "ancestors" || this.mode === "descendants")) {
          return this.message("No " + this.mode + " recorded for " + this.file.basename, ["Try Lineage or Whole family, or add " + (this.mode === "ancestors" ? "parents" : "children") + " to this entry."]);
        }
        if (t.empty) {
          return this.message("No family recorded for " + this.file.basename, [
            "Add the properties parents, children, spouses, partners or lovers to this entry. Each one is a list of links.",
            "Links work both ways: listing a parent here is enough, the parent need not list this entry back. Use family for other kin, shown with the Show kin button. The dates of a marriage and adopted, step or foster ties are set in Edit this entry; they are kept in the tie_details property.",
          ], "parents:\n  - \"[[Yaroslav]]\"\n  - \"[[Ingigerd]]\"\nspouses:\n  - \"[[Elisaveta]]\"\nchildren:\n  - \"[[Vsevolod]]\"");
        }
        this.tree = t; this.shown = new Set(t.layout.nodes.keys()); this.draw(t); this.updateLegend();
        if (this.autoFit) { this.fit(); this.centerFocus(); }
        else { this.applySize(); c.scrollLeft = keepL; c.scrollTop = keepT; }
      } catch (e) { console.error("Lorebook Family: render failed", e); }
    }
    // nothing recorded in a tree kind: say which properties the view reads and which way they point
    kindMessage(kd) {
      const f = this.file.basename, lc = kd.label.toLowerCase(), all = kd.downKeys.concat(kd.upKeys);
      if (this.mode === "ancestors" || this.mode === "descendants") {
        return this.message("Nobody " + (this.mode === "ancestors" ? "above " : "below ") + f + " in the " + lc, ["Try Line or Whole tree, or add " + all.join(", ") + " to this entry or another."]);
      }
      const paras = ["This view reads " + all.join(", ") + ". Each is a list of links."];
      if (kd.downKeys.length) paras.push("A note listed under " + kd.downKeys.join(" or ") + " is below the entry that lists it: the entry " + kd.downWord + " it.");
      if (kd.upKeys.length) paras.push("A note listed under " + kd.upKeys.join(" or ") + " is above the entry that lists it: it " + kd.downWord + " the entry.");
      paras.push("Links work both ways: naming a note on either side is enough. Any entry can be the focus, a faction as well as a character.");
      return this.message("Nothing recorded for " + f + " in the " + lc, paras, all[0] + ":\n  - \"[[Name]]\"");
    }
    drawProblems(list) {
      if (!list || !list.length) return;
      this.footEl.createDiv({ cls: "azur-family-foot-title", text: "Notes on the data" });
      const ul = this.footEl.createEl("ul");
      list.slice(0, 6).concat(list.length > 6 ? ["and " + (list.length - 6) + " more"] : []).forEach((m) => ul.createEl("li", { text: m }));
    }
    draw(t) {
      const L = t.layout, focus = this.file.path;
      const el = this.svgEl = svg(this.canvasEl, "svg", { class: "azur-family-svg", viewBox: "0 0 " + L.width + " " + L.height, role: "group", "aria-label": this.kind().label + " of " + this.file.basename });
      const eg = svg(el, "g", { class: "azur-family-edges" });
      L.edges.forEach((e) => { try { this.edge(eg, e, t.graph); } catch (err) { console.error("Lorebook Family: line failed", err); } });
      const cg = svg(el, "g", { class: "azur-family-cards" });
      const ctx = { up: walk(t.graph, [focus], (x) => x.parents), down: walk(t.graph, [focus], (x) => x.children) };
      Array.from(L.nodes.keys()).sort((a, b) => L.nodes.get(a).y - L.nodes.get(b).y || L.nodes.get(a).x - L.nodes.get(b).x)
        .forEach((p) => {
          try {
            const rel = relationOf(t.graph, focus, p, ctx), isKind = !!t.graph.kind;
            this.card(cg, t.graph.nodes.get(p), L.nodes.get(p), focus, isKind ? kindRelation(t.graph, focus, p, rel) : rel, isKind ? [] : halfSiblings(t.graph, p, this.shown).map((q) => t.graph.nodes.get(q).name));
          }
          catch (err) { console.error("Lorebook Family: card failed", err); }
        });
      // signs on the bars go above the lines and below the cards
      const mg = svg(el, "g", { class: "azur-family-marks" });
      L.edges.forEach((e) => { try { if (e.kind === "couple") this.mark(mg, e, t.graph); } catch (err) { console.error("Lorebook Family: mark failed", err); } });
    }
    // one line, with its tooltip in words and a wider invisible path so it is easy to hover
    edge(parent, e, graph) {
      const d = pathD(e.pts), gr = svg(parent, "g", { class: "azur-family-edgeg" });
      svg(gr, "title", {}, describeEdge(graph, e));
      if (e.kind === "couple") {
        const k = e.u && (e.u.kind === "partner" || e.u.kind === "lover") ? e.u.kind : "marriage";
        svg(gr, "path", { class: "azur-family-edge is-couple is-" + k + " is-" + (e.style || "line"), d });
        if (k === "marriage") svg(gr, "path", { class: "azur-family-edge-core", d });
      } else svg(gr, "path", { class: "azur-family-edge is-" + e.kind + (e.bond ? " is-bond is-" + e.bond : ""), d });
      if (e.kind === "leg") {
        const [x, y] = e.pts[1];
        if (y - e.pts[0][1] > 9) svg(gr, "path", { class: "azur-family-arrow", d: "M" + (x - 3.5) + " " + (y - 7) + " L" + (x + 3.5) + " " + (y - 7) + " L" + x + " " + y + " Z" });
      }
      svg(gr, "path", { class: "azur-family-hit", d });
    }
    // the ring or dot at the middle of a bar, the numerals of later marriages, the years and the break mark of a death
    mark(parent, e, graph) {
      const u = e.u, kind = u && (u.kind === "partner" || u.kind === "lover") ? u.kind : "marriage", [mx, my] = e.mid;
      const gm = svg(parent, "g", { class: "azur-family-mark", transform: "translate(" + mx + " " + my + ")" });
      svg(gm, "title", {}, describeEdge(graph, e));
      const bracket = e.style === "bracket", left = (bracket ? e.pts[1][0] : e.pts[0][0]) - mx, right = (bracket ? e.pts[2][0] : e.pts[1][0]) - mx;
      if (u && u.endKind === "death") svg(gm, "path", { class: "azur-family-break", d: "M9.5 6 L13.5 -6" });
      glyph(gm, kind);
      const lines = unionYears(u);
      if (lines.length) {
        if (bracket) svg(gm, "text", { class: "azur-family-years", x: 12, y: -4 }, lines.join(" "));
        else lines.forEach((l, i) => svg(gm, "text", { class: "azur-family-years", x: 0, y: -9 - (lines.length - 1 - i) * 9, "text-anchor": "middle" }, l));
      }
      const box = (n, cx) => {
        const txt = roman(n), bw = Math.max(11, 3.3 * txt.length + 5);
        svg(gm, "rect", { class: "azur-family-ord-box", x: cx - bw / 2, y: -5.5, width: bw, height: 11 });
        svg(gm, "text", { class: "azur-family-ord", x: cx, y: 2.6, "text-anchor": "middle" }, txt);
        return bw;
      };
      if (u && u.ordL) box(u.ordL, left + 5 + Math.max(11, 3.3 * roman(u.ordL).length + 5) / 2);
      if (u && u.ordR) box(u.ordR, right - 5 - Math.max(11, 3.3 * roman(u.ordR).length + 5) / 2);
    }
    coverUrl(n) {
      const cover = flat(n.fm.cover_image)[0], dest = cover && app.metadataCache.getFirstLinkpathDest(linkTarget(cover), n.path);
      return dest ? app.vault.getResourcePath(dest) : null;
    }
    // The portrait is a nested svg that clips the picture. With a known size the picture is placed so the
    // face sits near the middle of the square; without it the top of a tall picture is kept. Measuring
    // the picture is asked for once per drawing and never waited for.
    portrait(g, n, box, src) {
      const inner = svg(g, "svg", box), af = plugin.azurFocus;
      let placed = false;
      try {
        const sz = af && typeof af.size === "function" ? af.size(n.fm, n.path) : null;
        if (sz && sz.w > 0 && sz.h > 0 && typeof af.crop === "function") {
          const c = af.crop(sz.w, sz.h, box.width, box.height, af.get(n.fm, n.path));
          svg(inner, "image", { href: src, x: c.x, y: c.y, width: c.w, height: c.h, preserveAspectRatio: "none" });
          placed = true;
        }
      } catch (e) { console.error("Lorebook Family: portrait focus failed", e); }
      if (!placed) svg(inner, "image", { href: src, width: "100%", height: "100%", preserveAspectRatio: "xMidYMin slice" });
      try {
        if (af && typeof af.ensure === "function") Promise.resolve(af.ensure(n.fm, n.path)).catch((e) => console.error("Lorebook Family: focus ensure failed", e));
      } catch (e) { console.error("Lorebook Family: focus ensure failed", e); }
    }
    card(parent, n, b, focus, rel, half) {
      const isFocus = n.path === focus, dates = dateLabel(n.fm, this.tree && this.tree.graph.kind), src = this.coverUrl(n);
      const g = svg(parent, "g", {
        class: "azur-family-card" + (isFocus ? " is-focus" : "") + (b.kin ? " is-kin" : "") + (n.missing ? " is-missing" : "") + (flat(n.fm.end).length ? " is-dead" : ""),
        transform: "translate(" + b.x + " " + b.y + ")", tabindex: "0", role: "link", "aria-label": n.name + (rel ? ", " + rel : ""),
      });
      svg(g, "title", {}, [n.name + (rel && !isFocus ? ": " + rel : ""), n.missing ? "No note yet" : "", half && half.length ? "Half-sibling of " + half.join(", ") : "", dates, flat(n.fm.status)[0] || ""].filter(Boolean).join("\n"));
      svg(g, "rect", { class: "azur-family-card-bg", width: b.w, height: b.h });
      if (isFocus) svg(g, "rect", { class: "azur-family-card-inner", x: 3, y: 3, width: b.w - 6, height: b.h - 6 });
      const box = { x: 9, y: 8, width: 36, height: 36 };
      if (src) this.portrait(g, n, box, src);
      else {
        svg(g, "rect", Object.assign({ class: "azur-family-portrait-bg" }, box));
        svg(g, "text", { class: "azur-family-initial", x: 27, y: 33, "text-anchor": "middle" }, (n.name.trim()[0] || "?").toUpperCase());
      }
      svg(g, "rect", Object.assign({ class: "azur-family-portrait-edge" }, box));
      const lines = wrapName(n.name, 11, 2);
      lines.forEach((l, i) => svg(g, "text", { class: "azur-family-name", x: 52, y: (lines.length > 1 ? 21 : 29) + i * 13 }, l));
      if (dates || n.missing) {
        svg(g, "line", { class: "azur-family-rule", x1: 9, x2: b.w - 9, y1: 49, y2: 49 });
        svg(g, "text", { class: "azur-family-dates" + (n.missing ? " azur-family-missing-label" : ""), x: b.w / 2, y: 59, "text-anchor": "middle" }, n.missing ? "no note yet" : dates);
      }
      const go = (ev) => (n.missing ? this.missingNote(n) : this.activate(n.path, ev));
      g.addEventListener("click", go);
      g.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(ev); } });
    }
  }
  return { FamilyView, isEntryFile };
}

// ---------- plugin hook ----------

function azurFamily(plugin) {
  try {
    if (plugin.settings && plugin.settings.familyTree === false) return;
    const { FamilyView, isEntryFile } = defineView(plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new FamilyView(leaf));
    const open = async (file, side, kind) => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        // One view, two places: a full tab (the default) or the right side panel.
        // Asking for the other place moves the view there.
        const inSide = !!leaf && typeof leaf.getRoot === "function" && leaf.getRoot() === ws.rightSplit;
        if (leaf && !!side !== inSide) { leaf.detach(); leaf = null; }
        if (!leaf) {
          leaf = (side ? ws.getRightLeaf(false) : null) || ws.getLeaf("tab");
          await leaf.setViewState({ type: VIEW_TYPE, active: true, state: Object.assign(file ? { path: file.path } : {}, kind ? { kind } : {}) });
        } else if (leaf.view && typeof leaf.view.showKind === "function") leaf.view.showKind(kind, file);
        else {
          // A tab restored from the last session is not loaded yet and has no view methods: load it with the state asked for.
          await leaf.setViewState({ type: VIEW_TYPE, active: true, state: Object.assign(file ? { path: file.path } : {}, kind ? { kind } : {}) });
        }
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Family: open failed", e); }
    };
    plugin.addCommand({ id: "open-family-tree", name: "Open family tree",
      callback: () => { const f = plugin.app.workspace.getActiveFile(); open(f && isEntryFile(f) ? f : null, false, "family"); } });
    plugin.addCommand({ id: "open-family-tree-side", name: "Open family tree in the side panel",
      callback: () => { const f = plugin.app.workspace.getActiveFile(); open(f && isEntryFile(f) ? f : null, true, "family"); } });
    // the same view for the other hierarchies: chain of command, membership, mentorship
    [["open-command-tree", "Open chain of command", "command"], ["open-membership-tree", "Open membership tree", "membership"], ["open-mentorship-tree", "Open mentorship tree", "mentorship"]].forEach(([id, name, kind]) => {
      plugin.addCommand({ id, name, callback: () => { const f = plugin.app.workspace.getActiveFile(); open(f && isEntryFile(f) ? f : null, false, kind); } });
    });
    plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
      try {
        if (isEntryFile(file)) {
          menu.addItem((item) => item.setTitle("Family tree").setIcon("git-branch").onClick(() => open(file)));
          menu.addItem((item) => item.setTitle("Family tree in side panel").setIcon("panel-right").onClick(() => open(file, true)));
        }
      } catch (e) { console.error("Lorebook Family: menu failed", e); }
    }));
  } catch (e) { console.error("Lorebook Family: init failed", e); }
}
azurFamily.helpers = { buildFamilyGraph, computeTree, familyComponent, findCycles, findProblems, layoutTree, relationOf, parseMarriageText, parseBond, bondOf, tieSplit: azurTieSplit, tieNorm: azurTieNorm, tieDetails: azurTieDetails, tieFor: azurTieFor, tieStrings: azurTieStrings, tieYaml: azurTieYaml, tieBond: azurTieBond, orderPartners, layoutMarriages, halfSiblings, buildKindGraph, treeKinds, treeKindById, TREE_KINDS, kindRelation, describeEdge };
return azurFamily;
})();

// ---------- Boards: Obsidian canvases made from the entries ----------
// A board is an ordinary .canvas file that you can move around, add notes to and draw on. Two kinds can
// be made for the open entry: its relations (grouped by kind, threads coloured and labelled) and its family
// (generations as rows). Nothing in your notes changes; a new canvas file is written.
const azurBoards = (function () {
"use strict";

// Canvas colour presets: 1 red, 2 orange, 3 yellow, 4 green, 5 cyan, 6 purple. The look maps them onto the pigments.
const KIND_COLOUR = { enemies: "1", afraid_of: "2", respect: "3", friends: "4", complicated: "5", family: "6", deep_hatred: "#2a1e14", romantic: "#8f3247" };
const KIND_LABEL = { enemies: "Enemies", deep_hatred: "Deep hatred", respect: "Respect", family: "Family", friends: "Friends", afraid_of: "Afraid of", romantic: "Romantic", complicated: "Complicated" };
const CARD_W = 280, CARD_H = 200, GAP = 24, PAD = 36, HEAD = 28;

function makeIds() {
  let n = 0;
  return () => { n++; return (n.toString(16).padStart(4, "0") + Math.random().toString(16).slice(2) + "0000000000000000").slice(0, 16); };
}

function overlaps(a, b, margin) {
  return a.x < b.x + b.w + margin && b.x < a.x + a.w + margin && a.y < b.y + b.h + margin && b.y < a.y + a.h + margin;
}

// wheel: the result of buildWheel for the open entry. Returns { nodes, edges } for a canvas file.
function relationBoard(wheel, opts) {
  opts = opts || {};
  const id = opts.id || makeIds();
  const nodes = [], edges = [];
  const centre = wheel && wheel.center;
  if (!centre) return { nodes, edges };
  const cw = 380, ch = 280;
  const cId = id();
  nodes.push({ id: cId, type: "file", file: centre.path, x: -cw / 2, y: -ch / 2, width: cw, height: ch });

  const byKind = new Map();
  for (const n of wheel.nodes) {
    const k = n.out || n.in;
    if (!k) continue;
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k).push(n);
  }
  const kinds = Array.from(byKind.keys()).sort((a, b) => byKind.get(b).length - byKind.get(a).length || String(a).localeCompare(String(b)));
  const groups = kinds.map((k) => {
    const n = byKind.get(k).length, cols = n > 6 ? 3 : n > 1 ? 2 : 1, rows = Math.ceil(n / cols);
    return { k, list: byKind.get(k), cols, w: cols * CARD_W + (cols - 1) * GAP + 2 * PAD, h: rows * CARD_H + (rows - 1) * GAP + 2 * PAD + HEAD };
  });

  // Groups sit round the entry on an ellipse, pushed outwards until none touch.
  const maxW = Math.max(0, ...groups.map((g) => g.w)), maxH = Math.max(0, ...groups.map((g) => g.h));
  let scale = 1;
  const place = (s) => groups.map((g, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, groups.length);
    const rx = (cw / 2 + maxW / 2 + 160) * s, ry = (ch / 2 + maxH / 2 + 160) * s;
    return { x: rx * Math.cos(a) - g.w / 2, y: ry * Math.sin(a) - g.h / 2, w: g.w, h: g.h };
  });
  let boxes = place(scale);
  const clash = (bs) => {
    const c = { x: -cw / 2, y: -ch / 2, w: cw, h: ch };
    for (let i = 0; i < bs.length; i++) {
      if (overlaps(bs[i], c, 60)) return true;
      for (let j = i + 1; j < bs.length; j++) if (overlaps(bs[i], bs[j], 60)) return true;
    }
    return false;
  };
  for (let t = 0; t < 60 && clash(boxes); t++) { scale *= 1.08; boxes = place(scale); }

  groups.forEach((g, i) => {
    const b = boxes[i];
    nodes.push({ id: id(), type: "group", label: KIND_LABEL[g.k] || g.k, color: KIND_COLOUR[g.k], x: Math.round(b.x), y: Math.round(b.y), width: g.w, height: g.h });
    g.list.forEach((n, j) => {
      const nx = Math.round(b.x + PAD + (j % g.cols) * (CARD_W + GAP)), ny = Math.round(b.y + PAD + HEAD + Math.floor(j / g.cols) * (CARD_H + GAP));
      const nId = id();
      nodes.push({ id: nId, type: "file", file: n.path, x: nx, y: ny, width: CARD_W, height: CARD_H });
      const dx = nx + CARD_W / 2, dy = ny + CARD_H / 2;
      const horizontal = Math.abs(dx) / cw > Math.abs(dy) / ch;
      const fromSide = horizontal ? (dx > 0 ? "right" : "left") : (dy > 0 ? "bottom" : "top");
      const toSide = { right: "left", left: "right", bottom: "top", top: "bottom" }[fromSide];
      const key = String(n.outKey || n.inKey || g.k).replace(/_/g, " ");
      const edge = { id: id(), fromNode: cId, fromSide, toNode: nId, toSide, color: KIND_COLOUR[g.k], label: key };
      if (!n.out && n.in) { edge.fromNode = nId; edge.fromSide = toSide; edge.toNode = cId; edge.toSide = fromSide; }
      else if (n.out && n.in) edge.fromEnd = "arrow";
      edges.push(edge);
    });
  });

  // a casefile card above everything, written with the card kinds the look knows
  const all = nodes.filter((n) => n.type !== "file" || n.id === cId);
  const minX = Math.min(...all.map((n) => n.x)), minY = Math.min(...all.map((n) => n.y));
  nodes.push({
    id: id(), type: "text", x: minX, y: minY - 220, width: 440, height: 170,
    text: "# " + centre.name + "\n> [!evidence] Casefile\n> Made from the relations of " + centre.name + ". Move the cards, add notes, draw new threads.\n\n#unverified",
  });
  return { nodes, edges };
}

// tree: the result of computeTree (not empty). Generations are rows; the order inside a row comes from the family layout.
function familyBoard(tree, opts) {
  opts = opts || {};
  const id = opts.id || makeIds();
  const nodes = [], edges = [];
  if (!tree || tree.empty || !tree.layout) return { nodes, edges };
  const { graph, layers, layout } = tree;
  const unions = opts.unions || describeUnions(tree);
  const W = 280, H = 170, VGAP = 150;
  // spread the layout's x positions so that neighbours in a row clear one card width
  let minDx = Infinity;
  for (const row of layers) {
    const xs = row.map((p) => layout.nodes.get(p)).filter(Boolean).map((n) => n.x + n.w / 2).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > 1) minDx = Math.min(minDx, xs[i] - xs[i - 1]);
  }
  const k = Number.isFinite(minDx) ? Math.max(1, (W + 50) / minDx) : 1;
  const ids = new Map(), pos = new Map();
  layers.forEach((row, gi) => {
    for (const p of row) {
      const ln = layout.nodes.get(p), gnode = graph.nodes.get(p);
      if (!ln || !gnode) continue;
      const x = Math.round((ln.x + ln.w / 2) * k - W / 2), y = gi * (H + VGAP);
      const nid = id();
      ids.set(p, nid);
      pos.set(p, { x, y });
      if (gnode.missing) nodes.push({ id: nid, type: "text", x, y, width: W, height: 90, text: "## " + gnode.name + "\nNo note yet.\n\n#unverified" });
      else nodes.push({ id: nid, type: "file", file: p, x, y, width: W, height: H });
    }
  });
  // parent to child threads
  for (const [p, n] of graph.nodes) {
    if (!ids.has(p)) continue;
    for (const c of n.children) {
      if (!ids.has(c)) continue;
      edges.push({ id: id(), fromNode: ids.get(p), fromSide: "bottom", toNode: ids.get(c), toSide: "top" });
    }
  }
  // unions: a thread between the two, labelled with the years
  for (const u of unions) {
    if (!ids.has(u.a) || !ids.has(u.b)) continue;
    const pa = pos.get(u.a), pb = pos.get(u.b);
    const sameRow = pa.y === pb.y;
    let fromNode = ids.get(u.a), toNode = ids.get(u.b), from = pa, to = pb;
    if (pa.x > pb.x) { fromNode = ids.get(u.b); toNode = ids.get(u.a); from = pb; to = pa; }
    const adjacent = sameRow && Math.abs(to.x - from.x) < 2 * (W + 80);
    const e = {
      id: id(), fromNode, fromSide: adjacent ? "right" : "bottom", toNode, toSide: adjacent ? "left" : "bottom",
      color: u.kind === "partner" ? "5" : u.kind === "lover" ? "#8f3247" : "3", toEnd: "none",
    };
    if (u.label) e.label = u.label;
    edges.push(e);
  }
  const xs = nodes.map((n) => n.x);
  nodes.push({
    id: id(), type: "text", x: Math.min(...xs), y: -260, width: 440, height: 170,
    text: "# Family of " + (opts.name || "the entry") + "\n> [!evidence] Family board\n> Rows are generations. Gold threads join married couples, cyan ones partners, rose ones lovers.\n\n#confirmed",
  });
  return { nodes, edges };
}

function describeUnions(tree) {
  const out = [];
  const set = tree.set;
  const seen = new Set();
  for (const u of tree.graph.unions.values()) {
    if (set && !(set.has(u.a) && set.has(u.b))) continue;
    const key = u.a + "|" + u.b;
    if (seen.has(key)) continue;
    seen.add(key);
    const years = [u.start, u.end].map((y) => (y === null || y === undefined ? "" : String(y)));
    let label = u.kind === "partner" ? "partners" : u.kind === "lover" ? "lovers" : "married";
    if (years[0]) label = (u.kind === "partner" ? "p. " : u.kind === "lover" ? "l. " : "m. ") + years[0] + (years[1] ? ", " + (u.divorced ? "div. " : "to ") + years[1] : "");
    out.push({ a: u.a, b: u.b, kind: u.kind, label });
  }
  return out;
}

// Write a board next to an entry's home: the Boards folder, or the excluded folder the entry lives in (the demo).
async function writeBoard(plugin, anyPath, name, board) {
  const app = plugin.app;
  const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
  const folder = ex.find((p) => anyPath.startsWith(p + "/")) || azurOutputFolder(plugin.settings, "boardFolder", "Boards");
  if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
  let path = folder + "/" + name + ".canvas";
  for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + name + " " + i + ".canvas";
  return app.vault.create(path, JSON.stringify(board, null, "	"));
}

function azurBoardsSetup(plugin) {
  const obsidian = require("obsidian");
  const { TFile, Notice } = obsidian;
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const catOf = (fm) => { const c = fm && fm.category; const v = Array.isArray(c) ? c[0] : c; return v ? String(v) : ""; };
  const activeEntry = () => {
    const f = app.workspace.getActiveFile();
    if (!(f instanceof TFile) || f.extension !== "md" || !azurIsEntryFm(fmOf(f))) { new Notice("Open a Lorebook entry first."); return null; }
    return f;
  };
  const entriesFor = (focusPath) => {
    const inScope = azurScope(plugin.settings, focusPath);
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (!azurIsEntryFm(fm)) continue;
      out.push({ path: f.path, name: f.basename, category: catOf(fm), type: String(fm.type), fm, summary: "", quote: "" });
    }
    return out;
  };
  // boards of an entry in an excluded folder (the demo) stay in that folder
  const folderFor = (path) => {
    const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
    const home = ex.find((p) => path.startsWith(p + "/"));
    return home || azurOutputFolder(plugin.settings, "boardFolder", "Boards");
  };
  async function write(file, name, board) {
    const folder = folderFor(file.path);
    if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
    let path = folder + "/" + name + ".canvas";
    for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + name + " " + i + ".canvas";
    const made = await app.vault.create(path, JSON.stringify(board, null, "\t"));
    await app.workspace.getLeaf("tab").openFile(made);
    new Notice("Made " + made.basename + ". It is an ordinary canvas: change it freely.");
  }
  plugin.addCommand({
    id: "board-from-entry",
    name: "Make a board from this entry's relations",
    callback: async () => {
      try {
        const file = activeEntry();
        if (!file) return;
        const entries = entriesFor(file.path);
        const wheel = azurRelations.helpers.buildWheel(file.path, entries, {
          max: 24, resolvePath: (target, source) => { const t = app.metadataCache.getFirstLinkpathDest(target, source); return t ? t.path : undefined; },
        });
        if (!wheel.nodes.length) { new Notice(file.basename + " has no relations to draw yet."); return; }
        await write(file, file.basename + " board", relationBoard(wheel));
      } catch (e) { console.error("Lorebook: board failed", e); new Notice("Could not make the board: " + e.message); }
    },
  });
  plugin.addCommand({
    id: "board-from-family",
    name: "Make a board from this entry's family",
    callback: async () => {
      try {
        const file = activeEntry();
        if (!file) return;
        const tree = azurFamily.helpers.computeTree(entriesFor(file.path), file.path, "whole", false);
        if (tree.empty) { new Notice(file.basename + " has no family recorded yet."); return; }
        await write(file, file.basename + " family board", familyBoard(tree, { name: file.basename }));
      } catch (e) { console.error("Lorebook: family board failed", e); new Notice("Could not make the board: " + e.message); }
    },
  });
}
azurBoardsSetup.helpers = { relationBoard, familyBoard, describeUnions, writeBoard, KIND_COLOUR, KIND_LABEL };
return azurBoardsSetup;
})();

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
  const x = Array.isArray(v) ? v[0] : v;
  if (x instanceof Date) return Number.isFinite(x.getTime()) ? x.getUTCFullYear() : null;
  const s = String(x === null || x === undefined ? "" : x).trim();
  if (!s) return null;
  const d = azurLoreDate(s);
  if (d) return d.year;
  const m = /^(\d{3,4})(?!\d)/.exec(s);
  return m ? parseInt(m[1], 10) : null;
}
const yearText = (y) => String(y).padStart(4, "0");
// "updated" as a time in ms and as the day to show, or null
function updatedOf(v) {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === null || x === undefined || x === "") return null;
  if (x instanceof Date) return Number.isFinite(x.getTime()) ? { time: x.getTime(), label: x.toISOString().slice(0, 10) } : null;
  const s = String(x).trim(), time = Date.parse(s);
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
    const y = startYear(fm.start);
    if (y !== null) years.push({ path: e.path, name: e.name, year: y });
    const u = updatedOf(fm.updated);
    if (u) recent.push({ path: e.path, name: e.name, category: cat, time: u.time, updated: u.label });
    out.set(e.path, new Set()); inn.set(e.path, new Set());
  }
  for (const e of list) {
    const gone = new Set();
    for (const key of keys) for (const t of linkKeys((e.fm || {})[key])) {
      const to = resolve(t);
      if (to) {
        if (to === e.path) continue;
        out.get(e.path).add(to); inn.get(to).add(e.path);
        pairs.add(e.path < to ? e.path + "\u0000" + to : to + "\u0000" + e.path);
      } else if (!exists(t)) gone.add(t);
    }
    if (gone.size) dangling.set(e.path, gone.size);
  }
  const degree = (p) => { const s = new Set(out.get(p)); for (const x of inn.get(p)) s.add(x); return s.size; };
  const orphans = list.filter((e) => degree(e.path) === 0).map((e) => ({ path: e.path, name: e.name, category: flat(e.category)[0] || NO_CATEGORY }));
  const busiest = list.map((e) => ({ path: e.path, name: e.name, category: flat(e.category)[0] || NO_CATEGORY, ties: degree(e.path), out: out.get(e.path).size, in: inn.get(e.path).size }))
    .filter((x) => x.ties > 0).sort((a, b) => b.ties - a.ties || byName(a, b)).slice(0, SHOW_BUSIEST);
  const byCat = tally(cats).map((c) => ({ key: c.key, total: c.count, done: catDone.get(c.key) || 0, pct: pct(catDone.get(c.key) || 0, c.count) }));
  years.sort((a, b) => a.year - b.year || byName(a, b));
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
    span: years.length ? { min: years[0].year, max: years[years.length - 1].year, count: years.length, first: years[0], last: years[years.length - 1] } : null,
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
      if (azurIsEntryFm(fm) && azurFmVisible(fm)) rows.push({ f, fm });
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
      const bar = root.createDiv({ cls: "azur-wstats-toolbar" });
      this.titleEl2 = bar.createDiv({ cls: "azur-wstats-title", text: "World statistics" });
      this.worldEl = bar.createDiv({ cls: "azur-wstats-world" });
      const btn = bar.createEl("button", { cls: "azur-wstats-btn", text: "Refresh" });
      btn.setAttribute("aria-label", "Count the world again");
      btn.addEventListener("click", () => { this.renderSoon.cancel(); this.render(); });
      this.bodyEl = root.createDiv({ cls: "azur-wstats-body" });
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
azurWorldStats.helpers = { computeWorldStats, countWords, stripFrontmatter, stripRecord, linkKeys, startYear };
return azurWorldStats;
})();

// ---------- World graph: the whole world as a network of portraits ----------
// A view of every entry that has a relation, drawn as face-cropped medallions joined by threads in the
// relation colours (the same as the relations wheel). Filter by category and kind, find a name, hover for a
// small dossier, drag a card where you want it, and ask for the shortest chain of relations between two
// entries. Display only: it reads the entries and never writes to a note. A board made from a chain is a
// new .canvas file. The second command colours Obsidian's own graph view by category.
const azurWorldGraph = (function () {
"use strict";

const VIEW_TYPE = "azur-worldgraph";
// When two entries are tied in several ways the line takes the strongest kind.
const KIND_PRIORITY = ["romantic", "family", "friends", "enemies", "deep_hatred", "afraid_of", "respect", "complicated"];
// Known categories keep their pigment; anything else takes the next free one.
const CAT_FIXED = { character: "--az-rubric", faction: "--az-lapis", location: "--az-verdigris", species: "--az-murex", item: "--az-ochre", "historical event": "--az-madder", event: "--az-madder", concept: "--az-gold" };
const CAT_CYCLE = ["--az-rubric", "--az-lapis", "--az-verdigris", "--az-murex", "--az-ochre", "--az-madder", "--az-gold"];
const MIN_ZOOM = 0.15, MAX_ZOOM = 3;

// ---------- pure helpers ----------

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);
// "[[Name|alias]] m. 0176" -> "Name"
function targetOf(raw) {
  const m = /\[\[([^\]|#]+)/.exec(String(raw));
  return (m ? m[1] : String(raw)).trim();
}

// What each relation property makes of the entry it points to, as the note that lists it sees it and as the note it
// points to sees it: Shah lists Many-Faced under `mentors`, so Many-Faced is Shah's "mentor" and Shah is Many-Faced's "mentee".
const ROLE = {
  allies: ["ally", "ally"], friends: ["friend", "friend"], rivals: ["rival", "rival"], enemies: ["enemy", "enemy"],
  deep_hatred: ["hates", "hated by"], afraid_of: ["fears", "feared by"], romantic: ["romantic tie", "romantic tie"], lovers: ["lover", "lover"],
  family: ["kin", "kin"], parents: ["parent", "child"], children: ["child", "parent"], spouses: ["spouse", "spouse"], partners: ["partner", "partner"],
  mentors: ["mentor", "mentee"], subordinates: ["subordinate", "superior"], respect: ["respects", "respected by"],
  members: ["member of", "has member"], parent_factions: ["part of", "includes"], creators: ["creator", "creation"],
  counterparts: ["counterpart", "counterpart"], complicated: ["complicated bond", "complicated bond"],
  contains: ["contains", "part of"],   // the diplomacy web's one tie for a parent faction and its part
};
const roleWord = (key, listedByMe) => { const r = ROLE[key]; return r ? r[listedByMe ? 0 : 1] : String(key).replace(/_/g, " "); };
// the same tie written from the other side is one tie: "children" is "parents" turned round
const SYMMETRIC_KEYS = new Set(["allies", "friends", "rivals", "enemies", "family", "spouses", "partners", "lovers", "romantic", "complicated", "counterparts"]);
const FLIP_KEYS = { children: "parents", subordinates: "mentors" };
// the one word a thread carries for a pair of entries
const PAIR_WORD = { parents: "parent–child", mentors: "mentor–mentee", members: "member", parent_factions: "member", creators: "creator–creation", contains: "parent of" };
function addTie(ed, tie) {
  let t = tie;
  if (FLIP_KEYS[t.key]) t = { from: t.to, to: t.from, key: FLIP_KEYS[t.key], kind: t.kind, text: t.text };
  const id = SYMMETRIC_KEYS.has(t.key) ? t.key + "|" + [t.from, t.to].sort().join("|") : t.key + "|" + t.from + "|" + t.to;
  const have = ed.tieIds.get(id);
  if (have) { if (!have.text && t.text) have.text = t.text; return; }
  ed.tieIds.set(id, t);
  ed.ties.push(t);
}
// ties in order of strength, then name
function sortedTies(edge) {
  return (edge.ties || []).slice().sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
// the words on a thread: "friend · mentor–mentee"
function threadWords(edge) {
  const out = [];
  for (const t of sortedTies(edge)) { const w = PAIR_WORD[t.key] || roleWord(t.key, true); if (!out.includes(w)) out.push(w); }
  return out;
}
// "Shah is mentored by Many-Faced (m. 0201)": one sentence for one tie
const PHRASE_FIX = { members: "is a member of" };
function tieSentence(tie, nameOf) {
  const R = azurRelations.helpers;
  const phrase = PHRASE_FIX[tie.key] || (R.PHRASE && R.PHRASE[tie.key]) || (CFG.relations && CFG.relations[tie.key]) || String(tie.key).replace(/_/g, " ");
  const text = String(tie.text || "").replace(/^[\s,;]+|[\s,;]+$/g, "");
  return nameOf(tie.from) + " " + phrase + " " + nameOf(tie.to) + (text ? " (" + text + ")" : "");
}

// The year of an in-world date: "0234-01-01", "0234", or a date the YAML reader turned into a Date.
function yearOf(v) {
  const x = Array.isArray(v) ? v[0] : v;
  if (x === null || x === undefined || x === "") return null;
  if (x instanceof Date) return Number.isFinite(x.getTime()) ? x.getUTCFullYear() : null;
  const m = /^\s*(\d{3,4})/.exec(String(x));
  return m ? parseInt(m[1], 10) : null;
}
// Ties that carry their own years ("[[Mira]] m. 0201, div. 0209") are only drawn while they last.
const UNION_KEYS = new Set(["spouses", "partners", "lovers"]);

// entries: [{ path, name, category, type, fm }]; resolve(target, sourcePath) -> a path or undefined.
function buildWorldGraph(entries, resolve) {
  const km = azurRelations.helpers.KIND_MAP;
  const nodes = new Map();
  for (const e of entries) {
    const category = e.category || e.type || "", fm = e.fm || {};
    // born / died: the years of `start` and `end`. An event has no life, so it never departs.
    nodes.set(e.path, { id: e.path, name: e.name, category, type: e.type || "", fm, degree: 0, x: 0, y: 0, born: yearOf(fm.start), died: yearOf(fm.end), isEvent: /event/i.test(category) });
  }
  const raw = new Map();
  for (const e of entries) {
    for (const key of Object.keys(km)) {
      for (const item of flat(e.fm && e.fm[key])) {
        const to = resolve(targetOf(item), e.path);
        if (!to || to === e.path || !nodes.has(to)) continue;
        const a = e.path < to ? e.path : to, b = e.path < to ? to : e.path, k = a + "\u0000" + b;
        let ed = raw.get(k);
        if (!ed) { ed = { a, b, kinds: new Set(), keys: new Set(), dirs: new Set(), spans: [], plain: false, ties: [], tieIds: new Map() }; raw.set(k, ed); }
        ed.kinds.add(km[key]);
        ed.keys.add(key);
        ed.dirs.add(e.path === a ? "ab" : "ba");
        addTie(ed, { from: e.path, to, key, kind: km[key], text: String(item).replace(/!?\[\[[^\]]*\]\]/, "").trim() });
        if (UNION_KEYS.has(key)) {
          const info = azurFamily.helpers.parseMarriageText(String(item).replace(/!?\[\[[^\]]*\]\]/, ""));
          if (info.start !== null || info.end !== null) ed.spans.push({ s: info.start === null ? -Infinity : info.start, e: info.end });
        } else ed.plain = true;
      }
    }
  }
  const edges = [];
  for (const ed of raw.values()) {
    const kind = KIND_PRIORITY.find((k) => ed.kinds.has(k)) || Array.from(ed.kinds)[0];
    edges.push({ id: ed.a + "\u0000" + ed.b, a: ed.a, b: ed.b, kind, kinds: Array.from(ed.kinds), keys: Array.from(ed.keys), dir: ed.dirs.size === 2 ? "both" : Array.from(ed.dirs)[0], spans: ed.spans, open: ed.plain || !ed.spans.length, ties: ed.ties });
    nodes.get(ed.a).degree++;
    nodes.get(ed.b).degree++;
  }
  edges.sort((x, y) => (x.id < y.id ? -1 : 1));
  const adj = new Map();
  for (const id of nodes.keys()) adj.set(id, []);
  for (const e of edges) { adj.get(e.a).push({ to: e.b, edge: e }); adj.get(e.b).push({ to: e.a, edge: e }); }
  return { nodes, edges, adj };
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}
const radiusOf = (n) => 15 + Math.min(12, n.degree * 1.5); // half the side of a medallion

// Each category gets a place on a ring.
function categoryCentres(graph) {
  const cats = Array.from(new Set(Array.from(graph.nodes.values()).map((n) => n.category))).sort();
  const R = 120 + cats.length * 50;
  return new Map(cats.map((c, i) => [c, { x: R * Math.cos((2 * Math.PI * i) / cats.length - Math.PI / 2), y: R * Math.sin((2 * Math.PI * i) / cats.length - Math.PI / 2) }]));
}
// Starting places: the entries of a category sit scattered around its place.
function seedPositions(graph) {
  const centre = categoryCentres(graph);
  for (const n of graph.nodes.values()) {
    if (n.fixed) continue;
    const c = centre.get(n.category), a = hash(n.id) * 2 * Math.PI, r = 30 + hash(n.id + "r") * 110;
    n.x = c.x + r * Math.cos(a);
    n.y = c.y + r * Math.sin(a);
  }
  return centre;
}

// A Fruchterman-Reingold layout with a pull towards each category's place. Deterministic. Pinned nodes stay put.
function forceLayout(graph, opts) {
  opts = opts || {};
  const list = Array.from(graph.nodes.values());
  const n = list.length;
  if (!n) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const centre = opts.centre || categoryCentres(graph);
  const k = opts.k || 110;
  const iterations = opts.iterations || (n > 500 ? 90 : n > 250 ? 160 : 260);
  const idx = new Map(list.map((x, i) => [x.id, i]));
  const pairs = graph.edges.map((e) => [idx.get(e.a), idx.get(e.b)]);
  const dx = new Float64Array(n), dy = new Float64Array(n);
  for (let it = 0; it < iterations; it++) {
    const t = (opts.temp || k * 0.6) * (1 - it / iterations) + 0.5;
    dx.fill(0); dy.fill(0);
    for (let i = 0; i < n; i++) {
      const a = list[i];
      for (let j = i + 1; j < n; j++) {
        const b = list[j];
        let ex = a.x - b.x, ey = a.y - b.y, d2 = ex * ex + ey * ey;
        if (d2 < 0.01) { ex = (hash(a.id + j) - 0.5); ey = (hash(b.id + i) - 0.5); d2 = ex * ex + ey * ey + 0.01; }
        const d = Math.sqrt(d2), need = radiusOf(a) + radiusOf(b) + 22;
        if (d > k * 5 && d > need) continue;
        let f = (k * k) / d;
        if (d < need) f += (need - d) * 3;
        dx[i] += (ex / d) * f; dy[i] += (ey / d) * f;
        dx[j] -= (ex / d) * f; dy[j] -= (ey / d) * f;
      }
    }
    for (const [i, j] of pairs) {
      const a = list[i], b = list[j];
      const ex = a.x - b.x, ey = a.y - b.y, d = Math.sqrt(ex * ex + ey * ey) || 0.01;
      const f = (d * d) / k * 0.85;
      dx[i] -= (ex / d) * f; dy[i] -= (ey / d) * f;
      dx[j] += (ex / d) * f; dy[j] += (ey / d) * f;
    }
    for (let i = 0; i < n; i++) {
      const a = list[i];
      const c = centre.get(a.category);
      if (c) { dx[i] += (c.x - a.x) * 0.9; dy[i] += (c.y - a.y) * 0.9; }
      dx[i] += -a.x * 0.12; dy[i] += -a.y * 0.12; // keep the whole from drifting
      if (a.fixed) continue;
      const d = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 0.01, s = Math.min(d, t) / d;
      a.x += dx[i] * s; a.y += dy[i] * s;
    }
  }
  return bounds(list);
}
function bounds(list) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of list) { const r = radiusOf(n) + 14; minX = Math.min(minX, n.x - r); minY = Math.min(minY, n.y - r); maxX = Math.max(maxX, n.x + r); maxY = Math.max(maxY, n.y + r + 14); }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

// Breadth first: the shortest chain of relations between two entries. kinds (a Set) limits the lines it may use.
function shortestPath(graph, from, to, kinds) {
  if (!graph.nodes.has(from) || !graph.nodes.has(to)) return null;
  if (from === to) return { nodes: [from], edges: [] };
  const prev = new Map([[from, null]]);
  const queue = [from];
  for (let h = 0; h < queue.length; h++) {
    const cur = queue[h];
    for (const { to: nx, edge } of graph.adj.get(cur)) {
      if (kinds && !edge.kinds.some((k) => kinds.has(k))) continue;
      if (prev.has(nx)) continue;
      prev.set(nx, { from: cur, edge });
      if (nx === to) {
        const nodes = [to], edges = [];
        for (let at = to; prev.get(at); at = prev.get(at).from) { edges.unshift(prev.get(at).edge); nodes.unshift(prev.get(at).from); }
        return { nodes, edges };
      }
      queue.push(nx);
    }
  }
  return null;
}

// Where an entry stands in a window of years (from, to; one year when `to` is left out): "before" when it starts
// after the window (not shown), "gone" when its end came before the window (shown faded), otherwise "here".
// Entries without a start date are always here; an event never departs.
function presence(node, from, to) {
  if (from === null || from === undefined) return "here";
  if (to === null || to === undefined) to = from;
  if (node.born !== null && node.born !== undefined && node.born > to) return "before";
  if (!node.isEvent && node.died !== null && node.died !== undefined && node.died < from) return "gone";
  return "here";
}
// A tie that carries years is drawn while it lasts anywhere inside the window; every other tie is always there.
function tieActive(edge, from, to) {
  if (from === null || from === undefined || edge.open || !edge.spans || !edge.spans.length) return true;
  if (to === null || to === undefined) to = from;
  return edge.spans.some((s) => s.s <= to && (s.e === null || s.e >= from));
}
// The first and last year that anything in the world is dated, or null when nothing is.
function yearSpan(graph) {
  let min = Infinity, max = -Infinity;
  const take = (y) => { if (y !== null && y !== undefined && Number.isFinite(y)) { if (y < min) min = y; if (y > max) max = y; } };
  for (const n of graph.nodes.values()) { take(n.born); take(n.died); }
  for (const e of graph.edges) for (const s of e.spans || []) { take(s.s); take(s.e); }
  return Number.isFinite(min) ? { min, max } : null;
}
// "aged 23", "23 years old", "ended 0210" for the dossier in a given year; empty for an event or an undated entry.
function ageText(node, year) {
  if (year === null || year === undefined || node.isEvent || node.born === null || node.born === undefined) return "";
  if (presence(node, year) === "gone") return "ended " + String(node.died).padStart(4, "0");
  const n = year - node.born;
  if (n === 0) return "new this year";
  return /^character$/i.test(node.category) ? "aged " + n : n + (n === 1 ? " year old" : " years old");
}

// What is shown: hidden categories and kinds, a name search, whether entries without a relation appear, and
// (with `year`) the world in that year: entries not yet begun and ties not yet made or already ended are left out.
function filterGraph(graph, f) {
  f = f || {};
  const q = String(f.query || "").trim().toLowerCase();
  const hideCat = f.hiddenCategories || new Set(), hideKind = f.hiddenKinds || new Set();
  const year = f.year === undefined ? null : f.year, yearTo = f.yearTo === undefined || f.yearTo === null ? year : f.yearTo;
  const nodes = new Set(), edges = [], gone = new Set();
  for (const e of graph.edges) {
    if (hideKind.has(e.kind)) continue;
    const a = graph.nodes.get(e.a), b = graph.nodes.get(e.b);
    if (hideCat.has(a.category) || hideCat.has(b.category)) continue;
    if (year !== null && (presence(a, year, yearTo) === "before" || presence(b, year, yearTo) === "before" || !tieActive(e, year, yearTo))) continue;
    edges.push(e);
    nodes.add(e.a); nodes.add(e.b);
  }
  if (f.everyone) for (const n of graph.nodes.values()) if (!hideCat.has(n.category) && presence(n, year, yearTo) !== "before") nodes.add(n.id);
  if (year !== null) for (const id of nodes) if (presence(graph.nodes.get(id), year, yearTo) === "gone") gone.add(id);
  const match = new Set();
  if (q) for (const id of nodes) if (graph.nodes.get(id).name.toLowerCase().includes(q)) match.add(id);
  return { nodes, edges, match, gone };
}

function catColourVar(category, known) {
  const c = String(category || "").toLowerCase();
  if (CAT_FIXED[c]) return CAT_FIXED[c];
  const list = known || [];
  const i = Math.max(0, list.indexOf(category));
  return CAT_CYCLE[i % CAT_CYCLE.length];
}

// ---------- the diplomacy web: how the factions stand to each other ----------
// The world graph cut down to Faction entries and to the ties that say how groups stand to each other. A tie is kept
// by the property that wrote it, not by its colour: `allies` and `friends` share a colour, and `members` of a
// character is membership, not diplomacy. Between two factions `members` lists the parts of a body and
// `parent_factions` its parent, which is one fact written from either side, so both become a single `contains` tie
// that runs from the parent to the part.
const DIPLOMACY_KEYS = ["allies", "friends", "respect", "rivals", "enemies", "deep_hatred", "afraid_of", "complicated", "parent_factions", "members"];
// the order the words of a thread come in, and the short word each tie puts on its thread (read from the tie's own
// end towards the arrowhead: "A fears B", "A is parent of B")
const DIP_ORDER = ["allies", "friends", "respect", "rivals", "enemies", "deep_hatred", "afraid_of", "complicated", "contains"];
const DIP_WORD = { allies: "allied", friends: "friends", respect: "respects", rivals: "rival", enemies: "enemy", deep_hatred: "hates", afraid_of: "fears", complicated: "complicated", contains: "parent of" };
const DIP_WORD_ZOOM = 0.55;   // below this zoom the words come off the threads
const isFaction = (n) => String((n && n.category) || "").trim().toLowerCase() === "faction";
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const tieId = (t) => (SYMMETRIC_KEYS.has(t.key) ? t.key + "|" + [t.from, t.to].sort().join("|") : t.key + "|" + t.from + "|" + t.to);

// The diplomatic ties of one edge, turned into `contains` where they are about a parent body, without twins, in a fixed order.
function diplomacyTies(edge) {
  const seen = new Map();
  for (const t of edge.ties || []) {
    if (!DIPLOMACY_KEYS.includes(t.key)) continue;
    let x = { from: t.from, to: t.to, key: t.key, kind: t.kind, text: t.text };
    if (t.key === "parent_factions") x = { from: t.to, to: t.from, key: "contains", kind: t.kind, text: t.text };
    else if (t.key === "members") x.key = "contains";
    if (SYMMETRIC_KEYS.has(x.key) && x.from > x.to) x = { from: x.to, to: x.from, key: x.key, kind: x.kind, text: x.text };   // no side to a symmetric tie
    const id = tieId(x), have = seen.get(id);
    if (have) { if (!have.text && x.text) have.text = x.text; } else seen.set(id, x);
  }
  return Array.from(seen.values()).sort((p, q) => DIP_ORDER.indexOf(p.key) - DIP_ORDER.indexOf(q.key) || cmpStr(p.from, q.from) || cmpStr(p.to, q.to));
}
// The short words on a thread of the diplomacy web: ["allied", "parent of"]
function diplomacyWords(edge) {
  const out = [];
  for (const t of edge.ties || []) { const w = DIP_WORD[t.key]; if (w && !out.includes(w)) out.push(w); }
  return out;
}
// The graph of the factions alone: only entries whose category is Faction, only edges between two of them, and of
// those only the diplomatic ties (a pair joined by nothing diplomatic has no edge). A faction with no diplomatic tie
// stays in `nodes` with degree 0, exactly as an entry without a relation does in the world graph: it is drawn only
// when "Show everyone" is on. The nodes are copies, so the world graph keeps its own degrees and places. An edge
// takes the strongest colour kind of its ties (the order of KIND_PRIORITY) and an arrowhead when its directed ties
// all run one way; a mutual or symmetric tie (allied, rival) has none. Edges are sorted by id, ties by kind then by name,
// so the same notes always give the same graph.
function diplomacyFilter(graph) {
  const nodes = new Map();
  for (const n of graph.nodes.values()) if (isFaction(n)) nodes.set(n.id, Object.assign({}, n, { degree: 0 }));
  const edges = [];
  for (const e of graph.edges) {
    if (!nodes.has(e.a) || !nodes.has(e.b)) continue;
    const ties = diplomacyTies(e);
    if (!ties.length) continue;
    const kinds = KIND_PRIORITY.filter((k) => ties.some((t) => t.kind === k));
    const keys = [];
    for (const t of ties) if (!keys.includes(t.key)) keys.push(t.key);
    const sides = new Set(ties.filter((t) => !SYMMETRIC_KEYS.has(t.key)).map((t) => (t.from === e.a ? "ab" : "ba")));
    edges.push({ id: e.id, a: e.a, b: e.b, kind: kinds[0] || ties[0].kind, kinds, keys, dir: sides.size === 1 ? Array.from(sides)[0] : "both", spans: [], open: true, ties });
    nodes.get(e.a).degree++;
    nodes.get(e.b).degree++;
  }
  edges.sort((x, y) => cmpStr(x.id, y.id));
  const adj = new Map();
  for (const id of nodes.keys()) adj.set(id, []);
  for (const e of edges) { adj.get(e.a).push({ to: e.b, edge: e }); adj.get(e.b).push({ to: e.a, edge: e }); }
  return { nodes, edges, adj };
}

// A canvas from a chain of entries: the cards left to right, a labelled thread between each pair.
function pathBoard(graph, path, opts) {
  opts = opts || {};
  const id = opts.id || (() => { let n = 0; return () => { n++; return (n.toString(16).padStart(4, "0") + Math.random().toString(16).slice(2) + "0000000000000000").slice(0, 16); }; })();
  const colour = azurBoards.helpers.KIND_COLOUR;
  const nodes = [], edges = [], ids = [];
  const W = 300, H = 200, GAP = 140;
  path.nodes.forEach((p, i) => {
    const nid = id();
    ids.push(nid);
    nodes.push({ id: nid, type: "file", file: p, x: i * (W + GAP), y: 0, width: W, height: H });
  });
  path.edges.forEach((e, i) => {
    const forward = graph.nodes.get(path.nodes[i]).id === e.a;
    const edge = { id: id(), fromNode: ids[i], fromSide: "right", toNode: ids[i + 1], toSide: "left", color: colour[e.kind], label: e.keys[0].replace(/_/g, " "), toEnd: e.dir === "both" ? "arrow" : "none" };
    if (e.dir === "both") edge.fromEnd = "arrow";
    else if (e.dir === "ab" && !forward) { edge.fromEnd = "arrow"; edge.toEnd = "none"; }
    else if (e.dir === "ba" && forward) { edge.fromEnd = "arrow"; edge.toEnd = "none"; }
    else edge.toEnd = "arrow";
    edges.push(edge);
  });
  const a = graph.nodes.get(path.nodes[0]), b = graph.nodes.get(path.nodes[path.nodes.length - 1]);
  nodes.push({
    id: id(), type: "text", x: 0, y: -240, width: 460, height: 170,
    text: "# " + a.name + " to " + b.name + "\n> [!evidence] Chain of relations\n> " + (path.edges.length === 1 ? "One step" : path.edges.length + " steps") + " between them, found in the world graph.\n\n#confirmed",
  });
  return { nodes, edges };
}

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

  class WorldGraphView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.graph = null;
      this.pinned = new Map();                 // path -> [x, y], the cards you dragged
      this.view = { x: 0, y: 0, k: 1 };
      this.hiddenCats = new Set();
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
      this.labelMode = (plugin.settings && plugin.settings.worldGraphLabels) || "hover";   // words on the threads: hover, auto, on or off
      this.threadMode = (plugin.settings && plugin.settings.worldGraphThreads) === "each" ? "each" : "one";   // one thread for a pair, or one for each kind of tie
      this.playTimer = 0;
      this.mode = "world";                     // "world", or "diplomacy": the factions and how they stand to each other
      this.dipPinned = new Map();              // the cards you dragged in the diplomacy web; kept while the view is open, not saved
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.mode === "diplomacy" ? "Diplomacy web" : "World graph"; }
    getIcon() { return this.mode === "diplomacy" ? "swords" : "share-2"; }
    getState() { return Object.assign({}, super.getState ? super.getState() : {}, { mode: this.mode }); }
    async setState(state, result) {
      if (state && (state.mode === "diplomacy" || state.mode === "world") && state.mode !== this.mode) this.setMode(state.mode);
      if (super.setState) await super.setState(state, result);
    }
    // Switch between the whole world and the diplomacy web: another graph, so another layout.
    setMode(mode) {
      if (mode !== "diplomacy") mode = "world";
      if (mode === this.mode) return;
      this.mode = mode;
      this.pathMode = false; this.pathFrom = null; this.pathTo = null; this.path = null;
      this.fitted = false;
      if (this.graph) this.refresh(true);   // not opened yet: onOpen draws it in this mode
      try { if (this.leaf && this.leaf.updateHeader) this.leaf.updateHeader(); if (app.workspace.requestSaveLayout) app.workspace.requestSaveLayout(); } catch (err) { /* the tab title is not worth a failure */ }
    }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-wg");
      const saved = plugin.settings && plugin.settings.worldGraphPos;
      if (saved && typeof saved === "object") for (const p of Object.keys(saved)) if (Array.isArray(saved[p])) this.pinned.set(p, saved[p]);

      const bar = root.createDiv({ cls: "azur-wg-toolbar" });
      this.titleEl = bar.createDiv({ cls: "azur-wg-title", text: this.mode === "diplomacy" ? "Diplomacy web" : "World graph" });
      const search = bar.createEl("input", { cls: "azur-wg-search", type: "search", attr: { placeholder: "Find a name", "aria-label": "Find a name" } });
      search.addEventListener("input", () => { this.query = search.value; this.applyState(); });
      const btn = (text, fn, cls, label, parent) => { const b = (parent || bar).createEl("button", { cls: "azur-wg-btn" + (cls ? " " + cls : ""), text, attr: { type: "button" } }); if (label) b.setAttribute("aria-label", label); b.addEventListener("click", fn); return b; };
      // The filters (categories, kinds, who is shown) fold behind one button; the toolbar keeps what is used all the time.
      this.chipsEl = document.createElement("div");
      this.chipsEl.className = "azur-wg-chips";
      this.filterUi = azurFilterToggle(bar, this.chipsEl, "azur-wg-btn azur-wg-filterbtn");
      this.pathBtn = btn("Path", () => this.togglePath(), "", "Find the shortest chain between two entries");
      this.yearBtn = btn("Year", () => this.toggleYear(), "", "See the world in a given year: entries appear when they start and fade when they end");
      this.dipBtn = btn("Diplomacy", () => this.setMode(this.mode === "diplomacy" ? "world" : "diplomacy"), "", "Only the factions, and only how they stand to each other: allies, rivals, enemies, fear and parent bodies");
      const zg = bar.createDiv({ cls: "azur-wg-zoomgroup" });
      btn("Fit", () => this.fit(), "", "", zg);
      btn("−", () => this.zoomStep(1 / 1.25), "azur-wg-zoom", "Zoom out", zg);
      btn("+", () => this.zoomStep(1.25), "azur-wg-zoom", "Zoom in", zg);

      root.appendChild(this.chipsEl);
      this.chipsBody = this.chipsEl.appendChild(document.createElement("div"));
      this.chipsBody.className = "azur-wg-chipsbody";
      const view = this.chipsEl.appendChild(document.createElement("div"));
      view.className = "azur-wg-chipgroup";
      const vl = view.appendChild(document.createElement("span"));
      vl.className = "azur-wg-chiplabel"; vl.textContent = "View";
      const vb = (text, fn, label) => { const b = view.appendChild(document.createElement("button")); b.className = "azur-wg-chip"; b.type = "button"; b.textContent = text; b.setAttribute("aria-label", label); b.addEventListener("click", fn); return b; };
      this.everyoneBtn = vb("Show everyone", () => { this.everyone = !this.everyone; this.refresh(true); }, "Also show entries that have no relation yet");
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
      vb("Tidy the layout", () => this.tidy(), "Lay the cards out again; the ones you moved stay where you put them");
      this.yearEl = root.createDiv({ cls: "azur-wg-year" });
      this.statusEl = root.createDiv({ cls: "azur-wg-status" });
      this.stageEl = root.createDiv({ cls: "azur-wg-stage" });
      this.svgEl = svg(null, "svg", { class: "azur-wg-svg", width: "100%", height: "100%" });
      this.stageEl.appendChild(this.svgEl);
      this.worldEl = svg(this.svgEl, "g", { class: "azur-wg-world" });
      this.edgesEl = svg(this.worldEl, "g", { class: "azur-wg-edges" });
      this.nodesEl = svg(this.worldEl, "g", { class: "azur-wg-nodes" });
      this.cardEl = this.stageEl.createDiv({ cls: "azur-wg-card" });
      this.emptyEl = this.stageEl.createDiv({ cls: "azur-wg-empty" });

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
    async onClose() { clearTimeout(this.timer); clearTimeout(this.focusTimer); clearInterval(this.playTimer); this.playTimer = 0; this.savePins(true); }

    // ----- data -----
    collect() {
      const f = app.workspace.getActiveFile();
      if (f && f.extension === "md") this.scopePath = f.path;
      const inScope = azurScope(plugin.settings, this.scopePath);
      const out = [];
      for (const file of app.vault.getMarkdownFiles()) {
        if (!inScope(file.path)) continue;
        const c = app.metadataCache.getFileCache(file), fm = c && c.frontmatter;
        if (!azurIsEntryFm(fm)) continue;
        out.push({ path: file.path, name: file.basename, category: catOf(fm), type: String(fm.type || ""), fm });
      }
      return out;
    }
    refresh(relayout) {
      const entries = this.collect();
      const old = this.graph;
      const whole = buildWorldGraph(entries, (target, source) => { const d = app.metadataCache.getFirstLinkpathDest(target, source); return d ? d.path : undefined; });
      this.graph = this.mode === "diplomacy" ? diplomacyFilter(whole) : whole;
      const pins = this.mode === "diplomacy" ? this.dipPinned : this.pinned;
      for (const n of this.graph.nodes.values()) {
        const p = pins.get(n.id), o = old && old.nodes.get(n.id);
        if (p) { n.x = p[0]; n.y = p[1]; n.fixed = true; } else if (o && !relayout) { n.x = o.x; n.y = o.y; n.placed = true; }
      }
      this.cats = Array.from(new Set(Array.from(this.graph.nodes.values()).map((n) => n.category))).sort();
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
      for (const n of this.graph.nodes.values()) if (!n.fixed) n.placed = false;
      seedPositions(this.graph);
      forceLayout(this.graph);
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
      const cg = el.createDiv({ cls: "azur-wg-chipgroup" });
      cg.createSpan({ cls: "azur-wg-chiplabel", text: "Category" });
      for (const c of this.cats) {
        const b = cg.createEl("button", { cls: "azur-wg-chip is-cat", attr: { type: "button" } });
        b.style.setProperty("--wgc", "var(" + catColourVar(c, this.cats) + ")");
        b.createSpan({ cls: "azur-wg-swatch" });
        b.createSpan({ text: c || "Other" });
        b.createSpan({ cls: "azur-wg-count", text: String(Array.from(this.graph.nodes.values()).filter((n) => n.category === c && n.degree > 0).length) });
        b.toggleClass("is-off", this.hiddenCats.has(c));
        b.addEventListener("click", () => { if (this.hiddenCats.has(c)) this.hiddenCats.delete(c); else this.hiddenCats.add(c); b.toggleClass("is-off", this.hiddenCats.has(c)); this.render(); });
      }
      const kg = el.createDiv({ cls: "azur-wg-chipgroup" });
      kg.createSpan({ cls: "azur-wg-chiplabel", text: "Kind" });
      const used = new Set(this.graph.edges.map((e) => e.kind));
      for (const k of azurRelations.helpers.radioKinds) {
        if (!used.has(k.id)) continue;
        const b = kg.createEl("button", { cls: "azur-wg-chip azur-relations-k-" + k.id, attr: { type: "button" } });
        b.createSpan({ cls: "azur-wg-line" });
        b.createSpan({ text: k.label });
        b.createSpan({ cls: "azur-wg-count", text: String(this.graph.edges.filter((e) => e.kinds.includes(k.id)).length) });
        b.toggleClass("is-off", this.hiddenKinds.has(k.id));
        b.addEventListener("click", () => { if (this.hiddenKinds.has(k.id)) this.hiddenKinds.delete(k.id); else this.hiddenKinds.add(k.id); b.toggleClass("is-off", this.hiddenKinds.has(k.id)); this.render(); });
      }
    }

    // ----- drawing -----
    render() {
      const g = this.graph;
      const shown = filterGraph(g, { hiddenCategories: this.hiddenCats, hiddenKinds: this.hiddenKinds, everyone: this.everyone, query: this.query, year: this.range ? this.range.from : null, yearTo: this.range ? this.range.to : null });
      this.shown = shown;
      this.edgesEl.replaceChildren();
      this.nodesEl.replaceChildren();
      this.nodeEls.clear();
      this.edgeEls.clear();
      this.emptyEl.toggleClass("is-on", shown.nodes.size === 0);
      const dip = this.mode === "diplomacy";
      this.emptyEl.setText(dip && g.nodes.size === 0 ? "No Faction entries yet. Give a faction allies, rivals, enemies, afraid_of, parent_factions or members and the faction web appears here." : dip && !this.range ? "No faction stands in a diplomatic tie to another faction yet, or the filters hide it. Allies, rivals, enemies, fear and parent bodies count." : g.nodes.size === 0 ? "No entries yet. Add relations such as allies, enemies, parents or lovers to your entries and they appear here." : this.range ? "Nothing is tied to anything in " + (this.range.from === this.range.to ? "the year " + this.range.from : "the years " + this.range.from + " to " + this.range.to) + "." : "Nothing matches the filters.");
      this.everyoneBtn.classList.toggle("is-on", this.everyone);
      this.everyoneBtn.setAttribute("aria-pressed", String(this.everyone));
      this.dipBtn.classList.toggle("is-on", dip);
      this.dipBtn.setAttribute("aria-pressed", String(dip));
      this.titleEl.setText(dip ? "Diplomacy web" : "World graph");
      this.filterUi.setCount(this.hiddenCats.size + this.hiddenKinds.size + (this.everyone ? 1 : 0));
      for (const e of shown.edges) this.drawEdge(e);
      const order = Array.from(shown.nodes).map((id) => g.nodes.get(id)).sort((a, b) => a.degree - b.degree);
      for (const n of order) this.drawNode(n);
      this.applyTransform();
      this.applyState();
      this.renderYear();
    }
    drawEdge(e) {
      const g = this.graph, a = g.nodes.get(e.a), b = g.nodes.get(e.b);
      const gone = this.shown && this.shown.gone && (this.shown.gone.has(e.a) || this.shown.gone.has(e.b));
      const grp = svg(this.edgesEl, "g", { class: "azur-wg-edge azur-relations-k-" + e.kind + (gone ? " is-gone" : "") });
      const dip = this.mode === "diplomacy";
      svg(grp, "title", {}, a.name + " and " + b.name + ": " + (dip ? diplomacyWords(e) : threadWords(e)).join(", "));
      // a pair tied in several ways gets a thread for each kind, side by side, each in its own colour; a marriage is a
      // double rule, a partnership dashes, a lover dots
      const lines = [], inners = [];
      const allKinds = KIND_PRIORITY.filter((x) => e.kinds.includes(x));
      const drawn = this.threadMode === "each" ? allKinds.slice(0, 3) : allKinds.slice(0, 1);
      for (const k of drawn) {
        const keys = (e.ties || []).filter((t) => t.kind === k).map((t) => t.key);
        const style = ["spouses", "partners", "lovers"].find((x) => keys.includes(x)) || "";
        lines.push(svg(grp, "line", { class: "azur-wg-thread azur-relations-line azur-relations-k-" + k + (style ? " is-" + style : "") }));
        inners.push(style === "spouses" ? svg(grp, "line", { class: "azur-wg-thread-inner" }) : null);
      }
      // a square for each kind the thread does not show on its own, so a pair tied in many ways stays one line
      const pipKinds = this.threadMode === "each" ? allKinds.slice(3) : (allKinds.length > 1 ? allKinds : []);
      let pips = null;
      if (pipKinds.length) {
        pips = svg(grp, "g", { class: "azur-wg-pips" });
        const pw = pipKinds.length * 8 + 4;
        svg(pips, "rect", { class: "azur-wg-pipbg", x: -pw / 2, y: -6, width: pw, height: 12 });
        pipKinds.forEach((k, i) => svg(pips, "rect", { class: "azur-wg-pip azur-relations-k-" + k, x: -pw / 2 + 3 + i * 8, y: -3, width: 6, height: 6 }));
      }
      const hit = svg(grp, "line", { class: "azur-wg-hit" });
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
      hit.addEventListener("pointermove", (ev) => this.placeCard(ev));
      hit.addEventListener("pointerleave", () => this.hover(null));
      this.edgeEls.set(e.id, { grp, edge: e, lines, inners, hit, head, label, pips });
      this.placeEdge(this.edgeEls.get(e.id));
    }
    placeEdge(rec) {
      const e = rec.edge, g = this.graph, a = g.nodes.get(e.a), b = g.nodes.get(e.b);
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
      const n = rec.lines.length, GAP = 5;
      const put = (l, o) => { l.setAttribute("x1", a.x + nx * o); l.setAttribute("y1", a.y + ny * o); l.setAttribute("x2", b.x + nx * o); l.setAttribute("y2", b.y + ny * o); };
      rec.lines.forEach((l, i) => { const o = (i - (n - 1) / 2) * GAP; put(l, o); if (rec.inners[i]) put(rec.inners[i], o); });
      put(rec.hit, 0);
      if (rec.head) {
        const to = e.dir === "ab" ? b : a, from = e.dir === "ab" ? a : b;
        const ang = Math.atan2(to.y - from.y, to.x - from.x), r = radiusOf(to) + 9, o0 = -((n - 1) / 2) * GAP;
        rec.head.setAttribute("transform", "translate(" + (to.x - Math.cos(ang) * r + nx * o0 * (e.dir === "ab" ? 1 : -1)) + " " + (to.y - Math.sin(ang) * r + ny * o0 * (e.dir === "ab" ? 1 : -1)) + ") rotate(" + (ang * 180 / Math.PI) + ")");
      }
      if (rec.pips) rec.pips.setAttribute("transform", "translate(" + (a.x + b.x) / 2 + " " + (a.y + b.y) / 2 + ")");
      if (rec.label) rec.label.setAttribute("transform", "translate(" + (a.x + b.x) / 2 + " " + ((a.y + b.y) / 2 + (rec.pips ? 15 : 0)) + ")");
    }
    drawNode(n) {
      const r = radiusOf(n), size = r * 2;
      const grp = svg(this.nodesEl, "g", { class: "azur-wg-node" + (this.shown && this.shown.gone && this.shown.gone.has(n.id) ? " is-gone" : ""), transform: "translate(" + n.x + " " + n.y + ")", tabindex: "0", role: "link", "aria-label": n.name });
      grp.style.setProperty("--wgc", "var(" + catColourVar(n.category, this.cats) + ")");
      svg(grp, "rect", { class: "azur-wg-frame", x: -r - 3, y: -r - 3, width: size + 6, height: size + 6 });
      const cover = flat(n.fm.cover_image)[0], dest = cover && app.metadataCache.getFirstLinkpathDest(targetOf(cover), n.id);
      const src = dest ? app.vault.getResourcePath(dest) : null;
      if (src) {
        const inner = svg(grp, "svg", { x: -r, y: -r, width: size, height: size });
        let placed = false;
        const af = plugin.azurFocus;
        try {
          const sz = af && af.size ? af.size(n.fm, n.id) : null;
          if (sz && sz.w > 0 && sz.h > 0) { const c = af.crop(sz.w, sz.h, size, size, af.get(n.fm, n.id)); svg(inner, "image", { href: src, x: c.x, y: c.y, width: c.w, height: c.h, preserveAspectRatio: "none" }); placed = true; }
        } catch (err) { /* fall back below */ }
        if (!placed) svg(inner, "image", { href: src, width: "100%", height: "100%", preserveAspectRatio: "xMidYMin slice" });
        try { if (af && af.ensure) Promise.resolve(af.ensure(n.fm, n.id)).catch(() => {}); } catch (err) { /* ignore */ }
      } else {
        svg(grp, "rect", { class: "azur-wg-plain", x: -r, y: -r, width: size, height: size });
        svg(grp, "text", { class: "azur-wg-initial", x: 0, y: r * 0.36, "text-anchor": "middle", "font-size": Math.round(r * 1.1) }, (n.name.trim()[0] || "?").toUpperCase());
      }
      svg(grp, "rect", { class: "azur-wg-edge-line", x: -r, y: -r, width: size, height: size });
      svg(grp, "text", { class: "azur-wg-label", x: 0, y: r + 15, "text-anchor": "middle" }, n.name);
      grp.addEventListener("pointerenter", (ev) => this.hover(n.id, ev));
      grp.addEventListener("pointermove", (ev) => this.placeCard(ev));
      grp.addEventListener("pointerleave", () => this.hover(null));
      grp.addEventListener("focus", () => this.hover(n.id));
      grp.addEventListener("blur", () => this.hover(null));
      grp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") this.choose(n.id, ev); });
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
      const q = this.query.trim();
      this.svgEl.classList.toggle("has-match", !!q);
      for (const [id, rec] of this.nodeEls) {
        rec.grp.classList.toggle("is-match", !!q && rec.node.name.toLowerCase().includes(q.toLowerCase()));
        rec.grp.classList.toggle("is-path", !!this.path && this.path.nodes.includes(id));
        rec.grp.classList.toggle("is-from", this.pathFrom === id);
      }
      const onPath = this.path ? new Set(this.path.edges.map((e) => e.id)) : null;
      for (const [id, rec] of this.edgeEls) rec.grp.classList.toggle("is-path", !!onPath && onPath.has(id));
      this.svgEl.classList.toggle("has-path", !!this.path);
      this.pathBtn.toggleClass("is-on", this.pathMode);
      this.pathBtn.setAttribute("aria-pressed", String(this.pathMode));
      this.renderStatus();
    }
    hover(id, ev) {
      if (this.dragging && id) return;
      const hot = new Set(), hotEdges = new Set();
      if (id) {
        hot.add(id);
        for (const { to, edge } of this.graph.adj.get(id)) { if (this.shown.nodes.has(to)) { hot.add(to); hotEdges.add(edge.id); } }
      }
      this.svgEl.classList.toggle("has-hot", !!id);
      for (const [nid, rec] of this.nodeEls) rec.grp.classList.toggle("is-hot", hot.has(nid));
      for (const [eid, rec] of this.edgeEls) rec.grp.classList.toggle("is-hot", hotEdges.has(eid));
      if (!id || this.dragging) { this.cardEl.classList.remove("is-open"); this.cardId = null; return; }
      this.showCard(id, ev);
    }

    // hovering a thread: the two ends light up and a card says in sentences how they are tied
    hoverEdge(eid, ev) {
      if (this.dragging) return;
      const rec = this.edgeEls.get(eid);
      if (!rec) return;
      const e = rec.edge, g = this.graph, nameOf = (p) => g.nodes.get(p).name;
      this.svgEl.classList.add("has-hot");
      for (const [nid, nr] of this.nodeEls) nr.grp.classList.toggle("is-hot", nid === e.a || nid === e.b);
      for (const [id2, er] of this.edgeEls) er.grp.classList.toggle("is-hot", id2 === eid);
      const c = this.cardEl;
      this.cardId = null;
      c.empty();
      c.createDiv({ cls: "azur-wg-cardname", text: nameOf(e.a) + " and " + nameOf(e.b) });
      c.createDiv({ cls: "azur-wg-cardcat", text: KIND_PRIORITY.filter((k) => e.kinds.includes(k)).map(kindLabel).join(" · ") });
      const rel = c.createDiv({ cls: "azur-wg-cardrel" });
      for (const t of sortedTies(e)) {
        const row = rel.createDiv({ cls: "azur-wg-cardrow azur-relations-k-" + t.kind });
        row.createSpan({ cls: "azur-wg-line" });
        row.createSpan({ text: tieSentence(t, nameOf) });
      }
      c.classList.add("is-open");
      this.placeCard(ev);
    }

    // ----- the world between two years -----
    toggleYear() {
      if (this.range) { this.setRange(null); return; }
      const span = yearSpan(this.graph);
      if (!span) { new obsidian.Notice("No entry has a start date yet, so there is no year to show."); return; }
      this.setRange(span.min, span.max);
    }
    // from and to are kept inside the dated years, and from never passes to
    setRange(from, to) {
      if (from === null) { clearInterval(this.playTimer); this.playTimer = 0; this.range = null; this.render(); return; }
      const span = yearSpan(this.graph) || { min: from, max: to };
      const clamp = (y) => Math.max(span.min, Math.min(span.max, Math.round(y)));
      from = clamp(from); to = clamp(to === undefined ? from : to);
      if (from > to) from = to;
      this.range = { from, to };
      this.render();
    }
    setYear(y) { this.setRange(y, y); }
    renderYear() {
      const el = this.yearEl, on = !!this.range;
      this.yearBtn.toggleClass("is-on", on);
      this.yearBtn.setAttribute("aria-pressed", String(on));
      el.toggleClass("is-on", on);
      if (!on) { el.empty(); this.yearUi = null; return; }
      const span = yearSpan(this.graph) || { min: this.range.from, max: this.range.to };
      if (!this.yearUi || !el.contains(this.yearUi.lo)) {
        el.empty();
        const mk = (text, fn, label) => { const b = el.createEl("button", { cls: "azur-wg-btn azur-wg-zoom", text, attr: { type: "button", "aria-label": label } }); b.addEventListener("click", fn); return b; };
        const num = (label) => { const w = el.createEl("label", { cls: "azur-wg-yearfield" }); w.createSpan({ cls: "azur-wg-chiplabel", text: label }); return w.createEl("input", { cls: "azur-wg-yearnum", type: "number", attr: { "aria-label": label + " year" } }); };
        mk("◀", () => this.shift(-1), "Move the window one year earlier");
        const nFrom = num("From");
        const dual = el.createDiv({ cls: "azur-wg-dual" });
        dual.createDiv({ cls: "azur-wg-dualtrack" });
        const fill = dual.createDiv({ cls: "azur-wg-dualfill" });
        const lo = dual.createEl("input", { cls: "azur-wg-range", type: "range", attr: { "aria-label": "From year" } });
        const hi = dual.createEl("input", { cls: "azur-wg-range", type: "range", attr: { "aria-label": "To year" } });
        const nTo = num("To");
        mk("▶", () => this.shift(1), "Move the window one year later");
        const play = mk("Play", () => this.togglePlay(), "Slide the window forward through the years");
        const note = el.createSpan({ cls: "azur-wg-yearnote" });
        let raf = 0;
        const later = (fn) => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fn); };
        lo.addEventListener("input", () => { const y = Number(lo.value); later(() => this.setRange(Math.min(y, this.range.to), this.range.to)); });
        hi.addEventListener("input", () => { const y = Number(hi.value); later(() => this.setRange(this.range.from, Math.max(y, this.range.from))); });
        nFrom.addEventListener("change", () => { if (nFrom.value !== "") this.setRange(Number(nFrom.value), Math.max(Number(nFrom.value), this.range.to)); });
        nTo.addEventListener("change", () => { if (nTo.value !== "") this.setRange(Math.min(Number(nTo.value), this.range.from), Number(nTo.value)); });
        this.yearUi = { lo, hi, nFrom, nTo, fill, play, note };
      }
      const u = this.yearUi, r = this.range, len = Math.max(1, span.max - span.min);
      for (const i of [u.lo, u.hi, u.nFrom, u.nTo]) { i.min = String(span.min); i.max = String(span.max); }
      u.lo.value = String(r.from); u.hi.value = String(r.to); u.nFrom.value = String(r.from); u.nTo.value = String(r.to);
      u.fill.style.left = ((r.from - span.min) / len) * 100 + "%";
      u.fill.style.width = ((r.to - r.from) / len) * 100 + "%";
      // the thumb that sits on top is the one that can still move towards the middle
      u.lo.style.zIndex = r.from > span.min + len / 2 ? "3" : "2";
      u.play.setText(this.playTimer ? "Pause" : "Play");
      const undated = Array.from(this.graph.nodes.values()).filter((n) => n.born === null && this.shown.nodes.has(n.id)).length;
      u.note.setText(this.shown.nodes.size + " shown" + (undated ? ", " + undated + " without a start date always appear" : ""));
    }
    // move the whole window, keeping its width
    shift(by) {
      const span = yearSpan(this.graph);
      if (!span || !this.range) return;
      const w = this.range.to - this.range.from;
      const from = Math.max(span.min, Math.min(span.max - w, this.range.from + by));
      this.setRange(from, from + w);
    }
    togglePlay() {
      if (this.playTimer) { clearInterval(this.playTimer); this.playTimer = 0; this.renderYear(); return; }
      const span = yearSpan(this.graph);
      if (!span || !this.range) return;
      const step = Math.max(1, Math.ceil((span.max - span.min) / 120));
      const w = this.range.to - this.range.from;
      if (this.range.to >= span.max) this.setRange(span.min, span.min + w);
      this.playTimer = setInterval(() => {
        if (!this.containerEl || !this.containerEl.isConnected || !this.range || this.range.to >= span.max) { clearInterval(this.playTimer); this.playTimer = 0; this.renderYear(); return; }
        this.shift(step);
      }, 450);
      this.renderYear();
    }

    // ----- the dossier card -----
    showCard(id, ev) {
      const n = this.graph.nodes.get(id), c = this.cardEl;
      this.cardId = id;
      c.empty();
      c.createDiv({ cls: "azur-wg-cardname", text: n.name });
      const when = [flat(n.fm.start)[0], flat(n.fm.end)[0]].filter(Boolean).join(" to ");
      c.createDiv({ cls: "azur-wg-cardcat", text: [n.category || n.type, when, this.range ? ageText(n, this.range.to) + (ageText(n, this.range.to) && this.range.from !== this.range.to ? " in " + this.range.to : "") : ""].filter(Boolean).join(" · ") });
      const adjAll = this.graph.adj.get(id);
      if (adjAll.length) {
        const counts = new Map();
        for (const { edge } of adjAll) for (const k of edge.kinds) counts.set(k, (counts.get(k) || 0) + 1);
        c.createDiv({ cls: "azur-wg-cardcount", text: adjAll.length + (adjAll.length === 1 ? " tie: " : " ties: ") + KIND_PRIORITY.filter((k) => counts.has(k)).map((k) => kindLabel(k).toLowerCase() + " " + counts.get(k)).join(", ") });
      }
      const sum = c.createDiv({ cls: "azur-wg-cardsum" });
      const rel = c.createDiv({ cls: "azur-wg-cardrel" });
      const lines = adjAll.slice().sort((a, b) => KIND_PRIORITY.indexOf(a.edge.kind) - KIND_PRIORITY.indexOf(b.edge.kind)).slice(0, 6);
      for (const { to, edge } of lines) {
        const row = rel.createDiv({ cls: "azur-wg-cardrow azur-relations-k-" + edge.kind });
        row.createSpan({ cls: "azur-wg-line" });
        const words = [];
        for (const t of sortedTies(edge)) { const w = roleWord(t.key, t.from === id); if (!words.includes(w)) words.push(w); }
        const label = words.join(", ") || kindLabel(edge.kind);
        row.createSpan({ text: label.charAt(0).toUpperCase() + label.slice(1) + ": " + this.graph.nodes.get(to).name });
      }
      if (adjAll.length > lines.length) rel.createDiv({ cls: "azur-wg-cardmore", text: "and " + (adjAll.length - lines.length) + " more" });
      c.classList.add("is-open");
      this.placeCard(ev);
      const set = (t) => { if (this.cardId === id) { sum.setText(t); this.placeCard(ev); } };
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
      let x = ev.clientX - r.left + 16, y = ev.clientY - r.top + 16;
      if (x + c.offsetWidth > r.width) x = Math.max(4, ev.clientX - r.left - c.offsetWidth - 16);
      if (y + c.offsetHeight > r.height) y = Math.max(4, r.height - c.offsetHeight - 4);
      c.style.left = x + "px"; c.style.top = y + "px";
    }

    // ----- choosing: open a note, or take part in a path -----
    choose(id, ev) {
      if (this.pathMode) return this.pickForPath(id);
      const file = app.vault.getAbstractFileByPath(id);
      if (!(file instanceof obsidian.TFile)) return;
      const ws = app.workspace;
      const leaf = ws.getLeaf(obsidian.Keymap.isModEvent(ev));
      (leaf === this.leaf ? ws.getLeaf("tab") : leaf).openFile(file).catch((e) => console.error("Lorebook World graph: open failed", e));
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
      this.path = shortestPath(this.graph, this.pathFrom, id, new Set(azurRelations.helpers.radioKinds.map((k) => k.id).filter((k) => !this.hiddenKinds.has(k))));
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
      const r = this.svgEl.getBoundingClientRect(), px = cx - r.left, py = cy - r.top, v = this.view;
      const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.k * f)), s = k / v.k;
      v.x = px - (px - v.x) * s; v.y = py - (py - v.y) * s; v.k = k;
      this.applyTransform();
    }
    zoomStep(f) { const r = this.svgEl.getBoundingClientRect(); this.zoomAt(f, r.left + r.width / 2, r.top + r.height / 2); }
    fit() {
      const r = this.svgEl.getBoundingClientRect(), list = Array.from(this.shown ? this.shown.nodes : []).map((id) => this.graph.nodes.get(id));
      if (!list.length || !r.width) return;
      const b = bounds(list), w = b.maxX - b.minX, h = b.maxY - b.minY;
      const k = Math.max(MIN_ZOOM, Math.min(1.2, Math.min((r.width - 40) / w, (r.height - 40) / h)));
      this.view = { k, x: (r.width - w * k) / 2 - b.minX * k, y: (r.height - h * k) / 2 - b.minY * k };
      this.applyTransform();
      this.stageAt = this.stageOffset();
    }
    onDown(ev) {
      if (ev.button !== 0 || (ev.pointerType === "touch" && ev.isPrimary === false)) return;
      const target = ev.target.closest ? ev.target.closest(".azur-wg-node") : null;
      const rec = target ? Array.from(this.nodeEls.values()).find((r) => r.grp === target) : null;
      const start = { x: ev.clientX, y: ev.clientY }, v0 = { x: this.view.x, y: this.view.y };
      // The card is found again by its id on every step: the graph and its elements are rebuilt when a picture is
      // measured or a note changes, and a drag must follow the new ones or the card would let go of its threads.
      const id = rec ? rec.node.id : null, p0 = rec ? { x: rec.node.x, y: rec.node.y } : null;
      let moved = false, pending = null, raf = 0;
      const apply = () => {
        raf = 0;
        if (!pending) return;
        const { dx, dy } = pending;
        pending = null;
        if (id) {
          const node = this.graph.nodes.get(id), cur = this.nodeEls.get(id);
          if (!node) return;
          node.x = p0.x + dx / this.view.k; node.y = p0.y + dy / this.view.k;
          if (cur) cur.grp.setAttribute("transform", "translate(" + node.x + " " + node.y + ")");
          for (const { edge } of this.graph.adj.get(id)) { const er = this.edgeEls.get(edge.id); if (er) this.placeEdge(er); }
        } else {
          this.view.x = v0.x + dx; this.view.y = v0.y + dy;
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
        if (!moved && id) this.choose(id, e);
        else if (moved && id) {
          const node = this.graph.nodes.get(id);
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

function azurWorldGraphSetup(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  const open = async () => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) { leaf = ws.getLeaf("tab"); await leaf.setViewState({ type: VIEW_TYPE, active: true }); }
      ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook World graph: open failed", e); }
  };
  plugin.addCommand({ id: "open-world-graph", name: "Open the world graph", callback: open });
  // The same view in its diplomacy mode: a new tab starts in it, and an open one is switched to it.
  const openDiplomacy = async () => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) leaf = ws.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { mode: "diplomacy" } });
      if (leaf.view && typeof leaf.view.setMode === "function") leaf.view.setMode("diplomacy");
      ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook Diplomacy web: open failed", e); }
  };
  plugin.addCommand({ id: "open-diplomacy-web", name: "Open diplomacy web", callback: openDiplomacy });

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
azurWorldGraphSetup.helpers = { buildWorldGraph, forceLayout, seedPositions, shortestPath, filterGraph, pathBoard, catColourVar, targetOf, categoryCentres, KIND_PRIORITY, VIEW_TYPE, radiusOf, presence, tieActive, yearSpan, ageText, yearOf, roleWord, threadWords, tieSentence, sortedTies, diplomacyFilter, diplomacyWords, DIPLOMACY_KEYS };
return azurWorldGraphSetup;
})();


// ---------- Wanted entries: names that are linked but have no note yet ----------
// Reads every link in the entries (properties and text), finds the names that lead nowhere and offers to write
// them: the guided form started on a guessed type and category, or a quick stub. The property that holds a
// link says what the name probably is: a `members` link is a faction, a `species` link a species.
// Nothing is written until you press a button.
const azurWanted = (function () {
"use strict";

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);
const NON_NOTE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|pdf|mp3|mp4|m4a|wav|ogg|webm|mov|base|canvas|json|css|js)$/i;
const E = (category) => ({ type: "Encyclopedia", category });
const PLACE = { type: "Location", category: "Region" };
const EVENT = { type: "History", category: "Historical Event" };
const KEY_GUESS = {
  species: E("Species"), members: E("Faction"), parent_factions: E("Faction"), factions_involved: E("Faction"), governing_faction: E("Faction"),
  associated_locations: PLACE, part_of: PLACE, caused_by: EVENT, led_to: EVENT,
  language: E("Language"), related_words: E("Word"),
  participants: E("Character"), creators: E("Character"), owners: E("Character"), used_by: E("Character"), derived_from: E("Item"),
};
const PEOPLE_KEYS = new Set(["parents", "children", "spouses", "partners", "lovers", "family", "allies", "friends", "respect", "mentors", "subordinates", "rivals", "enemies", "deep_hatred", "afraid_of", "romantic", "complicated"]);
const SKIP_KEYS = new Set(["cover_image", "cover_focus", "created", "updated", "aliases", "alias", "tags", "cssclasses"]);

// What a name found under `key` in a note of this type and category probably is. null: no idea.
function guessFor(key, srcType, srcCategory) {
  if (!key) return null;
  const faction = /^faction$/i.test(srcCategory || "");
  if (key === "members") return faction ? E("Character") : E("Faction");
  if (KEY_GUESS[key]) return KEY_GUESS[key];
  if (PEOPLE_KEYS.has(key)) return faction ? E("Faction") : E("Character");
  if (key === "related_to") return { type: srcType || "Encyclopedia", category: srcCategory || "Concept" };
  return null;
}

// entries: [{ path, name, type, category, fm, links }] (links: the targets written in the text);
// resolve(target, sourcePath) is truthy when a note exists. Returns the names with no note, most wanted first.
function wantedFromEntries(entries, resolve) {
  const found = new Map();
  const add = (target, e, key) => {
    const raw = String(target).split("|")[0].split("#")[0].trim();
    const name = raw.split("/").pop().replace(/\.md$/i, "").trim();
    if (!name || NON_NOTE.test(name) || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return;
    if (resolve(raw, e.path)) return;
    const id = name.toLowerCase();
    let r = found.get(id);
    if (!r) { r = { name, notes: new Map(), keys: new Map(), votes: new Map() }; found.set(id, r); }
    r.notes.set(e.path, e.name);
    const label = key || "text";
    r.keys.set(label, (r.keys.get(label) || 0) + 1);
    const g = guessFor(key, e.type, e.category);
    if (g) { const k = g.type + "\u0000" + g.category; r.votes.set(k, (r.votes.get(k) || 0) + 1); }
  };
  for (const e of entries) {
    for (const key of Object.keys(e.fm || {})) {
      if (SKIP_KEYS.has(key)) continue;
      for (const item of flat(e.fm[key])) {
        const re = /\[\[([^\]]+)\]\]/g;
        let m;
        while ((m = re.exec(item))) add(m[1], e, key);
      }
    }
    for (const l of e.links || []) add(l, e, null);
  }
  return Array.from(found.values()).map((r) => {
    let best = null, bn = 0;
    for (const [k, n] of r.votes) if (n > bn || (n === bn && k < best)) { best = k; bn = n; }
    const [type, category] = best ? best.split("\u0000") : ["Encyclopedia", "Concept"];
    return {
      name: r.name,
      count: r.notes.size,
      notes: Array.from(r.notes, ([path, name]) => ({ path, name })).sort((a, b) => a.name.localeCompare(b.name)),
      keys: Array.from(r.keys.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0]),
      guess: { type, category },
      guessed: !!best,
    };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// The index in `choices` ([{ type, category }]) that best matches a guess.
function fitChoice(choices, guess) {
  let i = choices.findIndex((c) => c.type === guess.type && c.category === guess.category);
  if (i < 0) i = choices.findIndex((c) => c.type === guess.type);
  if (i < 0) i = choices.findIndex((c) => c.category === guess.category);
  return Math.max(0, i);
}

function azurWantedSetup(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice } = obsidian;
  const app = plugin.app;

  function collect() {
    const active = app.workspace.getActiveFile && app.workspace.getActiveFile();
    const inScope = azurScope(plugin.settings, active ? active.path : "");
    const entries = [];
    for (const file of app.vault.getMarkdownFiles()) {
      if (!inScope(file.path)) continue;
      const cache = app.metadataCache.getFileCache(file), fm = cache && cache.frontmatter;
      if (!azurIsEntryFm(fm)) continue;
      entries.push({ path: file.path, name: file.basename, type: String(fm.type || ""), category: flat(fm.category)[0] || "", fm, links: ((cache && cache.links) || []).map((l) => l.link) });
    }
    return wantedFromEntries(entries, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source));
  }
  const labelOf = (c) => (c.type === "Encyclopedia" ? c.category : c.category + " (" + c.type + ")");

  class WantedModal extends Modal {
    onOpen() {
      this.setTitle("Names without a note");
      this.modalEl.addClass("azur-audit-modal");
      this.contentEl.addClass("azur-audit", "azur-wanted");
      this.choices = plugin.azurEntryForm ? plugin.azurEntryForm.choices() : [];
      this.render();
    }
    onClose() { this.contentEl.empty(); }

    render() {
      const el = this.contentEl;
      el.empty();
      const list = collect();
      this.rows = [];
      const summary = el.createDiv({ cls: "azur-audit-summary" });
      summary.createSpan({ cls: "azur-audit-count", text: list.length ? list.length + (list.length === 1 ? " name is" : " names are") + " linked but " + (list.length === 1 ? "has" : "have") + " no note yet" : "Every linked name has a note" });
      if (!list.length) return;
      if (!this.choices.length) { el.createDiv({ cls: "azur-audit-empty", text: "The entry form is not available, so nothing can be written from here." }); return; }

      const bar = el.createDiv({ cls: "azur-wanted-bar" });
      const all = bar.createEl("button", { cls: "azur-audit-button", text: "Write them all as stubs", attr: { type: "button" } });
      bar.createSpan({ cls: "azur-audit-message", text: "A stub has the type, the category and empty properties, and is not marked finished. Pick a type for each name first if you like." });
      let armed = 0;
      all.addEventListener("click", async () => {
        if (!armed) {
          armed = setTimeout(() => { armed = 0; all.setText("Write them all as stubs"); }, 4000);
          all.setText("Write " + this.rows.filter((r) => !r.done).length + " stubs? Click again");
          return;
        }
        clearTimeout(armed); armed = 0;
        all.disabled = true;
        for (const row of this.rows) if (!row.done) await this.stub(row);
        all.setText("Written");
      });

      const ul = el.createEl("ul", { cls: "azur-audit-list" });
      for (const item of list) this.row(ul, item);
    }

    row(ul, item) {
      const li = ul.createEl("li", { cls: "azur-audit-row azur-wanted-row" });
      const head = li.createDiv({ cls: "azur-audit-row-head" });
      head.createSpan({ cls: "azur-audit-name", text: item.name });
      head.createSpan({ cls: "azur-audit-count", text: item.count + (item.count === 1 ? " note" : " notes") });
      const sel = head.createEl("select", { cls: "dropdown azur-wanted-kind", attr: { "aria-label": "What " + item.name + " is" } });
      this.choices.forEach((c, i) => sel.createEl("option", { value: String(i), text: labelOf(c) }));
      sel.value = String(fitChoice(this.choices, item.guess));
      const write = head.createEl("button", { cls: "azur-audit-button", text: "Write…", attr: { type: "button", title: "Open the entry form with the name and type filled in" } });
      const quick = head.createEl("button", { cls: "azur-audit-button", text: "Quick stub", attr: { type: "button", title: "Write the note now and keep this list open" } });
      const refs = li.createDiv({ cls: "azur-audit-refs" });
      refs.createSpan({ cls: "azur-audit-message", text: "Linked from " + item.notes.slice(0, 4).map((n) => n.name).join(", ") + (item.notes.length > 4 ? " and " + (item.notes.length - 4) + " more" : "") + " (" + item.keys.map((k) => (k === "text" ? "in the text" : k.replace(/_/g, " "))).join(", ") + ")" });
      const row = { item, li, sel, done: false };
      this.rows.push(row);
      write.addEventListener("click", () => {
        const c = this.choices[Number(sel.value)];
        this.close();
        plugin.azurEntryForm.open({ name: item.name, type: c.type, category: c.category });
      });
      quick.addEventListener("click", () => this.stub(row));
    }

    async stub(row) {
      const c = this.choices[Number(row.sel.value)];
      try {
        const file = await plugin.azurEntryForm.stub({ name: row.item.name, type: c.type, category: c.category });
        row.done = true;
        row.li.empty();
        row.li.addClass("is-done");
        const head = row.li.createDiv({ cls: "azur-audit-row-head" });
        head.createSpan({ cls: "azur-audit-name", text: row.item.name });
        head.createSpan({ cls: "azur-audit-count", text: "written as " + labelOf(c) });
        const open = head.createEl("button", { cls: "azur-audit-button", text: "Open", attr: { type: "button" } });
        open.addEventListener("click", () => { app.workspace.openLinkText(file.path, "", false); this.close(); });
      } catch (e) {
        console.error("Lorebook: could not write " + row.item.name, e);
        new Notice("Could not write " + row.item.name + ": " + (e && e.message ? e.message : e));
      }
    }
  }

  plugin.addCommand({ id: "wanted-entries", name: "Write the missing names", callback: () => new WantedModal(app).open() });
}
azurWantedSetup.helpers = { wantedFromEntries, guessFor, fitChoice };
return azurWantedSetup;
})();


// ---------- Dictionary: the words of invented languages ----------
// An entry of the category Language describes a language (its family, script and alphabet); an entry of the
// category Word is one word of it (meaning, pronunciation, forms). The note's name is the word, so a Word entry
// named "kelva" means the word kelva wherever it is written. Reading view shows the definition of such a word on
// hover, a Dictionary tab lists the words in the order of the language's alphabet, and a selection in the editor
// can be looked up or added. Display only: it reads the entries and writes a note only through the New entry form.
// Notes in an excluded folder are a world of their own, as everywhere else.
const azurDictionary = (function () {
"use strict";

const VIEW_TYPE = "azur-dictionary";
const UNKNOWN = "Unknown language";
const MIN_LENGTH = 3;        // a shorter word is never marked in the text
const HOVER_DELAY = 350;
const SKIP_IN_TEXT = "code, pre, a, h1, h2, h3, h4, h5, h6, .frontmatter, .metadata-container, .properties, .azur-word, " +
  ".callout[data-callout='azur-auto'], .tag, .math, button, input, textarea, select, script, style, svg, .azur-hc, .internal-link, .external-link";

// ---------- pure helpers ----------

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined || v === "" ? [] : [String(v)]);
const first = (v) => (flat(v)[0] || "").trim();
const norm = (s) => String(s === null || s === undefined ? "" : s).trim().replace(/\s+/g, " ").toLowerCase();
const noExt = (s) => String(s).replace(/\.md$/i, "");
const isNo = (v) => /^(?:no|false|off)$/i.test(String(v === null || v === undefined ? "" : v).trim());

// "[[Folder/Note#Head|Alias]]" -> "Folder/Note"; a plain name stays as it is
function linkTarget(raw) {
  const m = /\[\[([^\]]*)\]\]/.exec(String(raw));
  return noExt((m ? m[1] : String(raw)).split("|")[0].split("#")[0].trim());
}
// link markup out of a line of text: "[[Folder/Note|the Note]]" -> "the Note"
function plain(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]*)\]\]/g, (m, a) => a.split("#")[0].split("/").pop())
    .replace(/\s+/g, " ").trim();
}
const plainAll = (v, glue) => flat(v).map(plain).filter(Boolean).join(glue || "; ");

// "a b c č d" -> ["a", "b", "c", "č", "d"]; lower case, each letter once, in the order written. A digraph is a
// letter of its own: "a b c ch d".
function parseAlphabet(value) {
  const raw = Array.isArray(value) ? value.join(" ") : String(value === null || value === undefined ? "" : value);
  const seen = new Set(), out = [];
  for (const token of raw.split(/[\s,;]+/)) {
    const t = token.toLowerCase();
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

// The sort key of a name: the letters of the alphabet it starts with, the longest letter first, so that "ch" counts
// as one letter when the alphabet has it. A character outside the alphabet sorts after every letter.
function makeCollator(letters) {
  const rank = new Map(letters.map((l, i) => [l, i]));
  const bySize = letters.slice().sort((a, b) => b.length - a.length);
  return (name) => {
    const s = String(name).toLowerCase(), key = [];
    let i = 0;
    while (i < s.length) {
      const hit = bySize.find((l) => s.startsWith(l, i));
      if (hit) { key.push({ r: rank.get(hit), c: hit }); i += hit.length; continue; }
      const ch = String.fromCodePoint(s.codePointAt(i));
      key.push({ r: letters.length, c: ch });
      i += ch.length;
    }
    return key;
  };
}
function compareKeys(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i].r !== b[i].r) return a[i].r - b[i].r;
    if (a[i].c !== b[i].c) return a[i].c.localeCompare(b[i].c);
  }
  return a.length - b.length;
}
const tieBreak = (a, b) => String(a.name).localeCompare(String(b.name)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// The words in the order of an alphabet ("a b c č d"; a string or a list), case blind. Without an alphabet the
// order is the locale's. Returns a new list.
function sortWords(words, alphabet) {
  const letters = parseAlphabet(alphabet);
  if (!letters.length) {
    return words.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: "base" }) || tieBreak(a, b));
  }
  const collate = makeCollator(letters);
  return words.map((w) => ({ w, k: collate(w.name) })).sort((x, y) => compareKeys(x.k, y.k) || tieBreak(x.w, y.w)).map((x) => x.w);
}

// The letter a word is filed under in a list: a letter of the alphabet (or a digraph) it starts with, else its first character.
function initialOf(name, alphabet) {
  const s = String(name === null || name === undefined ? "" : name);
  if (!s) return "";
  const low = s.toLowerCase();
  const hit = parseAlphabet(alphabet).sort((a, b) => b.length - a.length).find((l) => low.startsWith(l));
  if (hit) return hit.charAt(0).toUpperCase() + hit.slice(1);
  return String.fromCodePoint(s.codePointAt(0)).toUpperCase();
}

// entries: [{ path, name, category, fm }] (the Language and Word entries of one world); resolve(target, sourcePath)
// may return the path a link points at. Returns { languages: Map(name -> language), words, index, byPath, paths }.
// A word whose language is not written as a note gets a language of that name; a word with no language goes into
// "Unknown language". index maps the lower case name and every form of a word to the words that carry it.
function buildDictionary(entries, resolve) {
  const list = (entries || []).filter((e) => e && e.path).slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const languages = new Map(), byPath = new Map(), byName = new Map(), paths = new Set(), words = [], index = new Map();
  const nameKey = (name) => { let key = name, n = 2; while (languages.has(key)) key = name + " (" + n++ + ")"; return key; };
  const addLanguage = (lang) => {
    lang.key = nameKey(lang.name);
    languages.set(lang.key, lang);
    if (!byName.has(norm(lang.name))) byName.set(norm(lang.name), lang);
    return lang;
  };
  for (const e of list) {
    if (norm(e.category) !== "language") continue;
    const fm = e.fm || {};
    paths.add(e.path);
    const lang = addLanguage({
      name: e.name, path: e.path, family: plainAll(fm.family), script: plainAll(fm.script),
      alphabet: parseAlphabet(fm.alphabet), speakers: flat(fm.speakers).map(plain).filter(Boolean),
      hover: !isNo(first(fm.hover_definitions)), words: [], unknown: false, missing: false,
    });
    byPath.set(e.path, lang);
  }
  let unknown = null;
  for (const e of list) {
    if (norm(e.category) !== "word") continue;
    const fm = e.fm || {};
    paths.add(e.path);
    const target = linkTarget(first(fm.language));
    let lang = null;
    if (target) {
      const via = resolve ? resolve(target, e.path) : undefined;
      if (via && byPath.has(via)) lang = byPath.get(via);
      if (!lang && target.includes("/")) lang = byPath.get(target + ".md") || null;
      const shortName = target.split("/").pop();
      if (!lang) lang = byName.get(norm(shortName)) || null;
      if (!lang) lang = addLanguage({ name: shortName, path: "", family: "", script: "", alphabet: [], speakers: [], hover: true, words: [], unknown: false, missing: true });
    } else {
      if (!unknown) unknown = addLanguage({ name: UNKNOWN, path: "", family: "", script: "", alphabet: [], speakers: [], hover: true, words: [], unknown: true, missing: false });
      lang = unknown;
    }
    const forms = Array.from(new Set(flat(fm.forms).map(plain).filter(Boolean)));
    const word = {
      path: e.path, name: e.name, language: lang.name, languageKey: lang.key, languagePath: lang.path, hover: lang.hover,
      meaning: plainAll(fm.meaning), pronunciation: plainAll(fm.pronunciation), partOfSpeech: first(fm.part_of_speech),
      forms, etymology: plainAll(fm.etymology), related: flat(fm.related_words).map(linkTarget).filter(Boolean),
    };
    words.push(word);
    lang.words.push(word);
    for (const key of new Set([word.name, ...forms].map(norm))) {
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(word);
    }
  }
  const wordsByPath = new Map(words.map((w) => [w.path, w]));
  return { languages, words, index, byPath: wordsByPath, languageByPath: byPath, paths };
}

// Words that match a search: its name, forms or meaning contain the text, case blind.
function filterWords(words, query) {
  const q = norm(query);
  if (!q) return words.slice();
  return words.filter((w) => [w.name, ...(w.forms || []), w.meaning].some((s) => norm(s).includes(q)));
}

// What a view lists: one group per language (all of them, or the one named), each with its words in the order
// of its alphabet. Languages in name order, the unknown one last; a language with nothing to show is left out.
function groups(dict, languageName, query) {
  const out = [];
  for (const lang of dict.languages.values()) {
    if (languageName && lang.key !== languageName && lang.name !== languageName) continue;
    const list = filterWords(lang.words, query);
    if (list.length) out.push({ language: lang, words: sortWords(list, lang.alphabet) });
  }
  out.sort((a, b) => (a.language.unknown ? 1 : 0) - (b.language.unknown ? 1 : 0) || String(a.language.name).localeCompare(String(b.language.name)));
  return out;
}

// One matcher per dictionary: whole words only, case blind, the longest name first, for the words of the
// languages that show their definitions. The edges are letters, digits and marks, not \b, so "č" or "ž" count.
const matchers = new WeakMap();
function matcherFor(dict) {
  if (matchers.has(dict)) return matchers.get(dict);
  const keys = [];
  for (const [key, list] of dict.index) {
    if (Array.from(key).length < MIN_LENGTH) continue;
    if (list.some((w) => w.hover)) keys.push(key);
  }
  let re = null;
  if (keys.length) {
    keys.sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
    const parts = keys.map((k) => k.replace(/[\\^$.*+?()[\]{}|\/]/g, "\\$&").replace(/ /g, "\\s+"));
    re = new RegExp("(?<![\\p{L}\\p{N}\\p{M}])(?:" + parts.join("|") + ")(?![\\p{L}\\p{N}\\p{M}])", "giu");
  }
  matchers.set(dict, re);
  return re;
}

// The words of the dictionary found in a text: [{ start, end, word }], in order, never overlapping. At each place
// the longest name wins ("kel va" before "kel"); a word of fewer than 3 characters or of a language whose
// hover_definitions is "No" is never found.
function findWords(dict, text) {
  const out = [];
  const s = String(text === null || text === undefined ? "" : text);
  const re = dict && s ? matcherFor(dict) : null;
  if (!re) return out;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(s))) {
    if (!m[0]) { re.lastIndex++; continue; }
    const word = (dict.index.get(norm(m[0])) || []).find((w) => w.hover);
    if (word) out.push({ start: m.index, end: m.index + m[0].length, word });
  }
  return out;
}

// The text cut into pieces at the found words: [{ text }, { text, word }, ...]
function pieces(text, found) {
  const out = [];
  let at = 0;
  for (const f of found) {
    if (f.start > at) out.push({ text: text.slice(at, f.start) });
    out.push({ text: text.slice(f.start, f.end), word: f.word });
    at = f.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

// Every word that goes by this text (its name or one of its forms)
const lookup = (dict, text) => (dict && dict.index.get(norm(text))) || [];

// A selection that can be looked up: one token or a short phrase on one line, without the punctuation round it.
// "" when it is not one.
function cleanSelection(text) {
  const s = String(text === null || text === undefined ? "" : text).trim();
  if (!s || /[\r\n]/.test(s)) return "";
  const t = s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/\s+/g, " ");
  if (!t || t.length > 40 || t.split(" ").length > 4) return "";
  return t;
}

// "/ˈkɛl.va/" for a pronunciation written without its slashes; one already in slashes or brackets stays
const slashed = (p) => (!p ? "" : /^[\/\[].*[\/\]]$/.test(p) ? p : "/" + p + "/");

// ---------- the view ----------

function defineView(plugin, api) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const makeDebounce = (fn, ms) => {
    let t = null;
    const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
    f.cancel = () => { clearTimeout(t); t = null; };
    return f;
  };

  class DictionaryView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      Object.assign(this, { focusPath: null, language: "", query: "", dict: null, closed: false });
      this.renderSoon = makeDebounce(() => this.render(), 500);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Dictionary"; }
    getIcon() { return "book-a"; }
    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-dict");
      const bar = root.createDiv({ cls: "azur-dict-toolbar" });
      bar.createDiv({ cls: "azur-dict-title", text: "Dictionary" });
      this.selectEl = bar.createEl("select", { cls: "azur-dict-select", attr: { "aria-label": "Language" } });
      this.selectEl.addEventListener("change", () => { this.language = this.selectEl.value; this.draw(); });
      this.searchEl = bar.createEl("input", { cls: "azur-dict-search", attr: { type: "search", placeholder: "Search words, forms and meanings", "aria-label": "Search the dictionary" } });
      this.searchEl.addEventListener("input", () => { this.query = this.searchEl.value; this.draw(); });
      const add = bar.createEl("button", { cls: "azur-dict-btn", text: "Add word", attr: { type: "button" } });
      add.addEventListener("click", () => {
        const lang = this.dict && this.language ? this.dict.languages.get(this.language) : null;
        const none = this.dict && !api.groups(this.dict, this.language, this.query).length;
        api.addWord(lang || null, none ? this.query.trim() : "");
      });
      this.bodyEl = root.createDiv({ cls: "azur-dict-body" });
      this.follow();
      this.registerEvent(app.workspace.on("file-open", () => this.follow()));
      this.registerEvent(app.workspace.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.follow(); }));
      this.unsubscribe = api.onChange(() => this.renderSoon());
      this.render();
    }
    async onClose() {
      this.closed = true;
      this.renderSoon.cancel();
      if (this.unsubscribe) this.unsubscribe();
    }
    // The world is the one of the note that is open; with no note open yet, the main world.
    follow() {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView), f = mv && mv.file;
        if (!f || f.path === this.focusPath) return;
        const before = api.homeOf(this.focusPath);
        this.focusPath = f.path;
        if (this.dict && api.homeOf(f.path) !== before) this.renderSoon();
      } catch (e) { console.error("Lorebook Dictionary: follow failed", e); }
    }
    openEntry(path, ev) {
      const f = app.vault.getAbstractFileByPath(path), lf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (!(f instanceof obsidian.TFile)) return;
      (lf === this.leaf ? app.workspace.getLeaf("tab") : lf).openFile(f).catch((e) => console.error("Lorebook Dictionary: open failed", e));
    }
    render() {
      try {
        if (this.closed || !this.bodyEl) return;
        this.dict = api.get(this.focusPath);
        const names = Array.from(this.dict.languages.values())
          .sort((a, b) => (a.unknown ? 1 : 0) - (b.unknown ? 1 : 0) || String(a.name).localeCompare(String(b.name)));
        if (this.language && !this.dict.languages.has(this.language)) this.language = "";
        this.selectEl.empty();
        this.selectEl.createEl("option", { value: "", text: "All languages" });
        for (const lang of names) this.selectEl.createEl("option", { value: lang.key, text: lang.name });
        this.selectEl.value = this.language;
        this.draw();
      } catch (e) {
        console.error("Lorebook Dictionary: render failed", e);
        if (!this.closed && this.bodyEl) { this.bodyEl.empty(); this.bodyEl.createDiv({ cls: "azur-dict-note", text: "The dictionary could not be read. See the developer console." }); }
      }
    }
    draw() {
      const body = this.bodyEl, dict = this.dict;
      body.empty();
      if (!dict) return;
      if (!dict.words.length) {
        body.createDiv({ cls: "azur-dict-note", text: "No words yet. Make a Language entry with New entry, then press Add word." });
        return;
      }
      const found = api.groups(dict, this.language, this.query);
      if (!found.length) {
        body.createDiv({ cls: "azur-dict-note", text: this.query.trim() ? "No word matches." : "No words in this language yet." });
        return;
      }
      for (const g of found) {
        const lang = g.language, sec = body.createDiv({ cls: "azur-dict-lang" });
        const head = sec.createDiv({ cls: "azur-dict-lang-head" });
        const title = head.createSpan({ cls: "azur-dict-lang-name", text: lang.name });
        if (lang.path) {
          title.addClass("is-link");
          title.setAttribute("role", "link");
          title.setAttribute("tabindex", "0");
          title.addEventListener("click", (ev) => this.openEntry(lang.path, ev));
          title.addEventListener("keydown", (ev) => { if (ev.key === "Enter") this.openEntry(lang.path, ev); });
        }
        const about = [lang.family, lang.script].filter(Boolean).join(" · ");
        if (about) head.createSpan({ cls: "azur-dict-lang-about", text: about });
        head.createSpan({ cls: "azur-dict-count", text: g.words.length + (g.words.length === 1 ? " word" : " words") });
        let letter = null;
        for (const w of g.words) {
          const l = initialOf(w.name, lang.alphabet);
          if (l !== letter) { letter = l; sec.createDiv({ cls: "azur-dict-letter", text: l }); }
          const row = sec.createDiv({ cls: "azur-dict-row", attr: { role: "link", tabindex: "0" } });
          row.createSpan({ cls: "azur-dict-word", text: w.name });
          if (w.pronunciation) row.createSpan({ cls: "azur-dict-pron", text: slashed(w.pronunciation) });
          if (w.partOfSpeech) row.createSpan({ cls: "azur-dict-pos", text: w.partOfSpeech });
          if (w.meaning) row.createSpan({ cls: "azur-dict-meaning", text: w.meaning });
          row.addEventListener("click", (ev) => this.openEntry(w.path, ev));
          row.addEventListener("keydown", (ev) => { if (ev.key === "Enter") this.openEntry(w.path, ev); });
        }
      }
    }
  }
  return { DictionaryView };
}

// ---------- plugin hook ----------

function azurDictionarySetup(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  // the excluded folder a note lives in is a world of its own; "" is the main world
  const homeOf = (path) => {
    const ex = (plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [])
      .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
    return path ? ex.find((p) => String(path).startsWith(p)) || "" : "";
  };

  // One dictionary per world, built when it is first wanted and dropped (after a short pause) when a Language or
  // Word entry changes. With no Word entry in the vault nothing is marked, and a change to any other note is only
  // looked at, not rebuilt.
  const cache = new Map(), listeners = new Set();
  function build(path) {
    const inScope = azurScope(plugin.settings, path), entries = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (!fm) continue;
      const category = norm(first(fm.category));
      if (category !== "word" && category !== "language") continue;
      if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) continue;
      entries.push({ path: f.path, name: f.basename, category, fm });
    }
    return buildDictionary(entries, (target, source) => { const d = app.metadataCache.getFirstLinkpathDest(target, source); return d ? d.path : undefined; });
  }
  function get(path) {
    const home = homeOf(path);
    let dict = cache.get(home);
    if (!dict) { dict = build(path); cache.set(home, dict); }
    return dict;
  }
  let timer = 0;
  const invalidate = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; cache.clear(); for (const fn of Array.from(listeners)) { try { fn(); } catch (e) { console.error("Lorebook Dictionary: update failed", e); } } }, 400);
  };
  const known = (path) => { for (const d of cache.values()) if (d.paths.has(path)) return true; return false; };
  const touched = (file) => {
    if (!file || file.extension !== "md") return;
    const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter;
    const category = fm ? norm(first(fm.category)) : "";
    if (category === "word" || category === "language" || known(file.path)) invalidate();
  };
  let settled = false;
  plugin.registerEvent(app.metadataCache.on("changed", touched));
  plugin.registerEvent(app.metadataCache.on("deleted", (file) => { if (file && known(file.path)) invalidate(); }));
  plugin.registerEvent(app.vault.on("rename", (file, old) => { if (known(old) || known(file.path)) invalidate(); }));
  // the first time the vault is indexed the notes may not have been read when the dictionary was first built
  plugin.registerEvent(app.metadataCache.on("resolved", () => { if (!settled) { settled = true; if (cache.size) invalidate(); } }));
  plugin.register(() => { clearTimeout(timer); cache.clear(); listeners.clear(); });

  // [[Name]] for a language, with its folder when another note has the same name
  const languageLink = (lang) => {
    if (!lang || lang.unknown) return null;
    if (!lang.path) return "[[" + lang.name + "]]";
    const base = lang.path.split("/").pop().replace(/\.md$/i, "");
    const twin = app.vault.getMarkdownFiles().some((f) => f.path !== lang.path && f.basename === base);
    return "[[" + (twin ? noExt(lang.path) : base) + "]]";
  };
  // the New entry form on a Word, with the language filled in when there is one
  function addWord(lang, name) {
    const form = plugin.azurEntryForm;
    if (!form) { new obsidian.Notice("The New entry form is not available."); return; }
    const seed = { name: name || "", type: "Encyclopedia", category: "Word" };
    const link = languageLink(lang);
    if (link) seed.values = { language: [link] };
    form.open(seed);
  }
  const api = { get, homeOf, groups, addWord, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };

  const openPath = (path, ev) => {
    const f = app.vault.getAbstractFileByPath(path);
    if (!(f instanceof obsidian.TFile)) return;
    app.workspace.getLeaf(ev ? obsidian.Keymap.isModEvent(ev) : false).openFile(f).catch((e) => console.error("Lorebook Dictionary: open failed", e));
  };

  // ---- the Dictionary tab ----
  try {
    const { DictionaryView } = defineView(plugin, api);
    plugin.registerView(VIEW_TYPE, (leaf) => new DictionaryView(leaf));
    const open = async () => {
      try {
        const ws = app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        if (!leaf) await (leaf = ws.getLeaf("tab")).setViewState({ type: VIEW_TYPE, active: true });
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Dictionary: open failed", e); }
    };
    plugin.addCommand({ id: "open-dictionary", name: "Open dictionary", callback: () => open() });
  } catch (e) { console.error("Lorebook Dictionary: view failed to start", e); }

  // ---- look a word up ----
  class WordSuggest extends obsidian.FuzzySuggestModal {
    constructor(words) {
      super(app);
      this.words = words;
      this.setPlaceholder("Look up a word");
    }
    getItems() { return this.words; }
    getItemText(w) { return [w.name, ...w.forms, w.meaning, w.language].filter(Boolean).join(" "); }
    renderSuggestion(match, el) {
      const w = match.item;
      el.createDiv({ text: w.name });
      el.createDiv({ cls: "azur-dict-sub", text: [w.language, w.meaning].filter(Boolean).join(" · ") });
    }
    onChooseItem(w) { openPath(w.path); }
  }
  const currentPath = () => { const f = app.workspace.getActiveFile(); return f ? f.path : ""; };
  plugin.addCommand({
    id: "look-up-word",
    name: "Look up word",
    callback: () => {
      const dict = get(currentPath());
      if (!dict.words.length) { new obsidian.Notice("No words yet. Make a Language entry, then add words."); return; }
      new WordSuggest(dict.words).open();
    },
  });
  // a word found opens its note; none found offers the New entry form on a Word of that name
  function lookUp(text, sourcePath) {
    const dict = get(sourcePath), hits = lookup(dict, text);
    if (hits.length === 1) { openPath(hits[0].path); return; }
    if (hits.length > 1) { new WordSuggest(hits).open(); return; }
    const real = Array.from(dict.languages.values()).filter((l) => l.path);
    addWord(real.length === 1 ? real[0] : null, text);
  }
  plugin.registerEvent(app.workspace.on("editor-menu", (menu, editor, info) => {
    try {
      const text = cleanSelection(editor && editor.getSelection ? editor.getSelection() : "");
      if (!text) return;
      const shown = text.length > 28 ? text.slice(0, 27) + "…" : text;
      const source = info && info.file ? info.file.path : currentPath();
      menu.addItem((item) => item.setTitle("Look up or add word “" + shown + "”").setIcon("book-a").onClick(() => lookUp(text, source)));
    } catch (e) { console.error("Lorebook Dictionary: menu failed", e); }
  }));

  // ---- definitions on hover, in Reading view ----
  plugin.registerMarkdownPostProcessor((el, ctx) => {
    try {
      const source = (ctx && ctx.sourcePath) || "";
      const dict = get(source);
      if (!dict.words.length || typeof document === "undefined") return;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeValue.length < MIN_LENGTH || !/\S/.test(n.nodeValue)) continue;
        const parent = n.parentElement;
        if (!parent || parent.closest(SKIP_IN_TEXT)) continue;
        nodes.push(n);
      }
      for (const node of nodes) {
        const text = node.nodeValue;
        const found = findWords(dict, text).filter((f) => f.word.path !== source);
        if (!found.length) continue;
        const frag = document.createDocumentFragment();
        for (const p of pieces(text, found)) {
          if (!p.word) { frag.appendChild(document.createTextNode(p.text)); continue; }
          const span = document.createElement("span");
          span.className = "azur-word";
          span.dataset.azurWord = p.word.path;
          span.textContent = p.text;
          frag.appendChild(span);
        }
        node.parentNode.replaceChild(frag, node);
      }
    } catch (e) { console.error("Lorebook Dictionary: marking words failed", e); }
  });

  let hoverTimer = 0, card = null, anchor = null;
  function hide() {
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    anchor = null;
    if (card) { card.remove(); card = null; }
  }
  function place() {
    if (!card || !anchor || !anchor.isConnected) return;
    const r = anchor.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const x = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
    let y = r.bottom + 6;
    if (y + h > vh - 8) y = Math.max(8, r.top - h - 6);
    card.style.left = x + "px";
    card.style.top = y + "px";
  }
  function show(span) {
    hide();
    const dict = get(span.dataset.azurWord);
    const main = dict.byPath.get(span.dataset.azurWord);
    if (!main) return;
    // a spelling that two languages share shows both
    const same = lookup(dict, span.textContent).filter((w) => w.hover);
    const list = same.includes(main) ? same : [main];
    anchor = span;
    card = document.createElement("div");
    card.className = "azur-hc azur-hc-word";
    for (const w of list.slice(0, 4)) {
      const block = card.appendChild(document.createElement("div"));
      block.className = "azur-hc-wordblock";
      const name = block.appendChild(document.createElement("div"));
      name.className = "azur-hc-name";
      name.textContent = w.name;
      if (w.pronunciation) {
        const pron = name.appendChild(document.createElement("span"));
        pron.className = "azur-hc-pron";
        pron.textContent = " " + slashed(w.pronunciation);
      }
      const cat = block.appendChild(document.createElement("div"));
      cat.className = "azur-hc-cat";
      cat.textContent = [w.partOfSpeech, w.language].filter(Boolean).join(" · ");
      if (w.meaning) {
        const sum = block.appendChild(document.createElement("div"));
        sum.className = "azur-hc-sum";
        sum.textContent = w.meaning;
      }
    }
    document.body.appendChild(card);
    place();
  }
  const wordOf = (e) => (e && e.target && e.target.closest ? e.target.closest(".azur-word") : null);
  plugin.registerDomEvent(document, "mouseover", (e) => {
    const t = wordOf(e);
    if (!t || t === anchor) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => { if (t.isConnected) show(t); }, HOVER_DELAY);
  });
  plugin.registerDomEvent(document, "mouseout", (e) => {
    const t = wordOf(e);
    if (!t || (e.relatedTarget && t.contains(e.relatedTarget))) return;
    hide();
  });
  plugin.registerDomEvent(document, "click", (e) => {
    const t = wordOf(e);
    if (!t) return;
    // selecting words with the mouse ends in a click: leave that alone
    const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
    if (selection && String(selection).length) return;
    e.preventDefault();
    e.stopPropagation();
    // on a phone the first tap shows the definition and the second opens the note
    if (document.body.classList.contains("is-mobile") && anchor !== t) { show(t); return; }
    hide();
    openPath(t.dataset.azurWord, e);
  }, true);
  plugin.registerEvent(app.workspace.on("active-leaf-change", hide));
  plugin.registerDomEvent(document, "keydown", () => hide());
  plugin.registerDomEvent(document, "pointerdown", (e) => { if (!wordOf(e)) hide(); }, true);
  plugin.registerDomEvent(document, "scroll", () => hide(), true);
  plugin.register(hide);
}
azurDictionarySetup.helpers = {
  buildDictionary, sortWords, findWords, filterWords, groups, initialOf, parseAlphabet, pieces, lookup, cleanSelection, slashed,
  UNKNOWN, MIN_LENGTH,
};
return azurDictionarySetup;
})();

// ---------- Entry hover card ----------
// Hover a link to an entry for a small dossier in the plugin's style: the portrait cropped on the face, the
// category, status and dates, the first sentence of the summary, and the strongest ties. It replaces
// Obsidian's whole-page preview for entries; hold Ctrl (Cmd) while hovering for the full preview. Display
// only: it reads the entries and never writes.
const azurHoverCard = (function () {
"use strict";

const DELAY = 300;
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);

function azurHoverCardSetup(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const NS = "http://www.w3.org/2000/svg";
  const summaries = new Map();
  let timer = 0, card = null, anchor = null, leaveFn = null;

  function hide() {
    clearTimeout(timer);
    if (anchor && leaveFn) anchor.removeEventListener("mouseleave", leaveFn);
    anchor = null; leaveFn = null;
    if (card) { card.remove(); card = null; }
    document.body.classList.remove("azur-hc-open");
  }

  // the face-cropped portrait, or an initial on plain paper
  function drawPortrait(holder, fm, path, name, size) {
    holder.replaceChildren();
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("width", size); s.setAttribute("height", size); s.setAttribute("viewBox", "0 0 " + size + " " + size);
    holder.appendChild(s);
    const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text !== undefined) e.textContent = text; s.appendChild(e); return e; };
    const cover = flat(fm.cover_image)[0], dest = cover ? app.metadataCache.getFirstLinkpathDest(azurWorldGraph.helpers.targetOf(cover), path) : null;
    if (dest) {
      const src = app.vault.getResourcePath(dest), af = plugin.azurFocus;
      let placed = false;
      try {
        const sz = af && af.size ? af.size(fm, path) : null;
        if (sz && sz.w > 0 && sz.h > 0) { const c = af.crop(sz.w, sz.h, size, size, af.get(fm, path)); mk("image", { href: src, x: c.x, y: c.y, width: c.w, height: c.h, preserveAspectRatio: "none" }); placed = true; }
      } catch (e) { /* fall back below */ }
      if (!placed) mk("image", { href: src, x: 0, y: 0, width: size, height: size, preserveAspectRatio: "xMidYMin slice" });
      return true;
    }
    mk("rect", { class: "azur-hc-plain", x: 0, y: 0, width: size, height: size });
    mk("text", { class: "azur-hc-initial", x: size / 2, y: size * 0.66, "text-anchor": "middle", "font-size": Math.round(size * 0.5) }, (name.trim()[0] || "?").toUpperCase());
    return false;
  }

  function ties(file) {
    const inScope = azurScope(plugin.settings, file.path), entries = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (azurIsEntryFm(fm)) entries.push({ path: f.path, name: f.basename, category: flat(fm.category)[0] || "", type: String(fm.type || ""), fm });
    }
    const W = azurWorldGraph.helpers;
    const g = W.buildWorldGraph(entries, (t, s) => { const d = app.metadataCache.getFirstLinkpathDest(t, s); return d ? d.path : undefined; });
    const adj = (g.adj.get(file.path) || []).slice().sort((a, b) => W.KIND_PRIORITY.indexOf(a.edge.kind) - W.KIND_PRIORITY.indexOf(b.edge.kind));
    return adj.map((x) => ({ kind: x.edge.kind, name: g.nodes.get(x.to).name }));
  }

  function build(file, fm) {
    const el = document.createElement("div");
    el.className = "azur-hc";
    el.dataset.path = file.path;
    const top = el.appendChild(document.createElement("div"));
    top.className = "azur-hc-top";
    const frame = top.appendChild(document.createElement("div"));
    frame.className = "azur-hc-frame";
    const text = top.appendChild(document.createElement("div"));
    text.className = "azur-hc-text";
    const line = (cls, t) => { const d = text.appendChild(document.createElement("div")); d.className = cls; d.textContent = t; return d; };
    line("azur-hc-name", file.basename);
    const when = [flat(fm.start)[0], flat(fm.end)[0]].filter(Boolean).join(" to ");
    line("azur-hc-cat", [flat(fm.category)[0] || String(fm.type || ""), flat(fm.status)[0], when].filter(Boolean).join(" · "));
    const sum = el.appendChild(document.createElement("div"));
    sum.className = "azur-hc-sum";
    const rel = el.appendChild(document.createElement("div"));
    rel.className = "azur-hc-rel";
    const redraw = () => drawPortrait(frame, fm, file.path, file.basename, 84);
    redraw();
    try {
      const af = plugin.azurFocus;
      if (af && af.ensure) Promise.resolve(af.ensure(fm, file.path)).then(() => { if (card === el) redraw(); }).catch(() => {});
    } catch (e) { /* ignore */ }
    let list = [];
    try { list = ties(file); } catch (e) { console.error("Lorebook hover card: ties failed", e); }
    for (const t of list.slice(0, 5)) {
      const row = rel.appendChild(document.createElement("div"));
      row.className = "azur-hc-row azur-relations-k-" + t.kind;
      row.appendChild(document.createElement("span")).className = "azur-hc-line";
      const label = (azurRelations.helpers.radioKinds.find((k) => k.id === t.kind) || { label: t.kind }).label;
      row.appendChild(document.createElement("span")).textContent = label + ": " + t.name;
    }
    if (list.length > 5) { const more = rel.appendChild(document.createElement("div")); more.className = "azur-hc-more"; more.textContent = "and " + (list.length - 5) + " more"; }
    if (!list.length) rel.remove();
    const key = file.path + ":" + (file.stat ? file.stat.mtime : 0);
    const put = (t) => { if (card === el) { sum.textContent = t; place(); } };
    if (summaries.has(key)) put(summaries.get(key));
    else app.vault.cachedRead(file).then((md) => {
      const s = azurRelations.helpers.firstSentence(azurRelations.helpers.extractSummary(md), 200) || "";
      summaries.set(key, s);
      put(s);
    }).catch(() => {});
    return el;
  }

  function place() {
    if (!card || !anchor || !anchor.isConnected) return;
    const r = anchor.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    let x = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
    let y = r.bottom + 6;
    if (y + h > vh - 8) y = Math.max(8, r.top - h - 6);
    card.style.left = x + "px";
    card.style.top = y + "px";
  }

  function show(file, fm, el) {
    hide();
    anchor = el;
    card = build(file, fm);
    document.body.appendChild(card);
    document.body.classList.add("azur-hc-open");
    leaveFn = () => hide();
    anchor.addEventListener("mouseleave", leaveFn);
    place();
  }

  function onHover(e) {
    try {
      const ev = e && e.event, el = e && e.targetEl;
      if (!ev || !el || ev.ctrlKey || ev.metaKey) return;
      const target = String(e.linktext || "").split("#")[0].split("|")[0].trim();
      if (!target) return;
      const file = app.metadataCache.getFirstLinkpathDest(target, e.sourcePath || "");
      if (!file || file.extension !== "md" || file.path === e.sourcePath) return;
      const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter;
      if (!azurIsEntryFm(fm)) return;
      if (!azurPathVisible(file.path)) {
        // no card for a note this viewer may not see, and Obsidian's own preview is kept away too
        document.body.classList.add("azur-hc-open");
        el.addEventListener("mouseleave", () => document.body.classList.remove("azur-hc-open"), { once: true });
        return;
      }
      if (card && card.dataset.path === file.path && anchor === el) return;
      clearTimeout(timer);
      timer = setTimeout(() => { if (el.isConnected) show(file, fm, el); }, DELAY);
      el.addEventListener("mouseleave", () => clearTimeout(timer), { once: true });
    } catch (err) { console.error("Lorebook hover card failed", err); }
  }

  plugin.registerEvent(app.workspace.on("hover-link", onHover));
  plugin.registerEvent(app.workspace.on("active-leaf-change", hide));
  plugin.registerDomEvent(document, "keydown", () => hide());
  plugin.registerDomEvent(document, "pointerdown", () => hide(), true);
  plugin.registerDomEvent(document, "scroll", () => hide(), true);
  plugin.register(hide);
  plugin.azurHoverCard = { hide, show: (file, fm, el) => show(file, fm, el) };
}
return azurHoverCardSetup;
})();


// ---------- Folio: one entry as an illuminated page, saved as a picture ----------
// Draws the open entry on a single page (A-series proportions): the name in a double frame, the portrait cropped
// on the face, a few facts, the Argumentum with a drop cap, the ties in the relation colours, and a square seal.
// The page uses the colours and typefaces of the look, so it follows the theme and light or dark mode. The
// picture is written as a new PNG into a Folios folder under your pictures folder (06 - FILES by default; or the entry's own excluded folder, so demo folios
// stay in the demo) and copied to the clipboard; no note is changed.
const azurFolio = (function () {
"use strict";

const PAGE = { w: 1240, h: 1754, portrait: 430 };
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);

// [folio-pure-start]
// Link markup and emphasis out of a line of text: "[[Shah|the Ghost]]" -> "the Ghost".
function plainText(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]*)\]\]/g, (m, a) => a.split("#")[0].split("/").pop())
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Greedy word wrap. widthOf(lineIndex) is the room for that line; measure(text) its width.
function wrapLines(text, widthOf, measure) {
  const lines = [];
  let cur = "";
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    const next = cur ? cur + " " + w : w;
    if (cur && measure(next) > widthOf(lines.length)) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// At most `max` lines; the last one ends in an ellipsis and still fits.
function clampLines(lines, max, widthOf, measure) {
  if (lines.length <= max) return lines;
  const out = lines.slice(0, max);
  let last = out[max - 1].replace(/[\s.,;:!?-]+$/, "");
  while (last && measure(last + "…") > widthOf(max - 1)) last = last.slice(0, -1).replace(/[\s.,;:!?-]+$/, "");
  out[max - 1] = last + "…";
  return out;
}

const FACTS = [
  ["Species", "species"], ["Role", "role"], ["Status", "status"], ["Threat", "threat_level"], ["Faction type", "faction_type"],
  ["Era", "era"], ["Member of", "members"], ["Part of", "part_of"], ["Governed by", "governing_faction"], ["Population", "population"],
  ["Places", "associated_locations"], ["Owners", "owners"],
];
function folioFacts(fm, max) {
  const out = [];
  for (const [label, key] of FACTS) {
    const v = flat(fm && fm[key]).map(plainText).filter((x) => x && x !== "[]");
    if (v.length) out.push([label, v.join(", ")]);
    if (out.length >= (max || 7)) break;
  }
  return out;
}

// "b. 0234, d. 0291" for a person, "0234 to 0291" for anything else
function folioDates(fm, category) {
  const y = (v) => { const x = flat(v)[0]; const m = x ? /^\s*(\d{3,4})/.exec(x) : null; return m ? m[1].padStart(4, "0") : ""; };
  const s = y(fm && fm.start), e = y(fm && fm.end);
  if (!s && !e) return "";
  if (/^character$/i.test(category || "")) return [s && "b. " + s, e && "d. " + e].filter(Boolean).join(", ");
  return s && e ? s + " to " + e : s ? "from " + s : "until " + e;
}

// The ties grouped by kind, in order of strength: [{ kind, names: [...], more }]
function folioTies(adj, names, order, maxKinds, maxNames) {
  const by = new Map();
  for (const { kind, name } of adj) { if (!by.has(kind)) by.set(kind, []); by.get(kind).push(name); }
  const kinds = Array.from(by.keys()).sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)));
  return kinds.slice(0, maxKinds || 6).map((kind) => {
    const list = by.get(kind).slice().sort((a, b) => a.localeCompare(b));
    return { kind, label: (names && names[kind]) || kind, names: list.slice(0, maxNames || 8), more: Math.max(0, list.length - (maxNames || 8)) };
  });
}

// model: { name, category, dates, facts, summary, ties, world }; pal: colours; fonts: { display, label, body, title };
// portrait: { bitmap, crop: { x, y, w, h } } or null. Draws the whole page on ctx and returns what it left out.
function drawFolio(ctx, m, pal, fonts, portrait, size) {
  const W = size.w, H = size.h, M = 76;
  const measure = (t) => ctx.measureText(t).width;
  const font = (px, fam) => px + "px " + fam;
  const spaced = (px) => { if ("letterSpacing" in ctx) ctx.letterSpacing = px + "px"; };
  const text = (t, x, y, f, colour, align, track) => { ctx.font = f; ctx.fillStyle = colour; ctx.textAlign = align || "left"; ctx.textBaseline = "alphabetic"; spaced(track || 0); ctx.fillText(t, x, y); spaced(0); };
  const left = { clipped: [] };

  // the page and its two frames, with a square at each corner
  ctx.fillStyle = pal.paper; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = pal.gold; ctx.lineWidth = 4; ctx.strokeRect(34, 34, W - 68, H - 68);
  ctx.strokeStyle = pal.rubric; ctx.lineWidth = 1.5; ctx.strokeRect(50, 50, W - 100, H - 100);
  ctx.fillStyle = pal.rubric;
  for (const [x, y] of [[34, 34], [W - 34, 34], [34, H - 34], [W - 34, H - 34]]) ctx.fillRect(x - 9, y - 9, 18, 18);

  // the heading
  text(String(m.category || "Entry").toUpperCase(), W / 2, 150, font(26, fonts.label), pal.muted, "center", 7);
  let px = 96;
  ctx.font = font(px, fonts.display);
  while (px > 44 && measure(m.name) > W - 2 * M - 40) { px -= 4; ctx.font = font(px, fonts.display); }
  text(m.name, W / 2, 262, font(px, fonts.display), pal.rubric, "center");
  if (m.dates) text(m.dates, W / 2, 316, font(32, fonts.label), pal.muted, "center", 2);
  const ry = 360;
  ctx.strokeStyle = pal.gold; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(M + 90, ry); ctx.lineTo(W / 2 - 24, ry); ctx.moveTo(W / 2 + 24, ry); ctx.lineTo(W - M - 90, ry); ctx.stroke();
  ctx.save(); ctx.translate(W / 2, ry); ctx.rotate(Math.PI / 4); ctx.fillStyle = pal.rubric; ctx.fillRect(-9, -9, 18, 18); ctx.restore();

  // the portrait in a gilt frame
  const bx = M, by = 410, bs = PAGE.portrait;
  ctx.fillStyle = pal.gold; ctx.fillRect(bx - 12, by - 12, bs + 24, bs + 24);
  ctx.fillStyle = pal.paper; ctx.fillRect(bx - 5, by - 5, bs + 10, bs + 10);
  ctx.save(); ctx.beginPath(); ctx.rect(bx, by, bs, bs); ctx.clip();
  if (portrait && portrait.bitmap) {
    ctx.drawImage(portrait.bitmap, bx + portrait.crop.x, by + portrait.crop.y, portrait.crop.w, portrait.crop.h);
  } else {
    ctx.fillStyle = pal.card; ctx.fillRect(bx, by, bs, bs);
    text((m.name.trim()[0] || "?").toUpperCase(), bx + bs / 2, by + bs * 0.68, font(300, fonts.title), pal.gold, "center");
  }
  ctx.restore();
  ctx.strokeStyle = pal.rubric; ctx.lineWidth = 2; ctx.strokeRect(bx, by, bs, bs);

  // the facts beside it
  const fx = bx + bs + 64, fw = W - M - fx;
  let fy = by + 26;
  for (const [label, value] of m.facts) {
    ctx.font = font(32, fonts.body);
    const lines = clampLines(wrapLines(value, () => fw, measure), 2, () => fw, measure);
    const need = 26 + lines.length * 38 + 16;
    if (fy + need - 16 > by + bs) { left.clipped.push(label); continue; }
    text(label, fx, fy, font(22, fonts.label), pal.muted, "left", 2);
    lines.forEach((l, i) => text(l, fx, fy + 34 + i * 38, font(32, fonts.body), pal.ink));
    fy += need;
    ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(fx, fy - 20); ctx.lineTo(fx + fw, fy - 20); ctx.stroke();
  }

  // the Argumentum, with a drop cap
  let y = by + bs + 96;
  text("Argumentum", M, y, font(40, fonts.display), pal.rubric);
  ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(M, y + 18); ctx.lineTo(W - M, y + 18); ctx.stroke();
  y += 82;
  const footer = H - 262;
  const body = String(m.summary || "").trim();
  if (body) {
    const cap = body[0], rest = body.slice(1), capW = 128, lh = 54;
    ctx.font = font(36, fonts.body);
    const widthOf = (i) => (i < 3 ? W - 2 * M - capW : W - 2 * M);
    const tiesNeed = m.ties.length ? 70 + m.ties.length * 50 : 0;
    const room = Math.max(3, Math.min(9, Math.floor((footer - tiesNeed - 30 - y) / lh)));
    const lines = clampLines(wrapLines(rest, widthOf, measure), room, widthOf, measure);
    text(cap, M - 4, y + 2 * lh + 6, font(150, fonts.title), pal.rubric);
    ctx.font = font(36, fonts.body);
    lines.forEach((l, i) => text(l, M + (i < 3 ? capW : 0), y + i * lh, font(36, fonts.body), pal.ink));
    y += Math.max(lines.length, 3) * lh + 36;
  } else {
    text("Nothing has been written here yet.", M, y, font(34, fonts.body), pal.muted);
    y += 80;
  }

  // the ties, one row per kind
  if (m.ties.length && y < footer - 140) {
    text("Ties", M, y, font(40, fonts.display), pal.rubric);
    ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(M, y + 18); ctx.lineTo(W - M, y + 18); ctx.stroke();
    y += 76;
    const nx = M + 330, nw = W - M - nx;
    for (const t of m.ties) {
      ctx.font = font(32, fonts.body);
      const names = t.names.join(", ") + (t.more ? " and " + t.more + " more" : "");
      const lines = clampLines(wrapLines(names, () => nw, measure), 2, () => nw, measure);
      const need = Math.max(1, lines.length) * 44 + 14;
      if (y + need - 14 > footer) { left.clipped.push(t.label); continue; }
      ctx.fillStyle = pal.kinds[t.kind] || pal.gold; ctx.fillRect(M, y - 21, 46, 9);
      text(t.label, M + 66, y, font(30, fonts.label), pal.ink);
      lines.forEach((l, i) => text(l, nx, y + i * 44, font(32, fonts.body), pal.ink));
      y += need;
    }
  }

  // the foot: a square seal, the plugin's name, the world
  const sy = H - 214, ss = 110;
  ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(M, sy - 22); ctx.lineTo(W - M, sy - 22); ctx.stroke();
  ctx.fillStyle = pal.rubric; ctx.fillRect(W / 2 - ss / 2, sy, ss, ss);
  ctx.strokeStyle = pal.paper; ctx.lineWidth = 2; ctx.strokeRect(W / 2 - ss / 2 + 9, sy + 9, ss - 18, ss - 18);
  text((m.name.trim()[0] || "?").toUpperCase(), W / 2, sy + ss * 0.7, font(66, fonts.title), pal.paper, "center");
  text("Lorebook folio", M, sy + ss / 2 + 10, font(26, fonts.label), pal.muted, "left", 3);
  if (m.world) text(m.world, W - M, sy + ss / 2 + 10, font(26, fonts.label), pal.muted, "right", 3);
  return left;
}
// [folio-pure-end]

function azurFolioSetup(plugin) {
  const obsidian = require("obsidian");
  const { TFile, Notice } = obsidian;
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml" };

  // a CSS colour (a variable, or the colour of a relation kind) as the browser computes it
  function colourOf(css, cls) {
    const probe = document.createElement("span");
    if (cls) probe.className = cls;
    probe.style.color = css;
    probe.style.position = "absolute"; probe.style.visibility = "hidden";
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c || "#000";
  }
  function palette() {
    const v = (name, fallback) => colourOf("var(" + name + ", " + fallback + ")");
    const kinds = {};
    for (const k of azurRelations.helpers.radioKinds) kinds[k.id] = colourOf("var(--azr-c)", "azur-relations-k-" + k.id);
    return { paper: v("--az-paper", "#eedfb4"), card: v("--az-card", "#f6ecd0"), ink: v("--az-ink", "#2a1e14"), muted: v("--az-muted", "#6b5a45"), rubric: v("--az-rubric", "#a02616"), gold: v("--az-gold", "#b8913a"), hair: v("--az-hair", "#cdb88a"), kinds };
  }
  function fontStacks() {
    const cs = getComputedStyle(document.body);
    const f = (name, fallback) => (cs.getPropertyValue(name) || "").trim() || fallback;
    return { display: f("--az-display", "serif"), label: f("--az-label", "serif"), body: f("--az-body", "serif"), title: f("--az-ustav", f("--az-display", "serif")) };
  }

  // the cover, read from the vault (so the canvas stays clean) and cropped round the face
  async function loadPortrait(fm, path, size) {
    const cover = flat(fm.cover_image)[0];
    const dest = cover ? app.metadataCache.getFirstLinkpathDest(azurWorldGraph.helpers.targetOf(cover), path) : null;
    if (!dest) return null;
    try {
      const buf = await app.vault.readBinary(dest);
      const bitmap = await createImageBitmap(new Blob([buf], { type: MIME[String(dest.extension).toLowerCase()] || "image/png" }));
      const af = plugin.azurFocus;
      let crop = null;
      try { if (af && af.crop) crop = af.crop(bitmap.width, bitmap.height, size, size, af.get(fm, path)); } catch (e) { crop = null; }
      if (!crop) { const k = Math.max(size / bitmap.width, size / bitmap.height); crop = { w: bitmap.width * k, h: bitmap.height * k, x: (size - bitmap.width * k) / 2, y: 0 }; }
      return { bitmap, crop };
    } catch (e) { console.error("Lorebook folio: could not read the picture", e); return null; }
  }

  function tiesOf(file) {
    const inScope = azurScope(plugin.settings, file.path), entries = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (azurIsEntryFm(fm)) entries.push({ path: f.path, name: f.basename, category: flat(fm.category)[0] || "", type: String(fm.type || ""), fm });
    }
    const W = azurWorldGraph.helpers;
    const g = W.buildWorldGraph(entries, (t, s) => { const d = app.metadataCache.getFirstLinkpathDest(t, s); return d ? d.path : undefined; });
    return (g.adj.get(file.path) || []).map((x) => ({ kind: x.edge.kind, name: g.nodes.get(x.to).name }));
  }

  function folderFor(path) {
    const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
    return ex.find((p) => path.startsWith(p + "/")) || azurOutputFolder(plugin.settings, "folioFolder", "Folios");
  }

  async function make(file) {
    const fm = fmOf(file);
    if (!azurIsEntryFm(fm)) { new Notice("Open a Lorebook entry first."); return null; }
    const notice = new Notice("Drawing the folio of " + file.basename + "…", 0);
    try {
      const md = await app.vault.cachedRead(file);
      const category = flat(fm.category)[0] || String(fm.type || "");
      const kindNames = {};
      for (const k of azurRelations.helpers.radioKinds) kindNames[k.id] = k.label;
      const summary = plainText(azurRelations.helpers.extractSummary(md) || "");
      const model = {
        name: file.basename, category, dates: folioDates(fm, category), facts: folioFacts(fm, 7), summary,
        ties: folioTies(tiesOf(file), kindNames, azurWorldGraph.helpers.KIND_PRIORITY, 6, 8),
        world: (CFG.worldName || "").trim() || app.vault.getName(),
      };
      const pal = palette(), fonts = fontStacks();
      const sample = model.name + model.category + model.summary;
      if (document.fonts && document.fonts.load) {
        await Promise.all([["40px", fonts.display], ["26px", fonts.label], ["36px", fonts.body], ["150px", fonts.title]].map(([px, fam]) => document.fonts.load(px + " " + fam, sample).catch(() => null)));
      }
      const portrait = await loadPortrait(fm, file.path, PAGE.portrait);
      const canvas = document.createElement("canvas");
      canvas.width = PAGE.w; canvas.height = PAGE.h;
      const ctx = canvas.getContext("2d");
      drawFolio(ctx, model, pal, fonts, portrait, PAGE);
      if (portrait && portrait.bitmap && portrait.bitmap.close) portrait.bitmap.close();
      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob) throw new Error("The browser could not make the picture");
      const folder = folderFor(file.path);
      if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
      let path = folder + "/" + file.basename + " folio.png";
      for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + file.basename + " folio " + i + ".png";
      const made = await app.vault.createBinary(path, await blob.arrayBuffer());
      let copied = false;
      try { if (navigator.clipboard && window.ClipboardItem) { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); copied = true; } } catch (e) { copied = false; }
      notice.hide();
      new Notice("Saved " + made.path + (copied ? " and copied it to the clipboard." : "."));
      try { await app.workspace.getLeaf("tab").openFile(made); } catch (e) { /* the file is saved either way */ }
      return made;
    } catch (e) {
      notice.hide();
      console.error("Lorebook folio failed", e);
      new Notice("Could not make the folio: " + (e && e.message ? e.message : e));
      return null;
    }
  }

  plugin.addCommand({
    id: "make-folio",
    name: "Make a folio of this entry",
    checkCallback: (checking) => {
      const f = app.workspace.getActiveFile();
      if (!(f instanceof TFile) || f.extension !== "md") return false;
      if (!checking) make(f);
      return true;
    },
  });
}
azurFolioSetup.helpers = { plainText, wrapLines, clampLines, folioFacts, folioDates, folioTies, drawFolio, PAGE };
return azurFolioSetup;
})();


// ---------- Manuscript: chapter notes compiled into one book ----------
// A note with `type: Manuscript` lists its chapters (ordinary notes, as [[links]]). "Compile manuscript" gathers them into
// one Markdown note, one print-ready HTML file and/or one EPUB, with a title page, contents, drop caps, scene breaks and
// the cast and places the chapters name. It reads notes and writes only the files it makes: nothing in the manuscript
// or the chapters is changed. Privacy is the same as in the player export: a chapter the viewer may not see is left out,
// secret callouts for others are stripped, the auto-generated Record callout is dropped. The text work is pure (see
// azurManuscript.helpers); the commands and modals are at the end.
const azurManuscript = (function () {
"use strict";

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined || v === "" ? [] : [String(v)]);
const KINDS = ["chapter", "prologue", "epilogue", "interlude", "foreword", "afterword"];
const KIND_LABEL = { chapter: "Chapter", prologue: "Prologue", epilogue: "Epilogue", interlude: "Interlude", foreword: "Foreword", afterword: "Afterword" };
const ORNAMENTS = [
  { id: "stars", label: "* * *", text: "* * *" },
  { id: "floret", label: "❦", text: "❦" },
  { id: "asterism", label: "⁂", text: "⁂" },
  { id: "diamond", label: "◆", text: "◆" },
  { id: "blank", label: "Blank line", text: "" },
];
const GENERATOR = "Lorebook manuscript compile";
const GENERATOR_META = '<meta name="generator" content="' + GENERATOR + '">';
const CAST_TITLE = "Dramatis personae";
const PLACES_TITLE = "Gazetteer";
const DEFAULT_OPTIONS = { md: true, html: true, epub: false, titlePage: true, contents: true, cast: false, gazetteer: false, ornament: "stars", hideSecrets: true };

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const xmlSafe = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "");
const q = (s) => JSON.stringify(String(s));

// ===== options =====
function cleanOptions(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const k of Object.keys(DEFAULT_OPTIONS)) {
    if (k === "ornament") out[k] = ORNAMENTS.some((o) => o.id === r[k]) ? r[k] : DEFAULT_OPTIONS[k];
    else out[k] = typeof r[k] === "boolean" ? r[k] : DEFAULT_OPTIONS[k];
  }
  return out;
}
const ornamentOf = (id) => ORNAMENTS.find((o) => o.id === id) || ORNAMENTS[0];

// ===== small text helpers =====
/** Run fn over the stretches of a text that are not inside a fenced code block; the fences are kept as they were. */
function outsideFences(text, fn) {
  const out = [];
  let buf = [], fence = "";
  const flush = () => { if (buf.length) { out.push(fn(buf.join("\n"))); buf = []; } };
  for (const line of String(text).split("\n")) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) { flush(); fence = f[1][0]; }
      else if (f[1][0] === fence) fence = "";
      out.push(line);
      continue;
    }
    if (fence) out.push(line); else buf.push(line);
  }
  flush();
  return out.join("\n");
}

/** "[[Folder/Name#Head|Alias]]", "Name" -> { target: "Folder/Name", alias: "Alias" } */
function linkParts(raw) {
  let t = String(raw === null || raw === undefined ? "" : raw).trim();
  const m = /^!?\[\[([\s\S]*?)\]\]$/.exec(t);
  if (m) t = m[1];
  const bar = t.indexOf("|");
  const alias = bar < 0 ? "" : t.slice(bar + 1).trim();
  const target = (bar < 0 ? t : t.slice(0, bar)).split("#")[0].trim();
  return { target, alias };
}

/** Wikilinks [[X]], [[X|alias]], [[X#Heading]] become plain text (alias, else X); links to notes become their text. Returns { text, targets }. */
function flattenLinks(md) {
  const targets = [];
  const text = outsideFences(String(md), (seg) => seg
    .replace(/!?\[\[([^\]\n]*?)\]\]/g, (all, inner) => {
      const bar = inner.indexOf("|");
      const whole = (bar < 0 ? inner : inner.slice(0, bar)).trim();
      const alias = bar < 0 ? "" : inner.slice(bar + 1).trim();
      const target = whole.split("#")[0].trim();
      if (target) targets.push(target);
      if (alias) return alias;
      if (target) return azurLinkLabel(target, "", false);
      const head = whole.replace(/^#+\s*/, "");
      return head.startsWith("^") ? "" : head;
    })
    .replace(/\[([^\]\n]*)\]\(([^)\n]*)\)/g, (all, label, href, off, str) => (str[off - 1] === "!" || /^\s*(?:https?:|mailto:|#)/i.test(href) ? all : label)));
  return { text, targets: Array.from(new Set(targets)) };
}

const plainTitle = (s) => flattenLinks(String(s === null || s === undefined ? "" : s)).text.replace(/[*`]|~~/g, "").replace(/\s+/g, " ").trim();

function countWords(text) {
  const t = String(text).replace(/\[![^\]]*\]/g, " ").replace(/[*_~`>#|\\]/g, " ");
  let n = 0;
  for (const w of t.split(/\s+/)) if (w && /[\p{L}\p{N}]/u.test(w)) n++;
  return n;
}

let COLLATOR = null;
/** Natural order: "Chapter 2" before "Chapter 10". */
function naturalCompare(a, b) {
  if (!COLLATOR) COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const r = COLLATOR.compare(String(a), String(b));
  return r || (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
}

// ===== the manuscript note and its chapter list =====
/** The chapter links of a manuscript, in order: [{ index, raw, target, alias, ref }]. ref is what resolve(target) found, or null. */
function parseChapters(fm, resolve) {
  const out = [];
  // a link written without quotes in a YAML list ([[A]]) arrives as a nested list: flat() undoes that
  for (const raw of flat(fm && fm.chapters)) {
    const p = linkParts(raw);
    if (!p.target) continue;
    out.push({ index: out.length, raw, target: p.target, alias: p.alias, ref: typeof resolve === "function" ? resolve(p.target) || null : null });
  }
  return out;
}

function firstH1(body) {
  let found = "";
  outsideFences(String(body).replace(/\r\n?/g, "\n"), (seg) => {
    if (found) return seg;
    for (const line of seg.split("\n")) {
      const m = /^#[ \t]+(\S.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
      if (m) { found = plainTitle(m[1]); break; }
    }
    return seg;
  });
  return found;
}

/** What a chapter note says about itself: { title, kind, part }. Title: chapter_title, else the first # heading, else the note name. */
function chapterMeta(fm, body, fileName) {
  const f = fm && typeof fm === "object" ? fm : {};
  const own = plainTitle(flat(f.chapter_title)[0] || "");
  const title = own || firstH1(azurSplitMd(String(body === null || body === undefined ? "" : body).replace(/\r\n?/g, "\n")).body) || String(fileName || "").replace(/\.md$/i, "").trim() || "Untitled";
  let kind = String(flat(f.kind)[0] || "").trim().toLowerCase();
  if (!KINDS.includes(kind)) kind = "chapter";
  const part = plainTitle(flat(f.part)[0] || "");
  return { title, kind, part };
}

/**
 * Number the chapters and find where the parts start. items: [{ title, kind, part }]. Only kind "chapter" is numbered.
 * A chapter without a part stays in the part before it, except an epilogue or afterword, which ends it.
 * Adds number, partStart, partNo, part (the effective part), kicker ("Chapter 3", "Prologue" or "") and heading.
 */
function numberChapters(items) {
  let n = 0, part = "", partNo = 0;
  return items.map((c) => {
    const out = Object.assign({}, c);
    out.number = null; out.partStart = false; out.partNo = 0;
    if (c.part) {
      if (c.part !== part) { part = c.part; partNo++; out.partStart = true; }
    } else if (c.kind === "epilogue" || c.kind === "afterword") part = "";
    out.part = c.part || part;
    if (out.part) out.partNo = partNo;
    if (c.kind === "chapter") out.number = ++n;
    const label = c.kind === "chapter" ? "Chapter " + out.number : KIND_LABEL[c.kind];
    out.heading = c.title;
    out.kicker = String(c.title).trim().toLowerCase() === label.toLowerCase() ? "" : label;
    return out;
  });
}

const tocText = (c) => (c.kicker ? c.kicker + ". " + c.heading : c.heading);

// ===== one chapter's text =====
function stripComments(text) {
  return outsideFences(text, (seg) => seg.replace(/%%[\s\S]*?%%/g, "").replace(/<!--[\s\S]*?-->/g, ""));
}
function dropEmbeds(text) {
  return outsideFences(text, (seg) => seg.replace(/!\[\[[^\]\n]*\]\]/g, "").replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, ""));
}
function dropFirstH1(text) {
  let done = false;
  return outsideFences(text, (seg) => {
    if (done) return seg;
    const lines = seg.split("\n");
    const at = lines.findIndex((l) => /^#[ \t]+\S/.test(l));
    if (at < 0) return seg;
    done = true;
    lines.splice(at, 1);
    return lines.join("\n");
  });
}

/**
 * A chapter note as book text: frontmatter, the first # heading (the title), the Record callout, comments (%% %% and
 * <!-- -->), embeds and pictures out; the secret callouts the audience may not see out (audienceCanSee(list) as for
 * azurStripSecrets; without it nothing is held back). Everything else stays.
 */
function cleanBody(md, opts) {
  const canSee = opts && typeof opts.audienceCanSee === "function" ? opts.audienceCanSee : () => true;
  let text = String(md === null || md === undefined ? "" : md).replace(/\r\n?/g, "\n");
  text = azurSplitMd(text).body;
  text = azurStripSecrets(text, canSee).text;   // before the rest: a comment must never hide the start of a secret
  text = azurStripRecord(text);
  text = stripComments(text);
  text = dropEmbeds(text);
  text = dropFirstH1(text);
  return text.replace(/\n{3,}/g, "\n\n").replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");
}

const BREAK_LINE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|#(?:[ \t]+#){2,}|⁂+)[ \t]*$/;
/** The scenes of a chapter body: a line of only * * *, ***, ---, ___, # # # or an asterism is a break. Breaks collapse, and none is kept at the start or the end. */
function splitScenes(body) {
  const scenes = [];
  let cur = [], fence = "";
  const end = () => { const s = cur.join("\n").replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, ""); if (s) scenes.push(s); cur = []; };
  for (const line of String(body === null || body === undefined ? "" : body).replace(/\r\n?/g, "\n").split("\n")) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ""; cur.push(line); continue; }
    if (!fence && BREAK_LINE.test(line)) { end(); continue; }
    cur.push(line);
  }
  end();
  return scenes;
}

const hasSecret = (text) => String(text).split("\n").some((l) => AZUR_SECRET_HEAD.test(l));

/** A chapter ready for the book: { scenes, named (the link targets in its text), words, secret (a secret callout is still in it) }. */
function prepareChapter(md, opts) {
  const cleaned = cleanBody(md, opts);
  const f = flattenLinks(cleaned);
  const scenes = splitScenes(f.text);
  return { scenes, named: f.targets, words: countWords(scenes.join("\n")), secret: hasSecret(cleaned) };
}

// ===== Markdown to HTML (prose) =====
const LETTER_KINDS = ["letter", "message", "email"];

/** Inline Markdown: *em* _em_ **strong** ~~strike~~ `code` [text](url); everything else is escaped. Hard breaks are \u0002. */
function inline(src) {
  const holds = [];
  const hold = (html) => "\u0000" + (holds.push(html) - 1) + "\u0000";
  let t = String(src).replace(/\u0000/g, "");
  t = t.replace(/\\([\\`*_{}\[\]()#+\-.!~>|<&"'])/g, (all, c) => hold(esc(c)));
  t = t.replace(/(`{1,2})([^`](?:[\s\S]*?[^`])?)\1(?!`)/g, (all, tick, code) => hold("<code>" + esc(code.trim()) + "</code>"));
  t = esc(t);
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*?&quot;)?\)/g, (all, text, url) => (/^(?:https?:\/\/|mailto:|#)/i.test(url) ? hold('<a href="' + url + '">') + text + hold("</a>") : text));
  t = t.replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, "<strong><em>$1</em></strong>");
  t = t.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>");
  t = t.replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>");
  t = t.replace(/(^|[^*\w])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>");
  t = t.replace(/(^|[^\w])_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>");
  t = t.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  for (let i = 0; i < 3 && /\u0000\d+\u0000/.test(t); i++) t = t.replace(/\u0000(\d+)\u0000/g, (all, n) => holds[Number(n)]);
  return t.replace(/\u0002/g, "<br />");
}

const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING_LINE = /^\s{0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const QUOTE_LINE = /^\s{0,3}>/;
const LIST_LINE = /^(\s*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;

function parseBlocks(lines) {
  const blocks = [];
  let i = 0;
  const startsBlock = (l) => FENCE_LINE.test(l) || HEADING_LINE.test(l) || QUOTE_LINE.test(l) || LIST_LINE.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = FENCE_LINE.exec(line);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !(FENCE_LINE.test(lines[i]) && FENCE_LINE.exec(lines[i])[1][0] === fence[1][0])) code.push(lines[i++]);
      i++;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const h = HEADING_LINE.exec(line);
    if (h) { blocks.push({ type: "h", level: h[1].length <= 3 ? 3 : h[1].length === 4 ? 4 : 5, text: h[2] }); i++; continue; }
    if (QUOTE_LINE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE_LINE.test(lines[i])) inner.push(lines[i++].replace(/^\s{0,3}>[ \t]?/, ""));
      const c = /^\[!([A-Za-z0-9_-]+)\][+-]?[ \t]*(.*)$/.exec(inner[0] || "");
      if (c) blocks.push({ type: "callout", kind: c[1].toLowerCase(), title: c[2].trim(), inner: inner.slice(1) });
      else blocks.push({ type: "quote", inner });
      continue;
    }
    const li = LIST_LINE.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = LIST_LINE.exec(lines[i]);
        if (m && /\d/.test(m[2]) === ordered) { items.push(m[3]); i++; continue; }
        if (m) break;
        if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1] += " " + lines[i].trim(); i++; continue; }
        if (!lines[i].trim() && i + 1 < lines.length) { const nx = LIST_LINE.exec(lines[i + 1]); if (nx && /\d/.test(nx[2]) === ordered) { i++; continue; } }
        break;
      }
      blocks.push({ type: ordered ? "ol" : "ul", items });
      continue;
    }
    if (/^\s*\|/.test(line)) {   // a table is passed through as plain lines
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++].trim());
      blocks.push({ type: "p", text: rows.join("\u0002") });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && (!para.length || !startsBlock(lines[i]))) para.push(lines[i++]);
    let text = "";
    para.forEach((l, k) => {
      const hard = /( {2,}|\\)$/.test(l);
      text += l.replace(/( {2,}|\\)$/, "").trim();
      if (k < para.length - 1) text += hard ? "\u0002" : " ";
    });
    blocks.push({ type: "p", text: text.replace(/^\s+/, "") });
  }
  return blocks;
}

function renderBlocks(blocks, firstClass) {
  let marked = !firstClass;
  const out = [];
  for (const b of blocks) {
    if (b.type === "p") {
      const cls = !marked ? ' class="' + firstClass + '"' : "";
      marked = true;
      out.push("<p" + cls + ">" + inline(b.text) + "</p>");
    } else if (b.type === "h") out.push("<h" + b.level + ">" + inline(b.text) + "</h" + b.level + ">");
    else if (b.type === "code") out.push("<pre><code>" + esc(b.text) + "</code></pre>");
    else if (b.type === "ul" || b.type === "ol") out.push("<" + b.type + ">" + b.items.map((x) => "<li>" + inline(x) + "</li>").join("") + "</" + b.type + ">");
    else if (b.type === "quote") out.push("<blockquote>" + renderBlocks(parseBlocks(b.inner)) + "</blockquote>");
    else if (b.type === "callout") {
      const title = b.title ? '<p class="letter-title">' + inline(b.title) + "</p>" : "";
      const body = renderBlocks(parseBlocks(b.inner));
      if (LETTER_KINDS.includes(b.kind)) out.push('<div class="letter letter-' + b.kind + '">' + title + body + "</div>");
      else out.push('<blockquote class="callout callout-' + b.kind.replace(/[^a-z0-9-]/g, "") + '">' + title + body + "</blockquote>");
    }
  }
  return out.join("\n");
}

/**
 * Prose Markdown as HTML (XHTML-safe). Paragraphs, em, strong, strike, code, links (web and mail only), block quotes,
 * flat bullet and numbered lists, headings (# to ### become h3, #### h4, deeper h5), hard breaks (two spaces or a backslash),
 * and the callouts > [!letter], > [!message], > [!email] as <div class="letter">. Tables and footnotes are passed through
 * as plain lines. HTML in the text is escaped. opts.firstClass: a class for the first paragraph ("first", "after-break").
 */
function mdToHtml(md, opts) {
  const lines = String(md === null || md === undefined ? "" : md).replace(/[\u0000\u0002]/g, "").replace(/\r\n?/g, "\n").split("\n");
  return renderBlocks(parseBlocks(lines), opts && opts.firstClass);
}

// ===== appendices: the cast and the places named in the chapters =====
const categoryOf = (rec) => String((rec && rec.category) || flat(rec && rec.fm && rec.fm.category)[0] || "").trim().toLowerCase();
const typeOf = (rec) => String((rec && rec.type) || flat(rec && rec.fm && rec.fm.type)[0] || "").trim().toLowerCase();
function entryKind(rec) {
  if (categoryOf(rec) === "character") return "cast";
  if (typeOf(rec) === "location" || categoryOf(rec) === "location") return "place";
  return null;
}
function buildList(entries, kind, canSee) {
  const seen = new Set(), out = [];
  for (const e of entries || []) {
    if (!e || entryKind(e) !== kind || seen.has(e.path || e.name)) continue;
    if (typeof canSee === "function" && !canSee(e.fm)) continue;
    seen.add(e.path || e.name);
    out.push({ path: e.path, name: String(e.name), summary: String(e.summary || "").trim() });
  }
  return out.sort((a, b) => naturalCompare(a.name, b.name));
}
/** Characters named in the chapters, by name, without the ones this viewer may not see ("Dramatis personae"). */
const buildCast = (entries, canSee) => buildList(entries, "cast", canSee);
/** Locations named in the chapters, by name, without the ones this viewer may not see. */
const buildGazetteer = (entries, canSee) => buildList(entries, "place", canSee);

/** The Argumentum of an entry as one line of book text, without what the audience may not read. */
function entrySummary(text, audienceCanSee) {
  const canSee = typeof audienceCanSee === "function" ? audienceCanSee : () => true;
  const body = azurStripSecrets(String(text === null || text === undefined ? "" : text).replace(/\r\n?/g, "\n"), canSee).text;
  return flattenLinks(readSummary(body)).text.replace(/\s+/g, " ").trim();
}

// ===== the book model =====
const isRestricted = (fm) => !!fm && azurAudienceList(fm.visible_to) !== null;
const textBlock = (v) => flattenLinks(Array.isArray(v) ? v.join("\n") : v === null || v === undefined ? "" : String(v)).text.trim();

/**
 * Everything the outputs need, from plain data. input: { name, fm, links (parseChapters, each ref: { path, basename, fm, text }),
 * resolveEntry(target, fromPath) -> { path, name, fm, text } | null, noteCanSee(fm), secretCanSee(fm) -> (list) => bool }.
 * A chapter that does not resolve is "missing", one the viewer may not see is "hidden"; both are skipped. opts.hideSecrets
 * holds back every secret callout whoever the viewer is.
 */
function assemble(input, opts) {
  const o = cleanOptions(opts);
  const fm = input.fm || {};
  const noteCanSee = input.noteCanSee || (() => true);
  const secretCanSee = input.secretCanSee || (() => () => true);
  const rows = [], raw = [];
  for (const link of input.links || []) {
    const ref = link.ref;
    if (!ref) { rows.push({ status: "missing", label: link.alias || link.target }); continue; }
    if (!noteCanSee(ref.fm)) { rows.push({ status: "hidden", label: "" }); continue; }
    const meta = chapterMeta(ref.fm, ref.text, ref.basename);
    const prep = prepareChapter(ref.text, { audienceCanSee: o.hideSecrets ? () => false : secretCanSee(ref.fm) });
    raw.push(Object.assign({ path: ref.path, restricted: isRestricted(ref.fm) }, meta, prep));
    rows.push({ status: "ok", at: raw.length - 1 });
  }
  const chapters = numberChapters(raw).map((c, i) => Object.assign(c, { id: "chapter-" + (i + 1), index: i + 1 }));
  for (const r of rows) if (r.status === "ok") { r.chapter = chapters[r.at]; r.empty = !r.chapter.scenes.length; }

  // the entries named in the chapters
  const found = new Map();
  for (const c of chapters) {
    for (const target of c.named) {
      const rec = typeof input.resolveEntry === "function" ? input.resolveEntry(target, c.path) : null;
      if (!rec || found.has(rec.path)) continue;
      const entry = { path: rec.path, name: rec.name, fm: rec.fm || {}, category: flat(rec.fm && rec.fm.category)[0] || "", type: String((rec.fm && rec.fm.type) || "") };
      found.set(rec.path, entry);
      entry.summary = entryKind(entry) ? entrySummary(rec.text, o.hideSecrets ? () => false : secretCanSee(entry.fm)) : "";
    }
  }
  const entries = Array.from(found.values());
  const cast = buildCast(entries, noteCanSee), places = buildGazetteer(entries, noteCanSee);
  const listed = new Set(cast.concat(places).map((e) => e.path));
  const restricted = chapters.some((c) => c.restricted || c.secret) || entries.some((e) => listed.has(e.path) && isRestricted(e.fm));
  const language = String(flat(fm.language)[0] || "").trim();
  const words = chapters.reduce((s, c) => s + c.words, 0);
  return {
    name: String(input.name || ""), path: String(input.path || input.name || ""),
    title: plainTitle(flat(fm.title)[0] || "") || String(input.name || "Manuscript"),
    subtitle: plainTitle(flat(fm.subtitle)[0] || ""), author: plainTitle(flat(fm.author)[0] || ""),
    dedication: textBlock(fm.dedication), epigraph: textBlock(fm.epigraph),
    language: /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language) ? language : "en",
    chapters, rows, cast, places, restricted,
    totals: { words, chapters: chapters.length, skipped: rows.filter((r) => r.status === "missing" || r.status === "hidden").length },
  };
}

/** The contents as a flat list: { type: "part" | "chapter" | "appendix", id, text, inPart }. */
function buildToc(model, opts) {
  const o = cleanOptions(opts);
  const items = [];
  for (const c of model.chapters) {
    if (c.partStart) items.push({ type: "part", id: "part-" + c.partNo, text: c.part, inPart: false });
    items.push({ type: "chapter", id: c.id, text: tocText(c), inPart: !!c.part });
  }
  if (o.cast && model.cast.length) items.push({ type: "appendix", id: "cast", text: CAST_TITLE, inPart: false });
  if (o.gazetteer && model.places.length) items.push({ type: "appendix", id: "gazetteer", text: PLACES_TITLE, inPart: false });
  return items;
}
/** The contents as a tree: parts hold their chapters. */
function tocTree(items) {
  const tree = [];
  for (const it of items) {
    const node = { id: it.id, text: it.text, type: it.type, children: [] };
    const last = tree[tree.length - 1];
    if (it.type === "chapter" && it.inPart && last && last.type === "part") last.children.push(node);
    else tree.push(node);
  }
  return tree;
}

// ===== Markdown =====
const headingText = (s) => String(s).replace(/[#|^:%\[\]]/g, " ").replace(/\s+/g, " ").trim();
const shiftHeadings = (md) => outsideFences(md, (seg) => seg.replace(/^(#{1,6})([ \t])/gm, (all, h, sp) => "###".slice(0, Math.max(0, 3 - h.length)) + h + sp));
const isoDay = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");

/** One Markdown note: properties (compiled_from marks it as made here), title block, contents, chapters as # headings, appendices. */
function toMarkdownBook(model, opts) {
  const o = cleanOptions(opts);
  const orn = ornamentOf(o.ornament);
  const now = model.now instanceof Date ? model.now : new Date();
  const L = ["---", "title: " + q(model.title)];
  if (model.subtitle) L.push("subtitle: " + q(model.subtitle));
  if (model.author) L.push("book_author: " + q(model.author));
  L.push("compiled_from: " + q("[[" + model.name + "]]"), "compiled: " + isoDay(now), "words: " + model.totals.words);
  // what only some people may read stays theirs: the note is private to whoever compiled it
  if (opts && opts.restrictTo && model.restricted) L.push("author: " + q(opts.restrictTo), "visible_to: []");
  L.push("---", "");
  const centre = (html) => '<p align="center">' + html + "</p>";
  if (o.titlePage) {
    L.push(centre("<strong>" + esc(model.title) + "</strong>"), "");
    if (model.subtitle) L.push(centre("<em>" + esc(model.subtitle) + "</em>"), "");
    if (model.author) L.push(centre("by " + esc(model.author)), "");
    if (model.dedication) L.push(centre("<em>" + esc(model.dedication).replace(/\n/g, "<br>") + "</em>"), "");
    if (model.epigraph) L.push(model.epigraph.split("\n").map((l) => "> " + l).join("\n"), "");
  }
  const toc = buildToc(model, o);
  if (o.contents && toc.length) {
    L.push("## Contents", "");
    const headOf = new Map(model.chapters.map((c) => [c.id, headingText(tocText(c))]));
    for (const it of toc) {
      if (it.type === "part") L.push("- **" + it.text + "**");
      else L.push((it.inPart ? "    " : "") + "- [[#" + (headOf.get(it.id) || headingText(it.text)) + "]]");
    }
    L.push("");
  }
  for (const c of model.chapters) {
    if (c.partStart) L.push(centre("<strong>" + esc(c.part) + "</strong>"), "");
    L.push("# " + headingText(tocText(c)), "");
    c.scenes.forEach((s, i) => {
      if (i) L.push(centre(orn.text ? esc(orn.text) : "&nbsp;"), "");
      L.push(shiftHeadings(s), "");
    });
  }
  const appendix = (title, list) => {
    L.push("# " + title, "");
    for (const e of list) L.push("**" + e.name + "**" + (e.summary ? ". " + e.summary : ""), "");
  };
  if (o.cast && model.cast.length) appendix(CAST_TITLE, model.cast);
  if (o.gazetteer && model.places.length) appendix(PLACES_TITLE, model.places);
  return L.join("\n").replace(/\n+$/, "\n");
}

// ===== HTML =====
const BASE_CSS = [
  "body { margin: 0; background: #efe8d6; color: #1f1a14; font-family: Georgia, Garamond, 'Times New Roman', serif; font-size: 12pt; line-height: 1.5; }",
  ".book { max-width: 34em; margin: 2rem auto; padding: 3rem 3.2rem; background: #fbf8ee; box-shadow: 0 1px 8px rgba(60, 40, 10, .25); }",
  "h1, h2, h3, h4, h5 { font-weight: normal; line-height: 1.25; break-after: avoid; page-break-after: avoid; }",
  "a { color: inherit; text-decoration: none; }",
  "p { margin: 0; text-indent: 1.4em; text-align: justify; hyphens: auto; orphans: 3; widows: 3; }",
  "p.first, p.after-break, h3 + p, h4 + p, h5 + p, blockquote + p, .letter + p, .scene-break + p { text-indent: 0; }",
  "p.first::first-letter { float: left; font-size: 3.4em; line-height: .8; padding: .06em .1em 0 0; }",
  "p.after-break::first-line { font-variant: small-caps; letter-spacing: .03em; }",
  ".titlepage { text-align: center; padding: 16vh 0 10vh; page: front; }",
  ".titlepage h1 { font-size: 2.5em; letter-spacing: .04em; margin: 0 0 .4em; }",
  ".titlepage .subtitle { font-style: italic; font-size: 1.25em; text-indent: 0; text-align: center; margin: 0 0 2.6em; }",
  ".titlepage .author { font-size: 1.1em; letter-spacing: .14em; text-transform: uppercase; text-indent: 0; text-align: center; }",
  ".dedication, .epigraph { text-align: center; font-style: italic; padding: 18vh 1.5em 8vh; page: front; }",
  ".epigraph { padding-top: 6vh; }",
  ".dedication p, .epigraph p { text-indent: 0; text-align: center; margin: 0 0 .6em; }",
  ".contents h2 { text-align: center; font-size: 1.5em; margin: 0 0 1.4em; }",
  ".contents ol { list-style: none; margin: 0; padding: 0; }",
  ".contents li { margin: .35em 0; }",
  ".contents li.toc-part { margin-top: 1em; font-variant: small-caps; letter-spacing: .06em; }",
  ".contents li.toc-part > ol { font-variant: normal; letter-spacing: 0; padding-left: 1.4em; }",
  ".part { text-align: center; padding: 30vh 0; }",
  ".part-title { font-size: 2em; letter-spacing: .06em; margin: 0; }",
  ".chapter-head { text-align: center; margin: 3.2em 0 2.2em; }",
  ".chapter-kicker { text-indent: 0; text-align: center; text-transform: uppercase; letter-spacing: .22em; font-size: .78em; margin: 0 0 .6em; }",
  ".chapter-title { font-size: 1.7em; margin: 0; }",
  "h3 { font-size: 1.1em; font-style: italic; text-align: center; margin: 1.6em 0 .7em; }",
  "h4, h5 { font-size: 1em; font-style: italic; margin: 1.3em 0 .5em; }",
  ".scene-break { text-align: center; margin: 1.1em 0; letter-spacing: .4em; text-indent: 0; break-inside: avoid; page-break-inside: avoid; }",
  ".scene-break.blank { height: 1.4em; }",
  "blockquote { margin: 1em 2em; font-style: italic; }",
  "blockquote p { text-indent: 0; }",
  ".letter { margin: 1.2em 1.4em; padding: .7em 1.1em .3em; border-left: 3px solid #8a6d3b; background: rgba(120, 90, 30, .07); break-inside: avoid; page-break-inside: avoid; }",
  ".letter p { text-indent: 0; text-align: left; margin: 0 0 .6em; }",
  ".letter-title { font-variant: small-caps; letter-spacing: .08em; }",
  "ul, ol { margin: .8em 0 .8em 1.6em; padding: 0; }",
  "pre { white-space: pre-wrap; font-size: .85em; margin: 1em 0; }",
  "dl.entries { margin: 0; }",
  "dl.entries dt { font-weight: bold; margin-top: .8em; break-after: avoid; page-break-after: avoid; }",
  "dl.entries dd { margin: 0; text-align: justify; }",
  ".appendix h2 { text-align: center; font-size: 1.6em; margin: 0 0 1.4em; }",
].join("\n");

const HTML_CSS = BASE_CSS + "\n" + [
  "section.chapter, section.appendix, section.part { margin-top: 4.5rem; break-before: page; page-break-before: always; }",
  "section.part { break-after: page; page-break-after: always; }",
  "@page { size: 6in 9in; margin: .8in .7in .95in; @bottom-center { content: counter(page); font-size: 9pt; } }",
  "@page front { @bottom-center { content: none; } }",
  "@media print {",
  "  body { background: #fff; font-size: 11pt; }",
  "  .book { max-width: none; margin: 0; padding: 0; background: none; box-shadow: none; }",
  "  section.chapter, section.appendix, section.part { margin-top: 0; }",
  "  .titlepage, .dedication, .epigraph, .part { padding-top: 0; padding-bottom: 0; }",
  "  .titlepage { padding-top: 2.4in; }",
  "  .dedication { padding-top: 2.8in; }",
  "  .part { padding-top: 3in; }",
  "}",
].join("\n");

const EPUB_CSS = BASE_CSS.replace(/^body \{[^\n]*\n/, "body { margin: 0; font-family: Georgia, Garamond, 'Times New Roman', serif; line-height: 1.45; }\n")
  .replace(/^\.book \{[^\n]*\n/m, "")
  .replace(/^\.part \{[^\n]*\n/m, ".part { text-align: center; margin-top: 30%; }\n")
  .replace(/^\.titlepage \{[^\n]*\n/m, ".titlepage { text-align: center; margin-top: 20%; }\n") + "\nsection.chapter, section.appendix { margin: 0; }\nimg.cover { max-width: 100%; max-height: 100%; }\n";

function sceneBreakHtml(orn) {
  return orn.text ? '<div class="scene-break">' + esc(orn.text) + "</div>" : '<div class="scene-break blank"></div>';
}
function chapterHtml(c, orn) {
  const parts = ['<header class="chapter-head">' + (c.kicker ? '<p class="chapter-kicker">' + esc(c.kicker) + "</p>" : "") + '<h2 class="chapter-title">' + esc(c.heading) + "</h2></header>"];
  c.scenes.forEach((s, i) => {
    if (i) parts.push(sceneBreakHtml(orn));
    parts.push(mdToHtml(s, { firstClass: i ? "after-break" : "first" }));
  });
  return parts.join("\n");
}
function entriesHtml(list) {
  return '<dl class="entries">' + list.map((e) => "<dt>" + esc(e.name) + "</dt><dd>" + (e.summary ? inline(e.summary) : "") + "</dd>").join("\n") + "</dl>";
}
function frontHtml(model) {
  const out = ['<section class="titlepage" id="title"><h1>' + esc(model.title) + "</h1>"];
  if (model.subtitle) out.push('<p class="subtitle">' + esc(model.subtitle) + "</p>");
  if (model.author) out.push('<p class="author">' + esc(model.author) + "</p>");
  out.push("</section>");
  if (model.dedication) out.push('<section class="dedication" id="dedication">' + mdToHtml(model.dedication) + "</section>");
  if (model.epigraph) out.push('<section class="epigraph" id="epigraph">' + mdToHtml(model.epigraph) + "</section>");
  return out.join("\n");
}
function tocHtml(tree, href) {
  const li = (n) => '<li' + (n.type === "part" ? ' class="toc-part"' : "") + '><a href="' + esc(href(n)) + '">' + esc(n.text) + "</a>" + (n.children.length ? "<ol>" + n.children.map(li).join("") + "</ol>" : "") + "</li>";
  return "<ol>" + tree.map(li).join("\n") + "</ol>";
}

/** One self-contained HTML file for the screen and for printing (6 x 9 in pages, numbered, chapters on new pages). */
function toHtmlBook(model, opts) {
  const o = cleanOptions(opts);
  const orn = ornamentOf(o.ornament);
  const toc = buildToc(model, o);
  const body = [];
  if (o.titlePage) body.push(frontHtml(model));
  if (o.contents && toc.length) body.push('<nav class="contents" id="contents"><h2>Contents</h2>' + tocHtml(tocTree(toc), (n) => "#" + n.id) + "</nav>");
  for (const c of model.chapters) {
    if (c.partStart) body.push('<section class="part" id="part-' + c.partNo + '"><h2 class="part-title">' + esc(c.part) + "</h2></section>");
    body.push('<section class="chapter kind-' + c.kind + '" id="' + c.id + '">\n' + chapterHtml(c, orn) + "\n</section>");
  }
  if (o.cast && model.cast.length) body.push('<section class="appendix" id="cast"><h2>' + CAST_TITLE + "</h2>" + entriesHtml(model.cast) + "</section>");
  if (o.gazetteer && model.places.length) body.push('<section class="appendix" id="gazetteer"><h2>' + PLACES_TITLE + "</h2>" + entriesHtml(model.places) + "</section>");
  return xmlSafe([
    "<!DOCTYPE html>",
    '<html lang="' + esc(model.language) + '">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    GENERATOR_META,
    model.author ? '<meta name="author" content="' + esc(model.author) + '">' : "",
    "<title>" + esc(model.title) + "</title>",
    "<style>", HTML_CSS, "</style>",
    "</head>",
    "<body>",
    "<!-- Compiled by Lorebook from " + esc(model.name).replace(/--/g, "- -") + ". To make a PDF: open this file in a browser and print it (margins: none, no headers or footers). -->",
    '<main class="book">',
    body.join("\n"),
    "</main>",
    "</body>",
    "</html>",
  ].filter((l) => l !== "").join("\n") + "\n");
}

// ===== ZIP (stored, no compression) and EPUB =====
const utf8 = (s) => new TextEncoder().encode(String(s));
let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A ZIP file as bytes. entries: [{ name, data (string or bytes) }], written in this order, all STORED with a CRC-32. */
function zipStore(entries, when) {
  const d = when instanceof Date ? when : new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const chunks = [], central = [];
  let offset = 0, size = 0;
  for (const e of entries) {
    const name = utf8(e.name);
    const data = typeof e.data === "string" ? utf8(e.data) : e.data;
    const crc = crc32(data);
    const lh = new Uint8Array(30 + name.length), lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, time, true); lv.setUint16(12, date, true); lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true); cv.setUint16(14, date, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true); cv.setUint16(32, 0, true); cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(name, 46);
    chunks.push(lh, data);
    central.push(ch);
    offset += lh.length + data.length;
    size += ch.length;
  }
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, size, true); ev.setUint32(16, offset, true); ev.setUint16(20, 0, true);
  const all = chunks.concat(central, [end]);
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0));
  let at = 0;
  for (const c of all) { out.set(c, at); at += c.length; }
  return out;
}

/** A stable UUID-shaped identifier from a text, so a rerun gives the book the same one. */
function uuidFrom(text) {
  const b = utf8(text);
  const h = [0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35];
  for (let i = 0; i < b.length; i++) for (let k = 0; k < 4; k++) h[k] = Math.imul(h[k] ^ (b[i] + k * 31), 0x01000193 + k * 2) >>> 0;
  for (let k = 0; k < 4; k++) { h[k] = Math.imul(h[k] ^ (h[k] >>> 15), 0x2c1b3c6d) >>> 0; h[k] = (h[k] ^ (h[(k + 1) % 4] >>> 7)) >>> 0; }
  const hex = h.map((x) => x.toString(16).padStart(8, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-4" + hex.slice(13, 16) + "-" + "89ab"[parseInt(hex[16], 16) & 3] + hex.slice(17, 20) + "-" + hex.slice(20, 32);
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
function xhtml(title, lang, body, cls) {
  return xmlSafe([
    XML_HEAD,
    "<!DOCTYPE html>",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="' + esc(lang) + '" xml:lang="' + esc(lang) + '">',
    '<head><meta charset="utf-8" /><title>' + esc(title) + '</title><link rel="stylesheet" type="text/css" href="style.css" /></head>',
    "<body" + (cls ? ' class="' + cls + '"' : "") + ">", body, "</body>", "</html>", "",
  ].join("\n"));
}
const IMAGE_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp" };

/**
 * A valid EPUB 3 as bytes: mimetype stored first, container.xml, content.opf (title, creator, language, uuid, modified date),
 * nav.xhtml, style.css, a page for the cover, the title page, every chapter and the appendices. assets.cover: { ext, bytes }.
 */
function toEpub(model, opts, assets) {
  const o = cleanOptions(opts);
  const orn = ornamentOf(o.ornament);
  const now = model.now instanceof Date ? model.now : new Date();
  const lang = model.language;
  const files = [];        // { name (under OEBPS), data, id, media, props }
  const spine = [];        // { id, linear }
  const add = (name, data, media, props) => { const id = "i" + (files.length + 1); files.push({ name, data, id, media, props }); return id; };
  const cover = assets && assets.cover && IMAGE_MIME[String(assets.cover.ext).toLowerCase()] ? assets.cover : null;
  if (cover) {
    const ext = String(cover.ext).toLowerCase();
    add("cover." + ext, cover.bytes, IMAGE_MIME[ext], "cover-image");
    spine.push({ id: add("cover.xhtml", xhtml(model.title, lang, '<section class="cover"><img class="cover" src="cover.' + ext + '" alt="Cover" /></section>', "cover"), "application/xhtml+xml"), linear: true });
  }
  if (o.titlePage) spine.push({ id: add("title.xhtml", xhtml(model.title, lang, frontHtml(model)), "application/xhtml+xml"), linear: true });
  const toc = buildToc(model, o);
  const where = new Map();    // contents id -> file
  const navAt = spine.length;
  // the chapters, and which file each part and chapter lives in
  const pages = [];
  model.chapters.forEach((c, i) => {
    const file = "ch" + String(i + 1).padStart(3, "0") + ".xhtml";
    where.set(c.id, file);
    let html = "";
    if (c.partStart) { where.set("part-" + c.partNo, file); html += '<section class="part" id="part-' + c.partNo + '"><h2 class="part-title">' + esc(c.part) + "</h2></section>\n"; }
    html += '<section class="chapter kind-' + c.kind + '" id="' + c.id + '">\n' + chapterHtml(c, orn) + "\n</section>";
    pages.push({ file, title: tocText(c), html });
  });
  const appendices = [];
  if (o.cast && model.cast.length) { where.set("cast", "cast.xhtml"); appendices.push({ file: "cast.xhtml", title: CAST_TITLE, html: '<section class="appendix" id="cast"><h2>' + CAST_TITLE + "</h2>" + entriesHtml(model.cast) + "</section>" }); }
  if (o.gazetteer && model.places.length) { where.set("gazetteer", "gazetteer.xhtml"); appendices.push({ file: "gazetteer.xhtml", title: PLACES_TITLE, html: '<section class="appendix" id="gazetteer"><h2>' + PLACES_TITLE + "</h2>" + entriesHtml(model.places) + "</section>" }); }
  const hrefOf = (n) => (where.get(n.id) || "title.xhtml") + (n.type === "part" || n.type === "appendix" ? "#" + n.id : "");
  const tree = tocTree(toc);
  const navList = tree.length ? tocHtml(tree, (n) => (n.type === "chapter" ? where.get(n.id) : hrefOf(n))) : '<ol><li><a href="title.xhtml">' + esc(model.title) + "</a></li></ol>";
  const navDoc = xmlSafe([XML_HEAD, "<!DOCTYPE html>",
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="' + esc(lang) + '" xml:lang="' + esc(lang) + '">',
    '<head><meta charset="utf-8" /><title>Contents</title><link rel="stylesheet" type="text/css" href="style.css" /></head>',
    '<body><nav epub:type="toc" id="toc" class="contents"><h2>Contents</h2>' + navList + "</nav></body>", "</html>", ""].join("\n"));
  const navId = add("nav.xhtml", navDoc, "application/xhtml+xml", "nav");
  spine.splice(navAt, 0, { id: navId, linear: !!o.contents });
  for (const p of pages.concat(appendices)) spine.push({ id: add(p.file, xhtml(p.title, lang, p.html), "application/xhtml+xml"), linear: true });
  add("style.css", EPUB_CSS, "text/css");
  const attr = (s) => esc(s);
  const opf = xmlSafe([
    XML_HEAD,
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="' + attr(lang) + '">',
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    '<dc:identifier id="bookid">urn:uuid:' + uuidFrom(model.path || model.name) + "</dc:identifier>",
    "<dc:title>" + esc(model.title) + "</dc:title>",
    model.author ? "<dc:creator>" + esc(model.author) + "</dc:creator>" : "",
    "<dc:language>" + esc(lang) + "</dc:language>",
    '<meta property="dcterms:modified">' + now.toISOString().replace(/\.\d+Z$/, "Z") + "</meta>",
    '<meta name="generator" content="' + GENERATOR + '" />',
    cover ? '<meta name="cover" content="' + files.find((f) => f.props === "cover-image").id + '" />' : "",
    "</metadata>",
    "<manifest>",
    files.map((f) => '<item id="' + f.id + '" href="' + attr(f.name) + '" media-type="' + f.media + '"' + (f.props ? ' properties="' + f.props + '"' : "") + " />").join("\n"),
    "</manifest>",
    "<spine>",
    spine.map((s) => '<itemref idref="' + s.id + '"' + (s.linear ? "" : ' linear="no"') + " />").join("\n"),
    "</spine>",
    "</package>",
  ].filter((l) => l !== "").join("\n") + "\n");
  const zip = [
    { name: "mimetype", data: "application/epub+zip" },
    { name: "META-INF/container.xml", data: [XML_HEAD, '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">', '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" /></rootfiles>', "</container>", ""].join("\n") },
    { name: "OEBPS/content.opf", data: opf },
  ].concat(files.map((f) => ({ name: "OEBPS/" + f.name, data: f.data })));
  return zipStore(zip, now);
}

// ===== never replace a file that was not made here =====
/** Does this text say it was compiled here? ext: "md", "html" or "epub" (the bytes of an EPUB as latin1 text: it is stored, so the marker is readable). */
function isCompiledText(ext, text) {
  const t = String(text === null || text === undefined ? "" : text);
  if (ext === "md") { const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(t); return !!m && /^compiled_from:[ \t]*["']?\[\[/m.test(m[1]); }
  if (ext === "html") return t.includes(GENERATOR_META);
  if (ext === "epub") return t.includes('<meta name="generator" content="' + GENERATOR + '"');
  return false;
}
function bytesToText(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, i, i + 8192));
  return s;
}
function safeFileName(s) {
  return String(s === null || s === undefined ? "" : s).replace(/[\\/:*?"<>|#^\[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "").slice(0, 120).trim() || "Manuscript";
}
const candidatePath = (folder, base, ext, n) => folder + "/" + (n <= 1 ? base : base + " " + n) + "." + ext;
/**
 * Where a compiled file goes: the plain name when free, the same name when it is a compiled file of ours (replaced),
 * otherwise "Name 2", "Name 3"... statusOf(path) -> "none" | "ours" | "foreign". Returns { path, replace }.
 */
function outputPath(folder, base, ext, statusOf) {
  for (let n = 1; n < 1000; n++) {
    const path = candidatePath(folder, base, ext, n);
    const st = statusOf(path);
    if (st === "none") return { path, replace: false };
    if (st === "ours") return { path, replace: true };
  }
  throw new Error("Too many files named " + base);
}

// ===== the new manuscript note =====
function manuscriptNoteText(info) {
  const L = ["---", "type: Manuscript", "title: " + q(info.title || "")];
  L.push("author: " + q(info.author || ""), 'subtitle: ""', 'cover_image: ""', 'dedication: ""', 'epigraph: ""');
  if (info.chapters && info.chapters.length) { L.push("chapters:"); for (const c of info.chapters) L.push("  - " + q("[[" + c + "]]")); }
  else L.push("chapters: []");
  L.push("---", "", "# " + (info.title || "Manuscript"), "",
    "The chapters are the notes listed under `chapters`, in that order. Run \"Compile manuscript\" from the Lorebook menu to make a book of them.", "");
  return L.join("\n");
}

// ===== commands and windows =====
function azurManuscriptSetup(plugin) {
  const obsidian = require("obsidian");
  const { TFile, Notice, Modal, FuzzySuggestModal } = obsidian;
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const isManuscript = (fm) => !!fm && String(flat(fm.type)[0] || "").trim().toLowerCase() === "manuscript";
  const canSeeSecretFor = (fm) => (aud) => azurCanSee({ author: fm && fm.author, visibleTo: aud }, AZUR_PRIVACY.viewer, AZUR_PRIVACY.groups);
  const mdOf = (path, from) => { const d = app.metadataCache.getFirstLinkpathDest(path, from || ""); return d && d.extension === "md" ? d : null; };

  /** Read what the book is made of: the chapter notes the viewer may see, and the entries they name. */
  async function gather(file) {
    const fm = fmOf(file) || {};
    const links = parseChapters(fm, (t) => mdOf(t, file.path));
    const entries = new Map();
    for (const l of links) {
      if (!l.ref) continue;
      const f = l.ref, cfm = fmOf(f) || {};
      l.ref = { path: f.path, basename: f.basename, fm: cfm, text: azurFmVisible(cfm) ? await app.vault.cachedRead(f) : "" };
      for (const t of flattenLinks(l.ref.text).targets) {
        const e = mdOf(t, f.path);
        if (!e || entries.has(e.path)) continue;
        const efm = fmOf(e);
        if (!azurIsEntryFm(efm) || !azurFmVisible(efm) || !entryKind({ fm: efm })) continue;
        entries.set(e.path, { path: e.path, name: e.basename, fm: efm, text: await app.vault.cachedRead(e) });
      }
    }
    return {
      file, name: file.basename, path: file.path, fm, links,
      resolveEntry: (target, from) => { const e = mdOf(target, from); return e ? entries.get(e.path) || null : null; },
      noteCanSee: (f) => azurFmVisible(f), secretCanSee: canSeeSecretFor,
    };
  }

  async function readCover(fm, file) {
    const name = coverName(fm.cover_image);
    if (!name) return null;
    const dest = app.metadataCache.getFirstLinkpathDest(name, file.path);
    const ext = dest ? String(dest.extension).toLowerCase() : "";
    if (!dest || !IMAGE_MIME[ext]) return null;
    try { return { ext, bytes: new Uint8Array(await app.vault.readBinary(dest)) }; } catch (e) { console.error("Lorebook manuscript: could not read the cover", e); return null; }
  }

  async function ensureFolder(path) {
    let cur = "";
    for (const part of path.split("/").filter(Boolean)) {
      cur = cur ? cur + "/" + part : part;
      if (app.vault.getAbstractFileByPath(cur)) continue;
      try { await app.vault.createFolder(cur); } catch (e) { /* already there */ }
    }
  }

  /** Write one compiled file: replace an earlier compiled one, never anything else. */
  async function put(folder, base, ext, data) {
    const known = {};
    for (let n = 1; n < 1000; n++) {
      const path = candidatePath(folder, base, ext, n);
      const ex = app.vault.getAbstractFileByPath(path);
      if (!ex) known[path] = "none";
      else if (!(ex instanceof TFile)) known[path] = "foreign";
      else {
        let text = "";
        try { text = ext === "epub" ? bytesToText(new Uint8Array(await app.vault.readBinary(ex))) : await app.vault.read(ex); } catch (e) { text = ""; }
        known[path] = isCompiledText(ext, text) ? "ours" : "foreign";
      }
      if (known[path] !== "foreign") break;
    }
    const target = outputPath(folder, base, ext, (p) => known[p] || "foreign");
    if (target.replace) {
      const ex = app.vault.getAbstractFileByPath(target.path);
      if (ext === "epub") await app.vault.modifyBinary(ex, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      else await app.vault.modify(ex, data);
      return ex;
    }
    if (ext === "epub") return app.vault.createBinary(target.path, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    return app.vault.create(target.path, data);
  }

  async function compile(loaded, raw) {
    const opts = cleanOptions(raw);
    const model = assemble(loaded, opts);
    if (!model.chapters.length) throw new Error("There are no chapters to compile.");
    model.now = new Date();
    const folder = azurOutputFolder(plugin.settings, "manuscriptFolder", "Manuscripts");
    await ensureFolder(folder);
    const base = safeFileName(model.title);
    const made = [];
    let coverMissing = false;
    if (opts.md) made.push(await put(folder, base, "md", toMarkdownBook(model, Object.assign({ restrictTo: AZUR_PRIVACY.viewer }, opts))));
    if (opts.html) made.push(await put(folder, base, "html", toHtmlBook(model, opts)));
    if (opts.epub) {
      const cover = await readCover(loaded.fm, loaded.file);
      coverMissing = !cover && !!coverName(loaded.fm.cover_image);
      made.push(await put(folder, base, "epub", toEpub(model, opts, { cover })));
    }
    new Notice("Compiled " + model.totals.chapters + " chapters, " + model.totals.words + " words: " + made.map((f) => f.path).join(", ") + (coverMissing ? ". The cover picture was not found." : "."));
    return { made, model };
  }

  class CompileModal extends Modal {
    constructor(a, file) { super(a); this.file = file; }
    async onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal");
      el.addClass("azur-ms-modal");
      el.createEl("h2", { text: "Compile manuscript" });
      el.createDiv({ cls: "azur-privacy-note", text: "Reading " + this.file.basename + "…" });
      try { this.loaded = await gather(this.file); } catch (e) {
        console.error("Lorebook manuscript: could not read the chapters", e);
        el.empty(); el.createEl("h2", { text: "Compile manuscript" });
        el.createDiv({ cls: "azur-privacy-note", text: "Could not read the chapters: " + (e && e.message ? e.message : e) });
        return;
      }
      this.opts = cleanOptions(plugin.settings.manuscriptLast);
      this.draw();
    }
    draw() {
      const el = this.contentEl;
      el.empty();
      el.createEl("h2", { text: "Compile manuscript" });
      el.createDiv({ cls: "azur-privacy-note", text: this.file.path });
      this.listEl = el.createDiv({ cls: "azur-ms-chapters" });
      this.totalEl = el.createDiv({ cls: "azur-privacy-note azur-ms-total" });
      const group = (title) => { const box = el.createDiv({ cls: "azur-ms-group" }); box.createDiv({ cls: "azur-ms-group-title", text: title }); return box; };
      const check = (box, key, label, redraw) => {
        const row = box.createEl("label", { cls: "azur-ms-check" });
        const input = row.createEl("input", { type: "checkbox" });
        input.checked = !!this.opts[key];
        row.createSpan({ text: label });
        input.addEventListener("change", () => { this.opts[key] = input.checked; if (redraw) this.paint(); this.sync(); });
        return input;
      };
      const formats = group("Formats");
      check(formats, "md", "Markdown note");
      check(formats, "html", "HTML (print-ready)");
      check(formats, "epub", "EPUB");
      const parts = group("In the book");
      check(parts, "titlePage", "Title page (with dedication and epigraph)");
      check(parts, "contents", "Contents page");
      check(parts, "cast", "Cast list (\"Dramatis personae\")");
      check(parts, "gazetteer", "Gazetteer");
      check(parts, "hideSecrets", "Leave out every secret callout", true);
      const row = el.createDiv({ cls: "azur-privacy-row" });
      row.createSpan({ text: "Scene break" });
      const sel = row.createEl("select", { cls: "dropdown" });
      for (const orn of ORNAMENTS) sel.createEl("option", { value: orn.id, text: orn.label });
      sel.value = this.opts.ornament;
      sel.addEventListener("change", () => { this.opts.ornament = sel.value; });
      this.statusEl = el.createDiv({ cls: "azur-privacy-note azur-export-status" });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      this.go = bar.createEl("button", { cls: "mod-cta", text: "Compile", attr: { type: "button" } });
      const cancel = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      this.go.addEventListener("click", () => this.run());
      this.paint();
      this.sync();
    }
    paint() {
      this.model = assemble(this.loaded, this.opts);
      this.listEl.empty();
      let k = 0;
      for (const r of this.model.rows) {
        const row = this.listEl.createDiv({ cls: "azur-ms-row" + (r.status === "ok" && !r.empty ? "" : " is-skipped") });
        if (r.status === "ok") {
          const c = r.chapter;
          row.createSpan({ cls: "azur-ms-num", text: c.number ? String(c.number) : "" });
          row.createSpan({ cls: "azur-ms-title", text: c.title });
          row.createSpan({ cls: "azur-ms-kind", text: (c.partStart ? c.part + " · " : "") + KIND_LABEL[c.kind] });
          row.createSpan({ cls: "azur-ms-words", text: r.empty ? "empty" : c.words + " words" });
        } else {
          row.createSpan({ cls: "azur-ms-num", text: "!" });
          row.createSpan({ cls: "azur-ms-title", text: r.status === "missing" ? r.label : "A chapter you may not see" });
          row.createSpan({ cls: "azur-ms-kind", text: r.status === "missing" ? "Not found, skipped" : "Hidden by privacy, skipped" });
          row.createSpan({ cls: "azur-ms-words", text: "" });
        }
        k++;
      }
      if (!k) this.listEl.createDiv({ cls: "azur-audience-empty", text: "This manuscript lists no chapters yet. Add [[links]] under chapters in its properties." });
      const t = this.model.totals;
      this.totalEl.setText(t.chapters + " chapters, " + t.words + " words" + (t.skipped ? ", " + t.skipped + " skipped" : "") + (AZUR_PRIVACY.viewer ? "" : ". Privacy is off: no name is set on this device, so nothing is hidden by it."));
    }
    sync() {
      const any = this.opts.md || this.opts.html || this.opts.epub;
      this.go.disabled = !any || !this.model.chapters.length;
      this.statusEl.setText(!any ? "Choose at least one format." : "");
    }
    async run() {
      this.go.disabled = true;
      this.statusEl.setText("Compiling…");
      try {
        plugin.settings.manuscriptLast = cleanOptions(this.opts);
        await plugin.saveSettings();
        const r = await compile(this.loaded, this.opts);
        this.close();
        const md = r.made.find((f) => /\.md$/i.test(f.path));
        if (md) { try { await app.workspace.getLeaf("tab").openFile(md); } catch (e) { /* the files are written either way */ } }
      } catch (e) {
        console.error("Lorebook manuscript compile failed", e);
        this.go.disabled = false;
        this.statusEl.setText("Could not compile: " + (e && e.message ? e.message : e));
      }
    }
    onClose() { this.contentEl.empty(); }
  }

  class ManuscriptPicker extends FuzzySuggestModal {
    constructor(a, files) { super(a); this.files = files; this.setPlaceholder("Choose a manuscript"); }
    getItems() { return this.files; }
    getItemText(f) { return f.basename; }
    onChooseItem(f) { new CompileModal(app, f).open(); }
  }

  function compileCommand() {
    const f = app.workspace.getActiveFile();
    if (f instanceof TFile && f.extension === "md" && isManuscript(fmOf(f)) && azurFmVisible(fmOf(f))) { new CompileModal(app, f).open(); return; }
    const all = app.vault.getMarkdownFiles().filter((x) => { const fm = fmOf(x); return isManuscript(fm) && azurFmVisible(fm); });
    if (!all.length) { new Notice("There is no manuscript yet. Make one with New manuscript."); return; }
    new ManuscriptPicker(app, all.sort((a, b) => naturalCompare(a.basename, b.basename))).open();
  }

  // ---- a new manuscript ----
  const linkFor = (f) => (app.metadataCache.getFirstLinkpathDest(f.basename, "") === f ? f.basename : f.path.replace(/\.md$/i, ""));
  async function createManuscript(info) {
    const { TFolder } = obsidian;
    let chapters = [], dir = "";
    const want = String(info.folder || "").trim().replace(/^\/+|\/+$/g, "");
    if (want) {
      const folder = app.vault.getAbstractFileByPath(want);
      if (!(folder instanceof TFolder)) throw new Error("There is no folder " + want + ".");
      chapters = (folder.children || []).filter((x) => x instanceof TFile && x.extension === "md" && !isManuscript(fmOf(x))).sort((a, b) => naturalCompare(a.basename, b.basename)).map(linkFor);
      dir = folder.parent && folder.parent.path && folder.parent.path !== "/" ? folder.parent.path : "";
    }
    const base = safeFileName(info.title);
    let path;
    for (let n = 1; ; n++) { path = (dir ? dir + "/" : "") + (n === 1 ? base : base + " " + n) + ".md"; if (!app.vault.getAbstractFileByPath(path)) break; }
    const file = await app.vault.create(path, manuscriptNoteText({ title: info.title, author: info.author, chapters }));
    try { await app.workspace.getLeaf("tab").openFile(file); } catch (e) { /* made either way */ }
    new Notice("Made " + file.path + (chapters.length ? " with " + chapters.length + " chapters." : "."));
    return file;
  }

  class NewManuscriptModal extends Modal {
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal");
      el.createEl("h2", { text: "New manuscript" });
      el.createDiv({ cls: "azur-privacy-note", text: "A note that lists your chapter notes in order. Compile it into one book from the Lorebook menu." });
      const field = (label, attrs) => { const r = el.createDiv({ cls: "azur-privacy-row" }); r.createSpan({ text: label }); return r.createEl("input", { type: "text", attr: attrs || {} }); };
      const title = field("Title", { placeholder: "The name of the book" });
      const author = field("Author");
      author.value = AZUR_PRIVACY.viewer || "";
      const folder = field("Chapters from", { placeholder: "Optional: a folder whose notes become the chapters", list: "azur-ms-folders" });
      const list = el.createEl("datalist", { attr: { id: "azur-ms-folders" } });
      try {
        for (const f of app.vault.getAllLoadedFiles()) if (f instanceof obsidian.TFolder && f.path && f.path !== "/") list.createEl("option", { value: f.path });
      } catch (e) { /* no suggestions */ }
      const status = el.createDiv({ cls: "azur-privacy-note azur-export-status" });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const go = bar.createEl("button", { cls: "mod-cta", text: "Create", attr: { type: "button" } });
      const cancel = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      go.addEventListener("click", async () => {
        if (!title.value.trim()) { status.setText("Give the book a title."); return; }
        go.disabled = true;
        try { await createManuscript({ title: title.value.trim(), author: author.value.trim(), folder: folder.value }); this.close(); } catch (e) {
          console.error("Lorebook manuscript: could not create", e);
          go.disabled = false;
          status.setText("Could not make it: " + (e && e.message ? e.message : e));
        }
      });
      title.focus();
    }
    onClose() { this.contentEl.empty(); }
  }

  plugin.addCommand({ id: "new-manuscript", name: "New manuscript", callback: () => new NewManuscriptModal(app).open() });
  plugin.addCommand({ id: "compile-manuscript", name: "Compile manuscript", callback: () => compileCommand() });
  plugin.azurManuscript = { gather, compile, create: createManuscript };
  plugin.register(() => { delete plugin.azurManuscript; });
}
azurManuscriptSetup.helpers = {
  KINDS, ORNAMENTS, DEFAULT_OPTIONS, GENERATOR,
  cleanOptions, parseChapters, chapterMeta, numberChapters, tocText, cleanBody, splitScenes, flattenLinks, prepareChapter, countWords,
  inline, mdToHtml, entryKind, buildCast, buildGazetteer, entrySummary, assemble, buildToc, tocTree,
  toMarkdownBook, toHtmlBook, toEpub, zipStore, crc32, uuidFrom, naturalCompare,
  isCompiledText, bytesToText, safeFileName, candidatePath, outputPath, manuscriptNoteText,
};
return azurManuscriptSetup;
})();

// ---------- Portrait focus: where the face is in a picture ----------
// A square crop of a portrait (family tree cards, relations medallions, covers)
// should sit on the face, not on the middle of the picture. The focus is a point
// in percent of the picture's width and height.
//   1. A manual point wins: the `cover_focus` property, "48% 22%", set in the
//      Edit entry form by clicking on the picture.
//   2. Otherwise a quick attention search finds the likely face (edges, skin tones
//      and a bias toward the upper middle). It is computed once per picture and
//      remembered.
//   3. Until then, a sensible default: faces sit high in tall pictures.
// Display only: nothing here writes to a note.

function azurParseFocus(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) value = value.join(" ");
  if (typeof value === "object") value = [value.x, value.y, value.z === undefined ? "" : value.z * 100].join(" ");
  // "48% 22%" is the point; an optional third value, "200%", is how close the crop is (100% fits the picture)
  const m = String(value).match(/(-?\d+(?:\.\d+)?)\s*%?\s*[ ,;]\s*(-?\d+(?:\.\d+)?)%?(?:\s*[ ,;]\s*(\d+(?:\.\d+)?)\s*%?)?/);
  if (!m) return null;
  const clamp = (n) => Math.max(0, Math.min(100, Number(n)));
  const z = m[3] === undefined ? 1 : Math.max(1, Math.min(4, Number(m[3]) / 100));
  return { x: clamp(m[1]), y: clamp(m[2]), z };
}

function azurFormatFocus(f) {
  const z = f && f.z > 1.004 ? " " + Math.round(Math.min(4, f.z) * 100) + "%" : "";
  return Math.round(f.x) + "% " + Math.round(f.y) + "%" + z;
}

// A guess from the picture's proportions alone.
function azurDefaultFocus(w, h) {
  if (!(w > 0 && h > 0)) return { x: 50, y: 30 };
  const r = w / h;
  if (r < 0.85) return { x: 50, y: 22 };   // tall: head and shoulders are near the top
  if (r > 1.25) return { x: 50, y: 38 };   // wide: a face is usually mid-height
  return { x: 50, y: 32 };
}

// Finds the likely face in a small RGBA sample (data, width, height).
// Score per cell: local contrast + a skin-tone bonus, weighted by a prior that
// prefers the upper middle, then smoothed; the best cell wins.
function azurSaliencyFocus(data, w, h) {
  if (!(w > 2 && h > 2)) return { x: 50, y: 30 };
  const lum = new Float32Array(w * h), skin = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4] / 255, g = data[i * 4 + 1] / 255, b = data[i * 4 + 2] / 255;
    const a = data[i * 4 + 3] / 255;
    lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) * a;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx === 0 ? 0 : (mx - mn) / mx;
    // skin: red leads, green above blue, moderate saturation, not too dark
    skin[i] = a > 0.5 && r > g && g > b * 0.9 && r - b > 0.06 && sat > 0.12 && sat < 0.65 && mx > 0.35 ? 1 : 0;
  }
  const score = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = lum[i + 1] - lum[i - 1], gy = lum[i + w] - lum[i - w];
      const edge = Math.sqrt(gx * gx + gy * gy);
      const dx = (x / w - 0.5) / 0.32, dy = (y / h - 0.36) / 0.3;
      const prior = Math.exp(-0.5 * (dx * dx + dy * dy));
      score[i] = (edge * 1.6 + skin[i] * 0.55) * (0.25 + prior);
    }
  }
  // box blur twice so a single sharp edge cannot win
  const blur = (src) => {
    const out = new Float32Array(w * h), R = Math.max(2, Math.round(Math.min(w, h) / 8));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, n = 0;
        for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++) {
          for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) { s += src[yy * w + xx]; n++; }
        }
        out[y * w + x] = s / n;
      }
    }
    return out;
  };
  const sm = blur(blur(score));
  let best = -1, bx = w / 2, by = h * 0.3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (sm[y * w + x] > best) { best = sm[y * w + x]; bx = x; by = y; }
  return { x: Math.round(((bx + 0.5) / w) * 100), y: Math.round(((by + 0.5) / h) * 100) };
}

// Where to place a picture of natW x natH so that it covers a boxW x boxH square
// and the focus point sits as near the middle of the box as the edges allow.
// Returns the image rectangle (x, y, w, h) inside the box.
function azurCropBox(natW, natH, boxW, boxH, focus) {
  const f = focus || { x: 50, y: 50 };
  const s = Math.max(boxW / natW, boxH / natH) * Math.max(1, Math.min(4, f.z || 1));   // z: zoom in beyond the fit
  const w = natW * s, h = natH * s;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const x = clamp(boxW / 2 - (f.x / 100) * w, boxW - w, 0);
  const y = clamp(boxH / 2 - (f.y / 100) * h, boxH - h, 0);
  return { x, y, w, h };
}

function azurFocusSetup(plugin) {
  const app = plugin.app;
  const sizes = new Map();     // path -> {w, h}
  const auto = new Map();      // path -> {x, y} (this session)
  const pending = new Map();   // path -> promise
  const listeners = new Set();
  const stamp = (file) => (file && file.stat ? file.stat.mtime : 0);
  const cacheKey = (file) => file.path;

  function stored(file) {
    const c = plugin.settings && plugin.settings.focusCache && plugin.settings.focusCache[cacheKey(file)];
    return c && c.mtime === stamp(file) ? { x: c.x, y: c.y, w: c.w, h: c.h } : null;
  }

  function imageFileFor(fm, sourcePath) {
    const raw = fm && fm.cover_image;
    if (!raw) return null;
    const name = String(Array.isArray(raw) ? raw[0] : raw).replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
    if (!name) return null;
    return app.metadataCache.getFirstLinkpathDest(name, sourcePath || "") || null;
  }

  async function measure(file) {
    const key = cacheKey(file);
    if (sizes.has(key)) return sizes.get(key);
    const buf = await app.vault.readBinary(file);
    const blob = new Blob([buf]);
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = url;
      });
      const natW = img.naturalWidth, natH = img.naturalHeight;
      const SAMPLE = 56, sc = SAMPLE / Math.max(natW, natH);
      const cw = Math.max(3, Math.round(natW * sc)), ch = Math.max(3, Math.round(natH * sc));
      const canvas = document.createElement("canvas");
      canvas.width = cw; canvas.height = ch;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, cw, ch);
      const px = ctx.getImageData(0, 0, cw, ch).data;
      const found = azurSaliencyFocus(px, cw, ch);
      const entry = { w: natW, h: natH, focus: found };
      sizes.set(key, { w: natW, h: natH });
      auto.set(key, found);
      if (plugin.settings) {
        plugin.settings.focusCache = plugin.settings.focusCache || {};
        plugin.settings.focusCache[key] = { mtime: stamp(file), x: found.x, y: found.y, w: natW, h: natH };
        if (plugin.saveSettings) plugin.saveSettings();
      }
      return entry;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const api = {
    // Sync: the manual point, else a remembered detection, else a default.
    get(fm, sourcePath) {
      const manual = azurParseFocus(fm && fm.cover_focus);
      if (manual) return manual;
      const file = imageFileFor(fm, sourcePath);
      if (file) {
        const hit = auto.get(cacheKey(file)) || stored(file);
        if (hit) return { x: hit.x, y: hit.y };
        const size = sizes.get(cacheKey(file));
        if (size) return azurDefaultFocus(size.w, size.h);
      }
      return azurDefaultFocus(0, 0);
    },
    // Natural size when known (from this session or the cache), else null.
    size(fm, sourcePath) {
      const file = imageFileFor(fm, sourcePath);
      if (!file) return null;
      const s = sizes.get(cacheKey(file)) || stored(file);
      return s && s.w ? { w: s.w, h: s.h } : null;
    },
    // Async: measure the picture and detect the face once; calls the listeners
    // when something new is known so views can draw again.
    ensure(fm, sourcePath) {
      const file = imageFileFor(fm, sourcePath);
      if (!file) return Promise.resolve(api.get(fm, sourcePath));
      const key = cacheKey(file);
      const have = stored(file);
      if (have && !sizes.has(key)) { sizes.set(key, { w: have.w, h: have.h }); auto.set(key, { x: have.x, y: have.y }); }
      if (sizes.has(key) && auto.has(key)) return Promise.resolve(api.get(fm, sourcePath));
      if (pending.has(key)) return pending.get(key);
      const p = measure(file)
        .then(() => { listeners.forEach((cb) => { try { cb(key); } catch (e) { console.error("Azur focus listener", e); } }); return api.get(fm, sourcePath); })
        .catch((e) => { console.error("Azur: could not find the face in " + file.path, e); sizes.set(key, { w: 0, h: 0 }); return azurDefaultFocus(0, 0); })
        .finally(() => pending.delete(key));
      pending.set(key, p);
      return p;
    },
    // Run the detection on a file regardless of the cache (for the form's "Find face" button).
    async detect(file) {
      sizes.delete(cacheKey(file)); auto.delete(cacheKey(file));
      const r = await measure(file);
      return r.focus;
    },
    crop: azurCropBox,
    format: azurFormatFocus,
    parse: azurParseFocus,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    imageFileFor,
  };
  plugin.azurFocus = api;
  plugin.register(() => { listeners.clear(); delete plugin.azurFocus; });
}


// ===== privacy: setting the viewer, private notes, secret callouts, the file explorer =====

/** The names in a visible_to value as written (not lower-cased): null for everyone, [] for only the author. */
function azurAudienceRaw(value) {
  if (azurAudienceList(value) === null) return null;
  const out = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    if (item == null) continue;
    for (const part of typeof item === "string" ? item.split(",") : [item]) {
      const t = String(part).replace(/^\s*\[\[|\]\]\s*$/g, "").trim();
      if (t && t !== "[]") out.push(t);
    }
  }
  return out;
}

/** The people a note can be shown to: the members of the groups, and the authors seen in the vault. */
function azurKnownPeople(plugin) {
  const seen = new Map();
  const add = (name) => { const n = azurPrivNorm(name); if (n && !seen.has(n)) seen.set(n, String(name).trim()); };
  for (const members of Object.values(AZUR_PRIVACY.groupsRaw || {})) for (const m of members) add(m);
  try {
    for (const f of plugin.app.vault.getMarkdownFiles()) {
      const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm || fm.author == null) continue;
      for (const a of Array.isArray(fm.author) ? fm.author : [fm.author]) if (typeof a === "string") add(a.replace(/^\s*\[\[|\]\]\s*$/g, ""));
    }
  } catch (e) { /* the list is only a convenience */ }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * The "Visible to" control: Everyone, Only me, or chosen groups and people.
 * Returns { value() } where value() is null (everyone), [] (only the author) or a list of names.
 */
function azurAudienceControl(plugin, parent, initial) {
  const raw = azurAudienceRaw(initial);
  let mode = raw === null ? "everyone" : raw.length ? "chosen" : "me";
  const chosen = new Set((raw || []).map(azurPrivNorm));
  const wrap = parent.createDiv({ cls: "azur-audience" });
  const select = wrap.createEl("select", { cls: "dropdown azur-audience-mode", attr: { "aria-label": "Visible to" } });
  for (const [v, t] of [["everyone", "Everyone"], ["me", "Only me"], ["chosen", "Chosen groups and people"]]) select.createEl("option", { value: v, text: t });
  select.value = mode;
  const list = wrap.createDiv({ cls: "azur-audience-list" });
  const groups = Object.keys(AZUR_PRIVACY.groupsRaw || {});
  const me = azurPrivNorm(AZUR_PRIVACY.viewer);
  const people = azurKnownPeople(plugin).filter((p) => azurPrivNorm(p) !== me);
  const known = new Set(groups.concat(people).map(azurPrivNorm));
  for (const x of raw || []) if (!known.has(azurPrivNorm(x))) people.push(x);
  const options = groups.map((g) => ({ name: g, group: true })).concat(people.map((p) => ({ name: p, group: false })));
  const boxes = [];
  const draw = () => {
    list.toggleClass("is-hidden", mode !== "chosen");
    if (list.childNodes.length || mode !== "chosen") return;
    if (!options.length) list.createDiv({ cls: "azur-audience-empty", text: "No groups or people yet. Add groups in the Lorebook settings." });
    for (const o of options) {
      const row = list.createEl("label", { cls: "azur-audience-row" + (o.group ? " is-group" : "") });
      const box = row.createEl("input", { type: "checkbox" });
      box.checked = chosen.has(azurPrivNorm(o.name));
      box.addEventListener("change", () => { if (box.checked) chosen.add(azurPrivNorm(o.name)); else chosen.delete(azurPrivNorm(o.name)); });
      row.createSpan({ text: o.name + (o.group ? " (group)" : "") });
      boxes.push(box);
    }
  };
  select.addEventListener("change", () => { mode = select.value; draw(); });
  draw();
  return {
    value() {
      if (mode === "everyone") return null;
      if (mode === "me") return [];
      return options.filter((o) => chosen.has(azurPrivNorm(o.name))).map((o) => o.name);
    },
  };
}

/** Set who may see a note, editing only the frontmatter. visibleTo: null (everyone), [] (only the author) or names. */
async function azurSetVisibility(plugin, file, visibleTo) {
  const viewer = AZUR_PRIVACY.viewer;
  const manager = plugin.app.fileManager;
  if (manager && typeof manager.processFrontMatter === "function") {
    await manager.processFrontMatter(file, (fm) => {
      if (visibleTo === null) delete fm.visible_to; else fm.visible_to = visibleTo.slice();
      if (viewer && visibleTo !== null && (fm.author == null || String(fm.author).trim() === "")) fm.author = viewer;
    });
    return;
  }
  await plugin.app.vault.process(file, (text) => {
    const edits = {};
    edits.visible_to = visibleTo === null ? null : azurVisibleLines(visibleTo);
    const fm = readFrontmatter(text);
    if (viewer && visibleTo !== null && fm && (fm.author == null || String(fm.author).trim() === "")) edits.author = ["author: " + JSON.stringify(viewer)];
    return applyFrontmatter(text, edits);
  });
}

// What a secret callout shows in the plugin's look, and the ones left out for this viewer.
function azurSecretScan(plugin, root, sourcePath) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  const P = AZUR_PRIVACY, app = plugin.app;
  const callouts = Array.from(root.querySelectorAll(".callout[data-callout]"));
  if (root.matches && root.matches(".callout[data-callout]")) callouts.unshift(root);
  const authorOf = (el) => {
    let path = sourcePath || "";
    const embed = el.closest ? el.closest(".markdown-embed[src]") : null;
    if (embed) {
      const dest = app.metadataCache.getFirstLinkpathDest(String(embed.getAttribute("src")).split("#")[0], "");
      path = dest ? dest.path : path;
    } else if (!path) {
      try { app.workspace.iterateAllLeaves((leaf) => { const v = leaf.view; if (v && v.file && v.containerEl && v.containerEl.contains(el)) path = v.file.path; }); } catch (e) { /* no leaves */ }
    }
    const file = path ? app.vault.getAbstractFileByPath(path) : null;
    const fm = file ? app.metadataCache.getFileCache(file)?.frontmatter : null;
    return fm ? fm.author : undefined;
  };
  for (const el of callouts) {
    if (String(el.getAttribute("data-callout")).toLowerCase() !== "secret") continue;
    const meta = el.getAttribute("data-callout-metadata") || "";
    const titleEl = el.querySelector(".callout-title-inner");
    const title = titleEl ? titleEl.textContent : "";
    const aud = azurSecretAudience(meta, title);
    const ok = !P.viewer || aud === null || azurCanSee({ author: authorOf(el), visibleTo: aud }, P.viewer, P.groups);
    const who = (String(meta).trim() || String(title).trim());
    const label = "Secret: " + (aud === null ? "everyone" : !aud.length || /^secret$/i.test(who) ? "author only" : who);
    el.setAttribute("data-azur-secret", ok ? "show" : "hide");
    el.setAttribute("data-azur-secret-label", label);
  }
}

function azurPrivacySetup(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice } = obsidian;
  const app = plugin.app;
  const P = AZUR_PRIVACY;
  P.app = app;
  plugin.privacyListeners = [];

  const load = () => {
    P.viewer = azurAuthorLoad(app);
    P.groupsRaw = plugin.settings.groups && typeof plugin.settings.groups === "object" ? plugin.settings.groups : {};
    P.groups = azurNormGroups(P.groupsRaw);
    if (document.body) document.body.classList.toggle("azur-privacy-on", !!P.viewer);
  };
  load();

  // ---- Bases: rows, cards and list items of private notes are hidden ----
  // Display only: the marked item gets a class and the stylesheet hides it; no note or .base file is touched.
  const BASES_ITEM = ".bases-tbody .bases-tr, .bases-cards-item, .bases-list-item, .bases-kanban-card";
  const BASES_MARK = "azur-bases-hidden";
  const basesHref = (item) => {
    const cands = [];
    for (const a of Array.from(item.querySelectorAll(".internal-link[data-href], a.internal-link[href]"))) {
      const href = a.getAttribute("data-href") || a.getAttribute("href");
      if (!href) continue;
      const cell = a.closest("[data-property]");
      cands.push({ prop: cell && item.contains(cell) ? cell.getAttribute("data-property") : "", href, isPath: !!app.vault.getAbstractFileByPath(href) });
    }
    // the file.name cell as plain text, for views that do not make it a link
    const nameCell = item.querySelector('[data-property="file.name"]');
    if (nameCell) {
      const v = nameCell.querySelector(".bases-rendered-value, .bases-cards-line");
      const text = String((v || nameCell).textContent || "").trim().replace(/\.md$/i, "");
      if (text) cands.push({ prop: "file.name", href: "", name: text });
    }
    return azurBasesPick(cands);
  };
  // notes by file name, built once for each pass over the items
  let basesNames = null;
  const basesNamed = (name) => {
    if (!basesNames) {
      basesNames = new Map();
      for (const f of app.vault.getMarkdownFiles()) {
        const k = f.basename.toLowerCase();
        if (!basesNames.has(k)) basesNames.set(k, []);
        basesNames.get(k).push(f.path);
      }
    }
    return basesNames.get(String(name).toLowerCase()) || [];
  };
  const basesPathOf = (href) => {
    if (href.charAt(0) === "\u0000") {
      // a name only: two notes may share it, so it is hidden only when every note of that name is hidden
      const paths = basesNamed(href.slice(1));
      if (!paths.length) return null;
      return paths.find((q) => azurPathVisible(q)) || paths[0];
    }
    const exact = app.vault.getAbstractFileByPath(href);
    if (exact) return exact.extension === "md" ? exact.path : null;
    const dest = app.metadataCache.getFirstLinkpathDest(String(href).split("#")[0].split("|")[0].trim(), "");
    return dest && dest.extension === "md" ? dest.path : null;
  };
  const basesApply = (items) => {
    basesNames = null;
    const list = items.filter((el) => !el.querySelector(".is-measuring"));
    const verdicts = azurBasesVerdicts(list.map((el) => (P.viewer ? basesHref(el) : null)), P.viewer, basesPathOf, azurPathVisible);
    list.forEach((el, i) => { if (verdicts[i] !== "keep") el.classList.toggle(BASES_MARK, verdicts[i] === "hide"); });
  };
  const basesScanAll = () => {
    try {
      if (!P.viewer) { for (const el of Array.from(document.querySelectorAll("." + BASES_MARK))) el.classList.remove(BASES_MARK); return; }
      basesApply(Array.from(document.querySelectorAll(BASES_ITEM)));
    } catch (e) { console.error("Lorebook: Bases scan failed", e); }
  };
  const basesTodo = new Set();
  let basesFrame = 0;
  const basesFlush = () => {
    basesFrame = 0;
    const items = Array.from(basesTodo).filter((el) => el.isConnected);
    basesTodo.clear();
    try { if (P.viewer && items.length) basesApply(items); } catch (e) { console.error("Lorebook: Bases scan failed", e); }
  };
  const basesLater = (el) => {
    basesTodo.add(el);
    if (!basesFrame) basesFrame = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f) => setTimeout(f, 16))(basesFlush);
  };
  if (typeof MutationObserver === "function") {
    const basesWatcher = new MutationObserver((records) => {
      if (!P.viewer) return;
      for (const r of records) {
        for (const n of r.addedNodes) {
          const el = n.nodeType === 1 ? n : n.parentElement;
          if (!el || !el.closest) continue;
          if (el.closest(".bases-view")) {
            const own = el.closest(BASES_ITEM);
            if (own) basesLater(own);
            else if (el.querySelectorAll) for (const it of Array.from(el.querySelectorAll(BASES_ITEM))) basesLater(it);
          } else if (el.querySelector && el.querySelector(".bases-view")) {
            for (const it of Array.from(el.querySelectorAll(BASES_ITEM))) basesLater(it);
          }
        }
      }
    });
    basesWatcher.observe(document.body, { childList: true, subtree: true });
    plugin.register(() => basesWatcher.disconnect());
  }

  // ---- the file explorer: other people's private notes are hidden ----
  const styleEl = document.createElement("style");
  styleEl.id = "azur-privacy-explorer";
  document.head.appendChild(styleEl);
  const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  const updateExplorer = () => {
    basesScanAll();
    if (!P.viewer) { styleEl.textContent = ""; return; }
    const hidden = [];
    try { for (const f of app.vault.getMarkdownFiles()) if (!azurPathVisible(f.path)) hidden.push(esc(f.path)); } catch (e) { /* none */ }
    styleEl.textContent = hidden.length
      ? hidden.map((p) => `.nav-file:has(> .nav-file-title[data-path="${p}"])`).join(",\n") + " { display: none !important; }\n" +
        hidden.map((p) => `.nav-file-title[data-path="${p}"]`).join(",\n") + " { display: none !important; }\n"
      : "";
  };
  let explorerTimer = 0;
  const explorerSoon = () => { clearTimeout(explorerTimer); explorerTimer = setTimeout(updateExplorer, 250); };
  plugin.registerEvent(app.metadataCache.on("changed", explorerSoon));
  plugin.registerEvent(app.metadataCache.on("resolved", explorerSoon));
  plugin.registerEvent(app.vault.on("create", explorerSoon));
  plugin.registerEvent(app.vault.on("rename", explorerSoon));
  plugin.registerEvent(app.vault.on("delete", explorerSoon));
  app.workspace.onLayoutReady(updateExplorer);
  updateExplorer();

  // ---- secret callouts ----
  const rescan = () => { try { azurSecretScan(plugin, document.body, ""); } catch (e) { console.error("Lorebook: secret scan failed", e); } };
  plugin.registerMarkdownPostProcessor((el, ctx) => {
    try {
      azurSecretScan(plugin, el, ctx && ctx.sourcePath);
      // a callout that Obsidian has not turned into its own box yet is still a quote
      if (P.viewer && el.querySelectorAll) {
        for (const q of Array.from(el.querySelectorAll("blockquote"))) {
          const first = (q.textContent || "").trim().split(/\r?\n/)[0];
          const m = /^\[!secret(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/i.exec(first);
          if (!m) continue;
          const file = ctx && ctx.sourcePath ? app.vault.getAbstractFileByPath(ctx.sourcePath) : null;
          const fm = file ? app.metadataCache.getFileCache(file)?.frontmatter : null;
          const aud = azurSecretAudience(m[1], m[2]);
          if (aud !== null && !azurCanSee({ author: fm && fm.author, visibleTo: aud }, P.viewer, P.groups)) q.remove();
        }
      }
    } catch (e) { console.error("Lorebook: secret callout failed", e); }
  });
  if (typeof MutationObserver === "function") {
    const watcher = new MutationObserver((records) => {
      const todo = new Set();
      for (const r of records) {
        for (const n of r.addedNodes) {
          const el = n.nodeType === 1 ? n : n.parentElement;
          if (!el || !el.closest) continue;
          const own = el.closest(".callout[data-callout]");
          if (own) todo.add(own);
          if (el.querySelector && el.querySelector(".callout[data-callout]")) todo.add(el);
        }
      }
      for (const el of todo) { try { azurSecretScan(plugin, el, ""); } catch (e) { /* next time */ } }
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    plugin.register(() => watcher.disconnect());
  }

  // ---- changes of the viewer or the groups ----
  const refreshViews = () => {
    try {
      app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view;
        const type = v && typeof v.getViewType === "function" ? String(v.getViewType()) : "";
        if (type.indexOf("azur-") !== 0) return;
        for (const m of ["refreshSoon", "renderSoon", "refresh", "render"]) {
          if (typeof v[m] === "function") { try { v[m](true); } catch (e) { console.error("Lorebook: could not refresh " + type, e); } break; }
        }
      });
    } catch (e) { /* no views open */ }
  };
  plugin.privacyChanged = () => {
    load();
    updateExplorer();
    rescan();
    for (const fn of plugin.privacyListeners) { try { fn(); } catch (e) { console.error("Lorebook: privacy listener failed", e); } }
    if (typeof plugin.refreshTies === "function") plugin.refreshTies();
    refreshViews();
  };
  plugin.setViewer = (name) => { azurAuthorSave(app, name); plugin.privacyChanged(); };
  plugin.setGroups = async (groups) => {
    plugin.settings.groups = groups;
    await plugin.saveSettings();
    plugin.privacyChanged();
  };
  plugin.register(() => {
    clearTimeout(explorerTimer);
    if (basesFrame) { try { cancelAnimationFrame(basesFrame); } catch (e) { /* none */ } }
    for (const el of Array.from(document.querySelectorAll("." + BASES_MARK))) el.classList.remove(BASES_MARK);
    styleEl.remove();
    document.body.classList.remove("azur-privacy-on");
    P.viewer = "";
    P.groups = new Map();
    P.groupsRaw = {};
    P.app = null;
  });

  // ---- private notes: the three commands ----
  const activeMd = () => { const f = app.workspace.getActiveFile(); return f && f.extension === "md" ? f : null; };
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  // the author, or anyone while the note has no author or privacy is off
  const mayChange = azurMayChange;
  const guarded = (id, name, run) => plugin.addCommand({
    id, name,
    checkCallback: (checking) => {
      const f = activeMd();
      if (!f || !mayChange(fmOf(f))) return false;
      if (!checking) Promise.resolve(run(f)).catch((e) => { console.error("Lorebook: " + id + " failed", e); new Notice("Could not change this note: " + (e && e.message ? e.message : e)); });
      return true;
    },
  });
  const noName = () => { if (!P.viewer) new Notice("No name is set on this device, so privacy is off and this note has no author yet. Set your name in the Lorebook settings."); };
  guarded("make-note-private", "Make this note private", async (f) => {
    await azurSetVisibility(plugin, f, []);
    new Notice(P.viewer ? "This note is private: only you can see it." : "Marked private.");
    noName();
  });
  guarded("make-note-public", "Make this note public", async (f) => {
    await azurSetVisibility(plugin, f, null);
    new Notice("This note is visible to everyone.");
  });

  class ShowToModal extends Modal {
    constructor(a, file) { super(a); this.file = file; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal");
      el.createEl("h2", { text: "Show this note to…" });
      el.createDiv({ cls: "azur-privacy-note", text: this.file.basename });
      const fm = fmOf(this.file) || {};
      this.control = azurAudienceControl(plugin, el, Object.hasOwn(fm, "visible_to") ? fm.visible_to : null);
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const save = bar.createEl("button", { cls: "mod-cta", text: "Save", attr: { type: "button" } });
      const cancel = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      save.addEventListener("click", async () => {
        try {
          await azurSetVisibility(plugin, this.file, this.control.value());
          this.close();
          new Notice("Saved who can see " + this.file.basename + ".");
          noName();
        } catch (e) { new Notice("Could not save: " + (e && e.message ? e.message : e)); }
      });
    }
    onClose() { this.contentEl.empty(); }
  }
  guarded("show-note-to", "Show this note to…", (f) => { new ShowToModal(app, f).open(); });
  plugin.azurShowToModal = ShowToModal;
}

// ===== player export =====
// Writes an Obsidian vault folder, outside this vault, with only what an audience may see.

const AZUR_EXPORT_MARKER = ".lorebook-export.json";
const AZUR_EXPORT_WORLD_KEYS = ["entryTypes", "entryTemplates", "schema", "entryFolders", "months", "monthsEnabled", "dateKeys", "extraRelations", "worldName",
  "lookEnabled", "themePreset", "paperLight", "paperDark", "accentLight", "accentDark"];

function azurNodeFs() {
  try {
    const fs = require("fs"), path = require("path");
    if (fs && path && typeof fs.mkdirSync === "function") return { fs, path };
  } catch (e) { /* mobile */ }
  return null;
}

/** What the export needs from the desktop, or null on a phone. */
function azurExportEnv(plugin) {
  const node = azurNodeFs();
  const adapter = plugin.app.vault.adapter;
  if (!node || !adapter || typeof adapter.getBasePath !== "function") return null;
  return Object.assign({ base: adapter.getBasePath() }, node);
}

/** A plain description of an export's target folder problems; "" when it is fine. */
function azurExportFolderProblem(env, target) {
  if (!target || !String(target).trim()) return "Choose a folder for the export.";
  const { path, base } = env;
  const dir = path.resolve(String(target).trim());
  const inside = (a, b) => { const r = path.relative(a, b); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
  if (inside(base, dir)) return "The export folder must be outside this vault.";
  if (inside(dir, base)) return "The export folder must not contain this vault.";
  return "";
}

async function azurRunExport(plugin, env, audience, targetText, confirmNotEmpty) {
  const { fs, path } = env;
  const app = plugin.app, vault = app.vault, groups = AZUR_PRIVACY.groupsRaw || {};
  const problem = azurExportFolderProblem(env, targetText);
  if (problem) throw new Error(problem);
  const target = path.resolve(String(targetText).trim());
  const markerPath = path.join(target, AZUR_EXPORT_MARKER);
  let previous = null;
  if (fs.existsSync(target)) {
    if (!fs.statSync(target).isDirectory()) throw new Error("That path is a file, not a folder.");
    if (fs.existsSync(markerPath)) {
      try { previous = JSON.parse(fs.readFileSync(markerPath, "utf8")); } catch (e) { previous = { files: [] }; }
    } else if (fs.readdirSync(target).length) {
      if (!(await confirmNotEmpty())) return null;
    }
  }

  // which notes go
  const md = vault.getMarkdownFiles();
  const notes = md.map((f) => ({ path: f.path, fm: (app.metadataCache.getFileCache(f) || {}).frontmatter || null }));
  const plan = azurExportPlan(notes, audience, groups, { skip: (p) => !isWorldPath(p) });
  const kept = new Set(plan.kept);
  const fmByPath = new Map(notes.map((n) => [n.path, n.fm]));
  const privateKeys = lbStrings(plugin.settings.privateProperties);
  const keptFor = (sourcePath) => (target2, embed) => {
    void embed;
    const dest = app.metadataCache.getFirstLinkpathDest(String(target2), sourcePath);
    return !dest || dest.extension !== "md" || kept.has(dest.path);
  };
  const out = new Map();           // relative path -> string or Buffer
  const attachments = new Map();   // path -> TFile
  let secrets = 0, links = 0;
  const wantFile = (dest) => { if (dest && dest.extension !== "md") attachments.set(dest.path, dest); };

  for (const file of md) {
    if (!kept.has(file.path)) continue;
    const raw = await vault.cachedRead(file);
    const res = azurCleanNote(raw, audience, groups, keptFor(file.path), privateKeys);
    secrets += res.secrets;
    links += res.links;
    out.set(file.path, res.text);
    for (const u of azurUsedTargets(res.text)) wantFile(app.metadataCache.getFirstLinkpathDest(u.target, file.path));
    const fm = fmByPath.get(file.path);
    const cover = fm && fm.cover_image ? coverName(fm.cover_image) : "";
    if (cover) wantFile(app.metadataCache.getFirstLinkpathDest(cover, file.path));
  }

  // canvases lose the cards of left-out notes; bases are copied as they are
  let canvases = 0, bases = 0;
  for (const file of vault.getFiles()) {
    if (file.extension === "canvas") {
      const isKeptFile = (p) => {
        const f = vault.getAbstractFileByPath(p);
        if (!f) return true;
        if (f.extension === "md") return kept.has(f.path);
        wantFile(f);
        return true;
      };
      const clean = (t) => {
        const s = azurStripSecrets(t, (aud) => azurExportCanSee(aud, undefined, audience, groups));
        secrets += s.removed;
        return azurRewriteLinks(s.text, keptFor(file.path)).text;
      };
      const res = azurFilterCanvas(await vault.read(file), isKeptFile, clean);
      if (res) { out.set(file.path, res.text); canvases++; }
    } else if (file.extension === "base") {
      out.set(file.path, await vault.read(file));
      bases++;
    }
  }
  let pictures = 0;
  for (const file of attachments.values()) {
    if (out.has(file.path)) continue;
    try { out.set(file.path, Buffer.from(await vault.readBinary(file))); pictures++; } catch (e) { console.error("Lorebook export: could not read " + file.path, e); }
  }

  // the plugin, so the players get the same look
  const id = plugin.manifest.id;
  const pluginDir = (plugin.manifest.dir || (vault.configDir + "/plugins/" + id)).replace(/\\/g, "/");
  const pluginOut = ".obsidian/plugins/" + id + "/";
  for (const name of ["main.js", "manifest.json", "styles.css"]) {
    try { out.set(pluginOut + name, await vault.adapter.read(pluginDir + "/" + name)); } catch (e) { if (name !== "styles.css") throw new Error("Could not read the plugin file " + name + "."); }
  }

  // write: first remove what the last export wrote, then the new files
  const resolveOut = (rel) => {
    const p = path.resolve(target, ...rel.split("/"));
    if (p !== target && !p.startsWith(target + path.sep)) throw new Error("Unsafe path in the export: " + rel);
    return p;
  };
  const prune = (file) => {
    let dir = path.dirname(file);
    while (dir.length > target.length && dir.startsWith(target)) {
      try { if (fs.readdirSync(dir).length) break; fs.rmdirSync(dir); } catch (e) { break; }
      dir = path.dirname(dir);
    }
  };
  if (previous && Array.isArray(previous.files)) {
    for (const rel of previous.files) {
      if (typeof rel !== "string" || out.has(rel)) continue;
      try { const p = resolveOut(rel); if (fs.existsSync(p)) { fs.unlinkSync(p); prune(p); } } catch (e) { /* leave it */ }
    }
  }
  fs.mkdirSync(target, { recursive: true });
  for (const [rel, data] of out) {
    const p = resolveOut(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  }
  // settings of the world and the look, never the personal ones (no name, no Spotify login, no groups)
  const world = {};
  for (const k of AZUR_EXPORT_WORLD_KEYS) if (plugin.settings[k] !== undefined) world[k] = plugin.settings[k];
  const dataPath = resolveOut(pluginOut + "data.json");
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(dataPath, "utf8")) || {}; } catch (e) { existing = {}; }
  fs.writeFileSync(dataPath, JSON.stringify(Object.assign(existing, world), null, 2));
  const listPath = resolveOut(".obsidian/community-plugins.json");
  let enabled = [];
  try { enabled = JSON.parse(fs.readFileSync(listPath, "utf8")); } catch (e) { enabled = []; }
  if (!Array.isArray(enabled)) enabled = [];
  if (!enabled.includes(id)) enabled.push(id);
  fs.writeFileSync(listPath, JSON.stringify(enabled));
  const files = Array.from(out.keys()).concat([pluginOut + "data.json", ".obsidian/community-plugins.json"]);
  fs.writeFileSync(markerPath, JSON.stringify({ lorebookExport: 1, audience: audience.label, date: new Date().toISOString(), files: files.filter((f) => f !== ".obsidian/community-plugins.json" && f !== pluginOut + "data.json") }, null, 2));
  return { target, notes: plan.kept.length, left: plan.left.length, secrets, links, pictures, canvases, bases, audience: audience.label };
}

function azurExportSetup(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice } = obsidian;
  const app = plugin.app;

  class ReportModal extends Modal {
    constructor(a, report) { super(a); this.report = report; }
    onOpen() {
      const r = this.report, el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal");
      el.createEl("h2", { text: "Export done" });
      const ul = el.createEl("ul", { cls: "azur-export-report" });
      ul.createEl("li", { text: r.notes + (r.notes === 1 ? " note" : " notes") + " exported for " + r.audience });
      ul.createEl("li", { text: r.left + (r.left === 1 ? " note" : " notes") + " left out" });
      ul.createEl("li", { text: r.secrets + (r.secrets === 1 ? " secret" : " secrets") + " removed" });
      ul.createEl("li", { text: r.pictures + (r.pictures === 1 ? " picture or file" : " pictures and files") + " copied" });
      if (r.canvases || r.bases) ul.createEl("li", { text: r.canvases + " canvas and " + r.bases + " base files copied" });
      el.createDiv({ cls: "azur-privacy-note", text: r.target });
      el.createDiv({ cls: "azur-privacy-note", text: "Open this folder as a vault in Obsidian. The first time, Obsidian asks to turn on community plugins; the Lorebook plugin is already in the folder." });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const ok = bar.createEl("button", { cls: "mod-cta", text: "Close", attr: { type: "button" } });
      ok.addEventListener("click", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }

  class SureModal extends Modal {
    constructor(a, folder, done) { super(a); this.folder = folder; this.done = done; this.answered = false; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal");
      el.createEl("h2", { text: "This folder is not empty" });
      el.createDiv({ cls: "azur-privacy-note", text: this.folder });
      el.createDiv({ text: "It was not made by an earlier Lorebook export. The export adds its files here and replaces files with the same names. Nothing else is deleted." });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const yes = bar.createEl("button", { cls: "mod-warning", text: "Export here", attr: { type: "button" } });
      const no = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      yes.addEventListener("click", () => { this.answered = true; this.done(true); this.close(); });
      no.addEventListener("click", () => this.close());
    }
    onClose() { if (!this.answered) this.done(false); this.contentEl.empty(); }
  }

  class ExportModal extends Modal {
    constructor(a, env) { super(a); this.env = env; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal");
      el.createEl("h2", { text: "Export for a group" });
      el.createDiv({ cls: "azur-privacy-note", text: "Makes a vault folder for your players. It holds only the notes they may see, without the secrets meant for others, and the Lorebook plugin." });
      const groups = AZUR_PRIVACY.groupsRaw || {};
      const choices = Object.keys(groups).map((g) => ({ type: "group", name: g, text: g + " (group)" }))
        .concat(azurKnownPeople(plugin).map((p) => ({ type: "person", name: p, text: p })));
      if (!choices.length) { el.createDiv({ cls: "azur-audience-empty", text: "There are no groups yet. Add them in the Lorebook settings, under Privacy." }); return; }
      const row = el.createDiv({ cls: "azur-privacy-row" });
      row.createSpan({ text: "Export for" });
      const select = row.createEl("select", { cls: "dropdown azur-export-audience" });
      choices.forEach((c, i) => select.createEl("option", { value: String(i), text: c.text }));
      const row2 = el.createDiv({ cls: "azur-privacy-row" });
      row2.createSpan({ text: "Folder" });
      const folder = row2.createEl("input", { type: "text", cls: "azur-export-folder", attr: { placeholder: "A folder outside this vault" } });
      folder.value = plugin.settings.exportFolder || "";
      const status = el.createDiv({ cls: "azur-privacy-note azur-export-status" });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const go = bar.createEl("button", { cls: "mod-cta", text: "Export", attr: { type: "button" } });
      const cancel = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      go.addEventListener("click", async () => {
        const choice = choices[Number(select.value)];
        const bad = azurExportFolderProblem(this.env, folder.value);
        if (bad) { status.setText(bad); return; }
        go.disabled = true;
        status.setText("Exporting…");
        try {
          plugin.settings.exportFolder = folder.value.trim();
          await plugin.saveSettings();
          const report = await azurRunExport(plugin, this.env, azurExportAudience(choice, groups), folder.value,
            () => new Promise((resolve) => new SureModal(app, folder.value, resolve).open()));
          if (!report) { go.disabled = false; status.setText("Cancelled."); return; }
          this.close();
          new ReportModal(app, report).open();
        } catch (e) {
          console.error("Lorebook export failed", e);
          go.disabled = false;
          status.setText("Could not export: " + (e && e.message ? e.message : e));
        }
      });
    }
    onClose() { this.contentEl.empty(); }
  }

  plugin.addCommand({
    id: "export-for-group",
    name: "Export for a group…",
    callback: () => {
      const env = azurExportEnv(plugin);
      if (!env) { new Notice("Export needs Obsidian on a computer."); return; }
      new ExportModal(app, env).open();
    },
  });
  plugin.azurExport = { run: (audience, folder, confirm) => azurRunExport(plugin, azurExportEnv(plugin), audience, folder, confirm || (async () => true)) };
  plugin.register(() => { delete plugin.azurExport; });
}

module.exports = class LorebookPlugin extends Plugin {
  async loadSettings() {
    const saved = (await this.loadData()) || {};
    const defaults = LOREBOOK_DEFAULT_SETTINGS;
    this.settings = Object.assign({}, defaults, saved);
    AZUR_COVER_SYNC = this.settings.coverSync !== false;
    this.settings.entryFolders = Object.assign({}, defaults.entryFolders, saved.entryFolders || {});
    if (!this.settings.songCache || typeof this.settings.songCache !== "object") this.settings.songCache = {};
    // Lists fall back to a fresh copy of the default when the saved value is missing or malformed.
    const list = (key, valid) => {
      const v = this.settings[key];
      this.settings[key] = Array.isArray(v) && valid(lbStrings(v)) ? lbStrings(v) : defaults[key].slice();
    };
    list("entryTypes", (l) => l.length > 0);
    list("excludedFolders", () => true);
    list("months", (l) => l.length === 12);
    list("dateKeys", () => true);
    this.settings.calendar = azurCalendar.clean(this.settings.calendar);
    this.settings.monthsEnabled = this.settings.monthsEnabled !== false;
    this.settings.extraRelations = lbCleanRelations(this.settings.extraRelations) || {};
    if (typeof this.settings.worldName !== "string") this.settings.worldName = "";
    this.settings.groups = azurParseGroups(JSON.stringify(this.settings.groups && typeof this.settings.groups === "object" ? this.settings.groups : {})) || {};
    this.settings.privateProperties = lbStrings(this.settings.privateProperties);
    if (typeof this.settings.exportFolder !== "string") this.settings.exportFolder = "";
    lorebookApplyConfig(this.settings);
  }

  /** Rebuild the run-time configuration from the settings and redraw what depends on it. */
  applyConfig() {
    lorebookApplyConfig(this.settings);
    if (typeof this.refreshTies === "function") this.refreshTies();
    if (typeof this.refreshWorldDates === "function") this.refreshWorldDates();
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async onload() {
    this.timers = new Map();
    await this.loadSettings();
    azurHubSetup(this);
    try { azurPrivacySetup(this); } catch (e) { console.error("Lorebook: privacy failed to start", e); }
    try { azurFocusSetup(this); } catch (e) { console.error("Azur: focus helper failed to start", e); }
    this.addSettingTab(azurMakeSettingTab(this));

    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.schedule(file))
    );
    this.registerEvent(
      this.app.vault.on("rename", (file) => this.schedule(file))
    );

    // Visual tagging of open notes (no file writes).
    this.app.workspace.onLayoutReady(() => this.retagAll());
    this.registerEvent(this.app.workspace.on("file-open", () => this.retagAll()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.retagAll()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.retagAll()));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.retagFile(file))
    );

    // Round 3 features: display only, they never write to note files.
    if (this.settings.ties !== false) try { azurTies(this); } catch (e) { console.error("Lorebook: azurTies failed to start", e); }
    try { azurAudit(this); } catch (e) { console.error("Lorebook: azurAudit failed to start", e); }
    if (this.settings.coverShape !== false) try { azurCoverShape(this); } catch (e) { console.error("Lorebook: azurCoverShape failed to start", e); }
    if (this.settings.worldDates !== false) try { azurWorldDates(this); } catch (e) { console.error("Lorebook: azurWorldDates failed to start", e); }
    if (this.settings.explorerMarks !== false) try { azurExplorerMarks(this); } catch (e) { console.error("Lorebook: azurExplorerMarks failed to start", e); }
    if (this.settings.contents !== false) try { azurMarginContents(this); } catch (e) { console.error("Lorebook: azurMarginContents failed to start", e); }
    if (this.settings.foldProperties !== false) try { azurFoldProperties(this); } catch (e) { console.error("Lorebook: azurFoldProperties failed to start", e); }
    try { azurColours(this); } catch (e) { console.error("Lorebook: azurColours failed to start", e); }
    try { azurSpotify(this); } catch (e) { console.error("Lorebook: azurSpotify failed to start", e); }
    if (this.settings.relations !== false) try { azurRelations(this); } catch (e) { console.error("Lorebook: azurRelations failed to start", e); }
    if (this.settings.mentions !== false) try { azurMentions(this); } catch (e) { console.error("Lorebook: azurMentions failed to start", e); }
    if (this.settings.timeline !== false) try { azurTimeline(this); } catch (e) { console.error("Lorebook: azurTimeline failed to start", e); }
    if (this.settings.factionChart !== false) try { azurFactions(this); } catch (e) { console.error("Lorebook: azurFactions failed to start", e); }
    if (this.settings.locationTree !== false) try { azurLocations(this); } catch (e) { console.error("Lorebook: azurLocations failed to start", e); }
    if (this.settings.worldStats !== false) try { azurWorldStats(this); } catch (e) { console.error("Lorebook: azurWorldStats failed to start", e); }
    if (this.settings.dictionary !== false) try { azurDictionary(this); } catch (e) { console.error("Lorebook: azurDictionary failed to start", e); }
    if (this.settings.manuscripts !== false) try { azurManuscript(this); } catch (e) { console.error("Lorebook: azurManuscript failed to start", e); }
    if (this.settings.storyThreads !== false) azurStoryThreads(this);
    if (this.settings.livingAtlas !== false) azurLivingAtlas(this);
    if (this.settings.familyTree !== false) try { azurFamily(this); } catch (e) { console.error("Lorebook: azurFamily failed to start", e); }
    try { azurBoards(this); } catch (e) { console.error("Lorebook: azurBoards failed to start", e); }
    if (this.settings.worldGraph !== false) try { azurWorldGraph(this); } catch (e) { console.error("Lorebook: azurWorldGraph failed to start", e); }
    if (this.settings.hoverCard !== false) try { azurHoverCard(this); } catch (e) { console.error("Lorebook: azurHoverCard failed to start", e); }
    try { azurFolio(this); } catch (e) { console.error("Lorebook: azurFolio failed to start", e); }
    try { azurRadio(this); } catch (e) { console.error("Lorebook: azurRadio failed to start", e); }
    try { azurSetupVaultCommand(this); } catch (e) { console.error("Lorebook: setup command failed to start", e); }
    try { azurNewEntry(this); } catch (e) { console.error("Lorebook: azurNewEntry failed to start", e); }
    try { azurWanted(this); } catch (e) { console.error("Lorebook: azurWanted failed to start", e); }
    try { azurDateCalculator(this); } catch (e) { console.error("Lorebook: azurDateCalculator failed to start", e); }

    this.addCommand({
      id: "refresh-record",
      name: "Refresh this note's record block",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) this.refresh(file, true);
        return true;
      },
    });
    this.addCommand({
      id: "refresh-all-records",
      name: "Refresh record blocks in all notes",
      callback: async () => {
        let changed = 0;
        for (const file of this.app.vault.getMarkdownFiles()) {
          if (await this.refresh(file, false)) changed++;
        }
        new Notice(`Lorebook: updated ${changed} note${changed === 1 ? "" : "s"}.`);
      },
    });
    try { azurExportSetup(this); } catch (e) { console.error("Lorebook: export failed to start", e); }
    try { azurHub(this); } catch (e) { console.error("Lorebook: menu failed to start", e); }
  }

  onunload() {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const el = leaf.view && leaf.view.containerEl;
      if (el && el.classList) clearTagClasses(el);
    }
  }

  /** Re-tag every open markdown leaf. */
  retagAll() {
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        applyTags(leaf, this.app);
      }
    } catch (e) {
      console.error("Lorebook tagging failed", e);
    }
  }

  /** Re-tag only the leaves that show this file. */
  retagFile(file) {
    if (!(file instanceof TFile)) return;
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view;
        if (view && view.file && view.file.path === file.path) applyTags(leaf, this.app);
      }
    } catch (e) {
      console.error("Lorebook tagging failed for", file.path, e);
    }
  }

  schedule(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    const pending = this.timers.get(file.path);
    if (pending) clearTimeout(pending);
    this.timers.set(
      file.path,
      setTimeout(() => {
        this.timers.delete(file.path);
        this.refresh(file, false);
      }, DEBOUNCE_MS)
    );
  }

  /** Rewrites the file only if the block would actually change. Returns true if it did. */
  async refresh(file, announce) {
    try {
      const current = await this.app.vault.read(file);
      const next = rebuild(current, file.basename);
      if (next === current) {
        if (announce) new Notice("Lorebook: already up to date.");
        return false;
      }
      // Safety stop: if rebuilding the result would change it again, the block is
      // not stable and writing it would loop forever.
      if (rebuild(next, file.basename) !== next) {
        console.warn("Lorebook: block is not stable for", file.path, "- skipped");
        return false;
      }
      await this.app.vault.process(file, (text) => rebuild(text, file.basename));
      if (announce) new Notice("Lorebook: block updated.");
      return true;
    } catch (e) {
      console.error("Lorebook record failed for", file.path, e);
      return false;
    }
  }
};

// Pure text helpers, exposed for test/smoke.js.
module.exports.calendarHelpers = Object.assign({}, azurCalendar, { auditDays: azurAuditCalendarDays, calculator: azurDateCalculator.helpers });
module.exports.editorHelpers = { applySongs, applySummary, readSongs, readSummary, applyFrontmatter, azurTieTidyText, readFrontmatter };

// Pure view helpers (relations wheel, mentions, timeline, faction chart), exposed for test/smoke.js.
module.exports.viewHelpers = {
  relationKind: azurRelations.helpers.relationKind,
  findMention: azurMentions.helpers.findMention,
  parseWorldDate: azurTimeline.helpers.parseWorldDate,
  parseRankTable: azurFactions.helpers.parseRankTable,
};

// Pure view helpers for the family and location trees, exposed for test/smoke.js.
module.exports.familyHelpers = azurFamily.helpers;
module.exports.timelineHelpers = azurTimeline.helpers;
module.exports.statsHelpers = azurWorldStats.helpers;
module.exports.boardHelpers = azurBoards.helpers;
module.exports.worldGraphHelpers = azurWorldGraph.helpers;
module.exports.focusHelpers = { parse: azurParseFocus, format: azurFormatFocus, crop: azurCropBox };
module.exports.wantedHelpers = azurWanted.helpers;
module.exports.folioHelpers = azurFolio.helpers;
module.exports.locationHelpers = azurLocations.helpers;
module.exports.manuscriptHelpers = azurManuscript.helpers;
module.exports.manuscriptSetup = azurManuscript;
module.exports.dictionaryHelpers = Object.assign({}, azurDictionary.helpers, { defaultSchema: AZUR_DEFAULT_SCHEMA, entrySchema: azurEntrySchema });

module.exports.worldHelpers = {
  graph: azurLoreGraph, graphFor: azurLoreGraphFor, continuityIssues: azurContinuityIssues,
  storyModel: azurStoryModel, atlasPins: azurAtlasPins,
};

// Pure privacy and export helpers, exposed for test/smoke.js.
module.exports.privacyHelpers = {
  canSee: azurCanSee, audienceList: azurAudienceList, audienceHas: azurAudienceHas, normGroups: azurNormGroups, secretAudience: azurSecretAudience,
  stripSecrets: azurStripSecrets, rewriteLinks: azurRewriteLinks, rewriteFrontmatter: azurRewriteFrontmatter, cleanNote: azurCleanNote,
  exportAudience: azurExportAudience, exportCanSee: azurExportCanSee, exportPlan: azurExportPlan, usedTargets: azurUsedTargets,
  filterCanvas: azurFilterCanvas, parseGroups: azurParseGroups, groupsText: azurGroupsText, state: AZUR_PRIVACY, pathVisible: azurPathVisible,
  basesPick: azurBasesPick, basesVerdicts: azurBasesVerdicts,
};

// Pure radio helpers, exposed for test/smoke.js.
module.exports.radioHelpers = {
  radioParseSongs, radioShuffle, radioBuildQueue, radioMakeRng, radioFormatTime,
  radioTruncate, radioExcluded, radioCategory, radioHeight, radioEmbedUrl, radioPublicUrl,
  radioPkceVerifier, radioPkceChallenge, radioSpotifyUri, radioBuildPlayBody, radioParseApiReason,
};

// Story Threads derives both views from the same path-resolved Lorebook graph.
function azurStoryModel(graph, path) {
  const entry = graph.byPath.get(path) || null;
  const model = {
    kind: "unsupported", entry,
    causes: [], consequences: [], cast: [], factions: [], locations: [], relatedEvents: [],
  };
  if (!entry?.type) return model;

  const unique = (records) => {
    const seen = new Set();
    return records.filter((record) => {
      if (seen.has(record.path)) return false;
      seen.add(record.path);
      return true;
    });
  };
  if (azurIsHistoricalEvent(entry)) {
    model.kind = "event";
    model.causes = azurCausalEvents(graph, path, "causes").filter((record) => record.path !== path);
    model.consequences = azurCausalEvents(graph, path, "consequences").filter((record) => record.path !== path);
    model.cast = unique(graph.outgoing(path, "participants"));
    model.factions = unique(graph.outgoing(path, "factions_involved"));
    model.locations = unique(graph.outgoing(path, "associated_locations"));
  } else {
    model.kind = "entry";
    const incoming = ["participants", "factions_involved", "associated_locations", "caused_by", "led_to"]
      .flatMap((key) => graph.incoming(path, key));
    model.relatedEvents = unique(incoming.filter(azurIsHistoricalEvent))
      .map((record) => ({ record, ordinal: azurLoreDate(record.fm.start)?.ordinal ?? Infinity }))
      .sort((a, b) => a.ordinal - b.ordinal || a.record.name.localeCompare(b.record.name) || a.record.path.localeCompare(b.record.path))
      .map(({ record }) => record);
  }
  return model;
}

function azurStoryThreads(plugin) {
  const { ItemView, MarkdownView, Keymap, debounce } = require("obsidian");
  const { workspace, vault, metadataCache } = plugin.app;
  const viewType = "azur-story-threads";
  const icon = "git-branch";

  const isMarkdown = (file) => file instanceof TFile && file.extension === "md";
  const activeMarkdown = () => workspace.getActiveViewOfType(MarkdownView);
  const eventDate = (record) => {
    const start = azurLoreDate(record.fm.start), end = azurLoreDate(record.fm.end);
    if (!start) return "Undated";
    return end && end.ordinal > start.ordinal ? `${azurLoreDateText(start)} – ${azurLoreDateText(end)}` : azurLoreDateText(start);
  };

  class StoryThreadsView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = null;
      this.renderSoon = debounce(() => this.render(), 150, true);
    }

    getViewType() { return viewType; }
    getDisplayText() { return "Story threads"; }
    getIcon() { return icon; }
    getState() { return { path: this.file?.path ?? null }; }

    async setState(state, result) {
      await super.setState(state, result);
      if (state?.path) this.setFile(vault.getAbstractFileByPath(state.path));
    }

    async onOpen() {
      this.contentEl.addClass("azur-story-view");
      this.registerEvent(workspace.on("active-leaf-change", (leaf) => this.follow(leaf?.view)));
      this.registerEvent(workspace.on("file-open", () => this.follow(activeMarkdown())));
      this.registerEvent(metadataCache.on("changed", () => this.renderSoon()));
      this.registerEvent(vault.on("rename", () => this.renderSoon()));
      this.registerEvent(vault.on("delete", (file) => {
        if (file === this.file) this.setFile(null);
        else this.renderSoon();
      }));
      if (!this.file && isMarkdown(activeMarkdown()?.file)) this.file = activeMarkdown().file;
      this.render();
    }

    async onClose() {
      this.renderSoon.cancel();
    }

    follow(view) {
      if (view instanceof MarkdownView) this.setFile(view.file);
    }

    setFile(file) {
      const next = isMarkdown(file) ? file : null;
      if (next === this.file) return;
      this.file = next;
      this.renderSoon.cancel();
      this.render();
    }

    openNote(record, event) {
      const file = vault.getAbstractFileByPath(record.path);
      if (!isMarkdown(file)) return;
      const recent = workspace.getMostRecentLeaf();
      const leaf = !Keymap.isModEvent(event) && recent?.view instanceof MarkdownView ? recent : workspace.getLeaf("tab");
      return leaf.openFile(file, { active: true }).catch((error) => console.error("Lorebook Story threads: open note failed", error));
    }

    addGroup(root, title, records, focused, empty) {
      const section = root.createEl("section", { cls: "azur-story-group" });
      section.createEl("h3", { cls: "azur-story-group-title", text: title });
      if (!records.length) {
        section.createEl("p", { cls: "azur-story-empty", text: empty });
        return null;
      }
      const list = section.createEl("ul", { cls: "azur-story-list" });
      let focusTarget = null;
      for (const record of records) {
        const row = list.createEl("li").createEl("button", {
          cls: "azur-story-link",
          attr: { type: "button", title: record.path, "data-azur-story-group": title, "data-azur-story-path": record.path },
        });
        row.createSpan({ cls: "azur-story-name", text: record.name });
        if (azurIsHistoricalEvent(record)) row.createSpan({ cls: "azur-story-date", text: eventDate(record) });
        row.addEventListener("click", (event) => this.openNote(record, event));
        if (focused?.azurStoryGroup === title && focused.azurStoryPath === record.path) focusTarget = row;
      }
      return focusTarget;
    }

    render() {
      const root = this.contentEl;
      const active = root.ownerDocument.activeElement;
      const focused = root.contains(active) ? active.dataset : null;
      root.empty();
      const header = root.createEl("header", { cls: "azur-story-head" });
      if (!this.file) {
        header.createEl("h2", { cls: "azur-story-title", text: "No note selected" });
        root.createEl("p", { cls: "azur-story-empty", text: "Open a Lorebook note to see its story threads." });
        return;
      }

      const model = azurStoryModel(azurLoreGraphFor(plugin, this.file), this.file.path);
      const label = model.kind === "event" ? "Historical event" : model.entry?.category || model.entry?.type || "Outside Lorebook";
      header.createDiv({ cls: "azur-story-label", text: label });
      header.createEl("h2", { cls: "azur-story-title", text: model.entry?.name ?? this.file.basename });
      if (model.kind === "event") header.createDiv({ cls: "azur-story-date", text: eventDate(model.entry) });

      let focusTarget = null;
      if (model.kind === "unsupported") {
        root.createEl("p", { cls: "azur-story-empty", text: "This note isn’t part of the Lorebook. Open an event or a related entry to see its story threads." });
      } else if (model.kind === "entry") {
        focusTarget = this.addGroup(root, "Related events", model.relatedEvents, focused, "No historical events link to this entry yet.");
      } else {
        const groups = [
          ["Causes", model.causes], ["Consequences", model.consequences], ["Cast", model.cast],
          ["Factions", model.factions], ["Locations", model.locations],
        ];
        let hasThreads = false;
        for (const [title, records] of groups) {
          if (!records.length) continue;
          hasThreads = true;
          const row = this.addGroup(root, title, records, focused);
          if (row) focusTarget = row;
        }
        if (!hasThreads) root.createEl("p", { cls: "azur-story-empty", text: "No causes, consequences, cast, factions or locations are linked to this event yet." });
      }
      focusTarget?.focus({ preventScroll: true });
    }
  }

  const open = async (file) => {
    try {
      let leaf = workspace.getLeavesOfType(viewType)[0];
      const source = file ?? activeMarkdown()?.file ?? (!leaf ? workspace.getActiveFile() : null);
      if (!leaf) {
        leaf = workspace.getRightLeaf(false) || workspace.getLeaf("tab");
        await leaf.setViewState({ type: viewType, active: false, state: { path: isMarkdown(source) ? source.path : null } });
      }
      await workspace.revealLeaf(leaf);
      if (isMarkdown(source) && leaf.view instanceof StoryThreadsView) leaf.view.setFile(source);
    } catch (error) {
      console.error("Lorebook Story threads: open view failed", error);
    }
  };

  plugin.registerView(viewType, (leaf) => new StoryThreadsView(leaf));
  plugin.addCommand({ id: "open-story-threads", name: "Open story threads", callback: () => open() });
  plugin.registerEvent(workspace.on("file-menu", (menu, file) => {
    if (!isMarkdown(file) || !azurLorePathInScope(plugin, file, file.path) || !azurIsEntryFm(metadataCache.getFileCache(file)?.frontmatter)) return;
    menu.addItem((item) => item.setTitle("Story threads").setIcon(icon).onClick(() => open(file)));
  }));
}

// ---------- Living Atlas: offline maps and scoped location pins ----------

function azurAtlasCoordinate(value) {
  if (typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function azurAtlasCompare(a, b) {
  return a.name.localeCompare(b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function azurAtlasPins(graph, mapPath) {
  const pins = [];
  const seen = new Set();
  for (const record of graph.incoming(mapPath, "atlas_map")) {
    if (!azurIsLoreLocation(record) || seen.has(record.path)) continue;
    const x = azurAtlasCoordinate(record.fm.atlas_x);
    const y = azurAtlasCoordinate(record.fm.atlas_y);
    if (x === null || y === null) continue;
    pins.push({ path: record.path, name: record.name, x, y });
    seen.add(record.path);
  }
  return pins.sort(azurAtlasCompare);
}

function azurLivingAtlas(plugin) {
  const { ItemView, MarkdownView, Keymap, Modal, FuzzySuggestModal, normalizePath, TFolder } = require("obsidian");
  const { workspace, metadataCache, vault, fileManager } = plugin.app;
  const VIEW_TYPE = "azur-living-atlas";
  const isMap = (record) => !!record?.fm && Object.prototype.hasOwnProperty.call(record.fm, "atlas_image");
  const imageExtensions = new Set(["apng", "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"]);
  const zoomLevels = [1, 1.5, 2, 3, 4];
  const validName = (name) => !!name && !/[\\/:*?"<>|#^[\]\x00-\x1f]/.test(name) && !/[. ]$/.test(name);
  const isImage = (file) => file instanceof TFile && imageExtensions.has(file.extension.toLowerCase());

  function mapAsset(map) {
    const raw = map.fm.atlas_image;
    const match = typeof raw === "string" && /^!?\[\[([^\r\n]+)\]\]$/.exec(raw.trim());
    const target = match ? match[1].split("|", 1)[0].trim() : "";
    if (!target || /^[a-z][a-z0-9+.-]*:|^[/\\]|[\[\]]/i.test(target)) {
      return { problem: "This map has no usable image. Open its map note and link a vault image, or create a new map." };
    }
    const file = metadataCache.getFirstLinkpathDest(target, map.path);
    if (!(file instanceof TFile)) {
      return { problem: "The linked image is missing. Open the map note and link to an available vault image." };
    }
    if (!isImage(file)) {
      return { problem: "The linked file is not a supported map image. Link to an SVG, PNG, or other browser image." };
    }
    return { url: vault.getResourcePath(file), path: file.path };
  }

  function labelControl(parent, text, tag, attr) {
    const label = parent.createEl("label", { cls: "azur-atlas-field" });
    label.createSpan({ text, cls: "azur-atlas-label" });
    return label.createEl(tag, { attr });
  }

  function action(parent, text, key, callback, cls = "") {
    const el = parent.createEl("button", { text, cls, attr: { type: "button", "data-atlas-focus": key } });
    el.addEventListener("click", callback);
    return el;
  }

  const setPosition = (element, x, y) => {
    element.style.left = `${x}%`;
    element.style.top = `${y}%`;
  };

  class MapImagePicker extends FuzzySuggestModal {
    constructor(select) {
      super(plugin.app);
      this.select = select;
      // Demo scope isolates map and location notes, not their image attachments.
      this.images = vault.getFiles().filter((file) => isImage(file) && validName(file.name));
      this.setPlaceholder("Search images by name or folder");
    }
    getItems() { return this.images; }
    getItemText(file) { return file.path; }
    onChooseItem(file) { this.select(file); }
  }

  class NewMapModal extends Modal {
    constructor(atlas) {
      super(plugin.app);
      this.atlas = atlas;
      const imageFolder = normalizePath(azurOutputFolder(plugin.settings, "picturesFolder", "Images"));
      this.imageFolder = imageFolder === "/" ? "" : imageFolder;
      this.image = null;
      this.upload = null;
      this.saving = false;
    }

    onOpen() {
      this.setTitle("New map");
      const root = this.contentEl;
      root.addClass("azur-atlas-create");
      root.createEl("p", { text: `Choose a map image. Your new map will be saved in ${LOREBOOK_ATLAS_FOLDER} and open in the Atlas.` });
      this.name = labelControl(root, "Map name", "input", { type: "text", placeholder: "e.g. Northern Coast" });
      this.name.addEventListener("input", () => this.updateForm());
      const image = root.createDiv({ cls: "azur-atlas-create-image" });
      image.createEl("h3", { text: "Map image" });
      this.chosen = image.createEl("p", { attr: { role: "status" } });
      const fileInput = image.createEl("input", { attr: { type: "file", accept: [...imageExtensions].map((ext) => "." + ext).join(","), hidden: "" } });
      fileInput.addEventListener("change", () => {
        const upload = fileInput.files?.[0];
        fileInput.value = "";
        if (!upload) return;
        const ext = upload.name.split(".").pop().toLowerCase();
        if (!imageExtensions.has(ext)) {
          this.error.textContent = "Choose an image such as a JPEG, PNG, WebP or SVG.";
          return;
        }
        this.selectImage(null, upload);
      });
      const choices = image.createDiv({ cls: "azur-atlas-create-actions" });
      this.pick = action(choices, "Choose vault image", "choose-map-image",
        () => new MapImagePicker((file) => this.selectImage(file, null)).open());
      this.import = action(choices, "Import image", "import-map-image", () => fileInput.click());
      this.error = root.createEl("p", { cls: "azur-atlas-editor-error", attr: { role: "alert" } });
      const actions = root.createDiv({ cls: "azur-atlas-create-actions" });
      this.cancel = action(actions, "Cancel", "cancel-map", () => this.close());
      this.create = action(actions, "Create map", "create-map", () => this.save(), "mod-cta");
      this.name.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing && !this.create.disabled) {
          event.preventDefault();
          void this.save();
        }
      });
      this.updateForm();
      this.name.focus();
    }

    selectImage(file, upload) {
      this.image = file;
      this.upload = upload;
      const suggestion = file?.basename || upload.name.replace(/\.[^.]+$/, "");
      if (!this.name.value.trim() && validName(suggestion)) this.name.value = suggestion;
      this.updateForm();
    }

    updateForm() {
      this.error.textContent = "";
      this.chosen.textContent = this.image?.path
        || (this.upload ? `${this.upload.name} · copied to ${this.imageFolder || "the vault root"} on create` : "No image selected");
      this.create.disabled = this.saving || !(this.image || this.upload) || !this.name.value.trim();
      this.name.disabled = this.cancel.disabled = this.pick.disabled = this.import.disabled = this.saving;
      this.create.textContent = this.saving ? "Creating map…" : "Create map";
    }

    async save() {
      if (this.create.disabled) return;
      const name = this.name.value.trim();
      if (!validName(name)) {
        this.error.textContent = "Use a map name without slashes, brackets or other filename punctuation.";
        this.name.focus();
        return;
      }
      const path = `${LOREBOOK_ATLAS_FOLDER}/${name}.md`;
      if (!azurLorePathInScope(plugin, null, path)) {
        this.error.textContent = `${LOREBOOK_ATLAS_FOLDER} is excluded. Remove it from Excluded folders in Lorebook settings to create maps.`;
        return;
      }
      if (vault.getAbstractFileByPath(path)) {
        this.error.textContent = "A note already has this name in the destination folder. Choose another name.";
        this.name.focus();
        return;
      }
      this.saving = true;
      this.updateForm();
      let imported, map;
      const ensureFolder = async (folder, label) => {
        if (!folder || vault.getAbstractFileByPath(folder) instanceof TFolder) return;
        const failures = [];
        await azurEnsureFolder(vault, folder, { foldersCreated: [] }, failures);
        if (failures.length || !(vault.getAbstractFileByPath(folder) instanceof TFolder)) {
          throw new Error(`The ${label} folder “${folder}” is not available.`);
        }
      };
      try {
        await ensureFolder(LOREBOOK_ATLAS_FOLDER, "map");
        if (this.upload) {
          await ensureFolder(this.imageFolder, "image");
          const imagePrefix = this.imageFolder ? this.imageFolder + "/" : "";
          const ext = this.upload.name.split(".").pop().toLowerCase();
          let imagePath = `${imagePrefix}${name} - map.${ext}`;
          for (let n = 2; vault.getAbstractFileByPath(imagePath); n++) {
            imagePath = `${imagePrefix}${name} - map ${n}.${ext}`;
          }
          imported = await vault.createBinary(imagePath, await this.upload.arrayBuffer());
        }
        const image = imported || this.image;
        if (!isImage(image) || vault.getAbstractFileByPath(image.path) !== image) {
          throw new Error("Choose an image that is still in the vault.");
        }
        const target = metadataCache.fileToLinktext(image, path, false);
        const asset = JSON.stringify(`[[${target}]]`);
        map = await vault.create(path, `---\natlas_image: ${asset}\n---\n\n# ${name}\n\n\`\`\`lorebook-atlas\n\`\`\`\n\n![[${target}]]\n`);
      } catch (error) {
        this.saving = false;
        if (imported && !map) {
          try { await vault.delete(imported); }
          catch (cleanup) { console.error("Lorebook Atlas: could not remove unused imported image", cleanup); }
        }
        this.updateForm();
        this.error.textContent = error.message || "Could not create the map.";
        return;
      }
      this.close();
      this.atlas.showFrom(null, false, map.path);
    }
  }

  class LivingAtlasView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.sourceFile = null;
      this.mapPath = "";
      this.selectedPath = "";
      this.draft = null;
      this.saving = false;
      this.opened = false;
      this.refreshTimer = null;
      this.pendingMap = "";
      this.camera = { step: 0, left: 0, top: 0 };
      this.placeQuery = "";
    }

    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Living Atlas"; }
    getIcon() { return "map"; }

    getState() {
      return { sourcePath: this.sourceFile?.path, mapPath: this.mapPath, selectedPath: this.selectedPath };
    }

    async setState(state, result) {
      await super.setState(state, result);
      this.sourceFile = state?.sourcePath ? vault.getAbstractFileByPath(state.sourcePath) : null;
      this.mapPath = state?.mapPath || "";
      this.selectedPath = state?.selectedPath || "";
      this.refresh();
    }

    async onOpen() {
      this.opened = true;
      this.contentEl.addClass("azur-atlas");
      const refreshSoon = () => {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => this.refresh(), 150);
      };
      this.registerEvent(metadataCache.on("changed", refreshSoon));
      this.registerEvent(metadataCache.on("resolved", refreshSoon));
      this.registerEvent(vault.on("create", refreshSoon));
      this.registerEvent(vault.on("modify", (file) => {
        if (file.path === this.asset?.path) refreshSoon();
      }));
      this.registerEvent(vault.on("delete", refreshSoon));
      this.registerEvent(vault.on("rename", (file, oldPath) => {
        if (this.mapPath === oldPath) this.mapPath = file.path;
        if (this.selectedPath === oldPath) this.selectedPath = file.path;
        if (this.draft?.path === oldPath) this.draft.path = file.path;
        refreshSoon();
      }));
      this.refresh();
    }

    async onClose() {
      this.opened = false;
      clearTimeout(this.refreshTimer);
      this.image = null;
      this.contentEl.empty();
    }

    showFrom(sourceFile, edit, pendingMap = "") {
      if (this.saving) {
        new Notice("Wait for the current atlas pin to finish saving.");
        return;
      }
      this.sourceFile = sourceFile;
      this.pendingMap = pendingMap;
      this.draft = null;
      this.refresh(sourceFile?.path, edit);
    }

    refresh(sourcePath, edit) {
      if (!this.opened) return;
      this.graph = azurLoreGraphFor(plugin, this.sourceFile);
      this.maps = this.graph.records.filter(isMap).sort(azurAtlasCompare);
      this.locations = this.graph.records.filter(azurIsLoreLocation).sort(azurAtlasCompare);
      const previousMap = this.mapPath;
      const source = this.graph.byPath.get(this.pendingMap || sourcePath);
      if (isMap(source)) {
        this.mapPath = source.path;
        if (this.pendingMap) this.selectedPath = "";
        this.pendingMap = "";
      }
      if (source && azurIsLoreLocation(source)) {
        this.selectedPath = source.path;
        this.mapPath = this.graph.outgoing(source.path, "atlas_map").find(isMap)?.path || this.mapPath;
      }
      if (!isMap(this.graph.byPath.get(this.mapPath))) this.mapPath = this.maps[0]?.path || "";
      if (previousMap !== this.mapPath) this.resetMapNavigation();
      this.pins = this.mapPath ? azurAtlasPins(this.graph, this.mapPath) : [];
      const selected = this.graph.byPath.get(this.selectedPath);
      if (!azurIsLoreLocation(selected) || (previousMap !== this.mapPath && !azurIsLoreLocation(source))) {
        this.selectedPath = this.pins[0]?.path || "";
      }
      if (edit && this.mapPath && this.locations.length) this.draft = this.draftFor(this.selectedPath);
      this.paint(edit && this.draft ? "edit-location" : undefined);
    }

    resetMapNavigation() {
      this.camera.step = this.camera.left = this.camera.top = 0;
      this.placeQuery = "";
    }

    switchMap(path, place = "", focus = "map") {
      this.mapPath = path;
      this.resetMapNavigation();
      this.pins = azurAtlasPins(this.graph, path);
      this.selectedPath = place || this.pins[0]?.path || "";
      this.paint(focus);
    }

    draftFor(path) {
      const pin = this.pins.find((pin) => pin.path === path);
      return { path, x: pin ? String(pin.x) : "", y: pin ? String(pin.y) : "" };
    }

    paint(nextFocus) {
      const root = this.contentEl;
      const active = root.ownerDocument.activeElement;
      const focus = nextFocus || (root.contains(active) ? active.dataset.atlasFocus : "");
      const scroll = root.scrollTop;
      if (this.mapReady && this.viewport?.dataset.atlasMap === this.mapPath) {
        this.camera.left = this.viewport.scrollLeft;
        this.camera.top = this.viewport.scrollTop;
      }
      root.empty();
      this.image = null;
      this.mapReady = false;
      this.viewport = null;
      this.asset = null;
      this.editor = null;
      this.preview = null;
      this.markers = new Map();
      this.rows = new Map();

      const shell = root.createDiv({ cls: "azur-atlas-shell" });
      const header = shell.createDiv({ cls: "azur-atlas-header" });
      header.createEl("h1", { text: "Living Atlas" });
      if (this.sourceFile?.path.startsWith(LOREBOOK_DEMO_FOLDER + "/")) {
        const scope = header.createDiv({ cls: "azur-atlas-scope" });
        scope.createSpan({ text: "Demo atlas · separate from your vault maps" });
        const leave = action(scope, "View vault maps", "vault-maps", () => this.showFrom(null, false));
        leave.disabled = !!this.draft;
      }
      const map = this.graph.byPath.get(this.mapPath);
      if (!map) {
        const blank = shell.createDiv({ cls: "azur-atlas-empty" });
        blank.createEl("h2", { text: this.pendingMap ? "Opening your map…" : "Create your first map" });
        if (!this.pendingMap) {
          blank.createEl("p", { text: "Start with an image from your vault or your device. Then add pins that link to your Location notes." });
          action(blank, "New map", "new-map", () => new NewMapModal(this).open(), "mod-cta");
        }
        return;
      }

      const toolbar = header.createDiv({ cls: "azur-atlas-toolbar" });
      const select = this.mapSelect = labelControl(toolbar, "Map", "select", { "data-atlas-focus": "map", class: "dropdown" });
      this.addOptions(select, this.maps);
      select.value = this.mapPath;
      select.disabled = !!this.draft || this.saving;
      select.addEventListener("change", () => this.switchMap(select.value));
      this.noteLink(toolbar, map, "Open map note");
      const newMap = action(toolbar, this.pendingMap ? "Opening map…" : "New map", "new-map", () => new NewMapModal(this).open());
      newMap.disabled = !!this.pendingMap || !!this.draft;
      const addPin = action(toolbar, this.pins.length ? "Add pin" : "Add first pin", "edit", () => this.beginPin(""), "mod-cta");
      addPin.disabled = !this.locations.length || !!this.draft;
      if (!this.locations.length) addPin.title = "Create a Location note first";
      if (this.draft) this.paintEditor(shell, map);

      const body = shell.createDiv({ cls: "azur-atlas-body" });
      this.paintMap(body, map);
      const rail = body.createEl("aside", { cls: "azur-atlas-rail" });
      this.paintLocations(rail);
      this.details = rail.createEl("section", { cls: "azur-atlas-details", attr: { "aria-label": "Location details" } });
      this.updateSelection();
      this.syncDraft();
      root.scrollTop = scroll;
      if (focus) {
        for (const el of root.querySelectorAll("[data-atlas-focus]")) {
          if (el.dataset.atlasFocus !== focus) continue;
          if (focus.startsWith("marker:") && !this.mapReady) this.rows.get(focus.slice(7))?.focus({ preventScroll: true });
          else el.focus({ preventScroll: true });
          break;
        }
      }
    }

    beginPin(path) {
      this.draft = this.draftFor(path);
      this.paint(path ? "map-viewport" : "edit-location");
    }

    addOptions(select, records) {
      const counts = new Map();
      for (const { name } of records) counts.set(name, (counts.get(name) || 0) + 1);
      for (const { name, path } of records) {
        select.createEl("option", { text: counts.get(name) > 1 ? path : name, attr: { value: path, title: path } });
      }
    }

    paintMap(parent, map) {
      const surface = parent.createDiv({ cls: "azur-atlas-surface" });
      const status = surface.createEl("p", { cls: "azur-atlas-map-status", attr: { role: "status" } });
      this.asset = mapAsset(map);
      if (this.asset.problem) {
        status.textContent = this.asset.problem;
        return;
      }
      status.textContent = "Loading map image…";
      const tools = surface.createDiv({ cls: "azur-atlas-map-tools", attr: { hidden: "" } });
      const hint = tools.createEl("p", { cls: "azur-atlas-map-hint" });
      const zoom = tools.createDiv({ cls: "azur-atlas-zoom", attr: { role: "group", "aria-label": "Map zoom" } });
      const less = action(zoom, "−", "zoom-out", () => moveZoom(this.camera.step - 1));
      less.setAttribute("aria-label", "Zoom out");
      const fit = action(zoom, "Fit map", "zoom-fit", () => moveZoom(0));
      const more = action(zoom, "+", "zoom-in", () => moveZoom(this.camera.step + 1));
      more.setAttribute("aria-label", "Zoom in");
      const viewport = this.viewport = surface.createDiv({ cls: "azur-atlas-viewport", attr: {
        tabindex: "0", role: "region", "aria-label": "Map image", hidden: "", "data-atlas-map": map.path, "data-atlas-focus": "map-viewport",
      } });
      const board = viewport.createDiv({ cls: "azur-atlas-board" });
      board.toggleClass("is-editing", !!this.draft);
      const img = this.image = board.createEl("img", { cls: "azur-atlas-image", attr: { alt: `${map.name} map`, draggable: "false" } });
      const applyZoom = () => {
        const step = this.camera.step;
        const level = zoomLevels[step];
        board.style.setProperty("--az-atlas-zoom", level);
        less.disabled = fit.disabled = step === 0;
        more.disabled = step === zoomLevels.length - 1;
        viewport.classList.toggle("is-pan-ready", !!step && !this.draft);
        hint.textContent = this.draft ? "Click the map to place the pin."
          : step ? "Drag to pan. Select a pin or find a place in the list."
          : "Select a pin to explore a place. Zoom in for a closer look.";
      };
      const moveZoom = (step) => {
        if (step < 0 || step >= zoomLevels.length || step === this.camera.step) return;
        const x = (viewport.scrollLeft + viewport.clientWidth / 2 - board.offsetLeft) / board.offsetWidth;
        const y = (viewport.scrollTop + viewport.clientHeight / 2) / board.offsetHeight;
        this.camera.step = step;
        applyZoom();
        if (!step) viewport.scrollTo(0, 0);
        else viewport.scrollTo(board.offsetLeft + x * board.offsetWidth - viewport.clientWidth / 2,
          y * board.offsetHeight - viewport.clientHeight / 2);
      };
      let drag;
      img.addEventListener("pointerdown", (event) => {
        if (this.draft || !this.camera.step || event.pointerType !== "mouse" || event.button !== 0) return;
        event.preventDefault();
        viewport.setPointerCapture(event.pointerId);
        drag = { x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop };
        viewport.classList.add("is-panning");
      });
      viewport.addEventListener("pointermove", (event) => {
        if (drag) viewport.scrollTo(drag.x - event.clientX, drag.y - event.clientY);
      });
      viewport.addEventListener("lostpointercapture", () => {
        drag = null;
        viewport.classList.remove("is-panning");
      });
      for (const [index, pin] of this.pins.entries()) {
        const marker = action(board, String(index + 1), `marker:${pin.path}`, () => this.selectLocation(pin.path), "azur-atlas-marker");
        marker.title = pin.name;
        marker.setAttribute("aria-label", pin.name);
        marker.disabled = !!this.draft;
        setPosition(marker, pin.x, pin.y);
        this.markers.set(pin.path, marker);
      }
      this.preview = board.createSpan({ cls: "azur-atlas-preview", text: "+", attr: { "aria-hidden": "true" } });
      this.preview.hidden = true;
      img.addEventListener("load", () => {
        if (this.image !== img) return;
        this.mapReady = true;
        board.style.setProperty("--az-atlas-ratio", img.naturalWidth / img.naturalHeight);
        applyZoom();
        viewport.hidden = tools.hidden = false;
        viewport.scrollTo(this.camera.left, this.camera.top);
        if (this.draft?.path) this.centerMapOn(this.draft.path);
        status.hidden = true;
        this.syncDraft();
      });
      img.addEventListener("error", () => {
        if (this.image !== img) return;
        this.mapReady = false;
        viewport.hidden = tools.hidden = true;
        status.hidden = false;
        status.textContent = "The linked image could not be displayed. Check that the attachment opens in Obsidian.";
        this.syncDraft();
      });
      img.addEventListener("click", (event) => {
        if (!this.mapReady || !this.draft?.path || this.saving) return;
        const rect = img.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const percent = (point, origin, size) => String(Math.round(Math.max(0, Math.min(100, (point - origin) * 100 / size)) * 100) / 100);
        this.editor.x.value = this.draft.x = percent(event.clientX, rect.left, rect.width);
        this.editor.y.value = this.draft.y = percent(event.clientY, rect.top, rect.height);
        this.editor.error.textContent = "";
        this.syncDraft();
      });
      img.src = this.asset.url;
    }

    paintLocations(rail) {
      const section = rail.createEl("section", { cls: "azur-atlas-locations", attr: { "aria-label": "Locations on this map" } });
      section.createEl("h2", { text: "Locations" });
      if (!this.pins.length) {
        section.createEl("p", { text: this.locations.length
          ? "No pins yet. Choose Add first pin to put a location on the map."
          : "Create a Location note with New entry, then return here to pin it." });
        return;
      }
      const search = labelControl(section, "Find a place", "input", {
        type: "search", placeholder: "Search this map", "data-atlas-focus": "place-search",
      });
      search.value = this.placeQuery;
      const list = section.createEl("ul", { cls: "azur-atlas-pin-list" });
      for (const [index, pin] of this.pins.entries()) {
        const row = action(list.createEl("li"), "", `row:${pin.path}`, () => this.selectLocation(pin.path, true), "azur-atlas-row");
        row.title = pin.path;
        row.createSpan({ cls: "azur-atlas-index", text: String(index + 1), attr: { "aria-hidden": "true" } });
        row.createSpan({ text: pin.name });
        this.rows.set(pin.path, row);
      }
      const empty = section.createEl("p", { text: "No places match your search.", attr: { hidden: "", role: "status" } });
      const filter = () => {
        this.placeQuery = search.value;
        const query = search.value.trim().toLowerCase();
        let count = 0;
        for (const [i, pin] of this.pins.entries()) {
          const hit = pin.name.toLowerCase().includes(query);
          list.children[i].hidden = !hit;
          if (hit) count++;
        }
        empty.hidden = count !== 0;
      };
      search.addEventListener("input", filter);
      filter();
    }

    centerMapOn(path) {
      if (!this.mapReady || !this.viewport) return;
      const pin = this.markers.get(path);
      if (!pin) return;
      const view = this.viewport.getBoundingClientRect(), rect = pin.getBoundingClientRect();
      this.viewport.scrollBy(rect.left + rect.width / 2 - view.left - this.viewport.clientWidth / 2,
        rect.top + rect.height / 2 - view.top - this.viewport.clientHeight / 2);
    }

    selectLocation(path, center = false) {
      this.selectedPath = path;
      this.updateSelection();
      if (center) this.centerMapOn(path);
      if (this.details.getBoundingClientRect().top >= this.contentEl.getBoundingClientRect().bottom) {
        this.details.scrollIntoView({ block: "nearest" });
      }
    }

    browseLocation(path) {
      const map = this.graph.outgoing(path, "atlas_map").find(isMap);
      if (map && map.path !== this.mapPath) this.switchMap(map.path, path, "location-detail");
      else {
        this.selectLocation(path, true);
        this.details.querySelector("h2")?.focus();
      }
    }

    updateSelection() {
      for (const buttons of [this.markers, this.rows]) {
        for (const [path, button] of buttons) button.setAttribute("aria-pressed", String(path === this.selectedPath));
      }
      const panel = this.details;
      panel.empty();
      const record = this.graph.byPath.get(this.selectedPath);
      if (!record) return;
      const pinned = this.markers.has(record.path);
      panel.createEl("h2", { text: record.name, attr: { tabindex: "-1", "data-atlas-focus": "location-detail" } });
      if (!pinned) panel.createEl("p", { cls: "azur-atlas-location-meta", text: "Not pinned on this map." });
      const tools = panel.createDiv({ cls: "azur-atlas-place-tools" });
      this.noteLink(tools, record, "Open location note");
      const edit = action(tools, pinned ? "Move pin" : "Pin this place", "edit-place", () => this.beginPin(record.path));
      edit.disabled = !!this.draft;
      const groups = [
        ["Part of", this.graph.outgoing(record.path, "part_of").filter(azurIsLoreLocation), true],
        ["Sublocations", this.graph.incoming(record.path, "part_of").filter(azurIsLoreLocation), true],
        ["Ruling factions", this.graph.outgoing(record.path, "governing_faction"), false],
        ["Historical events", this.graph.incoming(record.path, "associated_locations").filter(azurIsHistoricalEvent), false],
      ];
      for (const [label, links, browse] of groups) {
        const items = links.filter((item) => item.path !== record.path).sort(azurAtlasCompare);
        if (!items.length) continue;
        panel.createEl("h3", { text: label });
        const list = panel.createEl("ul", { cls: "azur-atlas-links" });
        for (const item of items) {
          const li = list.createEl("li");
          if (browse) {
            const place = action(li, `${item.name} →`, `place:${item.path}`, () => this.browseLocation(item.path), "azur-atlas-browse");
            place.setAttribute("aria-label", `Show ${item.name} in the Atlas`);
            place.disabled = !!this.draft;
          } else this.noteLink(li, item, item.name);
        }
      }
    }

    noteLink(parent, record, text) {
      const path = record.path;
      const link = parent.createEl("a", { cls: "azur-atlas-link", text, attr: {
        href: `#${encodeURIComponent(path)}`, title: path, "data-atlas-focus": `note:${path}`,
      } });
      const open = async (event) => {
        event.preventDefault();
        const file = vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return;
        try {
          const leaf = workspace.getLeaf(event.button === 1 || Keymap.isModEvent(event));
          await (leaf === this.leaf ? workspace.getLeaf("tab") : leaf).openFile(file);
        } catch (error) {
          console.error("Lorebook Living Atlas: open note failed", error);
          new Notice("Could not open the linked note.");
        }
      };
      link.addEventListener("click", open);
      link.addEventListener("auxclick", (event) => { if (event.button === 1) void open(event); });
    }

    paintEditor(parent, map) {
      const panel = parent.createEl("section", { cls: "azur-atlas-editor", attr: { "aria-label": "Edit location pin" } });
      panel.createEl("h2", { text: `Place a pin on ${map.name}` });
      panel.createEl("p", { text: "Choose a location, then click the map to place its pin. Saving replaces any previous pin for that location." });
      const fields = panel.createDiv({ cls: "azur-atlas-editor-fields" });
      const location = labelControl(fields, "Location", "select", { "data-atlas-focus": "edit-location", class: "dropdown" });
      location.createEl("option", { text: "Choose a location", attr: { value: "" } });
      this.addOptions(location, this.locations);
      location.value = this.draft.path;
      location.addEventListener("change", () => {
        this.draft = this.draftFor(location.value);
        this.editor.x.value = this.draft.x;
        this.editor.y.value = this.draft.y;
        this.editor.error.textContent = "";
        this.syncDraft();
      });
      const coordinate = (key, label) => {
        const input = labelControl(fields, label, "input", {
          type: "number", min: "0", max: "100", step: "any", inputmode: "decimal", "data-atlas-focus": key,
        });
        input.value = this.draft[key];
        input.addEventListener("input", () => {
          this.draft[key] = input.value;
          this.editor.error.textContent = "";
          this.syncDraft();
        });
        return input;
      };
      const x = coordinate("x", "Horizontal (%)");
      const y = coordinate("y", "Vertical (%)");
      const buttons = panel.createDiv({ cls: "azur-atlas-editor-actions" });
      const save = action(buttons, "Save Pin", "save", () => this.savePin(), "mod-cta");
      const cancel = action(buttons, "Cancel", "cancel", () => { this.draft = null; this.paint("edit"); });
      const status = panel.createEl("p", { cls: "azur-atlas-editor-status", attr: { role: "status" } });
      const error = panel.createEl("p", { cls: "azur-atlas-editor-error", attr: { role: "alert" } });
      this.editor = { location, x, y, save, cancel, status, error };
    }

    syncDraft() {
      if (!this.editor || !this.draft) return;
      const { location, x, y, save, cancel, status } = this.editor;
      const px = azurAtlasCoordinate(this.draft.x), py = azurAtlasCoordinate(this.draft.y);
      const invalidX = x.validity.badInput || (x.value !== "" && px === null);
      const invalidY = y.validity.badInput || (y.value !== "" && py === null);
      x.setAttribute("aria-invalid", String(invalidX));
      y.setAttribute("aria-invalid", String(invalidY));
      const placed = !!location.value && px !== null && py !== null;
      const ready = this.mapReady && placed && !invalidX && !invalidY;
      if (this.preview) {
        this.preview.hidden = !ready;
        if (ready) setPosition(this.preview, px, py);
      }
      this.mapSelect.disabled = !!this.draft || this.saving;
      location.disabled = cancel.disabled = this.saving;
      x.disabled = y.disabled = this.saving || !location.value;
      save.disabled = this.saving || !ready;
      const message = this.saving ? "Saving pin…"
        : !location.value ? "Choose a location to place its pin."
        : invalidX || invalidY ? "Enter percentages between 0 and 100."
        : !this.mapReady ? "A displayable map image is required to preview and save a pin."
        : !placed ? "Select the position on the map or fill in both percentages."
        : "Preview shown on the map. Changes are not written until you save.";
      if (status.textContent !== message) status.textContent = message;
    }

    async savePin() {
      if (this.saving || !this.mapReady || !this.draft) return;
      const { path, x: rawX, y: rawY } = this.draft;
      const x = azurAtlasCoordinate(rawX), y = azurAtlasCoordinate(rawY);
      if (x === null || y === null) return;
      const graph = azurLoreGraphFor(plugin, this.sourceFile);
      const record = graph.byPath.get(path);
      const map = graph.byPath.get(this.mapPath);
      if (!record || !azurIsLoreLocation(record) || !isMap(map) || mapAsset(map).url !== this.asset?.url) {
        this.refresh();
        new Notice("This map or location has changed. Review the atlas before saving.");
        return;
      }
      const mapPath = map.path;
      this.saving = true;
      this.syncDraft();
      try {
        const link = `[[${metadataCache.fileToLinktext(map.file, record.path, true)}]]`;
        await fileManager.processFrontMatter(record.file, (fm) => {
          fm.atlas_map = link;
          fm.atlas_x = x;
          fm.atlas_y = y;
        });
      } catch (error) {
        console.error("Lorebook Living Atlas: pin save failed", error);
        this.saving = false;
        if (this.opened && this.editor) {
          this.syncDraft();
          this.editor.error.textContent = "Could not save the pin. Check that you can edit the location note, then try again.";
          this.editor.save.focus();
        }
        return;
      }
      this.saving = false;
      if (!this.opened) return;
      this.draft = null;
      this.selectedPath = record.file.path;
      if (this.mapPath === mapPath && record.file.path === path) {
        // Reflect the successful write now; the metadata cache may update a moment later.
        this.pins = [...this.pins.filter((pin) => pin.path !== path), { path, name: record.name, x, y }].sort(azurAtlasCompare);
        this.paint(`row:${path}`);
      } else this.refresh();
      new Notice(`Saved pin for ${record.name}.`);
    }
  }

  plugin.registerView(VIEW_TYPE, (leaf) => new LivingAtlasView(leaf));
  const open = async (file, edit = false) => {
    try {
      let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true });
      }
      await workspace.revealLeaf(leaf);
      leaf.view.showFrom(file, edit);
    } catch (error) {
      console.error("Lorebook Living Atlas: open failed", error);
      new Notice("Could not open the Living Atlas.");
    }
  };
  plugin.addCommand({
    id: "open-living-atlas", name: "Open Living Atlas",
    callback: () => {
      const current = workspace.getActiveViewOfType(MarkdownView)?.file;
      const atlas = workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
      return open(current || atlas?.sourceFile || null);
    },
  });
  plugin.registerMarkdownCodeBlockProcessor("lorebook-atlas", (source, el, ctx) => {
    const here = vault.getAbstractFileByPath(ctx.sourcePath);
    const name = source.trim();
    const file = name ? metadataCache.getFirstLinkpathDest(azurLoreLinkTarget(name), ctx.sourcePath) : here;
    if (!(file instanceof TFile) || !azurLorePathInScope(plugin, here, file.path) ||
        !isMap({ fm: metadataCache.getFileCache(file)?.frontmatter })) {
      el.createEl("p", { text: "Link this block to a map note in the Atlas." });
      return;
    }
    const block = el.createDiv({ cls: "azur-atlas-launch" });
    block.createDiv({ text: "Living Atlas", cls: "azur-atlas-launch-title" });
    block.createEl("p", { text: "Select a place on the map to see its notes and history." });
    action(block, "Explore the map", "atlas-launch", () => open(file), "mod-cta");
  });
  plugin.registerEvent(workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof TFile) || file.extension !== "md" || !azurLorePathInScope(plugin, file, file.path)) return;
    const fm = metadataCache.getFileCache(file)?.frontmatter;
    if (!fm) return;
    const location = azurIsLoreLocation({ type: Array.isArray(fm.type) ? fm.type[0] : fm.type, fm });
    if (!location && !isMap({ fm })) return;
    menu.addItem((item) => item.setTitle("Open Living Atlas").setIcon("map").onClick(() => open(file)));
    if (location) menu.addItem((item) => item.setTitle("Assign or move atlas pin").setIcon("map-pin").onClick(() => open(file, true)));
  }));
}

azurLivingAtlas.helpers = { azurAtlasPins, azurAtlasCoordinate };

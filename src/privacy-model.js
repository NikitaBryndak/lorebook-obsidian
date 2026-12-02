"use strict";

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
function azurRewriteLinks(md, isKept, labelFor = (_target, label) => label) {
  const { head, body } = azurSplitMd(String(md));
  let changed = 0, fence = "";
  const plainWiki = (s) => s.replace(AZUR_WIKI, (all, bang, inner) => {
    const bar = inner.indexOf("|");
    const target = (bar < 0 ? inner : inner.slice(0, bar)).trim();
    const alias = bar < 0 ? "" : inner.slice(bar + 1);
    const path = target.split("#")[0].trim();
    if (!path || path.startsWith("^") || isKept(path, !!bang)) return all;
    changed++;
    return labelFor(path, azurLinkLabel(target, alias, !!bang));
  }).replace(AZUR_MDLINK, (all, bang, label, href) => {
    let raw = href.trim().replace(/^<|>$/g, "").replace(/\s+"[^"]*"$/, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#")) return all;
    try { raw = decodeURIComponent(raw); } catch (e) { /* keep as written */ }
    const path = raw.split("#")[0].trim();
    if (!path || isKept(path, !!bang)) return all;
    changed++;
    return labelFor(path, label.trim() || azurLinkLabel(path, "", false));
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
function azurRewriteFrontmatter(fmText, isKept, drop, redact) {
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
  const hasRedacted = (text) => redact && azurUsedTargets(text).some(({ target }) => redact(target));
  const hasBad = (s) => { AZUR_WIKI.lastIndex = 0; let m; while ((m = AZUR_WIKI.exec(s))) if (bad(m[2])) return true; return false; };
  const plain = (s) => s.replace(AZUR_WIKI, (all, bang, inner) => {
    if (!bad(inner)) return all;
    const bar = inner.indexOf("|");
    if (redact?.(inner.split(/[|#]/, 1)[0].trim())) return "";
    return azurLinkLabel(bar < 0 ? inner : inner.slice(0, bar), bar < 0 ? "" : inner.slice(bar + 1), false);
  });
  const out = [], dropped = [];
  for (const b of blocks) {
    if (b.key === null) { out.push(...b.lines); continue; }
    if (dropSet.has(azurPrivNorm(b.key))) { dropped.push(b.key); continue; }
    const rest = b.lines[0].slice(b.head.length);
    if (!hasBad(b.lines.join("\n")) && !hasRedacted(b.lines.join("\n"))) { out.push(...b.lines); continue; }
    if (rest.trim() === "" || rest.trim().startsWith("#")) {
      // a block list
      let gone = 0, left = 0;
      const keep = [b.lines[0]];
      for (const l of b.lines.slice(1)) {
        const item = /^\s*-\s+(.*)$/.exec(l);
        if (item && (hasBad(item[1]) || hasRedacted(item[1]))) { gone++; continue; }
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
      const keep = items.filter((x) => !hasBad(x) && !hasRedacted(x));
      if (!keep.length) { dropped.push(b.key); continue; }
      out.push(b.head + " [" + keep.join(", ") + "]", ...b.lines.slice(1));
      continue;
    }
    if (hasRedacted(b.lines.join("\n"))) { dropped.push(b.key); continue; }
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
function azurCleanNote(md, audience, groups, isKept, drop, redact) {
  const text = String(md);
  const { fm } = azurSplitMd(text);
  let author;
  const a = fm == null ? null : /^author:[ \t]*(.*)$/m.exec(fm);
  if (a) author = a[1].trim().replace(/^["']|["']$/g, "");
  const stripped = azurStripSecrets(azurStripRecord(text), (aud) => azurExportCanSee(aud, author, audience, groups));
  const linked = azurRewriteLinks(stripped.text, isKept, (target, label) => redact?.(target) ? "" : label);
  const parts = azurSplitMd(linked.text);
  let out = linked.text, dropped = [];
  if (parts.fm != null) {
    const r = azurRewriteFrontmatter(parts.fm, isKept, ["visible_to"].concat(drop || []), redact);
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

module.exports = {
  AZUR_PRIVACY,
  AZUR_SECRET_HEAD,
  azurAudienceHas,
  azurAudienceList,
  azurAuthorLoad,
  azurAuthorSave,
  azurBasesPick,
  azurBasesVerdicts,
  azurCanSee,
  azurCleanNote,
  azurExportAudience,
  azurExportCanSee,
  azurExportPlan,
  azurFilterCanvas,
  azurFmVisible,
  azurGroupsText,
  azurHiddenLink,
  azurHideSecretsFor,
  azurLinkLabel,
  azurMayChange,
  azurNormGroups,
  azurParseGroups,
  azurPathVisible,
  azurPrivNorm,
  azurRewriteFrontmatter,
  azurRewriteLinks,
  azurSecretAudience,
  azurSplitMd,
  azurStripRecord,
  azurStripSecrets,
  azurUsedTargets,
  azurViewer,
  azurVisibleLines,
};

"use strict";

const { azurFoldViewHeader } = require("./view-controls");

const { readFrontmatter } = require("./frontmatter");
const { plotFolderPath, plotKind } = require("./plot-model");

const { coverName } = require("./cover");
const { readSummary } = require("./note-text");
const { AZUR_PRIVACY, AZUR_SECRET_HEAD, azurAudienceList, azurCanSee, azurFmVisible, azurLinkLabel, azurRewriteLinks, azurSplitMd, azurStripRecord, azurStripSecrets, azurUsedTargets } = require("./privacy-model");
const { azurIsEntryFm, azurOutputFolder } = require("./world-scope");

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
  const mdOf = (path, from) => {
    const d = app.metadataCache.getFirstLinkpathDest(path, from || "") || app.vault.getAbstractFileByPath(`${path.replace(/\.md$/i, "")}.md`);
    return d && d.extension === "md" ? d : null;
  };

  /** Read what the book is made of: the chapter notes the viewer may see, and the entries they name. */
  async function gather(file) {
    const fm = fmOf(file) || {};
    const links = [];
    const entries = new Map();
    const seenAsPlot = new Map();
    async function redactPlotLinks(text, source) {
      const hidden = new Set();
      for (const { target } of azurUsedTargets(text)) {
        const dest = mdOf(target, source);
        if (dest && !seenAsPlot.has(dest.path)) {
          const raw = await app.vault.cachedRead(dest);
          seenAsPlot.set(dest.path, !!plotKind(readFrontmatter(raw) || fmOf(dest)));
        }
        if (dest ? seenAsPlot.get(dest.path) : plotFolderPath(target)) hidden.add(target);
      }
      return hidden.size ? azurRewriteLinks(text, (target) => !hidden.has(target), () => "").text : text;
    }
    for (const l of parseChapters(fm, (t) => mdOf(t, file.path))) {
      if (!l.ref) { if (!plotFolderPath(l.target)) links.push(l); continue; }
      const f = l.ref;
      const raw = await app.vault.cachedRead(f);
      const cfm = readFrontmatter(raw) || fmOf(f) || {};
      seenAsPlot.set(f.path, !!plotKind(cfm));
      if (plotKind(cfm)) continue;
      l.ref = { path: f.path, basename: f.basename, fm: cfm, text: azurFmVisible(cfm) ? await redactPlotLinks(raw, f.path) : "" };
      links.push(l);
      for (const t of flattenLinks(l.ref.text).targets) {
        const e = mdOf(t, f.path);
        if (!e || entries.has(e.path)) continue;
        const efm = fmOf(e);
        if (!azurIsEntryFm(efm) || !azurFmVisible(efm) || !entryKind({ fm: efm })) continue;
        entries.set(e.path, { path: e.path, name: e.basename, fm: efm, text: await redactPlotLinks(await app.vault.cachedRead(e), e.path) });
      }
    }
    return {
      file, name: file.basename, path: file.path, fm, links, entries,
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
      el.addClass("azur-privacy-modal", "azur-dialog");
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
      const v2 = el.ownerDocument.documentElement.classList.contains("lorebook-v2");
      let tools = el, actions, workspace = el;
      el.toggleClass("azur-ms-workspace", v2);
      this.spreadEl = this.folioEl = null;
      if (v2) {
        const header = el.createEl("header", { cls: "azur-ms-header azur-view-bar" });
        header.createEl("h2", { cls: "azur-view-title", text: "Manuscript" });
        const title = plainTitle(flat(this.loaded.fm.title)[0] || "") || this.loaded.name;
        header.createSpan({ cls: "azur-ms-source", text: title, attr: { title: this.file.path } });
        actions = header.createDiv({ cls: "azur-privacy-bar azur-ms-actions" });
        const body = el.createDiv({ cls: "azur-ms-work" });
        workspace = body.createDiv({ cls: "azur-ms-preview" });
        this.spreadEl = workspace.createDiv({ cls: "azur-ms-spread", attr: { "aria-label": "Opening pages" } });
        const side = body.createEl("aside", { cls: "azur-ms-sidebar" });
        azurFoldViewHeader(this, plugin, el, header, { key: "azur-manuscript-preview", panels: [side] });
        tools = side.createDiv({ cls: "azur-ms-panel" });
        this.folioEl = side.createDiv({ cls: "azur-ms-panel azur-ms-folio" });
      } else {
        el.createEl("h2", { text: "Compile manuscript" });
        el.createDiv({ cls: "azur-privacy-note", text: this.file.path });
      }
      this.listEl = workspace.createDiv({ cls: "azur-ms-chapters" });
      this.totalEl = workspace.createDiv({ cls: "azur-privacy-note azur-ms-total" });
      const group = (title) => { const box = tools.createDiv({ cls: "azur-ms-group" }); box.createDiv({ cls: "azur-ms-group-title", text: title }); return box; };
      const check = (box, key, label, redraw) => {
        const row = box.createEl("label", { cls: "azur-ms-check" });
        const input = row.createEl("input", { type: "checkbox" });
        input.checked = !!this.opts[key];
        row.createSpan({ text: label });
        input.addEventListener("change", () => { this.opts[key] = input.checked; if (redraw) this.paint(); this.sync(); });
        return input;
      };
      const formats = group(v2 ? "Compile as" : "Formats");
      check(formats, "md", "Markdown note");
      check(formats, "html", "HTML (print-ready)");
      check(formats, "epub", "EPUB");
      const parts = group("In the book");
      check(parts, "titlePage", "Title page (with dedication and epigraph)", v2);
      check(parts, "contents", "Contents page");
      check(parts, "cast", "Cast list (\"Dramatis personae\")");
      check(parts, "gazetteer", "Gazetteer");
      check(parts, "hideSecrets", "Leave out every secret callout", true);
      const row = tools.createDiv({ cls: "azur-privacy-row" });
      row.createSpan({ text: "Scene break" });
      const sel = row.createEl("select", { cls: "dropdown" });
      for (const orn of ORNAMENTS) sel.createEl("option", { value: orn.id, text: orn.label });
      sel.value = this.opts.ornament;
      sel.addEventListener("change", () => { this.opts.ornament = sel.value; if (this.spreadEl) this.paintSpread(); });
      this.statusEl = tools.createDiv({ cls: "azur-privacy-note azur-export-status", attr: { role: "status" } });
      const bar = actions || el.createDiv({ cls: "azur-privacy-bar" });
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
      if (this.spreadEl) this.paintSpread();
      if (this.folioEl) this.paintFolio();
      const t = this.model.totals;
      this.totalEl.setText(t.chapters + " chapters, " + t.words + " words" + (t.skipped ? ", " + t.skipped + " skipped" : "") + (AZUR_PRIVACY.viewer ? "" : ". Privacy is off: no name is set on this device, so nothing is hidden by it."));
    }
    paintSpread() {
      const box = this.spreadEl, m = this.model;
      box.empty();
      box.setAttribute("lang", m.language);
      if (!this.opts.titlePage) {
        this.paintChapter(box, m.chapters[0]);
        if (m.chapters[1]) this.paintChapter(box, m.chapters[1]);
        return;
      }
      const left = box.createDiv({ cls: "azur-ms-page azur-ms-page-l" });
      if (plugin.settings.worldName) left.createDiv({ cls: "azur-ms-byline", text: plugin.settings.worldName });
      left.createDiv({ cls: "azur-ms-book-title", text: m.title });
      if (m.subtitle) left.createDiv({ cls: "azur-ms-book-sub", text: m.subtitle });
      left.createDiv({ cls: "azur-ms-orn", attr: { "aria-hidden": "true" } });
      if (m.author) left.createDiv({ cls: "azur-ms-byline", text: m.author });
      left.createSpan({ cls: "azur-ms-page-no", text: "i", attr: { "aria-hidden": "true" } });
      this.paintChapter(box, m.chapters[0]);
    }
    paintChapter(box, c) {
      const right = box.createDiv({ cls: "azur-ms-page azur-ms-page-r" });
      if (!c) { right.createDiv({ cls: "azur-ms-chap-sub", text: "No chapters yet" }); return; }
      if (c.kicker) right.createDiv({ cls: "azur-ms-chap-kicker", text: c.kicker });
      right.createDiv({ cls: "azur-ms-chap-title", text: c.title });
      const passage = right.createDiv({ cls: "azur-ms-passage", attr: { tabindex: "0", "aria-label": "Opening of " + c.title } });
      for (const [index, scene] of c.scenes.slice(0, 2).entries()) {
        if (index) passage.createDiv({ cls: "azur-ms-scene-break", text: ornamentOf(this.opts.ornament).text, attr: { "aria-label": "Scene break" } });
        // This is the compiler's escaped Markdown output, not raw chapter HTML.
        const template = passage.ownerDocument.createElement("template");
        template.innerHTML = mdToHtml(scene, { firstClass: index === 0 ? "first" : "after-break" });
        passage.appendChild(template.content);
      }
      right.createSpan({ cls: "azur-ms-page-no", text: String(c.index), attr: { "aria-hidden": "true" } });
    }
    paintFolio() {
      const box = this.folioEl;
      box.empty();
      box.createEl("h3", { cls: "azur-ms-group-title", text: "Character folio" });
      const characters = this.model.cast.filter(({ path }) => {
        const file = app.vault.getAbstractFileByPath(path);
        return file instanceof TFile && azurFmVisible(fmOf(file));
      });
      if (!characters.length) {
        box.createDiv({ cls: "azur-privacy-note", text: "Link a character in a chapter to preview their folio here." });
        return;
      }
      const selected = characters.find(({ path }) => path === this.folioPath)?.path || characters[0].path;
      let picker;
      if (characters.length > 1) {
        picker = box.createEl("select", { cls: "azur-ms-folio-picker", attr: { "aria-label": "Choose a character" } });
        for (const { path, name } of characters) picker.createEl("option", { value: path, text: name });
        picker.value = selected;
      }
      const preview = box.createDiv({ cls: "azur-ms-folio-preview" });
      const paint = (path) => {
        const entry = this.loaded.entries.get(path), file = app.vault.getAbstractFileByPath(path);
        const fm = file instanceof TFile ? fmOf(file) : null;
        preview.empty();
        if (!entry || !fm || !azurFmVisible(fm)) return;
        this.folioPath = path;
        const picture = coverName(fm.cover_image);
        const image = picture && app.metadataCache.getFirstLinkpathDest(picture, path);
        if (image && /^(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i.test(image.extension)) {
          const portrait = preview.createEl("img", { cls: "azur-ms-folio-portrait", attr: { src: app.vault.getResourcePath(image), alt: "" } });
          portrait.addEventListener("error", () => portrait.remove(), { once: true });
        }
        preview.createDiv({ cls: "azur-ms-folio-name", text: entry.name });
        const safeField = (value) => textBlock(azurRewriteLinks(flat(value).join(", "), (target) => {
          const ref = mdOf(target, path);
          return !ref || azurFmVisible(fmOf(ref));
        }, () => "").text);
        const role = safeField(fm.role);
        if (role) preview.createDiv({ cls: "azur-ms-folio-role", text: role });
        const facts = [safeField(fm.species), safeField(fm.status), safeField(fm.start)].filter(Boolean);
        if (facts.length) preview.createDiv({ cls: "azur-ms-folio-facts", text: facts.join(" · ") });
        if (plugin.azurMakeFolio) {
          const save = preview.createEl("button", { text: "Make folio", attr: { type: "button" } });
          save.addEventListener("click", async () => {
            save.disabled = true;
            try { await plugin.azurMakeFolio(file); } finally { save.disabled = false; }
          });
        }
      };
      if (picker) picker.addEventListener("change", () => paint(picker.value));
      paint(selected);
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
        if (!azurFmVisible(fmOf(this.file))) throw new Error("This manuscript is no longer visible.");
        const opts = cleanOptions(this.opts);
        const loaded = await gather(this.file);
        plugin.settings.manuscriptLast = opts;
        await plugin.saveSettings();
        const r = await compile(loaded, opts);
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
      el.addClass("azur-privacy-modal", "azur-dialog");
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

module.exports = {
  azurManuscript,
};

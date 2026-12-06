"use strict";

const { allianceActor } = require("./alliances");
const { azurLoreDate, azurLoreDateText, loreDateBefore, loreDateValueText, loreRangeEnd, loreRangeOverlaps } = require("./calendar");
const { MEMBERSHIP_LOG, membershipLog } = require("./faction-membership-log");
const { applyFrontmatter } = require("./frontmatter");
const { azurTieDetails, azurTieFor, azurTieList, azurTieNorm, azurTieSplit, spouseDates } = require("./note-text");
const { AZUR_SECRET_HEAD, azurAudienceList, azurFmVisible, azurPathVisible, azurPrivNorm } = require("./privacy-model");
const { CHARACTER_RELATIONSHIPS, factionRoleRows, parseFactionRole, parseRelationshipPeriod, periodLinkTarget, relationshipId,
  relationshipRows, characterCategory } = require("./relationship-history");
const { azurFoldViewHeader, azurWatchV2 } = require("./view-controls");
const { azurContinuityIssues, azurLoreGraph } = require("./world-history");
const { flat, targetOf } = require("./world-graph-model");
const { azurIsEntryFm, azurIsHistoricalEvent, azurIsLoreLocation, azurScope } = require("./world-scope");

// ---------- Continuity desk ----------
// One list of the places where the world disagrees with itself, with a one-click fix beside each. The checks reuse
// what the plugin already knows: `azurContinuityIssues` (events against births and deaths, causes, overlapping or
// unreadable relationship periods, circular locations) and the audit's idea of a one-sided tie. They are widened with
// the kinds below, each only where the notes carry the data:
//   Dates    two notes that both write the same tie or marriage, with different dates (relationship_periods rows read
//            from both sides, or `m.`/`d.` years in tie_details); plus the reused event checks.
//   Ages     a character born in `start` who is still named in dated lines (relationship_periods, faction_roles,
//            events they take part in) more than AGE_LIMIT years later, or who died after a lifespan that long.
//            `ageless: true` on the note ends the check for that note.
//   Ties     a dated tie that begins before the later of the two births; a symmetric tie (friends, siblings, parents and
//            children, ...) listed by one side only. Personal attitudes (respect, fear, hatred, romance) are one-way by
//            design and never flagged; plus the reused period checks.
//   Places   a character who takes part in two events whose full dates overlap while their places are unrelated (the
//            same place, or one inside the other through `part_of`, is fine). Year-only dates cannot prove it, so they
//            are not used.
//   Names    a link that leads nowhere whose name is one or two letters from exactly one existing note name or alias.
//   Factions a faction that still lists a character (members, or a last `joined` in its membership_log) after every
//            dated membership on the character's own note has ended.
// Fixes rewrite only the lines shown (or add one list item) and are checked against the note as it is now: a line that
// changed since the scan makes the fix refuse. A receipt of the exact text before and after is kept for the session,
// and undo only restores a note that is still the text the fix wrote. Notes the reader may not see never enter a scan.
const VIEW_TYPE = "azur-continuity";
const KINDS = ["Dates", "Ages", "Ties", "Places", "Names", "Factions"];
const AGE_LIMIT = 120;
const NOTES_KEY = "continuity_notes";
const NON_NOTE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|pdf|mp3|mp4|m4a|wav|ogg|webm|mov|base|canvas|json|css|js)$/i;
const MIRROR = {
  friends: "friends", rivals: "rivals", enemies: "enemies", siblings: "siblings", spouses: "spouses", partners: "partners",
  lovers: "lovers", family: "family", complicated: "complicated", counterparts: "counterparts",
  parents: "children", children: "parents", mentors: "subordinates", subordinates: "mentors",
};

// ---------- text helpers ----------

const splitLines = (text) => String(text ?? "").split("\n");
const bare = (line) => String(line ?? "").replace(/\r$/, "");
const nameOfPath = (p) => String(p || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
const dateText = (value) => loreDateValueText(value);
const truthy = (v) => v === true || /^(true|yes)$/i.test(String(v ?? "").trim());
const plural = (n, one, many) => n + " " + (n === 1 ? one : many);

function unquote(s) {
  const t = String(s).trim();
  if (/^".*"$/.test(t)) { try { return JSON.parse(t); } catch (e) { return t.slice(1, -1); } }
  if (/^'.*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}
// The lines between the --- fences of a note, as indexes. null: the note has no properties.
function frontmatterSpan(lines) {
  if (!/^---[ \t]*\r?$/.test(lines[0] ?? "")) return null;
  for (let i = 1; i < lines.length; i++) if (/^---[ \t]*\r?$/.test(lines[i])) return { from: 1, to: i - 1, close: i };
  return null;
}
const linesOf = (entry) => entry.lines || (entry.lines = splitLines(entry.text));
const spanOf = (entry) => entry.span !== undefined ? entry.span : (entry.span = frontmatterSpan(linesOf(entry)));
// The one line of the properties that holds a list item (or a plain value) equal to `value`. -1 unless it is unique.
function findItemLine(entry, value) {
  const lines = linesOf(entry), span = spanOf(entry);
  if (!span) return -1;
  const hits = [];
  for (let i = span.from; i <= span.to; i++) {
    const m = /^\s*-\s+(.*)$/.exec(bare(lines[i]));
    if (m && unquote(m[1]) === String(value).trim()) hits.push(i);
  }
  return hits.length === 1 ? hits[0] : -1;
}
// The line of a top-level property, -1 when missing.
function findKeyLine(entry, key) {
  const lines = linesOf(entry), span = spanOf(entry);
  if (!span) return -1;
  for (let i = span.from; i <= span.to; i++) if (bare(lines[i]).startsWith(key + ":")) return i;
  return -1;
}
const keyValueText = (raw, key) => unquote(raw.slice(key.length + 1).replace(/\s+#.*$/, "")).trim();

// One side of the evidence: the line as the note has it, split round the part that disagrees. `line` -1: no line to
// guard (a summary of what the note does not say).
const crop = (s, head) => s.length > 70 ? (head ? "…" + s.slice(-60) : s.slice(0, 60) + "…") : s;
function evidenceLine(entry, idx, hot, label) {
  if (idx < 0) return { path: entry.path, note: entry.name, line: -1, raw: "", a: label || "", hot: "", b: "" };
  const raw = bare(linesOf(entry)[idx]);
  const text = unquote(raw.trim().replace(/^-\s+/, ""));
  const at = hot ? text.indexOf(hot) : -1;
  if (at < 0) return { path: entry.path, note: entry.name, line: idx, raw, a: crop(text, false), hot: "", b: "" };
  return { path: entry.path, note: entry.name, line: idx, raw, a: crop(text.slice(0, at), true), hot, b: crop(text.slice(at + hot.length), false) };
}
const keyEvidence = (entry, key) => {
  const idx = findKeyLine(entry, key);
  return evidenceLine(entry, idx, idx < 0 ? "" : keyValueText(bare(linesOf(entry)[idx]), key));
};

// "children 0680.. [[X]]" -> { head: "children ", from: "0680", to: "", tail: " [[X]]" }
const RANGE_PARTS = /^([a-z_]+\s+)(\d{1,4}(?:-\d{2}-\d{2})?)?\.\.(\d{1,4}(?:-\d{2}-\d{2})?)?(\s+\[\[.*)$/;
function rangeParts(raw) {
  const m = RANGE_PARTS.exec(String(raw).trim());
  return m ? { head: m[1], from: m[2] || "", to: m[3] || "", tail: m[4] } : null;
}
const rangeRow = (parts, from, to) => parts.head + from + ".." + to + parts.tail;

// ---------- applying and undoing fixes ----------

const fail = (error) => ({ ok: false, error });
const isCrlf = (lines) => /\r$/.test(lines[0] ?? "");

// Add one item to a block list in the properties (key: absent, empty or already a block list). Never rewrites the
// other items. A list written on one line ("key: [a, b]") is left for the reader.
function addListItem(text, key, value) {
  const lines = splitLines(text), span = frontmatterSpan(lines);
  if (!span) return fail("The note has no properties to add to.");
  const cr = isCrlf(lines) ? "\r" : "";
  const item = JSON.stringify(String(value));
  const at = lines.findIndex((l, i) => i >= span.from && i <= span.to && bare(l).startsWith(key + ":"));
  if (at < 0) {
    const out = applyFrontmatter(text, { [key]: [key + ":", "  - " + item] });
    return out === text ? fail("The note has no properties to add to.") : { ok: true, text: out };
  }
  const rest = bare(lines[at]).slice(key.length + 1).replace(/\s+#.*$/, "").trim();
  let end = at + 1;
  const present = [];
  while (end <= span.to && /^\s*-(\s|$)/.test(bare(lines[end]))) { present.push(unquote(bare(lines[end]).replace(/^\s*-\s*/, ""))); end++; }
  if (rest !== "" && rest !== "[]" && rest !== "null" && rest !== "~") return fail(key + " is written on one line; add the item by hand.");
  if (present.some((p) => p.toLowerCase() === String(value).trim().toLowerCase())) return fail(key + " already has it.");
  const indent = present.length ? /^(\s*)/.exec(lines[end - 1])[1] : "  ";
  const next = lines.slice();
  if (rest !== "") next[at] = key + ":" + cr;
  next.splice(end, 0, indent + "- " + item + cr);
  return { ok: true, text: next.join("\n") };
}

// edits: { op: "line", line, before, after } | { op: "list", key, add } | { op: "set", key, value }.
// Line edits are checked against the line as it is now; a note changed since the scan refuses (ok: false).
function applyEdits(text, edits) {
  let out = String(text);
  const lineEdits = edits.filter((e) => e.op === "line");
  if (lineEdits.length) {
    const lines = splitLines(out);
    for (const e of lineEdits) {
      if (e.line < 0 || e.line >= lines.length || bare(lines[e.line]) !== e.before) {
        return fail("The note has changed since the check (line " + (e.line + 1) + " is no longer what was shown). Nothing was written; check again.");
      }
      if (/[\r\n]/.test(e.after)) return fail("A fix may not add line breaks.");
      lines[e.line] = e.after + (/\r$/.test(lines[e.line]) ? "\r" : "");
    }
    out = lines.join("\n");
  }
  for (const e of edits) {
    if (e.op === "list") {
      const r = addListItem(out, e.key, e.add);
      if (!r.ok) return r;
      out = r.text;
    } else if (e.op === "set") {
      const next = applyFrontmatter(out, { [e.key]: [e.key + ": " + e.value] });
      if (next === out && !new RegExp("^" + e.key + ":[ \\t]*" + e.value + "[ \\t]*$", "m").test(out)) return fail("The note has no properties to change.");
      out = next;
    } else if (e.op !== "line") return fail("Unknown fix step.");
  }
  return { ok: true, text: out };
}

// io: { read(path) -> text, process(path, fn) -> Promise, mayWrite(path) -> bool }. Every file is dry-run first, so a stale
// note refuses before anything is written; a failure part way restores the notes already written (only if untouched).
async function applyFix(io, edits) {
  const paths = [...new Set(edits.map((e) => e.path))];
  if (!paths.length) return [];
  for (const path of paths) if (!io.mayWrite(path)) throw new Error("This desk may not change " + nameOfPath(path) + ".");
  const forFile = (path) => edits.filter((e) => e.path === path);
  for (const path of paths) {
    const r = applyEdits(await io.read(path), forFile(path));
    if (!r.ok) throw new Error(nameOfPath(path) + ": " + r.error);
  }
  const receipts = [];
  try {
    for (const path of paths) {
      const receipt = { path, before: "", after: "" };
      await io.process(path, (current) => {
        const r = applyEdits(current, forFile(path));
        if (!r.ok) throw new Error(nameOfPath(path) + ": " + r.error);
        receipt.before = current;
        receipt.after = r.text;
        return r.text;
      });
      receipts.push(receipt);
    }
  } catch (error) {
    const stuck = [];
    for (const r of receipts.reverse()) {
      try { await io.process(r.path, (c) => { if (c !== r.after) throw new Error("changed"); return r.before; }); } catch (e) { stuck.push(nameOfPath(r.path)); }
    }
    throw new Error(error.message + (stuck.length ? " Review " + stuck.join(", ") + " for a partial change." : ""));
  }
  return receipts;
}
// The lines a fix changed: what stood there before and what stands there after, found by trimming the lines the two texts
// share at the start and at the end. { at, removed: [...], added: [...] } (at = first changed line, 0-based).
function changedRegion(before, after) {
  const a = splitLines(String(before)).map(bare), b = splitLines(String(after)).map(bare);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { at: head, removed: a.slice(head, a.length - tail), added: b.slice(head, b.length - tail) };
}

// What a note would be if the fix were taken back, tolerating changes made elsewhere in the note since (a Record refresh, a
// tie written by another tool). The text the fix wrote must still be there, once, as the same lines; otherwise null.
function undoneText(current, receipt) {
  if (current === receipt.after) return receipt.before;
  const { removed, added } = changedRegion(receipt.before, receipt.after);
  if (!added.length) return null; // the fix only removed lines: it cannot be found again safely
  const lines = splitLines(current), plain = lines.map(bare);
  const hits = [];
  for (let i = 0; i + added.length <= plain.length; i++) {
    let same = true;
    for (let j = 0; j < added.length && same; j++) same = plain[i + j] === added[j];
    if (same) hits.push(i);
  }
  if (hits.length !== 1) return null;
  const cr = isCrlf(lines) ? "\r" : "";
  const next = lines.slice();
  next.splice(hits[0], added.length, ...removed.map((l) => l + cr));
  return next.join("\n");
}

// Takes the fix back note by note: each note must still contain exactly what the fix wrote, but may differ elsewhere.
async function undoFix(io, receipts) {
  for (const r of receipts) {
    if (!io.mayWrite(r.path)) throw new Error("This desk may not change " + nameOfPath(r.path) + ".");
    if (undoneText(await io.read(r.path), r) === null) throw new Error(nameOfPath(r.path) + " no longer holds exactly what the fix wrote, so it was left as it is. Nothing was undone.");
  }
  const done = [];
  try {
    for (const r of receipts) {
      let was = null, wrote = null;
      await io.process(r.path, (cur) => {
        const next = undoneText(cur, r);
        if (next === null) throw new Error(nameOfPath(r.path) + " has changed since the fix.");
        was = cur;
        wrote = next;
        return next;
      });
      done.push({ path: r.path, was, wrote });
    }
  } catch (error) {
    for (const d of done.reverse()) { try { await io.process(d.path, (cur) => (cur === d.wrote ? d.was : cur)); } catch (e) { /* left as it is */ } }
    throw error;
  }
}

// The change a fix would make, per note, for the review step: { path, name, ok, error, changed, lines }, each line
// { kind: "del"|"add"|"ctx"|"gap", n, text }. Numbers are line numbers in the note as it will be after the fix (a removed line
// keeps the number it has now). context = how many unchanged lines to show on each side (Infinity: the whole note). Where the
// change sits inside a property list, the name of the property is always shown, with a gap mark when it is far above.
function previewFix(texts, edits, { context = 4 } = {}) {
  const out = [];
  for (const path of [...new Set(edits.map((e) => e.path))]) {
    const before = texts.get(path);
    if (before === undefined) { out.push({ path, name: nameOfPath(path), ok: false, error: "The note could not be read.", lines: [] }); continue; }
    const r = applyEdits(before, edits.filter((e) => e.path === path));
    if (!r.ok) { out.push({ path, name: nameOfPath(path), ok: false, error: r.error, lines: [] }); continue; }
    const { at, removed, added } = changedRegion(before, r.text);
    const now = splitLines(r.text).map(bare);
    if (now.length > 1 && now[now.length - 1] === "") now.pop(); // the empty piece after the last line break is not a line
    const span = frontmatterSpan(splitLines(r.text));
    const lines = [];
    const from = context === Infinity ? 0 : Math.max(0, at - context);
    // the property the change sits under: the nearest unindented "key:" line above it
    let head = -1;
    if (context !== Infinity) for (let i = at - 1; i >= 0; i--) { if (/^[A-Za-z_][\w-]*:/.test(now[i])) { head = i; break; } if (/^---\s*$/.test(now[i])) break; }
    if (head >= 0 && head < from) {
      lines.push({ kind: "ctx", n: head + 1, text: now[head] });
      if (head + 1 < from) lines.push({ kind: "gap", n: 0, text: "" });
    } else if (from > 0) lines.push({ kind: "gap", n: 0, text: "" });
    for (let i = from; i < at; i++) lines.push({ kind: "ctx", n: i + 1, text: now[i] });
    removed.forEach((text, i) => lines.push({ kind: "del", n: at + i + 1, text }));
    added.forEach((text, i) => lines.push({ kind: "add", n: at + i + 1, text }));
    const tailAt = at + added.length;
    const to = context === Infinity ? now.length : Math.min(now.length, tailAt + context);
    for (let i = tailAt; i < to; i++) lines.push({ kind: "ctx", n: i + 1, text: now[i] });
    if (to < now.length) lines.push({ kind: "gap", n: 0, text: "" });
    out.push({ path, name: nameOfPath(path), ok: true, changed: r.text !== before, where: span && at >= span.from && at <= span.to ? "In the properties, line " + (at + 1) : "In the note body, line " + (at + 1), total: now.length, lines });
  }
  return out;
}

// The pieces of a fix the reader may reword before it is written: [{ index, field, label, value }].
function editableParts(edits) {
  return edits.map((e, index) => e.op === "line" ? { index, field: "after", label: "The line in " + nameOfPath(e.path), value: e.after }
    : e.op === "list" ? { index, field: "add", label: "Added to " + e.key + " in " + nameOfPath(e.path), value: e.add }
    : e.op === "set" ? { index, field: "value", label: e.key + " in " + nameOfPath(e.path), value: e.value } : null).filter(Boolean);
}

// ---------- detection ----------

function levenshtein(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      low = Math.min(low, cur[j]);
    }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
const normName = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const audienceKey = (fm) => { const a = azurAudienceList(fm.visible_to); return a === null ? "public" : JSON.stringify([azurPrivNorm(fm.author), [...new Set(a)].sort()]); };

// The line numbers of a note's body that are never scanned or shown: code, the generated Record, secret callouts.
function skippedBody(lines, from) {
  const skip = new Set();
  let fence = "";
  for (let i = from; i < lines.length; i++) {
    const line = bare(lines[i]);
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ""; skip.add(i); continue; }
    if (fence) { skip.add(i); continue; }
    const secret = AZUR_SECRET_HEAD.exec(line);
    if (secret || /^>\s*\[!azur-auto\]/.test(line)) {
      const depth = secret ? secret[1].replace(/\s/g, "").length : 1;
      skip.add(i);
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]) && (/^\s*((?:>\s?)+)/.exec(lines[i + 1])[1].replace(/\s/g, "").length >= depth)) skip.add(++i);
    }
  }
  return skip;
}

// entries: [{ path, name, category, type, fm, text }] the reader may see; resolve(target, sourcePath) -> path | undefined.
// opts: { acked: Set of issue ids, ageLimit }. Pure: reads nothing else, writes nothing.
function findContinuityIssues(entries, resolve, opts = {}) {
  const acked = opts.acked || new Set(), ageLimit = opts.ageLimit || AGE_LIMIT;
  const cat = (e) => flat(e.category ?? e.fm?.category)[0] || "";
  const list = entries.map((e) => ({ ...e, category: cat(e), fm: e.fm || {}, text: e.text || "" }));
  const byPath = new Map(list.map((e) => [e.path, e]));
  const isChar = (e) => !!e && characterCategory(e.category);
  const at = (target, from) => { const p = resolve(target, from); return p ? byPath.get(p) || null : null; };
  const graph = azurLoreGraph(list.map((e) => ({ path: e.path, name: e.name, type: String(e.fm.type ?? "").trim(), category: e.category, fm: e.fm })), resolve);
  const issues = [];
  const chars = list.filter(isChar);
  const linkTo = (target, from) => {
    const base = target.name;
    return "[[" + (resolve(base, from) === target.path ? base : target.path.replace(/\.md$/i, "")) + "]]";
  };
  const born = (e) => azurLoreDate(e.fm.start);

  const add = (issue) => {
    issue.id = issue.code + "|" + issue.idParts.join("|");
    delete issue.idParts;
    if (acked.has(issue.id)) return;
    issue.files = [...new Set(issue.evidence.map((x) => x.path).concat(issue.files || []))];
    issue.people = [...new Set(issue.people)].filter((p) => byPath.has(p));
    issue.fixes = issue.fixes.filter(Boolean);
    issues.push(issue);
  };
  const ackFix = (label) => ({ id: "ack", label, ack: true });
  const noteFix = (label, entry, text) => ({ id: "note", label, ack: true, edits: [{ op: "list", path: entry.path, key: NOTES_KEY, add: text }] });
  const editableLine = (ev) => ev.line >= 0;
  const lineEdit = (ev, after) => ({ op: "line", path: ev.path, line: ev.line, before: ev.raw, after });
  const periodRows = (e) => relationshipRows(e.fm).map((raw) => ({ raw: String(raw ?? "").trim(), p: parseRelationshipPeriod(raw) })).filter((r) => r.p);
  const otherChar = (e, p) => {
    if (!Object.hasOwn(CHARACTER_RELATIONSHIPS, p.key)) return null;
    const t = at(periodLinkTarget(p.link), e.path);
    return isChar(t) && t.path !== e.path ? t : null;
  };

  // ----- the checks the plugin already had, filed under the board's kinds
  const IMPORTED = {
    "participant-after-death": { kind: "Dates", title: (i) => `${i.related[0].name} takes part in ${i.note.name} after dying`, keys: [["note", "start"], ["rel", "end"]] },
    "participant-before-birth": { kind: "Dates", title: (i) => `${i.related[0].name} takes part in ${i.note.name} before being born`, keys: [["note", "start"], ["rel", "start"]] },
    "cause-starts-later": { kind: "Dates", title: (i) => `${i.note.name} starts before its cause, ${i.related[0].name}`, keys: [["note", "start"], ["rel", "start"]] },
    "event-causes-itself": { kind: "Dates", title: (i) => `${i.note.name} is listed as its own cause`, keys: [["note", "caused_by"]] },
    "invalid-relationship-period": { kind: "Ties", title: (i) => `${i.note.name} has a relationship period that cannot be read`, keys: [["note", "relationship_periods"]] },
    "overlapping-relationship-periods": { kind: "Ties", title: (i) => `${i.note.name} has overlapping relationship periods`, keys: [["note", "relationship_periods"]] },
    "invalid-relationship-character": { kind: "Ties", title: (i) => `${i.note.name} has a dated tie to the wrong kind of entry`, keys: [["note", "relationship_periods"]] },
    "location-cycle": { kind: "Places", title: (i) => i.message.replace(/\.$/, "").replace(/^Circular location hierarchy: /, "Places inside each other: "), keys: [["note", "part_of"]] },
  };
  for (const it of azurContinuityIssues(graph)) {
    const spec = IMPORTED[it.code];
    const note = byPath.get(it.note.path);
    if (!spec || !note) continue;
    const related = (it.related || []).map((r) => byPath.get(r.path)).filter(Boolean);
    const view = { note, related, message: it.message };
    const evidence = spec.keys.map(([who, key]) => keyEvidence(who === "note" ? note : related[0] || note, key));
    if (it.code === "location-cycle") for (const r of related) evidence.push(keyEvidence(r, "part_of"));
    add({
      kind: spec.kind, code: it.code, title: spec.title(view), why: it.message, evidence,
      people: [note.path, ...related.map((r) => r.path)], idParts: [note.path, ...related.map((r) => r.path)],
      fixes: [ackFix("Not a mistake")],
      seen: spec.kind === "Dates" ? [["Timeline", 1], ["Story threads", 1], ["Life of a character", related.length ? 1 : 0]].filter((s) => s[1])
        : spec.kind === "Places" ? [["Location tree", 1 + related.length]] : [["World graph, by year", 1], ["Relationship matrix", 1]],
    });
  }

  // ----- Dates: the same tie written on both notes with different dates
  const claims = new Map();
  for (const e of chars) for (const r of periodRows(e)) {
    const t = otherChar(e, r.p);
    if (!t) continue;
    const id = relationshipId({ key: r.p.key, from: e.path, to: t.path });
    if (!claims.has(id)) claims.set(id, new Map());
    const by = claims.get(id);
    if (!by.has(e.path)) by.set(e.path, []);
    by.get(e.path).push({ e, t, ...r });
  }
  for (const [tieId, by] of claims) {
    if (by.size !== 2) continue;
    const [sa, sb] = [...by.values()];
    const same = (x, y) => dateText(x.p.from) === dateText(y.p.from) && dateText(x.p.to) === dateText(y.p.to);
    const ra = sa.slice(), rb = sb.slice();
    for (let i = ra.length - 1; i >= 0; i--) {
      const j = rb.findIndex((y) => same(ra[i], y));
      if (j >= 0) { ra.splice(i, 1); rb.splice(j, 1); }
    }
    if (ra.length !== 1 || rb.length !== 1 || !loreRangeOverlaps(ra[0].p, rb[0].p.from, rb[0].p.to)) continue;
    const [A, B] = [ra[0], rb[0]];
    const fromDiff = dateText(A.p.from) !== dateText(B.p.from), toDiff = dateText(A.p.to) !== dateText(B.p.to);
    const hotOf = (x) => fromDiff && toDiff ? dateText(x.p.from) + ".." + dateText(x.p.to) : fromDiff ? dateText(x.p.from) : dateText(x.p.to);
    const evs = [A, B].map((x) => evidenceLine(x.e, findItemLine(x.e, x.raw), hotOf(x)));
    const rewrite = (to, from) => {
      const target = rangeParts(to.raw), src = rangeParts(from.raw);
      const ev = evs[to === A ? 0 : 1];
      if (!target || !src || !editableLine(ev) || !ev.raw.includes(to.raw)) return null;
      const row = rangeRow(target, fromDiff ? src.from : target.from, toDiff ? src.to : target.to);
      return [lineEdit(ev, ev.raw.replace(to.raw, () => row))];
    };
    const toB = rewrite(B, A), toA = rewrite(A, B);
    const keys = [A.p.key, B.p.key];
    add({
      kind: "Dates", code: "tie-dates", people: [A.e.path, B.e.path], evidence: evs, idParts: [tieId, A.raw, B.raw],
      title: `${A.e.name} and ${B.e.name}: ${hotOf(A)} or ${hotOf(B)}?`,
      why: `Both notes write this tie but give it different dates. ${A.e.name} says ${hotOf(A)}; ${B.e.name} says ${hotOf(B)}. The Life of each character and the year filters read their own note.`,
      fixes: [
        toB && { id: "a", label: `Use ${hotOf(A)} in both`, edits: toB },
        toA && { id: "b", label: `Use ${hotOf(B)} in both`, edits: toA },
        noteFix("Both are true: add a note", A.e, `${A.e.name} and ${B.e.name} (${keys[0]}): ${hotOf(A)} here, ${hotOf(B)} on ${B.e.name}'s note. Both stand.`),
      ],
      seen: [["Life of " + A.e.name, 1], ["Life of " + B.e.name, 1], ["World graph, by year", 1], ...(keys.some((k) => ["parents", "children", "siblings", "family", "spouses", "partners"].includes(k)) ? [["Family tree", 1]] : [])],
    });
  }
  // marriage and divorce years in tie_details, written on both notes
  const seenPairs = new Set();
  for (const e of chars) for (const key of ["spouses", "partners", "lovers"]) for (const item of flat(e.fm[key])) {
    const t = at(targetOf(item), e.path);
    if (!isChar(t) || t.path === e.path) continue;
    const pair = [e.path, t.path].sort().join("\u0000");
    if (seenPairs.has(pair)) continue;
    const say = (x, y) => {
      const text = azurTieFor(azurTieDetails(x.fm), "[[" + y.name + "]]") || azurTieFor(azurTieDetails(x.fm), "[[" + y.path.replace(/\.md$/i, "") + "]]");
      const raw = azurTieList(x.fm.tie_details).find((r) => { const sp = azurTieSplit(r); return azurTieNorm(sp.link) === azurTieNorm(y.path) || azurTieNorm(sp.link) === normName(y.name); }) || "";
      return { x, text, raw, ...spouseDates(text) };
    };
    const a = say(e, t), b = say(t, e);
    if (!a.raw || !b.raw) continue;
    seenPairs.add(pair);
    for (const [field, word] of [["married", "marriage"], ["divorced", "divorce"]]) {
      if (!a[field] || !b[field] || dateText(a[field]) === dateText(b[field])) continue;
      const evs = [a, b].map((s) => evidenceLine(s.x, findItemLine(s.x, s.raw), s[field]));
      const swap = (ev, from, to) => editableLine(ev) && ev.raw.split(from).length === 2 ? [lineEdit(ev, ev.raw.replace(from, () => to))] : null;
      const toB = swap(evs[1], b[field], a[field]), toA = swap(evs[0], a[field], b[field]);
      add({
        kind: "Dates", code: "marriage-dates", people: [e.path, t.path], evidence: evs, idParts: [pair, field, a.raw, b.raw],
        title: `${e.name} and ${t.name}: ${word} in ${a[field]} or ${b[field]}?`,
        why: `${e.name}'s note and ${t.name}'s note give different years for the ${word}.`,
        fixes: [
          toB && { id: "a", label: `Use ${a[field]} in both`, edits: toB },
          toA && { id: "b", label: `Use ${b[field]} in both`, edits: toA },
          noteFix("Both are true: add a note", e, `${e.name} and ${t.name}: ${word} ${a[field]} here, ${b[field]} on ${t.name}'s note. Both stand.`),
        ],
        seen: [["Family tree", 1], ["Life of " + e.name, 1], ["Life of " + t.name, 1]],
      });
    }
  }

  // ----- Ages
  const events = (e) => graph.incoming(e.path, "participants").filter(azurIsHistoricalEvent);
  for (const e of chars) {
    const b = born(e);
    if (!b || truthy(e.fm.ageless)) continue;
    const died = azurLoreDate(e.fm.end);
    const bornEv = () => { const i = findKeyLine(e, "start"); return evidenceLine(e, i, i < 0 ? "" : keyValueText(bare(linesOf(e)[i]), "start")); };
    let last = null, years = 0, word = "";
    if (died) {
      years = died.year - b.year;
      if (years > ageLimit) { const i = findKeyLine(e, "end"); last = evidenceLine(e, i, i < 0 ? "" : keyValueText(bare(linesOf(e)[i]), "end")); word = "died at"; }
    } else {
      let best = null;
      const offer = (year, make) => { if (best === null || year > best.year) best = { year, make }; };
      for (const r of periodRows(e)) for (const side of ["from", "to"]) {
        const d = azurLoreDate(r.p[side]);
        if (d) offer(d.year, () => evidenceLine(e, findItemLine(e, r.raw), dateText(r.p[side])));
      }
      for (const raw of factionRoleRows(e.fm)) {
        const p = parseFactionRole(raw);
        if (!p) continue;
        for (const side of ["from", "to"]) {
          const d = azurLoreDate(p[side]);
          if (d) offer(d.year, () => evidenceLine(e, findItemLine(e, String(raw).trim()), dateText(p[side])));
        }
      }
      for (const ev of events(e)) {
        const d = azurLoreDate(ev.fm.start);
        const entry = byPath.get(ev.path);
        if (d && entry) offer(d.year, () => { const i = findKeyLine(entry, "start"); return evidenceLine(entry, i, i < 0 ? "" : keyValueText(bare(linesOf(entry)[i]), "start")); });
      }
      if (best && best.year - b.year > ageLimit) { years = best.year - b.year; last = best.make(); word = "would be"; }
    }
    if (!last) continue;
    add({
      kind: "Ages", code: died ? "age-at-death" : "age", people: [e.path], evidence: [bornEv(), last], idParts: [e.path, String(e.fm.start), String(years)],
      title: died ? `${e.name} died at ${years}` : `${e.name} would be ${years} years old`,
      why: `Born in ${azurLoreDateText(b)}, ${died ? "died in " + azurLoreDateText(died) : "and still named in " + last.hot}: more than ${ageLimit} years. Fine for a spirit; a slip for a person.`,
      fixes: [{ id: "ageless", label: `${e.name} does not age: mark ageless`, edits: [{ op: "set", path: e.path, key: "ageless", value: "true" }] }, ackFix("Not a mistake")],
      seen: [["Life of " + e.name, 1], ["Timeline", 1], ["Date calculator", 1]],
    });
  }

  // ----- Ties: dated before a birth
  const early = new Map();
  for (const e of chars) for (const r of periodRows(e)) {
    const t = otherChar(e, r.p);
    if (!t || r.p.from === null) continue;
    const from = azurLoreDate(r.p.from);
    const late = [e, t].map((x) => ({ x, d: born(x) })).filter((x) => x.d).sort((m, n) => n.d.ordinal - m.d.ordinal)[0];
    if (!from || !late || !loreDateBefore(from, late.d)) continue;
    const id = relationshipId({ key: r.p.key, from: e.path, to: t.path });
    if (!early.has(id)) early.set(id, { late, rows: [], names: [e, t] });
    early.get(id).rows.push({ e, ...r, from });
  }
  for (const [tieId, g] of early) {
    const { late, rows, names } = g, first = rows[0];
    const bi = findKeyLine(late.x, "start");
    const bornEv = evidenceLine(late.x, bi, bi < 0 ? "" : keyValueText(bare(linesOf(late.x)[bi]), "start"));
    const rowEvs = rows.map((r) => evidenceLine(r.e, findItemLine(r.e, r.raw), dateText(r.p.from)));
    const bornText = azurLoreDateText(late.d);
    const wholly = rows.some((r) => r.p.to !== null && loreRangeEnd(r.p.to) < late.d.ordinal);
    const edits = rows.map((r, i) => {
      const parts = rangeParts(r.raw), ev = rowEvs[i];
      return parts && editableLine(ev) && ev.raw.includes(r.raw) ? lineEdit(ev, ev.raw.replace(r.raw, () => rangeRow(parts, bornText, parts.to))) : null;
    });
    const n = late.d.year - first.from.year;
    add({
      kind: "Ties", code: "tie-before-birth", people: names.map((x) => x.path), evidence: [bornEv, rowEvs[0]], idParts: [tieId, bornText, ...rows.map((r) => r.raw)],
      title: `${names[0].name} and ${names[1].name} are tied ${n > 0 ? plural(n, "year", "years") + " " : ""}before ${late.x.name} is born`,
      why: `The tie starts in ${azurLoreDateText(first.from)}, but ${late.x.name} is born in ${bornText}. A tie cannot begin before one of the two exists.`,
      fixes: [!wholly && edits.every(Boolean) && { id: "start", label: `Start the tie at ${bornText}`, edits }, ackFix("Not a mistake")],
      seen: [["Life of " + names[0].name, 1], ["Life of " + names[1].name, 1], ["World graph, by year", 1]],
    });
  }

  // ----- Ties: listed by one side only
  const confirms = (b, mirrorKey, a, key) => {
    if (flat(b.fm[mirrorKey]).some((it) => at(targetOf(it), b.path)?.path === a.path)) return true;
    const want = relationshipId({ key, from: a.path, to: b.path });
    return periodRows(b).some((r) => at(periodLinkTarget(r.p.link), b.path)?.path === a.path && relationshipId({ key: r.p.key, from: b.path, to: a.path }) === want);
  };
  for (const a of chars) for (const key of Object.keys(MIRROR)) for (const item of flat(a.fm[key])) {
    const b = at(targetOf(item), a.path);
    if (!isChar(b) || b.path === a.path || confirms(b, MIRROR[key], a, key)) continue;
    const il = findItemLine(a, item);
    const ev = evidenceLine(a, il, String(item).trim());
    ev.a = key + ": " + ev.a;
    const have = flat(b.fm[MIRROR[key]]).map((it) => targetOf(it).split("/").pop());
    const say = { path: b.path, note: b.name, line: -1, raw: "", a: MIRROR[key] + ": " + (have.length ? have.join(", ") : "(nothing listed)"), hot: "", b: "" };
    const mayAdd = azurFmVisible(b.fm) && audienceKey(a.fm) === audienceKey(b.fm);
    add({
      kind: "Ties", code: "one-sided-tie", people: [a.path, b.path], evidence: [ev, say], idParts: [a.path, key, b.path],
      title: `${a.name} lists ${b.name} under ${key.replace(/_/g, " ")}; ${b.name} says nothing back`,
      why: `The tie is written on ${a.name}'s note only, so ${b.name}'s page, graph and wheel leave ${a.name} out.`,
      fixes: [mayAdd && { id: "add", label: `Add the tie to ${b.name}'s page`, edits: [{ op: "list", path: b.path, key: MIRROR[key], add: linkTo(a, b.path) }] }, ackFix("One-sided on purpose")],
      seen: [["Relations wheel", 2], ["Local graph", 2], ...(["parents", "children", "siblings", "family", "spouses", "partners"].includes(key) ? [["Family tree", 1]] : [])],
    });
  }

  // ----- Places: one person at two unrelated places on overlapping days
  const partOf = (loc) => {
    const seen = new Set([loc.path]), stack = [loc];
    while (stack.length) for (const p of graph.outgoing(stack.pop().path, "part_of")) if (!seen.has(p.path)) { seen.add(p.path); stack.push(p); }
    return seen;
  };
  const dayRange = (ev) => {
    const s = azurLoreDate(ev.fm.start), x = String(ev.fm.end ?? "").trim() ? azurLoreDate(ev.fm.end) : s;
    return s && x && s.month !== undefined && x.month !== undefined ? { s: s.ordinal, e: x.ordinal } : null;
  };
  for (const p of chars) {
    const evs = events(p).map((ev) => ({ ev, r: dayRange(ev), places: graph.outgoing(ev.path, "associated_locations").filter(azurIsLoreLocation) })).filter((x) => x.r && x.places.length);
    for (let i = 0; i < evs.length; i++) for (let j = i + 1; j < evs.length; j++) {
      const A = evs[i], B = evs[j];
      if (A.r.s > B.r.e || B.r.s > A.r.e) continue;
      if (A.places.some((x) => B.places.some((y) => partOf(x).has(y.path) || partOf(y).has(x.path)))) continue;
      const day = azurLoreDateText(azurLoreDate(dateOfOrdinal(Math.max(A.r.s, B.r.s))));
      const ents = [A, B].map((x) => byPath.get(x.ev.path));
      if (ents.some((x) => !x)) continue;
      const evidence = ents.map((x, k) => { const idx = findKeyLine(x, "start"); const ev = evidenceLine(x, idx, idx < 0 ? "" : keyValueText(bare(linesOf(x)[idx]), "start")); ev.note = x.name + " · " + [A, B][k].places.map((l) => l.name).join(", "); return ev; });
      add({
        kind: "Places", code: "two-places", people: [p.path], evidence, idParts: [p.path, A.ev.path, B.ev.path],
        title: `${p.name} is in two places on ${day}`,
        why: `${A.ev.name} (${A.places.map((l) => l.name).join(", ")}) and ${B.ev.name} (${B.places.map((l) => l.name).join(", ")}) both take in ${p.name} on ${day}, and neither place lies inside the other.`,
        fixes: [noteFix("Both are true: add a note", ents[0], `${p.name} is at ${A.places[0].name} and ${B.places[0].name} on ${day}; both stand.`), ackFix("Not a mistake")],
        seen: [["Story threads", 2], ["Location tree", A.places.length + B.places.length], ["Life of " + p.name, 1]],
      });
    }
  }

  // ----- Names: a link to nothing that is a slip for a note that exists
  const pool = new Map();
  const poolAdd = (name, entry) => { const k = normName(name); if (k) { if (!pool.has(k)) pool.set(k, new Set()); pool.get(k).add(entry); } };
  for (const e of list) { poolAdd(e.name, e); for (const al of flat(e.fm.aliases)) poolAdd(al, e); }
  const missing = new Map();
  const LINK = /(!?)\[\[([^\]\r\n|#]+)((?:#[^\]\r\n|]*)?)((?:\|[^\]\r\n]*)?)\]\]/g;
  for (const e of list) {
    const lines = linesOf(e), span = spanOf(e);
    if (!span && !e.text) continue;
    const skip = skippedBody(lines, span ? span.close + 1 : 0);
    for (let i = 0; i < lines.length; i++) {
      if (skip.has(i)) continue;
      if (span && i > span.to && i <= span.close) continue;
      if (span && i >= span.from && i <= span.to && /^(cover_image|dated_images|cover_focus)\s*:/.test(bare(lines[i]))) continue;
      const raw = bare(lines[i]);
      for (const m of raw.matchAll(LINK)) {
        if (m[1]) continue;
        const target = m[2].trim(), name = target.split("/").pop().replace(/\.md$/i, "").trim();
        if (!name || NON_NOTE.test(name) || /^[a-z][a-z0-9+.-]*:\/\//i.test(target) || resolve(target, e.path)) continue;
        const k = normName(name);
        if (!missing.has(k)) missing.set(k, []);
        missing.get(k).push({ e, line: i, raw, target, name, index: m.index, tail: m[3] + m[4] });
      }
    }
  }
  for (const [k, hits] of missing) {
    if (pool.has(k) || k.length < 5) continue;
    const max = k.length <= 7 ? 1 : 2;
    let best = null, tie = false, bestD = max + 1;
    for (const [pk, owners] of pool) {
      const d = levenshtein(k, pk, max);
      if (d > max) continue;
      if (d < bestD) { bestD = d; best = [...owners]; tie = false; } else if (d === bestD) { tie = true; }
    }
    if (!best || tie || best.length !== 1) continue;
    const cand = best[0];
    const noteCount = new Set(hits.map((h) => h.e.path)).size;
    const shown = [];
    for (const h of hits) if (shown.length < 2 && !shown.some((s) => s.path === h.e.path && s.line === h.line)) {
      const before = h.raw.slice(0, h.index) + "[[", after = h.raw.slice(h.index + 2 + h.target.length);
      shown.push({ path: h.e.path, note: h.e.name, line: h.line, raw: h.raw, a: crop(before, true), hot: h.target, b: crop(after, false) });
    }
    const byLine = new Map();
    for (const h of hits) { if (!byLine.has(h.e.path + "\u0000" + h.line)) byLine.set(h.e.path + "\u0000" + h.line, { e: h.e, line: h.line, raw: h.raw }); }
    const edits = [];
    for (const l of byLine.values()) {
      const newName = resolve(cand.name, l.e.path) === cand.path ? cand.name : cand.path.replace(/\.md$/i, "");
      const after = l.raw.replace(LINK, (all, bang, target, head, alias) => {
        const nm = target.trim().split("/").pop().replace(/\.md$/i, "").trim();
        if (bang || normName(nm) !== k || resolve(target.trim(), l.e.path)) return all;
        const prefix = /\//.test(target) ? target.trim().replace(/[^/]*$/, "") : "";
        return "[[" + prefix + newName + head + alias + "]]";
      });
      if (after !== l.raw) edits.push({ op: "line", path: l.e.path, line: l.line, before: l.raw, after });
    }
    const written = hits[0].name;
    add({
      kind: "Names", code: "misspelled-name", people: [cand.path], evidence: shown, files: [cand.path], idParts: [k, cand.path],
      title: `${cand.name} is spelled ${written} in ${plural(noteCount, "note", "notes")}`,
      why: `${plural(hits.length, "link points", "links point")} to a note that does not exist, so ${hits.length === 1 ? "it shows" : "they show"} as missing. ${cand.name} is one or two letters away.`,
      fixes: [
        edits.length === byLine.size && { id: "rename", label: `Rename all ${hits.length} to ${cand.name}`, edits },
        { id: "alias", label: `Keep ${written} as another name`, ack: true, edits: [{ op: "list", path: cand.path, key: "aliases", add: written }] },
      ],
      seen: [["Missing links", hits.length], ["Names without a note", 1], ["Mentions of " + cand.name, hits.length]],
    });
  }

  // ----- Factions: still listed after the last dated membership ended
  for (const f of list) {
    if (allianceActor(f.category, f.fm.faction_type) !== "organization") continue;
    const open = new Map();
    for (const item of flat(f.fm.members)) {
      const c = at(targetOf(item), f.path);
      if (isChar(c)) open.set(c.path, { how: "members", raw: String(item).trim() });
    }
    const last = new Map();
    for (const row of membershipLog(f.fm[MEMBERSHIP_LOG])) {
      const c = at(targetOf(row.link), f.path);
      if (!isChar(c)) continue;
      const prev = last.get(c.path);
      if (!prev || row.day.ordinal >= prev.day.ordinal) last.set(c.path, row);
    }
    const logRaw = (row) => [].concat(f.fm[MEMBERSHIP_LOG] ?? []).map((r) => String(r).trim())
      .find((r) => r.replace(/\s+/g, " ").toLowerCase() === (row.action + " " + row.date + " " + row.link).toLowerCase()) || "";
    for (const [cp, row] of last) {
      if (row.action === "left") open.delete(cp);
      else open.set(cp, { how: "log", raw: logRaw(row), ordinal: row.day.ordinal });
    }
    for (const [cp, claim] of open) {
      const c = byPath.get(cp);
      const spans = [];
      for (const raw of factionRoleRows(c.fm)) {
        const p = parseFactionRole(raw);
        if (p && at(periodLinkTarget(p.link), c.path)?.path === f.path) spans.push({ raw: String(raw).trim(), from: p.from, to: p.to });
      }
      for (const r of periodRows(c)) if (r.p.key === "members" && at(periodLinkTarget(r.p.link), c.path)?.path === f.path) spans.push({ raw: r.raw, from: r.p.from, to: r.p.to });
      if (!spans.length || spans.some((s) => s.to === null)) continue;
      if (flat(c.fm.members).some((it) => at(targetOf(it), c.path)?.path === f.path)) continue;
      const end = spans.reduce((m, s) => (loreRangeEnd(s.to) > loreRangeEnd(m.to) ? s : m));
      if (claim.ordinal !== undefined && claim.ordinal > loreRangeEnd(end.to)) continue;
      const endText = dateText(end.to);
      const cEv = evidenceLine(c, findItemLine(c, end.raw), endText);
      const fi = claim.raw ? findItemLine(f, claim.raw) : -1;
      const fEv = evidenceLine(f, fi, claim.raw);
      fEv.note = f.name;
      add({
        kind: "Factions", code: "stale-membership", people: [c.path, f.path], evidence: [cEv, fEv], idParts: [f.path, c.path, end.raw, claim.raw],
        title: `${c.name} is still listed in ${f.name} after leaving in ${endText}`,
        why: `${c.name}'s own note ends the membership in ${endText}, but ${f.name} still counts ${c.name} among its members, so its chart and roster show ${c.name} as a member.`,
        fixes: [azurFmVisible(f.fm) && { id: "left", label: `End ${c.name}'s membership at ${endText}`, edits: [{ op: "list", path: f.path, key: MEMBERSHIP_LOG, add: "left " + endText + " " + linkTo(c, f.path) }] }, ackFix("Left in secret: keep it")],
        seen: [["Faction chart", 1], ["Diplomacy roster", 1], ["Life of " + c.name, 1]],
      });
    }
  }

  const order = (i) => KINDS.indexOf(i.kind);
  return issues.sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title));
}
// 6770304 -> "0677-03-04"
function dateOfOrdinal(o) {
  const y = Math.floor(o / 10000), rest = o - y * 10000;
  return String(y).padStart(4, "0") + "-" + String(Math.floor(rest / 100)).padStart(2, "0") + "-" + String(rest % 100).padStart(2, "0");
}

const countsByKind = (issues) => {
  const out = { All: issues.length };
  for (const k of KINDS) out[k] = issues.filter((i) => i.kind === k).length;
  return out;
};

module.exports = {
  VIEW_TYPE, KINDS, AGE_LIMIT,
  addListItem, applyEdits, applyFix, changedRegion, countsByKind, editableParts, findContinuityIssues, levenshtein, previewFix, undoFix, undoneText,
  azurContinuity: null,
};

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const setting = (key, fallback) => (plugin.settings && plugin.settings[key] !== undefined ? plugin.settings[key] : fallback);
  const save = (key, value) => {
    if (!plugin.settings) return;
    plugin.settings[key] = value;
    Promise.resolve(plugin.saveSettings?.()).catch((e) => console.error("Lorebook Continuity desk: could not save settings", e));
  };
  const fileOf = (path) => { const f = app.vault.getAbstractFileByPath(path); return f && f.extension === "md" ? f : null; };

  class ContinuityView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.issues = [];
      this.kind = "All";
      this.sel = "";
      this.done = [];
      this.error = "";
      this.busy = false;
      this.scanning = false;
      this.scanned = false;
      this.token = 0;
      this.review = null; // { issueId, fix, edits, texts, preview }: a fix being looked over before anything is written
      this.mode = "open"; // "open": what still needs a look; "resolved": what was fixed or left alone, to take back or look at again
      this.resSel = "";
      this.ackedIssues = []; // issues the reader said to leave alone, found again by the last check
      this.staleAcked = []; // ids of such decisions that match nothing any more
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Continuity desk"; }
    getIcon() { return "list-checks"; }
    get live() { return setting("continuityLive", true) !== false; }
    get acked() { return new Set(Array.isArray(setting("continuityAcked", [])) ? setting("continuityAcked", []) : []); }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-cont");
      this.shell = root.createDiv({ cls: "azur-cont-shell" });
      azurWatchV2(this, () => this.render());
      const queue = () => {
        if (!this.live || this.busy) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.scan(), 1200);
      };
      this.registerEvent(app.metadataCache.on("changed", queue));
      this.registerEvent(app.vault.on("delete", queue));
      this.registerEvent(app.vault.on("rename", queue));
      this.render();
      this.scan();
    }
    async onClose() { clearTimeout(this.timer); clearTimeout(this.later); this.token++; }

    // ----- data -----
    async scan() {
      const mine = ++this.token;
      this.scanning = true;
      this.renderBar();
      try {
        const inScope = azurScope(plugin.settings, "");
        const files = app.vault.getMarkdownFiles().filter((f) => inScope(f.path));
        const entries = [];
        await Promise.all(files.map(async (f) => {
          const fm = app.metadataCache.getFileCache(f)?.frontmatter;
          if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) return;
          let text = "";
          try { text = await app.vault.cachedRead(f); } catch (e) { console.error("Lorebook Continuity desk: could not read " + f.path, e); }
          entries.push({ path: f.path, name: f.basename, category: flat(fm.category)[0] || "", type: String(fm.type || ""), fm, text });
        }));
        if (mine !== this.token) return;
        entries.sort((a, b) => (a.path < b.path ? -1 : 1));
        this.issues = findContinuityIssues(entries, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path, { acked: this.acked });
        // the issues that were left alone are found again, so they can be looked at and taken back
        const resolve = (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path;
        const everything = findContinuityIssues(entries, resolve, { acked: new Set() });
        const leftAlone = this.acked;
        this.ackedIssues = everything.filter((i) => leftAlone.has(i.id));
        const known = new Set(everything.map((i) => i.id));
        this.staleAcked = [...leftAlone].filter((id) => !known.has(id));
        this.entries = new Map(entries.map((e) => [e.path, e]));
        this.error = this.error && this.keepError ? this.error : "";
        this.keepError = false;
      } catch (e) {
        console.error("Lorebook Continuity desk: check failed", e);
        if (mine === this.token) this.error = "The check could not finish: " + (e && e.message ? e.message : e);
      } finally {
        if (mine === this.token) { this.scanning = false; this.scanned = true; this.render(); }
      }
    }
    get unsettled() {
      const settled = new Set(this.done.map((d) => d.issue.id));
      return this.issues.filter((i) => !settled.has(i.id));
    }
    get shown() { return this.unsettled.filter((i) => this.kind === "All" || i.kind === this.kind); }
    get current() {
      const list = this.shown;
      return list.find((i) => i.id === this.sel) || list[0] || null;
    }
    io(issue) {
      const allowed = new Set(issue.files);
      return {
        read: (p) => app.vault.read(fileOf(p)),
        process: (p, fn) => app.vault.process(fileOf(p), fn),
        mayWrite: (p) => allowed.has(p) && !!fileOf(p) && azurPathVisible(p),
      };
    }

    // ----- actions -----
    // A fix that writes to notes is looked over first: the exact lines are shown, any wording can be changed, and nothing is
    // written until the reader presses the button. A fix that only records a decision is taken at once (and can be undone).
    async startReview(issue, fix) {
      if (this.busy) return;
      if (!fix.edits || !fix.edits.length) { this.apply(issue, fix); return; }
      this.error = "";
      const texts = new Map();
      for (const path of new Set(fix.edits.map((e) => e.path))) {
        const f = fileOf(path);
        try { if (f && azurPathVisible(path)) texts.set(path, await app.vault.read(f)); } catch (e) { /* shown as unreadable */ }
      }
      this.review = { issueId: issue.id, fix, edits: fix.edits.map((e) => ({ ...e })), texts };
      this.render();
    }
    async apply(issue, fix) {
      if (this.busy) return;
      this.review = null;
      this.busy = true;
      this.error = "";
      this.render();
      try {
        const receipts = fix.edits ? await applyFix(this.io(issue), fix.edits) : [];
        if (fix.ack) save("continuityAcked", [...new Set([...this.acked, issue.id])]);
        this.done.push({ issue, fix: fix.label, receipts, acked: !!fix.ack });
        this.sel = "";
      } catch (e) {
        this.error = e && e.message ? e.message : String(e);
        this.keepError = true;
      } finally {
        this.busy = false;
        await this.scan();
        // the metadata cache catches up a moment after a write; look once more so nothing stale is shown
        clearTimeout(this.later);
        this.later = setTimeout(() => this.scan(), 1500);
      }
    }
    async undo(entry) {
      if (this.busy) return;
      this.busy = true;
      this.error = "";
      this.render();
      try {
        if (entry.receipts.length) await undoFix(this.io(entry.issue), entry.receipts);
        if (entry.acked) save("continuityAcked", [...this.acked].filter((id) => id !== entry.issue.id));
        this.done = this.done.filter((d) => d !== entry);
        this.sel = entry.issue.id;
        this.kind = "All";
        this.mode = "open";
      } catch (e) {
        this.error = e && e.message ? e.message : String(e);
        this.keepError = true;
      } finally {
        this.busy = false;
        await this.scan();
        // the metadata cache catches up a moment after a write; look once more so nothing stale is shown
        clearTimeout(this.later);
        this.later = setTimeout(() => this.scan(), 1500);
      }
    }
    // Everything that was settled, newest first: fixes made in this session (with Undo), decisions to leave an issue alone (with
    // Review again) and decisions that match nothing any more (with Forget).
    resolvedItems() {
      const items = [];
      const fixedIds = new Set();
      for (const entry of this.done.slice().reverse()) {
        fixedIds.add(entry.issue.id);
        if (entry.receipts.length && !entry.acked) items.push({ key: "fix|" + entry.issue.id + "|" + items.length, state: "fixed", issue: entry.issue, entry, note: entry.fix });
      }
      for (const issue of this.ackedIssues) items.push({ key: "ack|" + issue.id, state: "left", issue, entry: this.done.find((d) => d.issue.id === issue.id && d.acked), note: "Left alone" });
      for (const id of this.staleAcked) items.push({ key: "stale|" + id, state: "stale", id, note: "Decision with nothing to match" });
      return items;
    }
    get resolvedCount() { return this.resolvedItems().length; }
    // Take back a decision to leave an issue alone: it joins the list of things to look at again.
    reopen(id) {
      save("continuityAcked", [...this.acked].filter((x) => x !== id));
      this.done = this.done.filter((d) => !(d.acked && d.issue.id === id && !d.receipts.length));
      this.mode = "open";
      this.kind = "All";
      this.sel = id;
      this.review = null;
      this.scan();
    }
    forget(id) {
      save("continuityAcked", [...this.acked].filter((x) => x !== id));
      this.staleAcked = this.staleAcked.filter((x) => x !== id);
      this.resSel = "";
      this.renderBar();
      this.render();
    }
    setMode(mode) {
      this.mode = mode;
      this.review = null;
      this.error = "";
      this.render();
    }
    openNote(path, line) {
      const file = fileOf(path);
      if (!file || !azurPathVisible(path)) return;
      const state = line >= 0 ? { eState: { line } } : undefined;
      app.workspace.getLeaf("tab").openFile(file, state).catch((e) => { this.error = "Could not open " + file.basename + ": " + e.message; this.render(); });
    }
    toggleLive() { save("continuityLive", !this.live); this.renderBar(); if (this.live) this.scan(); }

    // ----- the page -----
    btn(parent, text, fn, cls, label) {
      const b = parent.createEl("button", { cls, text, attr: { type: "button" } });
      if (label) b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      return b;
    }
    portrait(parent, path) {
      const entry = this.entries && this.entries.get(path);
      const image = entry && flat(entry.fm.cover_image)[0];
      const dest = image && app.metadataCache.getFirstLinkpathDest(targetOf(image), path);
      if (dest) parent.createEl("img", { cls: "azur-cont-pic", attr: { src: app.vault.getResourcePath(dest), alt: "", loading: "lazy" } });
      else parent.createSpan({ cls: "azur-cont-pic is-initial", text: Array.from(entry ? entry.name : "?")[0].toUpperCase(), attr: { "aria-hidden": "true" } });
    }
    render() {
      const root = this.shell;
      root.empty();
      this.barEl = root.createEl("header", { cls: "azur-view-bar azur-cont-bar" });
      this.renderBar();
      const body = root.createDiv({ cls: "azur-cont-body" });
      const left = body.createEl("aside", { cls: "azur-cont-left", attr: { "aria-label": "Issues" } });
      const right = body.createEl("section", { cls: "azur-cont-right", attr: { "aria-label": "The selected issue" } });
      azurFoldViewHeader(this, plugin, root, this.barEl, { panels: [] });
      if (this.mode === "resolved") { this.renderResolvedLeft(left); this.renderResolvedRight(right); }
      else { this.renderLeft(left); this.renderRight(right); }
    }
    renderResolvedLeft(left) {
      const items = this.resolvedItems();
      left.createDiv({ cls: "azur-cont-lab azur-cont-donehead", text: "Resolved: " + items.length });
      const list = left.createDiv({ cls: "azur-cont-list" });
      const cur = this.currentResolved(items);
      for (const item of items) {
        const row = list.createEl("button", { cls: "azur-cont-row" + (cur && cur.key === item.key ? " is-on" : ""), attr: { type: "button", "aria-pressed": String(!!cur && cur.key === item.key) } });
        row.dataset.kind = item.issue ? item.issue.kind : "Names";
        row.createSpan({ cls: "azur-cont-chip", text: item.issue ? item.issue.kind : "Old" });
        const title = row.createSpan({ cls: "azur-cont-rowtitle" });
        title.createSpan({ text: item.issue ? item.issue.title : item.id.split("|").join(" · ") });
        title.createEl("br");
        title.createSpan({ cls: "azur-cont-lab azur-cont-how", text: item.note });
        const who = row.createSpan({ cls: "azur-cont-who" });
        if (item.issue) for (const p of item.issue.people.slice(0, 2)) this.portrait(who, p);
        row.addEventListener("click", () => { this.resSel = item.key; this.render(); });
      }
      if (!items.length) list.createDiv({ cls: "azur-cont-clear", text: "Nothing has been fixed or left alone yet." });
    }
    currentResolved(items) { return items.find((i) => i.key === this.resSel) || items[0] || null; }
    renderResolvedRight(right) {
      const item = this.currentResolved(this.resolvedItems());
      if (this.error) right.createDiv({ cls: "azur-cont-error", attr: { role: "alert" }, text: this.error });
      if (!item) { right.createDiv({ cls: "azur-cont-empty", text: "When you fix something or say \"Not a mistake\", it is kept here so you can take it back." }); return; }
      if (item.state === "stale") {
        right.createDiv({ cls: "azur-cont-lab azur-cont-kind", text: "Old decision" });
        right.createEl("h3", { cls: "azur-cont-h1", text: item.id.split("|").join(" · ") });
        right.createEl("p", { cls: "azur-cont-why", text: "You told the desk to leave this alone, but it no longer matches anything: the notes were changed, or the people were renamed. It does no harm. You can forget it." });
        const actions = right.createDiv({ cls: "azur-cont-fixes" });
        this.btn(actions, "Forget this decision", () => this.forget(item.id), "azur-cont-btn azur-cont-fix is-primary");
        return;
      }
      const issue = item.issue;
      right.dataset.kind = issue.kind;
      right.createDiv({ cls: "azur-cont-lab azur-cont-kind", text: issue.kind + " · " + item.note });
      right.createEl("h3", { cls: "azur-cont-h1", text: issue.title });
      right.createEl("p", { cls: "azur-cont-why", text: issue.why });
      this.renderEvidence(right, issue);
      right.createEl("h4", { cls: "azur-cont-h", text: item.state === "fixed" ? "Take it back" : "Look at it again" });
      const actions = right.createDiv({ cls: "azur-cont-fixes" });
      if (item.state === "fixed") {
        const b = this.btn(actions, "Undo this fix", () => this.undo(item.entry), "azur-cont-btn azur-cont-fix is-primary", "Undo: " + item.note);
        b.disabled = this.busy;
        right.createEl("p", { cls: "azur-cont-muted", text: "Undo puts back only the lines the fix wrote, and refuses if those lines were changed since. The issue then returns to the open list." });
      } else {
        this.btn(actions, "Review again", () => this.reopen(issue.id), "azur-cont-btn azur-cont-fix is-primary");
        if (item.entry && item.entry.receipts.length) this.btn(actions, "Undo the change too", () => this.undo(item.entry), "azur-cont-btn azur-cont-fix", "Undo: " + item.entry.fix).disabled = this.busy;
        right.createEl("p", { cls: "azur-cont-muted", text: "The issue goes back to the open list, where you can fix it or leave it alone again. Notes are not changed by this." });
      }
    }
    renderBar() {
      const bar = this.barEl;
      if (!bar || !bar.isConnected) return;
      bar.querySelectorAll(".azur-cont-barpart").forEach((n) => n.remove());
      const holder = bar.createDiv({ cls: "azur-cont-barpart" });
      bar.prepend(holder);
      holder.createEl("h2", { cls: "azur-view-title azur-cont-title", text: "Continuity desk" });
      holder.createSpan({ cls: "azur-cont-lab azur-cont-sub", text: "Places where the world disagrees with itself" });
      holder.createSpan({ cls: "azur-cont-grow" });
      const n = this.unsettled.length;
      holder.createSpan({ cls: "azur-cont-lab azur-cont-count" + (n || this.scanning ? "" : " is-clear"), attr: { role: "status" },
        text: this.scanning && !this.scanned ? "Checking…" : n ? n + " to look at" : "All clear" });
      const resolved = this.btn(holder, this.mode === "resolved" ? "Back to what is open" : "Resolved " + this.resolvedCount, () => this.setMode(this.mode === "resolved" ? "open" : "resolved"), "azur-cont-btn azur-cont-resolved" + (this.mode === "resolved" ? " is-on" : ""));
      resolved.setAttribute("aria-pressed", String(this.mode === "resolved"));
      resolved.setAttribute("title", "Look at what was fixed or left alone, take it back or look at it again");
      const again = this.btn(holder, this.scanning ? "Checking…" : "Check again", () => this.scan(), "azur-cont-btn");
      again.disabled = this.scanning || this.busy;
      const live = this.btn(holder, this.live ? "Checking as you write" : "Check only when asked", () => this.toggleLive(), "azur-cont-btn azur-cont-live" + (this.live ? " is-on" : ""));
      live.setAttribute("aria-pressed", String(this.live));
    }
    renderLeft(left) {
      const counts = countsByKind(this.unsettled);
      const filters = left.createDiv({ cls: "azur-cont-filters", attr: { role: "group", "aria-label": "Kind of issue" } });
      for (const k of ["All", ...KINDS]) {
        const b = this.btn(filters, k + " " + counts[k], () => { this.kind = k; this.sel = ""; this.review = null; this.render(); }, "azur-cont-btn azur-cont-filter" + (k === this.kind ? " is-on" : "") + (counts[k] === 0 && k !== this.kind ? " is-empty" : ""));
        b.setAttribute("aria-pressed", String(k === this.kind));
        if (k !== "All") b.dataset.kind = k;
      }
      const list = left.createDiv({ cls: "azur-cont-list" });
      const cur = this.current;
      for (const issue of this.shown) {
        const row = list.createEl("button", { cls: "azur-cont-row" + (cur && cur.id === issue.id ? " is-on" : ""), attr: { type: "button", "aria-pressed": String(!!cur && cur.id === issue.id) } });
        row.dataset.kind = issue.kind;
        row.createSpan({ cls: "azur-cont-chip", text: issue.kind });
        row.createSpan({ cls: "azur-cont-rowtitle", text: issue.title });
        const who = row.createSpan({ cls: "azur-cont-who" });
        for (const p of issue.people.slice(0, 2)) this.portrait(who, p);
        row.addEventListener("click", () => { this.sel = issue.id; this.review = null; this.render(); });
      }
      if (!this.shown.length) list.createDiv({ cls: "azur-cont-clear", text: this.scanned ? "Nothing left here. The world agrees with itself." : "Checking the notes…" });
      left.createDiv({ cls: "azur-cont-lab azur-cont-donehead", text: "Settled this session: " + this.done.length });
      const done = left.createDiv({ cls: "azur-cont-done" });
      for (const d of this.done.slice(-4).reverse()) {
        const row = done.createDiv({ cls: "azur-cont-donerow" });
        row.createSpan({ cls: "azur-cont-donetitle", text: d.issue.title });
        row.createSpan({ cls: "azur-cont-lab azur-cont-how", text: d.fix });
        const u = this.btn(row, "Undo", () => this.undo(d), "azur-cont-link", "Undo: " + d.fix);
        u.disabled = this.busy;
      }
    }
    renderEvidence(right, issue) {
      const ev = right.createDiv({ cls: "azur-cont-ev" });
      for (const e of issue.evidence) {
        const card = ev.createDiv({ cls: "azur-cont-card" });
        card.createDiv({ cls: "azur-cont-lab azur-cont-src", text: e.note });
        const line = card.createDiv({ cls: "azur-cont-line" });
        line.createSpan({ text: e.a });
        if (e.hot) line.createSpan({ cls: "azur-cont-hot", text: e.hot });
        if (e.b) line.createSpan({ text: e.b });
        this.btn(card, "Open the note", () => this.openNote(e.path, e.line), "azur-cont-link", "Open the note " + e.note);
      }
    }
    renderReview(right, issue) {
      const rv = this.review;
      right.createEl("h4", { cls: "azur-cont-h", text: "Look over the change" });
      right.createEl("p", { cls: "azur-cont-muted", text: rv.fix.label + ". Nothing is written until you press the button below." });
      const parts = editableParts(rv.edits);
      rv.context = rv.context || 4;
      const fields = right.createDiv({ cls: "azur-cont-rv-fields" });
      const diffBox = right.createDiv({ cls: "azur-cont-rv-diff-box" });
      const actions = right.createDiv({ cls: "azur-cont-fixes azur-cont-rv-actions" });
      let write = null;
      const draw = () => {
        diffBox.empty();
        rv.preview = previewFix(rv.texts, rv.edits, { context: rv.context });
        for (const note of rv.preview) {
          const box = diffBox.createDiv({ cls: "azur-cont-rv-file" });
          box.createDiv({ cls: "azur-cont-lab azur-cont-src", text: note.name + (note.where ? " · " + note.where : "") });
          if (!note.ok) { box.createDiv({ cls: "azur-cont-error", attr: { role: "alert" }, text: note.error }); continue; }
          if (!note.changed) box.createDiv({ cls: "azur-cont-muted", text: "No change to this note." });
          for (const line of note.lines) {
            if (line.kind === "gap") { box.createDiv({ cls: "azur-cont-rv-gap", text: "⋯", attr: { "aria-hidden": "true" } }); continue; }
            const row = box.createDiv({ cls: "azur-cont-rv-line is-" + line.kind });
            row.createSpan({ cls: "azur-cont-rv-n", text: String(line.n) });
            row.createSpan({ cls: "azur-cont-rv-mark", text: line.kind === "del" ? "−" : line.kind === "add" ? "+" : " ", attr: { "aria-hidden": "true" } });
            row.createSpan({ cls: "azur-cont-rv-text", text: line.text, attr: line.kind === "del" ? { "aria-label": "Removed: " + line.text } : line.kind === "add" ? { "aria-label": "Added: " + line.text } : {} });
          }
        }
        if (write) write.disabled = this.busy || rv.preview.some((n) => !n.ok) || !rv.preview.some((n) => n.changed);
      };
      for (const part of parts) {
        const row = fields.createDiv({ cls: "azur-cont-rv-field" });
        const id = "azur-cont-rv-" + part.index;
        row.createEl("label", { cls: "azur-cont-lab", text: part.label, attr: { for: id } });
        const input = row.createEl("input", { cls: "azur-cont-rv-input", attr: { id, type: "text", value: String(part.value ?? ""), spellcheck: "false" } });
        input.value = String(part.value ?? "");
        input.addEventListener("input", () => { rv.edits[part.index][part.field] = input.value; draw(); });
      }
      write = this.btn(actions, "Write this change", () => this.apply(issue, { ...rv.fix, edits: rv.edits }), "azur-cont-btn azur-cont-fix is-primary");
      const more = this.btn(actions, rv.context === Infinity ? "Show fewer lines" : "Show the whole note", () => { rv.context = rv.context === Infinity ? 4 : Infinity; more.textContent = rv.context === Infinity ? "Show fewer lines" : "Show the whole note"; draw(); }, "azur-cont-btn azur-cont-fix");
      this.btn(actions, "Cancel", () => { this.review = null; this.render(); }, "azur-cont-btn azur-cont-fix");
      draw();
    }
    renderRight(right) {
      const issue = this.current;
      if (this.error) right.createDiv({ cls: "azur-cont-error", attr: { role: "alert" }, text: this.error });
      if (!issue) { right.createDiv({ cls: "azur-cont-empty", text: this.unsettled.length ? "Pick an issue on the left." : "Nothing to settle." }); return; }
      right.dataset.kind = issue.kind;
      right.createDiv({ cls: "azur-cont-lab azur-cont-kind", text: issue.kind });
      right.createEl("h3", { cls: "azur-cont-h1", text: issue.title });
      right.createEl("p", { cls: "azur-cont-why", text: issue.why });
      this.renderEvidence(right, issue);
      if (this.review && this.review.issueId === issue.id) this.renderReview(right, issue);
      else {
        right.createEl("h4", { cls: "azur-cont-h", text: "Fix it" });
        const fixes = right.createDiv({ cls: "azur-cont-fixes" });
        issue.fixes.forEach((fix, i) => {
          const b = this.btn(fixes, fix.edits && fix.edits.length ? fix.label + "…" : fix.label, () => this.startReview(issue, fix), "azur-cont-btn azur-cont-fix" + (i === 0 ? " is-primary" : ""));
          b.setAttribute("aria-label", fix.label + (fix.edits && fix.edits.length ? ": look over the change first" : ""));
          b.disabled = this.busy;
        });
        if (!issue.fixes.some((f) => f.edits)) right.createEl("p", { cls: "azur-cont-muted", text: "No one-click fix is safe here. Open the notes and change the line by hand." });
      }
      right.createEl("h4", { cls: "azur-cont-h", text: "Where readers would trip on it" });
      const seen = right.createDiv({ cls: "azur-cont-seen" });
      for (const [w, n] of issue.seen) {
        const s = seen.createSpan({ cls: "azur-cont-seenitem" });
        s.createSpan({ cls: "azur-cont-seencount", text: String(n) });
        s.createSpan({ text: w });
      }
      right.createEl("p", { cls: "azur-cont-muted", text: "A fix is shown to you first and writes only the lines it shows; it refuses if a note has changed since the check. Undo is kept for this session." });
    }
  }
  return ContinuityView;
}

// ---------- registration ----------

function azurContinuity(plugin) {
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  plugin.addCommand({
    id: "open-continuity-desk", name: "Open the Continuity desk",
    callback: async () => {
      try {
        const ws = app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        if (!leaf) { leaf = ws.getLeaf("tab"); await leaf.setViewState({ type: VIEW_TYPE, active: true }); }
        await ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Continuity desk: open failed", e); }
    },
  });
}

azurContinuity.helpers = module.exports;
module.exports.azurContinuity = azurContinuity;

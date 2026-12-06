"use strict";

// ---------- Session review: the pure model ----------
// A pipeline outside Lorebook transcribes a session recording and writes a proposals file next to the transcript, in
// the recordings folder. This module reads that file and the transcript, finds each piece of evidence in the
// transcript, groups proposals by scene and queue, and keeps the reviewer's decisions. It never writes anything: the
// recording is evidence, not canon. What is accepted is planned and written by session-apply.js.
// No Obsidian imports here, so test/smoke.js can load it on its own.

const SESSION_FILE_VERSION = 1;
const TYPES = ["new_entry", "fact", "field", "tie", "event", "place_in_place", "knowledge", "quote", "open_thread", "contradiction"];
const TYPE_LABEL = {
  new_entry: "New entry", fact: "Fact", field: "Field", tie: "Tie", event: "Event", place_in_place: "Place",
  knowledge: "Who knows what", quote: "Quote", open_thread: "Open thread", contradiction: "Contradiction",
};
const AUTHORITY_LABEL = { gm_narrated: "GM narrated", in_character: "Said in character", player_guess: "Player guess" };
const AUTHORITY_NOTE = {
  gm_narrated: "GM narrated: a canon candidate, written as a plain fact.",
  in_character: "Said in character: a character's claim, written as “X says…”, never as fact.",
  player_guess: "Player guess: kept as an idea under Ideas, not as fact.",
};
const QUEUE_LABEL = { quick: "Quick", needs_call: "Needs your call", parked: "Parked" };
const REJECT_REASONS = ["Misheard", "Already in the vault", "Not worth keeping", "Wrong scene", "Not what was meant"];
// Types written into the session notes file rather than into world notes in this version.
const NOTES_ONLY = new Set(["knowledge", "quote", "open_thread"]);
// Types that write into the note named by the proposal's target, so the target must be certain.
const NEEDS_TARGET = new Set(["fact", "field", "tie", "place_in_place"]);
const KNOWLEDGE_KEYS = ["knows", "suspects", "unaware_of"];

const str = (v) => (v === null || v === undefined ? "" : String(v));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const norm = (s) => str(s).replace(/\s+/g, " ").trim();
const fold = (s) => norm(s).toLowerCase().replace(/ё/g, "е");

/** Seconds as hh:mm:ss. */
function hms(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const p = (n) => String(n).padStart(2, "0");
  return p(Math.floor(s / 3600)) + ":" + p(Math.floor((s % 3600) / 60)) + ":" + p(s % 60);
}

// ---------- the proposals file ----------

function cleanEvidence(list) {
  return (Array.isArray(list) ? list : []).filter(isObj).map((e) => {
    const start = num(e.start), end = num(e.end);
    return { start: start === null ? 0 : start, end: end === null ? (start === null ? 0 : start) : end, quote: str(e.quote) };
  });
}

function cleanProposal(raw, index, warnings) {
  if (!isObj(raw)) { warnings.push("Proposal " + (index + 1) + " is not an object and was skipped."); return null; }
  const type = str(raw.type).trim();
  if (!TYPES.includes(type)) { warnings.push("Proposal " + (raw.id || index + 1) + " has an unknown type “" + type + "” and was skipped."); return null; }
  const t = isObj(raw.target) ? raw.target : {};
  const evidence = cleanEvidence(raw.evidence);
  const authority = Object.hasOwn(AUTHORITY_LABEL, raw.authority) ? raw.authority : "gm_narrated";
  return {
    id: str(raw.id).trim() || "p" + String(index + 1).padStart(3, "0"),
    scene: num(raw.scene),
    type,
    authority,
    decidedAtTable: raw.decided_at_table === true,
    target: { path: str(t.path).trim() || null, name: str(t.name).trim(), uncertain: t.uncertain === true },
    summary: str(raw.summary).trim(),
    proposed: isObj(raw.proposed) ? raw.proposed : {},
    evidence,
    mentions: num(raw.mentions) || evidence.length,
    confidence: num(raw.confidence),
    queue: raw.queue === "quick" && type !== "contradiction" ? "quick" : "needs_call",
    audience: raw.audience === "gm_only" ? "gm_only" : "public",
    reasoning: str(raw.reasoning).trim(),
    revisedFrom: raw.revised_from === undefined ? null : raw.revised_from,
  };
}

/**
 * Read a proposals file. Returns { ok: true, file, warnings } or { ok: false, error } with a sentence a reader can act
 * on. Unknown fields are kept out of the way, not rejected.
 */
function parseProposals(text) {
  let data;
  try { data = JSON.parse(String(text).replace(/^﻿/, "")); } catch (e) {
    return { ok: false, error: "The proposals file is not valid JSON (" + (e && e.message ? e.message : e) + ")." };
  }
  if (!isObj(data)) return { ok: false, error: "The proposals file should hold one object with version, scenes and proposals." };
  if (data.version !== SESSION_FILE_VERSION) {
    return { ok: false, error: "This proposals file says version " + JSON.stringify(data.version === undefined ? null : data.version) +
      ", but this Lorebook reads version " + SESSION_FILE_VERSION + ". Update Lorebook or write the file again with the matching pipeline." };
  }
  if (!Array.isArray(data.proposals)) return { ok: false, error: "The proposals file has no list of proposals." };
  const warnings = [];
  const proposals = [];
  const seen = new Set();
  data.proposals.forEach((raw, i) => {
    const p = cleanProposal(raw, i, warnings);
    if (!p) return;
    if (seen.has(p.id)) { warnings.push("Proposal id " + p.id + " appears twice; the second was skipped."); return; }
    seen.add(p.id);
    proposals.push(p);
  });
  const covers = Array.isArray(data.coversSeconds) ? data.coversSeconds.map(num) : [];
  const lastEvidence = proposals.reduce((m, p) => p.evidence.reduce((n, e) => Math.max(n, e.end), m), 0);
  const coversSeconds = [covers[0] ?? 0, covers[1] ?? lastEvidence];
  let scenes = (Array.isArray(data.scenes) ? data.scenes : []).filter(isObj).map((s, i) => ({
    scene: num(s.scene) ?? i + 1,
    start: num(s.start) ?? 0,
    end: num(s.end) ?? num(s.start) ?? 0,
    title: str(s.title).trim() || "Scene " + (num(s.scene) ?? i + 1),
    summary: str(s.summary).trim(),
    kinds: Array.isArray(s.kinds) ? s.kinds.map(str) : [],
    skipped: s.skipped === true,
    skipReason: str(s.skip_reason).trim(),
  })).sort((a, b) => a.start - b.start);
  if (!scenes.length) scenes = [{ scene: 1, start: coversSeconds[0], end: coversSeconds[1], title: "The whole recording", summary: "", kinds: [], skipped: false, skipReason: "" }];
  // a proposal whose scene is not listed goes to the scene its first evidence falls in
  const known = new Set(scenes.map((s) => s.scene));
  for (const p of proposals) {
    if (p.scene !== null && known.has(p.scene)) continue;
    const at = p.evidence.length ? p.evidence[0].start : 0;
    const hit = scenes.find((s) => at >= s.start && at < s.end) || scenes[0];
    p.scene = hit.scene;
  }
  const iw = isObj(data.inWorldDate) ? data.inWorldDate : {};
  return {
    ok: true,
    warnings,
    file: {
      version: data.version,
      recording: str(data.recording).trim(),
      transcript: str(data.transcript).trim(),
      sessionDate: str(data.sessionDate).trim(),
      inWorldDate: { value: str(iw.value).trim(), status: str(iw.status).trim() },
      coversSeconds,
      scenes,
      names: (Array.isArray(data.names) ? data.names : []).filter(isObj).map((n) => ({
        group: str(n.group).trim(), mapsTo: str(n.maps_to).trim() || null, status: str(n.status).trim().toUpperCase(),
        heard: isObj(n.spellings) ? Object.values(n.spellings).reduce((a, b) => a + (num(b) || 0), 0) : 0,
      })),
      proposals,
    },
  };
}

/** The transcript note's name without .md, for links. */
function transcriptName(file) {
  return str(file && file.transcript).replace(/\.md$/i, "").split("/").pop();
}

// ---------- the transcript ----------

const STAMP_RE = /^\*\*\[(\d{1,2}):(\d{2}):(\d{2})\]\*\*\s*(.*)$/;

/** Paragraphs that start with **[hh:mm:ss]**, as { start, end, ts, text } with the whitespace collapsed. */
function parseTranscript(text, coversEnd) {
  const out = [];
  let cur = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = STAMP_RE.exec(line);
    if (m) {
      cur = { start: +m[1] * 3600 + +m[2] * 60 + +m[3], ts: m[1].padStart(2, "0") + ":" + m[2] + ":" + m[3], parts: [m[4]] };
      out.push(cur);
    } else if (cur && /^#{1,6}\s/.test(line)) {
      cur = null;
    } else if (cur && line.trim()) {
      cur.parts.push(line);
    }
  }
  return out.map((p, i) => ({
    start: p.start,
    end: i + 1 < out.length ? Math.max(p.start, out[i + 1].start) : Math.max(p.start + 60, num(coversEnd) || 0),
    ts: p.ts,
    text: norm(p.parts.join(" ")),
  }));
}

/**
 * Find one piece of evidence in the transcript. The quote is a verbatim piece of the recognised text, so it is looked
 * for in the paragraphs nearest its time first, exactly, then ignoring case. A quote that runs across two paragraphs
 * (or was not found) falls back to the paragraph its time falls in: { para, from: -1, to: -1, fallback: true }.
 */
function locateEvidence(paragraphs, ev) {
  if (!paragraphs.length) return { para: -1, from: -1, to: -1, fallback: true };
  const at = num(ev && ev.start) || 0;
  let home = paragraphs.findIndex((p) => at >= p.start && at < p.end);
  if (home < 0) home = at < paragraphs[0].start ? 0 : paragraphs.length - 1;
  const order = paragraphs.map((p, i) => i).sort((a, b) => Math.abs(a - home) - Math.abs(b - home) || a - b);
  const q = norm(ev && ev.quote);
  if (q) {
    for (const i of order) {
      const from = paragraphs[i].text.indexOf(q);
      if (from >= 0) return { para: i, from, to: from + q.length, fallback: false };
    }
    const fq = fold(q);
    for (const i of order) {
      const t = fold(paragraphs[i].text);
      // folding keeps the length for Cyrillic and Latin text, so the offsets still fit the shown text
      if (t.length !== paragraphs[i].text.length) continue;
      const from = t.indexOf(fq);
      if (from >= 0) return { para: i, from, to: from + fq.length, fallback: false };
    }
  }
  return { para: home, from: -1, to: -1, fallback: true };
}

/** Every proposal's evidence, located: Map id -> [{ ...evidence, para, from, to, fallback }]. */
function locateAll(paragraphs, proposals) {
  const out = new Map();
  for (const p of proposals) out.set(p.id, p.evidence.map((e) => Object.assign({}, e, locateEvidence(paragraphs, e))));
  return out;
}

/** The paragraphs a scene shows: those that overlap its time. */
function sceneParagraphs(paragraphs, scene) {
  const out = [];
  paragraphs.forEach((p, i) => { if (p.start < scene.end && p.end > scene.start) out.push(i); });
  if (!out.length && paragraphs.length) {
    const i = paragraphs.findIndex((p) => scene.start >= p.start && scene.start < p.end);
    if (i >= 0) out.push(i);
  }
  return out;
}

/** The highlighted pieces of one paragraph: [{ text, ids: [] }] in order, overlapping quotes merged. */
function paragraphPieces(text, hits) {
  const marks = hits.filter((h) => h.from >= 0 && h.to > h.from).sort((a, b) => a.from - b.from || b.to - a.to);
  const out = [];
  let pos = 0;
  let i = 0;
  while (i < marks.length) {
    let from = marks[i].from, to = marks[i].to;
    const ids = new Set([marks[i].id]);
    i++;
    while (i < marks.length && marks[i].from < to) { to = Math.max(to, marks[i].to); ids.add(marks[i].id); i++; }
    from = Math.max(from, pos);
    if (from > pos) out.push({ text: text.slice(pos, from), ids: [] });
    if (to > from) out.push({ text: text.slice(from, to), ids: [...ids] });
    pos = Math.max(pos, to);
  }
  if (pos < text.length) out.push({ text: text.slice(pos), ids: [] });
  return out;
}

function proposalsByScene(file) {
  const out = new Map(file.scenes.map((s) => [s.scene, []]));
  for (const p of file.proposals) { if (!out.has(p.scene)) out.set(p.scene, []); out.get(p.scene).push(p); }
  return out;
}

// ---------- the review state (kept in the sidecar "<base> review.json") ----------

const STATUSES = new Set(["staged", "rejected", "parked", "not_canon", "dismissed", "applied"]);

// What the reviewer changed about where or how a proposal is written, kept apart from the decision so it survives
// staging, unstaging and undo: { targetPath, targetName, otherPath, otherName, title, entryType }.
//   targetPath/targetName  the note it is added to instead of the suggested one ("new:<id>" is a new entry of this session)
//   otherPath/otherName    the other party of a tie, or the outer place of a place_in_place
//   title                  the title of a new entry; entryType is "Type/Category" for a new entry
const OVERRIDE_KEYS = ["targetPath", "targetName", "otherPath", "otherName", "title", "entryType"];

function emptyReview() {
  return { version: 1, decisions: {}, edits: {}, overrides: {}, staged: [], applied: [] };
}

function cleanOverride(raw) {
  if (!isObj(raw)) return null;
  const out = {};
  for (const k of OVERRIDE_KEYS) if (typeof raw[k] === "string" && raw[k].trim()) out[k] = k === "title" ? norm(raw[k]) : raw[k].trim();
  if (!out.targetPath) delete out.targetName;
  if (!out.otherPath) delete out.otherName;
  return Object.keys(out).length ? out : null;
}

/** A review read back from the sidecar, with anything unreadable dropped. */
function loadReview(raw, file) {
  const out = emptyReview();
  let data = raw;
  if (typeof raw === "string") { try { data = JSON.parse(raw); } catch (e) { return out; } }
  if (!isObj(data)) return out;
  const ids = new Set(file ? file.proposals.map((p) => p.id) : []);
  const known = (id) => !file || ids.has(id);
  if (isObj(data.decisions)) {
    for (const [id, d] of Object.entries(data.decisions)) {
      if (known(id) && isObj(d) && STATUSES.has(d.status)) out.decisions[id] = d.reason ? { status: d.status, reason: str(d.reason) } : { status: d.status };
    }
  }
  if (isObj(data.edits)) for (const [id, t] of Object.entries(data.edits)) if (known(id) && typeof t === "string") out.edits[id] = t;
  // an older review file kept only the chosen note, as "retargets"
  if (isObj(data.retargets)) {
    for (const [id, t] of Object.entries(data.retargets)) {
      if (known(id) && typeof t === "string" && t) out.overrides[id] = Object.assign({ targetPath: t }, t.startsWith("new:") ? {} : { targetName: t.replace(/\.md$/i, "").split("/").pop() });
    }
  }
  if (isObj(data.overrides)) {
    for (const [id, o] of Object.entries(data.overrides)) {
      const c = known(id) ? cleanOverride(o) : null;
      if (c) out.overrides[id] = c;
    }
  }
  const stagedNow = Object.keys(out.decisions).filter((id) => out.decisions[id].status === "staged");
  out.staged = (Array.isArray(data.staged) ? data.staged : []).filter((id) => stagedNow.includes(id));
  for (const id of stagedNow) if (!out.staged.includes(id)) out.staged.push(id);
  out.applied = (Array.isArray(data.applied) ? data.applied : []).filter((r) => isObj(r) && Array.isArray(r.notes)).map((r) => ({
    at: str(r.at), proposals: Array.isArray(r.proposals) ? r.proposals.map(str) : [],
    notes: r.notes.filter((n) => isObj(n) && typeof n.path === "string" && typeof n.after === "string").map((n) => ({
      path: n.path, created: n.created === true, before: typeof n.before === "string" ? n.before : null, after: n.after,
    })),
  }));
  return out;
}

const clone = (s) => ({
  version: 1,
  decisions: Object.assign({}, s.decisions), edits: Object.assign({}, s.edits), overrides: Object.assign({}, s.overrides),
  staged: s.staged.slice(), applied: s.applied.slice(),
});

/**
 * The review state after one action. Pure: an action that is not allowed returns the same object.
 * Actions: accept, acceptMany { ids }, edit { text }, reject { reason }, park, notCanon, dismiss,
 * retarget { path, name } (the note it is added to; an empty path goes back to the suggested note),
 * retargetOther { path, name } (the other side of a tie, the outer place of a place), retitle { title, original },
 * retype { entryType, original } (a new entry), undo, applied { receipt }, reverted.
 */
function reviewReduce(state, action) {
  const s0 = state || emptyReview();
  const a = action || {};
  const id = a.id;
  const status = (x) => s0.decisions[x] && s0.decisions[x].status;
  const set = (s, x, d) => {
    s.staged = s.staged.filter((y) => y !== x);
    if (d) { s.decisions[x] = d; if (d.status === "staged") s.staged.push(x); } else delete s.decisions[x];
    return s;
  };
  switch (a.type) {
    case "accept": {
      if (!id || status(id) === "applied") return s0;
      return set(clone(s0), id, { status: "staged" });
    }
    case "acceptMany": {
      const ids = (a.ids || []).filter((x) => !status(x));
      if (!ids.length) return s0;
      const s = clone(s0);
      for (const x of ids) set(s, x, { status: "staged" });
      return s;
    }
    case "edit": {
      if (!id || status(id) === "applied") return s0;
      const s = clone(s0);
      const text = str(a.text);
      if (!text.trim() || (a.original !== undefined && text === a.original)) delete s.edits[id]; else s.edits[id] = text;
      return s;
    }
    case "reject": {
      if (!id || status(id) === "applied" || !str(a.reason).trim()) return s0;
      return set(clone(s0), id, { status: "rejected", reason: str(a.reason).trim() });
    }
    case "park": case "notCanon": case "dismiss": {
      if (!id || status(id) === "applied") return s0;
      return set(clone(s0), id, { status: a.type === "park" ? "parked" : a.type === "notCanon" ? "not_canon" : "dismissed" });
    }
    case "retarget": case "retargetOther": case "retitle": case "retype": {
      if (!id || status(id) === "applied") return s0;
      const s = clone(s0);
      const o = Object.assign({}, s.overrides[id]);
      if (a.type === "retarget" || a.type === "retargetOther") {
        const [pk, nk] = a.type === "retarget" ? ["targetPath", "targetName"] : ["otherPath", "otherName"];
        const path = str(a.path);
        if (path) { o[pk] = path; const name = norm(a.name) || (path.startsWith("new:") ? "" : path.replace(/\.md$/i, "").split("/").pop()); if (name) o[nk] = name; else delete o[nk]; }
        else { delete o[pk]; delete o[nk]; }
      } else if (a.type === "retitle") {
        const t = norm(a.title);
        if (!t || (a.original !== undefined && t === norm(a.original))) delete o.title; else o.title = t;
      } else {
        const t = str(a.entryType).trim();
        if (!t || (a.original !== undefined && t === a.original)) delete o.entryType; else o.entryType = t;
      }
      if (Object.keys(o).length) s.overrides[id] = o; else delete s.overrides[id];
      return s;
    }
    case "undo": {
      if (!id || !status(id) || status(id) === "applied") return s0;
      return set(clone(s0), id, null);
    }
    case "applied": {
      const r = a.receipt;
      if (!isObj(r) || !Array.isArray(r.notes)) return s0;
      const s = clone(s0);
      s.applied.push(r);
      for (const x of r.proposals || []) set(s, x, { status: "applied" });
      return s;
    }
    case "reverted": {
      if (!s0.applied.length) return s0;
      const s = clone(s0);
      for (const r of s.applied) for (const x of r.proposals || []) if (status(x) === "applied") set(s, x, { status: "staged" });
      s.applied = [];
      return s;
    }
    default: return s0;
  }
}

// ---------- reading a proposal through the review ----------

/** The text a reviewer edits for each type, and where it lives in `proposed`. */
function editKey(p) {
  switch (p.type) {
    case "fact": return "text";
    case "quote": return "text";
    case "new_entry": return "description";
    case "field": return "value";
    case "event": return "name";
    case "place_in_place": return "outer";
    case "open_thread": return "question";
    case "tie": return "period";
    case "knowledge": return KNOWLEDGE_KEYS.find((k) => p.proposed[k] !== undefined) || "knows";
    default: return null;
  }
}
function originalText(p) { const k = editKey(p); return k ? str(p.proposed[k]) : ""; }
/** `proposed` with the reviewer's edit applied. */
function effectiveProposed(p, state) {
  const k = editKey(p);
  const out = Object.assign({}, p.proposed);
  if (k && state && Object.hasOwn(state.edits, p.id)) out[k] = state.edits[p.id];
  return out;
}

/** The reviewer's overrides of one proposal ({} when there are none). */
function overrideOf(state, id) { return (state && state.overrides && state.overrides[id]) || {}; }
/** The note the reviewer chose for a proposal ("" when the suggested one stands). */
function chosenTarget(state, id) { return overrideOf(state, id).targetPath || ""; }

/**
 * The title a new entry will have: the reviewer's, else the proposed name. The suggested one is cleaned the way the
 * entry form cleans a name; a title the reviewer typed is checked instead (see validateTitle).
 */
function effectiveTitle(p, state) {
  const o = overrideOf(state, p.id);
  return o.title || norm(p.proposed.name || p.target.name);
}
const ILLEGAL_TITLE = /[\\\/:*?"<>|#^[\]]/;
/** { ok, message } for a title typed for a new note: not empty, no character a file name or a link cannot hold. */
function validateTitle(title) {
  const t = norm(title);
  if (!t) return { ok: false, message: "The title is empty." };
  const bad = t.match(ILLEGAL_TITLE);
  if (bad) return { ok: false, message: "The title cannot contain " + bad[0] + ". A note name cannot hold any of \\ / : * ? \" < > | # ^ [ ]." };
  if (/^\.|\.$/.test(t)) return { ok: false, message: "The title cannot start or end with a dot." };
  if (t.length > 180) return { ok: false, message: "The title is too long for a file name." };
  return { ok: true, message: "" };
}

/**
 * The new entries of this session that were renamed, as one map for rewriting links: lower-case old name -> new title.
 * Only entries that are staged, applied or about to be planned (`ids`) count.
 */
function renameMap(file, state, ids) {
  const out = new Map();
  for (const p of file.proposals) {
    if (p.type !== "new_entry") continue;
    const o = overrideOf(state, p.id);
    if (!o.title || o.targetPath) continue;
    const st = state.decisions[p.id] && state.decisions[p.id].status;
    if (!(st === "staged" || st === "applied" || (ids && ids.includes(p.id)))) continue;
    const old = norm(p.proposed.name || p.target.name);
    if (old && old.toLowerCase() !== o.title.toLowerCase()) out.set(old.toLowerCase(), o.title);
  }
  return out;
}

/** Whether the proposal writes into a note it names, which must then be certain or chosen. */
function needsChoice(p, state) {
  if (chosenTarget(state, p.id)) return false;
  if (!NEEDS_TARGET.has(p.type)) return false;
  return p.target.uncertain || !p.target.path;
}

/** The queue a proposal is shown in: parked, or the file's queue (a proposal that needs a choice always needs your call). */
function queueOf(p, state) {
  const d = state && state.decisions[p.id];
  if (d && d.status === "parked") return "parked";
  if (p.type === "contradiction" || (NEEDS_TARGET.has(p.type) && (p.target.uncertain || !p.target.path) && !chosenTarget(state, p.id))) return "needs_call";
  return p.queue;
}
const isOpen = (p, state) => !(state && state.decisions[p.id]);

/** Counts per queue for a list of proposals: { quick, needs_call, parked } (open ones; parked counts parked). */
function queueCounts(list, state) {
  const out = { quick: 0, needs_call: 0, parked: 0 };
  for (const p of list) {
    const q = queueOf(p, state);
    if (q === "parked") out.parked++;
    else if (isOpen(p, state)) out[q]++;
  }
  return out;
}

/** What the staged bar says: { staged, notes, perNote: [{ path, name, n }] }. noteOf(p) is the path it writes to. */
function stagedCounts(file, state, noteOf) {
  const per = new Map();
  let staged = 0;
  for (const id of state.staged) {
    const p = file.proposals.find((x) => x.id === id);
    if (!p) continue;
    staged++;
    const path = noteOf ? noteOf(p) : null;
    const key = path || "(choose a note)";
    per.set(key, (per.get(key) || 0) + 1);
  }
  const perNote = [...per].map(([path, n]) => ({ path, name: path.replace(/\.md$/i, "").split("/").pop(), n }));
  return { staged, notes: perNote.filter((x) => x.path !== "(choose a note)").length, perNote };
}

module.exports = {
  SESSION_FILE_VERSION, TYPES, TYPE_LABEL, AUTHORITY_LABEL, AUTHORITY_NOTE, QUEUE_LABEL, REJECT_REASONS, NOTES_ONLY, NEEDS_TARGET, KNOWLEDGE_KEYS,
  OVERRIDE_KEYS, overrideOf, chosenTarget, effectiveTitle, validateTitle, renameMap,
  hms, norm, parseProposals, transcriptName, parseTranscript, locateEvidence, locateAll, sceneParagraphs, paragraphPieces, proposalsByScene,
  emptyReview, loadReview, reviewReduce, editKey, originalText, effectiveProposed, needsChoice, queueOf, isOpen, queueCounts, stagedCounts,
};

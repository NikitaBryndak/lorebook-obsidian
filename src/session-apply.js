"use strict";

// ---------- Session review: planning and the guarded writer ----------
// For each staged proposal, an exact plan of the text each touched note will have, made from the notes as they are now.
// Nothing is written while planning. applySessionPlan() writes a plan only if every note is still the text the plan
// was made from, rolls back the notes it already wrote when a later one fails, and returns a receipt with each note's
// text before and after. revertSessionReceipts() restores a note only while it is still exactly what the apply wrote.

const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { loreDateValue, validLoreDate } = require("./calendar");
const { relationshipChanges, loadRelationships } = require("./relationship-editor");
const { RELATIONSHIP_LABELS, SYMMETRIC_KEYS } = require("./relationship-history");
const { linkTo } = require("./relationship-matrix");
const { azurAudienceList, azurPrivNorm } = require("./privacy-model");
const { hms, norm, transcriptName, effectiveProposed, needsChoice, overrideOf, chosenTarget, validateTitle, renameMap, NOTES_ONLY } = require("./session-model");

const SECRET_HEAD = "> [!secret]";        // the author-only secret callout (see the README: Secrets)
const IDEAS_HEADING = "## Ideas";
const NOTES_HEADINGS = { knowledge: "## Who knows what", quote: "## Quotes", open_thread: "## Open threads" };
// Ties written the same way on both notes, on one note only, or turned round on the other note.
const MIRROR = SYMMETRIC_KEYS;
const ONE_SIDED = new Set(["respect", "afraid_of", "romantic", "deep_hatred", "mentors", "creators"]);
const INVERSE = { parents: "children", children: "parents", mentors: null, subordinates: "mentors" };
const TIE_KEYS = new Set(Object.keys(RELATIONSHIP_LABELS).filter((k) => k !== "owners" && k !== "items" && k !== "members"));

class Blocked extends Error {
  constructor(message, kind = "blocked") { super(message); this.kind = kind; }
}

const str = (v) => (v === null || v === undefined ? "" : String(v));
const baseName = (path) => str(path).replace(/\.md$/i, "").split("/").pop();
const linkTargetOf = (raw) => { const m = /\[\[([^\]|#]+)/.exec(str(raw)); return (m ? m[1] : str(raw)).trim(); };
const isLink = (raw) => /^\s*\[\[[^\]]+\]\]\s*$/.test(str(raw));

/** The session notes file: "<date> session notes.md" in the recordings folder. */
function sessionNotesPath(folder, file) {
  return str(folder).replace(/\/+$/, "") + "/" + (file.sessionDate || "Session") + " session notes.md";
}

/** "([[2026-12-05 session transcript]] 00:12:34)": where in the recording a written line came from. */
function sourceLink(file, p) {
  const at = p.evidence.length ? p.evidence[0].start : 0;
  const t = transcriptName(file);
  return "(" + (t ? "[[" + t + "]] " : "") + hms(at) + ")";
}

// ---------- renamed new entries ----------

const mapStrings = (v, f) => (typeof v === "string" ? f(v) : Array.isArray(v) ? v.map((x) => mapStrings(x, f)) :
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, f)])) : v);

/**
 * `text` with every link to a renamed new entry pointing at its new title: [[Old]], [[Old|shown]] and [[Old#Heading]]
 * keep their alias and heading. `renames` maps the lower-case old name to the new title (see renameMap in the model).
 */
function rewriteLinks(text, renames) {
  if (!renames || !renames.size || typeof text !== "string") return text;
  return text.replace(/(!?)\[\[([^\]|#]+)([|#][^\]]*)?\]\]/g, (all, bang, target, rest) => {
    const to = renames.get(baseName(target).trim().toLowerCase());
    return to ? bang + "[[" + to + (rest || "") + "]]" : all;
  });
}

/**
 * The text of a new note made from a session, with only what the session established: the properties Lorebook needs
 * to list it (type and category), an alias only when one is known, the author only when this device has a name set,
 * the title, and the summary when there is one. No empty property, no empty section.
 */
function minimalStubText({ name, type, category, author, aliases, summary }) {
  const own = [...new Set((Array.isArray(aliases) ? aliases : str(aliases).split(",")).map((x) => str(x).trim()).filter((x) => x && x.toLowerCase() !== str(name).toLowerCase()))];
  const lines = ["---", ...propertyLines("type", type), ...propertyLines("category", category)];
  if (own.length) lines.push(...propertyLines("aliases", own));
  if (str(author).trim()) lines.push(...propertyLines("author", author));
  lines.push("---", "", "# " + name);
  const sum = str(summary).trim();
  if (sum) lines.push("", "> [!summary]", ...sum.split(/\r?\n/).map((l) => ("> " + l).trimEnd()));
  return lines.join("\n") + "\n";
}

// ---------- note text helpers ----------

function splitText(text) {
  const eol = str(text).includes("\r\n") ? "\r\n" : "\n";
  return { eol, lines: str(text).split(/\r?\n/) };
}
const headingLevel = (line) => { const m = /^(#{1,6})\s/.exec(line); return m ? m[1].length : 0; };

/**
 * The note with `block` (lines) added at the end of the section under `heading`. The heading is made at the end of
 * the note when it is missing. Existing lines are never changed or moved.
 */
function appendUnderHeading(text, heading, block) {
  const { eol, lines } = splitText(text);
  const level = headingLevel(heading);
  let fence = false;
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (!fence && lines[i].trimEnd() === heading) { at = i; break; }
  }
  const callout = block[0].startsWith(">");
  if (at < 0) {
    const body = str(text);
    let lead = "";
    if (body.length && !/\r?\n$/.test(body)) lead += eol;
    if (body.trim().length && !/(\r?\n){2}$/.test(body + lead)) lead += eol;
    return body + lead + heading + eol + eol + block.join(eol) + eol;
  }
  let end = lines.length;
  fence = false;
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    const l = headingLevel(lines[i]);
    if (!fence && l && l <= level) { end = i; break; }
  }
  let last = end - 1;
  while (last > at && !lines[last].trim()) last--;
  // a blank line after the heading, and between two callouts or a callout and a bullet, so they stay apart
  const gap = last === at || callout || lines[last].startsWith(">") ? [""] : [];
  const out = lines.slice(0, last + 1).concat(gap, block);
  // keep a blank line before the next heading
  if (end < lines.length && end === last + 1) out.push("");
  return out.concat(lines.slice(last + 1)).join(eol);
}

/** A block for one written line: a bullet, or the same bullet in an author-only secret callout. */
function bulletBlock(line, gmOnly) {
  return gmOnly ? [SECRET_HEAD, "> " + line] : [line];
}

const isEmptyValue = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) ||
  (Array.isArray(v) && v.every((x) => x === null || (typeof x === "string" && !x.trim()) || (Array.isArray(x) && !x.length)));

/** Frontmatter lines for a property value: a link becomes a one-item list, as the entry editor writes links. */
function propertyLines(key, value) {
  const v = Array.isArray(value) ? value.map(str) : str(value).trim();
  if (Array.isArray(v) || /\[\[/.test(v)) return [key + ":", ...(Array.isArray(v) ? v : [v]).map((x) => "  - " + JSON.stringify(x))];
  const plain = /^[\p{L}\p{N}][\p{L}\p{N} .,'()\-]*$/u.test(v) && !/^(true|false|null|yes|no|~)$/i.test(v) && !/:\s|\s#/.test(v);
  return [key + ": " + (plain ? v : JSON.stringify(v))];
}

/** The note with `key` set, only when it is empty or missing. Throws a conflict otherwise. */
function setIfEmpty(text, key, value) {
  const fm = readFrontmatter(text);
  if (!fm) throw new Blocked("The note has no properties to fill.", "conflict");
  if (!isEmptyValue(fm[key])) {
    const now = Array.isArray(fm[key]) ? fm[key].flat().join(", ") : str(fm[key]);
    throw new Blocked("“" + key + "” already holds “" + now + "”, so it is left as it is.", "conflict");
  }
  const out = applyFrontmatter(text, { [key]: propertyLines(key, value) });
  if (out === text) throw new Blocked("Could not set “" + key + "” in this note.", "conflict");
  return out;
}

const SAYS_RE = /\b(says|said|claims|claimed|tells|told|asks|asked|insists|admits|recalls)\b/i;

// ---------- planning ----------

/**
 * Plan the staged proposals (or `ids`). env:
 *   read(path) -> Promise<text|null>      the note as it is now (null: no such note)
 *   resolve(link, sourcePath) -> path|null
 *   mayWrite(path) -> bool                in scope and visible to this viewer (the recordings folder is exempt)
 *   stubPlan({ name, type, category, minimal: true }) -> { path, type, category, author } | { existing: path }
 *                                         the new-entry stub writer: where the note goes; the text is made here
 *   categoryFor(category) -> { type, category }
 *   finish(text, path) -> text            optional: rebuilds the Record after a change of properties
 *   sessionsFolder                        the recordings folder
 * A proposal can carry the reviewer's overrides (state.overrides): the note it is added to, the other side of a tie or
 * the outer place, and for a new entry its title and type. Links to a renamed new entry follow the rename.
 * Returns { notes: [{ path, created, before, after, ids }], items: { id: { ok, kind, message, paths, existing? } }, order }.
 */
async function planSession(file, state, env, ids) {
  const want = (ids || state.staged).filter((id, i, a) => a.indexOf(id) === i);
  const byId = new Map(file.proposals.map((p) => [p.id, p]));
  const list = want.map((id) => byId.get(id)).filter(Boolean);
  // new entries first, so what is written to them in the same apply finds them
  list.sort((a, b) => (a.type === "new_entry" ? 0 : 1) - (b.type === "new_entry" ? 0 : 1) || file.proposals.indexOf(a) - file.proposals.indexOf(b));
  const notes = new Map();          // path -> { path, created, before, text, ids:Set }
  const newByName = new Map();      // lower-case name -> { path, id } of new entries planned here
  const newById = new Map();
  const items = {};
  const finish = (text, path) => (env.finish ? env.finish(text, path) : text);
  const renames = renameMap(file, state, want);   // the one map of renamed new entries; links are rewritten from it
  const rw = (text) => rewriteLinks(text, renames);

  async function load(path) {
    if (notes.has(path)) return notes.get(path);
    const text = await env.read(path);
    const n = { path, created: false, before: text, text, ids: new Set(), exists: text !== null };
    notes.set(path, n);
    return n;
  }
  const resolve = (link, source) => {
    const t = linkTargetOf(link);
    const hit = env.resolve(t, source || "");
    if (hit) return hit;
    const planned = newByName.get(baseName(t).toLowerCase());
    return planned ? planned.path : null;
  };
  // a note chosen by the reviewer: a path, or "new:<id>" for a new entry of this session
  async function chosenPath(ref, label) {
    if (ref.startsWith("new:")) {
      const n = newById.get(ref.slice(4));
      if (!n) throw new Blocked("It is to go into the new entry from " + ref.slice(4) + ", which is not staged.");
      return n.path;
    }
    if (!env.mayWrite(ref)) throw new Blocked(baseName(ref) + " is outside this world or hidden from you, so it cannot be written.");
    if ((await env.read(ref)) === null && !notes.has(ref)) throw new Blocked("The note you chose" + (label ? ", " + label : "") + ", is not at " + ref + " any more. Choose it again with Change note.");
    return ref;
  }
  // the note a proposal writes into, or a Blocked error saying what to choose
  async function targetOf(p) {
    const ov = overrideOf(state, p.id);
    if (ov.targetPath) return chosenPath(ov.targetPath, ov.targetName);
    if (needsChoice(p, null)) {
      // a certain name: a note made since, or one a new entry of this session will create
      const named = !p.target.uncertain && p.target.name ? resolve(p.target.name, "") : null;
      if (named) return named;
      throw new Blocked(p.target.uncertain ? "Who this is about is uncertain. Choose the note with Change note." : "There is no note for “" + (p.target.name || "?") + "”. Choose one with Change note, or stage its new entry.");
    }
    if (p.target.path) return p.target.path;
    if (p.target.name) { const hit = resolve(p.target.name, ""); if (hit) return hit; }
    return null;
  }
  async function writable(path, { mustExist = true } = {}) {
    if (!env.mayWrite(path)) throw new Blocked(baseName(path) + " is outside this world or hidden from you, so it cannot be written.");
    const n = await load(path);
    if (mustExist && n.text === null) throw new Blocked("The note " + baseName(path) + " does not exist.");
    return n;
  }

  for (const p of list) {
    const scratch = new Map();       // path -> text: this proposal's changes, committed only when it succeeds
    const get = async (path, opts) => { if (scratch.has(path)) return scratch.get(path); const n = await writable(path, opts); return n.text; };
    const put = (path, text) => scratch.set(path, text);
    const prop = mapStrings(effectiveProposed(p, state), rw);
    const ov = overrideOf(state, p.id);
    const gmOnly = p.audience === "gm_only";
    const src = sourceLink(file, p);
    const heading = "## From session " + (file.sessionDate || "");
    let created = null;
    try {
      if (p.type === "contradiction") throw new Blocked("A contradiction is never written automatically. Open the note, or mark it as not a mistake.", "never");
      if (p.type === "new_entry" && !chosenTarget(state, p.id)) {
        const proposedName = str(prop.name || p.target.name).trim();
        const name = ov.title ? norm(ov.title) : proposedName;
        if (!name) throw new Blocked("The new entry has no name.");
        if (ov.title) { const v = validateTitle(name); if (!v.ok) throw new Blocked(v.message, "title"); }
        let seed;
        if (ov.entryType) { const [type, ...rest] = ov.entryType.split("/"); seed = { name, type, category: rest.join("/") }; }
        else seed = Object.assign({ name }, env.categoryFor(str(prop.category)));
        const stub = env.stubPlan(Object.assign(seed, { minimal: true }));
        const clash = stub && !stub.existing ? env.resolve(baseName(stub.path), "") : null;
        const existing = stub && stub.existing ? stub.existing : clash;
        if (!stub || existing) {
          const e = new Blocked("A note named “" + (stub && stub.path ? baseName(stub.path) : name) + "” already exists" + (existing ? " (" + existing + ")" : "") + ". It is never overwritten: change the title, or use the existing note instead (Change note).", "collision");
          e.existing = existing || "";
          throw e;
        }
        if (notes.has(stub.path) && notes.get(stub.path).text !== null) throw new Blocked("Two proposals would create " + stub.path + ".");
        if (!env.mayWrite(stub.path)) throw new Blocked(stub.path + " is outside this world, so it cannot be created.");
        const current = await env.read(stub.path);
        if (current !== null) throw new Blocked("A note already exists at " + stub.path + ". It is never overwritten.");
        const made = baseName(stub.path);
        const desc = str(prop.description).trim();
        const secret = gmOnly && desc;
        let text = minimalStubText({ name: made, type: stub.type, category: stub.category, author: stub.author, aliases: prop.aliases, summary: secret ? "" : desc && desc + " " + src });
        if (secret) text = appendUnderHeading(text, heading, bulletBlock("- " + desc + " " + src, true));
        created = { path: stub.path, text, name: made, known: [proposedName, norm(p.target.name)].filter((x) => x && x.toLowerCase() !== made.toLowerCase()) };
      } else if (NOTES_ONLY.has(p.type)) {
        const path = sessionNotesPath(env.sessionsFolder, file);
        let text = await get(path, { mustExist: false });
        if (text === null) text = sessionNotesStub(file);
        const about = aboutLink(p, resolve);
        let line;
        if (p.type === "knowledge") {
          const k = ["knows", "suspects", "unaware_of"].find((x) => str(prop[x]).trim());
          if (!k) throw new Blocked("Nothing is said about what is known.");
          const verb = k === "knows" ? "knows" : k === "suspects" ? "suspects" : "is unaware of";
          line = "- " + nameOrLink(prop.who || p.target.name, resolve) + " " + verb + ": " + str(prop[k]).trim();
        } else if (p.type === "quote") {
          const ru = p.evidence.length ? str(p.evidence[0].quote).trim() : "";
          line = "- " + (str(prop.speaker_guess).trim() || "Someone") + ": “" + str(prop.text).trim() + "”" + (ru ? " («" + ru + "»)" : "");
        } else {
          line = "- [ ] " + str(prop.question).trim();
        }
        if (about && p.type !== "knowledge") line += " " + about;
        if (p.authority === "player_guess") line = line.replace(/^- (\[ \] )?/, (m) => m + "Idea (a player's guess): ");
        put(path, appendUnderHeading(text, NOTES_HEADINGS[p.type], bulletBlock(line + " " + src, gmOnly)));
      } else if (p.type === "fact" || (p.type === "new_entry" && chosenTarget(state, p.id))) {
        const path = await targetOf(p);
        if (!path) throw new Blocked("Choose the note to write to with Change note.");
        const text = await get(path);
        let body = str(p.type === "fact" ? prop.text : prop.description).trim();
        if (!body) throw new Blocked("There is nothing to write.");
        if (p.authority === "in_character" && !SAYS_RE.test(body)) {
          body = (str(prop.speaker || prop.speaker_guess).trim() || p.target.name || "Someone") + " says: " + body;
        }
        const guess = p.authority === "player_guess";
        if (guess) body = "Idea (a player's guess): " + body;
        put(path, appendUnderHeading(text, guess ? IDEAS_HEADING : heading, bulletBlock("- " + body + " " + src, gmOnly)));
      } else if (p.type === "event") {
        const parts = Array.isArray(prop.participants) ? prop.participants.map(str) : [];
        let path = ov.targetPath ? await targetOf(p) : null;
        if (!path) for (const x of parts) { const hit = isLink(x) ? resolve(x, "") : null; if (hit) { path = hit; break; } }
        if (!path) path = await targetOf(p);
        if (!path) throw new Blocked("None of the participants has a note. Choose one with Change note.");
        const text = await get(path);
        const others = parts.filter((x) => !(isLink(x) && resolve(x, "") === path));
        const date = str(prop.date).trim();
        const line = "- " + (date ? date + " :: " : "") + str(prop.name).trim() + (others.length ? " (with " + others.join(", ") + ")" : "") + " " + src;
        put(path, appendUnderHeading(text, heading, bulletBlock(line, gmOnly)));
      } else if (p.type === "field") {
        const path = await targetOf(p);
        if (!path) throw new Blocked("Choose the note to fill with Change note.");
        const key = str(prop.property).trim();
        if (!/^[A-Za-z_][\w-]*$/.test(key)) throw new Blocked("“" + key + "” is not a property name Lorebook can write.");
        if (["type", "category", "author", "visible_to", "aliases", "tags"].includes(key)) throw new Blocked("“" + key + "” is not filled from a recording; change it in the entry editor.");
        if (!str(prop.value).trim()) throw new Blocked("The value is empty.");
        const text = await get(path);
        put(path, finish(setIfEmpty(text, key, str(prop.value).trim()), path));
      } else if (p.type === "place_in_place") {
        const path = await targetOf(p);
        if (!path) throw new Blocked("Choose the inner place with Change note.");
        const outer = str(prop.outer).trim();
        const hit = ov.otherPath ? await chosenPath(ov.otherPath, ov.otherName) : outer ? resolve(outer, path) : null;
        if (!hit) throw new Blocked("The outer place “" + outer + "” is not a note. Edit it to the name of a note, choose the parent with Change parent, or stage its new entry.");
        if (hit === path) throw new Blocked("A place cannot be part of itself.");
        const text = await get(path);
        const link = linkTo(hit, path, resolve);
        put(path, finish(setIfEmpty(text, "part_of", link), path));
      } else if (p.type === "tie") {
        const a = await targetOf(p);
        if (!a) throw new Blocked("Choose whose tie this is with Change note.");
        const b = ov.otherPath ? await chosenPath(ov.otherPath, ov.otherName) : resolve(prop.other, a);
        if (!b) throw new Blocked("The other side, " + str(prop.other) + ", is not a note.");
        if (a === b) throw new Blocked("A tie needs two different notes.");
        await planTie(p, prop, a, b, { get, put, resolve, env, finish });
      } else {
        throw new Blocked("This kind of proposal is not written in this version.");
      }
      // commit
      if (created) {
        if (notes.has(created.path) && notes.get(created.path).text !== null) throw new Blocked("Two proposals would create " + created.path + ".");
        notes.set(created.path, { path: created.path, created: true, before: null, text: created.text, ids: new Set([p.id]), exists: false });
        newByName.set(created.name.toLowerCase(), { path: created.path, id: p.id });
        for (const old of created.known) if (!newByName.has(old.toLowerCase())) newByName.set(old.toLowerCase(), { path: created.path, id: p.id });
        newById.set(p.id, { path: created.path });
        items[p.id] = { ok: true, kind: "create", message: "", paths: [created.path] };
      } else {
        for (const [path, text] of scratch) {
          const n = await load(path);
          if (n.text === null && !n.created) { n.created = true; n.before = null; }
          n.text = text;
          n.ids.add(p.id);
        }
        items[p.id] = { ok: true, kind: "write", message: "", paths: [...scratch.keys()] };
      }
    } catch (e) {
      if (!(e instanceof Blocked)) throw e;
      items[p.id] = { ok: false, kind: e.kind, message: e.message, paths: [], ...(e.existing ? { existing: e.existing } : {}) };
    }
  }
  const out = [];
  for (const n of notes.values()) {
    if (n.text === null || n.text === n.before) continue;
    out.push({ path: n.path, created: n.created, before: n.before, after: n.text, ids: [...n.ids] });
  }
  return { notes: out, items, order: list.map((p) => p.id) };
}

function sessionNotesStub(file) {
  const t = transcriptName(file);
  return ["---", "tags:", "  - session-notes", "session: " + (file.sessionDate || ""), t ? "transcript: " + JSON.stringify("[[" + t + "]]") : null, "---", "",
    "# Session notes, " + (file.sessionDate || ""), "",
    "Accepted in Session review and kept here, not in the world's notes: who knows what, quotes and open threads.", ""]
    .filter((l) => l !== null).join("\n");
}
function nameOrLink(name, resolve) {
  const n = str(name).trim();
  if (!n) return "Someone";
  if (isLink(n)) return n;
  return resolve(n, "") ? "[[" + n + "]]" : n;
}
function aboutLink(p, resolve) {
  if (p.target.uncertain) return "";
  const path = p.target.path || (p.target.name ? resolve(p.target.name, "") : null);
  return path ? "[[" + baseName(path) + "]]" : "";
}

const audienceKey = (fm) => {
  const a = azurAudienceList(fm && fm.visible_to);
  return a === null ? "public" : JSON.stringify([azurPrivNorm(fm.author), [...new Set(a)].sort()]);
};

/** Parse "0680..", "0680-05-22..0681", "..0680" into { from, to }; throws Blocked when unreadable. */
function parsePeriod(raw) {
  const t = str(raw).trim();
  if (!t) return { from: null, to: null };
  const m = /^([^.]*)\.\.([^.]*)$/.exec(t);
  const parts = m ? [m[1].trim(), m[2].trim()] : [t, ""];
  const out = parts.map((x) => {
    if (!x) return null;
    if (!validLoreDate(x)) throw new Blocked("The period “" + t + "” is not a date Lorebook reads (YYYY or YYYY-MM-DD).");
    return loreDateValue(x);
  });
  return { from: out[0], to: out[1] };
}

async function planTie(p, prop, a, b, { get, put, resolve, env, finish }) {
  const key = str(prop.kind).trim();
  if (!TIE_KEYS.has(key)) throw new Blocked("“" + key + "” is not a kind of tie Lorebook writes.");
  const period = parsePeriod(prop.period);
  const sides = [{ source: a, target: b, key }];
  if (MIRROR.has(key)) sides.push({ source: b, target: a, key });
  else if (INVERSE[key]) sides.push({ source: b, target: a, key: INVERSE[key] });
  else if (!ONE_SIDED.has(key) && !Object.hasOwn(INVERSE, key)) sides.push({ source: b, target: a, key });
  const texts = {};
  for (const path of new Set([a, b])) texts[path] = await get(path);
  const fms = {};
  for (const path of Object.keys(texts)) {
    const fm = readFrontmatter(texts[path]);
    if (!fm || !fm.type) throw new Blocked(baseName(path) + " is not an entry with properties, so a tie cannot be written to it.");
    fms[path] = fm;
  }
  if (audienceKey(fms[a]) !== audienceKey(fms[b])) throw new Blocked("The two notes are shown to different people. Add this tie in the relationship editor.");
  const changed = new Set();
  for (const side of sides) {
    const text = texts[side.source];
    const fm = readFrontmatter(text);
    const identify = (link) => resolve(link, side.source) || linkTargetOf(link);
    // the plain name when it finds the note (a note this apply creates included), the folder too when it does not
    const link = linkTo(side.target, side.source, resolve);
    if (identify(link) !== side.target) throw new Blocked("Could not make an unambiguous link to " + baseName(side.target) + ".");
    const existing = loadRelationships(fm, [side.key], identify).filter((card) => identify(card.link) === side.target);
    if (existing.length) throw new Blocked(baseName(side.source) + " already has this tie with " + baseName(side.target) + ". Review it in the relationship editor.");
    const items = (Array.isArray(fm[side.key]) ? fm[side.key] : fm[side.key] == null || fm[side.key] === "" ? [] : [fm[side.key]])
      .map((x) => (Array.isArray(x) ? "[[" + x.flat()[0] + "]]" : str(x)));
    const changes = relationshipChanges({ ...fm, [side.key]: items }, [], [{ key: side.key, link, periods: [period] }], (l) => l, (_k, raw) => raw);
    const edits = {};
    for (const [k, v] of Object.entries(changes)) edits[k] = [k + ":", ...v.map((x) => "  - " + JSON.stringify(str(x)))];
    if (!Object.keys(edits).length) throw new Blocked("Nothing would change for " + baseName(side.source) + ".");
    const after = applyFrontmatter(text, edits);
    if (after === text) throw new Blocked("Could not write the tie into " + baseName(side.source) + ".");
    texts[side.source] = after;
    changed.add(side.source);
  }
  for (const path of changed) put(path, finish(texts[path], path));
}

// ---------- showing a plan ----------

/** A line diff of two texts: [{ op: " " | "+" | "-", t }]. The common start and end are trimmed before comparing. */
function lineDiff(before, after) {
  const a = before === null || before === undefined ? [] : str(before).split(/\r?\n/);
  const b = str(after).split(/\r?\n/);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const midA = a.slice(s, ea), midB = b.slice(s, eb);
  const rows = a.slice(0, s).map((t) => ({ op: " ", t }));
  if (midA.length * midB.length > 250000) {
    rows.push(...midA.map((t) => ({ op: "-", t })), ...midB.map((t) => ({ op: "+", t })));
  } else {
    const n = midA.length, m = midB.length;
    const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = midA[i] === midB[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) { rows.push({ op: " ", t: midA[i] }); i++; j++; }
      else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { rows.push({ op: "+", t: midB[j] }); j++; }
      else { rows.push({ op: "-", t: midA[i] }); i++; }
    }
  }
  rows.push(...a.slice(ea).map((t) => ({ op: " ", t })));
  return rows;
}

/** The changed rows with `context` unchanged rows around them; a gap is { op: "…", t: "" }. */
function diffHunks(rows, context = 2) {
  const keep = new Set();
  rows.forEach((r, i) => { if (r.op !== " ") for (let k = i - context; k <= i + context; k++) keep.add(k); });
  const out = [];
  let gap = false;
  rows.forEach((r, i) => {
    if (keep.has(i)) { out.push(r); gap = false; } else if (!gap && out.length) { out.push({ op: "…", t: "" }); gap = true; }
  });
  if (out.length && out[out.length - 1].op === "…") out.pop();
  return out;
}

// ---------- writing ----------

/**
 * Write a plan. io: { read(path) -> Promise<text|null>, process(path, fn), create(path, text), trash(path), mayWrite(path) }.
 * Every note is checked first; nothing is written when any note changed since the plan was made. A failure part way
 * restores the notes already written while they are still what was written. Returns the receipt.
 */
async function applySessionPlan(io, plan, { at = "", proposals } = {}) {
  const notes = plan.notes;
  if (!notes.length) throw new Error("Nothing to write.");
  for (const n of notes) {
    if (!io.mayWrite(n.path)) throw new Error(baseName(n.path) + " may not be changed here. Nothing was written.");
    const now = await io.read(n.path);
    if (n.created ? now !== null : now !== n.before) {
      throw new Error((n.created ? baseName(n.path) + " now exists" : baseName(n.path) + " changed since the plan was made") + ". Nothing was written; look at the changes again.");
    }
  }
  const done = [];
  try {
    for (const n of notes) {
      if (n.created) await io.create(n.path, n.after);
      else {
        await io.process(n.path, (current) => {
          if (current !== n.before) throw new Error(baseName(n.path) + " changed while saving.");
          return n.after;
        });
      }
      done.push(n);
    }
  } catch (error) {
    const stuck = [];
    for (const n of done.reverse()) {
      try {
        if (n.created) {
          if ((await io.read(n.path)) !== n.after) throw new Error("changed");
          await io.trash(n.path);
        } else {
          await io.process(n.path, (c) => { if (c !== n.after) throw new Error("changed"); return n.before; });
        }
      } catch (e) { stuck.push(baseName(n.path)); }
    }
    throw new Error((error && error.message ? error.message : String(error)) + (stuck.length ? " Review " + stuck.join(", ") + " for a partial change." : " Every note was put back."));
  }
  const ok = proposals || Object.keys(plan.items).filter((id) => plan.items[id].ok);
  return { at, proposals: ok, notes: notes.map((n) => ({ path: n.path, created: !!n.created, before: n.created ? null : n.before, after: n.after })) };
}

/** Each note's first before and last after across the receipts, oldest receipt first in the list. */
function receiptNotes(receipts) {
  const by = new Map();
  for (const r of receipts) {
    for (const n of r.notes) {
      const had = by.get(n.path);
      if (had) had.after = n.after;
      else by.set(n.path, { path: n.path, created: n.created, before: n.before, after: n.after });
    }
  }
  return [...by.values()];
}

/**
 * Undo every receipt of a session. Refuses without touching anything when a note is no longer the text the apply
 * wrote. A note the apply created is moved to the trash, only while unchanged.
 */
async function revertSessionReceipts(io, receipts) {
  const notes = receiptNotes(receipts);
  if (!notes.length) throw new Error("Nothing to revert.");
  for (const n of notes) {
    if (!io.mayWrite(n.path)) throw new Error(baseName(n.path) + " may not be changed here. Nothing was reverted.");
    const now = await io.read(n.path);
    if (now !== n.after) {
      throw new Error(baseName(n.path) + (now === null ? " is gone" : " has changed since the apply") + ", so nothing was reverted. Undo those edits by hand, or keep the session as it is.");
    }
  }
  const done = [];
  try {
    for (const n of notes) {
      if (n.created) await io.trash(n.path);
      else await io.process(n.path, (c) => { if (c !== n.after) throw new Error(baseName(n.path) + " changed while reverting."); return n.before; });
      done.push(n);
    }
  } catch (error) {
    for (const n of done.reverse()) {
      try {
        if (n.created) await io.create(n.path, n.after);
        else await io.process(n.path, (c) => (c === n.before ? n.after : c));
      } catch (e) { /* left as it is */ }
    }
    throw error;
  }
  return notes.map((n) => n.path);
}

module.exports = {
  SECRET_HEAD, IDEAS_HEADING, NOTES_HEADINGS, Blocked,
  sessionNotesPath, sourceLink, rewriteLinks, minimalStubText, appendUnderHeading, bulletBlock, propertyLines, setIfEmpty, parsePeriod,
  planSession, lineDiff, diffHunks, applySessionPlan, revertSessionReceipts, receiptNotes,
};

"use strict";

const { COVER_IMAGE_RE } = require("./cover");
const { applyFrontmatter, readFrontmatter } = require("./frontmatter");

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
function removeCover(text, expectedCover) {
  const { head, lines, eol } = splitNote(text);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || !/^#\s+\S/.test(lines[first])) return text;
  const next = lines.findIndex((l, i) => i > first && l.trim() !== "");
  if (next < 0) return text;
  const m = lines[next].match(/^!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]\s*$/);
  if (!m || !COVER_IMAGE_RE.test(m[1].trim()) || m[1].trim() !== expectedCover) return text;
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
function splitFactionRole(value) {
  const text = String(value ?? "").trim();
  const match = /^(.+?)\s+@\s+(\[\[[^\]\r\n]+\]\])$/.exec(text);
  return match ? { title: match[1], faction: match[2] } : { title: text, faction: "" };
}
// In spouse annotations, "d." means divorce. Match the whole annotation before expanding it.
const spouseDate = String.raw`\d{1,4}(?:-\d{2}(?:-\d{2})?)?`;
const marriageMarker = String.raw`m\.\s*`;
const divorceMarker = String.raw`(?:d\.|div\.?|divorced)\s+`;
const spouseAnnotation = new RegExp(
  String.raw`^(?:${marriageMarker}(${spouseDate})(?:(?:\s*,\s*|\s+)${divorceMarker}(${spouseDate}))?|${divorceMarker}(${spouseDate}))$`, "i");
function spouseDates(text) {
  const [, married, divorcedAfterMarriage, divorcedOnly] = spouseAnnotation.exec(String(text || "").trim()) || [];
  return { married, divorced: divorcedAfterMarriage || divorcedOnly };
}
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

module.exports = {
  AZUR_TIE_DETAILS,
  AZUR_TIE_KEYS,
  applySongs,
  applySummary,
  azurTieBond,
  azurTieDetails,
  azurTieFor,
  azurTieList,
  azurTieNorm,
  azurTieSplit,
  azurTieStrings,
  azurTieTidyText,
  azurTieYaml,
  spouseDates,
  readSongs,
  readSummary,
  removeCover,
  songIframe,
  songParse,
  splitFactionRole,
};

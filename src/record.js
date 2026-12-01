"use strict";

const { allianceActor } = require("./alliances");
const { BLOCK_RE, CFG, DEFAULT_STATUSES, TITLE } = require("./config");
const { syncCover } = require("./cover");
const { readFrontmatter } = require("./frontmatter");
const { AZUR_TIE_KEYS, azurTieDetails, azurTieFor, azurTieSplit } = require("./note-text");
const { azurIsEntryFm } = require("./world-scope");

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
    const phrase = allianceActor(fm.category, fm.faction_type) === "organization" ? "has as members" : "is a member of";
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

module.exports = {
  asText,
  rebuild,
};

"use strict";

const { allianceActor, canFormAlliance } = require("./alliances");
const { parseDatedImages } = require("./dated-images");
const { MEMBERSHIP_LOG, membershipLog } = require("./faction-membership-log");
const { HOUSE_LEADERSHIP, houseLeadership } = require("./house-leadership");
const { BLOCK_RE, CFG, DEFAULT_STATUSES, TITLE } = require("./config");
const { syncCover } = require("./cover");
const { readFrontmatter } = require("./frontmatter");
const { removeGeneratedInspiration } = require("./inspiration-images");
const { AZUR_TIE_KEYS, azurTieDetails, azurTieFor, azurTieNorm, azurTieSplit } = require("./note-text");
const { CHARACTER_RELATIONSHIPS, OWNERSHIP_KEY, characterCategory, entryRelationshipPeriods, isFactionRelationship, periodLinkTarget, relationshipId } = require("./relationship-history");
const { azurIsEntryFm, azurIsItemCategory } = require("./world-scope");
const { plotKind, plotText } = require("./plot-model");
const { plotRecord } = require("./plot-record");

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

function recordPeriodText({ from, to }) {
  const year = (value) => "year " + String(value).padStart(4, "0");
  if (from === null) return "through " + year(to) + ", with no start year recorded";
  if (to === null) return "from " + year(from) + ", with no end year recorded";
  if (from === to) return "in " + year(from);
  return "from " + year(from) + " through " + year(to);
}

function datedRelationshipTargets(fm, resolve) {
  const targets = new Map();
  for (const period of entryRelationshipPeriods(fm)) {
    const target = resolve(periodLinkTarget(period.link));
    if (target) targets.set(JSON.stringify([period.key, target.path]), target);
  }
  return targets;
}

/** "A", "A and B", "A, B and C" */
function joinNames(names) {
  if (names.length <= 1) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

function aliasSentence(title, value) {
  const nameKey = (name) => name.trim().replace(/\s+/g, " ").normalize("NFC").toLowerCase();
  const seen = new Set(["", nameKey(title)]);
  const names = [];
  for (const raw of Array.isArray(value) ? value : [value]) {
    if (typeof raw !== "string") continue;
    const name = raw.replace(/\s*\r?\n\s*/g, " ").trim();
    const key = nameKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(`“${name}”`);
  }
  return names.length ? `${title} is also known as ${joinNames(names)}.` : "";
}

/**
 * Build the sentences for one note from its properties.
 *
 * Written for retrieval: every sentence is complete and self-contained (the subject is always named, never
 * "it" or "this"), states one thing, uses the exact names that appear in the world, and carries no
 * bookkeeping words. Values are never reinterpreted: a start date is reported as a start date.
 */
function generate(fm, title, options = {}) {
  const lines = [];
  const category = asText(fm.category).toLowerCase();
  const isLocation = fm.type === "Location";
  const isDiplomacy = String(fm.type || "").toLowerCase() === "history" && ["treaty", "faction membership", "faction transfer"].includes(category);
  const names = (key) => asList(fm[key]).map(cleanLink);
  for (const image of parseDatedImages(fm.dated_images)) {
    const span = image.from !== null && image.to !== null ? "from " + image.from + " to " + image.to :
      image.from !== null ? "from " + image.from : image.to !== null ? "until " + image.to : "for any year";
    lines.push(title + " has an image " + cleanLink(image.image) + " depicting " + title + " " + span + ".");
  }
  for (const image of parseDatedImages(fm.inspiration_images)) {
    const span = image.from !== null && image.to !== null ? "from " + image.from + " to " + image.to :
      image.from !== null ? "from " + image.from : image.to !== null ? "until " + image.to : "without a specified date";
    lines.push(title + " has inspiration image " + cleanLink(image.image) + " " + span + ".");
  }

  // what the entry is
  if (isDiplomacy) {
    lines.push(`${title} is ${article(category)} ${category}.`);
    const date = (value) => value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : asText(value);
    const start = date(fm.start), end = date(fm.end);
    const person = names("membership_character"), faction = names("membership_faction"), source = names("membership_from"), parties = names("treaty_parties");
    if (category === "treaty" && parties.length) lines.push(`${title} is a treaty between ${joinNames(parties)}.`);
    if (category === "faction membership" && person.length && faction.length) lines.push(`${title} records ${joinNames(person)} as a member of ${joinNames(faction)}.`);
    if (category === "faction transfer" && person.length && source.length && faction.length) lines.push(`${title} records ${joinNames(person)} transferring from ${joinNames(source)} to ${joinNames(faction)}.`);
    if (start) lines.push(`${title} has the ${category === "faction transfer" ? "effective" : "start"} date ${start} in the world's calendar.`);
    if (end) lines.push(`${title} has the end date ${end} in the world's calendar.`);
    if (names("caused_by").length) lines.push(`${title} was caused by ${joinNames(names("caused_by"))}.`);
    if (names("led_to").length) lines.push(`${title} led to ${joinNames(names("led_to"))}.`);
  } else if (isLocation) {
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
    const threatLevel = asText(fm.threat_level);
    if (threatLevel) lines.push(`${title} has a threat level of ${threatLevel}.`);
    // "Alive" and "Active" are the default states.
    if (asText(fm.status) && !DEFAULT_STATUSES.has(asText(fm.status).toLowerCase())) {
      lines.push(`${title} has the status ${asText(fm.status)}.`);
    }
    if (asText(fm.era)) lines.push(`${title} belongs to the era ${joinNames(asList(fm.era))}.`);
    // dates are reported exactly as written, in the world's own calendar
    if (asText(fm.start)) lines.push(`${title} has the start date ${asText(fm.start)} in the world's calendar.`);
    if (asText(fm.end)) lines.push(`${title} has the end date ${asText(fm.end)} in the world's calendar.`);
  }

  // location structure
  if (category === "house") {
    if (asText(fm.house_type)) lines.push(`${title} is a ${asText(fm.house_type)} house.`);
    if (asText(fm.house_words)) lines.push(`${title} has the words “${asText(fm.house_words)}”.`);
    if (asText(fm.heraldry)) lines.push(`${title} has this heraldry: ${asText(fm.heraldry)}.`);
    if (names("house_seat").length) lines.push(`${title} has its seat at ${joinNames(names("house_seat"))}.`);
    if (names("house_head").length) lines.push(`${title} lists ${joinNames(names("house_head"))} as its head without a specified date.`);
    if (names("house_heirs").length) lines.push(`${title} lists ${joinNames(names("house_heirs"))} as its heirs without a specified date.`);
    for (const entry of houseLeadership(fm[HOUSE_LEADERSHIP])) {
      lines.push(`${entry.link} was ${entry.role === "head" ? "head" : "an heir"} of ${title} from ${entry.from}${entry.to ? " through " + entry.to : ", with no end date recorded"} in the world's calendar.`);
    }
    if (names("house_founders").length) lines.push(`${title} lists ${joinNames(names("house_founders"))} as its founders.`);
  }
  if (names("part_of").length) lines.push(`${title} is part of ${joinNames(names("part_of"))}.`);
  if (names("governing_faction").length) lines.push(`${title} is governed by ${joinNames(names("governing_faction"))}.`);
  if (asText(fm.start_point) && asText(fm.end_point)) {
    lines.push(`${title} runs from ${cleanLink(asText(fm.start_point))} to ${cleanLink(asText(fm.end_point))}.`);
  }
  if (names("access_point").length) lines.push(`${title} can be reached from ${joinNames(names("access_point"))}.`);

  // typed relations: one sentence per relation, direction preserved
  // family ties carry what the note says about them (dates, adopted, step, foster) in brackets after the name:
  // from its tie_details list, or from words written after the link in an older note
  const said = azurTieDetails(fm);
  const tieNames = (key) => asList(fm[key]).map((raw) => {
    const sp = azurTieSplit(cleanLink(raw)), text = sp.text || azurTieFor(said, sp.link);
    return sp.link + (text ? ` (${text})` : "");
  });
  const periods = entryRelationshipPeriods(fm);
  const resolve = options.resolveNote || (() => null);
  const datedKey = (key, link, target) => JSON.stringify([key, target?.path || azurTieNorm(link)]);
  const tiesWithDates = new Set(periods.map(({ key, link }) => datedKey(key, link, resolve(periodLinkTarget(link)))));
  const hasDates = (key, link) => {
    const ownership = key === OWNERSHIP_KEY;
    const factionTie = isFactionRelationship(key);
    if (!ownership && !factionTie && (category !== "character" || !Object.hasOwn(CHARACTER_RELATIONSHIPS, key))) return false;
    const rawTarget = /^\[\[([^\]|#]+)/.exec(link)?.[1]?.trim();
    const target = resolve(rawTarget || azurTieSplit(link).link);
    if (tiesWithDates.has(datedKey(key, link, target))) return true;
    if (ownership || !target || target.path === options.sourcePath) return false;
    const otherFm = options.noteFrontmatter?.(target);
    if (!azurIsEntryFm(otherFm) || !characterCategory(otherFm.category)) return false;
    const id = relationshipId({ key, from: options.sourcePath, to: target.path });
    return entryRelationshipPeriods(otherFm).some((period) => {
      if (relationshipId({ key: period.key, from: target.path, to: options.sourcePath }) !== id) return false;
      return options.resolveNote(periodLinkTarget(period.link), target.path)?.path === options.sourcePath;
    });
  };
  const memberships = names("members").filter((link) => !hasDates("members", link));
  if (memberships.length) {
    const actor = allianceActor(fm.category, fm.faction_type);
    const members = joinNames(memberships);
    if (options.classifyAlliance && actor) {
      if (actor === "organization") lines.push(`${title} lists ${members} as members in its undated roster.`);
      else lines.push(`${title} lists ${members} as undated faction affiliations.`);
    } else {
      const phrase = actor === "organization" ? "has as members" : "is a member of";
      lines.push(`${title} ${phrase} ${members}.`);
    }
  }
  for (const { action, date, link } of membershipLog(fm[MEMBERSHIP_LOG])) {
    lines.push(link + " " + action + " " + title + " on " + date + " in the world's calendar.");
  }
  for (const period of periods) {
    const phrase = period.key === "members" ? "is a member of" : CFG.relations[period.key];
    const detail = period.key === "parents" || period.key === "children" ? azurTieFor(said, period.link) : "";
    const target = detail ? period.link + " (" + detail + ")" : period.link;
    if (phrase) lines.push(title + " " + phrase + " " + target + " " + recordPeriodText(period) + ".");
  }
  for (const [key, phrase] of Object.entries(CFG.relations)) {
    if (isDiplomacy && (key === "caused_by" || key === "led_to")) continue;
    if (key === "family" && category === "language") continue; // a language's family is text, not a tie
    if (key === "owners" && !azurIsItemCategory(category)) continue;
    const list = (AZUR_TIE_KEYS.includes(key) ? tieNames(key) : names(key)).filter((link) => !hasDates(key, link));
    if (key === "allies" && options.classifyAlliance) {
      for (const item of list) {
        const status = options.classifyAlliance(item, fm);
        if (status === "undated") lines.push(`${title} lists ${item} as an ally in an undated direct link.`);
        else if (status === "legacy") lines.push(`${title} has a legacy alliance link to ${item} pending migration to a faction.`);
        else if (status === "unresolved") lines.push(`${title} lists ${item} in an unresolved alliance link pending verification.`);
        else lines.push(`${title} ${phrase} ${item}.`);
      }
      continue;
    }
    if (list.length) lines.push(`${title} ${phrase} ${joinNames(list)}.`);
  }
  if (names("associated_locations").length) lines.push(`${title} is associated with ${joinNames(names("associated_locations"))}.`);

  // Keep full targets for relation resolution above, then write note names into the Record.
  return lines.map((line) => line.replace(/\[\[([^\]#|\r\n]+)([#|][^\]\r\n]*)?\]\]/g, (link, target, suffix = "") => {
    const name = target.trim().split(/[\\/]/).pop().replace(/\.md$/i, "");
    return name ? "[[" + name + suffix + "]]" : link;
  }));
}

function rebuildRecord(text, title, options) {
  const fm = readFrontmatter(text);
  const kind = plotKind(fm);
  if (!kind && !azurIsEntryFm(fm)) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const subject = (kind && plotText(fm.title).replace(/\s*\r?\n\s*/g, " ")) || title;
  const lines = kind ? plotRecord(fm, kind, subject, options) : generate(fm, subject, options);
  if (!lines.length) return text;
  const aliases = aliasSentence(subject, fm.aliases);
  if (aliases) lines.unshift(aliases);
  const block = ["> [!azur-auto]- " + TITLE, ...lines.map((l) => "> - " + l)].join(eol);

  const existing = text.match(BLOCK_RE);
  if (existing) {
    const trailing = /\n$/.test(existing[0]) ? eol : "";
    return text.replace(BLOCK_RE, () => block + trailing);
  }
  return text.replace(/\s*$/, "") + eol + eol + block + eol;
}

function rebuild(text, title, options) {
  const fm = readFrontmatter(text);
  if (plotKind(fm)) return rebuildRecord(text, title, options);
  if (!azurIsEntryFm(fm)) return text;
  return rebuildRecord(syncCover(removeGeneratedInspiration(text), fm), title, options);
}

function diplomacyRecordOptions(app, sourcePath) {
  const cache = app?.metadataCache;
  if (typeof cache?.getFirstLinkpathDest !== "function" || typeof cache?.getFileCache !== "function") return {};
  const resolveNote = (link, path = sourcePath) => cache.getFirstLinkpathDest(link, path);
  const noteFrontmatter = (file) => cache.getFileCache(file)?.frontmatter;
  return { sourcePath, resolveNote, noteFrontmatter, classifyAlliance(raw, sourceFm) {
    const source = allianceActor(sourceFm.category, sourceFm.faction_type);
    if (!source) return undefined;
    const match = /\[\[([^\]|#]+)/.exec(String(raw));
    const target = cache.getFirstLinkpathDest(match ? match[1] : String(raw).trim(), sourcePath);
    if (!target) return "unresolved";
    const fm = cache.getFileCache(target)?.frontmatter;
    if (!fm) return undefined;
    return canFormAlliance(source, allianceActor(fm.category, fm.faction_type)) ? "undated" : "legacy";
  } };
}

/** "Faction" -> "faction", "  High Risk!  " -> "high-risk" */

module.exports = {
  asText,
  datedRelationshipTargets,
  diplomacyRecordOptions,
  generate,
  rebuild,
  rebuildRecord,
};

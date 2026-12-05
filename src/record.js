"use strict";

const { allianceActor, canFormAlliance } = require("./alliances");
const { loreDateValueText } = require("./calendar");
const { parseDatedImages } = require("./dated-images");
const { azurSchemaDateKeys } = require("./entry-schema");
const { MEMBERSHIP_LOG, membershipLog } = require("./faction-membership-log");
const { HOUSE_LEADERSHIP, houseLeadership } = require("./house-leadership");
const { BLOCK_RE, CFG, DEFAULT_STATUSES, TITLE } = require("./config");
const { syncCover } = require("./cover");
const { readFrontmatter } = require("./frontmatter");
const { removeGeneratedInspiration } = require("./inspiration-images");
const { AZUR_TIE_KEYS, azurTieDetails, azurTieFor, azurTieNorm, azurTieSplit, splitFactionRole, spouseDates } = require("./note-text");
const { CHARACTER_RELATIONSHIPS, OWNERSHIP_KEY, characterCategory, entryRelationshipPeriods, factionRoles, factionRoleTitle, isFactionRelationship, membershipLinks, periodLinkTarget, relationshipId } = require("./relationship-history");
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
const timelinePhrases = new Map([
  ["character", { start: "was born", end: "died" }],
  ["faction", { start: "was founded", end: "ceased to be active" }],
  ["house", { start: "was founded", end: "ceased to be active" }],
  ["city", { start: "was founded" }],
  ["kingdom", { start: "was established", end: "ended as a kingdom" }],
  ["item", { start: "was created" }],
  ["species", { start: "emerged" }],
  ["language", { start: "emerged" }],
  ["word", { start: "came into use" }],
  ["event", { start: "began", end: "ended" }],
  ["historical event", { start: "began", end: "ended" }],
  ["treaty", { start: "took effect", end: "ceased to be in effect" }],
  ["faction membership", { start: "records a faction membership that began", end: "records a faction membership that ended" }],
]);

function recordTimelineDate(value, title, category, boundary) {
  const date = loreDateValueText(value);
  const phase = boundary === "start" ? "beginning" : "ending";
  if (!date) {
    const written = asText(value);
    return written ? `${title} has "${written}" recorded as the ${phase} of its timeline.` : "";
  }
  if (boundary === "start" && category === "faction transfer") return `${title} has the effective date ${date} in the world's calendar.`;
  const phrase = timelinePhrases.get(category)?.[boundary] ?? `has a recorded timeline ${phase}`;
  const when = date.includes("-") ? `on ${date} in the world's calendar` : `in year ${date} of the world's calendar`;
  return `${title} ${phrase} ${when}.`;
}

function recordTimelineDates(fm, title, category) {
  return ["start", "end"].map((key) => recordTimelineDate(fm[key], title, category, key)).filter(Boolean);
}

function article(word) {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}
function cleanLink(value) {
  return String(value).trim().replace(/^"+|"+$/g, "");
}

function recordPeriodText({ from, to }) {
  if (typeof from === "string" || typeof to === "string") {
    const start = loreDateValueText(from), end = loreDateValueText(to);
    if (!start) return "through " + end + ", with no start date recorded";
    if (!end) return "from " + start + ", with no end date recorded";
    return start === end ? "on " + start : "from " + start + " through " + end;
  }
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
 * bookkeeping words. Known notation is expanded without inferring additional facts.
 */
function generate(fm, title, options = {}) {
  const lines = [];
  const category = asText(fm.category).toLowerCase();
  const isLocation = fm.type === "Location";
  const isDiplomacy = String(fm.type || "").toLowerCase() === "history" && ["treaty", "faction membership", "faction transfer"].includes(category);
  const names = (key) => asList(fm[key]).map(cleanLink);
  const roles = category === "character" ? factionRoles(fm) : [];
  const factionIdentity = (link) => options.resolveNote?.(periodLinkTarget(link))?.path || azurTieNorm(link);
  for (const key of new Set([...CFG.dateKeys, ...azurSchemaDateKeys(CFG.entrySchema, fm)])) {
    if (key === "start" || key === "end") continue;
    const date = loreDateValueText(fm[key]);
    if (date) lines.push(`For ${title}, the "${key}" date is ${date} in the world's calendar.`);
  }
  lines.push(...recordTimelineDates(fm, title, category));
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
    const person = names("membership_character"), faction = names("membership_faction"), source = names("membership_from"), parties = names("treaty_parties");
    if (category === "treaty") {
      for (const party of parties) lines.push(`${party} is a party to the treaty ${title}.`);
    }
    if (category === "faction membership") {
      for (const member of person) {
        for (const group of faction) lines.push(`${title} records ${member} as a member of ${group}.`);
      }
    }
    if (category === "faction transfer" && source.length && faction.length) {
      for (const member of person) lines.push(`${title} records ${member} transferring from ${joinNames(source)} to ${joinNames(faction)}.`);
    }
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
    for (const speaker of names("speakers")) lines.push(`${title} is spoken by ${speaker}.`);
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
      for (const word of names("related_words")) lines.push(`${title} is related to the word ${word}.`);
    }
    if (asText(fm.status) && !DEFAULT_STATUSES.has(asText(fm.status).toLowerCase())) lines.push(`${title} has the status ${asText(fm.status)}.`);
    if (asText(fm.era)) lines.push(`${title} belongs to the era ${joinNames(asList(fm.era))}.`);
  } else {
    let sentence = `${title} is ${article(category || "entry")} ${category || "entry"}`;
    const kinds = [asText(fm.faction_type), asText(fm.item_type), asText(fm.tech_type), asText(fm.subtype)].filter(Boolean);
    if (kinds.length) sentence += ` of type ${kinds.join(", ")}`;
    if (asText(fm.species)) sentence += `${kinds.length ? " and" : ""} of species ${cleanLink(asText(fm.species))}`;
    lines.push(sentence + ".");
    for (const raw of asList(fm.role)) {
      const role = splitFactionRole(raw);
      if (role.faction && roles.some((entry) => factionRoleTitle(entry.title).toLowerCase() === role.title.toLowerCase() &&
          factionIdentity(entry.link) === factionIdentity(role.faction))) continue;
      const faction = role.faction ? ` in ${role.faction}` : "";
      lines.push(`${title} has the role of ${role.title}${faction}.`);
    }
    for (const role of roles) {
      const years = role.from === null && role.to === null ? " without specified years" : " " + recordPeriodText(role);
      lines.push(`${title} held the role of ${factionRoleTitle(role.title)} in ${role.link}${years}.`);
    }
    if (asText(fm.rarity)) lines.push(`${title} has ${asText(fm.rarity)} rarity.`);
    if (asText(fm.availability)) lines.push(`${title} has ${asText(fm.availability).toLowerCase()} availability.`);
    const threatLevel = asText(fm.threat_level);
    if (threatLevel) lines.push(`${title} has a threat level of ${threatLevel}.`);
    const status = asText(fm.status);
    if (status && (category === "character" || !DEFAULT_STATUSES.has(status.toLowerCase()))) {
      lines.push(`${title} has the status ${status}.`);
    }
    if (asText(fm.era)) lines.push(`${title} belongs to the era ${joinNames(asList(fm.era))}.`);
  }

  // location structure
  if (category === "house") {
    if (asText(fm.house_type)) lines.push(`${title} is a ${asText(fm.house_type)} house.`);
    if (asText(fm.house_words)) lines.push(`${title} has the words “${asText(fm.house_words)}”.`);
    if (asText(fm.heraldry)) lines.push(`${title} has this heraldry: ${asText(fm.heraldry)}.`);
    for (const seat of names("house_seat")) lines.push(`${title} has its seat at ${seat}.`);
    for (const head of names("house_head")) lines.push(`${title} lists ${head} as its head without a specified date.`);
    for (const heir of names("house_heirs")) lines.push(`${title} lists ${heir} as an heir without a specified date.`);
    for (const entry of houseLeadership(fm[HOUSE_LEADERSHIP])) {
      lines.push(`${entry.link} was ${entry.role === "head" ? "head" : "an heir"} of ${title} from ${entry.from}${entry.to ? " through " + entry.to : ", with no end date recorded"} in the world's calendar.`);
    }
    for (const founder of names("house_founders")) lines.push(`${title} lists ${founder} as a founder.`);
  }
  for (const parent of names("part_of")) lines.push(`${title} is part of ${parent}.`);
  for (const faction of names("governing_faction")) lines.push(`${title} is governed by ${faction}.`);
  if (asText(fm.start_point) && asText(fm.end_point)) {
    lines.push(`${title} runs from ${cleanLink(asText(fm.start_point))} to ${cleanLink(asText(fm.end_point))}.`);
  }
  for (const point of names("access_point")) lines.push(`${title} can be reached from ${point}.`);

  // typed relations: one sentence per relation, direction preserved
  // family ties carry what the note says about them (dates, adopted, step, foster) in brackets after the name:
  // from its tie_details list, or from words written after the link in an older note
  const said = azurTieDetails(fm);
  const periods = entryRelationshipPeriods(fm);
  const resolve = options.resolveNote || (() => null);
  const datedKey = (key, link, target) => JSON.stringify([key, target?.path || azurTieNorm(link)]);
  const tiesWithDates = new Set(periods.map(({ key, link }) => datedKey(key, link, resolve(periodLinkTarget(link)))));
  const dateSource = (key, link) => {
    const ownership = key === OWNERSHIP_KEY;
    const factionTie = isFactionRelationship(key);
    if (!ownership && !factionTie && (category !== "character" || !Object.hasOwn(CHARACTER_RELATIONSHIPS, key))) return "";
    const rawTarget = /^\[\[([^\]|#]+)/.exec(link)?.[1]?.trim();
    const target = resolve(rawTarget || azurTieSplit(link).link);
    if (tiesWithDates.has(datedKey(key, link, target))) return "local";
    if (ownership || !target || target.path === options.sourcePath) return "";
    const otherFm = options.noteFrontmatter?.(target);
    if (!azurIsEntryFm(otherFm) || !characterCategory(otherFm.category)) return "";
    const id = relationshipId({ key, from: options.sourcePath, to: target.path });
    return entryRelationshipPeriods(otherFm).some((period) => {
      if (relationshipId({ key: period.key, from: target.path, to: options.sourcePath }) !== id) return false;
      return options.resolveNote(periodLinkTarget(period.link), target.path)?.path === options.sourcePath;
    }) ? "reciprocal" : "";
  };
  const memberships = membershipLinks(fm).map(cleanLink).filter((link) => !dateSource("members", link));
  if (memberships.length) {
    const actor = allianceActor(fm.category, fm.faction_type);
    for (const member of memberships) {
      if (options.classifyAlliance && actor) {
        if (actor === "organization") lines.push(`${title} lists ${member} as a member in its undated roster.`);
        else lines.push(`${title} lists ${member} as an undated faction affiliation.`);
      } else {
        const phrase = actor === "organization" ? "has as a member" : "is a member of";
        lines.push(`${title} ${phrase} ${member}.`);
      }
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
    if (key === "family" && category === "language") continue; // a language's family is text, not a tie
    if (key === "owners" && !azurIsItemCategory(category)) continue;
    const list = [];
    const addLink = (link, detail = "") => {
      const source = dateSource(key, link);
      const target = link + (detail ? ` (${detail})` : "");
      if (!source) list.push(target);
      if (source === "reciprocal" && Object.hasOwn(CHARACTER_RELATIONSHIPS, key)) {
        lines.push(`${title}'s note lists ${target} under ${CHARACTER_RELATIONSHIPS[key]} without dates for that link.`);
      }
    };
    if (AZUR_TIE_KEYS.includes(key)) {
      for (const raw of names(key)) {
        const tie = azurTieSplit(raw);
        const detail = tie.text || azurTieFor(said, tie.link);
        if (key === "spouses") {
          const { married, divorced } = spouseDates(detail);
          if (married) lines.push(`${title} married ${tie.link} in ${married} in the world's calendar.`);
          if (divorced) lines.push(`${title} and ${tie.link} divorced in ${divorced} in the world's calendar.`);
          if (married || divorced) continue;
        }
        addLink(tie.link, detail);
      }
    } else {
      for (const link of names(key)) addLink(link);
    }
    if (key === "allies" && options.classifyAlliance) {
      for (const item of list) {
        const status = options.classifyAlliance(item, fm);
        if (status === "undated") lines.push(`${title} lists ${item} as an ally in an undated direct link.`);
        else if (status === "legacy") lines.push(`${title}'s note lists a legacy alliance link to ${item} pending migration to a faction.`);
        else if (status === "unresolved") lines.push(`${title} lists ${item} in an unresolved alliance link pending verification.`);
        else lines.push(`${title} ${phrase} ${item}.`);
      }
      continue;
    }
    for (const target of list) {
      lines.push(key === "creators" && phrase === "was created by" && !loreDateValueText(fm.start)
        ? `The creator credit for ${title} names ${target} without specifying a creation date.`
        : `${title} ${phrase} ${target}.`);
    }
  }
  for (const location of names("associated_locations")) lines.push(`${title} is associated with ${location}.`);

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
  if (kind) lines.push(...recordTimelineDates(fm, `In the Chronicle plan, ${subject}`));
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

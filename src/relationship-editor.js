"use strict";

const { azurTieNorm, azurTieSplit } = require("./note-text");
const { OWNERSHIP_KEY, ITEM_LINKS_KEY, RELATIONSHIP_LABELS, RELATIONSHIP_PERIODS, isFactionRelationship, parseRelationshipPeriod, relationshipPeriodLine,
  relationshipRows, relationshipYear, validateRelationshipPeriods } = require("./relationship-history");

const values = (value) => Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
const hasYears = ({ from, to }) => [from, to].some((year) => String(year ?? "").trim() !== "");
const emptyPeriod = () => ({ from: null, to: null });
const fingerprint = ({ key, link, periods }) => JSON.stringify([key, link, periods]);

// A card owns every period for one target and type. Old shadow links are kept until the card is edited.
function loadRelationships(fm, keys, identify) {
  const cards = new Map();
  const cardFor = (key, link) => {
    const id = JSON.stringify([key, identify(link)]);
    if (!cards.has(id)) cards.set(id, { key, link, periods: [], legacy: [], dated: [] });
    return cards.get(id);
  };
  for (const raw of relationshipRows(fm)) {
    const period = parseRelationshipPeriod(raw);
    if (!period || !keys.includes(period.key)) continue;
    const card = cardFor(period.key, period.link);
    card.periods.push({ from: period.from, to: period.to });
    card.dated.push(raw);
  }
  for (const key of keys) {
    for (const raw of values(fm?.[key])) {
      if (!azurTieNorm(raw)) continue;
      cardFor(key, azurTieSplit(raw).link).legacy.push(raw);
    }
  }
  return [...cards.values()].map((card) => {
    if (!card.periods.length) card.periods.push(emptyPeriod());
    card.original = fingerprint(card);
    return card;
  });
}

function relationshipChanges(fm, original, cards, datedLink, rewriteLegacy) {
  const owned = new Map(), kept = new Map(), added = new Map();
  const record = (map, key, rows) => {
    if (rows.length) map.set(key, [...(map.get(key) || []), ...rows]);
  };
  for (const card of original) {
    record(owned, card.key, card.legacy);
    record(owned, RELATIONSHIP_PERIODS, card.dated);
  }
  for (const card of cards) {
    if (card.original === fingerprint(card)) {
      record(kept, card.key, card.legacy);
      record(kept, RELATIONSHIP_PERIODS, card.dated);
    } else if (card.periods.some(hasYears)) {
      record(added, RELATIONSHIP_PERIODS, card.periods.map(({ from, to }) => relationshipPeriodLine({
        key: card.key, link: datedLink(card.link), from: relationshipYear(from), to: relationshipYear(to),
      })));
      // Keep a link in Faction ties so unresolved affiliations stay discoverable in Obsidian.
      if (isFactionRelationship(card.key) || card.key === ITEM_LINKS_KEY) record(added, card.key, [card.link]);
    } else {
      record(added, card.key, [card.link]);
    }
  }
  const changes = {};
  for (const key of new Set([...owned.keys(), ...added.keys()])) {
    const before = values(fm?.[key]);
    const after = before.filter((raw) => !owned.get(key)?.includes(raw) || kept.get(key)?.includes(raw))
      .map((raw) => rewriteLegacy(key, raw))
      .concat(added.get(key) || []);
    if (JSON.stringify(before) !== JSON.stringify(after)) changes[key] = after;
  }
  return changes;
}

function checkRelationships(cards, { keys, identify, datedLink, canDate, nameOf }) {
  const seen = new Set();
  for (const card of cards) {
    const name = nameOf(card.link);
    if (!keys.includes(card.key)) return `Choose a relationship type for ${name}.`;
    const target = identify(card.link);
    if (!target) return "Choose a target for each relationship.";
    const id = JSON.stringify([card.key, target]);
    if (seen.has(id)) return `${name} already has this relationship type. Add periods on the existing relationship.`;
    seen.add(id);
    if (card.original === fingerprint(card) || !card.periods.some(hasYears) && card.periods.length === 1) continue;
    if (!canDate(card.link, card.key)) {
      return card.key === OWNERSHIP_KEY ? `Choose a Lorebook entry in this world to record ownership years for ${name}.` :
        card.key === ITEM_LINKS_KEY ? `Choose an Item in this world or enter an unresolved item link for ${name}.` :
        isFactionRelationship(card.key) ? `Choose a faction in this world or enter an unresolved faction link for ${name}.` :
          `Choose a character in this world to record years for ${name}.`;
    }
    const problem = validateRelationshipPeriods(card.periods.map((period) => ({ ...period, key: card.key, link: datedLink(card.link) })), identify);
    if (problem) return `${name} · ${RELATIONSHIP_LABELS[card.key]}. ${problem}`;
  }
  return "";
}

function groupRelationships(cards, { group, sort, query, identify, nameOf }) {
  const typeOf = (card) => RELATIONSHIP_LABELS[card.key] || "Choose type";
  const year = (card) => {
    const keys = sort === "end" ? ["to", "from"] : ["from", "to"];
    const years = card.periods.map((period) => relationshipYear(period[keys[0]]) ?? relationshipYear(period[keys[1]])).filter((value) => value !== null);
    if (!years.length) return null;
    return sort === "end" ? Math.max(...years) : Math.min(...years);
  };
  const needle = query.trim().toLowerCase();
  const rows = cards.filter((card) => !needle || [nameOf(card.link), card.link, typeOf(card)].some((text) => text.toLowerCase().includes(needle)));
  rows.sort((a, b) => {
    if (sort !== "name") {
      const x = year(a), y = year(b);
      if (x !== y) return x === null ? 1 : y === null ? -1 : sort === "end" ? y - x : x - y;
    }
    return nameOf(a.link).localeCompare(nameOf(b.link)) || typeOf(a).localeCompare(typeOf(b));
  });
  const groups = new Map();
  for (const card of rows) {
    const key = group === "type" ? card.key : group === "character" ? identify(card.link) : "";
    const name = group === "type" ? typeOf(card) : group === "character" ? nameOf(card.link) : "";
    if (!groups.has(key)) groups.set(key, { name, cards: [] });
    groups.get(key).cards.push(card);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { checkRelationships, emptyPeriod, groupRelationships, hasYears, loadRelationships, relationshipChanges };

"use strict";

const { azurTieNorm, azurTieSplit, splitFactionRole } = require("./note-text");
const { LORE_DATE_FORMAT, loreDateValue, loreRangeEnd, loreRangeStart, validLoreDate } = require("./calendar");
const { FACTION_ROLES, OWNERSHIP_KEY, ITEM_LINKS_KEY, RELATIONSHIP_LABELS, RELATIONSHIP_PERIODS, compareFactionRoleStarts, factionMembershipSpan,
  factionRoleLine, factionRoleRows, isFactionRelationship, parseFactionRole, parseRelationshipPeriod, relationshipPeriodLine,
  relationshipRows, validateRelationshipPeriods } = require("./relationship-history");

const values = (value) => Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
const hasYears = ({ from, to }) => [from, to].some((year) => String(year ?? "").trim() !== "");
const emptyPeriod = () => ({ from: null, to: null });
const fingerprint = ({ key, link, periods, roles }) => JSON.stringify([key, link, periods, roles]);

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
  if (keys.includes("members")) {
    for (const raw of factionRoleRows(fm)) {
      const role = parseFactionRole(raw);
      if (!role) continue;
      const card = cardFor("members", role.link);
      (card.roles ||= []).push({ title: role.title, from: role.from, to: role.to });
      (card.roleRows ||= []).push(raw);
    }
  }
  return [...cards.values()].map((card) => {
    if (!card.periods.length) card.periods.push(emptyPeriod());
    if (card.key === "members" && !card.roles) {
      const titles = values(fm?.role).map(splitFactionRole)
        .filter((role) => role.faction && identify(role.faction) === identify(card.link));
      card.roles = card.periods.filter(hasYears).map((period) => ({ ...period, title: "" }));
      card.roles.push(...titles.map(({ title }) => ({ ...emptyPeriod(), title })));
      if (!card.roles.length) card.roles.push({ ...emptyPeriod(), title: "" });
    }
    card.roles?.sort(compareFactionRoleStarts);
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
    record(owned, FACTION_ROLES, card.roleRows || []);
  }
  for (const card of cards) {
    if (card.original === fingerprint(card)) {
      if (!card.roleRows?.length) record(kept, card.key, card.legacy);
      record(kept, RELATIONSHIP_PERIODS, card.dated);
      record(kept, FACTION_ROLES, card.roleRows || []);
    } else if (card.key === "members" && card.roles) {
      record(added, FACTION_ROLES, [...card.roles].sort(compareFactionRoleStarts).map((role) => factionRoleLine(role, datedLink(card.link))));
    } else if (card.periods.some(hasYears)) {
      record(added, RELATIONSHIP_PERIODS, card.periods.map(({ from, to }) => relationshipPeriodLine({
        key: card.key, link: datedLink(card.link), from, to,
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
    if (card.key === "members" && card.roles && card.original !== fingerprint(card)) {
      if (!datedLink(card.link) || !canDate(card.link, card.key)) return `Choose a faction in this world or enter an unresolved faction link for ${name}.`;
      const dated = [];
      for (const role of card.roles) {
        const from = loreDateValue(role.from), to = loreDateValue(role.to);
        if ((String(role.from ?? "").trim() && !validLoreDate(from)) || (String(role.to ?? "").trim() && !validLoreDate(to))) {
          return `${name} roles need dates in ${LORE_DATE_FORMAT} format.`;
        }
        if (loreRangeEnd(to) < loreRangeStart(from)) return `A role in ${name} ends before it starts.`;
        if (from !== null || to !== null) dated.push({ from, to });
      }
      dated.sort((a, b) => loreRangeStart(a.from) - loreRangeStart(b.from) || loreRangeEnd(a.to) - loreRangeEnd(b.to));
      if (dated.some((role, i) => i > 0 && (dated[i - 1].to === null ? Infinity : loreRangeStart(dated[i - 1].to)) >
        (role.from === null ? -Infinity : loreRangeEnd(role.from)))) {
        return `Roles in ${name} overlap. An earlier role can end when the next role starts.`;
      }
      continue;
    }
    if (card.original === fingerprint(card) || !card.periods.some(hasYears) && card.periods.length === 1) continue;
    if (!canDate(card.link, card.key)) {
      return card.key === OWNERSHIP_KEY ? `Choose a Lorebook entry in this world to record ownership dates for ${name}.` :
        card.key === ITEM_LINKS_KEY ? `Choose an Item in this world or enter an unresolved item link for ${name}.` :
        isFactionRelationship(card.key) ? `Choose a faction in this world or enter an unresolved faction link for ${name}.` :
          `Choose a character in this world to record dates for ${name}.`;
    }
    const problem = validateRelationshipPeriods(card.periods.map((period) => ({ ...period, key: card.key, link: datedLink(card.link) })), identify);
    if (problem) return `${name} · ${RELATIONSHIP_LABELS[card.key]}. ${problem}`;
  }
  return "";
}

function groupRelationships(cards, { group, sort, query, identify, nameOf }) {
  const typeOf = (card) => RELATIONSHIP_LABELS[card.key] || "Choose type";
  const year = (card) => {
    const span = card.roles && factionMembershipSpan(card.roles);
    const years = (span ? [span] : card.periods).map(({ from, to }) => {
      const start = loreDateValue(from), end = loreDateValue(to);
      if (start === null && end === null) return null;
      return sort === "end" ? loreRangeEnd(end ?? start) : loreRangeStart(start ?? end);
    }).filter((value) => value !== null);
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

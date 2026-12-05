"use strict";

const { allianceActor } = require("./alliances");
const { azurIsItemCategory } = require("./world-scope");

const RELATIONSHIP_PERIODS = "relationship_periods";
const FACTION_ROLES = "faction_roles";
const OWNERSHIP_KEY = "owners";
const ITEM_LINKS_KEY = "items";
const FACTION_RELATIONSHIPS = Object.freeze({ allies: "Allies", members: "Member of", parent_factions: "Parent factions" });
const CHARACTER_RELATIONSHIPS = Object.freeze({
  friends: "Friends", rivals: "Rivals", enemies: "Enemies", deep_hatred: "Deep hatred",
  respect: "Respects", afraid_of: "Fears", romantic: "Romantic interest in", lovers: "Lovers",
  partners: "Partners", spouses: "Spouses", family: "Family", parents: "Parents",
  children: "Children", siblings: "Siblings", mentors: "Mentors", subordinates: "Subordinates",
  creators: "Creators", counterparts: "Counterparts", complicated: "Complicated",
});
const RELATIONSHIP_LABELS = Object.freeze({ ...CHARACTER_RELATIONSHIPS, ...FACTION_RELATIONSHIPS, [OWNERSHIP_KEY]: "Owner", [ITEM_LINKS_KEY]: "Item" });
const isFactionRelationship = (key) => Object.hasOwn(FACTION_RELATIONSHIPS, key);

const SYMMETRIC_KEYS = new Set(["allies", "friends", "rivals", "enemies", "family", "siblings", "spouses", "partners", "lovers", "complicated", "counterparts"]);
const FLIP_KEYS = { children: "parents", subordinates: "mentors" };
const characterCategory = (value) => /^character$/i.test(String(value ?? "").trim());
const relationshipKeysForCategory = (category) =>
  azurIsItemCategory(category) ? [OWNERSHIP_KEY] : characterCategory(category) ? [...Object.keys(CHARACTER_RELATIONSHIPS), ...Object.keys(FACTION_RELATIONSHIPS)] : [];

function relationshipTargetMatches(key, category, factionType) {
  if (key === OWNERSHIP_KEY) return true;
  return isFactionRelationship(key) ? allianceActor(category, factionType) === "organization" : characterCategory(category);
}

function canonicalRelationship(tie) {
  return Object.hasOwn(FLIP_KEYS, tie.key) ? { ...tie, from: tie.to, to: tie.from, key: FLIP_KEYS[tie.key] } : tie;
}

function relationshipId(tie) {
  const { key, from, to } = canonicalRelationship(tie);
  const pair = SYMMETRIC_KEYS.has(key) ? [from, to].sort() : [from, to];
  return JSON.stringify([key, ...pair]);
}

const yearText = (year) => String(year).padStart(4, "0");
function relationshipYear(value) {
  const text = String(value ?? "").trim();
  return /^\d{1,4}$/.test(text) ? Number(text) : null;
}

function periodLinkTarget(link) {
  return /^\[\[([^\]|#\r\n]+)(?:\|[^\]\r\n]+)?\]\]$/.exec(String(link ?? ""))?.[1]?.trim() || "";
}

function parseRelationshipPeriod(raw) {
  const match = /^([a-z_]+)\s+(\d{1,4})?\.\.(\d{1,4})?\s+(\[\[[^\r\n]+\]\])$/.exec(String(raw ?? "").trim());
  if (!match) return null;
  const [, key, start, end, link] = match;
  if (!Object.hasOwn(RELATIONSHIP_LABELS, key) || !periodLinkTarget(link) || (!start && !end)) return null;
  const from = relationshipYear(start), to = relationshipYear(end);
  if (from !== null && to !== null && from > to) return null;
  return { key, from, to, link };
}

const relationshipRows = (fm) => {
  const raw = fm?.[RELATIONSHIP_PERIODS];
  return Array.isArray(raw) ? raw : raw == null ? [] : [raw];
};
const relationshipPeriods = (fm) => relationshipRows(fm).map(parseRelationshipPeriod).filter(Boolean);
const factionRoleRows = (fm) => [].concat(fm?.[FACTION_ROLES] ?? []);
const factionRoleName = (link) => periodLinkTarget(link).replace(/\.md$/i, "").toLowerCase();

function parseFactionRole(raw) {
  const match = /^(\d{0,4})\.\.(\d{0,4})\s+(\[\[[^\r\n]+?\]\])(?:\s*:\s*(.+))?$/.exec(String(raw ?? "").trim());
  if (!match) return null;
  const [, start, end, link, title = ""] = match;
  const from = relationshipYear(start), to = relationshipYear(end);
  if (!periodLinkTarget(link) || (from !== null && to !== null && from > to)) return null;
  return { from, to, link, title };
}

const factionRoles = (fm) => factionRoleRows(fm).map(parseFactionRole).filter(Boolean);
function membershipLinks(fm, category = fm?.category) {
  const links = [].concat(fm?.members ?? []);
  if (!characterCategory(category)) return links;
  const byTarget = new Map(links.map((link) => [factionRoleName(link) || String(link).trim().toLowerCase(), link]));
  for (const { link } of factionRoles(fm)) byTarget.set(factionRoleName(link), link);
  return [...byTarget.values()];
}
const factionRoleTitle = (title) => String(title ?? "").trim() || "Member";
const compareFactionRoleStarts = (a, b) =>
  (relationshipYear(a.from) ?? 10000) - (relationshipYear(b.from) ?? 10000);
const factionRoleLine = (role, link) => {
  const from = relationshipYear(role.from), to = relationshipYear(role.to);
  return (from === null ? "" : yearText(from)) + ".." + (to === null ? "" : yearText(to)) +
    " " + link + ": " + factionRoleTitle(role.title);
};

function factionMembershipSpan(roles) {
  const dated = roles.map(({ from, to }) => ({ from: relationshipYear(from), to: relationshipYear(to) }))
    .filter(({ from, to }) => from !== null || to !== null);
  if (!dated.length) return null;
  const latest = dated.sort((a, b) => (a.from ?? -1) - (b.from ?? -1) || (a.to ?? Infinity) - (b.to ?? Infinity)).at(-1);
  const starts = dated.flatMap(({ from }) => from === null ? [] : [from]);
  return { from: starts.length ? Math.min(...starts) : null, to: latest.to };
}

const entryRelationshipPeriods = (fm, category = fm?.category) => {
  const keys = relationshipKeysForCategory(category);
  if (!keys.length) return [];
  const periods = relationshipPeriods(fm).filter(({ key }) => keys.includes(key));
  if (!characterCategory(category)) return periods;
  const groups = new Map();
  for (const role of factionRoles(fm)) {
    const id = factionRoleName(role.link);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(role);
  }
  const memberships = new Map();
  for (const [id, roles] of groups) {
    const span = factionMembershipSpan(roles);
    if (span) memberships.set(id, { key: "members", link: roles[0].link, ...span });
  }
  return periods.filter(({ key, link }) => key !== "members" || !memberships.has(factionRoleName(link)))
    .concat([...memberships.values()]);
};
const relationshipPeriodLine = ({ key, from, to, link }) =>
  key + " " + (from === null ? "" : yearText(from)) + ".." + (to === null ? "" : yearText(to)) + " " + link;

function relationshipPeriodText({ from, to }) {
  if (from === null) return "through " + yearText(to);
  if (to === null) return "from " + yearText(from);
  return from === to ? "in " + yearText(from) : yearText(from) + "–" + yearText(to);
}

function periodOverlaps(period, from, to = from) {
  return from == null || (period.from ?? -Infinity) <= (to ?? from) && (period.to ?? Infinity) >= from;
}

// Scope and privacy come from the supplied list, so a stored link can never add a hidden or excluded endpoint.
function entryRelationshipHistory(entries, resolve) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const ties = new Map();
  for (const entry of entries) {
    for (const period of entryRelationshipPeriods(entry.fm, entry.category || entry.fm?.category)) {
      const target = resolve(periodLinkTarget(period.link), entry.path);
      const other = byPath.get(target);
      if (target === entry.path || !other || !relationshipTargetMatches(period.key, other.category || other.fm?.category, other.fm?.faction_type)) continue;
      const tie = canonicalRelationship({ from: entry.path, to: target, key: period.key });
      const id = relationshipId(tie);
      if (!ties.has(id)) ties.set(id, { ...tie, periods: [] });
      const periods = ties.get(id).periods;
      if (!periods.some((existing) => existing.from === period.from && existing.to === period.to)) {
        periods.push({ from: period.from, to: period.to });
      }
    }
  }
  for (const tie of ties.values()) {
    tie.periods.sort((a, b) => (a.from ?? -1) - (b.from ?? -1) || (a.to ?? Infinity) - (b.to ?? Infinity));
  }
  return ties;
}

function validateRelationshipPeriods(rows, identify) {
  const spans = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], label = "Relationship period " + (i + 1);
    if (!Object.hasOwn(RELATIONSHIP_LABELS, row.key)) return label + " needs a relationship type.";
    const target = periodLinkTarget(row.link);
    if (!target) return label + (row.key === OWNERSHIP_KEY ? " needs an owner." : isFactionRelationship(row.key) ? " needs a faction link." : " needs another character.");
    const from = relationshipYear(row.from), to = relationshipYear(row.to);
    if (String(row.from ?? "").trim() && from === null || String(row.to ?? "").trim() && to === null) {
      return label + " needs whole years from 0 to 9999.";
    }
    if (from === null && to === null) return label + " needs at least one year.";
    if (from !== null && to !== null && from > to) return label + " ends before it starts.";
    const id = JSON.stringify([row.key, identify(target)]);
    const earlier = spans.get(id) || [];
    if (earlier.some((span) => periodOverlaps(span, from ?? -Infinity, to ?? Infinity))) {
      return label + (row.key === OWNERSHIP_KEY ? " overlaps another period for this owner." :
        isFactionRelationship(row.key) ? " overlaps another period for this faction tie." :
          " overlaps another period of the same relationship type with this character.");
    }
    earlier.push({ from, to });
    spans.set(id, earlier);
  }
  return "";
}

module.exports = {
  RELATIONSHIP_PERIODS, FACTION_ROLES, CHARACTER_RELATIONSHIPS, OWNERSHIP_KEY, ITEM_LINKS_KEY, RELATIONSHIP_LABELS, SYMMETRIC_KEYS, canonicalRelationship, characterCategory,
  compareFactionRoleStarts, factionMembershipSpan, factionRoleLine, factionRoleRows, factionRoles, factionRoleTitle, membershipLinks, parseFactionRole,
  isFactionRelationship, relationshipTargetMatches,
  entryRelationshipHistory, entryRelationshipPeriods, parseRelationshipPeriod, periodLinkTarget, periodOverlaps, relationshipId,
  relationshipKeysForCategory, relationshipPeriodLine, relationshipPeriodText, relationshipPeriods, relationshipRows, relationshipYear,
  validateRelationshipPeriods,
};

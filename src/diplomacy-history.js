"use strict";

const { azurLoreDate, azurLoreDateText, loreDateBefore, loreDateEnd } = require("./calendar");
const { MEMBERSHIP_LOG, membershipLog } = require("./faction-membership-log");

// Only fully resolved records are exposed: an omitted participant may be outside the visible scope.
function diplomacyHistory(entries, nodes, resolve, flat, targetOf) {
  const records = [], byNode = new Map();
  const log = [];
  const index = (id, record) => {
    if (!byNode.has(id)) byNode.set(id, []);
    byNode.get(id).push(record);
  };
  for (const entry of entries) {
    const faction = nodes.get(entry.path);
    if (faction?.actor === "organization") {
      for (const event of membershipLog(entry.fm?.[MEMBERSHIP_LOG])) {
        const person = nodes.get(resolve(targetOf(event.link), entry.path));
        if (person?.actor !== "character") continue;
        const record = { kind: event.action, start: event.date, startYear: event.day.year,
          startOrdinal: event.day.ordinal, parties: [person, faction] };
        log.push(record);
        index(person.id, record);
        index(faction.id, record);
      }
    }
    const type = String(entry.category || entry.fm?.category || "").trim().toLowerCase();
    if (String(entry.type || entry.fm?.type || "").trim().toLowerCase() !== "history") continue;
    const kind = type === "treaty" ? "treaty" : type === "faction membership" ? "membership" : type === "faction transfer" ? "transfer" : "";
    if (!kind) continue;
    const fm = entry.fm || {};
    const raw = kind === "treaty" ? flat(fm.treaty_parties) : kind === "transfer" ? [...flat(fm.membership_character), ...flat(fm.membership_from), ...flat(fm.membership_faction)] : [...flat(fm.membership_character), ...flat(fm.membership_faction)];
    if (kind === "transfer" && (flat(fm.membership_character).length !== 1 || flat(fm.membership_from).length !== 1 || flat(fm.membership_faction).length !== 1)) continue;
    if (kind === "membership" && (flat(fm.membership_character).length !== 1 || flat(fm.membership_faction).length !== 1)) continue;
    const ids = raw.map((item) => resolve(targetOf(item), entry.path));
    if (ids.some((id) => !id || !nodes.has(id)) || new Set(ids).size !== ids.length) continue;
    const parties = ids.map((id) => nodes.get(id));
    if (kind === "treaty" && (parties.length < 2 || !parties.some((p) => p.actor === "organization") || parties.some((p) => !p.actor) || parties.filter((p) => p.actor === "character").length > 1)) continue;
    if (kind === "membership" && (parties[0]?.actor !== "character" || parties[1]?.actor !== "organization")) continue;
    if (kind === "transfer" && (parties[0]?.actor !== "character" || parties[1]?.actor !== "organization" || parties[2]?.actor !== "organization")) continue;
    const startDate = azurLoreDate(fm.start), endDate = azurLoreDate(fm.end);
    if (!startDate || (String(fm.end ?? "").trim() && !endDate) || (endDate && (loreDateBefore(endDate, startDate) || kind === "transfer"))) continue;
    const startYear = startDate.year, endYear = endDate ? endDate.year : null;
    const record = { path: entry.path, name: entry.name, kind, start: azurLoreDateText(startDate), end: endDate ? azurLoreDateText(endDate) : "",
      parties, startYear, endYear, startOrdinal: startDate.ordinal, endOrdinal: endDate ? loreDateEnd(endDate) : null };
    records.push(record);
    for (const id of ids) index(id, record);
  }
  // Synthesize pair periods for transfers. The first departure implies a prior membership;
  // subsequent arrivals and departures retain every rejoining interval.
  const events = new Map();
  const addChange = (person, faction, r, arrival) => {
    const key = person.id + "\u0000" + faction.id;
    if (!events.has(key)) events.set(key, { person, faction, changes: [] });
    const changes = events.get(key).changes;
    if (changes.some((change) => change.arrival === arrival && change.r.startOrdinal === r.startOrdinal)) return;
    // A year-only arrival may belong to any date in the year. A departure keeps that year in the roster.
    const offset = r.startOrdinal % 10000;
    const ordinal = !arrival && offset === 0 ? r.startOrdinal + 9999 : r.startOrdinal;
    const end = arrival ? null : {
      year: offset === 101 ? r.startYear - 1 : r.startYear,
      ordinal: offset === 0 ? ordinal : offset === 101 ? ordinal - offset - 1 : ordinal - 1,
    };
    changes.push({ r, arrival, ordinal, end });
  };
  for (const record of log) addChange(...record.parties, record, record.kind === "joined");
  const transfers = records.filter((r) => r.kind === "transfer");
  const counts = new Map();
  for (const r of transfers) { const key = r.parties[0].id + "\u0000" + r.startOrdinal; counts.set(key, (counts.get(key) || 0) + 1); }
  for (const r of transfers) {
    // Conflicting simultaneous transfers have no reliable order.
    if (counts.get(r.parties[0].id + "\u0000" + r.startOrdinal) > 1) continue;
    for (const [faction, arrival] of [[r.parties[1], false], [r.parties[2], true]]) {
      addChange(r.parties[0], faction, r, arrival);
    }
  }
  for (const { person, faction, changes } of events.values()) {
    changes.sort((a, b) => a.ordinal - b.ordinal || Number(a.arrival) - Number(b.arrival));
    const explicit = records.filter((r) => !r.synthetic && r.kind === "membership" && r.parties[0] === person && r.parties[1] === faction);
    // An explicit interval is stronger evidence than an inferred unbounded beginning.
    let start = changes[0].arrival || explicit.some((r) => r.startOrdinal <= changes[0].ordinal)
      ? null : { year: -Infinity, ordinal: -Infinity };
    for (const { r, arrival, end } of changes) {
      if (arrival) { if (!start) start = { year: r.startYear, ordinal: r.startOrdinal }; }
      else if (start) {
        if (start.ordinal <= end.ordinal) records.push({
          kind: "membership", parties: [person, faction], startYear: start.year, endYear: end.year,
          startOrdinal: start.ordinal, endOrdinal: end.ordinal, synthetic: true,
        });
        start = null;
      }
    }
    if (start) records.push({
      kind: "membership", parties: [person, faction], startYear: start.year, endYear: null,
      startOrdinal: start.ordinal, endOrdinal: null, synthetic: true,
    });
    // Explicit open memberships end at the next departure.
    for (const r of explicit) {
      const departure = changes.find((c) => !c.arrival && c.ordinal >= r.startOrdinal && (r.endOrdinal === null || c.r.startOrdinal <= r.endOrdinal));
      if (departure) {
        const { end } = departure;
        r.endYear = Math.min(r.endYear ?? Infinity, end.year);
        r.effectiveEndOrdinal = Math.min(r.endOrdinal ?? Infinity, end.ordinal);
      }
    }
  }
  return { records, byNode };
}
module.exports = { diplomacyHistory };

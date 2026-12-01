"use strict";

const { azurLoreDate } = require("./calendar");
const HOUSE_LEADERSHIP = "house_leadership";

function houseLeadership(value) {
  return (Array.isArray(value) ? value : [value]).flatMap((raw) => {
    const m = /^(head|heir)\s+(\d{3,4}-\d{2}-\d{2})\s+(\d{3,4}-\d{2}-\d{2}|\*)\s+(\[\[[^\]\r\n]+\]\])$/i.exec(String(raw ?? "").trim());
    if (!m) return [];
    const start = azurLoreDate(m[2]), end = m[3] === "*" ? null : azurLoreDate(m[3]);
    if (!start || (m[3] !== "*" && !end) || (end && end.ordinal < start.ordinal)) return [];
    return [{ role: m[1].toLowerCase(), from: m[2], to: m[3] === "*" ? "" : m[3], start, end, link: m[4], raw: String(raw) }];
  });
}

function leadershipInRange(entry, range) {
  if (!range) return !entry.end;
  return entry.start.year <= range.to && (!entry.end || entry.end.year >= range.from);
}

module.exports = { HOUSE_LEADERSHIP, houseLeadership, leadershipInRange };

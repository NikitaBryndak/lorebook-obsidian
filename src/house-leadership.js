"use strict";

const { azurLoreDate, LORE_DATE_TOKEN, loreDateBefore, loreRangeOverlaps } = require("./calendar");
const HOUSE_LEADERSHIP = "house_leadership";
const LEADERSHIP_ROW = new RegExp(String.raw`^(head|heir)\s+(${LORE_DATE_TOKEN})\s+(${LORE_DATE_TOKEN}|\*)\s+(\[\[[^\]\r\n]+\]\])$`, "i");

function houseLeadership(value) {
  return (Array.isArray(value) ? value : [value]).flatMap((raw) => {
    const m = LEADERSHIP_ROW.exec(String(raw ?? "").trim());
    if (!m) return [];
    const start = azurLoreDate(m[2]), end = m[3] === "*" ? null : azurLoreDate(m[3]);
    if (!start || (m[3] !== "*" && !end) || (end && loreDateBefore(end, start))) return [];
    return [{ role: m[1].toLowerCase(), from: m[2], to: m[3] === "*" ? "" : m[3], start, end, link: m[4], raw: String(raw) }];
  });
}

function leadershipInRange(entry, range) {
  if (!range) return !entry.end;
  return loreRangeOverlaps(entry, range.from, range.to);
}

module.exports = { HOUSE_LEADERSHIP, houseLeadership, leadershipInRange };

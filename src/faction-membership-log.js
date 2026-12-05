"use strict";

const { azurLoreDate, LORE_DATE_TOKEN } = require("./calendar");
const MEMBERSHIP_LOG = "membership_log";
const LOG_ROW = new RegExp(String.raw`^(joined|left)\s+(${LORE_DATE_TOKEN})\s+(\[\[[^\]\r\n]+\]\])$`, "i");

function membershipLog(value) {
  return (Array.isArray(value) ? value : [value]).flatMap((raw) => {
    const match = LOG_ROW.exec(String(raw ?? "").trim());
    if (!match) return [];
    const [, action, date, link] = match;
    const day = azurLoreDate(date);
    return day ? [{ action: action.toLowerCase(), date, day, link }] : [];
  });
}

module.exports = { MEMBERSHIP_LOG, membershipLog };

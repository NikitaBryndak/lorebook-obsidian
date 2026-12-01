"use strict";

const { azurLoreDate } = require("./calendar");
const MEMBERSHIP_LOG = "membership_log";

function membershipLog(value) {
  return (Array.isArray(value) ? value : [value]).flatMap((raw) => {
    const match = /^(joined|left)\s+(\d{3,4}-\d{2}-\d{2})\s+(\[\[[^\]\r\n]+\]\])$/i.exec(String(raw ?? "").trim());
    if (!match) return [];
    const [, action, date, link] = match;
    const day = azurLoreDate(date);
    return day ? [{ action: action.toLowerCase(), date, day, link }] : [];
  });
}

module.exports = { MEMBERSHIP_LOG, membershipLog };

"use strict";

const AZUR_TEMPORARY_FACTION = "Temporary alliance";

function allianceActor(category, factionType) {
  const key = String(category ?? "").trim().toLowerCase();
  if (key === "character") return "character";
  if (/^(faction|house|organi[sz]ation)$/.test(key) || String(factionType ?? "").trim()) return "organization";
  return "";
}

function canFormAlliance(first, second) {
  return (first === "organization" && (second === "character" || second === "organization")) ||
    (first === "character" && second === "organization");
}

module.exports = {
  AZUR_TEMPORARY_FACTION,
  allianceActor,
  canFormAlliance,
};

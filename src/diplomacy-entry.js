"use strict";

const { loreDateBefore, validLoreDate } = require("./calendar");

const TREATY = "Treaty";
const MEMBERSHIP = "Faction Membership";
const TRANSFER = "Faction Transfer";
const DIPLOMACY_CATEGORIES = [TREATY, MEMBERSHIP, TRANSFER];
const DIPLOMACY_FIELDS = {
  treaty_parties: ["organization", "character"],
  membership_character: ["character"],
  membership_from: ["organization"],
  membership_faction: ["organization"],
};

function validateDiplomacyEntry(category, valueFor, resolve, actorOf) {
  const start = validLoreDate(valueFor("start"));
  const endValue = valueFor("end");
  const end = validLoreDate(endValue);
  if (!start) return "Enter an in-world start date for this record.";
  if (String(endValue ?? "").trim() && (!end || loreDateBefore(end, start))) return "The end date must be on or after the start date.";
  if (category === TRANSFER && end) return "A transfer takes place on its start date. Leave the end date empty.";

  const unique = (key) => {
    const raw = valueFor(key);
    const files = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(resolve);
    return files.every(Boolean) && new Set(files.map((file) => file.path)).size === files.length ? files : [];
  };
  if (category === TREATY) {
    const parties = unique("treaty_parties");
    const organizations = parties.filter((file) => actorOf(file) === "organization");
    if (parties.length < 2 || !organizations.length ||
        parties.length - organizations.length > 1 ||
        parties.some((file) => !DIPLOMACY_FIELDS.treaty_parties.includes(actorOf(file)))) {
      return "Choose at least two treaty parties, including an organization and at most one character.";
    }
    return "";
  }
  const [person] = unique("membership_character");
  const [faction] = unique("membership_faction");
  if (actorOf(person) !== "character" || actorOf(faction) !== "organization") return "Choose a character and a faction.";
  if (category === TRANSFER) {
    const [from] = unique("membership_from");
    if (actorOf(from) !== "organization" || from.path === faction.path) return "Choose a different source and destination faction.";
  }
  return "";
}

module.exports = { TREATY, MEMBERSHIP, TRANSFER, DIPLOMACY_CATEGORIES, DIPLOMACY_FIELDS, validateDiplomacyEntry };

"use strict";

const { AZUR_TEMPORARY_FACTION } = require("./alliances");
const { LORE_DATE_FORMAT } = require("./calendar");
const { MEMBERSHIP, TRANSFER, TREATY } = require("./diplomacy-entry");

// Default schema for worldbuilding notes.
// A field is { key, label, kind, options? }. Kinds: text, select, list, link, links, date, number.
// For select fields the first option is blank ("") and means unset.
const AZUR_EVENT_COMMON = [
  { key: "era", label: "Era", kind: "list" },
  { key: "start", label: "Start", kind: "date", hint: `Use ${LORE_DATE_FORMAT}. Use Start for a single date.` },
  { key: "end", label: "End", kind: "date", hint: `Optional inclusive end in ${LORE_DATE_FORMAT} format.` },
  { key: "associated_locations", label: "Associated locations", kind: "links" },
];
const AZUR_EVENT_FIELDS = [
  { key: "participants", label: "Participants", kind: "links" },
  { key: "factions_involved", label: "Factions involved", kind: "links" },
  { key: "caused_by", label: "Caused by", kind: "links" },
  { key: "led_to", label: "Led to", kind: "links" },
];
const diplomacyEventLinks = AZUR_EVENT_FIELDS.slice(2);
const diplomacyCharacter = { key: "membership_character", label: "Character", kind: "link" };
const diplomacyFaction = { key: "membership_faction", label: "Faction", kind: "link" };

const AZUR_DEFAULT_SCHEMA = {
  types: {
    Encyclopedia: {
      // Common fields are written after the category fields in the note.
      common: AZUR_EVENT_COMMON,
      categories: {
        Character: { fields: [
          { key: "species", label: "Species", kind: "link" },
          { key: "status", label: "Status", kind: "select", options: ["", "Alive", "Dead", "Missing", "Unknown"] },
          { key: "threat_level", label: "Threat level", kind: "select", options: ["", "Low", "Medium", "High", "Extreme"] },
          { key: "items", label: "Items", kind: "links", hint: "Link existing items or save names for items you haven’t written yet." },
          { key: "family", label: "Family", kind: "links", hint: "Related by blood. Shown purple on the relations wheel.", section: "Relations" },
          { key: "parents", label: "Parents", kind: "links", hint: "Used by the family tree. Shown purple. Use the menu beside a name for adopted, step or foster." },
          { key: "children", label: "Children", kind: "links", hint: "Used by the family tree. Shown purple. Use the menu beside a name for adopted, step or foster." },
          { key: "siblings", label: "Siblings", kind: "links", hint: "Shown as siblings on the World Graph. A link on either entry is enough." },
          { key: "spouses", label: "Spouses", kind: "links", hint: "Married, in the order they married. Write the dates beside each name, for example: m. 0192, d. 0210. Used by the family tree. Shown purple." },
          { key: "partners", label: "Partners", kind: "links", hint: "Unmarried partners, in order. Used by the family tree. Shown purple." },
          { key: "lovers", label: "Lovers", kind: "links", hint: "Lovers who are neither married nor partnered, for example a secret affair. Used by the family tree. Shown pink." },
          { key: "allies", label: "Allies", kind: "links", hint: "Choose an organization this character is allied with. To share a named group with other characters, create a temporary faction." },
          { key: "friends", label: "Friends", kind: "links", hint: "Friends. Shown green." },
          { key: "respect", label: "Respect", kind: "links", hint: "Admired or followed. Shown gold." },
          { key: "mentors", label: "Mentors", kind: "links", hint: "Teachers of this entry. Shown gold." },
          { key: "subordinates", label: "Subordinates", kind: "links", hint: "Those this entry commands. Shown gold." },
          { key: "members", label: "Member of", kind: "links", hint: "Groups this entry belongs to. Shown gold." },
          { key: "rivals", label: "Rivals", kind: "links", hint: "Opponents. Shown red." },
          { key: "enemies", label: "Enemies", kind: "links", hint: "Open enemies. Shown red." },
          { key: "deep_hatred", label: "Deep hatred", kind: "links", hint: "Bitter, personal hatred. Shown black." },
          { key: "afraid_of", label: "Afraid of", kind: "links", hint: "Feared. Shown orange." },
          { key: "romantic", label: "Romantic interest in", kind: "links", hint: "People this character is romantically interested in. Shown pink." },
          { key: "complicated", label: "Complicated", kind: "links", hint: "A bond that is none of the above. Shown blue." },
        ] },
        Faction: { fields: [
          { key: "faction_type", label: "Faction type", kind: "select", options: ["", "Guild", "Order", "Cult", "Company", "Government", "Family", "Other", AZUR_TEMPORARY_FACTION] },
          { key: "status", label: "Status", kind: "select", options: ["", "Active", "Disbanded", "Hidden", "Unknown"] },
          { key: "threat_level", label: "Threat level", kind: "select", options: ["", "Low", "Medium", "High", "Extreme"] },
          { key: "allies", label: "Allies", kind: "links", hint: "People and organizations allied with this faction.", section: "Relations" },
          { key: "members", label: "Members", kind: "links", hint: "People and groups that belong to this faction." },
          { key: "friends", label: "Friends", kind: "links", hint: "Friendly factions. Shown green." },
          { key: "respect", label: "Respect", kind: "links", hint: "Factions it admires or follows. Shown gold." },
          { key: "parent_factions", label: "Parent factions", kind: "links", hint: "Larger bodies it belongs to. Shown gold." },
          { key: "rivals", label: "Rivals", kind: "links", hint: "Opposing factions. Shown red." },
          { key: "enemies", label: "Enemies", kind: "links", hint: "Open enemies. Shown red." },
          { key: "deep_hatred", label: "Deep hatred", kind: "links", hint: "Bitter hatred. Shown black." },
          { key: "afraid_of", label: "Afraid of", kind: "links", hint: "Feared. Shown orange." },
          { key: "creators", label: "Creators", kind: "links", hint: "Who made it. Shown blue." },
          { key: "complicated", label: "Complicated", kind: "links", hint: "A bond that is none of the above. Shown blue." },
        ] },
        House: { fields: [
          { key: "house_type", label: "House type", kind: "text", hint: "Optional, for example noble, royal, merchant or clan." },
          { key: "status", label: "Status", kind: "select", options: ["", "Active", "Extinct", "Disbanded", "Hidden", "Unknown"] },
          { key: "house_words", label: "Words or motto", kind: "text" },
          { key: "heraldry", label: "Heraldry", kind: "text", hint: "Describe the house's arms, colors or emblem." },
          { key: "house_seat", label: "Seat", kind: "link", hint: "The place associated with the house." },
          { key: "house_head", label: "Head of house", kind: "link", hint: "The person who leads the house. Add them under Members as well if they belong to it." },
          { key: "house_heirs", label: "Heirs", kind: "links", hint: "Characters named as heirs. Their family ties are recorded on their character notes." },
          { key: "house_founders", label: "Founders", kind: "links", hint: "People who founded the house." },
          { key: "members", label: "Members", kind: "links", hint: "Characters and groups that belong to this house.", section: "Relations" },
          { key: "allies", label: "Allies", kind: "links", hint: "People and organizations allied with this house." },
          { key: "parent_factions", label: "Parent factions", kind: "links", hint: "Larger bodies this house belongs to." },
          { key: "friends", label: "Friends", kind: "links" },
          { key: "respect", label: "Respect", kind: "links" },
          { key: "rivals", label: "Rivals", kind: "links" },
          { key: "enemies", label: "Enemies", kind: "links" },
          { key: "deep_hatred", label: "Deep hatred", kind: "links" },
          { key: "afraid_of", label: "Afraid of", kind: "links" },
          { key: "complicated", label: "Complicated", kind: "links" },
        ] },
        Species: { fields: [
          { key: "status", label: "Status", kind: "select", options: ["", "Extant", "Extinct", "Rare", "Unknown"] },
          { key: "related_to", label: "Related to", kind: "links" },
        ] },
        Item: { fields: [
          { key: "owners", label: "Owner", kind: "links", hint: "Link the entries that own this item." },
          { key: "derived_from", label: "Derived from", kind: "links" },
          { key: "used_by", label: "Used by", kind: "links" },
        ] },
        Event: { fields: AZUR_EVENT_FIELDS },
        Concept: { fields: [
          { key: "related_to", label: "Related to", kind: "links" },
        ] },
        // The dictionary of an invented language: a Language, and its Words (see azurDictionary). Added last, so
        // the order of the older categories is unchanged. Both live in the Encyclopedia folder.
        Language: { fields: [
          { key: "family", label: "Language family", kind: "text", hint: "The family it belongs to, as text. Not a link." },
          { key: "script", label: "Script", kind: "text", hint: "Describes the writing system." },
          { key: "alphabet", label: "Alphabet", kind: "text", hint: "The letters in sort order, separated by spaces, for example: a b c č d. A digraph such as ch counts as one letter when you list it. The dictionary is sorted by it." },
          { key: "speakers", label: "Speakers", kind: "links", hint: "Peoples, factions or species that speak it." },
          { key: "hover_definitions", label: "Definitions on hover", kind: "select", options: ["", "Yes", "No"], hint: "Whether its words show their meaning when you hover them in Reading view. Left empty it counts as Yes." },
        ] },
        Word: { fields: [
          { key: "language", label: "Language", kind: "link", hint: "The Language entry this word belongs to." },
          { key: "meaning", label: "Meaning", kind: "text" },
          { key: "pronunciation", label: "Pronunciation", kind: "text", hint: "IPA or a respelling, written without the slashes." },
          { key: "part_of_speech", label: "Part of speech", kind: "select", options: ["", "noun", "verb", "adjective", "adverb", "pronoun", "particle", "other"] },
          { key: "forms", label: "Forms", kind: "list", hint: "Inflected or alternative spellings that count as this word too, separated by commas." },
          { key: "etymology", label: "Etymology", kind: "text" },
          { key: "related_words", label: "Related words", kind: "links" },
        ] },
      },
    },
    History: {
      common: AZUR_EVENT_COMMON,
      categories: {
        "Historical Event": { fields: AZUR_EVENT_FIELDS },
        [TREATY]: { fields: [
          { key: "treaty_parties", label: "Treaty parties", kind: "links", hint: "At least two parties. Include a faction and at most one character." },
          ...diplomacyEventLinks,
        ] },
        [MEMBERSHIP]: { fields: [diplomacyCharacter, diplomacyFaction, ...diplomacyEventLinks] },
        [TRANSFER]: { fields: [
          diplomacyCharacter,
          { key: "membership_from", label: "Leaving faction", kind: "link" },
          { ...diplomacyFaction, label: "Joining faction" },
          ...diplomacyEventLinks,
        ] },
      },
    },
    Location: {
      // Location has no common fields; the automatic keys are added by the code.
      common: [],
      categories: {
        Kingdom: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        Region: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        City: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        Landmark: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
      },
    },
  },
};

const AZUR_TEMPLATE_KINDS = {
  text: "Text",
  number: "Number",
  date: "In-world date",
  select: "Select",
  list: "Text list",
  link: "Note link",
  links: "Note links",
};
const AZUR_TEMPLATE_RESERVED_KEYS = new Set([
  "type", "category", "cover_image", "cover_focus", "complete", "created", "updated",
]);

function azurTemplateName(value) {
  return typeof value === "string" && value === value.trim() && value !== "" &&
    !/[\x00-\x1f\x7f]/.test(value) && !Object.prototype.hasOwnProperty.call(Object.prototype, value);
}

function azurTemplateFolder(value) {
  return typeof value === "string" && value === value.trim() && (value === "" || value === "/" ||
    value.split("/").every((part) => part.trim() === part && part !== "" &&
      !part.endsWith(".") && !/[\\:*?"<>|\x00-\x1f\x7f]/.test(part)));
}

// Legacy overrides still supply their own fields; built-in fields remain available
// when older saved schemas predate them. A matching key uses the saved definition.
function azurBaseEntrySchema(settings) {
  const types = Object.create(null);
  const legacy = settings && settings.schema && settings.schema.types;
  const mergeFields = (builtIn, saved) => {
    const fields = new Map();
    for (const field of [...(builtIn || []), ...(Array.isArray(saved) ? saved : [])]) {
      if (field && typeof field.key === "string" && field.key) fields.set(field.key, field);
    }
    return [...fields.values()];
  };
  for (const type of new Set([...Object.keys(AZUR_DEFAULT_SCHEMA.types), ...Object.keys(legacy || {})])) {
    const base = Object.prototype.hasOwnProperty.call(AZUR_DEFAULT_SCHEMA.types, type) ? AZUR_DEFAULT_SCHEMA.types[type] : {};
    const saved = legacy && Object.prototype.hasOwnProperty.call(legacy, type) ? legacy[type] || {} : {};
    const categories = Object.create(null);
    for (const category of new Set([...Object.keys(base.categories || {}), ...Object.keys(saved.categories || {})])) {
      const baseCategory = Object.prototype.hasOwnProperty.call(base.categories || {}, category) ? base.categories[category] : {};
      const savedCategory = Object.prototype.hasOwnProperty.call(saved.categories || {}, category) ? saved.categories[category] || {} : {};
      categories[category] = { ...baseCategory, ...savedCategory, fields: mergeFields(baseCategory.fields, savedCategory.fields) };
    }
    types[type] = { common: mergeFields(base.common, saved.common), categories };
  }
  return { types };
}

function azurTemplateProblem(template, base, otherTemplates) {
  const { type, category, folder, fields } = template;
  if (!azurTemplateName(type) || !azurTemplateName(category)) return "Enter a name for both the entry type and the category.";
  if (!azurTemplateFolder(folder) || (!folder && !azurTemplateFolder(type))) {
    return "Enter a vault-relative target folder, such as 04 - Encyclopedia/Orders.";
  }
  const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
  const existingType = [...Object.keys(base.types), ...otherTemplates.map((entry) => entry.type)]
    .find((name) => sameName(type, name));
  if (existingType && existingType !== type) return `Use the existing spelling “${existingType}” for this entry type.`;
  const builtIn = base.types[type];
  if ((builtIn && Object.keys(builtIn.categories).some((name) => sameName(name, category))) ||
      otherTemplates.some((entry) => entry.type === type && sameName(entry.category, category))) {
    return "That type already has a category with this name.";
  }
  const keys = new Set([...(builtIn?.common || []).map((field) => field.key), ...AZUR_TEMPLATE_RESERVED_KEYS]);
  for (const field of fields) {
    if (!azurTemplateName(field.key) || !/^[A-Za-z_][\w-]*$/.test(field.key) || !azurTemplateName(field.label)) {
      return "Every field needs a label and a property key made of letters, digits, underscores or hyphens, starting with a letter or underscore.";
    }
    if (keys.has(field.key)) return `Property key “${field.key}” is already in use or reserved.`;
    keys.add(field.key);
    if (!Object.prototype.hasOwnProperty.call(AZUR_TEMPLATE_KINDS, field.kind)) return "Choose a field kind for each property.";
    if (field.kind === "select") {
      const options = field.options.filter((option) => option !== "");
      if (!options.length || new Set(options).size !== options.length) {
        return `Enter at least one option for “${field.label}”, without repeating any options.`;
      }
    }
  }
  return "";
}

function azurConfiguredTemplates(settings, base = azurBaseEntrySchema(settings)) {
  if (!Array.isArray(settings?.entryTemplates)) return [];
  const templates = [];
  for (const saved of settings.entryTemplates) {
    if (!saved || typeof saved !== "object" || (saved.fields != null && !Array.isArray(saved.fields))) continue;
    if (saved.fields && saved.fields.some((field) => !field || typeof field !== "object")) continue;
    const fields = (saved.fields || []).map(({ key, label, kind, options }) => ({
      key, label, kind,
      ...(kind === "select" ? { options: ["", ...(Array.isArray(options)
        ? options.filter((option) => typeof option === "string" && option.trim()).map((option) => option.trim()) : [])] } : {}),
    }));
    const template = {
      type: saved.type,
      category: saved.category,
      folder: saved.folder ?? "",
      fields,
      body: typeof saved.body === "string" ? saved.body : "",
    };
    if (!azurTemplateProblem(template, base, templates)) templates.push(template);
  }
  return templates;
}

function azurEntrySchema(settings) {
  const schema = azurBaseEntrySchema(settings);
  for (const template of azurConfiguredTemplates(settings, schema)) {
    const type = schema.types[template.type] ??= { common: [], categories: Object.create(null) };
    type.categories[template.category] = { fields: template.fields, template };
  }
  return schema;
}

function azurSchemaDateKeys(schema, fm) {
  const type = schema?.types[fm.type];
  const fields = new Map([...(type?.common || []), ...(type?.categories[fm.category]?.fields || [])].map((field) => [field.key, field.kind]));
  return [...fields].filter(([, kind]) => kind === "date").map(([key]) => key);
}

module.exports = {
  AZUR_DEFAULT_SCHEMA,
  AZUR_TEMPLATE_KINDS,
  azurBaseEntrySchema,
  azurConfiguredTemplates,
  azurEntrySchema,
  azurSchemaDateKeys,
  azurTemplateProblem,
};

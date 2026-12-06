"use strict";

const BLOCK_RE = /^> \[!azur-auto\][^\n]*(?:\n>[^\n]*)*\n?/m;
const DEBOUNCE_MS = 1500;
const LOREBOOK_ATLAS_FOLDER = "03 - Atlas";
const LOREBOOK_HISTORY_FOLDER = "05 - Chronicle";
const LOREBOOK_FILES_FOLDER = "06 - FILES";
const LOREBOOK_DEMO_FOLDER = "00 - Theme demo";
// Session recordings and everything made from them: never part of the world, never sent anywhere (see session-privacy.js).
const LOREBOOK_SESSIONS_FOLDER = "01 - Campaigns/Session recordings";

const RELATION_PHRASES = {
  allies: "is allied with",
  rivals: "is a rival of",
  mentors: "was mentored by",
  family: "is family of",
  subordinates: "has as subordinates",
  creators: "was created by",
  parent_factions: "is part of",
  owners: "is owned by",
  counterparts: "is the counterpart of",
  derived_from: "is derived from",
  used_by: "is used by",
  participants: "involved the participants",
  factions_involved: "involved the factions",
  caused_by: "was caused by",
  led_to: "led to",
  related_to: "is related to",
  other_relations: "is related to",
  enemies: "is an enemy of",
  deep_hatred: "deeply hates",
  respect: "respects",
  friends: "is friends with",
  afraid_of: "is afraid of",
  romantic: "has romantic interest in",
  complicated: "has a complicated bond with",
  parents: "has as parents",
  children: "has as children",
  siblings: "is a sibling of",
  spouses: "is married to",
  partners: "is partnered with",
  lovers: "is the lover of",
};

// Short on purpose: it is the callout title, shown in a narrow column. The block is rebuilt from properties, so edit those, not this.
const DEFAULT_STATUSES = new Set(["alive", "active"]);
const TITLE = "Record (auto-generated)";

// ===== configuration =====
// Settings that the display modules read at run time. CFG is rebuilt from
// plugin.settings by lorebookApplyConfig(), which runs in onload and again after
// every change in the settings tab, so edits apply without a reload.
const LOREBOOK_DEFAULT_MONTHS = [
  "Prosinets", "Sechen", "Berezozol", "Kveten", "Traven", "Cherven",
  "Lipets", "Serpen", "Veresen", "Listopad", "Gruden", "Studen",
];

const CFG = {
  entryTypes: new Set(["Encyclopedia", "Location", "History"]),
  excludedFolders: [LOREBOOK_DEMO_FOLDER + "/", LOREBOOK_SESSIONS_FOLDER + "/"],
  months: LOREBOOK_DEFAULT_MONTHS.slice(),
  monthsEnabled: true,
  dateKeys: ["start", "end"],
  calendar: null, // the cleaned calendar (azurCalendar); null = nothing configured
  relations: Object.assign({}, RELATION_PHRASES),
  worldName: "",
};

const lbStrings = (value) =>
  (Array.isArray(value) ? value : []).map((v) => String(v == null ? "" : v).trim()).filter(Boolean);

/** Split "a, b ,c" into ["a", "b", "c"]. */
function lbSplitList(raw) {
  return String(raw == null ? "" : raw).split(",").map((v) => v.trim()).filter(Boolean);
}

/** Return the extra relations as a clean { key: phrase } object, or null if the value is unusable. */
function lbCleanRelations(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const [key, phrase] of Object.entries(value)) {
    if (typeof phrase !== "string") return null;
    const k = key.trim();
    const p = phrase.trim();
    if (!k || !p) return null;
    out[k] = p;
  }
  return out;
}

const LOREBOOK_DEFAULT_SETTINGS = {
  paperLight: "", paperDark: "", accentLight: "", accentDark: "",   // "" = theme default
  spotifyCards: true, foldProperties: true, foldTies: true,
  contents: true, explorerMarks: true, worldDates: true, coverShape: true, ties: true,
  menuRecent: [], menuCollapsed: {}, lastEntryType: "", lastEntryCategory: "", livePreviewCover: false, boardFolder: "", worldGraph: true, worldGraphPos: {}, worldGraphLabels: "hover", worldGraphThreads: "one", hoverCard: true, folioFolder: "", relations: true, mentions: true, timeline: true, factionChart: true, familyTree: true, locationTree: true, worldStats: true, dictionary: true, manuscripts: true, manuscriptFolder: "", manuscriptLast: null, allCommands: false, themePreset: "azur", lookEnabled: true, stylingVersion: "classic", v2Look: "chronicle", v2Motion: true, v2Ornaments: true,
  coverSync: true, linkViews: true, imageFolder: LOREBOOK_FILES_FOLDER,
  radio: false, radioOpen: false, radioStation: "all", radioShuffle: true, radioMini: false, radioPos: null,
  radioEngine: "app", spotifyClientId: "", spotifyAuth: null,
  entryFolders: { Encyclopedia: "04 - Encyclopedia", Location: LOREBOOK_ATLAS_FOLDER, History: LOREBOOK_HISTORY_FOLDER },
  songCache: {},
  // Which `type` values count as entries (Record block, Ties panel, audit).
  entryTypes: ["Encyclopedia", "Location", "History"],
  // Folders whose notes are left out of the Ties index and the audit.
  excludedFolders: [LOREBOOK_DEMO_FOLDER, LOREBOOK_SESSIONS_FOLDER],
  keepSessionsOutOfHindsight: true,
  // The language-model endpoint for session processing: off until the user turns it on (see llm-endpoint.js).
  // The API key, sessionLlmApiKey, is device-local and is therefore not a default of the synced settings.
  sessionLlm: { enabled: false, kind: "openai", baseUrl: "", model: "", maxContextTokens: 32000, temperature: 0.2, confirmedRemoteHost: "" },
  // Local transcription (see transcribe-setup.js). Device-local: it is kept in transcribe.json, not in the synced data.json.
  transcribe: { engineFolder: "", pythonPath: "", ffmpegPath: "", model: "medium", language: "ru", device: "auto", useVaultNames: true, correctNames: true },
  // In-world calendar: twelve month names, a switch, and the properties that get the date text.
  months: LOREBOOK_DEFAULT_MONTHS.slice(),
  monthsEnabled: true,
  dateKeys: ["start", "end"],
  // Optional calendar: weekdays, days per month, a leap rule, eras. Nothing set = the plain dates used until now.
  calendar: null,
  // Extra relation properties, as { key: "sentence phrase" }, added to the built-in ones.
  extraRelations: {},
  // Name of the world, used in the Record sentence for locations ("... location in <name>"). Empty = omitted.
  worldName: "",
  // Privacy: groups of people (shared, synced), the properties an export strips, and the last export folder.
  // The name of the person using this device is NOT here: it is kept in this device's own storage.
  groups: {},
  privateProperties: [],
  exportFolder: ""
};

module.exports = {
  BLOCK_RE,
  CFG,
  DEBOUNCE_MS,
  DEFAULT_STATUSES,
  LOREBOOK_ATLAS_FOLDER,
  LOREBOOK_DEFAULT_MONTHS,
  LOREBOOK_DEFAULT_SETTINGS,
  LOREBOOK_DEMO_FOLDER,
  LOREBOOK_SESSIONS_FOLDER,
  LOREBOOK_FILES_FOLDER,
  LOREBOOK_HISTORY_FOLDER,
  RELATION_PHRASES,
  TITLE,
  lbCleanRelations,
  lbSplitList,
  lbStrings,
};

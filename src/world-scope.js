"use strict";

const { CFG, LOREBOOK_DEMO_FOLDER, LOREBOOK_FILES_FOLDER } = require("./config");
const { azurPathVisible } = require("./privacy-model");

// Files in an excluded folder (by default the theme demo) are not part of the
// world, so the Ties index and the audit leave them out.

// Notes in an excluded folder (by default the theme demo) are kept out of the world. When the note
// a view is about lives in one, that folder is the world for the view, so the demo stays usable.
function azurScope(settings, focusPath) {
  const ex = (settings && Array.isArray(settings.excludedFolders) ? settings.excludedFolders : [])
    .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
  const home = focusPath ? ex.find((p) => String(focusPath).startsWith(p)) : "";
  return (path) => (home ? String(path).startsWith(home) : !ex.some((p) => String(path).startsWith(p))) && azurPathVisible(path);
}
// Boards and folios are saved under the pictures folder (06 - FILES by default), in a folder of their own. A
// value saved by an earlier version ("Boards", "Folios" on their own) counts as not chosen.
function azurOutputFolder(settings, key, sub) {
  const set = settings && typeof settings[key] === "string" ? settings[key].trim() : "";
  if (set && set !== sub) return set;
  return ((settings && settings.imageFolder) || LOREBOOK_FILES_FOLDER) + "/" + sub;
}
const isWorldFile = (file) => isWorldPath(String(file?.path)) && azurPathVisible(String(file?.path));
function isWorldPath(path) {
  return !CFG.excludedFolders.some((folder) => path.startsWith(folder));
}

function azurIsEntryFm(fm) {
  return !!fm && CFG.entryTypes.has(String(fm.type ?? "").trim());
}

const azurIsItemCategory = (category) => /^item$/i.test(String(category ?? "").trim());

function azurIsFactionCategory(category) {
  return Array.isArray(category)
    ? category.some(azurIsFactionCategory)
    : /^faction$/i.test(String(category ?? "").trim());
}

function azurIsHistoricalEvent(record) {
  return !!record && /^(?:event|historical event)$/i.test(record.category);
}

function azurIsLoreLocation(record) {
  return !!record && /^location$/i.test(record.type);
}

function azurLorePathInScope(_plugin, sourceFile, path) {
  const demo = LOREBOOK_DEMO_FOLDER + "/";
  if (sourceFile?.path.startsWith(demo)) return path.startsWith(demo) && azurPathVisible(path);
  return !path.startsWith(demo) && isWorldPath(path) && azurPathVisible(path);
}

module.exports = {
  azurIsEntryFm,
  azurIsFactionCategory,
  azurIsHistoricalEvent,
  azurIsItemCategory,
  azurIsLoreLocation,
  azurLorePathInScope,
  azurOutputFolder,
  azurScope,
  isWorldPath,
};

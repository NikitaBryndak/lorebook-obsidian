"use strict";

// ---------- Session recordings stay private ----------
// A session recording, its transcript and the proposals made from them are the table's talk, not the world's notes.
// By default Lorebook therefore keeps them out of everything that sends notes anywhere:
//  - the player export, the Ties panel, the audit and every world view, through the excluded folders setting;
//  - the Hindsight memory bank, by adding the folder to Hindsight's own "Exclude folders" list while that plugin is installed.
// Nothing in this module reads or sends a recording. A later pipeline that does must call sessionsStayLocal() first.

const { LOREBOOK_SESSIONS_FOLDER } = require("./config");

const trim = (folder) => String(folder ?? "").split("\\").join("/").replace(/^\/+|\/+$/g, "");

/** The list with the folder added once, written without a trailing slash like the user's own entries. */
function withFolder(list, folder) {
  const out = Array.isArray(list) ? list.filter((f) => typeof f === "string") : [];
  const want = trim(folder);
  return out.some((f) => trim(f) === want) ? out : out.concat(want);
}

/** True when a path lies inside the folder. */
function inFolder(path, folder) {
  const f = trim(folder);
  return !!f && (String(path) === f || String(path).startsWith(f + "/"));
}

/** Whether the recordings folder is still excluded from the world (the user may remove it on purpose). */
function sessionsStayLocal(settings) {
  const ex = settings && Array.isArray(settings.excludedFolders) ? settings.excludedFolders : [];
  return ex.some((f) => trim(f) === trim(LOREBOOK_SESSIONS_FOLDER));
}

/** Seed once: an existing vault gets the folder added to its excluded folders, and a later removal is respected. */
function seedSessionsFolder(settings) {
  if (!settings || settings.sessionsFolderSeeded === true) return false;
  settings.sessionsFolderSeeded = true;
  settings.excludedFolders = withFolder(settings.excludedFolders, LOREBOOK_SESSIONS_FOLDER);
  return true;
}

/**
 * Hindsight (a separate plugin) keeps its own "Exclude folders" list. Add the recordings folder to it unless the
 * user turned this off. Returns "added", "already", "off" or "absent".
 */
async function keepOutOfHindsight(plugin) {
  if (plugin.settings.keepSessionsOutOfHindsight === false) return "off";
  const hind = plugin.app.plugins && plugin.app.plugins.plugins && plugin.app.plugins.plugins.hindsight;
  if (!hind || !hind.settings || !Array.isArray(hind.settings.excludeFolders)) return "absent";
  const next = withFolder(hind.settings.excludeFolders, LOREBOOK_SESSIONS_FOLDER);
  if (next.length === hind.settings.excludeFolders.length) return "already";
  hind.settings.excludeFolders = next;
  if (typeof hind.saveSettings === "function") await hind.saveSettings();
  return "added";
}

function azurSessionPrivacy(plugin) {
  plugin.app.workspace.onLayoutReady(async () => {
    try {
      const result = await keepOutOfHindsight(plugin);
      if (result === "added") {
        const { Notice } = require("obsidian");
        new Notice(`Lorebook: "${LOREBOOK_SESSIONS_FOLDER}" is now excluded from Hindsight, so session recordings are not sent.`, 8000);
      }
    } catch (e) {
      console.error("Lorebook: could not update Hindsight's excluded folders", e);
    }
  });
}

module.exports = { azurSessionPrivacy, helpers: { withFolder, inFolder, sessionsStayLocal, seedSessionsFolder, keepOutOfHindsight, trim } };

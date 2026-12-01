"use strict";

const { LOREBOOK_ATLAS_FOLDER, LOREBOOK_HISTORY_FOLDER } = require("./config");
const { azurConfiguredTemplates } = require("./entry-schema");
const { azurOutputFolder } = require("./world-scope");

// Vault setup: creates the default folders and Bases files.
// Existing folders and files are never overwritten or modified.

// Default layout of a Lorebook vault. Folder paths are relative to the vault root.
const AZUR_VAULT_LAYOUT = {
  folders: ["01 - Campaigns", "02 - MOC", LOREBOOK_ATLAS_FOLDER, "04 - Encyclopedia", LOREBOOK_HISTORY_FOLDER],
  basesFolder: "02 - MOC",
  bases: {
    "Encyclopedia.base": `properties:
  note.category:
    displayName: Category
views:
  - type: cards
    name: Ency
    filters:
      and:
        - file.folder.endsWith("04 - Encyclopedia")
    order:
      - file.name
    cardSize: 220
    imageAspectRatio: 1.25
    image: note.cover_image
  - type: table
    name: View
    filters:
      and:
        - file.folder.endsWith("04 - Encyclopedia")
`,
    "Atlas.base": `views:
  - type: cards
    name: Table
    filters:
      and:
        - file.folder.endsWith("03 - Atlas")
    order:
      - file.name
    cardSize: 220
    imageAspectRatio: 1.25
    image: note.cover_image
`,
    "Timeline.base": `views:
  - type: chronos-timeline-view
    name: Timeline
    filters:
      and:
        - file.inFolder("04 - Encyclopedia")
    order:
      - file.name
      - type
      - end
      - start
  - type: chronos-timeline-view
    name: View
`,
    "Here.base": `filters:
  and:
    - file.hasLink(this.file)
    - file.ext == "md"
properties:
  note.category:
    displayName: Category
views:
  - type: table
    name: What's here
    groupBy:
      property: type
      direction: ASC
    order:
      - file.name
      - category
      - type
`
  }
};

// Create one folder, creating any missing parent folders first.
// Records the outcome in the result object and the failures list.
async function azurEnsureFolder(vault, path, result, failures) {
  const parts = path.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    // Already exists: note it once for the top-level target only.
    if (vault.getAbstractFileByPath(current) !== null) {
      continue;
    }
    try {
      await vault.createFolder(current);
      result.foldersCreated.push(current);
    } catch (err) {
      // "Already exists" errors are harmless. Anything else is a real failure.
      if (vault.getAbstractFileByPath(current) === null) {
        failures.push(`folder ${current}: ${err && err.message ? err.message : err}`);
        console.error(`[Lorebook setup] Could not create folder ${current}`, err);
        // Stop here, because deeper levels cannot be created without this one.
        return;
      }
    }
  }
}

// Run the vault setup. Creates missing folders and base files only.
async function azurSetupVault(plugin) {
  const obsidian = require("obsidian");
  const vault = plugin.app.vault;
  const layout = AZUR_VAULT_LAYOUT;

  const result = { foldersCreated: [], basesCreated: [], skipped: [] };
  const failures = [];

  // Build the folder list: layout folders plus any user-configured folders.
  const folders = [...layout.folders];

  const entryFolders = plugin.settings && plugin.settings.entryFolders;
  if (entryFolders && typeof entryFolders === "object") {
    for (const value of Object.values(entryFolders)) {
      if (typeof value === "string" && value.trim() !== "") {
        folders.push(value);
      }
    }
  }
  for (const { folder } of azurConfiguredTemplates(plugin.settings)) if (folder) folders.push(folder);

  const imageFolder = plugin.settings && plugin.settings.imageFolder;
  if (typeof imageFolder === "string" && imageFolder.trim() !== "") {
    folders.push(imageFolder);
    folders.push(azurOutputFolder(plugin.settings, "picturesFolder", "Images"));
  }

  // Ensure the bases folder exists even if it is not in the layout list.
  folders.push(layout.basesFolder);

  // Create each unique folder once.
  const seen = new Set();
  for (const folder of folders) {
    const cleanPath = folder.replace(/^\/+|\/+$/g, "");
    if (cleanPath === "" || seen.has(cleanPath)) continue;
    seen.add(cleanPath);

    try {
      if (vault.getAbstractFileByPath(cleanPath) !== null) {
        result.skipped.push(cleanPath);
      } else {
        await azurEnsureFolder(vault, cleanPath, result, failures);
      }
    } catch (err) {
      failures.push(`folder ${cleanPath}: ${err && err.message ? err.message : err}`);
      console.error(`[Lorebook setup] Folder step failed for ${cleanPath}`, err);
    }
  }

  // Create each base file only if it is missing.
  for (const [name, content] of Object.entries(layout.bases)) {
    const path = `${layout.basesFolder}/${name}`;
    try {
      if (vault.getAbstractFileByPath(path) !== null) {
        result.skipped.push(path);
        continue;
      }
      // The bases follow the folders chosen in the settings.
      const ef = (plugin.settings && plugin.settings.entryFolders) || {};
      const trimSlashes = (s) => String(s || "").replace(/^\/+|\/+$/g, "");
      const enc = trimSlashes(ef.Encyclopedia);
      const atlas = trimSlashes(ef.Location);
      let body = content;
      if (enc) body = body.split("04 - Encyclopedia").join(enc);
      if (atlas) body = body.split("03 - Atlas").join(atlas);
      await vault.create(path, body);
      result.basesCreated.push(path);
    } catch (err) {
      failures.push(`base ${path}: ${err && err.message ? err.message : err}`);
      console.error(`[Lorebook setup] Could not create base ${path}`, err);
    }
  }

  // Build the summary notice.
  const created = result.foldersCreated.length + result.basesCreated.length;
  let message;
  if (created === 0 && result.skipped.length > 0 && failures.length === 0) {
    message = "Everything was already in place.";
  } else {
    message = `Set up: ${result.foldersCreated.length} folders and ${result.basesCreated.length} bases created, ${result.skipped.length} already there.`;
  }
  if (failures.length > 0) {
    message += ` ${failures.length} failed, see console.`;
  }
  new obsidian.Notice(message);

  return result;
}

// Register the command that runs the vault setup.
function azurSetupVaultCommand(plugin) {
  plugin.addCommand({
    id: "setup-vault",
    name: "Create folders and default bases",
    callback: () => azurSetupVault(plugin)
  });
}


"use strict";

module.exports = {
  azurEnsureFolder,
  azurSetupVault,
  azurSetupVaultCommand,
};

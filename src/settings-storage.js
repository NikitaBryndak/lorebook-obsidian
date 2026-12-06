"use strict";

const localKeys = {
  "workspace.json": [
    "menuRecent", "menuCollapsed", "foldedViewHeaders", "lastEntryType", "lastEntryCategory", "locationState",
    "worldGraphPos", "worldGraphLabels", "worldGraphThreads", "timelineState", "worldYear", "manuscriptLast", "exportFolder",
  ],
  "spotify.json": [
    "spotifyCards", "spotifyClientId", "spotifyAuth", "radio", "radioEngine",
    "radioOpen", "radioStation", "radioShuffle", "radioMini", "radioPos",
  ],
  "cache.json": ["songCache", "focusCache"],
  // The key of the session-processing endpoint is a secret: it stays on this device and never joins the vault-synced data.json.
  "session-llm.json": ["sessionLlmApiKey"],
  // The speech engine is on this computer only: its folder, Python and ffmpeg paths and chosen model never join the vault-synced data.json.
  "transcribe.json": ["transcribe"],
  // What the Continuity desk was told to leave alone ("One-sided on purpose", "Not a mistake") is kept apart in its own file,
  // so it can be read, backed up or edited by hand. Unlike the files above it is not tied to this computer.
  "continuity.json": ["continuityAcked"],
};

const fileForKey = new Map(Object.entries(localKeys).flatMap(([file, keys]) => keys.map((key) => [key, file])));
const localFiles = Object.keys(localKeys);
const settingsFiles = ["data.json", ...localFiles];

function settingsFile(key) {
  return fileForKey.get(key) || "data.json";
}

function splitSettings(settings) {
  const files = Object.fromEntries(settingsFiles.map((file) => [file, []]));
  for (const entry of Object.entries(settings)) files[settingsFile(entry[0])].push(entry);
  return Object.fromEntries(settingsFiles.map((file) => [file, Object.fromEntries(files[file])]));
}

function createSettingsStorage(plugin) {
  const { vault } = plugin.app;
  const { adapter } = vault;
  const folder = (plugin.manifest.dir || `${vault.configDir}/plugins/${plugin.manifest.id}`).replace(/\\/g, "/");
  const lastSaved = new Map();
  let writes = Promise.resolve();

  async function read(file) {
    const path = `${folder}/${file}`;
    let data;
    if (file === "data.json") {
      data = await plugin.loadData();
      if (data == null) return {};
    } else {
      if (!(await adapter.exists(path))) return {};
      try { data = JSON.parse(await adapter.read(path)); }
      catch (cause) { throw new Error(`Could not read Lorebook settings in ${file}.`, { cause }); }
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(`Lorebook settings in ${file} must be a JSON object.`);
    }
    const misplaced = Object.keys(data).filter((key) => settingsFile(key) !== file);
    if (file !== "data.json" && misplaced.length) {
      throw new Error(`Move these Lorebook settings out of ${file} before loading: ${misplaced.map((key) => `${key} to ${settingsFile(key)}`).join(", ")}.`);
    }
    lastSaved.set(file, JSON.stringify(data, null, 2));
    return data;
  }

  function writeFiles(files) {
    const snapshot = Object.entries(files).map(([file, data]) => [file, JSON.stringify(data, null, 2)]);
    const write = writes.then(async () => {
      for (const [file, json] of snapshot) {
        if (lastSaved.get(file) === json) continue;
        if (file === "data.json") await plugin.saveData(JSON.parse(json));
        else await adapter.write(`${folder}/${file}`, json + "\n");
        lastSaved.set(file, json);
      }
    });
    writes = write.catch(() => {});
    return write;
  }

  return {
    async readAll() {
      const [data, ...locals] = await Promise.all(settingsFiles.map(read));
      const { "data.json": shared, ...legacy } = splitSettings(data);
      const migrated = {};
      for (const [index, file] of localFiles.entries()) {
        if (!Object.keys(legacy[file]).length) continue;
        migrated[file] = { ...legacy[file], ...locals[index] };
      }
      if (Object.keys(migrated).length) {
        // Keep the original settings available until every local copy has been saved.
        await writeFiles({ ...migrated, "data.json": shared });
      }
      return Object.assign({}, shared, ...locals, ...Object.values(migrated));
    },
    writeAll(settings) {
      return writeFiles(splitSettings(settings));
    },
  };
}

module.exports = { createSettingsStorage, splitSettings };

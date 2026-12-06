/*
 * Smoke test for main.js. Run with: node test/smoke.js
 *
 * It replaces require("obsidian") with a small stub, loads the plugin, and checks
 * the parts that do not need a real Obsidian window: loading, settings handling,
 * and the Record block writer (through plugin.refresh) with default and custom settings.
 * It does not test anything that draws in the page.
 */
const Module = require("module");
const path = require("path");
const fs = require("fs");
const assert = require("assert");

class Plugin {
  constructor(app) {
    this.app = app;
    this.manifest = { id: "lorebook" };
    this._data = null;
    this.commands = [];
  }
  async loadData() { return this._data; }
  async saveData(d) { this._data = JSON.parse(JSON.stringify(d)); }
  addCommand(c) { this.commands.push(c); }
  addSettingTab() {}
  addRibbonIcon() {}
  registerEvent() {}
  registerDomEvent() {}
  registerMarkdownPostProcessor() {}
  register() {}
}
class Modal { constructor(app) { this.app = app; } open() {} close() {} }
class FuzzySuggestModal extends Modal { setPlaceholder() {} }
class Setting {
  constructor() {}
  setName() { return this; } setDesc() { return this; } setHeading() { return this; }
  addText() { return this; } addToggle() { return this; } addTextArea() { return this; }
  addDropdown() { return this; } addButton() { return this; } addColorPicker() { return this; }
}
class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
class Notice { constructor(msg) { Notice.log.push(String(msg)); } }
Notice.log = [];
class TFile { constructor(p) { this.path = p; this.extension = "md"; this.basename = p.replace(/^.*\//, "").replace(/\.md$/, ""); } }
class MarkdownView {}
const requestUrl = async () => ({ status: 404, text: "" });
const setIcon = () => {};

// A very small YAML reader: "key: value", quoted values, "key: []" and "- item" lists. Enough for the test notes.
function parseYaml(text) {
  const out = {};
  let key = null;
  for (const line of String(text).split(/\r?\n/)) {
    let m;
    if ((m = /^\s+-\s+(.*)$/.exec(line)) && key) {
      if (!Array.isArray(out[key])) out[key] = [];
      try { out[key].push(m[1].startsWith('"') ? JSON.parse(m[1]) : m[1]); }
      catch { out[key].push(m[1].replace(/^"(.*)"$/, "$1")); }
    } else if ((m = /^([A-Za-z_][\w]*):\s*(.*)$/.exec(line))) {
      key = m[1];
      const v = m[2].trim();
      if (v === "") out[key] = null;
      else if (v === "[]") out[key] = [];
      else if (v === "true") out[key] = true;
      else if (v === "false") out[key] = false;
      else out[key] = v.replace(/^"(.*)"$/, "$1");
    }
  }
  return out;
}

const Platform = { isDesktopApp: true, isMobile: false };
const stub = { Plugin, Modal, FuzzySuggestModal, Setting, PluginSettingTab, Notice, TFile, MarkdownView, requestUrl, setIcon, parseYaml, Platform };
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "obsidian") return stub;
  return realLoad.apply(this, arguments);
};

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed++;
    console.log("ok   " + name);
  } catch (e) {
    console.error("FAIL " + name + "\n     " + (e && e.message));
    process.exitCode = 1;
  }
};

function makeApp(files) {
  // files: { path: text }. Notes are rewritten in place by vault.process.
  const tfiles = {};
  for (const p of Object.keys(files)) tfiles[p] = new TFile(p);
  const settingsFiles = new Map();
  return {
    tfiles,
    files,
    settingsFiles,
    vault: {
      configDir: ".obsidian",
      adapter: {
        exists: async (p) => settingsFiles.has(p),
        read: async (p) => settingsFiles.get(p),
        write: async (p, content) => { settingsFiles.set(p, content); },
      },
      read: async (f) => files[f.path],
      process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
      getMarkdownFiles: () => Object.values(tfiles),
    },
    metadataCache: { getFileCache: () => null },
    workspace: {},
  };
}

(async () => {
  const Lorebook = require(path.join(__dirname, "..", "main.js"));

  check("main.js exports a class", () => {
    assert.strictEqual(typeof Lorebook, "function");
    assert.ok(/^\s*class\s/.test(Function.prototype.toString.call(Lorebook)), "export is not a class");
    assert.ok(Lorebook.prototype instanceof Plugin, "does not extend Plugin");
  });

  check("class has the expected methods", () => {
    for (const m of ["onload", "onunload", "loadSettings", "saveSettings", "applyConfig", "refresh"]) {
      assert.strictEqual(typeof Lorebook.prototype[m], "function", "missing " + m);
    }
  });

  check("the shared Lorebook date broadcasts both precisions and supports year zero and clearing", () => {
    const events = [], seen = [];
    const plugin = new Lorebook({ workspace: {
      trigger: (...args) => events.push(args),
      iterateAllLeaves: (visit) => visit({ view: { onLorebookYearChange: () => seen.push(plugin.worldYear) } }),
    } });
    plugin.settings = {};
    plugin.saveSettings = async () => {};
    plugin.setWorldYear("0680");
    plugin.setWorldYear("not a year");
    plugin.setWorldYear(680);
    plugin.setWorldYear("0680-06-12");
    plugin.setWorldYear("0680-13-12");
    assert.strictEqual(plugin.settings.worldYear, "0680-06-12");
    plugin.setWorldYear(0);
    plugin.setWorldYear("");
    assert.deepStrictEqual(seen, [680, "0680-06-12", 0, null]);
    assert.deepStrictEqual(events, seen.map((year) => ["lorebook:year-change", year]));
    const { azurEntryAsOf } = require("../src/view-controls");
    assert.ok(azurEntryAsOf({ start: "0680-12-31" }, 680));
    assert.ok(!azurEntryAsOf({ start: "0681-01-01" }, 680));
    assert.ok(!azurEntryAsOf({ start: "0680-06-13" }, "0680-06-12"));
    assert.ok(azurEntryAsOf({ start: "0680" }, "0680-06-12"));
    assert.ok(azurEntryAsOf({}, 0));
  });

  check("Record refresh follows a dated link when its first period is added or its last is removed", () => {
    const app = makeApp({ "Ada.md": "", "Ben.md": "" });
    const plugin = new Lorebook(app);
    const fm = { type: "Encyclopedia", category: "Character", relationship_periods: [] };
    app.metadataCache.getFirstLinkpathDest = (target) => app.tfiles[target + ".md"];
    app.metadataCache.getFileCache = () => ({ frontmatter: fm });
    plugin.recordRelationshipTargets = new Map();
    const scheduled = [];
    plugin.schedule = (file) => scheduled.push(file.path);
    const ada = app.tfiles["Ada.md"];
    plugin.trackRecordTargets(ada);
    fm.relationship_periods = ["friends 0230..0250 [[Ben]]"];
    plugin.trackRecordTargets(ada);
    fm.relationship_periods = ["friends 0230..0255 [[Ben]]", "friends 0260.. [[Ben]]"];
    plugin.trackRecordTargets(ada);
    fm.relationship_periods = [];
    plugin.trackRecordTargets(ada);
    assert.deepStrictEqual(scheduled, ["Ben.md", "Ben.md"]);
  });

  const note = [
    "---",
    "type: Location",
    "category: City",
    "population: 1200",
    "allies:",
    '  - "[[Other]]"',
    "patrons:",
    '  - "[[Duke]]"',
    "---",
    "# Town",
    "",
  ].join("\n");

  // defaults
  const app1 = makeApp({ "Town.md": note });
  const p1 = new Lorebook(app1);
  await p1.loadSettings();

  check("default settings are loaded", () => {
    assert.deepStrictEqual(p1.settings.entryTypes, ["Encyclopedia", "Location", "History"]);
    assert.deepStrictEqual(p1.settings.excludedFolders, ["00 - Theme demo", "01 - Campaigns/Session recordings"]);
    assert.strictEqual(p1.settings.months.length, 12);
    assert.strictEqual(p1.settings.monthsEnabled, true);
    assert.deepStrictEqual(p1.settings.dateKeys, ["start", "end"]);
    assert.deepStrictEqual(p1.settings.extraRelations, {});
    assert.deepStrictEqual(p1.settings.entryFolders, { Encyclopedia: "04 - Encyclopedia", Location: "03 - Atlas", History: "05 - Chronicle" });
    assert.strictEqual(p1.settings.imageFolder, "06 - FILES");
  });

  await p1.refresh(app1.tfiles["Town.md"], false);
  check("Record block is written with default settings", () => {
    const text = app1.files["Town.md"];
    assert.ok(text.includes("> [!azur-auto]- Record (auto-generated)"), "no record callout");
    assert.ok(text.includes("> - Town is a city location with a population of 1200."), "location sentence differs");
    assert.ok(text.includes("> - Town is allied with [[Other]]."), "relation sentence missing");
    assert.ok(!/^> - .*Duke/m.test(text), "extra relation must be absent by default");
  });

  const again = await p1.refresh(app1.tfiles["Town.md"], false);
  check("second refresh reports no change", () => assert.strictEqual(again, false));

  const factionPath = "Lantern Guild.md";
  const factionApp = makeApp({ [factionPath]: "---\ntype: Encyclopedia\ncategory: Faction\nthreat_level: High\n---\n" });
  const factionPlugin = new Lorebook(factionApp);
  await factionPlugin.loadSettings();
  await factionPlugin.refresh(factionApp.tfiles[factionPath], false);
  check("Record includes the threat level when set", () => {
    assert.match(factionApp.files[factionPath], /> - Lantern Guild has a threat level of High\./);
  });
  factionApp.files[factionPath] = factionApp.files[factionPath].replace("threat_level: High\n", "threat_level:\n");
  await factionPlugin.refresh(factionApp.tfiles[factionPath], false);
  check("Record drops the threat level when cleared", () => {
    assert.doesNotMatch(factionApp.files[factionPath], /has a threat level/);
  });

  const aliasNote = ["---", "type: Encyclopedia", "category: Character", "aliases:",
    '  - "Lantern Keeper"', '  - "  lantern keeper  "', '  - "Ione Tessermere"', '  - "Sparrow, the Elder"',
    "---", "# Ione Tessermere", "", "> [!summary]", "> Ione keeps the night watch.", ""].join("\n");
  const aliasPath = "Ione Tessermere.md";
  const aliasApp = makeApp({ [aliasPath]: aliasNote });
  const aliasPlugin = new Lorebook(aliasApp);
  await aliasPlugin.loadSettings();
  await aliasPlugin.refresh(aliasApp.tfiles[aliasPath], false);
  check("Record: native aliases map to the title once and leave the summary intact", () => {
    const text = aliasApp.files[aliasPath];
    assert.ok(text.startsWith(aliasNote));
    assert.equal(text.split("> [!azur-auto]- Record (auto-generated)\n")[1].split("\n")[0],
      "> - Ione Tessermere is also known as “Lantern Keeper” and “Sparrow, the Elder”.");
  });
  const aliasStable = await aliasPlugin.refresh(aliasApp.tfiles[aliasPath], false);
  check("Record: an alias refresh is stable", () => assert.equal(aliasStable, false));

  aliasApp.files[aliasPath] = aliasApp.files[aliasPath].replace(/aliases:\n(?:  - .*\n)+/, "aliases: Night Watcher\n");
  await aliasPlugin.refresh(aliasApp.tfiles[aliasPath], false);
  check("Record: replacing aliases removes old names and supports a single value", () => {
    const text = aliasApp.files[aliasPath];
    assert.match(text, /> - Ione Tessermere is also known as “Night Watcher”\./);
    assert.doesNotMatch(text, /Lantern Keeper|Sparrow, the Elder/);
  });

  aliasApp.files[aliasPath] = aliasApp.files[aliasPath].replace("aliases: Night Watcher\n", "aliases: []\n");
  await aliasPlugin.refresh(aliasApp.tfiles[aliasPath], false);
  check("Record: clearing aliases removes the sentence", () => {
    assert.doesNotMatch(aliasApp.files[aliasPath], /also known as/);
  });

  // family ties: the Record sentence carries the details kept in tie_details, or written after a link in an older note
  const tieNote = ["---", "type: Encyclopedia", "category: Character", "parents:", '  - "[[Corvin]]"', '  - "[[Liora]]"',
    "spouses:", '  - "[[Dov Fenn]]"', '  - "[[Old Flame]] m. 0100"', "tie_details:", '  - "[[Corvin]]: adopted"', '  - "[[Dov Fenn]]: m. 0875, d. 0890"', "---", "# Tamsin", ""].join("\n");
  const appTie = makeApp({ "Tamsin.md": tieNote });
  const pTie = new Lorebook(appTie);
  await pTie.loadSettings();
  await pTie.refresh(appTie.tfiles["Tamsin.md"], false);
  check("Record: family sentences carry the tie details", () => {
    const text = appTie.files["Tamsin.md"];
    assert.ok(text.includes("> - Tamsin has as parents [[Corvin]] (adopted)."), text);
    assert.ok(text.includes("> - Tamsin has as parents [[Liora]]."), text);
    assert.ok(text.includes("> - Tamsin married [[Dov Fenn]] in 0875 in the world's calendar."), text);
    assert.ok(text.includes("> - Tamsin and [[Dov Fenn]] divorced in 0890 in the world's calendar."), text);
    assert.ok(text.includes("> - Tamsin married [[Old Flame]] in 0100 in the world's calendar."), text);
    assert.doesNotMatch(text, /^> - .*\b(?:death|died|is married to|d\. 0890)\b/m);
  });

  const qualifiedNote = ["---", "type: Encyclopedia", "category: Character",
    "start: 0658-08-24", "end: 0690-01-01", 'family: "[[Mira]]"', "friends:", '  - "[[Rin]]"', '  - "[[Mira]]"',
    "role:", '  - "Ghost @ [[Groups/Chancellery|the Chancellery]]"', '  - "Observer @ [[Church of Vale]]"', "  - Cartographer",
    "---", "# Ari", "", "The lotus expelled the medicine and part of the poison. A ritual followed.", "",
    "> [!azur-auto]- Record (auto-generated)", '> - For Ari, the note lists 0658-08-24 as the "start" date, with no event type specified by that field.',
    '> - For Ari, the note lists 0690-01-01 as the "end" date, with no event type specified by that field.'].join("\n");
  const qualifiedApp = makeApp({ "Ari.md": qualifiedNote });
  const qualifiedPlugin = new Lorebook(qualifiedApp);
  await qualifiedPlugin.loadSettings();
  await qualifiedPlugin.refresh(qualifiedApp.tfiles["Ari.md"], false);
  check("Record: character dates and multiple ties keep their source meanings", () => {
    const text = qualifiedApp.files["Ari.md"];
    assert.match(text, /^> - Ari was born on 0658-08-24 in the world's calendar\.$/m);
    assert.match(text, /^> - Ari died on 0690-01-01 in the world's calendar\.$/m);
    assert.doesNotMatch(text, /^> - .*"(?:start|end)" date/m);
    assert.match(text, /^start: 0658-08-24$/m);
    assert.match(text, /^end: 0690-01-01$/m);
    assert.ok(text.includes("> - Ari is family of [[Mira]]."));
    assert.ok(text.includes("> - Ari is friends with [[Mira]]."));
    assert.ok(text.includes("> - Ari is friends with [[Rin]]."));
    assert.ok(text.includes("> - Ari has the role of Ghost in [[Chancellery|the Chancellery]]."));
    assert.ok(text.includes("> - Ari has the role of Observer in [[Church of Vale]]."));
    assert.ok(text.includes("> - Ari has the role of Cartographer."));
    assert.ok(text.includes("The lotus expelled the medicine and part of the poison. A ritual followed."));
  });

  // custom settings
  const app2 = makeApp({ "Town.md": note });
  const p2 = new Lorebook(app2);
  p2._data = {
    worldName: "Testland",
    extraRelations: { patrons: "is supported by" },
    entryTypes: ["Location"],
    months: ["a", "b"], // malformed on purpose: must fall back to the default list
    excludedFolders: ["Drafts/"],
  };
  await p2.loadSettings();
  check("malformed months fall back to the default 12", () => assert.strictEqual(p2.settings.months.length, 12));
  check("excluded folders are kept, and an existing vault gets the session recordings folder once", () => assert.deepStrictEqual(p2.settings.excludedFolders, ["Drafts/", "01 - Campaigns/Session recordings"]));
  await p2.refresh(app2.tfiles["Town.md"], false);
  check("world name and extra relations reach the Record block", () => {
    const text = app2.files["Town.md"];
    assert.ok(text.includes("location in Testland"), "world name missing");
    assert.ok(text.includes("> - Town is supported by [[Duke]]."), "extra relation missing");
  });

  // entry types gate the writer
  const app3 = makeApp({ "Town.md": note });
  const p3 = new Lorebook(app3);
  p3._data = { entryTypes: ["Encyclopedia"] };
  await p3.loadSettings();
  await p3.refresh(app3.tfiles["Town.md"], false);
  check("notes outside entryTypes are left alone", () => assert.strictEqual(app3.files["Town.md"], note));

  // saving
  await p2.saveSettings();
  check("saveSettings stores the new keys", () => {
    for (const k of ["entryTypes", "excludedFolders", "months", "monthsEnabled", "dateKeys", "extraRelations", "worldName"]) {
      assert.ok(k in p2._data, "missing " + k);
    }
  });

  const storageApp = makeApp({});
  const storagePlugin = new Lorebook(storageApp);
  const storagePath = ".other-config/plugins/lorebook-dev";
  storagePlugin.manifest.dir = storagePath;
  const oldMenu = ["world-graph"];
  storagePlugin._data = { radioStation: "old", radioShuffle: false, menuRecent: oldMenu, worldName: "Testland", treeKinds: [{ id: "court" }] };
  const spotifyPath = `${storagePath}/spotify.json`;
  storageApp.settingsFiles.set(spotifyPath, JSON.stringify({ spotifyStation: "misplaced" }));
  await assert.rejects(storagePlugin.loadSettings(), /Move these Lorebook settings out of spotify\.json/);
  assert.strictEqual(storagePlugin._data.radioStation, "old");
  storageApp.settingsFiles.set(spotifyPath, JSON.stringify({ spotifyClientId: "test-client", radioStation: "newer" }));
  const adapter = storageApp.vault.adapter;
  const writeSettingsFile = adapter.write;
  adapter.write = async (path, json) => {
    if (path === spotifyPath) throw new Error("Write failed");
    await writeSettingsFile(path, json);
  };
  await assert.rejects(storagePlugin.loadSettings(), /Write failed/);
  assert.deepStrictEqual(storagePlugin._data.menuRecent, oldMenu);
  assert.strictEqual(storagePlugin._data.radioShuffle, false);
  adapter.write = writeSettingsFile;
  await storagePlugin.loadSettings();
  check("legacy settings migrate on startup and keep values already in the local files", () => {
    assert.strictEqual(storagePlugin.settings.radioStation, "newer");
    assert.strictEqual(storagePlugin.settings.radioShuffle, false);
    assert.strictEqual(storagePlugin.settings.spotifyClientId, "test-client");
    assert.strictEqual(storagePlugin.settings.worldName, "Testland");
    assert.deepStrictEqual(storagePlugin.settings.menuRecent, oldMenu);
    assert.deepStrictEqual(storagePlugin._data, { worldName: "Testland", treeKinds: [{ id: "court" }] });
    assert.deepStrictEqual(JSON.parse(storageApp.settingsFiles.get(`${storagePath}/workspace.json`)), { menuRecent: oldMenu });
    assert.deepStrictEqual(JSON.parse(storageApp.settingsFiles.get(spotifyPath)), {
      spotifyClientId: "test-client", radioStation: "newer", radioShuffle: false,
    });
  });
  storagePlugin.settings.worldGraphPos = { Town: { x: 1, y: 2 } };
  storagePlugin.settings.songCache = { track: { title: "Example" } };
  storagePlugin.settings.radioStation = "first";
  const firstSave = storagePlugin.saveSettings();
  storagePlugin.settings.radioStation = "latest";
  await Promise.all([firstSave, storagePlugin.saveSettings()]);
  const reloaded = new Lorebook(storageApp);
  reloaded.manifest.dir = storagePath;
  reloaded._data = storagePlugin._data;
  await reloaded.loadSettings();
  check("split data survives reload and overlapping saves", () => {
    const read = (file) => JSON.parse(storageApp.settingsFiles.get(`${storagePath}/${file}`));
    assert.strictEqual(read("spotify.json").radioStation, "latest");
    assert.deepStrictEqual(read("workspace.json").worldGraphPos, reloaded.settings.worldGraphPos);
    assert.deepStrictEqual(read("cache.json").songCache, reloaded.settings.songCache);
    for (const key of ["radioStation", "worldGraphPos", "songCache"]) assert.ok(!Object.hasOwn(reloaded._data, key));
    assert.deepStrictEqual(reloaded.settings.treeKinds, [{ id: "court" }]);
  });

  // cover picture sync
  const coverNote = (cover, body) => [
    "---", "type: Location", "category: City", "population: 1200", "cover_image: " + cover, "---", ...body,
  ].join("\n");
  const app4 = makeApp({
    "Add.md": coverNote("Town.png", ["# Add", "", "Text.", ""]),
    "Swap.md": coverNote("New.png", ["# Swap", "![[Old.png|200]]", "", "Text.", ""]),
    "Empty.md": coverNote('""', ["# Empty", "", "Text.", ""]),
  });
  const p4 = new Lorebook(app4);
  await p4.loadSettings();
  for (const f of Object.values(app4.tfiles)) await p4.refresh(f, false);
  check("syncCover adds a missing picture line and swaps the file keeping its width", () => {
    assert.ok(app4.files["Add.md"].includes("# Add\n![[Town.png|300]]\n"), "picture line not added under the title");
    assert.ok(app4.files["Swap.md"].includes("# Swap\n![[New.png|200]]\n"), "file not swapped with width kept");
    assert.ok(!app4.files["Swap.md"].includes("Old.png"), "old picture still present");
  });
  check("an empty cover_image leaves the text unchanged", () => {
    assert.ok(!app4.files["Empty.md"].includes("![["), "a picture line was added");
    assert.ok(app4.files["Empty.md"].includes("# Empty\n\nText."), "text around the title changed");
  });

  // view helpers (relations wheel, mentions, timeline, faction chart)
  const V = Lorebook.viewHelpers;
  check("relationKind maps relation keys to a colour kind", () => {
    assert.strictEqual(typeof V.relationKind, "function");
    assert.strictEqual(V.relationKind("rivals"), "enemies");
    assert.strictEqual(V.relationKind("deep_hatred"), "deep_hatred");
    assert.strictEqual(V.relationKind("nonsense"), null);
  });
  check("findMention finds the name being typed", () => {
    assert.strictEqual(typeof V.findMention, "function");
    const m = V.findMention("She met Saltreach", ["saltreach"]);
    assert.ok(m && m.text === "Saltreach" && m.start === 8, "mention not found");
    assert.strictEqual(V.findMention("She met nobody", ["saltreach"]), null);
  });
  check("parseWorldDate reads both date precisions and rejects bad dates", () => {
    assert.strictEqual(typeof V.parseWorldDate, "function");
    const d = V.parseWorldDate("1204-05-15");
    assert.ok(d && d.year === 1204 && d.month === 5 && d.day === 15, "date not parsed");
    assert.equal(V.parseWorldDate("0000").year, 0);
    assert.equal(V.parseWorldDate(1204).month, undefined);
    assert.strictEqual(V.parseWorldDate("1204-13-01"), null);
  });
  check("the timeline sorts mixed dates and keeps year-only end dates inclusive", () => {
    const { buildTimeline, formatWorldDate, timelineOverlapsYears } = Lorebook.timelineHelpers;
    const row = (name, start, end) => ({ path: name + ".md", name, fm: { start, end } });
    const { items, problems } = buildTimeline([
      row("August", "0853-08-01", "0853"), row("Year", 853), row("February", "0853-02-01"),
      row("Reversed", "0854", "0853-12-01"),
    ], () => null);
    assert.deepEqual(items.map(({ name }) => name), ["Year", "February", "August", "Reversed"]);
    assert.deepEqual(problems.map(({ path }) => path), ["Reversed.md"]);
    assert.equal(formatWorldDate(items[2].end), "853");
    assert.equal(timelineOverlapsYears(items[2], 854, 854), false);
    assert.equal(timelineOverlapsYears(items[2], 853, "0853-07-31"), false);
    assert.equal(timelineOverlapsYears(items[2], "0853-08-01", "0853-08-01"), true);
    assert.ok(items[2].end.t > items[2].start.t);
  });
  check("World Graph filters exact dates and saves mixed-precision ranges", () => {
    const { buildWorldGraph, filterGraph, presence } = Lorebook.worldGraphHelpers;
    const { normalizeGraphView } = require("../src/world-graph-saved");
    const entry = (name, fm) => ({ path: name, name, category: "Character", fm });
    const graph = buildWorldGraph([
      entry("Ada", { start: "0853", end: "0853-09-01", relationship_periods: ["friends 0853-07-01..0853-07-31 [[Ben]]"] }),
      entry("Ben", { start: "0853-06-01" }),
    ], (name) => name);
    assert.deepStrictEqual(normalizeGraphView({ range: { from: "0853-07-01", to: 853 } }).range, { from: "0853-07-01", to: 853 });
    assert.strictEqual(normalizeGraphView({ range: { from: "0853-07-02", to: "0853-07-01" } }).range, null);
    assert.strictEqual(presence(graph.nodes.get("Ben"), "0853-05-31"), "before");
    assert.strictEqual(presence(graph.nodes.get("Ada"), "0853-09-02"), "gone");
    assert.strictEqual(filterGraph(graph, { year: "0853-06-30" }).edges.length, 0);
    assert.strictEqual(filterGraph(graph, { year: "0853-07-01" }).edges.length, 1);
    assert.strictEqual(filterGraph(graph, { year: "0853-08-01" }).edges.length, 0);
  });
  check("parseRankTable reads a Ranks table", () => {
    assert.strictEqual(typeof V.parseRankTable, "function");
    const ranks = V.parseRankTable(["### Ranks", "", "| Rank | Number of Members |", "| --- | --- |", "| Captain | 3 |", "| Sailor | 40 |", ""].join("\n"));
    assert.deepStrictEqual(ranks.map((r) => [r.rank, r.count]), [["Captain", 3], ["Sailor", 40]]);
  });
  {
    const originalItemView = stub.ItemView;
    let failure;
    try {
      const app = makeApp({ "Houses/Kraiz.md": "", "Factions/Chancellery.md": "" });
      const house = app.tfiles["Houses/Kraiz.md"];
      const faction = app.tfiles["Factions/Chancellery.md"];
      const frontmatter = new Map([
        [house, { type: "Encyclopedia", category: "House", faction_type: "Guild" }],
        [faction, { type: "Encyclopedia", category: [" Faction "] }],
      ]);
      app.metadataCache.getFileCache = (file) => ({ frontmatter: frontmatter.get(file) });
      app.vault.getAbstractFileByPath = (filePath) => app.tfiles[filePath];
      app.vault.cachedRead = async (file) => app.files[file.path];
      app.workspace.on = () => {};
      app.workspace.getActiveViewOfType = () => ({ file: house });
      const element = () => ({ createDiv: element, createEl: element, addEventListener() {}, empty() {}, addClass() {} });
      stub.ItemView = class {
        constructor() { this.contentEl = element(); }
        async setState() {}
      };
      const plugin = new Lorebook(app);
      let view;
      plugin.registerView = (_type, create) => { view = create(); };
      require("../src/faction-chart").azurFactions(plugin);
      let choices, selected;
      view.buildToolbar = (_root, entries, file) => { choices = entries.map((entry) => entry.path); selected = file; };

      await view.setState({ path: house.path });
      assert.deepStrictEqual(choices, [faction.path]);
      assert.equal(selected, null);
      assert.equal(view.getState().path, null);
      view.follow();
      view.setFile(house);
      assert.equal(view.getState().path, null);

      await view.setState({ path: faction.path });
      await view.render();
      assert.equal(selected, faction);
      frontmatter.get(faction).category = "House";
      await view.render();
      assert.deepStrictEqual(choices, []);
      assert.equal(selected, null);
    } catch (error) { failure = error; }
    finally { stub.ItemView = originalItemView; }
    check("Faction chart filters houses from the chooser and saved or active selections", () => { if (failure) throw failure; });
  }

  // guided editor helpers
  const { applySongs, applySummary, readSongs, readSummary } = Lorebook.editorHelpers;
  check("family tree helpers are exposed", () => {
    assert.strictEqual(typeof Lorebook.familyHelpers, "object");
    assert.strictEqual(typeof Lorebook.familyHelpers.computeTree, "function");
  });
  check("location tree helpers are exposed", () => {
    assert.strictEqual(typeof Lorebook.locationHelpers, "object");
    assert.strictEqual(typeof Lorebook.locationHelpers.buildLocationTree, "function");
  });

  // world statistics
  const worldStatsFixture = () => {
    const entries = [
      { path: "E/A.md", name: "A", type: "Encyclopedia", category: "Character",
        fm: { complete: true, cover_image: "x.png", start: "0100-01-01", updated: "2024-01-02", friends: ["[[B]]"], parents: ["[[Ghost]]"] },
        body: "> [!summary]\n> A is a hero.\n\nOne two three.\n> [!azur-auto]- Record\n> - hidden words here\n" },
      { path: "E/B.md", name: "B", type: "Encyclopedia", category: "Character",
        fm: { complete: "true", friends: ["[[E/A|alias]]"] }, body: "No summary here at all" },
      { path: "L/C.md", name: "C", type: "Location", category: "City",
        fm: { start: "0050-03-04", updated: "2024-03-01", members: "[[A]]" }, body: "" },
      { path: "E/D.md", name: "D", type: "Encyclopedia", category: "Character",
        fm: { complete: false, start: "0200-01-01", friends: ["[[Sub/Plain Note]]", "[[Nowhere]]"] }, body: "" },
    ];
    const known = new Set(["e/a", "a", "e/b", "b", "l/c", "c", "e/d", "d", "notes/plain note", "plain note"]);
    return { entries, known, keys: ["friends", "parents", "members", "enemies"] };
  };
  check("world statistics: helpers are exposed", () => {
    assert.strictEqual(typeof Lorebook.statsHelpers, "object");
    assert.strictEqual(typeof Lorebook.statsHelpers.computeWorldStats, "function");
  });
  check("world statistics: totals by type and category, and ties", () => {
    const f = worldStatsFixture(), s = Lorebook.statsHelpers.computeWorldStats(f.entries, f.keys, f.known);
    assert.strictEqual(s.total, 4);
    assert.deepStrictEqual(s.byType, [{ key: "Encyclopedia", count: 3 }, { key: "Location", count: 1 }]);
    assert.deepStrictEqual(s.byCategory, [{ key: "Character", count: 3 }, { key: "City", count: 1 }]);
    // A and B name each other (one tie), C names A (a second tie); links to missing or non-entry notes are no tie
    assert.strictEqual(s.ties, 2);
  });
  check("world statistics: completion overall and per category", () => {
    const f = worldStatsFixture(), s = Lorebook.statsHelpers.computeWorldStats(f.entries, f.keys, f.known);
    assert.deepStrictEqual([s.complete.done, s.complete.total, s.complete.pct], [2, 4, 50]);
    assert.deepStrictEqual(s.complete.byCategory, [{ key: "Character", total: 3, done: 2, pct: 67 }, { key: "City", total: 1, done: 0, pct: 0 }]);
    assert.deepStrictEqual(s.unfinished.map((x) => x.name), ["C", "D"]);
  });
  check("world statistics: orphans, summaries and covers", () => {
    const f = worldStatsFixture(), s = Lorebook.statsHelpers.computeWorldStats(f.entries, f.keys, f.known);
    assert.deepStrictEqual(s.gaps.orphans.map((x) => x.name), ["D"]);
    assert.deepStrictEqual(s.gaps.noSummary.map((x) => x.name), ["B", "C", "D"]);
    assert.deepStrictEqual(s.gaps.noCover.map((x) => x.name), ["B", "C", "D"]);
  });
  check("world statistics: links to notes that do not exist", () => {
    const f = worldStatsFixture(), H = Lorebook.statsHelpers;
    // Ghost (from A) and Nowhere (from D) are missing; Sub/Plain Note exists though it is not an entry
    assert.deepStrictEqual(H.computeWorldStats(f.entries, f.keys, f.known).gaps.dangling, { links: 2, entries: 2 });
    // without a list of known notes only entries exist
    assert.deepStrictEqual(H.computeWorldStats(f.entries, f.keys).gaps.dangling, { links: 3, entries: 2 });
    // a property that is not a relation key is not read
    assert.deepStrictEqual(H.computeWorldStats(f.entries, ["members"], f.known).gaps.dangling, { links: 0, entries: 0 });
  });
  check("world statistics: in-world span and the entries touched last", () => {
    const f = worldStatsFixture(), s = Lorebook.statsHelpers.computeWorldStats(f.entries, f.keys, f.known);
    assert.deepStrictEqual([s.span.min, s.span.max, s.span.count], [50, 200, 3]);
    assert.deepStrictEqual([s.span.first.name, s.span.last.name], ["C", "D"]);
    assert.deepStrictEqual(s.recent.map((x) => [x.name, x.updated]), [["C", "2024-03-01"], ["A", "2024-01-02"]]);
    assert.strictEqual(Lorebook.statsHelpers.computeWorldStats([{ path: "x.md", name: "x", type: "T", fm: {}, body: "" }], []).span, null);
  });
  check("world statistics: busiest entries count ties in and out", () => {
    const f = worldStatsFixture(), s = Lorebook.statsHelpers.computeWorldStats(f.entries, f.keys, f.known);
    assert.deepStrictEqual(s.busiest.map((x) => [x.name, x.ties]), [["A", 2], ["B", 1], ["C", 1]]);
    assert.deepStrictEqual([s.busiest[0].out, s.busiest[0].in], [1, 2]);
    const many = [];
    for (let i = 0; i < 12; i++) many.push({ path: "n" + i + ".md", name: "n" + i, type: "T", fm: i ? { friends: ["[[n0]]"] } : {}, body: "" });
    const m = Lorebook.statsHelpers.computeWorldStats(many, ["friends"]);
    assert.strictEqual(m.busiest.length, 8);
    assert.deepStrictEqual([m.busiest[0].name, m.busiest[0].ties], ["n0", 11]);
  });
  check("world statistics: word counting", () => {
    const f = worldStatsFixture(), H = Lorebook.statsHelpers;
    // the Record callout is left out; the syntax of other callouts is counted as the words it holds
    assert.strictEqual(H.computeWorldStats(f.entries, f.keys, f.known).words, 13);
    assert.strictEqual(H.countWords("# Title\n\n---\n\nHello ![[pic.png]] world %%secret note%% <!-- c --> end"), 4);
    assert.strictEqual(H.countWords("one\r\n> [!azur-auto]- Record\r\n> - skipped words\r\n\r\ntwo"), 2);
    assert.strictEqual(H.countWords(""), 0);
    assert.strictEqual(H.stripFrontmatter("---\ntype: X\n---\nBody text"), "Body text");
  });
  check("world statistics: an empty world", () => {
    const s = Lorebook.statsHelpers.computeWorldStats([], ["friends"], new Set());
    assert.deepStrictEqual([s.total, s.words, s.ties, s.complete.pct, s.span, s.busiest.length], [0, 0, 0, 0, null, 0]);
  });

  // world statistics: how finished is the world
  const finishFixture = () => {
    const S = "> [!summary]\n> A summary.\n";
    const e = (path, type, category, fm, body) => ({ path, name: path.split("/").pop().replace(/\.md$/, ""), type, category, fm, body: body === undefined ? S : body });
    return {
      schema: Lorebook.dictionaryHelpers.entrySchema({}),
      relKeys: ["friends", "members", "parents"],
      entries: [
        e("E/Shah.md", "Encyclopedia", "Character", { cover_image: "shah.png", start: "0100-01-01", members: ["[[Guild]]"], friends: ["[[Mira]]"], associated_locations: ["[[Keep]]"], items: ["[[Blade]]"] }),
        e("E/Mira.md", "Encyclopedia", "Character", { start: "0101-01-01", friends: ["[[Shah]]"] }, "No summary callout"),
        e("E/Guild.md", "Encyclopedia", "Faction", { cover_image: "guild.png", members: ["[[Shah]]"] }),
        e("L/Keep.md", "Location", "Region", { }),
        e("L/Realm.md", "Location", "Kingdom", { cover_image: "realm.png" }),
        e("E/Blade.md", "Encyclopedia", "Item", { }),
        e("H/Siege.md", "History", "Historical Event", { start: "0120-05-05", participants: ["[[Shah]]"], associated_locations: ["[[Keep]]"] }, ""),
        e("H/Pact.md", "History", "Treaty", { start: "0130-01-01", treaty_parties: ["[[Shah]]", "[[Guild]]"] }),
        e("E/Word.md", "Encyclopedia", "Word", { }),
        e("E/Secret.md", "Encyclopedia", "Character", { friends: ["[[Mira]]", "[[Shah]]"], start: "0150-01-01", associated_locations: ["[[Realm]]"] }),
      ],
    };
  };
  const finishLabels = (r) => r.missing.map((x) => x.label);
  check("completeness: a character with everything on the checklist is complete", () => {
    const f = finishFixture(), H = Lorebook.statsHelpers;
    const rows = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys }).entries, by = (n) => rows.find((r) => r.name === n);
    assert.strictEqual(by("Shah").pct, 100);
    assert.strictEqual(by("Shah").complete, true);
    assert.deepStrictEqual(by("Shah").items.map((i) => i.label), ["Portrait", "Summary", "Born", "Faction", "Two ties or more", "Home", "Dated events"]);
  });
  check("completeness: missing items, derived items, percentages", () => {
    const f = finishFixture(), H = Lorebook.statsHelpers;
    const rows = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys }).entries, by = (n) => rows.find((r) => r.name === n);
    // Mira is tied to Shah and to the Secret entry (not hidden here): two ties; she has a start date and nothing else
    assert.deepStrictEqual(finishLabels(by("Mira")), ["Portrait", "Summary", "Faction", "Home", "Dated events"]);
    assert.deepStrictEqual([by("Mira").done, by("Mira").total, by("Mira").pct], [2, 7, 29]);
    // the Keep: a resident (Shah names it) and an event (the Siege names it) come from other entries
    assert.deepStrictEqual(finishLabels(by("Keep")), ["Picture", "Inside which place"]);
    assert.deepStrictEqual(by("Keep").items.filter((i) => i.derived).map((i) => i.id), ["residents", "events"]);
    assert.strictEqual(by("Keep").pct, 60);
    // an item is owned when a character lists it under items; the Blade has no picture or summary text yet
    assert.deepStrictEqual(finishLabels(by("Blade")), ["Picture"]);
    assert.strictEqual(by("Guild").pct, 100);
  });
  check("completeness: what the entry schema does not have is not asked for", () => {
    const f = finishFixture(), H = Lorebook.statsHelpers;
    const rows = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys }).entries, by = (n) => rows.find((r) => r.name === n);
    // a kingdom is not asked where it lies; an event needs no picture
    assert.ok(!by("Realm").items.some((i) => i.id === "inside"));
    assert.ok(by("Keep").items.some((i) => i.id === "inside"));
    assert.deepStrictEqual(by("Siege").items.map((i) => i.id), ["summary", "when", "took-part"]);
    // a custom schema without start and associated_locations: no Born, no Home
    const slim = { types: { Encyclopedia: { common: [], categories: { Character: { fields: [{ key: "members", kind: "links" }, { key: "friends", kind: "links" }] } } } } };
    const r = H.completeness(f.entries[0], slim);
    assert.deepStrictEqual(r.items.map((i) => i.id), ["picture", "summary", "faction", "ties", "events"]);
    // an unknown type has only the picture and the summary
    assert.deepStrictEqual(H.completeness({ path: "x.md", name: "x", type: "Mystery", category: "Thing", fm: {}, body: "" }, slim).items.map((i) => i.id), ["picture", "summary"]);
    // records and dictionary words are not counted
    assert.strictEqual(H.completeness(f.entries[7], f.schema), null);
    assert.strictEqual(H.completeness(f.entries[8], f.schema), null);
  });
  check("completeness: rollups per kind and for the world", () => {
    const f = finishFixture(), H = Lorebook.statsHelpers, s = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys });
    const kind = (id) => s.kinds.find((k) => k.id === id);
    assert.deepStrictEqual(s.kinds.map((k) => k.id), ["person", "place", "faction", "item", "other"]);
    assert.deepStrictEqual([kind("faction").entries, kind("faction").complete, kind("faction").pct], [1, 1, 100]);
    assert.strictEqual(kind("person").entries, 3);
    assert.strictEqual(kind("place").entries, 2);
    assert.strictEqual(kind("item").entries, 1);
    // the treaty and the word are left out: 3 characters, 2 places, 1 faction, 1 item, 1 event
    assert.strictEqual(s.world.entries, 8);
    assert.strictEqual(s.world.pct, Math.round(s.entries.reduce((n, r) => n + r.pct, 0) / s.entries.length));
    assert.strictEqual(s.world.complete, s.entries.filter((r) => r.complete).length);
    // the Other tile appears only when there are such entries
    assert.ok(!H.buildFinish(f.entries.slice(0, 6), f.schema, { relKeys: f.relKeys }).kinds.some((k) => k.id === "other"));
    assert.deepStrictEqual(H.buildFinish([], f.schema, {}).world, { entries: 0, complete: 0, pct: 0 });
  });
  check("completeness: ordering most missing, A to Z and as written", () => {
    const f = finishFixture(), H = Lorebook.statsHelpers, s = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys });
    const names = (list) => list.map((r) => r.name);
    const missing = H.orderEntries(s.entries.slice(), "missing", "all");
    assert.ok(missing.every((r, i) => !i || missing[i - 1].pct <= r.pct));
    assert.strictEqual(missing[0].name, "Mira");
    assert.deepStrictEqual(names(H.orderEntries(s.entries.slice(), "az", "all")), ["Blade", "Guild", "Keep", "Mira", "Realm", "Secret", "Shah", "Siege"]);
    // as written: kind by kind, each in the order the entries came
    assert.deepStrictEqual(names(H.orderEntries(s.entries.slice(), "written", "all")), ["Shah", "Mira", "Secret", "Keep", "Realm", "Guild", "Blade", "Siege"]);
    assert.deepStrictEqual(names(H.orderEntries(s.entries.slice(), "written", "place")), ["Keep", "Realm"]);
    assert.deepStrictEqual(names(H.orderEntries(s.entries.slice(), "az", "item")), ["Blade"]);
  });
  check("completeness: hidden entries are never counted, listed or used as ties", () => {
    const f = finishFixture(), H = Lorebook.statsHelpers;
    const all = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys });
    const some = H.buildFinish(f.entries, f.schema, { relKeys: f.relKeys, isVisible: (e) => e.name !== "Secret" });
    assert.ok(all.entries.some((r) => r.name === "Secret"));
    assert.ok(!some.entries.some((r) => r.name === "Secret"));
    assert.strictEqual(some.world.entries, all.world.entries - 1);
    assert.strictEqual(some.kinds.find((k) => k.id === "person").entries, all.kinds.find((k) => k.id === "person").entries - 1);
    // the hidden entry is not a tie of Mira's, and the Realm has no resident from it
    assert.strictEqual(all.entries.find((r) => r.name === "Mira").items.find((i) => i.id === "ties").present, true);
    assert.strictEqual(some.entries.find((r) => r.name === "Mira").items.find((i) => i.id === "ties").present, false);
    assert.strictEqual(all.entries.find((r) => r.name === "Realm").items.find((i) => i.id === "residents").present, true);
    assert.strictEqual(some.entries.find((r) => r.name === "Realm").items.find((i) => i.id === "residents").present, false);
  });
  check("completeness: names without a page come only from visible entries", () => {
    const H = Lorebook.statsHelpers, W = Lorebook.wantedHelpers;
    const entries = [
      { path: "a.md", name: "a", type: "Encyclopedia", category: "Character", fm: { friends: ["[[Kraiz Crossing]]", "[[Ninth Bridge]]"] }, links: ["Kraiz Crossing"] },
      { path: "b.md", name: "b", type: "Encyclopedia", category: "Character", fm: { friends: ["[[Kraiz Crossing]]"] }, links: [] },
      { path: "s.md", name: "s", type: "Encyclopedia", category: "Character", fm: { friends: ["[[Glasshouse]]", "[[Kraiz Crossing]]"] }, links: ["Glasshouse"] },
    ];
    const resolve = () => null;
    const all = H.wantedNames(entries, resolve, W.wantedFromEntries, null, 10);
    assert.deepStrictEqual(all.map((w) => [w.name, w.count]), [["Kraiz Crossing", 3], ["Glasshouse", 1], ["Ninth Bridge", 1]]);
    const seen = H.wantedNames(entries, resolve, W.wantedFromEntries, (e) => e.name !== "s", 10);
    assert.deepStrictEqual(seen.map((w) => [w.name, w.count]), [["Kraiz Crossing", 2], ["Ninth Bridge", 1]]);
    assert.strictEqual(H.wantedNames(entries, resolve, W.wantedFromEntries, null, 2).length, 2);
  });

  const W = Lorebook.worldHelpers;
  const demoDir = path.join(__dirname, "..", "examples", "Lorebook showcase");
  const demoFolder = "00 - Theme demo/Lorebook showcase";
  const demoPath = (title) => `${demoFolder}/Brinescript - ${title}.md`;
  const demoFiles = Object.fromEntries(fs.readdirSync(demoDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => [`${demoFolder}/${name}`, fs.readFileSync(path.join(demoDir, name), "utf8")]));
  demoFiles["Canon/Private Event.md"] = "---\ntype: History\ncategory: Historical Event\nstart: \"1204-02-31\"\n---\n# Private Event\n";
  const demoApp = makeApp(demoFiles);
  demoApp.metadataCache = {
    getFileCache: (file) => ({ frontmatter: parseYaml(demoFiles[file.path].match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "") }),
    getFirstLinkpathDest: (target) => demoApp.tfiles[target] || demoApp.tfiles[`${target}.md`]
      || Object.values(demoApp.tfiles).find((file) => file.basename === target),
  };
  const worldPlugin = new Lorebook(demoApp);
  await worldPlugin.loadSettings();
  const liveGraph = W.graphFor(worldPlugin);
  const demoGraph = W.graphFor(worldPlugin, demoApp.tfiles[demoPath("Start Here")]);
  check("the showcase and canon never share a graph", () => {
    assert.deepStrictEqual(liveGraph.records.map(({ path }) => path), ["Canon/Private Event.md"]);
    assert.ok(demoGraph.byPath.has(demoPath("Chart of the Ternwash")), "map note without type should be browsable");
    assert.ok(!demoGraph.byPath.has("Canon/Private Event.md"), "canon leaked into the showcase");
  });
  check("the Night Survey shows causes, consequences, cast and locations without duplicate links", () => {
    const story = W.storyModel(demoGraph, demoPath("The Night Survey"));
    const pathsOf = (records) => records.map(({ path }) => path);
    assert.strictEqual(story.kind, "event");
    assert.deepStrictEqual(pathsOf(story.causes), [demoPath("Breach at Ternlock")]);
    assert.deepStrictEqual(pathsOf(story.consequences), [demoPath("The Two-Key Accord")]);
    assert.deepStrictEqual(pathsOf(story.cast), [demoPath("Ione Tessermere")]);
    assert.deepStrictEqual(pathsOf(story.factions), [demoPath("Wickglass Wardens")]);
    assert.deepStrictEqual(pathsOf(story.locations).sort(), [demoPath("Ternlock Weir"), demoPath("Wickglass Beacon")]);
    assert.deepStrictEqual(pathsOf(W.storyModel(demoGraph, demoPath("Ione Tessermere")).relatedEvents), [
      demoPath("Breach at Ternlock"), demoPath("The Night Survey"), demoPath("The Two-Key Accord"), demoPath("The Misdated Reopening"),
    ]);
  });
  check("the atlas plots the three demo locations and keeps their hierarchy and rulership", () => {
    const pins = W.atlasPins(demoGraph, demoPath("Chart of the Ternwash"));
    assert.deepStrictEqual(pins.map(({ path, x, y }) => [path, x, y]), [
      [demoPath("Ternlock Weir"), 53, 58], [demoPath("Ternwash Reach"), 38, 44], [demoPath("Wickglass Beacon"), 72.5, 39],
    ]);
    assert.deepStrictEqual(demoGraph.incoming(demoPath("Ternwash Reach"), "part_of").map(({ path }) => path).sort(),
      [demoPath("Ternlock Weir"), demoPath("Wickglass Beacon")]);
    assert.deepStrictEqual(demoGraph.outgoing(demoPath("Ternlock Weir"), "governing_faction").map(({ path }) => path),
      [demoPath("Wickglass Wardens")]);
  });
  check("continuity finds the deliberately impossible participation without flagging the main story", () => {
    assert.deepStrictEqual(W.continuityIssues(demoGraph).map((issue) =>
      [issue.code, issue.note.path, issue.related[0].path]), [
      ["participant-after-death", demoPath("The Misdated Reopening"), demoPath("Ione Tessermere")],
    ]);
  });
  check("continuity respects explicit paths, normalized cause directions and every location parent", () => {
    const record = (p, type, category, fm = {}) => ({ path: p, name: p.split("/").pop().slice(0, -3), type, category, fm });
    const graph = W.graph([
      record("North/Ada.md", "Encyclopedia", "Character", { end: "1200-01-01" }),
      record("South/Ada.md", "Encyclopedia", "Character", { start: "1200-01-01" }),
      record("Legacy.md", "Encyclopedia", "Event", { start: "1204-02-31", participants: ["[[South/Ada|Ada]]"] }),
      record("Late.md", "History", "Historical Event", { start: "1204-03-01", led_to: "[[Legacy]]" }),
      record("A.md", "Location", "City", { part_of: ["[[C]]", "[[B]]"] }),
      record("B.md", "Location", "Region", { part_of: "[[A]]" }),
      record("C.md", "Location", "Kingdom"),
    ], (target) => target + ".md");
    assert.deepStrictEqual(W.continuityIssues(graph).map((issue) =>
      [issue.code, issue.note.path, issue.related[0].path]), [
      ["cause-starts-later", "Legacy.md", "Late.md"],
      ["location-cycle", "A.md", "B.md"],
    ]);
  });
  await worldPlugin.refresh(demoApp.tfiles["Canon/Private Event.md"], false);
  check("History receives a Record without migrating a note", () => {
    assert.match(demoFiles["Canon/Private Event.md"], /Private Event is a historical event\./);
    assert.match(demoFiles["Canon/Private Event.md"], /1204-02-31/);
  });
  const customPath = "Scriptorium/Litany.md";
  const customApp = makeApp({ [customPath]: "---\ntype: Tradition\ncategory: Rite\nfirst_performed: \"0853\"\nrevised: \"0854-02-15\"\n---\n# Litany\n" });
  const customPlugin = new Lorebook(customApp);
  customPlugin._data = { entryTypes: ["Encyclopedia", "Location"], entryTemplates: [
    { type: "Tradition", category: "Rite", folder: "Scriptorium", fields: [
      { key: "rubric", label: "Rubric", kind: "text" },
      { key: "first_performed", label: "First performed", kind: "date" },
      { key: "revised", label: "Revised", kind: "date" },
    ], body: "## Liturgy" },
  ] };
  await customPlugin.loadSettings();
  await customPlugin.refresh(customApp.tfiles[customPath], false);
  check("notes of a custom template type include both date formats in their Record", () => {
    const content = customApp.files[customPath];
    assert.match(content, /Litany is a rite\./);
    assert.match(content, /"first_performed" date is 0853 in the world's calendar/);
    assert.match(content, /"revised" date is 0854-02-15 in the world's calendar/);
  });

  const editNote = ["---", "type: Location", "---", "# Town", "", "Body text.", ""].join("\n");
  check("applySongs adds a Theme song section and reads it back", () => {
    const out = applySongs(editNote, ["https://open.spotify.com/track/abc123?si=x", "not a link"]);
    assert.ok(out.includes('## Theme song\n\n<iframe src="https://open.spotify.com/embed/track/abc123"'), "section missing");
    assert.deepStrictEqual(readSongs(out), ["https://open.spotify.com/track/abc123"]);
    assert.ok(!applySongs(out, []).includes("Theme song"), "section not removed");
  });
  check("applySummary adds, changes and removes the summary callout", () => {
    const added = applySummary(editNote, "A quiet town.");
    assert.ok(added.includes("# Town\n\n> [!summary]\n> A quiet town.\n"), "callout not added under the title");
    assert.strictEqual(readSummary(added), "A quiet town.");
    const changed = applySummary(added, "Changed.");
    assert.ok(changed.includes("> Changed.") && !changed.includes("quiet"), "callout not changed");
    assert.ok(!applySummary(added, "").includes("summary"), "callout not removed");
  });

  // radio helpers (pure)
  const R = Lorebook.radioHelpers;
  check("radio parser reads links, embeds and iframes from song sections only", () => {
    const note = [
      "# Town", "",
      "Intro https://open.spotify.com/track/NOTINSECTION1", "",
      "## Theme song", "",
      "https://open.spotify.com/track/AAA111?si=x",
      '<iframe src="https://open.spotify.com/embed/album/BBB222"></iframe>',
      "https://open.spotify.com/intl-de/playlist/CCC333",
      "https://open.spotify.com/track/AAA111",
      "",
      "## Other", "https://open.spotify.com/track/OUT444",
    ].join("\n");
    assert.deepStrictEqual(R.radioParseSongs(note), [
      { kind: "track", id: "AAA111" }, { kind: "album", id: "BBB222" }, { kind: "playlist", id: "CCC333" },
    ]);
    assert.deepStrictEqual(R.radioParseSongs(""), []);
  });
  const radioEntries = [
    { kind: "track", id: "a", path: "B.md", category: "City" },
    { kind: "track", id: "b", path: "A.md", category: "City" },
    { kind: "track", id: "c", path: "A.md", category: "Person" },
    { kind: "track", id: "a", path: "C.md", category: "City" },
    { kind: "album", id: "d", path: "C.md", category: "Person" },
  ];
  check("radio shuffle is deterministic for a seed and keeps every song", () => {
    const list = [1, 2, 3, 4, 5, 6, 7, 8];
    const one = R.radioShuffle(list, R.radioMakeRng(42));
    const two = R.radioShuffle(list, R.radioMakeRng(42));
    assert.deepStrictEqual(one, two);
    assert.deepStrictEqual(one.slice().sort((x, y) => x - y), list);
    assert.deepStrictEqual(list, [1, 2, 3, 4, 5, 6, 7, 8], "input was changed");
  });
  check("radio queue: unshuffled order, de-duplication and stations", () => {
    const all = R.radioBuildQueue(radioEntries, { station: "all", shuffle: false });
    assert.deepStrictEqual(all.map((s) => s.id), ["b", "c", "a", "d"]);
    const cat = R.radioBuildQueue(radioEntries, { station: "cat:City", shuffle: false });
    assert.deepStrictEqual(cat.map((s) => s.id), ["b", "a"]);
    const note = R.radioBuildQueue(radioEntries, { station: "note", notePath: "C.md", shuffle: false });
    assert.deepStrictEqual(note.map((s) => s.id), ["a", "d"]);
    assert.strictEqual(all[0].sourcePath, "A.md");
  });
  check("radio queue: seeded shuffle is repeatable and avoids repeating the last song", () => {
    const a = R.radioBuildQueue(radioEntries, { rng: R.radioMakeRng(7) });
    const b = R.radioBuildQueue(radioEntries, { rng: R.radioMakeRng(7) });
    assert.deepStrictEqual(a, b);
    assert.strictEqual(a.length, 4);
    for (let seed = 1; seed <= 30; seed++) {
      const q = R.radioBuildQueue(radioEntries, { rng: R.radioMakeRng(seed), avoidFirst: "track/a" });
      assert.notStrictEqual(q[0].kind + "/" + q[0].id, "track/a", "seed " + seed);
    }
  });
  check("radio small helpers", () => {
    assert.strictEqual(R.radioFormatTime(65), "1:05");
    assert.strictEqual(R.radioFormatTime(3725), "1:02:05");
    assert.strictEqual(R.radioFormatTime(NaN), "0:00");
    assert.strictEqual(R.radioExcluded("Templates/x.md", ["Templates/"]), true);
    assert.strictEqual(R.radioExcluded("TemplatesX/x.md", ["Templates"]), false);
    assert.strictEqual(R.radioCategory("[[City]]"), "City");
    assert.strictEqual(R.radioCategory(["Town", "x"]), "Town");
    assert.strictEqual(R.radioEmbedUrl({ kind: "track", id: "z" }), "https://open.spotify.com/embed/track/z");
    assert.strictEqual(R.radioHeight("track"), 152);
    assert.strictEqual(R.radioHeight("album"), 352);
  });

  // The PKCE challenge is async, so it is computed here and checked below.
  const rfcChallenge = await R.radioPkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
  check("radio PKCE challenge matches the RFC 7636 example", () => {
    assert.strictEqual(rfcChallenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    assert.ok(/^[A-Za-z0-9\-._~]{43,128}$/.test(R.radioPkceVerifier()));
  });
  check("radio Spotify app helpers: uri, play body window, context, api reason", () => {
    assert.strictEqual(R.radioSpotifyUri({ kind: "track", id: "abc" }), "spotify:track:abc");
    const q = Array.from({ length: 150 }, (_, i) => ({ kind: "track", id: "t" + i }));
    const body = R.radioBuildPlayBody(q, 10, 100);
    assert.strictEqual(body.uris.length, 100);
    assert.strictEqual(body.uris[0], "spotify:track:t10");
    assert.strictEqual(R.radioBuildPlayBody(q, 140, 100).uris.length, 10);
    const mixed = [{ kind: "album", id: "al" }, { kind: "track", id: "x" }, { kind: "playlist", id: "p" }];
    assert.deepStrictEqual(R.radioBuildPlayBody(mixed, 0, 100), { context_uri: "spotify:album:al" });
    assert.deepStrictEqual(R.radioBuildPlayBody(mixed, 1, 100), { uris: ["spotify:track:x"] });
    assert.strictEqual(R.radioBuildPlayBody([], 0, 100), null);
    assert.strictEqual(R.radioParseApiReason({ error: { status: 404, reason: "NO_ACTIVE_DEVICE" } }), "NO_ACTIVE_DEVICE");
    assert.strictEqual(R.radioParseApiReason(null), "");
    assert.strictEqual(R.radioParseApiReason({ error: "x" }), "");
  });

  // Lovers are a third kind of union in the family tree, and a romantic tie on the relations wheel.
  check("family: lovers make a rose union, a marriage or partnership outranks them", () => {
    const F = Lorebook.familyHelpers;
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const g = F.buildFamilyGraph([
      q("A", { spouses: ["[[B]] m. 0100"], lovers: ["[[C]] 0110"] }),
      q("B", {}), q("C", { children: ["[[D]]"] }), q("D", {}), q("E", { lovers: ["[[F]]"] }), q("F", { partners: ["[[E]]"] }),
    ]);
    const kind = (x, y) => (g.unions.get([x + ".md", y + ".md"].sort().join("\u0000")) || {}).kind;
    assert.ok(g.nodes.get("A.md").spouses.has("C.md"), "a lover is a partner in the layout");
    const kinds = Array.from(g.unions.values()).map((u) => u.a + ">" + u.b + ":" + u.kind).sort();
    assert.deepStrictEqual(kinds, ["A.md>B.md:marriage", "A.md>C.md:lover", "E.md>F.md:partner"], kinds.join(" "));
    const t = F.computeTree([q("A", { lovers: ["[[C]]"] }), q("C", { children: ["[[D]]"] }), q("D", {})], "D.md", "whole", false);
    assert.ok(!t.empty && t.layout.nodes.has("A.md"), "the lover of a parent is drawn");
    assert.strictEqual(F.relationOf(t.graph, "C.md", "A.md", {}), "lover");
  });
  check("family: adopted, step and foster ties are read from the words after a link", () => {
    const F = Lorebook.familyHelpers;
    assert.strictEqual(F.parseBond("adopted"), "adopted");
    assert.strictEqual(F.parseBond("Adoptive"), "adopted");
    assert.strictEqual(F.parseBond("step"), "step");
    assert.strictEqual(F.parseBond("foster child"), "foster");
    assert.strictEqual(F.parseBond("m. 0192"), null);
    assert.strictEqual(F.parseBond(""), null);
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [
      q("Mother", { spouses: ["[[Father]]"], children: ["[[Born]]", "[[Taken]] adopted"] }), q("Father", {}),
      q("Born", {}), q("Taken", {}), q("Ward", { parents: ["[[Father]] foster"] }), q("Step", { parents: ["[[Mother]] step"] }),
    ];
    const g = F.buildFamilyGraph(entries);
    assert.strictEqual(F.bondOf(g, "Mother.md", "Born.md"), null);
    assert.strictEqual(F.bondOf(g, "Mother.md", "Taken.md"), "adopted");
    assert.strictEqual(F.bondOf(g, "Father.md", "Ward.md"), "foster");
    assert.strictEqual(F.bondOf(g, "Mother.md", "Step.md"), "step");
    assert.strictEqual(F.relationOf(g, "Taken.md", "Mother.md", {}), "adoptive parent");
    assert.strictEqual(F.relationOf(g, "Mother.md", "Taken.md", {}), "adopted child");
    assert.strictEqual(F.relationOf(g, "Mother.md", "Born.md", {}), "child");
    const t = F.computeTree(entries, "Mother.md", "whole", false);
    const legs = new Map(t.layout.edges.filter((e) => e.kind === "leg").map((e) => [e.to, e.bond]));
    assert.strictEqual(legs.get("Taken.md"), "adopted", "Mother is Taken's only parent and the tie is adoption");
    assert.strictEqual(legs.get("Step.md"), "step", "every parent of that leg is tied by a step bond");
    assert.strictEqual(legs.get("Born.md"), null);
  });
  check("family: a child with extra adoptive parents is not flagged for having too many parents", () => {
    const F = Lorebook.familyHelpers;
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const mk = (extra) => {
      const entries = [q("A", {}), q("B", {}), q("C", { parents: ["[[A]]", "[[B]]", extra] }), q("D", {})];
      const g = F.buildFamilyGraph(entries);
      return F.findProblems(g, new Set(g.nodes.keys())).filter((m) => /parents listed/.test(m));
    };
    assert.strictEqual(mk("[[D]] adopted").length, 0);
    assert.strictEqual(mk("[[D]]").length, 1);
  });
  check("family: ancestors and descendants follow one direction and keep the partners", () => {
    const F = Lorebook.familyHelpers;
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [
      q("Gran", { spouses: ["[[Grandad]]"], children: ["[[Mum]]", "[[Uncle]]"] }), q("Grandad", {}), q("Uncle", {}),
      q("Mum", { spouses: ["[[Dad]]"], children: ["[[Me]]", "[[Sis]]"] }), q("Dad", {}), q("Sis", {}),
      q("Me", { spouses: ["[[Wife]]"], children: ["[[Kid]]"] }), q("Wife", {}), q("Kid", {}),
    ];
    const g = F.buildFamilyGraph(entries), names = (s) => Array.from(s).map((p) => p.replace(".md", "")).sort();
    assert.deepStrictEqual(names(F.familyComponent(g, "Me.md", "ancestors")), ["Dad", "Grandad", "Gran", "Me", "Mum", "Wife"].sort());
    assert.deepStrictEqual(names(F.familyComponent(g, "Me.md", "descendants")), ["Kid", "Me", "Wife"]);
    assert.deepStrictEqual(names(F.familyComponent(g, "Gran.md", "descendants")), ["Dad", "Gran", "Grandad", "Kid", "Me", "Mum", "Sis", "Uncle", "Wife"]);
    assert.ok(!F.familyComponent(g, "Me.md", "ancestors").has("Sis.md"), "siblings are not ancestors");
    const t = F.computeTree(entries, "Gran.md", "descendants", false);
    assert.ok(!t.empty && t.layout.nodes.size === 9);
    assert.ok(F.computeTree(entries, "Gran.md", "ancestors", false).empty === false, "a couple is still drawn");
    assert.ok(F.computeTree(entries, "Kid.md", "descendants", false).empty, "no descendants means nothing to draw");
  });
  check("family placement: connected sibling branches stay together without crossing", () => {
    const F = Lorebook.familyHelpers;
    const q = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm: { type: "Encyclopedia", ...fm } });
    const entries = [
      q("Willow", { children: ["[[Tara]]", "[[Uma]]", "[[Vera]]"] }),
      q("Oak", { children: ["[[Anne]]", "[[Bess]]"] }),
      q("Birch", { children: ["[[Clara]]", "[[Dora]]"] }),
      q("Anne", { spouses: ["[[Tara]]"] }), q("Bess", { spouses: ["[[Clara]]"] }),
      q("Clara"), q("Dora"), q("Tara"), q("Uma"), q("Vera"),
    ];
    const { layers, layout } = F.computeTree(entries, "Anne.md", "whole", false);
    assert.strictEqual(layout.nodes.size, entries.length);
    assert.deepStrictEqual(layers, F.computeTree(entries.slice().reverse(), "Anne.md", "whole", false).layers);
    const index = (name) => layers[1].indexOf(name + ".md");
    for (const siblings of [["Anne", "Bess"], ["Clara", "Dora"], ["Tara", "Uma", "Vera"]]) {
      const positions = siblings.map(index);
      assert.strictEqual(Math.max(...positions) - Math.min(...positions), siblings.length - 1);
    }
    const rails = layout.edges.filter((edge) => edge.kind === "rail");
    for (const edge of layout.edges.filter((e) => e.kind === "drop" || e.kind === "leg")) {
      const [[x, a], [, b]] = edge.pts;
      assert.ok(rails.every(({ pts: [[lo, y], [hi]] }) => !(lo < x && x < hi && Math.min(a, b) < y && y < Math.max(a, b))));
    }
    for (const layer of layers) for (let i = 1; i < layer.length; i++) {
      const a = layout.nodes.get(layer[i - 1]), b = layout.nodes.get(layer[i]);
      assert.ok(a.x + a.w < b.x, "cards in the same generation need clearance");
    }
  });
  check("family placement: non-adjacent partners stay in the same cluster", () => {
    const F = Lorebook.familyHelpers;
    const q = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm: { type: "Encyclopedia", ...fm } });
    const graph = F.buildFamilyGraph([q("A", { partners: ["[[C]]"] }), q("B", { partners: ["[[C]]"] }), q("C")]);
    const layout = F.layoutTree([["A.md", "B.md", "C.md"]], { graph });
    const distant = layout.edges.find((e) => e.from === "A.md" && e.to === "C.md");
    assert.strictEqual(distant.style, "bracket");
    const middle = layout.nodes.get("B.md");
    assert.ok(distant.mid[1] > middle.y + middle.h, "the union runs below the intervening card");
  });
  check("family placement: a partner chain keeps a household next to both of its children", () => {
    const F = Lorebook.familyHelpers;
    const q = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm: { type: "Encyclopedia", ...fm } });
    const entries = [
      q("Gran", { children: ["[[Ash]]", "[[Bay]]", "[[Cedar]]", "[[Riley]]"], start: "0138" }),
      q("Bryn", { lovers: ["[[Clive]]"], children: ["[[Drew]]", "[[Dorian]]"], start: "0601" }),
      q("Clive", { children: ["[[Drew]]"] }),
      q("Ed", { spouses: ["[[Fran]]"], children: ["[[Gale]]", "[[Faye]]"] }),
      q("Fran", { children: ["[[Gale]]", "[[Faye]]"] }),
      q("Sam", { spouses: ["[[Tess]]"], children: ["[[Riley]]"], start: "0600" }),
      q("Tess", { children: ["[[Riley]]"], start: "0600" }),
      q("Ash"), q("Bay"), q("Cedar"), q("Dorian"), q("Faye"),
      q("Gale", { partners: ["[[Riley]]"], start: "0646" }), q("Riley", { lovers: ["[[Morgan]]"], start: "0609" }),
      q("Morgan", { spouses: ["[[Alex]]"], children: ["[[Charlie]]"], start: "0002" }),
      q("Alex", { children: ["[[Eli]]"], start: "0649" }),
      q("Drew", { lovers: ["[[Alex]]"], children: ["[[Eli]]"], start: "0658" }),
      q("Eli"), q("Charlie", { partners: ["[[Pat]]"] }), q("Pat"),
    ];
    const { layout } = F.computeTree(entries, "Drew.md", "whole", false);
    const branch = layout.edges.find((e) => e.kind === "rail" && e.parents.includes("Ed.md"));
    assert.ok(branch.pts[1][0] - branch.pts[0][0] < 2 * layout.nodes.get("Gale.md").w, "both children sit close to their parents");
    const union = layout.edges.find((e) => e.kind === "couple" && e.from === "Sam.md" && e.to === "Tess.md" ||
      e.kind === "couple" && e.from === "Tess.md" && e.to === "Sam.md");
    const drops = layout.edges.filter((e) => e.kind === "drop" && e.parents.includes("Sam.md"));
    assert.strictEqual(drops.length, 2, "the couple shares one drop and the additional parent has another");
    assert.ok(drops.some((e) => e.pts[0][0] === union.mid[0] && e.pts[0][1] === union.mid[1]));
  });
  check("family year: the tree reflows as children are born and relationships start and end", () => {
    const F = Lorebook.familyHelpers;
    const q = (name, fm) => ({ path: name + ".md", name, category: "Character", fm: { type: "Encyclopedia", ...fm } });
    const entries = [
      q("Parent", { start: "0600", end: "0640", children: ["[[Focus]]"] }),
      q("Focus", { start: "0620", spouses: ["[[Blair]] m. 0660"], children: ["[[Child]]"], relationship_periods: ["partners 0645..0650 [[Rowan]]"] }),
      q("Blair", { start: "0621", spouses: ["[[Focus]] d. 0680"] }),
      q("Rowan", { start: "0622" }),
      q("Child", { start: "0690" }),
    ];
    const at = (year) => F.computeTree(entries, "Focus.md", "whole", false, null, { year });
    const namesAt = (year) => [...at(year).layout.nodes.keys()].sort();
    assert.ok(at(619).graph.future.has("Focus.md"));
    assert.deepStrictEqual(namesAt(644), ["Focus.md", "Parent.md"]);
    assert.deepStrictEqual(namesAt(645), ["Focus.md", "Parent.md", "Rowan.md"]);
    assert.deepStrictEqual(namesAt(650), namesAt(645));
    assert.deepStrictEqual(namesAt(651), namesAt(644));
    assert.deepStrictEqual(namesAt(659), namesAt(644));
    assert.deepStrictEqual(namesAt(660), ["Blair.md", "Focus.md", "Parent.md"]);
    assert.deepStrictEqual(namesAt(680), namesAt(660));
    assert.deepStrictEqual(namesAt(681), namesAt(644));
    assert.ok(!at(689).layout.nodes.has("Child.md"));
    assert.ok(at(690).layout.nodes.has("Child.md"));
    assert.strictEqual(at(690).layers.length, at(689).layers.length + 1);
    assert.strictEqual(at(null).layout.nodes.size, entries.length);
    const marriage = F.orderPartners(at(null).graph, "Focus.md").find((union) => union.path === "Blair.md");
    assert.strictEqual(marriage.endKind, "divorce");
  });
  check("family routing: a parent conflict goes around the cards and still points at the child", () => {
    const F = Lorebook.familyHelpers;
    const q = (name, fm) => ({ path: name + ".md", name, category: "Character", fm: { type: "Encyclopedia", ...fm } });
    const { graph, layout, problems } = F.computeTree([q("Parent", { parents: ["[[Child]]"] }), q("Child", { parents: ["[[Parent]]"] })], "Child.md", "whole", false);
    const conflict = layout.edges.find((e) => e.conflict);
    assert.ok(problems.some((message) => message.includes("generations contradict")));
    const child = layout.nodes.get(conflict.to);
    assert.deepStrictEqual(conflict.pts.at(-1), [child.x + child.w / 2, child.y]);
    assert.ok(F.describeEdge(graph, conflict).includes("generation conflict"));
    for (let i = 1; i < conflict.pts.length; i++) {
      const [[x1, y1], [x2, y2]] = conflict.pts.slice(i - 1, i + 1);
      assert.ok(x1 === x2 || y1 === y2, "the route stays orthogonal");
      for (const { x, y, w, h } of layout.nodes.values()) {
        assert.ok(Math.max(x1, x2) <= x || Math.min(x1, x2) >= x + w ||
          Math.max(y1, y2) <= y || Math.min(y1, y2) >= y + h, "the route clears every card");
      }
    }
  });
  // Tree kinds: the family engine drawing other hierarchies from other properties.
  check("tree kinds: chain of command puts the lister above the listed, from either side", () => {
    const F = Lorebook.familyHelpers, kind = F.treeKindById({}, "command");
    const q = (n, fm, cat) => ({ path: n + ".md", name: n, category: cat || "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [q("Boss", { subordinates: ["[[Mid]]", "[[Other]]"] }), q("Mid", { subordinates: ["[[Grunt]]"] }), q("Other", {}), q("Grunt", {})];
    const g = F.buildKindGraph(entries, kind);
    assert.deepStrictEqual(Array.from(g.nodes.get("Boss.md").children).sort(), ["Mid.md", "Other.md"]);
    assert.ok(g.nodes.get("Grunt.md").parents.has("Mid.md"));
    // focus on the bottom: the superiors are found although Grunt lists nothing
    const t = F.computeTree(entries, "Grunt.md", "whole", false, kind);
    assert.ok(!t.empty && t.layout.nodes.size === 4);
    const y = (p) => t.layout.nodes.get(p).y;
    assert.ok(y("Boss.md") < y("Mid.md") && y("Mid.md") < y("Grunt.md") && y("Other.md") === y("Mid.md"));
    assert.strictEqual(F.computeTree(entries, "Grunt.md", "ancestors", false, kind).layout.nodes.size, 3);
    assert.ok(F.computeTree(entries, "Boss.md", "descendants", false, kind).layout.nodes.has("Grunt.md"));
  });
  check("tree kinds: membership points the member up, a faction's own members down", () => {
    const F = Lorebook.familyHelpers, kind = F.treeKindById({}, "membership");
    const q = (n, cat, fm) => ({ path: n + ".md", name: n, category: cat, fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [
      q("Ana", "Character", { members: ["[[Order]]"] }), q("Bo", "Character", {}),
      q("Order", "Faction", { members: ["[[Bo]]"], parent_factions: ["[[Empire]]"] }), q("Empire", "Faction", {}),
    ];
    const g = F.buildKindGraph(entries, kind);
    assert.ok(g.nodes.get("Ana.md").parents.has("Order.md"), "a character lists the group it belongs to");
    assert.ok(g.nodes.get("Bo.md").parents.has("Order.md"), "a faction lists its members");
    assert.ok(g.nodes.get("Order.md").parents.has("Empire.md"), "parent_factions is above");
    const t = F.computeTree(entries, "Ana.md", "ancestors", false, kind);
    assert.deepStrictEqual(Array.from(t.layout.nodes.keys()).sort(), ["Ana.md", "Empire.md", "Order.md"]);
  });
  check("tree kinds: mentors point up", () => {
    const F = Lorebook.familyHelpers, kind = F.treeKindById({}, "mentorship");
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const g = F.buildKindGraph([q("Sage", {}), q("Pupil", { mentors: ["[[Sage]]"] })], kind);
    assert.ok(g.nodes.get("Pupil.md").parents.has("Sage.md") && g.nodes.get("Sage.md").children.has("Pupil.md"));
    assert.strictEqual(kind.downWord, "teaches");
    assert.strictEqual(kind.upWord, "taught by");
  });
  check("tree kinds: no unions, kin, birth or parent-count notes outside the family", () => {
    const F = Lorebook.familyHelpers, kind = F.treeKindById({}, "command");
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [
      q("Boss", { spouses: ["[[Wife]]"], family: ["[[Cousin]]"], subordinates: ["[[Kid]]"], start: "0900" }), q("Wife", { subordinates: ["[[Kid]]"] }),
      q("Third", { subordinates: ["[[Kid]]"] }), q("Cousin", {}), q("Kid", { start: "0800" }),
    ];
    const g = F.buildKindGraph(entries, kind);
    assert.strictEqual(g.unions.size, 0);
    assert.ok(Array.from(g.nodes.values()).every((n) => n.spouses.size === 0 && n.kin.size === 0));
    const t = F.computeTree(entries, "Kid.md", "whole", true, kind);
    assert.strictEqual(t.problems.length, 0, "three superiors and an older kid are not problems");
    assert.ok(!t.layout.edges.some((e) => e.kind === "couple" || e.kind === "kin"));
    assert.ok(t.layout.nodes.has("Wife.md") && !t.layout.nodes.has("Cousin.md"));
  });
  check("tree kinds: a cycle is reported and the layout still ends", () => {
    const F = Lorebook.familyHelpers, kind = F.treeKindById({}, "command");
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [q("A", { subordinates: ["[[B]]", "[[A]]"] }), q("B", { subordinates: ["[[C]]"] }), q("C", { subordinates: ["[[A]]"] })];
    const g = F.buildKindGraph(entries, kind);
    assert.strictEqual(F.findCycles(g).length, 1);
    const t = F.computeTree(entries, "A.md", "whole", false, kind);
    assert.ok(t.layout.nodes.size === 3);
    assert.ok(t.problems.some((m) => /is above themselves/.test(m)), t.problems.join("|"));
  });
  check("tree kinds: settings.treeKinds renames words and adds kinds, the family only its label", () => {
    const F = Lorebook.familyHelpers;
    const st = { treeKinds: [
      { id: "command", upWord: "answers to", downWord: "leads" },
      { id: "Court", label: "Royal court", upKeys: ["liege"], downKeys: "vassals, retainers", upWord: "reports to", downWord: "commands" },
      { id: "family", label: "Bloodlines", upKeys: ["bogus"] },
      { id: "empty" }, null, { label: "no id" },
    ] };
    const all = F.treeKinds(st), by = Object.fromEntries(all.map((k) => [k.id, k]));
    assert.deepStrictEqual(all.map((k) => k.id), ["family", "command", "membership", "mentorship", "court"]);
    assert.strictEqual(by.command.label, "Chain of command");
    assert.deepStrictEqual(by.command.downKeys, ["subordinates"]);
    assert.strictEqual(by.command.upWord, "answers to");
    assert.deepStrictEqual([by.court.label, by.court.upKeys, by.court.downKeys], ["Royal court", ["liege"], ["vassals", "retainers"]]);
    assert.strictEqual(by.family.label, "Bloodlines");
    assert.deepStrictEqual(by.family.upKeys, []);
    assert.strictEqual(F.treeKindById(st, "nonsense").id, "family");
    // a kind from the settings builds a graph and its words reach the tooltips
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [q("King", { vassals: ["[[Duke]]"] }), q("Duke", {}), q("Page", { liege: ["[[Duke]]"] })];
    const t = F.computeTree(entries, "Duke.md", "whole", false, by.court);
    assert.strictEqual(t.layout.nodes.size, 3);
    const leg = t.layout.edges.find((e) => e.kind === "leg" && e.to === "Page.md");
    assert.strictEqual(F.describeEdge(t.graph, leg), "Page reports to Duke");
    const dukeLeg = t.layout.edges.find((e) => e.kind === "leg" && e.to === "Duke.md");
    assert.strictEqual(F.describeEdge(t.graph, dukeLeg), "Duke reports to King");
    assert.strictEqual(F.kindRelation(t.graph, "Duke.md", "King.md", "parent"), "commands Duke");
    assert.strictEqual(F.kindRelation(t.graph, "Duke.md", "Page.md", "child"), "reports to Duke");
    const t2 = F.computeTree(entries, "Duke.md", "whole", false, F.treeKindById(st, "command"));
    assert.ok(t2.empty, "the command kind does not read vassals");
  });
  check("tree kinds: the family kind is the family graph, unchanged", () => {
    const F = Lorebook.familyHelpers;
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [q("Mum", { spouses: ["[[Dad]] m. 0170"], children: ["[[Me]]"] }), q("Dad", {}), q("Me", { family: ["[[Aunt]]"] }), q("Aunt", {})];
    const g0 = F.buildFamilyGraph(entries), g1 = F.buildKindGraph(entries, F.treeKindById({}, "family")), g2 = F.buildKindGraph(entries);
    assert.ok(!("kind" in g0) && !("kind" in g1) && !("kind" in g2));
    assert.deepStrictEqual(Array.from(g1.nodes.keys()), Array.from(g0.nodes.keys()));
    assert.strictEqual(g1.unions.size, 1);
    const t0 = F.computeTree(entries, "Me.md", "lineage", true), t1 = F.computeTree(entries, "Me.md", "lineage", true, F.treeKindById({}, "family"));
    assert.deepStrictEqual([t1.layout.width, t1.layout.height, t1.layout.edges.length, t1.problems], [t0.layout.width, t0.layout.height, t0.layout.edges.length, t0.problems]);
    assert.ok(t1.layout.edges.some((e) => e.kind === "couple") && t1.layout.nodes.has("Aunt.md"));
  });
  check("tie details: split, normalise and store one line per person", () => {
    const F = Lorebook.familyHelpers;
    assert.deepStrictEqual(F.tieSplit("[[Dov Fenn]] m. 0875"), { link: "[[Dov Fenn]]", text: "m. 0875" });
    assert.deepStrictEqual(F.tieSplit("[[Dov Fenn]]: m. 0875, d. 0890"), { link: "[[Dov Fenn]]", text: "m. 0875, d. 0890" });
    assert.deepStrictEqual(F.tieSplit("[[People/Dov Fenn|Dov]]"), { link: "[[People/Dov Fenn|Dov]]", text: "" });
    assert.strictEqual(F.tieNorm("[[People/Dov Fenn#x|Dov]]: m. 1"), "people/dov fenn");
    assert.strictEqual(F.tieBond("Adopted in 0856"), "adopted");
    assert.strictEqual(F.tieBond("m. 0875"), null);
    const fm = { tie_details: ["[[People/Dov Fenn]]: m. 0875, d. 0890", "[[Corvin Veskor]]: adopted"] };
    const said = F.tieDetails(fm);
    assert.strictEqual(F.tieFor(said, "[[People/Dov Fenn]]"), "m. 0875, d. 0890");
    assert.strictEqual(F.tieFor(said, "[[Dov Fenn]]"), "m. 0875, d. 0890", "found by name too");
    assert.strictEqual(F.tieFor(said, "[[Nobody]]"), "");
    const details = new Map([["dov fenn", "m. 0875"], ["corvin veskor", " "], ["liora hask", "adopted"]]);
    const lines = F.tieStrings([["[[Dov Fenn]]", "[[Corvin Veskor]]"], ["[[Dov Fenn]]", "[[Liora Hask]]"]], details);
    assert.deepStrictEqual(lines, ["[[Dov Fenn]]: m. 0875", "[[Liora Hask]]: adopted"], "empty text is left out, a person once");
    assert.deepStrictEqual(F.tieYaml(lines), ["tie_details:", '  - "[[Dov Fenn]]: m. 0875"', '  - "[[Liora Hask]]: adopted"']);
    assert.strictEqual(F.tieYaml([]), null, "nothing to store removes the property");
  });
  check("tie details: tidying a note makes the links plain and keeps everything else", () => {
    const E = Lorebook.editorHelpers;
    const note = ["---", "type: Encyclopedia", "category: Character", "parents:", '  - "[[Corvin]] adopted"', '  - "[[Liora]]"',
      "spouses:", '  - "[[Dov Fenn]] m. 0875, d. 0890"', "children: []", "# a comment stays", "cover_image:", "complete: true", "---", "# Tamsin", "", "Body text.", ""].join("\n");
    const out = E.azurTieTidyText(note);
    assert.ok(out && out !== note);
    assert.ok(out.includes('  - "[[Corvin]]"\n  - "[[Liora]]"'), "parents are plain links");
    assert.ok(out.includes('spouses:\n  - "[[Dov Fenn]]"\n'), "the spouse is a plain link");
    assert.ok(out.includes('tie_details:\n  - "[[Corvin]]: adopted"\n  - "[[Dov Fenn]]: m. 0875, d. 0890"'), out);
    assert.ok(out.includes("# a comment stays") && out.includes("children: []") && out.endsWith("# Tamsin\n\nBody text.\n"), "the rest is untouched");
    assert.ok(out.indexOf("tie_details:") < out.indexOf("cover_image:"), "before the bookkeeping keys");
    assert.strictEqual(E.azurTieTidyText(out), null, "tidying twice changes nothing");
    assert.strictEqual(E.azurTieTidyText("---\ntype: Encyclopedia\nspouses:\n  - \"[[A]]\"\n---\nx"), null, "plain notes are left alone");
    const merged = E.azurTieTidyText(note.replace("---\n# Tamsin", 'tie_details:\n  - "[[Liora]]: step"\n---\n# Tamsin'));
    assert.ok(merged.includes('"[[Liora]]: step"'), "details already in tie_details are kept");
    assert.strictEqual((merged.match(/^tie_details:/gm) || []).length, 1);
  });
  check("tie details: the family tree reads them, and older inline words still work", () => {
    const F = Lorebook.familyHelpers;
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [
      q("Tamsin", { spouses: ["[[Dov]]"], tie_details: ["[[Dov]]: m. 0875, d. 0890"] }), q("Dov", { start: "0850-01-01", end: "0890-05-05" }),
      q("Corvin", { children: ["[[Tamsin]]", "[[Jorun]]"], tie_details: ["[[Jorun]]: adopted"] }), q("Jorun", {}),
      q("Old", { spouses: ["[[Mate]] m. 0100"], children: ["[[Kid]] foster"] }), q("Mate", {}), q("Kid", {}),
    ];
    const g = F.buildFamilyGraph(entries);
    const u = Array.from(g.unions.values()).find((x) => /Dov/.test(x.a + x.b));
    assert.strictEqual(u.start, 875);
    assert.strictEqual(u.end, 890);
    assert.strictEqual(F.bondOf(g, "Corvin.md", "Jorun.md"), "adopted");
    assert.strictEqual(F.bondOf(g, "Corvin.md", "Tamsin.md"), null);
    assert.strictEqual(Array.from(g.unions.values()).find((x) => /Mate/.test(x.a + x.b)).start, 100, "inline words still count");
    assert.strictEqual(F.bondOf(g, "Old.md", "Kid.md"), "foster");
  });
  check("ties and audit: words after a link do not break it", () => {
    const text = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8").replace(/\r\n/g, "\n");
    const grab = (from, to) => { const x = text.indexOf(from), y = text.indexOf(to, x); assert.ok(x > 0 && y > x, "cannot find " + from); return text.slice(x, y); };
    const linkpath = new Function(grab("function ties_linkpath", "function ties_resolve") + "; return ties_linkpath;")();
    const clean = new Function(grab("function audit_cleanLink", "// ", ) + "; return audit_cleanLink;")();
    for (const raw of ["[[Dov Fenn]]", "[[Dov Fenn]] m. 0875, d. 0890", "[[Dov Fenn|Dov]] m. 0875", "\"[[Dov Fenn]] adopted\"", "Dov Fenn"]) {
      assert.strictEqual(linkpath(raw), "Dov Fenn", "ties: " + raw);
      if (!raw.startsWith('"')) assert.strictEqual(clean(raw), "Dov Fenn", "audit: " + raw);
    }
  });
  check("relations: lovers is a romantic tie with its own phrase", () => {
    const text = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/lovers: "romantic"/.test(text) && /lovers: "is the lover of"/.test(text) && /lovers: "Lover of"/.test(text));
  });
  check("boards: relations board groups by kind, colours the threads, and nothing overlaps", () => {
    const B = Lorebook.boardHelpers;
    for (const K of [1, 2, 5, 8]) {
      const kinds = Object.keys(B.KIND_COLOUR).slice(0, K);
      const nodes = [];
      kinds.forEach((k, i) => { for (let j = 0; j < 1 + ((i * 3) % 7); j++) nodes.push({ path: k + j + ".md", name: k + j, out: k, in: null, outKey: k, inKey: null }); });
      const board = B.relationBoard({ center: { path: "Hero.md", name: "Hero" }, nodes });
      const groups = board.nodes.filter((n) => n.type === "group");
      assert.strictEqual(groups.length, K, "one group per kind");
      assert.strictEqual(board.edges.length, nodes.length, "one thread per card");
      assert.ok(board.edges.every((e) => e.color && e.label && e.fromNode && e.toNode), "coloured and labelled");
      const boxes = groups.map((g) => ({ x: g.x, y: g.y, w: g.width, h: g.height }));
      const centre = board.nodes.find((n) => n.file === "Hero.md");
      boxes.push({ x: centre.x, y: centre.y, w: centre.width, h: centre.height });
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), "boxes " + i + " and " + j + " overlap with " + K + " groups");
      }
      const ids = new Set(board.nodes.map((n) => n.id).concat(board.edges.map((e) => e.id)));
      assert.strictEqual(ids.size, board.nodes.length + board.edges.length, "ids are unique");
      JSON.stringify(board);
    }
  });
  check("boards: family board has a card per person, parent threads and labelled union threads", () => {
    const F = Lorebook.familyHelpers, B = Lorebook.boardHelpers;
    const q = (n, fm) => ({ path: n + ".md", name: n, category: "Character", fm: Object.assign({ type: "Encyclopedia" }, fm) });
    const entries = [
      q("M", { spouses: ["[[W1]] 0163-0173", "[[W2]] m. 0176, div. 0184"], lovers: ["[[L]] 0190"], children: ["[[C1]]", "[[C2]]"] }),
      q("W1", { children: ["[[C1]]"] }), q("W2", { children: ["[[C2]]"] }), q("L", {}), q("C1", {}), q("C2", { spouses: ["[[Ghost]]"] }),
    ];
    const tree = F.computeTree(entries, "M.md", "whole", false);
    const board = B.familyBoard(tree, { name: "M" });
    const files = board.nodes.filter((n) => n.type === "file").map((n) => n.file).sort();
    assert.deepStrictEqual(files, ["C1.md", "C2.md", "L.md", "M.md", "W1.md", "W2.md"]);
    assert.ok(board.nodes.some((n) => n.type === "text" && /Ghost/.test(n.text) && /No note yet/.test(n.text)), "a missing person gets a text card");
    const parentEdges = board.edges.filter((e) => e.fromSide === "bottom" && e.toSide === "top");
    assert.ok(parentEdges.length >= 4, "parent threads " + parentEdges.length);
    const labels = board.edges.map((e) => e.label).filter(Boolean).join("|");
    assert.ok(/m\. 176/.test(labels) && /div\. 184/.test(labels) && /l\. 190/.test(labels), labels);
    const lover = board.edges.find((e) => /l\. 190/.test(e.label || ""));
    assert.strictEqual(lover.color, "#8f3247");
    const rows = new Set(board.nodes.filter((n) => n.type === "file").map((n) => n.y));
    assert.ok(rows.size >= 2, "generations are rows");
    JSON.stringify(board);
  });

  check("boards: hex thread colours follow the look's --azr tokens, with the old hex when there is none", () => {
    const B = Lorebook.boardHelpers;
    assert.deepStrictEqual([B.hexOf("#ABC"), B.hexOf(" #8b2e2e "), B.hexOf("rgb(224, 101, 74)"), B.hexOf("rgb(1 2 3 / 50%)"), B.hexOf("var(--x)"), B.hexOf("")], ["#aabbcc", "#8b2e2e", "#e0654a", "#010203", null, null]);
    assert.deepStrictEqual(B.lookColours(), {});
    assert.deepStrictEqual(B.lookColours((n) => ({ "--azr-deep_hatred": "#e8dcc0", "--azr-romantic": "rgb(224, 138, 154)", "--azr-ownership": "color-mix(in srgb, red, blue)" })[n]), { deep_hatred: "#e8dcc0", romantic: "#e08a9a" });
    assert.deepStrictEqual(B.documentColours(), {}, "no document in node: nothing to read");
    const wheel = { center: { path: "Hero.md", name: "Hero" }, nodes: ["deep_hatred", "romantic", "ownership", "enemies"].map((k) => ({ path: k + ".md", name: k, out: k, in: null, outKey: k, inKey: null })) };
    const colourOf = (board, k) => board.nodes.find((n) => n.type === "group" && n.label === B.KIND_LABEL[k]).color;
    const plain = B.relationBoard(wheel);
    assert.deepStrictEqual(["deep_hatred", "romantic", "ownership", "enemies"].map((k) => colourOf(plain, k)), ["#2a1e14", "#8f3247", "#21747a", "1"]);
    const dark = B.relationBoard(wheel, { colours: { deep_hatred: "#e8dcc0", romantic: "#e08a9a" } });
    assert.deepStrictEqual(["deep_hatred", "romantic", "ownership", "enemies"].map((k) => colourOf(dark, k)), ["#e8dcc0", "#e08a9a", "#21747a", "1"]);
    assert.ok(dark.edges.some((e) => e.color === "#e8dcc0") && dark.edges.some((e) => e.color === "#e08a9a"));
  });

  // The shipped demo canvas must be valid: unique ids, edges that join real cards, and every card kind in use.
  check("examples: the casebook canvas is valid and shows every card kind", () => {
    const dir = path.join(__dirname, "..", "examples", "Lorebook showcase");
    const file = fs.readdirSync(dir).find((f) => /\.canvas$/.test(f));
    assert.ok(file, "a .canvas in the showcase");
    const board = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const ids = board.nodes.concat(board.edges).map((x) => x.id);
    assert.strictEqual(new Set(ids).size, ids.length, "unique ids");
    const nodeIds = new Set(board.nodes.map((n) => n.id));
    assert.ok(board.edges.every((e) => nodeIds.has(e.fromNode) && nodeIds.has(e.toNode)), "edges join real cards");
    const text = board.nodes.map((n) => n.text || "").join("\n");
    for (const k of ["[!clue]", "[!evidence]", "[!suspect]", "#confirmed", "#unverified", "#rumour"]) assert.ok(text.includes(k), k + " is shown");
    assert.ok(board.nodes.some((n) => n.type === "group") && board.nodes.some((n) => n.type === "file") && board.nodes.some((n) => /^[1-6]$/.test(n.color || "")), "groups, file cards and colours");
    const notes = fs.readdirSync(dir);
    for (const n of board.nodes.filter((x) => x.type === "file")) assert.ok(notes.includes(n.file.split("/").pop()), n.file + " exists in the showcase");
  });

  check("Live Preview: the cover line stays in flow and is centred by default", () => {
    const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
    assert.match(css, /\.is-live-preview:not\(\.azur-cover-landscape\) \.cm-editor \.cm-content > \.cm-line\.HyperMD-header-1 \+ \.cm-line:has\(> \.image-embed\)\s*\{\s*float: none;\s*width: auto;\s*margin: 0 !important;/);
    assert.match(css, /\.cm-line\.HyperMD-header-1 \+ \.cm-line > \.image-embed\s*\{[^}]+margin: 0 auto;/);
    const js = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/livePreviewCover: false/.test(js) && /azur-lp-no-float/.test(js), "setting and class");
  });

  // The world graph: the network, its layout, chains between two entries, filters.
  const wgEntries = () => {
    const q = (n, cat, fm) => ({ path: n + ".md", name: n, category: cat, type: "Encyclopedia", fm: fm || {} });
    return [
      q("Shah", "Character", { allies: ["[[Daiyta]]"], enemies: ["[[Fulcrum|the Fulcrum]]"], lovers: ["[[Itako]] 0210"], members: ["[[Chancellery]]"] }),
      q("Daiyta", "Character", { friends: ["[[Itako]]"] }),
      q("Itako", "Character", {}),
      q("Fulcrum", "Character", { parents: ["[[Many-Faced]]"] }),
      q("Many-Faced", "Character", {}),
      q("Chancellery", "Faction", { creators: ["[[Fulcrum]]"] }),
      q("Lonely", "Character", {}),
    ];
  };
  const wgResolve = (target) => (target.endsWith(".md") ? target : target + ".md");
  check("world graph: entries become nodes, relations become coloured edges", () => {
    const W = Lorebook.worldGraphHelpers;
    const g = W.buildWorldGraph(wgEntries(), wgResolve);
    assert.strictEqual(g.nodes.size, 7);
    const kinds = Object.fromEntries(g.edges.map((e) => [e.a.replace(".md", "") + ">" + e.b.replace(".md", ""), e.kind]));
    assert.strictEqual(kinds["Itako>Shah"], "romantic", "a lover is a romantic tie: " + JSON.stringify(kinds));
    assert.strictEqual(kinds["Fulcrum>Shah"], "enemies");
    assert.strictEqual(kinds["Chancellery>Shah"], "respect");
    assert.strictEqual(g.nodes.get("Lonely.md").degree, 0);
    assert.ok(g.edges.every((e) => e.a < e.b), "one edge per pair, ordered");
    // a pair tied twice keeps one line, with the strongest kind
    const twice = W.buildWorldGraph([{ path: "A.md", name: "A", category: "C", fm: { enemies: ["[[B]]"], friends: ["[[B]]"] } }, { path: "B.md", name: "B", category: "C", fm: {} }], wgResolve);
    assert.strictEqual(twice.edges.length, 1);
    assert.strictEqual(twice.edges[0].kind, "friends");
  });
  check("ownership links come from Items and appear in both directions with distinct labels", () => {
    const W = Lorebook.worldGraphHelpers, R = require("../src/relations-wheel").azurRelations.helpers;
    const entry = (name, category, owners) => ({ path: name + ".md", name, category, type: "Encyclopedia", fm: { category, owners } });
    const entries = [
      entry("Lantern", "Item", ["[[Ada]]", "[[Guild]]"]),
      entry("Ada", "Character", ["[[Guild]]"]),
      entry("Guild", "Faction"),
    ];
    const graph = W.buildWorldGraph(entries, wgResolve);
    const { edges } = W.filterGraph(graph);
    assert.strictEqual(edges.length, 2);
    assert.ok(edges.every((edge) => edge.kind === "ownership" && edge.ties[0].from === "Lantern.md"));
    const neighbors = (path) => edges.filter((edge) => edge.a === path || edge.b === path)
      .map((edge) => ({ edge, to: edge.a === path ? edge.b : edge.a }));
    const label = (path) => graph.nodes.get(path).name;
    assert.deepStrictEqual(W.groupCardRelationships("Lantern.md", neighbors("Lantern.md"), label).groups,
      [{ kind: "ownership", role: "owner", names: ["Ada", "Guild"] }]);
    assert.deepStrictEqual(W.groupCardRelationships("Ada.md", neighbors("Ada.md"), label).groups,
      [{ kind: "ownership", role: "owns", names: ["Lantern"] }]);
    assert.deepStrictEqual(W.filterGraph(graph, { hiddenKinds: new Set(["ownership"]) }).edges, []);
    const wheel = R.buildWheel("Ada.md", entries, { resolvePath: wgResolve });
    assert.deepStrictEqual(wheel.nodes.map((node) => [node.name, node.in]), [["Lantern", "ownership"]]);
    assert.deepStrictEqual(R.describeEdges("Ada", wheel.nodes[0]), ["Lantern is owned by Ada"]);
  });
  check("ownership periods follow the selected year and override the same owner's undated link", () => {
    const W = Lorebook.worldGraphHelpers, R = require("../src/relations-wheel").azurRelations.helpers;
    const entry = (name, category, fm) => ({ path: name + ".md", name, category, type: "Encyclopedia", fm });
    const entries = [
      entry("Lantern", "Item", { owners: ["[[Ada]]", "[[Ben]]"], relationship_periods: [
        "owners 0660..0680 [[Ada]]", "owners 0681.. [[Guild]]", "owners 0690..0695 [[Ada]]",
      ] }),
      entry("Ada", "Character", { relationship_periods: ["owners 0681.. [[Guild]]"] }),
      entry("Guild", "Faction", {}), entry("Ben", "Character", {}),
    ];
    const graph = W.buildWorldGraph(entries, wgResolve);
    assert.deepStrictEqual(W.yearSpan(graph), { min: 660, max: 695 });
    const ownersAt = (year) => W.filterGraph(graph, { year }).edges.map((edge) => edge.ties[0].to).sort();
    assert.deepStrictEqual(ownersAt(659), ["Ben.md"]);
    assert.deepStrictEqual(ownersAt(680), ["Ada.md", "Ben.md"]);
    assert.deepStrictEqual(ownersAt(681), ["Ben.md", "Guild.md"]);
    assert.deepStrictEqual(ownersAt(695), ["Ada.md", "Ben.md", "Guild.md"]);
    assert.deepStrictEqual(ownersAt(696), ["Ben.md", "Guild.md"]);
    const wheel = (year) => R.buildWheel("Guild.md", entries, { year, resolvePath: wgResolve });
    assert.deepStrictEqual(wheel(680).nodes, []);
    assert.deepStrictEqual(R.describeEdges("Guild", wheel(681).nodes[0]), ["Lantern is owned by Guild (from 0681)"]);
  });
  check("world graph: the layout is finite, deterministic and keeps cards apart", () => {
    const W = Lorebook.worldGraphHelpers;
    const lay = () => { const g = W.buildWorldGraph(wgEntries(), wgResolve); W.seedPositions(g); W.forceLayout(g); return g; };
    const g1 = lay(), g2 = lay();
    const list = Array.from(g1.nodes.values());
    assert.ok(list.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)), "finite");
    assert.deepStrictEqual(list.map((n) => [Math.round(n.x * 100), Math.round(n.y * 100)]), Array.from(g2.nodes.values()).map((n) => [Math.round(n.x * 100), Math.round(n.y * 100)]), "deterministic");
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const d = Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y);
      assert.ok(d > W.radiusOf(list[i]) + W.radiusOf(list[j]), list[i].name + " and " + list[j].name + " overlap at " + Math.round(d));
    }
    // a pinned card stays where it was put
    const g = W.buildWorldGraph(wgEntries(), wgResolve);
    W.seedPositions(g);
    const shah = g.nodes.get("Shah.md"); shah.x = 500; shah.y = -300; shah.fixed = true;
    W.forceLayout(g);
    assert.ok(shah.x === 500 && shah.y === -300, "pinned");
    // a bigger world lays out in good time
    const many = []; for (let i = 0; i < 300; i++) many.push({ path: "N" + i + ".md", name: "N" + i, category: i % 3 ? "Character" : "Faction", fm: { allies: ["[[N" + ((i * 7 + 1) % 300) + "]]"], enemies: ["[[N" + ((i * 11 + 3) % 300) + "]]"] } });
    const big = W.buildWorldGraph(many, wgResolve);
    const t0 = Date.now(); W.seedPositions(big); W.forceLayout(big);
    assert.ok(Date.now() - t0 < 4000, "300 entries took " + (Date.now() - t0) + " ms");
    assert.ok(Array.from(big.nodes.values()).every((n) => Number.isFinite(n.x)));
  });
  check("relationship matrix counts character pairs once and includes overlapping memberships", () => {
    const { buildRelationshipMatrix } = require("../src/relationship-matrix");
    const graph = Lorebook.worldGraphHelpers.buildWorldGraph([
      { path: "A.md", name: "A", category: "Character", fm: { friends: ["[[B]]"], members: ["[[Guild]]"], relationship_periods: ["members 0003..0006 [[Guild]]"] } },
      { path: "B.md", name: "B", category: "Character", fm: { friends: ["[[A]]"], members: ["[[Guild]]"], relationship_periods: ["members 0004..0007 [[Guild]]"] } },
      { path: "C.md", name: "C", category: "Character", fm: {} },
      { path: "Guild.md", name: "Guild", category: "Faction", fm: {} },
    ], wgResolve);
    const matrix = buildRelationshipMatrix(graph, { year: 5 });
    assert.equal(matrix.rows.length, 3);
    assert.equal(matrix.possible, 3);
    assert.equal(matrix.pairs.size, 1);
    assert.deepEqual([...matrix.pairs.values()][0].map(({ tone }) => tone), ["friend", "member"]);
    assert.equal(buildRelationshipMatrix(graph, { year: 5, group: "Guild.md" }).rows.length, 2);
    assert.deepEqual([...buildRelationshipMatrix(graph, { year: 3 }).pairs.values()][0].map(({ tone }) => tone), ["friend"]);
  });
  check("relationship matrix: ties between characters by kind, shared houses, order, counts and the gap counter", () => {
    const M = require("../src/relationship-matrix");
    const ch = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm });
    const g = Lorebook.worldGraphHelpers.buildWorldGraph([
      ch("A", { friends: ["[[B]]"], rivals: ["[[D]]"], mentors: ["[[C]]"] }),
      ch("B", { family: ["[[C]]"] }),
      ch("C", {}), ch("D", {}), ch("E", {}),
      { path: "Kraiz.md", name: "Kraiz", category: "House", fm: { members: ["[[A]]", "[[B]]", "[[E]]"] } },
      { path: "Guild.md", name: "Guild", category: "Faction", fm: { members: ["[[C]]", "[[D]]"] } },
    ], wgResolve);
    const ids = ["A.md", "B.md", "C.md", "D.md", "E.md"];
    const direct = M.directTies(g, ids);
    const kinds = (a, b, map = direct) => (map.get(M.pairKey(a, b)) || []).map((t) => t.kind).sort();
    assert.deepStrictEqual(kinds("A.md", "B.md"), ["friend"]);
    assert.deepStrictEqual(kinds("B.md", "A.md"), ["friend"], "a pair is the same either way round");
    assert.deepStrictEqual(kinds("A.md", "D.md"), ["rival"]);
    assert.deepStrictEqual(kinds("B.md", "C.md"), ["kin"]);
    assert.deepStrictEqual(kinds("A.md", "C.md"), ["teach"]);
    assert.strictEqual(M.tieWord(direct.get(M.pairKey("A.md", "C.md"))[0], "A.md"), "taught by");
    assert.strictEqual(M.tieWord(direct.get(M.pairKey("A.md", "C.md"))[0], "C.md"), "taught");
    assert.strictEqual(direct.has(M.pairKey("C.md", "E.md")), false, "no tie, no cell");
    // members of one house or faction are tied as members, and the cell is named for the group
    const groups = M.groupsOf(g);
    assert.deepStrictEqual([...groups.get("Kraiz.md").people].sort(), ["A.md", "B.md", "E.md"]);
    assert.strictEqual(groups.get("Kraiz.md").house, true);
    assert.strictEqual(groups.get("Guild.md").house, false);
    const shared = M.membershipTies(groups, ids);
    assert.deepStrictEqual(kinds("A.md", "E.md", shared), ["member"]);
    assert.strictEqual(shared.get(M.pairKey("A.md", "E.md"))[0].word, "Kraiz");
    assert.deepStrictEqual(kinds("A.md", "C.md", shared), []);
    // a cell takes the first kind that is switched on, and ghosts when every kind it has is off
    const both = [{ kind: "member" }, { kind: "friend" }];
    assert.deepStrictEqual(M.cellState(both, new Set()), { kind: "friend", ghost: false });
    assert.deepStrictEqual(M.cellState(both, new Set(["friend"])), { kind: "member", ghost: false });
    assert.deepStrictEqual(M.cellState(both, new Set(["friend", "member"])), { kind: "friend", ghost: true });
    assert.strictEqual(M.cellState([], new Set()), null);
    // the model: ordered by house, then faction, then name; people with neither come last
    const all = M.buildMatrix(g, { scope: "all" });
    assert.deepStrictEqual(all.people.map((p) => p.name), ["A", "B", "E", "C", "D"]);
    assert.deepStrictEqual(M.pairCounts(all), { tied: 7, total: 10 });
    assert.deepStrictEqual(M.topTied(all, 2).map((p) => [p.name, p.count]), [["A", 4], ["B", 3]]);
    const house = M.buildMatrix(g, { scope: "Kraiz.md" });
    assert.deepStrictEqual(house.people.map((p) => p.name), ["A", "B", "E"]);
    assert.strictEqual(house.capped, false);
    const top = M.buildMatrix(g, { scope: "top", top: 2 });
    assert.strictEqual(top.people.length, 2);
    assert.strictEqual(top.total, 5);
    assert.strictEqual(M.buildMatrix(g, { scope: "all", max: 3 }).capped, true);
    assert.deepStrictEqual(all.groups.map((x) => x.label), ["Kraiz (3)", "Guild (2)"]);
    assert.strictEqual(M.buildMatrix(g, { scope: "nobody.md" }).scope, "top", "an unknown group falls back to the most tied");
    // years come from dated periods, else from an old-style marriage
    assert.strictEqual(M.tieYear({ periods: [{ from: "0201", to: null }, { from: "0190-02-03", to: null }] }), 190);
    assert.strictEqual(M.tieYear({ legacySpans: [{ s: 176, e: null }] }), 176);
    assert.strictEqual(M.tieYear({}), null);
    // adding a tie writes friends on both notes, a teacher only on the student's
    assert.deepStrictEqual(M.planTie("friend", "A.md", "B.md").map((s) => [s.source, s.target, s.key]), [["A.md", "B.md", "friends"], ["B.md", "A.md", "friends"]]);
    assert.deepStrictEqual(M.planTie("teach", "A.md", "B.md", "ab").map((s) => [s.source, s.target, s.key]), [["B.md", "A.md", "mentors"]]);
    assert.deepStrictEqual(M.planTie("teach", "A.md", "B.md", "ba").map((s) => [s.source, s.target, s.key]), [["A.md", "B.md", "mentors"]]);
    assert.deepStrictEqual(M.planTie("member", "A.md", "B.md"), []);
    assert.deepStrictEqual(M.planTie("heart", "A.md", "A.md"), []);
  });
  check("relationship matrix: a tie is added to the note text and taken back, leaving the rest as it was", () => {
    const M = require("../src/relationship-matrix");
    const resolve = (target) => target + ".md";
    const text = ["---", "type: Encyclopedia", "category: Character", "friends:", '  - "[[B]]"', "updated: 2026-01-01T00:00", "---", "", "# A", ""].join("\n");
    assert.strictEqual(M.linkTo("C.md", "A.md", resolve), "[[C]]");
    assert.strictEqual(M.linkTo("Folk/C.md", "A.md", resolve), "[[Folk/C]]", "a name that does not find the note is written with its folder");
    const opts = { key: "friends", link: "[[C]]", targetPath: "C.md", sourcePath: "A.md", resolve, now: "2026-02-02T10:00" };
    const added = M.addTieToText(text, opts);
    assert.ok(added.includes('  - "[[B]]"\n  - "[[C]]"'), added);
    assert.ok(added.includes("updated: 2026-02-02T10:00") && added.endsWith("# A\n"));
    assert.strictEqual(M.addTieToText(added, opts), null, "no second copy");
    const fresh = M.addTieToText(text, { ...opts, key: "rivals", link: "[[D]]", targetPath: "D.md" });
    assert.ok(fresh.includes('rivals:\n  - "[[D]]"') && fresh.includes('  - "[[B]]"'));
    assert.strictEqual(M.removeTieFromText(added, { key: "friends", link: "[[C]]", now: "2026-01-01T00:00" }), text);
    assert.strictEqual(M.removeTieFromText(text, { key: "friends", link: "[[C]]", now: "x" }), null);
    assert.ok(M.removeTieFromText(text, { key: "friends", link: "[[B]]", now: "x" }).includes("friends: []"));
  });
  check("relationship matrix: the dated model and the undated one read the same ties, and both sets of helpers are public", () => {
    const M = require("../src/relationship-matrix");
    for (const name of ["azurRelationshipMatrix", "buildRelationshipMatrix", "writeMatrixRelationship", "directTies", "linkTo", "addTieToText", "removeTieFromText", "buildMatrix", "planTie", "cellState", "topTied", "pairCounts", "tieWord", "tieYear", "groupsOf", "membershipTies", "orderPeople", "sortedPairTies", "pairKey"]) {
      assert.strictEqual(typeof M[name], "function", name + " is exported");
    }
    assert.deepStrictEqual(M.KINDS.map((k) => k.id), ["heart", "kin", "teach", "friend", "rival", "enemy", "member"]);
    assert.deepStrictEqual(M.KINDS.filter((k) => k.add).map((k) => [k.id, k.add.key, k.add.mirror]), [["heart", "partners", true], ["kin", "family", true], ["teach", "mentors", false], ["friend", "friends", true], ["rival", "rivals", true], ["enemy", "enemies", true]]);
    assert.ok(M.KIND_TONES.other && M.KIND_TONES.member, "the dated view's tones are kept");
    const ch = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm });
    const g = Lorebook.worldGraphHelpers.buildWorldGraph([
      ch("A", { friends: ["[[B]]"], rivals: ["[[D]]"], mentors: ["[[C]]"], respect: ["[[E]]"] }),
      ch("B", { family: ["[[C]]"] }), ch("C"), ch("D"), ch("E"),
      { path: "Kraiz.md", name: "Kraiz", category: "House", fm: { members: ["[[A]]", "[[B]]", "[[E]]"] } },
    ], wgResolve);
    const dated = M.buildRelationshipMatrix(g, { limit: 100 });
    const plain = M.buildMatrix(g, { scope: "all" });
    assert.strictEqual(dated.rows.length, plain.people.length);
    // the undated helpers draw seven kinds; the dated view also draws what falls under Other (respect), and the same pairs are tied
    assert.deepStrictEqual([...dated.pairs.keys()].map((k) => JSON.parse(k).join("|")).sort(), [...plain.pairs.keys()].map((k) => k.replace(" ", "|")).sort());
    assert.deepStrictEqual(dated.pairs.get(JSON.stringify(["A.md", "E.md"])).map((t) => t.tone), ["member", "other"]);
    assert.deepStrictEqual(plain.pairs.get(M.pairKey("A.md", "E.md")).map((t) => t.kind), ["member"]);
    assert.deepStrictEqual(dated.top.map((n) => n.name).slice(0, 2), ["A", "B"]);
  });
  {
    // a vault of three notes in memory, to see exactly what the matrix writes
    const M = require("../src/relationship-matrix");
    const acheck = async (name, fn) => {
      try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e && e.message)); process.exitCode = 1; }
    };
    const note = (name, extra = [], author = null) => ["---", "type: Encyclopedia", "category: Character", ...(author ? ["author: " + author] : []), ...extra, "updated: 2026-01-01T00:00", "---", "", "# " + name, ""].join("\n");
    const makeApp = (texts) => {
      const files = new Map(Object.keys(texts).map((p) => [p, Object.assign(new TFile(p), { extension: "md" })]));
      const frontmatter = (p) => require("../src/frontmatter").readFrontmatter(texts[p]);
      return {
        texts,
        vault: {
          getAbstractFileByPath: (p) => files.get(p) || null,
          read: async (f) => texts[f.path],
          process: async (f, fn) => { texts[f.path] = fn(texts[f.path]); },
        },
        metadataCache: {
          getFirstLinkpathDest: (target) => files.get(target + ".md") || [...files.values()].find((f) => f.basename === target.split("/").pop()) || null,
          getFileCache: (f) => ({ frontmatter: frontmatter(f.path) }),
        },
      };
    };
    // the Record under the properties is rebuilt by the write; the properties are what has to come back
    const bare = (text) => text.split("\n> [!azur-auto]")[0].replace(/updated: .*\n/, "").trimEnd();
    await acheck("relationship matrix: a tie is written with the plain name, a teacher only on the student's note, and the undo restores the notes", async () => {
      const app = makeApp({ "Folk/A.md": note("A"), "Folk/B.md": note("B", ["friends:", '  - "[[A]]"']), "Folk/C.md": note("C") });
      const before = { ...app.texts };
      await M.writeMatrixRelationship(app, "Folk/A.md", "Folk/C.md", "rivals");
      for (const [p, other] of [["Folk/A.md", "C"], ["Folk/C.md", "A"]]) {
        assert.ok(app.texts[p].includes('rivals:\n  - "[[' + other + ']]"'), app.texts[p]);
        assert.ok(!/updated: 2026-01-01/.test(app.texts[p]) && /updated: \d{4}-\d\d-\d\dT\d\d:\d\d\n/.test(app.texts[p]), "updated is stamped like the entry editor writes it");
      }
      assert.strictEqual(app.texts["Folk/B.md"], before["Folk/B.md"], "other notes are left alone");
      await assert.rejects(() => M.writeMatrixRelationship(app, "Folk/A.md", "Folk/C.md", "rivals"), /already exists/);
      await M.writeMatrixRelationship(app, "Folk/A.md", "Folk/C.md", "rivals", { remove: true });
      assert.strictEqual(bare(app.texts["Folk/A.md"]), bare(before["Folk/A.md"]), "the tie is taken back and the note is as it was");
      assert.strictEqual(bare(app.texts["Folk/C.md"]), bare(before["Folk/C.md"]));
      // a teacher is written on the student's note only: A is taught by C
      await M.writeMatrixRelationship(app, "Folk/A.md", "Folk/C.md", "mentors");
      assert.ok(app.texts["Folk/A.md"].includes('mentors:\n  - "[[C]]"'));
      assert.strictEqual(bare(app.texts["Folk/C.md"]), bare(before["Folk/C.md"]), "the teacher's note is not touched");
      await M.writeMatrixRelationship(app, "Folk/A.md", "Folk/C.md", "mentors", { remove: true });
      assert.ok(!app.texts["Folk/A.md"].includes("mentors"));
      // a tie that was written by hand with a date is not the matrix's to remove
      app.texts["Folk/A.md"] = note("A", ["friends:", '  - "[[B]]"', "relationship_periods:", '  - "friends 0001..0002 [[B]]"']);
      app.texts["Folk/B.md"] = note("B", ["friends:", '  - "[[A]]"']);
      await assert.rejects(() => M.writeMatrixRelationship(app, "Folk/A.md", "Folk/B.md", "friends", { remove: true }), /has changed/);
    });
    await acheck("relationship matrix: a tie is refused between notes the viewer may not change, in different audiences, or out of scope, and a failed second write is rolled back", async () => {
      const PRIV = require("../src/privacy-model").AZUR_PRIVACY;
      const was = PRIV.viewer;
      try {
        const app = makeApp({ "A.md": note("A"), "B.md": note("B", ["visible_to:", "  - Cleo"], "Zed"), "C.md": note("C") });
        await assert.rejects(() => M.writeMatrixRelationship(app, "A.md", "B.md", "friends"), /different audiences/);
        await assert.rejects(() => M.writeMatrixRelationship(app, "A.md", "C.md", "friends", { inScope: (p) => p !== "C.md" }), /visible characters in the same world/);
        await assert.rejects(() => M.writeMatrixRelationship(app, "A.md", "C.md", "respect"), /visible characters in the same world/, "only the kinds the matrix offers are written");
        PRIV.viewer = "Cleo";
        app.texts["D.md"] = note("D", [], "Zed"); app.texts["A.md"] = note("A", [], "Cleo");
        const again = makeApp({ "A.md": app.texts["A.md"], "D.md": app.texts["D.md"] });
        await assert.rejects(() => M.writeMatrixRelationship(again, "A.md", "D.md", "friends"), /editable and visible/);
        // the second note changes under the first write: the first is put back
        PRIV.viewer = "";
        const racy = makeApp({ "A.md": note("A"), "C.md": note("C") });
        const was2 = racy.vault.process;
        racy.vault.process = async (f, fn) => { if (f.path === "C.md" && racy.texts["C.md"].includes("friends")) return was2(f, fn); if (f.path === "C.md") { racy.texts["C.md"] += "typed meanwhile\n"; } return was2(f, fn); };
        const original = racy.texts["A.md"];
        await assert.rejects(() => M.writeMatrixRelationship(racy, "A.md", "C.md", "friends"), /changed while saving/);
        assert.strictEqual(racy.texts["A.md"], original, "the first note is put back");
      } finally { PRIV.viewer = was; }
    });
  }
  check("shared focus publishes, pauses, catches up and unsubscribes", () => {
    const { createSharedFocus } = require("../src/shared-focus");
    const states = [], selections = [];
    const focus = createSharedFocus({ onLinkedChange: (linked) => states.push(linked) });
    const unsubscribe = focus.subscribe((selection) => {
      selections.push(selection);
      assert.equal(focus.set("Loop.md", "listener"), false);
    });
    assert.equal(focus.set("A.md", "local"), true);
    focus.setLinked(false);
    assert.equal(focus.set("B.md", "timeline"), false);
    assert.deepEqual(focus.get(), { path: "B.md", source: "timeline" });
    focus.setLinked(true);
    unsubscribe();
    focus.set("C.md", "world");
    assert.deepEqual(states, [false, true]);
    assert.deepEqual(selections, [{ path: "A.md", source: "local" }, { path: "B.md", source: "link" }]);
  });
  check("character life: the selected year changes portraits, ties and faction memberships", () => {
    const { lifeModel, portraitForYear, tiesInYear, factionsInYear, stepYear } = require("../src/life-of");
    const graph = Lorebook.worldGraphHelpers.buildWorldGraph([
      { path: "A.md", name: "A", category: "Character", fm: {
        start: "0000", friends: ["[[B]]"], enemies: ["[[B]]"], members: ["[[Guild]]"],
        relationship_periods: ["friends 0002..0004 [[B]]", "enemies 0005.. [[B]]", "members 0003..0006 [[Guild]]"],
        dated_images: ["0003..0004 [[Young.png]]", "0005-01-01.. [[Older.png]]"],
      } },
      { path: "B.md", name: "B", category: "Character", fm: {} },
      { path: "Guild.md", name: "Guild", category: "Faction", fm: {} },
    ], wgResolve);
    const life = lifeModel(graph, "A.md");
    assert.equal(life.minYear, 0);
    assert.equal(stepYear(life.events, 0, 1), 2);
    assert.equal(portraitForYear(life.fm, 2).image, "");
    assert.equal(portraitForYear(life.fm, 4).image, "[[Young.png]]");
    assert.equal(portraitForYear(life.fm, 5).image, "[[Older.png]]");
    assert.equal(tiesInYear(life, 3)[0].chip, "friends");
    assert.equal(tiesInYear(life, 5)[0].chip, "enemy");
    assert.deepEqual(factionsInYear(life, 2), []);
    assert.equal(factionsInYear(life, 6)[0].name, "Guild");
    assert.deepEqual(factionsInYear(life, 7), []);
    assert.equal(lifeModel(graph, "Guild.md"), null);
  });
  check("life of: events, ties, factions, role and portrait follow the year, and only from what the notes date", () => {
    const L = require("../src/life-of");
    const g = Lorebook.worldGraphHelpers.buildWorldGraph([
      { path: "Shah.md", name: "Shah", category: "Character", fm: { category: "Character", start: 2, spouses: ["[[Alice]] m. 0660"], children: ["[[Cass]]"],
        relationship_periods: ["friends 0611..0664 [[Staisy]]", "rivals 0665..0674 [[Staisy]]", "enemies 0675.. [[Staisy]]"],
        faction_roles: ["0650..0674 [[Chancellery]]: Ghost", "0679.. [[Walk]]: Ghost"],
        dated_images: ["0599..0649 [[young.png]] Pupil", "0650.. [[ghost.png]]"], cover_image: "[[cover.png]]" } },
      { path: "Staisy.md", name: "Staisy", category: "Character", fm: { category: "Character", cover_image: "[[staisy.png]]", dated_images: ["0700.. [[old.png]]"] } },
      { path: "Alice.md", name: "Alice", category: "Character", fm: { category: "Character" } },
      { path: "Cass.md", name: "Cass", category: "Character", fm: { category: "Character", start: 700 } },
      { path: "Chancellery.md", name: "Chancellery", category: "Faction", fm: { category: "Faction", type: "Encyclopedia" } },
      { path: "Walk.md", name: "Walk", category: "Faction", fm: { category: "Faction", membership_log: ["joined 0679 [[Shah]]"] } },
    ], wgResolve);
    const m = L.lifeModel(g, "Shah.md", { resolve: wgResolve });
    assert.ok(m && m.name === "Shah");
    assert.deepStrictEqual(m.events.map((e) => e.year), m.events.map((e) => e.year).slice().sort((a, b) => a - b), "events are in order");
    assert.strictEqual(m.events[0].kind, "Born");
    assert.deepStrictEqual([m.minYear, m.maxYear], [2, 679]);
    const kinds = (y) => m.events.filter((e) => e.year === y).map((e) => e.kind);
    assert.ok(kinds(611).includes("Friend") && kinds(665).includes("Rival") && kinds(675).includes("Enemy") && kinds(660).includes("Married"));
    assert.ok(kinds(650).includes("Joined") && kinds(674).includes("Left") && kinds(679).includes("Joined"));
    assert.ok(kinds(599).includes("Portrait") && kinds(650).includes("Portrait"));
    // the kind of a tie changes with the year
    const chip = (y) => (L.tiesInYear(m, y).find((t) => t.name === "Staisy") || {}).chip;
    assert.deepStrictEqual([chip(610), chip(611), chip(665), chip(675), chip(700)], [undefined, "friends", "rival", "enemy", "enemy"]);
    assert.ok(L.tiesInYear(m, 659).every((t) => t.name !== "Alice") && L.tiesInYear(m, 660).some((t) => t.name === "Alice"));
    // factions and the role
    assert.deepStrictEqual(L.factionsInYear(m, 660).map((f) => f.name), ["Chancellery"]);
    assert.deepStrictEqual(L.factionsInYear(m, 676).map((f) => f.name), []);
    assert.deepStrictEqual(L.factionsInYear(m, 679).map((f) => f.name), ["Walk"]);
    assert.strictEqual(L.roleInYear(m, 660), "Ghost of Chancellery");
    assert.strictEqual(L.roleInYear(m, 676), "");
    assert.match(L.roleInYear(m, 1), /^Before birth/);
    // the portrait is the latest dated one not after the year; none before the first, and the cover only when nothing is dated
    assert.deepStrictEqual([599, 640, 650, 679].map((y) => L.portraitForYear(m.fm, y).image), ["[[young.png]]", "[[young.png]]", "[[ghost.png]]", "[[ghost.png]]"]);
    assert.strictEqual(L.portraitForYear(m.fm, 100).image, "");
    assert.match(L.portraitForYear(m.fm, 100).caption, /^Nothing dated before 599/);
    assert.strictEqual(L.portraitForYear({ cover_image: "[[c.png]]" }, 100).image, "[[c.png]]");
    assert.strictEqual(L.portraitForYear({}, 100).image, "");
    // the event in force and the steps between events
    assert.strictEqual(L.activeEvent(m.events, 1), -1);
    assert.strictEqual(m.events[L.activeEvent(m.events, 670)].year, 665);
    assert.strictEqual(L.stepYear(m.events, 670, -1), 665);
    assert.strictEqual(L.stepYear(m.events, 670, 1), 674);
    assert.strictEqual(L.stepYear(m.events, 2, -1), 2);
    assert.strictEqual(L.stepYear(m.events, 679, 1), 679);
    // the gantt: bars lie inside the axis, the open one is marked
    const lane = m.lanes.find((l) => l.name === "Walk");
    const bars = L.laneBars(m, lane);
    assert.ok(bars.every((b) => b.left >= 0 && b.left + b.width <= 100.0001) && bars[0].open);
    assert.ok(L.yearFraction(m, 2) === 0 && L.yearFraction(m, 679) === 1);
    // a character with nothing dated degrades to an empty life, not an invented one
    const bare = L.lifeModel(Lorebook.worldGraphHelpers.buildWorldGraph([{ path: "X.md", name: "X", category: "Character", fm: { category: "Character" } }], wgResolve), "X.md");
    assert.deepStrictEqual([bare.events.length, bare.minYear, bare.ties.length, bare.lanes.length], [0, null, 0, 0]);
    assert.strictEqual(L.lifeModel(g, "Nobody.md"), null);
    assert.deepStrictEqual(L.mergeSpans([{ s: 1, e: 5 }, { s: 6, e: 9 }, { s: 20, e: 30 }]), [{ s: 1, e: 9 }, { s: 20, e: 30 }]);
  });
  check("item provenance: the chain of hands, its gaps, the holder in a year and what is hidden", () => {
    const P = require("../src/provenance");
    const PRIV = require("../src/privacy-model").AZUR_PRIVACY;
    const entry = (name, category, fm) => ({ path: name + ".md", name, category, type: "Encyclopedia", fm });
    const people = () => [
      entry("Shah", "Character", { items: ["[[Mask]]"] }), entry("Staisy", "Character", {}), entry("Cass", "Character", {}),
      entry("Secret", "Character", { author: "Zed", visible_to: [] }),
    ];
    const mask = entry("Mask", "Item", {
      start: "0540", owners: ["[[Many]]", "[[Shah]] a gift", "[[Staisy]] stolen", "[[Cass]]", "[[Nobody]]"],
      relationship_periods: ["owners 0540..0650 [[Many]]", "owners 0650..0675 [[Shah]]", "owners 0675..0678 [[Staisy]]", "owners 0681.. [[Cass]]"],
    });
    const many = entry("Many", "Character", {});
    const graph = Lorebook.worldGraphHelpers.buildWorldGraph([mask, many, ...people().slice(0, 3)], wgResolve);
    const m = P.provenanceModel(graph, "Mask.md", { resolve: wgResolve });
    assert.deepStrictEqual(m.segments.map((s) => s.kind + ":" + s.name), ["hand:Many", "hand:Shah", "hand:Staisy", "gap:Unknown hands", "hand:Cass"]);
    assert.deepStrictEqual(m.gaps, ["678 to 681"], "a gap is time nobody holds it");
    assert.deepStrictEqual([m.minYear, m.maxYear, m.people, m.made], [540, 681, 4, "0540"]);
    assert.deepStrictEqual(m.undated, [], "an owner that is not in the graph is not listed");
    // how: words after the link, else origin, found after a gap, passed on
    assert.deepStrictEqual(m.segments.map((s) => s.how.key), ["origin", "gift", "theft", "lost", "found"]);
    assert.deepStrictEqual(m.segments.map((s) => s.how.said), [false, true, true, false, false]);
    assert.deepStrictEqual(m.segments.map((s) => s.written), [true, true, true, false, true]);
    assert.strictEqual(m.segments[1].note.also, "Shah", "Shah lists the item, so the hand-over shows on both pages");
    assert.strictEqual(m.segments[2].note.also, "");
    // who held it, and where the year falls
    assert.strictEqual(P.holderAtYear(m, 649).hand.name, "Many");
    assert.strictEqual(P.holderAtYear(m, 650).hand.name, "Shah", "the year of a hand-over belongs to the new hand");
    assert.strictEqual(P.holderAtYear(m, 679).hand, null);
    assert.strictEqual(P.holderAtYear(m, 679).segment.kind, "gap");
    assert.strictEqual(P.holderAtYear(m, 700).hand.name, "Cass", "a hand with no end holds it still");
    assert.strictEqual(P.holderAtYear(m, 500), null);
    assert.ok(P.yearFraction(m, 540) === 0 && P.yearFraction(m, 650) === 1 / 5 && P.yearFraction(m, 681) === 4 / 5);
    assert.deepStrictEqual(P.axisMarks(m).map((x) => x.text), ["540", "650", "675", "678", "681", "now"]);
    assert.strictEqual(P.stepYear(m, 650, 1), 675);
    assert.strictEqual(P.stepYear(m, 650, -1), 540);
    const rows = P.ledgerRows(m);
    assert.deepStrictEqual(rows.map((r) => [r.year, r.from, r.to]), [[540, "(made)", "Many"], [650, "Many", "Shah"], [675, "Shah", "Staisy"], [678, "Staisy", "Unknown hands"], [681, "Unknown hands", "Cass"]]);
    assert.deepStrictEqual(P.ownedItems(graph), [{ id: "Mask.md", name: "Mask" }]);
    assert.strictEqual(P.howFromWords("taken from her rooms"), "");
    assert.strictEqual(P.howFromWords("Won at cards"), "won");
    // a hand with no end ends where the next begins; an owner with no dates is listed apart; years overlapping at a hand-over are no gap
    const loose = entry("Ring", "Item", { owners: ["[[Shah]]", "[[Staisy]]", "[[Cass]]"], relationship_periods: ["owners 0655.. [[Shah]]", "owners 0660..0670 [[Staisy]]"] });
    const g2 = Lorebook.worldGraphHelpers.buildWorldGraph([loose, ...people().slice(0, 3)], wgResolve);
    const r = P.provenanceModel(g2, "Ring.md", { now: 680 });
    assert.deepStrictEqual(r.segments.map((s) => s.kind + ":" + s.name + ":" + s.label), ["hand:Shah:655 to 660", "hand:Staisy:660 to 670", "gap:Unknown hands:since 670"]);
    assert.deepStrictEqual(r.undated.map((u) => u.name), ["Cass"]);
    assert.strictEqual(P.holderAtYear(r, 660).hand.name, "Staisy");
    assert.strictEqual(P.holderAtYear(r, 659).hand.name, "Shah");
    assert.strictEqual(P.holderAtYear(r, 675).segment.kind, "gap");
    // only-undated and non-items give no chain, or none at all
    const bare = P.provenanceModel(Lorebook.worldGraphHelpers.buildWorldGraph([entry("Bowl", "Item", { owners: ["[[Shah]]"] }), ...people().slice(0, 1)], wgResolve), "Bowl.md");
    assert.deepStrictEqual([bare.segments.length, bare.minYear, bare.undated.length], [0, null, 1]);
    assert.strictEqual(P.provenanceModel(graph, "Shah.md"), null);
    // privacy: a hidden item gives nothing, and a hidden hand is time nobody is known to hold it, never a name
    const was = PRIV.viewer;
    try {
      const hand = entry("Bell", "Item", { owners: ["[[Shah]]", "[[Secret]]", "[[Cass]]"], relationship_periods: ["owners 0600..0610 [[Shah]]", "owners 0610..0620 [[Secret]]", "owners 0630.. [[Cass]]"] });
      const all = [hand, ...people()];
      PRIV.viewer = "Cleo";
      const seen = all.filter((e) => require("../src/privacy-model").azurFmVisible(e.fm));
      assert.ok(!seen.some((e) => e.name === "Secret"));
      const pm = P.provenanceModel(Lorebook.worldGraphHelpers.buildWorldGraph(seen, wgResolve), "Bell.md");
      assert.ok(!JSON.stringify(pm.segments.map((s) => [s.name, s.label, s.note])).includes("Secret"));
      assert.deepStrictEqual(pm.segments.map((s) => s.name), ["Shah", "Unknown hands", "Cass"]);
      // even a graph that was handed a hidden entry never names it
      const leaky = P.provenanceModel(Lorebook.worldGraphHelpers.buildWorldGraph(all, wgResolve), "Bell.md");
      assert.ok(!leaky.segments.some((s) => s.name === "Secret") && leaky.hands.every((h) => h.name !== "Secret"));
      assert.strictEqual(P.provenanceModel(Lorebook.worldGraphHelpers.buildWorldGraph([entry("Hidden", "Item", { author: "Zed", visible_to: [], owners: ["[[Shah]]"] }), ...people()], wgResolve), "Hidden.md"), null);
    } finally { PRIV.viewer = was; }
  });
  check("local graph: shows ties within two steps of the entry in focus, and never further", () => {
    const { localLayout, defaultFocus } = require("../src/local-graph");
    const g = Lorebook.worldGraphHelpers.buildWorldGraph([
      { path: "A.md", name: "A", fm: { friends: ["[[B]]", "[[C]]"] } },
      { path: "B.md", name: "B", fm: { enemies: ["[[D]]"] } },
      { path: "C.md", name: "C", fm: { family: ["[[A]]"] } },
      { path: "D.md", name: "D", fm: { friends: ["[[E]]"] } },
      { path: "E.md", name: "E" },
    ], wgResolve);
    const ids = (l, tier) => l.nodes.filter((p) => p.tier === tier).map((p) => p.id.replace(".md", "")).sort();
    const two = localLayout(g, "A.md", { reach: 2 });
    assert.deepStrictEqual(ids(two, "centre"), ["A"]);
    assert.deepStrictEqual(ids(two, "ring1"), ["B", "C"]);
    assert.deepStrictEqual(ids(two, "ring2"), ["D"]);
    assert.ok(!two.nodes.some((p) => p.id === "E.md"), "three steps away is not shown");
    assert.ok(two.edges.every(({ edge }) => two.nodes.some((p) => p.id === edge.a) && two.nodes.some((p) => p.id === edge.b)));
    assert.deepStrictEqual(ids(localLayout(g, "A.md", { reach: 1 }), "ring2"), []);
    const moved = localLayout(g, "D.md", { reach: 2 });
    assert.deepStrictEqual(ids(moved, "ring1"), ["B", "E"]);
    assert.deepStrictEqual(ids(moved, "ring2"), ["A"]);
    assert.ok(moved.nodes.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
    assert.strictEqual(defaultFocus(g, "C.md"), "C.md");
  });
  check("local graph: pure helpers for hover, change detection, portraits and the frame loop", () => {
    const H = require("../src/local-graph").azurLocalGraph.helpers;
    const g = Lorebook.worldGraphHelpers.buildWorldGraph([
      { path: "A.md", name: "A", fm: { friends: ["[[B]]", "[[C]]"] } },
      { path: "B.md", name: "B", fm: { enemies: ["[[D]]"] } },
      { path: "C.md", name: "C" }, { path: "D.md", name: "D" }, { path: "E.md", name: "E" },
    ], wgResolve);
    assert.deepStrictEqual([...H.neighbourSet(g, "A.md")].sort(), ["A.md", "B.md", "C.md"]);
    assert.deepStrictEqual([...H.neighbourSet(g, "E.md")], ["E.md"]);
    assert.deepStrictEqual([...H.neighbourSet(g, "missing.md")], ["missing.md"]);
    // what the graph reads from a note: its front matter, not where the block sits
    const sig = H.fmSignature;
    assert.strictEqual(sig({ type: "Encyclopedia", friends: ["[[B]]"], position: { start: 1 } }), sig({ type: "Encyclopedia", friends: ["[[B]]"], position: { start: 9 } }));
    assert.notStrictEqual(sig({ type: "Encyclopedia", friends: ["[[B]]"] }), sig({ type: "Encyclopedia", friends: ["[[B]]", "[[C]]"] }));
    const cyclic = {}; cyclic.me = cyclic;
    assert.strictEqual(sig(cyclic), "", "a front matter that cannot be written out always counts as changed");
    assert.ok(H.changeMatters(sig(cyclic), sig(cyclic)));
    const all = () => true;
    const fm = { type: "Encyclopedia", category: "Character", friends: ["[[B]]"] };
    const entry = H.entrySignature("A.md", fm, all);
    assert.ok(entry && H.entrySignature("A.md", { type: "not an entry type" }, all) === null);
    assert.strictEqual(H.entrySignature("A.md", fm, () => false), null, "a note outside the world is not part of the picture");
    assert.ok(!H.changeMatters(entry, H.entrySignature("A.md", { ...fm }, all)), "typing in the body changes nothing the graph reads");
    assert.ok(!H.changeMatters(null, null) && !H.changeMatters(undefined, null), "a note that is no entry and was none is of no interest");
    assert.ok(H.changeMatters(entry, H.entrySignature("A.md", { ...fm, friends: ["[[C]]"] }, all)), "a tie that changed");
    assert.ok(H.changeMatters(undefined, entry) && H.changeMatters(entry, null), "a note that joins or leaves the world");
    // which portraits a freshly measured picture can change
    const rec = (imageKey, dated) => ({ imageKey, dated });
    assert.ok(H.portraitNeedsRedraw(rec("a.png"), new Set(["a.png"])));
    assert.ok(!H.portraitNeedsRedraw(rec("a.png"), new Set(["b.png"])));
    assert.ok(!H.portraitNeedsRedraw(rec(""), new Set(["a.png"])) && !H.portraitNeedsRedraw(rec(""), new Set(["*"])), "an initial letter never changes");
    assert.ok(H.portraitNeedsRedraw(rec("a.png"), new Set(["*"])) && H.portraitNeedsRedraw(rec("", true), new Set(["b.png"])));
    assert.ok(!H.portraitNeedsRedraw(rec("a.png", true), new Set()));
    // the thread geometry is the one the frame loop always drew
    const a = { x: 10, y: -20, dx: 1.5, dy: -0.5, s: 1.2 }, b = { x: 160, y: 90, dx: -2, dy: 1, s: 0.86 };
    const t = 12.3, sway = 0.7, bend = 0.31, ph = 2.2, along = 0.45;
    const x1 = a.x + a.dx, y1 = a.y + a.dy, x2 = b.x + b.dx, y2 = b.y + b.dy, dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    const bow = (bend * 0.16 + Math.sin(t * 0.5 + ph) * 0.02 * sway) * len;
    const cx = (x1 + x2) / 2 + (-dy / len) * bow, cy = (y1 + y2) / 2 + (dx / len) * bow;
    const ua = Math.hypot(cx - x1, cy - y1), ub = Math.hypot(cx - x2, cy - y2), ra = 28 * a.s + 6, rb = 28 * b.s + 6;
    const sx = x1 + (cx - x1) / ua * ra, sy = y1 + (cy - y1) / ua * ra, ex = x2 + (cx - x2) / ub * rb, ey = y2 + (cy - y2) / ub * rb;
    const u = 1 - along;
    const geo = H.threadGeometry(a, b, bend, ph, t, sway, along, {});
    for (const [k, v] of Object.entries({ sx, sy, cx, cy, ex, ey, lx: u * u * sx + 2 * u * along * cx + along * along * ex, ly: u * u * sy + 2 * u * along * cy + along * along * ey })) assert.ok(Math.abs(geo[k] - v) < 1e-9, k);
    assert.ok(Number.isFinite(H.threadGeometry({ x: 0, y: 0, dx: 0, dy: 0, s: 1 }, { x: 0, y: 0, dx: 0, dy: 0, s: 1 }, 0, 0, 0, 0, 0.5).lx), "two portraits in one place stay finite");
    // a value that has come near its target lands on it, so a resting picture asks for no more frames
    assert.strictEqual(H.approach(0, 10, 1, 0.01), 10);
    assert.strictEqual(H.approach(9.995, 10, 0.1, 0.01), 10);
    assert.ok(H.approach(0, 10, 0.3, 0.01) === 3);
    let v = 100; for (let i = 0; i < 200 && v !== 0; i++) v = H.approach(v, 0, 0.1, 0.01);
    assert.strictEqual(v, 0);
  });
  // The Local graph view itself, with a very small stand-in for the page: the frame loop rests when nothing moves or
  // the leaf is out of sight, the world is not built again for a change that does not touch it, and opening, closing and
  // moving about add no listeners that stay behind.
  {
    class E {
      constructor(tag) {
        this.tag = tag; this.children = []; this.attrs = {}; this.classes = new Set(); this.style = { setProperty() {} }; this.listeners = {};
        this.isConnected = true; this.clientWidth = 800; this.clientHeight = 600; this.text = ""; this.sets = 0; this.hidden = false; this.disabled = false;
        const me = this;
        this.classList = { add: (...c) => c.forEach((x) => me.classes.add(x)), remove: (...c) => c.forEach((x) => me.classes.delete(x)), contains: (c) => me.classes.has(c),
          toggle: (c, on) => { if (on === undefined ? !me.classes.has(c) : on) me.classes.add(c); else me.classes.delete(c); } };
      }
      createEl(tag, o = {}) { const e = new E(tag); String(o.cls || "").split(/\s+/).filter(Boolean).forEach((c) => e.classes.add(c)); e.text = o.text === undefined ? "" : String(o.text); Object.assign(e.attrs, o.attr || {}); return this.appendChild(e); }
      createDiv(o) { return this.createEl("div", o); } createSpan(o) { return this.createEl("span", o); }
      appendChild(e) { e.parent = this; this.children.push(e); return e; }
      prepend(e) { this.children.unshift(e); }
      replaceChildren(...c) { this.children = c; }
      remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); }
      empty() { this.children = []; }
      addClass(...c) { c.forEach((x) => this.classes.add(x)); } removeClass(...c) { c.forEach((x) => this.classes.delete(x)); }
      toggleClass(c, on) { this.classList.toggle(c, on); }
      setAttribute(k, v) { this.sets++; this.attrs[k] = String(v); }
      setText(t) { this.text = t; }
      set textContent(t) { this.text = t; } get textContent() { return this.text; }
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
      removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
      focus() {} blur() {} getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
      all() { return [this].concat(...this.children.map((c) => c.all())); }
      fire(t, ev = {}) { for (const f of (this.listeners[t] || []).slice()) f({ preventDefault() {}, stopPropagation() {}, ...ev }); }
    }
    const names = ["Mira", "Shah", "Cass", "Bram", "Ilsa", "Dov", "Eda", "Fenn"];
    const makeNotes = () => {
      const notes = new Map();
      const add = (name, fm) => notes.set(name + ".md", { file: Object.assign(new stub.TFile(name + ".md"), { extension: "md" }), fm: { type: "Encyclopedia", category: "Character", ...fm } });
      add("Mira", { friends: names.slice(1).map((n) => "[[" + n + "]]"), cover_image: "[[mira.png]]" });
      for (const n of names.slice(1)) add(n, n === "Cass" ? { friends: ["[[Dov]]"], cover_image: "[[cass.png]]" } : {});
      return notes;
    };
    const drive = async (opts = {}) => {
      const notes = opts.notes || makeNotes();
      const handlers = new Map(), frames = [], timers = [], registered = { events: 0, dom: 0, plain: 0 }, drawn = [];
      const saved = {};
      for (const k of ["document", "window", "requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "ResizeObserver", "IntersectionObserver"]) saved[k] = Object.getOwnPropertyDescriptor(global, k);
      let reduced = !!opts.reduced;
      const body = new E("body"), doc = { body, hidden: false, createElementNS: (ns, tag) => new E(tag), createElement: (tag) => new E(tag), addEventListener() {}, removeEventListener() {} };
      let io = null;
      Object.assign(global, {
        document: doc,
        window: { matchMedia: () => ({ get matches() { return reduced; }, addEventListener() {}, removeEventListener() {} }) },
        requestAnimationFrame: (f) => { frames.push(f); return frames.length; },
        cancelAnimationFrame: (id) => { if (id && frames[id - 1]) frames[id - 1] = null; },
        setTimeout: (f, ms) => { timers.push({ f, ms, live: true }); return timers.length; },
        clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].live = false; },
        ResizeObserver: class { observe() {} disconnect() {} },
        IntersectionObserver: class { constructor(cb) { io = cb; } observe() {} disconnect() {} },
      });
      const savedView = stub.ItemView;
      stub.ItemView = class {
        constructor(leaf) { this.leaf = leaf; this.contentEl = new E("div"); this.containerEl = new E("div"); this.containerEl.ownerDocument = doc; this.disposers = []; }
        register(fn) { registered.plain++; this.disposers.push(fn); }
        registerEvent(ref) { registered.events++; this.disposers.push(ref.off); }
        registerDomEvent(el, type, fn) { registered.dom++; el.addEventListener(type, fn); this.disposers.push(() => el.removeEventListener(type, fn)); }
      };
      const calls = { files: 0, drawn };
      const app = {
        workspace: { getActiveFile: () => null, requestSaveLayout() {}, on: (n, f) => { handlers.set("ws:" + n, f); return { off() {} }; } },
        vault: {
          getMarkdownFiles: () => { calls.files++; return [...notes.values()].map((n) => n.file); },
          getAbstractFileByPath: () => null, cachedRead: async () => "", on: (n, f) => { handlers.set("vault:" + n, f); return { off() {} }; },
        },
        metadataCache: {
          getFileCache: (f) => (notes.get(f.path) ? { frontmatter: notes.get(f.path).fm } : null),
          getFirstLinkpathDest: (link) => { const n = notes.get(String(link) + ".md"); return n ? n.file : null; },
          on: (n, f) => { handlers.set("cache:" + n, f); return { off() {} }; },
        },
      };
      const focusListeners = new Set();
      const plugin = { app, settings: { localGraphDrift: opts.drift !== false }, registerView: (t, f) => { plugin.factory = f; }, addCommand() {}, registerEvent() {}, saveSettings() {},
        azurFocus: { onChange: (cb) => { focusListeners.add(cb); return () => focusListeners.delete(cb); }, imageFileFor: (fm) => (fm && fm.cover_image ? { path: String(fm.cover_image).replace(/\[|\]/g, "") } : null) } };
      let view;
      try {
        require("../src/local-graph").azurLocalGraph(plugin, (parent, node) => { drawn.push(node.name); return new E("svg"); });
        view = plugin.factory({});
        await view.onOpen();
        const ctx = {
          view, handlers, calls, registered, notes, focusListeners, drawn,
          run: (n) => { let at = ctx.now || 1000; for (let i = 0; i < n; i++) { const f = frames.splice(0, frames.length).filter(Boolean); if (!f.length) return i; at += 16; ctx.now = at; f.forEach((fn) => fn(at)); } return n; },
          pending: () => frames.filter(Boolean).length,
          flushTimers: () => { const t = timers.splice(0, timers.length).filter((x) => x.live); t.forEach((x) => x.f()); return t.length; },
          setIntersecting: (on) => io([{ isIntersecting: on }]),
          setReduced: (on) => { reduced = on; }, doc,
        };
        return { ctx, done: async () => { await view.onClose(); } };
      } catch (e) { throw e; }
      finally {
        // the page stand-ins stay in place until the caller is finished: restored by `restore`
        drive.restore = () => { stub.ItemView = savedView; for (const k of Object.keys(saved)) { if (saved[k]) Object.defineProperty(global, k, saved[k]); else delete global[k]; } };
      }
    };
    const checkAsyncLg = async (name, fn) => {
      try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e && e.stack ? e.stack.split("\n").slice(0, 4).join("\n     ") : e)); process.exitCode = 1; }
      finally { if (drive.restore) { drive.restore(); drive.restore = null; } }
    };

    await checkAsyncLg("local graph view: with drift off the frame loop comes to rest, and any change wakes it", async () => {
      const { ctx, done } = await drive({ drift: false });
      const { view } = ctx;
      assert.strictEqual(view.focus, "Mira.md");
      assert.ok(ctx.pending() > 0, "the opening glide asks for frames");
      const used = ctx.run(600);
      assert.ok(used < 600 && ctx.pending() === 0, "the picture comes to rest (" + used + " frames) and then asks for none");
      const before = view.nodeRecs.size;
      assert.strictEqual(before, 8, "the entry and its seven ties");
      view.worldEl.sets = 0; for (const r of view.nodeRecs.values()) r.outer.sets = 0;
      ctx.run(5);
      assert.strictEqual(view.worldEl.sets + [...view.nodeRecs.values()].reduce((n, r) => n + r.outer.sets, 0), 0, "nothing is written to the page while at rest");
      // a hover, a zoom, another centre and the drift button each start it again, and it rests again
      const shah = view.nodeRecs.get("Shah.md");
      shah.body.fire("pointerenter");
      assert.ok(ctx.pending() > 0 && shah.hover);
      ctx.run(600); assert.ok(shah.s > shah.tscale * 1.1, "the hovered portrait grew");
      shah.body.fire("pointerleave"); assert.ok(ctx.pending() > 0); ctx.run(600);
      view.zoomStep(1.25); assert.ok(ctx.pending() > 0); ctx.run(600); assert.ok(view.cam.k > 0 && Math.abs(view.cam.k - view.camT.k) < 1e-9);
      view.setFocus("Cass.md"); assert.ok(ctx.pending() > 0);
      ctx.run(600); assert.strictEqual(ctx.pending(), 0);
      assert.ok(view.nodeRecs.has("Dov.md") && Math.abs(view.nodeRecs.get("Cass.md").x - view.nodeRecs.get("Cass.md").tx) < 1e-9);
      view.driftBtn.fire("click"); assert.ok(ctx.pending() > 0, "drift on: the loop runs again");
      assert.strictEqual(ctx.run(300), 300, "and keeps running while it sways");
      await done();
    });

    await checkAsyncLg("local graph view: the loop sleeps while the leaf is hidden, the window is hidden or motion is off", async () => {
      const { ctx, done } = await drive({ drift: true });
      const { view } = ctx;
      assert.strictEqual(ctx.run(200), 200, "drift keeps it running");
      ctx.setIntersecting(false);
      ctx.run(2); assert.strictEqual(ctx.pending(), 0, "behind another tab: no frames");
      ctx.setIntersecting(true); assert.ok(ctx.pending() > 0, "back in view: frames again");
      ctx.doc.hidden = true; ctx.run(2); assert.strictEqual(ctx.pending(), 0, "window hidden: no frames");
      ctx.doc.hidden = false; view.wake(); assert.ok(ctx.pending() > 0);
      ctx.setReduced(true); ctx.run(400);
      assert.strictEqual(ctx.pending(), 0, "reduced motion: the picture jumps to its place and rests, whatever drift says");
      ctx.setReduced(false); view.wake(); ctx.run(5);
      assert.ok(ctx.pending() > 0, "motion allowed again: it sways again");
      await done();
      view.wake(); assert.strictEqual(ctx.pending(), 0, "closed: nothing wakes it");
    });

    await checkAsyncLg("local graph view: the world is built again only for a change that touches it", async () => {
      const { ctx, done } = await drive({ drift: false });
      const { view, handlers, notes } = ctx;
      const built = ctx.calls.files;
      const changed = handlers.get("cache:changed");
      const mira = notes.get("Mira.md");
      // typing in the body: the same front matter again, in a new object
      changed(mira.file, "text", { frontmatter: { ...mira.fm, position: { start: 5 } } });
      assert.strictEqual(ctx.flushTimers(), 0, "typing in a note rebuilds nothing");
      // a note that is no entry
      changed(Object.assign(new stub.TFile("Daily.md"), { extension: "md" }), "x", { frontmatter: { title: "x" } });
      changed(Object.assign(new stub.TFile("Other.md"), { extension: "md" }), "x", {});
      assert.strictEqual(ctx.flushTimers(), 0);
      // a tie that changed, and a note that becomes an entry
      notes.get("Shah.md").fm = { ...notes.get("Shah.md").fm, enemies: ["[[Mira]]"] };
      changed(notes.get("Shah.md").file, "x", { frontmatter: notes.get("Shah.md").fm });
      changed(notes.get("Shah.md").file, "x", { frontmatter: notes.get("Shah.md").fm });
      assert.strictEqual(ctx.flushTimers(), 1, "one rebuild for two changes");
      assert.strictEqual(ctx.calls.files, built + 1);
      assert.ok(view.graph.edges.some((e) => e.kinds.includes("enemies")));
      // a file that is not a note leaves the picture alone; a note being removed does not
      handlers.get("vault:delete")(Object.assign(new stub.TFile("map.png"), { extension: "png" }));
      assert.strictEqual(ctx.flushTimers(), 0);
      handlers.get("vault:rename")(Object.assign(new stub.TFile("Shah.md"), { extension: "md" }), "Old.md");
      assert.strictEqual(ctx.flushTimers(), 1); assert.strictEqual(ctx.calls.files, built + 2);
      // while the leaf is out of sight the rebuild waits for it
      ctx.setIntersecting(false);
      notes.set("Newcomer.md", { file: Object.assign(new stub.TFile("Newcomer.md"), { extension: "md" }), fm: { type: "Encyclopedia", category: "Character", friends: ["[[Mira]]"] } });
      changed(notes.get("Newcomer.md").file, "x", { frontmatter: notes.get("Newcomer.md").fm });
      assert.strictEqual(ctx.flushTimers(), 1); assert.strictEqual(ctx.calls.files, built + 2, "hidden: not built yet");
      assert.ok(!view.graph.nodes.has("Newcomer.md"));
      ctx.setIntersecting(true);
      assert.strictEqual(ctx.calls.files, built + 3, "built when it is seen again");
      assert.ok(view.graph.nodes.has("Newcomer.md"));
      // the names behind the search box are replaced only when they differ
      const list = view.namesEl.children;
      view.rebuild(false);
      assert.strictEqual(view.namesEl.children, list, "an unchanged list of names is left alone");
      await done();
    });

    await checkAsyncLg("local graph view: only the portraits that show a freshly measured picture are drawn again", async () => {
      const { ctx, done } = await drive({ drift: false });
      const { view, focusListeners, drawn } = ctx;
      assert.strictEqual(focusListeners.size, 1);
      const first = drawn.length;
      assert.strictEqual(first, 8);
      for (const cb of focusListeners) cb("cass.png");
      for (const cb of focusListeners) cb("elsewhere.png");
      assert.strictEqual(ctx.flushTimers(), 1, "one redraw for two measured pictures");
      assert.deepStrictEqual(drawn.slice(first), ["Cass"], "Cass is the only one drawn again");
      for (const cb of focusListeners) cb();
      ctx.flushTimers();
      assert.deepStrictEqual(drawn.slice(first).sort(), ["Cass", "Cass", "Mira"], "an unnamed picture redraws every portrait that has one");
      await done();
    });

    await checkAsyncLg("local graph view: a hub with very many ties sways at half rate and drops the soft shadows", async () => {
      const crowd = new Map(), many = [];
      for (let i = 0; i < 100; i++) many.push("P" + i);
      const addNote = (name, fm) => crowd.set(name + ".md", { file: Object.assign(new stub.TFile(name + ".md"), { extension: "md" }), fm: { type: "Encyclopedia", category: "Character", ...fm } });
      addNote("Hub", { friends: many.map((n) => "[[" + n + "]]") });
      for (const n of many) addNote(n, {});
      const { ctx, done } = await drive({ drift: true, notes: crowd });
      const { view } = ctx;
      assert.ok(view.svgEl.classes.has("is-dense") && view.nodeRecs.size > require("../src/local-graph").azurLocalGraph.helpers.DENSE, "dense");
      ctx.run(400);
      let writes = () => [...view.nodeRecs.values()].reduce((n, r) => n + r.outer.sets, 0);
      const was = writes(); ctx.run(100);
      const perFrame = (writes() - was) / 100 / view.nodeRecs.size;
      assert.ok(perFrame > 0.3 && perFrame < 0.7, "every other frame moves the portraits (" + perFrame.toFixed(2) + " writes per portrait per frame)");
      await done();
    });

    await checkAsyncLg("local graph view: opening, moving about and closing leave no listeners or timers behind", async () => {
      const { ctx, done } = await drive({ drift: false });
      const { view, registered } = ctx;
      const once = { ...registered };
      const doc = ctx.doc;
      let docListeners = 0;
      doc.addEventListener = () => { docListeners++; }; doc.removeEventListener = () => { docListeners--; };
      for (let i = 0; i < 25; i++) {
        view.setFocus(i % 2 ? "Mira.md" : "Cass.md");
        view.relayout(); view.rebuild(false); view.recentre(); view.zoomStep(1.1);
        ctx.run(3);
      }
      assert.deepStrictEqual(registered, once, "nothing is registered again while the picture is used");
      ctx.run(600);
      assert.ok(view.nodeRecs.size <= 8 && view.edgeRecs.size <= 9, "portraits and threads that left are removed (" + view.nodeRecs.size + "/" + view.edgeRecs.size + ")");
      // a drag that ends takes its document listeners with it
      view.svgEl.fire("pointerdown", { button: 0, clientX: 5, clientY: 5 });
      assert.strictEqual(docListeners, 3);
      doc.addEventListener = () => {};
      await done();
      assert.strictEqual(view.raf, 0, "the frame loop is cancelled on close");
      assert.ok(view.closed);
    });
  }
  check("world graph: tidy untangles an entirely dragged layout and saves only visible cards", () => {
    const W = Lorebook.worldGraphHelpers;
    const g = W.buildWorldGraph([
      { path: "A.md", name: "A", fm: { friends: ["[[B]]", "[[D]]"] } },
      { path: "B.md", name: "B", fm: { friends: ["[[C]]"] } },
      { path: "C.md", name: "C", fm: { friends: ["[[D]]"], enemies: ["[[A]]"] } },
      { path: "D.md", name: "D" },
      { path: "Elsewhere.md", name: "An unrelated entry" },
      { path: "Hidden.md", name: "Hidden", category: "Hidden", fm: { friends: ["[[B]]"] } },
    ], wgResolve);
    const node = (name) => g.nodes.get(name + ".md");
    const position = (name) => [node(name).x, node(name).y];
    Object.assign(node("A"), { x: -80, y: -80 });
    Object.assign(node("B"), { x: 80, y: 80 });
    Object.assign(node("C"), { x: 80, y: -80 });
    Object.assign(node("D"), { x: -80, y: 80 });
    Object.assign(node("Elsewhere"), { x: -80, y: -80 });
    Object.assign(node("Hidden"), { x: -80, y: -80 });
    const shown = W.filterGraph(g, { everyone: true, hiddenCategories: new Set(["Hidden"]), hiddenKinds: new Set(["enemies"]) });
    const side = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const crossingCount = () => {
      const lines = shown.edges.map((e) => [g.nodes.get(e.a), g.nodes.get(e.b)]);
      return lines.reduce((count, [a, b], i) => count + lines.slice(0, i).filter(([c, d]) =>
        side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0).length, 0);
    };
    stub.ItemView = class {};
    let view;
    let saves = 0;
    const plugin = {
      app: { workspace: { on() {} } },
      settings: { worldGraphPos: {} },
      registerView(type, create) { view = create(); },
      registerEvent() {},
      addCommand() {},
      saveSettings() { saves++; },
    };
    require("../src/world-graph").azurWorldGraph(plugin);
    view.graph = g;
    view.shown = shown;
    view.render = view.fit = () => {};
    for (const card of g.nodes.values()) {
      card.fixed = true;
      view.pinned.set(card.id, [card.x, card.y]);
    }
    assert.strictEqual(crossingCount(), 1);
    view.tidy();
    assert.strictEqual(crossingCount(), 0);
    assert.deepStrictEqual(position("Hidden"), [-80, -80]);
    assert.deepStrictEqual(plugin.settings.worldGraphPos["Hidden.md"], [-80, -80]);
    assert.strictEqual(saves, 1);
    const cards = Array.from(shown.nodes, (id) => g.nodes.get(id));
    for (const { id, x, y } of cards) assert.deepStrictEqual(plugin.settings.worldGraphPos[id], [Math.round(x), Math.round(y)]);
    for (const [i, a] of cards.entries()) for (const b of cards.slice(0, i)) {
      const width = W.radiusOf(a) + W.radiusOf(b) + 6;
      assert.ok(Math.abs(a.x - b.x) >= width || Math.abs(a.y - b.y) >= width, a.name + " overlaps " + b.name);
    }
  });
  check("world graph: alliances run through organizations and roster members use their shared note", () => {
    const W = Lorebook.worldGraphHelpers;
    const entry = (name, category, fm) => ({ path: name + ".md", name, category, type: "Encyclopedia", fm });
    const notes = [
      entry("Ada", "Character", { allies: ["[[Ben]]", "[[Guild]]"], members: ["[[Pact]]"] }),
      entry("Ben", "Character", {}),
      entry("Cora", "Character", { members: ["[[League]]"] }),
      entry("Dee", "Character", { start: "0230-01-01", end: "0250-01-01" }),
      entry("Pact", "Faction", { faction_type: "Temporary alliance", members: ["[[Ada]]", "[[Ben]]", "[[Missing]]"] }),
      entry("Guild", "Faction", { allies: ["[[Ada]]", "[[League]]"], members: ["[[Ben]]"] }),
      entry("League", "Organization", { members: ["[[Dee]]", "[[Ben]]"] }),
      entry("Cartographers", "Society", { faction_type: "Guild", parent_factions: ["[[League]]"] }),
    ];
    const world = W.buildWorldGraph(notes, wgResolve);
    assert.ok(!world.adj.get("Ada.md").some(({ to }) => to === "Ben.md"));
    assert.ok(world.adj.get("Ada.md").find(({ to }) => to === "Guild.md").edge.ties.some(({ key }) => key === "allies"));
    assert.ok(world.nodes.get("Pact.md").temporary);
    const withoutFactions = W.filterGraph(world, { hideFactions: true, everyone: true });
    assert.deepStrictEqual([...withoutFactions.nodes].sort(), ["Ada.md", "Ben.md", "Cora.md", "Dee.md"]);
    assert.strictEqual(withoutFactions.edges.length, 0);
    assert.ok(W.shortestPath(world, "Ada.md", "Ben.md"));
    assert.strictEqual(W.shortestPath(world, "Ada.md", "Ben.md", undefined, true), null);
    const diplomacy = W.diplomacyFilter(world);
    const roster = (group, from) => W.rosterInRange(diplomacy.nodes.get(group + ".md").roster, from)
      .map((column) => column.entries.map(({ node, via }) => [node.name, via?.map((faction) => faction.name) ?? []]));
    assert.deepStrictEqual(roster("Pact"), [[["Ada", []], ["Ben", []]], []]);
    assert.deepStrictEqual(roster("Guild"), [
      [["Ben", []]],
      [["Ada", []], ["Cora", ["League"]], ["Dee", ["League"]], ["League", []]],
    ]);
    assert.deepStrictEqual(roster("League")[0], [["Ben", []], ["Cartographers", []], ["Cora", []], ["Dee", []]]);
    assert.ok(!roster("Guild", 229)[1].some(([person]) => person === "Dee"));
    assert.ok(!roster("Guild", 251)[1].some(([person]) => person === "Dee"));
    assert.ok(W.filterGraph(diplomacy, {}).nodes.has("Pact.md"), "a temporary group with members is visible before it has diplomatic edges");
    assert.strictEqual(diplomacy.edges.find(({ a, b }) => a === "Guild.md" && b === "League.md").dir, "both");
  });
  check("world graph: the shortest chain between two entries, filters and search", () => {
    const W = Lorebook.worldGraphHelpers;
    const g = W.buildWorldGraph(wgEntries(), wgResolve);
    const path = W.shortestPath(g, "Daiyta.md", "Many-Faced.md");
    assert.deepStrictEqual(path.nodes, ["Daiyta.md", "Itako.md", "Shah.md", "Fulcrum.md", "Many-Faced.md"]);
    assert.strictEqual(path.edges.length, 4);
    assert.strictEqual(W.shortestPath(g, "Daiyta.md", "Lonely.md"), null, "no chain to an unconnected entry");
    // without enemies and family, Daiyta cannot reach Many-Faced
    assert.strictEqual(W.shortestPath(g, "Daiyta.md", "Many-Faced.md", new Set(["friends"])), null);
    assert.deepStrictEqual(W.shortestPath(g, "Shah.md", "Shah.md"), { nodes: ["Shah.md"], edges: [] });
    const all = W.filterGraph(g, {});
    assert.ok(!all.nodes.has("Lonely.md") && all.nodes.has("Shah.md"), "entries without a relation are hidden");
    assert.ok(W.filterGraph(g, { everyone: true }).nodes.has("Lonely.md"));
    const noFaction = W.filterGraph(g, { hiddenCategories: new Set(["Faction"]) });
    assert.ok(!noFaction.nodes.has("Chancellery.md") && noFaction.edges.every((e) => e.a !== "Chancellery.md" && e.b !== "Chancellery.md"));
    const noEnemies = W.filterGraph(g, { hiddenKinds: new Set(["enemies"]) });
    assert.ok(noEnemies.edges.every((e) => e.kind !== "enemies"));
    assert.deepStrictEqual(Array.from(W.filterGraph(g, { query: "ita" }).match), ["Itako.md"]);
    assert.strictEqual(W.targetOf("[[Name|alias]] m. 0176"), "Name");
    assert.strictEqual(W.catColourVar("Character", []), "--az-rubric");
  });
  check("diplomacy web: only factions and only the ties that say how groups stand to each other", () => {
    const W = Lorebook.worldGraphHelpers;
    const f = (n, fm, cat) => ({ path: n + ".md", name: n, category: cat || "Faction", type: "Encyclopedia", fm: fm || {} });
    const entries = [
      f("Crown", { allies: ["[[Guild]]"], enemies: ["[[Cult]]"], members: ["[[Order]]"], family: ["[[Guild]]"], creators: ["[[Cult]]"] }),
      f("Guild", { afraid_of: ["[[Cult]]"], friends: ["[[Hero]]"] }),
      f("Cult", { deep_hatred: ["[[Crown]]"] }),
      f("Order", { parent_factions: ["[[Crown]]"], respect: ["[[Guild]]"] }),
      f("Lone"),                                       // no tie at all
      f("Pact", { creators: ["[[Lone]]"] }),            // a tie, but not a diplomatic one
      f("Hero", { allies: ["[[Crown]]"], members: ["[[Crown]]"] }, "Character"),
    ];
    const g = W.buildWorldGraph(entries, wgResolve);
    const d = W.diplomacyFilter(g);
    // factions are kept, the character is not, and no edge touches it
    assert.deepStrictEqual(Array.from(d.nodes.keys()).sort(), ["Crown.md", "Cult.md", "Guild.md", "Lone.md", "Order.md", "Pact.md"]);
    assert.ok(d.edges.every((e) => d.nodes.has(e.a) && d.nodes.has(e.b)), "an edge joins two factions");
    // isolated factions stay as nodes with no degree (the view draws them only with "Show everyone"); a tie that is not diplomatic does not count
    assert.strictEqual(d.nodes.get("Lone.md").degree, 0);
    assert.strictEqual(d.nodes.get("Pact.md").degree, 0);
    assert.ok(!W.filterGraph(d, {}).nodes.has("Lone.md") && W.filterGraph(d, { everyone: true }).nodes.has("Lone.md"));
    const pair = (a, b) => d.edges.find((e) => e.a === a + ".md" && e.b === b + ".md");
    // Crown and Guild: allies stays, family is dropped
    const cg = pair("Crown", "Guild");
    assert.deepStrictEqual(cg.ties.map((t) => t.key), ["allies"]);
    assert.strictEqual(cg.kind, "friends");
    assert.strictEqual(cg.dir, "both", "an alliance has no arrowhead");
    assert.deepStrictEqual(W.diplomacyWords(cg), ["allied"]);
    // Crown and Order: `members` and `parent_factions` are one tie, parent to part
    const co = pair("Crown", "Order");
    assert.deepStrictEqual(co.ties.map((t) => [t.key, t.from, t.to]), [["contains", "Crown.md", "Order.md"]]);
    assert.strictEqual(co.dir, "ab", "the arrowhead is on the part");
    assert.deepStrictEqual(W.diplomacyWords(co), ["parent of"]);
    // Crown and Cult: enemies and deep hatred together, the strongest colour wins, the words keep a fixed order
    const cc = pair("Crown", "Cult");
    assert.deepStrictEqual(cc.ties.map((t) => t.key), ["enemies", "deep_hatred"]);
    assert.strictEqual(cc.kind, "enemies");
    assert.deepStrictEqual(W.diplomacyWords(cc), ["enemy", "hates"]);
    assert.strictEqual(cc.dir, "ba", "Cult hates Crown: the arrowhead is on Crown, the first of the pair");
    // fear is directed: Guild fears Cult
    const gc = pair("Cult", "Guild");
    assert.deepStrictEqual(W.diplomacyWords(gc), ["fears"]);
    assert.strictEqual(gc.dir, "ba");
    assert.strictEqual(gc.kind, "afraid_of");
    // the degree counts the diplomatic edges only, and the world graph is left as it was
    assert.strictEqual(d.nodes.get("Crown.md").degree, 3);
    assert.ok(g.nodes.get("Crown.md").degree > 3 && g.nodes.has("Hero.md"), "the whole graph is not changed");
    assert.strictEqual(d.adj.get("Crown.md").length, 3);
    // deterministic: the same notes in another order give the same graph
    const again = W.diplomacyFilter(W.buildWorldGraph(entries.slice().reverse(), wgResolve));
    const sig = (x) => JSON.stringify([Array.from(x.nodes.keys()).sort(), x.edges.map((e) => [e.id, e.kind, e.dir, e.keys, e.ties.map((t) => t.key + t.from + t.to)])]);
    assert.strictEqual(sig(again), sig(d));
    // a mutual fear has no arrowhead; a mixed tie keeps the arrow of the directed one
    const mutual = W.diplomacyFilter(W.buildWorldGraph([f("A", { afraid_of: ["[[B]]"], allies: ["[[B]]"] }), f("B", { afraid_of: ["[[A]]"] })], wgResolve));
    assert.strictEqual(mutual.edges[0].dir, "both");
    const mixed = W.diplomacyFilter(W.buildWorldGraph([f("A", { afraid_of: ["[[B]]"], allies: ["[[B]]"] }), f("B")], wgResolve));
    assert.strictEqual(mixed.edges[0].dir, "ab");
    assert.deepStrictEqual(W.diplomacyWords(mixed.edges[0]), ["allied", "fears"]);
    // nothing in, nothing out; a world without factions is an empty graph
    assert.strictEqual(W.diplomacyFilter(W.buildWorldGraph([], wgResolve)).nodes.size, 0);
    assert.strictEqual(W.diplomacyFilter(W.buildWorldGraph([f("Hero", { allies: ["[[Hero2]]"] }, "Character"), f("Hero2", {}, "Character")], wgResolve)).edges.length, 0);
    assert.ok(W.DIPLOMACY_KEYS.includes("parent_factions") && !W.DIPLOMACY_KEYS.includes("family"));
  });
  check("world graph: every tie is kept with who listed it, so a thread can say what it is", () => {
    const W = Lorebook.worldGraphHelpers;
    const q = (n, cat, fm) => ({ path: n + ".md", name: n, category: cat, type: "Encyclopedia", fm: fm || {} });
    const g = W.buildWorldGraph([
      q("Shah", "Character", { mentors: ["[[Many-Faced]]"], friends: ["[[Many-Faced]]"], spouses: ["[[Alice]] m. 0201, div. 0209"], members: ["[[Chancellery]]"], parents: ["[[Dov]]"] }),
      q("Many-Faced", "Character", { subordinates: ["[[Shah]]"], friends: ["[[Shah]]"] }),
      q("Alice", "Character", { spouses: ["[[Shah]]"] }),
      q("Chancellery", "Faction", {}),
      q("Dov", "Character", { children: ["[[Shah]]"] }),
    ], (t2) => (t2.endsWith(".md") ? t2 : t2 + ".md"));
    const edge = (x, y) => g.edges.find((e) => e.a === (x < y ? x : y) + ".md" && e.b === (x < y ? y : x) + ".md");
    const mf = edge("Shah", "Many-Faced");
    assert.deepStrictEqual(mf.kinds.slice().sort(), ["friends", "respect"], "two kinds of tie on one pair");
    assert.strictEqual(mf.ties.filter((x) => x.key === "friends").length, 1, "a friendship listed from both sides is one tie");
    assert.strictEqual(mf.ties.filter((x) => x.key === "mentors").length, 1, "subordinates written from the other side is the same mentor tie");
    assert.deepStrictEqual(W.threadWords(mf), ["friend", "mentor–mentee"]);
    const dov = edge("Shah", "Dov");
    assert.strictEqual(dov.ties.length, 1, "parents and children from the two sides are one tie");
    assert.deepStrictEqual(dov.ties[0], { from: "Shah.md", to: "Dov.md", key: "parents", kind: "family", text: "" });
    // what each end is to the other
    assert.strictEqual(W.roleWord("mentors", true), "mentor");
    assert.strictEqual(W.roleWord("mentors", false), "mentee");
    assert.strictEqual(W.roleWord("parents", true), "parent");
    assert.strictEqual(W.roleWord("parents", false), "child");
    assert.strictEqual(W.roleWord("members", true), "member of");
    assert.strictEqual(W.roleWord("members", false), "has member");
    assert.strictEqual(W.roleWord("some_new_key", true), "some new key");
    // the marriage keeps its years for the card
    const m = edge("Shah", "Alice");
    assert.strictEqual(m.ties.length, 1, "a marriage listed from both sides is one tie");
    const nameOf = (p2) => p2.replace(".md", "");
    assert.strictEqual(W.tieSentence(m.ties[0], nameOf), "Shah is married to Alice (m. 0201, div. 0209)");
    assert.strictEqual(W.tieSentence(edge("Shah", "Chancellery").ties[0], nameOf), "Shah is a member of Chancellery");
    assert.strictEqual(W.tieSentence(mf.ties.find((x) => x.key === "mentors"), nameOf), "Shah is mentored by Many-Faced");
    assert.deepStrictEqual(W.sortedTies(mf).map((x) => x.kind), ["friends", "respect"], "the stronger kind first");
  });
  check("world graph: a chain becomes a board with labelled threads in the relation colours", () => {
    const W = Lorebook.worldGraphHelpers;
    const g = W.buildWorldGraph(wgEntries(), wgResolve);
    const path = W.shortestPath(g, "Daiyta.md", "Fulcrum.md");
    const board = W.pathBoard(g, path);
    assert.strictEqual(board.nodes.filter((n) => n.type === "file").length, 4);
    assert.strictEqual(board.edges.length, 3);
    assert.ok(board.edges.every((e) => e.color && e.label));
    const ids = new Set(board.nodes.map((n) => n.id));
    assert.ok(board.edges.every((e) => ids.has(e.fromNode) && ids.has(e.toNode)));
    JSON.stringify(board);
  });

  {
    const note = (title, category, properties = []) => ["---", "type: Encyclopedia", "category: " + category,
      ...properties, "---", "# " + title, ""].join("\n");
    const app = makeApp({
      "Ada.md": note("Ada", "Character", ["allies:", '  - "[[Ben]]"']),
      "Ben.md": note("Ben", "Character"),
      "Guild.md": note("Guild", "Faction", ["faction_type: Guild"]),
    });
    app.vault.getAbstractFileByPath = (p) => app.tfiles[p] || null;
    app.vault.create = async (p, text) => { app.files[p] = text; return app.tfiles[p] = new TFile(p); };
    app.metadataCache.getFileCache = (f) => ({ frontmatter: Lorebook.editorHelpers.readFrontmatter(app.files[f.path]) });
    app.metadataCache.getFirstLinkpathDest = (p) => app.tfiles[p.endsWith(".md") ? p : p + ".md"] || null;
    app.workspace = { on() {}, getActiveFile: () => app.tfiles["Ada.md"], getLeaf: () => ({ async openFile() {} }) };
    const plugin = new Lorebook(app);
    await plugin.loadSettings();
    plugin.settings.entryFolders.Encyclopedia = "/";
    plugin.settings.entryFolders.History = "/";
    stub.normalizePath = (p) => p;
    require("../src/entry-editor").azurNewEntry(plugin);
    const open = Modal.prototype.open;
    let modal;
    Modal.prototype.open = function () { modal = this; };
    try {
      const editCommand = plugin.commands.find(({ id }) => id === "edit-entry");
      editCommand.checkCallback(false);
      await new Promise(setImmediate);
      check("guided editor enforces organization alliances and keeps old values editable", () => {
        assert.ok(modal.canPickAlly(app.tfiles["Guild.md"], "Ada.md"));
        assert.ok(!modal.canPickAlly(app.tfiles["Ben.md"], "Ada.md"));
        assert.ok(!modal.canPickAlly(null, "Ada.md"));
        modal.relationshipDrafts.push({ key: "allies", link: "[[Ada]]", periods: [{ from: null, to: null }] });
        modal.submit();
        assert.match(Notice.log.at(-1), /alliance needs/);
        assert.ok(!modal.busy);
        assert.deepStrictEqual(Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]).allies, ["[[Ben]]"]);
      });
      modal.openTemporaryFaction();
      check("temporary faction starts with the current character and requires a shared roster", () => {
        assert.strictEqual(modal.category, "Faction");
        assert.deepStrictEqual(modal.values.members, ["[[Ada]]"]);
        modal.name = "River Pact";
        modal.submit();
        assert.match(Notice.log.at(-1), /at least two characters/);
        assert.ok(!app.files["River Pact.md"]);
      });
      modal.values.members.push("[[Ben]]");
      modal.submit();
      await new Promise(setImmediate);
      check("temporary faction creation writes one named note with all members", () => {
        const fm = Lorebook.editorHelpers.readFrontmatter(app.files["River Pact.md"]);
        assert.strictEqual(fm.faction_type, "Temporary alliance");
        assert.deepStrictEqual(fm.members, ["[[Ada]]", "[[Ben]]"]);
        assert.deepStrictEqual(Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]).allies, ["[[Ben]]"]);
        assert.strictEqual(Object.keys(app.files).length, 4);
      });
      editCommand.checkCallback(false);
      await new Promise(setImmediate);
      modal.relationshipDrafts.push({ key: "allies", link: "[[Missing organization]]", periods: [{ from: null, to: null }] });
      modal.submit();
      await new Promise(setImmediate);
      check("guided editor saves unresolved allies without creating a note", () => {
        assert.deepStrictEqual(Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]).allies, ["[[Ben]]", "[[Missing organization]]"]);
        assert.match(app.files["Ada.md"], /\[\[Ben\]\] pending migration to a faction/);
        assert.match(app.files["Ada.md"], /\[\[Missing organization\]\] in an unresolved alliance link/);
        assert.strictEqual(Object.keys(app.files).length, 4);
      });
      plugin.azurEntryForm.open({
        type: "History", category: "Faction Transfer", name: "Ada changes faction",
        values: { membership_character: ["[[Ada]]"], membership_from: ["[[Guild]]"], membership_faction: ["[[Guild]]"], start: "0300-01-01" },
      });
      modal.submit();
      check("guided transfer requires different source and destination factions", () => {
        assert.match(Notice.log.at(-1), /different source and destination/);
        assert.ok(!app.files["Ada changes faction.md"]);
      });
      modal.values.membership_faction = ["[[River Pact]]"];
      modal.submit();
      await new Promise(setImmediate);
      check("guided transfer writes the Record with the first save", () => {
        const text = app.files["Ada changes faction.md"];
        assert.strictEqual(Lorebook.editorHelpers.readFrontmatter(text).category, "Faction Transfer");
        assert.match(text, /Record \(auto-generated\)/);
        assert.match(text, /\[\[Ada\]\] transferring from \[\[Guild\]\] to \[\[River Pact\]\]/);
        assert.match(text, /effective date 0300-01-01/);
      });
      plugin.azurEntryForm.open({ type: "Encyclopedia", category: "Item", name: "Lantern",
        values: { owners: ["[[Ada]]", "[[Guild]]"] } });
      modal.submit();
      await new Promise(setImmediate);
      await plugin.azurEntryForm.edit(app.tfiles["Lantern.md"]);
      check("guided Item creation and editing reuse the Owners property", () => {
        const saved = app.files["Lantern.md"];
        const owners = modal.fieldsFor().own.find((field) => field.key === "owners");
        assert.strictEqual(owners.label, "Owner");
        assert.deepStrictEqual(modal.valueFor(owners), ["[[Ada]]", "[[Guild]]"]);
        assert.ok(saved.includes("> - Lantern is owned by [[Ada]]."));
        assert.ok(saved.includes("> - Lantern is owned by [[Guild]]."));
      });
      modal.relationshipDrafts = modal.relationshipDrafts.filter((card) => card.link === "[[Guild]]");
      modal.relationshipDrafts[0].periods = [{ from: "680", to: "690" }, { from: "690", to: null }];
      assert.match(modal.relationshipProblem("Lantern.md"), /overlaps another period for this owner/);
      modal.relationshipDrafts[0].periods[1].from = "700";
      assert.strictEqual(modal.relationshipProblem("Lantern.md"), "");
      const itemFields = modal.fieldsFor();
      await modal.saveNote(itemFields.own, itemFields.common);
      check("editing an Item owner's periods immediately refreshes its Record", () => {
        const saved = app.files["Lantern.md"];
        const fm = Lorebook.editorHelpers.readFrontmatter(saved);
        assert.deepStrictEqual(fm.owners, []);
        assert.deepStrictEqual(fm.relationship_periods, ["owners 0680..0690 [[Guild]]", "owners 0700.. [[Guild]]"]);
        assert.match(saved, /Lantern is owned by \[\[Guild\]\] from year 0680 through year 0690/);
        assert.match(saved, /Lantern is owned by \[\[Guild\]\] from year 0700, with no end year recorded/);
        assert.doesNotMatch(saved, /\[\[Ada\]\]/);
      });
      plugin.azurEntryForm.open({ type: "Encyclopedia", category: "Item", name: "Compass" });
      modal.relationshipDrafts.push({ key: "owners", link: "[[Ada]]", periods: [{ from: "", to: "688" }] });
      modal.submit();
      await new Promise(setImmediate);
      check("creating an Item writes its dated ownership Record on the first save", () => {
        const saved = app.files["Compass.md"];
        const fm = Lorebook.editorHelpers.readFrontmatter(saved);
        assert.deepStrictEqual(fm.relationship_periods, ["owners ..0688 [[Ada]]"]);
        assert.match(saved, /Compass is owned by \[\[Ada\]\] through year 0688, with no start year recorded/);
      });
      const beforeItems = Object.keys(app.files);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      const characterFields = modal.fieldsFor();
      modal.itemDrafts.push(
        { key: "items", link: "[[Lantern]]", periods: [{ from: "0200", to: "0250" }] },
        { key: "items", link: "[[Glass Key]]", periods: [{ from: "0260", to: "" }] },
      );
      await modal.saveNote(characterFields.own, characterFields.common);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      check("guided character edits preserve existing and unresolved item links without writing an Item note", () => {
        const items = modal.fieldsFor().own.find((field) => field.key === "items");
        assert.strictEqual(items.kind, "links");
        assert.deepStrictEqual(modal.itemDrafts.map((card) => [card.link, card.periods]), [
          ["[[Glass Key]]", [{ from: 260, to: null }]], ["[[Lantern]]", [{ from: 200, to: 250 }]],
        ]);
        const lantern = Lorebook.editorHelpers.readFrontmatter(app.files["Lantern.md"]);
        assert.deepStrictEqual(lantern.relationship_periods, ["owners 0680..0690 [[Guild]]", "owners 0700.. [[Guild]]", "owners 0200..0250 [[Ada]]"]);
        assert.deepStrictEqual(Object.keys(app.files), beforeItems);
        assert.deepStrictEqual(Lorebook.wantedHelpers.guessFor("items", "Encyclopedia", "Character"), { type: "Encyclopedia", category: "Item" });
      });
      modal.relationshipDrafts.push(
        { key: "members", link: "[[Guild]]", periods: [{ from: "0250", to: "0260" }, { from: "0270", to: "" }] },
        { key: "members", link: "[[Church of Vale]]", periods: [{ from: "", to: "0280" }] },
        { key: "allies", link: "[[Guild]]", periods: [{ from: "0260", to: "0250" }] },
      );
      assert.match(modal.relationshipProblem("Ada.md"), /ends before it starts/);
      modal.relationshipDrafts.at(-1).periods[0] = { from: "0220", to: "0240" };
      assert.strictEqual(modal.relationshipProblem("Ada.md"), "");
      await modal.saveNote(characterFields.own, characterFields.common);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      check("guided faction ties save and reopen dated memberships and alliances", () => {
        const fm = Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]);
        assert.deepStrictEqual(fm.members, ["[[Guild]]", "[[Church of Vale]]"]);
        assert.deepStrictEqual(fm.relationship_periods, ["items 0260.. [[Glass Key]]", "members 0250..0260 [[Guild]]", "members 0270.. [[Guild]]",
          "members ..0280 [[Church of Vale]]", "allies 0220..0240 [[Guild]]"]);
        assert.deepStrictEqual(modal.relationshipDrafts.find((card) => card.link === "[[Church of Vale]]").periods, [{ from: null, to: 280 }]);
        assert.match(app.files["Ada.md"], /Ada is a member of \[\[Guild\]\] from year 0250 through year 0260/);
        assert.doesNotMatch(app.files["Ada.md"], /as an undated faction affiliation/);
        assert.strictEqual(Object.keys(app.files).length, beforeItems.length);
      });
      const guild = modal.relationshipDrafts.find((card) => card.key === "members" && card.link === "[[Guild]]");
      assert.deepStrictEqual(guild.roles.map(({ from, to }) => [from, to]), [[250, 260], [270, null]]);
      guild.roles = [{ title: "", from: "0250", to: "0270" }, { title: "Captain", from: "0269", to: null }];
      assert.match(modal.relationshipProblem("Ada.md"), /overlap/);
      guild.roles[1].from = "0270";
      assert.strictEqual(modal.relationshipProblem("Ada.md"), "");
      guild.roles.reverse();
      await modal.saveNote(characterFields.own, characterFields.common);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      check("faction role changes replace legacy membership dates and drive the Record", () => {
        const saved = app.files["Ada.md"];
        const fm = Lorebook.editorHelpers.readFrontmatter(saved);
        assert.deepStrictEqual(fm.faction_roles, ["0250..0270 [[Guild]]: Member", "0270.. [[Guild]]: Captain"]);
        assert.deepStrictEqual(fm.members, ["[[Church of Vale]]"]);
        assert.ok(!fm.relationship_periods.some((line) => line.startsWith("members ") && line.endsWith("[[Guild]]")));
        assert.match(saved, /role of Member in \[\[Guild\]\] from year 0250 through year 0270/);
        assert.match(saved, /role of Captain in \[\[Guild\]\] from year 0270, with no end year recorded/);
        assert.match(saved, /member of \[\[Guild\]\] from year 0250, with no end year recorded/);
        const reloaded = modal.relationshipDrafts.find((card) => card.key === "members" && card.link === "[[Guild]]");
        assert.deepStrictEqual(reloaded.roles, [
          { title: "Member", from: 250, to: 270 }, { title: "Captain", from: 270, to: null },
        ]);
        const { compareFactionRoleStarts, factionMembershipSpan } = require("../src/relationship-history");
        assert.deepStrictEqual([{ from: "" }, { from: "0680" }, { from: 0 }].sort(compareFactionRoleStarts).map(({ from }) => from), [0, "0680", ""]);
        assert.deepStrictEqual(factionMembershipSpan([...reloaded.roles].reverse()), { from: 250, to: null });
        assert.deepStrictEqual(factionMembershipSpan([reloaded.roles[0], { ...reloaded.roles[1], to: 300 }]), { from: 250, to: 300 });
        const W = Lorebook.worldGraphHelpers;
        const graph = W.buildWorldGraph([
          { path: "Ada.md", name: "Ada", category: "Character", fm: { type: "Encyclopedia", category: "Character", faction_roles: [".. [[Guild]]: Member"] } },
          { path: "Guild.md", name: "Guild", category: "Faction", fm: { type: "Encyclopedia", category: "Faction" } },
        ], (target) => target + ".md");
        assert.ok(graph.edges.some(({ ties }) => ties.some(({ key }) => key === "members")));
      });
      plugin.azurEntryForm.open({ type: "Encyclopedia", category: "Item", name: "Glass Key" });
      check("Item creation prefills the character and ownership years from an unresolved item link", () => {
        assert.deepStrictEqual(modal.relationshipDrafts.map(({ key, link, periods }) => [key, link, periods]), [
          ["owners", "[[Ada]]", [{ from: 260, to: null }]],
        ]);
      });
      modal.submit();
      await new Promise(setImmediate);
      check("the new Item saves its ownership with the first Record", () => {
        const content = app.files["Glass Key.md"];
        assert.deepStrictEqual(Lorebook.editorHelpers.readFrontmatter(content).relationship_periods, ["owners 0260.. [[Ada]]"]);
        assert.match(content, /Glass Key is owned by \[\[Ada\]\] from year 0260/);
      });
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.itemDrafts.find((card) => card.link === "[[Glass Key]]").periods[0].to = "0280";
      await modal.saveNote(characterFields.own, characterFields.common);
      check("changing ownership years in the character editor updates the Item note", () => {
        const item = Lorebook.editorHelpers.readFrontmatter(app.files["Glass Key.md"]);
        const character = Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]);
        assert.deepStrictEqual(item.relationship_periods, ["owners 0260..0280 [[Ada]]"]);
        assert.ok(!character.relationship_periods.some((row) => row.startsWith("items ")));
      });
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.itemDrafts.find((card) => card.link === "[[Glass Key]]").periods[0].to = "0290";
      const oldCharacter = app.files["Ada.md"];
      app.files["Glass Key.md"] = app.files["Glass Key.md"].replace("owners 0260..0280", "owners 0260..0285");
      await assert.rejects(modal.saveNote(characterFields.own, characterFields.common), /Ownership on Glass Key changed/);
      check("character ownership edits preserve a concurrent change on the Item note", () => {
        assert.equal(app.files["Ada.md"], oldCharacter);
        assert.match(app.files["Glass Key.md"], /owners 0260\.\.0285/);
      });
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.itemDrafts.push({ key: "items", link: "[[Glove]]", periods: [{ from: "", to: "0220" }] });
      await modal.saveNote(characterFields.own, characterFields.common);
      await plugin.azurEntryForm.stub({ type: "Encyclopedia", category: "Item", name: "Glove" });
      check("quick Item stubs backfill the linked character's ownership as well", () => {
        const glove = Lorebook.editorHelpers.readFrontmatter(app.files["Glove.md"]);
        assert.deepStrictEqual(glove.relationship_periods, ["owners ..0220 [[Ada]]"]);
      });
      check("guided entries route each built-in type to a category folder and find legacy entries", () => {
        plugin.settings.entryFolders = { Encyclopedia: "04 - Encyclopedia", History: "05 - Chronicle", Location: "03 - Atlas" };
        const cases = [
          ["Encyclopedia", "Character", "04 - Encyclopedia/Characters"],
          ["Encyclopedia", "Faction", "04 - Encyclopedia/Factions"],
          ["History", "Treaty", "05 - Chronicle/Treaties"],
          ["Location", "City", "03 - Atlas/Cities"],
        ];
        for (const [type, category, folder] of cases) {
          plugin.azurEntryForm.open({ type, category });
          assert.strictEqual(modal.targetPath("Name"), folder + "/Name.md");
          const { own, common } = modal.fieldsFor();
          assert.ok(![...own, ...common].some((field) => field.key === "owners"));
        }
        const legacyPath = "04 - Encyclopedia/Ada.md";
        app.files[legacyPath] = app.files["Ada.md"];
        app.tfiles[legacyPath] = new TFile(legacyPath);
        plugin.azurEntryForm.open({ type: "Encyclopedia", category: "Character" });
        assert.strictEqual(modal.existingEntry("Ada", modal.targetPath("Ada")).path, legacyPath);
      });
      const imported = new TFile("Images/original.png");
      const existingCover = new TFile("Images/New Name.png");
      app.tfiles[imported.path] = imported;
      app.tfiles[existingCover.path] = existingCover;
      app.vault.getFiles = () => Object.values(app.tfiles);
      app.metadataCache.fileToLinktext = (file) => file.path;
      app.fileManager = { renameFile: async (file, path) => {
        delete app.tfiles[file.path];
        file.path = path;
        app.tfiles[path] = file;
      } };
      imported.extension = "png";
      modal.cover = imported.path;
      modal.importedCover = { file: imported, link: modal.cover };
      await modal.nameImportedCover("New Name");
      check("imported cover uses the final entry name without overwriting an existing image", () => {
        assert.strictEqual(imported.path, "Images/New Name 1.png");
        assert.strictEqual(modal.cover, imported.path);
        assert.strictEqual(app.tfiles[existingCover.path], existingCover);
      });
      modal.cover = "Images/other.png";
      await modal.nameImportedCover("Another Name");
      check("choosing another cover leaves the imported file untouched", () => {
        assert.strictEqual(imported.path, "Images/New Name 1.png");
      });

      imported.name = "New Name 1.png";
      const shared = new TFile("Images/Shared image.png");
      Object.assign(shared, { name: "Shared image.png", extension: "png" });
      app.tfiles[shared.path] = shared;
      existingCover.extension = "png";
      const resolve = app.metadataCache.getFirstLinkpathDest;
      app.metadataCache.getFirstLinkpathDest = (path) => app.tfiles[path] || resolve(path);
      const trashed = [];
      app.vault.trash = async (file, system) => {
        assert.strictEqual(system, false);
        assert.doesNotMatch(app.files["Ada.md"], /New Name 1\.png/, "remove the note reference first");
        trashed.push(file);
      };
      app.files["Ada.md"] = note("Ada", "Character", [
        "cover_image: " + imported.path,
        "inspiration_images:",
        '  - ".. [[Images/Shared image.png]]"',
      ]) + "![[Images/New Name 1.png|300]]\n";
      app.files["Ben.md"] += "\n![Shared](Images/Shared%20image.png)\n";
      const description = 'Forged for the "winter guard".\nThe grip is wrapped in blue cloth.';
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.inspirationImages[0].description = description;
      let imageFields = modal.fieldsFor();
      await modal.saveNote(imageFields.own, imageFields.common);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      check("guided save reopens an image description with its original line breaks and quotes", () => {
        assert.deepStrictEqual(modal.inspirationImages, [{ from: null, to: null, image: "[[Images/Shared image.png]]", description }]);
      });
      modal.inspirationImages[0].description = "";
      imageFields = modal.fieldsFor();
      await modal.saveNote(imageFields.own, imageFields.common);
      check("clearing an image description keeps the original image link", () => {
        assert.deepStrictEqual(Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]).inspiration_images, [".. [[Images/Shared image.png]]"]);
      });
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.queueImageRemoval(modal.cover, null);
      modal.queueImageRemoval(modal.inspirationImages[0].image, null);
      modal.cover = "";
      modal.inspirationImages = [];
      assert.deepStrictEqual(trashed, []);
      const { own, common } = modal.fieldsFor();
      await modal.saveNote(own, common);
      check("guided save trashes an unused image and keeps an image linked from another note", () => {
        assert.deepStrictEqual(trashed, [imported]);
        assert.doesNotMatch(app.files["Ada.md"], /New Name 1\.png|Shared image\.png/);
        assert.match(app.files["Ben.md"], /Shared%20image\.png/);
      });

      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.relationshipDrafts.push({ key: "friends", link: "[[Ben]]", periods: [{ from: "230", to: "250" }] });
      assert.equal(modal.relationshipProblem("Ada.md"), "");
      const fields = modal.fieldsFor();
      await modal.saveNote(fields.own, fields.common);
      check("guided edit writes periods and a dated Record from the same save", () => {
        const saved = app.files["Ada.md"];
        assert.deepEqual(Lorebook.editorHelpers.readFrontmatter(saved).relationship_periods, ["friends 0230..0250 [[Ben]]"]);
        assert.match(saved, /Ada is friends with \[\[Ben\]\].*0230.*0250/);
      });

      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.relationshipDrafts[0].periods[0].to = "260";
      app.files["Ada.md"] = app.files["Ada.md"].replace("friends 0230..0250", "friends 0230..0255");
      await assert.rejects(modal.saveNote(fields.own, fields.common), /changed while this entry was open/);
      check("guided edit preserves a concurrent relationship history change", () => {
        assert.match(app.files["Ada.md"], /friends 0230\.\.0255/);
      });

      app.files["Ada.md"] = note("Ada", "Character", [
        "friends:", '  - "[[Ben]]"', "parents:", '  - "[[Ben]]: adopted"', "relationship_periods:",
        '  - "friends 0240..0245 [[Ben.md]]"', '  - "keep this malformed row"',
      ]);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      check("one relationship card merges legacy aliases and dated periods", () => {
        assert.equal(modal.relationshipDrafts.length, 2);
        const friend = modal.relationshipDrafts.find((card) => card.key === "friends");
        assert.deepEqual(friend.periods, [{ from: 240, to: 245 }]);
        assert.deepEqual(modal.relationshipEdits(), {});
      });
      const friend = modal.relationshipDrafts.find((card) => card.key === "friends");
      friend.key = "rivals";
      friend.periods.push({ from: "0249", to: "" });
      modal.relationshipDrafts.find((card) => card.key === "parents").periods[0].from = "0220";
      assert.equal(modal.relationshipProblem("Ada.md"), "");
      await modal.saveNote(fields.own, fields.common);
      check("a change updates legacy links, dated periods, family details and the Record together", () => {
        const saved = app.files["Ada.md"];
        const fm = Lorebook.editorHelpers.readFrontmatter(saved);
        assert.deepEqual(fm.friends, []);
        assert.deepEqual(fm.parents, []);
        assert.deepEqual(fm.relationship_periods, ["keep this malformed row", "rivals 0240..0245 [[Ben.md]]", "rivals 0249.. [[Ben.md]]", "parents 0220.. [[Ben]]"]);
        assert.deepEqual(fm.tie_details, ["[[Ben]]: adopted"]);
        assert.doesNotMatch(saved, /is friends with/);
        assert.match(saved, /rival of \[\[Ben\]\] from year 0240 through year 0245/);
      });
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      const rival = modal.relationshipDrafts.find((card) => card.key === "rivals");
      rival.periods.splice(0, rival.periods.length, { from: "", to: "" });
      modal.relationshipDrafts.splice(modal.relationshipDrafts.findIndex((card) => card.key === "parents"), 1);
      await modal.saveNote(fields.own, fields.common);
      check("clearing the years restores an undated tie and removing a card removes all of its periods", () => {
        const fm = Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]);
        assert.deepEqual(fm.rivals, ["[[Ben.md]]"]);
        assert.deepEqual(fm.relationship_periods, ["keep this malformed row"]);
        assert.strictEqual(fm.tie_details, undefined);
      });
      app.files["Ada.md"] = note("Ada", "Character", ["parents:", '  - "[[Ben]]: adopted"']);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.relationshipDetails.set("Ben.md", "foster");
      await modal.saveNote(fields.own, fields.common);
      check("editing a legacy family bond replaces its inline annotation", () => {
        const fm = Lorebook.editorHelpers.readFrontmatter(app.files["Ada.md"]);
        assert.deepEqual(fm.parents, ["[[Ben]]"]);
        assert.deepEqual(fm.tie_details, ["[[Ben]]: foster"]);
        assert.match(app.files["Ada.md"], /has as parents \[\[Ben\]\] \(foster\)/);
      });

      const adaBefore = app.files["Ada.md"], benBefore = app.files["Ben.md"];
      app.files["Ben.md"] = note("Ben", "Character", ["relationship_periods:", '  - "friends 0240.. [[Ada]]"']);
      app.files["Ada.md"] = note("Ada", "Character", ["friends:", '  - "[[Ben]]"']);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      modal.relationshipDrafts[0].periods[0].from = "0250-06-15";
      assert.equal(modal.relationshipProblem("Ada.md"), "");
      await modal.saveNote(fields.own, fields.common);
      check("each note can save its own dates for the same friendship", () => {
        const saved = app.files["Ada.md"];
        assert.deepEqual(Lorebook.editorHelpers.readFrontmatter(saved).relationship_periods, ["friends 0250-06-15.. [[Ben]]"]);
        assert.match(saved, /Ada is friends with \[\[Ben\]\] from 0250-06-15/);
        assert.match(app.files["Ben.md"], /friends 0240\.\. \[\[Ada\]\]/);
      });
      app.files["Ada.md"] = adaBefore;
      app.files["Ben.md"] = benBefore;

      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      Object.assign(modal.values, { start: "0250-06-15", end: "0249" });
      modal.submit();
      check("the guided editor rejects a mixed range that ends in a prior year", () => {
        assert.match(Notice.log.at(-1), /end date must be on or after/);
        assert.ok(!modal.busy);
      });
      modal.values.end = "250";
      modal.relationshipDrafts.push({ key: "friends", link: "[[Ben]]", periods: [{ from: "250", to: "0250-07-10" }] });
      modal.inspirationImages.push({ from: "0250-06-15", to: "250", image: "[[Images/Shared image.png]]" });
      modal.submit();
      await new Promise(setImmediate);
      await plugin.azurEntryForm.edit(app.tfiles["Ada.md"]);
      check("guided dates, ties and image ranges retain their respective precision after reopening", () => {
        const saved = app.files["Ada.md"];
        const fm = Lorebook.editorHelpers.readFrontmatter(saved);
        assert.equal(fm.start, "0250-06-15");
        assert.equal(fm.end, "0250");
        assert.deepEqual(fm.relationship_periods, ["friends 0250..0250-07-10 [[Ben]]"]);
        assert.deepEqual(fm.inspiration_images, ["0250-06-15..0250 [[Images/Shared image.png]]"]);
        assert.match(saved, /^> - Ada died in year 0250 of the world's calendar\.$/m);
        const tie = modal.relationshipDrafts.find(({ key }) => key === "friends");
        assert.deepEqual(tie.periods, [{ from: 250, to: "0250-07-10" }]);
        assert.deepEqual(modal.inspirationImages.map(({ from, to }) => [from, to]), [["0250-06-15", 250]]);
      });
    } finally {
      Modal.prototype.open = open;
    }
  }

  // Wanted entries: names that are linked but have no note, with a guess at what each one is.
  check("wanted entries: unresolved links are found, counted and guessed from the property that holds them", () => {
    const W = Lorebook.wantedHelpers;
    const have = new Set(["Shah.md", "Daiyta.md"]);
    const resolve = (target) => (have.has(target) || have.has(target + ".md") ? target : null);
    const entries = [
      { path: "Shah.md", name: "Shah", type: "Encyclopedia", category: "Character", fm: { species: ["[[Changelling]]"], members: ["[[Chancellery]]", "[[Blue Blossom]]"], associated_locations: ["[[NIS]]"], allies: ["[[Daiyta]]", "[[Alice]]"], cover_image: "Shah.png", mentors: ["[[Many-Faced|the Many-Faced]] 0210"] }, links: ["Azur", "Chancellery", "Shah.png"] },
      { path: "Daiyta.md", name: "Daiyta", type: "Encyclopedia", category: "Character", fm: { species: ["[[Changelling]]"], members: ["[[Chancellery]]"], friends: ["[[Alice]]"] }, links: [] },
      { path: "Chancellery.md", name: "Chancellery", type: "Encyclopedia", category: "Faction", fm: { allies: ["[[Blue Blossom]]"], members: ["[[Shah]]", "[[Devona]]"] }, links: ["Azur#Origins"] },
    ];
    const list = W.wantedFromEntries(entries, resolve);
    const by = Object.fromEntries(list.map((x) => [x.name, x]));
    assert.ok(!by.Shah && !by.Daiyta, "names that have a note are left out");
    assert.ok(!by["Shah.png"], "a picture is not a note");
    assert.strictEqual(by.Changelling.count, 2);
    assert.deepStrictEqual(by.Changelling.guess, { type: "Encyclopedia", category: "Species" });
    assert.deepStrictEqual(by.Chancellery.guess, { type: "Encyclopedia", category: "Faction" });
    assert.strictEqual(by.NIS.guess.type, "Location");
    assert.strictEqual(by.Alice.count, 2);
    assert.strictEqual(by.Alice.guess.category, "Character");
    assert.strictEqual(by["Many-Faced"].guess.category, "Character", "an alias and a year after the link do not matter");
    assert.deepStrictEqual(by["Blue Blossom"].guess, { type: "Encyclopedia", category: "Faction" }, "a member-of link names a faction, an ally of a faction is a faction");
    assert.deepStrictEqual(by.Devona.guess, { type: "Encyclopedia", category: "Character" }, "the members of a faction are people");
    assert.strictEqual(by.Azur.guessed, false);
    assert.strictEqual(by.Azur.guess.category, "Concept", "a name found only in the text is a concept until you say otherwise");
    assert.strictEqual(by.Azur.count, 2, "a heading in the link does not make it another name");
    assert.ok(list[0].count >= list[list.length - 1].count, "most wanted first");
    assert.strictEqual(W.fitChoice([{ type: "Encyclopedia", category: "Character" }, { type: "Location", category: "Region" }, { type: "Location", category: "City" }], { type: "Location", category: "City" }), 2);
    assert.strictEqual(W.fitChoice([{ type: "Encyclopedia", category: "Character" }], { type: "History", category: "Historical Event" }), 0);
  });

  // The world in a year: entries appear when they start and fade when they end; dated ties come and go.
  check("world graph: the world in a given year", () => {
    const W = Lorebook.worldGraphHelpers;
    const q = (n, cat, fm) => ({ path: n + ".md", name: n, category: cat, type: "Encyclopedia", fm: fm || {} });
    const g = W.buildWorldGraph([
      q("Mira", "Character", { start: "0100-01-01", end: "0160-06-01", spouses: ["[[Kaz]] m. 0120, div. 0130", "[[Orin]] m. 0131"], allies: ["[[Guild]]"] }),
      q("Kaz", "Character", { start: "0095-01-01" }),
      q("Orin", "Character", { start: "0105-03-04", enemies: ["[[Guild]]"] }),
      q("Guild", "Faction", { start: "0050-01-01" }),
      q("Siege", "Historical Event", { start: "0140-01-01", end: "0141-01-01", participants: ["[[Mira]]"] }),
      q("Ageless", "Character", { allies: ["[[Guild]]"] }),
    ], (t) => (t.endsWith(".md") ? t : t + ".md"));
    assert.strictEqual(g.nodes.get("Mira.md").born, 100);
    assert.strictEqual(g.nodes.get("Mira.md").died, 160);
    assert.strictEqual(g.nodes.get("Ageless.md").born, null);
    assert.ok(g.nodes.get("Siege.md").isEvent);
    const span = W.yearSpan(g);
    assert.deepStrictEqual(span, { min: 50, max: 160 });
    assert.strictEqual(W.presence(g.nodes.get("Kaz.md"), 90), "before");
    assert.strictEqual(W.presence(g.nodes.get("Kaz.md"), 400), "here", "no end date: still here");
    assert.strictEqual(W.presence(g.nodes.get("Mira.md"), 170), "gone");
    assert.strictEqual(W.presence(g.nodes.get("Siege.md"), 300), "here", "an event never departs");
    assert.strictEqual(W.presence(g.nodes.get("Ageless.md"), 1), "here", "no start date: always here");
    const edge = (a, b) => g.edges.find((e) => e.a === (a < b ? a : b) + ".md" && e.b === (a < b ? b : a) + ".md");
    const mk = edge("Mira", "Kaz"), mo = edge("Mira", "Orin"), mg = edge("Mira", "Guild");
    assert.ok(W.tieActive(mk, 125) && !W.tieActive(mk, 119) && !W.tieActive(mk, 131), "m. 0120, div. 0130");
    assert.ok(W.tieActive(mo, 500) && !W.tieActive(mo, 130), "m. 0131 and no end");
    assert.ok(W.tieActive(mg, 1), "a tie without years always holds");
    const at = (y, f) => W.filterGraph(g, Object.assign({ year: y }, f || {}));
    const y60 = at(60, { everyone: true });
    assert.ok(y60.nodes.has("Guild.md") && y60.nodes.has("Ageless.md"), "the guild and the undated entry are there");
    assert.ok(!y60.nodes.has("Mira.md") && !y60.nodes.has("Kaz.md") && !y60.nodes.has("Orin.md"), "nobody who has not begun");
    const y125 = at(125);
    assert.ok(y125.nodes.has("Mira.md") && y125.nodes.has("Kaz.md") && y125.nodes.has("Orin.md"));
    assert.ok(y125.edges.some((e) => e === mk) && !y125.edges.some((e) => e === mo), "Kaz is the spouse in 125, Orin not yet");
    const y150 = at(150);
    assert.ok(y150.edges.some((e) => e === mo) && !y150.edges.some((e) => e === mk));
    assert.ok(at(170).gone.has("Mira.md"), "Mira has ended by 170");
    assert.strictEqual(W.filterGraph(g, {}).gone.size, 0, "without a year nobody is gone");
    assert.strictEqual(W.ageText(g.nodes.get("Mira.md"), 125), "aged 25");
    assert.strictEqual(W.ageText(g.nodes.get("Guild.md"), 150), "100 years old");
    assert.strictEqual(W.ageText(g.nodes.get("Mira.md"), 170), "ended 0160");
    assert.strictEqual(W.ageText(g.nodes.get("Siege.md"), 150), "");
    assert.strictEqual(W.ageText(g.nodes.get("Ageless.md"), 150), "");
    // a window of years: an entry is shown if it overlaps the window, and gone only if it ended before it began
    assert.strictEqual(W.presence(g.nodes.get("Kaz.md"), 80, 100), "here", "starts inside the window");
    assert.strictEqual(W.presence(g.nodes.get("Kaz.md"), 80, 90), "before", "starts after the window");
    assert.strictEqual(W.presence(g.nodes.get("Mira.md"), 150, 200), "here", "ends inside the window");
    assert.strictEqual(W.presence(g.nodes.get("Mira.md"), 161, 200), "gone", "ended before the window");
    assert.ok(W.tieActive(mk, 100, 121) && W.tieActive(mk, 129, 300) && !W.tieActive(mk, 131, 300) && !W.tieActive(mk, 1, 119), "a dated tie counts if it lasted at any time in the window");
    const wide = W.filterGraph(g, { year: 110, yearTo: 140 });
    assert.ok(wide.edges.some((e) => e === mk) && wide.edges.some((e) => e === mo || e.keys.includes("spouses")), "both marriages fall in 110-140");
    assert.ok(W.filterGraph(g, { year: 125, yearTo: 125 }).edges.every((e) => e !== mo), "a single year is a window of one");
    assert.strictEqual(W.filterGraph(g, { year: 161, yearTo: 170 }).gone.has("Mira.md"), true);
    const hideEnded = (year, yearTo) => W.filterGraph(g, { year, yearTo, hideEnded: true, everyone: true });
    assert.ok(hideEnded(159).nodes.has("Mira.md"));
    assert.ok(at(160).nodes.has("Mira.md"), "the default keeps entries in their end year");
    const endYear = hideEnded(160);
    assert.ok(!endYear.nodes.has("Mira.md"), "the toggle hides entries starting in their end year");
    assert.ok(endYear.edges.every(({ a, b }) => a !== "Mira.md" && b !== "Mira.md"));
    assert.ok(endYear.nodes.has("Siege.md") && endYear.nodes.has("Ageless.md"));
    assert.ok(hideEnded(150, 170).nodes.has("Mira.md"), "an entry that was active before it ended stays in the range");
    assert.ok(!hideEnded(160, 170).nodes.has("Mira.md"));
    assert.ok(hideEnded().nodes.has("Mira.md"), "the toggle only filters on a dated view");
    const { normalizeGraphView } = require("../src/world-graph-saved");
    assert.strictEqual(normalizeGraphView({}).hideEnded, false);
    assert.strictEqual(normalizeGraphView({ hideEnded: true }).hideEnded, true);
    assert.strictEqual(W.yearOf(new Date("0234-01-01T00:00:00Z")), 234);
    assert.strictEqual(W.yearOf("0234"), 234);
    assert.strictEqual(W.yearOf(""), null);
  });

  // Folio: the pure parts, and the drawing run against a recording context.
  check("folio: the text helpers and a full page drawn on a recording context", () => {
    const F = Lorebook.folioHelpers;
    assert.strictEqual(F.plainText("**Shah** is [[Chancellery|the Chancellery]]'s [[Ghost#Rank]] and *loved*."), "Shah is the Chancellery's Ghost and loved.");
    const measure = (t) => t.length * 10;
    const lines = F.wrapLines("one two three four five six seven", () => 100, measure);
    assert.deepStrictEqual(lines, ["one two", "three four", "five six", "seven"]);
    const clamped = F.clampLines(lines, 2, () => 100, measure);
    assert.strictEqual(clamped.length, 2);
    assert.ok(/…$/.test(clamped[1]) && measure(clamped[1]) <= 100, clamped[1]);
    assert.deepStrictEqual(F.folioFacts({ species: ["[[Changelling]]"], role: ["Ghost", "Observer"], status: "Alive", threat_level: "", era: [] }), [["Species", "Changelling"], ["Role", "Ghost, Observer"], ["Status", "Alive"]]);
    assert.strictEqual(F.folioDates({ start: "0234-01-01" }, "Character"), "b. 0234");
    assert.strictEqual(F.folioDates({ start: "0210-01-01", end: "0290-05-05" }, "Faction"), "0210 to 0290");
    assert.strictEqual(F.folioDates({}, "Character"), "");
    const ties = F.folioTies([{ kind: "enemies", name: "Staisy" }, { kind: "romantic", name: "Alice" }, { kind: "enemies", name: "Fulcrum" }], { enemies: "Enemies", romantic: "Romantic" }, ["romantic", "family", "friends", "enemies"], 6, 8);
    assert.deepStrictEqual(ties.map((t) => t.kind), ["romantic", "enemies"]);
    assert.deepStrictEqual(ties[1].names, ["Fulcrum", "Staisy"]);
    const drawn = [];
    const rects = [];
    const ctx = new Proxy({ measureText: (t) => ({ width: String(t).length * 16 }), fillText: (t) => drawn.push(t), fillRect: (...a) => rects.push(a) }, {
      get: (o, k) => (k in o ? o[k] : () => {}),
      set: (o, k, v) => { o[k] = v; return true; },
    });
    const model = { name: "Shah", category: "Character", dates: "b. 0234", facts: [["Species", "Changelling"], ["Role", "Ghost, Observer, Root"]], summary: "Shah is a Ghost of the Chancellery with her own motives. ".repeat(12), ties: ties, world: "Azur" };
    const pal = { paper: "#eee", card: "#fff", ink: "#222", muted: "#666", rubric: "#a02616", gold: "#b8913a", hair: "#ccc", kinds: { enemies: "#a00", romantic: "#c36" } };
    const fonts = { display: "serif", label: "serif", body: "serif", title: "serif" };
    const left = F.drawFolio(ctx, model, pal, fonts, null, F.PAGE);
    assert.ok(drawn.includes("Shah") && drawn.includes("Argumentum") && drawn.includes("Ties") && drawn.includes("Species") && drawn.includes("Lorebook folio") && drawn.includes("Azur"), drawn.join("|"));
    assert.ok(drawn.includes("CHARACTER"));
    assert.ok(Array.isArray(left.clipped));
    // a very long name still fits the page, and an entry with nothing written still draws
    // the v2 looks draw the same words with their own frame, corner marks, rule and seal
    for (const look of ["atlas", "museum", "chronicle"]) {
      drawn.length = 0;
      F.drawFolio(ctx, model, Object.assign({}, pal, { look, labelCase: look === "atlas" ? "none" : "uppercase" }), fonts, null, F.PAGE);
      assert.ok(drawn.includes("Shah") && drawn.includes("Argumentum") && drawn.includes("Ties") && drawn.includes("Azur"), look);
      assert.ok(look === "atlas" ? drawn.includes("Character") && !drawn.includes("CHARACTER") : drawn.includes("CHARACTER"), look);
    }
    const bare = F.drawFolio(ctx, Object.assign({}, model, { name: "The Honourable and Most Ancient Order of the Nine Lanterns of the Brinescript", summary: "", ties: [], facts: [] }), pal, fonts, null, F.PAGE);
    assert.ok(Array.isArray(bare.clipped));
    assert.ok(drawn.includes("Nothing has been written here yet."));
  });

  // ---- privacy and the player export ----
  const PR = Lorebook.privacyHelpers;
  const GROUPS = { Players: ["Alex", "Mira"], "Co-writers": ["Nikita", "Sam"] };

  check("privacy: a note without visible_to, or for everyone, is seen by all", () => {
    assert.ok(PR.canSee({}, "Alex", GROUPS));
    assert.ok(PR.canSee({ visibleTo: null }, "Alex", GROUPS));
    assert.ok(PR.canSee({ visibleTo: "everyone" }, "Alex", GROUPS));
    assert.ok(PR.canSee({ visibleTo: ["Everyone"], author: "Nikita" }, "Alex", GROUPS));
    assert.ok(PR.canSee({ visibleTo: "" }, "Alex", GROUPS));
  });
  check("privacy: an empty list is a private draft, only the author sees it", () => {
    assert.ok(!PR.canSee({ author: "Nikita", visibleTo: [] }, "Alex", GROUPS));
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: [] }, "Nikita", GROUPS));
    assert.ok(PR.canSee({ author: "  nikita ", visibleTo: [] }, "NIKITA", GROUPS), "names compare trimmed and without case");
    assert.ok(!PR.canSee({ visibleTo: [] }, "Alex", GROUPS), "no author means nobody");
  });
  check("privacy: a list names people and groups, and the author is always in", () => {
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: ["Players"] }, "Mira", GROUPS), "through a group");
    assert.ok(!PR.canSee({ author: "Nikita", visibleTo: ["Players"] }, "Sam", GROUPS));
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: ["Sam", "alex"] }, "Alex", GROUPS), "by name");
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: ["Players"] }, "Nikita", GROUPS), "the author");
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: "Players, Sam" }, "Sam", GROUPS), "a text list");
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: ["[[Alex]]"] }, "Alex", GROUPS), "a link names a person");
    assert.ok(!PR.canSee({ author: "Nikita", visibleTo: ["Players"] }, "Alex", {}), "a group nobody defined has no members");
  });
  check("privacy: with no name on this device every rule is off", () => {
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: [] }, "", GROUPS));
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: ["Sam"] }, null, GROUPS));
    assert.ok(PR.canSee({ author: "Nikita", visibleTo: [] }, "   ", GROUPS));
  });
  check("privacy: secret callouts name their audience", () => {
    assert.strictEqual(PR.secretAudience("", "Players").join(), "players");
    assert.strictEqual(PR.secretAudience("Players, Alex", "").join(), "players,alex");
    assert.strictEqual(PR.secretAudience("", "").length, 0, "no names: the author only");
    assert.strictEqual(PR.secretAudience("", "Secret").length, 0, "the default title is not a name");
    assert.strictEqual(PR.secretAudience("", "Everyone"), null);
  });

  const NOTE = [
    "---", "type: Encyclopedia", "author: Nikita", "---", "# Shah", "",
    "Open text.", "",
    "> [!secret] Players", "> The players may read this.", "> Second line.", "",
    "Between.", "",
    "> [!secret]", "> Only the author.", "",
    "> [!secret|Co-writers]", "> Writers only.",
    "> > nested quote", "",
    "```", "> [!secret] in code", "```", "",
    "> [!note] Not secret", "> A normal note.", "",
  ].join("\n");
  check("strip secrets: removes the callouts the reader may not see and nothing else", () => {
    const asPlayer = (aud) => PR.audienceHas(aud, "mira", GROUPS);
    const r = PR.stripSecrets(NOTE, asPlayer);
    assert.strictEqual(r.removed, 2);
    assert.ok(r.text.includes("The players may read this."), "the one for players stays");
    assert.ok(!r.text.includes("Only the author") && !r.text.includes("Writers only") && !r.text.includes("nested quote"));
    assert.ok(r.text.includes("in code"), "a fenced example is left alone");
    assert.ok(r.text.includes("A normal note."));
    assert.ok(!/\n\n\n/.test(r.text), "no stack of empty lines is left behind");
    assert.ok(r.text.startsWith("---\ntype: Encyclopedia"), "frontmatter is untouched");
    assert.strictEqual(PR.stripSecrets(NOTE, () => true).text, NOTE, "everything visible: unchanged");
    assert.strictEqual(PR.stripSecrets(NOTE, () => false).removed, 3);
    const crlf = PR.stripSecrets(NOTE.replace(/\n/g, "\r\n"), asPlayer);
    assert.ok(!/[^\r]\n/.test(crlf.text), "line endings stay CRLF");
  });
  check("strip secrets: the viewer rule with an author", () => {
    const asNikita = (aud) => PR.canSee({ author: "Nikita", visibleTo: aud }, "Nikita", GROUPS);
    assert.strictEqual(PR.stripSecrets(NOTE, asNikita).removed, 0, "the author sees all");
    const asSam = (aud) => PR.canSee({ author: "Nikita", visibleTo: aud }, "Sam", GROUPS);
    const r = PR.stripSecrets(NOTE, asSam);
    assert.ok(r.text.includes("Writers only") && !r.text.includes("Only the author") && !r.text.includes("The players may read"));
  });

  const isKept = (t) => !/^(Hidden|Secret Lair)/.test(t.split("/").pop());
  check("rewrite links: a link to a left-out note becomes plain text", () => {
    const md = "---\nx: [[Hidden One]]\n---\nSee [[Hidden One]], [[Hidden One|the friend]], [[Shah]] and [[Hidden Two#Part|alias]].\nPic ![[map.png|300]] and ![[Hidden Embed]] and [text](Hidden%20Page.md) and [web](https://x.org).\n```\n[[Hidden Code]]\n```\n`[[Hidden Inline]]`\n";
    const r = PR.rewriteLinks(md, isKept);
    assert.ok(r.text.includes("See Hidden One, the friend, [[Shah]] and alias."), r.text);
    assert.ok(r.text.includes("![[map.png|300]]") && r.text.includes("and Hidden Embed and text and [web](https://x.org)"), r.text);
    assert.ok(r.text.includes("[[Hidden Code]]") && r.text.includes("`[[Hidden Inline]]`"), "code is left alone");
    assert.ok(r.text.includes("x: [[Hidden One]]"), "the frontmatter is handled separately");
    assert.strictEqual(r.changed, 5);
  });
  check("rewrite frontmatter: scalars become text, list items go, private keys go", () => {
    const fm = ["type: Encyclopedia", "author: Nikita", "visible_to:", "  - Players", "patron: \"[[Hidden One]]\"", "friend: \"[[Shah|Shah the Great]]\"",
      "allies:", "  - \"[[Shah]]\"", "  - \"[[Hidden Two]]\"", "enemies:", "  - \"[[Hidden Three]]\"", "rivals: [\"[[Shah]]\", \"[[Hidden Four]]\"]",
      "gm_notes: secret plan", "cover_image: map.png", "aliases: [A, B]"].join("\n");
    const r = PR.rewriteFrontmatter(fm, isKept, ["visible_to", "gm_notes"]);
    const lines = r.text.split("\n");
    assert.ok(!lines.some((l) => /visible_to|Players|gm_notes|secret plan/.test(l)), r.text);
    assert.ok(lines.includes("patron: \"Hidden One\""), r.text);
    assert.ok(lines.includes("friend: \"[[Shah|Shah the Great]]\""));
    assert.ok(lines.includes("allies:") && lines.includes("  - \"[[Shah]]\"") && !lines.some((l) => l.includes("Hidden Two")));
    assert.ok(!lines.some((l) => l.startsWith("enemies")), "a list left empty goes away");
    assert.ok(lines.includes("rivals: [\"[[Shah]]\"]"), r.text);
    assert.ok(lines.includes("cover_image: map.png") && lines.includes("aliases: [A, B]") && lines.includes("author: Nikita"));
    assert.deepStrictEqual(r.dropped.slice().sort(), ["enemies", "gm_notes", "visible_to"]);
  });
  check("clean note: secrets, links, visible_to and private properties in one pass", () => {
    const md = "---\ntype: Encyclopedia\nauthor: Nikita\nvisible_to:\n  - Players\nally: \"[[Hidden One]]\"\ngm_notes: x\n---\n# Shah\nTalks to [[Hidden One]].\n\n> [!secret] Co-writers\n> hidden\n";
    const aud = PR.exportAudience({ type: "group", name: "players" }, GROUPS);
    const r = PR.cleanNote(md, aud, GROUPS, isKept, ["gm_notes"]);
    assert.strictEqual(r.secrets, 1);
    assert.ok(r.text.startsWith("---\ntype: Encyclopedia\nauthor: Nikita\nally: \"Hidden One\"\n---\n# Shah\nTalks to Hidden One.\n"), r.text);
    assert.ok(!/visible_to|gm_notes|Co-writers/.test(r.text), r.text);
  });
  check("clean note: the auto-generated Record is left out, so it cannot name a hidden note", () => {
    const md = "---\ntype: Encyclopedia\nauthor: Nikita\n---\n# Shah\nText.\n\n> [!azur-auto]- Record (auto-generated)\n> - Shah is a character.\n> - Shah is allied with Hidden One.\n";
    const aud = PR.exportAudience({ type: "group", name: "players" }, GROUPS);
    const r = PR.cleanNote(md, aud, GROUPS, isKept, []);
    assert.ok(!/Hidden One|azur-auto|Record/.test(r.text), r.text);
    assert.ok(/# Shah\nText\./.test(r.text), r.text);
  });
  check("bases: a card that shows the name as plain text is tied to its note by name", () => {
    const pick = PR.basesPick;
    assert.strictEqual(pick([{ prop: "file.name", href: "", name: "Blue Blossom" }]), "\u0000Blue Blossom");
    assert.strictEqual(pick([{ prop: "file.name", href: "A.md", isPath: true }, { prop: "file.name", href: "", name: "Other" }]), "A.md", "a link still wins");
    assert.strictEqual(pick([{ prop: "role", href: "", name: "Ghost" }]), null, "only the file.name cell counts");
    const verdicts = PR.basesVerdicts(["\u0000Shah", "\u0000Zed", null], "Mira", (h) => (h === "\u0000Shah" ? "Shah.md" : null), (p) => p !== "Shah.md");
    assert.deepStrictEqual(verdicts, ["hide", "keep", "keep"]);
  });
  check("face zoom: the point and the zoom are one value, old notes still read", () => {
    const F = Lorebook.focusHelpers;
    assert.deepStrictEqual(F.parse("48% 22%"), { x: 48, y: 22, z: 1 }, "an old value has no zoom");
    assert.deepStrictEqual(F.parse("48% 22% 200%"), { x: 48, y: 22, z: 2 });
    assert.deepStrictEqual(F.parse("10 20 150"), { x: 10, y: 20, z: 1.5 });
    assert.strictEqual(F.parse("48% 22% 900%").z, 4, "no more than four times");
    assert.strictEqual(F.parse("48% 22% 50%").z, 1, "no less than the whole picture");
    assert.strictEqual(F.parse("nothing"), null);
    assert.strictEqual(F.format({ x: 48.4, y: 22.2 }), "48% 22%");
    assert.strictEqual(F.format({ x: 48, y: 22, z: 1 }), "48% 22%", "100% is not written");
    assert.strictEqual(F.format({ x: 48, y: 22, z: 2 }), "48% 22% 200%");
    assert.deepStrictEqual(F.parse(F.format({ x: 30, y: 40, z: 2.5 })), { x: 30, y: 40, z: 2.5 });
    // zooming in makes the picture bigger in the box, still centred on the point as far as the edges allow
    const fit = F.crop(400, 600, 100, 100, { x: 50, y: 30 });
    const close = F.crop(400, 600, 100, 100, { x: 50, y: 30, z: 2 });
    assert.ok(Math.abs(close.w - fit.w * 2) < 1e-6 && Math.abs(close.h - fit.h * 2) < 1e-6, "twice as big");
    assert.ok(close.x <= 0 && close.y <= 0 && close.x + close.w >= 100 && close.y + close.h >= 100, "still covers the box");
    const mid = (r) => ({ x: (50 - r.x) / r.w, y: (50 - r.y) / r.h });
    assert.ok(Math.abs(mid(close).x - 0.5) < 1e-6 && Math.abs(mid(close).y - 0.3) < 1e-6, "the point stays in the middle");
  });
  check("export plan: judged as the audience, not as the exporting author", () => {
    const notes = [
      { path: "a.md", fm: { author: "Nikita" } },
      { path: "b.md", fm: { author: "Nikita", visible_to: [] } },
      { path: "c.md", fm: { author: "Nikita", visible_to: ["Players"] } },
      { path: "d.md", fm: { author: "Nikita", visible_to: ["Alex"] } },
      { path: "e.md", fm: { author: "Nikita", visible_to: ["Alex", "Mira"] } },
      { path: "f.md", fm: { author: "Nikita", visible_to: ["Co-writers"] } },
      { path: "g.md", fm: { author: "Alex", visible_to: [] } },
      { path: "h.md", fm: null },
      { path: "Templates/i.md", fm: {} },
    ];
    const players = PR.exportAudience({ type: "group", name: "Players" }, GROUPS);
    const plan = PR.exportPlan(notes, players, GROUPS, { skip: (p) => p.startsWith("Templates/") });
    assert.deepStrictEqual(plan.kept, ["a.md", "c.md", "e.md", "h.md"], "the group sees what names it, or what all its members may see");
    assert.deepStrictEqual(plan.left, ["b.md", "d.md", "f.md", "g.md", "Templates/i.md"]);
    const alex = PR.exportPlan(notes, PR.exportAudience({ type: "person", name: "Alex" }, GROUPS), GROUPS, { skip: (p) => p.startsWith("Templates/") });
    assert.deepStrictEqual(alex.kept, ["a.md", "c.md", "d.md", "e.md", "g.md", "h.md"], "a person sees their own notes and the ones for them");
    assert.strictEqual(PR.exportAudience({ type: "group", name: "Nobody" }, GROUPS), null);
    const empty = PR.exportAudience({ type: "group", name: "Empty" }, { Empty: [] });
    assert.ok(PR.exportCanSee(["empty"], "Nikita", empty, { Empty: [] }), "a group sees what names it");
    assert.ok(!PR.exportCanSee(["Alex"], "Nikita", empty, { Empty: [] }), "an empty group sees nothing else");
    assert.ok(PR.exportCanSee(null, "Nikita", empty, { Empty: [] }), "except what is for everyone");
  });
  check("export: used attachments and canvases", () => {
    const used = PR.usedTargets("![[a.png|200]] [[Note#H|x]] ![pic](img/b.jpg) [web](http://x) ![[c.pdf]]").map((u) => u.target);
    assert.deepStrictEqual(used, ["a.png", "Note", "c.pdf", "img/b.jpg"]);
    const canvas = JSON.stringify({ nodes: [{ id: "1", type: "file", file: "Hidden.md" }, { id: "2", type: "file", file: "Shah.md" }, { id: "3", type: "text", text: "see [[Hidden One]]" }, { id: "4", type: "file", file: "pic.png" }],
      edges: [{ id: "e1", fromNode: "1", toNode: "2" }, { id: "e2", fromNode: "2", toNode: "3" }] });
    const r = PR.filterCanvas(canvas, (p) => p !== "Hidden.md", (t) => PR.rewriteLinks(t, isKept).text);
    const doc = JSON.parse(r.text);
    assert.strictEqual(r.removed, 1);
    assert.deepStrictEqual(doc.nodes.map((n) => n.id), ["2", "3", "4"]);
    assert.deepStrictEqual(doc.edges.map((e) => e.id), ["e2"]);
    assert.strictEqual(doc.nodes[1].text, "see Hidden One");
    assert.strictEqual(PR.filterCanvas("not json", () => true), null);
  });
  check("groups: one per line or JSON, and a bad value is refused", () => {
    assert.deepStrictEqual(PR.parseGroups("Players: Alex, Mira\n# comment\nCo-writers: Nikita"), { Players: ["Alex", "Mira"], "Co-writers": ["Nikita"] });
    assert.deepStrictEqual(PR.parseGroups("{\"Players\": [\"Alex\"]}"), { Players: ["Alex"] });
    assert.deepStrictEqual(PR.parseGroups("  "), {});
    assert.strictEqual(PR.parseGroups("no colon here"), null);
    assert.strictEqual(PR.parseGroups("{\"A\": 5}"), null);
    assert.strictEqual(PR.parseGroups("{broken"), null);
    assert.strictEqual(PR.groupsText({ Players: ["Alex", "Mira"] }), "Players: Alex, Mira");
  });

  // Bases: which rendered items are hidden for a viewer.
  check("bases: an item is tied to a note by its file.name link, else by the first exact file path", () => {
    const PR = Lorebook.privacyHelpers;
    const C = (prop, href, isPath) => ({ prop, href, isPath: !!isPath });
    assert.strictEqual(PR.basesPick([C("note.region", "Elsewhere", false), C("file.name", "04/Shah.md", true)]), "04/Shah.md", "file.name wins over an earlier link property");
    assert.strictEqual(PR.basesPick([C("note.region", "Elsewhere", false), C("file.links", "04/Daiyta.md", true)]), "04/Daiyta.md", "no file.name: the first exact path");
    assert.strictEqual(PR.basesPick([C("note.region", "Elsewhere", false)]), null, "link text alone is not a note");
    assert.strictEqual(PR.basesPick([]), null);
    assert.strictEqual(PR.basesPick(null), null);
  });
  check("bases: hide the notes the viewer may not see, keep what cannot be tied, nothing without a name", () => {
    const PR = Lorebook.privacyHelpers;
    const paths = { "E/Shah.md": "E/Shah.md", "E/Daiyta.md": "E/Daiyta.md", Daiyta: "E/Daiyta.md", Map: null };
    const pathOf = (h) => paths[h] || null;
    const hrefs = ["E/Shah.md", "E/Daiyta.md", "Daiyta", null, "", "Map", "Unknown"];
    const may = (p) => p !== "E/Daiyta.md";
    assert.deepStrictEqual(PR.basesVerdicts(hrefs, "Mira", pathOf, may), ["show", "hide", "hide", "keep", "keep", "keep", "keep"]);
    assert.deepStrictEqual(PR.basesVerdicts(hrefs, "", pathOf, may), hrefs.map(() => "show"), "no name on this device: nothing hidden");
    assert.deepStrictEqual(PR.basesVerdicts(hrefs, "  ", pathOf, may), hrefs.map(() => "show"));
    assert.deepStrictEqual(PR.basesVerdicts([], "Mira", pathOf, may), []);
    assert.deepStrictEqual(PR.basesVerdicts(undefined, "Mira", pathOf, may), []);
  });

  check("timeline year range includes overlapping entries and excludes the next year", () => {
    const { buildTimeline, timelineOverlapsYears } = Lorebook.timelineHelpers;
    const { items } = buildTimeline([
      { name: "Earlier", fm: { start: "0249-12-31" } },
      { name: "Ongoing", fm: { start: "0249-12-31", status: "Active" } },
      { name: "Spans the window", fm: { start: "0249-12-31", end: "0251-01-01" } },
      { name: "Last day", fm: { start: "0250-12-31" } },
      { name: "Next year", fm: { start: "0251-01-01" } },
    ]);
    assert.deepStrictEqual(items.filter((item) => timelineOverlapsYears(item, 250, 250)).map((item) => item.name),
      ["Ongoing", "Spans the window", "Last day"]);
    assert.strictEqual(items.filter((item) => timelineOverlapsYears(item, "", 250)).length, 4);
    assert.strictEqual(items.filter((item) => timelineOverlapsYears(item, 250, "")).length, 4);
  });

  check("relationship history gives World Graph a dated snapshot without reviving reciprocal links", () => {
    const W = Lorebook.worldGraphHelpers;
    const person = (name, fm) => ({ path: name + ".md", name, category: "Character", fm });
    const people = [
      person("Ada", { friends: ["[[Ben]]"], relationship_periods: [
        "friends 0230..0250 [[Ben]]", "enemies 0251..0260 [[Ben]]",
        "friends 0270.. [[Ben]]", "respect ..0252 [[Ben]]", "afraid_of 0240..0240 [[Ben]]",
        "rivals 0250..0200 [[Ben]]", "friends 0230..0250 [[Hidden]]",
      ] }),
      person("Ben", { friends: ["[[Ada]]"], relationship_periods: ["friends 0230..0250 [[Ada]]", "respect 0251..0251 [[Ada]]"] }),
    ];
    const graph = W.buildWorldGraph(people, (target) => target + ".md", { showUnresolved: true });
    const at = (year, filters) => W.filterGraph(graph, { year, ...filters }).edges[0];
    assert.equal(graph.nodes.size, 2);
    assert.deepEqual(W.yearSpan(graph), { min: 230, max: 270 });
    assert.deepEqual(new Set(at(250).keys), new Set(["friends", "respect"]));
    assert.deepEqual(new Set(at(251).keys), new Set(["enemies", "respect"]));
    assert.equal(at(251).ties.filter((tie) => tie.key === "respect").length, 2, "respect keeps its direction");
    assert.equal(at(252).ties.filter((tie) => tie.key === "respect").length, 1);
    assert.equal(at(240).keys.includes("afraid_of"), true);
    assert.equal(at(241).keys.includes("afraid_of"), false);
    assert.equal(at(260).kind, "enemies");
    assert.equal(at(265), undefined);
    assert.equal(at(270).kind, "friends");
    assert.deepEqual(at(250, { hiddenKinds: new Set(["friends"]) }).keys, ["respect"]);
    assert.deepEqual(at(250, { yearTo: 251, hiddenKinds: new Set(["respect"]) }).keys.sort(), ["enemies", "friends"]);
    const friend = at(250).ties.find((tie) => tie.key === "friends");
    assert.deepEqual(friend.periods, [{ from: 230, to: 250 }]);
    assert.match(W.tieSentence(friend, (id) => id.split(".")[0]), /0230.*0250/);
  });

  check("an existing marriage date only limits that tie when the pair has another undated link", () => {
    const W = Lorebook.worldGraphHelpers;
    const entries = [
      { path: "Ada.md", name: "Ada", category: "Character", fm: { spouses: ["[[Ben]]"], friends: ["[[Ben]]"], tie_details: ["[[Ben]]: m. 0250, div. 0260"] } },
      { path: "Ben.md", name: "Ben", category: "Character", fm: { spouses: ["[[Ada]]"] } },
    ];
    const graph = W.buildWorldGraph(entries, (target) => target + ".md");
    assert.deepEqual(W.filterGraph(graph, { year: 249 }).edges[0].keys, ["friends"]);
    assert.match(W.filterGraph(graph, { year: 250 }).edges[0].keys.join(" "), /spouses/);
    assert.deepEqual(W.filterGraph(graph, { year: 261 }).edges[0].keys, ["friends"]);
  });

  check("World Graph popup groups names and shows personal attitudes only on their source", () => {
    const W = Lorebook.worldGraphHelpers;
    const person = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm });
    const astra = person("Astra", { family: ["[[Anuris]]", "[[Anda]]", "[[Aegon]]", "[[Aegon]]"], enemies: ["[[Echocon]]"] });
    const echocon = person("Echocon", { romantic: ["[[Astra]]"], afraid_of: ["[[Astra]]"], respect: ["[[Astra]]"], deep_hatred: ["[[Astra]]"], relationship_periods: ["romantic 0650..0680 [[Astra]]"] });
    const entries = [astra, echocon, person("Anuris"), person("Anda"), person("Aegon")];
    const graph = () => W.buildWorldGraph(entries, (target) => target + ".md");
    const card = (node, { year = 670, hiddenKinds } = {}) => {
      const world = graph();
      const shown = W.filterGraph(world, { year, hiddenKinds });
      const neighbors = shown.edges.filter(({ a, b }) => a === node || b === node)
        .map((edge) => ({ edge, to: edge.a === node ? edge.b : edge.a }));
      const { groups, count } = W.groupCardRelationships(node, neighbors, (id) => world.nodes.get(id).name);
      return { count, roles: Object.fromEntries(groups.map(({ role, names }) => [role, names])) };
    };
    assert.deepEqual(card("Astra.md"), { count: 4, roles: { kin: ["Aegon", "Anda", "Anuris"], enemy: ["Echocon"] } });
    assert.deepEqual(card("Echocon.md"), { count: 1, roles: {
      "romantic interest in": ["Astra"], enemy: ["Astra"], fears: ["Astra"], respects: ["Astra"], hates: ["Astra"],
    } });
    assert.equal(card("Echocon.md", { year: 681 }).roles["romantic interest in"], undefined);
    assert.equal(card("Echocon.md", { hiddenKinds: new Set(["romantic"]) }).roles["romantic interest in"], undefined);
    delete astra.fm.enemies;
    assert.deepEqual(card("Astra.md"), { count: 3, roles: { kin: ["Aegon", "Anda", "Anuris"] } });
    const edge = graph().edges.find(({ a, b }) => a === "Astra.md" && b === "Echocon.md");
    assert.equal(edge.dir, "ba");
    assert.match(W.tieSentence(edge.ties.find((tie) => tie.key === "romantic"), (id) => id.slice(0, -3)),
      /^Echocon has romantic interest in Astra/);
    astra.fm.romantic = ["[[Echocon]]"];
    assert.deepEqual(card("Astra.md").roles["romantic interest in"], ["Echocon"]);
    assert.equal(card("Astra.md").roles["romantic interest from"], undefined);
  });

  check("World Graph uses specific family roles before kin in cards and threads", () => {
    const W = Lorebook.worldGraphHelpers;
    const person = (name, fm = {}) => ({ path: name + ".md", name, category: "Character", fm });
    const graph = W.buildWorldGraph([
      person("Ada", { family: ["[[Ben]]", "[[Cora]]", "[[Dara]]", "[[Ena]]"], parents: ["[[Cora]]"], friends: ["[[Ben]]"] }),
      person("Ben", { relationship_periods: ["siblings 0250..0260 [[Ada]]"] }),
      person("Cora"), person("Dara", { parents: ["[[Ada]]"] }), person("Ena"),
    ], (target) => target + ".md");
    const nameOf = (id) => graph.nodes.get(id).name;
    const at = (year) => W.filterGraph(graph, { year }).edges;
    const card = (id, edges) => W.groupCardRelationships(id, edges.filter(({ a, b }) => a === id || b === id)
      .map((edge) => ({ edge, to: edge.a === id ? edge.b : edge.a })), nameOf);
    const roles = (card) => Object.fromEntries(card.groups.map(({ role, names }) => [role, names]));

    const during = at(250);
    const ada = card("Ada.md", during);
    assert.equal(ada.count, 4);
    assert.deepEqual(roles(ada), { parent: ["Cora"], child: ["Dara"], sibling: ["Ben"], kin: ["Ena"], friend: ["Ben"] });
    assert.deepEqual(roles(card("Cora.md", during)), { child: ["Ada"] });
    assert.deepEqual(roles(card("Ben.md", during)), { sibling: ["Ada"], friend: ["Ada"] });
    const sibling = during.find(({ b }) => b === "Ben.md");
    assert.deepEqual(W.threadWords(sibling), ["sibling", "friend"]);
    assert.equal(sibling.dir, "both");
    assert.match(W.tieSentence(W.sortedTies(sibling)[0], nameOf), /Ben is a sibling of Ada/);
    assert.deepEqual(roles(card("Ben.md", at(249))), { kin: ["Ada"], friend: ["Ada"] });
    assert.deepEqual(roles(card("Ben.md", at(261))), { kin: ["Ada"], friend: ["Ada"] });
    assert.deepEqual(roles(card("Ben.md", at(null))), { sibling: ["Ada"], friend: ["Ada"] });

    const undated = W.buildWorldGraph([person("Ada", { siblings: ["[[Ben]]"] }), person("Ben")], (target) => target + ".md");
    assert.equal(W.filterGraph(undated).edges[0].dir, "both");
    assert.deepEqual(W.threadWords(W.filterGraph(undated).edges[0]), ["sibling"]);
  });

  check("relationship history supports rejoining, open bounds and precise validation", () => {
    const { parseRelationshipPeriod, validateRelationshipPeriods } = require("../src/relationship-history");
    const link = "[[People/Ben]]";
    const row = (key, from, to, target = link) => ({ key, from, to, link: target });
    const resolve = () => "People/Ben.md";
    assert.deepEqual(parseRelationshipPeriod("friends 0000.. " + link), row("friends", 0, null));
    assert.deepEqual(parseRelationshipPeriod("allies 0230.. " + link), row("allies", 230, null));
    assert.equal(parseRelationshipPeriod("unknown 0230.. " + link), null);
    assert.equal(parseRelationshipPeriod("friends .. " + link), null);
    assert.equal(validateRelationshipPeriods([row("friends", 230, 250), row("friends", 251, null)], resolve), "");
    assert.equal(validateRelationshipPeriods([row("friends", 230, null), row("enemies", 240, null)], resolve), "");
    assert.match(validateRelationshipPeriods([row("friends", 230, 250), row("friends", 250, null, "[[Ben]]")], resolve), /overlaps/);
    assert.match(validateRelationshipPeriods([row("friends", 250, 230)], resolve), /ends before/);
    assert.match(validateRelationshipPeriods([row("friends", "2e3", "")], resolve), /YYYY or YYYY-MM-DD/);
    assert.match(validateRelationshipPeriods([row("friends", "", "")], resolve), /one date/);
  });

  check("dated character links drive the Relations Wheel, Family Tree and Record", () => {
    const { azurRelations } = require("../src/relations-wheel");
    const { generate } = require("../src/record");
    const entries = [
      { path: "Ada.md", name: "Ada", category: "Character", fm: { category: "Character", relationship_periods: [
        "spouses 0100..0110 [[Ben]]", "spouses 0120.. [[Ben]]", "children 0130.. [[Cam]]",
      ] } },
      { path: "Ben.md", name: "Ben", category: "Character", fm: { spouses: ["[[Ada]]"] } },
      { path: "Cam.md", name: "Cam", category: "Character", fm: {} },
    ];
    const resolvePath = (target) => target + ".md";
    const wheel = (year) => azurRelations.helpers.buildWheel("Ben.md", entries, { year, resolvePath }).nodes;
    const family = (year) => Lorebook.familyHelpers.buildFamilyGraph(entries, null, { year, resolvePath });
    assert.equal(wheel(115).length, 0);
    assert.equal(wheel(120)[0].periods[0].periods[0].from, 120);
    assert.equal(family(115).unions.size, 0);
    assert.equal(family(120).unions.values().next().value.start, 120);
    assert.equal(family().unions.values().next().value.periods.length, 2);
    assert.equal(family(129).nodes.get("Ada.md").children.has("Cam.md"), false);
    assert.equal(family(130).nodes.get("Ada.md").children.has("Cam.md"), true);
    const record = generate({ ...entries[0].fm, spouses: ["[[Ben]]"] }, "Ada");
    assert.equal(record.filter((line) => line.includes("is married to [[Ben]]")).length, 2);
    assert.match(record.join("\n"), /0100.*0110/);
  });

  check("relations wheel: history combines sequential periods without hiding overlaps or private targets", () => {
    const { buildWheel, wheelHistory, wheelHistoryLanes } = require("../src/relations-wheel").azurRelations.helpers;
    const entries = [
      { path: "Ada.md", name: "Ada", category: "Character", fm: { friends: ["[[Missing]]", "[[Private]]"], relationship_periods: [
        "friends 0650..0660 [[Ben]]", "rivals 0661..0670 [[Ben]]", "enemies 0671.. [[Ben]]", "respect 0655..0663 [[Ben]]",
      ] } },
      { path: "Ben.md", name: "Ben", category: "Character", fm: {} },
    ];
    const resolve = (target) => target === "Missing" ? undefined : target + ".md";
    const full = wheelHistory("Ada.md", entries, resolve, 680);
    assert.deepStrictEqual([full.first, full.last], [650, 680]);
    const lanes = wheelHistoryLanes(full.groups[0].tracks, full.first, full.last + 1);
    assert.deepStrictEqual(lanes.map((row) => row.map(({ word }) => word)), [["Friend", "Rival", "Enemy"], ["Respects"]]);
    assert.deepStrictEqual(buildWheel("Ada.md", entries, { showUnresolved: true, resolvePath: resolve, year: 680 }).nodes.map(({ name }) => name), ["Ben", "Missing"]);
    assert.deepStrictEqual(buildWheel("Ada.md", entries, { resolvePath: resolve, year: 680 }).nodes.map(({ name }) => name), ["Ben"]);
  });

  // The timeline's lanes: the chart split into bands by category, place or faction.
  check("timeline lanes: assignLanes splits entries by category, place or faction", () => {
    const TL = Lorebook.timelineHelpers;
    const it = (name, category, places, factions) => ({ name, category, places: places || [], factions: factions || [] });
    const items = [
      it("Shah", "Character", ["Azur"], ["Crown", "Guild"]),
      it("Daiyta", "Character", ["Azur", "Saltreach"], ["Crown"]),
      it("Itako", "Character", [], []),
      it("Crown", "Faction", ["Azur"], []),
      it("Siege", "Event", ["Saltreach"], ["Crown", "Guild", "Crown"]),
      it("Rumour", "", ["Other"], []),
    ];
    const names = (lane) => lane.items.map((x) => x.name);
    // none: one lane with everything, in the order given
    const none = TL.assignLanes(items, "none");
    assert.strictEqual(none.length, 1);
    assert.deepStrictEqual(names(none[0]), items.map((x) => x.name));
    assert.deepStrictEqual(TL.assignLanes(items, "nonsense").map((l) => l.label), ["All entries"], "an unknown mode is none");
    assert.deepStrictEqual(TL.assignLanes([], "place"), [], "no entries, no lanes");
    assert.deepStrictEqual(TL.assignLanes(undefined, "category"), []);
    // category: most entries first, Other last (an entry with no category goes there)
    const cat = TL.assignLanes(items, "category");
    assert.deepStrictEqual(cat.map((l) => l.label), ["Character", "Event", "Faction", "Other"]);
    assert.deepStrictEqual(names(cat[0]), ["Shah", "Daiyta", "Itako"]);
    assert.deepStrictEqual(names(cat[3]), ["Rumour"]);
    // place: an entry in two places is in both lanes; no place is Other, and so is the place called Other
    const place = TL.assignLanes(items, "place");
    assert.deepStrictEqual(place.map((l) => l.label), ["Azur", "Saltreach", "Other"]);
    assert.deepStrictEqual(names(place[0]), ["Shah", "Daiyta", "Crown"]);
    assert.deepStrictEqual(names(place[1]), ["Daiyta", "Siege"]);
    assert.deepStrictEqual(names(place[2]), ["Itako", "Rumour"]);
    assert.strictEqual(place.reduce((n, l) => n + l.items.filter((x) => x.name === "Daiyta").length, 0), 2, "drawn once per lane");
    // faction: a value written twice is one lane entry; the order is by count, then by name
    const fac = TL.assignLanes(items, "faction");
    assert.deepStrictEqual(fac.map((l) => l.label), ["Crown", "Guild", "Other"]);
    assert.deepStrictEqual(names(fac[0]), ["Shah", "Daiyta", "Siege"]);
    assert.deepStrictEqual(names(fac[1]), ["Shah", "Siege"]);
    assert.deepStrictEqual(names(fac[2]), ["Itako", "Crown", "Rumour"]);
    // a tie in count is broken by name, whatever the order the entries come in
    const tie = [it("a", "X", ["Zed"]), it("b", "X", ["alpha"]), it("c", "X", ["Mid"])];
    assert.deepStrictEqual(TL.assignLanes(tie, "place").map((l) => l.label), ["alpha", "Mid", "Zed"]);
    assert.deepStrictEqual(TL.assignLanes(tie.slice().reverse(), "place").map((l) => l.label), ["alpha", "Mid", "Zed"]);
    // the Other lane stays last even when it is the biggest
    const big = [it("p", "X", []), it("q", "X", []), it("r", "X", ["Only"])];
    assert.deepStrictEqual(TL.assignLanes(big, "place").map((l) => l.label), ["Only", "Other"]);
    assert.ok(TL.LANE_MODES.includes("faction"));
  });
  check("timeline lanes: an entry knows its places and factions from its links", () => {
    const TL = Lorebook.timelineHelpers;
    const resolve = (target) => ({ Azur: "Atlas/Azur.md", Crown: "Factions/Crown.md" })[target];
    const e = (name, category, fm) => ({ path: name + ".md", name, category, type: "encyclopedia", fm: Object.assign({ start: "0100-01-01" }, fm) });
    const model = TL.buildTimeline([
      e("Shah", "Character", { associated_locations: ["[[Azur]]", "[[Nowhere|the void]]"], members: ["[[Crown]]"] }),
      e("Crown", "Faction", { part_of: "[[Azur]]", members: ["[[Shah]]"], parent_factions: ["[[Guild]]"] }),
      e("Siege", "Event", { factions_involved: ["[[Crown]]", "[[Guild]]"] }),
    ], resolve);
    const by = Object.fromEntries(model.items.map((x) => [x.name, x]));
    assert.deepStrictEqual(by.Shah.places, ["Azur", "Nowhere"], "a resolved link takes the note's name, an unresolved one its text");
    assert.deepStrictEqual(by.Shah.factions, ["Crown"], "members of a character name its factions");
    assert.deepStrictEqual(by.Crown.places, ["Azur"]);
    assert.deepStrictEqual(by.Crown.factions, ["Guild"], "the members of a faction are not its factions");
    assert.deepStrictEqual(by.Siege.factions, ["Crown", "Guild"]);
    assert.deepStrictEqual(TL.assignLanes(model.items, "faction").map((l) => l.label), ["Crown", "Guild"]);
  });

  // ---------- calendars and eras ----------
  const CAL = Lorebook.calendarHelpers;
  const CAL_MONTHS = p1.settings.months;
  const CAL_DEFAULT = { weekdays: [], monthDays: null, leap: { every: 0, month: 1, extraDays: 1 }, eras: [], firstWeekday: 0 };
  const GREG = CAL.clean({ monthDays: [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], leap: { every: 4, month: 2, extraDays: 1 } });
  const WEEK = ["Firstday", "Seconday", "Thirday", "Fourthday", "Quintday", "Sixthday", "Seventhday"];

  check("calendar: nothing configured, or bad data, cleans to the defaults", () => {
    assert.deepStrictEqual(CAL.clean(null), CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean(undefined), CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean("nonsense"), CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean([1, 2]), CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean({}), CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean({
      weekdays: 5, monthDays: [1, 2, 3], leap: { every: "x", month: 40 }, eras: "no", firstWeekday: 99,
    }), CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean({ monthDays: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 0] }).monthDays, null, "a zero length is not a month");
    assert.deepStrictEqual(CAL.clean({ monthDays: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 2.5] }).monthDays, null);
  });
  check("calendar: good data is kept, tidied and sorted", () => {
    const c = CAL.clean({
      weekdays: [" Moonday ", "", "Fireday"], monthDays: ["31", 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
      leap: { every: "4", month: "12", extraDays: 2 },
      eras: [{ name: "Ash", short: "AA", start: 700 }, { name: "Sails", start: "1" }, { name: "", start: 5 }, { name: "Dup", start: 700 }, { name: "Bad", start: "x" }, null],
      firstWeekday: 1,
    });
    assert.deepStrictEqual(c.weekdays, ["Moonday", "Fireday"]);
    assert.strictEqual(c.monthDays[0], 31);
    assert.deepStrictEqual(c.leap, { every: 4, month: 12, extraDays: 2 });
    assert.deepStrictEqual(c.eras, [{ name: "Sails", short: "Sails", start: 1 }, { name: "Ash", short: "AA", start: 700 }]);
    assert.strictEqual(c.firstWeekday, 1);
    assert.strictEqual(CAL.clean({ weekdays: ["A", "B"], firstWeekday: 2 }).firstWeekday, 0, "a first weekday past the list resets");
    assert.strictEqual(CAL.clean({ firstWeekday: 3 }).firstWeekday, 0, "no weekdays, no first weekday");
    assert.deepStrictEqual(CAL.clean({ leap: { every: 0, month: 5, extraDays: 3 } }).leap, CAL_DEFAULT.leap, "no leap years normalises the rest");
    assert.deepStrictEqual(CAL.clean({ leap: { every: 4, month: 13, extraDays: 1 } }).leap, CAL_DEFAULT.leap, "one bad leap field drops the whole rule");
  });
  check("calendar: an unconfigured calendar changes nothing in a fresh plugin", () => {
    assert.deepStrictEqual(p1.settings.calendar, CAL_DEFAULT);
    assert.deepStrictEqual(CAL.clean(p1.settings.calendar), CAL_DEFAULT, "cleaning is stable");
    const stale = { calendar: { weekdays: "x", monthDays: 7 } };
    assert.deepStrictEqual(CAL.clean(stale.calendar), CAL_DEFAULT);
  });

  check("calendar: days in a month and leap years", () => {
    assert.strictEqual(CAL.daysInMonth(null, 853, 9), 30, "no lengths set: 30 for arithmetic");
    assert.strictEqual(CAL.daysInMonth(GREG, 3, 2), 28);
    assert.strictEqual(CAL.daysInMonth(GREG, 4, 2), 29);
    assert.strictEqual(CAL.daysInMonth(GREG, 4, 3), 31);
    assert.strictEqual(CAL.daysInMonth(GREG, 4, 13), 0);
    assert.strictEqual(CAL.daysInYear(GREG, 3), 365);
    assert.strictEqual(CAL.daysInYear(GREG, 4), 366);
    assert.strictEqual(CAL.daysInYear(null, 4), 360);
    assert.ok(CAL.isLeapYear(GREG, 4) && CAL.isLeapYear(GREG, 100) && CAL.isLeapYear(GREG, 852));
    assert.ok(!CAL.isLeapYear(GREG, 3) && !CAL.isLeapYear(GREG, 0) && !CAL.isLeapYear(GREG, -4), "year zero and below are never leap");
    assert.ok(!CAL.isLeapYear(null, 4));
    const odd = CAL.clean({ monthDays: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35], leap: { every: 5, month: 12, extraDays: 3 } });
    assert.strictEqual(CAL.daysInMonth(odd, 5, 12), 38);
    assert.strictEqual(CAL.daysInMonth(odd, 6, 12), 35);
    assert.strictEqual(CAL.daysInYear(odd, 10), 365 + 3);
  });

  check("calendar: day numbers start at 1/1/1 and run on across year zero", () => {
    assert.strictEqual(CAL.toDayNumber(GREG, { year: 1, month: 1, day: 1 }), 0);
    assert.strictEqual(CAL.toDayNumber(GREG, { year: 1, month: 2, day: 1 }), 31);
    assert.strictEqual(CAL.toDayNumber(GREG, { year: 2, month: 1, day: 1 }), 365);
    assert.strictEqual(CAL.toDayNumber(GREG, { year: 5, month: 1, day: 1 }), 365 * 4 + 1, "year 4 was a leap year");
    assert.deepStrictEqual(CAL.fromDayNumber(GREG, -1), { year: 0, month: 12, day: 31 });
    assert.deepStrictEqual(CAL.fromDayNumber(GREG, -365), { year: 0, month: 1, day: 1 });
    assert.deepStrictEqual(CAL.fromDayNumber(GREG, -366), { year: -1, month: 12, day: 31 });
    assert.strictEqual(CAL.toDayNumber(GREG, { year: 1, month: 13, day: 1 }), null);
    assert.strictEqual(CAL.toDayNumber(GREG, { year: 1, month: 1, day: 0 }), null);
    assert.strictEqual(CAL.fromDayNumber(GREG, 1.5), null);
  });
  check("calendar: day numbers round-trip exactly, for several calendars, over a wide range", () => {
    const calendars = [
      null, GREG,
      CAL.clean({ monthDays: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35], leap: { every: 5, month: 12, extraDays: 3 } }),
      CAL.clean({ monthDays: [10, 20, 5, 40, 7, 1, 99, 13, 28, 31, 30, 29], leap: { every: 1, month: 6, extraDays: 4 } }),
      CAL.clean({ leap: { every: 7, month: 1, extraDays: 2 } }),
      CAL.clean({ monthDays: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], leap: { every: 3, month: 12, extraDays: 1 } }),
    ];
    for (const cal of calendars) {
      let previous = null;
      for (let n = -30000; n <= 30000; n++) {
        const d = CAL.fromDayNumber(cal, n);
        assert.strictEqual(CAL.toDayNumber(cal, d), n, "day number " + n);
        assert.ok(d.day >= 1 && d.day <= CAL.daysInMonth(cal, d.year, d.month), "day inside its month at " + n);
        if (previous) {
          const next = previous.day < CAL.daysInMonth(cal, previous.year, previous.month)
            ? { year: previous.year, month: previous.month, day: previous.day + 1 }
            : previous.month < 12 ? { year: previous.year, month: previous.month + 1, day: 1 } : { year: previous.year + 1, month: 1, day: 1 };
          assert.deepStrictEqual(d, next, "consecutive at " + n);
        }
        previous = d;
      }
      for (let year = -60; year <= 80; year++) {
        for (let month = 1; month <= 12; month++) {
          for (const day of [1, CAL.daysInMonth(cal, year, month)]) {
            const date = { year, month, day };
            assert.deepStrictEqual(CAL.fromDayNumber(cal, CAL.toDayNumber(cal, date)), date);
          }
        }
      }
      for (const n of [1e6, -1e6, 123456789, -987654321]) assert.strictEqual(CAL.toDayNumber(cal, CAL.fromDayNumber(cal, n)), n);
    }
  });

  check("calendar: weekdays cycle with the days, also before year 1", () => {
    const cal = CAL.clean({ weekdays: WEEK, firstWeekday: 2, monthDays: GREG.monthDays, leap: GREG.leap });
    const day = (year, month, d) => CAL.weekdayOf(cal, { year, month, day: d });
    assert.deepStrictEqual(day(1, 1, 1), { index: 2, name: "Thirday" });
    assert.strictEqual(day(1, 1, 2).name, "Fourthday");
    assert.strictEqual(day(1, 1, 8).index, 2, "a week later is the same weekday");
    assert.strictEqual(day(0, 12, 31).name, "Seconday", "the day before year 1");
    assert.strictEqual(day(-1, 12, 31).index, ((2 - 366) % 7 + 7) % 7);
    for (let n = -800; n <= 800; n += 37) {
      assert.strictEqual(CAL.weekdayOf(cal, CAL.fromDayNumber(cal, n)).index, (((2 + n) % 7) + 7) % 7, "weekday of day " + n);
    }
    assert.strictEqual(CAL.weekdayOf(GREG, { year: 1, month: 1, day: 1 }), null, "no weekdays configured");
    assert.strictEqual(CAL.weekdayOf(null, { year: 1, month: 1, day: 1 }), null);
  });

  check("calendar: adding days, months and years", () => {
    assert.deepStrictEqual(CAL.addDays(GREG, { year: 3, month: 2, day: 28 }, 1), { year: 3, month: 3, day: 1 });
    assert.deepStrictEqual(CAL.addDays(GREG, { year: 4, month: 2, day: 28 }, 1), { year: 4, month: 2, day: 29 });
    assert.deepStrictEqual(CAL.addDays(GREG, { year: 4, month: 12, day: 31 }, 1), { year: 5, month: 1, day: 1 });
    assert.deepStrictEqual(CAL.addDays(GREG, { year: 1, month: 1, day: 1 }, -1), { year: 0, month: 12, day: 31 });
    assert.deepStrictEqual(CAL.addDays(GREG, { year: 1, month: 1, day: 1 }, 365 * 4 + 1), { year: 5, month: 1, day: 1 });
    assert.strictEqual(CAL.addDays(GREG, { year: 1, month: 1, day: 1 }, 1.5), null);
    // the day is cut back to the length of the month it lands in
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 3, month: 1, day: 31 }, 1), { year: 3, month: 2, day: 28 });
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 4, month: 1, day: 31 }, 1), { year: 4, month: 2, day: 29 });
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 3, month: 1, day: 31 }, 3), { year: 3, month: 4, day: 30 });
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 3, month: 11, day: 15 }, 3), { year: 4, month: 2, day: 15 });
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 3, month: 1, day: 15 }, -1), { year: 2, month: 12, day: 15 });
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 1, month: 1, day: 15 }, -13), { year: -1, month: 12, day: 15 });
    assert.deepStrictEqual(CAL.addMonths(GREG, { year: 3, month: 5, day: 9 }, 0), { year: 3, month: 5, day: 9 });
    assert.deepStrictEqual(CAL.addYears(GREG, { year: 4, month: 2, day: 29 }, 1), { year: 5, month: 2, day: 28 });
    assert.deepStrictEqual(CAL.addYears(GREG, { year: 4, month: 2, day: 29 }, 4), { year: 8, month: 2, day: 29 });
    assert.deepStrictEqual(CAL.addYears(GREG, { year: 4, month: 2, day: 29 }, -4), { year: 0, month: 2, day: 28 });
    assert.deepStrictEqual(CAL.addYears(null, { year: 100, month: 3, day: 31 }, 5), { year: 105, month: 3, day: 30 }, "30-day months while none are set");
  });

  check("calendar: the difference between two dates", () => {
    const a = { year: 3, month: 2, day: 27 };
    assert.strictEqual(CAL.diffDays(GREG, a, a), 0);
    assert.strictEqual(CAL.diffDays(GREG, a, { year: 3, month: 3, day: 2 }), 3);
    assert.strictEqual(CAL.diffDays(GREG, { year: 3, month: 3, day: 2 }, a), -3);
    assert.strictEqual(CAL.diffDays(GREG, { year: 4, month: 1, day: 1 }, { year: 5, month: 1, day: 1 }), 366);
    assert.strictEqual(CAL.diffDays(GREG, { year: 3, month: 1, day: 1 }, { year: 4, month: 1, day: 1 }), 365);
    assert.strictEqual(CAL.diffDays(null, { year: 100, month: 1, day: 1 }, { year: 101, month: 1, day: 1 }), 360);
    assert.strictEqual(CAL.diffDays(GREG, { year: -1, month: 1, day: 1 }, { year: 1, month: 1, day: 1 }), 730);
    assert.strictEqual(CAL.diffDays(GREG, { year: 1, month: 14, day: 1 }, a), null);
  });

  check("calendar: age in years, months and days with the calendar's own months", () => {
    const birth = { year: 100, month: 3, day: 15 };
    assert.deepStrictEqual(CAL.age(GREG, birth, { year: 153, month: 5, day: 20 }), { years: 53, months: 2, days: 5 });
    assert.deepStrictEqual(CAL.age(GREG, birth, { year: 153, month: 3, day: 15 }), { years: 53, months: 0, days: 0 }, "on the birthday");
    assert.deepStrictEqual(CAL.age(GREG, birth, { year: 153, month: 3, day: 14 }), { years: 52, months: 11, days: 27 }, "the day before: 52 years, 11 months and the rest of February and March");
    assert.deepStrictEqual(CAL.age(GREG, birth, birth), { years: 0, months: 0, days: 0 });
    assert.strictEqual(CAL.age(GREG, birth, { year: 100, month: 3, day: 14 }), null, "before the start");
    // the days of the last part follow the months of this calendar
    assert.deepStrictEqual(CAL.age(null, { year: 100, month: 1, day: 10 }, { year: 100, month: 2, day: 5 }), { years: 0, months: 0, days: 25 }, "30-day months");
    assert.deepStrictEqual(CAL.age(GREG, { year: 100, month: 1, day: 10 }, { year: 100, month: 2, day: 5 }), { years: 0, months: 0, days: 26 }, "a 31-day January");
    // a leap-day birthday is kept on the last day of the month in other years
    assert.deepStrictEqual(CAL.age(GREG, { year: 4, month: 2, day: 29 }, { year: 5, month: 2, day: 28 }), { years: 1, months: 0, days: 0 });
    assert.deepStrictEqual(CAL.age(GREG, { year: 4, month: 2, day: 29 }, { year: 8, month: 2, day: 29 }), { years: 4, months: 0, days: 0 });
    // years, months and days always add back up to the date
    const weird = CAL.clean({ monthDays: [10, 20, 5, 40, 7, 1, 99, 13, 28, 31, 30, 29], leap: { every: 3, month: 6, extraDays: 4 } });
    for (let i = 0; i < 400; i++) {
      const from = CAL.fromDayNumber(weird, i * 311 - 4000);
      const to = CAL.fromDayNumber(weird, i * 311 - 4000 + (i * 97) % 5000);
      const span = CAL.age(weird, from, to);
      const back = CAL.addMonths(weird, from, span.years * 12 + span.months);
      assert.strictEqual(CAL.toDayNumber(weird, back) + span.days, CAL.toDayNumber(weird, to), "age adds back at step " + i);
      assert.ok(span.months < 12 && span.days >= 0);
    }
  });

  check("calendar: eras and year labels", () => {
    assert.strictEqual(CAL.eraLabel(null, 853), "853");
    assert.strictEqual(CAL.eraLabel(GREG, 853), "853");
    assert.strictEqual(CAL.eraOf(null, 853), null);
    const cal = CAL.clean({ eras: [{ name: "Age of Ash", short: "AA", start: 700 }, { name: "Age of Sails", short: "AS", start: 1 }] });
    assert.strictEqual(CAL.eraLabel(cal, 0), "0", "before the first era: the plain year");
    assert.strictEqual(CAL.eraLabel(cal, -40), "-40");
    assert.strictEqual(CAL.eraLabel(cal, 1), "1 AS", "the start year is year 1 of the era");
    assert.strictEqual(CAL.eraLabel(cal, 699), "699 AS");
    assert.strictEqual(CAL.eraLabel(cal, 700), "1 AA", "boundary: the new era starts");
    assert.strictEqual(CAL.eraLabel(cal, 853), "154 AA");
    assert.deepStrictEqual(CAL.eraOf(cal, 853), { name: "Age of Ash", short: "AA", start: 700, yearInEra: 154 });
    assert.deepStrictEqual(CAL.eraOf(cal, 5), { name: "Age of Sails", short: "AS", start: 1, yearInEra: 5 });
    // an era may start at zero or in a negative year
    const old = CAL.clean({ eras: [{ name: "Old Age", short: "OA", start: -500 }, { name: "New", short: "N", start: 1 }] });
    assert.strictEqual(CAL.eraLabel(old, -500), "1 OA");
    assert.strictEqual(CAL.eraLabel(old, -1), "500 OA");
    assert.strictEqual(CAL.eraLabel(old, 0), "501 OA");
    assert.strictEqual(CAL.eraLabel(old, 1), "1 N");
    assert.strictEqual(CAL.eraLabel(old, -501), "-501");
    assert.strictEqual(CAL.eraLabel(CAL.clean({ eras: [{ name: "Long", start: 10 }] }), 12), "3 Long", "the short form falls back to the name");
  });

  check("calendar: dates read as text, with or without a weekday and an era", () => {
    const date = { year: 853, month: 9, day: 19 };
    const base = CAL.clean({ weekdays: WEEK, eras: [{ name: "Age of Sails", short: "AS", start: 1 }] });
    // choose the first weekday so that this date is a Quintday (index 4)
    const first = (((4 - CAL.toDayNumber(base, date)) % 7) + 7) % 7;
    const cal = CAL.clean(Object.assign({}, base, { firstWeekday: first }));
    assert.strictEqual(CAL.formatDate(cal, CAL_MONTHS, date), "Quintday, 19 Veresen (09), 853 AS");
    assert.strictEqual(CAL.formatDate(cal, CAL_MONTHS, date, { weekday: false }), "19 Veresen (09), 853 AS");
    assert.strictEqual(CAL.formatDate(cal, CAL_MONTHS, date, { era: false }), "Quintday, 19 Veresen (09), 853");
    assert.strictEqual(CAL.formatDate(cal, CAL_MONTHS, date, { era: false, weekday: false }), "19 Veresen (09), 853");
    assert.deepStrictEqual(CAL.formatDateParts(cal, CAL_MONTHS, date), { weekday: "Quintday", day: 19, month: "Veresen", mm: "09", year: "853 AS" });
    const onlyWeek = CAL.clean({ weekdays: WEEK });
    assert.ok(/^\w+day, 19 Veresen \(09\), 853$/.test(CAL.formatDate(onlyWeek, CAL_MONTHS, date)));
    const onlyEra = CAL.clean({ eras: [{ name: "Age of Sails", short: "AS", start: 1 }] });
    assert.strictEqual(CAL.formatDate(onlyEra, CAL_MONTHS, date), "19 Veresen (09), 853 AS");
    // nothing configured: exactly the text used before calendars existed
    for (const d of [date, { year: 100, month: 1, day: 5 }, { year: 1204, month: 12, day: 31 }]) {
      const old = `${d.day} ${CAL_MONTHS[d.month - 1]} (${String(d.month).padStart(2, "0")}), ${d.year}`;
      assert.strictEqual(CAL.formatDate(null, CAL_MONTHS, d), old);
      assert.strictEqual(CAL.formatDate(CAL.clean(null), CAL_MONTHS, d), old);
      assert.strictEqual(CAL.formatDate(GREG, CAL_MONTHS, d), old, "month lengths alone add nothing");
      assert.strictEqual(Lorebook.timelineHelpers.formatWorldDate(d, CAL_MONTHS), old, "the timeline text is unchanged");
      assert.strictEqual(Lorebook.timelineHelpers.formatWorldDate(d, CAL_MONTHS, CAL.clean(null)), old);
    }
    assert.strictEqual(Lorebook.timelineHelpers.formatWorldDate(date, CAL_MONTHS, cal), "19 Veresen (09), 853 AS", "the timeline year takes the era");
    assert.strictEqual(CAL.formatDate(null, null, date), "19 Veresen (09), 853", "missing month names use the default twelve");
  });

  check("calendar: the audit reports impossible days only when month lengths are configured", () => {
    const fm = { start: "0853-02-29", end: "0853-02-31" };
    p1.settings.calendar = CAL.clean(null);
    p1.applyConfig();
    assert.deepStrictEqual(CAL.auditDays(fm), [], "no month lengths: nothing reported");
    assert.deepStrictEqual(CAL.auditDays({ start: "0853-02-30" }), []);
    // leap rule only, no month lengths: still nothing
    p1.settings.calendar = CAL.clean({ leap: { every: 4, month: 2, extraDays: 1 }, weekdays: WEEK, eras: [{ name: "A", short: "A", start: 1 }] });
    p1.applyConfig();
    assert.deepStrictEqual(CAL.auditDays(fm), []);
    // configured
    p1.settings.calendar = GREG;
    p1.applyConfig();
    const found = CAL.auditDays(fm);
    assert.strictEqual(found.length, 2, found.join(" | "));
    assert.ok(/start: invalid leap day/.test(found[0]) && /not a leap year/.test(found[0]), found[0]);
    assert.ok(/end: day 31 is past the end of .+ in year 853/.test(found[1]), found[1]);
    assert.deepStrictEqual(CAL.auditDays({ start: "0852-02-29", end: "0852-02-28" }), [], "852 is a leap year");
    assert.deepStrictEqual(CAL.auditDays({ start: "0853-01-31", end: "0853-12-31" }), []);
    assert.ok(/day 31 is past the end of .+ in year 853/.test(CAL.auditDays({ start: "0853-04-31" })[0]));
    assert.deepStrictEqual(CAL.auditDays({ start: "not a date", end: "" }), [], "malformed dates are the old finding, not this one");
    assert.deepStrictEqual(CAL.auditDays({}), []);
    // a month longer than 31 days lets a day up to its length be written
    p1.settings.calendar = CAL.clean({ monthDays: [40, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30] });
    p1.applyConfig();
    assert.strictEqual(Lorebook.viewHelpers.parseWorldDate("0853-01-40").day, 40);
    assert.deepStrictEqual(CAL.auditDays({ start: "0853-01-40" }), []);
    assert.ok(CAL.auditDays({ start: "0853-02-31" }).length === 1);
    assert.strictEqual(Lorebook.viewHelpers.parseWorldDate("0853-01-41"), null);
    // back to the defaults: reading dates is exactly as before
    p1.settings.calendar = CAL.clean(null);
    p1.applyConfig();
    assert.strictEqual(Lorebook.viewHelpers.parseWorldDate("0853-01-40"), null);
    assert.strictEqual(Lorebook.viewHelpers.parseWorldDate("0853-02-31").day, 31, "any day 1-31 as before");
    assert.deepStrictEqual(CAL.auditDays(fm), []);
  });

  check("calendar: the settings text is read, shown and refused with a reason", () => {
    assert.deepStrictEqual(CAL.parseWeekdaysText(" Moonday, ,Fireday "), { value: ["Moonday", "Fireday"], problem: "" });
    assert.deepStrictEqual(CAL.parseWeekdaysText(""), { value: [], problem: "" });
    assert.deepStrictEqual(CAL.parseMonthDaysText(""), { value: null, problem: "" });
    assert.deepStrictEqual(CAL.parseMonthDaysText("30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35").value, [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35]);
    assert.ok(CAL.parseMonthDaysText("30, 30, 30").problem, "three numbers are not twelve months");
    assert.ok(CAL.parseMonthDaysText("30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, x").problem);
    assert.ok(CAL.parseMonthDaysText("30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 0").problem);
    const eras = CAL.parseErasText("Age of Ash | AA | 700\n\nAge of Sails | AS | 1\r\nEarly | -20");
    assert.strictEqual(eras.problem, "");
    assert.deepStrictEqual(eras.value.map((e) => [e.name, e.short, e.start]), [["Early", "Early", -20], ["Age of Sails", "AS", 1], ["Age of Ash", "AA", 700]]);
    assert.ok(CAL.parseErasText("Age of Ash | AA | soon").problem.startsWith("Line 1"));
    assert.ok(CAL.parseErasText("A | A | 1\nB | B").problem.startsWith("Line 2"));
    assert.ok(CAL.parseErasText("A | A | 1\nB | B | 1").problem, "two eras may not start in the same year");
    assert.deepStrictEqual(CAL.parseErasText(""), { value: [], problem: "" });
    const c = CAL.clean({ weekdays: ["A", "B"], monthDays: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35], eras: eras.value });
    assert.deepStrictEqual(CAL.parseErasText(CAL.erasText(c)).value, c.eras, "eras survive being shown and read back");
    assert.strictEqual(CAL.weekdaysText(c), "A, B");
    assert.deepStrictEqual(CAL.parseMonthDaysText(CAL.monthDaysText(c)).value, c.monthDays);
    assert.strictEqual(CAL.checkLeap({ every: "4", month: 2, extraDays: 1 }, null).problem, "");
    assert.ok(CAL.checkLeap({ every: "four", month: 2, extraDays: 1 }, null).problem);
    assert.ok(CAL.checkLeap({ every: 4, month: 2, extraDays: 0 }, null).problem);
    assert.ok(CAL.checkLeap({ every: 4, month: 2, extraDays: 99 }, null).problem, "a month cannot pass 99 days");
    assert.strictEqual(CAL.checkLeap({ every: "", month: "", extraDays: "" }, null).problem, "", "empty means no leap years");
  });

  const pcal = new Lorebook(makeApp({}));
  pcal._data = { calendar: { weekdays: ["A", "B", "C"], monthDays: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35], leap: { every: 4, month: 12, extraDays: 1 }, eras: [{ name: "X", short: "X", start: 1 }], firstWeekday: 1 } };
  await pcal.loadSettings();
  await pcal.saveSettings();
  const pbad = new Lorebook(makeApp({}));
  pbad._data = { calendar: "broken" };
  await pbad.loadSettings();
  p1.settings.calendar = CAL.clean(null); // loading applied the config of the last plugin; put the defaults back
  p1.applyConfig();
  check("calendar: a saved calendar survives a reload, a bad one falls back", () => {
    assert.deepStrictEqual(pcal.settings.calendar.weekdays, ["A", "B", "C"]);
    assert.strictEqual(pcal.settings.calendar.firstWeekday, 1);
    assert.deepStrictEqual(pcal._data.calendar, pcal.settings.calendar);
    assert.deepStrictEqual(pbad.settings.calendar, CAL_DEFAULT);
  });

  check("date calculator: dates are read with the calendar and answered in plain text", () => {
    const K = CAL.calculator;
    const cal = CAL.clean({ weekdays: WEEK, monthDays: GREG.monthDays, leap: GREG.leap, eras: [{ name: "Age of Sails", short: "AS", start: 1 }], firstWeekday: 0 });
    p1.settings.calendar = cal;
    p1.applyConfig();
    assert.deepStrictEqual(K.parseDate(cal, CAL_MONTHS, ""), { error: "" });
    assert.ok(K.parseDate(cal, CAL_MONTHS, "soon").error.includes("YYYY-MM-DD"));
    assert.deepStrictEqual(K.parseDate(cal, CAL_MONTHS, " 0853-09-19 "), { date: { year: 853, month: 9, day: 19 } });
    assert.deepStrictEqual(K.parseDate(cal, CAL_MONTHS, "0853"), { date: { year: 853 } });
    assert.strictEqual(CAL.formatDate(cal, CAL_MONTHS, { year: 853 }), "853 AS");
    assert.strictEqual(K.addLines(cal, CAL_MONTHS, { year: 853 }, 2, "years")[2], "As a property: 0855");
    assert.match(K.addLines(cal, CAL_MONTHS, { year: 853 }, 1, "days")[0], /Possible dates run from .*853 AS to .*854 AS/);
    assert.match(K.ageLines(cal, CAL_MONTHS, "Mira", { year: 800 }, { year: 853, month: 1, day: 12 })[1], /about 53 years/);
    assert.ok(/leap day/.test(K.parseDate(cal, CAL_MONTHS, "0853-02-29").error));
    assert.ok(/only 30 days/.test(K.parseDate(cal, CAL_MONTHS, "0853-04-31").error));
    assert.strictEqual(K.parseAmount("-3"), -3);
    assert.strictEqual(K.parseAmount("+12"), 12);
    assert.strictEqual(K.parseAmount("1.5"), null);
    assert.strictEqual(K.parseAmount(""), null);

    const a = { year: 853, month: 1, day: 1 }, b = { year: 854, month: 1, day: 1 };
    const diff = K.differenceLines(cal, CAL_MONTHS, a, b);
    assert.strictEqual(diff[1], "365 days");
    assert.strictEqual(diff[2], "1 year, 0 months, 0 days");
    assert.ok(diff[0].includes(" to ") && diff[0].includes("853 AS"));
    const back = K.differenceLines(cal, CAL_MONTHS, b, a);
    assert.strictEqual(back[1], "365 days (the second date is earlier)");
    assert.strictEqual(K.differenceLines(cal, CAL_MONTHS, a, a)[1], "0 days");

    const plus = K.addLines(cal, CAL_MONTHS, { year: 4, month: 1, day: 31 }, 1, "months");
    assert.ok(plus[0].startsWith("1 month after "));
    assert.ok(/^\w+day, 29 .+ \(02\), 4 AS$/.test(plus[1]), plus[1]);
    assert.strictEqual(plus[2], "As a property: 0004-02-29");
    assert.ok(plus[3].includes("cut back to 29"));
    const minus = K.addLines(cal, CAL_MONTHS, { year: 1, month: 1, day: 1 }, -1, "days");
    assert.ok(minus[0].startsWith("1 day before "));
    assert.ok(minus[1].includes("(12), 0"), "year zero is a plain year before the first era: " + minus[1]);
    assert.ok(minus[2].startsWith("As a property: 0000-12-31"));
    assert.ok(K.addLines(cal, CAL_MONTHS, { year: 1, month: 1, day: 1 }, -2, "years")[2].includes("0000 to 9999"));
    assert.deepStrictEqual(K.addLines(cal, CAL_MONTHS, a, 3, "weeks"), []);
    assert.ok(K.addLines(cal, CAL_MONTHS, a, 400, "days")[0].startsWith("400 days after"));

    const age = K.ageLines(cal, CAL_MONTHS, "Mira", { year: 100, month: 3, day: 15 }, { year: 153, month: 5, day: 20 });
    assert.ok(age[0].startsWith("Mira, from "));
    assert.ok(age[1].endsWith("53 years, 2 months, 5 days"), age[1]);
    assert.strictEqual(age[2], String(CAL.diffDays(cal, { year: 100, month: 3, day: 15 }, { year: 153, month: 5, day: 20 })) + " days in all");
    assert.ok(K.ageLines(cal, CAL_MONTHS, "Mira", b, a)[0].includes("is before the start of Mira"));
    p1.settings.calendar = CAL.clean(null);
    p1.applyConfig();
  });

  check("date calculator: the command and its menu row exist", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/id: "date-calculator", name: "Date calculator"/.test(src), "command registered");
    assert.ok(/sec: "Tools", id: "date-calculator", icon: "calendar-days", label: "Date calculator", desc: "Weekdays, ages and differences in your calendar"/.test(src), "menu row");
  });
  check("calendar view: birthdays recur and historical events stay in their recorded year", () => {
    const { monthEntries } = require("../src/calendar-view");
    const records = [
      { name: "Ada", category: "Character", fm: { start: "0002-08-10" } },
      { name: "Ben", category: "Character", fm: { start: "0005-08-10" } },
      { name: "Dee", category: "Character", fm: { start: "0001-08-10", end: "0004-07-30" } },
      { name: "Peace", category: "Historical Event", fm: { start: "0004-08-10" } },
      { name: "Unknown", category: "Historical Event", fm: { start: "0004" } },
    ];
    const calendar = { monthDays: Array(12).fill(30) };
    assert.deepEqual(monthEntries(records, calendar, 4, 8).get(10).map(({ label }) => label), ["Ada turns 2", "Peace"]);
    assert.deepEqual(monthEntries(records, calendar, 5, 8).get(10).map(({ label }) => label), ["Ada turns 3", "Ben is born"]);
    assert.equal(monthEntries(records, calendar, 4, 7).size, 0);
  });

  // ---- Dictionary for invented languages ----
  const DICT = Lorebook.dictionaryHelpers;
  check("dictionary: the schema keeps existing category order and adds Language and Word at the end", () => {
    const types = DICT.defaultSchema.types;
    assert.deepStrictEqual(Object.keys(types), ["Encyclopedia", "History", "Location"]);
    assert.deepStrictEqual(Object.keys(types.Encyclopedia.categories), ["Character", "Faction", "House", "Species", "Item", "Event", "Concept", "Language", "Word"]);
    assert.deepStrictEqual(Object.keys(types.History.categories), ["Historical Event", "Treaty", "Faction Membership", "Faction Transfer"]);
    assert.deepStrictEqual(Object.keys(types.Location.categories), ["Kingdom", "Region", "City", "Landmark"]);
    const count = (t, c) => types[t].categories[c].fields.length;
    assert.deepStrictEqual([count("Encyclopedia", "Character"), count("Encyclopedia", "Faction"), count("Encyclopedia", "Species"), count("Encyclopedia", "Item"), count("Encyclopedia", "Event"), count("Encyclopedia", "Concept")], [23, 14, 2, 3, 4, 1]);
    assert.deepStrictEqual(types.Encyclopedia.categories.Concept.fields.map((f) => f.key), ["related_to"]);
    assert.deepStrictEqual(types.Encyclopedia.categories.Species.fields.map((f) => f.key), ["status", "related_to"]);
    const lang = types.Encyclopedia.categories.Language.fields, word = types.Encyclopedia.categories.Word.fields;
    assert.deepStrictEqual(lang.map((f) => [f.key, f.kind]), [["family", "text"], ["script", "text"], ["alphabet", "text"], ["speakers", "links"], ["hover_definitions", "select"]]);
    assert.deepStrictEqual(lang[4].options, ["", "Yes", "No"]);
    assert.deepStrictEqual(word.map((f) => [f.key, f.kind]), [["language", "link"], ["meaning", "text"], ["pronunciation", "text"], ["part_of_speech", "select"], ["forms", "list"], ["etymology", "text"], ["related_words", "links"]]);
    assert.deepStrictEqual(word[3].options, ["", "noun", "verb", "adjective", "adverb", "pronoun", "particle", "other"]);
    // the merged schema, which the form uses, keeps the same order
    assert.deepStrictEqual(Object.keys(DICT.entrySchema({}).types.Encyclopedia.categories), Object.keys(types.Encyclopedia.categories));
  });

  check("dictionary: the setting is on by default and the feature is wired in", () => {
    assert.strictEqual(p1.settings.dictionary, true);
    const src = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/\{ key: "dictionary", name: "Dictionary", desc: /.test(src), "settings toggle");
    assert.ok(/sec: "Explore", id: "open-dictionary", icon: "book-a", label: "Dictionary", desc: "Words of your invented languages"/.test(src), "menu row");
    assert.ok(/id: "open-dictionary", name: /.test(src) && /id: "look-up-word",\s*name: "Look up word"/.test(src), "commands");
    assert.ok(/on\("editor-menu"/.test(src) && /Look up or add word/.test(src), "editor menu item");
    assert.ok(/this\.settings\.dictionary !== false\) try \{ azurDictionary\(this\)/.test(src), "started from onload");
  });

  const appDic = makeApp({
    "Kelvic.md": ["---", "type: Encyclopedia", "category: Language", "family: Old Tongues", "script: Angular runes", "alphabet: a b c č d", "---", "# Kelvic", ""].join("\n"),
    "kelva.md": ["---", "type: Encyclopedia", "category: Word", 'language: "[[Kelvic]]"', "meaning: water.", "pronunciation: ˈkɛl.va", "part_of_speech: noun", "forms:", "  - kelvan", "  - kelvi", "etymology: from the old river cry", "related_words:", '  - "[[kelvor]]"', "---", "# kelva", ""].join("\n"),
    "ore.md": ["---", "type: Encyclopedia", "category: Word", "pronunciation: /o.re/", "part_of_speech: other", "---", "# ore", ""].join("\n"),
  });
  const pDic = new Lorebook(appDic);
  await pDic.loadSettings();
  for (const name of ["Kelvic.md", "kelva.md", "ore.md"]) await pDic.refresh(appDic.tfiles[name], false);
  check("dictionary: Record sentences for a Language and a Word", () => {
    const language = appDic.files["Kelvic.md"], word = appDic.files["kelva.md"], bare = appDic.files["ore.md"];
    assert.ok(language.includes("> - Kelvic is a language."), language);
    assert.ok(language.includes("> - Kelvic belongs to the language family Old Tongues."), language);
    assert.ok(language.includes("> - Kelvic is written in this script: Angular runes."), language);
    assert.ok(language.includes("> - Kelvic has the alphabet a b c č d."), language);
    assert.ok(!/is family of/.test(language), "the family of a language is text, not a tie");
    assert.ok(word.includes("> - kelva is a word of the language [[Kelvic]]."), word);
    assert.ok(word.includes("> - kelva is a noun."), word);
    assert.ok(word.includes("> - kelva means water."), word);
    assert.ok(word.includes("> - kelva is pronounced /ˈkɛl.va/."), word);
    assert.ok(word.includes("> - kelva also appears as kelvan and kelvi."), word);
    assert.ok(word.includes("> - kelva has this etymology: from the old river cry."), word);
    assert.ok(word.includes("> - kelva is related to the word [[kelvor]]."), word);
    assert.ok(bare.includes("> - ore is a word."), bare);
    assert.ok(bare.includes("> - ore is pronounced /o.re/."), "a pronunciation already in slashes is not wrapped twice: " + bare);
    assert.ok(!/ore is (?:a|an) other/.test(bare), bare);
    assert.ok(!/ore means/.test(bare), bare);
  });

  const entry = (name, category, fm, folder) => ({ path: (folder || "Words/") + name + ".md", name, category, fm });
  const langKelvic = entry("Kelvic", "Language", { alphabet: "a b c č d e k l v", family: "Old Tongues" });
  const langTarn = entry("Tarn", "Language", { alphabet: ["a", "b", "ch", "c", "d", "h"], hover_definitions: "No" });
  const dictFixture = () => DICT.buildDictionary([
    langKelvic, langTarn,
    entry("kelva", "Word", { language: "[[Kelvic]]", meaning: "water", pronunciation: "ˈkɛl.va", part_of_speech: "noun", forms: ["kelvan", "kelvi"] }),
    entry("kel va", "Word", { language: "[[Kelvic]]", meaning: "water spirit" }),
    entry("kel", "Word", { language: "[[Words/Kelvic]]", meaning: "stream" }),
    entry("čas", "Word", { language: "[[Kelvic]]", meaning: "time" }),
    entry("ab", "Word", { language: "[[Kelvic]]", meaning: "too short", forms: ["abi"] }),
    entry("mute", "Word", { language: "[[Tarn]]", meaning: "silent" }),
    entry("orphan", "Word", { meaning: "nobody's" }),
    entry("ghostly", "Word", { language: "[[Ghost]]", meaning: "of a ghost" }),
    entry("Notes", "Character", { language: "[[Kelvic]]" }),
  ]);

  check("dictionary: buildDictionary gathers languages, words, forms and the unknown bucket", () => {
    const d = dictFixture();
    assert.deepStrictEqual(Array.from(d.languages.keys()).sort(), ["Ghost", "Kelvic", "Tarn", "Unknown language"]);
    assert.strictEqual(d.words.length, 8, "a Character is not a word");
    const kelva = d.byPath.get("Words/kelva.md");
    assert.deepStrictEqual([kelva.language, kelva.meaning, kelva.pronunciation, kelva.partOfSpeech, kelva.forms], ["Kelvic", "water", "ˈkɛl.va", "noun", ["kelvan", "kelvi"]]);
    assert.strictEqual(d.byPath.get("Words/kel.md").language, "Kelvic", "a link with a folder reaches the language");
    assert.strictEqual(d.byPath.get("Words/orphan.md").language, DICT.UNKNOWN);
    assert.strictEqual(d.languages.get("Unknown language").unknown, true);
    assert.strictEqual(d.languages.get("Ghost").missing, true, "a language named but not written is still a group");
    assert.strictEqual(d.languages.get("Kelvic").family, "Old Tongues");
    assert.deepStrictEqual(d.languages.get("Kelvic").alphabet, ["a", "b", "c", "č", "d", "e", "k", "l", "v"]);
    assert.strictEqual(d.languages.get("Tarn").hover, false);
    assert.strictEqual(d.languages.get("Kelvic").hover, true);
    assert.deepStrictEqual(d.index.get("kelvan").map((w) => w.name), ["kelva"]);
    assert.deepStrictEqual(DICT.lookup(d, "  KELVI ").map((w) => w.name), ["kelva"]);
    assert.deepStrictEqual(DICT.lookup(d, "nothing"), []);
    assert.strictEqual(DICT.buildDictionary([]).words.length, 0);
    assert.strictEqual(DICT.buildDictionary(null).languages.size, 0);
    // resolve() may point a link at a path
    const viaResolve = DICT.buildDictionary([entry("Kelvic", "Language", {}, "Langs/"), entry("kelva", "Word", { language: "[[Kelvic]]" })], (t) => (t === "Kelvic" ? "Langs/Kelvic.md" : undefined));
    assert.strictEqual(viaResolve.languages.size, 1);
    assert.strictEqual(viaResolve.byPath.get("Words/kelva.md").languagePath, "Langs/Kelvic.md");
    // a switch written as a YAML boolean
    assert.strictEqual(DICT.buildDictionary([entry("X", "Language", { hover_definitions: false })]).languages.get("X").hover, false);
  });

  check("dictionary: sortWords follows the alphabet, digraphs and letters outside the Latin order included", () => {
    const w = (...names) => names.map((name) => ({ name, path: name }));
    const names = (list) => list.map((x) => x.name);
    // č is a letter after c, not a c with a mark
    assert.deepStrictEqual(names(DICT.sortWords(w("dar", "čas", "cas", "abe", "caz"), "a b c č d")), ["abe", "cas", "caz", "čas", "dar"]);
    // a digraph in the alphabet is matched first: "ch" is its own letter, before c here
    assert.deepStrictEqual(names(DICT.sortWords(w("cab", "dab", "chad"), "a b ch c d h")), ["chad", "cab", "dab"]);
    assert.deepStrictEqual(names(DICT.sortWords(w("cab", "dab", "chad"), "a b c d h")), ["cab", "chad", "dab"], "without the digraph it is c then h");
    // case does not matter, in the words or in the alphabet
    assert.deepStrictEqual(names(DICT.sortWords(w("Cas", "abe", "BAR"), "A B C")), ["abe", "BAR", "Cas"]);
    // a letter outside the alphabet goes after the letters; a prefix comes first
    assert.deepStrictEqual(names(DICT.sortWords(w("ax", "a", "ab"), "a b")), ["a", "ab", "ax"]);
    // no alphabet: the locale's order, blind to case; the list given is not changed
    const given = w("beta", "Alpha", "alpha2", "gamma");
    assert.deepStrictEqual(names(DICT.sortWords(given, "")), ["Alpha", "alpha2", "beta", "gamma"]);
    assert.deepStrictEqual(names(given), ["beta", "Alpha", "alpha2", "gamma"]);
    assert.deepStrictEqual(names(DICT.sortWords(w("b", "a"), undefined)), ["a", "b"]);
    assert.deepStrictEqual(DICT.parseAlphabet("a  B, c;a ch"), ["a", "b", "c", "ch"]);
    assert.strictEqual(DICT.initialOf("čas", "a b c č d"), "Č");
    assert.strictEqual(DICT.initialOf("chad", "a ch c"), "Ch");
    assert.strictEqual(DICT.initialOf("chad", "a c"), "C");
    assert.strictEqual(DICT.initialOf("zed", ""), "Z");
    assert.strictEqual(DICT.initialOf("", "a"), "");
  });

  check("dictionary: findWords finds whole words, names and forms, longest first, never overlapping", () => {
    const d = dictFixture();
    const hit = (text) => DICT.findWords(d, text).map((f) => [text.slice(f.start, f.end), f.word.name]);
    assert.deepStrictEqual(hit("The kelva flows."), [["kelva", "kelva"]]);
    assert.deepStrictEqual(hit("KELVA and Kelvan and kelvi"), [["KELVA", "kelva"], ["Kelvan", "kelva"], ["kelvi", "kelva"]], "case does not matter and forms count");
    assert.deepStrictEqual(hit("xkelva kelvas kelvarin"), [], "inside a longer word is not a word");
    assert.deepStrictEqual(hit("(kelva), kelva's, kelva-dal"), [["kelva", "kelva"], ["kelva", "kelva"], ["kelva", "kelva"]], "punctuation is an edge");
    assert.deepStrictEqual(hit("by the kel va spring"), [["kel va", "kel va"]], "a phrase beats the shorter word inside it");
    assert.deepStrictEqual(hit("by the  kel\n va  spring"), [["kel\n va", "kel va"]], "any run of spaces fits a space in a name");
    assert.deepStrictEqual(hit("the kel flows"), [["kel", "kel"]]);
    assert.deepStrictEqual(hit("Čas a ČAS času časový"), [["Čas", "čas"], ["ČAS", "čas"]], "unicode letters are letters: no match inside časový or času");
    assert.deepStrictEqual(hit("ab abi ab"), [["abi", "ab"]], "a name of fewer than 3 characters is skipped");
    assert.deepStrictEqual(hit("so mute and silent"), [], "a language with hover_definitions No shows nothing");
    assert.deepStrictEqual(hit("orphan ghostly"), [["orphan", "orphan"], ["ghostly", "ghostly"]]);
    assert.deepStrictEqual(hit(""), []);
    assert.deepStrictEqual(DICT.findWords(DICT.buildDictionary([]), "kelva"), []);
    assert.deepStrictEqual(DICT.findWords(null, "kelva"), []);
    // offsets are into the text, in order
    const found = DICT.findWords(d, "kelva kel va kel");
    assert.deepStrictEqual(found.map((f) => [f.start, f.end]), [[0, 5], [6, 12], [13, 16]]);
    for (let i = 1; i < found.length; i++) assert.ok(found[i].start >= found[i - 1].end, "overlap");
    // names with characters that mean something in a pattern
    const odd = DICT.buildDictionary([entry("a.b*c", "Word", {}), entry("(x+y)", "Word", {}), entry("d'kel", "Word", {})]);
    assert.deepStrictEqual(DICT.findWords(odd, "a.b*c aXbbc d'kel").map((f) => f.word.name), ["a.b*c", "d'kel"]);
    // two languages that share a spelling: the first is the one marked, both are in the index
    const twin = DICT.buildDictionary([entry("Aaa", "Language", {}), entry("Bbb", "Language", {}), entry("sol", "Word", { language: "[[Bbb]]" }, "W2/"), entry("sol", "Word", { language: "[[Aaa]]" }, "W1/")]);
    assert.strictEqual(DICT.lookup(twin, "sol").length, 2);
    assert.strictEqual(DICT.findWords(twin, "sol")[0].word.language, "Aaa");
    // pieces: the text cut at the words
    const text = "a kelva b";
    assert.deepStrictEqual(DICT.pieces(text, DICT.findWords(d, text)).map((p) => [p.text, !!p.word]), [["a ", false], ["kelva", true], [" b", false]]);
    assert.deepStrictEqual(DICT.pieces("none", []).map((p) => p.text), ["none"]);
    assert.deepStrictEqual(DICT.pieces("kelva", DICT.findWords(d, "kelva")).map((p) => p.text), ["kelva"]);
  });

  check("dictionary: groups, search and the selection to look up", () => {
    const d = dictFixture();
    const g = DICT.groups(d, "", "");
    assert.deepStrictEqual(g.map((x) => x.language.name), ["Ghost", "Kelvic", "Tarn", "Unknown language"]);
    assert.deepStrictEqual(g[1].words.map((x) => x.name), ["ab", "čas", "kel", "kelva", "kel va"], "in the order of the Kelvic alphabet: č before k, a space after every letter");
    assert.deepStrictEqual(DICT.groups(d, "Tarn", "").map((x) => x.words.map((w) => w.name)), [["mute"]]);
    assert.deepStrictEqual(DICT.groups(d, "", "water").map((x) => x.words.map((w) => w.name)), [["kelva", "kel va"]], "meaning");
    assert.deepStrictEqual(DICT.groups(d, "", "KELVAN").map((x) => x.words.map((w) => w.name)), [["kelva"]], "forms");
    assert.deepStrictEqual(DICT.groups(d, "Kelvic", "zzz"), []);
    assert.strictEqual(DICT.filterWords(d.words, "  ").length, d.words.length);
    assert.strictEqual(DICT.cleanSelection("  kelva "), "kelva");
    assert.strictEqual(DICT.cleanSelection("“kelva,”"), "kelva");
    assert.strictEqual(DICT.cleanSelection("kel va"), "kel va");
    assert.strictEqual(DICT.cleanSelection("d'kel."), "d'kel");
    assert.strictEqual(DICT.cleanSelection("čas"), "čas");
    assert.strictEqual(DICT.cleanSelection("one\ntwo"), "");
    assert.strictEqual(DICT.cleanSelection("a b c d e"), "");
    assert.strictEqual(DICT.cleanSelection("..."), "");
    assert.strictEqual(DICT.cleanSelection(""), "");
    assert.strictEqual(DICT.slashed("ˈkɛl.va"), "/ˈkɛl.va/");
    assert.strictEqual(DICT.slashed("/o.re/"), "/o.re/");
    assert.strictEqual(DICT.slashed("[o]"), "[o]");
    assert.strictEqual(DICT.slashed(""), "");
  });

  check("dictionary: the New entry form can start on a Word with properties filled in", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/if \(seed\.values && typeof seed\.values === "object"\) Object\.assign\(this\.values, seed\.values\)/.test(src));
  });

  // ---- manuscript: chapter notes compiled into one book ----
  const MS = Lorebook.manuscriptHelpers;

  check("manuscript: parseChapters keeps the order, reads quoted and unquoted links and aliases, and leaves unresolved ones without a ref", () => {
    const known = { "Ch One": { path: "Ch One.md" }, "Ch Two": { path: "x/Ch Two.md" } };
    const r = MS.parseChapters({ chapters: ["[[Ch One]]", "[[Ch Two|Two]]", [["Ch Three"]], "[[Lost#Head]]", "", null] }, (t) => known[t]);
    assert.deepStrictEqual(r.map((x) => x.target), ["Ch One", "Ch Two", "Ch Three", "Lost"]);
    assert.strictEqual(r[1].alias, "Two");
    assert.strictEqual(r[0].ref.path, "Ch One.md");
    assert.strictEqual(r[2].ref, null);
    assert.strictEqual(r[3].ref, null);
    assert.deepStrictEqual(MS.parseChapters({}, () => null), []);
    assert.deepStrictEqual(MS.parseChapters(null, () => null), []);
  });

  check("manuscript: chapterMeta takes the title from chapter_title, the first # heading or the note name", () => {
    assert.deepStrictEqual(MS.chapterMeta({ chapter_title: "Own", kind: "Prologue", part: "Part One" }, "# Heading\n", "File"), { title: "Own", kind: "prologue", part: "Part One" });
    assert.strictEqual(MS.chapterMeta({}, "---\ntype: x\n---\nintro\n\n# The *Gate* [[Saltreach|Town]]\n", "File").title, "The Gate Town");
    assert.strictEqual(MS.chapterMeta({}, "```\n# not a title\n```\n\ntext", "File.md").title, "File");
    assert.strictEqual(MS.chapterMeta(null, "", "").title, "Untitled");
    assert.strictEqual(MS.chapterMeta({ kind: "nonsense" }, "", "F").kind, "chapter");
    for (const k of ["chapter", "prologue", "epilogue", "interlude", "foreword", "afterword"]) assert.strictEqual(MS.chapterMeta({ kind: k }, "", "F").kind, k);
  });

  check("manuscript: only chapters are numbered; prologue and epilogue are named; parts start when they change", () => {
    const n = MS.numberChapters([
      { title: "Before", kind: "foreword", part: "" },
      { title: "Prologue", kind: "prologue", part: "" },
      { title: "The Gate", kind: "chapter", part: "Part One" },
      { title: "The Wall", kind: "chapter", part: "Part One" },
      { title: "Meanwhile", kind: "interlude", part: "" },
      { title: "The Door", kind: "chapter", part: "Part Two" },
      { title: "The Roof", kind: "chapter", part: "" },
      { title: "After", kind: "epilogue", part: "" },
    ]);
    assert.deepStrictEqual(n.map((c) => c.number), [null, null, 1, 2, null, 3, 4, null]);
    assert.deepStrictEqual(n.map((c) => c.partStart), [false, false, true, false, false, true, false, false]);
    assert.deepStrictEqual(n.map((c) => c.part), ["", "", "Part One", "Part One", "Part One", "Part Two", "Part Two", ""]);
    assert.deepStrictEqual(n.map((c) => c.kicker), ["Foreword", "", "Chapter 1", "Chapter 2", "Interlude", "Chapter 3", "Chapter 4", "Epilogue"]);
    assert.strictEqual(MS.tocText(n[2]), "Chapter 1. The Gate");
    assert.strictEqual(MS.tocText(n[1]), "Prologue");
    assert.strictEqual(MS.tocText(n[4]), "Interlude. Meanwhile");
  });

  const MS_NOTE = ["---", "type: Note", "---", "# The Gate", "", "> [!azur-auto]-", "> Record text", "", "First %%hidden%% para <!-- gone --> end.", "",
    "> [!secret|Bob] Only Bob", "> Bob's secret", "", "![[map.png]]", "", "![pic](a.png)", "![[Other Note]]", "", "Tail."].join("\n");
  check("manuscript: cleanBody drops the frontmatter, the title heading, the Record, comments, embeds and the secrets the audience may not see", () => {
    const out = MS.cleanBody(MS_NOTE, { audienceCanSee: () => false });
    for (const gone of ["type: Note", "The Gate", "Record text", "hidden", "gone", "Bob", "map.png", "a.png", "Other Note", "azur-auto"]) assert.ok(!out.includes(gone), "left in: " + gone);
    assert.ok(out.startsWith("First") && out.endsWith("Tail."), out);
    const seen = MS.cleanBody(MS_NOTE, { audienceCanSee: () => true });
    assert.ok(seen.includes("Only Bob") && seen.includes("Bob's secret"));
    assert.ok(!seen.includes("Record text"));
    assert.ok(MS.cleanBody(MS_NOTE).includes("Only Bob"), "without a rule nothing is held back");
    const some = MS.cleanBody(MS_NOTE, { audienceCanSee: (aud) => aud.includes("bob") });
    assert.ok(some.includes("Only Bob"));
    assert.strictEqual(MS.cleanBody(MS_NOTE.replace(/\n/g, "\r\n"), { audienceCanSee: () => false }), MS.cleanBody(MS_NOTE, { audienceCanSee: () => false }));
    assert.ok(MS.cleanBody("# T\n\n```\n%% kept %%\n![[x]]\n# also kept\n```\n").includes("%% kept %%"), "code is left alone");
    assert.ok(MS.cleanBody("%%\n> [!secret] x\n> hidden\n%%\n\ntext", { audienceCanSee: () => false }).trim() === "text");
  });

  check("manuscript: splitScenes follows the break rules", () => {
    assert.deepStrictEqual(MS.splitScenes("One\n\n* * *\n\nTwo\n***\nThree\n---\n___\n# # #\n⁂\nFour"), ["One", "Two", "Three", "Four"]);
    assert.deepStrictEqual(MS.splitScenes("***\n\nOnly\n\n---\n"), ["Only"]);
    assert.deepStrictEqual(MS.splitScenes("a\n\n```\n***\n```\n\nb"), ["a\n\n```\n***\n```\n\nb"]);
    assert.deepStrictEqual(MS.splitScenes("a\n- - -\nb\n_ _ _\nc"), ["a", "b", "c"]);
    assert.deepStrictEqual(MS.splitScenes("* item\n* item two"), ["* item\n* item two"]);
    assert.deepStrictEqual(MS.splitScenes("##\ntext"), ["##\ntext"]);
    assert.deepStrictEqual(MS.splitScenes(""), []);
    assert.deepStrictEqual(MS.splitScenes("* * *\n* * *"), []);
  });

  check("manuscript: wikilinks become plain text and the names are kept", () => {
    const r = MS.flattenLinks("See [[Ilsa Vandrel]], [[Ilsa Vandrel|the ferrywoman]], [[Saltreach#Layout]] and [[folder/Deep Note]], [text](Note.md), [web](https://x.org) ![i](a.png) [[#Head]].");
    assert.strictEqual(r.text, "See Ilsa Vandrel, the ferrywoman, Saltreach and Deep Note, text, [web](https://x.org) ![i](a.png) Head.");
    assert.deepStrictEqual(r.targets, ["Ilsa Vandrel", "Saltreach", "folder/Deep Note"]);
  });

  check("manuscript: mdToHtml escapes HTML and renders prose", () => {
    const esc = MS.mdToHtml("a <script>x</script> & \"q\"");
    assert.ok(esc.includes("&lt;script&gt;") && esc.includes("&amp;") && esc.includes("&quot;q&quot;") && !esc.includes("<script>"), esc);
    const inl = MS.mdToHtml("*em* _em2_ **st** ***both*** ~~no~~ `a<b` [t](https://x.org?a=1&b=2) [bad](javascript:alert) snake_case_word 2 * 3 \\*lit\\*");
    for (const want of ["<em>em</em>", "<em>em2</em>", "<strong>st</strong>", "<strong><em>both</em></strong>", "<del>no</del>", "<code>a&lt;b</code>", '<a href="https://x.org?a=1&amp;b=2">t</a>', "snake_case_word", "2 * 3", "*lit*"]) assert.ok(inl.includes(want), "missing " + want + " in " + inl);
    assert.ok(!/href="javascript/.test(inl) && !inl.includes("<em>case"));
    assert.strictEqual(MS.mdToHtml("a\nb"), "<p>a b</p>");
    assert.strictEqual(MS.mdToHtml("a  \nb\\\nc"), "<p>a<br />b<br />c</p>");
    assert.strictEqual(MS.mdToHtml("- a\n- b\n\n1. x\n2. y"), "<ul><li>a</li><li>b</li></ul>\n<ol><li>x</li><li>y</li></ol>");
    assert.strictEqual(MS.mdToHtml("> quoted\n> more"), "<blockquote><p>quoted more</p></blockquote>");
    assert.strictEqual(MS.mdToHtml("# H1\n\n## H2\n\n#### H4\n\ntext"), "<h3>H1</h3>\n<h3>H2</h3>\n<h4>H4</h4>\n<p>text</p>");
    const table = MS.mdToHtml("| a | b |\n|---|---|\n| 1 | 2 |");
    assert.ok(!table.includes("<table") && table.startsWith("<p>") && table.includes("<br />"), table);
    assert.strictEqual(MS.mdToHtml("One.\n\nTwo.", { firstClass: "first" }), '<p class="first">One.</p>\n<p>Two.</p>');
    assert.strictEqual(MS.mdToHtml("> [!quote] x\n> y\n\nafter", { firstClass: "after-break" }), '<blockquote class="callout callout-quote"><p class="letter-title">x</p><p>y</p></blockquote>\n<p class="after-break">after</p>');
  });

  check("manuscript: letter, message and email callouts become styled blocks", () => {
    const l = MS.mdToHtml("> [!letter] To a friend\n> Dear *Ana*,\n>\n> Come soon.");
    assert.strictEqual(l, '<div class="letter letter-letter"><p class="letter-title">To a friend</p><p>Dear <em>Ana</em>,</p>\n<p>Come soon.</p></div>');
    assert.ok(MS.mdToHtml("> [!email]\n> Hi").startsWith('<div class="letter letter-email"><p>Hi</p>'));
    assert.ok(MS.mdToHtml("> [!MESSAGE]\n> Hi").includes('letter-message'));
    assert.ok(!MS.mdToHtml("> [!letter]\n> <b>x</b>").includes("<b>"));
  });

  // a small book: a prologue, two chapters in a part (one with a scene break and a letter), one a viewer may not see, a missing one, an epilogue
  const msFile = (p, fm, text) => ({ path: p, basename: p.replace(/^.*\//, "").replace(/\.md$/, ""), fm, text });
  const MS_FILES = [
    msFile("Prologue.md", { kind: "prologue" }, "# The Night Before\n\nIt was dark. See [[Ilsa Vandrel]] at [[Saltreach]].\n"),
    msFile("Ch1.md", { part: "Part One" }, "---\ntype: Note\n---\n# The Ferry\n\n> [!azur-auto]-\n> Record\n\nIlsa poled the ferry.\n\n* * *\n\nLater, \"quoted\" & <b>bold</b>.\n\n> [!letter] A note\n> Dear *friend*,\n\n> [!secret|Bob] hush\n> The key is under the mat.\n"),
    msFile("Ch2.md", { part: "Part One", chapter_title: "Salt & Water" }, "Text of two. [[Hidden Person]] ran.\n"),
    msFile("Ch3.md", { part: "Part Two", visible_to: ["Bob"], author: "Ann" }, "Secret chapter text.\n"),
    msFile("Epilogue.md", { kind: "epilogue" }, "# Afterwards\n\nThe end.\n"),
  ];
  const MS_ENTRIES = {
    "Ilsa Vandrel": { path: "Ilsa Vandrel.md", name: "Ilsa Vandrel", fm: { type: "Encyclopedia", category: "Character" }, text: "---\ntype: Encyclopedia\n---\n# Ilsa Vandrel\n\n> [!summary]\n> A ferrywoman who knows [[Saltreach]].\n> > [!secret|Bob] a hidden thing\n" },
    "Saltreach": { path: "Saltreach.md", name: "Saltreach", fm: { type: "Location", category: "City" }, text: "# Saltreach\n\n> [!summary]\n> A river town.\n" },
    "Hidden Person": { path: "Hidden Person.md", name: "Hidden Person", fm: { type: "Encyclopedia", category: "Character", visible_to: ["Bob"], author: "Ann" }, text: "> [!summary]\n> Should never show.\n" },
  };
  const msInput = (viewer) => ({
    name: "The Book", path: "Books/The Book.md",
    fm: { type: "Manuscript", title: "The Book", subtitle: "A [[Tale]]", author: "Ann", dedication: "For Mira", epigraph: "Salt keeps.\n- an old saying", language: "en-GB" },
    links: MS_FILES.map((f, i) => ({ index: i, target: f.basename, alias: "", ref: f })).concat([{ index: 5, target: "Nowhere", alias: "", ref: null }]),
    resolveEntry: (t) => MS_ENTRIES[t] || null,
    noteCanSee: (fm) => PR.canSee({ author: fm && fm.author, visibleTo: fm && fm.visible_to }, viewer, {}),
    secretCanSee: (fm) => (aud) => PR.canSee({ author: fm && fm.author, visibleTo: aud }, viewer, {}),
  });
  const MS_ALL = { md: true, html: true, epub: true, titlePage: true, contents: true, cast: true, gazetteer: true, ornament: "floret", hideSecrets: false };

  check("manuscript: assemble numbers the chapters, flags the skipped ones and counts words", () => {
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    assert.deepStrictEqual(m.rows.map((r) => r.status), ["ok", "ok", "ok", "hidden", "ok", "missing"]);
    assert.strictEqual(m.rows[5].label, "Nowhere");
    assert.strictEqual(m.rows[3].label, "", "a hidden chapter is not named");
    assert.deepStrictEqual(m.chapters.map((c) => c.title), ["The Night Before", "The Ferry", "Salt & Water", "Afterwards"]);
    assert.deepStrictEqual(m.chapters.map((c) => c.number), [null, 1, 2, null]);
    assert.deepStrictEqual(m.chapters.map((c) => c.partStart), [false, true, false, false]);
    assert.strictEqual(m.chapters[1].part, "Part One");
    assert.strictEqual(m.chapters[3].part, "");
    assert.strictEqual(m.chapters[1].scenes.length, 2);
    assert.ok(m.chapters.every((c) => c.words > 0));
    assert.strictEqual(m.totals.words, m.chapters.reduce((s, c) => s + c.words, 0));
    assert.strictEqual(m.totals.skipped, 2);
    assert.strictEqual(m.title, "The Book");
    assert.strictEqual(m.subtitle, "A Tale");
    assert.strictEqual(m.language, "en-GB");
    assert.strictEqual(MS.assemble(msInput("Cleo"), Object.assign({}, MS_ALL)).chapters[0].id, "chapter-1");
  });

  check("manuscript: the cast and the gazetteer name only the visible entries, by name, with their summaries", () => {
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    assert.deepStrictEqual(m.cast.map((e) => e.name), ["Ilsa Vandrel"]);
    assert.deepStrictEqual(m.places.map((e) => e.name), ["Saltreach"]);
    assert.strictEqual(m.cast[0].summary, "A ferrywoman who knows Saltreach.", "links flattened, the secret left out");
    assert.strictEqual(m.places[0].summary, "A river town.");
    const bob = MS.assemble(msInput("Bob"), MS_ALL);
    assert.deepStrictEqual(bob.cast.map((e) => e.name), ["Hidden Person", "Ilsa Vandrel"], "sorted by name; Bob may see the hidden one");
    assert.strictEqual(bob.rows[3].status, "ok");
    const sorted = MS.buildCast([{ path: "b", name: "Zed", category: "Character" }, { path: "a", name: "Amy", category: "character" }, { path: "c", name: "Zed2", category: "Faction" }, { path: "a", name: "Amy", category: "Character" }]);
    assert.deepStrictEqual(sorted.map((e) => e.name), ["Amy", "Zed"]);
    assert.deepStrictEqual(MS.buildGazetteer([{ path: "x", name: "X", type: "Location", fm: {} }, { path: "y", name: "Y", category: "Character" }], (fm) => !fm || fm.ok !== false).map((e) => e.name), ["X"]);
    assert.strictEqual(MS.buildGazetteer([{ path: "x", name: "X", type: "Location", fm: { ok: false } }], (fm) => fm.ok !== false).length, 0);
  });

  check("manuscript: privacy: the secret and the hidden never reach any output", () => {
    for (const hide of [true, false]) {
      const m = MS.assemble(msInput("Cleo"), Object.assign({}, MS_ALL, { hideSecrets: hide }));
      const html = MS.toHtmlBook(m, MS_ALL), md = MS.toMarkdownBook(m, MS_ALL);
      const epub = MS.bytesToText(MS.toEpub(m, MS_ALL));
      for (const text of [html, md, epub]) {
        for (const gone of ["under the mat", "Secret chapter text", "Should never show", "<dt>Hidden Person", "**Hidden Person", "hidden thing", "Record"]) assert.ok(!text.includes(gone), "leaked: " + gone);
      }
      assert.ok(!m.restricted);
    }
    const bob = MS.assemble(msInput("Bob"), MS_ALL);
    assert.ok(MS.toHtmlBook(bob, MS_ALL).includes("under the mat"), "Bob may read his own secret");
    assert.ok(bob.restricted, "so the Markdown note is private to the viewer");
    const held = MS.assemble(msInput("Bob"), Object.assign({}, MS_ALL, { hideSecrets: true }));
    assert.ok(!MS.toHtmlBook(held, MS_ALL).includes("under the mat"), "the option holds every secret back");
    assert.ok(MS.toMarkdownBook(bob, Object.assign({ restrictTo: "Bob" }, MS_ALL)).includes('author: "Bob"\nvisible_to: []'));
    const open = MS.assemble(msInput("Cleo"), MS_ALL);
    assert.ok(!MS.toMarkdownBook(open, Object.assign({ restrictTo: "Cleo" }, MS_ALL)).includes("visible_to"));
    assert.ok(MS.assemble(msInput(""), MS_ALL).chapters.length === 5, "privacy off: nothing is hidden");
  });

  check("manuscript: the contents list parts and chapters with anchors", () => {
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    const toc = MS.buildToc(m, MS_ALL);
    assert.deepStrictEqual(toc.map((t) => t.id), ["chapter-1", "part-1", "chapter-2", "chapter-3", "chapter-4", "cast", "gazetteer"]);
    assert.deepStrictEqual(toc.map((t) => t.text), ["Prologue. The Night Before", "Part One", "Chapter 1. The Ferry", "Chapter 2. Salt & Water", "Epilogue. Afterwards", "Dramatis personae", "Gazetteer"]);
    const tree = MS.tocTree(toc);
    assert.strictEqual(tree.length, 5);
    assert.deepStrictEqual(tree[1].children.map((c) => c.id), ["chapter-2", "chapter-3"]);
    assert.strictEqual(MS.buildToc(m, Object.assign({}, MS_ALL, { cast: false, gazetteer: false })).length, 5);
  });

  check("manuscript: the HTML book has its structure, classes, print rules and no embedded fonts", () => {
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    const html = MS.toHtmlBook(m, MS_ALL);
    assert.ok(html.startsWith("<!DOCTYPE html>") && html.includes('lang="en-GB"') && html.includes('<meta name="generator" content="Lorebook manuscript compile">'));
    assert.ok(html.includes("<title>The Book</title>") && html.includes('<h1>The Book</h1>') && html.includes('class="subtitle">A Tale<') && html.includes('class="author">Ann<'));
    assert.ok(html.includes('id="dedication"') && html.includes("For Mira") && html.includes('id="epigraph"') && html.includes("Salt keeps."));
    assert.ok(html.includes('<nav class="contents" id="contents">') && html.includes('<a href="#chapter-2">Chapter 1. The Ferry</a>') && html.includes('<a href="#part-1">Part One</a>') && html.includes('<a href="#cast">'));
    for (const id of ["chapter-1", "chapter-2", "chapter-3", "chapter-4", "part-1", "cast", "gazetteer"]) assert.ok(html.includes('id="' + id + '"'), "anchor " + id);
    assert.ok(html.includes('<p class="chapter-kicker">Chapter 1</p>') && html.includes('<p class="chapter-kicker">Chapter 2</p>') && !html.includes("Chapter 3"));
    assert.ok(html.includes('<p class="chapter-kicker">Prologue</p>') && html.includes('<h2 class="chapter-title">The Night Before</h2>'));
    assert.strictEqual((html.match(/<p class="first">/g) || []).length, 4, "one first paragraph in each chapter");
    assert.strictEqual((html.match(/<p class="after-break">/g) || []).length, 1);
    assert.ok(html.includes('<div class="scene-break">❦</div>'));
    assert.ok(html.includes('class="letter letter-letter"') && html.includes("<em>friend</em>"));
    assert.ok(html.includes("&lt;b&gt;bold&lt;/b&gt;") && html.includes("&amp; ") && !html.includes("<b>bold"));
    assert.ok(html.includes("<h2>Dramatis personae</h2>") && html.includes("<dt>Ilsa Vandrel</dt><dd>A ferrywoman who knows Saltreach.</dd>") && html.includes("<h2>Gazetteer</h2>"));
    for (const want of ["font-family: Georgia, Garamond, 'Times New Roman', serif", "@page {", "size: 6in 9in", "@bottom-center", "counter(page)", "p.first::first-letter", "@media print", "break-before: page", "widows: 3", "orphans: 3"]) assert.ok(html.includes(want), "css: " + want);
    assert.ok(!/@font-face|<script|<img|url\(/.test(html), "self-contained, no fonts, no script");
    const plain = MS.toHtmlBook(m, Object.assign({}, MS_ALL, { titlePage: false, contents: false, cast: false, gazetteer: false, ornament: "blank" }));
    assert.ok(!plain.includes('id="title"') && !plain.includes('id="contents"') && !plain.includes('id="cast"') && plain.includes('<div class="scene-break blank"></div>'));
    assert.ok(MS.toHtmlBook(m, Object.assign({}, MS_ALL, { ornament: "stars" })).includes('<div class="scene-break">* * *</div>'));
  });

  check("manuscript: the Markdown book carries the compiled_from marker, the contents and the chosen ornament", () => {
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    m.now = new Date(2026, 4, 3, 10, 0, 0);
    const md = MS.toMarkdownBook(m, MS_ALL);
    assert.ok(md.startsWith('---\ntitle: "The Book"\nsubtitle: "A Tale"\nbook_author: "Ann"\ncompiled_from: "[[The Book]]"\ncompiled: 2026-05-03\n'), md.slice(0, 200));
    const fm = Lorebook.editorHelpers.readFrontmatter(md);
    assert.strictEqual(fm.compiled_from, "[[The Book]]");
    assert.ok(!/^author:/m.test(md.split("\n---")[0]), "the book's author is not the privacy author");
    assert.ok(md.includes("- [[#Chapter 1. The Ferry]]") && md.includes("    - [[#Chapter 2. Salt & Water]]") && md.includes("- **Part One**"));
    assert.ok(md.includes("\n# Chapter 1. The Ferry\n") && md.includes("\n# Prologue. The Night Before\n") && md.includes("\n# Dramatis personae\n"));
    assert.ok(md.includes('<p align="center">❦</p>') && md.includes('<p align="center"><strong>Part One</strong></p>'));
    assert.ok(MS.toMarkdownBook(m, Object.assign({}, MS_ALL, { ornament: "blank" })).includes('<p align="center">&nbsp;</p>'));
    assert.ok(MS.toMarkdownBook(m, Object.assign({}, MS_ALL, { ornament: "stars" })).includes('<p align="center">* * *</p>'));
    assert.ok(md.includes("**Ilsa Vandrel**. A ferrywoman who knows Saltreach."));
    assert.ok(!MS.toMarkdownBook(m, Object.assign({}, MS_ALL, { contents: false })).includes("## Contents"));
    assert.ok(MS.toMarkdownBook({ chapters: [{ id: "c", title: "T", kicker: "", heading: "T", kind: "interlude", part: "", partStart: false, scenes: ["# Big\n\ntext", "## Mid"] }].map((c) => c), places: [], cast: [], totals: { words: 0 }, name: "N", title: "T", subtitle: "", author: "", dedication: "", epigraph: "" }, MS_ALL).includes("### Big"));
  });

  // a zip reader for the tests: end record, central directory, local headers, CRC
  function readZip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eo = bytes.length - 22;
    assert.strictEqual(dv.getUint32(eo, true), 0x06054b50, "end of central directory");
    const n = dv.getUint16(eo + 10, true), size = dv.getUint32(eo + 12, true), at = dv.getUint32(eo + 16, true);
    const entries = [];
    let p = at;
    for (let i = 0; i < n; i++) {
      assert.strictEqual(dv.getUint32(p, true), 0x02014b50, "central header " + i);
      const e = { method: dv.getUint16(p + 10, true), crc: dv.getUint32(p + 16, true), size: dv.getUint32(p + 20, true), usize: dv.getUint32(p + 24, true) };
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      e.offset = dv.getUint32(p + 42, true);
      e.name = Buffer.from(bytes.subarray(p + 46, p + 46 + nl)).toString("utf8");
      assert.strictEqual(dv.getUint32(e.offset, true), 0x04034b50, "local header " + e.name);
      const ln = dv.getUint16(e.offset + 26, true), lx = dv.getUint16(e.offset + 28, true);
      assert.strictEqual(Buffer.from(bytes.subarray(e.offset + 30, e.offset + 30 + ln)).toString("utf8"), e.name);
      assert.strictEqual(dv.getUint32(e.offset + 14, true), e.crc, "local crc " + e.name);
      e.data = bytes.subarray(e.offset + 30 + ln + lx, e.offset + 30 + ln + lx + e.size);
      e.text = Buffer.from(e.data).toString("utf8");
      entries.push(e);
      p += 46 + nl + xl + cl;
    }
    assert.strictEqual(p, at + size, "central directory size");
    return entries;
  }
  // a tiny well-formedness check: every tag closes in order
  function wellFormed(xml, name) {
    const body = xml.replace(/<\?xml[^>]*\?>/, "").replace(/<!DOCTYPE[^>]*>/, "");
    const stack = [];
    for (const m of body.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/g)) {
      if (m[4]) continue;
      if (m[1]) assert.strictEqual(stack.pop(), m[2], name + ": closing " + m[2]);
      else stack.push(m[2]);
    }
    assert.strictEqual(stack.length, 0, name + ": unclosed " + stack.join());
    assert.ok(!/&(?!amp;|lt;|gt;|quot;|#\d+;)/.test(body), name + ": a bare ampersand or an unknown entity");
  }

  check("manuscript: the zip writer stores every file with a correct CRC-32", () => {
    assert.strictEqual(MS.crc32(Buffer.from("123456789")), 0xcbf43926);
    assert.strictEqual(MS.crc32(new Uint8Array(0)), 0);
    const zip = MS.zipStore([{ name: "a.txt", data: "hello" }, { name: "dir/bé.bin", data: new Uint8Array([0, 1, 2, 255]) }, { name: "empty", data: "" }], new Date(2026, 0, 2, 3, 4, 6));
    const files = readZip(zip);
    assert.deepStrictEqual(files.map((f) => f.name), ["a.txt", "dir/bé.bin", "empty"]);
    assert.ok(files.every((f) => f.method === 0 && f.size === f.usize));
    assert.ok(files.every((f) => MS.crc32(f.data) === f.crc), "crc matches");
    assert.strictEqual(files[0].text, "hello");
    assert.deepStrictEqual(Array.from(files[1].data), [0, 1, 2, 255]);
    assert.strictEqual(files[0].offset, 0);
  });

  check("manuscript: the EPUB is a valid package: mimetype first and stored, container, opf, nav, one page per chapter", () => {
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    m.now = new Date(Date.UTC(2026, 4, 3, 10, 0, 0));
    const bytes = MS.toEpub(m, MS_ALL, { cover: { ext: "png", bytes: new Uint8Array([137, 80, 78, 71]) } });
    const files = readZip(bytes);
    assert.strictEqual(files[0].name, "mimetype");
    assert.strictEqual(files[0].method, 0);
    assert.strictEqual(files[0].text, "application/epub+zip");
    assert.strictEqual(Buffer.from(bytes.subarray(0, 4)).toString("latin1"), "PK\u0003\u0004");
    assert.strictEqual(Buffer.from(bytes.subarray(30, 38)).toString("latin1"), "mimetype");
    assert.strictEqual(Buffer.from(bytes.subarray(38, 58)).toString("latin1"), "application/epub+zip");
    assert.ok(files.every((f) => MS.crc32(f.data) === f.crc));
    const by = Object.fromEntries(files.map((f) => [f.name, f]));
    assert.ok(by["META-INF/container.xml"].text.includes('full-path="OEBPS/content.opf"'));
    const opf = by["OEBPS/content.opf"].text;
    for (const want of ['version="3.0"', "<dc:title>The Book</dc:title>", "<dc:creator>Ann</dc:creator>", "<dc:language>en-GB</dc:language>", 'name="generator" content="Lorebook manuscript compile"', 'properties="cover-image"', 'properties="nav"']) assert.ok(opf.includes(want), "opf: " + want);
    assert.ok(/<dc:identifier id="bookid">urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}<\/dc:identifier>/.test(opf));
    assert.ok(opf.includes('<meta property="dcterms:modified">2026-05-03T10:00:00Z</meta>'));
    // the manifest lists every file under OEBPS (but the package itself), and the spine only manifest ids
    const hrefs = [...opf.matchAll(/<item id="([^"]+)" href="([^"]+)"/g)];
    assert.deepStrictEqual(hrefs.map((h) => "OEBPS/" + h[2]).sort(), files.map((f) => f.name).filter((n) => n.startsWith("OEBPS/") && n !== "OEBPS/content.opf").sort());
    const ids = new Set(hrefs.map((h) => h[1]));
    const spine = [...opf.matchAll(/<itemref idref="([^"]+)"/g)].map((s) => s[1]);
    assert.ok(spine.length >= 8 && spine.every((s) => ids.has(s)));
    const pages = files.filter((f) => /^OEBPS\/ch\d+\.xhtml$/.test(f.name));
    assert.strictEqual(pages.length, 4);
    const nav = by["OEBPS/nav.xhtml"].text;
    assert.ok(nav.includes('epub:type="toc"'));
    for (const p of pages) assert.ok(nav.includes('href="' + p.name.replace("OEBPS/", "") + '"'), "nav lists " + p.name);
    assert.ok(nav.includes('href="ch002.xhtml#part-1"') && nav.includes('href="cast.xhtml#cast"') && nav.includes("Chapter 1. The Ferry"));
    assert.ok(by["OEBPS/cover.png"] && by["OEBPS/cover.xhtml"] && by["OEBPS/title.xhtml"] && by["OEBPS/cast.xhtml"] && by["OEBPS/gazetteer.xhtml"] && by["OEBPS/style.css"]);
    for (const f of files) if (/\.(xhtml|opf|xml)$/.test(f.name)) wellFormed(f.text, f.name);
    assert.ok(pages[1].text.includes('<p class="first">Ilsa poled the ferry.</p>') && pages[1].text.includes('<h2 class="part-title">Part One</h2>'));
    assert.ok(by["OEBPS/style.css"].text.includes("p.first::first-letter") && !/@page|@font-face/.test(by["OEBPS/style.css"].text));
    assert.ok(MS.isCompiledText("epub", MS.bytesToText(bytes)));
    // same book, same identifier; no cover, no appendices, no contents page in the reading order
    const plain = readZip(MS.toEpub(m, Object.assign({}, MS_ALL, { cast: false, gazetteer: false, contents: false })));
    const opf2 = plain.find((f) => f.name === "OEBPS/content.opf").text;
    assert.strictEqual(opf2.match(/urn:uuid:[^<]+/)[0], opf.match(/urn:uuid:[^<]+/)[0]);
    assert.ok(!plain.some((f) => /cover|cast|gazetteer/.test(f.name)) && /linear="no"/.test(opf2) && !opf2.includes("cover-image"));
    for (const f of plain) if (/\.(xhtml|opf|xml)$/.test(f.name)) wellFormed(f.text, f.name);
  });

  check("manuscript: a compiled file is replaced, a file that was not made by compile never is", () => {
    const st = { "Out/Book.md": "foreign", "Out/Book 2.md": "foreign" };
    assert.deepStrictEqual(MS.outputPath("Out", "Book", "md", (p) => st[p] || "none"), { path: "Out/Book 3.md", replace: false });
    st["Out/Book 3.md"] = "ours";
    assert.deepStrictEqual(MS.outputPath("Out", "Book", "md", (p) => st[p] || "none"), { path: "Out/Book 3.md", replace: true });
    assert.deepStrictEqual(MS.outputPath("Out", "Book", "html", () => "none"), { path: "Out/Book.html", replace: false });
    assert.deepStrictEqual(MS.outputPath("Out", "Book", "html", (p) => (p === "Out/Book.html" ? "ours" : "none")), { path: "Out/Book.html", replace: true });
    assert.strictEqual(MS.candidatePath("O", "B", "epub", 1), "O/B.epub");
    assert.strictEqual(MS.candidatePath("O", "B", "epub", 4), "O/B 4.epub");
    const m = MS.assemble(msInput("Cleo"), MS_ALL);
    assert.ok(MS.isCompiledText("md", MS.toMarkdownBook(m, MS_ALL)));
    assert.ok(MS.isCompiledText("html", MS.toHtmlBook(m, MS_ALL)));
    assert.ok(!MS.isCompiledText("md", "# My own note\n\nno properties"));
    assert.ok(!MS.isCompiledText("md", "---\ntype: Note\n---\ncompiled_from: \"[[x]]\""), "only in the properties");
    assert.ok(!MS.isCompiledText("html", "<html><body>my page</body></html>"));
    assert.ok(!MS.isCompiledText("epub", MS.bytesToText(MS.zipStore([{ name: "mimetype", data: "application/epub+zip" }]))));
    assert.ok(!MS.isCompiledText("txt", "anything"));
    assert.strictEqual(MS.safeFileName("A/B:C?*\"<>|#^[x]  "), "A B C x");
    assert.strictEqual(MS.safeFileName("   "), "Manuscript");
    assert.strictEqual(MS.safeFileName("Ends with dots..."), "Ends with dots");
  });

  check("manuscript: folder notes are ordered with natural numbers, and the new note round-trips", () => {
    const names = ["Chapter 10", "chapter 2", "Chapter 1", "02 - B", "01 - A", "10 - C", "Epilogue", "Chapter 1b"];
    assert.deepStrictEqual(names.slice().sort(MS.naturalCompare), ["01 - A", "02 - B", "10 - C", "Chapter 1", "Chapter 1b", "chapter 2", "Chapter 10", "Epilogue"]);
    assert.strictEqual(MS.naturalCompare("a", "a"), 0);
    const text = MS.manuscriptNoteText({ title: 'The "Book"', author: "Ann", chapters: ["Chapter 1", "Folder/Chapter 2"] });
    const fm = Lorebook.editorHelpers.readFrontmatter(text);
    assert.strictEqual(fm.type, "Manuscript");
    assert.ok(text.includes('title: "The \\"Book\\""') && text.includes('  - "[[Chapter 1]]"') && text.includes('  - "[[Folder/Chapter 2]]"'));
    assert.deepStrictEqual(MS.parseChapters(fm, () => null).map((c) => c.target), ["Chapter 1", "Folder/Chapter 2"]);
    assert.ok(MS.manuscriptNoteText({ title: "X", author: "" }).includes("chapters: []"));
    assert.deepStrictEqual(MS.cleanOptions({ md: false, ornament: "nonsense", epub: "yes" }), { md: false, html: true, epub: false, titlePage: true, contents: true, cast: false, gazetteer: false, ornament: "stars", hideSecrets: true });
    assert.deepStrictEqual(MS.cleanOptions(null), MS.DEFAULT_OPTIONS);
  });

  check("manuscript: the setting is on by default and the feature is wired in", () => {
    assert.strictEqual(p1.settings.manuscripts, true);
    assert.strictEqual(p1.settings.manuscriptFolder, "");
    const src = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/\{ key: "manuscripts", name: "Manuscripts", desc: /.test(src), "settings toggle");
    assert.ok(/sec: "Create", id: "new-manuscript", icon: "book-open", label: "New manuscript", desc: "A book made of your chapter notes"/.test(src), "create row");
    assert.ok(/sec: "Tools", id: "compile-manuscript", ctx: true, icon: "book-marked", label: "Compile manuscript", desc: "Chapters into one book: Markdown, HTML or EPUB"/.test(src), "tools row");
    assert.ok(/id: "new-manuscript", name: "New manuscript"/.test(src) && /id: "compile-manuscript", name: "Compile manuscript"/.test(src), "commands");
    assert.ok(/this\.settings\.manuscripts !== false\) try \{ azurManuscript\(this\)/.test(src), "started from onload");
    assert.ok(/azurOutputFolder\(plugin\.settings, "manuscriptFolder", "Manuscripts"\)/.test(src), "output folder");
  });

  {
    // the commands' own code, against a small fake vault: it reads notes and writes only its own files
    const PRIV = Lorebook.privacyHelpers.state;
    const msStore = {}, msTFiles = {}, msFolders = {}, msFm = {};
    const mkFile = (p, content, fm) => {
      const f = new TFile(p);
      f.extension = p.split(".").pop(); f.basename = p.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
      msStore[p] = content; msTFiles[p] = f; msFm[p] = fm || null;
      return f;
    };
    const bytesOf = (v) => { const b = v instanceof Uint8Array ? v : new TextEncoder().encode(v); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
    const fakeApp = {
      vault: {
        getAbstractFileByPath: (p) => msTFiles[p] || msFolders[p] || null,
        createFolder: async (p) => { msFolders[p] = { path: p, children: [] }; },
        create: async (p, text) => { if (msTFiles[p]) throw new Error("exists"); return mkFile(p, text); },
        createBinary: async (p, buf) => { if (msTFiles[p]) throw new Error("exists"); return mkFile(p, new Uint8Array(buf)); },
        modify: async (f, text) => { msStore[f.path] = text; },
        modifyBinary: async (f, buf) => { msStore[f.path] = new Uint8Array(buf); },
        read: async (f) => msStore[f.path], cachedRead: async (f) => msStore[f.path], readBinary: async (f) => bytesOf(msStore[f.path]),
        getMarkdownFiles: () => Object.values(msTFiles).filter((f) => f.extension === "md"),
      },
      metadataCache: {
        getFileCache: (f) => ({ frontmatter: msFm[f.path] }),
        getFirstLinkpathDest: (t) => { const n = String(t).replace(/\.md$/, ""); return Object.values(msTFiles).find((f) => f.extension === "md" && (f.basename === n || f.path.replace(/\.md$/, "") === n)) || null; },
      },
      workspace: { getActiveFile: () => null, getLeaf: () => ({ openFile: async () => {} }) },
    };
    const cmds = {};
    const plug = { app: fakeApp, settings: Object.assign({}, p1.settings, { manuscriptLast: null }), addCommand: (c) => { cmds[c.id] = c; }, register() {}, saveSettings: async () => {} };
    let failure = null;
    const was = PRIV.viewer;
    try {
      const book = mkFile("Books/The Book.md", "---\ntype: Manuscript\n---\n", Object.assign({}, msInput("").fm, { chapters: ["[[Prologue]]", "[[Ch1]]", "[[Ch2]]", "[[Ch3]]", "[[Epilogue]]", "[[Nowhere]]"] }));
      for (const f of MS_FILES) mkFile(f.path, f.text, f.fm);
      for (const e of Object.values(MS_ENTRIES)) mkFile(e.path, e.text, e.fm);
      const originals = JSON.stringify(msStore);
      Lorebook.manuscriptSetup(plug);
      assert.ok(cmds["new-manuscript"] && cmds["compile-manuscript"]);
      assert.strictEqual(typeof cmds["compile-manuscript"].callback, "function");
      PRIV.viewer = "Cleo";
      const loaded = await plug.azurManuscript.gather(book);
      assert.strictEqual(loaded.links.length, 6);
      assert.strictEqual(loaded.links[3].ref.text, "", "a chapter the viewer may not see is never read");
      assert.strictEqual(loaded.links[5].ref, null);
      assert.ok(loaded.resolveEntry("Ilsa Vandrel", "Ch1.md") && !loaded.resolveEntry("Hidden Person", "Ch2.md"), "hidden entries are never read");
      const all = { md: true, html: true, epub: true, cast: true, gazetteer: true, ornament: "floret", hideSecrets: true };
      const r = await plug.azurManuscript.compile(loaded, all);
      assert.strictEqual(r.made.length, 3);
      const folder = r.made[0].path.replace(/\/[^/]+$/, "");
      assert.ok(/\/Manuscripts$/.test(folder), folder);
      assert.deepStrictEqual(r.made.map((f) => f.path), [folder + "/The Book.md", folder + "/The Book.html", folder + "/The Book.epub"]);
      assert.ok(msStore[folder + "/The Book.md"].includes("compiled_from") && msStore[folder + "/The Book.html"].includes("scene-break") && msStore[folder + "/The Book.epub"] instanceof Uint8Array);
      assert.ok(!msStore[folder + "/The Book.md"].includes("under the mat"));
      assert.ok(Notice.log.some((m) => /^Compiled 4 chapters, \d+ words: /.test(m)));
      const written = Object.keys(msStore).filter((p) => !(p in JSON.parse(originals)));
      assert.deepStrictEqual(written.sort(), r.made.map((f) => f.path).sort(), "only the output files are new");
      for (const [p, v] of Object.entries(JSON.parse(originals))) assert.strictEqual(msStore[p], v, "unchanged: " + p);
      // again: the compiled files are replaced, not numbered
      const again = await plug.azurManuscript.compile(loaded, Object.assign({}, all, { ornament: "diamond" }));
      assert.deepStrictEqual(again.made.map((f) => f.path), r.made.map((f) => f.path));
      assert.ok(msStore[folder + "/The Book.md"].includes("◆") && !msStore[folder + "/The Book.md"].includes("❦"));
      assert.strictEqual(Object.keys(msStore).length, Object.keys(JSON.parse(originals)).length + 3);
      // a file with the same name that compile did not make is left alone
      msStore[folder + "/The Book.md"] = "my own notes";
      msStore[folder + "/The Book.html"] = "<html>mine</html>";
      const third = await plug.azurManuscript.compile(loaded, all);
      assert.deepStrictEqual(third.made.map((f) => f.path), [folder + "/The Book 2.md", folder + "/The Book 2.html", folder + "/The Book.epub"]);
      assert.strictEqual(msStore[folder + "/The Book.md"], "my own notes");
      assert.strictEqual(msStore[folder + "/The Book.html"], "<html>mine</html>");
      // no chapters: nothing is written
      const before = Object.keys(msStore).length;
      await assert.rejects(() => plug.azurManuscript.compile(Object.assign({}, loaded, { links: [] }), all), /no chapters/);
      assert.strictEqual(Object.keys(msStore).length, before);
      // a new manuscript from a folder, in natural order, next to the folder
      stub.TFolder = class TFolder {};
      const draft = Object.assign(new stub.TFolder(), { path: "Books/Draft", parent: { path: "Books" }, children: [] });
      for (const n of ["Chapter 10", "Chapter 2", "Chapter 1"]) draft.children.push(mkFile("Books/Draft/" + n + ".md", "text", {}));
      draft.children.push(mkFile("Books/Draft/Old book.md", "x", { type: "Manuscript" }), mkFile("Books/Draft/pic.png", "x", null));
      msFolders["Books/Draft"] = draft;
      const made = await plug.azurManuscript.create({ title: "Draft: Book", author: "Ann", folder: "Books/Draft/" });
      assert.strictEqual(made.path, "Books/Draft Book.md");
      assert.deepStrictEqual(Lorebook.editorHelpers.readFrontmatter(msStore[made.path]).chapters, ["[[Chapter 1]]", "[[Chapter 2]]", "[[Chapter 10]]"]);
      const second = await plug.azurManuscript.create({ title: "Draft: Book", author: "Ann", folder: "" });
      assert.strictEqual(second.path, "Draft Book.md");
      assert.ok(msStore[second.path].includes("chapters: []"));
      await assert.rejects(() => plug.azurManuscript.create({ title: "X", folder: "Nowhere" }), /no folder/);
    } catch (e) { failure = e; }
    PRIV.viewer = was;
    check("manuscript: compile and New manuscript write only their own files and never replace a foreign one", () => { if (failure) throw failure; });
  }

  // The look is optional: every selector of the look part of styles.css carries the zero-specificity gate.
  // Obsidian calls open(parentEl), close(), load() and unload() on every view itself. A view that defines a
  // method of one of those names (for example open(path, ev) to open a note) stops opening, with an error
  // only in the developer console ("o.startsWith is not a function").
  check("views do not shadow the built-in methods of Obsidian's View", () => {
    const text = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8").replace(/\r\n/g, "\n");
    const re = /^ {4}(?:async )?(?:open|close|load|unload)\([^)]*\) \{/;
    const clash = text.split("\n").map((l, i) => ({ l, n: i + 1 })).filter((x) => re.test(x.l));
    assert.deepStrictEqual(clash, [], "a class defines a View built-in at line " + clash.map((x) => x.n).join(", "));
  });
  check("styles.css: the look is gated so it can be switched off", () => {
    const G = require("../scripts/gate-look.js");
    assert.strictEqual(G.gateSelector(".foo .bar"), ":where(:root:not(.lorebook-plain)) .foo .bar");
    assert.strictEqual(G.gateSelector("body.theme-dark"), ":where(:root:not(.lorebook-plain)) body.theme-dark");
    assert.strictEqual(G.gateSelector(":root"), ":root:where(:not(.lorebook-plain))");
    assert.strictEqual(G.gateSelector("html::before"), "html:where(:not(.lorebook-plain))::before");
    const once = G.gateSelector(".foo");
    assert.strictEqual(G.gateSelector(once), once, "idempotent");
    const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8").replace(/\r\n/g, "\n");
    assert.strictEqual(G.transform(css), css, "styles.css is out of date: run node scripts/build.js");
    const workspace = fs.readFileSync(path.join(__dirname, "..", "styles", "workspace.css"), "utf8").replace(/\r\n/g, "\n");
    assert.ok(css.endsWith(G.gateBlock(workspace.trimEnd()) + "\n"), "the workspace stylesheet must also follow the Look toggle");
    assert.match(css, /:where\(:root\.lorebook-plain\) \.azur-duplicate-inline-title[^\{]+\{\s*display:\s*none/);
  });

  check("theme-off mode hides the inline title only for a matching opening H1", () => {
    const { hasDuplicateTitle } = require("../src/note-tags");
    const position = (line) => ({ start: { line } });
    const heading = { heading: "Atlas", level: 1, position: position(5) };
    const sections = [{ type: "yaml", position: position(0) }, { type: "heading", position: position(5) }];
    assert.ok(hasDuplicateTitle({ headings: [heading], sections }, "Atlas"));
    assert.ok(hasDuplicateTitle({ headings: [heading], frontmatterPosition: { end: { line: 4 } } }, "Atlas"));
    assert.ok(!hasDuplicateTitle({ headings: [heading], sections }, "World atlas"));
    assert.ok(!hasDuplicateTitle({ headings: [{ ...heading, level: 2 }], sections }, "Atlas"));
    assert.ok(!hasDuplicateTitle({ headings: [heading], sections: [{ type: "paragraph", position: position(4) }, ...sections] }, "Atlas"));
  });

  // Lorebook v2 is a second styling beside the classic look: a setting chooses between Obsidian, classic and v2,
  // and v2 has three looks. Nothing of v2 may reach a user who has not chosen it.
  {
    const { azurColours } = require("../src/settings.js");
    const makeClasses = () => { const set = new Set(); return { set, add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)), toggle: (c, on) => { (on === undefined ? !set.has(c) : on) ? set.add(c) : set.delete(c); return set.has(c); }, contains: (c) => set.has(c) }; };
    const run = (settings) => {
      const html = makeClasses(), body = makeClasses(), props = new Map();
      const doc = { documentElement: { classList: html }, body: { classList: body, style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) } } };
      const had = Object.getOwnPropertyDescriptor(global, "document");
      global.document = doc;
      const commands = [];
      const plugin = { settings, app: { workspace: { on: () => ({}), onLayoutReady: () => {}, iterateAllLeaves: () => {} } }, registerEvent() {}, register() {}, addCommand: (c) => commands.push(c), saveSettings: async () => {} };
      try { azurColours(plugin); } finally { if (had) Object.defineProperty(global, "document", had); else delete global.document; }
      return { html: html.set, body: body.set, plugin, commands };
    };
    check("v2 styling: classic users see no v2 class, and the classic preset still applies", () => {
      const r = run({ lookEnabled: true, themePreset: "birch" });
      assert.ok(![...r.html].includes("lorebook-v2"));
      assert.ok(![...r.body].some((c) => c.startsWith("lb2-")));
      assert.ok(r.body.has("azur-theme-birch"));
      assert.strictEqual(r.plugin.stylingMode(), "classic");
    });
    check("v2 styling: one look at a time, and the classic preset and colours stand down", () => {
      const r = run({ lookEnabled: true, stylingVersion: "v2", v2Look: "atlas", themePreset: "birch", paperLight: "#112233" });
      assert.ok(r.html.has("lorebook-v2") && !r.html.has("lorebook-plain"));
      assert.deepStrictEqual([...r.body].filter((c) => /^lb2-(chronicle|atlas|museum)$/.test(c)), ["lb2-atlas"]);
      assert.ok(![...r.body].some((c) => c.startsWith("azur-theme-")) && !r.body.has("azur-custom-paper-light"));
      assert.ok(r.body.has("lb2-ornaments") && !r.body.has("lb2-still"));
      assert.strictEqual(run({ lookEnabled: true, stylingVersion: "v2", v2Look: "nonsense" }).body.has("lb2-chronicle"), true);
      const calm = run({ lookEnabled: true, stylingVersion: "v2", v2Motion: false, v2Ornaments: false });
      assert.ok(calm.body.has("lb2-still") && !calm.body.has("lb2-ornaments"));
    });
    check("v2 styling: Obsidian's own theme wins over both", () => {
      const r = run({ lookEnabled: false, stylingVersion: "v2", v2Look: "museum" });
      assert.ok(r.html.has("lorebook-plain") && !r.html.has("lorebook-v2"));
      assert.ok(![...r.body].some((c) => c.startsWith("lb2-")));
      assert.strictEqual(r.plugin.stylingMode(), "native");
    });
    check("v2 styling: the stylings are switched by commands and the version choice is kept", () => {
      const r = run({ lookEnabled: true });
      assert.ok(r.commands.find((c) => c.id === "cycle-styling") && r.commands.find((c) => c.id === "cycle-v2-look"));
      r.plugin.setStyling("v2");
      assert.deepStrictEqual([r.plugin.settings.lookEnabled, r.plugin.settings.stylingVersion], [true, "v2"]);
      r.plugin.setStyling("native");
      assert.strictEqual(r.plugin.settings.lookEnabled, false);
      assert.strictEqual(r.plugin.settings.stylingVersion, "v2");
      r.plugin.setStyling("classic");
      assert.strictEqual(r.plugin.stylingMode(), "classic");
    });
    check("styles.css: every rule of Lorebook v2 is scoped to the v2 switch", () => {
      const dir = path.join(__dirname, "..", "styles");
      const css = fs.readdirSync(dir).filter((f) => /^v2(-[a-z]+)?\.css$/.test(f) && f !== "v2-fonts.css")
        .map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
      let depth = 0, scoped = 0, inMedia = false;
      for (const m of css.matchAll(/([^{}]*)([{}])/g)) {
        if (m[2] === "}") { depth--; if (depth === 0) inMedia = false; continue; }
        const prelude = m[1].trim();
        if (depth === 0 && /^@(media|container)/.test(prelude)) inMedia = true;
        else if (depth === 0 || (depth === 1 && inMedia)) {
          if (!/^@(keyframes|font-face)/.test(prelude)) for (const sel of prelude.split(/,(?![^(]*\))/)) { assert.ok(sel.trim().startsWith(":root.lorebook-v2"), "unscoped selector: " + sel.trim().slice(0, 80)); scoped++; }
        }
        depth++;
      }
      assert.ok(scoped > 40, "found " + scoped + " selectors");
    });
  }

  check("mood board: palette parsing reads names and hex, and rejects anything that is not a plain colour", () => {
    const { parsePalette, parsePaletteEntry, parseHex, moodColourOf, paletteLine } = require("../src/mood-board");
    assert.deepStrictEqual(parsePaletteEntry("Ghost grey #5B5F66"), { name: "Ghost grey", hex: "#5b5f66" });
    assert.deepStrictEqual(parsePaletteEntry("#fa0 Candle"), { name: "Candle", hex: "#ffaa00" });
    assert.strictEqual(parsePaletteEntry("Night"), null);
    assert.strictEqual(parsePaletteEntry("Odd #12345"), null);
    assert.strictEqual(parseHex("red; background:url(x)"), null);
    assert.strictEqual(parseHex("rgb(1,2,3)"), null);
    assert.deepStrictEqual(parsePalette(["Blue #2f5d8a", "Again #2F5D8A", "#7a1f1f"]).map(paletteLine), ["Blue #2f5d8a", "#7a1f1f"]);
    assert.strictEqual(moodColourOf({ mood_colour: "#2F5D8A" }), "#2f5d8a");
    assert.strictEqual(moodColourOf({ mood_colour: "expression(alert(1))" }), null);
    assert.strictEqual(moodColourOf(null), null);
  });
  check("mood board: the layout is the same for the same seed, moves with the seed, and stays on the board", () => {
    const { boardLayout, BOARD } = require("../src/mood-board");
    const counts = { pictures: 9, lines: 3, words: ["patient", "unseen", "two loyalties", "ash and ink", "never hurried", "x", "y"], song: true, palette: 5 };
    assert.deepStrictEqual(boardLayout("Shah.md", 2, counts), boardLayout("Shah.md", 2, counts));
    assert.notDeepStrictEqual(boardLayout("Shah.md", 2, counts).pictures, boardLayout("Shah.md", 3, counts).pictures);
    assert.notDeepStrictEqual(boardLayout("Shah.md", 2, counts).pictures, boardLayout("Sartak.md", 2, counts).pictures);
    for (const seed of [0, 1, 2, 7, 40]) {
      const L = boardLayout("Shah.md", seed, counts);
      assert.strictEqual(L.pictures.length, 6);
      assert.strictEqual(new Set(L.pictures.map((b) => b.i)).size, 6);
      assert.strictEqual(L.lines.length, 2);
      for (const b of [...L.pictures, ...L.lines, ...L.words, L.song]) {
        assert.ok(b.x >= 0 && b.y >= 0 && b.x + (b.w || 0) <= BOARD.w + 1 && b.y + (b.h || 0) <= BOARD.h, "off the board: " + JSON.stringify(b));
      }
    }
    const few = boardLayout("A.md", 0, { pictures: 2, lines: 0, words: [], song: false, palette: 0 });
    assert.strictEqual(few.pictures.length, 2);
    assert.strictEqual(few.song, null);
    assert.strictEqual(few.palette, null);
  });
  check("mood board: writing the board changes only its own properties and reads back the same", () => {
    const { applyMood, moodOf, moodEdits, paletteLine, quoteLine, pictureLine, picturePatch, mergePatch } = require("../src/mood-board");
    const note = ["---", "type: Encyclopedia", "category: Character", "# kept comment", "status: Alive", "friends:", '  - "[[Cass]]"', "cover_image: \"[[Shah.png]]\"", "updated: 2026-01-01", "---", "# Shah", "", "Body text.", ""].join("\n");
    const patch = {
      mood_words: ["patient", "unseen"], mood_palette: [paletteLine({ name: "Blue", hex: "#2f5d8a" })], mood_colour: "#2f5d8a",
      mood_lines: [quoteLine({ text: "I was a Ghost.", source: "Shah, chapter 2" })], mood_pinned: true, mood_seed: 3,
      ...picturePatch([{ image: "[[Shah.png]]", caption: "Shah, as Ghost" }]), mood_portrait: "[[Shah.png]]",
    };
    const out = applyMood(note, patch);
    const lost = (text) => text.split("\n").filter((l) => !/^mood_|^  - ("\[\[Shah.png\]\] Shah, as Ghost"|"patient"|"unseen"|"Blue #2f5d8a"|"I was a Ghost. \| Shah, chapter 2")$/.test(l));
    assert.deepStrictEqual(lost(out), note.split("\n"), "only mood lines were added");
    const back = moodOf(require("obsidian").parseYaml(out.split("---")[1]));
    assert.deepStrictEqual(back.words, ["patient", "unseen"]);
    assert.deepStrictEqual(back.palette, [{ name: "Blue", hex: "#2f5d8a" }]);
    assert.strictEqual(back.colour, "#2f5d8a");
    assert.deepStrictEqual(back.lines, [{ text: "I was a Ghost.", source: "Shah, chapter 2" }]);
    assert.strictEqual(back.pinned, true);
    assert.strictEqual(back.seed, 3);
    assert.deepStrictEqual(back.pictures, [{ image: "[[Shah.png]]", caption: "Shah, as Ghost" }]);
    assert.strictEqual(back.portrait, "[[Shah.png]]");
    // a second write changes one property and leaves the other board properties and every other line alone
    const again = applyMood(out, { mood_seed: 4 });
    assert.deepStrictEqual(again.split("\n").filter((l) => l !== "mood_seed: 4" && l !== "mood_seed: 3"), out.split("\n").filter((l) => l !== "mood_seed: 3"));
    // taking a property away removes just it; the layout seed 0 is not stored
    const less = applyMood(again, { mood_colour: null, mood_pinned: false, mood_seed: 0 });
    assert.ok(!/mood_colour|mood_pinned|mood_seed/.test(less));
    assert.ok(/mood_words:/.test(less) && /status: Alive/.test(less));
    // the editor of entries keeps unknown keys, and a patch can never name a key that is not the board's own
    assert.deepStrictEqual(moodEdits({ status: "Dead", mood_seed: 1 }), { mood_seed: ["mood_seed: 1"] });
    assert.strictEqual(applyMood(note, { status: "Dead", cover_image: "x" }), note);
    assert.strictEqual(mergePatch({ a: 1, mood_pinned: true }, { mood_pinned: null, mood_seed: 2 }).mood_pinned, undefined);
    assert.strictEqual(pictureLine({ image: "Shah.png", caption: "" }), "[[Shah.png]]");
  });
  check("mood board: pictures come from the entry's own images until some are pinned; the portrait defaults to the first", () => {
    const { boardPictures, portraitOf, parseLine, oneLine, parseWords } = require("../src/mood-board");
    const fm = { cover_image: "[[Shah.png|200]]", dated_images: ["0001..0003 [[Young.png]] Young Shah"], inspiration_images: ["..0009 [[Shah.png]]", "..0009 [[Mood.jpg]]"] };
    const own = boardPictures(fm);
    assert.deepStrictEqual(own.map((p) => p.image), ["[[Shah.png]]", "[[Young.png]]", "[[Mood.jpg]]"]);
    assert.strictEqual(own[1].caption, "Young Shah");
    assert.ok(own.every((p) => !p.pinned));
    assert.strictEqual(portraitOf(fm), "[[Shah.png]]");
    const pinned = boardPictures({ ...fm, mood_pictures: ["[[Mood.jpg]] The mood", "[[Elsewhere.png]]"], mood_portrait: "[[Elsewhere.png]]" });
    assert.deepStrictEqual(pinned.map((p) => [p.image, p.caption, p.pinned]), [["[[Mood.jpg]]", "The mood", true], ["[[Elsewhere.png]]", "Elsewhere.png", true]]);
    assert.strictEqual(portraitOf({ ...fm, mood_pictures: pinned.map((p) => p.image), mood_portrait: "[[Elsewhere.png]]" }), "[[Elsewhere.png]]");
    assert.deepStrictEqual(parseLine("A | b | Chapter 2"), { text: "A | b", source: "Chapter 2" });
    assert.deepStrictEqual(parseWords("a, B, b ,, c"), ["a", "B", "c"]);
    assert.strictEqual(oneLine("See [[Shah|her]] and **more**."), "See her and more.");
  });
  check("mood board: the colour an entry chose rings its node in both graphs, and the board is registered", () => {
    const src = (f) => fs.readFileSync(path.join(__dirname, "..", "src", f), "utf8");
    assert.ok(/moodColourOf\(n\.fm\)/.test(src("world-graph.js")) && /moodColourOf\(node\.fm\)/.test(src("local-graph.js")));
    const hub = require("../src/menu").LOREBOOK_HUB_ITEMS || [];
    if (hub.length) assert.ok(hub.some((i) => i.id === "open-mood-board" && i.sec === "Explore" && i.ctx === true));
    assert.ok(/open-mood-board/.test(src("mood-board.js")) && /Open the mood board of this entry/.test(src("mood-board.js")));
  });
  // ---------- Continuity desk ----------
  {
    const C = require("../src/continuity-desk");
    const acheck = async (name, fn) => {
      try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e && e.message)); process.exitCode = 1; }
    };
    const fmText = (lines, body) => "---\n" + lines.join("\n") + "\n---\n" + (body || "# Note\n");
    const world = (patch = {}) => {
      const defs = {
        "Shah.md": { fm: { type: "Encyclopedia", category: "Character", start: "0002", faction_roles: ["0670..0675 [[The Chancellery]]: Ghost"], relationship_periods: ["children 0680.. [[Cassandra Kiaf]]"] },
          lines: ["type: Encyclopedia", "category: Character", "start: 0002", "faction_roles:", '  - "0670..0675 [[The Chancellery]]: Ghost"', "relationship_periods:", '  - "children 0680.. [[Cassandra Kiaf]]"'] },
        "Cassandra Kiaf.md": { fm: { type: "Encyclopedia", category: "Character", start: "0660", relationship_periods: ["parents 0679.. [[Shah]]"] },
          lines: ["type: Encyclopedia", "category: Character", "start: 0660", "relationship_periods:", '  - "parents 0679.. [[Shah]]"'] },
        "Frea Elro.md": { fm: { type: "Encyclopedia", category: "Character", start: "0660" }, lines: ["type: Encyclopedia", "category: Character", "start: 0660"] },
        "Feonor Elro.md": { fm: { type: "Encyclopedia", category: "Character", start: "0646", relationship_periods: ["siblings 0646.. [[Frea Elro]]"] },
          lines: ["type: Encyclopedia", "category: Character", "start: 0646", "relationship_periods:", '  - "siblings 0646.. [[Frea Elro]]"'] },
        "Nissa.md": { fm: { type: "Encyclopedia", category: "Character", friends: ["[[Staisy]]"], respect: ["[[Shah]]"] },
          lines: ["type: Encyclopedia", "category: Character", "friends:", '  - "[[Staisy]]"', "respect:", '  - "[[Shah]]"'] },
        "Staisy.md": { fm: { type: "Encyclopedia", category: "Character", start: "0640" }, lines: ["type: Encyclopedia", "category: Character", "start: 0640"] },
        "The Chancellery.md": { fm: { type: "Encyclopedia", category: "Faction", members: ["[[Shah]]"] }, lines: ["type: Encyclopedia", "category: Faction", "members:", '  - "[[Shah]]"'] },
        "Session 12.md": { fm: { type: "Encyclopedia", category: "Concept" }, lines: ["type: Encyclopedia", "category: Concept"], body: "# Session\n\n[[Cassandra Kiaff]] found the mask.\n\n```\n[[Cassandra Kiaff]]\n```\n> [!secret]\n> [[Cassandra Kiaff]] hides\n" },
        "The Midnight Walk.md": { fm: { type: "Encyclopedia", category: "Faction" }, lines: ["type: Encyclopedia", "category: Faction"], body: "co-founded by [[Cassandra Kiaff]]\n" },
        "Glasshouse.md": { fm: { type: "Location", category: "City" }, lines: ["type: Location", "category: City"] },
        "Chancellery Hall.md": { fm: { type: "Location", category: "City" }, lines: ["type: Location", "category: City"] },
        "Journey.md": { fm: { type: "History", category: "Historical Event", start: "0676-03-04", end: "0676-03-20", participants: ["[[Staisy]]"], associated_locations: ["[[Glasshouse]]"] },
          lines: ["type: History", "category: Historical Event", "start: 0676-03-04", "end: 0676-03-20", "participants:", '  - "[[Staisy]]"', "associated_locations:", '  - "[[Glasshouse]]"'] },
        "Session 9.md": { fm: { type: "History", category: "Historical Event", start: "0676-03-10", participants: ["[[Staisy]]"], associated_locations: ["[[Chancellery Hall]]"] },
          lines: ["type: History", "category: Historical Event", "start: 0676-03-10", "participants:", '  - "[[Staisy]]"', "associated_locations:", '  - "[[Chancellery Hall]]"'] },
      };
      Object.assign(defs, patch);
      const files = {}, entries = [];
      for (const [path, d] of Object.entries(defs)) {
        if (!d) continue;
        files[path] = fmText(d.lines, d.body);
        entries.push({ path, name: path.replace(/\.md$/, ""), category: d.fm.category, type: d.fm.type, fm: d.fm, text: files[path] });
      }
      const names = new Map(Object.keys(files).map((p) => [p.replace(/\.md$/, ""), p]));
      const resolve = (t) => names.get(String(t).split("/").pop().replace(/\.md$/, ""));
      return { files, entries, resolve };
    };
    const find = (w, opts) => C.findContinuityIssues(w.entries, w.resolve, opts);
    const codes = (issues) => issues.map((i) => i.code).sort();
    const io = (files) => ({ read: async (p) => files[p], process: async (p, fn) => { files[p] = fn(files[p]); }, mayWrite: () => true });

    check("continuity desk: finds each kind the notes carry data for", () => {
      const issues = find(world());
      const got = codes(issues);
      for (const code of ["tie-dates", "age", "tie-before-birth", "one-sided-tie", "two-places", "misspelled-name", "stale-membership"]) assert.ok(got.includes(code), code + " missing in " + got);
      assert.deepStrictEqual([...new Set(issues.map((i) => i.kind))].sort(), ["Ages", "Dates", "Factions", "Names", "Places", "Ties"]);
      const dates = issues.find((i) => i.code === "tie-dates");
      assert.deepStrictEqual(dates.evidence.map((e) => e.hot), ["0680", "0679"]);
      assert.ok(dates.fixes.map((f) => f.label).includes("Use 0680 in both"));
      assert.equal(issues.find((i) => i.code === "age").title, "Shah would be 678 years old");
      assert.equal(issues.find((i) => i.code === "tie-before-birth").title, "Feonor Elro and Frea Elro are tied 14 years before Frea Elro is born");
      const names = issues.find((i) => i.code === "misspelled-name");
      assert.equal(names.title, "Cassandra Kiaf is spelled Cassandra Kiaff in 2 notes");
      assert.ok(!issues.some((i) => i.code === "one-sided-tie" && i.title.includes("respect")), "personal attitudes are one-way by design");
      assert.ok(issues.find((i) => i.code === "one-sided-tie").title.startsWith("Nissa lists Staisy under friends"));
    });
    check("continuity desk: ages, places and names do not fire on what the notes do not prove", () => {
      const w = world({ "Shah.md": { fm: { type: "Encyclopedia", category: "Character", start: "0002", ageless: true, relationship_periods: ["children 0680.. [[Cassandra Kiaf]]"] },
        lines: ["type: Encyclopedia", "category: Character", "start: 0002", "ageless: true", "relationship_periods:", '  - "children 0680.. [[Cassandra Kiaf]]"'] },
        "Session 9.md": { fm: { type: "History", category: "Historical Event", start: "0676", participants: ["[[Staisy]]"], associated_locations: ["[[Chancellery Hall]]"] },
          lines: ["type: History", "category: Historical Event", "start: 0676", "participants:", '  - "[[Staisy]]"', "associated_locations:", '  - "[[Chancellery Hall]]"'] },
        "Session 12.md": null, "The Midnight Walk.md": null });
      const got = codes(find(w));
      assert.ok(!got.includes("age") && !got.includes("two-places") && !got.includes("misspelled-name"), got.join());
      // a hidden entry is never offered as the right spelling: it is simply not in the list the desk is given
      const hidden = world();
      hidden.entries = hidden.entries.filter((e) => e.path !== "Cassandra Kiaf.md");
      assert.ok(!codes(find(hidden)).includes("misspelled-name"));
      // acknowledged issues stay away
      const first = find(world()).find((i) => i.code === "one-sided-tie");
      assert.ok(!find(world(), { acked: new Set([first.id]) }).some((i) => i.id === first.id));
    });
    check("continuity desk: places inside each other, and the secret and generated lines, are not flagged or shown", () => {
      const w = world();
      w.entries.find((e) => e.path === "Glasshouse.md").fm.part_of = ["[[Chancellery Hall]]"];
      assert.ok(!codes(find(w)).includes("two-places"));
      const names = find(world()).find((i) => i.code === "misspelled-name");
      assert.ok(names.evidence.every((e) => !/hides|```/.test(e.raw)), "a secret callout line is never listed");
      assert.equal(names.fixes[0].edits.length, 2, "only the two plain lines are rewritten, not the code block or the secret");
    });
    await acheck("continuity desk: a fix rewrites only its line, and refuses when the note has changed since the scan", async () => {
      const w = world();
      const issue = find(w).find((i) => i.code === "tie-dates");
      const fix = issue.fixes.find((f) => f.label === "Use 0680 in both");
      const files = { ...w.files };
      const receipts = await C.applyFix(io(files), fix.edits);
      assert.equal(files["Cassandra Kiaf.md"], w.files["Cassandra Kiaf.md"].replace("parents 0679..", "parents 0680.."));
      assert.equal(files["Shah.md"], w.files["Shah.md"]);
      assert.equal(receipts.length, 1);
      // an edit above the line elsewhere in the note shifts nothing we trust: refuse rather than guess
      const edited = { ...w.files, "Cassandra Kiaf.md": w.files["Cassandra Kiaf.md"].replace("parents 0679..", "parents 0678..") };
      await assert.rejects(() => C.applyFix(io(edited), fix.edits), /changed since the check/);
      assert.equal(edited["Cassandra Kiaf.md"], w.files["Cassandra Kiaf.md"].replace("parents 0679..", "parents 0678.."), "nothing was written");
      const shifted = { ...w.files, "Cassandra Kiaf.md": "\n" + w.files["Cassandra Kiaf.md"] };
      await assert.rejects(() => C.applyFix(io(shifted), fix.edits), /changed since the check/);
      // a fix that cannot be applied to every note leaves every note alone
      const rename = find(w).find((i) => i.code === "misspelled-name").fixes[0];
      const half = { ...w.files, "The Midnight Walk.md": w.files["The Midnight Walk.md"].replace("Kiaff", "Kiaf") };
      await assert.rejects(() => C.applyFix(io(half), rename.edits), /changed since the check/);
      assert.equal(half["Session 12.md"], w.files["Session 12.md"]);
      const notAllowed = { ...io(files), mayWrite: (p) => p !== "Cassandra Kiaf.md" };
      await assert.rejects(() => C.applyFix(notAllowed, fix.edits), /may not change/);
    });
    await acheck("continuity desk: undo restores exactly the previous text, only while the note is still what the fix wrote", async () => {
      const w = world();
      const rename = find(w).find((i) => i.code === "misspelled-name").fixes[0];
      const files = { ...w.files };
      const receipts = await C.applyFix(io(files), rename.edits);
      assert.ok(files["Session 12.md"].includes("[[Cassandra Kiaf]] found the mask"));
      assert.ok(files["Session 12.md"].includes("```\n[[Cassandra Kiaff]]\n```"), "the code block is untouched");
      assert.ok(files["Session 12.md"].includes("> [[Cassandra Kiaff]] hides"), "the secret is untouched");
      await C.undoFix(io(files), receipts);
      assert.deepStrictEqual(files, w.files);
      const again = await C.applyFix(io(files), rename.edits);
      const fixedText = files["Session 12.md"];
      files["Session 12.md"] += "\nNew words.\n";
      await C.undoFix(io(files), again);
      assert.ok(files["Session 12.md"].endsWith("\nNew words.\n"), "a change elsewhere in the note is kept");
      assert.ok(files["Session 12.md"].includes("[[Cassandra Kiaff]] found the mask") && !files["Session 12.md"].includes("[[Cassandra Kiaf]] found the mask"), "only the fix is taken back");
      files["Session 12.md"] = fixedText;
      const third = await C.applyFix(io(files), rename.edits).catch(() => []);
      assert.ok(Array.isArray(third));
    });
    await acheck("continuity desk: an undo refuses when the line the fix wrote was reworded since", async () => {
      const w = world();
      const rename = find(w).find((i) => i.code === "misspelled-name").fixes[0];
      const files = { ...w.files };
      const receipts = await C.applyFix(io(files), rename.edits);
      files["Session 12.md"] = files["Session 12.md"].replace("[[Cassandra Kiaf]] found the mask", "[[Cassandra Kiaf]] found the old mask");
      await assert.rejects(() => C.undoFix(io(files), receipts), /no longer holds exactly what the fix wrote/);
      assert.ok(files["Session 12.md"].includes("found the old mask"), "nothing was undone");
    });
    check("continuity desk: changedRegion, undoneText, previewFix and editableParts", () => {
      const before = "---\nrelationship_periods:\n  - a\n---\nbody\n", after = "---\nrelationship_periods:\n  - a\n  - b\n---\nbody\n";
      assert.deepStrictEqual(C.changedRegion(before, after), { at: 3, removed: [], added: ["  - b"] });
      assert.strictEqual(C.undoneText(after + "\n<!-- record -->\n", { before, after }), before + "\n<!-- record -->\n");
      assert.strictEqual(C.undoneText(before, { before, after }), null);
      assert.strictEqual(C.undoneText(after.replace("  - b", "  - b\n  - b"), { before, after }), null);
      const crAfter = after.replace(/\n/g, "\r\n"), crBefore = before.replace(/\n/g, "\r\n");
      assert.strictEqual(C.undoneText(crAfter + "tail\r\n", { before: crBefore, after: crAfter }), crBefore + "tail\r\n");
      const edits = [{ op: "list", path: "x/N.md", key: "relationship_periods", add: "c" }];
      const [one] = C.previewFix(new Map([["x/N.md", before]]), edits);
      assert.ok(one.ok && one.changed);
      assert.deepStrictEqual(one.lines.map((l) => l.kind), ["ctx", "ctx", "ctx", "add", "ctx", "ctx"], "several lines either side of the change");
      assert.strictEqual(one.lines[3].text, '  - "c"');
      assert.ok(/properties, line 4/.test(one.where), one.where);
      // far below its property, the change still shows the property it sits under, with a gap mark
      const tall = ["---", "children:", ...Array.from({ length: 20 }, (_, i) => '  - "[[P' + i + ']]"'), "enemies:", "  - z", "---"].join("\n");
      const far = C.previewFix(new Map([["x/N.md", tall]]), [{ op: "list", path: "x/N.md", key: "children", add: "Q" }], { context: 2 })[0];
      assert.deepStrictEqual(far.lines.slice(0, 3).map((l) => l.kind + ":" + l.text), ["ctx:children:", "gap:", 'ctx:  - "[[P18]]"']);
      assert.ok(C.previewFix(new Map([["x/N.md", tall]]), [{ op: "list", path: "x/N.md", key: "children", add: "Q" }], { context: Infinity })[0].lines.every((l) => l.kind !== "gap"), "the whole note has no gaps");
      assert.deepStrictEqual(C.editableParts(edits), [{ index: 0, field: "add", label: "Added to relationship_periods in N", value: "c" }]);
      assert.ok(!C.previewFix(new Map([["x/N.md", "no properties"]]), edits)[0].ok, "a note that cannot take the change is shown as refused");
      assert.ok(!C.previewFix(new Map(), edits)[0].ok, "an unreadable note is refused");
    });
    check("continuity desk: list items are added in place; one-line lists and duplicates are refused", () => {
      const text = fmText(["type: Encyclopedia", "friends:", '  - "[[A]]"', "cover_image: x"]);
      const added = C.addListItem(text, "friends", "[[B]]");
      assert.equal(added.text, fmText(["type: Encyclopedia", "friends:", '  - "[[A]]"', '  - "[[B]]"', "cover_image: x"]));
      assert.ok(!C.addListItem(text, "friends", "[[a]]").ok);
      assert.ok(!C.addListItem(fmText(["friends: [a, b]"]), "friends", "[[B]]").ok);
      assert.equal(C.addListItem(fmText(["type: X", "cover_image: x"]), "membership_log", "left 0675 [[Shah]]").text,
        fmText(["type: X", "membership_log:", '  - "left 0675 [[Shah]]"', "cover_image: x"]));
      assert.equal(C.addListItem(fmText(["aliases: []"]), "aliases", "Kiaff").text, fmText(["aliases:", '  - "Kiaff"']));
      const crlf = C.addListItem("---\r\nfriends:\r\n  - \"[[A]]\"\r\n---\r\nBody\r\n", "friends", "[[B]]").text;
      assert.equal(crlf, "---\r\nfriends:\r\n  - \"[[A]]\"\r\n  - \"[[B]]\"\r\n---\r\nBody\r\n");
      assert.ok(!C.addListItem("No properties", "friends", "[[B]]").ok);
    });
    await acheck("continuity desk: the other fixes write what the board promises", async () => {
      const w = world();
      const issues = find(w);
      const run = async (code, label) => {
        const files = { ...w.files };
        await C.applyFix(io(files), issues.find((i) => i.code === code).fixes.find((f) => f.label.startsWith(label)).edits);
        return files;
      };
      assert.ok((await run("tie-before-birth", "Start the tie at 0660"))["Feonor Elro.md"].includes('"siblings 0660.. [[Frea Elro]]"'));
      assert.ok((await run("one-sided-tie", "Add the tie"))["Staisy.md"].includes('friends:\n  - "[[Nissa]]"'));
      assert.ok((await run("stale-membership", "End Shah"))["The Chancellery.md"].endsWith("membership_log:\n  - \"left 0675 [[Shah]]\"\n---\n# Note\n"));
    });
  }

  // Shared focus: choosing a character in one view brings the other open views to them.
  {
    const { createSharedFocus, isCharacterCategory, panToPoint } = require("../src/shared-focus");
    const { azurSharedFocus, azurBroadcastFocus, azurLinkedFocus, azurFocusLink } = require("../src/focus-link");
    check("shared focus: set tells every subscriber the path and the source, and an unsubscribed view hears nothing", () => {
      const bus = createSharedFocus();
      const a = [], b = [];
      const offA = bus.subscribe((f) => a.push(f)), offB = bus.subscribe((f) => b.push(f));
      assert.strictEqual(bus.linked, true);
      assert.deepStrictEqual(bus.get(), { path: "", source: "" });
      assert.strictEqual(bus.set("Astra.md", "local"), true);
      assert.deepStrictEqual(bus.get(), { path: "Astra.md", source: "local" });
      offB();
      bus.set("Feonor.md", "family");
      assert.deepStrictEqual(a, [{ path: "Astra.md", source: "local" }, { path: "Feonor.md", source: "family" }]);
      assert.strictEqual(b.length, 1);
      offA(); offA();
      bus.set("Shah.md", "world");
      assert.strictEqual(a.length, 2);
      assert.strictEqual(bus.set("", "world"), false, "an empty path is not a focus");
      assert.strictEqual(bus.get().path, "Shah.md");
    });
    check("shared focus: while unlinked nobody is told, the choice is remembered, and linking again brings the views to it", () => {
      const saved = [], heard = [];
      const bus = createSharedFocus({ linked: false, onLinkedChange: (on) => saved.push(on) });
      bus.subscribe((f) => heard.push(f));
      const links = []; bus.subscribeLinked((on) => links.push(on));
      assert.strictEqual(bus.linked, false);
      assert.strictEqual(bus.set("A.md", "timeline"), false);
      assert.deepStrictEqual(heard, []);
      bus.setLinked(true);
      assert.deepStrictEqual(saved, [true]);
      assert.deepStrictEqual(links, [true]);
      assert.deepStrictEqual(heard, [{ path: "A.md", source: "link" }]);
      bus.setLinked(true);
      assert.deepStrictEqual(saved, [true], "no change, nothing saved");
      bus.setLinked(false);
      assert.deepStrictEqual([saved, links], [[true, false], [true, false]]);
    });
    check("shared focus: a failing listener does not stop the others, and a listener that answers with a focus cannot loop", () => {
      const bus = createSharedFocus(), log = console.error; console.error = () => {};
      let ok = 0, calls = 0;
      try {
        bus.subscribe(() => { throw new Error("boom"); });
        bus.subscribe(() => { ok++; });
        bus.set("A.md", "x");
        bus.subscribe((f) => { calls++; bus.set(f.path, "echo"); });
        bus.set("B.md", "x");
      } finally { console.error = log; }
      assert.ok(ok >= 2, "the listener after the failing one still hears");
      assert.ok(calls > 0 && calls <= 4, "echo calls: " + calls);
      assert.strictEqual(bus.get().path, "B.md", "a listener's answer does not replace the choice being told");
    });
    check("shared focus: views follow characters only, and pan only when the character is off screen", () => {
      assert.ok(isCharacterCategory("Character") && isCharacterCategory(" character ") && isCharacterCategory(["Character", "Other"]));
      assert.ok(!isCharacterCategory("Faction") && !isCharacterCategory("") && !isCharacterCategory(undefined));
      const stage = { w: 800, h: 600 };
      assert.strictEqual(panToPoint({ x: 0, y: 0, k: 1 }, { x: 400, y: 300 }, stage), null, "in sight: nothing moves");
      const far = panToPoint({ x: 0, y: 0, k: 0.3 }, { x: 2000, y: -500 }, stage);
      assert.strictEqual(far.k, 0.6, "zooms in a little so the picture can be read");
      assert.deepStrictEqual([far.x + 2000 * far.k, far.y - 500 * far.k], [400, 300], "the point lands in the middle");
      assert.strictEqual(panToPoint({ x: 0, y: 0, k: 1.1 }, { x: 5000, y: 0 }, stage).k, 1.1, "the zoom never goes down");
      assert.strictEqual(panToPoint({ x: 0, y: 0, k: 1 }, { x: 1, y: 1 }, { w: 0, h: 0 }), null);
    });
    check("shared focus: the timeline lights the ties of an entry, in either direction", () => {
      const T = Lorebook.timelineHelpers;
      const mk = (path, links) => ({ path, links: new Set(links) });
      const items = [mk("A.md", ["B.md"]), mk("B.md", []), mk("C.md", ["A.md"]), mk("D.md", ["E.md"])];
      assert.deepStrictEqual([...T.focusTies(items, "A.md")].sort(), ["B.md", "C.md"]);
      assert.deepStrictEqual([...T.focusTies(items, "D.md")], []);
      assert.deepStrictEqual([...T.focusTies(items, "Z.md")], ["...none"].slice(1));
    });
    const fakePlugin = (settings) => {
      const handlers = {}, files = { "Astra.md": { type: "Encyclopedia", category: "Character" }, "Note.md": { type: "Other" } };
      const plugin = { settings, saved: 0, saveSettings: async () => { plugin.saved++; }, registerEvent() {},
        app: { workspace: { on: (name, fn) => { handlers[name] = fn; return {}; } }, metadataCache: { getFileCache: (f) => ({ frontmatter: files[f.path] }) } } };
      return { plugin, handlers };
    };
    check("shared focus: the plugin owns the bus, linked by default, saved in the settings, and an opened entry note puts that entry in focus", () => {
      const { plugin, handlers } = fakePlugin({ linkViews: true });
      azurSharedFocus(plugin);
      assert.strictEqual(plugin.sharedFocus.linked, true);
      assert.strictEqual(azurLinkedFocus(plugin), "");
      const heard = []; plugin.sharedFocus.subscribe((f) => heard.push(f));
      handlers["file-open"](new TFile("Note.md"));
      handlers["file-open"](null);
      assert.deepStrictEqual(heard, [], "not an entry, not a focus");
      handlers["file-open"](new TFile("Astra.md"));
      assert.deepStrictEqual(heard, [{ path: "Astra.md", source: "note" }]);
      assert.strictEqual(azurLinkedFocus(plugin), "Astra.md");
      assert.strictEqual(azurBroadcastFocus(plugin, "Shah.md", "world"), true);
      plugin.sharedFocus.setLinked(false);
      assert.strictEqual(plugin.settings.linkViews, false);
      assert.strictEqual(azurLinkedFocus(plugin), "", "unlinked: no shared focus to follow");
      assert.strictEqual(azurBroadcastFocus(plugin, "Shah.md", "world"), false);
      assert.strictEqual(azurSharedFocus(fakePlugin({ linkViews: false }).plugin).linked, false);
      assert.strictEqual(azurSharedFocus(fakePlugin({}).plugin).linked, true, "linked is the default");
      assert.strictEqual(azurBroadcastFocus({}, "A.md", "x"), false, "no bus yet: nothing happens");
    });
    check("shared focus: the setting is on by default and the settings tab offers it", () => {
      assert.strictEqual(require("../src/config").LOREBOOK_DEFAULT_SETTINGS.linkViews, true);
      assert.ok(fs.readFileSync(path.join(__dirname, "..", "src", "settings.js"), "utf8").includes("Link selection across views"));
    });
    check("shared focus: each view has a Linked toggle with a state, ignores its own choices and stops listening when closed", () => {
      const { plugin } = fakePlugin({});
      azurSharedFocus(plugin);
      const mkEl = () => { const el = { attrs: {}, on: {}, cls: new Set(), kids: [], setAttribute(k, v) { el.attrs[k] = v; }, addEventListener(t, fn) { el.on[t] = fn; },
        classList: { toggle: (c, on) => { on ? el.cls.add(c) : el.cls.delete(c); }, contains: (c) => el.cls.has(c) }, createSpan(o) { const s = mkEl(); s.opts = o; el.kids.push(s); return s; }, createEl(tag, o) { el.opts = o; return el; } }; return el; };
      const bar = mkEl(), seen = [], registered = [];
      const view = { register: (fn) => registered.push(fn) };
      const stop = azurFocusLink(view, plugin, { id: "family", toolbar: bar, cls: "azur-family-btn", onFocus: (f) => seen.push(f.path) });
      assert.ok(bar.opts.cls.includes("azur-linkbtn") && bar.opts.cls.includes("azur-family-btn"));
      assert.strictEqual(bar.attrs["aria-pressed"], "true");
      assert.ok(bar.kids.some((k) => k.opts.cls === "azur-linkbtn-mark") && bar.kids.some((k) => k.opts.text === "Linked"));
      plugin.sharedFocus.set("A.md", "local");
      plugin.sharedFocus.set("B.md", "family");
      assert.deepStrictEqual(seen, ["A.md"], "a view does not answer its own choice");
      bar.on.click();
      assert.strictEqual(bar.attrs["aria-pressed"], "false");
      assert.strictEqual(plugin.settings.linkViews, false);
      plugin.sharedFocus.setLinked(true);
      assert.strictEqual(bar.attrs["aria-pressed"], "true");
      assert.deepStrictEqual(seen, ["A.md", "B.md"], "linking again brings the view to the last choice");
      assert.strictEqual(registered.length, 1);
      stop(); stop();
      plugin.sharedFocus.set("C.md", "local");
      plugin.sharedFocus.setLinked(false);
      assert.deepStrictEqual(seen, ["A.md", "B.md"], "closed: nothing is heard");
      assert.strictEqual(bar.attrs["aria-pressed"], "true", "closed: the button is no longer updated");
    });
    check("shared focus: every view subscribes, broadcasts, follows, stops listening on close, and the views' styles name the states", () => {
      const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
      for (const [file, source] of [["local-graph", "local"], ["world-graph", "world"], ["family-tree", "family"], ["timeline", "timeline"]]) {
        const text = read("src/" + file + ".js");
        assert.ok(new RegExp("azurFocusLink\\(this, plugin, \\{\\s*id: \"" + source + "\"").test(text), file + " does not join the shared focus");
        assert.ok(text.includes("azurBroadcastFocus(plugin") && /onSharedFocus|followCharacter/.test(text), file + " does not broadcast or follow");
        assert.ok(/stopLink\??\.?\(\)/.test(text), file + " does not stop listening on close");
      }
      const css = read("styles.css");
      for (const sel of [".azur-linkbtn-mark", ".azur-wg-svg.has-linked-focus", ".azur-wg-node.is-linked-focus", ".azur-wg-node.is-linked-near", ".azur-family-card.is-focus", ".azur-timeline-body.has-linked-focus", ".azur-timeline-item.is-linked-tie"]) assert.ok(css.includes(sel), "styles lack " + sel);
    });
  }

  check("session recordings: kept out of the world, the export and Hindsight by default, and a later choice is respected", async () => {
    const S = Lorebook.sessionPrivacyHelpers, FOLDER = "01 - Campaigns/Session recordings";
    assert.deepStrictEqual(S.withFolder(["A"], FOLDER + "/"), ["A", FOLDER]);
    assert.deepStrictEqual(S.withFolder([FOLDER], FOLDER), [FOLDER]);
    assert.ok(S.inFolder(FOLDER + "/2026 transcript.md", FOLDER) && !S.inFolder(FOLDER + " notes/x.md", FOLDER));
    const old = { excludedFolders: ["00 - Theme demo"] };
    assert.ok(S.seedSessionsFolder(old) && S.sessionsStayLocal(old) && old.sessionsFolderSeeded === true);
    old.excludedFolders = ["00 - Theme demo"];
    assert.ok(!S.seedSessionsFolder(old) && !S.sessionsStayLocal(old), "a folder the user removed stays removed");
    const make = (hind, flag) => ({ settings: { keepSessionsOutOfHindsight: flag }, app: { plugins: { plugins: hind ? { hindsight: hind } : {} } } });
    let saved = 0;
    const hind = { settings: { excludeFolders: ["00 - Theme demo"] }, saveSettings: async () => { saved++; } };
    assert.strictEqual(await S.keepOutOfHindsight(make(null)), "absent");
    assert.strictEqual(await S.keepOutOfHindsight(make(hind, false)), "off");
    assert.deepStrictEqual(hind.settings.excludeFolders, ["00 - Theme demo"]);
    assert.strictEqual(await S.keepOutOfHindsight(make(hind)), "added");
    assert.deepStrictEqual(hind.settings.excludeFolders, ["00 - Theme demo", FOLDER]);
    assert.strictEqual(saved, 1);
    assert.strictEqual(await S.keepOutOfHindsight(make(hind)), "already");
    assert.strictEqual(saved, 1, "nothing is saved when the folder is already excluded");
  });

  // ---------- Session review ----------
  {
    const S = Lorebook.sessionHelpers;
    const fixture = fs.readFileSync(path.join(__dirname, "fixtures", "session-2026-12-05-proposals.json"), "utf8");
    const FOLDER = "01 - Campaigns/Session recordings";
    const checkAsync = async (name, fn) => {
      try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join("\n     ") : e)); process.exitCode = 1; }
    };
    const real = () => S.parseProposals(fixture).file;

    check("session review: the real proposals file parses, with scenes, queues and every proposal type", () => {
      const r = S.parseProposals(fixture);
      assert.ok(r.ok, r.error);
      assert.deepStrictEqual(r.warnings, []);
      const f = r.file;
      assert.strictEqual(f.sessionDate, "2026-12-05");
      assert.strictEqual(f.transcript, "2026-12-05 session transcript.md");
      assert.strictEqual(S.transcriptName(f), "2026-12-05 session transcript");
      assert.deepStrictEqual(f.coversSeconds, [0, 1800]);
      assert.strictEqual(f.scenes.length, 13);
      assert.strictEqual(f.proposals.length, 25);
      assert.ok(f.scenes.find((s) => s.scene === 3).skipped);
      const types = new Set(f.proposals.map((p) => p.type));
      for (const t of ["new_entry", "fact", "field", "tie", "event", "place_in_place", "knowledge", "quote", "open_thread"]) assert.ok(types.has(t), "missing " + t);
      const p1 = f.proposals.find((p) => p.id === "p001");
      assert.strictEqual(p1.audience, "gm_only");
      assert.strictEqual(p1.target.uncertain, true);
      assert.strictEqual(p1.evidence.length, 4);
      assert.strictEqual(f.proposals.find((p) => p.id === "p012").queue, "quick");
      assert.strictEqual(f.proposals.find((p) => p.id === "p006").decidedAtTable, true);
      const byScene = S.proposalsByScene(f);
      assert.strictEqual([...byScene.values()].reduce((n, l) => n + l.length, 0), 25);
    });

    check("session review: a bad file is refused with a readable message, unknown fields and types are tolerated", () => {
      const bad = S.parseProposals(JSON.stringify({ version: 2, proposals: [] }));
      assert.ok(!bad.ok && /version 2/.test(bad.error) && /reads version 1/.test(bad.error), bad.error);
      assert.ok(/not valid JSON/.test(S.parseProposals("{oops").error));
      assert.ok(/no list of proposals/.test(S.parseProposals(JSON.stringify({ version: 1 })).error));
      const odd = S.parseProposals(JSON.stringify({ version: 1, extra: { anything: true }, proposals: [
        { id: "a", type: "fact", proposed: { text: "x" }, evidence: [{ start: 5, end: 6, quote: "q" }], future_field: 1 },
        { id: "b", type: "telepathy" },
        { id: "a", type: "fact" },
      ] }));
      assert.ok(odd.ok);
      assert.deepStrictEqual(odd.file.proposals.map((p) => p.id), ["a"]);
      assert.strictEqual(odd.warnings.length, 2);
      assert.strictEqual(odd.file.scenes.length, 1, "a file without scenes gets one scene");
      assert.strictEqual(odd.file.proposals[0].scene, 1);
      assert.strictEqual(odd.file.proposals[0].queue, "needs_call");
    });

    check("session review: evidence is found in the transcript paragraphs, and a quote across two paragraphs falls back to a timestamp", () => {
      const text = [
        "---", "tags: [session-transcript]", "---", "", "# Session", "",
        "**[00:18:57]** Типа летательного аппарата, Который поднимал   воздух. Сколько времени? Месяц.", "",
        "**[00:20:13]** На разработку. Детали исчезнут. Я люблю сначала рассмотреть все в теории, потом приходит практики.", "",
        "**[00:21:30]** ЭЛИС пошла вниз.", "",
      ].join("\n");
      const paras = S.parseTranscript(text, 1800);
      assert.strictEqual(paras.length, 3);
      assert.deepStrictEqual(paras.map((p) => p.start), [1137, 1213, 1290]);
      assert.strictEqual(paras[0].end, 1213);
      assert.strictEqual(paras[2].end, 1800);
      const exact = S.locateEvidence(paras, { start: 1137.3, quote: "Типа летательного аппарата, Который поднимал воздух" });
      assert.deepStrictEqual([exact.para, exact.from, exact.fallback], [0, 0, false], "whitespace is normalised");
      const later = S.locateEvidence(paras, { start: 1107.1, quote: "Я люблю сначала рассмотреть все в теории, потом приходит практики." });
      assert.strictEqual(later.para, 1);
      assert.strictEqual(paras[1].text.slice(later.from, later.to), "Я люблю сначала рассмотреть все в теории, потом приходит практики.");
      const cased = S.locateEvidence(paras, { start: 1290, quote: "элис пошла вниз" });
      assert.ok(!cased.fallback && cased.para === 2 && cased.from === 0);
      // the real p014 quote: "Месяц." ends one paragraph and "На разработку." starts the next
      const p14 = real().proposals.find((p) => p.id === "p014").evidence.find((e) => /Месяц/.test(e.quote));
      const across = S.locateEvidence(paras, p14);
      assert.ok(across.fallback, "a cross-paragraph quote falls back");
      assert.strictEqual(across.para, 0, "to the paragraph its time falls in");
      assert.deepStrictEqual(S.sceneParagraphs(paras, { start: 1200, end: 1250 }), [0, 1]);
      const pieces = S.paragraphPieces("abcdefgh", [{ id: "x", from: 1, to: 4 }, { id: "y", from: 3, to: 6 }, { id: "z", from: -1, to: -1 }]);
      assert.deepStrictEqual(pieces, [{ text: "a", ids: [] }, { text: "bcdef", ids: ["x", "y"] }, { text: "gh", ids: [] }]);
      assert.strictEqual(S.hms(1209.5), "00:20:09");
    });

    check("session review: the review reducer accepts, edits, rejects with a reason, parks, marks table talk, retargets and undoes", () => {
      const f = real();
      let s = S.emptyReview();
      const same = s;
      s = S.reviewReduce(s, { type: "accept", id: "p012" });
      assert.notStrictEqual(s, same);
      assert.deepStrictEqual(same.staged, [], "the old state is not changed");
      assert.deepStrictEqual(s.staged, ["p012"]);
      assert.strictEqual(S.reviewReduce(s, { type: "reject", id: "p004" }), s, "a reject needs a reason");
      s = S.reviewReduce(s, { type: "reject", id: "p004", reason: "Misheard" });
      assert.deepStrictEqual(s.decisions.p004, { status: "rejected", reason: "Misheard" });
      s = S.reviewReduce(s, { type: "park", id: "p005" });
      s = S.reviewReduce(s, { type: "notCanon", id: "p008" });
      assert.strictEqual(s.decisions.p008.status, "not_canon");
      s = S.reviewReduce(s, { type: "edit", id: "p012", text: "Edited text." });
      assert.strictEqual(S.effectiveProposed(f.proposals.find((p) => p.id === "p012"), s).text, "Edited text.");
      s = S.reviewReduce(s, { type: "edit", id: "p012", text: S.originalText(f.proposals.find((p) => p.id === "p012")), original: S.originalText(f.proposals.find((p) => p.id === "p012")) });
      assert.ok(!("p012" in s.edits), "editing back to the original drops the edit");
      const p2 = f.proposals.find((p) => p.id === "p002");
      assert.ok(S.needsChoice(p2, s) && S.queueOf(p2, s) === "needs_call");
      s = S.reviewReduce(s, { type: "retarget", id: "p002", path: "W/Ponti.md" });
      assert.ok(!S.needsChoice(p2, s));
      assert.strictEqual(S.queueOf(f.proposals.find((p) => p.id === "p005"), s), "parked");
      s = S.reviewReduce(s, { type: "undo", id: "p005" });
      assert.ok(!s.decisions.p005);
      s = S.reviewReduce(s, { type: "acceptMany", ids: ["p012", "p007", "p009"] });
      assert.deepStrictEqual(s.staged, ["p012", "p007", "p009"], "an already staged one is left in place");
      const counts = S.stagedCounts(f, s, (p) => (p.id === "p012" ? "W/Alice.md" : "W/Inquisitors.md"));
      assert.deepStrictEqual([counts.staged, counts.notes], [3, 2]);
      assert.deepStrictEqual(counts.perNote.map((n) => n.name + " " + n.n), ["Alice 1", "Inquisitors 2"]);
      const qc = S.queueCounts(f.proposals.filter((p) => p.scene === 9), s);
      assert.ok(qc.needs_call >= 1);
      s = S.reviewReduce(s, { type: "applied", receipt: { at: "t", proposals: ["p012"], notes: [{ path: "W/Alice.md", created: false, before: "a", after: "b" }] } });
      assert.strictEqual(s.decisions.p012.status, "applied");
      assert.strictEqual(S.reviewReduce(s, { type: "undo", id: "p012" }), s, "an applied proposal is undone only by revert");
      s = S.reviewReduce(s, { type: "reverted" });
      assert.strictEqual(s.decisions.p012.status, "staged");
      assert.deepStrictEqual(s.applied, []);
      const back = S.loadReview(JSON.stringify(s), f);
      assert.deepStrictEqual(back, s, "the sidecar round-trips");
      assert.deepStrictEqual(S.loadReview("{not json", f), S.emptyReview(), "an unreadable sidecar loses only decisions");
    });

    // ----- planning and writing, on fixture notes -----
    const ALICE = ["---", "type: Encyclopedia", "category: Character", "status: Alive", "eyes:", "relationship_periods:", "  - \"spouses 0680.. [[Shah]]\"", "cover_image: Alice.png", "complete: false", "---", "", "# Alice", "", "## History", "* 03 May 680", ""].join("\n");
    const SHAH = ["---", "type: Encyclopedia", "category: Character", "eyes: green", "---", "", "# Shah", "", "## From session 2026-12-05", "", "- Earlier line. ([[2026-12-05 session transcript]] 00:00:10)", "", "## Theme song", "", "x", ""].join("\n");
    const NIS = ["---", "type: Location", "category: Kingdom", "---", "", "# NIS", ""].join("\n");
    const fixtureNotes = () => ({
      "04 - Encyclopedia/Characters/Alice.md": ALICE,
      "04 - Encyclopedia/Characters/Shah.md": SHAH,
      "03 - Atlas/NIS.md": NIS,
      "Hidden/Secret.md": "---\ntype: Encyclopedia\ncategory: Character\n---\n",
    });
    const makeEnv = (notes, trashed = []) => {
      const resolve = (t, s) => {
        const name = String(t).replace(/\.md$/i, "");
        return Object.keys(notes).find((p) => notes[p] !== undefined && (p === name + ".md" || p.replace(/\.md$/, "").split("/").pop() === name)) || null;
      };
      const mayWrite = (p) => !p.startsWith("Hidden/");
      const env = {
        read: async (p) => (notes[p] === undefined ? null : notes[p]),
        resolve, mayWrite, sessionsFolder: FOLDER,
        categoryFor: (c) => ({ type: "Encyclopedia", category: c === "Creature" ? "Character" : c }),
        stubPlan: (seed) => {
          const path = "04 - Encyclopedia/" + seed.category + "s/" + seed.name + ".md";
          if (notes[path] !== undefined || resolve(seed.name)) return { existing: notes[path] !== undefined ? path : resolve(seed.name), path };
          return { path, type: seed.type, category: seed.category, author: "" };
        },
      };
      const io = {
        read: env.read, mayWrite,
        process: async (p, fn) => { notes[p] = fn(notes[p]); },
        create: async (p, t) => { if (notes[p] !== undefined) throw new Error("exists"); notes[p] = t; },
        trash: async (p) => { delete notes[p]; trashed.push(p); },
      };
      return { env, io };
    };
    const plan1 = async (state, notes) => S.planSession(real(), state, makeEnv(notes).env);
    const stage = (...ids) => ids.reduce((s, id) => S.reviewReduce(s, { type: "accept", id }), S.emptyReview());
    const src = (p) => "([[2026-12-05 session transcript]] " + S.hms(p.evidence[0].start) + ")";

    await checkAsync("session review: a fact goes under a new From session heading at the end, a second one right after it, in character as 'says'", async () => {
      const notes = fixtureNotes();
      const f = real();
      const p4 = f.proposals.find((p) => p.id === "p004"), p12 = f.proposals.find((p) => p.id === "p012");
      const plan = await plan1(stage("p012", "p004"), notes);
      assert.ok(plan.items.p004.ok && plan.items.p012.ok);
      assert.strictEqual(plan.notes.length, 1);
      const n = plan.notes[0];
      assert.strictEqual(n.before, ALICE);
      assert.ok(/ says /.test(p4.proposed.text), "the proposal's own wording already says who says it");
      assert.strictEqual(n.after, ALICE + "\n## From session 2026-12-05\n\n- " + p4.proposed.text + " " + src(p4) + "\n- " + p12.proposed.text + " " + src(p12) + "\n");
      assert.strictEqual(notes["04 - Encyclopedia/Characters/Alice.md"], ALICE, "planning writes nothing");
      const rows = S.diffHunks(S.lineDiff(n.before, n.after));
      assert.ok(rows.some((r) => r.op === "+" && r.t === "## From session 2026-12-05"));
      assert.ok(!rows.some((r) => r.op === "-"), "nothing existing is removed");
    });

    const synthetic = (proposals) => S.parseProposals(JSON.stringify({ version: 1, transcript: "2026-12-05 session transcript.md", sessionDate: "2026-12-05", proposals })).file;
    const fact = (id, extra) => Object.assign({ id, type: "fact", authority: "gm_narrated", queue: "quick", audience: "public", scene: 1,
      target: { path: "04 - Encyclopedia/Characters/Shah.md", name: "Shah", uncertain: false }, proposed: { text: "Shah fact " + id + "." }, evidence: [{ start: 754, end: 760, quote: "q" }] }, extra);

    await checkAsync("session review: under an existing heading, player guesses go to Ideas, GM-only lines go in a secret callout, in-character claims say who says them", async () => {
      const notes = fixtureNotes();
      const f = synthetic([fact("a"), fact("b", { authority: "player_guess", proposed: { text: "Shah was born in Mayir." } }),
        fact("c", { audience: "gm_only", proposed: { text: "Shah keeps a key." } }), fact("d", { authority: "in_character", proposed: { text: "the castle is empty.", speaker_guess: "Astra" } })]);
      const plan = await S.planSession(f, stage("a", "b", "c", "d"), makeEnv(notes).env);
      const after = plan.notes[0].after;
      const S0 = "([[2026-12-05 session transcript]] 00:12:34)";
      assert.strictEqual(after, ["---", "type: Encyclopedia", "category: Character", "eyes: green", "---", "", "# Shah", "", "## From session 2026-12-05", "",
        "- Earlier line. ([[2026-12-05 session transcript]] 00:00:10)", "- Shah fact a. " + S0, "", "> [!secret]", "> - Shah keeps a key. " + S0, "", "- Astra says: the castle is empty. " + S0, "",
        "## Theme song", "", "x", "", "## Ideas", "", "- Idea (a player's guess): Shah was born in Mayir. " + S0, ""].join("\n"));
    });

    await checkAsync("session review: a field is filled only when empty, keeping the other properties and their order; a filled one is a conflict", async () => {
      const notes = fixtureNotes();
      const f = synthetic([
        { id: "e", type: "field", target: { path: "04 - Encyclopedia/Characters/Alice.md", name: "Alice" }, proposed: { property: "eyes", value: "grey", only_if_empty: true }, evidence: [{ start: 1, quote: "" }] },
        { id: "g", type: "field", target: { path: "04 - Encyclopedia/Characters/Shah.md", name: "Shah" }, proposed: { property: "eyes", value: "blue", only_if_empty: true }, evidence: [{ start: 1, quote: "" }] },
        { id: "h", type: "field", target: { path: "04 - Encyclopedia/Characters/Alice.md", name: "Alice" }, proposed: { property: "associated_locations", value: "[[NIS]]" }, evidence: [{ start: 1, quote: "" }] },
      ]);
      const plan = await S.planSession(f, stage("e", "g", "h"), makeEnv(notes).env);
      assert.ok(plan.items.e.ok && plan.items.h.ok);
      assert.ok(!plan.items.g.ok && plan.items.g.kind === "conflict" && /already holds/.test(plan.items.g.message));
      assert.strictEqual(plan.notes.length, 1);
      assert.strictEqual(plan.notes[0].after, ALICE.replace("eyes:\n", "eyes: grey\n").replace("cover_image:", "associated_locations:\n  - \"[[NIS]]\"\ncover_image:"));
    });

    await checkAsync("session review: a new entry is a stub that is never overwritten; facts and fields for it land in the new note", async () => {
      const notes = fixtureNotes();
      const f = real();
      const p6 = f.proposals.find((p) => p.id === "p006"), p7 = f.proposals.find((p) => p.id === "p007");
      const plan = await plan1(stage("p007", "p009", "p006"), notes);
      assert.ok(plan.items.p006.ok && plan.items.p007.ok && plan.items.p009.ok, JSON.stringify(plan.items));
      const made = plan.notes.find((n) => n.created);
      assert.strictEqual(made.path, "04 - Encyclopedia/Factions/Inquisitors.md");
      assert.strictEqual(made.before, null);
      assert.strictEqual(made.after, "---\ntype: Encyclopedia\ncategory: Faction\nassociated_locations:\n  - \"[[NIS]]\"\n---\n\n# Inquisitors\n\n> [!summary]\n> " +
        p6.proposed.description + " " + src(p6) + "\n\n## From session 2026-12-05\n\n- " + p7.proposed.text + " " + src(p7) + "\n");
      assert.deepStrictEqual(made.ids.sort(), ["p006", "p007", "p009"]);
      notes["04 - Encyclopedia/Factions/Inquisitors.md"] = "---\ntype: Encyclopedia\n---\nmine";
      const again = await plan1(stage("p006"), notes);
      assert.ok(!again.items.p006.ok && /never overwritten/.test(again.items.p006.message));
      assert.strictEqual(again.notes.length, 0);
      // a GM-only new entry keeps its description in a secret callout
      const p1 = await plan1(S.reviewReduce(stage("p001"), { type: "noop" }), fixtureNotes());
      assert.ok(p1.notes[0].after.includes("> [!secret]\n> - A male mechanic"));
    });

    await checkAsync("session review: an uncertain target cannot be planned until Change note picks a note; a tie is written on both notes with its period", async () => {
      const notes = fixtureNotes();
      let s = stage("p011");
      let plan = await plan1(s, notes);
      assert.ok(!plan.items.p011.ok && /Change note/.test(plan.items.p011.message));
      s = S.reviewReduce(s, { type: "retarget", id: "p011", path: "04 - Encyclopedia/Characters/Shah.md" });
      plan = await plan1(s, notes);
      assert.ok(plan.items.p011.ok, plan.items.p011.message);
      const by = Object.fromEntries(plan.notes.map((n) => [n.path, n.after]));
      assert.ok(by["04 - Encyclopedia/Characters/Shah.md"].includes("relationship_periods:\n  - \"complicated 0680.. [[Alice]]\""));
      assert.ok(by["04 - Encyclopedia/Characters/Alice.md"].includes("relationship_periods:\n  - \"spouses 0680.. [[Shah]]\"\n  - \"complicated 0680.. [[Shah]]\""), by["04 - Encyclopedia/Characters/Alice.md"]);
      // the same tie again is refused
      notes["04 - Encyclopedia/Characters/Shah.md"] = by["04 - Encyclopedia/Characters/Shah.md"];
      notes["04 - Encyclopedia/Characters/Alice.md"] = by["04 - Encyclopedia/Characters/Alice.md"];
      plan = await plan1(s, notes);
      assert.ok(!plan.items.p011.ok && /already has this tie/.test(plan.items.p011.message));
      // a hidden note is never a target
      plan = await plan1(S.reviewReduce(s, { type: "retarget", id: "p011", path: "Hidden/Secret.md" }), fixtureNotes());
      assert.ok(!plan.items.p011.ok && /hidden from you/.test(plan.items.p011.message));
    });

    await checkAsync("session review: knowledge, quotes and open threads go to the session notes file; a contradiction is never written", async () => {
      const notes = fixtureNotes();
      const f = synthetic([{ id: "x", type: "contradiction", target: { path: "04 - Encyclopedia/Characters/Shah.md", name: "Shah" }, proposed: { transcript_says: "a", note_says: "b", note_path: "04 - Encyclopedia/Characters/Shah.md" }, evidence: [{ start: 3, quote: "" }] }]);
      const c = await S.planSession(f, stage("x"), makeEnv(notes).env);
      assert.ok(!c.items.x.ok && c.items.x.kind === "never" && !c.notes.length);
      const plan = await plan1(stage("p003", "p016", "p005"), notes);
      assert.strictEqual(plan.notes.length, 1);
      const n = plan.notes[0];
      assert.strictEqual(n.path, FOLDER + "/2026-12-05 session notes.md");
      assert.ok(n.created && n.before === null);
      assert.ok(n.after.startsWith("---\ntags:\n  - session-notes\nsession: 2026-12-05\n"));
      assert.ok(/## Who knows what\n\n- Unnamed mechanic \(basement guest\) is unaware of: the biological side/.test(n.after));
      assert.ok(/## Quotes\n\n- Unnamed mechanic \(basement guest\): “I like to work everything out in theory first; practice comes after.” \(«Я люблю/.test(n.after));
      assert.ok(/## Open threads\n\n- \[ \] Alice says the disc .* \[\[Alice\]\] \(\[\[2026-12-05 session transcript\]\] 00:14:44\)/.test(n.after), n.after);
      const guess = await plan1(stage("p025"), fixtureNotes());
      assert.ok(guess.notes[0].after.includes("> [!secret]\n> - Idea (a player's guess): Unnamed mechanic (basement guest) is unaware of: Staisy"), "a GM-only player guess is an idea in a secret callout");
    });

    await checkAsync("session review: apply writes the plan, refuses a note that changed since the plan without touching anything, and rolls back a failure part way", async () => {
      const notes = fixtureNotes();
      const { env, io } = makeEnv(notes);
      const s = stage("p012", "p006", "p007");
      const plan = await S.planSession(real(), s, env);
      const snapshot = JSON.stringify(notes);
      assert.strictEqual(JSON.stringify(notes), snapshot, "nothing changes before Apply");
      notes["04 - Encyclopedia/Characters/Alice.md"] = ALICE + "typed meanwhile\n";
      const stale = JSON.stringify(notes);
      await assert.rejects(S.applySessionPlan(io, plan), /Alice changed since the plan was made\. Nothing was written/);
      assert.strictEqual(JSON.stringify(notes), stale, "a stale note leaves every note untouched");
      notes["04 - Encyclopedia/Characters/Alice.md"] = ALICE;
      // the second write fails: the first is put back
      const failing = Object.assign({}, io, { process: async (p, fn) => { if (p.includes("Alice")) throw new Error("disk full"); return io.process(p, fn); } });
      await assert.rejects(S.applySessionPlan(failing, plan), /disk full.*put back/);
      assert.strictEqual(JSON.stringify(notes), snapshot, "a failure part way restores the notes already written");
      const receipt = await S.applySessionPlan(io, plan, { at: "2026-12-06T10:00" });
      assert.deepStrictEqual(receipt.proposals.sort(), ["p006", "p007", "p012"]);
      assert.strictEqual(notes["04 - Encyclopedia/Characters/Alice.md"], plan.notes.find((n) => n.path.endsWith("Alice.md")).after);
      assert.ok(notes["04 - Encyclopedia/Factions/Inquisitors.md"]);
      assert.ok(receipt.notes.every((n) => typeof n.after === "string" && (n.created ? n.before === null : typeof n.before === "string")));
    });

    await checkAsync("session review: revert restores each note and trashes created ones, and refuses without touching anything when a note changed since", async () => {
      const notes = fixtureNotes();
      const trashed = [];
      const { env, io } = makeEnv(notes, trashed);
      const plan = await S.planSession(real(), stage("p012", "p006"), env);
      const before = JSON.stringify(notes);
      const receipt = await S.applySessionPlan(io, plan);
      const after = JSON.parse(JSON.stringify(notes));
      notes["04 - Encyclopedia/Factions/Inquisitors.md"] += "my own line\n";
      const changed = JSON.stringify(notes);
      await assert.rejects(S.revertSessionReceipts(io, [receipt]), /Inquisitors has changed since the apply, so nothing was reverted/);
      assert.strictEqual(JSON.stringify(notes), changed, "a refused revert changes nothing");
      assert.deepStrictEqual(trashed, []);
      notes["04 - Encyclopedia/Factions/Inquisitors.md"] = after["04 - Encyclopedia/Factions/Inquisitors.md"];
      await S.revertSessionReceipts(io, [receipt]);
      assert.strictEqual(JSON.stringify(notes), before);
      assert.deepStrictEqual(trashed, ["04 - Encyclopedia/Factions/Inquisitors.md"]);
    });

    // ----- the reviewer's overrides: the note, the title, minimal new notes -----
    const SHAH_P = "04 - Encyclopedia/Characters/Shah.md", ALICE_P = "04 - Encyclopedia/Characters/Alice.md", EDWARD_P = "04 - Encyclopedia/Characters/Edward.md";
    const EMPIRE_P = "03 - Atlas/Empire.md";
    const moreNotes = () => Object.assign(fixtureNotes(), {
      [EDWARD_P]: "---\ntype: Encyclopedia\ncategory: Character\n---\n\n# Edward\n",
      [EMPIRE_P]: "---\ntype: Location\ncategory: Kingdom\n---\n\n# Empire\n",
    });
    const act = (s, ...actions) => actions.reduce((st, a) => S.reviewReduce(st, a), s);
    const newEntry = (id, name, extra) => Object.assign({ id, type: "new_entry", authority: "gm_narrated", queue: "needs_call", audience: "public", scene: 1,
      target: { path: null, name, uncertain: false }, proposed: { name, category: "Faction", description: name + " is a faction." }, evidence: [{ start: 754, end: 760, quote: "q" }] }, extra);
    const keyLines = (text) => text.split(/\r?\n/).slice(1, text.split(/\r?\n/).indexOf("---", 1));

    check("session review: an override of the note is kept in the sidecar apart from the decision, survives undo and reload, resolves an uncertain target and migrates the old retargets", () => {
      const f = real();
      const p2 = f.proposals.find((p) => p.id === "p002");
      let s = act(S.emptyReview(), { type: "retarget", id: "p002", path: SHAH_P });
      assert.deepStrictEqual(s.overrides.p002, { targetPath: SHAH_P, targetName: "Shah" });
      assert.ok(!S.needsChoice(p2, s) && S.queueOf(p2, s) === p2.queue, "a chosen note resolves the uncertain target");
      assert.strictEqual(S.chosenTarget(s, "p002"), SHAH_P);
      s = act(s, { type: "accept", id: "p002" }, { type: "undo", id: "p002" });
      assert.strictEqual(s.overrides.p002.targetPath, SHAH_P, "undoing the decision keeps the chosen note");
      s = act(s, { type: "retargetOther", id: "p011", path: ALICE_P, name: "Alice" }, { type: "retitle", id: "p006", title: "  Order   of Inquisitors " }, { type: "retype", id: "p006", entryType: "Encyclopedia/Concept" });
      assert.deepStrictEqual(s.overrides.p011, { otherPath: ALICE_P, otherName: "Alice" });
      assert.deepStrictEqual(s.overrides.p006, { title: "Order of Inquisitors", entryType: "Encyclopedia/Concept" });
      assert.strictEqual(S.effectiveTitle(f.proposals.find((p) => p.id === "p006"), s), "Order of Inquisitors");
      const back = S.loadReview(JSON.parse(JSON.stringify(s)), f);
      assert.deepStrictEqual(back.overrides, s.overrides, "the sidecar round-trips every override");
      assert.deepStrictEqual(S.loadReview({ overrides: { nope: { title: "x" }, p006: { title: 5, junk: "x" }, p002: { targetName: "orphan" } } }, f).overrides, {}, "unknown ids, wrong types and a name without a path are dropped");
      const old = S.loadReview({ retargets: { p002: SHAH_P, p011: "new:p001", zzz: "x" } }, f);
      assert.deepStrictEqual(old.overrides, { p002: { targetPath: SHAH_P, targetName: "Shah" }, p011: { targetPath: "new:p001" } }, "an older review file's retargets become overrides");
      // reset to suggested, and an editing back to the suggestion drops the override
      s = act(s, { type: "retarget", id: "p002", path: "" }, { type: "retitle", id: "p006", title: "Inquisitors", original: "Inquisitors" }, { type: "retype", id: "p006", entryType: "" });
      assert.ok(!s.overrides.p002 && !s.overrides.p006, JSON.stringify(s.overrides));
      assert.ok(S.needsChoice(p2, s), "back to the suggestion, the uncertain target needs a choice again");
      // an applied proposal is not changed
      s = act(s, { type: "accept", id: "p012" }, { type: "applied", receipt: { at: "t", proposals: ["p012"], notes: [{ path: ALICE_P, created: false, before: "a", after: "b" }] } });
      assert.strictEqual(S.reviewReduce(s, { type: "retarget", id: "p012", path: SHAH_P }), s);
      assert.strictEqual(S.reviewReduce(s, { type: "retitle", id: "p012", title: "x" }), s);
    });

    check("session review: a typed title is checked: not empty, none of the characters a file name or link cannot hold", () => {
      assert.ok(S.validateTitle("Order of Inquisitors (north)").ok);
      assert.ok(!S.validateTitle("   ").ok && /empty/.test(S.validateTitle("").message));
      for (const bad of ["A/B", "A\\B", "Who?", "a:b", "x*", "q\"q", "a<b", "a|b", "Tag#1", "a^b", "[[x]]", ".hidden", "ends."]) assert.ok(!S.validateTitle(bad).ok, bad);
      assert.ok(/cannot contain \//.test(S.validateTitle("A/B").message));
    });

    await checkAsync("session review: Change note sends a fact, a field and an event to another note; the stale check, the dry run and revert all follow that note", async () => {
      const notes = moreNotes();
      const f = synthetic([
        fact("a", { target: { path: ALICE_P, name: "Alice", uncertain: false }, proposed: { text: "Alice is tall." } }),
        { id: "b", type: "field", scene: 1, target: { path: ALICE_P, name: "Alice" }, proposed: { property: "mood", value: "calm" }, evidence: [{ start: 1, quote: "" }] },
        { id: "c", type: "event", scene: 1, target: { path: null, name: "x", uncertain: true }, proposed: { name: "A meeting", date: "0680-05-22", participants: [] }, evidence: [{ start: 2, quote: "" }] },
      ]);
      const plain = await S.planSession(f, stage("a", "b"), makeEnv(notes).env);
      assert.deepStrictEqual(plain.notes.map((n) => n.path), [ALICE_P], "as suggested, both go to Alice");
      const s = act(stage("a", "b", "c"), { type: "retarget", id: "a", path: SHAH_P }, { type: "retarget", id: "b", path: EDWARD_P }, { type: "retarget", id: "c", path: SHAH_P });
      const { env, io } = makeEnv(notes);
      const plan = await S.planSession(f, s, env);
      assert.ok(plan.items.a.ok && plan.items.b.ok && plan.items.c.ok, JSON.stringify(plan.items));
      assert.deepStrictEqual(plan.notes.map((n) => n.path).sort(), [EDWARD_P, SHAH_P].sort(), "Alice is not touched");
      assert.ok(plan.notes.find((n) => n.path === EDWARD_P).after.includes("mood: calm"));
      const shah = plan.notes.find((n) => n.path === SHAH_P).after;
      assert.ok(shah.includes("- Alice is tall. " + src(f.proposals[0])) && shah.includes("- 0680-05-22 :: A meeting"), shah);
      const before = JSON.stringify(notes);
      assert.strictEqual(JSON.stringify(notes), before, "the dry run wrote nothing");
      // the suggested note changing does not matter: its text is not in the plan
      notes[ALICE_P] += "typed in Alice\n";
      const receipt = await S.applySessionPlan(io, plan);
      assert.ok(notes[ALICE_P].endsWith("typed in Alice\n") && !notes[ALICE_P].includes("Alice is tall"), "Alice was never written");
      assert.deepStrictEqual(receipt.notes.map((n) => n.path).sort(), [EDWARD_P, SHAH_P].sort());
      // revert puts back exactly the notes the override wrote to
      await S.revertSessionReceipts(io, [receipt]);
      assert.strictEqual(notes[SHAH_P], SHAH);
      assert.strictEqual(notes[EDWARD_P], "---\ntype: Encyclopedia\ncategory: Character\n---\n\n# Edward\n");
      // stale: the note the change goes to changed after the plan was made
      const stale = await S.planSession(f, s, env);
      notes[SHAH_P] += "another line\n";
      const frozen = JSON.stringify(notes);
      await assert.rejects(S.applySessionPlan(io, stale), /Shah changed since the plan was made\. Nothing was written/);
      assert.strictEqual(JSON.stringify(notes), frozen, "a stale chosen note leaves every note untouched");
    });

    await checkAsync("session review: a chosen note that is hidden, gone or not staged blocks that proposal with a sentence that says what to do", async () => {
      const notes = moreNotes();
      const f = synthetic([fact("a")]);
      let plan = await S.planSession(f, act(stage("a"), { type: "retarget", id: "a", path: "Hidden/Secret.md" }), makeEnv(notes).env);
      assert.ok(!plan.items.a.ok && /hidden from you/.test(plan.items.a.message));
      plan = await S.planSession(f, act(stage("a"), { type: "retarget", id: "a", path: "04 - Encyclopedia/Characters/Gone.md", name: "Gone" }), makeEnv(notes).env);
      assert.ok(!plan.items.a.ok && /The note you chose, Gone, is not at 04 - Encyclopedia\/Characters\/Gone\.md any more\. Choose it again with Change note/.test(plan.items.a.message), plan.items.a.message);
      assert.strictEqual(plan.notes.length, 0);
      plan = await S.planSession(f, act(stage("a"), { type: "retarget", id: "a", path: "new:nope" }), makeEnv(notes).env);
      assert.ok(!plan.items.a.ok && /not staged/.test(plan.items.a.message));
    });

    await checkAsync("session review: a tie keeps its two-sided write when the other side is changed, and a place can be put inside another parent", async () => {
      const notes = moreNotes();
      const f = synthetic([
        { id: "t", type: "tie", scene: 1, target: { path: ALICE_P, name: "Alice" }, proposed: { kind: "complicated", other: "[[Shah]]", period: "0680.." }, evidence: [{ start: 1, quote: "" }] },
        { id: "u", type: "tie", scene: 1, target: { path: null, name: "?", uncertain: true }, proposed: { kind: "complicated", other: "[[Shah]]", period: "0680.." }, evidence: [{ start: 1, quote: "" }] },
        { id: "v", type: "place_in_place", scene: 1, target: { path: "03 - Atlas/NIS.md", name: "NIS" }, proposed: { inner: "NIS", outer: "[[Nowhere]]" }, evidence: [{ start: 1, quote: "" }] },
      ]);
      let plan = await S.planSession(f, act(stage("t"), { type: "retargetOther", id: "t", path: EDWARD_P, name: "Edward" }), makeEnv(notes).env);
      assert.ok(plan.items.t.ok, plan.items.t.message);
      const by = Object.fromEntries(plan.notes.map((n) => [n.path, n.after]));
      assert.deepStrictEqual(Object.keys(by).sort(), [ALICE_P, EDWARD_P].sort(), "Shah, the suggested other side, is not touched");
      assert.ok(by[ALICE_P].includes("complicated 0680.. [[Edward]]") && by[EDWARD_P].includes("complicated 0680.. [[Alice]]"), "the tie is written on both notes");
      // both ends changed: from Shah to Alice's other side Edward
      plan = await S.planSession(f, act(stage("u"), { type: "retarget", id: "u", path: SHAH_P }, { type: "retargetOther", id: "u", path: EDWARD_P }), makeEnv(notes).env);
      assert.ok(plan.items.u.ok, plan.items.u.message);
      assert.deepStrictEqual(plan.notes.map((n) => n.path).sort(), [EDWARD_P, SHAH_P].sort());
      plan = await S.planSession(f, stage("v"), makeEnv(notes).env);
      assert.ok(!plan.items.v.ok && /Change parent/.test(plan.items.v.message));
      plan = await S.planSession(f, act(stage("v"), { type: "retargetOther", id: "v", path: EMPIRE_P, name: "Empire" }), makeEnv(notes).env);
      assert.ok(plan.items.v.ok, plan.items.v.message);
      assert.strictEqual(plan.notes[0].path, "03 - Atlas/NIS.md");
      assert.ok(/part_of:\n  - "\[\[Empire\]\]"/.test(plan.notes[0].after), plan.notes[0].after);
    });

    await checkAsync("session review: a new entry takes the title and type the reviewer chose, in the plan, the receipt and the revert", async () => {
      const notes = fixtureNotes();
      const trashed = [];
      const { env, io } = makeEnv(notes, trashed);
      const f = synthetic([newEntry("n", "Inquisitors")]);
      let s = act(stage("n"), { type: "retitle", id: "n", title: "Order of Inquisitors" });
      let plan = await S.planSession(f, s, env);
      assert.ok(plan.items.n.ok, plan.items.n.message);
      assert.strictEqual(plan.notes[0].path, "04 - Encyclopedia/Factions/Order of Inquisitors.md");
      assert.ok(plan.notes[0].after.includes("\n# Order of Inquisitors\n") && !plan.notes[0].after.includes("# Inquisitors"));
      s = act(s, { type: "retype", id: "n", entryType: "Encyclopedia/Concept" });
      plan = await S.planSession(f, s, env);
      assert.strictEqual(plan.notes[0].path, "04 - Encyclopedia/Concepts/Order of Inquisitors.md");
      assert.ok(plan.notes[0].after.startsWith("---\ntype: Encyclopedia\ncategory: Concept\n---\n"));
      assert.strictEqual(Object.keys(notes).length, 4, "the dry run wrote nothing");
      const receipt = await S.applySessionPlan(io, plan);
      assert.deepStrictEqual(receipt.notes.map((n) => [n.path, n.created]), [["04 - Encyclopedia/Concepts/Order of Inquisitors.md", true]]);
      assert.ok(notes["04 - Encyclopedia/Concepts/Order of Inquisitors.md"]);
      await S.revertSessionReceipts(io, [receipt]);
      assert.deepStrictEqual(trashed, ["04 - Encyclopedia/Concepts/Order of Inquisitors.md"]);
      assert.deepStrictEqual(Object.keys(notes).sort(), Object.keys(fixtureNotes()).sort());
      // a typed title with a bad character is refused with the reason, and nothing is made
      plan = await S.planSession(f, act(stage("n"), { type: "retitle", id: "n", title: "Order/Inquisitors" }), env);
      assert.ok(!plan.items.n.ok && plan.items.n.kind === "title" && /cannot contain \//.test(plan.items.n.message) && !plan.notes.length);
    });

    await checkAsync("session review: a new entry whose title is taken says so, offers the existing note, and using it turns the proposal into a line on that note", async () => {
      const notes = moreNotes();
      const f = synthetic([newEntry("n", "Inquisitors", { proposed: { name: "Inquisitors", category: "Character", description: "A fine person." } })]);
      const taken = act(stage("n"), { type: "retitle", id: "n", title: "Alice" });
      let plan = await S.planSession(f, taken, makeEnv(notes).env);
      assert.ok(!plan.items.n.ok && plan.items.n.kind === "collision" && plan.items.n.existing === ALICE_P && /already exists/.test(plan.items.n.message) && /use the existing note instead/.test(plan.items.n.message), JSON.stringify(plan.items.n));
      assert.strictEqual(plan.notes.length, 0);
      // the same name in another folder is a clash too: a link to it would be ambiguous
      plan = await S.planSession(f, act(stage("n"), { type: "retitle", id: "n", title: "NIS" }), makeEnv(notes).env);
      assert.ok(plan.items.n.kind === "collision" && plan.items.n.existing === "03 - Atlas/NIS.md", JSON.stringify(plan.items.n));
      // use the existing note instead
      plan = await S.planSession(f, act(taken, { type: "retarget", id: "n", path: ALICE_P, name: "Alice" }), makeEnv(notes).env);
      assert.ok(plan.items.n.ok && plan.items.n.kind === "write", plan.items.n.message);
      assert.deepStrictEqual(plan.notes.map((n) => [n.path, n.created]), [[ALICE_P, false]]);
      assert.ok(plan.notes[0].after.includes("- A fine person. " + src(f.proposals[0])), "its description is written as a line, like a fact");
      // two proposals with the same chosen title do not both get made
      const two = synthetic([newEntry("n", "One"), newEntry("m", "Two")]);
      plan = await S.planSession(two, act(stage("n", "m"), { type: "retitle", id: "m", title: "One" }), makeEnv(fixtureNotes()).env);
      assert.ok(plan.items.n.ok && !plan.items.m.ok && /Two proposals would create|already exists/.test(plan.items.m.message), JSON.stringify(plan.items));
    });

    await checkAsync("session review: links to a renamed new entry are rewritten from one map when applying: a fact, a field, a tie, an event, a place, and a plain name", async () => {
      const notes = moreNotes();
      const O = "Old name", N = "New title";
      const f = synthetic([
        newEntry("n", O, { proposed: { name: O, category: "Faction", description: "About [[" + O + "|the order]] and [[" + O + "#Aims]]." } }),
        fact("a", { target: { path: null, name: O, uncertain: false }, proposed: { text: "See [[" + O + "]], also [[Shah]] and [[Other " + O + "]]." } }),
        fact("b", { proposed: { text: "Links " + O + " by plain name, and ![[" + O + "]] embedded." } }),
        { id: "f", type: "field", scene: 1, target: { path: null, name: O, uncertain: false }, proposed: { property: "associated_locations", value: "[[" + O + "]]" }, evidence: [{ start: 1, quote: "" }] },
        { id: "t", type: "tie", scene: 1, target: { path: SHAH_P, name: "Shah" }, proposed: { kind: "complicated", other: "[[" + O + "]]", period: "0680.." }, evidence: [{ start: 1, quote: "" }] },
        { id: "e", type: "event", scene: 1, target: { path: null, name: "x", uncertain: true }, proposed: { name: "Meets [[" + O + "]]", date: "0680-05-22", participants: ["[[Alice]]", "[[" + O + "]]"] }, evidence: [{ start: 1, quote: "" }] },
        { id: "q", type: "quote", scene: 1, target: { path: null, name: "x" }, proposed: { speaker_guess: O, text: "I serve [[" + O + "]]." }, evidence: [{ start: 1, quote: "" }] },
      ]);
      const NEW_P = "04 - Encyclopedia/Factions/" + N + ".md";
      const s = act(stage("n", "a", "b", "f", "t", "e", "q"), { type: "retitle", id: "n", title: N });
      const { env, io } = makeEnv(notes);
      const plan = await S.planSession(f, s, env);
      for (const id of ["n", "a", "b", "f", "t", "e", "q"]) assert.ok(plan.items[id] && plan.items[id].ok, id + ": " + (plan.items[id] && plan.items[id].message));
      const by = Object.fromEntries(plan.notes.map((n) => [n.path, n.after]));
      assert.ok(by[NEW_P], "the new note has the new title");
      assert.ok(by[NEW_P].includes("> About [[" + N + "|the order]] and [[" + N + "#Aims]]. "), "aliases and headings keep their form: " + by[NEW_P]);
      assert.ok(by[NEW_P].includes("- See [[" + N + "]], also [[Shah]] and [[Other " + O + "]]."), "a link to another note whose name only contains the old one is left alone");
      assert.ok(by[NEW_P].includes("associated_locations:\n  - \"[[" + N + "]]\""), "a field value");
      assert.ok(by[SHAH_P].includes("[[" + N + "]]") && !by[SHAH_P].includes("[[" + O), "the tie on Shah points at the new title: " + JSON.stringify(by[SHAH_P]));
      assert.ok(by[NEW_P].includes("complicated 0680.. [[Shah]]"), "and the other side of the tie, on the new note, points back");
      assert.ok(Object.values(by).every((t) => !t.includes("[[" + O)), "no link to the old name is left, except to a different note");
      assert.ok(by[FOLDER + "/2026-12-05 session notes.md"].includes("I serve [[" + N + "]]."), "a quote in the session notes too");
      assert.ok(by[ALICE_P].includes("Meets [[" + N + "]]") && by[ALICE_P].includes("(with [[" + N + "]])"), "an event's name and participants: " + by[ALICE_P]);
      assert.ok(by[SHAH_P].includes("Links Old name by plain name, and ![[" + N + "]] embedded."), "an embed is rewritten; a plain name that is not a link is left as written");
      const r = S.rewriteLinks("[[Old name]] [[old name|x]] [[Folder/Old name#h]] ![[Old name]] [[Old names]] [[Other]]", new Map([["old name", "New"]]));
      assert.strictEqual(r, "[[New]] [[New|x]] [[New#h]] ![[New]] [[Old names]] [[Other]]");
      // the map only holds entries that are renamed and staged (or applied), and only a changed name
      assert.deepStrictEqual([...S.renameMap(f, s, undefined)], [["old name", N]]);
      assert.strictEqual(S.renameMap(f, act(s, { type: "undo", id: "n" }), undefined).size, 0);
      assert.deepStrictEqual([...S.renameMap(f, act(S.emptyReview(), { type: "retitle", id: "n", title: N }), ["n"])], [["old name", N]]);
      assert.strictEqual(S.renameMap(f, act(s, { type: "retitle", id: "n", title: "old NAME" }), undefined).size, 0, "a change of case alone is not a rename");
      // apply and revert with the rename
      const receipt = await S.applySessionPlan(io, plan);
      assert.ok(notes[NEW_P].includes("[[" + N + "|the order]]"));
      await S.revertSessionReceipts(io, [receipt]);
      assert.deepStrictEqual(Object.keys(notes).sort(), Object.keys(moreNotes()).sort());
    });

    await checkAsync("session review: a new entry written from a session is minimal: only type and category, no empty key, no empty heading, and it reads back as an entry", async () => {
      const { azurIsEntryFm } = require("../src/world-scope");
      const { readFrontmatter } = require("../src/frontmatter");
      const f = real();
      const notes = fixtureNotes();
      const plan = await S.planSession(f, stage("p006", "p001", "p007", "p009"), makeEnv(notes).env);
      const made = plan.notes.filter((n) => n.created);
      assert.deepStrictEqual(made.map((n) => n.path).sort(), ["04 - Encyclopedia/Characters/Unnamed mechanic (basement guest).md", "04 - Encyclopedia/Factions/Inquisitors.md"]);
      const p6 = f.proposals.find((p) => p.id === "p006");
      const inq = made.find((n) => n.path.endsWith("Inquisitors.md")).after;
      assert.strictEqual(inq, "---\ntype: Encyclopedia\ncategory: Faction\nassociated_locations:\n  - \"[[NIS]]\"\n---\n\n# Inquisitors\n\n> [!summary]\n> " + p6.proposed.description + " " + src(p6) + "\n\n## From session 2026-12-05\n\n- " +
        f.proposals.find((p) => p.id === "p007").proposed.text + " " + src(f.proposals.find((p) => p.id === "p007")) + "\n");
      const mech = made.find((n) => n.path.includes("Unnamed mechanic")).after;
      assert.strictEqual(mech, "---\ntype: Encyclopedia\ncategory: Character\n---\n\n# Unnamed mechanic (basement guest)\n\n## From session 2026-12-05\n\n> [!secret]\n> - " + f.proposals.find((p) => p.id === "p001").proposed.description + " " + src(f.proposals.find((p) => p.id === "p001")) + "\n",
        "a GM-only description is never put in the summary callout, where players would read it");
      for (const text of made.map((n) => n.after)) {
        const fm = readFrontmatter(text);
        assert.ok(fm && azurIsEntryFm(fm) && fm.type && fm.category, "recognised as an entry");
        for (const [k, v] of Object.entries(fm)) assert.ok(v !== null && v !== "" && !(Array.isArray(v) && !v.length), "empty key " + k);
        for (const k of ["complete", "created", "updated", "cover_image", "author", "aliases", "status", "species"]) assert.ok(!(k in fm), k + " is not written");
        const lines = text.split("\n");
        lines.forEach((l, i) => {
          if (!/^#{1,6}(\s|$)/.test(l)) return;
          assert.ok(/^#{1,6}\s+\S/.test(l), "an empty heading: " + l);
          if (/^# /.test(l)) return;   // the title is the note's own name; every section under it must hold something
          const next = lines.slice(i + 1).find((x) => x.trim());
          assert.ok(next && !/^#{1,6}\s/.test(next), "a section with nothing under it: " + l);
        });
        assert.ok(!/\n\n\n/.test(text) && text.endsWith("\n") && !text.endsWith("\n\n"));
      }
      // the Record builder and the audit's own tests accept it as it is
      const { rebuildRecord } = require("../src/record");
      assert.strictEqual(rebuildRecord(inq, "Inquisitors", {}).includes("[!azur-auto]"), true, "associated_locations feeds the Record");
      const bare = made.find((n) => n.path.includes("Unnamed mechanic")).after;
      assert.ok(rebuildRecord(bare, "Unnamed mechanic (basement guest)", {}).startsWith(bare), "a later change of properties rebuilds the Record under the note without touching it");
      const inqFm = readFrontmatter(inq);
      assert.ok(!("complete" in inqFm) && String(inqFm.category).trim() && /^>\s*\[!summary\]/m.test(inq), "no Unfinished, Category-is-empty or No-summary notice for a public entry");
    });

    check("session review: the minimal stub keeps an alias only when one is known, and the author only when set", () => {
      const base = { name: "Order", type: "Encyclopedia", category: "Faction" };
      assert.strictEqual(S.minimalStubText(base), "---\ntype: Encyclopedia\ncategory: Faction\n---\n\n# Order\n");
      assert.strictEqual(S.minimalStubText(Object.assign({ summary: "A line.\nAnd another." }, base)), "---\ntype: Encyclopedia\ncategory: Faction\n---\n\n# Order\n\n> [!summary]\n> A line.\n> And another.\n");
      assert.ok(S.minimalStubText(Object.assign({ aliases: ["The Order", "", "order"] }, base)).includes("aliases:\n  - \"The Order\"\n---"), "an alias equal to the title or empty is dropped");
      assert.ok(!S.minimalStubText(Object.assign({ aliases: ["Order", " "] }, base)).includes("aliases"));
      assert.ok(S.minimalStubText(Object.assign({ aliases: "The Order, Order of the Gate" }, base)).includes("  - \"Order of the Gate\""));
      assert.ok(S.minimalStubText(Object.assign({ author: "Nikita" }, base)).includes("category: Faction\nauthor: Nikita\n---"));
      assert.ok(!S.minimalStubText(Object.assign({ author: "  " }, base)).includes("author"));
    });

    await checkAsync("session review: a field written later is the first time its key appears in a minimal note", async () => {
      const notes = fixtureNotes();
      const f = real();
      const plan = await S.planSession(f, stage("p006"), makeEnv(notes).env);
      const text = plan.notes[0].after;
      assert.ok(!/associated_locations|status|eyes/.test(text));
      notes[plan.notes[0].path] = text;
      const next = await S.planSession(f, stage("p009"), Object.assign(makeEnv(notes).env, {}));
      assert.ok(next.items.p009.ok, next.items.p009.message);
      assert.ok(next.notes[0].after.includes("associated_locations:\n  - \"[[NIS]]\"\n---"), next.notes[0].after);
    });

    await checkAsync("session review: the view renders the real session, stages, applies through the confirmation and reverts, with no audio in the vault", async () => {
      // a very small stand-in for Obsidian's DOM helpers
      class El {
        constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.classes = new Set(); this.text = ""; this.style = {}; this.dataset = {}; this.listeners = {}; this.isConnected = true; this.hidden = false; this.disabled = false; this.value = ""; this.scrollTop = 0;
          const self = this;
          this.classList = { add: (...c) => c.forEach((x) => self.classes.add(x)), contains: (c) => self.classes.has(c), toggle: (c, on) => { if (on === undefined ? !self.classes.has(c) : on) self.classes.add(c); else self.classes.delete(c); } };
        }
        createEl(tag, o = {}) {
          const e = new El(tag);
          String(o.cls || "").split(/\s+/).filter(Boolean).forEach((c) => e.classes.add(c));
          if (o.text !== undefined) e.text = String(o.text);
          for (const [k, v] of Object.entries(o.attr || {})) e.attrs[k] = String(v);
          e.parent = this; this.children.push(e); return e;
        }
        createDiv(o) { return this.createEl("div", o); }
        createSpan(o) { return this.createEl("span", o); }
        empty() { const off = (e) => { e.isConnected = false; e.children.forEach(off); }; this.children.forEach(off); this.children = []; }
        addClass(...c) { c.forEach((x) => this.classes.add(x)); }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
        click() { (this.listeners.click || []).forEach((f) => f({})); }
        appendText(t) { const e = new El("#text"); e.text = t; this.children.push(e); }
        setText(t) { this.text = t; }
        prepend(e) { this.children.unshift(e); }
        focus() {} scrollIntoView() {}
        all() { return [this].concat(...this.children.map((c) => c.all())); }
        get textContent() { return this.text + this.children.map((c) => c.textContent).join(""); }
        querySelectorAll(sel) {
          const m = /^\.([\w-]+)(?:\[([\w-]+)="(.*)"\])?$/.exec(sel);
          return this.all().slice(1).filter((e) => e.classes.has(m[1]) && (!m[2] || e.attrs[m[2]] === m[3]));
        }
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
        get ownerDocument() { return { defaultView: {}, documentElement: new El("html") }; }
      }
      global.CSS = global.CSS || { escape: (s) => String(s) };
      const T = (p) => new TFile(p);
      const RECS = FOLDER + "/";
      const files = {
        [RECS + "2026-12-05 proposals.json"]: fixture,
        [RECS + "2026-12-05 session transcript.md"]: "# Transcript\n\n**[00:18:50]** Это на самом деле достаточно большая штука. Типа на него садится?\n\n**[00:19:10]** Он чертеж типо именно идейный, то есть он качественный, красивый, но он скорее биологический\n",
        "04 - Encyclopedia/Characters/Alice.md": ALICE,
      };
      const byPath = new Map();
      const fileOf = (p) => { if (files[p] === undefined) return null; if (!byPath.has(p)) { const t = T(p); t.name = p.split("/").pop(); t.extension = p.split(".").pop(); byPath.set(p, t); } return byPath.get(p); };
      const views = {}, commands = [], modals = [];
      class FakeModal { constructor(app) { this.app = app; this.modalEl = new El("div"); this.contentEl = new El("div"); this.titleEl = new El("div"); } setTitle(t) { this.title = t; } open() { modals.push(this); this.onOpen(); } close() { if (this.onClose) this.onClose(); } }
      class FakeItemView { constructor(leaf) { this.leaf = leaf; this.contentEl = new El("div"); } registerEvent() {} }
      const saved = { Modal: stub.Modal, ItemView: stub.ItemView };
      stub.Modal = FakeModal; stub.ItemView = FakeItemView;
      const app = {
        vault: {
          getFiles: () => Object.keys(files).map(fileOf),
          getAbstractFileByPath: (p) => fileOf(p),
          read: async (f) => files[f.path],
          process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
          create: async (p, t) => { if (files[p] !== undefined) throw new Error("exists"); files[p] = t; return fileOf(p); },
          createFolder: async () => {},
          trash: async (f) => { delete files[f.path]; },
          getResourcePath: (f) => "app://" + f.path,
          on: () => ({}),
        },
        metadataCache: {
          getFileCache: (f) => { const m = /^---\n([\s\S]*?)\n---/.exec(files[f.path] || ""); return m ? { frontmatter: parseYaml(m[1]) } : null; },
          getFirstLinkpathDest: (link) => { const hit = Object.keys(files).find((p) => p.replace(/\.md$/, "").split("/").pop() === String(link).replace(/\.md$/, "") || p === link || p === link + ".md"); return hit ? fileOf(hit) : null; },
        },
        workspace: {},
      };
      const plugin = { app, settings: { excludedFolders: [FOLDER] }, registerView: (t, f) => { views[t] = f; }, addCommand: (c) => commands.push(c), registerEvent() {}, saveSettings: async () => {} };
      const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
      try {
        require("../src/session-review").azurSessionReview(plugin);
        assert.ok(views["azur-session-review"] && commands.some((c) => c.id === "open-session-review" && c.name === "Open Session review"));
        const view = views["azur-session-review"]({});
        view.path = RECS + "2026-12-05 proposals.json";
        await view.onOpen();
        const root = view.contentEl;
        assert.ok(root.textContent.includes("Session review") && root.textContent.includes("25 proposals, 25 still open"), "header");
        assert.strictEqual(root.querySelectorAll(".azur-sess-scene").length, 13);
        const players = root.querySelectorAll(".azur-sess-play");
        assert.ok(players.length && players.every((b) => b.disabled && b.attrs.title === "The recording is not in the vault"), "no audio: play is disabled with the tooltip");
        // the scene of p012, its transcript with the evidence marked, and its card in the Quick queue
        root.querySelectorAll(".azur-sess-scene")[9].click();
        assert.strictEqual(view.scene, 10);
        assert.ok(root.querySelectorAll(".azur-sess-hot").some((h) => h.text === "Это на самом деле достаточно большая штука."), "evidence is marked in the transcript");
        view.queue = "quick"; view.render();
        const card = root.querySelector(".azur-sess-card[data-id=\"p012\"]");
        assert.ok(card, "the quick card is shown");
        card.querySelectorAll(".azur-sess-small").find((b) => b.text === "Show the change").click();
        await settle();
        const diff = root.querySelector(".azur-sess-card[data-id=\"p012\"]").querySelectorAll(".azur-sess-drow").map((r) => r.textContent);
        assert.ok(diff.includes("+## From session 2026-12-05"), "the card shows the exact diff: " + diff.join(" | "));
        assert.strictEqual(files["04 - Encyclopedia/Characters/Alice.md"], ALICE, "nothing is written by looking");
        root.querySelector(".azur-sess-card[data-id=\"p012\"]").querySelectorAll(".azur-sess-small").find((b) => b.text === "Accept").click();
        await settle();
        const sidecar = JSON.parse(files[RECS + "2026-12-05 proposals review.json"]);
        assert.deepStrictEqual(sidecar.staged, ["p012"]);
        assert.ok(root.textContent.includes("1 staged in 1 note"));
        // an uncertain proposal cannot be accepted until a note is chosen
        view.act(real().proposals.find((p) => p.id === "p014"), "accept");
        assert.ok(/uncertain/.test(view.error) && !view.review.decisions.p014);
        // Apply: a confirmation with the diff, then the write and a receipt
        root.querySelector(".azur-sess-apply").click();
        await settle();
        const confirm = modals.pop();
        assert.ok(/Apply 1 change to 1 note/.test(confirm.title));
        assert.ok(confirm.contentEl.textContent.includes("## From session 2026-12-05"));
        confirm.contentEl.querySelectorAll(".azur-sess-btn").find((b) => /Write to 1 note/.test(b.text)).click();
        await settle();
        assert.notStrictEqual(files["04 - Encyclopedia/Characters/Alice.md"], ALICE);
        assert.ok(files["04 - Encyclopedia/Characters/Alice.md"].includes("([[2026-12-05 session transcript]] 00:18:50)"));
        const after = JSON.parse(files[RECS + "2026-12-05 proposals review.json"]);
        assert.strictEqual(after.applied.length, 1);
        assert.strictEqual(after.applied[0].notes[0].before, ALICE);
        assert.ok(root.textContent.includes("Revert this session"));
        root.querySelector(".azur-sess-revert").click();
        const sure = modals.pop();
        sure.contentEl.querySelectorAll(".azur-sess-btn").find((b) => b.text === "Revert").click();
        await settle();
        assert.strictEqual(files["04 - Encyclopedia/Characters/Alice.md"], ALICE, "revert restores the note");
        assert.deepStrictEqual(JSON.parse(files[RECS + "2026-12-05 proposals review.json"]).staged, ["p012"], "the change is staged again");
        // ----- the reviewer's overrides in the view: Change note, Reset to suggested, the title form -----
        const find = (card, cls, text) => card.querySelectorAll(cls).find((b) => b.text === text);
        const cardOf = (id) => root.querySelector(".azur-sess-card[data-id=\"" + id + "\"]");
        const sidecarNow = async () => { await settle(); return JSON.parse(files[RECS + "2026-12-05 proposals review.json"]); };
        const p14 = real().proposals.find((p) => p.id === "p014");
        view.scene = p14.scene; view.queue = "needs_call"; view.openId = ""; view.mode = {}; view.render();
        let c14 = cardOf("p014");
        assert.ok(c14.textContent.includes("Uncertain who this is: choose with Change note."), c14.textContent);
        assert.ok(!root.textContent.includes("Wrong person"), "one control, not two");
        assert.ok(find(c14, ".azur-sess-link", "Change note") && !find(c14, ".azur-sess-link", "Reset to suggested"));
        view.act(p14, "retarget", { path: "04 - Encyclopedia/Characters/Alice.md" });
        c14 = cardOf("p014");
        assert.ok(c14.textContent.includes("Adding to") && c14.textContent.includes("Alice") && c14.textContent.includes("(changed from Unnamed mechanic (basement guest))"), c14.textContent);
        assert.ok(!c14.textContent.includes("Uncertain who this is"), "choosing resolves the uncertainty");
        assert.deepStrictEqual((await sidecarNow()).overrides.p014, { targetPath: "04 - Encyclopedia/Characters/Alice.md", targetName: "Alice" });
        await view.loadSession();
        assert.ok(cardOf("p014").textContent.includes("Adding to"), "the choice survives a reload");
        find(cardOf("p014"), ".azur-sess-link", "Reset to suggested").click();
        assert.ok(!cardOf("p014").textContent.includes("changed from") && !("p014" in (await sidecarNow()).overrides), "Reset to suggested goes back");
        // the title form of a new entry, with the type chosen from the entry form's own choices
        const p6 = real().proposals.find((p) => p.id === "p006");
        plugin.azurEntryForm = {
          choices: () => [{ type: "Encyclopedia", category: "Faction" }, { type: "Encyclopedia", category: "Character" }],
          stubPlan: (seed) => {
            const path = "04 - Encyclopedia/" + seed.category + "s/" + seed.name + ".md";
            return files[path] !== undefined ? { existing: path, path } : { path, type: seed.type, category: seed.category, author: "" };
          },
        };
        view.scene = p6.scene; view.queue = "needs_call"; view.openId = ""; view.mode = {}; view.render();
        assert.ok(cardOf("p006").textContent.includes("Will be made at 04 - Encyclopedia/Factions/Inquisitors.md"));
        find(cardOf("p006"), ".azur-sess-small", "Edit title").click();
        let input = cardOf("p006").querySelector(".azur-sess-textinput");
        const type = (v) => { input.value = v; (input.listeners.input || []).forEach((f) => f({})); };
        type("Order/Inquisitors");
        assert.ok(cardOf("p006").textContent.includes("cannot contain /") && find(cardOf("p006"), ".azur-sess-btn", "Done").disabled, "an illegal character is refused as it is typed");
        type("Order of Inquisitors");
        assert.ok(cardOf("p006").textContent.includes("Will be made at 04 - Encyclopedia/Factions/Order of Inquisitors.md") && !find(cardOf("p006"), ".azur-sess-btn", "Done").disabled);
        find(cardOf("p006"), ".azur-sess-btn", "Done").click();
        assert.strictEqual((await sidecarNow()).overrides.p006.title, "Order of Inquisitors");
        assert.ok(cardOf("p006").textContent.includes("Will be made at 04 - Encyclopedia/Factions/Order of Inquisitors.md"));
        // a title that is taken: the conflict, and "use the existing note instead"
        find(cardOf("p006"), ".azur-sess-small", "Edit title").click();
        input = cardOf("p006").querySelector(".azur-sess-textinput");
        cardOf("p006").querySelector(".azur-sess-select").value = "Encyclopedia/Character";
        type("Alice");
        const sel = cardOf("p006").querySelector(".azur-sess-select");
        (sel.listeners.change || []).forEach((f) => f({}));
        assert.ok(cardOf("p006").textContent.includes("is already there") && find(cardOf("p006"), ".azur-sess-btn", "Done").disabled);
        find(cardOf("p006"), ".azur-sess-small", "Use the existing note instead").click();
        const after2 = await sidecarNow();
        assert.strictEqual(after2.overrides.p006.targetPath, "04 - Encyclopedia/Characters/Alice.md");
        assert.ok(cardOf("p006").textContent.includes("Adding to") && cardOf("p006").textContent.includes("(changed from a new entry, Inquisitors)"), cardOf("p006").textContent);
        find(cardOf("p006"), ".azur-sess-link", "Reset to suggested").click();
        delete plugin.azurEntryForm;
        // a file with a bad version shows a readable message instead of the review
        files[RECS + "2026-12-05 proposals.json"] = JSON.stringify({ version: 9, proposals: [] });
        await view.setFile(RECS + "2026-12-05 proposals.json");
        assert.ok(root.textContent.includes("cannot be read") && root.textContent.includes("version 9"));
      } finally {
        stub.Modal = saved.Modal; stub.ItemView = saved.ItemView;
      }
    });

    check("session review: the view, command, hub item and styles are registered", () => {
      const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
      const view = read("src/session-review.js");
      assert.ok(view.includes("\"azur-session-review\"") && view.includes("id: \"open-session-review\"") && view.includes("name: \"Open Session review\""));
      assert.ok(!/requestUrl|fetch\(|XMLHttpRequest|WebSocket/.test(view + read("src/session-apply.js") + read("src/session-model.js")), "no network requests");
      assert.ok(read("src/menu.js").includes("id: \"open-session-review\""));
      assert.ok(/try \{ azurSessionReview\(this\); \} catch/.test(read("src/plugin.js")));
      const css = read("styles.css");
      for (const sel of [".azur-sess-shell", ".azur-sess-card", ".azur-sess-stage", ":root.lorebook-v2 body[class*=\"lb2-\"] .azur-sess"]) assert.ok(css.includes(sel), "styles lack " + sel);
      const v2 = read("styles/v2-session-review.css");
      for (const rule of v2.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((r) => r.trim()).filter((r) => r && !r.startsWith("@media") && !r.startsWith("@container"))) {
        const sel = rule.split("{")[0].trim();
        if (!sel || /^\s*$/.test(sel)) continue;
        const parts = [];
        let depth = 0, cur = "";
        for (const ch of sel) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && !depth) { parts.push(cur); cur = ""; } else cur += ch; }
        parts.push(cur);
        for (const part of parts) assert.ok(/^:root\.lorebook-v2/.test(part.trim()) || /^(from|to|\d+%)$/.test(part.trim()), "v2 rule not gated: " + part.trim());
      }
      for (const file of ["styles/session-review.css", "styles/v2-session-review.css"]) assert.ok(!/display:\s*grid/.test(read(file)), file + " uses grid");
    });
  }

  // ---------- Session processing endpoint ----------
  {
    const L = Lorebook.llmHelpers;
    const KEY = "sk-test-SECRET-0123456789";
    const make = (over) => Object.assign(L.defaultSettings(), { enabled: true, kind: "openai", baseUrl: "http://localhost:1234/v1", model: "qwen" }, over || {});
    const checkAsync = async (name, fn) => {
      try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join("\n     ") : e)); process.exitCode = 1; }
    };
    const fakePlugin = (llm, key) => ({ settings: { sessionLlm: llm, sessionLlmApiKey: key || "" } });
    const withRequest = async (impl, fn) => {
      const calls = [];
      const real = stub.requestUrl;
      stub.requestUrl = async (req) => { calls.push(req); return impl(req, calls.length); };
      try { await fn(calls); } finally { stub.requestUrl = real; }
    };
    const ok200 = (json) => ({ status: 200, json, text: JSON.stringify(json) });

    check("session endpoint: the defaults are off and complete", () => {
      assert.deepStrictEqual(L.defaultSettings(), { enabled: false, kind: "openai", baseUrl: "", model: "", maxContextTokens: 32000, temperature: 0.2, confirmedRemoteHost: "" });
      assert.deepStrictEqual(L.cleanSettings(undefined), L.defaultSettings());
      assert.deepStrictEqual(L.cleanSettings({ enabled: "yes", kind: "bard", maxContextTokens: "x", temperature: 9 }), Object.assign(L.defaultSettings(), { temperature: 2 }));
      assert.strictEqual(L.endpointStatus(L.defaultSettings()).ready, false);
    });

    check("session endpoint: isLocalHost separates this machine and the user's network from everything else", () => {
      for (const u of ["localhost", "http://localhost:1234/v1", "127.0.0.1", "http://127.8.9.10:80", "[::1]", "http://[::1]:11434/v1", "http://foo.localhost", "192.168.1.5", "10.0.0.2", "100.98.209.102", "172.20.0.1", "172.16.0.1", "172.31.255.255", "100.64.0.1", "100.127.255.255", "http://[fd7a:115c:a1e0::1]/v1"]) assert.strictEqual(L.isLocalHost(u), true, u + " should be local");
      for (const u of ["172.32.0.1", "172.15.0.1", "100.128.0.1", "100.63.0.1", "192.169.0.1", "api.anthropic.com", "https://api.openai.com/v1", "example.com", "8.8.8.8", "localhost.evil.com", "http://localhost@evil.com/v1", "0.0.0.0", "", "not a host", "ftp://localhost"]) assert.strictEqual(L.isLocalHost(u), false, u + " should be remote");
    });

    check("session endpoint: endpointStatus lists what is missing and needs the exact remote host confirmed", () => {
      let st = L.endpointStatus(make({ enabled: false, baseUrl: "", model: "" }));
      assert.ok(!st.ready && st.problems.length === 3, st.problems.join(" | "));
      st = L.endpointStatus(make({ baseUrl: "localhost:1234" }));
      assert.ok(!st.ready && /http:\/\/ or https:\/\//.test(st.problems.join()), "a bare host is not an address");
      assert.ok(!L.endpointStatus(make({ model: "  " })).ready);
      st = L.endpointStatus(make());
      assert.ok(st.ready && st.local && st.scope === "this-computer" && st.host === "localhost" && st.problems.length === 0);
      assert.strictEqual(L.endpointStatus(make({ baseUrl: "http://192.168.1.5:8000/v1" })).scope, "network");
      const remote = make({ kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-x" });
      st = L.endpointStatus(remote);
      assert.ok(!st.ready && !st.local && st.host === "api.anthropic.com" && /api\.anthropic\.com/.test(st.problems[0]));
      assert.ok(!L.endpointStatus(Object.assign({}, remote, { confirmedRemoteHost: "api.openai.com" })).ready, "another host's confirmation does not count");
      assert.ok(L.endpointStatus(Object.assign({}, remote, { confirmedRemoteHost: "api.anthropic.com" })).ready);
      assert.ok(!L.endpointStatus(Object.assign({}, remote, { confirmedRemoteHost: "api.anthropic.com" }), "").ready, "Anthropic needs a key when one is checked");
      assert.ok(L.endpointStatus(Object.assign({}, remote, { confirmedRemoteHost: "api.anthropic.com" }), KEY).ready);
      assert.ok(!L.endpointStatus(make({ baseUrl: "http://user:pw@localhost:1234/v1" })).ready, "credentials in the address are refused");
      assert.ok(L.endpointStatus(make({ baseUrl: "http://example.com/v1", confirmedRemoteHost: "example.com" })).warnings.length === 1, "plain http to a remote host is warned about");
      assert.ok(/stays on this computer/.test(L.statusLine(L.endpointStatus(make()))));
      assert.ok(/will be sent there/.test(L.statusLine(L.endpointStatus(remote))));
    });

    check("session endpoint: changing the host clears the confirmation, changing the path does not", () => {
      const s = make({ kind: "anthropic", baseUrl: "https://api.anthropic.com", confirmedRemoteHost: "api.anthropic.com" });
      assert.strictEqual(L.setBaseUrl(s, "https://api.anthropic.com/"), false);
      assert.strictEqual(s.confirmedRemoteHost, "api.anthropic.com");
      assert.strictEqual(L.setBaseUrl(s, "https://api.example.org"), true);
      assert.strictEqual(s.confirmedRemoteHost, "");
      s.confirmedRemoteHost = "api.example.org";
      L.applyPreset(s, "lmstudio");
      assert.deepStrictEqual([s.kind, s.baseUrl, s.confirmedRemoteHost], ["openai", "http://localhost:1234/v1", ""]);
      L.applyPreset(s, "ollama");
      assert.strictEqual(s.baseUrl, "http://localhost:11434/v1");
      L.applyPreset(s, "anthropic");
      assert.deepStrictEqual([s.kind, s.baseUrl], ["anthropic", "https://api.anthropic.com"]);
      s.baseUrl = "http://10.1.1.1:8000/v1";
      L.applyPreset(s, "openai");
      assert.deepStrictEqual([s.kind, s.baseUrl], ["openai", "http://10.1.1.1:8000/v1"], "the custom OpenAI preset keeps the address");
      assert.strictEqual(L.presetFor({ kind: "openai", baseUrl: "http://localhost:1234/v1/" }), "lmstudio");
      assert.strictEqual(L.presetFor({ kind: "anthropic", baseUrl: "https://api.anthropic.com" }), "anthropic");
      assert.strictEqual(L.presetFor({ kind: "openai", baseUrl: "http://nas:8000/v1" }), "custom");
      assert.deepStrictEqual(L.PRESETS.map((p) => p.name), ["LM Studio (this computer)", "Ollama (this computer)", "OpenAI-compatible (custom URL)", "Anthropic", "Custom"]);
    });

    check("session endpoint: buildRequest for OpenAI chat completions and Anthropic Messages", () => {
      const o = L.buildRequest(make(), KEY, { system: "Be brief.", user: "Hello", json: true });
      assert.strictEqual(o.url, "http://localhost:1234/v1/chat/completions");
      assert.strictEqual(o.method, "POST");
      assert.strictEqual(o.throw, false);
      assert.strictEqual(o.headers.Authorization, "Bearer " + KEY);
      const ob = JSON.parse(o.body);
      assert.deepStrictEqual(ob.messages, [{ role: "system", content: "Be brief." }, { role: "user", content: "Hello" }]);
      assert.deepStrictEqual([ob.model, ob.temperature, ob.response_format], ["qwen", 0.2, { type: "json_object" }]);
      const plain = L.buildRequest(make({ baseUrl: "http://localhost:1234/v1/" }), "", { user: "Hi" });
      assert.strictEqual(plain.url, "http://localhost:1234/v1/chat/completions");
      assert.ok(!("Authorization" in plain.headers), "no key, no Authorization header");
      assert.ok(!("response_format" in JSON.parse(plain.body)) && JSON.parse(plain.body).messages.length === 1);
      assert.strictEqual(L.buildRequest(make({ baseUrl: "http://localhost:11434/v1/chat/completions" }), "", { user: "x" }).url, "http://localhost:11434/v1/chat/completions");
      const a = L.buildRequest(make({ kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-x" }), KEY, { system: "Be brief.", user: "Hello", json: true });
      assert.strictEqual(a.url, "https://api.anthropic.com/v1/messages");
      assert.strictEqual(a.headers["x-api-key"], KEY);
      assert.strictEqual(a.headers["anthropic-version"], "2023-06-01");
      assert.ok(!("Authorization" in a.headers));
      const ab = JSON.parse(a.body);
      assert.ok(ab.max_tokens > 0 && ab.model === "claude-x" && ab.messages.length === 1 && ab.messages[0].role === "user");
      assert.ok(ab.system.startsWith("Be brief.") && /JSON/.test(ab.system));
      assert.strictEqual(L.buildRequest(make({ kind: "anthropic", baseUrl: "https://api.anthropic.com/v1" }), KEY, { user: "x" }).url, "https://api.anthropic.com/v1/messages");
    });

    check("session endpoint: parseResponse reads both shapes and explains failures", () => {
      assert.deepStrictEqual(L.parseResponse("openai", { choices: [{ message: { content: "ok" } }] }, 200), { ok: true, text: "ok" });
      assert.deepStrictEqual(L.parseResponse("anthropic", { type: "message", content: [{ type: "text", text: "o" }, { type: "text", text: "k" }] }, 200), { ok: true, text: "ok" });
      let r = L.parseResponse("openai", { choices: [] }, 200);
      assert.ok(!r.ok && /no choices/.test(r.error));
      r = L.parseResponse("openai", { choices: [{ message: { content: "" }, finish_reason: "length" }] });
      assert.ok(!r.ok && /empty/.test(r.error) && /length/.test(r.error));
      r = L.parseResponse("openai", { error: { message: "Incorrect API key provided" } }, 401);
      assert.ok(!r.ok && /401/.test(r.error) && /Incorrect API key/.test(r.error));
      r = L.parseResponse("anthropic", { type: "error", error: { type: "not_found_error", message: "model: nope" } }, 404);
      assert.ok(!r.ok && /404/.test(r.error) && /model: nope/.test(r.error));
      r = L.parseResponse("anthropic", { content: [] }, 200);
      assert.ok(!r.ok && /no text/.test(r.error));
      assert.ok(!L.parseResponse("openai", null, 200).ok);
      assert.ok(!L.parseResponse("openai", "<html>", 502).ok);
    });

    await checkAsync("session endpoint: chat refuses, without any request, until the endpoint is ready", async () => {
      await withRequest(async () => ok200({}), async (calls) => {
        for (const llm of [make({ enabled: false }), make({ model: "" }), make({ baseUrl: "" }), make({ baseUrl: "https://api.example.com/v1" }), make({ baseUrl: "https://api.example.com/v1", confirmedRemoteHost: "elsewhere.com" })]) {
          await assert.rejects(L.chat(fakePlugin(llm, KEY), { user: "secret table talk" }), /not ready/);
          assert.strictEqual(L.sessionTextMayBeSent(fakePlugin(llm, KEY)), false);
        }
        await assert.rejects(L.chat(fakePlugin(make({ kind: "anthropic", baseUrl: "https://api.anthropic.com", confirmedRemoteHost: "api.anthropic.com" }), ""), { user: "x" }), /API key/);
        await assert.rejects(L.chat({}, { user: "x" }), /not ready/);
        assert.strictEqual(calls.length, 0, "requestUrl was called while refusing");
      });
    });

    await checkAsync("session endpoint: chat sends one request to the chosen endpoint and returns the text", async () => {
      await withRequest(async () => ok200({ choices: [{ message: { content: "done" } }] }), async (calls) => {
        const p = fakePlugin(make({ baseUrl: "http://192.168.1.5:1234/v1" }), KEY);
        assert.strictEqual(L.sessionTextMayBeSent(p), true);
        assert.strictEqual(await L.chat(p, { system: "s", user: "u" }), "done");
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].url, "http://192.168.1.5:1234/v1/chat/completions");
        assert.strictEqual(calls[0].throw, false);
      });
      await withRequest(async () => ok200({ type: "message", content: [{ type: "text", text: "claude says" }] }), async (calls) => {
        const p = fakePlugin(make({ kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "m", confirmedRemoteHost: "api.anthropic.com" }), KEY);
        assert.strictEqual(await L.chat(p, { user: "u" }), "claude says");
        assert.strictEqual(calls[0].url, "https://api.anthropic.com/v1/messages");
      });
    });

    await checkAsync("session endpoint: JSON mode falls back once when a local server rejects response_format", async () => {
      await withRequest(async (req, n) => n === 1 ? { status: 400, json: { error: { message: "'response_format.type' must be 'json_schema' or 'text'" } }, text: "" } : ok200({ choices: [{ message: { content: "{}" } }] }), async (calls) => {
        assert.strictEqual(await L.chat(fakePlugin(make(), ""), { user: "u", json: true }), "{}");
        assert.strictEqual(calls.length, 2);
        assert.ok("response_format" in JSON.parse(calls[0].body) && !("response_format" in JSON.parse(calls[1].body)));
      });
      await withRequest(async () => ({ status: 400, json: { error: { message: "bad model" } }, text: "" }), async (calls) => {
        await assert.rejects(L.chat(fakePlugin(make(), ""), { user: "u", json: true }), /bad model/);
        assert.strictEqual(calls.length, 1, "no retry for other errors");
      });
    });

    await checkAsync("session endpoint: errors are readable and never contain the API key", async () => {
      const p = fakePlugin(make({ baseUrl: "https://api.example.com/v1", confirmedRemoteHost: "api.example.com" }), KEY);
      const cases = [
        async () => ({ status: 401, json: { error: { message: "Invalid key " + KEY + " for Bearer " + KEY } }, text: "" }),
        async () => { throw new Error("connect failed, sent Authorization: Bearer " + KEY); },
        async () => ({ status: 500, json: null, text: "oops " + KEY }),
        async () => ok200({ choices: [] }),
      ];
      for (const impl of cases) {
        await withRequest(impl, async () => {
          let message = "";
          try { await L.chat(p, { user: "u" }); } catch (e) { message = e.message; }
          assert.ok(message.length > 0 && !message.includes(KEY), "message leaked the key: " + message);
          const t = await L.testConnection(p);
          assert.ok(!t.ok && t.message.length > 0 && !t.message.includes(KEY) && !JSON.stringify(t).includes(KEY));
        });
      }
      assert.ok(!L.scrub("x " + KEY + " y", KEY).includes(KEY));
      assert.ok(!L.scrub("Authorization: Bearer abcdefghijklmnop", "").includes("abcdefghijklmnop"));
    });

    await checkAsync("session endpoint: a request that never answers ends with a timeout", async () => {
      await withRequest(() => new Promise(() => {}), async () => {
        const p = fakePlugin(make(), "");
        await assert.rejects(L.chat(p, { user: "u" }, { timeoutMs: 30 }), /did not answer within/);
        const t = await L.testConnection(p, { timeoutMs: 30 });
        assert.ok(!t.ok && /did not answer/.test(t.message));
      });
    });

    await checkAsync("session endpoint: testConnection sends the one-word prompt and reports the time", async () => {
      await withRequest(async () => ok200({ choices: [{ message: { content: "ok" } }] }), async (calls) => {
        const t = await L.testConnection(fakePlugin(make(), ""));
        assert.ok(t.ok && typeof t.ms === "number" && /Connected in \d+ ms/.test(t.message));
        assert.strictEqual(JSON.parse(calls[0].body).messages.at(-1).content, "Reply with the single word: ok");
      });
      await withRequest(async () => ok200({}), async (calls) => {
        const t = await L.testConnection(fakePlugin(make({ enabled: false }), ""));
        assert.ok(!t.ok && /not ready/.test(t.message) && calls.length === 0);
      });
    });

    await checkAsync("session endpoint: the API key lives only in the device-local file, never in the synced data", async () => {
      const app = makeApp({});
      const p = new Lorebook(app);
      const dir = ".other-config/plugins/lorebook-llm";
      p.manifest.dir = dir;
      await p.loadSettings();
      assert.deepStrictEqual(p.settings.sessionLlm, L.defaultSettings());
      assert.strictEqual(p.settings.sessionLlm.enabled, false);
      p.settings.sessionLlm = Object.assign(p.settings.sessionLlm, { enabled: true, baseUrl: "https://api.anthropic.com", kind: "anthropic", model: "m", confirmedRemoteHost: "api.anthropic.com" });
      p.settings.sessionLlmApiKey = KEY;
      await p.saveSettings();
      assert.ok(!JSON.stringify(p._data).includes(KEY), "the key reached data.json");
      assert.ok(!("sessionLlmApiKey" in p._data) && p._data.sessionLlm.baseUrl === "https://api.anthropic.com");
      assert.ok(!JSON.stringify(p.settings.sessionLlm).includes(KEY), "the key is not inside the synced sessionLlm object");
      assert.deepStrictEqual(JSON.parse(app.settingsFiles.get(dir + "/session-llm.json")), { sessionLlmApiKey: KEY });
      for (const [file, content] of app.settingsFiles) if (!file.endsWith("session-llm.json")) assert.ok(!String(content).includes(KEY), file + " holds the key");
      const again = new Lorebook(app);
      again.manifest.dir = dir;
      again._data = JSON.parse(JSON.stringify(p._data));
      await again.loadSettings();
      assert.strictEqual(again.settings.sessionLlmApiKey, KEY);
      assert.strictEqual(L.sessionTextMayBeSent(again), true);
      const root = path.join(__dirname, "..", "src");
      const users = fs.readdirSync(root).filter((f) => /\.js$/.test(f) && fs.readFileSync(path.join(root, f), "utf8").includes("sessionLlmApiKey")).sort();
      assert.deepStrictEqual(users, ["config.js", "llm-endpoint.js", "plugin.js", "settings-storage.js", "settings.js"].sort());
    });

    await checkAsync("session endpoint: the command, hub item and the review note are registered", async () => {
      const added = [];
      Lorebook.llmHelpers.azurSessionLlm({ addCommand: (c) => added.push(c), settings: { sessionLlm: make({ enabled: false }) } });
      assert.strictEqual(added.length, 1);
      assert.strictEqual(added[0].id, "session-llm-test");
      assert.strictEqual(added[0].name, "Check the session LLM endpoint");
      Notice.log.length = 0;
      await added[0].callback();
      assert.ok(Notice.log.some((m) => /not ready/.test(m)), "an unconfigured endpoint is reported, not tested");
      const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
      assert.ok(read("src/menu.js").includes('id: "session-llm-test"'));
      assert.ok(/try \{ llmEndpoint\.azurSessionLlm\(this\); \} catch/.test(read("src/plugin.js")));
      assert.ok(read("src/session-review.js").includes("describeEndpoint") && !/requestUrl|fetch\(/.test(read("src/session-review.js")));
      assert.strictEqual(L.describeEndpoint(make({ enabled: false })), "not configured");
      assert.strictEqual(L.describeEndpoint(make()), "LM Studio on this computer");
      assert.strictEqual(L.describeEndpoint(make({ baseUrl: "https://api.anthropic.com", kind: "anthropic" })), "set-up incomplete");
    });
  }

  check("no view class shadows a member Obsidian's own View relies on (a getter named open left the Continuity desk blank)", () => {
        const bad = [];
    for (const f of fs.readdirSync(path.join(__dirname, "..", "src")).filter((n) => n.endsWith(".js"))) {
      const text = fs.readFileSync(path.join(__dirname, "..", "src", f), "utf8");
      if (!/extends\s+(obsidian\.)?(ItemView|View)\b/.test(text)) continue;
      for (const m of text.matchAll(/^[ 	]*(get|set)[ 	]+(open|close|load|unload|scope|app|icon|leaf|containerEl|contentEl|headerEl|titleEl|navigation|onOpen|onClose)[ 	]*\(/gm)) bad.push(f + ": " + m[0].trim());
    }
    assert.deepStrictEqual(bad, []);
  });

  // ---------- Local transcription: the engine ----------
  {
    const checkAsync = async (name, fn) => {
      try { await fn(); passed++; console.log("ok   " + name); } catch (e) { console.error("FAIL " + name + "\n     " + (e && e.stack ? e.stack.split("\n").slice(0, 3).join("\n     ") : e)); process.exitCode = 1; }
    };
    const TS = Lorebook.transcribeHelpers;
    const { EventEmitter } = require("events");
    const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

    // A fake child_process: handler(cmd, args, opts) returns { out: [lines], err: [lines], code, hang }.
    const fakeCp = (handler) => {
      const calls = [];
      const live = new Map();
      let pid = 100;
      const cp = {
        calls,
        killPid: (id) => { const c = live.get(Math.abs(id)); if (c) c.kill(); },
        spawn(cmd, args, opts) {
          const call = { cmd, args, opts };
          calls.push(call);
          const child = new EventEmitter();
          child.pid = ++pid;
          child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
          child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
          child.kill = () => { if (live.has(child.pid)) { live.delete(child.pid); setImmediate(() => child.emit("close", null)); } };
          live.set(child.pid, child);
          if (cmd === "taskkill") { const target = [...live.values()].find((c) => String(c.pid) === args[1]); if (target) target.kill(); setImmediate(() => child.emit("close", 0)); live.delete(child.pid); return child; }
          const r = handler(cmd, args, opts) || { code: 1 };
          call.result = r;
          if (r.throws) throw new Error(r.throws);
          setImmediate(() => {
            if (r.out) child.stdout.emit("data", r.out.join("\n") + "\n");
            if (r.err) child.stderr.emit("data", r.err.join("\n") + "\n");
            if (r.hang) return;
            if (r.missing) child.emit("error", new Error("spawn " + cmd + " ENOENT"));
            else { live.delete(child.pid); child.emit("close", r.code === undefined ? 0 : r.code); }
          });
          return child;
        },
      };
      return cp;
    };
    // A memory file system: just what the engine code touches.
    const memFs = (initial) => {
      const files = new Map(Object.entries(initial || {}));
      const dirs = new Set();
      const norm = (p) => String(p).replace(/\\/g, "/");
      const f = {
        files, dirs,
        existsSync: (p) => files.has(norm(p)) || dirs.has(norm(p)) || [...files.keys()].some((k) => k.startsWith(norm(p) + "/")),
        mkdirSync: (p) => { dirs.add(norm(p)); },
        writeFileSync: (p, t) => { files.set(norm(p), String(t)); },
        readFileSync: (p) => { if (!files.has(norm(p))) throw new Error("ENOENT " + p); return files.get(norm(p)); },
        statSync: (p) => { if (!files.has(norm(p))) throw new Error("ENOENT"); const v = files.get(norm(p)); return { size: typeof v === "number" ? v : v.length }; },
        readdirSync: (p) => { const base = norm(p) + "/"; const names = new Map(); for (const k of files.keys()) if (k.startsWith(base)) { const rest = k.slice(base.length); const n = rest.split("/")[0]; names.set(n, rest.includes("/")); } return [...names].map(([name, dir]) => ({ name, isDirectory: () => dir })); },
        rmSync: (p) => { for (const k of [...files.keys()]) if (k.startsWith(norm(p) + "/") || k === norm(p)) files.delete(k); dirs.delete(norm(p)); },
        statfsSync: () => ({ bavail: 100, bsize: 1024 * 1024 * 1024 }),
      };
      return f;
    };
    const winDeps = (cp, fsx) => ({ cp, fs: fsx || memFs(), os: { homedir: () => "C:\\Users\\Ann Lee", cpus: () => new Array(12).fill({}), availableParallelism: () => 12 }, platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\Ann Lee\\AppData\\Local", PATH: "C:\\Windows" } });

    check("transcription engine: the folder is device-local, outside the vault, per platform", () => {
      assert.strictEqual(TS.defaultEngineFolder({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\Анна Lee\\AppData\\Local" }, home: "C:\\Users\\x" }), "C:\\Users\\Анна Lee\\AppData\\Local\\Lorebook\\transcribe");
      assert.strictEqual(TS.defaultEngineFolder({ platform: "win32", env: {}, home: "C:\\Users\\x" }), "C:\\Users\\x\\AppData\\Local\\Lorebook\\transcribe");
      assert.strictEqual(TS.defaultEngineFolder({ platform: "darwin", env: {}, home: "/Users/a" }), "/Users/a/Library/Application Support/Lorebook/transcribe");
      assert.strictEqual(TS.defaultEngineFolder({ platform: "linux", env: { XDG_DATA_HOME: "/data" }, home: "/home/a" }), "/data/Lorebook/transcribe");
      assert.strictEqual(TS.defaultEngineFolder({ platform: "linux", env: {}, home: "/home/a" }), "/home/a/.local/share/Lorebook/transcribe");
      const w = TS.enginePaths("C:\\Users\\Ann Lee\\AppData\\Local\\Lorebook\\transcribe", "win32");
      assert.strictEqual(w.python, "C:\\Users\\Ann Lee\\AppData\\Local\\Lorebook\\transcribe\\venv\\Scripts\\python.exe");
      assert.strictEqual(w.modelDir("medium"), "C:\\Users\\Ann Lee\\AppData\\Local\\Lorebook\\transcribe\\models\\medium");
      assert.ok(w.engineJson.endsWith("engine.json") && w.script.endsWith("transcribe.py") && w.jobs.endsWith("jobs"));
      assert.strictEqual(TS.enginePaths("/home/a/e", "linux").python, "/home/a/e/venv/bin/python");
      // the folder is a device-local setting
      const storage = require(path.join(__dirname, "..", "src", "settings-storage.js"));
      const parts = storage.splitSettings({ transcribe: { model: "medium" }, worldName: "x" });
      assert.ok(parts["transcribe.json"] && parts["transcribe.json"].transcribe && !parts["data.json"].transcribe, "transcribe settings are kept in this device's own file");
    });

    check("transcription engine: a folder inside (or around) the vault is refused", () => {
      assert.match(TS.validateEngineFolder("C:\\Vault\\engine", { vaultBase: "C:\\Vault", platform: "win32" }), /outside the vault/);
      assert.match(TS.validateEngineFolder("c:\\vault", { vaultBase: "C:\\Vault\\Sub", platform: "win32" }), /outside the vault/);
      assert.match(TS.validateEngineFolder("relative/dir", { platform: "linux" }), /full path/);
      assert.match(TS.validateEngineFolder("C:\\", { platform: "win32" }), /not a whole drive/);
      assert.strictEqual(TS.validateEngineFolder("D:\\Engines\\Lorebook", { vaultBase: "C:\\Vault", platform: "win32" }), "");
    });

    check("transcription engine: probe output is parsed, and Python versions get a readable verdict", () => {
      assert.deepStrictEqual(TS.parsePythonProbe(["", "3.12.4|C:\\Users\\a b\\Python312\\python.exe"]).version, [3, 12, 4]);
      assert.strictEqual(TS.parsePythonProbe(["3.12.4|C:\\Users\\a b\\Python312\\python.exe"]).exe, "C:\\Users\\a b\\Python312\\python.exe");
      assert.strictEqual(TS.parsePythonProbe(["Python was not found; run without arguments to install from the Microsoft Store"]), null);
      assert.strictEqual(TS.pythonVerdict([3, 12, 4]).ok, true);
      assert.strictEqual(TS.pythonVerdict([3, 14, 7]).ok, true);
      assert.match(TS.pythonVerdict([3, 8, 10]).reason, /too old/);
      assert.match(TS.pythonVerdict([3, 15, 0]).reason, /too new/);
      assert.match(TS.pythonVerdict([2, 7, 18]).reason, /not supported/);
      assert.strictEqual(TS.parseFfmpegVersion(["ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright (c) 2000-2023"]), "6.1.1-essentials_build-www.gyan.dev");
      assert.strictEqual(TS.parseFfmpegVersion(["nope"]), "");
      assert.deepStrictEqual(TS.parseNvidiaSmi(["NVIDIA GeForce RTX 3060, 551.23, 12288 MiB"]), { name: "NVIDIA GeForce RTX 3060", driver: "551.23", memoryMiB: 12288 });
      assert.strictEqual(TS.parseNvidiaSmi(["NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver."]), null);
    });

    await checkAsync("transcription engine: detectEnvironment reads Python, ffmpeg, GPU, disk and threads from mocked commands", async () => {
      const cp = fakeCp((cmd, args) => {
        if (cmd === "py" && args[0] === "-3.12") return { out: ["3.12.4|C:\\Python312\\python.exe"] };
        if (cmd === "py" && args[0] === "-3.9") return { out: ["3.8.1|C:\\Python38\\python.exe"] };
        if (cmd === "python") return { out: ["3.13.1|C:\\Python313\\python.exe"] };
        if (cmd === "ffmpeg") return { out: ["ffmpeg version 7.0 Copyright"] };
        if (cmd === "nvidia-smi") return { out: ["NVIDIA GeForce RTX 3060, 551.23, 12288 MiB"] };
        return { code: 103, err: ["No suitable Python runtime found"] };
      });
      const env = await TS.detectEnvironment(winDeps(cp), { engineFolder: "C:\\E" });
      assert.strictEqual(env.python.ok, true);
      assert.strictEqual(env.python.chosen.text, "3.12.4");
      assert.deepStrictEqual([env.python.chosen.command, env.python.chosen.args], ["py", ["-3.12"]]);
      assert.ok(env.python.found.some((p) => p.version[1] === 8 && !p.ok && /too old/.test(p.reason)), "an old Python is listed with its reason");
      assert.ok(env.python.found.some((p) => p.version[1] === 13 && p.ok), "3.13 is allowed");
      assert.strictEqual(env.ffmpeg.ok, true);
      assert.strictEqual(env.ffmpeg.source, "path");
      assert.strictEqual(env.gpu.ok, true);
      assert.strictEqual(env.gpu.name, "NVIDIA GeForce RTX 3060");
      assert.strictEqual(env.cpu.threads, 12);
      assert.strictEqual(env.disk.freeBytes, 100 * 1024 * 1024 * 1024);
      for (const c of cp.calls) {
        assert.ok(Array.isArray(c.args) && c.args.every((a) => typeof a === "string"), "arguments are a string array");
        assert.ok(!c.opts.shell, "never a shell");
        assert.strictEqual(c.opts.env.PYTHONUTF8, "1");
      }
    });

    await checkAsync("transcription engine: no Python, only a too-new Python, and a missing ffmpeg are reported plainly", async () => {
      const none = await TS.detectEnvironment(winDeps(fakeCp(() => ({ code: 9009, missing: true }))), { engineFolder: "C:\\E" });
      assert.strictEqual(none.python.ok, false);
      assert.match(none.python.problem, /No Python was found/);
      assert.strictEqual(none.ffmpeg.ok, false);
      assert.strictEqual(none.gpu.ok, false);
      const tooNew = await TS.detectEnvironment(winDeps(fakeCp((cmd) => (cmd === "python" ? { out: ["3.16.0|C:\\P\\python.exe"] } : { code: 1 }))), { engineFolder: "C:\\E" });
      assert.strictEqual(tooNew.python.ok, false);
      assert.match(tooNew.python.problem, /too new/);
      const user = await TS.detectEnvironment(winDeps(fakeCp((cmd) => (cmd === "D:\\My Python\\python.exe" ? { out: ["3.11.9|D:\\My Python\\python.exe"] } : { code: 1 }))), { engineFolder: "C:\\E", pythonPath: "D:\\My Python\\python.exe", ffmpegPath: "D:\\tools\\ffmpeg.exe" });
      assert.strictEqual(user.python.chosen.command, "D:\\My Python\\python.exe");
      assert.strictEqual(user.ffmpeg.ok, false, "a wrong ffmpeg path is not accepted");
    });

    check("transcription engine: the install plan lists steps, sizes and hosts before anything runs", () => {
      const python = { command: "py", args: ["-3.12"], version: [3, 12, 4], exe: "C:\\P\\python.exe" };
      const plan = TS.installPlan({ engineFolder: "C:\\Users\\Ann Lee\\AppData\\Local\\Lorebook\\transcribe", platform: "win32", model: "medium", python, ffmpegFound: true, done: {} });
      assert.deepStrictEqual(plan.steps.map((s) => s.id), ["venv", "packages", "script", "model", "selftest"]);
      assert.deepStrictEqual(plan.hosts.map((h) => h.host), ["pypi.org", "huggingface.co"]);
      assert.strictEqual(TS.formatBytes(TS.MODELS.small.bytes), "0.5 GB");
      assert.strictEqual(TS.formatBytes(TS.MODELS.medium.bytes), "1.5 GB");
      assert.strictEqual(TS.formatBytes(TS.MODELS["large-v3"].bytes), "3 GB");
      assert.strictEqual(plan.steps.find((s) => s.id === "model").bytes, TS.MODELS.medium.bytes);
      assert.ok(plan.specs.includes("faster-whisper==1.2.1") && plan.specs.includes("ctranslate2==4.8.5"));
      assert.ok(!plan.specs.some((s) => /imageio|nvidia/.test(s)), "extras only on request");
      assert.ok(plan.downloadBytes > TS.MODELS.medium.bytes && plan.downloadBytes < 2.5 * 1024 ** 3);
      assert.ok(plan.diskBytes > plan.downloadBytes);
      const text = TS.describePlan(plan);
      for (const part of ["pypi.org", "huggingface.co", "Ann Lee", "1.5 GB", "outside the vault", "no network at all", "py -3.12"]) assert.ok(text.includes(part), "plan text lacks " + part);
      // a missing ffmpeg offers the helper; a found ffmpeg never does; large-v3 and GPU libraries are sized
      const noFfmpeg = TS.installPlan({ engineFolder: "/e", platform: "linux", model: "large-v3", python, ffmpegFound: false, ffmpegHelper: true, gpuLibs: true });
      assert.ok(noFfmpeg.specs.some((s) => s.startsWith("imageio-ffmpeg")) && noFfmpeg.specs.some((s) => s.startsWith("nvidia-cudnn-cu12")));
      assert.strictEqual(TS.installPlan({ engineFolder: "/e", platform: "linux", python, ffmpegFound: true, ffmpegHelper: true }).ffmpegHelper, false);
      assert.ok(noFfmpeg.downloadBytes > plan.downloadBytes + 3 * 1024 ** 3 - TS.MODELS.medium.bytes);
      // finished steps are marked, so a re-run skips them and the download shrinks
      const resumed = TS.installPlan({ engineFolder: "/e", platform: "linux", model: "medium", python, ffmpegFound: true, done: { venv: true, packages: true, model: false } });
      assert.deepStrictEqual(resumed.steps.filter((s) => s.done).map((s) => s.id), ["venv", "packages"]);
      assert.strictEqual(resumed.downloadBytes, TS.MODELS.medium.bytes);
      assert.deepStrictEqual(TS.installPlan({ engineFolder: "/e", platform: "linux", model: "medium", python, ffmpegFound: true, done: { venv: true, packages: true, model: true } }).hosts, []);
      assert.deepStrictEqual(TS.planProblems(plan, { python: { ok: true }, disk: { freeBytes: 1024 } }).length, 1);
    });

    check("transcription engine: the pinned versions live in one place and the script text is bundled", () => {
      assert.strictEqual(TS.PINNED["faster-whisper"], "==1.2.1");
      assert.strictEqual(TS.PINNED["ctranslate2"], "==4.8.5");
      const others = fs.readdirSync(path.join(__dirname, "..", "src")).filter((f) => /\.js$/.test(f) && f !== "transcribe-setup.js").filter((f) => /faster-whisper==|ctranslate2==/.test(read("src/" + f)));
      assert.deepStrictEqual(others, [], "pins repeated outside transcribe-setup.js");
      const { TRANSCRIBE_PY, SCRIPT_VERSION } = require(path.join(__dirname, "..", "src", "transcribe-script.js"));
      assert.ok(TRANSCRIBE_PY.includes("--selftest") && TRANSCRIBE_PY.includes("--probe") && TRANSCRIBE_PY.includes("--download") && TRANSCRIBE_PY.includes("--resume-from"));
      assert.ok(TRANSCRIBE_PY.includes('os.environ["HF_HUB_OFFLINE"] = "1"') && TRANSCRIBE_PY.includes("local_files_only=True"), "runs are offline");
      assert.ok(TRANSCRIBE_PY.includes('"f32le"') && TRANSCRIBE_PY.includes("cpu_threads") && TRANSCRIBE_PY.includes('"int8"') && TRANSCRIBE_PY.includes('"float16"'));
      assert.ok(TRANSCRIBE_PY.includes('SCRIPT_VERSION = "' + SCRIPT_VERSION + '"'));
      assert.ok(!TRANSCRIBE_PY.includes("${") && !TRANSCRIBE_PY.includes("`"));
      // the script is the only place that downloads
      assert.strictEqual((TRANSCRIBE_PY.match(/snapshot_download\(/g) || []).length, 1);
    });

    await checkAsync("transcription engine: runInstall spawns argument arrays in order, streams lines and writes engine.json", async () => {
      const fsx = memFs();
      const root = "C:\\Users\\Ann Lee\\AppData\\Local\\Lorebook\\transcribe";
      const venvPy = root + "\\venv\\Scripts\\python.exe";
      const cp = fakeCp((cmd, args) => {
        if (cmd === "py") { fsx.files.set(venvPy.replace(/\\/g, "/"), "exe"); return { out: [] }; }
        if (cmd === venvPy && args[0] === "-m") return { out: ["Collecting faster-whisper==1.2.1", "Downloading ctranslate2-4.8.5 (38 MB)", "Successfully installed faster-whisper-1.2.1"] };
        if (cmd === venvPy && args.includes("--download")) return { out: ['{"ev": "download", "bytes": 750000000, "expected": 1500000000}', '{"ev": "downloaded", "model": "medium"}'] };
        if (cmd === venvPy && args.includes("--probe")) return { out: ['{"ev": "probe", "faster_whisper": "1.2.1", "ctranslate2": "4.8.5"}'] };
        if (cmd === venvPy && args.includes("--selftest")) return { out: ['{"ev": "model", "device": "cpu", "compute": "int8", "threads": 12}', '{"ev": "selftest", "ok": true}'] };
        return { code: 1 };
      });
      const deps = winDeps(cp, fsx);
      const plan = TS.installPlan({ engineFolder: root, platform: "win32", model: "medium", python: { command: "py", args: ["-3.12"], version: [3, 12, 4], exe: "C:\\P\\python.exe" }, ffmpegFound: true, done: {} });
      const events = [];
      const res = await TS.runInstall(deps, plan, (e) => events.push(e));
      assert.strictEqual(res.ok, true, res.message);
      const cmds = cp.calls.map((c) => [c.cmd, ...c.args]);
      assert.deepStrictEqual(cmds[0], ["py", "-3.12", "-m", "venv", root + "\\venv"]);
      assert.deepStrictEqual(cmds[1].slice(0, 8), [venvPy, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary=:all:", "faster-whisper==1.2.1"]);
      assert.ok(cmds[1].includes("ctranslate2==4.8.5"));
      assert.deepStrictEqual(cmds[2], [venvPy, root + "\\transcribe.py", "--download", "--model", "medium", "--model-dir", root + "\\models\\medium", "--expected-bytes", String(Math.round(TS.MODELS.medium.bytes))]);
      assert.ok(cmds.some((c) => c.includes("--selftest")));
      for (const c of cp.calls) { assert.ok(!c.opts.shell && c.args.every((a) => typeof a === "string")); assert.strictEqual(c.opts.windowsHide, true); }
      assert.ok(cp.calls[1].opts.env.HF_HUB_OFFLINE === undefined, "the install steps may use the network");
      assert.strictEqual(cp.calls.find((c) => c.args.includes("--selftest")).opts.env.HF_HUB_OFFLINE, "1", "the self-test is offline");
      assert.ok(events.some((e) => e.stage === "line" && /Downloading ctranslate2/.test(e.line)));
      assert.ok(events.some((e) => e.stage === "percent" && Math.abs(e.fraction - 0.5) < 1e-9));
      assert.ok(fsx.files.get(root.replace(/\\/g, "/") + "/transcribe.py").includes("--selftest"), "the script was written");
      const state = JSON.parse(fsx.files.get(root.replace(/\\/g, "/") + "/engine.json"));
      assert.deepStrictEqual([state.model, state.device.device, state.versions.faster_whisper], ["medium", "cpu", "1.2.1"]);
      assert.ok(state.installedAt && state.models.medium && state.packagesKey.includes("faster-whisper==1.2.1"));
    });

    await checkAsync("transcription engine: a failed step gives a readable message and keeps the details; a re-run skips finished steps", async () => {
      const fsx = memFs();
      const root = "/home/a/e";
      const py = root + "/venv/bin/python";
      let netDown = true;
      const cp = fakeCp((cmd, args) => {
        if (cmd === "python3.12") { fsx.files.set(py, "x"); return {}; }
        if (cmd === py && args[0] === "-m") return { out: ["Collecting faster-whisper==1.2.1"] };
        if (cmd === py && args.includes("--download")) return netDown
          ? { code: 2, err: ["Traceback (most recent call last):", '  File "x.py", line 1, in <module>', "requests.exceptions.ConnectionError: HTTPSConnectionPool(host='huggingface.co'): Max retries exceeded"] }
          : { out: ['{"ev": "downloaded"}'] };
        if (cmd === py && args.includes("--probe")) return { out: ['{"ev":"probe"}'] };
        if (cmd === py && args.includes("--selftest")) return { out: ['{"ev":"selftest","ok":true}'] };
        return { code: 1 };
      });
      const deps = { cp, fs: fsx, os: { homedir: () => "/home/a", cpus: () => [{}, {}] }, platform: "linux", env: { PATH: "/usr/bin" } };
      const mk = (done) => TS.installPlan({ engineFolder: root, platform: "linux", model: "small", python: { command: "python3.12", args: [] }, ffmpegFound: true, done });
      const first = await TS.runInstall(deps, mk({}), () => {});
      assert.strictEqual(first.ok, false);
      assert.strictEqual(first.stepId, "model");
      assert.match(first.message, /could not reach the internet \(huggingface\.co\)/);
      assert.ok(!/Traceback/.test(first.message), "no traceback in the message");
      assert.ok(/Traceback/.test(first.details), "the details keep it for Copy details");
      const done = TS.completedSteps(deps, TS.enginePaths(root, "linux"), "small", mk({}).specs.join(" "));
      assert.deepStrictEqual([done.venv, done.packages, done.model], [true, true, false]);
      netDown = false;
      cp.calls.length = 0;
      fsx.files.set(root + "/models/small/model.bin", 100 * 1024 * 1024);
      fsx.files.set(root + "/models/small/config.json", "{}");
      const again = await TS.runInstall(deps, mk(done), () => {});
      assert.strictEqual(again.ok, true);
      assert.ok(!cp.calls.some((c) => c.args.includes("venv")) && !cp.calls.some((c) => c.args[0] === "-m" && c.args[1] === "pip"), "venv and pip were not run again");
      assert.match(TS.friendlyError("packages", ["ERROR: No matching distribution found for ctranslate2==4.8.5"]), /different Python/);
      assert.match(TS.friendlyError("packages", ["OSError: [Errno 28] No space left on device"]), /disk is full/);
      assert.match(TS.friendlyError("venv", ["PermissionError: [Errno 13] Permission denied"]), /write to the engine folder/);
    });

    await checkAsync("transcription engine: Cancel kills the process tree (taskkill /T /F on Windows) and the install resumes later", async () => {
      const cp = fakeCp((cmd) => (cmd === "py" ? { hang: true } : { code: 1 }));
      const deps = winDeps(cp);
      const plan = TS.installPlan({ engineFolder: "C:\\E", platform: "win32", python: { command: "py", args: ["-3.12"] }, ffmpegFound: true });
      const ctl = new AbortController();
      const running = TS.runInstall(deps, plan, () => {}, ctl.signal);
      await new Promise((r) => setTimeout(r, 20));
      ctl.abort();
      const res = await running;
      assert.strictEqual(res.cancelled, true);
      const kill = cp.calls.find((c) => c.cmd === "taskkill");
      assert.ok(kill, "taskkill was used");
      assert.deepStrictEqual(kill.args, ["/pid", "101", "/T", "/F"]);
      assert.strictEqual(cp.calls.length, 2, "nothing else was started after Cancel");
      // on POSIX the process group is signalled
      const sent = [];
      const cp2 = fakeCp(() => ({ hang: true }));
      const deps2 = { cp: cp2, fs: memFs(), os: winDeps(cp2).os, platform: "linux", env: {}, kill: (pid, sig) => { sent.push([pid, sig]); cp2.killPid(pid); } };
      const ctl2 = new AbortController();
      const p2 = TS.runCommand(deps2, "python3", ["-V"], { signal: ctl2.signal });
      ctl2.abort();
      await p2;
      assert.deepStrictEqual(sent[0], [-101, "SIGTERM"]);
    });

    check("transcription engine: uninstall removes only a folder that looks like an engine, outside the vault", () => {
      const fsx = memFs({ "/data/Lorebook/transcribe/engine.json": "{}", "/data/Lorebook/transcribe/models/medium/model.bin": 1500, "/data/other/keep.txt": "x" });
      const deps = { fs: fsx, platform: "linux", os: {}, env: {} };
      assert.strictEqual(TS.folderSize(deps, "/data/Lorebook/transcribe"), 1502);
      assert.match(TS.uninstall(deps, "/data/other").message, /does not look like/);
      fsx.files.set("/data/other/keep.txt", "x");
      assert.match(TS.uninstall(deps, "/data/Lorebook/transcribe", { vaultBase: "/data" }).message, /outside the vault/);
      const res = TS.uninstall(deps, "/data/Lorebook/transcribe", { vaultBase: "/vault" });
      assert.strictEqual(res.ok, true);
      assert.ok(!fsx.files.has("/data/Lorebook/transcribe/engine.json") && fsx.files.has("/data/other/keep.txt"));
    });

    check("transcription engine: the status line says Not installed, Ready or Needs repair", () => {
      const root = "C:\\E";
      const fsx = memFs();
      const deps = winDeps(null, fsx);
      assert.strictEqual(TS.engineStatus(deps, root, "medium").message, "Not installed");
      fsx.files.set("C:/E/engine.json", JSON.stringify({ installedAt: "2026-12-06", device: { device: "cpu", compute: "int8" } }));
      fsx.files.set("C:/E/venv/Scripts/python.exe", "x");
      assert.match(TS.engineStatus(deps, root, "medium").message, /Needs repair: no speech model/);
      fsx.files.set("C:/E/models/medium/model.bin", 100 * 1024 * 1024);
      fsx.files.set("C:/E/models/medium/config.json", "{}");
      assert.strictEqual(TS.engineStatus(deps, root, "medium").message, "Ready: model medium, CPU int8");
      assert.match(TS.engineStatus(deps, root, "small").message, /small model is not downloaded/);
      fsx.files.delete("C:/E/venv/Scripts/python.exe");
      assert.match(TS.engineStatus(deps, root, "medium").message, /Python environment is missing/);
    });

    check("transcription engine: nothing here runs on a phone", () => {
      assert.strictEqual(TS.isDesktop(), true, "the test stub is a desktop");
      const src = read("src/transcribe-setup.js");
      assert.ok(!/^(const|let|var) \w+ = require\("(fs|os|path|child_process)"\)/m.test(src), "Node modules are required lazily");
      assert.ok(/function nodeDeps\(\) \{\s*if \(!isDesktop\(\)\) return null;/.test(src));
      assert.ok(!/requestUrl|fetch\(|XMLHttpRequest/.test(src), "the engine code makes no network call itself; only the commands it spawns do");
    });
    // ---------- Local transcription: names ----------
    {
      const TN = Lorebook.transcribeHelpers;
      const noteApp = (notes, links) => {
        const files = notes.map((n) => Object.assign(new TFile(n.path), { stat: { mtime: n.mtime || 0 } }));
        const fm = new Map(notes.map((n) => [n.path, n.fm]));
        return {
          vault: { getMarkdownFiles: () => files },
          metadataCache: { getFileCache: (f) => ({ frontmatter: fm.get(f.path) }), resolvedLinks: links || {} },
        };
      };
      const entry = (path, extra, mtime) => ({ path, mtime, fm: Object.assign({ type: "Encyclopedia", category: "Character" }, extra) });
      const settings = { excludedFolders: ["00 - Theme demo", "01 - Campaigns/Session recordings"] };

      check("names: the glossary honours the excluded folders and the world's entry types", () => {
        const app = noteApp([
          entry("04 - Encyclopedia/Касандра Киаф.md"),
          entry("04 - Encyclopedia/Шах.md", { aliases: ["Шах-старший", "Шахматист"] }),
          entry("00 - Theme demo/Демо-герой.md"),
          entry("01 - Campaigns/Session recordings/Запись сессии.md"),
          { path: "04 - Encyclopedia/Просто заметка.md", fm: { tags: ["x"] } },
          entry("04 - Encyclopedia/2026-12-05.md"),
          entry("04 - Encyclopedia/Эдвард Сегода (персонаж).md"),
        ]);
        const g = TN.buildGlossary(app, settings, { language: "ru", sessionsFolder: "01 - Campaigns/Session recordings" });
        assert.ok(g.terms.includes("Касандра Киаф") && g.terms.includes("Шах") && g.terms.includes("Шах-старший"));
        assert.ok(g.terms.includes("Эдвард Сегода"), "a trailing (note) is dropped");
        assert.ok(!g.terms.some((t) => /Демо|Запись|Просто|2026/.test(t)), "demo, recordings, non-entries and dates stay out: " + g.terms.join("|"));
        assert.ok(g.prompt.startsWith("Сессия настольной ролевой игры. Персонажи и места: ") && g.prompt.endsWith("."));
        assert.strictEqual(g.noteCount, 3);
        assert.strictEqual(TN.buildNameList(app, settings).length, 3, "the post-pass sees every name");
        // with the sessions folder not excluded, its entries would count: the setting is what decides
        const open = TN.buildGlossary(app, { excludedFolders: [] }, { language: "en" });
        assert.ok(open.terms.includes("Демо-герой") && open.prompt.startsWith("Tabletop role-playing session."));
      });

      check("names: the prompt is capped near 200 tokens and prefers the most linked and the campaign's own notes", () => {
        const many = [];
        for (let i = 0; i < 300; i++) many.push(entry("04 - Encyclopedia/Имя номер " + i + ".md", {}, i));
        many.push(entry("01 - Campaigns/Касандра.md", {}, 1));
        many.push(entry("04 - Encyclopedia/Популярный.md", {}, 1));
        const links = { "a.md": { "04 - Encyclopedia/Популярный.md": 30 } };
        const app = noteApp(many, links);
        const g = TN.buildGlossary(app, { excludedFolders: [] }, { language: "ru", sessionsFolder: "01 - Campaigns/Session recordings" });
        assert.ok(g.tokens <= 200, "tokens " + g.tokens);
        assert.ok(g.prompt.length > 100);
        const ranked = g.terms.slice(0, 3);
        assert.ok(ranked.includes("Популярный") && ranked.includes("Касандра"), "linked and campaign notes first: " + ranked.join("|"));
        assert.ok(g.prompt.includes("Популярный") && g.prompt.includes("Касандра"));
        assert.ok(g.terms.length > 100 && !g.prompt.includes("Имя номер 5,"), "late terms are cut, not the early ones");
        assert.strictEqual(TN.buildPrompt([], "ru"), "");
        assert.ok(TN.estimateTokens("Касандра Киаф") >= 6);
      });

      check("names: correctNames fixes near misses and keeps case endings, but not far or common words", () => {
        const names = [{ title: "Касандра Киаф" }, { title: "Шах" }, { title: "Эдвард Сегода", aliases: ["Эдди"] }, { title: "Мимик" }, { title: "Канцелярия" },
          { title: "Нилор Крайз" }, { title: "Хелион" }, { title: "Азур" }, { title: "Мирра" }, { title: "Бранд" }, { title: "Брант" }];
        const fix = (t) => TN.correctNames(t, names);
        assert.strictEqual(fix("Касандра и Кассандра").text, "Касандра и Касандра");
        assert.deepStrictEqual(fix("Кассандра").corrections.map((c) => [c.from, c.to, c.name]), [["Кассандра", "Касандра", "Касандра Киаф"]]);
        assert.strictEqual(fix("Я видел Кассандру и Кассандре сказал").text, "Я видел Касандру и Касандре сказал", "the case ending stays");
        // Шах and Шаха: the vault already explains both, so neither is touched
        const shah = fix("Шах сказал Шаху, что Шаха нет, а Шахом он доволен");
        assert.strictEqual(shah.text, "Шах сказал Шаху, что Шаха нет, а Шахом он доволен");
        assert.strictEqual(shah.corrections.length, 0);
        assert.strictEqual(TN.splitEnding("Шаха").stem, "Шах");
        assert.strictEqual(TN.nameKey("Шаха".slice(0, 3)), TN.nameKey("Шах"));
        // too far: not expected to match
        assert.strictEqual(fix("Кантеляритетальная полиция").text, "Кантеляритетальная полиция");
        assert.strictEqual(fix("Минука").text, "Минука", "two edits on a six-letter word is too many");
        // a Latin spelling of a name of the world is the same name
        assert.strictEqual(TN.correctNames("Cassandra пришла", [{ title: "Касандра" }]).text, "Касандра пришла");
        assert.strictEqual(fix("Хелиан и Хелиона").text, "Хелион и Хелиона");
        // only capitalised words change
        assert.strictEqual(fix("кассандра сказала").text, "кассандра сказала");
        // short words never change; ASCII too
        assert.strictEqual(TN.correctNames("Эдда ушла", [{ title: "Эдди" }]).text, "Эдда ушла");
        // ties are left alone
        assert.strictEqual(fix("Бранг пришел").text, "Бранг пришел");
        // the order of the text and the offsets are kept
        const r = fix("Тут Кассандра, там Хелиан.");
        assert.deepStrictEqual(r.corrections.map((c) => [c.at, c.from, c.to]), [[4, "Кассандра", "Касандра"], [19, "Хелиан", "Хелион"]]);
        assert.strictEqual(r.text, "Тут Касандра, там Хелион.");
        // an all-caps word stays all caps
        assert.strictEqual(fix("КАССАНДРА!").text, "КАСАНДРА!");
      });

      check("names: the common-word guard and exact vault names are never rewritten", () => {
        // "Мира" is a common word and one letter from the note "Мирра": left alone
        assert.strictEqual(TN.correctNames("Мира нет", [{ title: "Мирра" }]).text, "Мира нет");
        assert.ok(TN.COMMON_WORDS.has("александра") && TN.COMMON_WORDS.has("когда"));
        // a word that is itself a note is never turned into another one
        assert.strictEqual(TN.correctNames("Кассандра", [{ title: "Касандра" }, { title: "Кассандра" }]).text, "Кассандра");
        // an alias counts as a name
        assert.strictEqual(TN.correctNames("Эдвард пришел", [{ title: "Эдди", aliases: ["Эдварт"] }]).text, "Эдварт пришел");
        // a word that is not a name stays
        const names = [{ title: "Хелион" }, { title: "Касандра" }];
        const plain = "Это было сегодня утром, правильно? Эдди завтракал только что. Первые сутки в день.";
        assert.strictEqual(TN.correctNames(plain, names).text, plain);
        assert.deepStrictEqual(TN.correctNames("x", []).corrections, []);
      });

      check("names: segment corrections keep the recognised text and can be switched off pair by pair", () => {
        const names = [{ title: "Касандра" }, { title: "Хелион" }];
        const segs = [{ start: 0, end: 5, text: "Кассандра и Хелиан" }, { start: 5, end: 9, text: "Ничего" }, { start: 9, end: 12, text: "Кассандру ждали" }];
        const before = JSON.stringify(segs);
        const r = TN.correctSegments(segs, names);
        assert.strictEqual(JSON.stringify(segs), before, "the input is not changed");
        assert.strictEqual(r.count, 3);
        assert.strictEqual(r.segments[0].text, "Касандра и Хелион");
        assert.strictEqual(r.segments[0].orig, "Кассандра и Хелиан");
        assert.strictEqual(r.segments[1].orig, undefined);
        assert.deepStrictEqual(r.summary.map((x) => [x.from, x.to, x.count]), [["Кассандра", "Касандра", 1], ["Хелиан", "Хелион", 1], ["Кассандру", "Касандру", 1]].sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0])));
        const off = TN.correctSegments(segs, names, { disabled: new Set(["Хелиан>Хелион"]) });
        assert.strictEqual(off.segments[0].text, "Касандра и Хелиан");
        assert.strictEqual(off.count, 2);
      });
    }

    // ---------- Local transcription: running a job and writing the note ----------
    {
      const TR = Lorebook.transcribeHelpers;
      const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "transcript-fixture.json"), "utf8"));
      const seg = (start, end, text) => ({ start, end, text });

      check("run: progress lines from the engine are parsed", () => {
        assert.deepStrictEqual(TR.parseProgressLine('{"ev": "seg", "t": 12.9, "total": 8926, "text": "Привет", "wall": 40.5}'), { kind: "segment", t: 12.9, total: 8926, text: "Привет", wall: 40.5 });
        assert.deepStrictEqual(TR.parseProgressLine('{"ev": "decoded", "total": 8926.0, "decoder": "ffmpeg"}'), { kind: "decoded", total: 8926, decoder: "ffmpeg" });
        assert.strictEqual(TR.parseProgressLine('{"ev": "model", "device": "cuda", "compute": "float16", "threads": 12}').device, "cuda");
        assert.strictEqual(TR.parseProgressLine('{"ev": "error", "message": "boom", "kind": "locked"}').errorKind, "locked");
        assert.strictEqual(TR.parseProgressLine("Some library warning").kind, "log");
        assert.strictEqual(TR.parseProgressLine("{not json").kind, "log");
        assert.strictEqual(TR.parseProgressLine('{"ev": "done", "segments": 3, "total": 10, "wall": 5}').kind, "done");
      });

      check("run: the resume point comes from the last finished segment, even after a truncated write", () => {
        const good = [seg(0, 4.5, "Раз"), seg(4.5, 9, "Два"), seg(9, 13.2, "Три")].map((s) => JSON.stringify(s)).join("\n") + "\n";
        const cut = good + '{"start": 13.2, "end": 18, "te';
        const r = TR.resumePoint(cut);
        assert.strictEqual(r.resumeFrom, 13.2);
        assert.strictEqual(r.count, 3);
        assert.strictEqual(r.dropped, 1);
        assert.strictEqual(r.repaired, good);
        // a complete last line that lost only its newline is kept
        assert.strictEqual(TR.resumePoint(good.trimEnd()).count, 3);
        assert.strictEqual(TR.resumePoint("").resumeFrom, 0);
        // garbage in the middle ends the usable part there: nothing after it is trusted
        assert.strictEqual(TR.resumePoint(good + "garbage\n" + JSON.stringify(seg(20, 22, "x")) + "\n").count, 3);
        // the engine's own formatting (Python's json.dumps) reads the same
        const py = '{"start": 0.0, "end": 12.9, "text": "\\u042d\\u0442\\u043e"}\n{"start": 12.9, "end": 30.1, "text": "Алис пошла"}\n';
        assert.deepStrictEqual(TR.parseSegmentsJsonl(py).segments.map((s) => s.text), ["Это", "Алис пошла"]);
      });

      check("run: paragraphs break on a pause of six seconds or a paragraph past 75 seconds", () => {
        const g = (s) => TR.groupParagraphs(s).map((p) => [p.start, p.text]);
        assert.deepStrictEqual(g([seg(0, 5, "a"), seg(5, 10, "b"), seg(16, 20, "c")]), [[0, "a b"], [16, "c"]], "a gap of six seconds");
        assert.deepStrictEqual(g([seg(0, 5, "a"), seg(5, 10, "b"), seg(15.9, 20, "c")]), [[0, "a b c"]], "five and nine tenths is not a pause");
        assert.deepStrictEqual(g([seg(0, 40, "a"), seg(40, 75, "b"), seg(75, 80, "c")]), [[0, "a b c"]], "exactly 75 seconds still belongs");
        assert.deepStrictEqual(g([seg(0, 40, "a"), seg(40, 75, "b"), seg(75.1, 80, "c")]), [[0, "a b"], [75.1, "c"]]);
        assert.deepStrictEqual(g([seg(0, 5, " "), seg(5, 6, "  a   b ")]), [[5, "a b"]], "empty segments vanish, spaces collapse");
      });

      check("run: the transcript note matches the format of the existing note (fixture from a real session)", () => {
        const note = TR.buildTranscriptNote({
          segments: fixture.segments, recordingName: fixture.recording, recordedDate: fixture.recorded, durationSec: 8926, model: fixture.model, language: fixture.language,
        });
        assert.ok(note.startsWith(fixture.frontmatter + "\n\n" + fixture.title + "\n\n"), "frontmatter and title are identical");
        assert.ok(note.includes("\n\n" + fixture.intro.split(" (for example")[0] + ". Nothing in your notes has been changed from this text yet.\n\n"), "introduction");
        const paras = note.split("\n").filter((l) => l.startsWith("**["));
        assert.strictEqual(paras[0], fixture.firstParagraph, "the first paragraph is word for word the real one");
        assert.ok(paras[1].startsWith("**[00:01:11]** "));
        assert.ok(fixture.secondParagraphStart.startsWith(paras[1].slice(0, 100)), "the second starts like the real one");
        assert.ok(note.endsWith("\n") && !note.endsWith("\n\n"));
        // Session review reads it: stamps, bodies, and the source link names the note
        const SH = Lorebook.sessionHelpers;
        const read = SH.parseTranscript(note, 8926);
        assert.deepStrictEqual(read.map((p) => p.ts), ["00:00:00", "00:01:11"]);
        assert.strictEqual(read[0].text, fixture.firstParagraph.replace(/^\*\*\[00:00:00\]\*\* /, ""));
        assert.strictEqual(read[0].end, 71);
        assert.strictEqual(SH.sourceLink({ transcript: "2026-12-05 session transcript.md" }, { evidence: [{ start: 754 }] }), "([[2026-12-05 session transcript]] 00:12:34)");
      });

      check("run: the note header covers an in-world date, a detected language, odd file names and the corrections", () => {
        const base = { segments: [seg(0, 3, "Привет")], recordingName: "Voice 261205_224621.m4a", recordedDate: "2026-12-05", durationSec: 8926.4, model: "small", language: "ru" };
        const withDate = TR.buildTranscriptNote(Object.assign({ inWorldDate: "0680-05-22" }, base));
        assert.ok(withDate.includes("recorded: 2026-12-05\nin_world_date: 0680-05-22\nduration: 02:28:46\ntranscribed_with: faster-whisper small, Russian, local\nstatus: raw, not reviewed\n---"));
        assert.ok(!TR.buildTranscriptNote(base).includes("in_world_date"));
        assert.ok(TR.buildTranscriptNote(Object.assign({}, base, { language: "auto", detectedLanguage: "ru" })).includes("faster-whisper small, Russian (detected), local"));
        assert.ok(TR.buildTranscriptNote(Object.assign({}, base, { recordingName: "Сессия: часть #1.m4a" })).includes('recording: "Сессия: часть #1.m4a"'), "quoted when YAML needs it");
        assert.strictEqual(TR.yamlScalar("Voice 261205_224621.m4a"), "Voice 261205_224621.m4a");
        assert.strictEqual(TR.yamlScalar("true"), '"true"');
        const fixed = TR.buildTranscriptNote(Object.assign({}, base, { corrections: [{ from: "Кассандра", to: "Касандра", count: 4 }, { from: "Хелиан", to: "Хелион", count: 1 }] }));
        assert.ok(fixed.includes("(for example Касандра may appear as Кассандра, Хелион may appear as Хелиан)") && fixed.includes("5 names were already corrected"));
        assert.ok(TR.buildTranscriptNote(Object.assign({}, base, { recordedDate: "2026-12-05" })).includes("# Session recording, 5 December 2026: raw transcript"));
      });

      check("run: the recording date comes from the file name, else from the file's date minus its length", () => {
        assert.strictEqual(TR.guessRecordingDate("Voice 261205_224621.m4a", 0, 0), "2026-12-05");
        assert.strictEqual(TR.guessRecordingDate("Запись 2026-12-05 22.46.m4a", 0, 0), "2026-12-05");
        assert.strictEqual(TR.guessRecordingDate("session_20261205.mp3", 0, 0), "2026-12-05");
        const ended = new Date(2026, 11, 6, 1, 15).getTime();
        assert.strictEqual(TR.guessRecordingDate("recording.m4a", ended, 8926), "2026-12-05", "it ended after midnight but started the day before");
        assert.strictEqual(TR.guessRecordingDate("recording.m4a", ended, 0), "2026-12-06");
        assert.strictEqual(TR.safeNoteName("2026-12-05: session [transcript]?.md"), "2026-12-05 session transcript");
        assert.strictEqual(TR.safeNoteName("  ... "), "session transcript");
        assert.strictEqual(TR.defaultNoteName("2026-12-05"), "2026-12-05 session transcript");
        assert.strictEqual(TR.uniquePath((p) => p === "F/a.md" || p === "F/a 2.md", "F/", "a"), "F/a 3.md");
      });

      check("run: the engine's arguments are an array that survives spaces and Cyrillic, never a shell string", () => {
        const audio = "C:\\Users\\Ann Lee\\Downloads\\Запись сессии (1) \"финал\".m4a";
        const args = TR.buildTranscribeArgs({ scriptPath: "C:\\E x\\transcribe.py", audioPath: audio, outPath: "C:\\E x\\jobs\\1\\segments.jsonl", model: "medium", modelDir: "C:\\E x\\models\\medium", language: "ru", device: "auto", threads: 12, ffmpegPath: "D:\\Программы\\ffmpeg.exe", promptFile: "C:\\E x\\jobs\\1\\prompt.txt", resumeFrom: 13.2 });
        assert.ok(args.every((a) => typeof a === "string"));
        assert.strictEqual(args[args.indexOf("--audio") + 1], audio);
        assert.strictEqual(args[args.indexOf("--ffmpeg") + 1], "D:\\Программы\\ffmpeg.exe");
        assert.strictEqual(args[args.indexOf("--threads") + 1], "12");
        assert.strictEqual(args[args.indexOf("--resume-from") + 1], "13.2");
        assert.strictEqual(args[args.indexOf("--language") + 1], "ru");
        assert.ok(!args.some((a) => /^python|^py /.test(a)) && !args.some((a) => a !== "--audio" && a.includes("--audio")), "no argument holds a joined command");
        const bare = TR.buildTranscribeArgs({ scriptPath: "s.py", audioPath: "a.m4a", outPath: "o", model: "small", modelDir: "m", language: "auto", threads: 0, resumeFrom: 0 });
        assert.ok(!bare.includes("--ffmpeg") && !bare.includes("--prompt-file"));
        assert.strictEqual(bare[bare.indexOf("--threads") + 1], "4", "unknown thread count: four");
      });

      check("run: elapsed, speed and the time left", () => {
        const s = TR.progressStats({ totalSec: 8926, doneSec: 1000, resumeFrom: 0, wallSec: 4000, xrtHint: 1, elapsedBeforeSec: 600, runSec: 4100 });
        assert.strictEqual(s.xrt, 0.25);
        assert.strictEqual(s.measured, true);
        assert.strictEqual(Math.round(s.etaSec), (8926 - 1000) / 0.25);
        assert.strictEqual(s.elapsedSec, 4700);
        assert.strictEqual(Math.round(s.fraction * 100), 11);
        const early = TR.progressStats({ totalSec: 3600, doneSec: 30, resumeFrom: 0, wallSec: 2, xrtHint: 0.5 });
        assert.strictEqual(early.xrt, 0.5, "too early to trust: the last measurement is used");
        assert.strictEqual(early.measured, false);
        assert.strictEqual(TR.progressStats({ totalSec: 3600, doneSec: 0, wallSec: 0 }).etaSec, null);
        const resumed = TR.progressStats({ totalSec: 1000, doneSec: 600, resumeFrom: 500, wallSec: 100 });
        assert.strictEqual(resumed.xrt, 1, "speed counts only the audio of this run");
        assert.strictEqual(TR.formatDuration(3725), "1:02:05");
        assert.strictEqual(TR.formatDuration(125), "2:05");
        assert.strictEqual(TR.formatSpeed(0.26), "0.26\u00d7 real time");
        assert.strictEqual(TR.formatSpeed(0), "measuring");
      });
    }

    // ---------- Local transcription: a whole run with a fake engine ----------
    {
      const TR = Lorebook.transcribeHelpers;
      const ROOT = "C:\\Users\\Ann Lee\\AppData\\Local\\Lorebook\\transcribe";
      const seg = (start, end, text) => ({ start, end, text });
      const AUDIO = "C:\\Users\\Ann Lee\\Downloads\\Voice 261205_224621 запись.m4a";
      const norm = (p) => String(p).replace(/\\/g, "/");
      const argAfter = (args, flag) => args[args.indexOf(flag) + 1];

      // An installed engine in a memory file system, a fake engine process, and a fake vault.
      const setupRun = (script) => {
        const fsx = memFs();
        fsx.files.set(norm(ROOT) + "/engine.json", JSON.stringify({ installedAt: "2026-12-06T10:00:00Z", model: "medium", device: { device: "cpu", compute: "int8" } }));
        fsx.files.set(norm(ROOT) + "/venv/Scripts/python.exe", "x");
        fsx.files.set(norm(ROOT) + "/models/medium/model.bin", 200 * 1024 * 1024);
        fsx.files.set(norm(ROOT) + "/models/medium/config.json", "{}");
        fsx.files.set(norm(AUDIO), "audio bytes");
        const cp = fakeCp((cmd, args) => script(cmd, args, fsx));
        const deps = winDeps(cp, fsx);
        const created = [], folders = new Set(), notes = new Map();
        const vault = {
          adapter: { getBasePath: () => "C:\\Vault" },
          getMarkdownFiles: () => [],
          getAbstractFileByPath: (p) => (notes.has(p) || folders.has(p) ? { path: p } : null),
          createFolder: async (p) => { folders.add(p); },
          create: async (p, text) => { created.push(p); notes.set(p, text); return Object.assign(new TFile(p), { path: p }); },
          modify: async (f, text) => { notes.set(f.path, text); },
        };
        const plugin = { settings: { transcribe: { model: "medium", language: "ru", device: "auto", engineFolder: ROOT }, excludedFolders: ["01 - Campaigns/Session recordings"] }, app: { vault, metadataCache: { getFileCache: () => null, resolvedLinks: {} }, workspace: {} } };
        return { fsx, cp, deps, plugin, created, notes, vault, folders };
      };
      // The engine, as far as the plugin can tell: it appends finished segments to --out and prints JSON lines.
      const engine = (segments, { total = 100, hang = false, code = 0, skipDone = false } = {}) => (cmd, args, fsx) => {
        if (!args.includes("--audio")) return { code: 1 };
        const out = norm(argAfter(args, "--out"));
        const from = Number(argAfter(args, "--resume-from"));
        const todo = segments.filter((s) => s.start >= from);
        fsx.files.set(out, (fsx.files.get(out) || "") + todo.map((s) => JSON.stringify(s) + "\n").join(""));
        const lines = ['{"ev": "decoded", "total": ' + total + ', "decoder": "ffmpeg"}', '{"ev": "model", "device": "cpu", "compute": "int8", "threads": 12}', '{"ev": "language", "language": "ru", "probability": 1.0}'];
        let wall = 0;
        for (const s of todo) { wall += 10; lines.push(JSON.stringify({ ev: "seg", t: s.end, total, text: s.text, wall })); }
        if (!skipDone) lines.push('{"ev": "done", "segments": ' + todo.length + ', "total": ' + total + ', "wall": ' + wall + "}");
        return { out: lines, code, hang };
      };
      const SEGS = [seg(0, 20, "Кассандра пришла"), seg(20, 41, "Хелиан сказал Шаха нет"), seg(41, 60, "Всё"), seg(70, 100, "Конец")];

      await checkAsync("run: a full run spawns the venv python once, offline, with the script and the arguments as an array", async () => {
        const r = setupRun(engine(SEGS));
        const requests = [];
        const realFetch = globalThis.fetch, realReq = stub.requestUrl;
        globalThis.fetch = (...a) => { requests.push(a); throw new Error("no network"); };
        stub.requestUrl = async (...a) => { requests.push(a); throw new Error("no network"); };
        let out, events = [];
        try {
          out = await TR.transcribeRecording(r.plugin, { audioPath: AUDIO, language: "ru", model: "medium", glossaryTerms: ["Касандра Киаф", "Хелион"], nameList: [{ title: "Касандра Киаф" }], deps: r.deps, onProgress: (e) => events.push(e), meta: { noteName: "2026-12-05 session transcript", recordedDate: "2026-12-05" } });
        } finally { globalThis.fetch = realFetch; stub.requestUrl = realReq; }
        assert.strictEqual(out.status, "done", out.message);
        assert.deepStrictEqual(requests, [], "no network request of any kind while transcribing");
        assert.strictEqual(r.cp.calls.length, 1);
        const call = r.cp.calls[0];
        assert.strictEqual(call.cmd, ROOT + "\\venv\\Scripts\\python.exe");
        assert.strictEqual(call.args[0], ROOT + "\\transcribe.py");
        assert.ok(!call.opts.shell && call.opts.windowsHide === true);
        assert.strictEqual(argAfter(call.args, "--audio"), AUDIO, "the recording is read where it is");
        assert.strictEqual(argAfter(call.args, "--model-dir"), ROOT + "\\models\\medium");
        assert.strictEqual(argAfter(call.args, "--resume-from"), "0");
        assert.strictEqual(argAfter(call.args, "--threads"), "12");
        assert.strictEqual(call.opts.env.HF_HUB_OFFLINE, "1");
        assert.strictEqual(call.opts.env.TRANSFORMERS_OFFLINE, "1");
        assert.strictEqual(call.opts.env.PYTHONUTF8, "1");
        assert.strictEqual(call.opts.env.PYTHONIOENCODING, "utf-8");
        const prompt = r.fsx.files.get(norm(argAfter(call.args, "--prompt-file")));
        assert.ok(prompt.startsWith("Сессия настольной ролевой игры.") && prompt.includes("Касандра Киаф"));
        assert.ok(r.fsx.files.get(norm(ROOT) + "/transcribe.py").includes("local_files_only=True"), "the bundled script was written");
        assert.ok(events.some((e) => e.stage === "transcribing" && e.segments === 1 && e.text === "Кассандра пришла"));
        const last = events.filter((e) => e.stage === "transcribing").pop();
        assert.strictEqual(last.doneSec, 100);
        assert.ok(last.xrt > 0 && last.etaSec === 0);
        const state = JSON.parse(r.fsx.files.get(norm(ROOT) + "/engine.json"));
        assert.ok(state.lastSpeed && state.lastSpeed.xrt > 0 && state.lastSpeed.model === "medium", "the measured speed is kept for the next estimate");
        const job = TR.readJob(r.deps, TR.enginePaths(ROOT, "win32"), out.jobId);
        assert.deepStrictEqual([job.status, job.audioName, job.totalSec, job.audioInVault], ["done", "Voice 261205_224621 запись.m4a", 100, false]);
      });

      await checkAsync("run: the audio is never copied into the vault, and the note names the file only", async () => {
        const r = setupRun(engine(SEGS));
        const sess = TR.createSessionTranscription(r.plugin, { deps: r.deps });
        const done = await sess.start({ audioPath: AUDIO, language: "ru", model: "medium", noteName: "2026-12-05 session transcript", recordedDate: "2026-12-05" });
        assert.strictEqual(done.phase, "done", done.message);
        assert.deepStrictEqual(r.created, ["01 - Campaigns/Session recordings/2026-12-05 session transcript.md"], "only the note is created in the vault");
        assert.ok([...r.folders].includes("01 - Campaigns/Session recordings"));
        const note = r.notes.get(r.created[0]);
        assert.ok(note.includes("recording: Voice 261205_224621 запись.m4a") && !note.includes("Downloads") && !note.includes("C:\\"), "no path of the recording in the note");
        assert.ok(!Object.keys(r.vault).some((k) => /binary|copy|trash|rename/i.test(k)), "the fake vault offers no way to copy a file in, and the code asked for none");
        const sources = ["transcribe-run.js", "transcribe-setup.js", "transcribe-names.js", "transcribe-ui.js"].map((f) => { try { return read("src/" + f); } catch (e) { return ""; } }).join("\n");
        assert.ok(!/createBinary|modifyBinary|copyFile|writeBinary|vault\.copy|adapter\.copy|readBinary/.test(sources), "no audio copying in the code");
        // a recording that already sits in the vault is also read in place, by its vault path
        const inVault = TR.resolveAudioInput(r.plugin, "Audio/Voice.m4a", Object.assign({}, r.deps, { fs: Object.assign({}, r.deps.fs, { statSync: () => ({ size: 3 }) }) }));
        assert.strictEqual(inVault.ok, true);
        assert.deepStrictEqual([inVault.path, inVault.inVault, inVault.name], ["C:\\Vault\\Audio\\Voice.m4a", true, "Voice.m4a"]);
        assert.strictEqual(TR.resolveAudioInput(r.plugin, '"' + AUDIO + '"', r.deps).path, AUDIO, "quotes from Copy as path are dropped");
        assert.match(TR.resolveAudioInput(r.plugin, "D:\\nope.m4a", r.deps).message, /No file was found/);
        assert.match(TR.resolveAudioInput(r.plugin, "   ", r.deps).message, /Choose a recording/);
      });

      await checkAsync("run: the note is written into the sessions folder with the names corrected, and the original text is kept", async () => {
        const r = setupRun(engine(SEGS));
        r.plugin.app.vault.getMarkdownFiles = () => [Object.assign(new TFile("04 - Encyclopedia/Касандра Киаф.md"), { stat: { mtime: 1 } }), Object.assign(new TFile("04 - Encyclopedia/Хелион.md"), { stat: { mtime: 1 } }), Object.assign(new TFile("04 - Encyclopedia/Шах.md"), { stat: { mtime: 1 } })];
        r.plugin.app.metadataCache.getFileCache = () => ({ frontmatter: { type: "Encyclopedia", category: "Character" } });
        const sess = TR.createSessionTranscription(r.plugin, { deps: r.deps });
        const seen = [];
        sess.subscribe((s) => seen.push(s.phase));
        const done = await sess.start({ audioPath: AUDIO, language: "ru", model: "medium", noteName: "2026-12-05: session transcript", recordedDate: "2026-12-05", inWorldDate: "0680-05-22" });
        assert.strictEqual(done.phase, "done", done.message);
        assert.deepStrictEqual(seen.filter((p, i) => p !== seen[i - 1]), ["running", "done"]);
        const p = "01 - Campaigns/Session recordings/2026-12-05 session transcript.md";
        const note = r.notes.get(p);
        assert.ok(note.includes("**[00:00:00]** Касандра пришла Хелион сказал Шаха нет Всё"), note);
        assert.ok(note.includes("in_world_date: 0680-05-22") && note.includes("tags:\n  - session-transcript") && note.includes("status: raw, not reviewed"));
        assert.ok(note.includes("**[00:01:10]** Конец"), "a pause of ten seconds starts a paragraph");
        assert.strictEqual(done.result.count, 2);
        assert.deepStrictEqual(done.result.summary.map((x) => [x.from, x.to, x.count]), [["Кассандра", "Касандра", 1], ["Хелиан", "Хелион", 1]]);
        assert.strictEqual(sess.readSegments(done.jobId)[0].text, "Кассандра пришла", "the recognised text is kept in the job file");
        // switching one correction off rewrites the note from the recognised text
        await sess.rewriteNote(done.jobId, ["Хелиан>Хелион"]);
        const again = r.notes.get(p);
        assert.ok(again.includes("Касандра пришла Хелиан сказал") && !again.includes("Хелион"));
        assert.deepStrictEqual(sess.corrections(done.jobId).disabled, ["Хелиан>Хелион"]);
        // turned off in the dialog: nothing is corrected at all
        const r2 = setupRun(engine(SEGS));
        r2.plugin.app.vault.getMarkdownFiles = r.plugin.app.vault.getMarkdownFiles;
        r2.plugin.app.metadataCache.getFileCache = r.plugin.app.metadataCache.getFileCache;
        const s2 = TR.createSessionTranscription(r2.plugin, { deps: r2.deps });
        const d2 = await s2.start({ audioPath: AUDIO, language: "ru", model: "medium", correctNames: false, useVaultNames: false, recordedDate: "2026-12-05" });
        assert.ok(r2.notes.get(d2.result.path).includes("Кассандра пришла Хелиан"));
        assert.ok(!r2.fsx.files.has(norm(ROOT) + "/jobs/" + d2.jobId + "/prompt.txt"), "no glossary prompt when vault names are off");
        // a second note for the same day never overwrites the first
        const d3 = await TR.createSessionTranscription(r.plugin, { deps: r.deps }).start({ audioPath: AUDIO, language: "ru", model: "medium", noteName: "2026-12-05: session transcript", recordedDate: "2026-12-05" });
        assert.strictEqual(d3.result.path, "01 - Campaigns/Session recordings/2026-12-05 session transcript 2.md");
      });

      await checkAsync("run: Pause keeps the finished segments; continuing starts from the last one, in the same job", async () => {
        let round = 0;
        const first = engine(SEGS.slice(0, 2), { hang: true, skipDone: true });
        const r = setupRun((cmd, args, fsx) => (++round === 1 ? first(cmd, args, fsx) : engine(SEGS)(cmd, args, fsx)));
        const sess = TR.createSessionTranscription(r.plugin, { deps: r.deps });
        const running = sess.start({ audioPath: AUDIO, language: "ru", model: "medium", noteName: "n", recordedDate: "2026-12-05" });
        await new Promise((res) => setTimeout(res, 30));
        assert.strictEqual(sess.state.phase, "running");
        assert.strictEqual(sess.state.progress.doneSec, 41);
        sess.pause();
        const paused = await running;
        assert.strictEqual(paused.phase, "paused");
        assert.ok(r.cp.calls.some((c) => c.cmd === "taskkill"), "the process tree was killed");
        const jobId = paused.jobId;
        assert.strictEqual(TR.readJob(r.deps, TR.enginePaths(ROOT, "win32"), jobId).status, "paused");
        assert.strictEqual(sess.readSegments(jobId).length, 2);
        assert.deepStrictEqual(sess.listJobs().map((j) => [j.id, j.status]), [[jobId, "paused"]]);
        const resumed = await sess.resume(jobId);
        assert.strictEqual(resumed.phase, "done", resumed.message);
        assert.strictEqual(resumed.jobId, jobId, "same job");
        const second = r.cp.calls.filter((c) => c.cmd !== "taskkill")[1];
        assert.strictEqual(argAfter(second.args, "--resume-from"), "41", "carries on from the end of the last finished segment");
        assert.strictEqual(sess.readSegments(jobId).length, 4);
        assert.ok(r.notes.get(resumed.result.path).includes("**[00:00:00]** Кассандра пришла"));
      });

      await checkAsync("run: after a crash the half-written last line is cut off and the same recording continues its job", async () => {
        const r = setupRun(engine(SEGS));
        const paths = TR.enginePaths(ROOT, "win32");
        const fp = TR.fingerprint({ path: AUDIO, size: 11, mtimeMs: 0, model: "medium", language: "ru" });
        TR.writeJob(r.deps, paths, "20261206-100000-abcd", { fingerprint: fp, status: "running", createdAt: "2026-12-06T10:00:00Z", totalSec: 100, elapsedSec: 500 });
        const seg1 = JSON.stringify(seg(0, 20, "Кассандра пришла")) + "\n" + JSON.stringify(seg(20, 41, "Хелиан сказал Шаха нет")) + "\n";
        r.fsx.files.set(norm(ROOT) + "/jobs/20261206-100000-abcd/segments.jsonl", seg1 + '{"start": 41, "end": 6');
        const sess = TR.createSessionTranscription(r.plugin, { deps: r.deps });
        assert.strictEqual(sess.listJobs()[0].status, "interrupted", "a job that says running, with no run in this session, was interrupted");
        const done = await sess.start({ audioPath: AUDIO, language: "ru", model: "medium", noteName: "n", recordedDate: "2026-12-05" });
        assert.strictEqual(done.jobId, "20261206-100000-abcd", "found by the recording's identity");
        assert.strictEqual(argAfter(r.cp.calls[0].args, "--resume-from"), "41");
        assert.strictEqual(sess.readSegments(done.jobId).length, 4);
        assert.ok(TR.readJob(r.deps, paths, done.jobId).elapsedSec >= 500, "the time of the earlier run is kept");
        assert.strictEqual(r.fsx.files.get(norm(ROOT) + "/jobs/20261206-100000-abcd/segments.jsonl").includes('"end": 6'), false, "the cut line is gone");
      });

      await checkAsync("run: Cancel stops the engine, keeps the segments and reports it", async () => {
        const r = setupRun(engine(SEGS.slice(0, 1), { hang: true, skipDone: true }));
        const sess = TR.createSessionTranscription(r.plugin, { deps: r.deps });
        const running = sess.start({ audioPath: AUDIO, language: "ru", model: "medium", recordedDate: "2026-12-05" });
        await new Promise((res) => setTimeout(res, 30));
        sess.cancel();
        const end = await running;
        assert.strictEqual(end.phase, "cancelled");
        assert.match(end.message, /kept/);
        assert.strictEqual(sess.readSegments(end.jobId).length, 1);
        assert.strictEqual(r.created.length, 0, "no note from a cancelled run");
        assert.strictEqual(sess.discard(end.jobId), true);
        assert.deepStrictEqual(sess.listJobs(), []);
      });

      await checkAsync("run: problems before and during a run are readable", async () => {
        const none = setupRun(engine(SEGS));
        none.fsx.files.delete(norm(ROOT) + "/models/medium/model.bin");
        await assert.rejects(() => TR.transcribeRecording(none.plugin, { audioPath: AUDIO, deps: none.deps }), /medium speech model is not downloaded/);
        const gone = setupRun(engine(SEGS));
        gone.fsx.files.delete(norm(ROOT) + "/engine.json");
        await assert.rejects(() => TR.transcribeRecording(gone.plugin, { audioPath: AUDIO, deps: gone.deps }), /engine is not installed/);
        const missing = setupRun(engine(SEGS));
        await assert.rejects(() => TR.transcribeRecording(missing.plugin, { audioPath: "C:\\nope\\x.m4a", deps: missing.deps }), /No file was found/);
        const bad = setupRun(() => ({ code: 2, out: ['{"ev": "error", "message": "The recording was not found", "kind": "missing"}'], err: ["Traceback (most recent call last):", '  File "transcribe.py", line 9', "MemoryError"] }));
        const out = await TR.transcribeRecording(bad.plugin, { audioPath: AUDIO, deps: bad.deps });
        assert.strictEqual(out.status, "failed");
        assert.ok(!/Traceback/.test(out.message), out.message);
        assert.ok(/Traceback/.test(out.details), "Copy details keeps the output");
        assert.match(TR.friendlyRunError(["MemoryError"], null), /ran out of memory/);
        assert.match(TR.friendlyRunError(["Error opening input: Invalid data found when processing input"], null), /ffmpeg could not read/);
        assert.match(TR.friendlyRunError([], { errorKind: "locked", message: "already being transcribed by process 4" }), /already being transcribed/);
        const sess = TR.createSessionTranscription(bad.plugin, { deps: bad.deps });
        const failed = await sess.start({ audioPath: AUDIO, language: "ru", model: "medium", recordedDate: "2026-12-05" });
        assert.strictEqual(failed.phase, "failed");
        assert.ok(failed.message && failed.details);
      });

      check("run: transcription code has no network call of its own, and the engine script is offline unless downloading", () => {
        const code = ["transcribe-run.js", "transcribe-names.js"].map((f) => read("src/" + f)).join("\n");
        assert.ok(!/requestUrl|fetch\(|XMLHttpRequest|WebSocket|https?:\/\//.test(code), "no network in the run and names code");
        const { TRANSCRIBE_PY } = require(path.join(__dirname, "..", "src", "transcribe-script.js"));
        const download = TRANSCRIBE_PY.slice(TRANSCRIBE_PY.indexOf("def cmd_download"), TRANSCRIBE_PY.indexOf("def pick_device"));
        const rest = TRANSCRIBE_PY.replace(download, "");
        assert.ok(download.includes("snapshot_download") && !rest.includes("snapshot_download"), "only the download mode can reach the hub");
        assert.ok(/def cmd_transcribe[\s\S]*?run_transcribe/.test(rest) && /def run_transcribe\(a\):\n    offline\(\)/.test(rest), "a run switches the hub offline before anything else");
        assert.ok(/def cmd_selftest\(a\):\n    offline\(\)/.test(rest) && /def cmd_probe\(a\):\n    offline\(\)/.test(rest));
      });

      // ---------- Local transcription: the windows and settings, drawn into a small fake DOM ----------
      const UI = Lorebook.transcribeUiHelpers;
      class El {
        constructor(tag) { this.tag = tag || "div"; this.children = []; this.cls = new Set(); this.attrs = {}; this.handlers = {}; this.style = {}; this.text = ""; this.isConnected = true; this.value = ""; this.checked = false; this.disabled = false; }
        get textContent() { return this.text + this.children.map((c) => c.textContent).join(" "); }
        createEl(tag, o) { o = o || {}; const e = new El(tag); if (o.cls) String(o.cls).split(/\s+/).filter(Boolean).forEach((c) => e.cls.add(c)); if (o.text) e.text = o.text; if (o.attr) Object.assign(e.attrs, o.attr); this.children.push(e); return e; }
        createDiv(o) { return this.createEl("div", o); }
        createSpan(o) { return this.createEl("span", o); }
        empty() { this.children = []; this.text = ""; }
        addClass(c) { this.cls.add(c); } removeClass(c) { this.cls.delete(c); }
        toggleClass(c, on) { if (on) this.cls.add(c); else this.cls.delete(c); }
        setText(t) { this.text = t; }
        setAttribute(k, v) { this.attrs[k] = v; }
        append(...n) { for (const x of n) this.children.push(x); }
        addEventListener(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); }
        click() { for (const fn of this.handlers.click || []) fn({}); }
        remove() { this.removed = true; }
        all(pred, out) { out = out || []; if (pred(this)) out.push(this); for (const c of this.children) c.all(pred, out); return out; }
        byText(re) { return this.all((e) => e.tag === "button" && re.test(e.text)); }
      }
      // A Setting that really builds its controls, so the callbacks run.
      class RichSetting {
        constructor(el) { this.el = el.createDiv({ cls: "setting-item" }); this.descEl = this.el.createDiv({ cls: "setting-item-description" }); this.parts = { name: "", desc: "", buttons: [], texts: [], dropdowns: [], toggles: [] }; RichSetting.all.push(this); }
        setName(n) { this.parts.name = n; return this; }
        setDesc(d) { this.parts.desc = d; this.descEl.text = d; return this; }
        addText(cb) { const t = { inputEl: new El("input"), setPlaceholder() { return t; }, setValue(v) { t.value = v; return t; }, onChange(f) { t.change = f; return t; } }; this.parts.texts.push(t); cb(t); return this; }
        addToggle(cb) { const t = { setValue(v) { t.value = v; return t; }, onChange(f) { t.change = f; return t; } }; this.parts.toggles.push(t); cb(t); return this; }
        addDropdown(cb) { const d = { options: [], addOption(v, l) { d.options.push([v, l]); return d; }, setValue(v) { d.value = v; return d; }, onChange(f) { d.change = f; return d; } }; this.parts.dropdowns.push(d); cb(d); return this; }
        addButton(cb) { const b = { label: "", setButtonText(t) { b.label = t; return b; }, setCta() { return b; }, setWarning() { return b; }, setDisabled(v) { b.disabled = v; return b; }, onClick(f) { b.click = f; return b; } }; this.parts.buttons.push(b); cb(b); return this; }
      }
      RichSetting.all = [];
      class RichModal { constructor(app) { this.app = app; this.titleEl = new El(); this.contentEl = new El(); } open() { this.onOpen(); this.isOpen = true; } close() { if (this.onClose) this.onClose(); this.isOpen = false; } }
      const withDom = async (fn) => {
        const saved = { Setting: stub.Setting, Modal: stub.Modal, Platform: stub.Platform, document: globalThis.document, navigator: globalThis.navigator };
        stub.Setting = RichSetting; stub.Modal = RichModal;
        globalThis.document = { createElement: (t) => new El(t), documentElement: new El() };
        RichSetting.all.length = 0;
        try { return await fn(); } finally { Object.assign(stub, { Setting: saved.Setting, Modal: saved.Modal, Platform: saved.Platform }); globalThis.document = saved.document; }
      };
      const fakeEnv = (over) => Object.assign({
        platform: "win32", python: { ok: true, chosen: { text: "3.12.4", label: "py -3.12", command: "py", args: ["-3.12"], version: [3, 12, 4], exe: "C:\\P\\python.exe" }, found: [], problem: "" },
        ffmpeg: { ok: false, version: "", source: "none", path: "" }, gpu: { ok: true, name: "NVIDIA GeForce RTX 3060", driver: "551.23", memoryMiB: 12288 },
        disk: { folder: "C:\\E", freeBytes: 200 * 1024 ** 3 }, cpu: { threads: 12 },
      }, over || {});
      const uiPlugin = (extra) => {
        const commands = [], bar = [], registered = [];
        const tmp = path.join(require("os").tmpdir(), "lorebook-ui-test-" + process.pid);
        const plugin = Object.assign({
          settings: { transcribe: TR.cleanSettings({ engineFolder: tmp }), excludedFolders: ["01 - Campaigns/Session recordings"] },
          saveSettings: async () => {}, hubCommands: new Map(),
          addCommand: (c) => { commands.push(c); plugin.hubCommands.set(c.id, c); },
          addStatusBarItem: () => { const e = new El("div"); bar.push(e); return e; },
          register: (fn) => registered.push(fn),
          app: { vault: { adapter: { getBasePath: () => path.join(path.parse(require("os").tmpdir()).root, "Vault") }, getMarkdownFiles: () => [], getAbstractFileByPath: () => null, createFolder: async () => {}, create: async () => ({}) }, metadataCache: { getFileCache: () => null, resolvedLinks: {} }, workspace: {} },
        }, extra || {});
        return { plugin, commands, bar, registered, tmp };
      };

      await checkAsync("window: on a phone the settings only explain, and no command or controls appear", async () => withDom(async () => {
        stub.Platform = { isDesktopApp: false, isMobile: true };
        const { plugin, commands, bar } = uiPlugin();
        TR.azurTranscribe(plugin);
        assert.deepStrictEqual(commands, [], "no command on mobile");
        assert.deepStrictEqual(bar, [], "no status bar item on mobile");
        assert.ok(plugin.sessionTranscription && plugin.sessionTranscription.available() === false);
        assert.strictEqual(typeof plugin.sessionTranscription.buildNote, "function", "the note helpers exist everywhere");
        const box = new El();
        UI.settings(plugin, box, () => {});
        assert.match(box.textContent, /needs the desktop app/);
        assert.strictEqual(RichSetting.all.length, 0, "no controls");
        assert.strictEqual(box.all((e) => e.tag === "button").length, 0);
      }));

      await checkAsync("window: the settings section on the desktop shows status, environment and the install button", async () => withDom(async () => {
        const { plugin, commands, bar } = uiPlugin();
        stub.Platform = { isDesktopApp: true, isMobile: false };
        TR.azurTranscribe(plugin);
        assert.deepStrictEqual(commands.map((c) => [c.id, c.name]), [["transcribe-recording", "Transcribe a recording\u2026"]]);
        assert.strictEqual(bar.length, 1);
        assert.ok(bar[0].cls.has("is-hidden"), "hidden until a job exists");
        const box = new El();
        UI.settings(plugin, box, () => {});
        assert.match(box.textContent, /Not installed/);
        assert.match(box.textContent, /never leaves it/);
        assert.match(box.textContent, /pypi\.org/);
        assert.match(box.textContent, /huggingface\.co/);
        assert.match(box.textContent, /Press Check this computer/);
        const names = RichSetting.all.map((s) => s.parts.name);
        for (const n of ["Check this computer", "Engine folder", "Speech model", "Language", "Compute device", "Install"]) assert.ok(names.includes(n), "missing " + n + ": " + names.join("|"));
        const model = RichSetting.all.find((s) => s.parts.name === "Speech model").parts.dropdowns[0];
        assert.deepStrictEqual(model.options.map((o) => o[0]), ["small", "medium", "large-v3"]);
        assert.ok(model.options.find((o) => o[0] === "large-v3")[1].includes("3 GB") && model.options.find((o) => o[0] === "small")[1].includes("0.5 GB"));
        const lang = RichSetting.all.find((s) => s.parts.name === "Language").parts.dropdowns[0];
        assert.deepStrictEqual([lang.value, lang.options.map((o) => o[0])], ["ru", ["ru", "en", "auto"]]);
        const folder = RichSetting.all.find((s) => s.parts.name === "Engine folder");
        assert.ok(folder.parts.buttons.some((b) => b.label === "Open folder"), "Open folder");
        assert.ok(folder.parts.desc.includes(plugin.settings.transcribe.engineFolder));
        // the folder may be changed, but not into the vault
        const fsRoot = path.parse(require("os").tmpdir()).root;
        await folder.parts.texts[0].change(path.join(fsRoot, "Vault", "engine"));
        assert.strictEqual(plugin.settings.transcribe.engineFolder, uiPlugin().tmp, "a folder inside the vault is refused");
        assert.ok(Notice.log.some((m) => /outside the vault/.test(m)));
        const elsewhere = path.join(fsRoot, "Engines", "Lorebook");
        await folder.parts.texts[0].change(elsewhere);
        assert.strictEqual(plugin.settings.transcribe.engineFolder, elsewhere);
        await model.change("large-v3");
        assert.strictEqual(plugin.settings.transcribe.model, "large-v3");
      }));

      await checkAsync("window: the plan window lists the steps, sizes and hosts, and cannot install without Python", async () => withDom(async () => {
        const { plugin } = uiPlugin();
        stub.Platform = { isDesktopApp: true, isMobile: false };
        const m = UI.planModal(plugin, fakeEnv(), { model: "medium" });
        m.open();
        const text = m.contentEl.textContent;
        for (const part of ["Create a private Python environment", "Install the speech libraries", "Download the medium speech model", "1.5 GB", "pypi.org", "huggingface.co", "audio never leaves this computer", "outside the vault", "Check that it works", "ffmpeg was not found", "NVIDIA GeForce RTX 3060"]) assert.ok(text.includes(part), "plan lacks: " + part);
        const install = m.contentEl.byText(/^Install$/)[0];
        assert.ok(install && install.disabled === false);
        assert.ok(m.contentEl.byText(/^Cancel$/).length === 1 && m.contentEl.byText(/Copy this plan/).length === 1);
        const noPython = UI.planModal(plugin, fakeEnv({ python: { ok: false, chosen: null, found: [], problem: "No Python was found. Install Python 3.12 from python.org." } }), {});
        noPython.open();
        assert.ok(noPython.contentEl.textContent.includes("No Python was found"));
        assert.strictEqual(noPython.contentEl.byText(/^Install$/)[0].disabled, true);
      }));

      await checkAsync("window: the transcribe window asks for the install first, then runs, shows progress and offers the note", async () => withDom(async () => {
        const r = setupRun(engine(SEGS));
        stub.Platform = { isDesktopApp: true, isMobile: false };
        const { plugin, commands, bar } = uiPlugin({ transcribeDeps: r.deps });
        plugin.settings.transcribe.engineFolder = ROOT;
        plugin.app = r.plugin.app;
        // not installed: a clear way forward and no form
        const empty = setupRun(engine(SEGS));
        empty.fsx.files.clear();
        const pe = uiPlugin({ transcribeDeps: empty.deps });
        pe.plugin.settings.transcribe.engineFolder = ROOT;
        TR.azurTranscribe(pe.plugin);
        const m0 = UI.transcribeModal(pe.plugin);
        m0.open();
        assert.ok(m0.contentEl.textContent.includes("not installed yet") && m0.contentEl.byText(/Open settings/).length === 1);
        assert.strictEqual(m0.contentEl.byText(/^Start$/).length, 0);
        // installed
        TR.azurTranscribe(plugin);
        const m = UI.transcribeModal(plugin);
        m.open();
        const names = RichSetting.all.map((s) => s.parts.name);
        for (const n of ["Recording", "Note name", "Date of the session", "In-world date (optional)", "Model and language", "Use vault names to help recognition", "Correct names afterwards"]) assert.ok(names.includes(n), "form lacks " + n + " in: " + m.contentEl.textContent.slice(0, 300));
        const start = m.contentEl.byText(/^Start$/)[0];
        assert.strictEqual(start.disabled, true, "Start waits for a recording");
        const rec = RichSetting.all.find((s) => s.parts.name === "Recording");
        rec.parts.texts[0].change(AUDIO);
        assert.ok(m.contentEl.textContent.includes("read where it is; never copied into the vault"));
        assert.strictEqual(m.contentEl.byText(/^Start$/)[0].disabled, false);
        const nameBox = RichSetting.all.find((s) => s.parts.name === "Note name").parts.texts[0];
        assert.strictEqual(nameBox.value, "2026-12-05 session transcript", "the date comes from the file name");
        const toggles = RichSetting.all.filter((s) => /vault names|Correct names/.test(s.parts.name));
        assert.deepStrictEqual(toggles.map((t) => t.parts.toggles[0].value), [true, true], "both on by default");
        const seen = [];
        plugin.sessionTranscription.subscribe((s) => seen.push(s.phase));
        const pending = new Promise((res) => plugin.sessionTranscription.subscribe((s) => { if (s.phase === "done") res(); }));
        m.contentEl.byText(/^Start$/)[0].click();
        await pending;
        assert.ok(seen.includes("running") && seen.includes("done"));
        assert.ok(m.contentEl.textContent.includes("The transcript is ready: 01 - Campaigns/Session recordings/2026-12-05 session transcript.md"));
        for (const label of [/Open transcript/, /Open Session review/, /Transcribe another/]) assert.strictEqual(m.contentEl.byText(label).length, 1);
        assert.ok(!bar[0].cls.has("is-hidden") && /Transcript ready/.test(bar[0].children[0].text || bar[0].textContent), "the status bar shows the end");
        assert.ok(Notice.log.some((n) => /transcript ready/.test(n)));
        // starting the window again while a job runs shows progress, not the form
        m.close();
        plugin.sessionTranscription.reset();
        assert.ok(bar[0].cls.has("is-hidden"));
      }));

      await checkAsync("window: a running job shows elapsed, speed, time left, Pause and Cancel, and the status bar follows it", async () => withDom(async () => {
        const r = setupRun(engine(SEGS.slice(0, 2), { hang: true, skipDone: true }));
        stub.Platform = { isDesktopApp: true, isMobile: false };
        const { plugin, bar } = uiPlugin({ transcribeDeps: r.deps });
        plugin.settings.transcribe.engineFolder = ROOT;
        plugin.app = r.plugin.app;
        TR.azurTranscribe(plugin);
        const running = plugin.sessionTranscription.start({ audioPath: AUDIO, language: "ru", model: "medium", noteName: "n", recordedDate: "2026-12-05" });
        await new Promise((res) => setTimeout(res, 40));
        const m = UI.transcribeModal(plugin);
        m.open();
        const text = m.contentEl.textContent;
        assert.match(text, /41% of the recording/);
        assert.match(text, /Audio 0:41 of 1:40/);
        assert.match(text, /elapsed/);
        assert.match(text, /speed 2\.05\u00d7 real time/);
        assert.match(text, /left/);
        assert.match(text, /Хелиан сказал Шаха нет/);
        assert.ok(m.contentEl.byText(/^Pause$/).length === 1 && m.contentEl.byText(/^Cancel$/).length === 1);
        assert.match(bar[0].textContent, /Transcribing 41%/);
        assert.ok(!bar[0].cls.has("is-hidden"));
        m.contentEl.byText(/^Pause$/)[0].click();
        await running;
        assert.match(bar[0].textContent, /Transcription paused/);
        assert.ok(m.contentEl.byText(/^Continue$/).length === 1 && /Paused/.test(m.contentEl.textContent), "the window turns into the paused view");
        m.close();
        // the plugin unloading stops a running job
        plugin.sessionTranscription.reset();
      }));

      check("window: hub item, command and styles are in place", () => {
        assert.ok(read("src/menu.js").includes('id: "transcribe-recording"'));
        assert.ok(/try \{ transcribeUi\.azurTranscribe\(this\); \} catch/.test(read("src/plugin.js")));
        assert.ok(read("src/settings.js").includes("azurTranscribeSettings(plugin, section(transcribeUi.SECTION)"));
        assert.strictEqual(JSON.parse(read("manifest.json")).isDesktopOnly, false, "the mobile build stays enabled");
        const css = read("styles.css");
        for (const sel of [".azur-tr-bar", ".azur-tr-env", ":root.lorebook-v2 body[class*=\"lb2-\"] :is(.azur-tr, .azur-tr-modal)"]) assert.ok(css.includes(sel), "styles lack " + sel);
        for (const f of ["styles/transcribe.css", "styles/v2-transcribe.css"]) assert.ok(!/display:\s*grid/.test(read(f)), f + " uses grid");
        assert.ok(!/^[^/\n]*\{[^}]*#[0-9a-fA-F]{3,6}/m.test(read("styles/transcribe.css")), "classic rules are token-driven: no hard-coded colours");
        const ui = read("src/transcribe-ui.js");
        assert.ok(!/requestUrl|fetch\(|XMLHttpRequest/.test(ui), "the windows make no request");
        assert.ok(!/^(const|let|var) \w+ = require\("(fs|os|path|child_process|electron)"\)/m.test(ui));
      });
    }

  }

  check("Continuity desk decisions live in their own file, apart from data.json", () => {
    const storage = require(path.join(__dirname, "..", "src", "settings-storage.js"));
    const parts = storage.splitSettings({ continuityAcked: ["ties|a|b"], continuityLive: true, worldName: "x" });
    assert.deepStrictEqual(parts["continuity.json"], { continuityAcked: ["ties|a|b"] });
    assert.deepStrictEqual(parts["data.json"], { continuityLive: true, worldName: "x" });
  });

  console.log(`\n${passed} checks passed` + (process.exitCode ? ", with failures" : ""));
})().catch((e) => {
  console.error("smoke test crashed:", e);
  process.exit(1);
});

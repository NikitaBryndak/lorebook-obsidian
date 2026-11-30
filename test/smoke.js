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
      out[key].push(m[1].replace(/^"(.*)"$/, "$1"));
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

const stub = { Plugin, Modal, FuzzySuggestModal, Setting, PluginSettingTab, Notice, TFile, MarkdownView, requestUrl, setIcon, parseYaml };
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
  return {
    tfiles,
    files,
    vault: {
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
    assert.deepStrictEqual(p1.settings.excludedFolders, ["00 - Theme demo"]);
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

  // family ties: the Record sentence carries the details kept in tie_details, or written after a link in an older note
  const tieNote = ["---", "type: Encyclopedia", "category: Character", "parents:", '  - "[[Corvin]]"', '  - "[[Liora]]"',
    "spouses:", '  - "[[Dov Fenn]]"', '  - "[[Old Flame]] m. 0100"', "tie_details:", '  - "[[Corvin]]: adopted"', '  - "[[Dov Fenn]]: m. 0875, d. 0890"', "---", "# Tamsin", ""].join("\n");
  const appTie = makeApp({ "Tamsin.md": tieNote });
  const pTie = new Lorebook(appTie);
  await pTie.loadSettings();
  await pTie.refresh(appTie.tfiles["Tamsin.md"], false);
  check("Record: family sentences carry the tie details", () => {
    const text = appTie.files["Tamsin.md"];
    assert.ok(text.includes("> - Tamsin has as parents [[Corvin]] (adopted) and [[Liora]]."), text);
    assert.ok(text.includes("> - Tamsin is married to [[Dov Fenn]] (m. 0875, d. 0890) and [[Old Flame]] (m. 0100)."), text);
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
  check("excluded folders are kept", () => assert.deepStrictEqual(p2.settings.excludedFolders, ["Drafts/"]));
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
  check("parseWorldDate reads YYYY-MM-DD and rejects bad dates", () => {
    assert.strictEqual(typeof V.parseWorldDate, "function");
    const d = V.parseWorldDate("1204-05-15");
    assert.ok(d && d.year === 1204 && d.month === 5 && d.day === 15, "date not parsed");
    assert.strictEqual(V.parseWorldDate("1204-13-01"), null);
  });
  check("parseRankTable reads a Ranks table", () => {
    assert.strictEqual(typeof V.parseRankTable, "function");
    const ranks = V.parseRankTable(["### Ranks", "", "| Rank | Number of Members |", "| --- | --- |", "| Captain | 3 |", "| Sailor | 40 |", ""].join("\n"));
    assert.deepStrictEqual(ranks.map((r) => [r.rank, r.count]), [["Captain", 3], ["Sailor", 40]]);
  });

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
  const customApp = makeApp({ [customPath]: "---\ntype: Tradition\ncategory: Rite\n---\n# Litany\n" });
  const customPlugin = new Lorebook(customApp);
  customPlugin._data = { entryTypes: ["Encyclopedia", "Location"], entryTemplates: [
    { type: "Tradition", category: "Rite", folder: "Scriptorium", fields: [{ key: "rubric", label: "Rubric", kind: "text" }], body: "## Liturgy" },
  ] };
  await customPlugin.loadSettings();
  await customPlugin.refresh(customApp.tfiles[customPath], false);
  check("notes of a custom template type participate in Record generation", () =>
    assert.match(customApp.files[customPath], /Litany is a rite\./));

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

  check("Live Preview: the cover floats beside the Argumentum, with a setting to turn it off", () => {
    const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
    assert.ok(/is-live-preview:not\(\.azur-cover-landscape\) \.cm-content > \.cm-line\.HyperMD-header-1 \+ \.cm-line:has\(> \.image-embed\)\s*\{\s*float: right;/.test(css), "float rule");
    assert.ok(/body:not\(\.azur-lp-no-float\)/.test(css), "opt-out class");
    const js = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
    assert.ok(/livePreviewCover: true/.test(js) && /azur-lp-no-float/.test(js), "setting and class");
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
  check("world graph: the shortest chain between two entries, filters and search", () => {
    const W = Lorebook.worldGraphHelpers;
    const g = W.buildWorldGraph(wgEntries(), wgResolve);
    const path = W.shortestPath(g, "Daiyta.md", "Many-Faced.md");
    assert.deepStrictEqual(path.nodes, ["Daiyta.md", "Shah.md", "Fulcrum.md", "Many-Faced.md"]);
    assert.strictEqual(path.edges.length, 3);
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
    assert.strictEqual(board.nodes.filter((n) => n.type === "file").length, 3);
    assert.strictEqual(board.edges.length, 2);
    assert.ok(board.edges.every((e) => e.color && e.label));
    const ids = new Set(board.nodes.map((n) => n.id));
    assert.ok(board.edges.every((e) => ids.has(e.fromNode) && ids.has(e.toNode)));
    JSON.stringify(board);
  });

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

  // The look is optional: every selector of the look part of styles.css carries the zero-specificity gate.
  check("styles.css: the look is gated so it can be switched off", () => {
    const G = require("../scripts/gate-look.js");
    assert.strictEqual(G.gateSelector(".foo .bar"), ":where(:root:not(.lorebook-plain)) .foo .bar");
    assert.strictEqual(G.gateSelector("body.theme-dark"), ":where(:root:not(.lorebook-plain)) body.theme-dark");
    assert.strictEqual(G.gateSelector(":root"), ":root:where(:not(.lorebook-plain))");
    assert.strictEqual(G.gateSelector("html::before"), "html:where(:not(.lorebook-plain))::before");
    const once = G.gateSelector(".foo");
    assert.strictEqual(G.gateSelector(once), once, "idempotent");
    const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8").replace(/\r\n/g, "\n");
    assert.strictEqual(G.transform(css), css, "styles.css is out of date: run node scripts/gate-look.js");
  });

  console.log(`\n${passed} checks passed` + (process.exitCode ? ", with failures" : ""));
})().catch((e) => {
  console.error("smoke test crashed:", e);
  process.exit(1);
});

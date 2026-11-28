/*
 * Smoke test for main.js. Run with: node plugin/smoke.js
 *
 * It replaces require("obsidian") with a small stub, loads the plugin, and checks
 * the parts that do not need a real Obsidian window: loading, settings handling,
 * and the Record block writer (through plugin.refresh) with default and custom settings.
 * It does not test anything that draws in the page.
 */
const Module = require("module");
const path = require("path");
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

const stub = { Plugin, Modal, Setting, PluginSettingTab, Notice, TFile, MarkdownView, requestUrl, setIcon, parseYaml };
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
  const Lorebook = require(path.join(__dirname, "main.js"));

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
    assert.deepStrictEqual(p1.settings.entryTypes, ["Encyclopedia", "Location"]);
    assert.deepStrictEqual(p1.settings.excludedFolders, ["00 - Theme demo"]);
    assert.strictEqual(p1.settings.months.length, 12);
    assert.strictEqual(p1.settings.monthsEnabled, true);
    assert.deepStrictEqual(p1.settings.dateKeys, ["start", "end"]);
    assert.deepStrictEqual(p1.settings.extraRelations, {});
    assert.deepStrictEqual(p1.settings.entryFolders, { Encyclopedia: "04 - Encyclopedia", Location: "03 - Atlas" });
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

  console.log(`\n${passed} checks passed` + (process.exitCode ? ", with failures" : ""));
})().catch((e) => {
  console.error("smoke test crashed:", e);
  process.exit(1);
});

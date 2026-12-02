#!/usr/bin/env node
/*
 * A development copy of Lorebook for testing in a vault that installs the released one through BRAT.
 *
 *   node scripts/dev-plugin.js on        install "Lorebook (dev)" from this repo, turn it on and the released one off
 *   node scripts/dev-plugin.js sync      build the source and copy the plugin files into the dev copy
 *   node scripts/dev-plugin.js off       turn the dev copy off and the released one back on; the settings made while
 *                                        testing are copied back (device data stays with its own installation)
 *   node scripts/dev-plugin.js status    say which one is on
 *
 * The dev copy has its own folder and id (lorebook-dev), so BRAT, which updates the released plugin at startup, never
 * touches it. Only one of the two can be on at a time: they would both add the same commands and views. Reload
 * Obsidian after "on" and "off" (command palette: Reload app without saving). Choose the vault with --vault <path>
 * or the LOREBOOK_VAULT environment variable.
 */
const fs = require("fs");
const path = require("path");
const { build } = require("./build");
const { splitSettings } = require("../src/settings-storage");

const NATIVE = "lorebook";
const DEV = "lorebook-dev";
const repo = path.join(__dirname, "..");
const args = process.argv.slice(2);
const cmd = args[0];
const vi = args.indexOf("--vault");
const vault = (vi >= 0 && args[vi + 1]) || process.env.LOREBOOK_VAULT || "G:/My Drive/00_Obsidian/Main/04 - Projects/01 - Azur";
const plugins = path.join(vault, ".obsidian", "plugins");
const listFile = path.join(vault, ".obsidian", "community-plugins.json");
const devDir = path.join(plugins, DEV);
const nativeDir = path.join(plugins, NATIVE);
const devData = path.join(devDir, "data.json");
const nativeData = path.join(nativeDir, "data.json");

const readList = () => JSON.parse(fs.readFileSync(listFile, "utf8"));
const writeList = (l) => fs.writeFileSync(listFile, JSON.stringify(l, null, 2) + "\n");
const copy = (name) => fs.copyFileSync(path.join(repo, name), path.join(devDir, name));
const readSettings = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeSettings = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

function install() {
  build();
  fs.mkdirSync(devDir, { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(repo, "manifest.json"), "utf8"));
  m.id = DEV;
  m.name = "Lorebook (dev)";
  m.version = m.version + "-dev";
  fs.writeFileSync(path.join(devDir, "manifest.json"), JSON.stringify(m, null, 2) + "\n");
  copy("main.js");
  copy("styles.css");
}

function status() {
  const l = readList();
  console.log("vault: " + vault);
  console.log("released Lorebook (" + NATIVE + "): " + (l.includes(NATIVE) ? "on" : "off") + (fs.existsSync(nativeDir) ? "" : " (not installed)"));
  console.log("dev Lorebook (" + DEV + "): " + (l.includes(DEV) ? "on" : "off") + (fs.existsSync(devDir) ? "" : " (not installed)"));
}

if (!fs.existsSync(listFile)) { console.error("No community-plugins.json in " + vault); process.exit(1); }

if (cmd === "on") {
  install();
  if (!fs.existsSync(devData) && fs.existsSync(nativeData)) {
    writeSettings(devData, splitSettings(readSettings(nativeData))["data.json"]);
  }
  const l = readList().filter((id) => id !== NATIVE && id !== DEV);
  l.push(DEV);
  writeList(l);
  console.log("Dev copy installed and on; the released one is off. Reload Obsidian.");
} else if (cmd === "sync") {
  if (!fs.existsSync(devDir)) { console.error("The dev copy is not installed; run: node scripts/dev-plugin.js on"); process.exit(1); }
  build();
  copy("main.js");
  copy("styles.css");
  console.log("Synced main.js and styles.css. Reload Obsidian.");
} else if (cmd === "off") {
  if (fs.existsSync(devData) && fs.existsSync(nativeDir)) {
    const shared = splitSettings(readSettings(devData))["data.json"];
    const native = fs.existsSync(nativeData) ? readSettings(nativeData) : {};
    // Keep values that still belong to the released installation's local settings.
    const local = splitSettings(native);
    delete local["data.json"];
    if (fs.existsSync(nativeData)) fs.copyFileSync(nativeData, nativeData + ".before-dev");
    writeSettings(nativeData, Object.assign({}, ...Object.values(local), shared));
  }
  const l = readList().filter((id) => id !== DEV && id !== NATIVE);
  if (fs.existsSync(nativeDir)) l.push(NATIVE);
  writeList(l);
  console.log("Dev copy off; the released one is on again with the shared settings from testing. Reload Obsidian.");
} else if (cmd === "status") {
  status();
} else {
  console.log("Usage: node scripts/dev-plugin.js on | sync | off | status [--vault <path>]");
  process.exit(cmd ? 1 : 0);
}

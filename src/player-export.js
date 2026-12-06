"use strict";

const { lbStrings } = require("./config");
const { coverName } = require("./cover");
const { azurKnownPeople } = require("./privacy-controls");
const { AZUR_PRIVACY, azurCleanNote, azurExportAudience, azurExportCanSee, azurExportPlan, azurFilterCanvas, azurFmVisible, azurPathVisible, azurRewriteLinks, azurStripSecrets, azurUsedTargets } = require("./privacy-model");
const { isWorldPath } = require("./world-scope");
const { readFrontmatter } = require("./frontmatter");
const { plotKind, plotFolderPath, PLOT_FIELDS } = require("./plot-model");

// ===== player export =====
// Writes an Obsidian vault folder, outside this vault, with only what an audience may see.

const AZUR_EXPORT_MARKER = ".lorebook-export.json";
const AZUR_EXPORT_WORLD_KEYS = ["entryTypes", "entryTemplates", "schema", "entryFolders", "months", "monthsEnabled", "dateKeys", "extraRelations", "worldName",
  "lookEnabled", "stylingVersion", "v2Look", "v2Motion", "v2Ornaments", "themePreset", "paperLight", "paperDark", "accentLight", "accentDark"];

function azurNodeFs() {
  try {
    const fs = require("fs"), path = require("path");
    if (fs && path && typeof fs.mkdirSync === "function") return { fs, path };
  } catch (e) { /* mobile */ }
  return null;
}

/** What the export needs from the desktop, or null on a phone. */
function azurExportEnv(plugin) {
  const node = azurNodeFs();
  const adapter = plugin.app.vault.adapter;
  if (!node || !adapter || typeof adapter.getBasePath !== "function") return null;
  return Object.assign({ base: adapter.getBasePath() }, node);
}

/** A plain description of an export's target folder problems; "" when it is fine. */
function azurExportFolderProblem(env, target) {
  if (!target || !String(target).trim()) return "Choose a folder for the export.";
  const { path, base } = env;
  const dir = path.resolve(String(target).trim());
  const inside = (a, b) => { const r = path.relative(a, b); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
  if (inside(base, dir)) return "The export folder must be outside this vault.";
  if (inside(dir, base)) return "The export folder must not contain this vault.";
  return "";
}

async function azurExportSources(vault, files, originals) {
  const notes = [], plotNotes = new Set();
  for (const file of files) {
    if (!isWorldPath(file.path)) continue;
    const raw = await vault.cachedRead(file);
    const fm = readFrontmatter(raw);
    if (plotKind(fm) || (!fm && plotFolderPath(file.path))) { plotNotes.add(file.path); continue; }
    notes.push({ path: file.path, fm, file });
    if (originals) originals.set(file.path, raw);
  }
  return { notes, plotNotes };
}

async function azurRunExport(plugin, env, audience, targetText, confirmNotEmpty) {
  const { fs, path } = env;
  const app = plugin.app, vault = app.vault, groups = AZUR_PRIVACY.groupsRaw || {};
  const problem = azurExportFolderProblem(env, targetText);
  if (problem) throw new Error(problem);
  const target = path.resolve(String(targetText).trim());
  const markerPath = path.join(target, AZUR_EXPORT_MARKER);
  let previous = null;
  if (fs.existsSync(target)) {
    if (!fs.statSync(target).isDirectory()) throw new Error("That path is a file, not a folder.");
    if (fs.existsSync(markerPath)) {
      try { previous = JSON.parse(fs.readFileSync(markerPath, "utf8")); } catch (e) { previous = { files: [] }; }
    } else if (fs.readdirSync(target).length) {
      if (!(await confirmNotEmpty())) return null;
    }
  }

  // which notes go
  const md = vault.getMarkdownFiles();
  const originals = new Map();
  const { notes, plotNotes } = await azurExportSources(vault, md, originals);
  const plan = azurExportPlan(notes, audience, groups);
  const kept = new Set(plan.kept);
  const fmByPath = new Map(notes.map((n) => [n.path, n.fm]));
  const privateKeys = [...lbStrings(plugin.settings.privateProperties), ...PLOT_FIELDS];
  const resolve = (target, source) => app.metadataCache.getFirstLinkpathDest(String(target), source) || vault.getAbstractFileByPath(`${String(target).replace(/\.md$/i, "")}.md`);
  const redactFor = (source) => (target) => {
    const dest = resolve(target, source);
    return dest ? plotNotes.has(dest.path) || plotKind(app.metadataCache.getFileCache(dest)?.frontmatter) || (dest.extension !== "md" && plotFolderPath(dest.path)) : plotFolderPath(target);
  };
  const keptFor = (sourcePath, redact = redactFor(sourcePath)) => (target) => {
    const dest = resolve(target, sourcePath);
    return !redact(target) && (!dest || dest.extension !== "md" || kept.has(dest.path));
  };
  const out = new Map();           // relative path -> string or Buffer
  const attachments = new Map();   // path -> TFile
  let secrets = 0, links = 0;
  const wantFile = (dest) => { if (dest && dest.extension !== "md" && !plotFolderPath(dest.path)) attachments.set(dest.path, dest); };

  for (const file of md) {
    if (!kept.has(file.path)) continue;
    const raw = originals.get(file.path);
    originals.delete(file.path);
    const redact = redactFor(file.path);
    const res = azurCleanNote(raw, audience, groups, keptFor(file.path, redact), privateKeys, redact);
    secrets += res.secrets;
    links += res.links;
    out.set(file.path, res.text);
    for (const u of azurUsedTargets(res.text)) wantFile(app.metadataCache.getFirstLinkpathDest(u.target, file.path));
    const fm = fmByPath.get(file.path);
    const cover = fm && fm.cover_image ? coverName(fm.cover_image) : "";
    if (cover) wantFile(app.metadataCache.getFirstLinkpathDest(cover, file.path));
  }

  // canvases lose the cards of left-out notes; bases are copied as they are
  let canvases = 0, bases = 0;
  for (const file of vault.getFiles()) {
    if (plotFolderPath(file.path)) continue;
    if (file.extension === "canvas") {
      const isKeptFile = (p) => {
        const f = vault.getAbstractFileByPath(p);
        if (plotFolderPath(p)) return false;
        if (!f) return true;
        if (f.extension === "md") return kept.has(f.path);
        wantFile(f);
        return true;
      };
      const clean = (t) => {
        const s = azurStripSecrets(t, (aud) => azurExportCanSee(aud, undefined, audience, groups));
        secrets += s.removed;
        const redact = redactFor(file.path);
        return azurRewriteLinks(s.text, keptFor(file.path, redact), (target, label) => redact(target) ? "" : label).text;
      };
      const res = azurFilterCanvas(await vault.read(file), isKeptFile, clean);
      if (res) { out.set(file.path, res.text); canvases++; }
    } else if (file.extension === "base") {
      out.set(file.path, await vault.read(file));
      bases++;
    }
  }
  let pictures = 0;
  for (const file of attachments.values()) {
    if (out.has(file.path)) continue;
    try { out.set(file.path, Buffer.from(await vault.readBinary(file))); pictures++; } catch (e) { console.error("Lorebook export: could not read " + file.path, e); }
  }

  // the plugin, so the players get the same look
  const id = plugin.manifest.id;
  const pluginDir = (plugin.manifest.dir || (vault.configDir + "/plugins/" + id)).replace(/\\/g, "/");
  const pluginOut = ".obsidian/plugins/" + id + "/";
  for (const name of ["main.js", "manifest.json", "styles.css"]) {
    try { out.set(pluginOut + name, await vault.adapter.read(pluginDir + "/" + name)); } catch (e) { if (name !== "styles.css") throw new Error("Could not read the plugin file " + name + "."); }
  }

  // write: first remove what the last export wrote, then the new files
  const resolveOut = (rel) => {
    const p = path.resolve(target, ...rel.split("/"));
    if (p !== target && !p.startsWith(target + path.sep)) throw new Error("Unsafe path in the export: " + rel);
    return p;
  };
  const prune = (file) => {
    let dir = path.dirname(file);
    while (dir.length > target.length && dir.startsWith(target)) {
      try { if (fs.readdirSync(dir).length) break; fs.rmdirSync(dir); } catch (e) { break; }
      dir = path.dirname(dir);
    }
  };
  if (previous && Array.isArray(previous.files)) {
    for (const rel of previous.files) {
      if (typeof rel !== "string" || out.has(rel)) continue;
      try { const p = resolveOut(rel); if (fs.existsSync(p)) { fs.unlinkSync(p); prune(p); } } catch (e) { /* leave it */ }
    }
  }
  fs.mkdirSync(target, { recursive: true });
  for (const [rel, data] of out) {
    const p = resolveOut(rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  }
  // settings of the world and the look, never the personal ones (no name, no Spotify login, no groups)
  const world = {};
  for (const k of AZUR_EXPORT_WORLD_KEYS) if (plugin.settings[k] !== undefined) world[k] = plugin.settings[k];
  const dataPath = resolveOut(pluginOut + "data.json");
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(dataPath, "utf8")) || {}; } catch (e) { existing = {}; }
  fs.writeFileSync(dataPath, JSON.stringify(Object.assign(existing, world), null, 2));
  const listPath = resolveOut(".obsidian/community-plugins.json");
  let enabled = [];
  try { enabled = JSON.parse(fs.readFileSync(listPath, "utf8")); } catch (e) { enabled = []; }
  if (!Array.isArray(enabled)) enabled = [];
  if (!enabled.includes(id)) enabled.push(id);
  fs.writeFileSync(listPath, JSON.stringify(enabled));
  const files = Array.from(out.keys()).concat([pluginOut + "data.json", ".obsidian/community-plugins.json"]);
  fs.writeFileSync(markerPath, JSON.stringify({ lorebookExport: 1, audience: audience.label, date: new Date().toISOString(), files: files.filter((f) => f !== ".obsidian/community-plugins.json" && f !== pluginOut + "data.json") }, null, 2));
  return { target, notes: plan.kept.length, left: plan.left.length, secrets, links, pictures, canvases, bases, audience: audience.label };
}

function azurExportSetup(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice } = obsidian;
  const app = plugin.app;

  class ReportModal extends Modal {
    constructor(a, report) { super(a); this.report = report; }
    onOpen() {
      const r = this.report, el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal", "azur-dialog");
      el.createEl("h2", { text: "Export done" });
      const ul = el.createEl("ul", { cls: "azur-export-report" });
      ul.createEl("li", { text: r.notes + (r.notes === 1 ? " note" : " notes") + " exported for " + r.audience });
      ul.createEl("li", { text: r.left + (r.left === 1 ? " note" : " notes") + " left out" });
      ul.createEl("li", { text: r.secrets + (r.secrets === 1 ? " secret" : " secrets") + " removed" });
      ul.createEl("li", { text: r.pictures + (r.pictures === 1 ? " picture or file" : " pictures and files") + " copied" });
      if (r.canvases || r.bases) ul.createEl("li", { text: r.canvases + " canvas and " + r.bases + " base files copied" });
      el.createDiv({ cls: "azur-privacy-note", text: r.target });
      el.createDiv({ cls: "azur-privacy-note", text: "Open this folder as a vault in Obsidian. The first time, Obsidian asks to turn on community plugins; the Lorebook plugin is already in the folder." });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const ok = bar.createEl("button", { cls: "mod-cta", text: "Close", attr: { type: "button" } });
      ok.addEventListener("click", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }

  class SureModal extends Modal {
    constructor(a, folder, done) { super(a); this.folder = folder; this.done = done; this.answered = false; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal", "azur-dialog");
      el.createEl("h2", { text: "This folder is not empty" });
      el.createDiv({ cls: "azur-privacy-note", text: this.folder });
      el.createDiv({ text: "It was not made by an earlier Lorebook export. The export adds its files here and replaces files with the same names. Nothing else is deleted." });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const yes = bar.createEl("button", { cls: "mod-warning", text: "Export here", attr: { type: "button" } });
      const no = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      yes.addEventListener("click", () => { this.answered = true; this.done(true); this.close(); });
      no.addEventListener("click", () => this.close());
    }
    onClose() { if (!this.answered) this.done(false); this.contentEl.empty(); }
  }

  class ExportModal extends Modal {
    constructor(a, env) { super(a); this.env = env; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal", "azur-dialog");
      const v2 = el.ownerDocument.documentElement.classList.contains("lorebook-v2");
      if (v2) el.addClass("azur-export-workspace");
      el.createEl("h2", { text: v2 ? "Export for players" : "Export for a group" });
      el.createDiv({ cls: "azur-privacy-note", text: v2 ? "Build a separate vault with the notes the selected audience may read." : "Makes a vault folder for your players. It holds only the notes they may see, without the secrets meant for others, and the Lorebook plugin." });
      const groups = AZUR_PRIVACY.groupsRaw || {};
      const choices = Object.keys(groups).map((g) => ({ type: "group", name: g, text: g + " (group)" }))
        .concat(azurKnownPeople(plugin).map((p) => ({ type: "person", name: p, text: p })));
      if (!choices.length) { el.createDiv({ cls: "azur-audience-empty", text: "There are no groups yet. Add them in the Lorebook settings, under Privacy." }); return; }
      const body = v2 ? el.createDiv({ cls: "azur-export-layout" }) : el;
      const form = v2 ? body.createEl("section", { cls: "azur-export-panel", attr: { "aria-label": "Export plan" } }) : body;
      const row = form.createDiv({ cls: "azur-privacy-row" });
      row.createSpan({ text: "Export for" });
      const select = row.createEl("select", { cls: "dropdown azur-export-audience", attr: { "aria-label": "Export for" } });
      choices.forEach((c, i) => select.createEl("option", { value: String(i), text: c.text }));
      const audience = () => azurExportAudience(choices[Number(select.value)], groups);
      if (v2) this.drawPreview(body, form, select, audience, groups);
      const row2 = form.createDiv({ cls: "azur-privacy-row" });
      row2.createSpan({ text: "Folder" });
      const folder = row2.createEl("input", { type: "text", cls: "azur-export-folder", attr: { placeholder: "A folder outside this vault", "aria-label": "Export folder" } });
      folder.value = plugin.settings.exportFolder || "";
      const status = form.createDiv({ cls: "azur-privacy-note azur-export-status", attr: { role: "status" } });
      const bar = form.createDiv({ cls: "azur-privacy-bar" });
      const go = bar.createEl("button", { cls: "mod-cta", text: v2 ? "Build the export" : "Export", attr: { type: "button" } });
      const cancel = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      go.addEventListener("click", async () => {
        const selectedAudience = audience();
        const destination = folder.value.trim();
        const bad = azurExportFolderProblem(this.env, destination);
        if (bad) { status.setText(bad); return; }
        go.disabled = true;
        status.setText("Exporting…");
        try {
          plugin.settings.exportFolder = destination;
          await plugin.saveSettings();
          const report = await azurRunExport(plugin, this.env, selectedAudience, destination,
            () => new Promise((resolve) => new SureModal(app, destination, resolve).open()));
          if (!report) { go.disabled = false; status.setText("Cancelled."); return; }
          this.close();
          new ReportModal(app, report).open();
        } catch (e) {
          console.error("Lorebook export failed", e);
          go.disabled = false;
          status.setText("Could not export: " + (e && e.message ? e.message : e));
        }
      });
    }
    drawPreview(body, form, select, audience, groups) {
      const summary = form.createDiv({ cls: "azur-export-counts", attr: { "aria-live": "polite" } });
      const counts = ["Notes go", "Notes left out", "Records copied"].map((label) => {
        const card = summary.createDiv({ cls: "azur-export-count" });
        const value = card.createDiv({ cls: "azur-export-count-value", text: "–" });
        card.createDiv({ cls: "azur-export-count-label", text: label });
        return value;
      });
      counts[2].setText("0");
      const steps = form.createEl("ul", { cls: "azur-export-steps" });
      for (const text of [
        "Private notes the audience cannot read are left out",
        "Secret callouts meant for others are removed",
        "Links to excluded notes become plain text",
        "Generated Records are rebuilt in the players’ vault",
        "Linked attachments travel with their notes",
      ]) {
        const li = steps.createEl("li");
        li.createSpan({ cls: "azur-export-step-mark", text: "✓", attr: { "aria-hidden": "true" } });
        li.createSpan({ text });
      }
      const roster = body.createEl("aside", { cls: "azur-export-panel azur-export-roster", attr: { "aria-label": "Who sees what" } });
      roster.createEl("h3", { text: "Who sees what" });
      const list = roster.createEl("ul", { cls: "azur-export-roster-list" });
      const status = roster.createEl("p", { cls: "azur-privacy-note", text: "Reading the notes…" });
      let sources;
      const render = () => {
        if (!sources || !body.isConnected) return;
        const plan = azurExportPlan(sources, audience(), groups);
        const kept = new Set(plan.kept);
        counts[0].setText(String(plan.kept.length));
        counts[1].setText(String(plan.left.length));
        list.empty();
        // A name in this device’s preview still requires local visibility.
        const visible = sources.filter(({ fm, path }) => azurFmVisible(fm) && azurPathVisible(path));
        for (const note of visible.slice(0, 100)) {
          const item = list.createEl("li", { cls: "azur-export-roster-row" });
          const link = coverName(note.fm?.cover_image);
          const image = link && app.metadataCache.getFirstLinkpathDest(link, note.path);
          if (image && /^(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(image.extension)) {
            item.createEl("img", { cls: "azur-export-roster-picture", attr: { src: app.vault.getResourcePath(image), alt: "", loading: "lazy" } });
          }
          item.createSpan({ cls: "azur-export-roster-name", text: note.file.basename });
          const included = kept.has(note.path);
          item.createSpan({ cls: "azur-export-roster-badge " + (included ? "is-included" : "is-excluded"), text: included ? "Included" : "Left out" });
        }
        status.setText(!visible.length ? "No notes visible on this device." : visible.length > 100 ? "Showing 100 of " + visible.length + " notes visible on this device." : "");
      };
      select.addEventListener("change", render);
      azurExportSources(app.vault, app.vault.getMarkdownFiles()).then(({ notes }) => {
        sources = notes.sort((a, b) => a.file.basename.localeCompare(b.file.basename) || a.path.localeCompare(b.path));
        render();
      }).catch((error) => {
        console.error("Lorebook export preview could not be loaded", error);
        if (body.isConnected) status.setText("Preview unavailable. The export will recheck your notes.");
      });
    }
    onClose() { this.contentEl.empty(); }
  }

  const open = () => {
    const env = azurExportEnv(plugin);
    if (!env) { new Notice("Export needs Obsidian on a computer."); return; }
    new ExportModal(app, env).open();
  };
  plugin.addCommand({ id: "export-for-group", name: "Export for a group…", callback: open });
  plugin.azurExport = { open, run: (audience, folder, confirm) => azurRunExport(plugin, azurExportEnv(plugin), audience, folder, confirm || (async () => true)) };
  plugin.register(() => { delete plugin.azurExport; });
}

module.exports = {
  azurExportSetup,
};

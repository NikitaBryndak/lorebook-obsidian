"use strict";

const obsidian = require("obsidian");
const { allianceActor, AZUR_TEMPORARY_FACTION } = require("./alliances");
const { azurScope, azurIsEntryFm } = require("./world-scope");
const { AZUR_PRIVACY, azurAudienceList, azurMayChange, azurPathVisible, azurPrivNorm } = require("./privacy-model");
const { readFrontmatter, applyFrontmatter } = require("./frontmatter");
const { rebuildRecord, diplomacyRecordOptions } = require("./record");

const values = (v) => Array.isArray(v) ? v : v == null ? [] : [v];
const target = (v) => { const s = String(v).trim(), m = /^\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]$/.exec(s); return m ? m[1].trim() : /^[^\[\]#|]+$/.test(s) ? s : ""; };
const link = (path) => `[[${path.replace(/\.md$/i, "")}]]`;
const safeName = (s) => !!s && s !== "." && s !== ".." && !/[\\/:*?"<>|#\[\]\x00-\x1f]/.test(s) && !/[. ]$/.test(s);
function eligibility(fm) {
  if (!azurMayChange(fm)) return null;
  const audience = azurAudienceList(fm.visible_to);
  if (audience === null) return "public";
  const viewer = azurPrivNorm(AZUR_PRIVACY.viewer);
  return !audience.length && viewer && values(fm.author).some((a) => azurPrivNorm(a) === viewer) ? "private" : null;
}

async function scan(plugin) {
  const { app } = plugin, focus = app.workspace.getActiveFile()?.path;
  const scope = azurScope(plugin.settings, focus);
  const notes = new Map(), unresolved = [], skipped = [];
  for (const file of app.vault.getMarkdownFiles()) {
    if (!scope(file.path) || !azurPathVisible(file.path)) continue;
    const text = await app.vault.read(file), fm = readFrontmatter(text);
    if (!azurIsEntryFm(fm) || allianceActor(fm.category, fm.faction_type) !== "character") continue;
    notes.set(file.path, { file, text, fm, access: eligibility(fm) });
  }
  const pairs = new Map();
  for (const note of notes.values()) for (const raw of values(note.fm.allies)) {
    if (typeof raw !== "string") continue;
    const name = target(raw);
    if (!name) continue;
    const dest = app.metadataCache.getFirstLinkpathDest(name, note.file.path);
    if (!dest) { if (note.access) unresolved.push({ source: note.file.path, name }); continue; }
    // Never disclose a hidden or out-of-scope target, even as an unresolved name.
    if (!scope(dest.path) || !azurPathVisible(dest.path)) continue;
    const other = notes.get(dest.path);
    if (!other || other.file.path === note.file.path) continue;
    const ids = [note.file.path, other.file.path].sort(), key = ids.join("\0");
    if (!note.access || !other.access) { if (!skipped.includes(key)) skipped.push(key); continue; }
    if (!pairs.has(key)) pairs.set(key, { paths: ids, selected: true, private: note.access === "private" || other.access === "private", name: `${notes.get(ids[0]).file.basename} & ${notes.get(ids[1]).file.basename} alliance` });
  }
  return { notes, pairs: [...pairs.values()], unresolved, skipped: skipped.length, scope };
}

function newText(note, counterpart, resolve, app) {
  const original = note.fm.allies;
  const kept = values(original).filter((v) => {
    const t = typeof v === "string" && target(v);
    return !t || resolve(t, note.file.path)?.path !== counterpart;
  });
  if (kept.length === values(original).length) return note.text;
  // Only the allies property is rewritten; other properties and the body stay byte-for-byte.
  const lines = kept.length ? ["allies:", ...kept.map((v) => "  - " + JSON.stringify(v))] : null;
  return rebuildRecord(applyFrontmatter(note.text, { allies: lines }), note.file.basename, diplomacyRecordOptions(app, note.file.path));
}

async function applyPlan(plugin, plan) {
  const { app } = plugin, selected = plan.pairs.filter((p) => p.selected);
  if (!selected.length) throw new Error("Select at least one alliance.");
  const destinations = new Set();
  for (const pair of selected) {
    const name = pair.name.trim();
    if (!safeName(name)) throw new Error(`Invalid faction name: ${name}`);
    const folder = pair.paths[0].split("/").slice(0, -1).join("/");
    pair.destination = (folder ? folder + "/" : "") + name + ".md";
    const key = pair.destination.toLowerCase();
    if (!plan.scope(pair.destination) || destinations.has(key) || app.vault.getAbstractFileByPath(pair.destination) || app.vault.getMarkdownFiles().some((f) => f.path.toLowerCase() === key)) throw new Error(`Destination already exists or is outside the world: ${pair.destination}`);
    destinations.add(key);
  }
  // Recheck every source before making any changes, including audience and scope.
  const current = new Map();
  for (const pair of selected) for (const path of pair.paths) {
    if (current.has(path)) continue;
    const note = plan.notes.get(path), file = app.vault.getAbstractFileByPath(path);
    if (!file || !plan.scope(path) || !azurPathVisible(path) || await app.vault.read(file) !== note.text) throw new Error(`A source note changed or is no longer available: ${path}. Close and review again.`);
    const fm = readFrontmatter(note.text);
    if (!fm || eligibility(fm) !== note.access) throw new Error(`A source note is no longer editable: ${path}`);
    current.set(path, { ...note });
  }
  let completed = 0;
  for (const pair of selected) {
    const stillLinked = pair.paths.some((path) => values(current.get(path).fm.allies).some((v) => {
      const t = typeof v === "string" && target(v);
      return t && app.metadataCache.getFirstLinkpathDest(t, path)?.path === pair.paths.find((p) => p !== path);
    }));
    if (!stillLinked) throw new Error(`${completed} alliance(s) completed. Link resolution changed for ${pair.paths.join(" and ")}; review again.`);
    const before = new Map(), after = new Map();
    for (const path of pair.paths) {
      const n = current.get(path), other = pair.paths.find((p) => p !== path);
      before.set(path, n.text);
      after.set(path, newText(n, other, (t, s) => app.metadataCache.getFirstLinkpathDest(t, s), app));
    }
    let created = null, content = "";
    try {
      content = rebuildRecord(["---", "type: Encyclopedia", "category: Faction", `faction_type: ${JSON.stringify(AZUR_TEMPORARY_FACTION)}`, ...(pair.private ? [`author: ${JSON.stringify(AZUR_PRIVACY.viewer)}`, "visible_to: []"] : []), "members:", ...pair.paths.map((p) => "  - " + JSON.stringify(link(p))), "---", ""].join("\n"), pair.name.trim(), diplomacyRecordOptions(app, pair.destination));
      created = await app.vault.create(pair.destination, content);
      for (const path of pair.paths) {
        const n = current.get(path);
        if (before.get(path) === after.get(path)) continue;
        await app.vault.process(n.file, (text) => { if (text !== before.get(path)) throw new Error(`Note changed during apply: ${path}`); return after.get(path); });
      }
      for (const path of pair.paths) { const n = current.get(path); n.text = after.get(path); n.fm = readFrontmatter(n.text); }
      completed++;
    } catch (error) {
      const failures = [];
      for (const path of pair.paths) {
        if (before.get(path) === after.get(path)) continue;
        try { await app.vault.process(current.get(path).file, (text) => { if (text === before.get(path)) return text; if (text !== after.get(path)) throw new Error("changed"); return before.get(path); }); } catch (_) { failures.push(path); }
      }
      // Only remove our just-created file when its contents have not been edited.
      if (created && !failures.length) try { if (await app.vault.read(created) !== content) throw new Error("changed"); await app.vault.delete(created); } catch (_) { failures.push(pair.destination); }
      throw new Error(`${completed} alliance(s) completed before the error: ${error.message}. ${failures.length ? `Manual review required: ${failures.join(", ")}` : "The current alliance was rolled back; review again before retrying."}`);
    }
  }
  return completed;
}

function azurAllianceMigration(plugin) {
  class MigrationModal extends obsidian.Modal {
    async onOpen() {
      this.contentEl.addClass("azur-dialog");
      this.contentEl.createEl("h2", { text: "Review alliance migration" });
      this.contentEl.createEl("p", { text: "Scanning visible character entries…" });
      try { this.plan = await scan(plugin); this.draw(); } catch (e) { this.contentEl.createEl("p", { text: `Could not scan: ${e.message}` }); }
    }
    draw() {
      const root = this.contentEl; root.empty();
      root.createEl("h2", { text: "Review alliance migration" });
      root.createEl("p", { text: "Each selected pair creates one temporary faction with exactly these two characters and no other ties. Matching character-to-character allies links are removed, and the generated Record is refreshed in changed notes and the new faction. Other properties, non-generated note text and unresolved links are preserved. Faction notes are created alongside the first character." });
      root.createEl("p", { text: "Editable public notes and your own author-only notes are eligible. A faction involving a private note is author-only. Group-restricted notes are skipped. The allies property is rewritten; review any formatting or comments in it first." });
      if (!this.plan.pairs.length) root.createEl("p", { text: "No eligible character alliances found." });
      for (const p of this.plan.pairs) {
        const row = root.createDiv();
        const label = row.createEl("label"); const box = label.createEl("input", { type: "checkbox" }); box.checked = p.selected; box.addEventListener("change", () => { p.selected = box.checked; });
        label.createSpan({ text: ` ${p.paths.join(" ↔ ")}${p.private ? " (author-only faction)" : ""} ` });
        const input = row.createEl("input", { type: "text", attr: { "aria-label": `Faction name for ${p.paths.join(" and ")}` } }); input.value = p.name; input.addEventListener("input", () => { p.name = input.value; });
      }
      if (this.plan.skipped) root.createEl("p", { text: `${this.plan.skipped} pair(s) involving private or uneditable notes were skipped.` });
      if (this.plan.unresolved.length) {
        root.createEl("h3", { text: "Unresolved links — preserved" });
        for (const item of this.plan.unresolved) root.createEl("p", { text: `${item.source}: ${item.name}` });
      }
      const apply = root.createEl("button", { text: "Apply selected migrations", cls: "mod-cta" });
      apply.disabled = !this.plan.pairs.length;
      apply.addEventListener("click", async () => {
        apply.disabled = true;
        try { const count = await applyPlan(plugin, this.plan); this.close(); new obsidian.Notice(`Migrated ${count} alliance(s).`); }
        catch (e) { root.createEl("p", { text: `Migration stopped: ${e.message}` }); new obsidian.Notice("Alliance migration stopped. See the review window for details."); }
      });
    }
    onClose() { this.contentEl.empty(); }
  }
  plugin.addCommand({ id: "review-alliance-migration", name: "Review alliance migration", callback: () => new MigrationModal(plugin.app).open() });
}
module.exports = { azurAllianceMigration, scan, applyPlan, newText };

"use strict";

const { azurLoreDate, azurLoreDateText } = require("./calendar");
const { HOUSE_LEADERSHIP, houseLeadership } = require("./house-leadership");
const { readFrontmatter, applyFrontmatter } = require("./frontmatter");
const { azurAudienceList, azurMayChange, azurPrivNorm } = require("./privacy-model");
const { diplomacyRecordOptions, rebuildRecord } = require("./record");
const { allianceActor } = require("./alliances");
const { azurScope } = require("./world-scope");

function openHouseLeadership(plugin, house) {
  const { Modal, Notice } = require("obsidian");
  const { app } = plugin;
  const scope = azurScope(plugin.settings, house.path);
  const permitted = (person, group) => {
    const audience = azurAudienceList(person?.visible_to);
    if (audience === null) return true;
    const groupAudience = azurAudienceList(group?.visible_to);
    return audience.length === 0 && groupAudience?.length === 0 && !!azurPrivNorm(person?.author) && azurPrivNorm(person.author) === azurPrivNorm(group?.author);
  };
  class LeadershipModal extends Modal {
    onOpen() { this.draw(); }
    draw() {
      const root = this.contentEl; root.empty();
      const fm = app.metadataCache.getFileCache(house)?.frontmatter || {};
      root.createEl("h2", { text: "Leadership history · " + house.basename });
      root.createEl("p", { text: "Record each period separately. Leave the end blank if the period has no recorded end. Existing undated head and heir fields remain separate." });
      const status = root.createEl("p", { attr: { role: "status" } });
      const list = root.createEl("div");
      const records = houseLeadership(fm[HOUSE_LEADERSHIP]);
      if (!records.length) list.createEl("p", { text: "No dated leadership recorded yet." });
      const form = root.createEl("form");
      const role = form.createEl("label", { text: "Role " }).createEl("select");
      role.createEl("option", { value: "head", text: "Head" }); role.createEl("option", { value: "heir", text: "Heir" });
      const person = form.createEl("label", { text: " Character " }).createEl("input", { type: "text", attr: { required: "", list: "azur-house-leadership-people", placeholder: "Name or note path" } });
      const choices = form.createEl("datalist", { attr: { id: "azur-house-leadership-people" } });
      for (const file of app.vault.getMarkdownFiles()) {
        const meta = app.metadataCache.getFileCache(file)?.frontmatter;
        if (scope(file.path) && allianceActor(meta?.category, meta?.faction_type) === "character" && permitted(meta, fm)) choices.createEl("option", { value: file.path.replace(/\.md$/i, "") });
      }
      const from = form.createEl("label", { text: " From " }).createEl("input", { type: "text", attr: { required: "", placeholder: "YYYY-MM-DD" } });
      const to = form.createEl("label", { text: " To (optional) " }).createEl("input", { type: "text", attr: { placeholder: "YYYY-MM-DD" } });
      const save = form.createEl("button", { text: "Add period", cls: "mod-cta", attr: { type: "submit" } });
      let editing = null;
      const write = async (old, replacement) => {
        await app.vault.process(house, (text) => {
          const latest = readFrontmatter(text);
          if (!azurMayChange(latest) || String(latest.category || "").toLowerCase() !== "house") throw new Error("This house cannot be edited.");
          const raw = latest[HOUSE_LEADERSHIP];
          const values = raw == null ? [] : Array.isArray(raw) ? [...raw] : [raw];
          if (old !== null) { const index = values.indexOf(old); if (index < 0) throw new Error("This period changed. Reopen the history and try again."); values.splice(index, 1); }
          if (replacement) {
            const target = /\[\[([^\]]+)\]\]/.exec(replacement)[1];
            const file = app.metadataCache.getFirstLinkpathDest(target, house.path);
            if (file) {
              const personFm = app.metadataCache.getFileCache(file)?.frontmatter;
              if (!scope(file.path) || allianceActor(personFm?.category, personFm?.faction_type) !== "character" || !permitted(personFm, latest)) throw new Error("Choose a character that can be included in this house.");
            }
            if (values.includes(replacement)) throw new Error("This period is already recorded.");
            values.push(replacement);
          }
          return rebuildRecord(applyFrontmatter(text, { [HOUSE_LEADERSHIP]: [HOUSE_LEADERSHIP + ":", ...values.map((v) => "  - " + JSON.stringify(v))] }), house.basename, diplomacyRecordOptions(app, house.path));
        });
      };
      for (const entry of records) {
        const row = list.createEl("p");
        row.createSpan({ text: `${entry.role === "head" ? "Head" : "Heir"}: ${entry.link} · ${entry.from} – ${entry.to || "open"} ` });
        row.createEl("button", { text: "Edit" }).addEventListener("click", () => { editing = entry.raw; role.value = entry.role; person.value = entry.link.slice(2, -2); from.value = entry.from; to.value = entry.to; save.setText("Save period"); person.focus(); });
        row.createEl("button", { text: "Remove" }).addEventListener("click", async () => { try { await write(entry.raw, null); this.close(); new Notice("Leadership period removed."); } catch (e) { status.setText(e.message); } });
      }
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const start = azurLoreDate(from.value), end = to.value.trim() ? azurLoreDate(to.value) : null;
        const target = person.value.trim().replace(/^\[\[|\]\]$/g, "").replace(/\.md$/i, "");
        if (!target || /[\[\]|#\r\n]/.test(target)) { status.setText("Enter a character name or note path."); return; }
        if (!start || (to.value.trim() && !end) || (end && end.ordinal < start.ordinal)) { status.setText("Enter valid dates; the end must not be before the start."); return; }
        save.disabled = true;
        try { await write(editing, `${role.value} ${azurLoreDateText(start)} ${end ? azurLoreDateText(end) : "*"} [[${target}]]`); this.close(); new Notice("House leadership history saved."); }
        catch (e) { status.setText(e.message); save.disabled = false; }
      });
    }
  }
  new LeadershipModal(app).open();
}
module.exports = { openHouseLeadership };

"use strict";

const { azurLoreDateText, LORE_DATE_FORMAT, loreDateBefore, validLoreDate } = require("./calendar");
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
      root.addClass("azur-leadership-modal", "azur-dialog");
      root.createEl("p", { cls: "azur-leadership-kicker", text: "House chronicle" });
      root.createEl("h2", { text: house.basename + " · Leadership" });
      root.createEl("p", { cls: "azur-leadership-intro", text: "Keep a record of the heads and heirs of this house through the years." });
      const status = root.createEl("p", { cls: "azur-leadership-status", attr: { role: "status", "aria-live": "polite" } });
      const list = root.createEl("section", { cls: "azur-leadership-list" });
      list.createEl("h3", { text: "Recorded periods" });
      const records = houseLeadership(fm[HOUSE_LEADERSHIP]).sort((a, b) => b.start.ordinal - a.start.ordinal);
      if (!records.length) list.createEl("p", { text: "No dated leadership recorded yet." });
      const form = root.createEl("form", { cls: "azur-leadership-form" });
      const formTitle = form.createEl("h3", { text: "Add a period" });
      const grid = form.createDiv({ cls: "azur-leadership-grid" });
      const field = (label, cls = "") => grid.createEl("label", { cls: "azur-leadership-field " + cls, text: label });
      const role = field("Role").createEl("select");
      role.createEl("option", { value: "head", text: "Head" }); role.createEl("option", { value: "heir", text: "Heir" });
      const person = field("Character").createEl("input", { type: "text", attr: { required: "", list: "azur-house-leadership-people", placeholder: "Name or note path" } });
      const choices = form.createEl("datalist", { attr: { id: "azur-house-leadership-people" } });
      for (const file of app.vault.getMarkdownFiles()) {
        const meta = app.metadataCache.getFileCache(file)?.frontmatter;
        if (scope(file.path) && allianceActor(meta?.category, meta?.faction_type) === "character" && permitted(meta, fm)) choices.createEl("option", { value: file.path.replace(/\.md$/i, "") });
      }
      const from = field("From").createEl("input", { type: "text", attr: { required: "", placeholder: LORE_DATE_FORMAT } });
      const to = field("Until (optional)").createEl("input", { type: "text", attr: { placeholder: LORE_DATE_FORMAT } });
      form.createEl("p", { cls: "azur-leadership-hint", text: "Leave the end blank when it is unknown. Existing undated head and heir fields remain separate." });
      const actions = form.createDiv({ cls: "azur-leadership-actions" });
      const cancel = actions.createEl("button", { text: "Cancel edit", attr: { type: "button" } });
      cancel.hidden = true;
      const save = actions.createEl("button", { text: "Add period", cls: "mod-cta", attr: { type: "submit" } });
      let editing = null;
      cancel.addEventListener("click", () => { editing = null; form.reset(); formTitle.setText("Add a period"); save.setText("Add period"); cancel.hidden = true; status.setText(""); });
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
        const row = list.createDiv({ cls: "azur-leadership-row" });
        const details = row.createDiv({ cls: "azur-leadership-row-details" });
        const name = entry.link.slice(2, -2).split("|").pop().split("/").pop();
        details.createEl("strong", { text: name });
        details.createEl("span", { text: `${entry.role === "head" ? "Head" : "Heir"} · ${entry.from} – ${entry.to || "no end recorded"}` });
        const rowActions = row.createDiv({ cls: "azur-leadership-row-actions" });
        rowActions.createEl("button", { text: "Edit", attr: { type: "button", "aria-label": "Edit " + name + " leadership period" } }).addEventListener("click", () => { editing = entry.raw; role.value = entry.role; person.value = entry.link.slice(2, -2); from.value = entry.from; to.value = entry.to; formTitle.setText("Edit period"); save.setText("Save changes"); cancel.hidden = false; person.focus(); });
        const remove = rowActions.createEl("button", { text: "Remove", attr: { type: "button", "aria-label": "Remove " + name + " leadership period" } });
        remove.addEventListener("click", async () => {
          if (remove.dataset.confirm !== "yes") { remove.dataset.confirm = "yes"; remove.setText("Confirm removal"); return; }
          remove.disabled = true;
          try { await write(entry.raw, null); this.close(); new Notice("Leadership period removed."); } catch (e) { status.setText(e.message); remove.disabled = false; }
        });
      }
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const start = validLoreDate(from.value), end = validLoreDate(to.value);
        const target = person.value.trim().replace(/^\[\[|\]\]$/g, "").replace(/\.md$/i, "");
        if (!target || /[\[\]|#\r\n]/.test(target)) { status.setText("Enter a character name or note path."); return; }
        if (!start || (to.value.trim() && !end) || (end && loreDateBefore(end, start))) { status.setText(`Use ${LORE_DATE_FORMAT} with an end on or after the start.`); return; }
        save.disabled = true;
        try { await write(editing, `${role.value} ${azurLoreDateText(start)} ${end ? azurLoreDateText(end) : "*"} [[${target}]]`); this.close(); new Notice("House leadership history saved."); }
        catch (e) { status.setText(e.message); save.disabled = false; }
      });
    }
  }
  new LeadershipModal(app).open();
}
module.exports = { openHouseLeadership };

"use strict";

const { allianceActor } = require("./alliances");
const { azurLoreDateText, LORE_DATE_FORMAT, validLoreDate } = require("./calendar");
const { MEMBERSHIP_LOG, membershipLog } = require("./faction-membership-log");
const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { azurAudienceList, azurMayChange, azurPrivNorm } = require("./privacy-model");
const { diplomacyRecordOptions, rebuildRecord } = require("./record");
const { azurIsEntryFm, azurScope } = require("./world-scope");

function openFactionMembershipForm(plugin, faction, action) {
  const { Modal, Notice } = require("obsidian");
  const { app } = plugin;
  const scope = azurScope(plugin.settings, faction.path);
  const metadata = (file) => app.metadataCache.getFileCache(file)?.frontmatter;
  const actor = (fm) => allianceActor(fm?.category, fm?.faction_type);
  const canInclude = (person, group) => {
    const audience = azurAudienceList(person?.visible_to);
    if (audience === null) return true;
    const groupAudience = azurAudienceList(group?.visible_to);
    return audience.length === 0 && groupAudience?.length === 0 &&
      typeof person.author === "string" && typeof group.author === "string" &&
      !!azurPrivNorm(person.author) && azurPrivNorm(person.author) === azurPrivNorm(group.author);
  };
  class MembershipModal extends Modal {
    onOpen() {
      const root = this.contentEl;
      root.addClass("azur-dialog", "azur-membership-dialog");
      const group = metadata(faction);
      root.createEl("h2", { text: (action === "joined" ? "Joined " : "Left ") + faction.basename });
      const form = root.createEl("form");
      const personLabel = form.createEl("label", { text: "Character" });
      const person = personLabel.createEl("select", { attr: { required: "" } });
      person.createEl("option", { text: "Choose a character", value: "" });
      for (const file of [...app.vault.getMarkdownFiles()].sort((a, b) => a.basename.localeCompare(b.basename) || a.path.localeCompare(b.path))) {
        if (!scope(file.path)) continue;
        const fm = metadata(file);
        if (azurIsEntryFm(fm) && actor(fm) === "character" && canInclude(fm, group)) {
          person.createEl("option", { value: file.path, text: file.basename, attr: { title: file.path } });
        }
      }
      const dateLabel = form.createEl("label", { text: "In-world date" });
      const date = dateLabel.createEl("input", { type: "text", attr: { required: "", placeholder: LORE_DATE_FORMAT } });
      const error = form.createEl("p", { attr: { role: "status" } });
      const actions = form.createDiv({ cls: "azur-dialog-actions" });
      actions.createEl("button", { text: "Cancel", attr: { type: "button" } }).addEventListener("click", () => this.close());
      const save = actions.createEl("button", { text: "Save", cls: "mod-cta", attr: { type: "submit" } });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const day = validLoreDate(date.value);
        if (!day) { error.setText(`Enter a valid in-world date in ${LORE_DATE_FORMAT} format.`); return; }
        const path = person.value;
        const file = app.vault.getAbstractFileByPath(path);
        const target = path.replace(/\.md$/i, "");
        if (!file || /[\[\]|#\r\n]/.test(target) || !scope(path) ||
            app.metadataCache.getFirstLinkpathDest(target, faction.path)?.path !== path) {
          error.setText("Choose a character with an unambiguous note link.");
          return;
        }
        save.disabled = true;
        try {
          const personFm = readFrontmatter(await app.vault.read(file));
          await app.vault.process(faction, (text) => {
            const fm = readFrontmatter(text);
            if (!scope(faction.path) || !azurMayChange(fm) || actor(fm) !== "organization" ||
                actor(personFm) !== "character" || !canInclude(personFm, fm)) throw new Error("This faction cannot record that character.");
            const original = fm[MEMBERSHIP_LOG];
            const values = original == null ? [] : Array.isArray(original) ? original : [original];
            const duplicate = membershipLog(values).some((entry) => entry.action === action && entry.day.ordinal === day.ordinal &&
              app.metadataCache.getFirstLinkpathDest(entry.link.slice(2, -2).split("|")[0], faction.path)?.path === path);
            if (duplicate) throw new Error("This change is already recorded.");
            const row = action + " " + azurLoreDateText(day) + " [[" + target + "]]";
            const updated = applyFrontmatter(text, { [MEMBERSHIP_LOG]: [MEMBERSHIP_LOG + ":", ...[...values, row].map((value) => "  - " + JSON.stringify(value))] });
            return rebuildRecord(updated, faction.basename, diplomacyRecordOptions(app, faction.path));
          });
        } catch (failure) {
          error.setText(failure.message);
          save.disabled = false;
          return;
        }
        this.close();
        new Notice(file.basename + " " + action + " " + faction.basename + ".");
      });
    }
  }
  new MembershipModal(app).open();
}

module.exports = { openFactionMembershipForm };

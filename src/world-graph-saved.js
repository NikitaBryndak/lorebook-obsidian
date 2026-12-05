"use strict";

const { loreDateValue, loreRangeEnd, loreRangeStart } = require("./calendar");
const { AZUR_PRIVACY, azurPrivNorm } = require("./privacy-model");

function normalizeGraphView(value) {
  const strings = (list) => Array.isArray(list) ? [...new Set(list.filter((item) => typeof item === "string"))] : [];
  const path = (item) => typeof item === "string" ? item : "";
  const from = loreDateValue(value?.range?.from), to = loreDateValue(value?.range?.to);
  return {
    mode: value?.mode === "diplomacy" ? "diplomacy" : "world",
    range: from !== null && to !== null && loreRangeStart(from) <= loreRangeEnd(to) ? { from, to } : null,
    hiddenCats: strings(value?.hiddenCats),
    hiddenKinds: strings(value?.hiddenKinds),
    everyone: value?.everyone === true,
    showFactions: value?.showFactions === true,
    showUnresolved: value?.showUnresolved !== false,
    hideEnded: value?.hideEnded === true,
    expandFactions: value?.expandFactions === true,
    selected: path(value?.selected),
    scopePath: path(value?.scopePath),
    query: path(value?.query),
  };
}

function openSavedGraphViews(app, snapshot, restore) {
  const { Modal, Notice } = require("obsidian");
  const key = "lorebook-graph-views:" + azurPrivNorm(AZUR_PRIVACY.viewer);
  const load = () => {
    const records = app.loadLocalStorage(key);
    return Array.isArray(records) ? records.filter((record) => typeof record?.name === "string" && record.view) : [];
  };
  if (typeof app.loadLocalStorage !== "function" || typeof app.saveLocalStorage !== "function") {
    new Notice("Saved graph views need Obsidian’s local storage.");
    return;
  }

  class SavedGraphViewsModal extends Modal {
    onOpen() { this.show(); }
    onClose() { this.contentEl.replaceChildren(); }

    show() {
      const root = this.contentEl;
      root.replaceChildren();
      root.addClass("azur-wg-saved", "azur-dialog");
      root.createEl("h2", { text: "Saved graph views" });
      const saveRow = root.createDiv({ cls: "azur-wg-saved-row" });
      const name = saveRow.createEl("input", { type: "text", attr: { placeholder: "View name", "aria-label": "View name", maxlength: "100" } });
      const save = saveRow.createEl("button", { text: "Save current view", cls: "mod-cta", attr: { type: "button" } });
      const status = root.createEl("p", { attr: { role: "status" } });
      const list = root.createEl("ul", { cls: "azur-wg-saved-list" });
      const write = (records) => {
        try { app.saveLocalStorage(key, records); return true; }
        catch (error) { status.setText("Couldn't save graph views to local storage."); return false; }
      };
      const commit = () => {
        const label = name.value.trim();
        if (!label) { status.setText("Enter a name for this view."); return; }
        const records = load();
        if (records.some((item) => item.name.toLowerCase() === label.toLowerCase())) {
          status.setText("A saved view already has that name.");
          return;
        }
        if (write([...records, { name: label, view: normalizeGraphView(snapshot) }])) {
          name.value = "";
          draw();
          status.setText("Saved " + label + ".");
        }
      };
      const draw = () => {
        list.replaceChildren();
        const records = load();
        if (!records.length) list.createEl("li", { text: "No saved views yet." });
        for (const record of records) {
          const row = list.createEl("li", { cls: "azur-wg-saved-row" });
          row.createSpan({ text: record.name });
          const open = row.createEl("button", { text: "Open", attr: { type: "button", "aria-label": "Open " + record.name } });
          open.addEventListener("click", () => { this.close(); restore(normalizeGraphView(record.view)); });
          const remove = row.createEl("button", { text: "Remove", attr: { type: "button", "aria-label": "Remove " + record.name } });
          remove.addEventListener("click", () => {
            if (write(load().filter((item) => item.name !== record.name))) {
              draw();
              status.setText("Removed " + record.name + ".");
              name.focus();
            }
          });
        }
      };
      save.addEventListener("click", commit);
      name.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } });
      draw();
    }
  }

  try { new SavedGraphViewsModal(app).open(); }
  catch (error) { new Notice("Couldn't open saved graph views."); }
}

module.exports = { normalizeGraphView, openSavedGraphViews };

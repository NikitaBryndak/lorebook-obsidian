"use strict";

const { FuzzySuggestModal, Modal } = require("obsidian");
const { AZUR_PRIVACY, azurMayChange } = require("./privacy-model");
const { azurAudienceControl } = require("./privacy-controls");
const { azurIsEntryFm, azurScope } = require("./world-scope");
const { LORE_DATE_FORMAT, loreDateValueText, validLoreDate } = require("./calendar");
const { PLOT_LABELS, PLOT_STATES, plotCompare, plotKind, plotLink, plotList, plotName, plotTarget } = require("./plot-model");

const EDITOR_COPY = {
  plan: { title: "Plan name", hint: "Start with a period of world history, a campaign, or a story.", example: "The Brinescript Inquiry" },
  arc: { title: "Arc name", hint: "What larger change or question will this arc follow?", example: "Who opened Ternlock?" },
  thread: { title: "Thread name", hint: "Track a subplot, character goal, or unresolved mystery.", example: "Keep the Wardens together" },
  point: { title: "What happens?", hint: "A title is enough. Add the details whenever you’re ready.", example: "Ione finds the missing key" },
  possibility: { title: "What might happen?", hint: "Capture a possible direction for this part of the story.", example: "Ione takes the evidence public" },
};

const TEXT_FIELDS = {
  arc: [["plot_question", "Story question", "What will this arc answer?"], ["plot_stakes", "Stakes", "What stands to change or be lost?"]],
  thread: [["plot_question", "Open question", "What still needs an answer?"]],
  point: [["plot_change", "What changes?", "The result of this moment"]],
  possibility: [["plot_condition", "When could this happen?", "If the Wardens suppress the evidence…"], ["plot_consequence", "What could follow?", "Who or what would be affected?"]],
};

const statusLabel = (status) => ({ realized: "Happened", idea: "Idea", planned: "Planned", dropped: "Dropped", open: "Open",
  resolved: "Resolved", parked: "Parked", discarded: "Discarded", adopted: "Adopted" })[status] || "";
const isHistorical = (fm) => /^(event|historical event)$/i.test(String(fm?.category ?? ""));

function plotButton(parent, label, callback, cls = "") {
  const button = parent.createEl("button", { text: label, cls, attr: { type: "button" } });
  button.addEventListener("click", callback);
  return button;
}

function labeled(parent, label, tag, options = {}) {
  const field = parent.createEl("label", { cls: "azur-plot-field" });
  field.createSpan({ text: label });
  return field.createEl(tag, options);
}

function filePicker(app, files, picked, nameOf, label) {
  class Picker extends FuzzySuggestModal {
    getItems() { return files; }
    getItemText(file) { return `${nameOf(file)}  ·  ${file.path}`; }
    onChooseItem(file) { picked(file); }
  }
  const modal = new Picker(app);
  modal.setPlaceholder(`Find ${label.toLowerCase()}…`);
  modal.setInstructions?.([{ command: "↑↓", purpose: "navigate" }, { command: "↵", purpose: "select" }]);
  modal.open();
}

function openPlotEditor(view, kind, { item, seed = {}, body = "", original, option, place = true, after } = {}) {
  const { plugin, store, project, index, scopePath } = view;
  const { app } = plugin;
  const inScope = azurScope(plugin.settings, scopePath);
  const inReferenceScope = store.referenceScope(scopePath);
  const initial = item?.fm || seed;
  const source = item?.path || project?.plan.path || scopePath || "";
  const copy = EDITOR_COPY[kind];
  const linkedThread = !item && kind === "thread" && seed.plot_connections?.length > 0;

  class Editor extends Modal {
    onOpen() {
      this.modalEl.addClass("azur-plot-modal");
      this.setTitle(item ? `Edit ${PLOT_LABELS[kind]}` : option ? "Adopt as plot point" : `New ${PLOT_LABELS[kind]}`);
      const form = this.contentEl.createEl("form", { cls: "azur-plot-editor" });
      form.createEl("p", { cls: "azur-plot-muted", text: option ? "The new point will link back to this possibility."
        : linkedThread ? "The selected thread is already linked below." : copy.hint });
      const title = labeled(form, copy.title, "input", { type: "text", placeholder: copy.example, attr: { required: "", maxlength: "160" } });
      title.value = item?.title || initial.title || "";
      const status = PLOT_STATES[kind] && labeled(form, "Status", "select");
      if (status) {
        for (const state of PLOT_STATES[kind]) status.createEl("option", { value: state, text: statusLabel(state) });
        status.value = item?.status || initial.plot_status || PLOT_STATES[kind][0];
        if (option) status.disabled = true;
      }
      const extra = form.createEl("details", { cls: "azur-plot-form-extra" });
      extra.createEl("summary", { text: "Note details" });
      extra.open = !!item || linkedThread || kind === "arc" || kind === "possibility";
      const details = labeled(extra, "Description", "textarea", { placeholder: "Add a short description or Markdown notes…", attr: { rows: 3 } });
      details.value = body.trim();
      const detailsFields = new Map();
      for (const [key, label, placeholder] of TEXT_FIELDS[kind] || []) {
        const input = labeled(extra, label, "textarea", { placeholder, attr: { rows: 2 } });
        input.value = initial[key] || "";
        detailsFields.set(key, input);
      }
      if (kind === "point") {
      const date = labeled(extra, "In-world date", "input", { type: "text", placeholder: LORE_DATE_FORMAT });
      date.value = loreDateValueText(initial.plot_date) || String(initial.plot_date ?? "");
        detailsFields.set("plot_date", date);
      }
      const fields = new Map();
      const nameOf = (file) => plotName(file, store.fmOf(file));
      const plotFiles = (samePlan, kinds) => Array.from(index.byPath.values())
        .filter((entry) => (!samePlan || entry.planPath === project?.plan.path) && kinds.includes(entry.kind) && entry.path !== item?.path)
        .sort(plotCompare).map((entry) => entry.file);
      const projectFiles = (...kinds) => plotFiles(true, kinds);
      const vaultFiles = (accept, scope = inReferenceScope) => app.vault.getMarkdownFiles().filter((file) => scope(file.path) && accept(store.fmOf(file)));

      function links(key, label, list, multiple = false) {
        const group = extra.createDiv({ cls: "azur-plot-link-field" });
        group.createDiv({ cls: "azur-plot-field-title", text: label });
        const selected = group.createDiv({ cls: "azur-plot-chips" });
        let values = plotList(initial[key]);
        const render = () => {
          selected.empty();
          values.forEach((value, position) => {
            const found = store.resolve(plotTarget(value), source, inReferenceScope);
            const label = found && !found.hidden ? nameOf(found.file) : "Unavailable note";
            const button = plotButton(selected, `${label} ×`, () => {
              values = values.filter((_, i) => i !== position);
              render();
              group.querySelector(".azur-plot-pick")?.focus();
            }, "azur-plot-chip");
            button.setAttribute("aria-label", `Remove ${label}`);
          });
        };
        render();
        plotButton(group, multiple ? "Link a note" : "Choose note", () => {
          const paths = new Set(values.map((link) => store.resolve(plotTarget(link), source, inReferenceScope)?.file.path));
          const available = list().filter((file) => !paths.has(file.path));
          if (!available.length) {
            feedback.setText(`No available notes for ${label.toLowerCase()}.`);
            return;
          }
          feedback.setText("");
          filePicker(app, available, (file) => {
            values = multiple ? [...values, plotLink(file.path)] : [plotLink(file.path)];
            render();
          }, nameOf, label);
        }, "azur-plot-pick").setAttribute("aria-label", `Choose ${label.toLowerCase()}`);
        fields.set(key, () => multiple ? values : values[0] || "");
      }

      if (kind === "plan") links("plot_manuscript", "Manuscript", () => vaultFiles((fm) => /^manuscript$/i.test(String(fm?.type || ""))));
      if (kind === "thread") links("plot_arc", "Parent arc", () => projectFiles("arc"));
      if (kind === "point") {
        links("plot_threads", "Threads", () => projectFiles("thread"), true);
        links("plot_event", "Historical event", () => vaultFiles(isHistorical));
        links("plot_draft", "Draft chapters or scenes", () => vaultFiles((fm) => !plotKind(fm), inScope), true);
        links("plot_depends_on", "Earlier setup or prerequisites", () => projectFiles("point"), true);
        links("plot_leads_to", "Leads to", () => plotFiles(false, ["point"]), true);
      }
      links("plot_characters", "Characters", () => vaultFiles((fm) => /^character$/i.test(fm?.category || "")), true);
      links("plot_lore", "Related lore", () => vaultFiles((fm) => azurIsEntryFm(fm) && !plotKind(fm)), true);
      links("plot_connections", "Related notes", () => [...plotFiles(false, Object.keys(PLOT_LABELS)), ...vaultFiles((fm) => !plotKind(fm))], true);
      let payoff;
      if (kind === "point") {
        const label = extra.createEl("label", { cls: "azur-plot-check" });
        payoff = label.createEl("input", { type: "checkbox" });
        payoff.checked = initial.plot_expect_payoff === true;
        label.createSpan({ text: "This point sets up a later payoff" });
      }
      if (kind === "possibility") {
        links("plot_anchor", "Attached to", () => projectFiles("arc", "thread", "point"));
        links("plot_rejoin", "Possible rejoin point", () => projectFiles("point"));
      }

      let audience;
      if (AZUR_PRIVACY.viewer) {
        extra.createDiv({ cls: "azur-plot-field-title", text: "Visible to in this vault" });
        audience = azurAudienceControl(plugin, extra, item ? initial.visible_to : []);
      }
      let placeAfterCreate;
      if (kind === "point" && !item && !option && azurMayChange(project?.plan.fm)) {
        const row = form.createEl("label", { cls: "azur-plot-check" });
        placeAfterCreate = row.createEl("input", { type: "checkbox" });
        placeAfterCreate.checked = place;
        row.createSpan({ text: after ? "Place after the selected point" : "Add to the end of story order" });
      }
      const feedback = form.createDiv({ cls: "azur-plot-feedback", attr: { role: "status" } });
      const actions = form.createDiv({ cls: "azur-plot-actions" });
      plotButton(actions, "Cancel", () => this.close());
      const save = actions.createEl("button", { cls: "mod-cta", text: item ? "Save changes" : option ? "Adopt point" : `Create ${PLOT_LABELS[kind]}`, attr: { type: "submit" } });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (save.disabled) return;
        const name = title.value.trim();
        if (!name) { feedback.setText("Enter a name to continue."); title.focus(); return; }
        const date = detailsFields.get("plot_date");
        const changedDate = date && (!item || date.value.trim() !== (loreDateValueText(initial.plot_date) || String(initial.plot_date ?? "").trim()));
        if (changedDate && date.value.trim() && !validLoreDate(date.value)) {
          feedback.setText(`Enter a valid in-world date in ${LORE_DATE_FORMAT} format.`); extra.open = true; date.focus(); return;
        }
        save.disabled = true;
        feedback.setText("Saving…");
        const values = { title: name };
        if (status) values.plot_status = status.value;
        if (kind === "possibility" && !fields.get("plot_anchor")()) {
          extra.open = true;
          feedback.setText("Choose the arc, thread, or point this possibility belongs to.");
          save.disabled = false;
          return;
        }
        if (audience) {
          values.visible_to = audience.value();
          if (!initial.author) values.author = AZUR_PRIVACY.viewer;
        }
        for (const [key, input] of detailsFields) {
          if (key !== "plot_date") values[key] = input.value.trim();
          else if (changedDate) values[key] = loreDateValueText(input.value);
        }
        if (payoff && (payoff.checked || initial.plot_expect_payoff != null)) values.plot_expect_payoff = payoff.checked;
        for (const [key, value] of fields) {
          const next = value();
          if (initial[key] != null || next.length) values[key] = next;
        }
        try {
          let file;
          if (item) { await store.edit(item, values, details.value, original); file = item.file; }
          else if (option) file = await store.adopt(option, scopePath, values, details.value);
          else file = await store.createInPlan(kind, values, details.value, kind === "plan" ? null : project.plan, scopePath);
          this.close();
          await view.afterSave(file, kind, !!placeAfterCreate?.checked, !!item, after);
        } catch (error) {
          feedback.setText(error.message || "Couldn’t save the plot note.");
          save.disabled = false;
        }
      });
      title.focus();
      if (item) title.select();
    }
    onClose() { this.contentEl.empty(); }
  }

  new Editor(app).open();
}

module.exports = { openPlotEditor, plotButton, statusLabel, isHistorical, TEXT_FIELDS, filePicker };

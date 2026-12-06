"use strict";

const { AZUR_TEMPORARY_FACTION, allianceActor, canFormAlliance } = require("./alliances");
const { azurCalendar, azurLoreDate, LORE_DATE_FORMAT, loreDateBefore, loreDateValue, loreDateValueText, loreRangeEnd, loreRangeStart, validLoreDate } = require("./calendar");
const { CFG, LOREBOOK_HISTORY_FOLDER } = require("./config");
const { PLOT_FOLDER } = require("./plot-model");
const { COVER_IMAGE_RE, COVER_WIDTH, coverName, syncCover } = require("./cover");
const { parseDatedImages, datedImageLine } = require("./dated-images");
const { trashUnusedImages } = require("./image-attachments");
const { removeGeneratedInspiration } = require("./inspiration-images");
const { DIPLOMACY_CATEGORIES, DIPLOMACY_FIELDS, TRANSFER, validateDiplomacyEntry } = require("./diplomacy-entry");
const { AZUR_DEFAULT_SCHEMA, AZUR_TEMPLATE_KINDS, azurBaseEntrySchema, azurConfiguredTemplates, azurEntrySchema, azurTemplateProblem } = require("./entry-schema");
const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { AZUR_TIE_DETAILS, AZUR_TIE_KEYS, applySongs, applySummary, azurTieBond, azurTieDetails, azurTieFor, azurTieList, azurTieNorm, azurTieSplit, azurTieStrings, azurTieTidyText, azurTieYaml, readSongs, readSummary, removeCover, songIframe, songParse } = require("./note-text");
const { azurAudienceControl, azurAudienceRaw } = require("./privacy-controls");
const { AZUR_PRIVACY, azurAudienceList, azurFmVisible, azurMayChange, azurPathVisible, azurVisibleLines } = require("./privacy-model");
const { rebuildRecord, diplomacyRecordOptions } = require("./record");
const { checkRelationships, emptyPeriod, hasYears, loadRelationships, relationshipChanges } = require("./relationship-editor");
const { mountRelationships } = require("./relationship-editor-view");
const { RELATIONSHIP_PERIODS, OWNERSHIP_KEY, ITEM_LINKS_KEY, characterCategory, entryRelationshipPeriods, isFactionRelationship,
  parseRelationshipPeriod, periodLinkTarget, relationshipId, relationshipKeysForCategory, relationshipRows,
  relationshipTargetMatches } = require("./relationship-history");
const { azurEnsureFolder } = require("./vault-setup");
const { azurIsEntryFm, azurIsItemCategory, azurOutputFolder, azurScope } = require("./world-scope");

const CATEGORY_FOLDERS = {
  Encyclopedia: { Character: "Characters", Faction: "Factions", House: "Houses", Species: "Species", Item: "Items", Concept: "Concepts", Language: "Languages", Word: "Words" },
  History: { "Historical Event": "Events", Treaty: "Treaties", "Faction Membership": "Faction Memberships", "Faction Transfer": "Faction Transfers" },
  Location: { Kingdom: "Kingdoms", Region: "Regions", City: "Cities", Landmark: "Landmarks" },
};

let entryTabSequence = 0;

function azurNewEntry(plugin) {
  // Load the Obsidian API inside the function, not at file top.
  const obsidian = require("obsidian");

  // Remove characters that are illegal in file names and in [[links]].
  const cleanName = (s) => String(s || "").replace(/[\\\/:*?"<>|#^[\]]/g, "").trim();

  // Split a comma separated string into trimmed, non-empty parts.
  const parseList = (raw) =>
    String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);
  const isLink = (field) => field.kind === "link" || field.kind === "links";
  const linkValues = (value) => Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
  const valueChanged = (field, before, after) => {
    if (!isLink(field)) return String(before ?? "").trim() !== String(after ?? "").trim();
    if (before === after) return false;
    const a = linkValues(before), b = linkValues(after);
    return a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]));
  };

  const linkParts = (raw) => {
    const text = String(raw ?? "").trim();
    const wiki = /^!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]$/.exec(text);
    if (wiki) return { path: wiki[1].split("#")[0].trim(), alias: wiki[2] };
    const markdown = /^!?\[([^\]]+)\]\((?:<([^>]+)>|(.+))\)$/.exec(text);
    if (markdown) {
      let path = (markdown[2] || markdown[3]).split("#")[0];
      try { path = decodeURIComponent(path); } catch (e) { /* keep the original path */ }
      return { path, alias: markdown[1] };
    }
    return { path: text.split("#")[0].trim() };
  };
  const linkFile = (raw, sourcePath) => {
    const { path } = linkParts(raw);
    return path && !/^(?:[a-z]+:|\/\/)/i.test(path)
      ? plugin.app.metadataCache.getFirstLinkpathDest(path, sourcePath) : null;
  };
  const unresolvedTarget = (text) => {
    text = String(text ?? "").trim();
    const target = (/^\[\[([^\]|]+)\]\]$/.exec(text)?.[1] || text).trim();
    return target && !/[\[\]|\\\x00-\x1f\x7f]/.test(target) && !/^(?:[a-z]+:|\/\/|#)/i.test(target) ? target : "";
  };
  const periodValues = (periods) => periods?.map(({ from, to }) => [loreDateValue(from), loreDateValue(to)]) || null;
  const samePeriods = (a, b) => JSON.stringify(periodValues(a)) === JSON.stringify(periodValues(b));
  const noteLink = (file, sourcePath) => {
    const target = file.path.replace(/\.md$/i, "");
    const canonical = `[[${target}]]`;
    const resolvesToFile = (link) => linkFile(link, sourcePath)?.path === file.path;
    const isRootDuplicate = !target.includes("/") && plugin.app.vault.getMarkdownFiles().some(
      (other) => other.path !== file.path && other.basename.toLowerCase() === file.basename.toLowerCase(),
    );
    if (!isRootDuplicate && resolvesToFile(canonical)) return canonical;
    const from = sourcePath.split("/").slice(0, -1);
    const to = target.split("/");
    let shared = 0;
    while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
    const relative = "../".repeat(from.length - shared) + to.slice(shared).join("/");
    const generated = plugin.app.fileManager.generateMarkdownLink(file, sourcePath);
    const candidates = [`[[/${target}]]`, `[[${from.length === shared ? "./" : ""}${relative}]]`,
      /^\[\[/.test(generated) ? generated : null, `[[${file.path}]]`, canonical];
    return candidates.find((candidate) => candidate && resolvesToFile(candidate)) || null;
  };

  const textLabel = (component, label) => {
    (component.inputEl || component.selectEl).setAttribute("aria-label", label);
    return component;
  };

  // Quote a plain YAML value only when YAML would misread it.
  const yamlScalar = (value, asString = false) => {
    const s = String(value);
    const risky =
      (asString && /^[-+]?(?:\d|\.\d)/.test(s)) ||
      /[\x00-\x1f\x7f]/.test(s) ||
      /[:#"'\\]/.test(s) ||
      s !== s.trim() ||
      /^[\[\]{}&*!|>%@`,?-]/.test(s) ||
      /^(true|false|null|yes|no|on|off|~)$/i.test(s);
    return risky ? JSON.stringify(s) : s;
  };

  // Build the YAML lines for one field, following the rule for its kind.
  const fieldLines = (field, raw) => {
    const key = /^[A-Za-z_][\w-]*$/.test(field.key) ? field.key : JSON.stringify(field.key);
    if (field.kind === "list") {
      const items = field.key === "role"
        ? (String(raw ?? "").match(/(?:\[\[[^\]\r\n]+\]\]|[^,])+/g) || []).map((item) => item.trim()).filter(Boolean)
        : parseList(raw);
      return items.length
        ? [`${key}:`, ...items.map((i) => `  - ${yamlScalar(i, true)}`)]
        : [`${key}: []`];
    }
    if (field.kind === "links") {
      const items = linkValues(raw);
      return items.length
        ? [`${key}:`, ...items.map((value) => "  - " + JSON.stringify(value))]
        : [`${key}: []`];
    }
    if (field.kind === "link") {
      const [value] = linkValues(raw);
      return [value != null ? `${key}: ${JSON.stringify(value)}` : `${key}:`];
    }
    // Quoted dates keep the in-world calendar independent of YAML date coercion.
    const v = String(raw ?? "").trim();
    const value = field.kind === "date" ? JSON.stringify(loreDateValueText(raw) || v) : yamlScalar(v, field.kind !== "number");
    return [v ? `${key}: ${value}` : `${key}:`];
  };

  // Local time formatted as YYYY-MM-DDTHH:mm.
  const timestamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
      `T${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  // Assemble the note text: frontmatter, heading and optional summary callout.
  const buildNote = (entry) => {
    const { name, type, category, own, common, values, argument, cover, songs, complete, body } = entry;
    const lines = ["---", `type: ${yamlScalar(type, true)}`, `category: ${yamlScalar(category, true)}`];
    // Category fields come first, then the common fields.
    for (const f of [...own, ...common]) lines.push(...fieldLines(f, values[f.key]));
    if (entry.tie && entry.tie.length) lines.push(...azurTieYaml(entry.tie));
    // who wrote it and who may see it (only when a name is set on this device)
    if (entry.author) lines.push(`author: ${yamlScalar(entry.author, true)}`);
    if (Array.isArray(entry.visibleTo)) lines.push(...azurVisibleLines(entry.visibleTo));
    const now = timestamp();
    lines.push(cover ? `cover_image: ${yamlScalar(cover)}` : 'cover_image: ""', ...(cover && entry.focus ? [`cover_focus: ${JSON.stringify(entry.focus)}`] : []), `complete: ${complete ? "true" : "false"}`, `created: ${now}`, `updated: ${now}`, "---");
    lines.push("", `# ${name}`);
    if (cover) lines.push(`![[${cover}|${COVER_WIDTH}]]`);
    const arg = String(argument || "").trim();
    if (arg) {
      lines.push("", "> [!summary]", ...arg.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
    }
    const iframes = [];
    for (const u of String(songs || "").split(/\r?\n/)) {
      const song = songParse(u);
      if (song) iframes.push(songIframe(song));
    }
    if (iframes.length) lines.push("", "## Theme song", "", ...iframes);
    if (body.trim()) return lines.join("\n") + "\n\n" + body + (body.endsWith("\n") ? "" : "\n");
    return lines.join("\n") + "\n";
  };

  // Lists the pictures in the vault, searchable by name.
  class AzurImagePicker extends obsidian.FuzzySuggestModal {
    constructor(app, onChoose) {
      super(app);
      this.onChoose = onChoose;
      this.setPlaceholder("Search pictures");
    }
    getItems() {
      return this.app.vault.getFiles().filter((f) => COVER_IMAGE_RE.test(f.name));
    }
    getItemText(file) { return file.path; }
    onChooseItem(file) { this.onChoose(file); }
  }

  class AzurNotePicker extends obsidian.FuzzySuggestModal {
    constructor(app, sourcePath, selected, onChoose, accept, allowUnresolved = !accept) {
      super(app);
      this.sourcePath = sourcePath;
      this.onChoose = onChoose;
      this.allowUnresolved = allowUnresolved;
      this.setPlaceholder("Search titles, aliases, or paths");
      this.setInstructions([{ command: "↑ ↓", purpose: "choose" }, { command: "↵", purpose: "select" }, { command: "esc", purpose: "cancel" }]);
      this.choices = app.vault.getMarkdownFiles().filter((file) => !selected.has(file.path) && azurPathVisible(file.path) && (!accept || accept(file))).map((file) => {
        const fm = app.metadataCache.getFileCache(file)?.frontmatter;
        const aliases = [...linkValues(fm?.aliases), ...linkValues(fm?.alias)].filter((alias) => typeof alias === "string");
        const title = typeof fm?.title === "string" && fm.title.trim() ? fm.title.trim() : file.basename;
        return { file, title, aliases, search: [title, ...aliases, file.path].join(" ") };
      });
    }
    getItems() { return this.choices; }
    getItemText(choice) { return choice.search; }
    getSuggestions(query) {
      const text = query.trim();
      const matches = super.getSuggestions(text);
      const target = unresolvedTarget(text);
      if (this.allowUnresolved && target && !linkFile(target, this.sourcePath)) {
        return [...matches.slice(0, Math.max(0, this.limit - 1)), {
          item: { target }, match: { score: 0, matches: [] },
        }];
      }
      return matches;
    }
    renderSuggestion({ item }, el) {
      if (!item.file) {
        el.createDiv({ text: `Add unresolved link: ${item.target}` });
        return;
      }
      el.createDiv({ text: item.title });
      el.createDiv({ cls: "azur-editor-note-detail", text: item.file.path });
      if (item.aliases.length) el.createDiv({ cls: "azur-editor-note-detail", text: `Aliases: ${item.aliases.join(" · ")}` });
    }
    onChooseItem(item) { this.onChoose(item); }
  }

  class EntryTemplatesModal extends obsidian.Modal {
    onOpen() {
      this.contentEl.addClass("azur-dialog");
      this.renderList();
    }
    onClose() { this.contentEl.empty(); }

    heading(title) {
      this.contentEl.empty();
      this.contentEl.createEl("h2", { text: title });
    }

    renderList() {
      this.heading("Entry templates");
      this.contentEl.createEl("p", { cls: "setting-item-description", text: "Custom templates add categories to the guided entry form. Built-in and legacy schema categories are unchanged." });
      const templates = azurConfiguredTemplates(plugin.settings);
      if (!templates.length) this.contentEl.createEl("p", { text: "No custom templates yet." });
      for (const template of templates) {
        new obsidian.Setting(this.contentEl)
          .setName(`${template.type} / ${template.category}`)
          .setDesc(template.folder || "Uses the entry type’s default folder")
          .addButton((b) => b.setButtonText("Edit").setTooltip(`Edit ${template.category}`).onClick(() => this.renderEditor(template)))
          .addButton((b) => b.setButtonText("Delete").setTooltip(`Delete ${template.category}`).onClick(() => this.confirmDelete(template)));
      }
      new obsidian.Setting(this.contentEl).addButton((b) => b.setButtonText("New template").setCta()
        .onClick(() => this.renderEditor(null)));
    }

    confirmDelete(template) {
      this.heading("Delete entry template?");
      this.contentEl.createEl("p", { text: `“${template.type} / ${template.category}” will no longer be available for new entries. Existing notes will not be changed or deleted.` });
      const error = this.contentEl.createDiv({ cls: "azur-editor-template-error", attr: { role: "status" } });
      new obsidian.Setting(this.contentEl)
        .addButton((b) => { b.setButtonText("Cancel").onClick(() => this.renderList()); b.buttonEl.focus(); })
        .addButton((b) => b.setButtonText("Delete template").setWarning().onClick(() => this.persist(template, null, error)));
    }

    renderEditor(original) {
      this.heading(original ? "Edit entry template" : "New entry template");
      const { contentEl } = this;
      const base = azurBaseEntrySchema(plugin.settings);
      const knownTypes = new Set([
        ...Object.keys(base.types), ...azurConfiguredTemplates(plugin.settings, base).map((entry) => entry.type),
      ]);
      const draft = original ? { ...original } : { type: knownTypes.values().next().value, category: "", folder: "", body: "" };
      draft.fields = original ? original.fields.map((field) => ({
        ...field, choices: (field.options || []).filter(Boolean).join("\n"),
      })) : [];
      const newTypeChoice = "new";
      const typeSetting = new obsidian.Setting(contentEl).setName("Entry type");
      const newType = contentEl.createDiv();
      let customTypeInput;
      new obsidian.Setting(newType).setName("New type name").addText((input) => {
        customTypeInput = textLabel(input, "New type name");
        input.setPlaceholder("Type name").onChange((value) => { draft.type = value; });
      });
      newType.hidden = true;
      typeSetting.addDropdown((input) => {
        for (const type of knownTypes) input.addOption(`type:${type}`, type);
        textLabel(input, "Entry type").addOption(newTypeChoice, "New type…")
          .setValue(`type:${draft.type}`).onChange((value) => {
            newType.hidden = value !== newTypeChoice;
            draft.type = newType.hidden ? value.slice(5) : customTypeInput.getValue();
            if (!newType.hidden) customTypeInput.inputEl.focus();
          });
      });
      new obsidian.Setting(contentEl).setName("Category")
        .setDesc(original ? "Renaming or changing the type does not migrate existing notes." : "Required. Appears in the guided entry form.")
        .addText((input) => {
          textLabel(input, "Category").setValue(draft.category).onChange((value) => { draft.category = value; });
          input.inputEl.focus();
        });
      new obsidian.Setting(contentEl).setName("Target folder (optional)")
        .setDesc("Vault-relative path. Use / for the vault root, or leave blank for the entry type’s default folder.")
        .addText((input) => textLabel(input, "Target folder").setValue(draft.folder).onChange((value) => { draft.folder = value; }));
      const starter = new obsidian.Setting(contentEl).setName("Starter Markdown (optional)");
      starter.settingEl.addClass("azur-editor-starter");
      starter
        .setDesc("Included only in new notes. Editable before a note is created.")
        .addTextArea((input) => {
          textLabel(input, "Starter Markdown").setValue(draft.body).onChange((value) => { draft.body = value; });
          input.inputEl.rows = 5;
        });
      new obsidian.Setting(contentEl).setName("Fields").setHeading();
      const fieldsEl = contentEl.createDiv();
      let addFieldButton;
      const renderFields = () => {
        fieldsEl.empty();
        const inputs = [];
        for (const [index, field] of draft.fields.entries()) {
          const number = index + 1;
          const row = fieldsEl.createDiv({ cls: "azur-editor-template-field" });
          new obsidian.Setting(row).setName(`Field ${number}`).setHeading()
            .addButton((b) => b.setButtonText("Remove").setTooltip(`Remove field ${number}`).onClick(() => {
              draft.fields.splice(index, 1);
              const remaining = renderFields();
              (remaining[index] || remaining.at(-1) || addFieldButton).focus();
            }));
          new obsidian.Setting(row).setName("Property key").addText((input) => {
            textLabel(input, `Property key for field ${number}`).setPlaceholder("e.g. related_to")
              .setValue(field.key).onChange((value) => { field.key = value; });
            inputs.push(input.inputEl);
          });
          new obsidian.Setting(row).setName("Label").addText((input) =>
            textLabel(input, `Label for field ${number}`).setValue(field.label).onChange((value) => { field.label = value; }));
          const kind = new obsidian.Setting(row).setName("Kind");
          const options = row.createDiv();
          kind.addDropdown((input) =>
            textLabel(input, `Kind for field ${number}`).addOptions(AZUR_TEMPLATE_KINDS).setValue(field.kind).onChange((value) => {
              field.kind = value;
              options.hidden = value !== "select";
            }));
          new obsidian.Setting(options).setName("Options").setDesc("One option per line.")
            .addTextArea((input) => textLabel(input, `Options for field ${number}`).setValue(field.choices)
              .onChange((value) => { field.choices = value; }));
          options.hidden = field.kind !== "select";
        }
        return inputs;
      };
      new obsidian.Setting(contentEl).addButton((b) => {
        addFieldButton = b.buttonEl;
        b.setButtonText("Add field").onClick(() => {
          draft.fields.push({ key: "", label: "", kind: "text", choices: "" });
          renderFields().at(-1).focus();
        });
      });
      renderFields();
      const error = contentEl.createDiv({ cls: "azur-editor-template-error", attr: { role: "status" } });
      new obsidian.Setting(contentEl)
        .addButton((b) => b.setButtonText("Cancel").onClick(() => this.renderList()))
        .addButton((b) => b.setButtonText("Save template").setCta().onClick(() => {
          const template = {
            type: draft.type.trim(),
            category: draft.category.trim(),
            folder: draft.folder.trim(),
            body: draft.body,
            fields: draft.fields.map(({ key, label, kind, choices }) => ({
              key: key.trim(), label: label.trim(), kind,
              ...(kind === "select" ? { options: ["", ...choices.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)] } : {}),
            })),
          };
          this.persist(original, template, error);
        }));
    }

    async persist(original, template, error) {
      if (this.saving) return;
      const base = azurBaseEntrySchema(plugin.settings);
      const templates = azurConfiguredTemplates(plugin.settings, base);
      const index = original ? templates.findIndex(({ type, category }) => type === original.type && category === original.category) : -1;
      if (original && index < 0) { error.setText("This template no longer exists. Reopen the template list."); return; }
      if (template) {
        const problem = azurTemplateProblem(template, base, templates.filter((_, at) => index !== at));
        if (problem) { error.setText(problem); return; }
        if (template.folder && this.app.vault.getAbstractFileByPath(template.folder) instanceof obsidian.TFile) {
          error.setText("The target folder points to a file. Enter a folder path.");
          return;
        }
      }
      templates.splice(index < 0 ? templates.length : index, index < 0 ? 0 : 1, ...(template ? [template] : []));
      const old = plugin.settings.entryTemplates;
      this.saving = true;
      plugin.settings.entryTemplates = templates;
      error.setText("");
      try {
        await plugin.saveSettings();
      } catch (e) {
        plugin.settings.entryTemplates = old;
        error.setText(`Could not save templates: ${e.message}`);
        return;
      } finally {
        this.saving = false;
      }
      plugin.applyConfig();
      this.renderList();
      new obsidian.Notice(template ? "Entry template saved" : "Entry template deleted");
    }
  }

  // Modal that collects type, category, name, fields and the optional summary.
  class NewEntryModal extends obsidian.Modal {
    // `seed` ({ name, type, category, values }) starts a new entry on a given type, category and name, with some properties filled in.
    constructor(app, init, seed) {
      super(app);
      this.file = (init && init.file) || null;      // set when editing an existing note
      this.temporaryFactionSource = seed?.temporaryFactionSource || null;
      this.historySource = seed?.historySource || null;
      this.afterCreate = seed?.onCreated || null;
      this.schema = init?.schema || azurEntrySchema(plugin.settings);
      this.typeNames = Object.keys(this.schema.types).filter((type) => this.categoriesFor(type).length || type === init?.type);
      this.type = this.typeNames[0];
      this.category = this.categoriesFor(this.type)[0];
      if (!init) {
        // start where the last new entry was made
        const lt = plugin.settings && plugin.settings.lastEntryType, lc = plugin.settings && plugin.settings.lastEntryCategory;
        if (lt && this.typeNames.includes(lt)) {
          this.type = lt;
          const cats = this.categoriesFor(lt);
          this.category = cats.includes(lc) ? lc : cats[0];
        }
      }
      this.name = "";
      this.argument = "";
      this.cover = "";
      this.focus = "";
      this.songs = "";
      this.complete = false;
      this.datedImages = parseDatedImages(init?.frontmatter?.dated_images).map((entry) => ({ ...entry }));
      this.initialDatedImages = JSON.stringify(this.datedImageLines());
      this.inspirationImages = parseDatedImages(init?.frontmatter?.inspiration_images).map((entry) => ({ ...entry }));
      this.initialInspirationImages = JSON.stringify(this.datedImageLines(this.inspirationImages, "inspiration_images"));
      this.removedImages = new Set();
      this.focusRelationships = init?.focusRelationships === true;
      this.focusField = init?.focusField || "";   // a property key, "cover_image", "summary" or "relationships": open its tab and focus it
      this.datedPortraitYear = init?.datedPortraitYear;
      this.values = Object.create(null);
      // what is said about each family tie (marriage dates, adopted, step, foster), by the note the link points at
      this.details = new Map();
      this.legacyTieKeys = new Set();   // family fields whose links still carry words after them
      this.initialTie = [];             // the tie_details lines the note has now
      this.body = this.template()?.body || "";
      this.busy = false;
      if (init) {
        this.type = init.type;
        this.category = init.category;
        this.name = init.name || "";
        this.argument = init.argument || "";
        this.cover = init.cover || "";
        this.focus = init.focus || "";
        this.songs = init.songs || "";
        this.complete = !!init.complete;
        this.initial = { frontmatter: init.frontmatter || {}, argument: this.argument,
          cover: this.cover, focus: this.focus, songs: this.songs, complete: this.complete, category: this.category,
          hasGeneratedInspiration: init.hasGeneratedInspiration };
        this.loadTies(init.frontmatter || {});
      }
      if (seed && !init) {
        if (seed.type && this.typeNames.includes(seed.type)) {
          this.type = seed.type;
          const cats = this.categoriesFor(seed.type);
          this.category = cats.includes(seed.category) ? seed.category : cats[0];
        }
        this.name = cleanName(seed.name);
        // properties to start with, by key: { language: ["[[Kelvic]]"] }
        if (seed.values && typeof seed.values === "object") Object.assign(this.values, seed.values);
        this.body = this.template()?.body || "";
      }
      if (relationshipKeysForCategory(this.category).length) this.loadRelationships();
      if (characterCategory(this.category)) this.loadCharacterItems();
      this.prefillItemOwners();
    }

    categoriesFor(type) {
      return Object.keys(this.schema.types[type].categories).filter((category) =>
        this.file || type !== "Encyclopedia" || category !== "Event");
    }

    template() { return this.schema.types[this.type].categories[this.category]?.template; }

    baseFolder() {
      const folders = plugin.settings?.entryFolders || {};
      return obsidian.normalizePath(this.template()?.folder ||
        (Object.prototype.hasOwnProperty.call(folders, this.type) && folders[this.type]) ||
        (this.type === "History" ? LOREBOOK_HISTORY_FOLDER : this.type));
    }

    folder() {
      const base = this.baseFolder();
      const categoryFolder = Object.hasOwn(CATEGORY_FOLDERS, this.type) && CATEGORY_FOLDERS[this.type][this.category];
      const folder = base && base !== "/" && categoryFolder && !this.template()?.folder
        ? obsidian.normalizePath(base + "/" + categoryFolder) : base;
      const source = this.temporaryFactionSource?.path || ((this.isDiplomacyEntry() || this.afterCreate) && this.historySource);
      if (source && !azurScope(plugin.settings, source)([folder === "/" ? "" : folder, "New entry.md"].filter(Boolean).join("/"))) {
        const parent = source.split("/").slice(0, -1).join("/");
        const plotFolderAt = source.lastIndexOf(`/${PLOT_FOLDER}/`);
        if (this.afterCreate && plotFolderAt >= 0) return source.slice(0, plotFolderAt) + "/Historical Events";
        return this.afterCreate ? [parent, "History"].filter(Boolean).join("/") : parent;
      }
      return folder;
    }

    targetPath(name) {
      const folder = this.folder();
      return folder === "/" || !folder ? `${name}.md` : `${folder}/${name}.md`;
    }

    existingEntry(name, path) {
      const { vault } = this.app;
      const existing = vault.getAbstractFileByPath(path);
      if (existing) return existing;
      const base = this.baseFolder();
      const legacy = base && base !== "/" ? base + "/" + name + ".md" : name + ".md";
      if (legacy === path || !azurScope(plugin.settings, path)(legacy)) return null;
      const file = vault.getAbstractFileByPath(legacy);
      if (!(file instanceof obsidian.TFile)) return null;
      const fm = this.noteMetadata(file);
      return fm?.type === this.type && fm.category === this.category ? file : null;
    }

    initialValue(field) {
      return readValue(field, this.initial?.frontmatter[field.key]);
    }

    // Read what the note says about its family ties: its tie_details list, or words written after a link in an
    // older note. Those words are moved into tie_details the next time the entry is saved.
    loadTies(fm) {
      const said = azurTieDetails(fm);
      for (const key of AZUR_TIE_KEYS) for (const raw of linkValues(fm[key])) {
        const sp = azurTieSplit(raw), n = azurTieNorm(sp.link);
        if (!n) continue;
        if (sp.text) this.legacyTieKeys.add(key);
        const text = azurTieFor(said, sp.link) || sp.text;
        if (text) this.details.set(n, text);
      }
      this.initialTie = azurTieList(fm[AZUR_TIE_DETAILS]);
    }

    // The family fields of this form, and the tie_details lines for the links they hold now.
    tieFields(own, common) { return [...own, ...common].filter((f) => f.kind === "links" && AZUR_TIE_KEYS.includes(f.key)); }
    tieStrings(fields) {
      const groups = fields.map((f) => linkValues(this.valueFor(f)));
      const details = new Map(this.details);
      if (characterCategory(this.category)) {
        const links = this.relationshipDrafts.filter((card) => AZUR_TIE_KEYS.includes(card.key)).map(({ link }) => link);
        for (const link of links) {
          const id = this.relationshipIdentity(link);
          if (this.relationshipDetails.has(id)) details.set(azurTieNorm(link), this.relationshipDetails.get(id));
        }
        groups.push(links);
      }
      return azurTieStrings(groups, details);
    }

    valueFor(field) {
      return Object.hasOwn(this.values, field.key) ? this.values[field.key] : this.initialValue(field);
    }

    // Category fields take precedence when a legacy schema repeats a common key.
    fieldsFor() {
      const t = this.schema.types[this.type];
      const allowsField = (field) =>
        (field.key !== "owners" || azurIsItemCategory(this.category)) &&
        (field.key !== "role" || !characterCategory(this.category));
      let own = (t.categories[this.category]?.fields || []).filter(allowsField);
      if (this.sourceAllianceActor() === "organization") {
        const factionFields = AZUR_DEFAULT_SCHEMA.types.Encyclopedia.categories.Faction.fields;
        const has = new Set([...own, ...(t.common || [])].map((field) => field.key));
        own = [...own, ...factionFields.filter((field) => ["allies", "members"].includes(field.key) && !has.has(field.key))];
      }
      if (this.temporaryFactionSource) own = own.filter((field) => ["faction_type", "allies", "members"].includes(field.key));
      const ownKeys = new Set(own.map((field) => field.key));
      return {
        common: (t.common || []).filter((field) => allowsField(field) && !ownKeys.has(field.key) &&
          !(this.isDiplomacyEntry() && this.category === TRANSFER && field.key === "end")),
        own,
      };
    }

    isDiplomacyEntry() { return this.type === "History" && DIPLOMACY_CATEGORIES.includes(this.category); }

    onOpen() {
      const { contentEl } = this;
      contentEl.empty();
      contentEl.addClass("azur-entry-form", "azur-dialog");
      const formTitle = this.temporaryFactionSource ? "New temporary faction" :
        this.isDiplomacyEntry() ? (this.file ? "Edit " : "New ") + this.category.toLowerCase() :
          this.file ? this.file.basename : "New entry";
      contentEl.createEl("h2", { text: formTitle });
      // where the note will be saved, kept up to date as the name and category change
      this.pathEl = contentEl.createDiv({ cls: "azur-entry-path" });
      this.tabList = contentEl.createDiv({ cls: "azur-entry-tabs", attr: { role: "tablist", "aria-label": "Entry sections" } });
      const v2 = contentEl.ownerDocument?.documentElement.classList.contains("lorebook-v2");
      const columns = v2 ? contentEl.createDiv({ cls: "azur-entry-columns" }) : contentEl;
      this.tabScroll = columns.createDiv({ cls: "azur-entry-body" });
      this.entryPreview = v2 ? columns.createEl("aside", { cls: "azur-entry-preview", attr: { "aria-label": "Entry preview" } }) : null;
      this.editorTabs = [];
      this.activeEditorTab = null;
      const props = this.propertiesSection = this.makeEditorTab("Overview");

      // 1. What is it: type and category as choices, then the name
      const basics = props.body.createDiv({ cls: "azur-entry-basics" });
      this.typeEl = basics.createDiv();
      this.categoryEl = basics.createDiv();
      if (this.temporaryFactionSource) {
        this.typeEl.setText("Temporary alliance · Faction");
        this.categoryEl.hidden = true;
      } else {
        this.renderType();
        this.renderCategory();
      }

      // Name: required, and Enter submits.
      if (!this.file) new obsidian.Setting(basics)
        .setName("Name")
        .addText((t) => {
          t.setPlaceholder("Entry name");
          if (this.name) t.setValue(this.name);
          t.onChange((v) => { this.name = v; this.updatePath(); });
          t.inputEl.addEventListener("blur", () => {
            if (this.prefillItemOwners()) this.renderRelationships();
          });
          t.inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              this.submit();
            }
          });
          setTimeout(() => t.inputEl.focus(), 0);
        });

      // Who may see the entry: only when a name is set on this device, and for the author
      this.audience = null;
      if (AZUR_PRIVACY.viewer && azurMayChange(this.initial?.frontmatter)) {
        new obsidian.Setting(basics)
          .setName("Visible to")
          .setDesc("Everyone, only you, or chosen groups and people. Others do not see the entry in Lorebook.");
        const fmNow = this.initial?.frontmatter || this.noteMetadata(this.temporaryFactionSource);
        const seededPrivate = this.historySource && azurAudienceList(this.noteMetadata(this.app.vault.getAbstractFileByPath(this.historySource))?.visible_to) !== null;
        this.audience = azurAudienceControl(plugin, basics, fmNow && Object.hasOwn(fmNow, "visible_to") ? fmNow.visible_to : seededPrivate ? [] : null);
      }

      // 2. The properties of this category
      this.fieldsEl = props.body.createDiv({ cls: "azur-entry-fields" });
      this.renderFields();

      this.relationshipSection = this.makeEditorTab("Relationships");
      this.factionTiesSection = this.makeEditorTab("Faction ties");
      const relationshipControl = this.renderRelationships();
      if (this.focusRelationships) {
        this.relationshipSection.open();
        setTimeout(() => relationshipControl?.focus(), 0);
      }

      if (this.focusField) setTimeout(() => this.focusEntryField(this.focusField, relationshipControl), 0);

      // 3. Optional extras, folded until needed (open when they already hold something)
      const picSec = this.imageSection = this.makeEditorTab("Images");
      const picBody = picSec.body;
      // Optional cover picture: one already in the vault, or a file from the computer.
      const pic = new obsidian.Setting(picBody)
        .setName("Cover picture (optional)")
        .setDesc("Shown under the title. Leave it empty for a note without a picture.");
      const chosen = pic.descEl.createDiv({ text: "No picture chosen" });
      pic.settingEl?.setAttribute?.("data-azur-field", "cover_image");
      const showCover = () => {
        chosen.setText(this.cover ? "Chosen: " + this.cover : "No picture chosen");
        if (typeof this.refreshFocus === "function") this.refreshFocus();
        this.refreshEntryPreview();
      };
      showCover();
      pic.addButton((b) => b.setButtonText("Choose from vault").onClick(() => {
        new AzurImagePicker(this.app, (file) => {
          this.importedCover = null;
          this.cover = this.app.metadataCache.fileToLinktext(file, "");
          showCover();
        }).open();
      }));
      pic.addButton((b) => b.setButtonText("Add from computer").onClick(() => this.addFromComputer(showCover)));
      pic.addButton((b) => b.setButtonText("Clear").onClick(() => {
        this.queueImageRemoval(this.cover, this.importedCover);
        this.importedCover = null;
        this.cover = "";
        showCover();
      }));

      // Face position: click on the face so small square crops (family tree, relations
      // wheel) centre on it. Left empty, the plugin finds the face by itself.
      const focusSetting = new obsidian.Setting(picBody)
        .setName("Face position (optional)")
        .setDesc("Click on the face in the picture, and slide the zoom to choose how close the crop is. Left empty, the face is found automatically.");
      const picker = picBody.createDiv({ cls: "azur-focus-picker" });
      // the dot is positioned in percent of the picture, so both sit in a frame around the picture only
      const frame = picker.createDiv({ cls: "azur-focus-frame" });
      const pickImg = frame.createEl("img", { cls: "azur-focus-img" });
      const pickDot = frame.createDiv({ cls: "azur-focus-dot" });
      const pickCrop = picker.createDiv({ cls: "azur-focus-crop" });
      const cropImg = pickCrop.createEl("img");
      // the zoom: a vertical slider, close at the top, the whole picture at the bottom
      const zoomCol = picker.createDiv({ cls: "azur-focus-zoom" });
      zoomCol.createSpan({ cls: "azur-focus-zlabel", text: "Zoom" });
      const zIn = zoomCol.createEl("button", { cls: "azur-focus-zbtn", text: "+", attr: { type: "button", "aria-label": "Zoom in" } });
      const zRange = zoomCol.createDiv({ cls: "azur-focus-zslider" }).createEl("input", { cls: "azur-focus-zrange", type: "range", attr: { min: "100", max: "400", step: "5", value: "100", "aria-label": "Zoom" } });
      const zOut = zoomCol.createEl("button", { cls: "azur-focus-zbtn", text: "−", attr: { type: "button", "aria-label": "Zoom out" } });
      const zVal = zoomCol.createSpan({ cls: "azur-focus-zval", text: "100%" });
      const pf = () => plugin.azurFocus;
      const place = () => {
        const f = pf() && pf().parse(this.focus);
        pickDot.style.display = f ? "block" : "none";
        if (f) { pickDot.style.left = f.x + "%"; pickDot.style.top = f.y + "%"; }
        const pct = Math.round(((f && f.z) || 1) * 100);
        zRange.value = String(pct);
        zVal.setText(pct + "%");
        // a live preview of the crop with the chosen point and zoom
        const nw = pickImg.naturalWidth, nh = pickImg.naturalHeight;
        if (nw && nh && pf()) {
          // the crop is worked out for the box as it really is on the screen, so the point stays in the middle of it
          const bw = pickCrop.clientWidth || 96, bh = pickCrop.clientHeight || 96;
          const c = pf().crop(nw, nh, bw, bh, f || { x: 50, y: 50 });
          cropImg.style.cssText = `position:absolute;left:${c.x}px;top:${c.y}px;width:${c.w}px;height:${c.h}px`;
          cropImg.src = pickImg.src;
        }
      };
      const curZoom = () => { const f = pf() && pf().parse(this.focus); return (f && f.z) || 1; };
      // the point to zoom on: the one chosen, else the one the plugin finds for this picture
      const setZoom = (z) => {
        if (!pf()) return;
        const f = pf().parse(this.focus) || pf().get({ cover_image: this.cover }, "");
        this.focus = pf().format({ x: f.x, y: f.y, z: Math.max(1, Math.min(4, z)) });
        place();
      };
      zRange.addEventListener("input", () => setZoom(Number(zRange.value) / 100));
      zIn.addEventListener("click", () => setZoom(curZoom() + 0.25));
      zOut.addEventListener("click", () => setZoom(curZoom() - 0.25));
      pickImg.addEventListener("load", place);
      pickImg.addEventListener("click", (ev) => {
        if (!pf()) return;
        const r = pickImg.getBoundingClientRect();
        if (!r.width || !r.height) return;
        this.focus = pf().format({ x: ((ev.clientX - r.left) / r.width) * 100, y: ((ev.clientY - r.top) / r.height) * 100, z: curZoom() });
        place();
      });
      this.refreshFocus = () => {
        const file = pf() && this.cover ? pf().imageFileFor({ cover_image: this.cover }, "") : null;
        if (this._focusFor !== undefined && this._focusFor !== this.cover) this.focus = "";
        this._focusFor = this.cover;
        picker.style.display = file ? "flex" : "none";
        if (file) {
          const src = this.app.vault.getResourcePath(file);
          if (pickImg.getAttribute("src") !== src) pickImg.setAttribute("src", src);
          place();
        }
      };
      focusSetting.addButton((b) => b.setButtonText("Find face").onClick(async () => {
        const file = pf() && this.cover ? pf().imageFileFor({ cover_image: this.cover }, "") : null;
        if (!file) { new obsidian.Notice("Choose a picture first."); return; }
        try { const found = await pf().detect(file); this.focus = pf().format({ x: found.x, y: found.y, z: curZoom() }); place(); } catch (e) { new obsidian.Notice("Could not find a face in that picture."); }
      }));
      focusSetting.addButton((b) => b.setButtonText("Reset").onClick(() => { this.focus = ""; place(); }));
      this.refreshFocus();

      const gallery = picBody.createDiv({ cls: "azur-entry-gallery" });
      gallery.createEl("h3", { text: "Additional images" });
      gallery.createEl("p", { cls: "azur-entry-gallery-help", text: "Choose how each image is used and optionally when it applies. Removed images go to trash when you save if they have no other references." });
      this.renderImageCollection(gallery);
      if (this.datedPortraitYear !== undefined) picSec.open();

      const textSec = this.makeEditorTab("Content");
      const textBody = textSec.body;
      // Optional one or two sentence summary, written as a callout.
      const argSetting = new obsidian.Setting(textBody)
        .setName("Argumentum (one or two sentences, optional)")
        .addTextArea((ta) => {
          ta.setPlaceholder("Short summary shown in a callout").setValue(this.argument);
          ta.onChange((v) => { this.argument = v; this.refreshEntryPreview(); });
          ta.inputEl.rows = 6;
        });
      argSetting.settingEl.addClass("azur-entry-wide");
      argSetting.settingEl.setAttribute("data-azur-field", "summary");

      // Theme songs: one Spotify link per row. They become a Theme song section.
      const songSetting = new obsidian.Setting(textBody)
        .setName("Theme songs (optional)")
        .setDesc("Spotify links, one per line. Each shows as a song card under a Theme song heading.");
      songSetting.settingEl.addClass("azur-entry-wide");
      const songList = songSetting.controlEl.createDiv({ cls: "azur-entry-songs" });
      // this.songs keeps the non-empty links, one per line
      const syncSongs = () => {
        this.songs = [...songList.querySelectorAll(".azur-entry-song-input")]
          .map((input) => input.value.trim()).filter(Boolean).join("\n");
      };
      const addSongRow = (value) => {
        const row = songList.createDiv({ cls: "azur-entry-song-row" });
        const input = row.createEl("input", {
          cls: "azur-entry-song-input", type: "text",
          attr: { placeholder: "https://open.spotify.com/track/...", "aria-label": "Spotify link" },
        });
        input.value = value;
        input.addEventListener("input", syncSongs);
        const remove = row.createEl("button", { cls: "azur-entry-song-remove", text: "Remove", attr: { type: "button" } });
        remove.addEventListener("click", () => {
          row.remove();
          if (!songList.querySelector(".azur-entry-song-row")) addSongRow("");
          syncSongs();
        });
        return input;
      };
      const firstSongs = String(this.songs || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (firstSongs.length) firstSongs.forEach((s) => addSongRow(s));
      else addSongRow("");
      const addSong = songSetting.controlEl.createEl("button", { cls: "azur-entry-song-add", text: "+ Add song", attr: { type: "button" } });
      addSong.addEventListener("click", () => { addSongRow("").focus(); });


      const starter = textBody.createEl("details", { cls: "azur-entry-starter" });
      starter.createEl("summary", { text: "Starter Markdown" });
      this.starterSec = { wrap: starter };
      this.starterEl = starter.createDiv();
      this.renderStarter();

      // The footer stays in view however long the form is.
      const foot = contentEl.createDiv({ cls: "azur-entry-foot" });
      const fin = foot.createEl("label", { cls: "azur-entry-finished", attr: { title: "Tick when the entry is complete. Unfinished entries show faded in the bases." } });
      const finBox = fin.createEl("input", { type: "checkbox" });
      finBox.checked = !!this.complete;
      finBox.addEventListener("change", () => { this.complete = finBox.checked; });
      fin.createSpan({ text: "Finished" });
      const actions = foot.createDiv({ cls: "azur-entry-actions" });
      actions.createEl("button", { text: "Cancel", attr: { type: "button" } }).addEventListener("click", () => this.close());
      if (!this.file && !this.temporaryFactionSource && !this.afterCreate) {
        const more = actions.createEl("button", { text: "Create and add another", attr: { type: "button" } });
        more.addEventListener("click", () => this.submit(true));
      }
      const main = actions.createEl("button", { cls: "mod-cta", text: this.file ? "Save" : "Create", attr: { type: "button" } });
      main.addEventListener("click", () => this.submit());
      contentEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target && e.target.tagName !== "BUTTON") { e.preventDefault(); this.submit(); }
      });
      this.updatePath();
    }

    refreshEntryPreview() {
      const preview = this.entryPreview;
      if (!preview) return;
      preview.empty();
      const source = this.relationshipSource();
      const cover = this.importedCover?.file || linkFile(this.cover, source);
      preview.createEl("h3", { text: "Preview" });
      if (cover && azurPathVisible(cover.path)) {
        preview.createEl("img", { cls: "azur-entry-preview-cover", attr: { src: this.app.vault.getResourcePath(cover), alt: "" } });
      }
      preview.createEl("h4", { text: this.file?.basename || cleanName(this.name) || "Untitled entry" });
      preview.createDiv({ cls: "azur-entry-preview-category", text: this.category });
      if (this.argument.trim()) preview.createEl("p", { text: this.argument.trim() });

      const scope = azurScope(plugin.settings, source);
      const visible = new Map(), unresolved = new Set();
      for (const { link } of [...this.relationshipDrafts, ...(this.itemDrafts || [])]) {
        if (!link) continue;
        const file = linkFile(link, source);
        if (file && scope(file.path)) visible.set(file.path, file.basename);
        else if (!file) unresolved.add(this.relationshipIdentity(link, source));
      }
      const count = visible.size + unresolved.size;
      if (!count) return;
      preview.createEl("h3", { text: "Linked entries" });
      const list = preview.createEl("ul");
      for (const name of [...visible.values()].slice(0, 5)) list.createEl("li", { text: name });
      if (visible.size > 5) preview.createDiv({ text: `${visible.size - 5} more` });
      if (unresolved.size) preview.createDiv({ cls: "azur-entry-preview-unresolved", text: `${unresolved.size} unresolved ${unresolved.size === 1 ? "link" : "links"}` });
    }

    makeEditorTab(title) {
      const id = "azur-entry-tab-" + (++entryTabSequence);
      const head = this.tabList.createEl("button", { cls: "azur-entry-tab", attr: {
        type: "button", role: "tab", id, "aria-controls": id + "-panel",
      } });
      head.createSpan({ text: title });
      const badge = head.createSpan({ cls: "azur-entry-badge" });
      const body = this.tabScroll.createDiv({ cls: "azur-entry-panel", attr: {
        role: "tabpanel", id: id + "-panel", "aria-labelledby": id, tabindex: "0",
      } });
      const tab = { head, body, setBadge: (text) => badge.setText(text || ""), open: () => this.openEditorTab(tab) };
      tab.setAvailable = (available) => {
        head.hidden = !available;
        if (!available && this.activeEditorTab === tab) this.openEditorTab(this.editorTabs.find((item) => !item.head.hidden));
      };
      this.editorTabs.push(tab);
      body.hidden = true;
      head.setAttribute("aria-selected", "false");
      head.tabIndex = -1;
      if (!this.activeEditorTab) tab.open();
      head.addEventListener("click", tab.open);
      head.addEventListener("keydown", (event) => {
        const visible = this.editorTabs.filter((item) => !item.head.hidden);
        const index = visible.indexOf(tab);
        const position = { ArrowLeft: (index + visible.length - 1) % visible.length,
          ArrowRight: (index + 1) % visible.length, Home: 0, End: visible.length - 1 }[event.key];
        if (position === undefined) return;
        event.preventDefault();
        visible[position].open();
        visible[position].head.focus();
      });
      return tab;
    }

    openEditorTab(tab) {
      if (!tab || tab.head.hidden || tab === this.activeEditorTab) return;
      if (this.activeEditorTab) this.activeEditorTab.scrollTop = this.tabScroll.scrollTop;
      this.activeEditorTab = tab;
      for (const item of this.editorTabs) {
        item.head.setAttribute("aria-selected", String(item === tab));
        item.head.tabIndex = item === tab ? 0 : -1;
        item.body.hidden = item !== tab;
      }
      this.tabScroll.scrollTop = tab.scrollTop || 0;
    }

    // Open the tab that holds a field and put the cursor in it (used by Fill in on the World statistics page).
    focusEntryField(key, relationshipControl) {
      const focusIn = (el) => {
        if (!el) return false;
        this.editorTabs.find((tab) => tab.body.contains(el))?.open();
        const control = el.matches("input, select, textarea, button") ? el : el.querySelector("input:not([type=hidden]), select, textarea, button");
        (control || el).focus?.();
        el.scrollIntoView?.({ block: "center" });
        return true;
      };
      const tab = (section, target) => { if (!section || section.head.hidden) return false; section.open(); (target || section.body.querySelector("button, input, select"))?.focus?.(); return true; };
      if (key === "relationships" && tab(this.relationshipSection, relationshipControl)) return;
      if (focusIn(this.contentEl.querySelector('[data-azur-field="' + key + '"]'))) return;
      const { own, common } = this.fieldsFor();
      const field = [...own, ...common].find((item) => item.key === key);
      if (field && this.factionRelationshipField(field)) { tab(this.factionTiesSection); return; }
      if (this.managedRelationshipKeys().includes(key)) tab(this.relationshipSection, relationshipControl);
    }

    relationshipSource() {
      return this.file?.path || this.targetPath(cleanName(this.name) || "New entry");
    }

    relationshipIdentity(link, source = this.relationshipSource()) {
      return linkFile(link, source)?.path || azurTieNorm(link);
    }

    managedRelationshipKeys() {
      const keys = relationshipKeysForCategory(this.category);
      if (!keys.length) return keys;
      const { own, common } = this.fieldsFor();
      const fields = new Map([...own, ...common].map((field) => [field.key, field.kind]));
      return keys.filter((key) => isFactionRelationship(key) ? ["link", "links"].includes(fields.get(key)) :
        !fields.has(key) || fields.get(key) === "links" ||
        (key === OWNERSHIP_KEY && fields.get(key) === "link"));
    }

    factionRelationshipField(field) {
      return characterCategory(this.category) && isLink(field) && isFactionRelationship(field.key);
    }

    loadRelationships() {
      const fm = this.initial?.frontmatter || this.values;
      this.ownerPrefillPath = undefined;
      this.relationshipEditorCategory = this.category;
      this.relationshipBaseline = fm;
      const identify = (link) => this.relationshipIdentity(link);
      this.relationshipDrafts = loadRelationships(fm, this.managedRelationshipKeys(), identify);
      this.initialRelationshipDrafts = this.relationshipDrafts.map((card) => ({ ...card }));
      const said = azurTieDetails(fm);
      this.relationshipDetails = new Map();
      for (const card of this.relationshipDrafts) {
        if (!AZUR_TIE_KEYS.includes(card.key)) continue;
        const text = [card.link, ...card.legacy].map((raw) => {
          const { link, text } = azurTieSplit(raw);
          return azurTieFor(said, link) || text;
        }).find(Boolean);
        if (text) this.relationshipDetails.set(identify(card.link), text);
      }
      this.initialRelationshipDetails = new Map(this.relationshipDetails);
    }

    characterItemsField(field) {
      return field.key === ITEM_LINKS_KEY && field.kind === "links" && characterCategory(this.category);
    }

    itemFile(link, source) {
      const file = linkFile(link, source);
      const fm = this.noteMetadata(file);
      return file && file.path !== source && azurScope(plugin.settings, source)(file.path) &&
        azurIsEntryFm(fm) && azurIsItemCategory(fm.category) ? file : null;
    }

    itemOwner(fm, itemPath, characterPath) {
      const identify = (link) => this.relationshipIdentity(link, itemPath);
      return loadRelationships(fm, [OWNERSHIP_KEY], identify).find(({ link }) => identify(link) === characterPath);
    }

    loadCharacterItems() {
      const source = this.relationshipSource();
      const fm = this.initial?.frontmatter || this.values;
      const identify = (link) => this.relationshipIdentity(link, source);
      this.storedItemDrafts = loadRelationships(fm, [ITEM_LINKS_KEY], identify);
      this.itemDrafts = this.storedItemDrafts.map((card) => ({ ...card }));
      this.itemOwnerBaselines = new Map();
      for (const card of this.itemDrafts) {
        const item = this.itemFile(card.link, source);
        if (item) card.periods = this.rememberItemOwner(item, source)?.periods || [emptyPeriod()];
      }
      this.initialItemDrafts = this.file
        ? this.itemDrafts.map((card) => ({ ...card, periods: card.periods.map((period) => ({ ...period })) })) : [];
    }

    rememberItemOwner(item, source) {
      if (!this.itemOwnerBaselines.has(item.path)) {
        this.itemOwnerBaselines.set(item.path, this.itemOwner(this.noteMetadata(item), item.path, source));
      }
      const owner = this.itemOwnerBaselines.get(item.path);
      return owner && { ...owner, periods: owner.periods.map((period) => ({ ...period })) };
    }

    itemOwnershipChanges(source) {
      const { own, common } = this.fieldsFor();
      if (!this.itemDrafts || ![...own, ...common].some((field) => this.characterItemsField(field))) {
        return { original: [], local: [], remote: [] };
      }
      const sameCard = (a, b) => a?.link === b?.link && samePeriods(a?.periods, b?.periods);
      const remote = new Map();
      const queue = (card, periods) => {
        const item = this.itemFile(card.link, source);
        if (item) remote.set(item.path, { item, periods, expected: this.itemOwnerBaselines.get(item.path)?.periods });
      };
      const local = [];
      for (const original of this.initialItemDrafts) {
        if (!this.itemDrafts.some((card) => this.relationshipIdentity(card.link, source) === this.relationshipIdentity(original.link, source))) {
          queue(original, undefined);
        }
      }
      for (const card of this.itemDrafts) {
        const stored = this.storedItemDrafts.find((item) => this.relationshipIdentity(item.link, source) === this.relationshipIdentity(card.link, source));
        if (this.initialItemDrafts.some((initial) => sameCard(initial, card))) {
          if (stored) local.push(stored);
          continue;
        }
        queue(card, card.periods);
        local.push(this.itemFile(card.link, source) ? { ...card, periods: [emptyPeriod()] } : card);
      }
      return { original: this.storedItemDrafts, local, remote: [...remote.values()] };
    }

    prepareItemUpdates(updates, characterPath) {
      const prepare = ({ item, periods, expected }, text) => {
        const fm = readFrontmatter(text);
        if (!azurIsEntryFm(fm) || !azurIsItemCategory(fm.category) || !azurFmVisible(fm)) {
          throw new Error(`${item.basename} is no longer an available Item.`);
        }
        const owner = this.itemOwner(fm, item.path, characterPath);
        if (samePeriods(owner?.periods, periods)) return text;
        if (!samePeriods(owner?.periods, expected)) throw new Error(`Ownership on ${item.basename} changed. Reopen this entry and try again.`);
        const characterLink = owner?.link || (this.file && noteLink(this.file, item.path)) || `[[${characterPath.replace(/\.md$/i, "")}]]`;
        const next = periods ? [{ key: OWNERSHIP_KEY, link: characterLink, periods }] : [];
        const changes = relationshipChanges(fm, owner ? [owner] : [], next, (link) => this.datedRelationshipLink(link, item.path), (_key, raw) => raw);
        const edits = this.relationshipLines(changes);
        const updated = applyFrontmatter(text, { ...edits, updated: [`updated: ${timestamp()}`] });
        return rebuildRecord(updated, item.basename, diplomacyRecordOptions(this.app, item.path));
      };
      return Promise.all(updates.map(async (update) => {
        prepare(update, await this.app.vault.read(update.item));
        return () => this.app.vault.process(update.item, (text) => prepare(update, text));
      }));
    }

    prefillItemOwners() {
      if (this.file || !azurIsItemCategory(this.category)) return false;
      const name = cleanName(this.name);
      const targetPath = name && this.targetPath(name);
      if (this.ownerPrefillPath === targetPath) return false;
      this.ownerPrefillPath = targetPath;
      this.relationshipDrafts = this.relationshipDrafts.filter((card) => !card.prefill || !samePeriods(card.periods, card.prefill));
      if (!targetPath || this.existingEntry(name, targetPath)) return true;
      const inScope = azurScope(plugin.settings, targetPath);
      for (const character of this.app.vault.getMarkdownFiles()) {
        if (!inScope(character.path)) continue;
        const fm = this.noteMetadata(character);
        if (!azurIsEntryFm(fm) || !characterCategory(fm.category) || (AZUR_PRIVACY.viewer && azurAudienceList(fm.visible_to) !== null)) continue;
        const matchesTarget = (raw) => {
          if (linkFile(raw, character.path)) return false;
          const path = linkParts(raw).path.replace(/\.md$/i, "");
          if (!path.includes("/")) return path.toLowerCase() === name.toLowerCase();
          const folder = character.path.split("/").slice(0, -1).join("/");
          const normalized = path.startsWith(".") ? obsidian.normalizePath(`${folder}/${path}`) : path.replace(/^\//, "");
          return normalized.toLowerCase() === targetPath.replace(/\.md$/i, "").toLowerCase();
        };
        const linked = loadRelationships(fm, [ITEM_LINKS_KEY], (link) => this.relationshipIdentity(link, character.path))
          .find((card) => matchesTarget(card.link));
        if (!linked) continue;
        const link = noteLink(character, targetPath);
        if (!link || this.relationshipDrafts.some((card) => this.relationshipIdentity(card.link, targetPath) === character.path)) continue;
        this.relationshipDrafts.push({ key: OWNERSHIP_KEY, link, periods: linked.periods, prefill: linked.periods.map((period) => ({ ...period })) });
      }
      return true;
    }

    relationshipPeriodsFromOtherNotes() {
      if (!this.file) return [];
      const source = this.file.path;
      const inScope = azurScope(plugin.settings, source);
      const incoming = [];
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (file.path === source || !inScope(file.path)) continue;
        const fm = this.noteMetadata(file);
        if (!azurIsEntryFm(fm)) continue;
        for (const period of entryRelationshipPeriods(fm)) {
          if (!relationshipTargetMatches(period.key, this.category, this.initial?.frontmatter.faction_type)) continue;
          if (linkFile(period.link, file.path)?.path !== source) continue;
          const id = relationshipId({ key: period.key, from: file.path, to: source });
          incoming.push({ file, period, id, phrase: CFG.relations[period.key] || "is related to" });
        }
      }
      return incoming.sort((a, b) => a.file.basename.localeCompare(b.file.basename) || loreRangeStart(a.period.from) - loreRangeStart(b.period.from));
    }

    canDateRelationship(link, source, key) {
      const file = linkFile(link, source);
      const fm = this.noteMetadata(file);
      if (isFactionRelationship(key)) {
        if (!file) return !!periodLinkTarget(link) && !!unresolvedTarget(linkParts(link).path);
        return file.path !== source && azurScope(plugin.settings, source)(file.path) &&
          relationshipTargetMatches(key, fm?.category, fm?.faction_type);
      }
      if (file && file.path !== source && azurScope(plugin.settings, source)(file.path) && azurIsEntryFm(fm) &&
        (azurIsItemCategory(this.category) || characterCategory(fm.category))) return true;
      return this.initialRelationshipDrafts.some((card) => card.link === link && card.dated.length);
    }

    datedRelationshipLink(link, source) {
      if (periodLinkTarget(link)) return link;
      const file = linkFile(link, source);
      return file ? noteLink(file, source) : "";
    }

    relationshipName(link) {
      const file = linkFile(link, this.relationshipSource());
      const { path, alias } = linkParts(link);
      return alias || file?.basename || path || "Unlinked entry";
    }

    chooseRelationshipTarget(card, onSelect, fixedKey) {
      const source = this.relationshipSource();
      const excluded = new Set([source]);
      const ownerMode = azurIsItemCategory(this.category);
      const key = ownerMode ? OWNERSHIP_KEY : fixedKey || card?.key;
      const factionTie = isFactionRelationship(key);
      const itemTie = key === ITEM_LINKS_KEY;
      if (key) {
        for (const other of itemTie ? this.itemDrafts : this.relationshipDrafts) {
          if (other !== card && other.key === key) excluded.add(this.relationshipIdentity(other.link));
        }
      }
      const inScope = azurScope(plugin.settings, source);
      const dated = card?.periods.some(hasYears) || false;
      const picker = new AzurNotePicker(this.app, source, excluded, ({ file, target }) => {
        const link = file ? noteLink(file, source) : `[[${target}]]`;
        if (!link) { new obsidian.Notice("Could not create an unambiguous link to this entry."); return; }
        if ((itemTie || factionTie) && excluded.has(this.relationshipIdentity(link, source))) {
          new obsidian.Notice(itemTie ? "This item is already linked here." : "This faction is already linked here.");
          return;
        }
        onSelect(link, itemTie && file ? this.rememberItemOwner(file, source)?.periods : undefined);
      }, (file) => {
        const fm = this.noteMetadata(file);
        if (ownerMode) return inScope(file.path) && azurIsEntryFm(fm);
        if (itemTie) return inScope(file.path) && azurIsEntryFm(fm) && azurIsItemCategory(fm.category);
        if (factionTie) return inScope(file.path) && relationshipTargetMatches(key, fm?.category, fm?.faction_type);
        return inScope(file.path) && (!dated || azurIsEntryFm(fm) && characterCategory(fm.category));
      }, factionTie || itemTie || !dated);
      if (itemTie) picker.setPlaceholder("Search items or enter a new name");
      picker.open();
    }

    renderRelationshipDetails(row, card) {
      if (!AZUR_TIE_KEYS.includes(card.key)) return;
      const id = this.relationshipIdentity(card.link);
      const detail = this.relationshipDetails.get(id) || "";
      const parentage = card.key === "parents" || card.key === "children";
      if (!parentage && !detail) return;
      if (parentage) {
        const field = row.createEl("label", { cls: "azur-relationship-control azur-relationship-detail" });
        field.createSpan({ text: "Family bond" });
        const pick = field.createEl("select");
        for (const [value, text] of [["", "By birth"], ["adopted", "Adopted"], ["step", "Step"], ["foster", "Foster"]]) {
          pick.createEl("option", { value, text });
        }
        pick.value = azurTieBond(detail) || "";
        pick.addEventListener("change", () => this.relationshipDetails.set(id, pick.value));
      } else {
        const disclosure = row.createEl("details", { cls: "azur-relationship-legacy-note" });
        const summary = disclosure.createEl("summary", { text: `Legacy date note · ${detail}` });
        const value = disclosure.createEl("input", { type: "text", attr: { "aria-label": "Legacy date note" } });
        value.value = detail;
        value.addEventListener("input", () => {
          const text = value.value.trim();
          this.relationshipDetails.set(id, text);
          summary.setText(text ? `Legacy date note · ${text}` : "Legacy date note");
        });
      }
    }

    renderRelationships() {
      const section = this.relationshipSection;
      if (!section) return;
      const factionTies = this.factionTiesSection;
      const { body } = section;
      body.empty();
      section.setBadge("");
      factionTies.body.empty();
      factionTies.setBadge("");
      const { own, common } = this.fieldsFor();
      const factions = [...own, ...common].filter((field) => this.factionRelationshipField(field));
      const keys = this.managedRelationshipKeys();
      const relationshipKeys = keys.filter((key) => !isFactionRelationship(key));
      section.setAvailable(relationshipKeys.length > 0);
      factionTies.setAvailable(factions.length > 0);
      if (!keys.length && !factions.length) return;
      const source = this.relationshipSource();
      const incoming = this.relationshipPeriodsFromOtherNotes();
      const relationshipView = {
        cards: this.relationshipDrafts, ownerMode: keys.includes(OWNERSHIP_KEY),
        identify: (link) => this.relationshipIdentity(link),
        nameOf: (link) => this.relationshipName(link),
        canDate: (link, key) => this.canDateRelationship(link, this.relationshipSource(), key),
        unreadable: relationshipRows(this.relationshipBaseline).some((raw) => !parseRelationshipPeriod(raw)),
        sourceName: this.file?.basename, incoming,
        incomingFor: (card) => {
          if (!incoming.length) return [];
          const id = relationshipId({ key: card.key, from: source, to: this.relationshipIdentity(card.link) });
          return incoming.filter((item) => item.id === id);
        },
        details: (row, card) => this.renderRelationshipDetails(row, card),
        setBadge: () => {
          const factionCount = this.relationshipDrafts.filter((card) => isFactionRelationship(card.key)).length;
          const relationshipCount = this.relationshipDrafts.length - factionCount;
          section.setBadge(relationshipCount ? String(relationshipCount) : "");
          factionTies.setBadge(factionCount ? String(factionCount) : "");
          this.refreshEntryPreview();
        },
        setIcon: obsidian.setIcon,
      };
      const { add, error } = mountRelationships(body, {
        ...relationshipView, keys: relationshipKeys,
        excludeKey: isFactionRelationship,
        chooseLink: (card, selectLink) => this.chooseRelationshipTarget(card, selectLink),
      });
      this.relationshipError = error;
      if (factions.length) {
        this.factionRelationshipError = factionTies.body.createDiv({ cls: "azur-relationship-error", attr: { role: "alert" } });
        for (const field of factions) {
          const group = factionTies.body.createEl("section", { cls: "azur-entry-faction-group" });
          group.createEl("h3", { text: field.label || field.key });
          const isAlly = field.key === "allies";
          const { toolbar } = mountRelationships(group, {
            ...relationshipView, keys: [field.key], factionKey: field.key, singleTarget: field.kind === "link",
            incoming: [], incomingFor: () => [], unreadable: false,
            addLabel: isAlly ? "Choose ally" : "Add faction",
            targetDescription: (link) => linkFile(link, this.relationshipSource())?.path || "Unresolved",
            chooseLink: (card, selectLink) => this.chooseRelationshipTarget(card, selectLink, field.key),
          });
          if (isAlly && this.actorOf(this.file) === "character") {
            const create = toolbar.createEl("button", { text: "Create temporary faction", attr: { type: "button" } });
            create.addEventListener("click", () => this.openTemporaryFaction());
          }
        }
      }
      return add;
    }

    relationshipEdits(items = this.itemOwnershipChanges(this.relationshipSource())) {
      if (!this.managedRelationshipKeys().length) return {};
      const changes = relationshipChanges(this.relationshipBaseline, [...this.initialRelationshipDrafts, ...items.original],
        [...this.relationshipDrafts, ...items.local],
        (link) => this.datedRelationshipLink(link, this.relationshipSource()), (key, raw) => {
          if (!AZUR_TIE_KEYS.includes(key)) return raw;
          const { link, text } = azurTieSplit(raw);
          if (!text) return raw;
          const id = this.relationshipIdentity(link);
          return this.relationshipDetails.get(id) !== this.initialRelationshipDetails.get(id) ? link : raw;
        });
      const { own, common } = this.fieldsFor();
      const single = new Set([...own, ...common].filter((field) => this.factionRelationshipField(field) && field.kind === "link").map(({ key }) => key));
      return this.relationshipLines(changes, single);
    }

    relationshipLines(changes, single = new Set()) {
      return Object.fromEntries(Object.entries(changes).map(([key, values]) => [key,
        (key === RELATIONSHIP_PERIODS || key === "members") && !values.length ? null :
          fieldLines({ key, kind: single.has(key) && values.length < 2 ? "link" : "links" }, values),
      ]));
    }

    relationshipProblem(source, cards = this.relationshipDrafts) {
      return checkRelationships(cards, {
        keys: this.managedRelationshipKeys(),
        identify: (link) => this.relationshipIdentity(link, source),
        datedLink: (link) => this.datedRelationshipLink(link, source),
        canDate: (link, key) => this.canDateRelationship(link, source, key),
        nameOf: (link) => this.relationshipName(link),
      });
    }


    // A row of choices (type, category) instead of a dropdown.
    chipRow(parent, label, names, current, onPick, disabled) {
      const row = parent.createDiv({ cls: "azur-entry-row" });
      row.createSpan({ cls: "azur-entry-rowlabel", text: label });
      const chips = row.createDiv({ cls: "azur-entry-chips", attr: { role: "radiogroup", "aria-label": label } });
      for (const n of names) {
        const on = n === current;
        const b = chips.createEl("button", { cls: "azur-entry-chip" + (on ? " is-on" : ""), text: n, attr: { type: "button", role: "radio", "aria-checked": String(on) } });
        b.disabled = !!disabled;
        b.addEventListener("click", () => onPick(n));
      }
    }

    renderType() {
      this.typeEl.empty();
      this.chipRow(this.typeEl, "Type", this.typeNames, this.type, (v) => {
        this.type = v;
        this.category = this.categoriesFor(v)[0];
        this.values = Object.create(null);
        this.body = this.template()?.body || "";
        this.renderType();
        this.renderCategory();
        if (relationshipKeysForCategory(this.category).length) this.loadRelationships();
        if (characterCategory(this.category)) this.loadCharacterItems();
        this.renderFields();
        this.renderRelationships();
        this.updatePath();
      }, !!this.file);   // moving a note to another type is done by hand
    }

    // Where the new note will be saved, and a warning when a note of that name exists.
    updatePath() {
      if (!this.pathEl) return;
      this.refreshEntryPreview();
      if (this.file) { this.pathEl.setText(this.file.path); this.pathEl.removeClass("is-warn"); return; }
      const name = cleanName(this.name);
      const path = this.targetPath(name || "Name");
      const exists = !!name && !!this.app.vault.getAbstractFileByPath(path);
      this.pathEl.setText(exists ? "Already exists, it will be opened: " + path : "Saves to " + path);
      this.pathEl.toggleClass("is-warn", exists);
    }

    renderStarter() {
      if (!this.starterEl) return;
      this.starterEl.empty();
      const show = !this.file && !!this.template();
      this.starterSec.wrap.toggleClass("is-hidden", !show);
      if (!show) return;
      const starter = new obsidian.Setting(this.starterEl).setName("Starter Markdown (optional)");
      starter.settingEl.addClass("azur-editor-starter");
      starter
        .setDesc("Included after the entry’s heading and optional summary and theme songs.")
        .addTextArea((input) => {
          textLabel(input, "Starter Markdown").setValue(this.body).onChange((value) => { this.body = value; });
          input.inputEl.rows = 6;
        });
    }

    onClose() {
      this.contentEl.empty();
    }

    renderImageCollection(parent) {
      const list = parent.createDiv({ cls: "azur-entry-gallery-list" });
      const render = () => {
        list.empty();
        const entries = [
          ...this.datedImages.map((entry) => ({ entry, kind: "dated", images: this.datedImages })),
          ...this.inspirationImages.map((entry) => ({ entry, kind: "inspiration", images: this.inspirationImages })),
        ];
        if (!entries.length) list.createEl("p", { cls: "azur-entry-gallery-empty", text: "No additional images yet." });
        entries.forEach(({ entry, kind, images }) => {
          const index = images.indexOf(entry);
          const row = list.createDiv({ cls: "azur-entry-image-row" });
          const imageBox = row.createDiv({ cls: "azur-entry-image-preview" });
          const info = row.createDiv({ cls: "azur-entry-image-details" });
          const label = info.createDiv({ cls: "azur-entry-image-name", text: "No image chosen" });
          const status = info.createDiv({ cls: "azur-entry-image-status" });
          const updateImage = () => {
            imageBox.empty();
            const target = entry.image && this.app.metadataCache.getFirstLinkpathDest(linkParts(entry.image).path, this.file?.path || this.targetPath("New entry"));
            if (target) {
              imageBox.createEl("img", { attr: { src: this.app.vault.getResourcePath(target), alt: "" } });
            } else {
              imageBox.createSpan({ text: entry.image ? "?" : "+" });
            }
            label.setText(entry.image ? linkParts(entry.image).path.split("/").pop() : "No image chosen");
            status.setText(entry.image && !target ? "Image not found" : "");
          };
          updateImage();
          const controls = info.createDiv({ cls: "azur-entry-image-controls" });
          const purposeLabel = controls.createEl("label", { text: "Use as" });
          const purpose = purposeLabel.createEl("select", { attr: { "aria-label": "Image purpose" } });
          purpose.createEl("option", { value: "inspiration", text: "Inspiration" });
          purpose.createEl("option", { value: "dated", text: "Year-specific portrait" });
          purpose.value = kind;
          purpose.addEventListener("change", () => {
            images.splice(images.indexOf(entry), 1);
            (purpose.value === "dated" ? this.datedImages : this.inspirationImages).push(entry);
            render();
          });
          for (const [key, caption] of [["from", "From"], ["to", "To"]]) {
            const field = controls.createEl("label", { text: caption });
            const input = field.createEl("input", { type: "text", attr: { placeholder: LORE_DATE_FORMAT, "aria-label": caption } });
            input.value = loreDateValueText(entry[key]);
            input.addEventListener("input", () => { entry[key] = input.value.trim() || null; });
          }
          const descriptionLabel = info.createEl("label", { cls: "azur-entry-image-description", text: "Description (optional)" });
          const description = descriptionLabel.createEl("textarea", { attr: { rows: "2" } });
          description.value = entry.description || "";
          description.addEventListener("input", () => { entry.description = description.value; });
          const actions = info.createDiv({ cls: "azur-entry-image-actions" });
          actions.createEl("button", { text: entry.image ? "Change image" : "Choose from vault", attr: { type: "button" } }).addEventListener("click", () =>
            new AzurImagePicker(this.app, (file) => {
              entry.image = this.app.metadataCache.fileToLinktext(file, "");
              entry.imported = null;
              updateImage();
            }).open());
          actions.createEl("button", { text: "Add from computer", attr: { type: "button" } }).addEventListener("click", () =>
            this.addFromComputer(updateImage, entry));
          const up = actions.createEl("button", { text: "Move up", attr: { type: "button", "aria-label": "Move image " + (index + 1) + " up" } });
          up.disabled = index === 0;
          up.addEventListener("click", () => { [images[index - 1], images[index]] = [images[index], images[index - 1]]; render(); });
          actions.createEl("button", { text: "Remove", attr: { type: "button", "aria-label": "Remove image " + (index + 1) } })
            .addEventListener("click", () => {
              this.queueImageRemoval(entry.image, entry.imported);
              images.splice(index, 1);
              render();
            });
        });
      };
      parent.createEl("button", { text: "+ Add image", cls: "azur-entry-gallery-add", attr: { type: "button" } })
        .addEventListener("click", () => {
          const from = this.datedPortraitYear;
          if (from !== undefined) this.datedImages.push({ from, to: null, image: "" });
          else this.inspirationImages.push({ from: null, to: null, image: "" });
          render();
        });
      render();
    }

    queueImageRemoval(image, imported) {
      if (!image) return;
      const source = this.file?.path || this.targetPath("New entry");
      const file = imported?.link === image ? imported.file : linkFile(image, source);
      if (file instanceof obsidian.TFile && COVER_IMAGE_RE.test(file.name)) this.removedImages.add(file);
    }

    async trashRemovedImages() {
      if (!this.removedImages.size) return false;
      const { kept, failed, trashed } = await trashUnusedImages(this.app, this.removedImages);
      this.removedImages.clear();
      if (kept) new obsidian.Notice(kept === 1 ? "Kept an image that is still referenced." : `Kept ${kept} images that are still referenced.`);
      if (failed) new obsidian.Notice(`Could not move ${failed === 1 ? "one removed image" : failed + " removed images"} to trash.`);
      if (trashed) new obsidian.Notice(trashed === 1 ? "Moved one image to trash." : `Moved ${trashed} images to trash.`);
      return Boolean(kept || failed || trashed);
    }

    // Copy a picture from the computer into the vault's image folder and choose it.
    addFromComputer(done, datedEntry = null) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.addEventListener("change", async () => {
        const f = input.files && input.files[0];
        if (!f) return;
        try {
          const { vault } = this.app;
          const folder = azurOutputFolder(plugin.settings, "picturesFolder", "Images").replace(/[/]+$/, "");
          await azurEnsureFolder(vault, folder, { foldersCreated: [] }, []);
          const dot = f.name.lastIndexOf(".");
          const base = dot > 0 ? f.name.slice(0, dot) : f.name;
          const ext = dot > 0 ? f.name.slice(dot) : "";
          let path = (folder ? folder + "/" : "") + f.name;
          for (let i = 1; vault.getAbstractFileByPath(path); i++) {
            path = (folder ? folder + "/" : "") + base + " " + i + ext;
          }
          const file = await vault.createBinary(path, await f.arrayBuffer());
          const link = this.app.metadataCache.fileToLinktext(file, "");
          if (datedEntry) { datedEntry.image = link; datedEntry.imported = { file, link }; }
          else { this.cover = link; this.importedCover = { file, link }; }
          done();
        } catch (e) {
          new obsidian.Notice("Could not add the picture: " + e.message);
        }
      });
      input.click();
    }

    async nameImportedCover(name) {
      const imported = this.importedCover;
      if (!imported || this.cover !== imported.link) return;
      const { vault } = this.app;
      const file = imported.file;
      if (vault.getAbstractFileByPath(file.path) !== file) throw new Error("The imported picture is no longer available.");
      const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/") + 1) : "";
      const extension = file.extension ? "." + file.extension : "";
      const used = new Set(vault.getFiles().filter((item) => item.path !== file.path).map((item) => item.path.toLowerCase()));
      let path = folder + name + extension;
      for (let suffix = 1; used.has(path.toLowerCase()) || (vault.getAbstractFileByPath(path) && vault.getAbstractFileByPath(path) !== file); suffix++) {
        path = folder + name + " " + suffix + extension;
      }
      if (path !== file.path) await this.app.fileManager.renameFile(file, path);
      this.cover = this.app.metadataCache.fileToLinktext(file, "");
      this.importedCover = { file, link: this.cover };
    }

    async nameDatedImages(name) {
      for (const entry of [...this.datedImages, ...this.inspirationImages]) {
        if (!entry.imported || entry.image !== entry.imported.link) continue;
        const { cover, importedCover } = this;
        try {
          this.cover = entry.image;
          this.importedCover = entry.imported;
          await this.nameImportedCover(name);
          entry.image = this.cover;
          entry.imported = this.importedCover;
        } finally {
          this.cover = cover;
          this.importedCover = importedCover;
        }
      }
    }

    datedImageLines(images = this.datedImages, key = "dated_images") {
      const unreadable = [].concat(this.initial?.frontmatter[key] ?? []).filter((row) => !parseDatedImages(row).length);
      const rows = [...images.map(datedImageLine), ...unreadable];
      return rows.length ? [key + ":", ...rows.map((row) => "  - " + JSON.stringify(row))] : null;
    }

    // Rebuild the category choices for the current type.
    renderCategory() {
      this.categoryEl.empty();
      const cats = this.categoriesFor(this.type);
      if (this.category && !cats.includes(this.category)) cats.push(this.category);
      const pick = (v) => {
        this.category = v;
        if (!this.file) {
          this.values = Object.create(null);
          this.body = this.template()?.body || "";
        }
        if (relationshipKeysForCategory(this.category).length && (!this.file || this.relationshipEditorCategory !== this.category)) this.loadRelationships();
        if (characterCategory(this.category)) this.loadCharacterItems();
        this.prefillItemOwners();
        this.renderCategory();
        this.renderFields();
        this.renderRelationships();
        this.updatePath();
      };

      new obsidian.Setting(this.categoryEl).setName("Category").addDropdown((dd) => {
        for (const c of cats) dd.addOption(c, c);
        dd.selectEl.setAttribute("aria-label", "Category");
        dd.setValue(this.category).onChange(pick);
      });
    }

    // Short help text shown under a field.
    hintFor(f) {
      if (f.hint) return f.hint;
      switch (f.kind) {
        case "date": return `In-world date in ${LORE_DATE_FORMAT} format.`;
        case "list": return "Comma separated words.";
        case "links": return "Choose notes or add unresolved links.";
        case "link": return "Choose one note or add an unresolved link.";
        case "number": return "Stored as written.";
        default: return "";
      }
    }

    noteMetadata(file) {
      return file ? this.app.metadataCache.getFileCache(file)?.frontmatter : null;
    }

    actorOf(file) {
      const fm = this.noteMetadata(file);
      return allianceActor(fm?.category, fm?.faction_type);
    }

    sourceAllianceActor() {
      return allianceActor(this.category, this.values.faction_type ?? this.initial?.frontmatter.faction_type);
    }

    canPickAlly(file, sourcePath) {
      return !!file && file.path !== sourcePath && azurScope(plugin.settings, sourcePath)(file.path) &&
        canFormAlliance(this.sourceAllianceActor(), this.actorOf(file));
    }

    openTemporaryFaction() {
      const modal = new NewEntryModal(this.app, null, {
        type: "Encyclopedia",
        category: "Faction",
        values: { faction_type: AZUR_TEMPORARY_FACTION },
        temporaryFactionSource: this.file,
      });
      const link = noteLink(this.file, modal.targetPath("Temporary faction"));
      if (!link) {
        new obsidian.Notice("Could not link the current character to the temporary faction.");
        return;
      }
      modal.values.members = [link];
      modal.open();
    }

    renderLinks(setting, field) {
      setting.settingEl.addClass("azur-editor-links");
      const body = setting.controlEl.createDiv({ cls: "azur-editor-link-body" });
      const fieldLabel = field.label || field.key;
      const list = body.createEl("ul", { cls: "azur-editor-link-list", attr: { "aria-label": fieldLabel } });
      const add = body.createEl("button", { attr: { type: "button" } });
      const isAllies = field.key === "allies";
      const isTemporaryRoster = field.key === "members" && !!this.temporaryFactionSource;
      const historyRoles = this.isDiplomacyEntry() && Object.hasOwn(DIPLOMACY_FIELDS, field.key) ? DIPLOMACY_FIELDS[field.key] : null;
      const render = () => {
        const values = linkValues(this.valueFor(field));
        const sourcePath = this.file?.path || this.targetPath(cleanName(this.name) || "New entry");
        const excluded = new Set();
        list.empty();
        const removeButtons = values.map((raw, index) => {
          const file = linkFile(raw, sourcePath);
          if (file) excluded.add(file.path);
          const { path, alias } = linkParts(raw);
          const label = alias || file?.basename || path || String(raw ?? "");
          const row = list.createEl("li", { cls: "azur-editor-link-row" });
          const text = row.createDiv();
          text.createDiv({ cls: "azur-editor-link-name" + (file ? "" : " is-unresolved"), text: label });
          text.createDiv({ cls: "azur-editor-note-detail", text: file ? file.path : "Unresolved" });
          if (isAllies && file && !canFormAlliance(this.sourceAllianceActor(), this.actorOf(file))) {
            text.createDiv({ cls: "azur-editor-note-detail", text: "Legacy alliance · choose an organization or create a temporary faction" });
          }
          // family ties: how the person is tied (a menu for parents and children), or the dates (a text box for unions)
          if (AZUR_TIE_KEYS.includes(field.key) && field.kind === "links") {
            row.addClass("has-tie-detail");
            const key = azurTieNorm(raw), now = this.details.get(key) || "";
            const save = (v) => { if (String(v).trim()) this.details.set(key, String(v).trim()); else this.details.delete(key); };
            if (field.key === "parents" || field.key === "children") {
              const pick = row.createEl("select", { cls: "azur-editor-tie-detail", attr: { "aria-label": `How ${label} is tied` } });
              [["", "By birth"], ["adopted", "Adopted"], ["step", "Step"], ["foster", "Foster"]].forEach(([v, t]) => pick.createEl("option", { value: v, text: t }));
              pick.value = azurTieBond(now) || "";
              pick.addEventListener("change", () => save(pick.value));
            } else {
              const when = row.createEl("input", { cls: "azur-editor-tie-detail", attr: { type: "text", placeholder: "m. 0875, d. 0890", "aria-label": `Dates of ${label}` } });
              when.value = now;
              when.addEventListener("input", () => save(when.value));
            }
          }
          const remove = row.createEl("button", {
            text: "Remove", attr: { type: "button", "aria-label": `Remove ${label} from ${fieldLabel}` },
          });
          remove.disabled = isTemporaryRoster && file?.path === this.temporaryFactionSource.path;
          remove.addEventListener("click", () => {
            this.values[field.key] = values.filter((_, at) => at !== index);
            const remaining = render();
            (remaining[index] || remaining.at(-1) || add).focus();
          });
          return remove;
        });
        list.hidden = !values.length;
        const action = isAllies ? "Choose ally" : isTemporaryRoster ? "Add member" :
          field.kind === "link" && values.length ? "Replace link" : "Add link";
        add.setText(action);
        add.setAttribute("aria-label", `${action}: ${fieldLabel}`);
        add.onclick = () => {
          const currentSource = this.file?.path || this.targetPath(cleanName(this.name) || "New entry");
          const inScope = azurScope(plugin.settings, currentSource);
          const roles = isTemporaryRoster ? ["character"] : historyRoles;
          const accept = isAllies ? (file) => this.canPickAlly(file, currentSource) :
            roles ? (file) => inScope(file.path) && roles.includes(this.actorOf(file)) : null;
          const picker = new AzurNotePicker(this.app, currentSource, excluded, ({ file, target }) => {
            const value = file ? noteLink(file, currentSource) : `[[${target}]]`;
            if (!value) { new obsidian.Notice(`Could not make an unambiguous link to ${file.path}`); return; }
            if (values.includes(value)) { new obsidian.Notice("This link is already added"); return; }
            this.values[field.key] = field.kind === "link" ? [value] : [...values, value];
            render();
            add.focus();
          }, accept, !roles);
          picker.open();
        };
        return removeButtons;
      };
      render();
    }

    renderCharacterItems(setting) {
      setting.settingEl.addClass("azur-editor-links");
      const controls = setting.controlEl.createDiv({ cls: "azur-editor-link-body azur-linked-relationships" });
      const { error } = mountRelationships(controls, {
        cards: this.itemDrafts, keys: [ITEM_LINKS_KEY], itemMode: true, addLabel: "Add item",
        identify: (link) => this.relationshipIdentity(link), nameOf: (link) => this.relationshipName(link),
        incoming: [], incomingFor: () => [], setBadge() {}, details() {}, setIcon: obsidian.setIcon,
        canDate: (link) => this.canDateItem(link, this.relationshipSource()),
        targetDescription: (link) => linkFile(link, this.relationshipSource())?.path || "Unresolved",
        chooseLink: (card, selectLink) => this.chooseRelationshipTarget(card, selectLink, ITEM_LINKS_KEY),
      });
      this.itemRelationshipError = error;
    }

    canDateItem(link, source) {
      return linkFile(link, source) ? !!this.itemFile(link, source) : !!periodLinkTarget(link) && !!unresolvedTarget(linkParts(link).path);
    }

    // A collapsible group of property fields. Open when one of its fields holds a value.
    makeFieldGroup(parent, title, members) {
      const group = parent.createDiv({ cls: "azur-entry-group" });
      const head = group.createEl("button", { cls: "azur-entry-group-head", attr: { type: "button" } });
      obsidian.setIcon(head.createSpan({ cls: "azur-entry-chevron" }), "chevron-down");
      head.createSpan({ cls: "azur-entry-group-title", text: title });
      const filled = members.filter((f) => {
        const v = this.valueFor(f);
        return Array.isArray(v) ? v.length > 0 : String(v ?? "").trim() !== "";
      }).length;
      head.createSpan({ cls: "azur-entry-badge", text: filled ? `${filled} filled` : "" });
      const body = group.createDiv({ cls: "azur-entry-group-body" });
      const set = (on) => { group.toggleClass("is-collapsed", !on); head.setAttribute("aria-expanded", String(on)); };
      set(!!this.temporaryFactionSource && members.some((field) => field.key === "members"));
      head.addEventListener("click", () => set(group.hasClass("is-collapsed")));
      return body;
    }

    // Rebuild the input list for the current category.
    renderFields() {
      this.fieldsEl.empty();
      const { common, own } = this.fieldsFor();
      // Keep common fields in Overview before any category-specific groups.
      const firstSection = own.findIndex((field) => field.section);
      const managed = new Set(this.managedRelationshipKeys());
      const ordered = (firstSection < 0 ? [...own, ...common]
        : [...own.slice(0, firstSection), ...common, ...own.slice(firstSection)])
        .filter((field) => !managed.has(field.key) && !this.factionRelationshipField(field));
      let lastSection = "";
      let body = this.fieldsEl;
      for (let i = 0; i < ordered.length; i++) {
        const f = ordered[i];
        if (f.section && f.section !== lastSection) {
          // the group runs up to the next section heading
          const members = [];
          for (const m of ordered.slice(i)) {
            if (m.section && m.section !== f.section) break;
            members.push(m);
          }
          body = this.makeFieldGroup(this.fieldsEl, f.section, members);
          lastSection = f.section;
        }
        const current = this.valueFor(f);
        const label = this.type === "Encyclopedia" && this.category === "House"
          ? ({ start: "Founded", end: "Ended", parent_factions: "Affiliations or parent houses" }[f.key] || f.label || f.key)
          : f.label || f.key;
        const setting = new obsidian.Setting(body).setName(label);
        setting.settingEl?.setAttribute?.("data-azur-field", f.key);
        const hint = this.hintFor(f);
        if (hint) setting.setDesc(hint);
        if (this.temporaryFactionSource && f.key === "members") setting.setDesc("Choose the characters who share this temporary alliance.");
        if (this.characterItemsField(f)) {
          this.renderCharacterItems(setting);
        } else if (isLink(f)) {
          this.renderLinks(setting, f);
        } else if (this.temporaryFactionSource && f.key === "faction_type") {
          setting.controlEl.setText(AZUR_TEMPORARY_FACTION);
        } else if (f.kind === "select") {
          setting.addDropdown((dd) => {
            for (const o of f.options || []) dd.addOption(o, o);
            if (current && !(f.options || []).includes(current)) dd.addOption(current, current);
            textLabel(dd, f.label || f.key).setValue(current).onChange((v) => (this.values[f.key] = v));
          });
        } else {
          setting.addText((t) => {
            const formatted = f.kind === "date" && this.entryPreview
              ? setting.controlEl.createSpan({ cls: "azur-entry-date-preview" }) : null;
            const showDate = (raw) => {
              if (!formatted) return;
              const date = validLoreDate(raw);
              formatted.setText(date ? azurCalendar.formatDate(CFG.calendar, CFG.months, date) : "");
            };
            textLabel(t, f.label || f.key).setPlaceholder(f.kind === "date" ? LORE_DATE_FORMAT : "")
              .setValue(current)
              .onChange((v) => { this.values[f.key] = v; showDate(v); });
            showDate(current);
          });
        }
      }
      if (this.starterEl) this.renderStarter();
    }

    // Validate the form, then create the note.
    submit(another) {
      if (this.busy) return;
      const name = this.file ? this.file.basename : cleanName(this.name);
      if (!name) {
        this.propertiesSection?.open();
        new obsidian.Notice("Name is required");
        return;
      }
      if (this.prefillItemOwners()) this.renderRelationships();
      const { common, own } = this.fieldsFor();
      if ([...this.datedImages, ...this.inspirationImages].some(({ from, to, image }) => !image ||
        [from, to].some((date) => date !== null && !validLoreDate(date)) ||
        loreRangeEnd(to) < loreRangeStart(from))) {
        this.imageSection?.open();
        new obsidian.Notice(`Choose an image and use ${LORE_DATE_FORMAT} for its date range.`);
        return;
      }
      const entryFields = [...own, ...common];
      for (const f of entryFields) {
        if (f.kind !== "date" || (this.file && !Object.hasOwn(this.values, f.key))) continue;
        const v = String(this.valueFor(f) ?? "").trim();
        if (this.file && !valueChanged(f, this.initialValue(f), v)) continue;
        if (v && !validLoreDate(v)) {
          this.propertiesSection?.open();
          new obsidian.Notice(`${f.label} needs a valid in-world date in ${LORE_DATE_FORMAT} format.`);
          return;
        }
      }
      const dateField = (key) => entryFields.find((field) => field.key === key && field.kind === "date");
      const startField = dateField("start"), endField = dateField("end");
      if (startField && endField && (!this.file || [startField, endField].some((field) =>
        valueChanged(field, this.initialValue(field), this.valueFor(field))))) {
        const start = azurLoreDate(this.valueFor(startField)), end = azurLoreDate(this.valueFor(endField));
        if (start && end && loreDateBefore(end, start)) {
          this.propertiesSection?.open();
          new obsidian.Notice("The end date must be on or after the start date.");
          return;
        }
      }
      const sourcePath = this.file?.path || this.targetPath(name);
      if ([...own, ...common].some((field) => this.characterItemsField(field))) {
        const problem = checkRelationships(this.itemDrafts, {
          keys: [ITEM_LINKS_KEY], identify: (link) => this.relationshipIdentity(link, sourcePath),
          datedLink: (link) => this.datedRelationshipLink(link, sourcePath), canDate: (link) => this.canDateItem(link, sourcePath),
          nameOf: (link) => this.relationshipName(link),
        });
        if (problem) {
          this.propertiesSection?.open();
          this.itemRelationshipError?.setText(problem);
          this.itemRelationshipError?.scrollIntoView?.({ block: "nearest" });
          new obsidian.Notice(problem);
          return;
        }
      }
      if (this.managedRelationshipKeys().length) {
        const problem = this.relationshipProblem(sourcePath);
        if (problem) {
          const factionProblem = this.relationshipProblem(sourcePath, this.relationshipDrafts.filter((card) => isFactionRelationship(card.key))) === problem;
          const section = factionProblem ? this.factionTiesSection : this.relationshipSection;
          const error = factionProblem ? this.factionRelationshipError : this.relationshipError;
          section?.open();
          error?.setText(problem);
          error?.scrollIntoView?.({ block: "nearest" });
          new obsidian.Notice(problem);
          return;
        }
      }
      if (this.isDiplomacyEntry()) {
        const entryValue = (key) => {
          const field = entryFields.find((candidate) => candidate.key === key);
          return field ? this.valueFor(field) : "";
        };
        const inScope = azurScope(plugin.settings, sourcePath);
        const resolve = (raw) => {
          const file = linkFile(raw, sourcePath);
          return file && inScope(file.path) ? file : null;
        };
        const problem = validateDiplomacyEntry(this.category, entryValue, resolve, (file) => this.actorOf(file));
        if (problem) { new obsidian.Notice(problem); return; }
        if (this.category === TRANSFER) {
          const character = resolve(linkValues(entryValue("membership_character"))[0]);
          const date = azurLoreDate(entryValue("start")).ordinal;
          const conflict = this.app.vault.getMarkdownFiles().some((file) => {
            if (file.path === sourcePath || !inScope(file.path)) return false;
            const fm = this.noteMetadata(file);
            return fm?.type === "History" && fm.category === TRANSFER && azurLoreDate(fm.start)?.ordinal === date &&
              linkFile(linkValues(fm.membership_character)[0], file.path)?.path === character.path;
          });
          if (conflict) {
            new obsidian.Notice("This character already has a transfer on that date. Edit the existing transfer or choose a different date.");
            return;
          }
        }
        const restricted = [...Object.keys(DIPLOMACY_FIELDS), "caused_by", "led_to"]
          .flatMap((key) => linkValues(entryValue(key)))
          .some((raw) => azurAudienceList(this.noteMetadata(linkFile(raw, sourcePath))?.visible_to) !== null);
        const audience = this.audience ? this.audience.value() : azurAudienceRaw(this.initial?.frontmatter.visible_to);
        if (restricted && (!AZUR_PRIVACY.viewer || audience?.length !== 0)) {
          new obsidian.Notice("This record links to a restricted note. Set your Lorebook author name and choose Only you for this record.");
          return;
        }
      }
      const allies = [...own, ...common].find((field) => field.key === "allies");
      if (allies) {
        const initialRole = allianceActor(this.initial?.category, this.initial?.frontmatter.faction_type);
        const allyCards = (cards) => cards.filter((card) => card.key === "allies").map((card) => card.link);
        const managed = this.factionRelationshipField(allies);
        const previous = managed ? allyCards(this.initialRelationshipDrafts) : linkValues(this.initialValue(allies));
        const existing = new Set(initialRole === this.sourceAllianceActor() ? previous : []);
        const added = (managed ? allyCards(this.relationshipDrafts) : linkValues(this.valueFor(allies))).filter((raw) => !existing.has(raw));
        if (added.some((raw) => {
          const file = linkFile(raw, sourcePath);
          return file ? !this.canPickAlly(file, sourcePath) : !unresolvedTarget(raw);
        })) {
          new obsidian.Notice("An alliance needs a character and an organization, or two organizations.");
          return;
        }
      }
      if (this.temporaryFactionSource) {
        const inScope = azurScope(plugin.settings, sourcePath);
        const files = linkValues(this.values.members).map((raw) => linkFile(raw, sourcePath));
        const members = new Set(files.map((file) => file?.path));
        if (!members.has(this.temporaryFactionSource.path) || members.size < 2 ||
            files.some((file) => !file || !inScope(file.path) || this.actorOf(file) !== "character")) {
          new obsidian.Notice("Choose at least two characters for the temporary faction.");
          return;
        }
      }
      this.busy = true;
      if (this.file) {
        this.saveNote(own, common).catch((e) => {
          this.busy = false;
          new obsidian.Notice(`Could not save: ${e.message}`);
        });
        return;
      }
      this.createNote(name, own, common, another === true).catch((e) => {
        this.busy = false;
        new obsidian.Notice(`Could not create note: ${e.message}`);
      });
    }

    // Write only what changed to the existing note: touched properties, the
    // summary, the cover picture and the song section. Everything else stays.
    async saveNote(own, common) {
      const itemChanges = this.itemOwnershipChanges(this.file.path);
      const itemUpdates = await this.prepareItemUpdates(itemChanges.remote, this.file.path);
      await this.nameImportedCover(this.file.basename);
      await this.nameDatedImages(this.file.basename);
      const init = this.initial;
      const edits = this.relationshipEdits(itemChanges);
      const relationshipProperties = new Set(Object.keys(edits));
      const managed = new Set(this.managedRelationshipKeys());
      const datedImageLines = this.datedImageLines();
      if (JSON.stringify(datedImageLines) !== this.initialDatedImages) {
        edits.dated_images = datedImageLines;
      }
      const inspirationImageLines = this.datedImageLines(this.inspirationImages, "inspiration_images");
      if (JSON.stringify(inspirationImageLines) !== this.initialInspirationImages) {
        edits.inspiration_images = inspirationImageLines;
      }
      const changedImageProperties = ["dated_images", "inspiration_images"].filter((key) => Object.hasOwn(edits, key));
      for (const f of [...own, ...common]) {
        if (!managed.has(f.key) && !this.characterItemsField(f) && Object.hasOwn(this.values, f.key) && valueChanged(f, this.initialValue(f), this.values[f.key])) {
          edits[f.key] = fieldLines(f, this.values[f.key]);
        }
      }
      // Family ties: the links stay plain, what is said about them goes to tie_details. Words an older note wrote
      // after a link are moved out of it here, so saving an entry tidies it.
      const tieFields = this.tieFields(own, common).filter((f) => !managed.has(f.key));
      if (managed.size && characterCategory(this.category)) {
        const detailChanged = [...this.relationshipDetails].some(([id, value]) => value !== this.initialRelationshipDetails.get(id));
        const originalFamily = this.initialRelationshipDrafts.filter((card) => AZUR_TIE_KEYS.includes(card.key));
        const removedFamily = originalFamily.some((original) => !this.relationshipDrafts.some((card) =>
          card.original === original.original && card.link === original.link && AZUR_TIE_KEYS.includes(card.key)));
        const familyChanged = removedFamily || [...relationshipProperties].some((key) => AZUR_TIE_KEYS.includes(key));
        if (detailChanged || familyChanged) {
          const originalLinks = originalFamily.flatMap((card) => [card.link, ...card.legacy]);
          const known = new Set(originalLinks.map((raw) => this.relationshipIdentity(azurTieSplit(raw).link)));
          const untouched = this.initialTie.filter((raw) => !known.has(this.relationshipIdentity(azurTieSplit(raw).link)));
          const now = [...new Set([...this.tieStrings(tieFields), ...untouched])];
          if (JSON.stringify(now) !== JSON.stringify(this.initialTie)) {
            edits[AZUR_TIE_DETAILS] = azurTieYaml(now);
            relationshipProperties.add(AZUR_TIE_DETAILS);
          }
        }
      } else if (tieFields.length) {
        for (const f of tieFields) if (this.legacyTieKeys.has(f.key) && !Object.hasOwn(edits, f.key)) edits[f.key] = fieldLines(f, this.valueFor(f));
        const now = this.tieStrings(tieFields);
        if (JSON.stringify(now) !== JSON.stringify(this.initialTie)) edits[AZUR_TIE_DETAILS] = azurTieYaml(now);
      }
      if (this.category !== init.category) edits.category = [`category: ${yamlScalar(this.category, true)}`];
      if (this.cover !== init.cover) edits.cover_image = [this.cover ? `cover_image: ${yamlScalar(this.cover)}` : 'cover_image: ""'];
      if (this.focus !== init.focus || (this.cover !== init.cover && init.focus)) {
        edits.cover_focus = this.cover && this.focus ? [`cover_focus: ${JSON.stringify(this.focus)}`] : null;
      }
      if (this.complete !== init.complete) edits.complete = [`complete: ${this.complete ? "true" : "false"}`];
      if (this.audience) {
        const was = Object.hasOwn(init.frontmatter, "visible_to") ? azurAudienceRaw(init.frontmatter.visible_to) : null;
        const now = this.audience.value();
        if (JSON.stringify(now) !== JSON.stringify(was)) {
          edits.visible_to = now === null ? null : azurVisibleLines(now);
          const a = init.frontmatter.author;
          if (now !== null && (a == null || String(a).trim() === "")) edits.author = [`author: ${yamlScalar(AZUR_PRIVACY.viewer, true)}`];
        }
      }
      const bodyChanged = this.argument.trim() !== init.argument.trim() ||
        this.songs.trim() !== init.songs.trim() || this.cover !== init.cover || this.focus !== init.focus;
      if (!Object.keys(edits).length && !bodyChanged && !init.hasGeneratedInspiration && !itemUpdates.length) {
        const handledImages = await this.trashRemovedImages();
        this.close();
        if (!handledImages) new obsidian.Notice("Nothing to change");
        return;
      }
      edits.updated = [`updated: ${timestamp()}`];

      let changed = false;
      await this.app.vault.process(this.file, (text) => {
        if (relationshipProperties.size || changedImageProperties.length) {
          const current = readFrontmatter(text);
          const changedSinceOpen = (key) => !current || JSON.stringify(current[key]) !== JSON.stringify(init.frontmatter[key]);
          if ([...relationshipProperties].some(changedSinceOpen)) {
            throw new Error("Relationships changed while this entry was open. Reopen it and try again.");
          }
          if (changedImageProperties.some(changedSinceOpen)) {
            throw new Error("Additional images changed while this entry was open. Reopen it and try again.");
          }
        }
        let next = removeGeneratedInspiration(text);
        if (Object.keys(edits).length) next = applyFrontmatter(next, edits);
        if (this.cover !== init.cover) {
          next = this.cover ? syncCover(next, { cover_image: this.cover }) : removeCover(next, init.cover);
        }
        if (this.argument.trim() !== init.argument.trim()) next = applySummary(next, this.argument);
        if (this.songs.trim() !== init.songs.trim()) next = applySongs(next, this.songs.split(/\r?\n/));
        if (relationshipProperties.size || this.isDiplomacyEntry() || this.category === "House" ||
          Object.hasOwn(edits, "allies") || Object.hasOwn(edits, "members") || Object.hasOwn(edits, "owners") || changedImageProperties.length) {
          next = rebuildRecord(next, this.file.basename, diplomacyRecordOptions(this.app, this.file.path));
        }
        changed = next !== text;
        return next;
      });
      for (const update of itemUpdates) await update();
      await this.trashRemovedImages();
      this.close();
      new obsidian.Notice(changed ? `Saved ${this.file.basename}` : "Nothing to change");
    }

    // Create the target folder when it is missing, ignoring "already exists".
    async ensureFolder() {
      const { vault } = this.app;
      const folder = this.folder();
      const destination = folder && folder !== "/" ? vault.getAbstractFileByPath(folder) : null;
      if (destination instanceof obsidian.TFile) throw new Error(`The target folder “${folder}” is a file`);
      if (folder && folder !== "/" && !destination) {
        try {
          await vault.createFolder(folder);
        } catch (e) {
          if (!String(e && e.message).includes("already exists")) throw e;
        }
      }
    }

    // Create the folder and file, or open the note if it already exists.
    async createNote(name, own, common, another) {
      const { vault, workspace } = this.app;
      const path = this.targetPath(name);

      // Never overwrite an existing note; open it instead.
      const existing = this.existingEntry(name, path);
      if (existing) {
        if (this.temporaryFactionSource) throw new Error("Choose a different name for the temporary faction.");
        if (!(existing instanceof obsidian.TFile)) throw new Error(`A folder already exists at “${path}”`);
        new obsidian.Notice(`${name} already exists`);
        this.close();
        await workspace.getLeaf(false).openFile(existing);
        return;
      }
      const itemChanges = this.itemOwnershipChanges(path);
      const itemUpdates = await this.prepareItemUpdates(itemChanges.remote, path);
      await this.ensureFolder();
      await this.nameImportedCover(name);
      await this.nameDatedImages(name);

      const content = buildNote({
        name,
        type: this.type,
        category: this.category,
        own: characterCategory(this.category) && !linkValues(this.values.members).length
          ? own.filter((field) => field.key !== "members") : own,
        common,
        values: this.values,
        argument: this.argument,
        cover: this.cover,
        focus: this.focus,
        songs: this.songs,
        complete: this.complete,
        body: this.body,
        tie: this.tieStrings(this.tieFields(own, common).filter((field) => !this.managedRelationshipKeys().includes(field.key))),
        author: AZUR_PRIVACY.viewer || "",
        visibleTo: this.audience ? this.audience.value() : null,
      });
      const hasDiplomacy = this.isDiplomacyEntry() || this.category === "House" || linkValues(this.values.allies).length || linkValues(this.values.members).length || this.datedImages.length || this.inspirationImages.length;
      const extraEdits = this.relationshipEdits(itemChanges);
      if (this.datedImages.length) extraEdits.dated_images = this.datedImageLines();
      if (this.inspirationImages.length) extraEdits.inspiration_images = this.datedImageLines(this.inspirationImages, "inspiration_images");
      const withImages = Object.keys(extraEdits).length ? applyFrontmatter(content, extraEdits) : content;
      const text = hasDiplomacy || this.relationshipDrafts?.length && this.managedRelationshipKeys().length
        ? rebuildRecord(withImages, name, diplomacyRecordOptions(this.app, path)) : withImages;
      const file = await vault.create(path, text);
      for (const update of itemUpdates) await update();
      if (this.afterCreate) await this.afterCreate(file);
      await this.trashRemovedImages();
      if (plugin.settings) {
        plugin.settings.lastEntryType = this.type;
        plugin.settings.lastEntryCategory = this.category;
        if (plugin.saveSettings) plugin.saveSettings();
      }
      this.close();
      if (another && !this.temporaryFactionSource) {
        // stay in the form, on the same type and category, for the next entry
        new obsidian.Notice(`Created ${name}`);
        const next = new NewEntryModal(this.app, null, { type: this.type, category: this.category });
        next.open();
        return;
      }
      await workspace.getLeaf(this.historySource ? "tab" : false).openFile(file);
      new obsidian.Notice(`Created ${name}`);
    }
  }

  // Open the modal from the command palette or the ribbon icon.
  const openModal = () => new NewEntryModal(plugin.app).open();
  plugin.addCommand({ id: "new-entry", name: "New entry (guided)", callback: openModal });
  plugin.addCommand({ id: "manage-entry-templates", name: "Manage entry templates", callback: () => new EntryTemplatesModal(plugin.app).open() });

  // Open the same form filled with the data of an existing entry.
  const dateText = (v) => loreDateValueText(v) || String(v ?? "");
  const readValue = (f, raw) => {
    // a family link keeps only the link: words written after it are read into the tie details by the form
    if (isLink(f)) return AZUR_TIE_KEYS.includes(f.key) ? linkValues(raw).map((x) => azurTieSplit(x).link) : linkValues(raw);
    if (raw === null || raw === undefined) return "";
    const arr = Array.isArray(raw) ? raw : [raw];
    if (f.kind === "list") return arr.map((x) => String(x).trim()).filter((x) => x && x !== "[]").join(", ");
    if (f.kind === "date") return dateText(raw);
    return String(raw);
  };
  const editEntry = async (file, { focusRelationships = false, datedPortraitYear, focusField = "" } = {}) => {
    const text = await plugin.app.vault.read(file);
    const fm = readFrontmatter(text);
    const schema = azurEntrySchema(plugin.settings);
    if (!fm || !schema.types[fm.type]) {
      new obsidian.Notice("This note is not an entry (no known type in its properties).");
      return;
    }
    const t = schema.types[fm.type];
    const category = fm.category ? String(fm.category) : Object.keys(t.categories)[0];
    new NewEntryModal(plugin.app, {
      file, schema, type: fm.type, category, frontmatter: fm, name: file.basename,
      hasGeneratedInspiration: removeGeneratedInspiration(text) !== text,
      focusRelationships, datedPortraitYear, focusField,
      argument: readSummary(text),
      cover: coverName(fm.cover_image),
      focus: fm.cover_focus ? String(fm.cover_focus) : "",
      songs: readSongs(text).join("\n"),
      complete: fm.complete === true || String(fm.complete).toLowerCase() === "true",
    }).open();
  };
  const canEditEntry = (file) => {
    if (file?.extension !== "md") return false;
    const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
    return !!fm && azurFmVisible(fm) && Object.hasOwn(azurEntrySchema(plugin.settings).types, fm.type);
  };
  plugin.addCommand({
    id: "edit-entry",
    name: "Edit this entry (guided)",
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || file.extension !== "md") return false;
      if (!checking) editEntry(file);
      return true;
    },
  });
  plugin.addCommand({
    id: "edit-relationship-history",
    name: "Edit relationships",
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || file.extension !== "md" || !relationshipKeysForCategory(plugin.app.metadataCache.getFileCache(file)?.frontmatter?.category).length) return false;
      if (!checking) editEntry(file, { focusRelationships: true });
      return true;
    },
  });
  // Older notes wrote marriage dates and adopted/step/foster after a family link ("[[Mira]] m. 0201"), which
  // stops Obsidian from showing it as a link. This moves those words into tie_details and leaves plain links.
  const tieCandidates = () => plugin.app.vault.getMarkdownFiles().filter((f) => {
    const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
    return !!fm && AZUR_TIE_KEYS.some((k) => azurTieList(fm[k]).some((x) => azurTieSplit(x).text));
  });
  const tieTidy = async (files) => {
    let changed = 0;
    for (const file of files) {
      const next = azurTieTidyText(await plugin.app.vault.read(file));
      if (next === null) continue;
      await plugin.app.vault.process(file, (t) => azurTieTidyText(t) ?? t);
      changed++;
    }
    return changed;
  };
  class TidyTiesModal extends obsidian.Modal {
    constructor(app, count, done) { super(app); this.count = count; this.done = done; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-dialog");
      el.createEl("h2", { text: "Tidy family links" });
      el.createDiv({ text: `${this.count} ${this.count === 1 ? "entry has" : "entries have"} dates or adopted, step or foster words written after a family link. They will be moved into the tie_details property and the links left plain, so Obsidian can open them. Nothing else in the notes changes.` });
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const yes = bar.createEl("button", { cls: "mod-cta", text: `Tidy ${this.count}`, attr: { type: "button" } });
      const no = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      yes.addEventListener("click", () => { this.close(); this.done(); });
      no.addEventListener("click", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }
  plugin.addCommand({
    id: "tidy-ties",
    name: "Tidy family links of this entry",
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || file.extension !== "md") return false;
      if (!checking) tieTidy([file]).then((n) => new obsidian.Notice(n ? `Tidied the family links of ${file.basename}` : "Nothing to tidy: the family links are already plain"))
        .catch((e) => new obsidian.Notice(`Could not tidy: ${e.message}`));
      return true;
    },
  });
  plugin.addCommand({
    id: "tidy-ties-all",
    name: "Tidy family links in every entry",
    callback: () => {
      const files = tieCandidates();
      if (!files.length) { new obsidian.Notice("Nothing to tidy: no family link has words after it"); return; }
      new TidyTiesModal(plugin.app, files.length, () => tieTidy(files)
        .then((n) => new obsidian.Notice(`Tidied the family links of ${n} ${n === 1 ? "entry" : "entries"}`))
        .catch((e) => new obsidian.Notice(`Could not tidy: ${e.message}`))).open();
    },
  });
  plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
    menu.addItem((item) => item.setTitle("Edit entry").setIcon("pencil").onClick(() => editEntry(file)));
  }));
  plugin.addRibbonIcon("feather", "New entry", openModal);

  // For the other views: the same form started on a given name, type and category, and a quick stub
  // that writes the note without asking (properties empty, not marked finished). Never overwrites.
  const entryChoices = () => {
    const schema = azurEntrySchema(plugin.settings), out = [];
    for (const type of Object.keys(schema.types)) for (const category of Object.keys(schema.types[type].categories)) {
      if (type === "Encyclopedia" && category === "Event") continue; // events are written as History
      out.push({ type, category });
    }
    return out;
  };
  // The stub's path and text without writing it: { path, text, modal }, or { existing: TFile } when the entry is there.
  const planStub = (seed) => {
    const modal = new NewEntryModal(plugin.app, null, seed);
    const name = cleanName(seed && seed.name);
    if (!name) throw new Error("A stub needs a name");
    const path = modal.targetPath(name);
    const existing = modal.existingEntry(name, path);
    if (existing) return { existing };
    if (azurIsItemCategory(modal.category)) {
      const problem = modal.relationshipProblem(path);
      if (problem) throw new Error(problem);
    }
    const { own, common } = modal.fieldsFor();
    const content = buildNote({
      name, type: modal.type, category: modal.category, own, common, values: modal.values,
      argument: "", cover: "", focus: "", songs: "", complete: false, body: modal.body, author: AZUR_PRIVACY.viewer || "",
    });
    const edits = azurIsItemCategory(modal.category) ? modal.relationshipEdits() : {};
    const text = Object.keys(edits).length ? rebuildRecord(applyFrontmatter(content, edits), name, diplomacyRecordOptions(plugin.app, path)) : content;
    return { path, text, modal };
  };
  const writeStub = async (seed) => {
    const plan = planStub(seed);
    if (plan.existing) return plan.existing;
    await plan.modal.ensureFolder();
    return plugin.app.vault.create(plan.path, plan.text);
  };
  // Session review plans a stub first and writes it later, only if nothing is at the path by then. With
  // seed.minimal it only says where the note goes and which type, category and author it takes ({ path, type,
  // category, author }, or { existing, path }); Session review writes just those, with no empty properties.
  const stubPlan = (seed) => {
    if (seed && seed.minimal) {
      const modal = new NewEntryModal(plugin.app, null, seed);
      const name = cleanName(seed.name);
      if (!name) throw new Error("A stub needs a name");
      const path = modal.targetPath(name);
      const existing = modal.existingEntry(name, path);
      if (existing) return { existing: existing.path, path };
      return { path, type: modal.type, category: modal.category, author: AZUR_PRIVACY.viewer || "" };
    }
    const plan = planStub(seed);
    return plan.existing ? { existing: plan.existing.path } : { path: plan.path, text: plan.text };
  };
  // The note picker of the form: visible notes, searchable by title, alias and path. accept(file) narrows the list.
  const pickNote = (onChoose, accept) => new AzurNotePicker(plugin.app, "", new Set(), (item) => { if (item && item.file) onChoose(item.file); }, accept, false).open();
  plugin.azurEntryForm = { open: (seed) => new NewEntryModal(plugin.app, null, seed).open(), edit: editEntry, canEdit: canEditEntry, stub: writeStub, stubPlan, pickNote, choices: entryChoices };
  plugin.register(() => { delete plugin.azurEntryForm; });
}

module.exports = {
  azurNewEntry,
};

/*
 * Lorebook
 *
 * Worldbuilding tools for Obsidian. Notes are free-form apart from two things:
 * a summary callout that the author writes, and a "Record" callout that this plugin generates
 * from the note's properties. The Record is plain sentences with [[links]], so
 * relations that only exist as properties are also present in the note text,
 * where search and AI tools can read them.
 *
 * CSS class names, data attributes and the `azur-auto` callout type keep their
 * "azur" prefix on purpose: the Lorebook theme styles them.
 *
 * The block is a collapsed callout of type `azur-auto`. It is rebuilt in place
 * whenever the properties change, and appended to the end of the note the first
 * time. Everything else in the note is left alone.
 *
 * Visual tagging: each open markdown view gets CSS classes taken from its
 * frontmatter (category, status, threat_level), for example
 * `azur-category-faction`, `azur-status-active`, `azur-threat-high`. Only the
 * view's container element is touched; note files are never modified for this.
 *
 * Display features: Ties panel (two-way relations), "Audit the
 * chronicle" command, automatic cover shape, in-world dates beside start/end,
 * category marks in the file list, and margin contents. None write to notes.
 */

"use strict";

const { azurAudit } = require("./audit");
const { azurBoards } = require("./boards");
const { azurAuditCalendarDays, azurCalendar, loreDateValue } = require("./calendar");
const { CFG, DEBOUNCE_MS, LOREBOOK_DEFAULT_MONTHS, LOREBOOK_DEFAULT_SETTINGS, RELATION_PHRASES, lbCleanRelations, lbStrings } = require("./config");
const { setCoverSync } = require("./cover");
const { azurDateCalculator } = require("./date-calculator");
const { azurDictionary } = require("./dictionary");
const { azurAllianceMigration } = require("./diplomacy-migration");
const { azurNewEntry } = require("./entry-editor");
const { AZUR_DEFAULT_SCHEMA, azurConfiguredTemplates, azurEntrySchema } = require("./entry-schema");
const { azurFactions } = require("./faction-chart");
const { azurFamily } = require("./family-tree");
const { azurExplorerMarks } = require("./file-explorer");
const { azurFolio } = require("./folio");
const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { azurHoverCard } = require("./hover-card");
const { azurAtlasPins, azurLivingAtlas } = require("./living-atlas");
const { azurLocations } = require("./location-tree");
const { azurManuscript } = require("./manuscript");
const { azurMentions } = require("./mentions");
const { azurHub, azurHubSetup } = require("./menu");
const { azurFoldProperties, azurMarginContents } = require("./note-contents");
const { azurCoverShape, azurWorldDates } = require("./note-dates");
const { applyTags, clearTagClasses } = require("./note-tags");
const { applySongs, applySummary, azurTieTidyText, readSongs, readSummary } = require("./note-text");
const { Notice, Plugin, TFile } = require("obsidian");
const { azurExportSetup } = require("./player-export");
const { azurCropBox, azurFocusSetup, azurFormatFocus, azurParseFocus } = require("./portrait-focus");
const { azurPrivacySetup } = require("./privacy-controls");
const { AZUR_PRIVACY, azurAudienceHas, azurAudienceList, azurBasesPick, azurBasesVerdicts, azurCanSee, azurCleanNote, azurExportAudience, azurExportCanSee, azurExportPlan, azurFilterCanvas, azurGroupsText, azurNormGroups, azurParseGroups, azurPathVisible, azurRewriteFrontmatter, azurRewriteLinks, azurSecretAudience, azurStripSecrets, azurUsedTargets } = require("./privacy-model");
const { azurRadio } = require("./radio");
const { radioBuildPlayBody, radioBuildQueue, radioCategory, radioEmbedUrl, radioExcluded, radioFormatTime, radioHeight, radioMakeRng, radioParseApiReason, radioParseSongs, radioPkceChallenge, radioPkceVerifier, radioPublicUrl, radioShuffle, radioSpotifyUri, radioTruncate } = require("./radio-audio");
const { datedRelationshipTargets, rebuild, diplomacyRecordOptions } = require("./record");
const { azurRelations } = require("./relations-wheel");
const { azurColours, azurMakeSettingTab } = require("./settings");
const { createSettingsStorage } = require("./settings-storage");
const { azurSpotify } = require("./spotify-cards");
const { azurTies } = require("./ties");
const { azurCodex } = require("./codex");
const { azurTimeline } = require("./timeline");
const { azurSetupVaultCommand } = require("./vault-setup");
const { azurWanted } = require("./wanted");
const { azurWorldGraph } = require("./world-graph");
const { azurLocalGraph } = require("./local-graph");
const { azurLife } = require("./life-of");
const { azurProvenance } = require("./provenance");
const { azurMood } = require("./mood-board");
const { azurContinuity } = require("./continuity-desk");
const { azurRelationshipMatrix } = require("./relationship-matrix");
const { azurSharedFocus } = require("./focus-link");
const { azurSessionPrivacy, helpers: sessionPrivacyHelpers } = require("./session-privacy");
const sessionModel = require("./session-model");
const llmEndpoint = require("./llm-endpoint");
const sessionApply = require("./session-apply");
const { azurSessionReview } = require("./session-review");
const transcribeSetup = require("./transcribe-setup");
const transcribeNames = require("./transcribe-names");
const transcribeRun = require("./transcribe-run");
const transcribeUi = require("./transcribe-ui");
const { azurContinuityIssues, azurLoreGraph, azurLoreGraphFor, azurStoryModel, azurStoryThreads } = require("./world-history");
const { azurIsEntryFm } = require("./world-scope");
const { azurWorldStats } = require("./world-stats");
const { azurPlotPlanner } = require("./plot-planner");
const { azurDateFilterValue } = require("./view-controls");

function lorebookApplyConfig(settings) {
  const st = settings || {};
  const types = new Set(lbStrings(st.entryTypes));
  if (!types.size) for (const type of LOREBOOK_DEFAULT_SETTINGS.entryTypes) types.add(type);
  types.add("History");
  for (const { type } of azurConfiguredTemplates(st)) types.add(type);
  for (const type of Object.keys(st.schema?.types || {})) {
    if (!Object.hasOwn(AZUR_DEFAULT_SCHEMA.types, type)) types.add(type);
  }
  const folders = lbStrings(st.excludedFolders)
    .map((f) => f.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .map((f) => f + "/");
  const months = lbStrings(st.months);
  Object.assign(CFG, {
    entryTypes: types,
    excludedFolders: folders,
    months: months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS.slice(),
    monthsEnabled: st.monthsEnabled !== false,
    dateKeys: lbStrings(st.dateKeys),
    entrySchema: azurEntrySchema(st),
    calendar: azurCalendar.clean(st.calendar),
    relations: Object.assign({}, RELATION_PHRASES, lbCleanRelations(st.extraRelations) || {}),
    worldName: typeof st.worldName === "string" ? st.worldName.trim() : "",
  });
}

module.exports = class LorebookPlugin extends Plugin {
  async loadSettings() {
    this.settingsStorage = createSettingsStorage(this);
    const saved = await this.settingsStorage.readAll();
    const defaults = LOREBOOK_DEFAULT_SETTINGS;
    this.settings = Object.assign({}, defaults, saved);
    setCoverSync(this.settings.coverSync !== false);
    this.settings.entryFolders = Object.assign({}, defaults.entryFolders, saved.entryFolders || {});
    if (!this.settings.songCache || typeof this.settings.songCache !== "object") this.settings.songCache = {};
    // Lists fall back to a fresh copy of the default when the saved value is missing or malformed.
    const list = (key, valid) => {
      const v = this.settings[key];
      this.settings[key] = Array.isArray(v) && valid(lbStrings(v)) ? lbStrings(v) : defaults[key].slice();
    };
    list("entryTypes", (l) => l.length > 0);
    list("excludedFolders", () => true);
    sessionPrivacyHelpers.seedSessionsFolder(this.settings);
    list("months", (l) => l.length === 12);
    list("dateKeys", () => true);
    this.settings.calendar = azurCalendar.clean(this.settings.calendar);
    this.settings.monthsEnabled = this.settings.monthsEnabled !== false;
    this.settings.extraRelations = lbCleanRelations(this.settings.extraRelations) || {};
    if (typeof this.settings.worldName !== "string") this.settings.worldName = "";
    this.settings.groups = azurParseGroups(JSON.stringify(this.settings.groups && typeof this.settings.groups === "object" ? this.settings.groups : {})) || {};
    this.settings.privateProperties = lbStrings(this.settings.privateProperties);
    if (typeof this.settings.exportFolder !== "string") this.settings.exportFolder = "";
    this.settings.sessionLlm = llmEndpoint.helpers.cleanSettings(this.settings.sessionLlm);
    this.settings.transcribe = transcribeSetup.cleanSettings(this.settings.transcribe);
    if (typeof this.settings.sessionLlmApiKey !== "string") this.settings.sessionLlmApiKey = "";
    lorebookApplyConfig(this.settings);
  }

  /** Rebuild the run-time configuration from the settings and redraw what depends on it. */
  applyConfig() {
    lorebookApplyConfig(this.settings);
    if (typeof this.refreshTies === "function") this.refreshTies();
    if (typeof this.refreshWorldDates === "function") this.refreshWorldDates();
  }

  async saveSettings() {
    await this.settingsStorage.writeAll(this.settings);
  }

  get worldYear() { return loreDateValue(this.settings?.worldYear); }

  setWorldYear(value) {
    const date = azurDateFilterValue(value);
    if (date === undefined || date === this.worldYear) return;
    this.settings.worldYear = date;
    this.app.workspace.trigger("lorebook:year-change", date);
    this.app.workspace.iterateAllLeaves(({ view }) => {
      try { view?.onLorebookYearChange?.(); }
      catch (error) { console.error("Lorebook: could not update view for world year", error); }
    });
    this.saveSettings().catch((error) => console.error("Lorebook: could not save world year", error));
  }

  async onload() {
    this.timers = new Map();
    this.recordRelationshipTargets = new Map();
    await this.loadSettings();
    azurHubSetup(this);
    try { azurPrivacySetup(this); } catch (e) { console.error("Lorebook: privacy failed to start", e); }
    try { llmEndpoint.azurSessionLlm(this); } catch (e) { console.error("Lorebook: session endpoint failed to start", e); }
    try { azurSessionPrivacy(this); } catch (e) { console.error("Lorebook: session privacy failed to start", e); }
    try { azurSharedFocus(this); } catch (e) { console.error("Lorebook: shared focus failed to start", e); }
    try { azurFocusSetup(this); } catch (e) { console.error("Azur: focus helper failed to start", e); }
    this.addSettingTab(azurMakeSettingTab(this));

    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      this.schedule(file);
      this.trackRecordTargets(file);
    }));
    this.registerEvent(this.app.metadataCache.on("resolve", (file) => {
      if (this.app.metadataCache.getFileCache(file)?.frontmatter?.allies?.length) this.schedule(file);
      this.trackRecordTargets(file);
    }));
    this.registerEvent(this.app.vault.on("rename", (file) => {
      this.schedule(file);
      this.trackRecordTargets(file);
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => this.trackRecordTargets(file, true)));
    this.app.workspace.onLayoutReady(() => {
      for (const file of this.app.vault.getMarkdownFiles()) this.trackRecordTargets(file);
    });

    // Visual tagging of open notes (no file writes).
    this.app.workspace.onLayoutReady(() => this.retagAll());
    this.registerEvent(this.app.workspace.on("file-open", () => this.retagAll()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.retagAll()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.retagAll()));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.retagFile(file))
    );

    // Round 3 features: display only, they never write to note files.
    if (this.settings.ties !== false) try { azurTies(this); } catch (e) { console.error("Lorebook: azurTies failed to start", e); }
    try { azurCodex(this); } catch (e) { console.error("Lorebook: azurCodex failed to start", e); }
    try { azurAudit(this); } catch (e) { console.error("Lorebook: azurAudit failed to start", e); }
    if (this.settings.coverShape !== false) try { azurCoverShape(this); } catch (e) { console.error("Lorebook: azurCoverShape failed to start", e); }
    if (this.settings.worldDates !== false) try { azurWorldDates(this); } catch (e) { console.error("Lorebook: azurWorldDates failed to start", e); }
    if (this.settings.explorerMarks !== false) try { azurExplorerMarks(this); } catch (e) { console.error("Lorebook: azurExplorerMarks failed to start", e); }
    if (this.settings.contents !== false) try { azurMarginContents(this); } catch (e) { console.error("Lorebook: azurMarginContents failed to start", e); }
    if (this.settings.foldProperties !== false) try { azurFoldProperties(this); } catch (e) { console.error("Lorebook: azurFoldProperties failed to start", e); }
    try { azurColours(this); } catch (e) { console.error("Lorebook: azurColours failed to start", e); }
    try { azurSpotify(this); } catch (e) { console.error("Lorebook: azurSpotify failed to start", e); }
    if (this.settings.relations !== false) try { azurRelations(this); } catch (e) { console.error("Lorebook: azurRelations failed to start", e); }
    if (this.settings.mentions !== false) try { azurMentions(this); } catch (e) { console.error("Lorebook: azurMentions failed to start", e); }
    if (this.settings.timeline !== false) try { azurTimeline(this); } catch (e) { console.error("Lorebook: azurTimeline failed to start", e); }
    if (this.settings.factionChart !== false) try { azurFactions(this); } catch (e) { console.error("Lorebook: azurFactions failed to start", e); }
    if (this.settings.locationTree !== false) try { azurLocations(this); } catch (e) { console.error("Lorebook: azurLocations failed to start", e); }
    if (this.settings.worldStats !== false) try { azurWorldStats(this); } catch (e) { console.error("Lorebook: azurWorldStats failed to start", e); }
    if (this.settings.dictionary !== false) try { azurDictionary(this); } catch (e) { console.error("Lorebook: azurDictionary failed to start", e); }
    if (this.settings.manuscripts !== false) try { azurManuscript(this); } catch (e) { console.error("Lorebook: azurManuscript failed to start", e); }
    if (this.settings.storyThreads !== false) azurStoryThreads(this);
    if (this.settings.plotPlanner !== false) azurPlotPlanner(this);
    if (this.settings.livingAtlas !== false) azurLivingAtlas(this);
    if (this.settings.familyTree !== false) try { azurFamily(this); } catch (e) { console.error("Lorebook: azurFamily failed to start", e); }
    try { azurBoards(this); } catch (e) { console.error("Lorebook: azurBoards failed to start", e); }
    if (this.settings.worldGraph !== false) try { azurWorldGraph(this); } catch (e) { console.error("Lorebook: azurWorldGraph failed to start", e); }
    if (this.settings.worldGraph !== false) try { azurLocalGraph(this, this.worldGraphPortrait); } catch (e) { console.error("Lorebook: azurLocalGraph failed to start", e); }
    try { azurLife(this); } catch (e) { console.error("Lorebook: Life of a character failed to start", e); }
    try { azurProvenance(this); } catch (e) { console.error("Lorebook: Provenance of an item failed to start", e); }
    try { azurMood(this); } catch (e) { console.error("Lorebook: Mood board failed to start", e); }
    try { azurContinuity(this); } catch (e) { console.error("Lorebook: Continuity desk failed to start", e); }
    try { azurRelationshipMatrix(this); } catch (e) { console.error("Lorebook: relationship matrix failed to start", e); }
    try { azurSessionReview(this); } catch (e) { console.error("Lorebook: Session review failed to start", e); }
    try { transcribeUi.azurTranscribe(this); } catch (e) { console.error("Lorebook: local transcription failed to start", e); }
    if (this.settings.hoverCard !== false) try { azurHoverCard(this); } catch (e) { console.error("Lorebook: azurHoverCard failed to start", e); }
    try { azurFolio(this); } catch (e) { console.error("Lorebook: azurFolio failed to start", e); }
    try { azurRadio(this); } catch (e) { console.error("Lorebook: azurRadio failed to start", e); }
    try { azurSetupVaultCommand(this); } catch (e) { console.error("Lorebook: setup command failed to start", e); }
    try { azurNewEntry(this); } catch (e) { console.error("Lorebook: azurNewEntry failed to start", e); }
    try { azurAllianceMigration(this); } catch (e) { console.error("Lorebook: alliance migration failed to start", e); }
    try { azurWanted(this); } catch (e) { console.error("Lorebook: azurWanted failed to start", e); }
    try { azurDateCalculator(this); } catch (e) { console.error("Lorebook: azurDateCalculator failed to start", e); }

    this.addCommand({
      id: "refresh-record",
      name: "Refresh this note's record block",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) this.refresh(file, true);
        return true;
      },
    });
    this.addCommand({
      id: "refresh-all-records",
      name: "Refresh record blocks in all notes",
      callback: async () => {
        // A dry pass first: nothing is written until the writer has seen how many notes would change.
        const files = this.app.vault.getMarkdownFiles();
        const wanting = [];
        for (const file of files) if (await this.refresh(file, false, { dryRun: true })) wanting.push(file);
        if (!wanting.length) { new Notice(`Lorebook: all ${files.length} notes are already up to date.`); return; }
        const plural = (n) => `${n} note${n === 1 ? "" : "s"}`;
        const { Modal } = require("obsidian");
        const modal = new Modal(this.app);
        modal.titleEl.setText("Refresh every Record?");
        modal.contentEl.createEl("p", { text: `${plural(wanting.length)} of ${files.length} would be rewritten. The other ${files.length - wanting.length} are already up to date and stay untouched.` });
        modal.contentEl.createEl("p", { cls: "setting-item-description", text: "Only the Record block of each note changes. Synced vaults will sync every one of these notes." });
        const row = modal.contentEl.createDiv({ cls: "modal-button-container" });
        const go = row.createEl("button", { cls: "mod-cta", text: `Refresh ${plural(wanting.length)}` });
        row.createEl("button", { text: "Cancel" }).addEventListener("click", () => modal.close());
        go.addEventListener("click", async () => {
          modal.close();
          const progress = new Notice(`Lorebook: refreshing 0 of ${wanting.length}…`, 0);
          let changed = 0;
          for (let i = 0; i < wanting.length; i++) {
            if (await this.refresh(wanting[i], false)) changed++;
            if (i % 10 === 9) progress.setMessage(`Lorebook: refreshing ${i + 1} of ${wanting.length}…`);
          }
          progress.hide();
          new Notice(`Lorebook: updated ${plural(changed)}.`);
        });
        modal.open();
      },
    });
    try { azurExportSetup(this); } catch (e) { console.error("Lorebook: export failed to start", e); }
    try { azurHub(this); } catch (e) { console.error("Lorebook: menu failed to start", e); }
  }

  onunload() {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const el = leaf.view && leaf.view.containerEl;
      if (el && el.classList) clearTagClasses(el);
    }
  }

  /** Re-tag every open markdown leaf. */
  retagAll() {
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        applyTags(leaf, this.app);
      }
    } catch (e) {
      console.error("Lorebook tagging failed", e);
    }
  }

  /** Re-tag only the leaves that show this file. */
  retagFile(file) {
    if (!(file instanceof TFile)) return;
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view;
        if (view && view.file && view.file.path === file.path) applyTags(leaf, this.app);
      }
    } catch (e) {
      console.error("Lorebook tagging failed for", file.path, e);
    }
  }

  schedule(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    const pending = this.timers.get(file.path);
    if (pending) clearTimeout(pending);
    this.timers.set(
      file.path,
      setTimeout(() => {
        this.timers.delete(file.path);
        this.refresh(file, false);
      }, DEBOUNCE_MS)
    );
  }

  // The target Record attributes its undated link to its own note when the reciprocal link is dated.
  trackRecordTargets(file, deleted = false) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    const previous = this.recordRelationshipTargets.get(file) || new Map();
    const options = diplomacyRecordOptions(this.app, file.path);
    const fm = deleted ? null : options.noteFrontmatter?.(file);
    const current = azurIsEntryFm(fm) ? datedRelationshipTargets(fm, options.resolveNote) : new Map();
    for (const [id, target] of previous) if (!current.has(id)) this.schedule(target);
    for (const [id, target] of current) if (!previous.has(id)) this.schedule(target);
    if (current.size) this.recordRelationshipTargets.set(file, current);
    else this.recordRelationshipTargets.delete(file);
  }

  /** Rewrites the file only if the block would actually change. Returns true if it did. */
  async refresh(file, announce, { dryRun = false } = {}) {
    try {
      const current = await this.app.vault.read(file);
      const options = diplomacyRecordOptions(this.app, file.path);
      const next = rebuild(current, file.basename, options);
      if (next === current) {
        if (announce) new Notice("Lorebook: already up to date.");
        return false;
      }
      // Safety stop: if rebuilding the result would change it again, the block is
      // not stable and writing it would loop forever.
      if (rebuild(next, file.basename, options) !== next) {
        console.warn("Lorebook: block is not stable for", file.path, "- skipped");
        return false;
      }
      if (dryRun) return true;
      await this.app.vault.process(file, (text) => rebuild(text, file.basename, options));
      if (announce) new Notice("Lorebook: block updated.");
      return true;
    } catch (e) {
      console.error("Lorebook record failed for", file.path, e);
      return false;
    }
  }
};

// Pure text helpers, exposed for test/smoke.js.
module.exports.calendarHelpers = Object.assign({}, azurCalendar, { auditDays: azurAuditCalendarDays, calculator: azurDateCalculator.helpers });
module.exports.editorHelpers = { applySongs, applySummary, readSongs, readSummary, applyFrontmatter, azurTieTidyText, readFrontmatter };

// Pure view helpers (relations wheel, mentions, timeline, faction chart), exposed for test/smoke.js.
module.exports.viewHelpers = {
  relationKind: azurRelations.helpers.relationKind,
  findMention: azurMentions.helpers.findMention,
  parseWorldDate: azurTimeline.helpers.parseWorldDate,
  parseRankTable: azurFactions.helpers.parseRankTable,
};

// Pure view helpers for the family and location trees, exposed for test/smoke.js.
module.exports.familyHelpers = azurFamily.helpers;
module.exports.timelineHelpers = azurTimeline.helpers;
module.exports.statsHelpers = azurWorldStats.helpers;
module.exports.boardHelpers = azurBoards.helpers;
module.exports.worldGraphHelpers = azurWorldGraph.helpers;
module.exports.matrixHelpers = azurRelationshipMatrix.helpers;
module.exports.focusHelpers = { parse: azurParseFocus, format: azurFormatFocus, crop: azurCropBox };
module.exports.wantedHelpers = azurWanted.helpers;
module.exports.sessionPrivacyHelpers = sessionPrivacyHelpers;
module.exports.llmHelpers = Object.assign({}, llmEndpoint.helpers, { azurSessionLlm: llmEndpoint.azurSessionLlm, chat: llmEndpoint.chat, testConnection: llmEndpoint.testConnection, sessionTextMayBeSent: llmEndpoint.sessionTextMayBeSent });
module.exports.transcribeHelpers = Object.assign({}, transcribeSetup, transcribeNames, transcribeRun, { azurTranscribe: transcribeUi.azurTranscribe });
module.exports.transcribeUiHelpers = { settings: transcribeUi.azurTranscribeSettings, planModal: transcribeUi.planModal, transcribeModal: transcribeUi.transcribeModal, reviewModal: transcribeUi.reviewModal, uninstallModal: transcribeUi.uninstallModal };
module.exports.sessionHelpers = Object.assign({}, sessionModel, sessionApply);
module.exports.folioHelpers = azurFolio.helpers;
module.exports.locationHelpers = azurLocations.helpers;
module.exports.manuscriptHelpers = azurManuscript.helpers;
module.exports.manuscriptSetup = azurManuscript;
module.exports.dictionaryHelpers = Object.assign({}, azurDictionary.helpers, { defaultSchema: AZUR_DEFAULT_SCHEMA, entrySchema: azurEntrySchema });

module.exports.worldHelpers = {
  graph: azurLoreGraph, graphFor: azurLoreGraphFor, continuityIssues: azurContinuityIssues,
  storyModel: azurStoryModel, atlasPins: azurAtlasPins,
};

// Pure privacy and export helpers, exposed for test/smoke.js.
module.exports.privacyHelpers = {
  canSee: azurCanSee, audienceList: azurAudienceList, audienceHas: azurAudienceHas, normGroups: azurNormGroups, secretAudience: azurSecretAudience,
  stripSecrets: azurStripSecrets, rewriteLinks: azurRewriteLinks, rewriteFrontmatter: azurRewriteFrontmatter, cleanNote: azurCleanNote,
  exportAudience: azurExportAudience, exportCanSee: azurExportCanSee, exportPlan: azurExportPlan, usedTargets: azurUsedTargets,
  filterCanvas: azurFilterCanvas, parseGroups: azurParseGroups, groupsText: azurGroupsText, state: AZUR_PRIVACY, pathVisible: azurPathVisible,
  basesPick: azurBasesPick, basesVerdicts: azurBasesVerdicts,
};

// Pure radio helpers, exposed for test/smoke.js.
module.exports.radioHelpers = {
  radioParseSongs, radioShuffle, radioBuildQueue, radioMakeRng, radioFormatTime,
  radioTruncate, radioExcluded, radioCategory, radioHeight, radioEmbedUrl, radioPublicUrl,
  radioPkceVerifier, radioPkceChallenge, radioSpotifyUri, radioBuildPlayBody, radioParseApiReason,
};

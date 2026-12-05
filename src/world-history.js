"use strict";

const { azurLoreDate, azurLoreDateText, loreDateBefore } = require("./calendar");
const { TFile } = require("obsidian");
const { asText } = require("./record");
const { characterCategory, parseRelationshipPeriod, relationshipRows, validateRelationshipPeriods } = require("./relationship-history");
const { allianceActor } = require("./alliances");
const { DIPLOMACY_CATEGORIES, validateDiplomacyEntry } = require("./diplomacy-entry");
const { azurIsEntryFm, azurIsHistoricalEvent, azurIsLoreLocation, azurLorePathInScope } = require("./world-scope");
const { azurEntryAsOf } = require("./view-controls");

function azurLoreLinkTarget(value) {
  if (typeof value !== "string") return "";
  const link = /^\s*!?\[\[([^\]]+)\]\]\s*$/.exec(value);
  return (link ? link[1].split("|", 1)[0] : value).split("#", 1)[0].trim();
}

function azurLoreGraph(records, resolve) {
  const byPath = new Map(records.map((record) => [record.path, record]));
  const indexes = new Map(), empty = Object.freeze([]);
  function index(key) {
    let result = indexes.get(key);
    if (result) return result;
    const out = new Map(), into = new Map();
    for (const source of records) {
      const raw = source.fm[key];
      if (raw == null) continue;
      const seen = new Set();
      for (const item of Array.isArray(raw) ? raw : [raw]) {
        const target = azurLoreLinkTarget(item);
        if (!target) continue;
        const destination = byPath.get(resolve(target, source.path));
        if (!destination || seen.has(destination.path)) continue;
        seen.add(destination.path);
        if (!out.has(source.path)) out.set(source.path, []);
        if (!into.has(destination.path)) into.set(destination.path, []);
        out.get(source.path).push(destination);
        into.get(destination.path).push(source);
      }
    }
    result = { out, into };
    indexes.set(key, result);
    return result;
  }
  return {
    records, byPath,
    resolve: (target, sourcePath) => byPath.get(resolve(target, sourcePath)),
    outgoing: (path, key) => index(key).out.get(path) || empty,
    incoming: (path, key) => index(key).into.get(path) || empty,
  };
}

function azurLoreGraphFor(plugin, sourceFile = null, year = null) {
  const { vault, metadataCache } = plugin.app;
  const records = [];
  for (const file of vault.getMarkdownFiles()) {
    if (!azurLorePathInScope(plugin, sourceFile, file.path)) continue;
    const fm = metadataCache.getFileCache(file)?.frontmatter;
    if (!fm || !(azurIsEntryFm(fm) || Object.hasOwn(fm, "atlas_image")) || !azurEntryAsOf(fm, year)) continue;
    records.push({ path: file.path, name: file.basename, type: String(fm.type ?? "").trim(),
      category: String(fm.category ?? "").trim(), fm, file });
  }
  return azurLoreGraph(records, (target, sourcePath) => metadataCache.getFirstLinkpathDest(target, sourcePath)?.path);
}

function azurCausalEvents(graph, path, direction, isEvent = azurIsHistoricalEvent) {
  const causes = direction === "causes";
  const found = new Map();
  for (const record of graph.outgoing(path, causes ? "caused_by" : "led_to")) {
    if (isEvent(record)) found.set(record.path, record);
  }
  for (const record of graph.incoming(path, causes ? "led_to" : "caused_by")) {
    if (isEvent(record)) found.set(record.path, record);
  }
  return Array.from(found.values());
}

function azurContinuityIssues(graph) {
  const issues = [], dates = new Map();
  const range = (entry) => {
    if (!dates.has(entry.path)) {
      const start = azurLoreDate(entry.fm.start), end = azurLoreDate(entry.fm.end);
    dates.set(entry.path, { start, end, valid: !start || !end || !loreDateBefore(end, start) });
    }
    return dates.get(entry.path);
  };
  const warn = (code, note, related, message) => issues.push({
    kind: "continuity", code, severity: "warn", note, related, message,
  });
  for (const note of graph.records) {
    if (!characterCategory(note.category || note.fm.category)) continue;
    const rows = relationshipRows(note.fm), periods = rows.map(parseRelationshipPeriod).filter(Boolean);
    if (rows.length !== periods.length) {
      warn("invalid-relationship-period", note, [], `${note.name} has an invalid relationship period in its properties.`);
    }
    const problem = validateRelationshipPeriods(periods, (target) => graph.resolve(target, note.path)?.path || target);
    if (problem) warn("overlapping-relationship-periods", note, [], note.name + " · " + problem);
    for (const period of periods) {
      const other = graph.resolve(azurLoreLinkTarget(period.link), note.path);
      if (other && (other.path === note.path || !characterCategory(other.category || other.fm.category))) {
        warn("invalid-relationship-character", note, [other], note.name + " has a dated relationship that must point to a different character.");
      }
    }
  }
  for (const event of graph.records) {
    if (!azurIsHistoricalEvent(event)) continue;
    const time = range(event);
    if (!time.valid) continue;
    for (const cause of azurCausalEvents(graph, event.path, "causes")) {
      if (cause.path === event.path) {
        warn("event-causes-itself", event, [], `${event.name} is listed as its own cause.`);
      } else {
        const prior = range(cause);
        if (time.start && prior.start && prior.valid && loreDateBefore(time.start, prior.start)) {
          warn("cause-starts-later", event, [cause], `${event.name} starts on ${azurLoreDateText(time.start)}, before its cause ${cause.name} (${azurLoreDateText(prior.start)}).`);
        }
      }
    }
    if (!time.start) continue;
    for (const person of graph.outgoing(event.path, "participants")) {
      if (!/^character$/i.test(person.category)) continue;
      const life = range(person);
      if (!life.valid) continue;
      const last = time.end || (asText(event.fm.end) ? null : time.start);
      if (life.end && loreDateBefore(life.end, time.start)) {
        warn("participant-after-death", event, [person], `${person.name} takes part in ${event.name} (${azurLoreDateText(time.start)}), after their recorded death (${azurLoreDateText(life.end)}).`);
      } else if (life.start && last && loreDateBefore(last, life.start)) {
        warn("participant-before-birth", event, [person], `${person.name} takes part in ${event.name} before their recorded birth (${azurLoreDateText(life.start)}).`);
      }
    }
  }

  // Walk every part_of edge, not just the first parent the location tree displays.
  const done = new Set(), active = new Map(), stack = [];
  const push = (place) => {
    active.set(place.path, stack.length);
    stack.push({ place, parents: graph.outgoing(place.path, "part_of"), next: 0 });
  };
  for (const place of graph.records) {
    if (!azurIsLoreLocation(place) || done.has(place.path)) continue;
    push(place);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      if (frame.next === frame.parents.length) {
        stack.pop();
        active.delete(frame.place.path);
        done.add(frame.place.path);
        continue;
      }
      const parent = frame.parents[frame.next++];
      if (!azurIsLoreLocation(parent) || done.has(parent.path)) continue;
      const start = active.get(parent.path);
      if (start === undefined) {
        push(parent);
      } else {
        const cycle = stack.slice(start).map(({ place: member }) => member);
        const chain = [...cycle, parent].map(({ name }) => name).join(" → ");
        warn("location-cycle", parent, cycle.slice(1), `Circular location hierarchy: ${chain}.`);
      }
    }
  }
  return issues;
}

// Frontmatter field -> CSS class prefix for the open note's view.
const TAG_FIELDS = [
  ["category", "azur-category-"],
  ["status", "azur-status-"],
  ["threat_level", "azur-threat-"],
];
const TAG_PREFIXES = TAG_FIELDS.map(([, prefix]) => prefix);

// Require every party to resolve inside the visible graph before exposing a diplomacy record.
function azurIsStoryEvent(graph, record) {
  if (azurIsHistoricalEvent(record)) return true;
  if (!record || String(record.type).toLowerCase() !== "history") return false;
  const category = DIPLOMACY_CATEGORIES.find((name) => name.toLowerCase() === String(record.category).toLowerCase());
  if (!category) return false;
  const fields = category === "Treaty" ? [] : category === "Faction Transfer"
    ? ["membership_character", "membership_from", "membership_faction"] : ["membership_character", "membership_faction"];
  if (fields.some((key) => (Array.isArray(record.fm[key]) ? record.fm[key].length : record.fm[key] ? 1 : 0) !== 1)) return false;
  return !validateDiplomacyEntry(category, (key) => record.fm[key],
    (raw) => graph.resolve(azurLoreLinkTarget(raw), record.path),
    (party) => party ? allianceActor(party.category, party.fm.faction_type) : "");
}

// Story Threads derives both views from the same path-resolved Lorebook graph.
function azurStoryModel(graph, path) {
  const entry = graph.byPath.get(path) || null;
  const model = {
    kind: "unsupported", entry,
    causes: [], consequences: [], cast: [], factions: [], locations: [], relatedEvents: [],
  };
  if (!entry?.type) return model;

  const unique = (records) => {
    const seen = new Set();
    return records.filter((record) => {
      if (seen.has(record.path)) return false;
      seen.add(record.path);
      return true;
    });
  };
  const isStoryEvent = (record) => azurIsStoryEvent(graph, record);
  if (isStoryEvent(entry)) {
    model.kind = "event";
    model.causes = azurCausalEvents(graph, path, "causes", isStoryEvent).filter((record) => record.path !== path);
    model.consequences = azurCausalEvents(graph, path, "consequences", isStoryEvent).filter((record) => record.path !== path);
    const parties = ["treaty_parties", "membership_character", "membership_from", "membership_faction"].flatMap((key) => graph.outgoing(path, key));
    model.cast = unique([...graph.outgoing(path, "participants"), ...parties.filter((party) => allianceActor(party.category, party.fm.faction_type) === "character")]);
    model.factions = unique([...graph.outgoing(path, "factions_involved"), ...parties.filter((party) => allianceActor(party.category, party.fm.faction_type) === "organization")]);
    model.locations = unique(graph.outgoing(path, "associated_locations"));
  } else {
    model.kind = "entry";
    const incoming = ["participants", "factions_involved", "associated_locations", "caused_by", "led_to", "treaty_parties", "membership_character", "membership_from", "membership_faction"]
      .flatMap((key) => graph.incoming(path, key));
    model.relatedEvents = unique(incoming.filter(isStoryEvent))
      .map((record) => ({ record, ordinal: azurLoreDate(record.fm.start)?.ordinal ?? Infinity }))
      .sort((a, b) => a.ordinal - b.ordinal || a.record.name.localeCompare(b.record.name) || a.record.path.localeCompare(b.record.path))
      .map(({ record }) => record);
  }
  return model;
}

function azurStoryThreads(plugin) {
  const { ItemView, MarkdownView, Keymap, debounce } = require("obsidian");
  const { workspace, vault, metadataCache } = plugin.app;
  const viewType = "azur-story-threads";
  const icon = "git-branch";

  const isMarkdown = (file) => file instanceof TFile && file.extension === "md";
  const activeMarkdown = () => workspace.getActiveViewOfType(MarkdownView);
  const eventDate = (record) => {
    const start = azurLoreDate(record.fm.start), end = azurLoreDate(record.fm.end);
    if (!start) return "Undated";
  return end && end.ordinal !== start.ordinal && !loreDateBefore(end, start) ? `${azurLoreDateText(start)} - ${azurLoreDateText(end)}` : azurLoreDateText(start);
  };

  class StoryThreadsView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = null;
      this.renderSoon = debounce(() => this.render(), 150, true);
    }

    getViewType() { return viewType; }
    getDisplayText() { return "Story threads"; }
    getIcon() { return icon; }
    getState() { return { path: this.file?.path ?? null }; }

    async setState(state, result) {
      await super.setState(state, result);
      if (state?.path) this.setFile(vault.getAbstractFileByPath(state.path));
    }

    async onOpen() {
      this.contentEl.addClass("azur-story-view");
      this.registerEvent(workspace.on("active-leaf-change", (leaf) => this.follow(leaf?.view)));
      this.registerEvent(workspace.on("file-open", () => this.follow(activeMarkdown())));
      this.registerEvent(metadataCache.on("changed", () => this.renderSoon()));
      this.registerEvent(vault.on("rename", () => this.renderSoon()));
      this.registerEvent(vault.on("delete", (file) => {
        if (file === this.file) this.setFile(null);
        else this.renderSoon();
      }));
      if (!this.file && isMarkdown(activeMarkdown()?.file)) this.file = activeMarkdown().file;
      this.render();
    }

    async onClose() {
      this.renderSoon.cancel();
    }

    onLorebookYearChange() { this.render(); }

    follow(view) {
      if (view instanceof MarkdownView) this.setFile(view.file);
    }

    setFile(file) {
      const next = isMarkdown(file) ? file : null;
      if (next === this.file) return;
      this.file = next;
      this.renderSoon.cancel();
      this.render();
    }

    openNote(record, event) {
      const file = vault.getAbstractFileByPath(record.path);
      if (!isMarkdown(file)) return;
      const recent = workspace.getMostRecentLeaf();
      const leaf = !Keymap.isModEvent(event) && recent?.view instanceof MarkdownView ? recent : workspace.getLeaf("tab");
      return leaf.openFile(file, { active: true }).catch((error) => console.error("Lorebook Story threads: open note failed", error));
    }

    addGroup(root, title, records, focused, empty) {
      const section = root.createEl("section", { cls: "azur-story-group" });
      section.createEl("h3", { cls: "azur-story-group-title", text: title });
      if (!records.length) {
        section.createEl("p", { cls: "azur-story-empty", text: empty });
        return null;
      }
      const list = section.createEl("ul", { cls: "azur-story-list" });
      let focusTarget = null;
      for (const record of records) {
        const row = list.createEl("li").createEl("button", {
          cls: "azur-story-link",
          attr: { type: "button", title: record.path, "data-azur-story-group": title, "data-azur-story-path": record.path },
        });
        row.createSpan({ cls: "azur-story-name", text: record.name });
        if (azurIsHistoricalEvent(record) || DIPLOMACY_CATEGORIES.includes(record.category)) row.createSpan({ cls: "azur-story-date", text: eventDate(record) });
        row.addEventListener("click", (event) => this.openNote(record, event));
        if (focused?.azurStoryGroup === title && focused.azurStoryPath === record.path) focusTarget = row;
      }
      return focusTarget;
    }

    render() {
      const root = this.contentEl;
      const active = root.ownerDocument.activeElement;
      const focused = root.contains(active) ? active.dataset : null;
      root.empty();
      const header = root.createEl("header", { cls: "azur-story-head azur-view-bar azur-view-bar-stacked" });
      if (!this.file) {
        header.createEl("h2", { cls: "azur-story-title azur-view-title", text: "No note selected" });
        root.createEl("p", { cls: "azur-story-empty azur-ui-empty", text: "Open a Lorebook note to see its story threads." });
        return;
      }

      const model = azurStoryModel(azurLoreGraphFor(plugin, this.file, plugin.worldYear), this.file.path);
      const label = model.kind === "event" ? "Historical event" : model.entry?.category || model.entry?.type || "Outside Lorebook";
      header.createDiv({ cls: "azur-story-label", text: label });
      header.createEl("h2", { cls: "azur-story-title azur-view-title", text: model.entry?.name ?? this.file.basename });
      if (model.kind === "event") header.createDiv({ cls: "azur-story-date", text: eventDate(model.entry) });

      let focusTarget = null;
      if (model.kind === "unsupported") {
        root.createEl("p", { cls: "azur-story-empty azur-ui-empty", text: "This note isn’t part of the Lorebook. Open an event or a related entry to see its story threads." });
      } else if (model.kind === "entry") {
        focusTarget = this.addGroup(root, "Related events", model.relatedEvents, focused, "No historical events link to this entry yet.");
      } else {
        const groups = [
          ["Causes", model.causes], ["Consequences", model.consequences], ["Cast", model.cast],
          ["Factions", model.factions], ["Locations", model.locations],
        ];
        let hasThreads = false;
        for (const [title, records] of groups) {
          if (!records.length) continue;
          hasThreads = true;
          const row = this.addGroup(root, title, records, focused);
          if (row) focusTarget = row;
        }
        if (!hasThreads) root.createEl("p", { cls: "azur-story-empty azur-ui-empty", text: "No causes, consequences, cast, factions or locations are linked to this event yet." });
      }
      focusTarget?.focus({ preventScroll: true });
    }
  }

  const open = async (file) => {
    try {
      let leaf = workspace.getLeavesOfType(viewType)[0];
      const source = file ?? activeMarkdown()?.file ?? (!leaf ? workspace.getActiveFile() : null);
      if (!leaf) {
        leaf = workspace.getRightLeaf(false) || workspace.getLeaf("tab");
        await leaf.setViewState({ type: viewType, active: false, state: { path: isMarkdown(source) ? source.path : null } });
      }
      await workspace.revealLeaf(leaf);
      if (isMarkdown(source) && leaf.view instanceof StoryThreadsView) leaf.view.setFile(source);
    } catch (error) {
      console.error("Lorebook Story threads: open view failed", error);
    }
  };

  plugin.azurOpenStoryThreads = (file) => {
    if (isMarkdown(file) && azurLorePathInScope(plugin, file, file.path) && azurIsEntryFm(metadataCache.getFileCache(file)?.frontmatter)) return open(file);
  };
  plugin.register(() => { delete plugin.azurOpenStoryThreads; });
  plugin.registerView(viewType, (leaf) => new StoryThreadsView(leaf));
  plugin.addCommand({ id: "open-story-threads", name: "Open story threads", callback: () => open() });
  plugin.registerEvent(workspace.on("file-menu", (menu, file) => {
    if (!isMarkdown(file) || !azurLorePathInScope(plugin, file, file.path) || !azurIsEntryFm(metadataCache.getFileCache(file)?.frontmatter)) return;
    menu.addItem((item) => item.setTitle("Story threads").setIcon(icon).onClick(() => open(file)));
  }));
}

module.exports = {
  TAG_FIELDS,
  TAG_PREFIXES,
  azurContinuityIssues,
  azurLoreGraph,
  azurLoreGraphFor,
  azurLoreLinkTarget,
  azurStoryModel,
  azurStoryThreads,
};

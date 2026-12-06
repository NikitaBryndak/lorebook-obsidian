"use strict";

const { azurCalendar, azurLoreDate, loreDateEnd } = require("./calendar");
const { CFG } = require("./config");
const { azurPathVisible } = require("./privacy-model");
const { azurLoreGraphFor, azurLoreLinkTarget } = require("./world-history");
const { azurIsHistoricalEvent } = require("./world-scope");
const { isCharacterCategory } = require("./shared-focus");
const { azurFoldViewHeader } = require("./view-controls");

const VIEW_TYPE = "azur-calendar";
const MAX_YEAR = 9999;

function monthEntries(records, calendar, year, month) {
  const days = new Map();
  for (const entry of records) {
    const date = azurLoreDate(entry.fm.start, calendar);
    if (date?.month !== month || azurCalendar.dayProblem(calendar, date)) continue;
    const birthday = isCharacterCategory(entry.category);
    if (birthday ? date.year > year : date.year !== year || !azurIsHistoricalEvent(entry)) continue;
    if (azurCalendar.dayProblem(calendar, { year, month, day: date.day })) continue;
    const died = birthday && azurLoreDate(entry.fm.end, calendar);
    if (died && year * 10000 + month * 100 + date.day > loreDateEnd(died)) continue;
    const label = birthday ? (year === date.year ? `${entry.name} is born` : `${entry.name} turns ${year - date.year}`) : entry.name;
    if (!days.has(date.day)) days.set(date.day, []);
    days.get(date.day).push({ entry, label });
  }
  for (const entries of days.values()) entries.sort((a, b) => a.label.localeCompare(b.label));
  return days;
}

function registerCalendar(plugin, renderDateTools) {
  const { ItemView, Notice } = require("obsidian");
  const { app } = plugin;

  class CalendarView extends ItemView {
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Calendar"; }
    getIcon() { return "calendar-range"; }
    getState() { return { ...super.getState?.(), path: this.scopePath, year: this.year, month: this.month }; }
    async setState(state, result) {
      this.scopePath = typeof state?.path === "string" ? state.path : "";
      if (Number.isInteger(state?.year) && state.year >= 0 && state.year <= MAX_YEAR) this.year = state.year;
      if (Number.isInteger(state?.month) && state.month >= 1 && state.month <= 12) this.month = state.month;
      if (super.setState) await super.setState(state, result);
      if (this.grid) this.refresh();
    }
    get scopeFile() { return this.scopePath ? app.vault.getAbstractFileByPath(this.scopePath) : null; }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-calendar");
      const bar = root.createEl("header", { cls: "azur-view-bar azur-cal-bar" });
      bar.createEl("h2", { cls: "azur-view-title", text: "Calendar" });
      const btn = (text, label, fn) => {
        const button = bar.createEl("button", { text, attr: { type: "button", "aria-label": label } });
        button.addEventListener("click", fn);
        return button;
      };
      this.prev = btn("‹", "Previous month", () => this.move(-1));
      this.monthLabel = bar.createSpan({ cls: "azur-cal-month-chip", attr: { "aria-live": "polite" } });
      this.next = btn("›", "Next month", () => this.move(1));
      this.yearInput = bar.createEl("input", { cls: "azur-cal-year", attr: { type: "number", min: "0", max: String(MAX_YEAR), step: "1", "aria-label": "Calendar year" } });
      this.yearInput.addEventListener("change", () => {
        const requested = this.yearInput.valueAsNumber;
        if (Number.isInteger(requested) && requested >= 0 && requested <= MAX_YEAR) this.show(requested, this.month);
        else this.yearInput.value = String(this.year);
      });

      const body = root.createDiv({ cls: "azur-cal-body" });
      const sheet = body.createEl("section", { attr: { "aria-label": "Calendar month" } });
      const heading = sheet.createDiv({ cls: "azur-cal-heading" });
      this.heading = heading.createEl("h3");
      this.era = heading.createSpan();
      this.grid = sheet.createDiv({ cls: "azur-cal-grid" });
      this.hint = sheet.createDiv({ cls: "azur-cal-hint" });
      const calc = body.createEl("aside", { cls: "azur-cal-tools", attr: { "aria-label": "Date calculator" } });
      const tools = calc.createDiv({ cls: "azur-cal-tools-panel" });
      renderDateTools(tools, () => this.scopeFile);
      btn("Date calculator", "Go to date calculator", () => tools.querySelector("input")?.focus()).addClass("azur-cal-jump");
      azurFoldViewHeader(this, plugin, root, bar, { panels: [calc] });

      const queue = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.refresh(), 350); };
      this.registerEvent(app.metadataCache.on("changed", queue));
      this.registerEvent(app.vault.on("delete", queue));
      this.registerEvent(app.vault.on("rename", (file, oldPath) => {
        if (oldPath === this.scopePath) this.scopePath = file.path;
        queue();
      }));
      this.refresh();
    }
    async onClose() { clearTimeout(this.timer); this.grid = null; }
    onLorebookYearChange() {
      const date = azurLoreDate(plugin.worldYear);
      if (date) this.show(date.year, date.month ?? this.month);
    }
    move(amount) {
      const index = this.year * 12 + this.month - 1 + amount;
      if (index >= 0 && index < (MAX_YEAR + 1) * 12) this.show(Math.floor(index / 12), index % 12 + 1);
    }
    show(year, month) {
      this.year = year;
      this.month = month;
      this.renderMonth();
      app.workspace.requestSaveLayout?.();
    }
    refresh() {
      if (!this.grid) return;
      this.records = azurLoreGraphFor(plugin, this.scopeFile).records;
      const seed = azurLoreDate(plugin.worldYear) || azurLoreDate(this.records.find((entry) => entry.path === this.scopePath)?.fm.start);
      this.year ??= seed?.year ?? 1;
      this.month ??= seed?.month ?? 1;
      this.renderMonth();
    }
    renderMonth() {
      if (!this.grid) return;
      const { year, month } = this, calendar = azurCalendar.clean(CFG.calendar);
      const name = CFG.monthsEnabled === false ? `Month ${month}` : CFG.months[month - 1];
      const yearLabel = azurCalendar.eraLabel(calendar, year);
      const weekdays = calendar.weekdays;
      this.monthLabel.setText(`${name} · ${year}`);
      this.heading.setText(name);
      this.era.setText(String(yearLabel));
      this.yearInput.value = String(year);
      this.prev.disabled = year === 0 && month === 1;
      this.next.disabled = year === MAX_YEAR && month === 12;
      this.grid.empty();
      this.grid.style.setProperty("--azur-cal-columns", String(weekdays.length || 6));
      const weekday = azurCalendar.weekdayOf(calendar, { year, month, day: 1 });
      for (const day of weekdays) this.grid.createDiv({ cls: "azur-cal-weekday", text: day });
      for (let i = 0; i < (weekday?.index ?? 0); i++) this.grid.createDiv({ attr: { "aria-hidden": "true" } });
      const entries = monthEntries(this.records, calendar, year, month);
      const length = Math.max(azurCalendar.daysInMonth(calendar, year, month), ...entries.keys());
      for (let day = 1; day <= length; day++) {
        const items = entries.get(day) || [];
        const cell = this.grid.createDiv({ cls: "azur-cal-day" + (items.length ? " has-entries" : "") });
        cell.createDiv({ cls: "azur-cal-day-number", text: String(day) });
        for (const { entry, label } of items) this.renderEntry(cell, entry, label);
      }
      this.hint.setText(weekdays.length ? "" : "Set weekday names in Calendar settings to align days by weekday.");
    }
    renderEntry(cell, entry, label) {
      const button = cell.createEl("button", { cls: "azur-cal-entry", attr: { type: "button" } });
      const link = azurLoreLinkTarget([entry.fm.cover_image].flat(Infinity)[0]);
      const cover = link && app.metadataCache.getFirstLinkpathDest(link, entry.path);
      if (cover) button.createEl("img", { attr: { src: app.vault.getResourcePath(cover), alt: "", loading: "lazy" } });
      button.createSpan({ text: label });
      button.addEventListener("click", (event) => {
        if (!azurPathVisible(entry.path)) return;
        const leaf = app.workspace.getLeaf(event.ctrlKey || event.metaKey);
        (leaf === this.leaf ? app.workspace.getLeaf("tab") : leaf).openFile(entry.file).catch((error) => console.error("Lorebook Calendar: open failed", error));
      });
    }
  }

  plugin.registerView(VIEW_TYPE, (leaf) => new CalendarView(leaf));
  plugin.addCommand({ id: "open-calendar", name: "Open Calendar", callback: async () => {
    const ws = app.workspace;
    try {
      const existing = ws.getLeavesOfType(VIEW_TYPE)[0];
      const leaf = existing || ws.getLeaf("tab");
      if (!existing) await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { path: ws.getActiveFile()?.path || "" } });
      await ws.revealLeaf(leaf);
    } catch (error) { new Notice(`Could not open Calendar: ${error.message}`); }
  } });
}

module.exports = { monthEntries, registerCalendar };

"use strict";

const { azurCalendar, azurLoreDate, azurLoreDateText, LORE_DATE_FORMAT } = require("./calendar");
const { CFG, LOREBOOK_DEFAULT_MONTHS } = require("./config");
const { azurLoreGraphFor } = require("./world-history");
const { azurIsEntryFm } = require("./world-scope");

// ---------- Date calculator ----------
// Three small tools for your calendar: the difference between two dates, a date plus some days, months or
// years, and the age of an entry on a date. The answers are text; no note is written. The pure helpers
// (parseDate and the *Lines functions) are exposed for test/smoke.js.
const azurDateCalculator = (function () {
"use strict";

const plural = (n, word) => `${n} ${word}${Math.abs(n) === 1 ? "" : "s"}`;
function isoText(date) {
  return date.year < 0 || date.year > 9999 ? "" : azurLoreDateText(date);
}

/** { date } for a valid year or full date, { error } otherwise ("" while the text is empty). */
function parseDate(cal, months, text) {
  const raw = String(text == null ? "" : text).trim();
  if (!raw) return { error: "" };
  const parsed = azurLoreDate(raw, cal);
  if (!parsed) return { error: `Use ${LORE_DATE_FORMAT}, for example 0853 or 0853-09-19.` };
  const { ordinal, ...date } = parsed;
  const problem = azurCalendar.dayProblem(cal, date);
  const name = (Array.isArray(months) && months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS)[date.month - 1];
  if (problem) {
    return { error: problem.code === "leap-day"
      ? `${date.day} ${name} is a leap day, and year ${date.year} is not a leap year.`
      : `${name} has only ${problem.length} days in year ${date.year}.` };
  }
  return { date };
}

/** A whole number from text (a leading + or - is fine), or null. */
function parseAmount(text) {
  const raw = String(text == null ? "" : text).trim();
  return /^[+-]?\d{1,9}$/.test(raw) ? Number(raw) : null;
}

const show = (cal, months, date) => azurCalendar.formatDate(cal, months, date);

/** Lines for "Difference between two dates". */
function differenceLines(cal, months, a, b) {
  const heading = `${show(cal, months, a)} to ${show(cal, months, b)}`;
  if (a.month === undefined || b.month === undefined) {
    const years = b.year - a.year;
    return [heading, `About ${plural(Math.abs(years), "year")}` + (years < 0 ? " (the second date is earlier)" : "")];
  }
  const n = azurCalendar.diffDays(cal, a, b);
  const earlier = n < 0;
  const span = earlier ? azurCalendar.age(cal, b, a) : azurCalendar.age(cal, a, b);
  return [
    heading,
    plural(Math.abs(n), "day") + (earlier ? " (the second date is earlier)" : ""),
    `${plural(span.years, "year")}, ${plural(span.months, "month")}, ${plural(span.days, "day")}`,
  ];
}

const UNITS = { days: "day", months: "month", years: "year" };

/** Lines for "Add to a date": amount may be negative; unit is days, months or years. */
function addLines(cal, months, date, amount, unit) {
  const word = UNITS[unit];
  if (!word) return [];
  const fn = unit === "days" ? azurCalendar.addDays : unit === "months" ? azurCalendar.addMonths : azurCalendar.addYears;
  if (date.month === undefined && unit !== "years") {
    if (amount === 0 || (unit === "months" && amount % 12 === 0)) {
      return addLines(cal, months, date, unit === "months" ? amount / 12 : 0, "years");
    }
    const first = fn(cal, { year: date.year, month: 1, day: 1 }, amount);
    const last = fn(cal, { year: date.year, month: 12, day: azurCalendar.daysInMonth(cal, date.year, 12) }, amount);
    if (!first || !last) return ["That is too far away to work out."];
    return [`Possible dates run from ${show(cal, months, first)} to ${show(cal, months, last)}.`];
  }
  const result = fn(cal, date, amount);
  if (!result) return ["That is too far away to work out."];
  const lines = [
    `${plural(Math.abs(amount), word)} ${amount < 0 ? "before" : "after"} ${show(cal, months, date)}`,
    show(cal, months, result),
  ];
  const iso = isoText(result);
  lines.push(iso ? `As a property: ${iso}` : "Date properties accept years from 0000 to 9999.");
  if (unit !== "days" && result.day !== date.day) lines.push(`Day ${date.day} is cut back to ${result.day}, the end of that month.`);
  return lines;
}

/** Lines for "Age on a date". birth is the entry's start date. */
function ageLines(cal, months, name, birth, on) {
  if (birth.month === undefined || on.month === undefined) {
    const years = on.year - birth.year;
    return years < 0 ? [`${show(cal, months, on)} is before the start of ${name}.`] :
      [`${name}, from ${show(cal, months, birth)}`, `On ${show(cal, months, on)}: about ${plural(years, "year")}`];
  }
  const span = azurCalendar.age(cal, birth, on);
  if (!span) return [`${show(cal, months, on)} is before the start of ${name}.`];
  const total = azurCalendar.diffDays(cal, birth, on);
  return [
    `${name}, from ${show(cal, months, birth)}`,
    `On ${show(cal, months, on)}: ${plural(span.years, "year")}, ${plural(span.months, "month")}, ${plural(span.days, "day")}`,
    `${plural(total, "day")} in all`,
  ];
}

function azurDateCalculator(plugin) {
  const obsidian = require("obsidian");

  class EntryPicker extends obsidian.FuzzySuggestModal {
    constructor(app, items, onChoose) {
      super(app);
      this.items = items;
      this.onChoose = onChoose;
      this.setPlaceholder("Choose an entry that has a start date");
    }
    getItems() { return this.items; }
    getItemText(item) { return `${item.name} ${item.category} ${item.startText}`; }
    renderSuggestion({ item }, el) {
      el.createDiv({ text: item.name });
      el.createEl("small", { text: [item.category, item.startText].filter(Boolean).join(", ") });
    }
    onChooseItem(item) { this.onChoose(item); }
  }

  // Every entry with a readable start date, by name.
  const datedEntries = (file) => {
    const graph = azurLoreGraphFor(plugin, file);
    return graph.records
      .filter((r) => azurIsEntryFm(r.fm) && azurLoreDate(r.fm.start))
      .map((r) => {
        const d = azurLoreDate(r.fm.start);
        return { name: r.name, category: r.category, startText: azurLoreDateText(d), date: d };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  function renderDateTools(contentEl, scopeFile) {
    contentEl.addClass("azur-datecalc");
    const v2 = contentEl.ownerDocument?.documentElement.classList.contains("lorebook-v2") ?? document.documentElement.classList.contains("lorebook-v2");
    const cal = () => CFG.calendar;
    const months = () => CFG.months;

    if (!cal() || !cal().monthDays) {
      contentEl.createDiv({ cls: "azur-datecalc-note", text: "No month lengths are set in the Calendar settings, so every month counts as 30 days here." });
    }

    const tool = (title) => {
      const box = contentEl.createDiv({ cls: "azur-datecalc-tool" });
      box.createEl("h4", { cls: "azur-datecalc-title", text: title });
      return box;
    };
    const input = (box, label, placeholder, extra) => {
      const row = box.createDiv({ cls: "azur-datecalc-field" });
      row.createEl("label", { text: label });
      return row.createEl("input", { cls: "azur-datecalc-input", attr: Object.assign({
        type: "text", placeholder: placeholder || LORE_DATE_FORMAT, "aria-label": label, autocomplete: "off", spellcheck: "false",
      }, extra || {}) });
    };
    const resultBox = (box) => box.createDiv({ cls: "azur-datecalc-result", attr: { "aria-live": "polite" } });
    const say = (el, lines, isError) => {
      el.empty();
      el.toggleClass("is-error", !!isError);
      for (const line of lines) el.createDiv({ text: line });
    };
    // When one of the parsed dates is empty or wrong, say so (nothing while it is merely empty) and return true.
    const settle = (el, parsed) => {
      const bad = parsed.find((p) => p.error !== undefined);
      if (!bad) return false;
      say(el, bad.error ? [bad.error] : [], !!bad.error);
      return true;
    };

    // (a) difference between two dates
    const diff = tool("Difference between two dates");
    const diffA = input(diff, "From");
    const diffB = input(diff, "To");
    const diffOut = resultBox(diff);
    const updateDiff = () => {
      const parsed = [parseDate(cal(), months(), diffA.value), parseDate(cal(), months(), diffB.value)];
      if (settle(diffOut, parsed)) return;
      say(diffOut, differenceLines(cal(), months(), parsed[0].date, parsed[1].date));
    };
    diffA.addEventListener("input", updateDiff);
    diffB.addEventListener("input", updateDiff);

    // (b) add to a date
    const add = tool("Add to a date");
    const addDate = input(add, "Date");
    const addAmount = input(add, "Add", "for example 90, or -3", { inputmode: "numeric" });
    const unitRow = add.createDiv({ cls: "azur-datecalc-field" });
    unitRow.createEl("label", { text: "Unit" });
    const unit = unitRow.createEl("select", { cls: "dropdown azur-datecalc-input", attr: { "aria-label": "Unit" } });
    for (const u of Object.keys(UNITS)) unit.createEl("option", { value: u, text: u });
    const addOut = resultBox(add);
    const updateAdd = () => {
      const parsed = parseDate(cal(), months(), addDate.value);
      if (settle(addOut, [parsed])) return;
      const raw = addAmount.value.trim();
      if (!raw) { say(addOut, []); return; }
      const amount = parseAmount(raw);
      if (amount === null) { say(addOut, ["Write the amount as a whole number."], true); return; }
      say(addOut, addLines(cal(), months(), parsed.date, amount, unit.value));
    };
    addDate.addEventListener("input", updateAdd);
    addAmount.addEventListener("input", updateAdd);
    unit.addEventListener("change", updateAdd);

    // (c) age of an entry on a date
    const ageBox = tool("Age on a date");
    let chosen = null;
    const pickRow = ageBox.createDiv({ cls: "azur-datecalc-field" });
    pickRow.createEl("label", { text: "Entry" });
    const pick = pickRow.createEl("button", { cls: "azur-datecalc-pick", text: "Choose an entry…", attr: { type: "button" } });
    const ageOn = input(ageBox, "On");
    const ageOut = resultBox(ageBox);
    const updateAge = () => {
      if (!chosen) { say(ageOut, ["Choose an entry that has a start date."]); return; }
      const parsed = parseDate(cal(), months(), ageOn.value);
      if (settle(ageOut, [parsed])) return;
      say(ageOut, ageLines(cal(), months(), chosen.name, chosen.date, parsed.date));
    };
    pick.addEventListener("click", () => {
      const items = datedEntries(scopeFile());
      if (!items.length) { new obsidian.Notice("No entry has a valid start date yet."); return; }
      new EntryPicker(plugin.app, items, (item) => {
        chosen = item;
        pick.setText(`${item.name} (${item.startText})`);
        updateAge();
      }).open();
    });
    ageOn.addEventListener("input", updateAge);
    updateAge();
    if (v2) contentEl.insertBefore(ageBox, add);
    // Lorebook v2 lists the months of the calendar under the tools, as the board does.
    const names = (months() || []).filter(Boolean);
    if (CFG.monthsEnabled !== false && names.length && v2) {
      const box = contentEl.createDiv({ cls: "azur-datecalc-months" });
      box.createDiv({ cls: "azur-datecalc-months-label", text: "Your months" });
      box.createDiv({ cls: "azur-datecalc-months-list", text: names.join(" · ") });
    }
  }

  class DateCalculatorModal extends obsidian.Modal {
    onOpen() {
      this.setTitle("Date calculator");
      this.modalEl.addClass("azur-datecalc-modal");
      renderDateTools(this.contentEl, () => plugin.app.workspace.getActiveFile());
    }
    onClose() { this.contentEl.empty(); }
  }

  plugin.addCommand({ id: "date-calculator", name: "Date calculator", callback: () => new DateCalculatorModal(plugin.app).open() });
  require("./calendar-view").registerCalendar(plugin, renderDateTools);
}
azurDateCalculator.helpers = { parseDate, parseAmount, differenceLines, addLines, ageLines, isoText };
return azurDateCalculator;
})();

module.exports = {
  azurDateCalculator,
};

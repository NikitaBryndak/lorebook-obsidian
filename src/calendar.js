"use strict";

const { CFG, LOREBOOK_DEFAULT_MONTHS } = require("./config");

const LORE_DATE_FORMAT = "YYYY or YYYY-MM-DD";
const LORE_DATE_TOKEN = String.raw`\d{1,4}(?:-\d{2}-\d{2})?`;
const LORE_DATE_RE = new RegExp(`^(${LORE_DATE_TOKEN})$`);

// Read the fictional date components without applying Gregorian month lengths.
function azurLoreDate(value, calendar = CFG.calendar) {
  if (Array.isArray(value)) value = value[0];
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null;
    value = value.toISOString().slice(0, 10);
  }
  const match = LORE_DATE_RE.exec(String(value ?? "").trim());
  if (!match) return null;
  const [year, month, day] = match[1].split("-").map(Number);
  if (month === undefined) return { year, ordinal: year * 10000 };
  if (month < 1 || month > 12 || day < 1 || day > azurCalendar.maxDay(calendar)) return null;
  return { year, month, day, ordinal: year * 10000 + month * 100 + day };
}

function azurLoreDateText(date) {
  const year = String(date.year).padStart(4, "0");
  return date.month === undefined ? year : [year, date.month, date.day].map((n) => String(n).padStart(2, "0")).join("-");
}

// Ordinals order entries. A year without a month or day spans the entire year for comparisons.
function loreDateEnd(date) {
  return date.month === undefined ? date.ordinal + 9999 : date.ordinal;
}

function loreDateBefore(a, b) {
  return loreDateEnd(a) < b.ordinal;
}

function validLoreDate(value, calendar = CFG.calendar) {
  const date = azurLoreDate(value, calendar);
  return date && !azurCalendar.dayProblem(calendar, date) ? date : null;
}

// Existing range properties expose years as numbers. Full dates use their canonical text.
function loreDateValue(value) {
  const date = azurLoreDate(value);
  return !date ? null : date.month === undefined ? date.year : azurLoreDateText(date);
}

function loreDateValueText(value) {
  const date = azurLoreDate(value);
  return date ? azurLoreDateText(date) : "";
}

function loreRangeStart(value) {
  return azurLoreDate(value)?.ordinal ?? -Infinity;
}

function loreRangeEnd(value) {
  const date = azurLoreDate(value);
  return date ? loreDateEnd(date) : Infinity;
}

function loreRangeOverlaps(period, from, to = from) {
  return loreRangeStart(period.from) <= loreRangeEnd(to) && loreRangeEnd(period.to) >= loreRangeStart(from);
}

// ===== calendar and eras =====
// An optional in-world calendar: weekday names, month lengths, a leap rule and eras. Pure helpers, no Obsidian.
// With nothing configured every helper behaves as before: no weekday, no era, any day 1-31, and the plain
// "D Month (MM), Y" text. A date has a year and, at day precision, a month and day.
// Day numbers count days from year 1, month 1, day 1 (which is day 0). The leap rule only applies to years
// above zero; years zero and below use the plain month lengths. While no month lengths are set, arithmetic
// assumes 30 days a month (the date text and the audit still accept any day 1-31).
const azurCalendar = (function () {
  const PLAIN_MONTH = 30, MAX_DAY = 99, MAX_WEEKDAYS = 30, MAX_ERAS = 40, MAX_YEAR = 1e7;
  const cleaned = new WeakSet();
  let plain = null;

  const toInt = (v) => {
    if (typeof v === "string" && /^\s*[+-]?\d+\s*$/.test(v)) v = Number(v);
    return typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= MAX_YEAR ? v : null;
  };
  const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
  const defaultLeap = () => ({ every: 0, month: 1, extraDays: 1 });

  // Each check returns { value, problem }: the usable value (or the default) and a short reason when the input is bad.
  function checkWeekdays(raw) {
    if (raw == null || raw === "") return { value: [], problem: "" };
    if (!Array.isArray(raw)) return { value: [], problem: "Weekday names must be a list." };
    const names = raw.map(text).filter(Boolean);
    if (names.length > MAX_WEEKDAYS) return { value: [], problem: `Use at most ${MAX_WEEKDAYS} weekday names.` };
    return { value: names, problem: "" };
  }

  function checkMonthDays(raw) {
    if (raw == null || raw === "" || (Array.isArray(raw) && !raw.length)) return { value: null, problem: "" };
    const bad = { value: null, problem: `Days per month need exactly 12 whole numbers from 1 to ${MAX_DAY}.` };
    if (!Array.isArray(raw) || raw.length !== 12) return bad;
    const days = raw.map(toInt);
    if (days.some((d) => d === null || d < 1 || d > MAX_DAY)) return bad;
    return { value: days, problem: "" };
  }

  function checkLeap(raw, monthDays) {
    if (raw == null) return { value: defaultLeap(), problem: "" };
    const bad = (problem) => ({ value: defaultLeap(), problem });
    if (typeof raw !== "object" || Array.isArray(raw)) return bad("The leap rule is not valid.");
    const every = raw.every == null || raw.every === "" ? 0 : toInt(raw.every);
    if (every === null || every < 0) return bad("A leap year comes every N years: use a whole number, or 0 for none.");
    if (every === 0) return { value: defaultLeap(), problem: "" };
    const month = raw.month == null || raw.month === "" ? 1 : toInt(raw.month);
    if (month === null || month < 1 || month > 12) return bad("The leap month must be a number from 1 to 12.");
    const extraDays = raw.extraDays == null || raw.extraDays === "" ? 1 : toInt(raw.extraDays);
    if (extraDays === null || extraDays < 1 || extraDays > MAX_DAY) return bad("Extra days must be a whole number of at least 1.");
    const base = monthDays ? monthDays[month - 1] : PLAIN_MONTH;
    if (base + extraDays > MAX_DAY) return bad(`A month cannot be longer than ${MAX_DAY} days.`);
    return { value: { every, month, extraDays }, problem: "" };
  }

  // Bad items are dropped from the value; the problem names the first one.
  function checkEras(raw) {
    if (raw == null || raw === "") return { value: [], problem: "" };
    if (!Array.isArray(raw)) return { value: [], problem: "Eras must be a list." };
    let problem = "";
    const eras = [];
    raw.forEach((item, i) => {
      const o = item && typeof item === "object" && !Array.isArray(item) ? item : null;
      const name = o ? text(o.name) : "";
      const start = o ? toInt(o.start) : null;
      if (!name || start === null) { problem = problem || `Era ${i + 1} needs a name and a whole start year.`; return; }
      if (eras.some((e) => e.start === start)) { problem = problem || `Two eras start in year ${start}.`; return; }
      eras.push({ name, short: text(o.short) || name, start });
    });
    if (eras.length > MAX_ERAS) return { value: eras.slice(0, MAX_ERAS), problem: `Use at most ${MAX_ERAS} eras.` };
    eras.sort((a, b) => a.start - b.start);
    return { value: eras, problem };
  }

  function checkFirstWeekday(raw, weekdays) {
    if (!weekdays.length || raw == null || raw === "") return { value: 0, problem: "" };
    const n = toInt(raw);
    if (n === null || n < 0 || n >= weekdays.length) return { value: 0, problem: "Choose one of the weekdays." };
    return { value: n, problem: "" };
  }

  /** Any value in, a complete and valid calendar out. Missing or bad parts fall back to "nothing configured". */
  function cleanCalendar(raw) {
    const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const weekdays = checkWeekdays(r.weekdays).value;
    const monthDays = checkMonthDays(r.monthDays).value;
    const cal = {
      weekdays,
      monthDays,
      leap: checkLeap(r.leap, monthDays).value,
      eras: checkEras(r.eras).value,
      firstWeekday: checkFirstWeekday(r.firstWeekday, weekdays).value,
    };
    cleaned.add(cal);
    return cal;
  }

  // Every helper accepts a raw or missing calendar too.
  function norm(cal) {
    if (cal && cleaned.has(cal)) return cal;
    if (cal == null) return plain || (plain = cleanCalendar(null));
    return cleanCalendar(cal);
  }

  const validMonth = (m) => Number.isInteger(m) && m >= 1 && m <= 12;
  const validDate = (d) => !!d && Number.isInteger(d.year) && validMonth(d.month) && Number.isInteger(d.day) && d.day >= 1;
  const baseLength = (c, month) => (c.monthDays ? c.monthDays[month - 1] : PLAIN_MONTH);
  const baseYear = (c) => { let n = 0; for (let m = 1; m <= 12; m++) n += baseLength(c, m); return n; };

  function isLeapYear(cal, year) {
    const c = norm(cal);
    return c.leap.every > 0 && Number.isInteger(year) && year > 0 && year % c.leap.every === 0;
  }

  function daysInMonth(cal, year, month) {
    const c = norm(cal);
    if (!validMonth(month)) return 0;
    return baseLength(c, month) + (month === c.leap.month && isLeapYear(c, year) ? c.leap.extraDays : 0);
  }

  function daysInYear(cal, year) {
    const c = norm(cal);
    return baseYear(c) + (isLeapYear(c, year) ? c.leap.extraDays : 0);
  }

  // Days from the start of year 1 to the start of `year` (negative before year 1). Closed form: leap years are the
  // multiples of `every` among 1..year-1, and years of zero and below are never leap.
  function daysBeforeYear(c, year) {
    const yb = baseYear(c);
    if (year >= 1) return (year - 1) * yb + (c.leap.every > 0 ? c.leap.extraDays * Math.floor((year - 1) / c.leap.every) : 0);
    return -(1 - year) * yb;
  }

  /** Whole days from 1/1/1 to the date (day 0 is year 1, month 1, day 1). null for an unusable date. */
  function toDayNumber(cal, date) {
    const c = norm(cal);
    if (!validDate(date)) return null;
    let n = daysBeforeYear(c, date.year);
    for (let m = 1; m < date.month; m++) n += daysInMonth(c, date.year, m);
    return n + date.day - 1;
  }

  /** The inverse of toDayNumber: { year, month, day }, or null when n is not a whole number. */
  function fromDayNumber(cal, n) {
    const c = norm(cal);
    if (!Number.isSafeInteger(n)) return null;
    const yb = baseYear(c);
    const average = yb + (c.leap.every > 0 ? c.leap.extraDays / c.leap.every : 0);
    let year = Math.floor(n / (n < 0 ? yb : average)) + 1;
    while (daysBeforeYear(c, year) > n) year--;
    while (daysBeforeYear(c, year + 1) <= n) year++;
    let rest = n - daysBeforeYear(c, year);
    for (let month = 1; month <= 12; month++) {
      const length = daysInMonth(c, year, month);
      if (rest < length) return { year, month, day: rest + 1 };
      rest -= length;
    }
    return null;
  }

  /** { index, name } of the weekday, or null when the calendar has no weekdays (or the date is unusable). */
  function weekdayOf(cal, date) {
    const c = norm(cal);
    const w = c.weekdays.length;
    const n = w ? toDayNumber(c, date) : null;
    if (n === null) return null;
    const index = (((c.firstWeekday + n) % w) + w) % w;
    return { index, name: c.weekdays[index] };
  }

  function addDays(cal, date, n) {
    const dn = toDayNumber(cal, date);
    return dn === null || !Number.isSafeInteger(n) ? null : fromDayNumber(cal, dn + n);
  }

  // Months and years keep the day, cut back to the length of the month they land in (31 Veresen + 1 month -> 30 Listopad).
  function addMonths(cal, date, n) {
    const c = norm(cal);
    if (!validDate(date) || !Number.isSafeInteger(n)) return null;
    const total = date.year * 12 + (date.month - 1) + n;
    const year = Math.floor(total / 12), month = total - year * 12 + 1;
    return { year, month, day: Math.min(date.day, daysInMonth(c, year, month)) };
  }

  function addYears(cal, date, n) {
    const c = norm(cal);
    if (!Number.isSafeInteger(date?.year) || !Number.isSafeInteger(n) || !Number.isSafeInteger(date.year + n)) return null;
    const year = date.year + n;
    if (date.month === undefined && date.day === undefined) return { year };
    if (!validDate(date)) return null;
    return { year, month: date.month, day: Math.min(date.day, daysInMonth(c, year, date.month)) };
  }

  /** Days from a to b: positive when b is later. null for an unusable date. */
  function diffDays(cal, a, b) {
    const x = toDayNumber(cal, a), y = toDayNumber(cal, b);
    return x === null || y === null ? null : y - x;
  }

  /** Whole years, months and days from `birth` to `on`, with the calendar's own month lengths. null when `on` is earlier. */
  function age(cal, birth, on) {
    const c = norm(cal);
    const from = toDayNumber(c, birth), to = toDayNumber(c, on);
    if (from === null || to === null || to < from) return null;
    let k = (on.year - birth.year) * 12 + (on.month - birth.month);
    if (toDayNumber(c, addMonths(c, birth, k)) > to) k--;
    const years = Math.floor(k / 12);
    return { years, months: k - years * 12, days: to - toDayNumber(c, addMonths(c, birth, k)) };
  }

  /** The era a year falls in: { name, short, start, yearInEra } (the era's first year is year 1 of it), or null before the first era. */
  function eraOf(cal, year) {
    const c = norm(cal);
    let found = null;
    for (const era of c.eras) if (era.start <= year) found = era;
    return found ? { name: found.name, short: found.short, start: found.start, yearInEra: year - found.start + 1 } : null;
  }

  /** "853 AS" with an era; the plain year without one. */
  function eraLabel(cal, year) {
    const era = eraOf(cal, year);
    return era ? `${era.yearInEra} ${era.short}` : String(year);
  }

  /** The pieces of the date text: { weekday, day, month, mm, year }. opts: { weekday: false } or { era: false } leave a part out. */
  function formatDateParts(cal, months, date, opts) {
    const c = norm(cal);
    const names = Array.isArray(months) && months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS;
    const o = opts || {};
    const weekday = o.weekday === false ? null : weekdayOf(c, date);
    return {
      weekday: weekday ? weekday.name : "",
      day: date.day,
      month: names[date.month - 1],
      mm: date.month === undefined ? "" : String(date.month).padStart(2, "0"),
      year: o.era === false ? String(date.year) : eraLabel(c, date.year),
    };
  }

  /** "Quintday, 19 Veresen (09), 853 AS". With nothing configured: "19 Veresen (09), 853", the text used until now. */
  function formatDate(cal, months, date, opts) {
    const p = formatDateParts(cal, months, date, opts);
    return p.day === undefined ? p.year : `${p.weekday ? p.weekday + ", " : ""}${p.day} ${p.month} (${p.mm}), ${p.year}`;
  }

  /**
   * What is wrong with the day of a date, or null. Only checks when month lengths are configured.
   * { code: "past-end", length } or { code: "leap-day", every } (a leap day in a year that is not a leap year).
   */
  function dayProblem(cal, date) {
    const c = norm(cal);
    if (!c.monthDays || !validDate(date)) return null;
    const length = daysInMonth(c, date.year, date.month);
    if (date.day <= length) return null;
    if (c.leap.every > 0 && date.month === c.leap.month && !isLeapYear(c, date.year) && date.day <= length + c.leap.extraDays) {
      return { code: "leap-day", every: c.leap.every, length };
    }
    return { code: "past-end", length };
  }

  /** The longest day a date may have: 31 while no month lengths are set, else the longest month (at least 31). */
  function maxDay(cal) {
    const c = norm(cal);
    if (!c.monthDays) return 31;
    let longest = 31;
    for (let m = 1; m <= 12; m++) longest = Math.max(longest, baseLength(c, m) + (m === c.leap.month && c.leap.every > 0 ? c.leap.extraDays : 0));
    return longest;
  }

  // Settings text <-> calendar parts. Each parser returns { value, problem }.
  const parseWeekdaysText = (s) => checkWeekdays(String(s == null ? "" : s).split(",").map((v) => v.trim()).filter(Boolean));
  const parseMonthDaysText = (s) => checkMonthDays(String(s == null ? "" : s).split(/[\s,;]+/).filter(Boolean));
  function parseErasText(s) {
    const eras = [];
    let problem = "";
    String(s == null ? "" : s).split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const parts = line.split("|").map((p) => p.trim());
      const start = toInt(parts[parts.length - 1]);
      if (parts.length < 2 || parts.length > 3 || !parts[0] || start === null) {
        problem = problem || `Line ${i + 1}: write Name | short | start year, for example Age of Sails | AS | 1.`;
        return;
      }
      eras.push({ name: parts[0], short: parts.length === 3 ? parts[1] : "", start });
    });
    const checked = checkEras(eras);
    return { value: checked.value, problem: problem || checked.problem };
  }
  const weekdaysText = (cal) => norm(cal).weekdays.join(", ");
  const monthDaysText = (cal) => (norm(cal).monthDays || []).join(", ");
  const erasText = (cal) => norm(cal).eras.map((e) => `${e.name} | ${e.short} | ${e.start}`).join("\n");

  return {
    clean: cleanCalendar, cleanCalendar, checkLeap, checkFirstWeekday, isLeapYear, daysInMonth, daysInYear, toDayNumber, fromDayNumber,
    weekdayOf, addDays, addMonths, addYears, diffDays, age, eraOf, eraLabel, formatDate, formatDateParts, dayProblem, maxDay,
    parseWeekdaysText, parseMonthDaysText, parseErasText, weekdaysText, monthDaysText, erasText,
  };
})();

/** Audit messages for the start and end of a note whose day does not exist in the configured calendar. Empty unless month lengths are set. */
function azurAuditCalendarDays(fm, keys = ["start", "end"]) {
  const out = [];
  if (!CFG.calendar || !CFG.calendar.monthDays || !fm) return out;
  for (const key of keys) {
    const date = azurLoreDate(fm[key]);
    const problem = date && azurCalendar.dayProblem(CFG.calendar, date);
    if (!problem) continue;
    const month = CFG.months[date.month - 1];
    out.push(problem.code === "leap-day"
      ? `${key}: invalid leap day, ${date.day} ${month} in year ${date.year}, but year ${date.year} is not a leap year (one comes every ${problem.every} years).`
      : `${key}: day ${date.day} is past the end of ${month} in year ${date.year}, which has ${problem.length} days.`);
  }
  return out;
}

module.exports = {
  azurAuditCalendarDays,
  azurCalendar,
  azurLoreDate,
  azurLoreDateText,
  LORE_DATE_FORMAT,
  LORE_DATE_TOKEN,
  loreDateBefore,
  loreDateEnd,
  loreDateValue,
  loreDateValueText,
  loreRangeEnd,
  loreRangeOverlaps,
  loreRangeStart,
  validLoreDate,
};

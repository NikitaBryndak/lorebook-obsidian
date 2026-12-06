"use strict";

const { azurCalendar, azurLoreDate, LORE_DATE_FORMAT, loreDateBefore, loreDateEnd, loreDateValue, loreRangeEnd, loreRangeStart } = require("./calendar");
const { CFG } = require("./config");
const { CHARACTER_RELATIONSHIPS, RELATIONSHIP_PERIODS, membershipLinks } = require("./relationship-history");
const { azurBroadcastFocus, azurFocusLink, azurLinkedFocus, azurMotionOn } = require("./focus-link");
const { isCharacterCategory } = require("./shared-focus");
const { azurDateFilterValue, azurFilterToggle, azurFoldViewHeader, azurIsTouch, azurPinch, azurYearInputs } = require("./view-controls");
const { azurLoreLinkTarget } = require("./world-history");
const { azurIsEntryFm, azurLorePathInScope, azurScope } = require("./world-scope");
const { chronicleWithPlots } = require("./plot-chronicle");

const azurTimeline = (function () {
"use strict";
// Lorebook Timeline module. Pure helpers are exported for tests; obsidian is required inside functions only.

const VIEW_TYPE = "azur-timeline";
const ROW_H = 26, BAR_H = 22, LABEL_W = 120, AXIS_H = 30, POINT = 10, MARGIN = 400, LANE_PAD = 6;
// Lorebook v2 draws the chart as the boards do: a wider gutter, a heading row for each lane, taller rows.
const V2_GUTTER = 180, V2_ROW = 30, V2_HEAD = 30, V2_ERA = 40;
const V2_LANE_COLOURS = ["kin", "friend", "teach", "member", "enemy", "rival", "heart"];
const isV2 = () => typeof document !== "undefined" && document.documentElement.classList.contains("lorebook-v2");
const BORN_WORD = { Born: "b.", Founded: "f.", Start: "s.", Date: "" };

// ---------- pure helpers ----------

function parseWorldDate(str, end = false) {
  const date = azurLoreDate(str);
  if (!date) return null;
  const { year, month, day } = date;
  if (month === undefined) return { ...date, t: end ? year + 1 : year };
  const cal = CFG.calendar;
  const fraction = cal?.monthDays
    ? (azurCalendar.toDayNumber(cal, date) - azurCalendar.toDayNumber(cal, { year, month: 1, day: 1 })) / azurCalendar.daysInYear(cal, year)
    : (month - 1) / 12 + (day - 1) / 365;
  return { ...date, t: year + fraction };
}

// With a calendar (the third argument) the year is shown as its era label, such as "853 AS"; without one it is the plain year.
function formatWorldDate(d, months, calendar) {
  return d ? azurCalendar.formatDate(calendar, months, d, { weekday: false }) : "";
}

function flatList(v) {
  if (v == null) return [];
  return (Array.isArray(v) ? v.flat(Infinity) : [v]).filter((x) => x != null);
}


// Resolve note links by canonical path and retain unmatched names for filtering.
function linkSet(fm, sourcePath, resolvePath) {
  const out = new Set();
  for (const v of Object.values(fm || {})) {
    for (const x of flatList(v)) {
      const re = /\[\[([^\]|#]+)/g;
      let m;
      const str = String(x);
      while ((m = re.exec(str)) !== null) {
        const target = m[1].trim();
        out.add(resolvePath(target, sourcePath) || target.toLowerCase());
      }
    }
  }
  return out;
}

// The names that some properties point at, as labels for lanes: the note's name when a link resolves, otherwise the
// text of the link, once each however often it is written.
function linkLabels(fm, keys, sourcePath, resolvePath) {
  const out = [], seen = new Set();
  const add = (target) => {
    const path = resolvePath ? resolvePath(target, sourcePath) : undefined;
    const label = (path ? String(path).split("/").pop().replace(/\.md$/i, "") : target).trim();
    if (label && !seen.has(label.toLowerCase())) { seen.add(label.toLowerCase()); out.push(label); }
  };
  for (const key of keys) {
    for (const x of flatList(key === "members" ? membershipLinks(fm) : fm?.[key])) {
      const str = String(x), re = /\[\[([^\]|#]+)/g;
      let m, found = false;
      while ((m = re.exec(str)) !== null) { found = true; add(m[1].trim()); }
      if (!found && str.trim()) add(str.trim());
    }
  }
  return out;
}
const PLACE_KEYS = ["associated_locations", "part_of"];
// Which factions an entry belongs to or acts for. `members` names the factions of anyone but a faction, whose
// members are its people; a faction is placed by its parent factions.
const factionKeys = (category) => ["factions_involved", "parent_factions", "governing_faction"].concat(/^(Faction|House)$/i.test(category) ? [] : ["members"]);

// ---------- lanes: the chart split into bands ----------
// assignLanes(items, mode) -> [{ label, items }]. mode is "none" (one lane, "All entries"), "category", "place" (an
// item's `places`) or "faction" (its `factions`). An item with several values is in each of those lanes, once per
// lane. Lanes come in order of how many items they hold, most first, then by name (case blind, then letter by letter, so
// the order never depends on the order of the notes); the last lane is "Other" for the items with no value, whatever its
// size. Inside a lane the items keep the order they came in. Nothing in, nothing out: no items give no lanes.
const LANE_MODES = ["none", "category", "place", "faction"];
const OTHER_LANE = "Other";
function laneValues(it, mode) {
  if (mode === "category") return [String(it.category == null ? "" : it.category).trim()];
  const list = mode === "place" ? it.places : it.factions;
  return Array.isArray(list) ? list.map((v) => String(v == null ? "" : v).trim()) : [];
}
function assignLanes(entries, mode) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return [];
  if (mode !== "category" && mode !== "place" && mode !== "faction") return [{ label: "All entries", items: list.slice() }];
  const lanes = new Map(), other = [];
  for (const it of list) {
    const seen = new Set();
    for (const v of laneValues(it, mode)) {
      const key = v.toLowerCase();
      if (!v) continue;
      if (key === OTHER_LANE.toLowerCase()) { seen.add("\u0000other"); continue; }
      if (seen.has(key)) continue;
      seen.add(key);
      if (!lanes.has(key)) lanes.set(key, { label: v, items: [] });
      lanes.get(key).items.push(it);
    }
    if (!seen.size || seen.has("\u0000other")) other.push(it);
  }
  const out = Array.from(lanes.values()).sort((a, b) => b.items.length - a.items.length || a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  if (other.length) out.push({ label: OTHER_LANE, items: other });
  return out;
}

// The entries tied to the one in focus: those it links to and those that link to it (the same reading as the Linked to filter).
function focusTies(items, path) {
  const ties = new Set(), focus = (items || []).find((it) => it.path === path);
  for (const it of items || []) {
    if (it.path === path) continue;
    if ((focus && focus.links && focus.links.has(it.path)) || (it.links && it.links.has(path))) ties.add(it.path);
  }
  return ties;
}

function timelineOverlapsYears(item, from, to) {
  const end = item.end ? loreDateEnd(item.end) : item.open ? Infinity : loreDateEnd(item.start);
  return end >= loreRangeStart(from) && item.start.ordinal <= loreRangeEnd(to);
}

function categoryRank(c) {
  return c === "Faction" ? 0 : c === "Character" ? 1 : 2;
}

function buildTimeline(entries, resolvePath) {
  const problems = [], recs = [], byPath = new Map();
  for (const e of entries || []) {
    const fm = e.fm || {};
    if (!String(fm.start ?? "").trim()) continue;
    const start = parseWorldDate(fm.start);
    if (!start) {
      problems.push({ kind: "malformed", path: e.path, message: `${e.name}: malformed start date "${fm.start}"` });
      continue;
    }
    const hasEnd = String(fm.end ?? "").trim() !== "";
    let end = null;
    if (hasEnd) {
      end = parseWorldDate(fm.end, true);
      if (!end) problems.push({ kind: "malformed", path: e.path, message: `${e.name}: malformed end date "${fm.end}"` });
      else if (loreDateBefore(end, start)) {
        problems.push({ kind: "end-before-start", path: e.path, message: `${e.name}: end is before start` });
        end = null;
      }
    }
    const status = fm.status == null ? "" : String(fm.status);
    const item = {
      path: e.path, name: e.name, category: e.category || "Other",
      start, end, open: !hasEnd && /^(alive|active)$/i.test(status.trim()), status,
      cover: String(flatList(fm.cover_image)[0] ?? ""), type: e.type || "", plotOnly: !!e.plotOnly, plotNotes: e.plotNotes || [], links: linkSet(fm, e.path, resolvePath),
      ties: linkSet(Object.fromEntries([...Object.keys(CHARACTER_RELATIONSHIPS), RELATIONSHIP_PERIODS].map((key) => [key, fm[key]])), e.path, resolvePath),
      places: linkLabels(fm, PLACE_KEYS, e.path, resolvePath), factions: linkLabels(fm, factionKeys(e.category || "Other"), e.path, resolvePath),
    };
    recs.push({ item, fm });
    byPath.set(item.path, item);
  }
  const items = recs.map((r) => r.item).sort((a, b) => a.start.ordinal - b.start.ordinal || a.name.localeCompare(b.name));
  for (const r of recs) {
    const it = r.item;
    for (const l of flatList(r.fm.mentors)) {
      const target = azurLoreLinkTarget(l);
      const mentor = target && byPath.get(resolvePath(target, it.path));
      // For a character the start date is the birth date, so this only says the
      // mentor is younger than the student. Entries of other kinds are not compared.
      if (mentor && mentor.category === "Character" && it.category === "Character" && loreDateBefore(it.start, mentor.start)) {
        problems.push({ kind: "mentor-younger-than-student", severity: "warning", path: it.path, message: `${mentor.name} is younger than ${it.name}, who lists them as a mentor` });
      }
    }
  }
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.category)) groups.set(it.category, []);
    groups.get(it.category).push(it);
  }
  const lanes = [...groups.keys()]
    .sort((a, b) => categoryRank(a) - categoryRank(b) || a.localeCompare(b))
    .map((category) => ({ category, items: groups.get(category) }));
  let min = 0, max = 0;
  if (items.length) {
    min = Math.min(...items.map((i) => i.start.t));
    max = Math.max(...items.map((i) => (i.end ? i.end.t : i.start.t)));
  }
  return { items, byPath, lanes, min, max, problems };
}


function scale(min, max, width) {
  const span = max - min || 1;
  return (t) => ((t - min) / span) * width;
}

function niceTicks(min, max, maxTicks) {
  if (!(max > min) || !(maxTicks >= 1)) return [Math.ceil(min)];
  for (let k = 0; k < 15; k++) {
    for (const m of [1, 2, 5]) {
      const step = m * Math.pow(10, k);
      const first = Math.ceil(min / step);
      const last = Math.floor(max / step);
      if (last - first + 1 <= maxTicks) {
        const out = [];
        for (let i = first; i <= last; i++) out.push(i * step);
        return out;
      }
    }
  }
  return [];
}

function packLane(items, rangeOf, gap) {
  const rg = rangeOf || ((it) => [it.start.t, it.end ? it.end.t : it.open ? Infinity : it.start.t]);
  const g = gap || 0;
  const order = items.map((_, i) => i).sort((a, b) => rg(items[a])[0] - rg(items[b])[0]);
  const ends = [], rows = new Array(items.length);
  for (const i of order) {
    const [lo, hi] = rg(items[i]);
    let r = ends.findIndex((e) => e + g <= lo);
    if (r < 0) { r = ends.length; ends.push(hi); } else ends[r] = hi;
    rows[i] = r;
  }
  return rows;
}

function extractSummary(md) {
  const body = String(md || "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const callouts = [];
  let cur = null;
  for (const ln of body.split(/\r?\n/)) {
    const h = /^>\s*\[!([\w-]+)\][+-]?\s*(.*)$/.exec(ln);
    if (h) { cur = { type: h[1].toLowerCase(), text: [] }; callouts.push(cur); if (h[2]) cur.text.push(h[2]); }
    else if (cur && /^>/.test(ln)) cur.text.push(ln.replace(/^>\s?/, ""));
    else cur = null;
  }
  const shown = callouts.filter((c) => c.type !== "secret");
  const pick = shown.find((c) => /^(summary|abstract|tldr)$/.test(c.type)) || shown[0];
  if (!pick) return "";
  const text = pick.text.join(" ").replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
  const s = /^.*?[.!?](\s|$)/.exec(text);
  const out = (s ? s[0] : text).trim();
  return out.length > 240 ? out.slice(0, 237) + "..." : out;
}

// ---------- obsidian layer ----------

// What the start and end dates mean depends on the kind of entry.
function dateWords(category) {
  if (category === "Character") return ["Born", "Died"];
  if (/^(Faction|House)$/i.test(category)) return ["Founded", "Ended"];
  if (category === "Plot point") return ["Date", "End"];
  return ["Start", "End"];
}
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function ckey(c) { return c === "Plot point" ? "plot" : c === "Faction" ? "faction" : c === "Character" ? "character" : c === "Kingdom" || c === "Location" ? "kingdom" : "other"; }

function makeView(obsidian, plugin) {
  const { ItemView, TFile, debounce } = obsidian;
  return class TimelineView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.model = null; this.lanes = null; this.raf = 0; this.zf = 1; this.dragged = false;
      this.showProblems = false; this.summaries = new Map(); this.cardPath = null;
      this.scopePath = "";
      this.state = Object.assign({ ppy: 0, cats: [], text: "", sort: "packed", group: "category", lanes: "none", statuses: [], type: "", show: "", from: "", to: "", related: "", plotPoints: true }, plugin.settings.timelineState || {});
      this.state.from = loreDateValue(this.state.from) ?? "";
      this.state.to = loreDateValue(this.state.to) ?? "";
      if (loreRangeStart(this.state.from) > loreRangeEnd(this.state.to)) {
        [this.state.from, this.state.to] = [this.state.to, this.state.from];
      }
      this.yearOpen = this.state.from !== "" || this.state.to !== "";
      if (!LANE_MODES.includes(this.state.lanes)) this.state.lanes = "none";
      this.saveSoon = debounce(() => {
        try { plugin.settings.timelineState = this.state; plugin.saveSettings(); } catch (e) { console.error("Lorebook Timeline: save failed", e); }
      }, 1000, true);
      this.refreshSoon = debounce(() => this.refresh(), 600, true);
      this.relayoutSoon = debounce(() => this.safe(() => this.relayout()), 150, true);
      this.afterFilterSoon = debounce(() => this.afterFilter(), 250, true);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Timeline"; }
    getIcon() { return "gantt-chart"; }
    // The lane mode is part of the view's state, so it comes back with the workspace and survives a redraw.
    getState() { return Object.assign({}, super.getState ? super.getState() : {}, { lanes: this.state.lanes, scopePath: this.scopePath }); }
    async setState(state, result) {
      if (state && LANE_MODES.includes(state.lanes) && state.lanes !== this.state.lanes) {
        this.state.lanes = state.lanes;
        if (this.controls && this.controls.lanes) { this.syncLanes(); this.afterFilter(); }
      }
      this.scopeTo(state?.scopePath || "");
      if (super.setState) await super.setState(state, result);
    }
    scopeTo(path) {
      if (this.scopePath === path) return;
      this.scopePath = path;
      if (this.body) this.refresh();
    }
    // the Lanes control and the Group control are two ways to split the chart: while lanes are on, Group rests
    syncLanes() {
      const c = this.controls;
      if (!c || !c.lanes) return;
      c.lanes.value = this.state.lanes;
      c.group.disabled = this.state.lanes !== "none";
      c.group.title = this.state.lanes !== "none" ? "Lanes are on: set Lanes to None to group by this" : "";
    }
    safe(fn) { try { fn(); } catch (e) { console.error("Lorebook Timeline: render failed", e); } }
    months() {
      const m = plugin.settings && plugin.settings.months;
      return Array.isArray(m) && m.length === 12 && m.every((x) => typeof x === "string") ? m : DEFAULT_MONTHS;
    }

    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-timeline");
      const header = this.buildHeader(root);
      this.problemsEl = root.createDiv({ cls: "azur-timeline-problems" });
      azurFoldViewHeader(this, plugin, root, header, {
        panels: [this.yearRow, this.filtersEl, this.problemsEl], onToggle: () => this.onResize(),
      });
      this.body = root.createDiv({ cls: "azur-timeline-body" });
      this.inner = this.body.createDiv({ cls: "azur-timeline-inner" });
      this.card = root.createDiv({ cls: "azur-timeline-card" });
      this.registerDomEvent(this.body, "scroll", () => this.schedule());
      this.registerDomEvent(this.body, "wheel", (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        this.zf *= Math.exp(-ev.deltaY * 0.0015);
        this.za = ev.clientX - this.body.getBoundingClientRect().left;
        this.schedule();
      }, { passive: false });
      this.registerDomEvent(this.body, "mousedown", (ev) => this.startDrag(ev));
      azurPinch(this.body, (f, x) => {
        this.zf *= f;
        this.za = x - this.body.getBoundingClientRect().left;
        this.schedule();
      }, (el, t, fn, o) => this.registerDomEvent(el, t, fn, o));
      const app = plugin.app;
      this.registerEvent(app.metadataCache.on("changed", () => this.refreshSoon()));
      this.registerEvent(app.vault.on("delete", () => this.refreshSoon()));
      this.registerEvent(app.vault.on("rename", () => this.refreshSoon()));
      this.refresh();
      this.followCharacter(azurLinkedFocus(plugin), false);
    }
    async onClose() { this.stopLink?.(); if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
    onResize() { if (!this.state.ppy) this.relayoutSoon(); else this.schedule(); }

    buildHeader(root) {
      const h = root.createEl("header", { cls: "azur-timeline-head azur-view-bar" });
      // Keep the year window alongside the main controls and other filters in their own panel.
      const yearRow = root.createDiv({ cls: "azur-wg-year azur-timeline-yearrange", attr: { role: "group", "aria-label": "Timeline year range" } });
      const f = this.filtersEl = root.createDiv({ cls: "azur-timeline-filters" });
      h.createEl("h2", { cls: "azur-timeline-title azur-view-title", text: "Timeline" });
      this.stopLink = azurFocusLink(this, plugin, {
        id: "timeline", toolbar: h, cls: "azur-timeline-btn",
        onFocus: ({ path }) => this.followCharacter(path),
        onUnlink: () => this.renderVisible(),
      });
      const z = h.createDiv({ cls: "azur-timeline-zoom" });
      const btn = (parent, text, fn, cls) => {
        const b = parent.createEl("button", { cls: "azur-timeline-btn" + (cls ? " " + cls : ""), text });
        b.setAttribute("aria-label", text);
        b.addEventListener("click", fn);
        return b;
      };
      btn(z, "−", () => this.zoom(1 / 1.5)).setAttribute("aria-label", "Zoom out");
      btn(z, "+", () => this.zoom(1.5)).setAttribute("aria-label", "Zoom in");
      btn(z, "Fit", () => { this.state.ppy = 0; this.safe(() => { this.relayout(); this.body.scrollLeft = 0; this.renderVisible(); }); this.saveSoon(); });
      const s = h.createEl("input", { cls: "azur-timeline-search", type: "search", attr: { placeholder: "Filter by name", "aria-label": "Filter timeline by name" } });
      s.value = this.state.text || "";
      s.addEventListener("input", () => { this.state.text = s.value; this.relayoutSoon(); this.saveSoon(); });
      if (plugin.settings.plotPlanner !== false) {
        const plot = btn(h, "Plot points", () => {
          this.state.plotPoints = !this.state.plotPoints;
          plot.setAttribute("aria-pressed", String(this.state.plotPoints));
          plot.toggleClass("is-on", this.state.plotPoints);
          this.refresh();
          this.saveSoon();
        });
        plot.setAttribute("aria-pressed", String(this.state.plotPoints));
        plot.toggleClass("is-on", this.state.plotPoints);
        btn(h, "Chronicle Planner", () => plugin.azurOpenPlot?.(this.scopePath));
      }
      this.yearBtn = btn(h, "Date", () => {
        this.yearOpen = !this.yearOpen;
        this.syncYearRange();
      }, "azur-timeline-yearbtn");
      this.yearRow = yearRow;
      const { lo, hi, nFrom, nTo, sync } = azurYearInputs(yearRow);
      const clear = btn(yearRow, "Clear", () => {
        this.state.from = this.state.to = "";
        this.applyYearRange();
        nFrom.focus();
      });
      clear.setAttribute("aria-label", "Clear date range");
      this.yearUi = { lo, hi, nFrom, nTo, sync, clear };
      const setBound = (key, value, sliding) => {
        this.state[key] = value ?? "";
        if (loreRangeStart(this.state.from) > loreRangeEnd(this.state.to)) this.state[key === "from" ? "to" : "from"] = value;
        this.applyYearRange(sliding);
      };
      for (const [key, input, slider] of [["from", nFrom, lo], ["to", nTo, hi]]) {
        input.addEventListener("change", () => {
          const date = azurDateFilterValue(input.value);
          if (date === undefined) {
            new obsidian.Notice(`Use a valid date in ${LORE_DATE_FORMAT} format.`);
            input.value = String(this.state[key]);
          } else setBound(key, date, false);
        });
        slider.addEventListener("input", () => setBound(key, Number(slider.value), true));
      }
      this.syncYearRange();
      this.filterUi = azurFilterToggle(h, f, "azur-timeline-btn azur-timeline-filterbtn");
      this.probBtn = btn(h, "Problems (0)", () => {
        this.showProblems = !this.showProblems;
        this.problemsEl.toggleClass("is-open", this.showProblems);
      }, "azur-timeline-probbtn");
      this.chipsEl = f.createDiv({ cls: "azur-timeline-chips" });
      const field = (label, host) => {
        const w = (host || f).createDiv({ cls: "azur-timeline-field" });
        w.createSpan({ cls: "azur-timeline-fieldlabel", text: label });
        return w;
      };
      const v2 = isV2();
      const select = (label, key, options, host) => {
        const w = field(label, host);
        const el = w.createEl("select", { cls: "azur-timeline-select" });
        for (const [v, text] of options) el.createEl("option", { value: v, text });
        el.value = this.state[key] || options[0][0];
        el.addEventListener("change", () => { this.state[key] = el.value; this.afterFilter(); });
        return el;
      };
      this.controls = {};
      this.controls.sort = select("Sort", "sort", [
        ["packed", "Packed by date"], ["start", "Start, oldest first"], ["start-desc", "Start, newest first"],
        ["end", "End, earliest first"], ["name", "Name A to Z"], ["name-desc", "Name Z to A"],
        ["span", "Longest span first"], ["links", "Most linked first"],
      ]);
      this.controls.group = select("Group", "group", [["category", "Category"], ["status", "Status"], ["type", "Type"], ["none", "No grouping"]]);
      this.controls.lanes = select("Lanes", "lanes", [["none", "None"], ["category", "Category"], ["place", "Place"], ["faction", v2 ? "Houses and factions" : "Faction"]], v2 ? h : f);
      if (v2) { this.controls.lanes.parentElement.addClass("azur-timeline-lanefield"); h.createDiv({ cls: "azur-timeline-spacer" }); }
      this.controls.lanes.addEventListener("change", () => { this.syncLanes(); try { this.app.workspace.requestSaveLayout(); } catch (e) { /* the layout is saved at the next change */ } });
      this.syncLanes();
      this.controls.type = select("Type", "type", [["", "All types"]]);
      this.controls.show = select("Show", "show", [["", "All entries"], ["ongoing", "No end date"], ["ended", "With end date"]]);
      const rw = field("Linked to");
      this.relatedInput = rw.createEl("input", { cls: "azur-timeline-related", type: "text", attr: { placeholder: "entry name", list: "azur-timeline-names" } });
      this.relatedInput.value = this.state.related || "";
      this.relatedInput.addEventListener("input", () => { this.state.related = this.relatedInput.value; this.afterFilterSoon(); });
      this.namesList = rw.createEl("datalist", { attr: { id: "azur-timeline-names" } });
      this.statusEl = f.createDiv({ cls: "azur-timeline-chips azur-timeline-statuses" });
      btn(f, "Reset filters", () => this.resetFilters(), "azur-timeline-reset");
      this.countFilters();
      return h;
    }

    syncYearRange() {
      const { from, to } = this.yearRange();
      const hasRange = from !== "" || to !== "";
      const shared = plugin.worldYear != null;
      this.yearBtn.disabled = shared;
      this.yearBtn.setText(hasRange ? `${from === "" ? "…" : from} to ${to === "" ? "…" : to}` : "Date");
      this.yearBtn.setAttribute("aria-label", hasRange ? `Date range, ${from === "" ? "any start" : from} to ${to === "" ? "any end" : to}` : "Date range");
      this.yearBtn.setAttribute("aria-expanded", String(this.yearOpen));
      this.yearBtn.toggleClass("is-on", this.yearOpen || hasRange);
      this.yearRow.toggleClass("is-on", this.yearOpen && !shared);
      const { lo, hi, nFrom, nTo, sync, clear } = this.yearUi;
      nFrom.value = String(from);
      nTo.value = String(to);
      const startYear = azurLoreDate(from)?.year, endYear = azurLoreDate(to)?.year;
      const years = [this.yearBounds?.min, this.yearBounds?.max, startYear, endYear].filter(Number.isFinite);
      const min = years.length ? Math.min(...years) : 0;
      const max = years.length ? Math.max(...years) : 0;
      nFrom.placeholder = nTo.placeholder = "Any";
      sync({ min, max }, startYear ?? min, endYear ?? max);
      lo.disabled = hi.disabled = min === max;
      clear.disabled = !hasRange;
    }

    yearRange() {
      return plugin.worldYear == null ? this.state : { from: "", to: plugin.worldYear };
    }

    onLorebookYearChange() {
      if (!this.yearUi) return;
      this.syncYearRange();
      this.safe(() => this.relayout());
    }

    applyYearRange(dragging = false) {
      this.syncYearRange();
      this.state.ppy = 0;
      this.body.scrollLeft = 0;
      if (dragging) this.afterFilterSoon();
      else this.afterFilter();
    }

    // how many filters are switched on, for the badge on the Filters button
    countFilters() {
      const s = this.state;
      const n = s.cats.length + s.statuses.length + (s.type ? 1 : 0) + (s.show ? 1 : 0) + (s.related ? 1 : 0) + (s.sort !== "packed" ? 1 : 0) + (s.group !== "category" ? 1 : 0) + (s.lanes && s.lanes !== "none" ? 1 : 0);
      if (this.filterUi) this.filterUi.setCount(n);
    }

    afterFilter() {
      this.safe(() => this.relayout());
      this.countFilters();
      this.saveSoon();
    }

    resetFilters() {
      Object.assign(this.state, { cats: [], text: "", sort: "packed", group: "category", lanes: "none", statuses: [], type: "", show: "", from: "", to: "", related: "" });
      for (const k of ["sort", "group", "lanes", "type", "show"]) this.controls[k].value = this.state[k];
      this.syncLanes();
      this.relatedInput.value = "";
      this.syncYearRange();
      const search = this.contentEl.querySelector(".azur-timeline-search");
      if (search) search.value = "";
      this.updateChips();
      this.updateExtra();
      this.afterFilter();
    }

    collect() {
      const app = plugin.app, out = [], records = [];
      const scope = this.scopePath ? azurScope(plugin.settings, this.scopePath) : (path) => azurLorePathInScope(plugin, null, path);
      const includePlots = plugin.settings.plotPlanner !== false && this.state.plotPoints;
      for (const f of app.vault.getMarkdownFiles()) {
        if (!scope(f.path)) continue;
        const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter;
        if (!fm) continue;
        if (includePlots) records.push({ file: f, fm });
        if (!azurIsEntryFm(fm)) continue;
        const type = String(fm.type).trim().toLowerCase();
        if (fm.start == null || fm.start === "") continue;
        const cat = flatList(fm.category)[0];
        out.push({ path: f.path, name: f.basename, category: cat ? String(cat) : (type === "location" ? "Location" : "Other"), type, fm });
      }
      return includePlots ? chronicleWithPlots(out, records, (target, source) => {
        const file = target && app.metadataCache.getFirstLinkpathDest(target, source);
        return file?.extension === "md" ? { file, fm: app.metadataCache.getFileCache(file)?.frontmatter, hidden: !scope(file.path) } : null;
      }) : out;
    }

    refresh() {
      this.safe(() => {
        this.model = buildTimeline(this.collect(), (target, sourcePath) =>
          this.app.metadataCache.getFirstLinkpathDest(target, sourcePath)?.path);
        this.yearBounds = null;
        for (const { start, end } of this.model.items) {
          const bounds = this.yearBounds ??= { min: start.year, max: start.year };
          bounds.min = Math.min(bounds.min, start.year);
          bounds.max = Math.max(bounds.max, end?.year ?? start.year);
        }
        this.syncYearRange();
        this.updateChips();
        this.updateExtra();
        this.updateProblems();
        this.relayout();
      });
    }

    updateChips() {
      this.chipsEl.empty();
      for (const lane of this.model.lanes) {
        const c = this.chipsEl.createEl("button", { cls: "azur-timeline-chip", text: lane.category });
        c.dataset.ck = ckey(lane.category);
        c.toggleClass("is-on", this.state.cats.includes(lane.category));
        c.addEventListener("click", () => {
          const i = this.state.cats.indexOf(lane.category);
          if (i >= 0) this.state.cats.splice(i, 1); else this.state.cats.push(lane.category);
          c.toggleClass("is-on", i < 0);
          this.safe(() => this.relayout());
          this.countFilters();
          this.saveSoon();
        });
      }
    }

    // Status chips and the list of entry names, rebuilt when the data changes.
    updateExtra() {
      const items = this.model.items;
      const types = [...CFG.entryTypes].sort((a, b) => a.localeCompare(b));
      if (items.some((item) => item.plotOnly)) types.push("Plot point");
      const typeSelect = this.controls.type;
      typeSelect.empty();
      typeSelect.createEl("option", { value: "", text: "All types" });
      for (const type of types) typeSelect.createEl("option", { value: type.toLowerCase(), text: type });
      typeSelect.value = this.state.type || "";
      if (typeSelect.selectedIndex === -1) typeSelect.selectedIndex = 0;
      this.state.type = typeSelect.value;
      this.statusEl.empty();
      const statuses = [...new Set(items.map((it) => it.status || "(none)"))].sort((a, b) => a.localeCompare(b));
      for (const name of statuses) {
        const c = this.statusEl.createEl("button", { cls: "azur-timeline-chip azur-timeline-statuschip", text: name });
        c.toggleClass("is-on", this.state.statuses.includes(name));
        c.addEventListener("click", () => {
          const i = this.state.statuses.indexOf(name);
          if (i >= 0) this.state.statuses.splice(i, 1); else this.state.statuses.push(name);
          c.toggleClass("is-on", i < 0);
          this.afterFilter();
        });
      }
      this.namesList.empty();
      const counts = new Map();
      for (const { name } of items) {
        const key = name.toLowerCase();
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      for (const it of items) {
        this.namesList.createEl("option", { value: counts.get(it.name.toLowerCase()) > 1 ? it.path : it.name });
      }
    }

    updateProblems() {
      const ps = this.model.problems;
      this.probBtn.setText(`Problems (${ps.length})`);
      this.problemsEl.empty();
      if (!ps.length) this.problemsEl.createDiv({ cls: "azur-timeline-empty", text: "No problems found." });
      for (const p of ps) {
        const row = this.problemsEl.createDiv({ cls: "azur-timeline-problem" });
        row.createSpan({ cls: "azur-timeline-kind", text: p.kind });
        row.createSpan({ text: p.message });
        const a = row.createEl("a", { text: "open", cls: "azur-timeline-link" });
        a.addEventListener("click", (ev) => { ev.preventDefault(); this.openNote(p.path, ev.ctrlKey || ev.metaKey); });
      }
    }

    // The entries that pass every filter.
    filtered() {
      const st = this.state, m = this.model;
      const { from, to } = this.yearRange();
      const text = (st.text || "").trim().toLowerCase();
      const cats = st.cats || [], sts = st.statuses || [];
      const rel = (st.related || "").trim();
      const relatedPath = rel && this.app.metadataCache.getFirstLinkpathDest(rel, this.app.workspace.getActiveFile()?.path || "")?.path;
      const relItem = relatedPath && m.items.find((x) => x.path === relatedPath);
      return m.items.filter((it) => {
        if (text && !it.name.toLowerCase().includes(text)) return false;
        if (cats.length && !cats.includes(it.category)) return false;
        if (sts.length && !sts.includes(it.status || "(none)")) return false;
        if (st.type && it.type !== st.type) return false;
        const ended = it.end && loreDateEnd(it.end) <= loreRangeEnd(plugin.worldYear);
        if (st.show === "ongoing" && ended) return false;
        if (st.show === "ended" && !ended) return false;
        if (!timelineOverlapsYears(it, from, to)) return false;
        if (rel) {
          const self = it.path === relatedPath;
          const linked = it.links.has(relatedPath || rel.toLowerCase()) || relItem?.links.has(it.path);
          if (!self && !linked) return false;
        }
        return true;
      });
    }

    groupKey(it) {
      const g = this.state.group;
      if (g === "status") return it.status || "(none)";
      if (g === "type") return it.type ? it.type.charAt(0).toUpperCase() + it.type.slice(1) : "Other";
      if (g === "none") return "All entries";
      return it.category;
    }

    sortItems(list) {
      const span = (it) => (it.end ? it.end.t - it.start.t : it.open ? 1e6 : 0);
      const by = {
        packed: (a, b) => a.start.ordinal - b.start.ordinal || a.name.localeCompare(b.name),
        start: (a, b) => a.start.ordinal - b.start.ordinal || a.name.localeCompare(b.name),
        "start-desc": (a, b) => b.start.ordinal - a.start.ordinal || a.name.localeCompare(b.name),
        end: (a, b) => (a.end ? loreDateEnd(a.end) : Infinity) - (b.end ? loreDateEnd(b.end) : Infinity) || a.name.localeCompare(b.name),
        name: (a, b) => a.name.localeCompare(b.name),
        "name-desc": (a, b) => b.name.localeCompare(a.name),
        span: (a, b) => span(b) - span(a) || a.name.localeCompare(b.name),
        links: (a, b) => b.links.size - a.links.size || a.name.localeCompare(b.name),
      };
      return list.slice().sort(by[this.state.sort] || by.packed);
    }

    // Build the lane skeleton and per-item pixel geometry; items themselves are created lazily.
    relayout() {
      const m = this.model, st = this.state;
      const { from, to } = this.yearRange();
      if (!m || !this.body) return;
      const v2 = this.v2 = isV2();
      const G = this.gutter = v2 ? V2_GUTTER : LABEL_W, rowH = this.rowH = v2 ? V2_ROW : ROW_H, headH = this.headH = v2 ? V2_HEAD : 0;
      const shown = this.filtered();
      let lo = m.min, hi = m.max;
      if (shown.length) {
        lo = Math.min(...shown.map((i) => i.start.t));
        hi = Math.max(...shown.map((i) => (i.end ? i.end.t : i.start.t)));
      }
      const clipStart = parseWorldDate(from)?.t ?? -Infinity;
      const clipEnd = parseWorldDate(to, true)?.t ?? Infinity;
      if (Number.isFinite(clipStart)) lo = clipStart;
      if (Number.isFinite(clipEnd)) hi = clipEnd;
      if (hi <= lo) {
        if (from === "" && to !== "") lo = hi - 1;
        else hi = lo + 1;
      }
      const pad = Math.max((hi - lo) * 0.03, 1);
      this.dMin = lo - pad; this.dMax = hi + pad;
      const span = this.dMax - this.dMin;
      this.fitPpy = Math.max((this.body.clientWidth || 900) - G - 30, 200) / span;
      this.ppy = clamp(st.ppy || this.fitPpy, this.fitPpy, Math.max(this.fitPpy, 4000));
      const ppy = this.ppy, contentW = Math.ceil(span * ppy);
      this.sx = (t) => (t - this.dMin) * ppy;
      this.inner.empty();
      this.inner.style.width = G + contentW + "px";
      const eraH = v2 ? this.drawEras(G, contentW) : 0;
      const axis = this.inner.createDiv({ cls: "azur-timeline-axis" });
      axis.style.height = AXIS_H + "px";
      axis.createDiv({ cls: "azur-timeline-corner", text: v2 ? "" : "Year" }).style.width = G + "px";
      this.axisTrack = axis.createDiv({ cls: "azur-timeline-axistrack" });
      this.axisTrack.style.width = contentW + "px";
      this.grid = this.inner.createDiv({ cls: "azur-timeline-grid" });
      this.grid.style.left = G + "px";
      this.grid.style.top = AXIS_H + eraH + "px";
      this.grid.style.width = contentW + "px";
      this.ticks = niceTicks(this.dMin, this.dMax, Math.max(2, Math.floor(contentW / 90)));
      this.lanes = [];
      // The bands: lanes (by category, place or faction; an entry in several is drawn in each) or the plain Group.
      const laneMode = LANE_MODES.includes(st.lanes) ? st.lanes : "none";
      let bands;
      if (laneMode !== "none") bands = assignLanes(shown, laneMode).map((l) => ({ key: l.label, items: l.items }));
      else {
        const groups = new Map();
        for (const it of shown) {
          const key = this.groupKey(it);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(it);
        }
        const keys = [...groups.keys()].sort((a, b) =>
          st.group === "category" ? categoryRank(a) - categoryRank(b) || a.localeCompare(b) : a.localeCompare(b));
        bands = keys.map((key) => ({ key, items: groups.get(key) }));
      }
      const byCategory = laneMode === "category" || (laneMode === "none" && st.group === "category");
      for (const { key, items: band } of bands) {
        const list = this.sortItems(band);
        const entries = list.map((it) => {
          const x = this.sx(clamp(it.start.t, clipStart, clipEnd));
          const bar = !!it.end || it.open;
          let w = POINT;
          if (it.end) w = Math.max(this.sx(Math.min(it.end.t, clipEnd)) - x, 6);
          else if (it.open) w = Math.max(this.sx(Math.min(this.dMax, clipEnd)) - x, POINT);
          const lab = Math.ceil(it.name.length * 6.8) + 4;
          // v2 heads each bar with the portrait, the name and the year it begins, over the start of the bar
          const who = v2 && bar ? 24 + 8 + Math.ceil(it.name.length * 7) + 52 : 0;
          const inside = v2 ? bar : bar && w >= lab + 12;
          // a head that would run off the right edge goes on the left of its bar instead
          const flip = v2 && bar && x + who > contentW - 4;
          return { it, x, w, bar, inside, flip, lo: flip ? x - who - 6 : x, hi: v2 && bar ? (flip ? x + w + 6 : x + Math.max(w, who) + 6) : inside ? x + w : x + w + 8 + lab };
        });
        // Packed: share rows when entries do not overlap. Any other sort puts each
        // entry on its own row, in the chosen order.
        const rows = st.sort === "packed" ? packLane(entries, (e) => [e.lo, e.hi], 4) : entries.map((_, i) => i);
        entries.forEach((e, i) => { e.row = rows[i]; });
        const nrows = Math.max(1, ...rows.map((r) => r + 1));
        const el = this.inner.createDiv({ cls: "azur-timeline-lane" });
        el.dataset.ck = byCategory ? ckey(key) : "other";
        el.style.height = headH + nrows * rowH + LANE_PAD * 2 + (v2 ? 10 : 0) + "px";
        if (v2 && bands.length > 1) el.style.setProperty("--azt-lane", "var(--lb2-" + V2_LANE_COLOURS[this.lanes.length % V2_LANE_COLOURS.length] + ")");
        const label = el.createDiv({ cls: "azur-timeline-label" });
        label.style.width = G + "px";
        label.createDiv({ cls: "azur-timeline-labelname", text: key });
        label.createDiv({ cls: "azur-timeline-labelcount", text: String(list.length) });
        const track = el.createDiv({ cls: "azur-timeline-track" });
        track.style.width = contentW + "px";
        if (v2) track.createDiv({ cls: "azur-timeline-lanehead" });
        this.lanes.push({ el, track, entries, els: new Map(), ck: ckey(key) });
      }
      if (!this.lanes.length) this.inner.createDiv({ cls: "azur-timeline-empty", text: "No entries match these filters." });
      this.renderVisible();
    }

    schedule() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.safe(() => {
          if (this.zf !== 1) { const f = this.zf; this.zf = 1; this.zoom(f, this.za); } else this.renderVisible();
        });
      });
    }

    followCharacter(path, glide = true) {
      if (!path || !isCharacterCategory(this.model?.byPath.get(path)?.category)) return;
      this.renderVisible();
      for (const lane of this.lanes || []) {
        const entry = lane.entries.find(({ it }) => it.path === path);
        if (!entry) continue;
        const body = this.body;
        const row = this.headH + LANE_PAD + entry.row * this.rowH;
        const top = lane.el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop + row;
        // nothing moves along an axis where the entry is already in sight
        const seenY = top >= body.scrollTop + AXIS_H && top + this.rowH <= body.scrollTop + body.clientHeight;
        const seenX = entry.x >= body.scrollLeft + this.gutter && entry.x <= body.scrollLeft + body.clientWidth - 24;
        if (seenX && seenY) return;
        body.scrollTo({
          top: seenY ? body.scrollTop : Math.max(0, top - body.clientHeight / 2),
          left: seenX ? body.scrollLeft : Math.max(0, entry.x - (body.clientWidth - this.gutter) / 2),
          behavior: glide && azurMotionOn(body) ? "smooth" : "instant",
        });
        return;
      }
    }

    renderVisible() {
      if (!this.lanes) return;
      const b = this.body;
      const focus = azurLinkedFocus(plugin), character = this.model?.byPath.get(focus);
      // the entry the other views are on and the entries tied to it are lit; the rest stands back
      if (!character) this.focusTied = null;
      else if (!this.focusTied || this.focusTied.model !== this.model || this.focusTied.path !== focus) this.focusTied = { model: this.model, path: focus, ties: focusTies(this.model.items, focus) };
      const tied = this.focusTied?.ties;
      b.toggleClass("has-linked-focus", !!character);
      const lo = b.scrollLeft - (this.gutter || LABEL_W) - MARGIN, hi = b.scrollLeft + b.clientWidth + MARGIN;
      this.axisTrack.empty(); this.grid.empty();
      // The world year, drawn as a line across the lanes (only in the v2 look).
      const nowDate = this.v2 ? parseWorldDate(plugin.worldYear) : null;
      if (nowDate && nowDate.t >= this.dMin && nowDate.t <= this.dMax) {
        const now = this.grid.createDiv({ cls: "azur-timeline-now" });
        now.style.left = this.sx(nowDate.t) + "px";
        now.createSpan({ text: "Now · " + (nowDate.month ? formatWorldDate(nowDate, this.months(), CFG.calendar) : nowDate.year) });
      }
      for (const y of this.ticks) {
        const x = this.sx(y);
        if (x < lo || x > hi) continue;
        this.axisTrack.createDiv({ cls: "azur-timeline-tick" }).style.left = x + "px";
        this.axisTrack.lastChild.createSpan({ text: String(y) });
        this.grid.createDiv({ cls: "azur-timeline-gridline" }).style.left = x + "px";
      }
      for (const L of this.lanes) {
        const want = new Set();
        for (const e of L.entries) {
          if (e.hi < lo || (e.lo ?? e.x) > hi) continue;
          want.add(e);
          if (!L.els.has(e)) L.els.set(e, this.makeItem(L, e));
          const el = L.els.get(e);
          el.toggleClass("is-linked-focus", e.it.path === focus);
          el.toggleClass("is-linked-tie", !!tied && (tied.has(e.it.path) || character.ties.has(e.it.path) || e.it.ties.has(focus)));
        }
        for (const [e, el] of L.els) if (!want.has(e)) { el.remove(); L.els.delete(e); }
      }
    }

    makeItem(L, e) {
      const it = e.it;
      const el = L.track.createDiv({ cls: "azur-timeline-item " + (e.bar ? "is-bar" : "is-point") + (e.inside ? " is-inside" : "") + (e.flip ? " is-flip" : "") });
      el.dataset.ck = ckey(it.category);
      el.toggleClass("is-plot-point", it.plotOnly);
      el.setAttribute("aria-label", it.name + (it.status ? `, ${it.status}` : ""));
      el.style.left = e.x + "px"; el.style.width = e.w + "px";
      el.style.top = this.headH + LANE_PAD + e.row * this.rowH + "px";
      el.createDiv({ cls: "azur-timeline-mark" });
      if (this.v2 && e.bar) {
        const who = el.createSpan({ cls: "azur-timeline-who" });
        who.appendChild(this.portrait(it));
        who.createSpan({ cls: "azur-timeline-name", text: it.name });
        const word = BORN_WORD[dateWords(it.category)[0]];
        if (word !== "") who.createSpan({ cls: "azur-timeline-born", text: (word || "") + " " + it.start.year });
      } else el.createSpan({ cls: "azur-timeline-name", text: it.name });
      el.addEventListener("mouseenter", (ev) => this.showCard(it, ev));
      el.addEventListener("mousemove", (ev) => this.placeCard(ev));
      el.addEventListener("mouseleave", () => { this.cardPath = null; this.cardTapped = null; this.card.removeClass("is-open"); });
      el.addEventListener("click", (ev) => {
        if (this.dragged) return;
        if (isCharacterCategory(it.category) && azurBroadcastFocus(plugin, it.path, "timeline")) this.renderVisible();
        // on a touch screen the first tap shows the card, the second tap opens the note
        if (azurIsTouch() && this.cardTapped !== it.path) { this.cardTapped = it.path; this.showCard(it, ev); return; }
        this.openNote(it.path, ev.ctrlKey || ev.metaKey);
      });
      return el;
    }

    // the small portrait that heads a bar (v2): the entry's cover picture, or its first letter
    portrait(it) {
      const initial = () => {
        const s = document.createElement("span");
        s.className = "azur-timeline-pic is-initial";
        s.textContent = (it.name.trim()[0] || "?").toUpperCase();
        return s;
      };
      let src = "";
      try {
        const m = /\[\[([^\]|#]+)/.exec(it.cover || "");
        const target = (m ? m[1] : String(it.cover || "")).trim();
        const dest = target && plugin.app.metadataCache.getFirstLinkpathDest(target, it.path);
        src = dest ? plugin.app.vault.getResourcePath(dest) : "";
      } catch (err) { src = ""; }
      if (!src) return initial();
      const img = document.createElement("img");
      img.className = "azur-timeline-pic";
      img.alt = ""; img.loading = "lazy"; img.src = src;
      img.addEventListener("error", () => img.replaceWith(initial()), { once: true });
      return img;
    }

    // the Era row above the axis (v2): the eras of the calendar across the years in view, or a hint to set them
    drawEras(G, contentW) {
      const row = this.inner.createDiv({ cls: "azur-timeline-era" });
      row.style.height = V2_ERA + "px";
      row.createDiv({ cls: "azur-timeline-eralabel", text: "Era" }).style.width = G + "px";
      const track = row.createDiv({ cls: "azur-timeline-eratrack" });
      track.style.width = contentW + "px";
      const eras = (CFG.calendar && Array.isArray(CFG.calendar.eras) ? CFG.calendar.eras : []).slice().sort((a, b) => a.start - b.start);
      const parts = [];
      eras.forEach((era, i) => {
        const to = i + 1 < eras.length ? eras[i + 1].start : Infinity;
        if (to <= this.dMin || era.start >= this.dMax) return;
        parts.push({ name: era.name, x0: this.sx(Math.max(era.start, this.dMin)), x1: this.sx(Math.min(to, this.dMax)) });
      });
      if (!parts.length) {
        track.createDiv({ cls: "azur-timeline-eraseg is-hint", text: "Eras come from the Calendar settings and tint the chart behind every life" }).style.width = "100%";
      } else for (const p of parts) {
        const seg = track.createDiv({ cls: "azur-timeline-eraseg", text: p.name });
        seg.style.left = p.x0 + "px"; seg.style.width = Math.max(0, p.x1 - p.x0) + "px";
      }
      return V2_ERA;
    }

    zoom(factor, anchorX) {
      const b = this.body;
      if (!this.ppy) return;
      const ax = anchorX == null ? b.clientWidth / 2 : anchorX;
      const t = this.dMin + (b.scrollLeft + ax - this.gutter) / this.ppy;
      this.state.ppy = clamp(this.ppy * factor, this.fitPpy, Math.max(this.fitPpy, 4000));
      this.relayout();
      b.scrollLeft = (t - this.dMin) * this.ppy + this.gutter - ax;
      this.renderVisible();
      this.saveSoon();
    }

    startDrag(ev) {
      if (ev.button !== 0 || ev.target === this.body) return;
      const x0 = ev.clientX, l0 = this.body.scrollLeft;
      this.dragged = false;
      const mv = (e) => {
        if (Math.abs(e.clientX - x0) > 4) { this.dragged = true; this.body.addClass("is-dragging"); }
        if (this.dragged) this.body.scrollLeft = l0 - (e.clientX - x0);
      };
      const up = () => {
        document.removeEventListener("mousemove", mv);
        document.removeEventListener("mouseup", up);
        this.body.removeClass("is-dragging");
        setTimeout(() => { this.dragged = false; }, 0);
      };
      document.addEventListener("mousemove", mv);
      document.addEventListener("mouseup", up);
    }

    showCard(it, ev) {
      if (this.dragged) return;
      const c = this.card, mo = this.months();
      c.empty();
      c.createDiv({ cls: "azur-timeline-cardname", text: it.name });
      c.createDiv({ cls: "azur-timeline-cardcat", text: it.category + (it.status ? " / " + it.status : "") });
      const words = dateWords(it.category);
      c.createDiv({ cls: "azur-timeline-carddate", text: words[0] + ": " + formatWorldDate(it.start, mo, CFG.calendar) });
      if (it.end) c.createDiv({ cls: "azur-timeline-carddate", text: words[1] + ": " + formatWorldDate(it.end, mo, CFG.calendar) });
      for (const note of it.plotNotes || []) c.createDiv({ cls: "azur-timeline-cardplot", text: `Plot: ${note.name} · ${note.plan}` });
      const sum = c.createDiv({ cls: "azur-timeline-cardsum" });
      this.cardPath = it.path;
      c.addClass("is-open");
      this.placeCard(ev);
      if (this.summaries.has(it.path)) { sum.setText(this.summaries.get(it.path)); return; }
      const file = plugin.app.vault.getAbstractFileByPath(it.path);
      if (!(file instanceof TFile)) return;
      plugin.app.vault.cachedRead(file).then((md) => {
        const s = extractSummary(md);
        this.summaries.set(it.path, s);
        if (this.cardPath === it.path) { sum.setText(s); this.placeCard(ev); }
      }).catch((e) => console.error("Lorebook Timeline: summary read failed", e));
    }

    placeCard(ev) {
      const r = this.contentEl.getBoundingClientRect(), c = this.card;
      let x = ev.clientX - r.left + 14;
      const y = ev.clientY - r.top + 16;
      if (x + c.offsetWidth > r.width) x = Math.max(0, ev.clientX - r.left - c.offsetWidth - 14);
      c.style.left = x + "px";
      c.style.top = Math.min(y, Math.max(0, r.height - c.offsetHeight - 4)) + "px";
    }

    openNote(path, newTab) {
      const ws = plugin.app.workspace;
      const file = plugin.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) return;
      const leaf = newTab ? ws.getLeaf("tab") : (ws.getLeavesOfType("markdown")[0] || ws.getLeaf("tab"));
      leaf.openFile(file).catch((e) => console.error("Lorebook Timeline: open failed", e));
    }
  };
}

async function openTimeline(plugin, scopePath = "", years) {
  const ws = plugin.app.workspace;
  let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
  if (!leaf) {
    leaf = ws.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { scopePath } });
  }
  await leaf.loadIfDeferred?.();
  await ws.revealLeaf(leaf);
  leaf.view.scopeTo?.(scopePath);
  if (years) {
    leaf.view.state.from = loreDateValue(years.from) ?? "";
    leaf.view.state.to = loreDateValue(years.to) ?? "";
    leaf.view.applyYearRange();
    leaf.view.saveSoon();
  }
}

function azurTimeline(plugin) {
  try {
    const obsidian = require("obsidian");
    if (plugin.settings && plugin.settings.timeline === false) return;
    const View = makeView(obsidian, plugin);
    plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
    plugin.azurOpenTimeline = (path, years) => openTimeline(plugin, path, years).catch((e) => console.error("Lorebook Timeline: open failed", e));
    plugin.register(() => { delete plugin.azurOpenTimeline; });
    const show = () => plugin.azurOpenTimeline(plugin.app.workspace.getActiveFile()?.path);
    plugin.addCommand({ id: "open-timeline", name: "Open timeline", callback: show });
    plugin.addRibbonIcon("gantt-chart", "Open timeline", show);
  } catch (e) {
    console.error("Lorebook Timeline: setup failed", e);
  }
}
azurTimeline.helpers = { focusTies, parseWorldDate, formatWorldDate, buildTimeline, linkSet, dateWords, assignLanes, linkLabels, LANE_MODES, timelineOverlapsYears };
return azurTimeline;
})();

module.exports = {
  azurTimeline,
};

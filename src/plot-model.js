"use strict";

const { azurLoreDate, loreDateBefore, loreDateEnd, loreRangeEnd, loreRangeStart } = require("./calendar");

const PLOT_TYPES = { plan: "Plot Plan", arc: "Plot Arc", thread: "Plot Thread", point: "Plot Point", possibility: "Plot Possibility" };
const PLOT_STATES = {
  arc: ["open", "resolved", "parked"],
  thread: ["open", "resolved", "parked"],
  point: ["idea", "planned", "realized", "dropped"],
  possibility: ["open", "parked", "discarded"],
};
const PLOT_LABELS = { plan: "plan", arc: "arc", thread: "thread", point: "plot point", possibility: "possibility" };
const PLOT_FOLDER = "Lorebook Plots";
const PLOT_PERIOD_LINKS = new Set(["plot_leads_to", "plot_connections"]);
const PLOT_FIELDS = ["plot_id", "plot_plan", "plot_order", "plot_manuscript", "plot_arc", "plot_threads", "plot_status",
  "plot_lore", "plot_event", "plot_draft", "plot_date", "plot_origin", "plot_anchor", "plot_rejoin", "plot_depends_on",
  "plot_question", "plot_stakes", "plot_change", "plot_condition", "plot_consequence", "plot_expect_payoff", "plot_characters",
  "plot_connections", "plot_leads_to"];

function plotKind(fm) {
  const type = String(fm?.type ?? "").trim().toLowerCase();
  return Object.keys(PLOT_TYPES).find((kind) => PLOT_TYPES[kind].toLowerCase() === type) || "";
}

const plotList = (value) => (Array.isArray(value) ? value : [value]).filter((item) => typeof item === "string" && item.trim());
const plotText = (value) => typeof value === "string" ? value.trim() : "";
const plotLink = (path) => `[[${path.replace(/\.md$/i, "")}]]`;
function plotTarget(value) {
  const text = plotText(value);
  const markdown = /^!?\[[^\]]*\]\(<([^>]+)>\)$|^!?\[[^\]]*\]\(([^)]+)\)$/.exec(text);
  if (markdown) {
    const target = (markdown[1] || markdown[2]).split("#", 1)[0];
    try { return decodeURIComponent(target); } catch { return target; }
  }
  return text.replace(/^!?\[\[|\]\]$/g, "").split(/[|#]/, 1)[0].trim();
}
const plotFolderPath = (path) => String(path || "").split("/").slice(0, -1).includes(PLOT_FOLDER);
const plotName = (file, fm) => plotText(fm?.title) || file.basename || file.path.split("/").pop().replace(/\.md$/i, "");
const plotCompare = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }) || a.path.localeCompare(b.path);

function plotYears(project) {
  let first, last;
  for (const { date } of project.points) if (date) {
    first = first == null ? date.year : Math.min(first, date.year);
    last = last == null ? date.year : Math.max(last, date.year);
  }
  return { first, last };
}

function plotInYears(date, { from, to, undated }) {
  return date ? loreDateEnd(date) >= loreRangeStart(from) && date.ordinal <= loreRangeEnd(to) : undated !== false;
}

function buildPlotIndex(records, resolve) {
  const byPath = new Map();
  const byId = new Map();
  const issues = [];
  const plans = new Map();
  const duplicates = new Map();
  const incoming = new Map();
  for (const { file, fm } of records) {
    const kind = plotKind(fm);
    if (!kind) continue;
    const item = { file, path: file.path, id: plotText(fm.plot_id), kind, fm, title: plotName(file, fm),
      status: PLOT_STATES[kind]?.includes(fm.plot_status) ? fm.plot_status : PLOT_STATES[kind]?.[0] };
    byPath.set(item.path, item);
    if (item.id) {
      if (byId.has(item.id)) {
        if (!duplicates.has(item.id)) duplicates.set(item.id, [byId.get(item.id)]);
        duplicates.get(item.id).push(item);
      } else byId.set(item.id, item);
    }
    if (kind === "plan") plans.set(item.path, { plan: item, arcs: [], threads: [], points: [], possibilities: [], order: [], unplaced: [],
      byThread: new Map(), byAnchor: new Map(), adopted: new Map(), positions: new Map() });
  }
  const lookup = (item, key, kinds, samePlan = false) => {
    const result = [];
    for (const link of plotList(item.fm[key])) {
      const dest = resolve(plotTarget(link), item.path);
      if (dest?.hidden) continue;
      const target = byPath.get(dest?.file?.path);
      if (!target || !kinds.includes(target.kind) || (samePlan && target.planPath !== item.planPath)) {
        issues.push({ item, key, reason: !dest ? "missing" : "wrong kind or plan" });
      } else if (result.includes(target)) issues.push({ item, key, reason: "duplicate link" });
      else result.push(target);
    }
    return result;
  };
  for (const item of byPath.values()) {
    if (item.kind === "plan") item.planPath = item.path;
    else if (item.kind !== "possibility") item.planPath = lookup(item, "plot_plan", ["plan"])[0]?.path;
  }
  for (const item of byPath.values()) {
    if (item.kind !== "possibility") continue;
    item.anchor = lookup(item, "plot_anchor", ["arc", "thread", "point"])[0];
    item.planPath = item.anchor?.planPath;
  }
  for (const item of byPath.values()) {
    const project = plans.get(item.planPath);
    if (!project) continue;
    const { fm } = item;
    for (const key of PLOT_PERIOD_LINKS) for (const link of plotList(fm[key])) {
      const dest = resolve(plotTarget(link), item.path);
      const target = dest && !dest.hidden && byPath.get(dest.file.path);
      if (!target?.planPath || target.planPath === item.planPath) continue;
      if (!incoming.has(target.path)) incoming.set(target.path, []);
      incoming.get(target.path).push({ item, key });
    }
    if (item.kind === "arc") project.arcs.push(item);
    if (item.kind === "thread") {
      item.arc = lookup(item, "plot_arc", ["arc"], true)[0];
      project.threads.push(item);
    }
    if (item.kind === "point") {
      item.threads = lookup(item, "plot_threads", ["thread"], true);
      item.origin = lookup(item, "plot_origin", ["possibility"], true)[0];
      item.depends = lookup(item, "plot_depends_on", ["point"], true).filter((point) => {
        if (point !== item) return true;
        issues.push({ item, key: "plot_depends_on", reason: "self link" });
        return false;
      });
      const linked = resolve(plotTarget(fm.plot_event), item.path);
      const event = linked && !linked.hidden && /^(event|historical event)$/i.test(String(linked.fm?.category ?? "")) ? linked : null;
      if (fm.plot_event && !event && !linked?.hidden) issues.push({ item, key: "plot_event", reason: linked ? "wrong kind" : "missing" });
      const ownDate = azurLoreDate(fm.plot_date);
      const eventDate = azurLoreDate(event?.fm.start);
      if (String(fm.plot_date ?? "").trim() && !ownDate) issues.push({ item, key: "plot_date", reason: "invalid date" });
      if (ownDate && eventDate && (loreDateBefore(ownDate, eventDate) || loreDateBefore(eventDate, ownDate))) {
        issues.push({ item, key: "plot_date", reason: "differs from linked event" });
      }
      item.date = eventDate || ownDate;
      project.points.push(item);
      for (const thread of item.threads) {
        if (!project.byThread.has(thread)) project.byThread.set(thread, []);
        project.byThread.get(thread).push(item);
      }
      if (item.origin) {
        if (project.adopted.has(item.origin)) issues.push({ item, key: "plot_origin", reason: "adopted more than once" });
        else project.adopted.set(item.origin, item);
      }
    }
    if (item.kind === "possibility") {
      item.rejoin = lookup(item, "plot_rejoin", ["point"], true)[0];
      project.possibilities.push(item);
      if (!project.byAnchor.has(item.anchor)) project.byAnchor.set(item.anchor, []);
      project.byAnchor.get(item.anchor).push(item);
    }
  }
  for (const project of plans.values()) {
    project.order = lookup(project.plan, "plot_order", ["point"], true);
    project.positions = new Map(project.order.map((point, position) => [point, position]));
    project.unplaced = project.points.filter((point) => !project.positions.has(point)).sort(plotCompare);
    const paidOff = new Set();
    for (const point of project.points) {
      if (point.status === "dropped") continue;
      const position = project.positions.get(point);
      for (const setup of point.depends) {
        if (setup.status === "dropped") continue;
        const setupPosition = project.positions.get(setup);
        if (position != null && setupPosition != null && setupPosition >= position) {
          issues.push({ item: point, key: "plot_depends_on", reason: "setup comes after the payoff in story order" });
        } else paidOff.add(setup);
      }
    }
    for (const point of project.points) if (point.fm.plot_expect_payoff === true && point.status !== "dropped" && !paidOff.has(point)) {
      issues.push({ item: point, key: "plot_expect_payoff", reason: "no later payoff in this view" });
    }
    for (const key of ["arcs", "threads", "possibilities"]) project[key].sort(plotCompare);
  }
  for (const [id, items] of duplicates) {
    byId.delete(id);
    for (const item of items) issues.push({ item, key: "plot_id", reason: "duplicate ID" });
  }
  return { plans, byPath, byId, issues, incoming };
}

function plotPointsFor(project, item) {
  if (item.kind === "point") return [item];
  if (item.kind === "thread") return project.byThread.get(item) || [];
  if (item.kind === "arc") return project.points.filter((point) => point.threads.some((thread) => thread.arc === item));
  return project.points;
}

function openPlotPossibilities(project, item) {
  const anchors = new Set([item]);
  if (item.kind === "plan") for (const anchor of [...project.arcs, ...project.threads]) anchors.add(anchor);
  if (item.kind === "arc") for (const thread of project.threads) if (thread.arc === item) anchors.add(thread);
  if (item.kind !== "possibility") for (const point of plotPointsFor(project, item)) anchors.add(point);
  return project.possibilities.filter((option) => anchors.has(option.anchor) && option.status === "open" && !project.adopted.has(option));
}

function plotOrderChange(values, point, action, resolve, neighbor) {
  const next = plotList(values);
  const at = next.findIndex((link) => resolve(link) === point);
  if (action === "place" && at === -1) return [...next, plotLink(point)];
  const neighborAt = neighbor ? next.findIndex((link) => resolve(link) === neighbor) : -1;
  if (at === -1 && !neighbor) return next;
  if (action === "unplace") return next.filter((link) => resolve(link) !== point);
  if (neighborAt === -1 || at === neighborAt) return next;
  const link = at === -1 ? plotLink(point) : next.splice(at, 1)[0];
  const target = next.findIndex((value) => resolve(value) === neighbor);
  next.splice(target + (action === "later" ? 1 : 0), 0, link);
  return next;
}

module.exports = { PLOT_TYPES, PLOT_STATES, PLOT_LABELS, PLOT_FOLDER, PLOT_FIELDS, PLOT_PERIOD_LINKS, plotKind, plotList, plotText, plotLink,
  plotTarget, plotFolderPath, plotName, plotCompare, buildPlotIndex, plotPointsFor, openPlotPossibilities, plotOrderChange, plotYears, plotInYears };

"use strict";

const { graphAdjacency, forceGraphLayout, hash } = require("./graph-core");
const { PLOT_PERIOD_LINKS, plotKind, plotList, plotName, plotTarget } = require("./plot-model");

const NODE_TYPES = {
  plan: { label: "Plan", icon: "route", color: "var(--text-accent)" },
  arc: { label: "Arc", icon: "git-fork", color: "var(--az-faction, var(--color-purple))" },
  thread: { label: "Thread", icon: "git-branch", color: "var(--az-house, var(--color-blue))" },
  point: { label: "Plot point", icon: "milestone", color: "var(--interactive-accent)" },
  possibility: { label: "Possibility", icon: "split", color: "var(--az-species, var(--color-purple))" },
  character: { label: "Character", icon: "user-round", color: "var(--az-char, var(--color-orange))" },
  lore: { label: "Lore", icon: "library-big", color: "var(--az-location, var(--color-green))" },
  event: { label: "Historical event", icon: "calendar-days", color: "var(--az-event, var(--color-cyan))" },
  manuscript: { label: "Manuscript", icon: "book-open", color: "var(--az-muted, var(--text-muted))" },
  draft: { label: "Draft", icon: "file-pen-line", color: "var(--az-muted, var(--text-muted))" },
};

const PLOT_CONNECTIONS = {
  plot_leads_to: { label: "Leads to", tone: "story", from: ["point"], to: ["point"], arrow: true },
  plot_depends_on: { label: "Depends on", edge: "Sets up", tone: "story", from: ["point"], to: ["point"], arrow: true, reverse: true },
  plot_rejoin: { label: "Rejoins at", tone: "branch", from: ["possibility"], to: ["point"], arrow: true, single: true },
  plot_anchor: { label: "Branches from", edge: "Could lead to", tone: "branch", from: ["possibility"], to: ["arc", "thread", "point"], arrow: true, reverse: true, single: true, required: true },
  plot_arc: { label: "Belongs to arc", edge: "Contains thread", tone: "structure", from: ["thread"], to: ["arc"], reverse: true, single: true },
  plot_threads: { label: "Advances thread", edge: "Contains point", tone: "structure", from: ["point"], to: ["thread"], reverse: true },
  plot_characters: { label: "Features character", tone: "cast", to: ["character"] },
  plot_event: { label: "Records event", tone: "reference", from: ["point"], to: ["event"], single: true },
  plot_draft: { label: "Appears in draft", tone: "reference", from: ["point"], to: ["draft"] },
  plot_manuscript: { label: "Uses manuscript", tone: "reference", from: ["plan"], to: ["manuscript"], single: true },
  plot_lore: { label: "References lore", tone: "reference", to: ["character", "lore", "event"] },
  plot_connections: { label: "Relates to", tone: "reference" },
};

const AUTOMATIC = {
  plot_origin: { label: "Adopted as", tone: "branch", arrow: true, reverse: true },
  plot_plan: { label: "Contains", tone: "structure", reverse: true },
  plot_order: { label: "Next in story", tone: "sequence", arrow: true },
};

const RELATION_TONES = { story: "Plot link", sequence: "Story order", branch: "Possible path", structure: "Membership", cast: "Character", related: "Related plot notes", reference: "Reference" };
const TONE_PRIORITY = ["branch", "story", "structure", "cast", "related", "reference", "sequence"];

function primaryPlotLink(links) {
  return links.reduce((best, next) => TONE_PRIORITY.indexOf(next.tone) < TONE_PRIORITY.indexOf(best.tone) ? next : best);
}

function projectPlotScene(graph, { hidden = new Set(), selected, focused = false, references = false, sequence = true, include = () => true } = {}) {
  const neighbors = focused && selected ? new Set([selected, ...(graph.adj.get(selected) || []).map(({ to }) => to)]) : null;
  const allowed = (id) => !hidden.has(graph.nodes.get(id).kind) && (!neighbors || neighbors.has(id)) && include(graph.nodes.get(id));
  const nodes = new Map(Array.from(graph.nodes).filter(([id, node]) => allowed(id) && (node.item || references || id === selected)));
  const edges = [];
  for (const pair of graph.edges) {
    if (!allowed(pair.a) || !allowed(pair.b)) continue;
    const nearby = pair.a === selected || pair.b === selected;
    const crossPeriod = graph.nodes.get(pair.a).period || graph.nodes.get(pair.b).period;
    if (crossPeriod && !references && !nearby) continue;
    const showReferences = references || nearby && (crossPeriod || graph.nodes.get(selected)?.kind !== "plan");
    let links = pair.links.filter((link) => (sequence || link.tone !== "sequence") && (showReferences || link.tone !== "reference"));
    if (links.some((link) => link.tone === "story" || link.tone === "branch")) links = links.filter((link) => link.tone !== "sequence");
    if (!links.length) continue;
    for (const id of [pair.a, pair.b]) nodes.set(id, graph.nodes.get(id));
    edges.push({ ...pair, links, primary: primaryPlotLink(links) });
  }
  return { nodes, edges };
}

function plotNodeKind(fm) {
  return plotKind(fm) || (/^character$/i.test(fm?.category || "") ? "character"
    : /^(historical event|event)$/i.test(fm?.category || "") ? "event" : fm?.category ? "lore" : /^manuscript$/i.test(fm?.type || "") ? "manuscript" : "draft");
}

function plotConnectionOptions(source, target) {
  if (!plotKind(source.fm) || source.path === target.path) return [];
  const acrossPlans = target.planPath && source.planPath && target.planPath !== source.planPath;
  return Object.entries(PLOT_CONNECTIONS).filter(([key, spec]) => (!acrossPlans || PLOT_PERIOD_LINKS.has(key)) &&
    (!spec.from || spec.from.includes(source.kind)) && (!spec.to || spec.to.includes(target.kind)));
}

const metadataLabel = (key) => key.replace(/[-_]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());
const isMetaLink = (value) => /^(?:!?\[\[[^\]]+\]\]|!?\[[^\]]*\]\([^)]+\))$/.test(value.trim());
const managed = new Set([...Object.keys(PLOT_CONNECTIONS), ...Object.keys(AUTOMATIC), "plot_id", "author", "visible_to", "cover_image", "aliases"]);

function buildPlotGraph(project, resolve, index) {
  const nodes = new Map(), pairs = new Map();
  const owned = [project.plan, ...project.arcs, ...project.threads, ...project.order, ...project.unplaced, ...project.possibilities];
  for (const item of owned) {
    const position = project.positions.get(item);
    nodes.set(item.path, { ...item, item, order: position == null ? null : position + 1, name: item.title, category: item.kind, id: item.path, degree: 0 });
  }
  const addPeriodNote = (item) => {
    const period = index?.plans.get(item?.planPath)?.plan;
    if (period && !nodes.has(item.path)) nodes.set(item.path, { ...item, name: item.title, id: item.path, degree: 0, period: period.title });
  };
  const edge = (owner, destination, key, spec) => {
    if (!nodes.has(destination) || destination === owner) return;
    const from = spec.reverse ? destination : owner, to = spec.reverse ? owner : destination;
    const [a, b] = from < to ? [from, to] : [to, from];
    const id = JSON.stringify([a, b]);
    if (!pairs.has(id)) pairs.set(id, { id, a, b, links: [] });
    const links = pairs.get(id).links;
    if (!links.some((link) => link.key === key && link.owner === owner && link.destination === destination)) {
      links.push({ owner, destination, from, to, key, label: spec.edge || spec.label, tone: spec.tone, arrow: !!spec.arrow });
    }
  };
  const metadata = (node, addReferences) => {
    for (const [key, values] of Object.entries(node.fm || {})) {
      const known = Object.hasOwn(PLOT_CONNECTIONS, key) ? PLOT_CONNECTIONS[key] : key === "plot_origin" && AUTOMATIC[key];
      if (!known && managed.has(key)) continue;
      for (const value of plotList(values)) {
        if (!known && !isMetaLink(value)) continue;
        const reference = resolve(plotTarget(value), node.path);
        if (!reference || reference.hidden) continue;
        const destination = reference.file.path;
        if (!nodes.has(destination) && addReferences && !plotKind(reference.fm)) {
          const kind = plotNodeKind(reference.fm);
          const chapter = kind === "draft" && typeof reference.fm?.chapter_title === "string" ? reference.fm.chapter_title.trim() : "";
          const name = chapter || plotName(reference.file, reference.fm);
          nodes.set(destination, { id: destination, path: destination, file: reference.file, fm: reference.fm, kind, category: kind, name, title: name, degree: 0 });
        }
        if (addReferences && PLOT_PERIOD_LINKS.has(key)) addPeriodNote(index?.byPath.get(destination));
        const spec = known || { label: metadataLabel(key), tone: "reference" };
        const plotToPlot = plotKind(node.fm) && nodes.get(destination)?.item && spec.tone === "reference";
        edge(node.path, destination, key, plotToPlot ? { ...spec, tone: "related" } : spec);
      }
    }
  };
  for (const item of owned) {
    if (item.kind === "arc" || item.kind === "thread" && !item.arc || item.kind === "point" && !item.threads.length && !item.origin) {
      edge(item.path, project.plan.path, "plot_plan", AUTOMATIC.plot_plan);
    }
    metadata(item, true);
  }
  for (const node of nodes.values()) if (!node.item && !node.period) metadata(node, false);
  for (const target of owned) for (const { item, key } of index?.incoming.get(target.path) || []) {
    addPeriodNote(item);
    edge(item.path, target.path, key, PLOT_CONNECTIONS[key]);
  }
  for (let i = 1; i < project.order.length; i++) edge(project.order[i - 1].path, project.order[i].path, "plot_order", AUTOMATIC.plot_order);
  const edges = Array.from(pairs.values());
  for (const pair of edges) {
    nodes.get(pair.a).degree++;
    nodes.get(pair.b).degree++;
  }
  return { nodes, edges, adj: graphAdjacency(nodes, edges) };
}

const CENTRES = {
  plan: { x: -100, y: -290 }, arc: { x: -160, y: -185 }, thread: { x: -150, y: -95 },
  point: { x: 0, y: 0 }, possibility: { x: 240, y: 190 }, character: { x: -245, y: 150 },
  lore: { x: -275, y: 270 }, event: { x: 225, y: -210 }, manuscript: { x: 150, y: -260 }, draft: { x: 280, y: -135 },
};

function nodeSize(node) {
  const size = node.kind === "plan" ? 60 : node.kind === "point" ? 43 : 49;
  const width = Math.max(size, Math.min(142, 28 + Array.from(node.name).length * 4.9));
  return { width, height: size + 57, size };
}

function layoutPlotGraph(graph, pinned = new Map()) {
  const nodes = new Map(), centres = new Map(Object.entries(CENTRES)), counts = new Map();
  const core = projectPlotScene(graph);
  const primary = new Map();
  for (const node of graph.nodes.values()) {
    const centre = centres.get(node.kind);
    const angle = hash(node.id) * Math.PI * 2;
    const count = counts.get(node.kind) || 0;
    counts.set(node.kind, count + 1);
    const radius = 92 + Math.sqrt(count) * 48;
    const point = pinned.get(node.path);
    const placed = { ...node, ...nodeSize(node), x: point?.x ?? centre.x + radius * Math.cos(angle), y: point?.y ?? centre.y + radius * Math.sin(angle), fixed: !!point };
    nodes.set(node.id, placed);
    if (core.nodes.has(node.id)) primary.set(node.id, placed);
  }
  const primaryGraph = { nodes: primary, edges: core.edges };
  forceGraphLayout(primaryGraph, { centre: centres, k: 134, iterations: primary.size > 160 ? 34 : 76 });
  const referenceNodes = [...nodes.values()].filter((node) => !primary.has(node.id));
  for (const node of referenceNodes) {
    if (node.fixed) continue;
    const sources = (graph.adj.get(node.id) || []).map(({ to }) => primary.get(to)).filter(Boolean);
    if (!sources.length) continue;
    const [x, y] = sources.reduce(([x, y], point) => [x + point.x, y + point.y], [0, 0]);
    const angle = hash(node.id + "reference") * Math.PI * 2;
    node.x = x / sources.length + Math.cos(angle) * 145;
    node.y = y / sources.length + Math.sin(angle) * 130;
  }
  separate([...primary.values()]);
  separate([...nodes.values()], primary);
  return nodes;
}

function separate(points, primary = new Map()) {
  for (let pass = 0; pass < 18; pass++) {
    let moved = false;
    points.sort((a, b) => a.x - b.x);
    for (const [i, a] of points.entries()) {
      for (let j = i + 1; j < points.length; j++) {
        const b = points[j], dx = b.x - a.x, dy = b.y - a.y;
        if (dx > 164) break;
        const fixedA = a.fixed || primary.has(a.id), fixedB = b.fixed || primary.has(b.id);
        if (fixedA && fixedB) continue;
        const across = (a.width + b.width) / 2 + 16 - dx;
        const down = (a.height + b.height) / 2 + 11 - Math.abs(dy);
        if (across <= 0 || down <= 0) continue;
        const [x, y] = across < down ? [across, 0] : [0, Math.sign(dy || 1) * down];
        if (!fixedA) { a.x -= x / (fixedB ? 1 : 2); a.y -= y / (fixedB ? 1 : 2); }
        if (!fixedB) { b.x += x / (fixedA ? 1 : 2); b.y += y / (fixedA ? 1 : 2); }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

module.exports = { NODE_TYPES, PLOT_CONNECTIONS, RELATION_TONES, plotNodeKind, plotConnectionOptions, buildPlotGraph, projectPlotScene, layoutPlotGraph };

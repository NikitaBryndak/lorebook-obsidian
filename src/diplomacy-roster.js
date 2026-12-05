"use strict";
const { azurLoreDate, loreRangeStart, loreRangeEnd } = require("./calendar");
const isFactionNode = (node) => node.actor === "organization";
const comparePath = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const spansOf = (tie) => tie.periods
  ? [...tie.periods.map(({ from, to }) => ({
      s: azurLoreDate(from)?.year ?? -Infinity, e: azurLoreDate(to)?.year ?? null,
      startOrdinal: loreRangeStart(from), endOrdinal: to === null ? null : loreRangeEnd(to),
    })), ...(tie.historySpans || [])]
  : tie.historySpans || [{ s: -Infinity, e: null }];
function factionRosters(graph) {
  const rosters = new Map();
  for (const node of graph.nodes.values()) if (isFactionNode(node)) rosters.set(node.id, { members: new Map(), allies: new Map() });
  const add = (group, other, kind, tie) => {
    const node = graph.nodes.get(other), map = rosters.get(group)?.[kind];
    if (!map || (!node?.actor && !node?.unresolved)) return;
    if (!map.has(other)) map.set(other, { node, spans: [] });
    map.get(other).spans.push(...spansOf(tie));
  };
  for (const { ties } of graph.edges) for (const tie of ties) {
    const { key, from, to } = tie;
    if (key === "contains") add(from, to, "members", tie);
    else if (key === "members" || key === "parent_factions") add(to, from, "members", tie);
    else if (key === "allies") { add(from, to, "allies", tie); add(to, from, "allies", tie); }
  }
  const sort = (a, b) => a.node.name.localeCompare(b.node.name) || comparePath(a.node.id, b.node.id);
  const out = new Map();
  for (const [group, { members, allies }] of rosters) {
    const indirect = new Map();
    for (const ally of allies.values()) for (const member of rosters.get(ally.node.id)?.members.values() || []) {
      if (member.node.id === group || isFactionNode(member.node) || member.node.unresolved) continue;
      if (!indirect.has(member.node.id)) indirect.set(member.node.id, { node: member.node, routes: [] });
      indirect.get(member.node.id).routes.push({ via: ally.node, alliance: ally.spans, membership: member.spans });
    }
    out.set(group, { members: [...members.values()].sort(sort), allies: [...allies.values()].sort(sort), indirect: [...indirect.values()].sort(sort) });
  }
  return out;
}
function overlaps(spans, from, to) {
  if (from === null || from === undefined) return spans.length > 0;
  if (to === null || to === undefined) to = from;
  return spans.some((s) => s.s <= to && (s.e === null || s.e >= from));
}
function routesOverlap(route, from, to) {
  if (from === null || from === undefined) { from = -Infinity; to = Infinity; }
  else if (to === null || to === undefined) to = from;
  const start = (span) => span.startOrdinal ?? span.s * 10000;
  const end = (span) => span.endOrdinal ?? (span.e ?? Infinity) * 10000 + 9999;
  return route.alliance.some((a) => route.membership.some((m) =>
    Math.max(start(a), start(m), from * 10000) <= Math.min(end(a), end(m), to * 10000 + 9999)));
}
function visibleRoster(roster, isPresent, from, to, current = false) {
  const active = (spans) => current ? spans.some((span) => span.e === null) : overlaps(spans, from, to);
  const members = roster.members.filter((e) => isPresent(e.node) && active(e.spans)).map(({ node }) => ({ node }));
  const occupied = new Set(members.map((e) => e.node.id));
  const allies = roster.allies.filter((e) => isPresent(e.node) && !occupied.has(e.node.id) && active(e.spans)).map(({ node }) => ({ node }));
  for (const e of allies) occupied.add(e.node.id);
  for (const entry of roster.indirect || []) {
    if (occupied.has(entry.node.id) || !isPresent(entry.node)) continue;
    const via = entry.routes.filter((r) => isPresent(r.via) &&
      (current ? active(r.alliance) && active(r.membership) : routesOverlap(r, from, to)))
      .map((r) => r.via).sort((a, b) => a.name.localeCompare(b.name) || comparePath(a.id, b.id));
    if (via.length) allies.push({ node: entry.node, via });
  }
  allies.sort((a, b) => a.node.name.localeCompare(b.node.name) || comparePath(a.node.id, b.node.id));
  return [{ label: "Members", entries: members }, { label: "Allies", entries: allies }];
}
module.exports = { factionRosters, isFactionNode, visibleRoster };

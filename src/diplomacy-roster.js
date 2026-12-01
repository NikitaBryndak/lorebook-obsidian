"use strict";

const isFactionNode = (node) => node.actor === "organization";
const comparePath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Collect direct memberships and alliances from both directions. The faction graph keeps its own
// adjacency, while the roster can name people who have no card on the diplomacy map.
function factionRosters(graph) {
  const rosters = new Map();
  for (const node of graph.nodes.values()) {
    if (isFactionNode(node)) rosters.set(node.id, { members: new Map(), allies: new Map() });
  }
  const add = (group, other, kind) => {
    const node = graph.nodes.get(other);
    if (node.actor) rosters.get(group)?.[kind].set(other, node);
  };
  for (const { ties } of graph.edges) {
    for (const { key, from, to } of ties) {
      if (key === "contains") add(from, to, "members");
      else if (key === "members" || key === "parent_factions") add(to, from, "members");
      else if (key === "allies") {
        add(from, to, "allies");
        add(to, from, "allies");
      }
    }
  }

  const sort = (a, b) => a.node.name.localeCompare(b.node.name) || comparePath(a.node.id, b.node.id);
  const out = new Map();
  for (const [group, { members, allies }] of rosters) {
    const roster = { members: Array.from(members.values(), (node) => ({ node })), allies: new Map() };
    for (const [id, node] of allies) {
      if (!members.has(id)) roster.allies.set(id, { node });
    }
    // People from an allied faction appear with their affiliation. Direct links take precedence,
    // and sharing a member with a faction does not itself create an alliance between the groups.
    for (const faction of allies.values()) {
      for (const [id, node] of rosters.get(faction.id)?.members || []) {
        if (id === group || members.has(id) || isFactionNode(node)) continue;
        if (!roster.allies.has(id)) roster.allies.set(id, { node, via: [] });
        roster.allies.get(id).via?.push(faction);
      }
    }
    const allyEntries = Array.from(roster.allies.values()).sort(sort);
    for (const entry of allyEntries) entry.via?.sort((a, b) => a.name.localeCompare(b.name) || comparePath(a.id, b.id));
    out.set(group, { members: roster.members.sort(sort), allies: allyEntries });
  }
  return out;
}

function visibleRoster(roster, isPresent) {
  const columns = [];
  for (const [key, label] of [["members", "Members"], ["allies", "Allies"]]) {
    const entries = [];
    for (const { node, via } of roster[key]) {
      if (!isPresent(node)) continue;
      const affiliations = via?.filter(isPresent);
      if (via && !affiliations.length) continue;
      entries.push({ node, via: affiliations });
    }
    columns.push({ label, entries });
  }
  return columns;
}

module.exports = {
  factionRosters,
  isFactionNode,
  visibleRoster,
};

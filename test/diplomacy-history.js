"use strict";
const assert = require("assert");
const { diplomacyHistory } = require("../src/diplomacy-history");
const nodes = new Map([["P", { id: "P", actor: "character" }], ...["A", "B", "C"].map((id) => [id, { id, actor: "organization" }])]);
const flat = (v) => Array.isArray(v) ? v : v == null || v === "" ? [] : [v];
const row = (name, category, fm) => ({ path: name, name, type: "History", category, fm });
const membership = (start, end) => row("membership", "Faction Membership", { membership_character: "P", membership_faction: "A", start, end });
const transfer = (name, from, to, start) => row(name, "Faction Transfer", { membership_character: "P", membership_from: from, membership_faction: to, start });
const build = (entries) => diplomacyHistory(entries, nodes, (target) => nodes.has(target) ? target : null, flat, (x) => x);
const periods = (result, faction) => result.records.filter((r) => r.kind === "membership" && r.parties[1].id === faction).map((r) => [r.startYear, r.endYear]);
let result = build([membership("0100-04-01"), transfer("leave", "A", "B", "0110-01-01")]);
assert.deepStrictEqual(periods(result, "A"), [[100, 109]], "explicit start must replace inferred beginning");
assert.deepStrictEqual(periods(result, "B"), [[110, null]]);
result = build([membership("0110-10-01"), transfer("earlier", "A", "B", "0110-03-01")]);
assert.deepStrictEqual(periods(result, "A"), [[110, null], [-Infinity, 110]], "earlier same-year departure cannot truncate a later membership");
result = build([transfer("leave", "A", "B", "0100-02-01"), transfer("return", "B", "A", "0101-02-01"), transfer("again", "A", "C", "0102-02-01")]);
assert.deepStrictEqual(periods(result, "A"), [[-Infinity, 100], [101, 102]], "rejoining retains both spells");
result = build([transfer("one", "A", "B", "0100-03-01"), transfer("two", "A", "C", "0100-03-01")]);
assert.deepStrictEqual(periods(result, "A"), [], "simultaneous ambiguous transitions do not infer a period");
assert.strictEqual(result.byNode.get("P").length, 2, "ambiguous records remain visible in history");
result = build([membership("0100-13-01"), membership("0100-03-02", "0100-03-01"), transfer("bad", "A", "B", "0100-00-01")]);
assert.strictEqual(result.records.length, 0, "invalid and reversed dates are rejected");
result = build([row("private", "Treaty", { treaty_parties: ["A", "hidden"], start: "0100-01-01" })]);
assert.strictEqual(result.byNode.size, 0, "unresolved participants do not leak history");
console.log("diplomacy history tests passed");
const Module = require("module");
const originalLoad = Module._load;
Module._load = function(request, ...args) { return request === "obsidian" ? new Proxy({}, { get: () => class {} }) : originalLoad.call(this, request, ...args); };
const W = require("../src/world-graph-model");
const entry = (name, category, fm = {}, type = "Encyclopedia") => ({ path: name, name, category, type, fm });
const graphEntries = [entry("P", "Character"), entry("A", "Faction", { rivals: ["B"] }), entry("B", "Faction"), entry("C", "Faction"),
  entry("T", "Treaty", { treaty_parties: ["A", "B"], start: "0100-01-01", end: "0110-01-01" }, "History"),
  entry("M", "Faction Membership", { membership_character: "P", membership_faction: "C", start: "0100-01-01" }, "History")];
const world = W.buildWorldGraph(graphEntries, (x) => x);
const diplomacy = W.diplomacyFilter(world);
assert.strictEqual(diplomacy.diplomacyHistory.get("C")[0].path, "M");
assert.ok(W.yearSpan(diplomacy).min <= 100);
const before = W.filterGraph(diplomacy, { year: 99 });
assert.deepStrictEqual(before.edges[0].keys, ["rivals"], "inactive treaty does not leak through an active rival edge");
assert.ok(!before.nodes.has("C"));
assert.ok(W.filterGraph(diplomacy, { year: 100 }).nodes.has("C"), "active roster shows faction without active edges");
assert.ok(W.filterGraph(diplomacy, { year: 100 }).edges[0].keys.includes("allies"));
assert.deepStrictEqual(W.filterGraph(diplomacy, { year: 111 }).edges[0].keys, ["rivals"]);

const switched = W.diplomacyFilter(W.buildWorldGraph([
  entry("P", "Character", { members: ["A"] }),
  entry("A", "Faction", { members: ["P"] }), entry("B", "Faction"), entry("C", "Faction"),
  transfer("switch", "A", "B", "0110-06-01"),
  row("before-switch", "Treaty", { treaty_parties: ["B", "C"], start: "0110-01-01", end: "0110-02-01" }),
], (x) => x));
const namesIn = (faction, year, column) => W.rosterInRange(switched.nodes.get(faction).roster, year)[column]
  .entries.map(({ node }) => node.id);
assert.deepStrictEqual(namesIn("A", 109, 0), ["P"]);
assert.deepStrictEqual(namesIn("A", 111, 0), [], "both sides of the older membership yield to the transfer");
assert.deepStrictEqual(namesIn("B", 110, 0), ["P"], "a midyear arrival belongs to that year's roster");
assert.deepStrictEqual(namesIn("C", 110, 1), ["B"], "indirect allies need overlapping dates, even when the events share a year");
const logged = W.diplomacyFilter(W.buildWorldGraph([
  entry("P", "Character", { members: ["A"] }),
  entry("A", "Faction", { members: ["P"], membership_log: ["joined 0100-01-01 [[P]]", "left 0110-05-01 [[P]]"] }),
], (x) => x));
assert.deepStrictEqual(logged.diplomacyHistory.get("P").map((record) => record.kind), ["joined", "left"]);
assert.strictEqual(W.rosterInRange(logged.nodes.get("A").roster, 105)[0].entries.length, 1);
assert.strictEqual(W.rosterInRange(logged.nodes.get("A").roster, 111)[0].entries.length, 0);
assert.strictEqual(W.rosterInRange(logged.nodes.get("A").roster, null, null, true)[0].entries.length, 0);

const pendingEntries = [
  entry("A", "Faction", { members: ["[[Roy]]", "[[Roy|Duplicate]]", "[[Hidden]]"], allies: ["[[B]]", "[[Later/Friend.md|Friend]]"] }),
  entry("B", "Faction"), entry("C", "Faction", { members: ["[[Unknown]]"] }), entry("P", "Character", { friends: ["[[Roy]]"] }),
];
const pendingPaths = new Map([["B", "B"], ["Hidden", "Private/Hidden.md"]]);
const pendingWorld = W.buildWorldGraph(pendingEntries, (name) => pendingPaths.get(name), { showUnresolved: true });
const pending = W.diplomacyFilter(pendingWorld);
const roster = W.rosterInRange(pending.nodes.get("A").roster, null, null, true);
assert.deepStrictEqual(roster.map((group) => group.entries.map(({ node }) => [node.name, node.unresolved])),
  [[["Roy", "Roy"]], [["B", undefined], ["Friend", "Later/Friend.md"]]]);
assert.deepStrictEqual(W.rosterInRange(pending.nodes.get("B").roster, 100)[1].entries.map(({ node }) => node.name), ["A"],
  "unresolved members do not become indirect allies");
assert.ok(W.filterGraph(pending, {}).nodes.has("C"), "a faction with only unresolved entries can open its dossier");
const unresolvedIn = (graph) => [...W.filterGraph(graph, {}).nodes].map((id) => graph.nodes.get(id))
  .filter((node) => node.unresolved).map((node) => [node.sourcePath, node.name]).sort();
assert.deepStrictEqual(unresolvedIn(pendingWorld), [["A", "Friend"], ["A", "Roy"], ["C", "Unknown"]]);
assert.deepStrictEqual(unresolvedIn(pending), [["A", "Friend"]], "unresolved members stay in the roster, not on the diplomacy graph");
assert.ok(!pending.edges.some((edge) => edge.ties.some((tie) => tie.unresolvedMember)));
assert.strictEqual(W.shortestPath(pendingWorld, "P", "A"), null, "missing links do not connect unrelated notes");
const hiddenWorld = W.buildWorldGraph(pendingEntries, (name) => pendingPaths.get(name), { showUnresolved: false });
const hiddenDiplomacy = W.diplomacyFilter(hiddenWorld);
assert.deepStrictEqual(unresolvedIn(hiddenWorld), []);
assert.deepStrictEqual(unresolvedIn(hiddenDiplomacy), []);
assert.deepStrictEqual(W.rosterInRange(hiddenDiplomacy.nodes.get("A").roster, null, null, true)[0].entries, []);
pendingPaths.set("Roy", "Roy");
const resolved = W.diplomacyFilter(W.buildWorldGraph([...pendingEntries, entry("Roy", "Character")], (name) => pendingPaths.get(name), { showUnresolved: true }));
assert.deepStrictEqual(W.rosterInRange(resolved.nodes.get("A").roster, 100)[0].entries.map(({ node }) => [node.name, node.unresolved]), [["Roy", undefined]]);
console.log("diplomacy graph tests passed");

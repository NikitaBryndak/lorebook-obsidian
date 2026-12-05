"use strict";
const assert = require("assert");
const { datedImageLine, datedImagesForYear, parseDatedImages } = require("../src/dated-images");
const { removeGeneratedInspiration } = require("../src/inspiration-images");
const gallery = [
  "<!-- lorebook:inspiration:start -->", "## Inspiration", "", "![[Face.png]]", "",
  "*Years 600-650*", "", "![[Clothes.png]]", "<!-- lorebook:inspiration:end -->", "", "",
].join("\n");
const note = '---\ntype: Encyclopedia\ninspiration_images: [".. [[Face.png]]"]\n---\n# Person\n\n';
const manual = "## Inspiration\n\n![[Hand-picked.png]]\n";
const edited = gallery.replace("![[Face.png]]", "A handwritten caption.\n\n![[Face.png]]");
assert.strictEqual(removeGeneratedInspiration(note + gallery + manual), note + manual);
assert.strictEqual(removeGeneratedInspiration(note + gallery + gallery + manual), note + manual);
assert.strictEqual(removeGeneratedInspiration(note + manual), note + manual);
assert.strictEqual(removeGeneratedInspiration(note + edited + gallery + manual), note + edited + manual);
const fenced = "~~~md\n" + gallery + "~~~\n\n";
assert.strictEqual(removeGeneratedInspiration(note + fenced + gallery + manual), note + fenced + manual);
const crlf = (text) => text.replace(/\n/g, "\r\n");
assert.strictEqual(removeGeneratedInspiration(crlf(note + gallery + manual)), crlf(note + manual));
assert.deepStrictEqual(datedImagesForYear(["0600..0650 [[First.png]]", "0600..0650 [[Second.png]]", "0651.. [[Older.png]]"], 640).map((row) => row.image), ["[[First.png]]", "[[Second.png]]"]);
assert.deepStrictEqual(datedImagesForYear(["0600..0650 [[First.png]]", "0651.. [[Older.png]]"], 651).map((row) => row.image), ["[[Older.png]]"]);
assert.deepStrictEqual(datedImagesForYear(["0651..0600 [[Invalid.png]]"], 640), []);
const captionedPortrait = { from: 600, to: 650, image: "[[Images/Winter guard.png|Portrait]]", description: "Winter uniform\nWorn at [[Citadel]]." };
assert.deepStrictEqual(datedImagesForYear([datedImageLine(captionedPortrait)], 640), [captionedPortrait]);
assert.deepStrictEqual(parseDatedImages([".. Images/Old portrait.png"]), [{ from: null, to: null, image: "Images/Old portrait.png", description: "" }]);
const datedPortrait = { ...captionedPortrait, from: "0640-06-07", to: 640 };
const portraitRow = datedImageLine(datedPortrait);
assert.deepStrictEqual(datedImagesForYear([portraitRow], 640), [datedPortrait]);
assert.deepStrictEqual(datedImagesForYear([portraitRow], "0640-06-06"), []);
assert.deepStrictEqual(datedImagesForYear([portraitRow], "0640-06-07"), [datedPortrait]);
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
result = build([membership("0100-03-02", 100), transfer("leave", "A", "B", "0101")]);
assert.deepStrictEqual(periods(result, "A"), [[100, 100]], "a year-only end includes full dates within the year");
assert.deepStrictEqual(periods(result, "B"), [[101, null]]);
assert.strictEqual(result.byNode.get("P")[1].start, "0101");
result = build([row("private", "Treaty", { treaty_parties: ["A", "hidden"], start: "0100-01-01" })]);
assert.strictEqual(result.byNode.size, 0, "unresolved participants do not leak history");
console.log("diplomacy history tests passed");
const Module = require("module");
const originalLoad = Module._load;
Module._load = function(request, ...args) { return request === "obsidian" ? new Proxy({}, { get: () => class {} }) : originalLoad.call(this, request, ...args); };
const W = require("../src/world-graph-model");
const houseGraph = W.diplomacyFilter(W.buildWorldGraph([
  { path: "House", name: "House Targarian", category: "House", fm: { members: ["Alice"] } },
  { path: "Alice", name: "Alice", category: "Character", fm: {} },
  { path: "Bob", name: "Bob", category: "Character", fm: { members: ["House"] } },
], (name) => name));
assert.deepStrictEqual(W.rosterInRange(houseGraph.nodes.get("House").roster, null, null, true)[0].entries.map(({ node }) => node.name), ["Alice", "Bob"]);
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
const mixedLog = W.diplomacyFilter(W.buildWorldGraph([
  entry("P", "Character"),
  entry("A", "Faction", { membership_log: ["joined 0100-06-01 [[P]]", "left 0100 [[P]]"] }),
], (x) => x));
assert.strictEqual(W.rosterInRange(mixedLog.nodes.get("A").roster, 100)[0].entries.length, 1);
assert.strictEqual(W.rosterInRange(mixedLog.nodes.get("A").roster, 101)[0].entries.length, 0);
const { houseLeadership, leadershipInRange } = require("../src/house-leadership");
const [mixedLeadership] = houseLeadership(["head 0100-06-01 0100 [[P]]"]);
assert.ok(leadershipInRange(mixedLeadership, { from: 100, to: 100 }));
assert.ok(!leadershipInRange(mixedLeadership, { from: "0100-05-01", to: "0100-05-31" }));
const { membershipLog } = require("../src/faction-membership-log");
assert.deepStrictEqual(membershipLog(["joined 0100 [[P]]", "left 0101-06-01 [[P]]"]).map(({ day }) => day.month), [undefined, 6]);

const datedTies = W.buildWorldGraph([
  entry("P", "Character", { members: ["[[A]]", "[[Missing]]"], allies: ["[[B]]"], relationship_periods: [
    "members 0100..0110 [[A]]", "members 0120.. [[A]]", "members ..0100 [[Missing]]", "allies 0130..0140 [[B]]",
  ] }),
  entry("A", "Faction", { members: ["[[P]]"] }), entry("B", "Faction"),
], (name) => ["P", "A", "B"].includes(name) ? name : undefined, { showUnresolved: true });
const datedRoster = W.diplomacyFilter(datedTies);
const affiliations = (faction, year, column) => W.rosterInRange(datedRoster.nodes.get(faction).roster, year)[column].entries.map(({ node }) => node.id);
assert.deepStrictEqual(affiliations("A", 110, 0), ["P"]);
assert.deepStrictEqual(affiliations("A", 111, 0), [], "an undated reciprocal roster link does not fill the gap");
assert.deepStrictEqual(affiliations("A", 120, 0), ["P"]);
assert.deepStrictEqual(affiliations("B", 129, 1), []);
assert.deepStrictEqual(affiliations("B", 130, 1), ["P"]);
assert.deepStrictEqual(W.yearSpan(datedRoster), { min: 100, max: 140 });
assert.ok(W.filterGraph(datedTies, { year: 100 }).nodes.has("\u0000missing"));
assert.ok(!W.filterGraph(datedTies, { year: 101 }).nodes.has("\u0000missing"));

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

const { layoutDiplomacyClusters, clusterRim, updateClusterContour, territoryColor, inkThread,
  DIPLOMACY_EXPANSION_SCALE, rescaleDiplomacyCamera } = require("../src/diplomacy-clusters");
const layout = layoutDiplomacyClusters(
  [{ id: "A", name: "Guild", x: -44, y: 52 }, { id: "B", name: "Order", x: 125, y: -61 }],
  ({ id }) => id === "A" ? Array.from({ length: 19 }, (_, index) => ({ node: { id: index }, ally: index === 18 })) : [],
);
const guild = layout.get("A"), order = layout.get("B");
assert.strictEqual(guild.members.length, 19);
assert.strictEqual(guild.members.find(({ node }) => node.id === 18).ally, true);
assert.ok(guild.members.every(({ x, y }) => Math.abs(x) + 42 < guild.width / 2 && y + 52 < guild.height / 2));
assert.strictEqual(order.x / DIPLOMACY_EXPANSION_SCALE, 125);
assert.strictEqual(order.y / DIPLOMACY_EXPANSION_SCALE, -61);
const camera = { x: 170, y: 100, k: 1.125 };
const expandedCamera = rescaleDiplomacyCamera(camera, true);
assert.strictEqual(expandedCamera.x + order.x * expandedCamera.k, camera.x + 125 * camera.k);
assert.strictEqual(expandedCamera.y + order.y * expandedCamera.k, camera.y - 61 * camera.k);
assert.deepStrictEqual(rescaleDiplomacyCamera(expandedCamera, false), camera);
const original = updateClusterContour(guild);
assert.match(original.path, /^M .* Q .* Z$/);
const portrait = guild.members.at(-1);
portrait.position = { x: 1200, y: 700 };
const extended = updateClusterContour(guild);
assert.ok(!extended.path.includes("NaN"));
assert.ok(extended.bounds.maxX > 1240 && extended.bounds.maxY > 752, "the outline follows portraits far beyond the original grid");
for (const dx of [-42, 42]) for (const dy of [-5, 52]) {
  const x = portrait.position.x + dx, y = portrait.position.y + dy;
  const length = Math.hypot(x, y);
  assert.ok(clusterRim(guild, x / length, y / length) > length, "portrait and label stay inside the map outline");
}
assert.ok(clusterRim(guild, 1, 0) < 500, "a long diagonal arm does not turn the rest of the outline into a rectangle");
delete portrait.position;
assert.deepStrictEqual(updateClusterContour(guild).bounds, original.bounds, "moving back contracts the territory");
assert.strictEqual(new Set(Array.from({ length: 12 }, (_, i) => territoryColor(i))).size, 12);
assert.strictEqual(clusterRim({ x: 0, y: 0 }, 1, 0), 0, "compact edges still begin at the node");
assert.match(inkThread(0, 0, 100, 0, .2), /^M 0 0 C .* S .* 100 0$/);
assert.notStrictEqual(inkThread(0, 0, 100, 0, .2), inkThread(0, 0, 100, 0, .8));

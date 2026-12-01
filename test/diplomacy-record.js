"use strict";
const assert = require("assert");
const Module = require("module");
const original = Module._load;
let parsed;
Module._load = function(request, ...args) { return request === "obsidian" ? { parseYaml: () => parsed } : original.call(this, request, ...args); };
const { generate, rebuildRecord, diplomacyRecordOptions } = require("../src/record");
const treaty = { type: "History", category: "Treaty", treaty_parties: ["[[A]]", "[[B]]"], start: "0100-01-02", end: "0110-03-04", caused_by: ["[[War]]"], led_to: ["[[Peace]]"] };
let text = generate(treaty, "Pact").join(" ");
for (const fact of ["treaty between [[A]] and [[B]]", "0100-01-02", "0110-03-04", "was caused by [[War]]", "led to [[Peace]]"]) assert.ok(text.includes(fact), fact);
assert.strictEqual((text.match(/was caused by/g) || []).length, 1);
text = generate({ type: "History", category: "Faction Membership", membership_character: "[[Person]]", membership_faction: "[[Guild]]", start: "0100-02-01" }, "Term").join(" ");
assert.ok(text.includes("[[Person]] as a member of [[Guild]]"));
text = generate({ type: "History", category: "Faction Transfer", membership_character: "[[Person]]", membership_from: "[[A]]", membership_faction: "[[B]]", start: new Date("0101-01-01T00:00:00Z") }, "Move").join(" ");
assert.ok(text.includes("[[Person]] transferring from [[A]] to [[B]]"));
assert.ok(text.includes("effective date 0101-01-01"));
const app = { metadataCache: { getFirstLinkpathDest: (name) => name === "Groups/Known" ? { path: name } : null, getFileCache: () => ({ frontmatter: { category: "Faction" } }) } };
const opts = diplomacyRecordOptions(app, "person.md");
const houseText = generate({
  type: "Encyclopedia", category: "House", house_type: "noble", house_words: "Stand together",
  heraldry: "A silver star", house_seat: "[[Citadel]]", house_head: "[[Ruler]]",
  house_heirs: ["[[Heir]]"], house_founders: ["[[Founder]]"],
}, "Craiz").join(" ");
for (const fact of ["noble house", "Stand together", "A silver star", "[[Citadel]]", "[[Ruler]]", "[[Heir]]", "[[Founder]]"]) {
  assert.ok(houseText.includes(fact), fact);
}
const { houseLeadership, leadershipInRange } = require("../src/house-leadership");
const leadership = houseLeadership(["head 0100-01-01 0110-12-31 [[Old]]", "heir 0105-01-01 * [[Heir]]", "head 0110-01-01 0100-01-01 [[Invalid]]"]);
assert.strictEqual(leadership.length, 2);
assert.ok(leadershipInRange(leadership[0], { from: 110, to: 110 }));
assert.ok(!leadershipInRange(leadership[0], { from: 111, to: 111 }));
assert.ok(!leadershipInRange(leadership[0], null));
assert.ok(leadershipInRange(leadership[1], null));
const leadershipText = generate({ type: "Encyclopedia", category: "House", house_leadership: leadership.map((entry) => entry.raw) }, "Craiz").join(" ");
assert.match(leadershipText, /\[\[Old\]\] was head of Craiz from 0100-01-01 through 0110-12-31/);
assert.match(leadershipText, /\[\[Heir\]\] was an heir of Craiz from 0105-01-01, with no end date recorded/);
const logText = generate({ type: "Encyclopedia", category: "Faction", membership_log: [
  "joined 0100-01-01 [[Person]]", "left 0110-05-01 [[Person]]",
] }, "Guild", opts).join(" ");
assert.match(logText, /\[\[Person\]\] joined Guild on 0100-01-01/);
assert.match(logText, /\[\[Person\]\] left Guild on 0110-05-01/);
text = generate({ type: "Encyclopedia", category: "Character", allies: ["[[Groups/Known]]", "[[Missing]]"] }, "Person", opts).join(" ");
assert.ok(text.includes("[[Known]] as an ally in an undated direct link"));
assert.ok(text.includes("unresolved alliance link pending verification"));
parsed = treaty;
const originalText = "---\ntype: History\n---\n\nBody\n";
const once = rebuildRecord(originalText, "Pact");
assert.strictEqual(rebuildRecord(once, "Pact"), once, "record update is idempotent");
assert.ok(once.includes("> [!azur-auto]- Record"));
assert.ok(once.includes("Body"));
parsed = {
  type: "Encyclopedia", category: "Faction",
  members: ["[[04 - Encyclopedia/Staisy]]", "[[04 - Encyclopedia/Fulcrum.md]]"],
  membership_log: ["joined 0100-01-02 [[04 - Encyclopedia/Staisy]]"],
  associated_locations: ["[[Atlas/NIS#District|the district]]", "[[#Local/Heading]]"],
};
const originalRoster = "---\ntype: Encyclopedia\n---\n\nBody [[Atlas/NIS]]\n\n> [!azur-auto]- Record (auto-generated)\n> - Old [[04 - Encyclopedia/Staisy]].\n";
const updated = rebuildRecord(originalRoster, "Chancellery", opts);
assert.ok(updated.includes("[[Staisy]] and [[Fulcrum]] as members in its undated roster"));
assert.ok(updated.includes("[[Staisy]] joined Chancellery on 0100-01-02"));
assert.ok(updated.includes("[[NIS#District|the district]] and [[#Local/Heading]]"));
assert.ok(updated.includes("Body [[Atlas/NIS]]"));
assert.ok(!updated.includes("04 - Encyclopedia/"));
assert.strictEqual(rebuildRecord(updated, "Chancellery", opts), updated);
console.log("diplomacy Record tests passed");

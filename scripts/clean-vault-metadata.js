#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { entryRelationshipPeriods, factionRoleTitle, parseFactionRole, parseRelationshipPeriod, periodLinkTarget } = require("../src/relationship-history");

// Optional properties where an empty value and a missing key mean the same thing.
const optional = new Set((
  "cover_image era start end associated_locations status threat_level species role allies members mentors " +
  "friends respect rivals enemies subordinates children deep_hatred afraid_of complicated family spouses " +
  "romantic parents partners lovers related_to creators part_of governing_faction parent_factions owners derived_from used_by"
).split(" "));
const keyLine = /^([A-Za-z_][\w-]*):[ \t]*(.*?)[ \t]*(?:\r?\n)?$/;
const isEmpty = /^(?:\[\]|\{\}|""|''|null|~)?$/;

function* notes(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* notes(file);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) yield file;
  }
}

function listText(line) {
  const raw = /^[ \t]+-[ \t]+(.+?)\s*$/.exec(line)?.[1];
  if (!raw) return null;
  if (raw.startsWith('"')) {
    try { return JSON.parse(raw); } catch { return null; }
  }
  if (/^'([^']|'')*'$/.test(raw)) return raw.slice(1, -1).replace(/''/g, "'");
  return /^[\w][\w .-]*$/.test(raw) ? raw : null;
}

function cleanMetadata(original, dedupeRoles) {
  const header = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(^---[ \t]*(?:\r?\n|$))/m.exec(original);
  if (!header || header.index) return null;
  const [, opening, frontmatter, closing] = header;
  const lines = frontmatter.match(/[^\n]*\n|[^\n]+$/g) || [];
  const fields = lines.flatMap((line, index) => {
    const match = keyLine.exec(line);
    return match ? [{ key: match[1], value: match[2], index }] : [];
  });
  if (!fields.some(({ key }) => key === "type")) return null;
  // Skip duplicate keys and unfamiliar top-level YAML syntax.
  const standard = lines.every((line) => /^\s*(?:$|#)|^[ \t]+\S/.test(line) || keyLine.test(line));
  if (!standard || new Set(fields.map(({ key }) => key)).size !== fields.length) return null;
  const remove = new Set();
  for (const { key, value, index } of fields) {
    if (!optional.has(key) || !isEmpty.test(value)) continue;
    if (lines[index + 1] && !keyLine.test(lines[index + 1])) continue;
    remove.add(index);
  }
  const list = (key) => {
    const field = fields.find((candidate) => candidate.key === key);
    if (!field || field.value) return [];
    const end = fields.find(({ index }) => index > field.index)?.index ?? lines.length;
    const result = lines.slice(field.index + 1, end).map((line, i) => ({
      text: listText(line), index: field.index + i + 1,
    }));
    // Skip lists with comments or unsupported YAML so retained entries keep their context.
    return result.every(({ text }) => typeof text === "string" && text) ? result : [];
  };
  const removeListEntries = (key, predicate) => {
    const entries = list(key);
    for (const { text, index } of entries) {
      if (predicate(text)) remove.add(index);
    }
    if (entries.length && entries.every(({ index }) => remove.has(index))) remove.add(entries[0].index - 1);
  };
  const category = fields.find(({ key }) => key === "category")?.value;
  if (/^(?:Character|"Character"|'Character')$/i.test(category || "")) {
    const roles = list("faction_roles").map(({ text }) => text);
    const target = (link) => periodLinkTarget(link).replace(/\.md$/i, "").toLowerCase();
    const explicit = roles.map(parseFactionRole).filter(Boolean);
    const factions = new Set(explicit.map(({ link }) => target(link)));
    const derived = entryRelationshipPeriods({ category: "Character", faction_roles: roles });
    removeListEntries("members", (text) => !text.includes("|") && factions.has(target(text)));
    removeListEntries("relationship_periods", (text) => {
      const legacy = parseRelationshipPeriod(text);
      return legacy?.key === "members" && !legacy.link.includes("|") && derived.some(({ link, from, to }) =>
        target(link) === target(legacy.link) && from === legacy.from && to === legacy.to);
    });
    if (dedupeRoles) {
      removeListEntries("role", (text) => explicit.filter((period) => factionRoleTitle(period.title) === text).length === 1);
    }
  }
  if (!remove.size) return null;
  const cleaned = opening + lines.filter((_, index) => !remove.has(index)).join("") + closing + original.slice(header[0].length);
  return { cleaned, removed: remove.size };
}

function main() {
  const args = process.argv.slice(2);
  const vault = args[0] && path.resolve(args[0]);
  if (!vault || !fs.existsSync(path.join(vault, ".obsidian"))) {
    throw new Error("Usage: node scripts/clean-vault-metadata.js <vault> [--dedupe-roles <vault-relative note>] [--apply]");
  }
  const roleFlag = args.indexOf("--dedupe-roles");
  const rolesFile = roleFlag < 0 ? null : path.resolve(vault, args[roleFlag + 1]);
  const changes = [];
  let scanned = 0;
  for (const file of notes(vault)) {
    scanned++;
    const original = fs.readFileSync(file, "utf8");
    const result = cleanMetadata(original, file === rolesFile);
    if (result) changes.push({ file, original, ...result });
  }
  const total = changes.reduce((sum, change) => sum + change.removed, 0);
  console.log("Scanned " + scanned + " notes. " + changes.length + " notes have " + total + " removable frontmatter lines.");
  if (!args.includes("--apply") || !changes.length) return;

  const backup = fs.mkdtempSync(vault + "-metadata-backup-");
  for (const { file, original } of changes) {
    const copy = path.join(backup, path.relative(vault, file));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, original, { flag: "wx" });
  }
  console.log("Backup: " + backup);
  let written = 0;
  for (const { file, original, cleaned } of changes) {
    if (fs.readFileSync(file, "utf8") !== original) {
      console.warn("Skipped changed note: " + path.relative(vault, file));
      continue;
    }
    const temporary = path.join(path.dirname(file), ".metadata-" + randomUUID() + ".tmp");
    fs.writeFileSync(temporary, cleaned, { flag: "wx" });
    try { fs.renameSync(temporary, file); }
    finally { fs.rmSync(temporary, { force: true }); }
    written++;
  }
  console.log("Updated " + written + " notes.");
  if (written !== changes.length) process.exitCode = 1;
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { cleanMetadata };

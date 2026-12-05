"use strict";

const { TFile } = require("obsidian");
const { TAG_FIELDS, TAG_PREFIXES } = require("./world-history");
const { azurIsEntryFm } = require("./world-scope");

const DUPLICATE_TITLE = "azur-duplicate-inline-title";

function hasDuplicateTitle(cache, basename) {
  const heading = cache?.headings?.[0];
  if (heading?.level !== 1 || heading.heading.trim().normalize() !== basename.trim().normalize()) return false;
  const line = heading.position.start.line;
  const frontmatterEnd = cache.frontmatterPosition?.end.line;
  if (line === 0 || line === frontmatterEnd + 1) return true;
  const content = cache.sections?.find(({ type }) => type !== "yaml" && type !== "frontmatter");
  return content?.type === "heading" && content.position.start.line === line;
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The classes a note's frontmatter asks for. Arrays use their first item; empty values are skipped. */
function tagClasses(fm) {
  const classes = [];
  if (!fm || typeof fm !== "object") return classes;
  for (const [key, prefix] of TAG_FIELDS) {
    let value = fm[key];
    if (Array.isArray(value)) value = value[0];
    if (value === null || value === undefined || typeof value === "object") continue;
    const slug = slugify(value);
    if (slug) classes.push(prefix + slug);
  }
  return classes;
}

/** Remove only the tag classes this feature adds, leaving every other class alone. */
function clearTagClasses(el) {
  el.classList.remove(DUPLICATE_TITLE);
  for (const cls of Array.from(el.classList)) {
    if (TAG_PREFIXES.some((prefix) => cls.startsWith(prefix))) el.classList.remove(cls);
  }
}

/** Re-tag one markdown leaf's container from its file's frontmatter. */
function applyTags(leaf, app) {
  const view = leaf && leaf.view;
  const el = view && view.containerEl;
  if (!el || !el.classList) return;
  clearTagClasses(el);
  const file = view.file;
  if (!(file instanceof TFile)) return;
  const cache = app.metadataCache.getFileCache(file);
  const fm = cache?.frontmatter;
  for (const cls of tagClasses(fm)) el.classList.add(cls);
  if (azurIsEntryFm(fm) && hasDuplicateTitle(cache, file.basename)) el.classList.add(DUPLICATE_TITLE);
}

module.exports = {
  applyTags,
  clearTagClasses,
  hasDuplicateTitle,
};

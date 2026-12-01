"use strict";

const { TFile } = require("obsidian");
const { TAG_FIELDS, TAG_PREFIXES } = require("./world-history");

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
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  for (const cls of tagClasses(fm)) el.classList.add(cls);
}

module.exports = {
  applyTags,
  clearTagClasses,
};

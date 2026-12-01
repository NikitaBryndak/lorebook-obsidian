"use strict";

const { COVER_IMAGE_RE } = require("./cover");

// ===== module: explorer =====
/**
 * Adds a category or file-kind mark before the name in the File Explorer.
 * The mark is drawn by CSS from data attributes, so no text is added to the tree.
 */
function azurExplorerMarks(plugin) {
  const obsidian = require("obsidian");
  const app = plugin && plugin.app;
  if (!app) return;

  const ATTR_CATEGORY = "data-azur-category";
  const ATTR_MARK = "data-azur-mark";
  const DEBOUNCE_MS = 250;

  let timer = null;
  let stopped = false;

  // Turn "Faction" into "faction" and "  High Risk!  " into "high-risk". Empty results become "other".
  const explorer_slug = (value) =>
    String(value)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "other";

  const firstText = (value) => {
    if (Array.isArray(value)) value = value.find((item) => typeof item === "string" && item.trim());
    return typeof value === "string" ? value.trim() : "";
  };

  const explorer_markFor = (file) => {
    if (!(file instanceof obsidian.TFile)) return "";
    if (file.extension.toLowerCase() !== "md") return COVER_IMAGE_RE.test(file.name) ? "Image" : "";
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (fm && Object.hasOwn(fm, "atlas_image")) return "Map";
    return firstText(fm?.category) || firstText(fm?.type) || "Note";
  };

  // Set or clear the two attributes on one explorer row.
  const explorer_setRow = (el, category) => {
    if (!category) {
      el.removeAttribute(ATTR_CATEGORY);
      el.removeAttribute(ATTR_MARK);
      return;
    }
    // Use the name's initial, whether it describes a category or a file kind.
    el.setAttribute(ATTR_CATEGORY, explorer_slug(category));
    el.setAttribute(ATTR_MARK, Array.from(category)[0].toUpperCase());
  };

  // Walk every explorer leaf and mark its file rows. Does nothing if the private fileItems list is missing.
  const explorer_applyAll = () => {
    if (stopped) return;
    try {
      app.workspace.getLeavesOfType("file-explorer").forEach((leaf) => {
        const view = leaf && leaf.view;
        const items = view && view.fileItems;
        if (!items || typeof items !== "object") return;
        Object.keys(items).forEach((path) => {
          const item = items[path];
          const row = item && item.selfEl;
          if (!row) return;
          explorer_setRow(row, explorer_markFor(app.vault.getAbstractFileByPath(path)));
        });
      });
    } catch (err) {
      console.error("Lorebook explorer marks: could not apply marks", err);
    }
  };

  // Collapse bursts of events into one pass, 250 ms after the last one.
  const explorer_schedule = () => {
    if (stopped) return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      explorer_applyAll();
    }, DEBOUNCE_MS);
  };

  const ws = app.workspace;
  const mc = app.metadataCache;
  const vault = app.vault;
  plugin.registerEvent(ws.on("layout-ready", explorer_schedule));
  plugin.registerEvent(ws.on("layout-change", explorer_schedule));
  plugin.registerEvent(mc.on("changed", explorer_schedule));
  plugin.registerEvent(mc.on("resolved", explorer_schedule));
  plugin.registerEvent(vault.on("rename", explorer_schedule));
  plugin.registerEvent(vault.on("create", explorer_schedule));

  // Layout-ready may already have fired when the plugin loads, so run one pass now.
  explorer_schedule();

  // On unload, stop pending passes and remove every attribute this feature added.
  plugin.register(() => {
    stopped = true;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    try {
      app.workspace.getLeavesOfType("file-explorer").forEach((leaf) => {
        const root = leaf && leaf.view ? leaf.view.containerEl : null;
        if (!root || !root.querySelectorAll) return;
        root.querySelectorAll("[" + ATTR_MARK + "], [" + ATTR_CATEGORY + "]").forEach((el) => {
          el.removeAttribute(ATTR_MARK);
          el.removeAttribute(ATTR_CATEGORY);
        });
      });
    } catch (err) {
      console.error("Lorebook explorer marks: could not clean up", err);
    }
  });
}

module.exports = {
  azurExplorerMarks,
};

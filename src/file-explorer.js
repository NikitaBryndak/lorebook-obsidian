"use strict";

const { TFile, setIcon } = require("obsidian");
const { COVER_IMAGE_RE } = require("./cover");

const ROW_SELECTOR = ".nav-file-title[data-path], .nav-folder-title[data-path]";
const MARK_CLASS = "azur-explorer-mark";

function firstText(value) {
  if (Array.isArray(value)) value = value.find((item) => typeof item === "string" && item.trim());
  return typeof value === "string" ? value.trim() : "";
}

function fileCategory(file, metadataCache) {
  if (file.extension.toLowerCase() !== "md") return COVER_IMAGE_RE.test(file.name) ? "Image" : "";
  const fm = metadataCache.getFileCache(file)?.frontmatter;
  if (fm && Object.hasOwn(fm, "atlas_image")) return "Map";
  return firstText(fm?.category) || firstText(fm?.type) || "Note";
}

function azurExplorerMarks(plugin) {
  const { workspace, vault, metadataCache } = plugin.app;
  const explorers = new Map();
  let timer = null;
  let stopped = false;

  function markRows(root) {
    for (const row of root.querySelectorAll(ROW_SELECTOR)) {
      const folder = row.classList.contains("nav-folder-title");
      const title = row.querySelector(":scope > .tree-item-inner");
      const file = folder ? null : vault.getAbstractFileByPath(row.getAttribute("data-path"));
      let mark = row.querySelector(":scope > ." + MARK_CLASS);
      if (!title || (!folder && !(file instanceof TFile))) {
        mark?.remove();
        continue;
      }
      const category = folder ? "" : fileCategory(file, metadataCache);
      const kind = folder ? "folder" : category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "file";
      const initial = category ? Array.from(category)[0].toLocaleUpperCase() : "";
      if (mark?.dataset.azurCategory === kind && mark.dataset.azurInitial === initial) continue;
      if (!mark) {
        mark = row.ownerDocument.createElement("span");
        mark.className = MARK_CLASS;
        mark.setAttribute("aria-hidden", "true");
        title.before(mark);
      }
      mark.dataset.azurCategory = kind;
      mark.dataset.azurInitial = initial;
      mark.textContent = initial;
      if (!category) setIcon(mark, folder ? "folder-closed" : "file");
    }
  }

  function clearExplorer(root) {
    explorers.get(root).disconnect();
    explorers.delete(root);
    for (const mark of root.querySelectorAll("." + MARK_CLASS)) mark.remove();
  }

  function refreshExplorers() {
    if (stopped) return;
    const roots = new Set();
    for (const leaf of workspace.getLeavesOfType("file-explorer")) {
      const root = leaf.view.containerEl?.querySelector(".nav-files-container");
      if (!root) continue;
      roots.add(root);
      if (!explorers.has(root)) {
        const observer = new root.ownerDocument.defaultView.MutationObserver((changes) => {
          // The tree renders visible rows on demand. Ignore mutations inside the marks themselves.
          const hasNewRows = changes.some((change) => change.type === "attributes" ||
            Array.from(change.addedNodes).some((node) => node.nodeType === 1 &&
              (node.matches(ROW_SELECTOR) || node.querySelector(ROW_SELECTOR))));
          if (hasNewRows) markRows(root);
        });
        observer.observe(root, { subtree: true, childList: true, attributeFilter: ["data-path"] });
        explorers.set(root, observer);
      }
      markRows(root);
    }
    for (const root of explorers.keys()) {
      if (!roots.has(root)) clearExplorer(root);
    }
  }

  function schedule() {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(refreshExplorers, 250);
  }

  plugin.registerEvent(workspace.on("layout-change", schedule));
  plugin.registerEvent(metadataCache.on("changed", schedule));
  plugin.registerEvent(metadataCache.on("resolved", schedule));
  plugin.registerEvent(vault.on("rename", schedule));
  plugin.registerEvent(vault.on("create", schedule));
  workspace.onLayoutReady(refreshExplorers);
  refreshExplorers();

  plugin.register(() => {
    stopped = true;
    clearTimeout(timer);
    for (const root of explorers.keys()) clearExplorer(root);
  });
}

module.exports = { azurExplorerMarks };

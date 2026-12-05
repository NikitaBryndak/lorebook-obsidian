"use strict";

const { azurCalendar, azurLoreDate } = require("./calendar");
const { CFG } = require("./config");

// ===== module: cover-dates =====
// Cover shape and in-world dates for the Lorebook theme.
// Both functions are display only. They never write to a note.

// Sets azur-cover-landscape, -portrait or -square on the note view, based on the cover image's shape.
function azurCoverShape(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  // Attribute that marks the classes this code added, so only those are removed.
  const AUTO = "data-azur-cover-auto";
  const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

  // Turns "[[cover.png|200]]" or ["[[cover.png]]"] into "cover.png".
  const cleanLink = (raw) => {
    if (Array.isArray(raw)) raw = raw[0];
    if (raw == null) return "";
    return String(raw)
      .trim()
      .replace(/^!?\[\[/, "")
      .replace(/\]\]$/, "")
      .split("|")[0]
      .split("#")[0]
      .trim();
  };

  // Maps a width/height ratio to one of the three layout classes.
  const ratioClass = (ratio) => {
    if (ratio > 1.15) return "azur-cover-landscape";
    if (ratio < 0.87) return "azur-cover-portrait";
    return "azur-cover-square";
  };

  // Cache of measured images, keyed by image path and checked against its mtime.
  const measured = new Map();

  // Loads the image once per version and reads its natural size.
  const measure = (imgFile) => {
    const mtime = imgFile.stat ? imgFile.stat.mtime : 0;
    const hit = measured.get(imgFile.path);
    if (hit && hit.mtime === mtime) return hit.promise;
    const promise = new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          const w = img.naturalWidth;
          const h = img.naturalHeight;
          resolve(w && h ? ratioClass(w / h) : null);
        };
        img.onerror = () => resolve(null);
        img.src = app.vault.getResourcePath(imgFile);
      } catch (e) {
        console.error("Lorebook cover shape: could not load image", e);
        resolve(null);
      }
    });
    measured.set(imgFile.path, { mtime, promise });
    return promise;
  };

  // Finds the cover image file: frontmatter cover_image first, then the first image embed.
  const coverImageFile = (file, cache) => {
    const fm = cache && cache.frontmatter;
    const fromFm = fm ? cleanLink(fm.cover_image) : "";
    if (fromFm) {
      return app.metadataCache.getFirstLinkpathDest(fromFm, file.path);
    }
    const embeds = (cache && cache.embeds) || [];
    for (const embed of embeds) {
      const link = cleanLink(embed.link);
      if (!IMAGE_RE.test(link)) continue;
      const target = app.metadataCache.getFirstLinkpathDest(link, file.path);
      if (target) return target;
    }
    return null;
  };

  // Returns the class a note should get, or null when none should be added.
  const classForFile = async (file) => {
    if (!(file instanceof obsidian.TFile)) return null;
    const cache = app.metadataCache.getFileCache(file);
    const css = cache && cache.frontmatter ? cache.frontmatter.cssclasses : null;
    const userClasses = Array.isArray(css) ? css : css ? [css] : [];
    if (userClasses.some((c) => String(c).startsWith("azur-cover-"))) return null;
    const imgFile = coverImageFile(file, cache);
    if (!imgFile) return null;
    return measure(imgFile);
  };

  let seq = 0;
  let timer = null;

  // Recomputes the classes for every open markdown view.
  const run = async () => {
    const token = ++seq;
    try {
      const views = [];
      app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof obsidian.MarkdownView) views.push(leaf.view);
      });
      const plans = await Promise.all(
        views.map(async (view) => ({ view, cls: await classForFile(view.file) }))
      );
      // A newer run has started, so let it apply its result instead.
      if (token !== seq) return;

      for (const { view, cls } of plans) {
        const root = view.containerEl;
        if (!root) continue;
        // Remove only the classes this code added earlier, never one the note
        // itself asks for in cssclasses (Obsidian may have added the same class).
        const fcache = view.file ? app.metadataCache.getFileCache(view.file) : null;
        const fcss = fcache && fcache.frontmatter ? fcache.frontmatter.cssclasses : null;
        const own = new Set((Array.isArray(fcss) ? fcss : fcss ? [fcss] : []).map(String));
        root.querySelectorAll(`[${AUTO}]`).forEach((el) => {
          const added = el.getAttribute(AUTO);
          if (added !== cls && !own.has(added)) el.classList.remove(added);
          el.removeAttribute(AUTO);
        });
        if (!cls) continue;
        root.querySelectorAll(".markdown-preview-view, .markdown-source-view").forEach((el) => {
          el.classList.add(cls);
          el.setAttribute(AUTO, cls);
        });
      }
    } catch (e) {
      console.error("Lorebook cover shape: pass failed", e);
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  };

  plugin.registerEvent(app.workspace.on("file-open", schedule));
  plugin.registerEvent(app.workspace.on("active-leaf-change", schedule));
  plugin.registerEvent(app.workspace.on("layout-change", schedule));
  plugin.registerEvent(app.metadataCache.on("changed", schedule));

  plugin.register(() => {
    clearTimeout(timer);
    seq++;
    document.querySelectorAll(`[${AUTO}]`).forEach((el) => {
      el.classList.remove(el.getAttribute(AUTO));
      el.removeAttribute(AUTO);
    });
  });

  schedule();
}

// Shows the in-world date beside start and end properties. Display only.
function azurWorldDates(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  // The month names and the property keys come from the settings (CFG), read on every pass.

  // Builds the pieces of "D Month (MM), Y" (with the weekday and the era when the calendar has them), or returns null for an empty or invalid value.
  const worldDateText = (raw) => {
    if (!CFG.monthsEnabled) return null;
    const date = azurLoreDate(raw);
    if (!date) return null;
    return azurCalendar.formatDateParts(CFG.calendar, CFG.months, date);
  };

  // Puts a fresh span into the value cell, replacing any older one.
  const renderRow = (row, parts) => {
    const valueEl = row.querySelector(".metadata-property-value");
    if (!valueEl) return;
    const existing = valueEl.querySelector(":scope > .azur-world-date");
    if (!parts) {
      if (existing) existing.remove();
      return;
    }
    const lead = parts.weekday ? parts.weekday + ", " : "";
    const text = parts.day === undefined ? parts.year : `${lead}${parts.day} ${parts.month} (${parts.mm}), ${parts.year}`;
    if (existing && existing.textContent === text) return;

    // Build a new span rather than edit the old one, so our own changes do not re-trigger the observer.
    const span = document.createElement("span");
    span.className = "azur-world-date";
    if (parts.day === undefined) {
      span.textContent = text;
    } else {
      span.appendChild(document.createTextNode(`${lead}${parts.day} ${parts.month} `));
      const num = document.createElement("span");
      num.className = "azur-world-date-num";
      num.textContent = `(${parts.mm})`;
      span.appendChild(num);
      span.appendChild(document.createTextNode(`, ${parts.year}`));
    }

    if (existing) existing.replaceWith(span);
    else valueEl.appendChild(span);
  };

  // Reads start and end from frontmatter (not the input) and renders them in one view.
  const renderView = (view) => {
    const file = view.file;
    if (!file || !view.containerEl) return;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter || {};
    // Remove text left on rows whose key is no longer listed in the settings.
    view.containerEl.querySelectorAll(".azur-world-date").forEach((el) => {
      const row = el.closest(".metadata-property");
      const key = row && row.getAttribute("data-property-key");
      if (!key || !CFG.dateKeys.includes(key)) el.remove();
    });
    if (!CFG.dateKeys.length) return;
    const selector = CFG.dateKeys
      .map((k) => `.metadata-property[data-property-key="${String(k).replace(/["\\]/g, "")}"]`)
      .join(", ");
    view.containerEl.querySelectorAll(selector).forEach((row) => {
      const key = row.getAttribute("data-property-key");
      renderRow(row, worldDateText(fm[key]));
    });
  };

  // Ignores our own span changes and changes outside the properties panel.
  const isRelevant = (rec) => {
    // Typing in the editor body is never relevant, and this is the hot path.
    const tgt = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
    if (tgt && tgt.closest && tgt.closest(".cm-content") && !tgt.closest(".metadata-container")) return false;
    const nodes = [...rec.addedNodes, ...rec.removedNodes];
    if (nodes.length && nodes.every((n) => n.nodeType === 1 && n.classList.contains("azur-world-date"))) {
      return false;
    }
    const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
    if (t && t.closest && t.closest(".metadata-container")) return true;
    return nodes.some(
      (n) => n.nodeType === 1 && (n.matches(".metadata-container") || n.querySelector(".metadata-container"))
    );
  };

  const observers = new Map();
  let timer = null;

  // Watches each view's properties panel so panel re-renders are caught.
  const ensureObserver = (root) => {
    if (observers.has(root)) return;
    const mo = new MutationObserver((records) => {
      try {
        if (records.some(isRelevant)) schedule();
      } catch (e) {
        console.error("Lorebook world dates: observer failed", e);
      }
    });
    mo.observe(root, { childList: true, subtree: true });
    observers.set(root, mo);
  };

  const run = () => {
    try {
      const views = [];
      app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof obsidian.MarkdownView) views.push(leaf.view);
      });
      // Drop observers for views that were closed.
      for (const [root, mo] of observers) {
        if (!root.isConnected) {
          mo.disconnect();
          observers.delete(root);
        }
      }
      for (const view of views) {
        if (!view.containerEl) continue;
        ensureObserver(view.containerEl);
        renderView(view);
      }
    } catch (e) {
      console.error("Lorebook world dates: pass failed", e);
    }
  };

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  }

  plugin.registerEvent(app.workspace.on("file-open", schedule));
  plugin.registerEvent(app.workspace.on("active-leaf-change", schedule));
  plugin.registerEvent(app.workspace.on("layout-change", schedule));
  plugin.registerEvent(app.metadataCache.on("changed", schedule));

  // The settings tab calls this after the month names or date keys change.
  plugin.refreshWorldDates = schedule;

  plugin.register(() => {
    clearTimeout(timer);
    plugin.refreshWorldDates = null;
    observers.forEach((mo) => mo.disconnect());
    observers.clear();
    document.querySelectorAll(".azur-world-date").forEach((el) => el.remove());
  });

  schedule();
}

module.exports = {
  azurCoverShape,
  azurWorldDates,
};

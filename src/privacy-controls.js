"use strict";

const { applyFrontmatter, readFrontmatter } = require("./frontmatter");
const { coverName } = require("./cover");
const { AZUR_PRIVACY, azurAudienceList, azurAuthorLoad, azurAuthorSave, azurBasesPick, azurBasesVerdicts, azurCanSee, azurMayChange, azurNormGroups, azurPathVisible, azurPrivNorm, azurSecretAudience, azurVisibleLines } = require("./privacy-model");

// ===== privacy: setting the viewer, private notes, secret callouts, the file explorer =====

/** The names in a visible_to value as written (not lower-cased): null for everyone, [] for only the author. */
function azurAudienceRaw(value) {
  if (azurAudienceList(value) === null) return null;
  const out = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    if (item == null) continue;
    for (const part of typeof item === "string" ? item.split(",") : [item]) {
      const t = String(part).replace(/^\s*\[\[|\]\]\s*$/g, "").trim();
      if (t && t !== "[]") out.push(t);
    }
  }
  return out;
}

/** The people a note can be shown to: the members of the groups, and the authors seen in the vault. */
function azurKnownPeople(plugin) {
  const seen = new Map();
  const add = (name) => { const n = azurPrivNorm(name); if (n && !seen.has(n)) seen.set(n, String(name).trim()); };
  for (const members of Object.values(AZUR_PRIVACY.groupsRaw || {})) for (const m of members) add(m);
  try {
    for (const f of plugin.app.vault.getMarkdownFiles()) {
      const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm || fm.author == null) continue;
      for (const a of Array.isArray(fm.author) ? fm.author : [fm.author]) if (typeof a === "string") add(a.replace(/^\s*\[\[|\]\]\s*$/g, ""));
    }
  } catch (e) { /* the list is only a convenience */ }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * The "Visible to" control: Everyone, Only me, or chosen groups and people.
 * Returns { value() } where value() is null (everyone), [] (only the author) or a list of names.
 */
function azurAudienceControl(plugin, parent, initial) {
  const raw = azurAudienceRaw(initial);
  let mode = raw === null ? "everyone" : raw.length ? "chosen" : "me";
  const chosen = new Set((raw || []).map(azurPrivNorm));
  const wrap = parent.createDiv({ cls: "azur-audience" });
  const select = wrap.createEl("select", { cls: "dropdown azur-audience-mode", attr: { "aria-label": "Visible to" } });
  for (const [v, t] of [["everyone", "Everyone"], ["me", "Only me"], ["chosen", "Chosen groups and people"]]) select.createEl("option", { value: v, text: t });
  select.value = mode;
  // Lorebook v2 only: the three choices as cards (the select stays underneath, hidden, and still holds the value).
  let cards = null;
  if (document.documentElement.classList.contains("lorebook-v2")) {
    wrap.addClass("is-cards");
    cards = wrap.createDiv({ cls: "azur-audience-cards", attr: { role: "radiogroup", "aria-label": "Visible to" } });
    const desc = { everyone: "Anyone who opens the vault", me: AZUR_PRIVACY.viewer ? AZUR_PRIVACY.viewer + ", the author" : "The author", chosen: "Groups and people you tick below" };
    const groupName = "azur-audience-" + Math.random().toString(36).slice(2, 7);
    for (const [v, t] of [["everyone", "Everyone"], ["me", "Only me"], ["chosen", "Chosen groups and people"]]) {
      const card = cards.createEl("label", { cls: "azur-audience-card" + (v === mode ? " is-on" : "") });
      const radio = card.createEl("input", { type: "radio", attr: { name: groupName, value: v } });
      radio.checked = v === mode;
      radio.addEventListener("change", () => {
        select.value = v; select.dispatchEvent(new Event("change"));
        cards.querySelectorAll(".azur-audience-card").forEach((c) => c.toggleClass("is-on", c === card));
      });
      const text = card.createSpan({ cls: "azur-audience-card-text" });
      text.createSpan({ cls: "azur-audience-card-name", text: t });
      text.createSpan({ cls: "azur-audience-card-desc", text: desc[v] });
    }
  }
  const list = wrap.createDiv({ cls: "azur-audience-list" });
  const groups = Object.keys(AZUR_PRIVACY.groupsRaw || {});
  const me = azurPrivNorm(AZUR_PRIVACY.viewer);
  const people = azurKnownPeople(plugin).filter((p) => azurPrivNorm(p) !== me);
  const known = new Set(groups.concat(people).map(azurPrivNorm));
  for (const x of raw || []) if (!known.has(azurPrivNorm(x))) people.push(x);
  const options = groups.map((g) => ({ name: g, group: true })).concat(people.map((p) => ({ name: p, group: false })));
  const boxes = [];
  const draw = () => {
    list.toggleClass("is-hidden", mode !== "chosen");
    if (list.childNodes.length || mode !== "chosen") return;
    if (!options.length) list.createDiv({ cls: "azur-audience-empty", text: "No groups or people yet. Add groups in the Lorebook settings." });
    for (const o of options) {
      const row = list.createEl("label", { cls: "azur-audience-row" + (o.group ? " is-group" : "") });
      const box = row.createEl("input", { type: "checkbox" });
      box.checked = chosen.has(azurPrivNorm(o.name));
      box.addEventListener("change", () => { if (box.checked) chosen.add(azurPrivNorm(o.name)); else chosen.delete(azurPrivNorm(o.name)); });
      row.createSpan({ text: o.name + (o.group ? " (group)" : "") });
      boxes.push(box);
    }
  };
  select.addEventListener("change", () => { mode = select.value; draw(); });
  draw();
  return {
    value() {
      if (mode === "everyone") return null;
      if (mode === "me") return [];
      return options.filter((o) => chosen.has(azurPrivNorm(o.name))).map((o) => o.name);
    },
  };
}

/** Set who may see a note, editing only the frontmatter. visibleTo: null (everyone), [] (only the author) or names. */
async function azurSetVisibility(plugin, file, visibleTo) {
  const viewer = AZUR_PRIVACY.viewer;
  const manager = plugin.app.fileManager;
  if (manager && typeof manager.processFrontMatter === "function") {
    await manager.processFrontMatter(file, (fm) => {
      if (visibleTo === null) delete fm.visible_to; else fm.visible_to = visibleTo.slice();
      if (viewer && visibleTo !== null && (fm.author == null || String(fm.author).trim() === "")) fm.author = viewer;
    });
    return;
  }
  await plugin.app.vault.process(file, (text) => {
    const edits = {};
    edits.visible_to = visibleTo === null ? null : azurVisibleLines(visibleTo);
    const fm = readFrontmatter(text);
    if (viewer && visibleTo !== null && fm && (fm.author == null || String(fm.author).trim() === "")) edits.author = ["author: " + JSON.stringify(viewer)];
    return applyFrontmatter(text, edits);
  });
}

// What a secret callout shows in the plugin's look, and the ones left out for this viewer.
function azurSecretScan(plugin, root, sourcePath) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  const P = AZUR_PRIVACY, app = plugin.app;
  const callouts = Array.from(root.querySelectorAll(".callout[data-callout]"));
  if (root.matches && root.matches(".callout[data-callout]")) callouts.unshift(root);
  const authorOf = (el) => {
    let path = sourcePath || "";
    const embed = el.closest ? el.closest(".markdown-embed[src]") : null;
    if (embed) {
      const dest = app.metadataCache.getFirstLinkpathDest(String(embed.getAttribute("src")).split("#")[0], "");
      path = dest ? dest.path : path;
    } else if (!path) {
      try { app.workspace.iterateAllLeaves((leaf) => { const v = leaf.view; if (v && v.file && v.containerEl && v.containerEl.contains(el)) path = v.file.path; }); } catch (e) { /* no leaves */ }
    }
    const file = path ? app.vault.getAbstractFileByPath(path) : null;
    const fm = file ? app.metadataCache.getFileCache(file)?.frontmatter : null;
    return fm ? fm.author : undefined;
  };
  for (const el of callouts) {
    if (String(el.getAttribute("data-callout")).toLowerCase() !== "secret") continue;
    const meta = el.getAttribute("data-callout-metadata") || "";
    const titleEl = el.querySelector(".callout-title-inner");
    const title = titleEl ? titleEl.textContent : "";
    const aud = azurSecretAudience(meta, title);
    const ok = !P.viewer || aud === null || azurCanSee({ author: authorOf(el), visibleTo: aud }, P.viewer, P.groups);
    const who = (String(meta).trim() || String(title).trim());
    const label = "Secret: " + (aud === null ? "everyone" : !aud.length || /^secret$/i.test(who) ? "author only" : who);
    el.setAttribute("data-azur-secret", ok ? "show" : "hide");
    el.setAttribute("data-azur-secret-label", label);
  }
}

function azurPrivacySetup(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice } = obsidian;
  const app = plugin.app;
  const P = AZUR_PRIVACY;
  P.app = app;
  plugin.privacyListeners = [];

  const load = () => {
    P.viewer = azurAuthorLoad(app);
    P.groupsRaw = plugin.settings.groups && typeof plugin.settings.groups === "object" ? plugin.settings.groups : {};
    P.groups = azurNormGroups(P.groupsRaw);
    if (document.body) document.body.classList.toggle("azur-privacy-on", !!P.viewer);
  };
  load();

  // ---- Bases: rows, cards and list items of private notes are hidden ----
  // Display only: the marked item gets a class and the stylesheet hides it; no note or .base file is touched.
  const BASES_ITEM = ".bases-tbody .bases-tr, .bases-cards-item, .bases-list-item, .bases-kanban-card";
  const BASES_MARK = "azur-bases-hidden";
  const basesHref = (item) => {
    const cands = [];
    for (const a of Array.from(item.querySelectorAll(".internal-link[data-href], a.internal-link[href]"))) {
      const href = a.getAttribute("data-href") || a.getAttribute("href");
      if (!href) continue;
      const cell = a.closest("[data-property]");
      cands.push({ prop: cell && item.contains(cell) ? cell.getAttribute("data-property") : "", href, isPath: !!app.vault.getAbstractFileByPath(href) });
    }
    // the file.name cell as plain text, for views that do not make it a link
    const nameCell = item.querySelector('[data-property="file.name"]');
    if (nameCell) {
      const v = nameCell.querySelector(".bases-rendered-value, .bases-cards-line");
      const text = String((v || nameCell).textContent || "").trim().replace(/\.md$/i, "");
      if (text) cands.push({ prop: "file.name", href: "", name: text });
    }
    return azurBasesPick(cands);
  };
  // notes by file name, built once for each pass over the items
  let basesNames = null;
  const basesNamed = (name) => {
    if (!basesNames) {
      basesNames = new Map();
      for (const f of app.vault.getMarkdownFiles()) {
        const k = f.basename.toLowerCase();
        if (!basesNames.has(k)) basesNames.set(k, []);
        basesNames.get(k).push(f.path);
      }
    }
    return basesNames.get(String(name).toLowerCase()) || [];
  };
  const basesPathOf = (href) => {
    if (href.charAt(0) === "\u0000") {
      // a name only: two notes may share it, so it is hidden only when every note of that name is hidden
      const paths = basesNamed(href.slice(1));
      if (!paths.length) return null;
      return paths.find((q) => azurPathVisible(q)) || paths[0];
    }
    const exact = app.vault.getAbstractFileByPath(href);
    if (exact) return exact.extension === "md" ? exact.path : null;
    const dest = app.metadataCache.getFirstLinkpathDest(String(href).split("#")[0].split("|")[0].trim(), "");
    return dest && dest.extension === "md" ? dest.path : null;
  };
  const basesApply = (items) => {
    basesNames = null;
    const list = items.filter((el) => !el.querySelector(".is-measuring"));
    const verdicts = azurBasesVerdicts(list.map((el) => (P.viewer ? basesHref(el) : null)), P.viewer, basesPathOf, azurPathVisible);
    list.forEach((el, i) => { if (verdicts[i] !== "keep") el.classList.toggle(BASES_MARK, verdicts[i] === "hide"); });
  };
  const basesScanAll = () => {
    try {
      if (!P.viewer) { for (const el of Array.from(document.querySelectorAll("." + BASES_MARK))) el.classList.remove(BASES_MARK); return; }
      basesApply(Array.from(document.querySelectorAll(BASES_ITEM)));
    } catch (e) { console.error("Lorebook: Bases scan failed", e); }
  };
  const basesTodo = new Set();
  let basesFrame = 0;
  const basesFlush = () => {
    basesFrame = 0;
    const items = Array.from(basesTodo).filter((el) => el.isConnected);
    basesTodo.clear();
    try { if (P.viewer && items.length) basesApply(items); } catch (e) { console.error("Lorebook: Bases scan failed", e); }
  };
  const basesLater = (el) => {
    basesTodo.add(el);
    if (!basesFrame) basesFrame = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f) => setTimeout(f, 16))(basesFlush);
  };
  if (typeof MutationObserver === "function") {
    const basesWatcher = new MutationObserver((records) => {
      if (!P.viewer) return;
      for (const r of records) {
        for (const n of r.addedNodes) {
          const el = n.nodeType === 1 ? n : n.parentElement;
          if (!el || !el.closest) continue;
          if (el.closest(".bases-view")) {
            const own = el.closest(BASES_ITEM);
            if (own) basesLater(own);
            else if (el.querySelectorAll) for (const it of Array.from(el.querySelectorAll(BASES_ITEM))) basesLater(it);
          } else if (el.querySelector && el.querySelector(".bases-view")) {
            for (const it of Array.from(el.querySelectorAll(BASES_ITEM))) basesLater(it);
          }
        }
      }
    });
    basesWatcher.observe(document.body, { childList: true, subtree: true });
    plugin.register(() => basesWatcher.disconnect());
  }

  // ---- the file explorer: other people's private notes are hidden ----
  const styleEl = document.createElement("style");
  styleEl.id = "azur-privacy-explorer";
  document.head.appendChild(styleEl);
  const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  const updateExplorer = () => {
    basesScanAll();
    if (!P.viewer) { styleEl.textContent = ""; return; }
    const hidden = [];
    try { for (const f of app.vault.getMarkdownFiles()) if (!azurPathVisible(f.path)) hidden.push(esc(f.path)); } catch (e) { /* none */ }
    styleEl.textContent = hidden.length
      ? hidden.map((p) => `.nav-file:has(> .nav-file-title[data-path="${p}"])`).join(",\n") + " { display: none !important; }\n" +
        hidden.map((p) => `.nav-file-title[data-path="${p}"]`).join(",\n") + " { display: none !important; }\n"
      : "";
  };
  let explorerTimer = 0;
  const explorerSoon = () => { clearTimeout(explorerTimer); explorerTimer = setTimeout(updateExplorer, 250); };
  plugin.registerEvent(app.metadataCache.on("changed", explorerSoon));
  plugin.registerEvent(app.metadataCache.on("resolved", explorerSoon));
  plugin.registerEvent(app.vault.on("create", explorerSoon));
  plugin.registerEvent(app.vault.on("rename", explorerSoon));
  plugin.registerEvent(app.vault.on("delete", explorerSoon));
  app.workspace.onLayoutReady(updateExplorer);
  updateExplorer();

  // ---- secret callouts ----
  const rescan = () => { try { azurSecretScan(plugin, document.body, ""); } catch (e) { console.error("Lorebook: secret scan failed", e); } };
  plugin.registerMarkdownPostProcessor((el, ctx) => {
    try {
      azurSecretScan(plugin, el, ctx && ctx.sourcePath);
      // a callout that Obsidian has not turned into its own box yet is still a quote
      if (P.viewer && el.querySelectorAll) {
        for (const q of Array.from(el.querySelectorAll("blockquote"))) {
          const first = (q.textContent || "").trim().split(/\r?\n/)[0];
          const m = /^\[!secret(?:\|([^\]]*))?\][+-]?[ \t]*(.*)$/i.exec(first);
          if (!m) continue;
          const file = ctx && ctx.sourcePath ? app.vault.getAbstractFileByPath(ctx.sourcePath) : null;
          const fm = file ? app.metadataCache.getFileCache(file)?.frontmatter : null;
          const aud = azurSecretAudience(m[1], m[2]);
          if (aud !== null && !azurCanSee({ author: fm && fm.author, visibleTo: aud }, P.viewer, P.groups)) q.remove();
        }
      }
    } catch (e) { console.error("Lorebook: secret callout failed", e); }
  });
  if (typeof MutationObserver === "function") {
    const watcher = new MutationObserver((records) => {
      const todo = new Set();
      for (const r of records) {
        for (const n of r.addedNodes) {
          const el = n.nodeType === 1 ? n : n.parentElement;
          if (!el || !el.closest) continue;
          const own = el.closest(".callout[data-callout]");
          if (own) todo.add(own);
          if (el.querySelector && el.querySelector(".callout[data-callout]")) todo.add(el);
        }
      }
      for (const el of todo) { try { azurSecretScan(plugin, el, ""); } catch (e) { /* next time */ } }
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    plugin.register(() => watcher.disconnect());
  }

  // ---- changes of the viewer or the groups ----
  const refreshViews = () => {
    try {
      app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view;
        const type = v && typeof v.getViewType === "function" ? String(v.getViewType()) : "";
        if (type.indexOf("azur-") !== 0) return;
        for (const m of ["refreshSoon", "renderSoon", "refresh", "render"]) {
          if (typeof v[m] === "function") { try { v[m](true); } catch (e) { console.error("Lorebook: could not refresh " + type, e); } break; }
        }
      });
    } catch (e) { /* no views open */ }
  };
  plugin.privacyChanged = () => {
    load();
    updateExplorer();
    rescan();
    for (const fn of plugin.privacyListeners) { try { fn(); } catch (e) { console.error("Lorebook: privacy listener failed", e); } }
    if (typeof plugin.refreshTies === "function") plugin.refreshTies();
    refreshViews();
  };
  plugin.setViewer = (name) => { azurAuthorSave(app, name); plugin.privacyChanged(); };
  plugin.setGroups = async (groups) => {
    plugin.settings.groups = groups;
    await plugin.saveSettings();
    plugin.privacyChanged();
  };
  plugin.register(() => {
    clearTimeout(explorerTimer);
    if (basesFrame) { try { cancelAnimationFrame(basesFrame); } catch (e) { /* none */ } }
    for (const el of Array.from(document.querySelectorAll("." + BASES_MARK))) el.classList.remove(BASES_MARK);
    styleEl.remove();
    document.body.classList.remove("azur-privacy-on");
    P.viewer = "";
    P.groups = new Map();
    P.groupsRaw = {};
    P.app = null;
  });

  // ---- private notes: the three commands ----
  const activeMd = () => { const f = app.workspace.getActiveFile(); return f && f.extension === "md" ? f : null; };
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  // the author, or anyone while the note has no author or privacy is off
  const mayChange = azurMayChange;
  const guarded = (id, name, run) => plugin.addCommand({
    id, name,
    checkCallback: (checking) => {
      const f = activeMd();
      if (!f || !mayChange(fmOf(f))) return false;
      if (!checking) Promise.resolve(run(f)).catch((e) => { console.error("Lorebook: " + id + " failed", e); new Notice("Could not change this note: " + (e && e.message ? e.message : e)); });
      return true;
    },
  });
  const noName = () => { if (!P.viewer) new Notice("No name is set on this device, so privacy is off and this note has no author yet. Set your name in the Lorebook settings."); };
  guarded("make-note-private", "Make this note private", async (f) => {
    await azurSetVisibility(plugin, f, []);
    new Notice(P.viewer ? "This note is private: only you can see it." : "Marked private.");
    noName();
  });
  guarded("make-note-public", "Make this note public", async (f) => {
    await azurSetVisibility(plugin, f, null);
    new Notice("This note is visible to everyone.");
  });

  class ShowToModal extends Modal {
    constructor(a, file) { super(a); this.file = file; }
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-privacy-modal", "azur-dialog");
      const fm = fmOf(this.file) || {};
      const v2 = el.ownerDocument.documentElement.classList.contains("lorebook-v2");
      if (v2) {
        el.addClass("azur-privacy-note-workspace");
        const title = el.createDiv({ cls: "azur-privacy-head" });
        title.createEl("h2", { text: "Privacy" });
        if (P.viewer) title.createSpan({ cls: "azur-privacy-note", text: `You are ${P.viewer} on this device` });
        if (plugin.azurExport?.open) {
          const exportButton = title.createEl("button", { cls: "azur-privacy-export-link", text: "Export for players", attr: { type: "button" } });
          exportButton.addEventListener("click", () => plugin.azurExport.open());
        }
        const summary = el.createDiv({ cls: "azur-privacy-note-summary" });
        const link = coverName(fm.cover_image);
        const cover = link && app.metadataCache.getFirstLinkpathDest(link, this.file.path);
        if (cover && /^(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(cover.extension)) {
          summary.createEl("img", { cls: "azur-privacy-note-picture", attr: { src: app.vault.getResourcePath(cover), alt: "" } });
        }
        const labels = summary.createDiv();
        labels.createDiv({ cls: "azur-privacy-note-label", text: "Show this note to" });
        labels.createEl("h3", { text: this.file.basename });
        const current = azurAudienceRaw(fm.visible_to);
        labels.createDiv({ cls: "azur-privacy-note", text: `Current audience · ${current === null ? "Everyone" : current.length ? "Chosen groups and people" : "Only the author"}` });
      } else {
        el.createEl("h2", { text: "Show this note to…" });
        el.createDiv({ cls: "azur-privacy-note", text: this.file.basename });
      }
      this.control = azurAudienceControl(plugin, el, Object.hasOwn(fm, "visible_to") ? fm.visible_to : null);
      const bar = el.createDiv({ cls: "azur-privacy-bar" });
      const save = bar.createEl("button", { cls: "mod-cta", text: "Save", attr: { type: "button" } });
      const cancel = bar.createEl("button", { text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      save.addEventListener("click", async () => {
        try {
          await azurSetVisibility(plugin, this.file, this.control.value());
          this.close();
          new Notice("Saved who can see " + this.file.basename + ".");
          noName();
        } catch (e) { new Notice("Could not save: " + (e && e.message ? e.message : e)); }
      });
    }
    onClose() { this.contentEl.empty(); }
  }
  guarded("show-note-to", "Show this note to…", (f) => { new ShowToModal(app, f).open(); });
  plugin.azurShowToModal = ShowToModal;
}

module.exports = {
  azurAudienceControl,
  azurAudienceRaw,
  azurKnownPeople,
  azurPrivacySetup,
};

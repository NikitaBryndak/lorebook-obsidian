"use strict";

const { CFG } = require("./config");
const { entryRelationshipPeriods, isFactionRelationship, membershipLinks, periodLinkTarget, relationshipId, relationshipPeriodText,
  relationshipTargetMatches, periodOverlaps } = require("./relationship-history");
const { azurEntryAsOf } = require("./view-controls");
const { azurFmVisible, azurPathVisible } = require("./privacy-model");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");

// ===== module: ties =====
/*
 * Ties panel
 *
 * Shows an open entry's relations in both directions: the ties its own
 * properties name, and the ties other notes name back to it. It is read-only
 * and never writes a note file. It uses the relation keys from this plugin file plus any extra relations from the settings.
 */
function azurTies(plugin) {
  const obsidian = require("obsidian");
  const { MarkdownView, TFile, Notice } = obsidian;
  const app = plugin.app;

  const NODE_CLASS = "azur-ties";
  const DEBOUNCE_MS = 300;

  // Relation keys read from frontmatter, in display order. Read from the settings each time,
  // so relations added in the settings tab take effect without a reload.
  const forwardKeys = (category) => ["members"]
    .concat(Object.keys(CFG.relations).filter((key) => key !== "owners" || azurIsItemCategory(category)))
    .concat(["associated_locations"]);

  // Display titles for forward rows. Other keys get a title-cased fallback.
  const FORWARD_TITLES = {
    owners: "Owner",
    romantic: "Romantic interest in",
    associated_locations: "Locations",
    parent_factions: "Parent Factions",
    factions_involved: "Factions Involved",
    derived_from: "Derived From",
    used_by: "Used By",
    led_to: "Led To",
    caused_by: "Caused By",
    related_to: "Related",
    other_relations: "Related",
  };

  // Labels for the same tie read from the other note. "Created" means: the other note lists this one under creators.
  const INVERSE_LABELS = {
    creators: "Created",
    members: "Member of",
    mentors: "Mentor of",
    allies: "Allied with",
    rivals: "Rival of",
    family: "Family of",
    subordinates: "Answers to",
    parent_factions: "Contains",
    owners: "Owns",
    associated_locations: "Associated with",
    counterparts: "Counterpart of",
    derived_from: "Source of",
    used_by: "Uses",
    participants: "Took part in",
    factions_involved: "Took part in",
    caused_by: "Caused",
    led_to: "Followed from",
    related_to: "Related",
    other_relations: "Related",
    enemies: "Enemy of",
    deep_hatred: "Hated by",
    respect: "Respected by",
    friends: "Friends with",
    afraid_of: "Feared by",
    romantic: "Romantic interest from",
    complicated: "Complicated with",
    parents: "Parent of",
    children: "Child of",
    spouses: "Married to",
    partners: "Partner of",
    lovers: "Lover of",
  };

  // Set by the toggle command. Default: shown.
  if (plugin.azurTiesVisible === undefined) plugin.azurTiesVisible = true;

  // One index per world: the main one (key "") and one for each excluded folder, such as the theme demo, which is
  // a small world of its own. Each is a Map<targetPath, Array<{ key, file }>>, rebuilt when the vault changes.
  const reverseIndexes = new Map();
  let timer = null;

  function ties_title(key) {
    if (FORWARD_TITLES[key]) return FORWARD_TITLES[key];
    return key
      .split("_")
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(" ");
  }

  function ties_list(value) {
    if (value === null || value === undefined) return [];
    const raw = Array.isArray(value) ? value : [value];
    return raw.map((v) => String(v).trim()).filter((v) => v && v !== "[]");
  }

  // "[[Shah|alias]]" -> "Shah". Drops quotes, aliases and heading suffixes.
  function ties_linkpath(raw) {
    let s = String(raw).trim().replace(/^"+|"+$/g, "");
    // words after the link ("[[Dov Fenn]] m. 0875") are notes about the tie, not part of the name
    const m = s.match(/^\[\[([^\]]*)\]\]/);
    if (m) s = m[1];
    return s.split("|")[0].split("#")[0].trim();
  }

  function ties_resolve(linkpath, sourcePath) {
    if (!linkpath) return null;
    try {
      return app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath) || null;
    } catch (e) {
      return null;
    }
  }

  // The excluded folder a note sits in ("" for a note of the main world).
  function ties_home(path) {
    const ex = (plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [])
      .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
    return ex.find((p) => String(path).startsWith(p)) || "";
  }

  // Scan the notes of one world once and record which notes name each target.
  function ties_buildReverse(home) {
    const index = new Map(), inScope = azurScope(plugin.settings, home);
    for (const file of app.vault.getMarkdownFiles().filter((f) => inScope(f.path))) {
      const fm = app.metadataCache.getFileCache(file)?.frontmatter;
      if (!fm) continue;
      for (const key of forwardKeys(fm.category)) {
        for (const raw of ties_list(key === "members" ? membershipLinks(fm) : fm[key])) {
          const target = ties_resolve(ties_linkpath(raw), file.path);
          if (!target || target.path === file.path) continue;
          if (!index.has(target.path)) index.set(target.path, []);
          index.get(target.path).push({ key, file });
        }
      }
      if (!azurIsEntryFm(fm)) continue;
      for (const period of entryRelationshipPeriods(fm)) {
        const target = ties_resolve(periodLinkTarget(period.link), file.path);
        if (!target || target.path === file.path || !inScope(target.path)) continue;
        const targetFm = app.metadataCache.getFileCache(target)?.frontmatter;
        if (!azurIsEntryFm(targetFm) || !relationshipTargetMatches(period.key, targetFm.category, targetFm.faction_type)) continue;
        if (!index.has(target.path)) index.set(target.path, []);
        index.get(target.path).push({ key: period.key, file, period });
      }
    }
    return index;
  }

  function ties_getReverse(path) {
    const home = ties_home(path);
    if (!reverseIndexes.has(home)) reverseIndexes.set(home, ties_buildReverse(home));
    return reverseIndexes.get(home);
  }

  // Build the groups for one note: label -> entries. Forward ties come first.
  function ties_groups(file, fm) {
    const entries = [], datedIds = new Set(), datedRows = new Set();
    const year = plugin.worldYear;
    const exists = (target) => !target || azurEntryAsOf(app.metadataCache.getFileCache(target)?.frontmatter, year);
    if (!azurEntryAsOf(fm, year)) return new Map();
    const incoming = ties_getReverse(file.path).get(file.path) || [];
    const addPeriod = (period, other, out) => {
      const linkpath = other?.path || periodLinkTarget(period.link);
      const id = relationshipId({ key: period.key, from: out ? file.path : linkpath, to: out ? linkpath : file.path });
      const span = relationshipPeriodText(period);
      const dedupe = id + "|" + span;
      datedIds.add(id);
      if (!exists(other) || !periodOverlaps(period, year) || datedRows.has(dedupe)) return;
      datedRows.add(dedupe);
      const label = out ? period.key === "members" ? "Member of" : ties_title(period.key) :
        period.key === "members" ? "Members" : INVERSE_LABELS[period.key] || ties_title(period.key);
      entries.push({ label: label + " (" + span + ")", dedupe, target: other, linkpath });
    };
    const inScope = azurScope(plugin.settings, file.path);
    for (const period of entryRelationshipPeriods(fm)) {
      const other = ties_resolve(periodLinkTarget(period.link), file.path);
      if (!other) {
        if (isFactionRelationship(period.key)) addPeriod(period, null, true);
        continue;
      }
      if (other.path === file.path || !inScope(other.path)) continue;
      const targetFm = app.metadataCache.getFileCache(other)?.frontmatter;
      if (azurIsEntryFm(targetFm) && relationshipTargetMatches(period.key, targetFm.category, targetFm.faction_type)) addPeriod(period, other, true);
    }
    for (const rel of incoming) if (rel.period && azurPathVisible(rel.file.path)) addPeriod(rel.period, rel.file, false);

    for (const key of forwardKeys(fm.category)) {
      for (const raw of ties_list(key === "members" ? membershipLinks(fm) : fm[key])) {
        const linkpath = ties_linkpath(raw);
        if (!linkpath) continue;
        let target = ties_resolve(linkpath, file.path);
        if (!exists(target) || target?.path === file.path || datedIds.has(relationshipId({ key, from: file.path, to: target?.path || linkpath }))) continue;
        // a note this viewer may not see shows as plain text
        const plain = !!target && !azurPathVisible(target.path);
        if (plain) target = null;
        entries.push({
          label: ties_title(key),
          dedupe: key + "|" + (target ? target.path : "?" + linkpath),
          target,
          linkpath,
          plain,
        });
      }
    }

    for (const rel of incoming) {
      if (!exists(rel.file) || rel.period || datedIds.has(relationshipId({ key: rel.key, from: rel.file.path, to: file.path }))) continue;
      entries.push({
        label: INVERSE_LABELS[rel.key] || ties_title(rel.key),
        dedupe: rel.key === "romantic" ? "incoming-romantic|" + rel.file.path : rel.key + "|" + rel.file.path,
        target: rel.file,
        linkpath: rel.file.path,
      });
    }

    // A tie that both notes name shows once. The first entry (forward) wins.
    const seen = new Set();
    const groups = new Map();
    for (const e of entries) {
      if (seen.has(e.dedupe)) continue;
      seen.add(e.dedupe);
      const id = e.target ? e.target.path : "?" + e.linkpath;
      if (!groups.has(e.label)) groups.set(e.label, { ids: new Set(), items: [] });
      const g = groups.get(e.label);
      if (g.ids.has(id)) continue;
      g.ids.add(id);
      g.items.push(e);
    }
    return groups;
  }

  function ties_signature(file, groups) {
    const parts = [];
    for (const [label, g] of groups) {
      parts.push(label + ":" + g.items.map((e) => (e.target ? e.target.path : "?" + e.linkpath)).join(","));
    }
    return file.path + "|" + parts.join(";");
  }

  function ties_makeLink(e, sourcePath) {
    if (e.plain) {
      const t = document.createElement("span");
      t.className = "azur-ties-plain";
      t.textContent = e.linkpath.split("/").pop();
      return t;
    }
    const a = document.createElement("a");
    a.className = "internal-link";
    if (e.target) {
      const href = e.target.path.replace(/\.md$/, "");
      a.setAttribute("data-href", href);
      a.setAttribute("href", href);
      a.textContent = e.target.basename;
      a.addEventListener("click", (evt) => {
        // Stop the event here so Obsidian does not open the link a second time.
        evt.preventDefault();
        evt.stopPropagation();
        try {
          app.workspace.openLinkText(href, sourcePath, evt.ctrlKey || evt.metaKey);
        } catch (err) {
          console.error("Lorebook ties: could not open link", err);
        }
      });
      // Show the page preview on hover, like any other link.
      a.addEventListener("mouseover", (evt) => {
        try {
          app.workspace.trigger("hover-link", {
            event: evt, source: "preview", hoverParent: a, targetEl: a,
            linktext: href, sourcePath,
          });
        } catch (err) { /* preview is optional */ }
      });
    } else {
      // Unresolved targets get no click handler. Opening one would create the note.
      const base = e.linkpath.split("/").pop();
      a.classList.add("is-unresolved");
      a.setAttribute("data-href", e.linkpath);
      a.setAttribute("href", e.linkpath);
      a.textContent = base;
    }
    return a;
  }

  function ties_buildNode(groups, sourcePath, sig) {
    const root = document.createElement("div");
    root.className = NODE_CLASS;
    root.dataset.azurSig = sig;

    // The heading folds the panel, like the Properties heading. The choice is
    // remembered on this device, and applies to every note.
    // Folded unless the reader has opened it ("0").
    const collapsed = () => { const v = window.localStorage.getItem("azur-ties-state"); return v === null ? plugin.settings.foldTies !== false : v === "folded"; };
    const heading = document.createElement("div");
    heading.className = "azur-ties-heading";
    heading.setAttribute("role", "button");
    heading.setAttribute("tabindex", "0");
    const chevron = document.createElement("span");
    chevron.className = "azur-ties-chevron";
    try { require("obsidian").setIcon(chevron, "chevron-down"); } catch (e) { chevron.textContent = "\u203A"; }
    const htext = document.createElement("span");
    htext.textContent = "Ties";
    heading.append(chevron, htext);
    const apply = () => {
      const c = collapsed();
      root.classList.toggle("is-collapsed", c);
      heading.setAttribute("aria-expanded", c ? "false" : "true");
    };
    const toggle = (evt) => {
      evt.preventDefault();
      window.localStorage.setItem("azur-ties-state", collapsed() ? "open" : "folded");
      // fold every open Ties panel together
      document.querySelectorAll("." + NODE_CLASS).forEach((n) => {
        n.classList.toggle("is-collapsed", collapsed());
        const h = n.querySelector(".azur-ties-heading");
        if (h) h.setAttribute("aria-expanded", collapsed() ? "false" : "true");
      });
    };
    heading.addEventListener("click", toggle);
    heading.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter" || evt.key === " ") toggle(evt);
    });
    root.appendChild(heading);
    apply();

    for (const [label, g] of groups) {
      const row = document.createElement("div");
      row.className = "azur-ties-row";

      const lab = document.createElement("span");
      lab.className = "azur-ties-label";
      lab.textContent = label;

      const links = document.createElement("span");
      links.className = "azur-ties-links";
      g.items.forEach((e, i) => {
        if (i) links.appendChild(document.createTextNode(", "));
        links.appendChild(ties_makeLink(e, sourcePath));
      });

      row.append(lab, links);
      root.appendChild(row);
    }
    return root;
  }

  function ties_removeAll(el) {
    el.querySelectorAll("." + NODE_CLASS).forEach((n) => n.remove());
  }

  // Keep the panel outside the source editor, where CodeMirror manages text geometry.
  function ties_renderView(view) {
    const el = view.containerEl;
    if (!el) return;
    const file = view.file;

    const preview = el.querySelector(".markdown-preview-view");
    if (!plugin.azurTiesVisible || view.getMode() !== "preview" || !preview || !(file instanceof TFile) || file.extension !== "md") {
      ties_removeAll(el);
      return;
    }
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) {
      ties_removeAll(el);
      return;
    }

    const groups = ties_groups(file, fm);
    if (!groups.size) {
      ties_removeAll(el);
      return;
    }

    const sig = ties_signature(file, groups);
    const targets = [];
    preview.querySelectorAll(".metadata-container").forEach((c) => targets.push({ after: c }));
    if (!targets.length) {
      const sizer = preview.querySelector(".markdown-preview-sizer");
      if (sizer) targets.push({ first: sizer });
    }

    const keep = new Set();
    for (const t of targets) {
      const existing = t.after ? t.after.nextElementSibling : t.first.firstElementChild;
      if (existing && existing.classList.contains(NODE_CLASS) && existing.dataset.azurSig === sig) {
        keep.add(existing);
        continue;
      }
      const node = ties_buildNode(groups, file.path, sig);
      if (t.after) t.after.parentNode.insertBefore(node, t.after.nextSibling);
      else t.first.insertBefore(node, t.first.firstChild);
      keep.add(node);
    }
    // Remove panels that are stale or were displaced by Obsidian.
    el.querySelectorAll("." + NODE_CLASS).forEach((n) => {
      if (!keep.has(n)) n.remove();
    });
  }

  function ties_renderAll() {
    try {
      for (const leaf of app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view;
        if (!(view instanceof MarkdownView)) continue;
        ties_renderView(view);
      }
    } catch (e) {
      console.error("Lorebook ties: render failed", e);
    }
  }

  function ties_schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      ties_renderAll();
    }, DEBOUNCE_MS);
  }

  // Changes to the vault or to links invalidate the reverse index.
  function ties_invalidate() {
    reverseIndexes.clear();
    ties_schedule();
  }

  // The codex page (Lorebook v2) shows the same ties in its margin.
  plugin.azurTiesApi = { groups: ties_groups, makeLink: ties_makeLink };
  app.workspace.onLayoutReady(() => ties_schedule());
  plugin.registerEvent(app.workspace.on("lorebook:year-change", ties_schedule));
  plugin.registerEvent(app.workspace.on("file-open", ties_schedule));
  plugin.registerEvent(app.workspace.on("active-leaf-change", ties_schedule));
  plugin.registerEvent(app.workspace.on("layout-change", ties_schedule));
  plugin.registerEvent(app.metadataCache.on("changed", ties_invalidate));
  plugin.registerEvent(app.metadataCache.on("resolved", ties_invalidate));
  plugin.registerEvent(app.vault.on("create", ties_invalidate));
  plugin.registerEvent(app.vault.on("delete", ties_invalidate));
  plugin.registerEvent(app.vault.on("rename", ties_invalidate));

  plugin.addCommand({
    id: "toggle-ties-panel",
    name: "Toggle Ties panel",
    callback: () => {
      plugin.azurTiesVisible = !plugin.azurTiesVisible;
      ties_renderAll();
      new Notice(`Lorebook Ties: ${plugin.azurTiesVisible ? "shown" : "hidden"}.`);
    },
  });

  // The settings tab calls this after the entry types, excluded folders or relations change.
  plugin.refreshTies = ties_invalidate;

  // Remove every panel and pending timer on unload.
  plugin.register(() => {
    clearTimeout(timer);
    plugin.refreshTies = null;
    for (const leaf of app.workspace.getLeavesOfType("markdown")) {
      const el = leaf.view && leaf.view.containerEl;
      if (el) ties_removeAll(el);
    }
  });
}

module.exports = {
  azurTies,
};

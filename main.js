/*
 * Lorebook
 *
 * Worldbuilding tools for Obsidian. Notes are free-form apart from two things:
 * a summary callout that the author writes, and a "Record" callout that this plugin generates
 * from the note's properties. The Record is plain sentences with [[links]], so
 * relations that only exist as properties are also present in the note text,
 * where search and AI tools can read them.
 *
 * CSS class names, data attributes and the `azur-auto` callout type keep their
 * "azur" prefix on purpose: the Lorebook theme styles them.
 *
 * The block is a collapsed callout of type `azur-auto`. It is rebuilt in place
 * whenever the properties change, and appended to the end of the note the first
 * time. Everything else in the note is left alone.
 *
 * Visual tagging: each open markdown view gets CSS classes taken from its
 * frontmatter (category, status, threat_level), for example
 * `azur-category-faction`, `azur-status-active`, `azur-threat-high`. Only the
 * view's container element is touched; note files are never modified for this.
 *
 * Display features: Ties panel (two-way relations), "Audit the
 * chronicle" command, automatic cover shape, in-world dates beside start/end,
 * category marks in the file list, and margin contents. None write to notes.
 */
const { Plugin, TFile, Notice, parseYaml } = require("obsidian");

const BLOCK_RE = /^> \[!azur-auto\][^\n]*(?:\n>[^\n]*)*\n?/m;
const DEBOUNCE_MS = 1500;

const RELATION_PHRASES = {
  allies: "is allied with",
  rivals: "is a rival of",
  mentors: "was mentored by",
  family: "is family of",
  subordinates: "has as subordinates",
  creators: "was created by",
  parent_factions: "is part of",
  owners: "is owned by",
  counterparts: "is the counterpart of",
  derived_from: "is derived from",
  used_by: "is used by",
  participants: "involved the participants",
  factions_involved: "involved the factions",
  caused_by: "was caused by",
  led_to: "led to",
  related_to: "is related to",
  other_relations: "is related to",
};

// Short on purpose: it is the callout title, shown in a narrow column. The block is rebuilt from properties, so edit those, not this.
const DEFAULT_STATUSES = new Set(["alive", "active"]);
const TITLE = "Record (auto-generated)";

// ===== configuration =====
// Settings that the display modules read at run time. CFG is rebuilt from
// plugin.settings by lorebookApplyConfig(), which runs in onload and again after
// every change in the settings tab, so edits apply without a reload.
const LOREBOOK_DEFAULT_MONTHS = [
  "Prosinets", "Sechen", "Berezozol", "Kveten", "Traven", "Cherven",
  "Lipets", "Serpen", "Veresen", "Listopad", "Gruden", "Studen",
];

let CFG = {
  entryTypes: new Set(["Encyclopedia", "Location"]),
  excludedFolders: ["00 - Theme demo/"],
  months: LOREBOOK_DEFAULT_MONTHS.slice(),
  monthsEnabled: true,
  dateKeys: ["start", "end"],
  relations: Object.assign({}, RELATION_PHRASES),
  worldName: "",
};

const lbStrings = (value) =>
  (Array.isArray(value) ? value : []).map((v) => String(v == null ? "" : v).trim()).filter(Boolean);

/** Split "a, b ,c" into ["a", "b", "c"]. */
function lbSplitList(raw) {
  return String(raw == null ? "" : raw).split(",").map((v) => v.trim()).filter(Boolean);
}

/** Return the extra relations as a clean { key: phrase } object, or null if the value is unusable. */
function lbCleanRelations(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out = {};
  for (const [key, phrase] of Object.entries(value)) {
    if (typeof phrase !== "string") return null;
    const k = key.trim();
    const p = phrase.trim();
    if (!k || !p) return null;
    out[k] = p;
  }
  return out;
}

function lorebookApplyConfig(settings) {
  const st = settings || {};
  const types = lbStrings(st.entryTypes);
  const folders = lbStrings(st.excludedFolders)
    .map((f) => f.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .map((f) => f + "/");
  const months = lbStrings(st.months);
  CFG = {
    entryTypes: new Set(types.length ? types : LOREBOOK_DEFAULT_SETTINGS.entryTypes),
    excludedFolders: folders,
    months: months.length === 12 ? months : LOREBOOK_DEFAULT_MONTHS.slice(),
    monthsEnabled: st.monthsEnabled !== false,
    dateKeys: lbStrings(st.dateKeys),
    relations: Object.assign({}, RELATION_PHRASES, lbCleanRelations(st.extraRelations) || {}),
    worldName: typeof st.worldName === "string" ? st.worldName.trim() : "",
  };
}

// Files in an excluded folder (by default the theme demo) are not part of the
// world, so the Ties index and the audit leave them out.
const isWorldFile = (file) => {
  const path = String(file && file.path);
  return !CFG.excludedFolders.some((folder) => path.startsWith(folder));
};

// Frontmatter field -> CSS class prefix for the open note's view.
const TAG_FIELDS = [
  ["category", "azur-category-"],
  ["status", "azur-status-"],
  ["threat_level", "azur-threat-"],
];
const TAG_PREFIXES = TAG_FIELDS.map(([, prefix]) => prefix);

function asList(value) {
  if (value === null || value === undefined) return [];
  const raw = Array.isArray(value) ? value : [value];
  // A value that spans lines is folded to one line, so the block stays a single stable line.
  return raw.map((v) => String(v).replace(/\s*\r?\n\s*/g, " ").trim()).filter((v) => v && v !== "[]");
}
function asText(value) {
  const list = asList(value);
  return list.length ? list.join(", ") : "";
}
function article(word) {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}
function cleanLink(value) {
  return String(value).trim().replace(/^"+|"+$/g, "");
}

/** "A", "A and B", "A, B and C" */
function joinNames(names) {
  if (names.length <= 1) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

/**
 * Build the sentences for one note from its properties.
 *
 * Written for retrieval: every sentence is complete and self-contained (the subject is always named, never
 * "it" or "this"), states one thing, uses the exact names that appear in the world, and carries no
 * bookkeeping words. Values are never reinterpreted: a start date is reported as a start date.
 */
function generate(fm, title) {
  const lines = [];
  const category = asText(fm.category).toLowerCase();
  const isLocation = fm.type === "Location";
  const names = (key) => asList(fm[key]).map(cleanLink);

  // what the entry is
  if (isLocation) {
    let sentence = `${title} is ${article(category || "place")} ${category || "place"} location`;
    if (CFG.worldName) sentence += ` in ${CFG.worldName}`;
    if (asText(fm.population)) sentence += ` with a population of ${asText(fm.population)}`;
    lines.push(sentence + ".");
    if (asText(fm.safety_rating)) lines.push(`${title} has a safety rating of ${asText(fm.safety_rating)}.`);
  } else {
    let sentence = `${title} is ${article(category || "entry")} ${category || "entry"}`;
    const kinds = [asText(fm.faction_type), asText(fm.item_type), asText(fm.tech_type), asText(fm.subtype)].filter(Boolean);
    if (kinds.length) sentence += ` of type ${kinds.join(", ")}`;
    if (asText(fm.species)) sentence += `${kinds.length ? " and" : ""} of species ${cleanLink(asText(fm.species))}`;
    lines.push(sentence + ".");
    if (asText(fm.role)) lines.push(`${title} has the role of ${joinNames(asList(fm.role))}.`);
    if (asText(fm.rarity)) lines.push(`${title} has ${asText(fm.rarity)} rarity.`);
    if (asText(fm.availability)) lines.push(`${title} has ${asText(fm.availability).toLowerCase()} availability.`);
    // Only report a status that tells something: "Alive" and "Active" are the default state, and the threat
    // level is a game-balance rating; neither adds a fact worth a memory.
    if (asText(fm.status) && !DEFAULT_STATUSES.has(asText(fm.status).toLowerCase())) {
      lines.push(`${title} has the status ${asText(fm.status)}.`);
    }
    if (asText(fm.era)) lines.push(`${title} belongs to the era ${joinNames(asList(fm.era))}.`);
    // dates are reported exactly as written, in the world's own calendar
    if (asText(fm.start)) lines.push(`${title} has the start date ${asText(fm.start)} in the world's calendar.`);
    if (asText(fm.end)) lines.push(`${title} has the end date ${asText(fm.end)} in the world's calendar.`);
  }

  // location structure
  if (names("part_of").length) lines.push(`${title} is part of ${joinNames(names("part_of"))}.`);
  if (names("governing_faction").length) lines.push(`${title} is governed by ${joinNames(names("governing_faction"))}.`);
  if (asText(fm.start_point) && asText(fm.end_point)) {
    lines.push(`${title} runs from ${cleanLink(asText(fm.start_point))} to ${cleanLink(asText(fm.end_point))}.`);
  }
  if (names("access_point").length) lines.push(`${title} can be reached from ${joinNames(names("access_point"))}.`);

  // typed relations: one sentence per relation, direction preserved
  if (names("members").length) {
    const phrase = asText(fm.category) === "Faction" ? "has as members" : "is a member of";
    lines.push(`${title} ${phrase} ${joinNames(names("members"))}.`);
  }
  for (const [key, phrase] of Object.entries(CFG.relations)) {
    if (names(key).length) lines.push(`${title} ${phrase} ${joinNames(names(key))}.`);
  }
  if (names("associated_locations").length) lines.push(`${title} is associated with ${joinNames(names("associated_locations"))}.`);

  return lines;
}

function readFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  try {
    return parseYaml(m[1]) || null;
  } catch (e) {
    return null;
  }
}

// Set from the plugin settings. When on, the picture under the title follows the
// cover_image property.
let AZUR_COVER_SYNC = true;
const COVER_IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const COVER_WIDTH = 300;

/** "[[Shah.png|200]]", "Shah.png" or ["Shah.png"] -> "Shah.png". */
function coverName(value) {
  if (Array.isArray(value)) value = value[0];
  if (value === null || value === undefined) return "";
  return String(value).trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim();
}

/**
 * Keeps the picture directly under the "# Title" line in step with the cover_image
 * property: adds it when missing, swaps the file when the property changes (the
 * width is kept). An empty cover_image leaves the note alone, so a note without a
 * picture stays without one. A note whose first content line is not a title is
 * left untouched.
 */
function syncCover(text, fm) {
  if (!AZUR_COVER_SYNC) return text;
  const name = coverName(fm.cover_image);
  if (!name || !COVER_IMAGE_RE.test(name)) return text;
  const head = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!head) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.slice(head[0].length).split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || !/^#\s+\S/.test(lines[first])) return text;
  const next = lines.findIndex((l, i) => i > first && l.trim() !== "");
  const embed = next > 0 ? lines[next].match(/^!\[\[([^\]|#]+)((?:\|[^\]]*)?)\]\]\s*$/) : null;
  if (embed && COVER_IMAGE_RE.test(embed[1].trim())) {
    if (embed[1].trim() === name) return text;
    lines[next] = `![[${name}${embed[2]}]]`;
  } else {
    lines.splice(first + 1, 0, `![[${name}|${COVER_WIDTH}]]`);
  }
  return text.slice(0, head[0].length) + lines.join(eol);
}

/** Return the note text with its Record block rebuilt (or the same text if nothing changes). */
function rebuild(text, title) {
  const fm = readFrontmatter(text);
  if (!fm || !CFG.entryTypes.has(fm.type)) return text;
  text = syncCover(text, fm);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = generate(fm, title);
  if (!lines.length) return text;
  const block = ["> [!azur-auto]- " + TITLE, ...lines.map((l) => "> - " + l)].join(eol);

  const existing = text.match(BLOCK_RE);
  if (existing) {
    const trailing = /\n$/.test(existing[0]) ? eol : "";
    return text.replace(BLOCK_RE, () => block + trailing);
  }
  return text.replace(/\s*$/, "") + eol + eol + block + eol;
}

/** "Faction" -> "faction", "  High Risk!  " -> "high-risk" */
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
  const forwardKeys = () => ["members"]
    .concat(Object.keys(CFG.relations))
    .concat(["associated_locations"]);

  // Display titles for forward rows. Other keys get a title-cased fallback.
  const FORWARD_TITLES = {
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
  };

  // Set by the toggle command. Default: shown.
  if (plugin.azurTiesVisible === undefined) plugin.azurTiesVisible = true;

  let reverseIndex = null; // Map<targetPath, Array<{ key, file }>>, rebuilt when the vault changes.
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
    const m = s.match(/^\[\[([^\]]*)\]\]$/);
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

  // Scan every note once and record which notes name each target.
  function ties_buildReverse() {
    const index = new Map();
    for (const file of app.vault.getMarkdownFiles().filter(isWorldFile)) {
      const fm = app.metadataCache.getFileCache(file)?.frontmatter;
      if (!fm) continue;
      for (const key of forwardKeys()) {
        for (const raw of ties_list(fm[key])) {
          const target = ties_resolve(ties_linkpath(raw), file.path);
          if (!target || target.path === file.path) continue;
          if (!index.has(target.path)) index.set(target.path, []);
          index.get(target.path).push({ key, file });
        }
      }
    }
    return index;
  }

  function ties_getReverse() {
    if (!reverseIndex) reverseIndex = ties_buildReverse();
    return reverseIndex;
  }

  // Build the groups for one note: label -> entries. Forward ties come first.
  function ties_groups(file, fm) {
    const entries = [];

    for (const key of forwardKeys()) {
      for (const raw of ties_list(fm[key])) {
        const linkpath = ties_linkpath(raw);
        if (!linkpath) continue;
        const target = ties_resolve(linkpath, file.path);
        if (target && target.path === file.path) continue;
        entries.push({
          label: ties_title(key),
          dedupe: key + "|" + (target ? target.path : "?" + linkpath),
          target,
          linkpath,
        });
      }
    }

    for (const rel of ties_getReverse().get(file.path) || []) {
      entries.push({
        label: INVERSE_LABELS[rel.key] || ties_title(rel.key),
        dedupe: rel.key + "|" + rel.file.path,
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

  // Put one panel after each properties block. Reading view falls back to the top of the sizer.
  function ties_renderView(view) {
    const el = view.containerEl;
    if (!el) return;
    const file = view.file;

    if (!plugin.azurTiesVisible || !(file instanceof TFile) || file.extension !== "md") {
      ties_removeAll(el);
      return;
    }
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm || !CFG.entryTypes.has(fm.type)) {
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
    el.querySelectorAll(".metadata-container").forEach((c) => targets.push({ after: c }));
    if (!targets.length) {
      const sizer = el.querySelector(".markdown-preview-sizer");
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
    reverseIndex = null;
    ties_schedule();
  }

  app.workspace.onLayoutReady(() => ties_schedule());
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

// ===== module: audit =====
function azurAudit(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice, TFile } = obsidian;

  // Keys where "A lists B" should mean "B lists A back".
  const audit_SYMMETRIC_KEYS = ["allies", "rivals", "family", "counterparts"];
  const audit_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  // Section order in the modal, with the heading text shown.
  const audit_SECTIONS = [
    { kind: "missing", title: "Missing entries" },
    { kind: "ties", title: "One-sided ties" },
    { kind: "dates", title: "Dates" },
    { kind: "unfinished", title: "Unfinished entries" },
    { kind: "pieces", title: "Missing pieces" },
  ];

  // Strip the [[ ]] brackets, alias and heading parts, leaving the note name.
  function audit_cleanLink(raw) {
    let s = String(raw == null ? "" : raw).trim();
    const m = s.match(/^!?\[\[(.*)\]\]$/);
    if (m) s = m[1];
    return s.split("|")[0].split("#")[0].trim();
  }

  // Collect every wiki-link target inside a frontmatter value (string or array).
  function audit_wikiLinks(value, out) {
    if (value === null || value === undefined) return out;
    if (Array.isArray(value)) {
      for (const v of value) audit_wikiLinks(v, out);
      return out;
    }
    if (typeof value !== "string") return out;
    const re = /\[\[([^\]]+)\]\]/g;
    let m;
    while ((m = re.exec(value)) !== null) {
      const target = audit_cleanLink(m[1]);
      if (target) out.push(target);
    }
    return out;
  }

  // Plain non-empty strings from a frontmatter value.
  function audit_items(value) {
    if (value === null || value === undefined) return [];
    const raw = Array.isArray(value) ? value : [value];
    return raw
      .map((v) => String(v == null ? "" : v).trim())
      .filter((v) => v && v !== "[]");
  }

  function audit_pad(n, width) {
    return String(n).padStart(width, "0");
  }

  // Returns { empty: true }, { bad: raw } or { value: "YYYY-MM-DD" }.
  function audit_date(value) {
    if (value === null || value === undefined) return { empty: true };
    if (value instanceof Date) {
      if (isNaN(value.getTime())) return { bad: String(value) };
      return {
        value:
          audit_pad(value.getUTCFullYear(), 4) + "-" +
          audit_pad(value.getUTCMonth() + 1, 2) + "-" +
          audit_pad(value.getUTCDate(), 2),
      };
    }
    const s = String(value).trim();
    if (s === "" || s === "[]") return { empty: true };
    if (!audit_DATE_RE.test(s)) return { bad: s };
    const mo = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return { bad: s };
    return { value: s };
  }

  function audit_fm(file) {
    const cache = plugin.app.metadataCache.getFileCache(file);
    return (cache && cache.frontmatter) || null;
  }

  function audit_isEntry(file) {
    const fm = audit_fm(file);
    return !!fm && CFG.entryTypes.has(fm.type == null ? "" : String(fm.type).trim());
  }

  function audit_resolve(link, sourcePath) {
    if (!link) return null;
    return plugin.app.metadataCache.getFirstLinkpathDest(link, sourcePath) || null;
  }

  // Walk every entry and collect issues. Read-only: nothing is written.
  async function audit_scan() {
    const app = plugin.app;
    const entries = app.vault.getMarkdownFiles().filter(isWorldFile).filter(audit_isEntry);
    const missing = new Map(); // name -> { name, notes: Map(path -> TFile) }
    const issues = [];

    for (const file of entries) {
      const fm = audit_fm(file) || {};
      const cache = app.metadataCache.getFileCache(file) || {};

      // Relation targets: wiki-links in any frontmatter property, plus body links.
      const refs = new Set();
      for (const key of Object.keys(fm)) {
        for (const r of audit_wikiLinks(fm[key], [])) refs.add(r);
      }
      for (const l of cache.links || []) {
        const t = audit_cleanLink(l.link);
        if (t) refs.add(t);
      }
      for (const ref of refs) {
        if (audit_resolve(ref, file.path)) continue;
        if (!missing.has(ref)) missing.set(ref, { name: ref, notes: new Map() });
        missing.get(ref).notes.set(file.path, file);
      }

      // One-sided ties: A lists B under a symmetric key, but B does not list A back.
      for (const key of audit_SYMMETRIC_KEYS) {
        const targets = new Set(audit_wikiLinks(fm[key], []));
        for (const ref of targets) {
          const other = audit_resolve(ref, file.path);
          if (!other || !(other instanceof TFile) || other.path === file.path) continue;
          const otherFm = audit_fm(other) || {};
          const back = audit_wikiLinks(otherFm[key], []).some((r) => {
            const t = audit_resolve(r, other.path);
            return !!t && t.path === file.path;
          });
          if (!back) {
            issues.push({
              kind: "ties",
              severity: "info",
              note: file,
              message: `${key}: lists [[${other.basename}]], which does not list this note back under ${key}.`,
            });
          }
        }
      }

      // Dates: malformed values, and an end that falls before the start.
      const start = audit_date(fm.start);
      const end = audit_date(fm.end);
      if (start.bad !== undefined) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `start is not a valid date: "${start.bad}". Use YYYY-MM-DD.` });
      }
      if (end.bad !== undefined) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `end is not a valid date: "${end.bad}". Use YYYY-MM-DD.` });
      }
      if (start.value && end.value && end.value < start.value) {
        issues.push({ kind: "dates", severity: "error", note: file, message: `end (${end.value}) is earlier than start (${start.value}).` });
      }

      // Unfinished entries.
      const complete = fm.complete;
      if (complete === false || (typeof complete === "string" && complete.trim().toLowerCase() === "false")) {
        issues.push({ kind: "unfinished", severity: "info", note: file, message: "Marked complete: false." });
      }

      // Missing pieces: cover image, summary callout, category.
      const cover = audit_items(fm.cover_image)[0];
      if (!cover) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: "No cover_image set." });
      } else if (!audit_resolve(audit_cleanLink(cover), file.path)) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: `Cover file "${cover}" was not found.` });
      }
      if (audit_items(fm.category).length === 0) {
        issues.push({ kind: "pieces", severity: "info", note: file, message: "Category is empty." });
      }
      try {
        const text = await app.vault.cachedRead(file);
        if (!/^>\s*\[!summary\]/im.test(text)) {
          issues.push({ kind: "pieces", severity: "info", note: file, message: "No > [!summary] callout." });
        }
      } catch (err) {
        console.error("Lorebook audit: could not read " + file.path, err);
      }
    }

    // Missing entries, most wanted first.
    const missingList = [...missing.values()].sort(
      (a, b) => b.notes.size - a.notes.size || a.name.localeCompare(b.name)
    );
    const missingItems = missingList.map((m) => ({
      kind: "missing",
      severity: "warn",
      name: m.name,
      notes: [...m.notes.values()].sort((a, b) => a.path.localeCompare(b.path)),
    }));

    return {
      entryCount: entries.length,
      items: [...missingItems, ...issues],
    };
  }

  // Open a note by path, then close the report.
  function audit_openNote(modal, path) {
    Promise.resolve(plugin.app.workspace.openLinkText(path, "", false)).catch((err) => {
      console.error("Lorebook audit: could not open " + path, err);
    });
    modal.close();
  }

  // Clickable note name. Clicking opens the note and closes the report.
  function audit_link(modal, parent, file) {
    const a = parent.createEl("a", { cls: "azur-audit-link", text: file.basename, href: "#" });
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      audit_openNote(modal, file.path);
    });
    return a;
  }

  // Create the missing note in the vault root. Runs only on a click.
  async function audit_create(modal, name, btn) {
    const path = name + ".md";
    btn.disabled = true;
    try {
      const file = await plugin.app.vault.create(path, "");
      btn.setText("Created");
      await plugin.app.workspace.openLinkText(file.path, "", false);
      modal.close();
    } catch (err) {
      console.error("Lorebook audit: could not create " + path, err);
      btn.disabled = false;
      new Notice(`Could not create "${path}". The name may already exist or contain characters a file name cannot use.`);
    }
  }

  class AuditModal extends Modal {
    constructor(app, report) {
      super(app);
      this.report = report;
    }

    onOpen() {
      const { contentEl, modalEl } = this;
      const report = this.report;
      this.setTitle("Chronicle audit");
      modalEl.addClass("azur-audit-modal");
      contentEl.addClass("azur-audit");

      const total = report.items.length;
      const summary = contentEl.createDiv({ cls: "azur-audit-summary" });
      summary.createSpan({
        cls: "azur-audit-count",
        text: `${report.entryCount} entries checked, ${total} ${total === 1 ? "issue" : "issues"}`,
      });

      if (total === 0) {
        contentEl.createDiv({ cls: "azur-audit-empty", text: "Nothing to report" });
        return;
      }

      for (const section of audit_SECTIONS) {
        const items = report.items.filter((it) => it.kind === section.kind);
        if (items.length === 0) continue;

        const heading = contentEl.createEl("h3", { cls: "azur-audit-heading" });
        heading.createSpan({ text: section.title });
        heading.createSpan({ cls: "azur-audit-count", text: String(items.length) });

        const list = contentEl.createEl("ul", { cls: "azur-audit-list" });
        for (const item of items) {
          const li = list.createEl("li", { cls: "azur-audit-row" });
          if (item.kind === "missing") {
            const head = li.createDiv({ cls: "azur-audit-row-head" });
            head.createSpan({ cls: "azur-audit-name", text: item.name });
            const n = item.notes.length;
            head.createSpan({ cls: "azur-audit-count", text: `${n} ${n === 1 ? "mention" : "mentions"}` });
            const btn = head.createEl("button", { cls: "azur-audit-button", text: "Create" });
            btn.addEventListener("click", () => {
              audit_create(this, item.name, btn);
            });
            const refs = li.createDiv({ cls: "azur-audit-refs" });
            refs.createSpan({ cls: "azur-audit-message", text: "Linked from " });
            item.notes.forEach((file, i) => {
              if (i > 0) refs.appendText(", ");
              audit_link(this, refs, file);
            });
          } else {
            const head = li.createDiv({ cls: "azur-audit-row-head" });
            audit_link(this, head, item.note);
            head.createSpan({ cls: "azur-audit-severity", text: item.severity });
            li.createDiv({ cls: "azur-audit-message", text: item.message });
          }
        }
      }
    }

    onClose() {
      this.contentEl.empty();
    }
  }

  plugin.addCommand({
    id: "audit-chronicle",
    name: "Audit the chronicle",
    callback: () => {
      audit_scan()
        .then((report) => new AuditModal(plugin.app, report).open())
        .catch((err) => {
          console.error("Lorebook audit failed", err);
          new Notice("Chronicle audit failed. See the console.");
        });
    },
  });
}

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
  const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  // Builds the "D Month (MM), Y" text, or returns null for an empty or invalid value.
  const worldDateText = (raw) => {
    if (!CFG.monthsEnabled) return null;
    if (raw == null) return null;
    const m = DATE_RE.exec(String(raw).trim());
    if (!m) return null;
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const day = parseInt(m[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const mm = String(month).padStart(2, "0");
    return { day, name: CFG.months[month - 1], mm, year };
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
    const text = `${parts.day} ${parts.name} (${parts.mm}), ${parts.year}`;
    if (existing && existing.textContent === text) return;

    // Build a new span rather than edit the old one, so our own changes do not re-trigger the observer.
    const span = document.createElement("span");
    span.className = "azur-world-date";
    span.appendChild(document.createTextNode(`${parts.day} ${parts.name} `));
    const num = document.createElement("span");
    num.className = "azur-world-date-num";
    num.textContent = `(${parts.mm})`;
    span.appendChild(num);
    span.appendChild(document.createTextNode(`, ${parts.year}`));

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

// ===== module: explorer =====
/**
 * Adds a small category mark before each note's name in the File Explorer.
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

  // Read the category of a note by path. Arrays use their first item, empty values give "".
  const explorer_category = (path) => {
    const file = app.vault.getAbstractFileByPath(path);
    if (!file || !(file instanceof obsidian.TFile)) return "";
    const cache = app.metadataCache.getFileCache(file);
    let value = cache && cache.frontmatter ? cache.frontmatter.category : null;
    if (Array.isArray(value)) value = value[0];
    if (value === null || value === undefined || typeof value === "object") return "";
    return String(value).trim();
  };

  // Set or clear the two attributes on one explorer row.
  const explorer_setRow = (el, category) => {
    if (!category) {
      el.removeAttribute(ATTR_CATEGORY);
      el.removeAttribute(ATTR_MARK);
      return;
    }
    // The mark is the first character, uppercased: Character -> C, Faction -> F, Location -> L.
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
          explorer_setRow(row, explorer_category(path));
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

// ===== module: contents =====
// Folds the Properties panel when a note is opened. Display only: the reader can
// still open it, and it stays open until they switch to another note.
function azurFoldProperties(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const handled = new WeakMap(); // view -> path already folded
  const timers = [];

  const pass = () => {
    app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof obsidian.MarkdownView) || !view.file) return;
      if (handled.get(view) === view.file.path) return;
      const box = view.containerEl.querySelector(".metadata-container");
      if (!box) return;
      const head = box.querySelector(".metadata-properties-heading");
      if (!head) return;
      handled.set(view, view.file.path);
      if (!box.classList.contains("is-collapsed")) head.click();
    });
  };
  const run = () => {
    timers.splice(0).forEach(clearTimeout);
    [0, 250, 800].forEach((ms) => timers.push(setTimeout(() => { try { pass(); } catch (e) { console.error("[lorebook] fold properties", e); } }, ms)));
  };

  plugin.registerEvent(app.workspace.on("file-open", run));
  plugin.registerEvent(app.workspace.on("active-leaf-change", run));
  plugin.registerEvent(app.workspace.on("layout-change", run));
  plugin.register(() => timers.forEach(clearTimeout));
  run();
}

function azurMarginContents(plugin) {
  // Contents list in the left margin of reading view, on wide panes only.
  // It is a visual aid: it never writes to note files.
  const obsidian = require("obsidian");
  const MarkdownView = obsidian.MarkdownView;
  const app = plugin.app;

  // The additive table from @counter-style azur-cyrillic (theme.css, section 19).
  // Largest symbol first, so the letters run from the hundreds down to the units.
  const CYRILLIC_TABLE = [
    [900, "ц"], [800, "ѿ"], [700, "ѱ"], [600, "х"], [500, "ф"], [400, "у"],
    [300, "т"], [200, "с"], [100, "р"], [90, "ч"], [80, "п"], [70, "о"],
    [60, "ѯ"], [50, "н"], [40, "м"], [30, "л"], [20, "к"], [10, "і"],
    [9, "ѳ"], [8, "и"], [7, "з"], [6, "ѕ"], [5, "є"], [4, "д"], [3, "г"],
    [2, "в"], [1, "а"]
  ];

  // Space the margin needs beyond the text column: 30rem (about 480px).
  const MARGIN_REM = 27;
  // The text column width when the theme does not set --file-line-width: 44rem.
  const DEFAULT_LINE_REM = 44;
  // A heading counts as current when it is this many pixels from the top.
  const CURRENT_OFFSET = 80;

  let state = null;   // what is mounted right now, or null
  let timer = null;   // debounce timer for re-renders
  let frame = 0;      // pending scroll frame

  // Old Cyrillic numeral for n (1 to 999), with the titlo after it.
  function numeral(n) {
    if (!(n >= 1 && n <= 999)) return String(n) + "҃";
    let out = "";
    let left = n;
    for (const [value, letter] of CYRILLIC_TABLE) {
      while (left >= value) {
        out += letter;
        left -= value;
      }
    }
    return out + "҃";
  }

  // Heading text as the reader sees it, with whitespace collapsed.
  function domText(el) {
    return (el.textContent || "").replace(/\s+/g, " ").trim();
  }

  // Strip the simple markdown a cached heading can carry, so it matches the rendered text.
  function cleanHeading(raw) {
    return String(raw || "")
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Root font size in px, used to turn rem values into px.
  function rootPx() {
    const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return isFinite(fs) && fs > 0 ? fs : 16;
  }

  // Turn a CSS length (px, rem or em) into px. Anything else gets the default width.
  function lengthPx(raw) {
    const v = String(raw || "").trim();
    const num = parseFloat(v);
    if (!isFinite(num)) return DEFAULT_LINE_REM * rootPx();
    if (v.endsWith("px")) return num;
    if (v.endsWith("rem") || v.endsWith("em")) return num * rootPx();
    return DEFAULT_LINE_REM * rootPx();
  }

  // True when the pane is wide enough to leave a margin for the list.
  function isWide(view) {
    const el = view.containerEl;
    const lineRaw = getComputedStyle(el).getPropertyValue("--file-line-width");
    const need = lengthPx(lineRaw) + MARGIN_REM * rootPx();
    return el.clientWidth >= need;
  }

  // Highlight the last section whose heading has reached the top area.
  function markCurrent(scrollEl, entries, buttons) {
    let current = -1;
    entries.forEach((entry, i) => {
      const t = entry.topOf();
      if (t !== null && t - scrollEl.scrollTop <= CURRENT_OFFSET) current = i;
    });
    buttons.forEach((btn, i) => {
      const on = i === current;
      btn.classList.toggle("azur-contents-current", on);
      if (on) btn.setAttribute("aria-current", "location");
      else btn.removeAttribute("aria-current");
    });
  }

  // Scroll the reader to a section. Falls back to the link system if the heading was not found.
  function goTo(view, scrollEl, entry, heading) {
    try {
      const pos = entry.topOf();
      if (pos !== null) {
        // Animated by hand: the browser's own smooth scroll is switched off when
        // Windows has animations turned off, and a click here should always glide.
        const target = Math.max(0, pos - 24);
        const from = scrollEl.scrollTop;
        const dist = target - from;
        if (state && state.cancelGlide) state.cancelGlide();
        if (Math.abs(dist) < 2) return;
        const duration = Math.min(900, 350 + Math.abs(dist) * 0.25);
        const t0 = performance.now();
        let raf = 0;
        const stop = () => {
          cancelAnimationFrame(raf);
          scrollEl.removeEventListener("wheel", stop);
          scrollEl.removeEventListener("touchstart", stop);
          if (state) state.cancelGlide = null;
        };
        const step = (now) => {
          const p = Math.min(1, (now - t0) / duration);
          const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; // ease in-out
          scrollEl.scrollTop = from + dist * e;
          if (p < 1) raf = requestAnimationFrame(step); else stop();
        };
        scrollEl.addEventListener("wheel", stop, { passive: true });
        scrollEl.addEventListener("touchstart", stop, { passive: true });
        if (state) state.cancelGlide = stop;
        raf = requestAnimationFrame(step);
      } else {
        view.setEphemeralState({ subpath: "#" + heading });
      }
    } catch (e) {
      console.error("[lorebook] contents: could not scroll to heading", e);
    }
  }

  // Remove the list and its listener, and undo any position we set.
  function teardown() {
    if (!state) return;
    try {
      if (state.scrollEl && state.onScroll) state.scrollEl.removeEventListener("scroll", state.onScroll);
      if (state.nav) state.nav.remove();
      if (state.fixedPosition && state.containerEl) state.containerEl.style.position = "";
    } catch (e) {
      console.error("[lorebook] contents: teardown failed", e);
    }
    state = null;
  }

  // Build the list for the active reading view, or leave it off.
  function render() {
    try {
      teardown();
      const view = app.workspace.getActiveViewOfType(MarkdownView);
      if (!view || !view.file || !view.containerEl) return;
      const sourceMode = typeof view.getMode === "function" && view.getMode() === "source";
      if (typeof view.getMode === "function" && view.getMode() !== "preview" && !sourceMode) return;
      const wide = isWide(view);

      const cache = app.metadataCache.getFileCache(view.file);
      const heads = ((cache && cache.headings) || []).filter((h) => h.level === 2);
      if (heads.length < 3) return;

      // Reading view scrolls the preview pane. The editor (Live Preview or source)
      // scrolls CodeMirror's own scroller, and draws only the lines on screen, so
      // positions there come from CodeMirror's height map.
      const cm = sourceMode && view.editor ? view.editor.cm : null;
      const scrollEl = sourceMode
        ? (cm && cm.scrollDOM)
        : (view.containerEl.querySelector(".markdown-reading-view > .markdown-preview-view") ||
           view.containerEl.querySelector(".markdown-preview-view"));
      if (!scrollEl) return;
      const sizer = scrollEl.querySelector(".markdown-preview-sizer") || scrollEl;

      // Every cached section heading is listed. Reading view draws sections
      // lazily, so the heading element is looked up when it is needed.
      const findEl = (want, index) => {
        const domHeads = Array.from(sizer.querySelectorAll("h2"))
          .filter((h) => !h.closest(".callout, .markdown-embed"));
        return domHeads.find((d) => domText(d) === want) || null;
      };
      const matched = heads.map((h, i) => {
        const want = cleanHeading(h.heading);
        if (cm) {
          return {
            h, want,
            topOf() {
              try {
                const doc = cm.state.doc;
                const line = Math.min(h.position.start.line + 1, doc.lines);
                const block = cm.lineBlockAt(doc.line(line).from);
                const pad = cm.documentPadding ? cm.documentPadding.top : 0;
                return block.top + pad;
              } catch (e) { return null; }
            },
          };
        }
        return {
          h, want,
          topOf() {
            const el = findEl(want, i);
            return el ? el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop : null;
          },
        };
      });
      if (matched.length < 3) return;

      const containerEl = view.containerEl;
      let fixedPosition = false;
      if (getComputedStyle(containerEl).position === "static") {
        containerEl.style.position = "relative";
        fixedPosition = true;
      }

      const nav = document.createElement("nav");
      nav.className = "azur-contents" + (wide ? "" : " is-compact");
      nav.setAttribute("aria-label", "Contents");

      // On a pane too narrow for the margin the list becomes a small drop-down.
      const title = document.createElement(wide ? "div" : "button");
      title.className = "azur-contents-title";
      title.textContent = "Contents";
      if (!wide) {
        title.type = "button";
        title.setAttribute("aria-expanded", "false");
        title.addEventListener("click", (ev) => {
          ev.preventDefault();
          const open = nav.classList.toggle("is-open");
          title.setAttribute("aria-expanded", open ? "true" : "false");
        });
      }

      const list = document.createElement("ol");
      list.className = "azur-contents-list";

      const buttons = [];
      matched.forEach((entry, i) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "azur-contents-item";

        const num = document.createElement("span");
        num.className = "azur-contents-num";
        num.textContent = numeral(i + 1);

        const label = document.createElement("span");
        label.className = "azur-contents-text";
        label.textContent = entry.want;

        btn.append(num, label);
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          goTo(view, scrollEl, entry, cleanHeading(entry.h.heading));
          if (!wide) nav.classList.remove("is-open");
        });
        li.appendChild(btn);
        list.appendChild(li);
        buttons.push(btn);
      });

      nav.append(title, list);
      containerEl.appendChild(nav);

      const onScroll = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (state && state.scrollEl === scrollEl) markCurrent(scrollEl, matched, buttons);
        });
      };
      scrollEl.addEventListener("scroll", onScroll, { passive: true });

      state = { nav, scrollEl, onScroll, containerEl, fixedPosition };
      markCurrent(scrollEl, matched, buttons);
    } catch (e) {
      console.error("[lorebook] contents: render failed", e);
    }
  }

  // Debounced re-render, so bursts of events cost one pass.
  function scheduleRender() {
    clearTimeout(timer);
    timer = setTimeout(render, 300);
  }

  // Metadata changes only matter for the note on screen.
  function onCacheChanged(file) {
    try {
      const active = app.workspace.getActiveFile();
      if (active && file && file.path === active.path) scheduleRender();
    } catch (e) {
      console.error("[lorebook] contents: cache handler failed", e);
    }
  }

  const ws = app.workspace;
  plugin.registerEvent(ws.on("file-open", () => scheduleRender()));
  plugin.registerEvent(ws.on("active-leaf-change", () => scheduleRender()));
  plugin.registerEvent(ws.on("layout-change", () => scheduleRender()));
  plugin.registerEvent(app.metadataCache.on("changed", onCacheChanged));
  plugin.registerDomEvent(window, "resize", () => scheduleRender());

  plugin.register(() => {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    teardown();
  });

  scheduleRender();
}

// Portrait notes, reading view: shows the Record as a small folding shelf under the
// cover picture instead of at the foot of the note. The original block is only
// hidden by the theme; this builds a copy. Display only, never writes to a note.
function azurRecordShelf(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const timers = [];

  function build(content) {
    const shelf = document.createElement("div");
    shelf.className = "azur-record-shelf is-collapsed";
    const head = document.createElement("button");
    head.type = "button";
    head.className = "azur-record-shelf-head";
    head.setAttribute("aria-expanded", "false");
    const chev = document.createElement("span");
    chev.className = "azur-record-shelf-chevron";
    try { obsidian.setIcon(chev, "chevron-down"); } catch (e) { chev.textContent = "›"; }
    const label = document.createElement("span");
    label.textContent = "Record";
    head.append(chev, label);
    const body = document.createElement("div");
    body.className = "azur-record-shelf-body";
    body.appendChild(content.cloneNode(true));
    head.addEventListener("click", (ev) => {
      ev.preventDefault();
      const open = shelf.classList.toggle("is-collapsed") === false;
      head.setAttribute("aria-expanded", open ? "true" : "false");
    });
    shelf.append(head, body);
    return shelf;
  }

  function pass() {
    app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof obsidian.MarkdownView) || !view.file || !view.containerEl) return;
      const root = view.containerEl.querySelector(".markdown-reading-view > .markdown-preview-view");
      if (!root) return;
      const sizer = root.querySelector(":scope > .markdown-preview-sizer");
      if (!sizer) return;
      const picture = sizer.querySelector(":scope > div:has(> h1) + div > p:has(> .image-embed)");
      const record = sizer.querySelector(':scope > div > .callout[data-callout="azur-auto"]');
      const content = record && record.querySelector(".callout-content");
      const wanted = root.classList.contains("azur-cover-portrait") && picture && content;
      const old = sizer.querySelector(".azur-record-shelf");
      if (!wanted) {
        if (old) old.remove();
        root.classList.remove("azur-has-shelf");
        return;
      }
      // Rebuild only when the Record text changed or the shelf sits in another picture.
      if (old && old.parentElement === picture && old.dataset.sig === content.textContent) return;
      if (old) old.remove();
      const shelf = build(content);
      shelf.dataset.sig = content.textContent;
      picture.appendChild(shelf);
      root.classList.add("azur-has-shelf");
    });
  }

  function run() {
    timers.splice(0).forEach(clearTimeout);
    [350, 1200, 3000].forEach((ms) => timers.push(setTimeout(() => {
      try { pass(); } catch (e) { console.error("[lorebook] record shelf", e); }
    }, ms)));
  }

  // Reading view draws sections one by one; each draw can mean the Record or the
  // picture has just appeared, so look again shortly after the last one.
  let drawTimer = null;
  plugin.registerMarkdownPostProcessor(() => {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => {
      try { pass(); } catch (e) { console.error("[lorebook] record shelf", e); }
    }, 250);
  });

  plugin.registerEvent(app.workspace.on("file-open", run));
  plugin.registerEvent(app.workspace.on("active-leaf-change", run));
  plugin.registerEvent(app.workspace.on("layout-change", run));
  plugin.registerEvent(app.metadataCache.on("changed", run));
  plugin.register(() => {
    clearTimeout(drawTimer);
    timers.splice(0).forEach(clearTimeout);
    document.querySelectorAll(".azur-record-shelf").forEach((n) => n.remove());
    document.querySelectorAll(".azur-has-shelf").forEach((n) => n.classList.remove("azur-has-shelf"));
  });
  plugin.recordShelfPass = pass;
  run();
}

const LOREBOOK_DEFAULT_SETTINGS = {
  paperLight: "", paperDark: "", accentLight: "", accentDark: "",   // "" = theme default
  spotifyCards: true, foldProperties: true, foldTies: true,
  contents: true, explorerMarks: true, worldDates: true, coverShape: true, ties: true,
  coverSync: true, imageFolder: "05 - Files",
  radio: false, radioOpen: false, radioStation: "all", radioShuffle: true, radioMini: false,
  entryFolders: { Encyclopedia: "04 - Encyclopedia", Location: "03 - Atlas" },
  songCache: {},
  // Which `type` values count as entries (Record block, Ties panel, audit).
  entryTypes: ["Encyclopedia", "Location"],
  // Folders whose notes are left out of the Ties index and the audit.
  excludedFolders: ["00 - Theme demo"],
  // In-world calendar: twelve month names, a switch, and the properties that get the date text.
  months: LOREBOOK_DEFAULT_MONTHS.slice(),
  monthsEnabled: true,
  dateKeys: ["start", "end"],
  // Extra relation properties, as { key: "sentence phrase" }, added to the built-in ones.
  extraRelations: {},
  // Name of the world, used in the Record sentence for locations ("... location in <name>"). Empty = omitted.
  worldName: ""
};

const AZUR_THEME_COLOURS = {
  paperLight: "#eedfb4",
  paperDark: "#16110c",
  accentLight: "#a02616",
  accentDark: "#e0654a"
};

// Each colour gets its own body class so a mode without a custom value
// keeps the theme's own rule for that mode.
const AZUR_COLOUR_KEYS = [
  { key: "paperLight", cls: "azur-custom-paper-light", prop: "--az-cp-light" },
  { key: "paperDark", cls: "azur-custom-paper-dark", prop: "--az-cp-dark" },
  { key: "accentLight", cls: "azur-custom-accent-light", prop: "--az-ca-light" },
  { key: "accentDark", cls: "azur-custom-accent-dark", prop: "--az-ca-dark" }
];

function azurIsHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function azurColours(plugin) {
  const apply = () => {
    const body = document.body;
    const settings = plugin.settings || {};
    for (const { key, cls, prop } of AZUR_COLOUR_KEYS) {
      const value = settings[key];
      if (azurIsHex(value)) {
        body.classList.add(cls);
        body.style.setProperty(prop, value);
      } else {
        body.classList.remove(cls);
        body.style.removeProperty(prop);
      }
    }
  };

  plugin.applyColours = apply;
  apply();

  plugin.register(() => {
    for (const { cls, prop } of AZUR_COLOUR_KEYS) {
      document.body.classList.remove(cls);
      document.body.style.removeProperty(prop);
    }
  });
}

function azurMakeSettingTab(plugin) {
  const obsidian = require("obsidian");

  const COLOUR_ROWS = [
    { key: "paperLight", name: "Paper, light mode" },
    { key: "paperDark", name: "Paper, dark mode" },
    { key: "accentLight", name: "Accent, light mode" },
    { key: "accentDark", name: "Accent, dark mode" }
  ];

  const TOGGLES = [
    { key: "spotifyCards", name: "Spotify cards", desc: "Replaces embedded Spotify players with a light card. The player loads when you press Play." },
    { key: "foldProperties", name: "Fold Properties when a note opens" },
    { key: "foldTies", name: "Start the Ties panel folded" },
    { key: "contents", name: "Contents list" },
    { key: "explorerMarks", name: "Category marks in the file list" },
    { key: "worldDates", name: "In-world dates beside start and end" },
    { key: "coverShape", name: "Detect cover picture shape" },
    { key: "ties", name: "Ties panel" }
  ];

  class LorebookSettingTab extends obsidian.PluginSettingTab {
    constructor(app, pluginRef) {
      super(app, pluginRef);
    }

    display() {
      const containerEl = this.containerEl;
      containerEl.empty();

      // Colours
      new obsidian.Setting(containerEl).setName("Colours").setHeading();

      for (const row of COLOUR_ROWS) {
        const saved = plugin.settings[row.key];
        const current = azurIsHex(saved) ? saved : AZUR_THEME_COLOURS[row.key];

        new obsidian.Setting(containerEl)
          .setName(row.name)
          .setDesc("Pick a colour or reset to the theme default (paper and blood red).")
          .addColorPicker((picker) =>
            picker.setValue(current).onChange(async (value) => {
              plugin.settings[row.key] = value;
              await plugin.saveSettings();
              plugin.applyColours();
            })
          )
          .addButton((button) =>
            button.setButtonText("Reset").onClick(async () => {
              plugin.settings[row.key] = "";
              await plugin.saveSettings();
              plugin.applyColours();
              this.display();
            })
          );
      }

      // Features
      new obsidian.Setting(containerEl).setName("Features").setHeading();

      for (const toggle of TOGGLES) {
        const setting = new obsidian.Setting(containerEl).setName(toggle.name);
        if (toggle.desc) setting.setDesc(toggle.desc);
        setting.addToggle((t) =>
          t.setValue(plugin.settings[toggle.key] !== false).onChange(async (value) => {
            plugin.settings[toggle.key] = value;
            await plugin.saveSettings();
            new obsidian.Notice("Reload Obsidian to apply");
          })
        );
      }

      // New entries
      new obsidian.Setting(containerEl).setName("New entries").setHeading();

      if (!plugin.settings.entryFolders || typeof plugin.settings.entryFolders !== "object") {
        plugin.settings.entryFolders = { ...LOREBOOK_DEFAULT_SETTINGS.entryFolders };
      }

      // One folder per entry type of the guided form. Created when missing.
      const schema = plugin.settings.schema || AZUR_DEFAULT_SCHEMA;
      for (const typeName of Object.keys(schema.types)) {
        new obsidian.Setting(containerEl)
          .setName(`Folder for ${typeName} entries`)
          .setDesc("Where the guided command saves new notes of this type. The folder is created if it does not exist.")
          .addText((text) =>
            text
              .setPlaceholder(LOREBOOK_DEFAULT_SETTINGS.entryFolders[typeName] || typeName)
              .setValue(plugin.settings.entryFolders[typeName] || "")
              .onChange(async (value) => {
                plugin.settings.entryFolders[typeName] = value;
                await plugin.saveSettings();
              })
          );
      }

      new obsidian.Setting(containerEl)
        .setName("Folder for new pictures")
        .setDesc("Pictures added from the computer in the New entry form are copied here.")
        .addText((text) =>
          text
            .setPlaceholder(LOREBOOK_DEFAULT_SETTINGS.imageFolder)
            .setValue(plugin.settings.imageFolder || "")
            .onChange(async (value) => {
              plugin.settings.imageFolder = value;
              await plugin.saveSettings();
            })
        );

      new obsidian.Setting(containerEl)
        .setName("Keep the cover picture in step with the property")
        .setDesc("When cover_image is set or changed, the picture under the note title is added or swapped to match. A note with no cover_image is left alone.")
        .addToggle((t) =>
          t.setValue(plugin.settings.coverSync !== false).onChange(async (value) => {
            plugin.settings.coverSync = value;
            AZUR_COVER_SYNC = value;
            await plugin.saveSettings();
          })
        );

      // World
      new obsidian.Setting(containerEl).setName("World").setHeading();

      // A comma separated text field. A valid value is saved as you type; an invalid one is
      // not saved, and when you leave the field it is replaced by the last good value with a notice.
      const addListSetting = ({ key, name, desc, placeholder, problemFor }) => {
        new obsidian.Setting(containerEl).setName(name).setDesc(desc).addText((text) => {
          const shown = () => (plugin.settings[key] || []).join(", ");
          const problem = (raw) => (problemFor ? problemFor(lbSplitList(raw)) : "");
          text.setPlaceholder(placeholder).setValue(shown()).onChange(async (raw) => {
            if (problem(raw)) return;
            plugin.settings[key] = lbSplitList(raw);
            await plugin.saveSettings();
            plugin.applyConfig();
          });
          text.inputEl.addEventListener("blur", () => {
            const message = problem(text.getValue());
            if (!message) return;
            new obsidian.Notice(`${message} The previous value was kept.`);
            text.setValue(shown());
          });
        });
      };

      addListSetting({
        key: "entryTypes",
        name: "Entry types",
        desc: "Values of the type property that mark a note as an entry. Only these notes get a Record block, a Ties panel and a place in the audit. Separate with commas.",
        placeholder: "Encyclopedia, Location",
        problemFor: (list) => (list.length ? "" : "Add at least one entry type."),
      });

      addListSetting({
        key: "excludedFolders",
        name: "Excluded folders",
        desc: "Notes in these folders are left out of the Ties panel and the audit, for example a folder of theme demos or templates. Separate with commas.",
        placeholder: "Templates, Drafts",
      });

      new obsidian.Setting(containerEl)
        .setName("World name")
        .setDesc("Optional. Added to the Record sentence for locations, as in \"X is a city location in <name>\". Run the refresh command to rewrite existing Record blocks.")
        .addText((text) =>
          text.setPlaceholder("Leave empty to omit").setValue(plugin.settings.worldName || "").onChange(async (value) => {
            plugin.settings.worldName = value;
            await plugin.saveSettings();
            plugin.applyConfig();
          })
        );

      new obsidian.Setting(containerEl)
        .setName("Use month names for in-world dates")
        .setDesc("When on, a date such as 1204-03-15 is shown beside the property as 15 Month (03), 1204. When off, no extra text is added and dates appear as written.")
        .addToggle((t) =>
          t.setValue(plugin.settings.monthsEnabled !== false).onChange(async (value) => {
            plugin.settings.monthsEnabled = value;
            await plugin.saveSettings();
            plugin.applyConfig();
          })
        );

      addListSetting({
        key: "months",
        name: "Month names",
        desc: "Exactly twelve names, from the first month to the last, separated by commas.",
        placeholder: LOREBOOK_DEFAULT_MONTHS.join(", "),
        problemFor: (list) => (list.length === 12 ? "" : `Month names need exactly 12 entries, but ${list.length} were given.`),
      });

      addListSetting({
        key: "dateKeys",
        name: "Date properties",
        desc: "Properties that get the in-world date text. Values must be written as YYYY-MM-DD. Separate with commas.",
        placeholder: "start, end",
      });

      // Extra relation keys, as JSON.
      const relationsText = (value) =>
        value && Object.keys(value).length ? JSON.stringify(value, null, 2) : "";
      const parseRelations = (raw) => {
        const trimmed = String(raw || "").trim();
        if (!trimmed) return {};
        try { return lbCleanRelations(JSON.parse(trimmed)); } catch (e) { return null; }
      };
      new obsidian.Setting(containerEl)
        .setName("Extra relations")
        .setDesc("Add your own relation properties as a JSON object, from property name to the phrase used in the Record sentence, for example {\"patrons\": \"is supported by\"}. They also appear in the Ties panel. Leave empty for none.")
        .addTextArea((ta) => {
          ta.inputEl.rows = 5;
          ta.inputEl.style.width = "100%";
          ta.setPlaceholder("{\"patrons\": \"is supported by\"}").setValue(relationsText(plugin.settings.extraRelations));
          ta.onChange(async (raw) => {
            const parsed = parseRelations(raw);
            if (!parsed) return;
            plugin.settings.extraRelations = parsed;
            await plugin.saveSettings();
            plugin.applyConfig();
          });
          ta.inputEl.addEventListener("blur", () => {
            if (parseRelations(ta.getValue())) return;
            new obsidian.Notice("Extra relations must be a JSON object of text values. The previous value was kept.");
            ta.setValue(relationsText(plugin.settings.extraRelations));
          });
        });

      // Radio
      new obsidian.Setting(containerEl).setName("Radio").setHeading();
      new obsidian.Setting(containerEl)
        .setName("Open the radio at start")
        .setDesc("A docked player that plays the Spotify songs from the notes' Theme song sections, shuffled and looping. You can also open it from the Radio item in the status bar.")
        .addToggle((t) =>
          t.setValue(plugin.settings.radio === true).onChange(async (value) => {
            plugin.settings.radio = value;
            await plugin.saveSettings();
            new obsidian.Notice("Reload Obsidian to apply");
          })
        );
      new obsidian.Setting(containerEl)
        .setName("Spotify login")
        .setDesc("Sign in to Spotify in the radio panel. The login is kept in the player's own storage. Full tracks also need an Obsidian build with audio decryption support; without it Spotify plays previews.")
        .addButton((b) =>
          b.setButtonText("Log in").onClick(async () => {
            if (plugin.radioLogin) await plugin.radioLogin();
          })
        );

      // Vault setup
      new obsidian.Setting(containerEl).setName("Vault setup").setHeading();
      new obsidian.Setting(containerEl)
        .setName("Create folders and default bases")
        .setDesc("Creates the standard folders and the Encyclopedia, Atlas, Timeline and Here bases. Anything that already exists is left as it is.")
        .addButton((b) =>
          b.setButtonText("Create").setCta().onClick(async () => {
            await azurSetupVault(plugin);
          })
        );
    }
  }

  return new LorebookSettingTab(plugin.app, plugin);
}


function azurSpotify(plugin) {
  const obsidian = require("obsidian");

  // Enabled unless the user switched it off explicitly.
  if (!plugin.settings) plugin.settings = {};
  if (plugin.settings.spotifyCards === false) return;
  if (!plugin.settings.songCache || typeof plugin.settings.songCache !== "object") {
    plugin.settings.songCache = {};
  }
  const cache = plugin.settings.songCache;

  const SELECTOR = 'iframe[src*="open.spotify.com/embed/"]';
  const SRC_RE = /open\.spotify\.com\/embed\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/;
  const LABELS = { track: "Song", album: "Album", playlist: "Playlist", episode: "Episode", show: "Show", artist: "Artist" };
  const OEMBED = "https://open.spotify.com/oembed?url=";
  const SAVE_DELAY = 2000;

  const inflight = new Map(); // public url -> promise, so each url is requested once
  let observer = null;
  let sweepFrame = 0;
  let saveTimer = 0;
  let saveDirty = false;
  let unloaded = false;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Save settings at most once per SAVE_DELAY after new cache entries.
  function scheduleSave() {
    saveDirty = true;
    if (saveTimer) return;
    saveTimer = window.setTimeout(flushSave, SAVE_DELAY);
  }

  function flushSave() {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = 0;
    if (!saveDirty) return;
    saveDirty = false;
    Promise.resolve()
      .then(() => plugin.saveSettings())
      .catch(() => {});
  }

  // Title and thumbnail from Spotify's public oEmbed. Never throws.
  function fetchMeta(pub) {
    if (cache[pub]) return Promise.resolve(cache[pub]);
    if (inflight.has(pub)) return inflight.get(pub);
    const p = Promise.resolve()
      .then(() => obsidian.requestUrl({
        url: OEMBED + encodeURIComponent(pub),
        method: "GET",
        throw: false,
      }))
      .then((res) => {
        if (!res || res.status !== 200) return null;
        let data = null;
        try { data = JSON.parse(res.text); } catch (e) { return null; }
        if (!data || !data.title) return null;
        const entry = {
          title: String(data.title),
          thumb: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
        };
        cache[pub] = entry;
        scheduleSave();
        return entry;
      })
      .catch(() => null)
      .finally(() => { inflight.delete(pub); });
    inflight.set(pub, p);
    return p;
  }

  const thumbs = new Map(); // thumbnail url -> promise of a data URL (kept for this session)
  function thumbData(url) {
    if (thumbs.has(url)) return thumbs.get(url);
    const p = Promise.resolve()
      .then(() => obsidian.requestUrl({ url, method: "GET", throw: false }))
      .then((res) => {
        if (!res || res.status !== 200 || !res.arrayBuffer) return null;
        const bytes = new Uint8Array(res.arrayBuffer);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        const type = (res.headers && (res.headers["content-type"] || res.headers["Content-Type"])) || "image/jpeg";
        return "data:" + type + ";base64," + btoa(bin);
      })
      .catch(() => null);
    thumbs.set(url, p);
    return p;
  }

  function buildCard(kind, id, src) {
    const pub = `https://open.spotify.com/${kind}/${id}`;
    const height = kind === "track" || kind === "episode" ? 152 : 352;

    const card = el("div", "azur-song");
    card.dataset.kind = kind;

    const cover = el("div", "azur-song-cover", "Spotify");
    const info = el("div", "azur-song-info");
    const label = el("span", "azur-song-label", LABELS[kind] || "Album");
    const title = el("span", "azur-song-title", "Loading...");
    info.append(label, title);

    const actions = el("div", "azur-song-actions");
    const play = el("button", "azur-song-play", "Play");
    play.type = "button";
    const open = el("a", "azur-song-open", "Open");
    open.href = pub;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    actions.append(play, open);

    card.append(cover, info, actions);

    // Keep editor clicks on the card from moving the cursor in Live Preview.
    card.addEventListener("mousedown", (e) => e.stopPropagation());

    // Player state: saved holds the card's own children while a player is shown.
    let saved = null;

    function closePlayer(refocus) {
      if (!saved) return;
      const nodes = saved;
      saved = null;
      card.classList.remove("is-playing");
      card.replaceChildren(...nodes);
      if (refocus) play.focus();
    }
    card._azurClose = closePlayer;

    play.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (saved) return;

      // Only one player at a time.
      document.querySelectorAll(".azur-song.is-playing").forEach((other) => {
        if (other !== card && typeof other._azurClose === "function") other._azurClose(false);
      });

      saved = Array.from(card.childNodes);

      const frame = azurSpotifyView(src, height);
      frame.setAttribute("title", "Spotify player");
      frame.setAttribute("title", "Spotify player");

      const closeBtn = el("button", "azur-song-close", "Close");
      closeBtn.type = "button";
      closeBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closePlayer(true);
      });

      card.classList.add("is-playing");
      card.replaceChildren(closeBtn, frame);
    });

    fetchMeta(pub).then((meta) => {
      if (!meta) {
        title.textContent = "Open in Spotify";
        return;
      }
      title.textContent = meta.title;
      if (meta.thumb) {
        const img = el("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.onerror = () => {
          img.remove();
          cover.classList.remove("has-img");
          cover.textContent = "Spotify";
        };
        cover.textContent = "";
        cover.append(img);
        cover.classList.add("has-img");
        // Obsidian blocks remote images, so the picture is fetched by the app and
        // shown as a data URL.
        thumbData(meta.thumb).then((data) => {
          if (data) img.src = data; else img.onerror();
        });
      }
    });

    return card;
  }

  function convert(iframe) {
    const src = iframe.getAttribute("src") || "";
    const m = SRC_RE.exec(src);
    if (!m) return;
    iframe.replaceWith(buildCard(m[1], m[2], src));
  }

  function sweep() {
    if (unloaded) return;
    const frames = document.querySelectorAll(SELECTOR);
    for (const f of frames) {
      if (f.closest(".azur-song")) continue; // our own player
      try { convert(f); } catch (e) { /* leave this one alone */ }
    }
  }

  // Cheap callback: only schedules one sweep per frame.
  function onMutations(records) {
    if (sweepFrame) return;
    let hit = false;
    for (const rec of records) {
      const nodes = rec.addedNodes;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.nodeType !== 1) continue;
        if (n.tagName === "IFRAME" || (n.querySelector && n.querySelector(SELECTOR))) {
          hit = true;
          break;
        }
      }
      if (hit) break;
    }
    if (!hit) return;
    sweepFrame = requestAnimationFrame(() => {
      sweepFrame = 0;
      sweep();
    });
  }

  observer = new MutationObserver(onMutations);
  observer.observe(document.body, { childList: true, subtree: true });

  plugin.app.workspace.onLayoutReady(() => sweep());

  plugin.register(() => {
    unloaded = true;
    observer.disconnect();
    if (sweepFrame) {
      cancelAnimationFrame(sweepFrame);
      sweepFrame = 0;
    }
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    flushSave();
  });
}

// Default schema for worldbuilding notes.
// A field is { key, label, kind, options? }. Kinds: text, select, list, link, links, date, number.
// For select fields the first option is blank ("") and means unset.
const AZUR_DEFAULT_SCHEMA = {
  types: {
    Encyclopedia: {
      // Common fields are written after the category fields in the note.
      common: [
        { key: "era", label: "Era", kind: "list" },
        { key: "start", label: "Start", kind: "date" },
        { key: "end", label: "End", kind: "date" },
        { key: "associated_locations", label: "Associated locations", kind: "links" },
      ],
      categories: {
        Character: { fields: [
          { key: "species", label: "Species", kind: "link" },
          { key: "role", label: "Role", kind: "list" },
          { key: "status", label: "Status", kind: "select", options: ["", "Alive", "Dead", "Missing", "Unknown"] },
          { key: "mentors", label: "Mentors", kind: "links" },
          { key: "members", label: "Members", kind: "links" },
          { key: "subordinates", label: "Subordinates", kind: "links" },
          { key: "threat_level", label: "Threat level", kind: "select", options: ["", "Low", "Medium", "High", "Extreme"] },
        ] },
        Faction: { fields: [
          { key: "faction_type", label: "Faction type", kind: "select", options: ["", "Guild", "Order", "Cult", "Company", "Government", "Family", "Other"] },
          { key: "status", label: "Status", kind: "select", options: ["", "Active", "Disbanded", "Hidden", "Unknown"] },
          { key: "allies", label: "Allies", kind: "links" },
          { key: "rivals", label: "Rivals", kind: "links" },
          { key: "creators", label: "Creators", kind: "links" },
          { key: "parent_factions", label: "Parent factions", kind: "links" },
          { key: "threat_level", label: "Threat level", kind: "select", options: ["", "Low", "Medium", "High", "Extreme"] },
        ] },
        Species: { fields: [
          { key: "status", label: "Status", kind: "select", options: ["", "Extant", "Extinct", "Rare", "Unknown"] },
          { key: "related_to", label: "Related to", kind: "links" },
        ] },
        Item: { fields: [
          { key: "owners", label: "Owners", kind: "links" },
          { key: "derived_from", label: "Derived from", kind: "links" },
          { key: "used_by", label: "Used by", kind: "links" },
        ] },
        Event: { fields: [
          { key: "participants", label: "Participants", kind: "links" },
          { key: "factions_involved", label: "Factions involved", kind: "links" },
          { key: "caused_by", label: "Caused by", kind: "links" },
          { key: "led_to", label: "Led to", kind: "links" },
        ] },
        Concept: { fields: [
          { key: "related_to", label: "Related to", kind: "links" },
        ] },
      },
    },
    Location: {
      // Location has no common fields; the automatic keys are added by the code.
      common: [],
      categories: {
        Kingdom: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        Region: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        City: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
        Landmark: { fields: [
          { key: "part_of", label: "Part of", kind: "links" },
          { key: "governing_faction", label: "Governing faction", kind: "links" },
          { key: "population", label: "Population", kind: "number" },
          { key: "safety_rating", label: "Safety rating", kind: "select", options: ["", "Low", "Medium", "High"] },
        ] },
      },
    },
  },
};

// ---- Helpers for the guided editor: songs, summary, frontmatter edits ----
// Pure text functions: each takes the note text and returns the new text.

const SONG_HEADING_RE = /^##\s+(?:theme\s+songs?|songs?)\s*$/i;
const SONG_IFRAME_RE = /<iframe[^>]*open\.spotify\.com\/embed/i;
const RECORD_START_RE = /^>\s*\[!azur-auto\]/;

/** Spotify link, embed link or URI -> {kind, id}, or null. */
function songParse(input) {
  const s = String(input || "").trim();
  let m = s.match(/open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/);
  if (!m) m = s.match(/^spotify:(track|album|playlist|episode|show|artist):([A-Za-z0-9]+)$/);
  return m ? { kind: m[1], id: m[2] } : null;
}

function songPublicUrl(song) {
  return `https://open.spotify.com/${song.kind}/${song.id}`;
}

function songIframe(song) {
  const height = song.kind === "track" || song.kind === "episode" ? 152 : 352;
  return `<iframe src="https://open.spotify.com/embed/${song.kind}/${song.id}" width="100%" height="${height}" frameborder="0" allow="encrypted-media" loading="lazy"></iframe>`;
}

/** Split a note into its front part (frontmatter), body lines and line ending. */
function splitNote(text) {
  const m = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  const head = m ? m[0] : "";
  return {
    head,
    lines: text.slice(head.length).split(/\r?\n/),
    eol: text.includes("\r\n") ? "\r\n" : "\n",
  };
}

/** Where the Theme song section sits: heading line and the line after its last one. */
function songSection(lines) {
  const start = lines.findIndex((l) => SONG_HEADING_RE.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !/^#{1,6}\s/.test(lines[end]) && !RECORD_START_RE.test(lines[end])) end++;
  return { start, end };
}

/** The Spotify links in the Theme song section, as public URLs. */
function readSongs(text) {
  const { lines } = splitNote(text);
  const sec = songSection(lines);
  if (!sec) return [];
  const urls = [];
  for (const l of lines.slice(sec.start + 1, sec.end)) {
    if (!SONG_IFRAME_RE.test(l)) continue;
    const song = songParse(l);
    if (song) urls.push(songPublicUrl(song));
  }
  return urls;
}

/** Replace the Spotify players in the Theme song section with the given links. */
function applySongs(text, urls) {
  const { head, lines, eol } = splitNote(text);
  const iframes = [];
  const seen = new Set();
  for (const u of urls) {
    const song = songParse(u);
    if (!song || seen.has(song.kind + song.id)) continue;
    seen.add(song.kind + song.id);
    iframes.push(songIframe(song));
  }
  const sec = songSection(lines);
  if (sec) {
    const kept = lines.slice(sec.start + 1, sec.end).filter((l) => !SONG_IFRAME_RE.test(l));
    while (kept.length && kept[0].trim() === "") kept.shift();
    while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
    if (!iframes.length && !kept.length) {
      lines.splice(sec.start, sec.end - sec.start);
      // do not leave two blank lines where the section was
      if (lines[sec.start - 1] !== undefined && lines[sec.start - 1].trim() === "" &&
          lines[sec.start] !== undefined && lines[sec.start].trim() === "") lines.splice(sec.start, 1);
    } else {
      const inner = ["", ...(kept.length ? [...kept, ""] : []), ...iframes, ""];
      lines.splice(sec.start + 1, sec.end - sec.start - 1, ...inner);
    }
  } else if (iframes.length) {
    const rec = lines.findIndex((l) => RECORD_START_RE.test(l));
    const block = ["## Theme song", "", ...iframes, ""];
    if (rec >= 0) {
      if (rec > 0 && lines[rec - 1].trim() !== "") block.unshift("");
      lines.splice(rec, 0, ...block);
    } else {
      while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
      lines.push("", ...block);
    }
  }
  return head + lines.join(eol);
}

/** The summary callout: where it is and its text without the "> " marks. */
function summaryBlock(lines) {
  const start = lines.findIndex((l) => /^>\s*\[!summary\]/i.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && /^>/.test(lines[end])) end++;
  const body = lines.slice(start + 1, end).map((l) => l.replace(/^>\s?/, ""));
  return { start, end, text: body.join("\n").trim() };
}

function readSummary(text) {
  const b = summaryBlock(splitNote(text).lines);
  return b ? b.text : "";
}

/** Set, replace or remove the summary callout (the Argumentum). */
function applySummary(text, summary) {
  const { head, lines, eol } = splitNote(text);
  const arg = String(summary || "").trim();
  const block = summaryBlock(lines);
  const quoted = arg ? arg.split(/\r?\n/).map((l) => ("> " + l).trimEnd()) : [];
  if (block) {
    if (arg) {
      lines.splice(block.start + 1, block.end - block.start - 1, ...quoted);
    } else {
      lines.splice(block.start, block.end - block.start);
      if (lines[block.start] !== undefined && lines[block.start].trim() === "" &&
          (block.start === 0 || lines[block.start - 1].trim() === "")) lines.splice(block.start, 1);
    }
  } else if (arg) {
    let at = lines.findIndex((l) => l.trim() !== "");
    if (at >= 0 && /^#\s+\S/.test(lines[at])) {
      at++;
      if (lines[at] !== undefined && /^!\[\[[^\]]+\]\]\s*$/.test(lines[at])) at++;
    } else {
      at = 0;
    }
    const ins = ["", "> [!summary]", ...quoted];
    if (lines[at] !== undefined && lines[at].trim() !== "") ins.push("");
    lines.splice(at, 0, ...ins);
  }
  return head + lines.join(eol);
}

/** Remove the picture line directly under the title, when there is one. */
function removeCover(text) {
  const { head, lines, eol } = splitNote(text);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || !/^#\s+\S/.test(lines[first])) return text;
  const next = lines.findIndex((l, i) => i > first && l.trim() !== "");
  if (next < 0) return text;
  const m = lines[next].match(/^!\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]\s*$/);
  if (!m || !COVER_IMAGE_RE.test(m[1].trim())) return text;
  lines.splice(next, 1);
  return head + lines.join(eol);
}

/**
 * Change top level keys in the frontmatter and leave everything else as it was.
 * edits maps a key to its new lines (an array), or to null to remove the key.
 * Keys that are not in the note yet are added at the end.
 */
function applyFrontmatter(text, edits) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const blocks = [];
  let cur = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (/^[^\s#:-][^:]*:(\s|$)/.test(line)) {
      cur = { key: line.slice(0, line.indexOf(":")).trim(), lines: [line] };
      blocks.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    } else {
      blocks.push({ key: null, lines: [line] });
    }
  }
  const done = new Set();
  const out = [];
  for (const b of blocks) {
    if (b.key !== null && Object.prototype.hasOwnProperty.call(edits, b.key)) {
      done.add(b.key);
      if (edits[b.key]) out.push(...edits[b.key]);
    } else {
      out.push(...b.lines);
    }
  }
  for (const [key, lines] of Object.entries(edits)) {
    if (!done.has(key) && lines) out.push(...lines);
  }
  return "---" + eol + out.join(eol) + eol + "---" + m[2] + text.slice(m[0].length);
}

// Registers the "New entry" and "Edit entry" commands and the ribbon icon on the plugin.
function azurNewEntry(plugin) {
  // Load the Obsidian API inside the function, not at file top.
  const obsidian = require("obsidian");

  // Remove characters that are illegal in file names and in [[links]].
  const cleanName = (s) => String(s || "").replace(/[\\\/:*?"<>|#^[\]]/g, "").trim();

  // Split a comma separated string into trimmed, non-empty parts.
  const parseList = (raw) =>
    String(raw || "").split(",").map((s) => s.trim()).filter(Boolean);

  // Quote a plain YAML value only when YAML would misread it.
  const yamlScalar = (value) => {
    const s = String(value);
    const risky =
      /[:#"'\\]/.test(s) ||
      s !== s.trim() ||
      /^[\[\]{}&*!|>%@`,?-]/.test(s) ||
      /^(true|false|null|yes|no|on|off|~)$/i.test(s);
    return risky ? JSON.stringify(s) : s;
  };

  // Build the YAML lines for one field, following the rule for its kind.
  const fieldLines = (field, raw) => {
    const key = field.key;
    if (field.kind === "list") {
      const items = parseList(raw);
      return items.length
        ? [`${key}:`, ...items.map((i) => `  - ${yamlScalar(i)}`)]
        : [`${key}: []`];
    }
    if (field.kind === "links") {
      const items = parseList(raw).map(cleanName).filter(Boolean);
      return items.length
        ? [`${key}:`, ...items.map((i) => "  - " + JSON.stringify("[[" + i + "]]"))]
        : [`${key}: []`];
    }
    if (field.kind === "link") {
      const n = cleanName(raw);
      return [n ? `${key}: ` + JSON.stringify("[[" + n + "]]") : `${key}:`];
    }
    // Text, select, date and number values are written as given.
    const v = String(raw || "").trim();
    return [v ? `${key}: ${yamlScalar(v)}` : `${key}:`];
  };

  // Local time formatted as YYYY-MM-DDTHH:mm.
  const timestamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
      `T${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  // Assemble the note text: frontmatter, heading and optional summary callout.
  const buildNote = ({ name, type, category, own, common, values, argument, cover, songs, complete }) => {
    const lines = ["---", `type: ${type}`, `category: ${category}`];
    // Category fields come first, then the common fields.
    for (const f of [...own, ...common]) lines.push(...fieldLines(f, values[f.key]));
    const now = timestamp();
    lines.push(cover ? `cover_image: ${yamlScalar(cover)}` : 'cover_image: ""', `complete: ${complete ? "true" : "false"}`, `created: ${now}`, `updated: ${now}`, "---");
    lines.push("", `# ${name}`);
    if (cover) lines.push(`![[${cover}|${COVER_WIDTH}]]`);
    const arg = String(argument || "").trim();
    if (arg) {
      lines.push("", "> [!summary]", ...arg.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
    }
    const iframes = [];
    for (const u of String(songs || "").split(/\r?\n/)) {
      const song = songParse(u);
      if (song) iframes.push(songIframe(song));
    }
    if (iframes.length) lines.push("", "## Theme song", "", ...iframes);
    return lines.join("\n") + "\n";
  };

  // Lists the pictures in the vault, searchable by name.
  class AzurImagePicker extends obsidian.FuzzySuggestModal {
    constructor(app, onChoose) {
      super(app);
      this.onChoose = onChoose;
      this.setPlaceholder("Search pictures");
    }
    getItems() {
      return this.app.vault.getFiles().filter((f) => COVER_IMAGE_RE.test(f.name));
    }
    getItemText(file) { return file.path; }
    onChooseItem(file) { this.onChoose(file); }
  }

  // Modal that collects type, category, name, fields and the optional summary.
  class NewEntryModal extends obsidian.Modal {
    constructor(app, init) {
      super(app);
      this.file = (init && init.file) || null;      // set when editing an existing note
      // Use the plugin's schema override when present, otherwise the default.
      this.schema = (plugin.settings && plugin.settings.schema) || AZUR_DEFAULT_SCHEMA;
      this.typeNames = Object.keys(this.schema.types);
      this.type = this.typeNames[0];
      this.category = Object.keys(this.schema.types[this.type].categories)[0];
      this.name = "";
      this.argument = "";
      this.cover = "";
      this.songs = "";
      this.complete = false;
      this.values = {};
      this.busy = false;
      if (init) {
        this.type = init.type;
        this.category = init.category;
        this.name = init.name || "";
        this.argument = init.argument || "";
        this.cover = init.cover || "";
        this.songs = init.songs || "";
        this.complete = !!init.complete;
        this.values = Object.assign({}, init.values);
        this.initial = { values: Object.assign({}, init.values), argument: this.argument,
          cover: this.cover, songs: this.songs, complete: this.complete, category: this.category };
      }
    }

    // Common fields first, then the category's own fields (form order).
    fieldsFor() {
      const t = this.schema.types[this.type];
      const cat = t.categories[this.category] || {};
      return { common: t.common || [], own: cat.fields || [] };
    }

    onOpen() {
      const { contentEl } = this;
      contentEl.empty();
      contentEl.createEl("h2", { text: this.file ? "Edit entry" : "New entry" });

      // Type: changing it rebuilds the category list and the fields.
      new obsidian.Setting(contentEl).setName("Type").addDropdown((dd) => {
        for (const t of this.typeNames) dd.addOption(t, t);
        if (this.file) dd.setDisabled(true);   // moving a note to another type is done by hand
        dd.setValue(this.type).onChange((v) => {
          this.type = v;
          this.category = Object.keys(this.schema.types[v].categories)[0];
          this.values = {};
          this.renderCategory();
          this.renderFields();
        });
      });

      this.categoryEl = contentEl.createDiv();
      this.renderCategory();

      // Name: required, and Enter submits.
      new obsidian.Setting(contentEl)
        .setName("Name")
        .setDesc(this.file ? "To rename the entry, rename the note itself." : "Required. Characters illegal in file names are removed.")
        .addText((t) => {
          if (this.file) { t.setValue(this.name); t.setDisabled(true); return; }
          t.setPlaceholder("Entry name").onChange((v) => (this.name = v));
          t.inputEl.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              this.submit();
            }
          });
          setTimeout(() => t.inputEl.focus(), 0);
        });

      this.fieldsEl = contentEl.createDiv();
      this.renderFields();

      // Optional cover picture: one already in the vault, or a file from the computer.
      const pic = new obsidian.Setting(contentEl)
        .setName("Cover picture (optional)")
        .setDesc("Shown under the title. Leave it empty for a note without a picture.");
      const chosen = pic.descEl.createDiv({ text: "No picture chosen" });
      const showCover = () => { chosen.setText(this.cover ? "Chosen: " + this.cover : "No picture chosen"); };
      showCover();
      pic.addButton((b) => b.setButtonText("Choose from vault").onClick(() => {
        new AzurImagePicker(this.app, (file) => {
          this.cover = this.app.metadataCache.fileToLinktext(file, "");
          showCover();
        }).open();
      }));
      pic.addButton((b) => b.setButtonText("Add from computer").onClick(() => this.addFromComputer(showCover)));
      pic.addButton((b) => b.setButtonText("Clear").onClick(() => { this.cover = ""; showCover(); }));

      // Optional one or two sentence summary, written as a callout.
      new obsidian.Setting(contentEl)
        .setName("Argumentum (one or two sentences, optional)")
        .addTextArea((ta) => {
          ta.setPlaceholder("Short summary shown in a callout").setValue(this.argument);
          ta.onChange((v) => (this.argument = v));
          ta.inputEl.rows = 3;
        });

      // Theme songs: Spotify links, one per line. They become a Theme song section.
      new obsidian.Setting(contentEl)
        .setName("Theme songs (optional)")
        .setDesc("Spotify links, one per line. Each shows as a song card under a Theme song heading.")
        .addTextArea((ta) => {
          ta.setPlaceholder("https://open.spotify.com/track/...").setValue(this.songs);
          ta.onChange((v) => (this.songs = v));
          ta.inputEl.rows = 3;
        });

      new obsidian.Setting(contentEl)
        .setName("Finished")
        .setDesc("Tick when the entry is complete. Unfinished entries show faded in the bases.")
        .addToggle((t) => t.setValue(this.complete).onChange((v) => (this.complete = v)));

      new obsidian.Setting(contentEl).addButton((b) =>
        b.setButtonText(this.file ? "Save" : "Create").setCta().onClick(() => this.submit())
      );
    }

    onClose() {
      this.contentEl.empty();
    }

    // Copy a picture from the computer into the vault's image folder and choose it.
    addFromComputer(done) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.addEventListener("change", async () => {
        const f = input.files && input.files[0];
        if (!f) return;
        try {
          const { vault } = this.app;
          const folder = ((plugin.settings && plugin.settings.imageFolder) || "").replace(/[/]+$/, "");
          if (folder && !vault.getAbstractFileByPath(folder)) {
            try { await vault.createFolder(folder); } catch (e) { /* already there */ }
          }
          const dot = f.name.lastIndexOf(".");
          const base = dot > 0 ? f.name.slice(0, dot) : f.name;
          const ext = dot > 0 ? f.name.slice(dot) : "";
          let path = (folder ? folder + "/" : "") + f.name;
          for (let i = 1; vault.getAbstractFileByPath(path); i++) {
            path = (folder ? folder + "/" : "") + base + " " + i + ext;
          }
          const file = await vault.createBinary(path, await f.arrayBuffer());
          this.cover = this.app.metadataCache.fileToLinktext(file, "");
          done();
        } catch (e) {
          new obsidian.Notice("Could not add the picture: " + e.message);
        }
      });
      input.click();
    }

    // Rebuild the category dropdown for the current type.
    renderCategory() {
      this.categoryEl.empty();
      const cats = Object.keys(this.schema.types[this.type].categories);
      if (this.category && !cats.includes(this.category)) cats.push(this.category);
      new obsidian.Setting(this.categoryEl).setName("Category").addDropdown((dd) => {
        for (const c of cats) dd.addOption(c, c);
        dd.setValue(this.category).onChange((v) => {
          this.category = v;
          if (!this.file) this.values = {};
          this.renderFields();
        });
      });
    }

    // Short help text shown under a field.
    hintFor(f) {
      switch (f.kind) {
        case "date": return "In-world date, YYYY-MM-DD. Not a real calendar date.";
        case "list": return "Comma separated words.";
        case "links": return "Comma separated note names.";
        case "link": return "One note name.";
        case "number": return "Stored as written.";
        default: return "";
      }
    }

    // Rebuild the input list for the current category.
    renderFields() {
      this.fieldsEl.empty();
      const { common, own } = this.fieldsFor();
      for (const f of [...own, ...common]) {
        const current = this.values[f.key] ?? "";
        this.values[f.key] = current;
        const setting = new obsidian.Setting(this.fieldsEl).setName(f.label);
        const hint = this.hintFor(f);
        if (hint) setting.setDesc(hint);
        if (f.kind === "select") {
          setting.addDropdown((dd) => {
            for (const o of f.options || []) dd.addOption(o, o);
            if (current && !(f.options || []).includes(current)) dd.addOption(current, current);
            dd.setValue(current).onChange((v) => (this.values[f.key] = v));
          });
        } else {
          setting.addText((t) => {
            t.setPlaceholder(f.kind === "date" ? "YYYY-MM-DD" : "")
              .setValue(current)
              .onChange((v) => (this.values[f.key] = v));
          });
        }
      }
    }

    // Validate the form, then create the note.
    submit() {
      if (this.busy) return;
      const name = this.file ? this.file.basename : cleanName(this.name);
      if (!name) {
        new obsidian.Notice("Name is required");
        return;
      }
      const { common, own } = this.fieldsFor();
      for (const f of [...own, ...common]) {
        const v = String(this.values[f.key] || "").trim();
        if (f.kind === "date" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
          new obsidian.Notice(`${f.label} must be YYYY-MM-DD or empty`);
          return;
        }
      }
      this.busy = true;
      if (this.file) {
        this.saveNote(own, common).catch((e) => {
          this.busy = false;
          new obsidian.Notice(`Could not save: ${e.message}`);
        });
        return;
      }
      this.createNote(name, own, common).catch((e) => {
        this.busy = false;
        new obsidian.Notice(`Could not create note: ${e.message}`);
      });
    }

    // Write only what changed to the existing note: touched properties, the
    // summary, the cover picture and the song section. Everything else stays.
    async saveNote(own, common) {
      const init = this.initial;
      const edits = {};
      for (const f of [...own, ...common]) {
        const now = String(this.values[f.key] || "").trim();
        const before = String(init.values[f.key] || "").trim();
        if (now !== before) edits[f.key] = fieldLines(f, this.values[f.key]);
      }
      if (this.category !== init.category) edits.category = [`category: ${yamlScalar(this.category)}`];
      if (this.cover !== init.cover) edits.cover_image = [this.cover ? `cover_image: ${yamlScalar(this.cover)}` : 'cover_image: ""'];
      if (this.complete !== init.complete) edits.complete = [`complete: ${this.complete ? "true" : "false"}`];
      const bodyChanged = this.argument.trim() !== init.argument.trim() ||
        this.songs.trim() !== init.songs.trim() || this.cover !== init.cover;
      if (Object.keys(edits).length || bodyChanged) edits.updated = [`updated: ${timestamp()}`];

      let changed = false;
      await this.app.vault.process(this.file, (text) => {
        let next = text;
        if (Object.keys(edits).length) next = applyFrontmatter(next, edits);
        if (this.cover !== init.cover) {
          next = this.cover ? syncCover(next, { cover_image: this.cover }) : removeCover(next);
        }
        if (this.argument.trim() !== init.argument.trim()) next = applySummary(next, this.argument);
        if (this.songs.trim() !== init.songs.trim()) next = applySongs(next, this.songs.split(/\r?\n/));
        changed = next !== text;
        return next;
      });
      this.close();
      new obsidian.Notice(changed ? `Saved ${this.file.basename}` : "Nothing to change");
    }

    // Create the folder and file, or open the note if it already exists.
    async createNote(name, own, common) {
      const { vault, workspace } = this.app;
      const entryFolders = (plugin.settings && plugin.settings.entryFolders) || {};
      const folder = entryFolders[this.type] || this.type;
      const path = `${folder}/${name}.md`;

      // Create the folder when it is missing, ignoring "already exists".
      if (!vault.getAbstractFileByPath(folder)) {
        try {
          await vault.createFolder(folder);
        } catch (e) {
          if (!String(e && e.message).includes("already exists")) throw e;
        }
      }

      // Never overwrite an existing note; open it instead.
      const existing = vault.getAbstractFileByPath(path);
      if (existing) {
        new obsidian.Notice(`${name} already exists`);
        this.close();
        await workspace.getLeaf(false).openFile(existing);
        return;
      }

      const content = buildNote({
        name,
        type: this.type,
        category: this.category,
        own,
        common,
        values: this.values,
        argument: this.argument,
        cover: this.cover,
        songs: this.songs,
        complete: this.complete,
      });
      const file = await vault.create(path, content);
      this.close();
      await workspace.getLeaf(false).openFile(file);
      new obsidian.Notice(`Created ${name}`);
    }
  }

  // Open the modal from the command palette or the ribbon icon.
  const openModal = () => new NewEntryModal(plugin.app).open();
  plugin.addCommand({ id: "new-entry", name: "New entry (guided)", callback: openModal });

  // Open the same form filled with the data of an existing entry.
  const dateText = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v == null ? "" : v));
  const bare = (v) => String(v).replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
  const readValue = (f, raw) => {
    if (raw === null || raw === undefined) return "";
    const arr = Array.isArray(raw) ? raw : [raw];
    if (f.kind === "list") return arr.map((x) => String(x).trim()).filter((x) => x && x !== "[]").join(", ");
    if (f.kind === "links" || f.kind === "link") return arr.map(bare).filter(Boolean).join(", ");
    if (f.kind === "date") return dateText(raw);
    return String(raw);
  };
  const editEntry = async (file) => {
    const text = await plugin.app.vault.read(file);
    const fm = readFrontmatter(text);
    const schema = (plugin.settings && plugin.settings.schema) || AZUR_DEFAULT_SCHEMA;
    if (!fm || !schema.types[fm.type]) {
      new obsidian.Notice("This note is not an entry (no known type in its properties).");
      return;
    }
    const t = schema.types[fm.type];
    const category = fm.category ? String(fm.category) : Object.keys(t.categories)[0];
    const cat = t.categories[category] || {};
    const values = {};
    for (const f of [...(cat.fields || []), ...(t.common || [])]) values[f.key] = readValue(f, fm[f.key]);
    new NewEntryModal(plugin.app, {
      file, type: fm.type, category, values, name: file.basename,
      argument: readSummary(text),
      cover: coverName(fm.cover_image),
      songs: readSongs(text).join("\n"),
      complete: fm.complete === true || String(fm.complete).toLowerCase() === "true",
    }).open();
  };
  plugin.addCommand({
    id: "edit-entry",
    name: "Edit this entry (guided)",
    checkCallback: (checking) => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || file.extension !== "md") return false;
      if (!checking) editEntry(file);
      return true;
    },
  });
  plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
    if (!(file instanceof obsidian.TFile) || file.extension !== "md") return;
    menu.addItem((item) => item.setTitle("Edit entry").setIcon("pencil").onClick(() => editEntry(file)));
  }));
  plugin.addRibbonIcon("feather", "New entry", openModal);
}


// Vault setup: creates the default folders and Bases files.
// Existing folders and files are never overwritten or modified.

// Default layout of a Lorebook vault. Folder paths are relative to the vault root.
const AZUR_VAULT_LAYOUT = {
  folders: ["01 - Campaigns", "02 - MOC", "03 - Atlas", "04 - Encyclopedia", "05 - Files"],
  basesFolder: "02 - MOC",
  bases: {
    "Encyclopedia.base": `properties:
  note.category:
    displayName: Category
views:
  - type: cards
    name: Ency
    filters:
      and:
        - file.folder.endsWith("04 - Encyclopedia")
    order:
      - file.name
      - category
      - complete
    cardSize: 220
    imageAspectRatio: 1.25
    image: note.cover_image
  - type: table
    name: View
    filters:
      and:
        - file.folder.endsWith("04 - Encyclopedia")
`,
    "Atlas.base": `views:
  - type: cards
    name: Table
    filters:
      and:
        - file.folder.endsWith("03 - Atlas")
    order:
      - file.name
      - category
    cardSize: 220
    imageAspectRatio: 1.25
    image: note.cover_image
`,
    "Timeline.base": `views:
  - type: chronos-timeline-view
    name: Timeline
    filters:
      and:
        - file.inFolder("04 - Encyclopedia")
    order:
      - file.name
      - type
      - end
      - start
  - type: chronos-timeline-view
    name: View
`,
    "Here.base": `filters:
  and:
    - file.hasLink(this.file)
    - file.ext == "md"
properties:
  note.category:
    displayName: Category
views:
  - type: table
    name: What's here
    groupBy:
      property: type
      direction: ASC
    order:
      - file.name
      - category
      - type
`
  }
};

// Create one folder, creating any missing parent folders first.
// Records the outcome in the result object and the failures list.
async function azurEnsureFolder(vault, path, result, failures) {
  const parts = path.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    // Already exists: note it once for the top-level target only.
    if (vault.getAbstractFileByPath(current) !== null) {
      continue;
    }
    try {
      await vault.createFolder(current);
      result.foldersCreated.push(current);
    } catch (err) {
      // "Already exists" errors are harmless. Anything else is a real failure.
      if (vault.getAbstractFileByPath(current) === null) {
        failures.push(`folder ${current}: ${err && err.message ? err.message : err}`);
        console.error(`[Lorebook setup] Could not create folder ${current}`, err);
        // Stop here, because deeper levels cannot be created without this one.
        return;
      }
    }
  }
}

// Run the vault setup. Creates missing folders and base files only.
async function azurSetupVault(plugin) {
  const obsidian = require("obsidian");
  const vault = plugin.app.vault;
  const layout = AZUR_VAULT_LAYOUT;

  const result = { foldersCreated: [], basesCreated: [], skipped: [] };
  const failures = [];

  // Build the folder list: layout folders plus any user-configured folders.
  const folders = [...layout.folders];

  const entryFolders = plugin.settings && plugin.settings.entryFolders;
  if (entryFolders && typeof entryFolders === "object") {
    for (const value of Object.values(entryFolders)) {
      if (typeof value === "string" && value.trim() !== "") {
        folders.push(value);
      }
    }
  }

  const imageFolder = plugin.settings && plugin.settings.imageFolder;
  if (typeof imageFolder === "string" && imageFolder.trim() !== "") {
    folders.push(imageFolder);
  }

  // Ensure the bases folder exists even if it is not in the layout list.
  folders.push(layout.basesFolder);

  // Create each unique folder once.
  const seen = new Set();
  for (const folder of folders) {
    const cleanPath = folder.replace(/^\/+|\/+$/g, "");
    if (cleanPath === "" || seen.has(cleanPath)) continue;
    seen.add(cleanPath);

    try {
      if (vault.getAbstractFileByPath(cleanPath) !== null) {
        result.skipped.push(cleanPath);
      } else {
        await azurEnsureFolder(vault, cleanPath, result, failures);
      }
    } catch (err) {
      failures.push(`folder ${cleanPath}: ${err && err.message ? err.message : err}`);
      console.error(`[Lorebook setup] Folder step failed for ${cleanPath}`, err);
    }
  }

  // Create each base file only if it is missing.
  for (const [name, content] of Object.entries(layout.bases)) {
    const path = `${layout.basesFolder}/${name}`;
    try {
      if (vault.getAbstractFileByPath(path) !== null) {
        result.skipped.push(path);
        continue;
      }
      // The bases follow the folders chosen in the settings.
      const ef = (plugin.settings && plugin.settings.entryFolders) || {};
      const trimSlashes = (s) => String(s || "").replace(/^\/+|\/+$/g, "");
      const enc = trimSlashes(ef.Encyclopedia);
      const atlas = trimSlashes(ef.Location);
      let body = content;
      if (enc) body = body.split("04 - Encyclopedia").join(enc);
      if (atlas) body = body.split("03 - Atlas").join(atlas);
      await vault.create(path, body);
      result.basesCreated.push(path);
    } catch (err) {
      failures.push(`base ${path}: ${err && err.message ? err.message : err}`);
      console.error(`[Lorebook setup] Could not create base ${path}`, err);
    }
  }

  // Build the summary notice.
  const created = result.foldersCreated.length + result.basesCreated.length;
  let message;
  if (created === 0 && result.skipped.length > 0 && failures.length === 0) {
    message = "Everything was already in place.";
  } else {
    message = `Set up: ${result.foldersCreated.length} folders and ${result.basesCreated.length} bases created, ${result.skipped.length} already there.`;
  }
  if (failures.length > 0) {
    message += ` ${failures.length} failed, see console.`;
  }
  new obsidian.Notice(message);

  return result;
}

// Register the command that runs the vault setup.
function azurSetupVaultCommand(plugin) {
  plugin.addCommand({
    id: "setup-vault",
    name: "Create folders and default bases",
    callback: () => azurSetupVault(plugin)
  });
}


"use strict";

/*
 * Lorebook Radio: a docked player for the Spotify songs listed in the "Theme song"
 * sections of your notes. Everything the user sees is our own UI (parchment dock,
 * stations, queue, progress). Spotify's embed is only the audio engine and stays
 * hidden unless the user logs in or turns on "Show player".
 *
 * Honest limits:
 * - Spotify embeds play full tracks only for a logged in Spotify account (Premium
 *   or free) and an Obsidian/Chromium build with Widevine. Otherwise they play
 *   30 second previews.
 * - The engine is a hidden Electron <webview>. We read its play state from media
 *   events and click Spotify's own play button. The button selectors are guesses
 *   (RADIO_PLAY_SELECTORS) and may break whenever Spotify changes the embed page.
 *   If no button is found the user gets a Notice and can use "Show player".
 * - Auto advance on the "ended" event applies to tracks and episodes. For albums,
 *   playlists and shows the embed itself moves between tracks, so use Next.
 * - Mobile has no webview: an iframe is shown visibly with no remote control, no
 *   progress and no auto advance. Our transport buttons are hidden there.
 * - Closing the dock removes the player view, which stops playback. Use the mini
 *   strip to keep music going while the dock is out of the way.
 * - Display only. This module never writes to notes.
 * - No polling and no observers. Updates come from vault and workspace events,
 *   webview events, and a few single shot timers (all cleaned up on unload).
 */

const RADIO_SPOTIFY_RE = /open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/g;
const RADIO_HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const RADIO_SECTION_NAMES = ["theme song", "theme songs", "song", "songs"];
const RADIO_AUTO_RE = /^>\s*\[!azur-auto\]/i;

// GUESSES about Spotify's embed page. Kept in one place so they are easy to fix.
const RADIO_PLAY_SELECTORS = [
  '[data-testid="play-pause-button"]',
  'button[aria-label^="Play"]',
  'button[aria-label*="play" i]',
];

const RADIO_EMBED_PREFIX = "https://open.spotify.com/embed/";
const RADIO_UPNEXT_COUNT = 6;

// Returns unique {kind, id} pairs from the song sections of a note's text.
// Handles plain links, embed urls and the src of pasted embed iframes.
function radioParseSongs(text) {
  const lines = String(text || "").split(/\r?\n/);
  const body = [];
  let inSection = false;
  for (const line of lines) {
    const heading = RADIO_HEADING_RE.exec(line);
    if (heading) {
      // Any heading ends the previous section; a song heading starts a new one.
      inSection = RADIO_SECTION_NAMES.includes(heading[1].trim().toLowerCase());
      continue;
    }
    if (RADIO_AUTO_RE.test(line)) {
      inSection = false;
      continue;
    }
    if (inSection) body.push(line);
  }

  const songs = [];
  const seen = new Set();
  for (const match of body.join("\n").matchAll(RADIO_SPOTIFY_RE)) {
    const kind = match[1];
    const id = match[2];
    const key = kind + "/" + id;
    if (seen.has(key)) continue;
    seen.add(key);
    songs.push({ kind: kind, id: id });
  }
  return songs;
}

function radioHeight(kind) {
  return kind === "track" || kind === "episode" ? 152 : 352;
}

function radioEmbedUrl(song) {
  return RADIO_EMBED_PREFIX + song.kind + "/" + song.id;
}

function radioPublicUrl(song) {
  return "https://open.spotify.com/" + song.kind + "/" + song.id;
}

function radioSongKey(song) {
  return song.kind + "/" + song.id;
}

function radioSameSong(a, b) {
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

function radioNoteName(path) {
  return String(path || "").split("/").pop().replace(/\.md$/i, "");
}

// m:ss, or h:mm:ss from one hour up. Unknown values show as 0:00.
function radioFormatTime(sec) {
  let s = Math.floor(Number(sec));
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = (r < 10 ? "0" : "") + r;
  if (h > 0) return h + ":" + (m < 10 ? "0" : "") + m + ":" + ss;
  return m + ":" + ss;
}

function radioTruncate(text, max) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, Math.max(0, max - 1)).trimEnd() + "…" : s;
}

// True when path equals or lies under any excluded folder entry.
function radioExcluded(path, folders) {
  if (!Array.isArray(folders)) return false;
  const p = String(path || "");
  for (const raw of folders) {
    const f = String(raw || "").replace(/^\/+|\/+$/g, "");
    if (!f) continue;
    if (p === f || p.startsWith(f + "/")) return true;
  }
  return false;
}

// Frontmatter category as a plain string ("" when missing).
function radioCategory(value) {
  let v = Array.isArray(value) ? value[0] : value;
  if (v === undefined || v === null) return "";
  v = String(v).replace(/^\[\[|\]\]$/g, "").trim();
  return v;
}

// Small seeded generator (mulberry32). Used by tests; the dock uses Math.random.
function radioMakeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates. Returns a new array; rng must return numbers in [0, 1).
function radioShuffle(list, rng) {
  const random = typeof rng === "function" ? rng : Math.random;
  const a = Array.from(list || []);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

/*
 * Builds a play queue from index entries.
 * entries: [{kind, id, path (or sourcePath/source), category}]
 * opts: {station: "note" | "all" | "cat:<Category>", notePath (for "note"),
 *        shuffle (default true), rng, avoidFirst ({kind,id} or "kind/id")}
 * Returns unique songs as [{kind, id, source, sourcePath}] (source and sourcePath
 * both hold the note path). Without shuffle the order is sorted by note path, then
 * by order inside the note. With shuffle, avoidFirst keeps the previous round's
 * last song from opening the new round when more than one song exists.
 */
function radioBuildQueue(entries, opts) {
  const o = opts || {};
  const station = o.station || "all";
  const random = typeof o.rng === "function" ? o.rng : Math.random;
  const shuffle = o.shuffle !== false;

  let list = [];
  for (const e of entries || []) {
    if (!e || !e.kind || !e.id) continue;
    list.push({
      kind: e.kind,
      id: e.id,
      path: String(e.sourcePath || e.source || e.path || ""),
      category: e.category,
    });
  }

  if (station === "note") {
    if (o.notePath) list = list.filter((e) => e.path === o.notePath);
  } else if (station.startsWith("cat:")) {
    const cat = station.slice(4);
    list = list.filter((e) => e.category === cat);
  }

  // Array.prototype.sort is stable, so songs keep their order inside a note.
  list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const seen = new Set();
  let out = [];
  for (const e of list) {
    const key = radioSongKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: e.kind, id: e.id, source: e.path, sourcePath: e.path });
  }

  if (shuffle) {
    out = radioShuffle(out, random);
    const avoid = o.avoidFirst
      ? (typeof o.avoidFirst === "string" ? o.avoidFirst : radioSongKey(o.avoidFirst))
      : "";
    if (avoid && out.length > 1 && radioSongKey(out[0]) === avoid) {
      const j = 1 + Math.floor(random() * (out.length - 1));
      const tmp = out[0];
      out[0] = out[j];
      out[j] = tmp;
    }
  }
  return out;
}

// Script injected into the Spotify embed page. It reports media events through
// console.log (read by the dock via the webview console-message event), exposes a
// play/pause click, and starts playback shortly after load when asked to.
function radioInjectedScript(selectors, autoplay) {
  if (window.__azurRadioInstalled) return;
  window.__azurRadioInstalled = true;
  var lastTick = 0;
  function send(name, el) {
    try {
      console.log("azur-radio:" + JSON.stringify({ e: name, t: el.currentTime, d: el.duration }));
    } catch (err) { /* ignore */ }
  }
  ["play", "pause", "ended", "timeupdate", "loadedmetadata"].forEach(function (name) {
    // Media events do not bubble, so listen in the capture phase.
    document.addEventListener(name, function (ev) {
      var el = ev.target;
      if (!el || (el.tagName !== "AUDIO" && el.tagName !== "VIDEO")) return;
      if (name === "timeupdate") {
        var now = Date.now();
        if (now - lastTick < 1000) return;
        lastTick = now;
      }
      send(name, el);
    }, true);
  });
  function findButton() {
    for (var i = 0; i < selectors.length; i++) {
      var b = document.querySelector(selectors[i]);
      if (b) return b;
    }
    return null;
  }
  window.__azurRadioToggle = function () {
    var b = findButton();
    if (!b) return false;
    b.click();
    return true;
  };
  if (autoplay) {
    setTimeout(function () {
      var media = document.querySelectorAll("audio,video");
      var playing = false;
      for (var i = 0; i < media.length; i++) {
        if (!media[i].paused) playing = true;
      }
      if (!playing) window.__azurRadioToggle();
    }, 1200);
  }
}

function radioInjectCode(autoplay) {
  return "(" + radioInjectedScript.toString() + ")(" + JSON.stringify(RADIO_PLAY_SELECTORS) + "," + (autoplay ? "true" : "false") + ")";
}

// One place that makes a Spotify player view. On desktop it is an Electron
// <webview> with its own saved cookie jar, so a Spotify login is remembered and
// the player runs in its own process. On mobile, or when webviews are missing, it
// falls back to a plain iframe.
const AZUR_SPOTIFY_PARTITION = "persist:lorebook-spotify";
function azurSpotifyView(src, height) {
  const hasWebview = typeof window !== "undefined" && !!(window.process && window.process.versions && window.process.versions.electron);
  let view;
  if (hasWebview) {
    view = document.createElement("webview");
    view.setAttribute("partition", AZUR_SPOTIFY_PARTITION);
    view.setAttribute("webpreferences", "autoplayPolicy=no-user-gesture-required");
    view.setAttribute("allowpopups", "");
    view.style.display = "block";
    view.style.width = "100%";
    view.style.height = height + "px";
  } else {
    view = document.createElement("iframe");
    view.setAttribute("width", "100%");
    view.setAttribute("height", String(height));
    view.setAttribute("allow", "encrypted-media; autoplay");
    view.style.border = "0";
  }
  view.setAttribute("src", src);
  view.dataset.azurWebview = hasWebview ? "1" : "";
  return view;
}
function azurSetSpotifyViewHeight(view, height) {
  if (view.dataset.azurWebview) view.style.height = height + "px";
  else view.setAttribute("height", String(height));
}

function azurRadio(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  const state = {
    disposed: false,
    open: false,
    mini: plugin.settings.radioMini === true,
    station: typeof plugin.settings.radioStation === "string" ? plugin.settings.radioStation : "",
    shuffle: plugin.settings.radioShuffle !== false,
    index: new Map(), // path -> { file, songs }
    indexed: false,
    indexing: false,
    indexPromise: null,
    queue: [],
    pos: -1,
    current: null, // { kind, id, source, sourcePath }
    playing: false,
    position: 0,
    duration: 0,
    showPlayer: false,
    login: false,
    ready: false, // webview dom-ready seen at least once
    autoplay: false, // autoplay flag for the next injection
    lastEnded: 0,
    upOpen: false,
    noteHasSongs: false,
    qseq: 0,
    bseq: 0,
    dock: null,
    view: null,
    webview: false,
    els: {},
    statusEl: null,
    timers: { save: null, render: null, note: null, index: null },
    pending: new Set(),
    thumbs: new Map(), // public url -> data url
    metaSeen: new Set(),
    oembedTried: new Set(),
    metaQueue: [],
    metaActive: 0,
  };

  function fail(where, err) {
    console.error("Lorebook Radio: " + where, err);
  }

  // Wraps a handler so an error or a rejected promise is logged, never thrown.
  function safe(fn, where) {
    return function () {
      try {
        const r = fn.apply(null, arguments);
        if (r && typeof r.catch === "function") r.catch((e) => fail(where || "handler failed", e));
      } catch (e) {
        fail(where || "handler failed", e);
      }
    };
  }

  function activeFile() {
    const file = app.workspace.getActiveFile();
    return file && file.extension === "md" ? file : null;
  }

  function excludedFolders() {
    return CFG.excludedFolders;
  }

  // ---------- settings ----------

  function flushSave() {
    Promise.resolve()
      .then(() => plugin.saveSettings())
      .catch((e) => fail("could not save settings", e));
  }

  function saveSoon() {
    if (state.disposed) return;
    if (state.timers.save) clearTimeout(state.timers.save);
    state.timers.save = setTimeout(() => {
      state.timers.save = null;
      flushSave();
    }, 2000);
  }

  function persistOpen(open) {
    if (plugin.settings.radio !== true) return;
    plugin.settings.radioOpen = open;
    saveSoon();
  }

  function songCache() {
    if (!plugin.settings.songCache || typeof plugin.settings.songCache !== "object") plugin.settings.songCache = {};
    return plugin.settings.songCache;
  }

  // ---------- song data: titles and covers ----------

  function cachedMeta(song) {
    const c = plugin.settings.songCache;
    return (c && song && c[radioPublicUrl(song)]) || null;
  }

  function titleOf(song) {
    const m = cachedMeta(song);
    return m && m.title ? String(m.title) : "Song";
  }

  function thumbOf(song) {
    return song ? state.thumbs.get(radioPublicUrl(song)) || "" : "";
  }

  function categoryOfPath(path) {
    try {
      const rec = state.index.get(path);
      const file = rec ? rec.file : app.vault.getAbstractFileByPath(path);
      if (!file) return "";
      const cache = app.metadataCache.getFileCache(file);
      return radioCategory(cache && cache.frontmatter && cache.frontmatter.category);
    } catch (e) {
      return "";
    }
  }

  function pumpMeta() {
    while (!state.disposed && state.metaActive < 2 && state.metaQueue.length) {
      const job = state.metaQueue.shift();
      state.metaActive++;
      job()
        .catch((e) => fail("song info failed", e))
        .finally(() => {
          state.metaActive--;
          pumpMeta();
        });
    }
  }

  function arrayBufferToBase64(buf) {
    if (typeof obsidian.arrayBufferToBase64 === "function") return obsidian.arrayBufferToBase64(buf);
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function loadMeta(song, wantThumb) {
    const url = radioPublicUrl(song);
    const store = songCache();
    let entry = store[url];
    if ((!entry || !entry.title || (wantThumb && !entry.thumb)) && !state.oembedTried.has(url)) {
      state.oembedTried.add(url);
      const res = await obsidian.requestUrl({
        url: "https://open.spotify.com/oembed?url=" + encodeURIComponent(url),
        throw: false,
      });
      if (res && res.status === 200) {
        let data = null;
        try {
          data = res.json;
        } catch (e) {
          data = null;
        }
        if (data && typeof data.title === "string" && data.title) {
          entry = Object.assign({}, entry, {
            title: data.title,
            thumb: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
          });
          store[url] = entry;
          saveSoon();
        }
      }
    }
    if (wantThumb && entry && entry.thumb && !state.thumbs.has(url) && !state.disposed) {
      // Obsidian's CSP blocks remote images, so the cover becomes a data url.
      const res = await obsidian.requestUrl({ url: entry.thumb, throw: false });
      if (res && res.status === 200 && res.arrayBuffer) {
        let mime = "image/jpeg";
        const headers = res.headers || {};
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === "content-type" && /^image\//i.test(headers[k])) mime = String(headers[k]).split(";")[0];
        }
        if (state.thumbs.size >= 40) state.thumbs.delete(state.thumbs.keys().next().value);
        state.thumbs.set(url, "data:" + mime + ";base64," + arrayBufferToBase64(res.arrayBuffer));
      }
    }
    scheduleRender();
  }

  // Asks for a song's title (and optionally cover). Never blocks; failures only
  // leave the "Song" fallback in place.
  function wantMeta(song, wantThumb) {
    if (state.disposed || !song) return;
    const url = radioPublicUrl(song);
    const key = url + (wantThumb ? "#t" : "");
    if (state.metaSeen.has(key)) return;
    const cached = cachedMeta(song);
    const needText = !cached || !cached.title;
    const needThumb = wantThumb && (!cached || !cached.thumb || !state.thumbs.has(url));
    if (!needText && !needThumb) return;
    state.metaSeen.add(key);
    state.metaQueue.push(() => loadMeta(song, wantThumb));
    pumpMeta();
  }

  // ---------- index ----------

  function mayHaveSongs(file) {
    const cache = app.metadataCache.getFileCache(file);
    if (!cache) return true; // not cached yet: read it to be sure
    const heads = cache.headings;
    if (!heads) return false;
    return heads.some((h) => RADIO_SECTION_NAMES.includes(String(h.heading || "").trim().toLowerCase()));
  }

  async function indexFile(file, fresh) {
    if (!file || file.extension !== "md" || radioExcluded(file.path, excludedFolders())) {
      if (file) state.index.delete(file.path);
      return;
    }
    let text;
    try {
      text = fresh ? await app.vault.read(file) : await app.vault.cachedRead(file);
    } catch (e) {
      fail("could not read " + file.path, e);
      return;
    }
    const songs = radioParseSongs(text);
    if (songs.length) state.index.set(file.path, { file: file, songs: songs });
    else state.index.delete(file.path);
  }

  function ensureIndexed() {
    if (state.indexPromise) return state.indexPromise;
    state.indexing = true;
    state.indexPromise = (async () => {
      const files = app.vault.getMarkdownFiles();
      let n = 0;
      for (const file of files) {
        if (state.disposed) return;
        if (radioExcluded(file.path, excludedFolders())) continue;
        if (!mayHaveSongs(file)) continue;
        await indexFile(file, false);
        // Yield now and then so a large vault never freezes the window.
        if (++n % 40 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      state.indexed = true;
    })()
      .catch((e) => fail("indexing failed", e))
      .finally(() => {
        state.indexing = false;
        onIndexChanged();
      });
    return state.indexPromise;
  }

  function onIndexChanged() {
    scheduleRender();
  }

  function indexEntries() {
    const out = [];
    for (const [path, rec] of state.index) {
      const category = categoryOfPath(path);
      for (const s of rec.songs) out.push({ kind: s.kind, id: s.id, path: path, category: category });
    }
    return out;
  }

  // Incremental refresh: one timer, only the files that changed.
  function queueIndexPath(path) {
    if (state.disposed || !state.indexPromise) return;
    state.pending.add(path);
    if (state.timers.index) clearTimeout(state.timers.index);
    state.timers.index = setTimeout(() => {
      state.timers.index = null;
      const paths = Array.from(state.pending);
      state.pending.clear();
      (async () => {
        for (const p of paths) {
          if (state.disposed) return;
          const f = app.vault.getAbstractFileByPath(p);
          if (f && f.extension === "md") await indexFile(f, true);
          else state.index.delete(p);
        }
        onIndexChanged();
        refreshNoteDot();
      })().catch((e) => fail("index update failed", e));
    }, 800);
  }

  function onVaultChange(file, oldPath) {
    if (!file) return;
    if (typeof oldPath === "string") queueIndexPath(oldPath);
    if (file.extension === "md") {
      queueIndexPath(file.path);
    } else if (file.extension === undefined) {
      // A folder was removed or renamed: refresh every indexed note under it.
      const prefix = (typeof oldPath === "string" ? oldPath : file.path) + "/";
      for (const p of Array.from(state.index.keys())) {
        if (p.startsWith(prefix)) queueIndexPath(p);
      }
    }
  }

  // ---------- stations and queue ----------

  async function songsOf(file) {
    if (!file) return [];
    try {
      return radioParseSongs(await app.vault.cachedRead(file));
    } catch (e) {
      fail("could not read note songs", e);
      return [];
    }
  }

  function stationList() {
    const cats = new Set();
    if (state.indexed) {
      for (const e of indexEntries()) if (e.category) cats.add(e.category);
    }
    const list = [
      { value: "note", label: "This note" },
      { value: "all", label: "All songs" },
    ];
    Array.from(cats).sort((a, b) => a.localeCompare(b)).forEach((c) => list.push({ value: "cat:" + c, label: "Category: " + c }));
    return list;
  }

  function resolveStation() {
    const saved = plugin.settings.radioStation;
    const entries = indexEntries();
    if (typeof saved === "string") {
      if (saved === "note") return "note";
      if (saved === "all" && entries.length) return "all";
      if (saved.startsWith("cat:") && entries.some((e) => e.category === saved.slice(4))) return saved;
    }
    return entries.length ? "all" : "note";
  }

  async function buildQueueNow(avoidFirst) {
    let entries = [];
    let notePath;
    if (state.station === "note") {
      const file = activeFile();
      notePath = file ? file.path : undefined;
      const cat = file ? categoryOfPath(file.path) : "";
      entries = (await songsOf(file)).map((s) => ({ kind: s.kind, id: s.id, path: file.path, category: cat }));
    } else {
      await ensureIndexed();
      entries = indexEntries();
    }
    return radioBuildQueue(entries, {
      station: state.station,
      shuffle: state.shuffle,
      rng: Math.random,
      avoidFirst: avoidFirst,
      notePath: notePath,
    });
  }

  // Builds the queue for the current station and plays its first song.
  async function startStation(autoplay) {
    const token = ++state.qseq;
    const q = await buildQueueNow(null);
    if (token !== state.qseq || state.disposed) return false;
    if (!q.length) {
      renderAll();
      return false;
    }
    state.queue = q;
    state.pos = 0;
    state.current = q[0];
    loadCurrent(autoplay);
    return true;
  }

  async function setStation(value, persist) {
    const prev = state.station;
    state.station = value;
    const ok = await startStation(true);
    if (!ok) {
      state.station = prev;
      new obsidian.Notice("Radio: no songs found for that station.");
      renderStations();
      return;
    }
    if (persist) {
      plugin.settings.radioStation = value;
      saveSoon();
    }
    renderAll();
  }

  async function setShuffle(on) {
    state.shuffle = !!on;
    plugin.settings.radioShuffle = state.shuffle;
    saveSoon();
    const cur = state.current;
    if (cur) {
      const q = await buildQueueNow(null);
      const i = q.findIndex((s) => radioSameSong(s, cur));
      if (state.shuffle) {
        // Keep the playing song first and reorder the rest.
        if (i >= 0) q.splice(i, 1);
        q.unshift(cur);
        state.queue = q;
        state.pos = 0;
      } else if (i >= 0) {
        state.queue = q;
        state.pos = i;
      } else {
        q.unshift(cur);
        state.queue = q;
        state.pos = 0;
      }
    }
    renderAll();
  }

  async function goNext(autoplay) {
    if (!state.queue.length || state.pos < 0) {
      await startStation(true);
      return;
    }
    if (state.pos + 1 < state.queue.length) {
      state.pos++;
    } else {
      // Loop: rebuild (reshuffled) and avoid opening with the song that just played.
      const last = state.current;
      let q = await buildQueueNow(last);
      if (!q.length) {
        q = radioBuildQueue(
          state.queue.map((s) => ({ kind: s.kind, id: s.id, path: s.sourcePath })),
          { station: "all", shuffle: state.shuffle, rng: Math.random, avoidFirst: last }
        );
      }
      if (!q.length) return;
      state.queue = q;
      state.pos = 0;
    }
    state.current = state.queue[state.pos];
    loadCurrent(autoplay !== false);
  }

  function goPrevious() {
    if (!state.queue.length || state.pos < 0) {
      startStation(true).catch((e) => fail("start failed", e));
      return;
    }
    // Like a CD player: late in a song, Previous restarts it first.
    if (state.pos > 0 && !(state.position > 3)) state.pos--;
    state.current = state.queue[state.pos];
    loadCurrent(true);
  }

  function jumpTo(index) {
    if (index < 0 || index >= state.queue.length) return;
    state.pos = index;
    state.current = state.queue[index];
    loadCurrent(true);
  }

  // ---------- engine ----------

  function execView(code) {
    if (!state.webview || !state.view || !state.ready) return Promise.resolve(undefined);
    try {
      return Promise.resolve(state.view.executeJavaScript(code)).catch(() => undefined);
    } catch (e) {
      return Promise.resolve(undefined);
    }
  }

  function navigate(url) {
    const v = state.view;
    if (!v) return;
    if (state.webview && state.ready) {
      try {
        const p = v.loadURL(url);
        if (p && typeof p.catch === "function") p.catch(() => {});
        return;
      } catch (e) {
        // fall through to the src attribute
      }
    }
    v.setAttribute("src", url);
  }

  function loadCurrent(autoplay) {
    const song = state.current;
    if (!song || !state.view) return;
    state.autoplay = !!autoplay;
    state.playing = false;
    state.position = 0;
    state.duration = 0;
    wantMeta(song, true);
    if (!state.login) navigate(radioEmbedUrl(song));
    renderAll();
  }

  function setPlaying(p) {
    if (state.playing === p) return;
    state.playing = p;
    renderPlayState();
    renderStatus();
  }

  function onEnded() {
    const now = Date.now();
    if (now - state.lastEnded < 3000) return; // ignore a second ended right after
    state.lastEnded = now;
    const cur = state.current;
    if (!cur || (cur.kind !== "track" && cur.kind !== "episode")) return;
    goNext(true).catch((e) => fail("advance failed", e));
  }

  function onConsole(ev) {
    const msg = ev && typeof ev.message === "string" ? ev.message : "";
    if (msg.lastIndexOf("azur-radio:", 0) !== 0) return;
    if (state.login) return;
    let data;
    try {
      data = JSON.parse(msg.slice("azur-radio:".length));
    } catch (e) {
      return;
    }
    if (!data) return;
    const t = Number(data.t);
    const d = Number(data.d);
    if (isFinite(t)) state.position = t;
    if (isFinite(d) && d > 0) state.duration = d;
    if (data.e === "play") setPlaying(true);
    else if (data.e === "pause") setPlaying(false);
    else if (data.e === "ended") {
      setPlaying(false);
      onEnded();
    }
    renderProgress();
  }

  function finishLogin() {
    state.login = false;
    applyViewMode();
    renderButtons();
  }

  function onDomReady() {
    state.ready = true;
    const view = state.view;
    if (!view) return;
    let url = "";
    try {
      url = String(view.getURL());
    } catch (e) {
      url = "";
    }
    const isEmbed = url.indexOf("https://open.spotify.com/embed/") === 0;
    if (state.login) {
      // While the login page is shown: no injection, no auto advance.
      if (isEmbed) {
        finishLogin();
        state.autoplay = true;
      } else if (url.indexOf("https://open.spotify.com/") === 0) {
        finishLogin();
        if (state.current) {
          state.autoplay = true;
          navigate(radioEmbedUrl(state.current));
        }
        return;
      } else {
        return;
      }
    } else if (!isEmbed) {
      return;
    }
    const code = radioInjectCode(state.autoplay);
    try {
      Promise.resolve(view.executeJavaScript(code)).catch(() => {});
    } catch (e) {
      fail("inject failed", e);
    }
  }

  async function togglePlay() {
    if (!state.open) {
      await setOpen(true, false, true);
      return;
    }
    if (!state.current) {
      await startStation(true);
      return;
    }
    if (!state.webview || state.login) return;
    const ok = await execView("!!(window.__azurRadioToggle && window.__azurRadioToggle())");
    if (ok !== true) {
      new obsidian.Notice("Radio: could not find the play button yet. Try Show player and press play there.");
    }
  }

  // Spotify login: the same view goes to Spotify's own login page and, once the
  // user is signed in, on to the player. The login lives in the view's own cookie
  // jar. Full tracks also need Widevine support in the Obsidian build.
  async function radioLogin() {
    if (!state.open) await setOpen(true, false, false);
    if (!state.view) return;
    if (!state.webview) {
      new obsidian.Notice("Spotify login needs the desktop app.");
      return;
    }
    if (state.login) {
      // Second press cancels the login and returns to the player.
      finishLogin();
      if (state.current) loadCurrent(false);
      return;
    }
    state.login = true;
    state.playing = false;
    if (state.mini) setMini(false);
    const target = state.current ? radioEmbedUrl(state.current) : "https://open.spotify.com/";
    applyViewMode();
    renderAll();
    navigate("https://accounts.spotify.com/en/login?continue=" + encodeURIComponent(target));
    new obsidian.Notice("Sign in to Spotify in the radio panel. It hides again once the player loads.");
  }
  plugin.radioLogin = radioLogin;

  // ---------- DOM helpers ----------

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function setIconOnce(el, name) {
    if (!el || el.dataset.icon === name) return;
    el.dataset.icon = name;
    obsidian.setIcon(el, name);
  }

  function makeBtn(icon, label, onClick, cls) {
    const b = h("button", "azur-radio-btn" + (cls ? " " + cls : ""));
    b.type = "button";
    b.setAttribute("aria-label", label);
    setIconOnce(b, icon);
    b.addEventListener("click", safe(onClick, label + " failed"));
    return b;
  }

  function setLabel(btn, label) {
    if (btn && btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
  }

  function setCover(box, url) {
    if (!box) return;
    const img = box.querySelector("img");
    if (box.dataset.url === url) return;
    box.dataset.url = url;
    box.classList.toggle("has-img", !!url);
    if (img) {
      if (url) img.setAttribute("src", url);
      else img.removeAttribute("src");
    }
  }

  function makeCover(cls) {
    const box = h("div", "azur-radio-cover " + cls);
    const ph = h("span", "azur-radio-cover-ph");
    setIconOnce(ph, "music");
    const img = h("img", "azur-radio-img");
    img.alt = "";
    box.append(ph, img);
    return box;
  }

  // ---------- dock ----------

  function buildDock() {
    if (state.dock) return;
    const els = {};
    state.els = els;

    const dock = h("div", "azur-radio");
    dock.setAttribute("role", "region");
    dock.setAttribute("aria-label", "Radio");
    dock.dataset.state = state.mini ? "mini" : "full";

    // The player view. Created first so we know whether we are on desktop.
    const view = azurSpotifyView("about:blank", 1);
    view.classList.add("azur-radio-view");
    view.setAttribute("title", "Spotify player");
    state.view = view;
    state.webview = !!view.dataset.azurWebview;
    state.ready = false;
    if (!state.webview) dock.classList.add("is-embed");

    // Mini strip.
    const mini = h("div", "azur-radio-mini");
    els.miniCover = makeCover("azur-radio-cover-mini");
    els.miniTitle = h("span", "azur-radio-mini-title", "Radio");
    els.miniPlay = makeBtn("play", "Play", togglePlay, "azur-radio-engine");
    els.miniNext = makeBtn("skip-forward", "Next song", () => goNext(true), "azur-radio-engine");
    els.miniExpand = makeBtn("chevron-up", "Expand radio", () => setMini(false), "azur-radio-collapse");
    mini.append(els.miniCover, els.miniTitle, els.miniPlay, els.miniNext, els.miniExpand);

    // Expanded layout.
    const full = h("div", "azur-radio-full");

    const head = h("div", "azur-radio-head");
    head.append(h("span", "azur-radio-label", "Radio"));
    const select = h("select", "azur-radio-select");
    select.setAttribute("aria-label", "Station");
    select.addEventListener("change", safe(() => setStation(select.value, true), "station change failed"));
    els.select = select;
    els.collapse = makeBtn("chevron-down", "Minimise radio", () => setMini(true), "azur-radio-collapse");
    head.append(select, els.collapse);

    const now = h("div", "azur-radio-now");
    els.cover = makeCover("azur-radio-cover-main");
    const info = h("div", "azur-radio-info");
    els.title = h("div", "azur-radio-title", "No song yet");
    els.from = h("div", "azur-radio-from");
    els.fromWord = h("span", "azur-radio-from-word", "from ");
    els.fromLink = h("a", "azur-radio-link");
    els.fromLink.setAttribute("href", "#");
    els.fromLink.addEventListener("click", safe((ev) => {
      ev.preventDefault();
      if (state.current) return openNote(state.current);
    }, "open note failed"));
    els.from.append(els.fromWord, els.fromLink);
    els.cat = h("div", "azur-radio-cat");
    info.append(els.title, els.from, els.cat);
    now.append(els.cover, info);

    const progress = h("div", "azur-radio-progress azur-radio-engine");
    els.elapsed = h("span", "azur-radio-time", "0:00");
    els.bar = h("div", "azur-radio-bar");
    els.bar.setAttribute("role", "progressbar");
    els.bar.setAttribute("aria-label", "Playback position");
    els.bar.setAttribute("aria-valuemin", "0");
    els.bar.setAttribute("aria-valuemax", "100");
    els.bar.setAttribute("aria-valuenow", "0");
    els.fill = h("div", "azur-radio-fill");
    els.bar.appendChild(els.fill);
    els.total = h("span", "azur-radio-time azur-radio-time-total", "0:00");
    progress.append(els.elapsed, els.bar, els.total);

    const transport = h("div", "azur-radio-transport");
    const left = h("div", "azur-radio-tgroup azur-radio-engine");
    els.prev = makeBtn("skip-back", "Previous song", goPrevious);
    els.play = makeBtn("play", "Play", togglePlay, "azur-radio-btn-play");
    els.next = makeBtn("skip-forward", "Next song", () => goNext(true));
    left.append(els.prev, els.play, els.next);
    const right = h("div", "azur-radio-tgroup azur-radio-tright");
    els.shuffle = makeBtn("shuffle", "Shuffle", () => setShuffle(!state.shuffle));
    els.eye = makeBtn("eye", "Show player", () => {
      state.showPlayer = !state.showPlayer;
      applyViewMode();
      renderButtons();
    }, "azur-radio-engine");
    els.login = makeBtn("log-in", "Log in to Spotify", radioLogin, "azur-radio-engine");
    els.close = makeBtn("x", "Close radio", () => setOpen(false, true, false));
    right.append(els.shuffle, els.eye, els.login, els.close);
    transport.append(left, right);

    const up = h("div", "azur-radio-upnext");
    els.disclose = h("button", "azur-radio-disclose");
    els.disclose.type = "button";
    els.discloseIcon = h("span", "azur-radio-disclose-icon");
    setIconOnce(els.discloseIcon, "list-music");
    els.discloseText = h("span", "azur-radio-disclose-text", "Up next");
    els.discloseChevron = h("span", "azur-radio-disclose-chevron");
    setIconOnce(els.discloseChevron, "chevron-down");
    els.disclose.append(els.discloseIcon, els.discloseText, els.discloseChevron);
    els.disclose.addEventListener("click", safe(() => {
      state.upOpen = !state.upOpen;
      renderUpNext();
    }));
    els.list = h("ol", "azur-radio-list");
    els.list.hidden = true;
    up.append(els.disclose, els.list);

    full.append(head, now, progress, transport, up);
    dock.append(mini, full, view);

    if (state.webview) {
      view.addEventListener("dom-ready", safe(onDomReady, "dom-ready failed"));
      view.addEventListener("console-message", safe(onConsole, "console message failed"));
    } else {
      // Mobile fallback: iframe only, shown visibly, no remote control.
      state.mini = false;
      dock.dataset.state = "full";
    }

    document.body.appendChild(dock);
    state.dock = dock;
    applyViewMode();
  }

  function destroyDock() {
    if (state.dock) state.dock.remove();
    state.dock = null;
    state.view = null;
    state.els = {};
    state.ready = false;
    state.playing = false;
    state.login = false;
    state.showPlayer = false;
  }

  function setMini(mini) {
    if (!state.dock || !state.webview) return;
    state.mini = !!mini;
    state.dock.dataset.state = state.mini ? "mini" : "full";
    plugin.settings.radioMini = state.mini;
    saveSoon();
    applyViewMode();
  }

  // The engine view is hidden unless logging in or "Show player" is on.
  function applyViewMode() {
    const v = state.view;
    if (!v || !state.dock) return;
    const full = state.dock.dataset.state !== "mini";
    const visible = !state.webview || ((state.login || state.showPlayer) && full);
    v.classList.toggle("is-hidden", !visible);
    v.classList.toggle("is-peek", visible && !state.login);
    const kind = state.current ? state.current.kind : "track";
    azurSetSpotifyViewHeight(v, visible ? (state.login ? 520 : radioHeight(kind)) : 1);
  }

  async function openNote(song) {
    const path = song.sourcePath || song.source;
    let file = path ? app.vault.getAbstractFileByPath(path) : null;
    if (!file || file.extension !== "md") file = app.metadataCache.getFirstLinkpathDest(radioNoteName(path), "");
    if (file) await app.workspace.getLeaf(false).openFile(file);
  }

  // ---------- rendering ----------

  function scheduleRender() {
    if (state.disposed || state.timers.render) return;
    state.timers.render = setTimeout(() => {
      state.timers.render = null;
      try {
        renderAll();
      } catch (e) {
        fail("render failed", e);
      }
    }, 60);
  }

  function renderAll() {
    if (state.disposed) return;
    renderNow();
    renderPlayState();
    renderProgress();
    renderStations();
    renderButtons();
    renderUpNext();
    renderStatus();
  }

  function renderNow() {
    const els = state.els;
    if (!state.dock) return;
    const cur = state.current;
    let title;
    if (cur) title = titleOf(cur);
    else if (state.indexing) title = "Gathering songs...";
    else title = "No song yet";
    setText(els.title, title);
    els.title.setAttribute("title", title);
    setText(els.miniTitle, title);
    if (cur) {
      setText(els.fromLink, radioNoteName(cur.sourcePath || cur.source));
      els.from.hidden = false;
      setText(els.cat, categoryOfPath(cur.sourcePath || cur.source));
      wantMeta(cur, true);
    } else {
      els.from.hidden = true;
      setText(els.cat, "");
    }
    const thumb = thumbOf(cur);
    setCover(els.cover, thumb);
    setCover(els.miniCover, thumb);
  }

  function renderPlayState() {
    const els = state.els;
    if (!state.dock) return;
    const icon = state.playing ? "pause" : "play";
    const label = state.playing ? "Pause" : "Play";
    setIconOnce(els.play, icon);
    setLabel(els.play, label);
    setIconOnce(els.miniPlay, icon);
    setLabel(els.miniPlay, label);
    state.dock.classList.toggle("is-playing", state.playing);
  }

  function renderProgress() {
    const els = state.els;
    if (!state.dock) return;
    const d = state.duration;
    const pct = d > 0 ? Math.max(0, Math.min(100, (state.position / d) * 100)) : 0;
    els.fill.style.width = pct.toFixed(1) + "%";
    els.bar.setAttribute("aria-valuenow", String(Math.round(pct)));
    setText(els.elapsed, radioFormatTime(state.position));
    setText(els.total, radioFormatTime(d));
  }

  function renderStations() {
    const els = state.els;
    if (!state.dock || !els.select) return;
    const list = stationList();
    const want = state.station || "note";
    if (!list.some((s) => s.value === want)) list.push({ value: want, label: want.startsWith("cat:") ? "Category: " + want.slice(4) : want });
    const sig = list.map((s) => s.value + "|" + s.label).join("\n");
    if (els.select.dataset.sig !== sig) {
      els.select.dataset.sig = sig;
      els.select.textContent = "";
      for (const s of list) {
        const opt = document.createElement("option");
        opt.value = s.value;
        opt.textContent = s.label;
        els.select.appendChild(opt);
      }
    }
    if (els.select.value !== want) els.select.value = want;
  }

  function renderButtons() {
    const els = state.els;
    if (!state.dock) return;
    els.shuffle.setAttribute("aria-pressed", String(state.shuffle));
    els.eye.setAttribute("aria-pressed", String(state.showPlayer));
    els.login.setAttribute("aria-pressed", String(state.login));
    setLabel(els.login, state.login ? "Cancel Spotify login" : "Log in to Spotify");
    state.dock.classList.toggle("is-login", state.login);
  }

  function renderUpNext() {
    const els = state.els;
    if (!state.dock || !els.list) return;
    els.disclose.setAttribute("aria-expanded", String(state.upOpen));
    els.disclose.classList.toggle("is-open", state.upOpen);
    els.list.hidden = !state.upOpen;
    if (!state.upOpen) return;
    const items = state.pos >= 0 ? state.queue.slice(state.pos + 1, state.pos + 1 + RADIO_UPNEXT_COUNT) : [];
    els.list.textContent = "";
    if (!items.length) {
      const empty = h("li", "azur-radio-empty", state.queue.length ? "The round ends here and restarts in a new order." : "No songs queued yet.");
      els.list.appendChild(empty);
      return;
    }
    items.forEach((song, i) => {
      wantMeta(song, false);
      const li = h("li", "azur-radio-li");
      const b = h("button", "azur-radio-item");
      b.type = "button";
      const num = h("span", "azur-radio-num", String(i + 1));
      const text = h("span", "azur-radio-item-text");
      text.append(
        h("span", "azur-radio-item-title", titleOf(song)),
        h("span", "azur-radio-item-note", radioNoteName(song.sourcePath || song.source))
      );
      b.append(num, text);
      const target = state.pos + 1 + i;
      b.addEventListener("click", safe(() => jumpTo(target), "jump failed"));
      li.appendChild(b);
      els.list.appendChild(li);
    });
  }

  function renderStatus() {
    const st = state.statusEl;
    if (!st) return;
    const text = state.statusText;
    let label = "Radio";
    if (state.playing && state.current) label = radioTruncate(titleOf(state.current), 24);
    setText(text, label);
    st.classList.toggle("is-playing", state.playing);
    st.classList.toggle("has-songs", !state.open && state.noteHasSongs);
  }

  // ---------- following the active note ----------

  function refreshNoteDot() {
    songsOf(activeFile())
      .then((songs) => {
        state.noteHasSongs = songs.length > 0;
        renderStatus();
      })
      .catch((e) => fail("dot refresh failed", e));
  }

  async function syncNote() {
    const file = activeFile();
    const songs = await songsOf(file);
    if (state.disposed) return;
    state.noteHasSongs = songs.length > 0;
    renderStatus();
    if (!state.open || state.station !== "note" || !songs.length) return;
    if (state.current && songs.some((s) => radioSameSong(s, state.current))) return;
    // The "This note" station follows the note being read. Keep playing if music
    // was already on; otherwise just line the first song up.
    await startStation(state.playing);
  }

  function scheduleNoteSync() {
    if (state.disposed) return;
    if (state.timers.note) clearTimeout(state.timers.note);
    state.timers.note = setTimeout(() => {
      state.timers.note = null;
      syncNote().catch((e) => fail("sync failed", e));
    }, 400);
  }

  // ---------- open and close ----------

  async function begin(autoplay) {
    const token = ++state.bseq;
    if (state.current) {
      loadCurrent(autoplay);
      ensureIndexed();
      return;
    }
    if (plugin.settings.radioStation === "note") {
      state.station = "note";
      ensureIndexed(); // in the background, for the station list
    } else {
      renderAll();
      await ensureIndexed();
      if (token !== state.bseq || !state.open) return;
      state.station = resolveStation();
    }
    if (token !== state.bseq || !state.open) return;
    renderStations();
    await startStation(autoplay);
  }

  async function setOpen(open, persist, autoplay) {
    const was = state.open;
    state.open = !!open;
    if (state.open && !was) {
      buildDock();
      renderAll();
      if (persist) persistOpen(true);
      await begin(!!autoplay);
    } else if (!state.open && was) {
      state.bseq++;
      state.qseq++;
      destroyDock();
      if (persist) persistOpen(false);
    }
    renderStatus();
  }

  // ---------- status bar item ----------

  const statusEl = plugin.addStatusBarItem();
  statusEl.classList.add("azur-radio-status");
  statusEl.setAttribute("aria-label", "Toggle radio");
  const statusIcon = document.createElement("span");
  statusIcon.className = "azur-radio-status-icon";
  obsidian.setIcon(statusIcon, "music");
  const statusText = document.createElement("span");
  statusText.className = "azur-radio-status-text";
  statusText.textContent = "Radio";
  statusEl.append(statusIcon, statusText);
  statusEl.addEventListener("click", safe(() => setOpen(!state.open, true, true), "status click failed"));
  state.statusEl = statusEl;
  state.statusText = statusText;

  // ---------- events and commands ----------

  plugin.registerEvent(app.workspace.on("file-open", scheduleNoteSync));
  plugin.registerEvent(app.workspace.on("active-leaf-change", scheduleNoteSync));
  plugin.registerEvent(app.vault.on("modify", safe((f) => onVaultChange(f), "modify handler failed")));
  plugin.registerEvent(app.vault.on("delete", safe((f) => onVaultChange(f), "delete handler failed")));
  plugin.registerEvent(app.vault.on("rename", safe((f, oldPath) => onVaultChange(f, oldPath), "rename handler failed")));

  async function ensureOpen() {
    if (!state.open) await setOpen(true, false, true);
  }

  // Always available, regardless of plugin.settings.radio.
  plugin.addCommand({
    id: "toggle-radio",
    name: "Toggle radio",
    callback: safe(() => setOpen(!state.open, false, true)),
  });
  plugin.addCommand({
    id: "radio-play-pause",
    name: "Radio: play or pause",
    callback: safe(() => togglePlay()),
  });
  plugin.addCommand({
    id: "radio-next",
    name: "Radio: next song",
    callback: safe(async () => {
      const wasOpen = state.open;
      await ensureOpen();
      if (wasOpen) await goNext(true);
    }),
  });
  plugin.addCommand({
    id: "radio-previous",
    name: "Radio: previous song",
    callback: safe(async () => {
      const wasOpen = state.open;
      await ensureOpen();
      if (wasOpen) goPrevious();
    }),
  });
  plugin.addCommand({
    id: "radio-shuffle-all",
    name: "Radio: shuffle all songs",
    callback: safe(async () => {
      await ensureOpen();
      state.shuffle = true;
      plugin.settings.radioShuffle = true;
      state.station = "all";
      plugin.settings.radioStation = "all";
      saveSoon();
      await ensureIndexed();
      await startStation(true);
      renderAll();
    }),
  });
  plugin.addCommand({
    id: "radio-login",
    name: "Log in to Spotify (radio)",
    callback: safe(() => radioLogin()),
  });

  // Reopen at startup only when the feature is enabled and the dock was left
  // open. A passive reopen lines up a song but does not start playing it.
  app.workspace.onLayoutReady(() => {
    if (state.disposed) return;
    if (plugin.settings.radio === true && plugin.settings.radioOpen === true) {
      setOpen(true, false, false).catch((e) => fail("startup open failed", e));
    }
    refreshNoteDot();
  });

  plugin.register(() => {
    state.disposed = true;
    const pendingSave = !!state.timers.save;
    for (const k of Object.keys(state.timers)) {
      if (state.timers[k]) clearTimeout(state.timers[k]);
      state.timers[k] = null;
    }
    if (pendingSave) flushSave();
    state.open = false;
    destroyDock();
    statusEl.remove();
    state.statusEl = null;
    state.index.clear();
    state.thumbs.clear();
    state.metaQueue.length = 0;
    state.pending.clear();
    state.queue = [];
    state.current = null;
    if (plugin.radioLogin === radioLogin) delete plugin.radioLogin;
  });
}

module.exports = class LorebookPlugin extends Plugin {
  async loadSettings() {
    const saved = (await this.loadData()) || {};
    const defaults = LOREBOOK_DEFAULT_SETTINGS;
    this.settings = Object.assign({}, defaults, saved);
    AZUR_COVER_SYNC = this.settings.coverSync !== false;
    this.settings.entryFolders = Object.assign({}, defaults.entryFolders, saved.entryFolders || {});
    if (!this.settings.songCache || typeof this.settings.songCache !== "object") this.settings.songCache = {};
    // Lists fall back to a fresh copy of the default when the saved value is missing or malformed.
    const list = (key, valid) => {
      const v = this.settings[key];
      this.settings[key] = Array.isArray(v) && valid(lbStrings(v)) ? lbStrings(v) : defaults[key].slice();
    };
    list("entryTypes", (l) => l.length > 0);
    list("excludedFolders", () => true);
    list("months", (l) => l.length === 12);
    list("dateKeys", () => true);
    this.settings.monthsEnabled = this.settings.monthsEnabled !== false;
    this.settings.extraRelations = lbCleanRelations(this.settings.extraRelations) || {};
    if (typeof this.settings.worldName !== "string") this.settings.worldName = "";
    lorebookApplyConfig(this.settings);
  }

  /** Rebuild the run-time configuration from the settings and redraw what depends on it. */
  applyConfig() {
    lorebookApplyConfig(this.settings);
    if (typeof this.refreshTies === "function") this.refreshTies();
    if (typeof this.refreshWorldDates === "function") this.refreshWorldDates();
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async onload() {
    this.timers = new Map();
    await this.loadSettings();
    this.addSettingTab(azurMakeSettingTab(this));

    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.schedule(file))
    );
    this.registerEvent(
      this.app.vault.on("rename", (file) => this.schedule(file))
    );

    // Visual tagging of open notes (no file writes).
    this.app.workspace.onLayoutReady(() => this.retagAll());
    this.registerEvent(this.app.workspace.on("file-open", () => this.retagAll()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.retagAll()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.retagAll()));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => this.retagFile(file))
    );

    // Round 3 features: display only, they never write to note files.
    if (this.settings.ties !== false) try { azurTies(this); } catch (e) { console.error("Lorebook: azurTies failed to start", e); }
    try { azurAudit(this); } catch (e) { console.error("Lorebook: azurAudit failed to start", e); }
    if (this.settings.coverShape !== false) try { azurCoverShape(this); } catch (e) { console.error("Lorebook: azurCoverShape failed to start", e); }
    if (this.settings.worldDates !== false) try { azurWorldDates(this); } catch (e) { console.error("Lorebook: azurWorldDates failed to start", e); }
    if (this.settings.explorerMarks !== false) try { azurExplorerMarks(this); } catch (e) { console.error("Lorebook: azurExplorerMarks failed to start", e); }
    if (this.settings.contents !== false) try { azurMarginContents(this); } catch (e) { console.error("Lorebook: azurMarginContents failed to start", e); }
    if (this.settings.foldProperties !== false) try { azurFoldProperties(this); } catch (e) { console.error("Lorebook: azurFoldProperties failed to start", e); }
    if (this.settings.coverShape !== false) try { azurRecordShelf(this); } catch (e) { console.error("Lorebook: azurRecordShelf failed to start", e); }
    try { azurColours(this); } catch (e) { console.error("Lorebook: azurColours failed to start", e); }
    try { azurSpotify(this); } catch (e) { console.error("Lorebook: azurSpotify failed to start", e); }
    try { azurRadio(this); } catch (e) { console.error("Lorebook: azurRadio failed to start", e); }
    try { azurSetupVaultCommand(this); } catch (e) { console.error("Lorebook: setup command failed to start", e); }
    try { azurNewEntry(this); } catch (e) { console.error("Lorebook: azurNewEntry failed to start", e); }

    this.addCommand({
      id: "refresh-record",
      name: "Refresh this note's record block",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) this.refresh(file, true);
        return true;
      },
    });
    this.addCommand({
      id: "refresh-all-records",
      name: "Refresh record blocks in all notes",
      callback: async () => {
        let changed = 0;
        for (const file of this.app.vault.getMarkdownFiles()) {
          if (await this.refresh(file, false)) changed++;
        }
        new Notice(`Lorebook: updated ${changed} note${changed === 1 ? "" : "s"}.`);
      },
    });
  }

  onunload() {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const el = leaf.view && leaf.view.containerEl;
      if (el && el.classList) clearTagClasses(el);
    }
  }

  /** Re-tag every open markdown leaf. */
  retagAll() {
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        applyTags(leaf, this.app);
      }
    } catch (e) {
      console.error("Lorebook tagging failed", e);
    }
  }

  /** Re-tag only the leaves that show this file. */
  retagFile(file) {
    if (!(file instanceof TFile)) return;
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        const view = leaf.view;
        if (view && view.file && view.file.path === file.path) applyTags(leaf, this.app);
      }
    } catch (e) {
      console.error("Lorebook tagging failed for", file.path, e);
    }
  }

  schedule(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    const pending = this.timers.get(file.path);
    if (pending) clearTimeout(pending);
    this.timers.set(
      file.path,
      setTimeout(() => {
        this.timers.delete(file.path);
        this.refresh(file, false);
      }, DEBOUNCE_MS)
    );
  }

  /** Rewrites the file only if the block would actually change. Returns true if it did. */
  async refresh(file, announce) {
    try {
      const current = await this.app.vault.read(file);
      const next = rebuild(current, file.basename);
      if (next === current) {
        if (announce) new Notice("Lorebook: already up to date.");
        return false;
      }
      // Safety stop: if rebuilding the result would change it again, the block is
      // not stable and writing it would loop forever.
      if (rebuild(next, file.basename) !== next) {
        console.warn("Lorebook: block is not stable for", file.path, "- skipped");
        return false;
      }
      await this.app.vault.process(file, (text) => rebuild(text, file.basename));
      if (announce) new Notice("Lorebook: block updated.");
      return true;
    } catch (e) {
      console.error("Lorebook record failed for", file.path, e);
      return false;
    }
  }
};

// Pure text helpers, exposed for test/smoke.js.
module.exports.editorHelpers = { applySongs, applySummary, readSongs, readSummary };

// Pure radio helpers, exposed for test/smoke.js.
module.exports.radioHelpers = {
  radioParseSongs, radioShuffle, radioBuildQueue, radioMakeRng, radioFormatTime,
  radioTruncate, radioExcluded, radioCategory, radioHeight, radioEmbedUrl, radioPublicUrl,
};

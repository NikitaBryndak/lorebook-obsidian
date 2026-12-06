"use strict";

const { characterCategory, entryRelationshipPeriods, factionRoles, periodLinkTarget } = require("./relationship-history");
const { loreDateValueText } = require("./calendar");
const { azurFmVisible } = require("./privacy-model");
const { azurIsEntryFm } = require("./world-scope");

// ===== module: codex =====
/*
 * The codex page (Lorebook v2).
 *
 * In Reading view an entry gets four things around its own text, all of them read from its properties and never
 * written back to the note:
 *   a kicker above the title            "Character · Changelling · NIS"
 *   an epithet and seals under it       "Ghost of the Chancellery · Root of the Blue Blossom", one seal per faction
 *   a life line                         one lane per faction and per tie that has dates, on a shared axis
 *   a "Bound to" margin                 the entry's ties, each with a portrait and the word for the tie
 *
 * It only draws while Lorebook v2 is on (the class lorebook-v2 on <html>), and removes itself otherwise.
 */
function azurCodex(plugin) {
  const obsidian = require("obsidian");
  const { MarkdownView, TFile } = obsidian;
  const app = plugin.app;

  const ROOT = "lb2-codex";
  const DEBOUNCE_MS = 250;
  const MAX_SEALS = 5, MAX_LANES = 7, MAX_MARGIN = 14;
  let timer = null;
  const observers = new WeakMap();

  const isOn = () => document.documentElement.classList.contains("lorebook-v2");
  const yearOf = (value) => {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") return value;
    const match = /^(\d{1,4})/.exec(String(loreDateValueText(value) || ""));
    return match ? Number(match[1]) : null;
  };
  const plainName = (value) => String(Array.isArray(value) ? value[0] ?? "" : value ?? "").replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("/").pop().trim();
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function picture(target) {
    const fm = target && app.metadataCache.getFileCache(target)?.frontmatter;
    const raw = fm && (Array.isArray(fm.cover_image) ? fm.cover_image[0] : fm.cover_image);
    const name = String(raw ?? "").replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
    if (!name) return "";
    const dest = app.metadataCache.getFirstLinkpathDest(name, target.path);
    return dest ? app.vault.getResourcePath(dest) : "";
  }

  // A portrait, or the first letter of the name when the entry has none (or has no note at all).
  function face(name, target, size) {
    const src = picture(target);
    if (src) {
      const img = el("img", "lb2-face");
      img.src = src;
      img.alt = "";
      img.style.setProperty("--lb2-face", size + "px");
      return img;
    }
    const tile = el("span", "lb2-face lb2-face-tile", (name.trim()[0] || "?").toUpperCase());
    tile.style.setProperty("--lb2-face", size + "px");
    return tile;
  }

  function build(file, fm) {
    const year = yearOf(plugin.worldYear);
    const resolve = (linkpath) => app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
    const isCharacter = characterCategory(fm.category);

    // ---- roles in factions: one group per faction
    const groups = new Map();
    for (const role of isCharacter ? factionRoles(fm) : []) {
      const path = periodLinkTarget(role.link);
      if (!path) continue;
      const target = resolve(path);
      const key = target ? target.path : "?" + path;
      if (!groups.has(key)) groups.set(key, { name: target ? target.basename : path.split("/").pop(), target, roles: [] });
      groups.get(key).roles.push({ title: String(role.title || "").trim() || "Member", from: yearOf(role.from), to: yearOf(role.to) });
    }
    const active = (r) => year === null ? r.to === null : (r.from === null || r.from <= year) && (r.to === null || r.to >= year);
    for (const g of groups.values()) g.roles.sort((a, b) => (a.from ?? -Infinity) - (b.from ?? -Infinity));
    const factionList = [...groups.values()];

    // ---- epithet: what the entry is now, leaving out the plain "Member"
    const current = [];
    for (const g of factionList) for (const r of g.roles) if (active(r) && r.title !== "Member") current.push({ r, g });
    current.sort((a, b) => (a.r.from ?? -Infinity) - (b.r.from ?? -Infinity));
    const epithet = current.slice(-2).map(({ r, g }) => r.title + " of the " + g.name).join(" · ");

    // ---- seals
    const seals = factionList.map((g) => {
      const last = g.roles[g.roles.length - 1];
      const open = last.to === null || active(last);
      const word = last.from === null ? last.title : open ? last.title + " since " + last.from : last.title + " " + last.from + "–" + last.to;
      return { name: g.name, target: g.target, word, at: last.from ?? -Infinity };
    }).sort((a, b) => b.at - a.at).slice(0, MAX_SEALS);

    // ---- kicker
    const species = plainName(fm.species);
    const place = plainName([].concat(fm.associated_locations ?? [])[0]);
    const kicker = [fm.category, species, place].filter(Boolean).join(" · ");

    // ---- life line: factions first, then every dated tie, grouped by who it is with
    const lanes = [];
    for (const g of factionList) lanes.push({ name: g.name, segs: g.roles.map((r) => ({ kind: /^(root|leader|head|chief|founder)$/i.test(r.title) ? "lead" : "role", word: r.title, from: r.from, to: r.to })) });
    const byWho = new Map();
    for (const p of isCharacter ? entryRelationshipPeriods(fm) : []) {
      const path = periodLinkTarget(p.link);
      if (!path || /^members$/.test(p.key)) continue;
      const name = (resolve(path)?.basename) || path.split("/").pop();
      if (!byWho.has(name)) byWho.set(name, []);
      byWho.get(name).push({ kind: p.key, word: p.key.replace(/_/g, " "), from: yearOf(p.from), to: yearOf(p.to) });
    }
    for (const [name, segs] of byWho) lanes.push({ name, segs });
    const shown = lanes.slice(0, MAX_LANES);
    const years = shown.flatMap((l) => l.segs.flatMap((s) => [s.from, s.to])).filter((y) => y !== null);
    if (year !== null) years.push(year);
    // the axis shows the last stretch of the story: at most WINDOW years, ending a little after the latest date
    const WINDOW = 120;
    let span = null;
    if (years.length) {
      const hi = Math.floor(Math.max(...years) / 10) * 10 + 10;
      span = { lo: Math.max(Math.floor(Math.min(...years) / 10) * 10, hi - WINDOW), hi };
    }

    // ---- margin: the Ties panel's own list, so both always agree
    const tieGroups = plugin.azurTiesApi ? plugin.azurTiesApi.groups(file, fm) : new Map();
    const margin = [];
    for (const [label, group] of tieGroups) {
      for (const item of group.items) {
        if (margin.length >= MAX_MARGIN) break;
        const m = /^(.*?)\s*\(([^)]*)\)$/.exec(label);
        margin.push({ item, word: m ? m[1] : label, span: m ? m[2] : "" });
      }
    }
    return { year, kicker, epithet, seals, lanes: shown, span, margin };
  }

  // The epithet and the seals under the title can be turned off for every note (Settings, Look) or for one note with the
  // property `show_affiliations: false`; `show_affiliations: true` shows them on one note while they are off everywhere.
  const flag = (v) => v === true || v === false ? v : /^(true|yes|on)$/i.test(String(v ?? "")) ? true : /^(false|no|off)$/i.test(String(v ?? "")) ? false : null;
  const affiliationsOn = (fm) => {
    const own = flag(fm && fm.show_affiliations);
    return own === null ? plugin.settings?.codexAffiliations !== false : own;
  };

  function drawHead(model, sourcePath, affiliations) {
    const head = el("div", ROOT + " lb2-codex-head");
    if (!affiliations) return head;
    if (model.epithet) head.appendChild(el("div", "lb2-epithet", model.epithet));
    if (model.seals.length) {
      const row = el("div", "lb2-seals");
      for (const s of model.seals) {
        const seal = el("div", "lb2-seal");
        seal.appendChild(face(s.name, s.target, 42));
        const text = el("div", "lb2-seal-text");
        text.append(el("div", "lb2-seal-name", s.name), el("div", "lb2-label", s.word));
        seal.appendChild(text);
        row.appendChild(seal);
      }
      head.appendChild(row);
    }
    return head;
  }

  function drawYears(model) {
    if (!model.span || model.lanes.length < 1) return null;
    const { lo, hi } = model.span, range = hi - lo || 1;
    const pct = (y) => Math.max(0, Math.min(100, ((y - lo) / range) * 100));
    const box = el("section", ROOT + " lb2-years");
    box.setAttribute("aria-label", "Years");
    box.appendChild(el("div", "lb2-section-label", "Years"));
    const grid = el("div", "lb2-years-grid");
    for (const lane of model.lanes) {
      const row = el("div", "lb2-lane");
      row.appendChild(el("span", "lb2-lane-name", lane.name));
      const track = el("div", "lb2-lane-track");
      for (const seg of lane.segs) {
        const from = Math.max(lo, seg.from === null ? lo : seg.from), to = Math.min(hi, seg.to === null ? hi : seg.to);
        if (to < lo) continue;
        const bar = el("span", "lb2-seg is-" + seg.kind.replace(/[^a-z]/gi, ""), pct(to) - pct(from) >= 9 ? seg.word : "");
        bar.style.left = pct(from) + "%";
        bar.style.width = Math.max(1.2, pct(Math.max(to, from)) - pct(from)) + "%";
        bar.title = seg.word + " " + (seg.from ?? "") + "–" + (seg.to ?? "");
        track.appendChild(bar);
      }
      row.appendChild(track);
      grid.appendChild(row);
    }
    if (model.year !== null && model.year >= lo && model.year <= hi) {
      const cursor = el("span", "lb2-cursor");
      cursor.style.left = "calc(var(--lb2-lane-label) + (100% - var(--lb2-lane-label)) * " + (pct(model.year) / 100) + ")";
      grid.appendChild(cursor);
    }
    box.appendChild(grid);
    const axis = el("div", "lb2-axis");
    for (let i = 0; i <= 5; i++) axis.appendChild(el("span", "", String(Math.round(lo + (range * i) / 5))));
    box.appendChild(axis);
    return box;
  }

  function drawMargin(model, sourcePath) {
    if (!model.margin.length) return null;
    const aside = el("aside", ROOT + " lb2-margin");
    aside.setAttribute("aria-label", "Bound to");
    aside.appendChild(el("div", "lb2-section-label", "Bound to"));
    const make = plugin.azurTiesApi && plugin.azurTiesApi.makeLink;
    for (const { item, word, span } of model.margin) {
      const row = el("div", "lb2-bound");
      const name = item.target ? item.target.basename : String(item.linkpath).split("/").pop();
      row.appendChild(face(name, item.target, 42));
      const text = el("div", "lb2-bound-text");
      const link = make ? make(item, sourcePath) : el("span", "", name);
      link.classList.add("lb2-bound-name");
      text.appendChild(link);
      const note = el("div", "lb2-label", (word + (span ? " · " + span : "") + (item.target || item.plain ? "" : " · no note yet")));
      text.appendChild(note);
      row.appendChild(text);
      aside.appendChild(row);
    }
    return aside;
  }

  const clear = (container) => {
    container.querySelectorAll("." + ROOT).forEach((n) => n.remove());
    container.querySelectorAll(".lb2-has-title").forEach((n) => n.classList.remove("lb2-has-title"));
  };

  function renderView(view) {
    const container = view.containerEl;
    if (!container) return;
    const file = view.file;
    const reading = view.getMode() === "preview";
    const preview = container.querySelector(".markdown-preview-view");
    // Live Preview: the head goes above the editor's own content, next to the properties Obsidian keeps there.
    const sizer = reading ? preview && preview.querySelector(".markdown-preview-sizer") : container.querySelector(".markdown-source-view.mod-cm6 .cm-sizer");
    if (!isOn() || !sizer || !(file instanceof TFile) || file.extension !== "md") { clear(container); return; }
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) { clear(container); return; }

    const cache = app.metadataCache.getFileCache(file);
    const h = (cache?.headings || [])[0];
    const bodyStart = cache?.frontmatterPosition ? cache.frontmatterPosition.end.line + 1 : 0;
    const own = !reading && h && h.level === 1 && h.position.start.line <= bodyStart + 2 ? h.heading : "";
    const model = build(file, fm);
    const affiliations = affiliationsOn(fm);
    const sig = [reading ? "r" : "e", file.path, file.stat && file.stat.mtime, model.year, model.margin.length, model.lanes.length, own, affiliations,
      document.body.className.match(/lb2-(chronicle|atlas|museum)/)?.[0]].join("|");
    const mounted = sizer.querySelectorAll("." + ROOT);
    if (mounted.length && sizer.dataset.lb2Sig === sig) return;
    clear(container);
    sizer.dataset.lb2Sig = sig;

    // the kicker sits above the title, everything else follows it
    if (!reading) {
      clear(container);
      sizer.dataset.lb2Sig = sig;
      const before = sizer.querySelector(".cm-contentContainer");
      const kick = model.kicker ? el("div", ROOT + " lb2-kicker", model.kicker) : null;
      const top = drawHead(model, file.path, affiliations);
      // A note that opens with its own "# Title" line: draw that title here, between the kicker and the epithet,
      // and hide the editor's copy (it would otherwise land below the head).
      sizer.classList.toggle("lb2-has-title", !!own);
      sizer.dataset.lb2Own = own;
      const hideDup = () => {
        const want = (sizer.dataset.lb2Own || "").trim();
        if (!want) return;
        for (const line of sizer.querySelectorAll(".cm-content .cm-line.HyperMD-header-1")) {
          if (line.textContent.replace(/^#+\s*/, "").trim() === want) { line.classList.add("lb2-title-dup"); break; }
        }
      };
      hideDup();
      if (!observers.has(sizer)) {
        // the editor builds its lines lazily and again after edits
        const dup = new MutationObserver(hideDup);
        dup.observe(sizer, { childList: true, subtree: true });
        observers.set(sizer, dup);
      }
      if (own) top.insertBefore(el("h1", "lb2-title", own), top.firstChild);
      const hasTop = top.childNodes.length > 0;
      if (before) { if (kick) sizer.insertBefore(kick, before); if (hasTop) sizer.insertBefore(top, before); }
      else { if (kick) sizer.appendChild(kick); if (hasTop) sizer.appendChild(top); }
      if (!observers.has(sizer.parentNode || sizer)) {
        const watcher = new MutationObserver(() => { if (!sizer.querySelector("." + ROOT)) schedule(); });
        watcher.observe(sizer, { childList: true });
        observers.set(sizer.parentNode || sizer, watcher);
      }
      return;
    }
    // The visible title is the note's own "# Title" line (the inline title is hidden when the note has one).
    const inline = preview.querySelector(".inline-title");
    const h1 = sizer.querySelector("h1");
    let title = inline && inline.offsetParent !== null ? inline : h1 || inline;
    if (title === h1 && h1) title = h1.closest(".markdown-preview-section > div") || h1;
    const kicker = model.kicker ? el("div", ROOT + " lb2-kicker", model.kicker) : null;
    const head = drawHead(model, file.path, affiliations);
    const years = drawYears(model);
    const margin = drawMargin(model, file.path);
    if (title && title.parentNode) {
      if (kicker) title.parentNode.insertBefore(kicker, title);
      if (head.childNodes.length) title.parentNode.insertBefore(head, title.nextSibling);
    } else {
      if (kicker) sizer.insertBefore(kicker, sizer.firstChild);
      if (head.childNodes.length) sizer.insertBefore(head, kicker ? kicker.nextSibling : sizer.firstChild);
    }
    if (years) {
      const callout = sizer.querySelector(".callout");
      const block = callout && callout.closest(".markdown-preview-section > div");
      const anchor = head.parentNode ? head : kicker && kicker.parentNode ? kicker : title;
      if (block) block.parentNode.insertBefore(years, block.nextSibling);
      else if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(years, anchor.nextSibling);
      else sizer.insertBefore(years, sizer.firstChild);
    }
    if (margin) sizer.appendChild(margin);

    // Obsidian draws the sections of a long note lazily and may drop the nodes: put them back
    if (!observers.has(sizer)) {
      const watcher = new MutationObserver(() => { if (!sizer.querySelector("." + ROOT)) schedule(); });
      watcher.observe(sizer, { childList: true });
      observers.set(sizer, watcher);
    }
  }

  function renderAll() {
    try {
      for (const leaf of app.workspace.getLeavesOfType("markdown")) if (leaf.view instanceof MarkdownView) renderView(leaf.view);
    } catch (e) {
      console.error("Lorebook codex: render failed", e);
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; renderAll(); }, DEBOUNCE_MS);
  }

  plugin.azurCodexRefresh = schedule;
  app.workspace.onLayoutReady(schedule);
  for (const name of ["lorebook:year-change", "file-open", "active-leaf-change", "layout-change"]) plugin.registerEvent(app.workspace.on(name, schedule));
  plugin.registerEvent(app.metadataCache.on("changed", schedule));
  plugin.registerEvent(app.metadataCache.on("resolved", schedule));
  plugin.register(() => {
    clearTimeout(timer);
    delete plugin.azurCodexRefresh;
    for (const leaf of app.workspace.getLeavesOfType("markdown")) if (leaf.view && leaf.view.containerEl) clear(leaf.view.containerEl);
  });
}

module.exports = { azurCodex };

"use strict";

const { splitFactionRole } = require("./note-text");
const { factionRosters, spanOverlaps } = require("./diplomacy-roster");
const { HOUSE_LEADERSHIP, houseLeadership, leadershipInRange } = require("./house-leadership");
const { openHouseLeadership } = require("./house-leadership-form");
const { azurHideSecretsFor, azurMayChange, azurPathVisible } = require("./privacy-model");
const { FACTION_ROLES, entryRelationshipPeriods, factionRoles, factionRoleTitle, membershipLinks, periodOverlaps } = require("./relationship-history");
const { azurEntryAsOf, azurFoldViewHeader, azurWatchV2 } = require("./view-controls");
const { azurIsFactionCategory, azurScope } = require("./world-scope");

const azurFactions = (function () {
"use strict";
// Lorebook Factions: chain-of-command chart for faction entries.
// Pure helpers are exported for tests; obsidian is required lazily inside functions.

const VIEW_TYPE = "azur-faction";

// ---------- pure helpers ----------

function flat(v) {
  if (v === null || v === undefined || v === "") return [];
  if (Array.isArray(v)) return v.reduce((a, x) => a.concat(flat(x)), []);
  return [String(v)];
}

// "[[Folder/Note#Head|Alias]]" -> "Folder/Note"
function linkTarget(raw) {
  let s = String(raw === null || raw === undefined ? "" : raw).trim();
  // words after the link ("[[Dov Fenn]] m. 0875") are notes about the tie, not part of the name
  const wiki = /^!?\[\[([^\]]*)\]\]/.exec(s);
  s = wiki ? wiki[1] : s.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  s = s.split("|")[0].split("#")[0];
  return s.trim();
}

// "[[Folder/Note#Head|Alias]]" -> "Note"
function linkName(raw) {
  const t = linkTarget(raw);
  const base = t.split("/").pop();
  return base.replace(/\.md$/i, "").trim();
}

function cleanCell(c) {
  return String(c || "")
    .replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .trim();
}

// "~2000", "2,000", "17.000", "1 200" -> number; anything else -> null
function parseCount(cell) {
  let t = cleanCell(cell).replace(/^[~≈><≥≤]+\s*/, "").trim();
  t = t.replace(/(\d)[\s ](?=\d{3}(\D|$))/g, "$1");
  if (!/^\d[\d.,]*$/.test(t)) return null;
  if (/^\d{1,3}([.,]\d{3})+$/.test(t)) return parseInt(t.replace(/[.,]/g, ""), 10);
  if (/^\d+([.,]\d+)?$/.test(t)) return parseFloat(t.replace(",", "."));
  return null;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isSepRow(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || "") && /-/.test(line);
}

function parseRankTable(markdownText) {
  let lines = String(markdownText || "").replace(/\r/g, "").split("\n");
  if (lines.length && lines[0].trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---") { lines = lines.slice(i + 1); break; }
    }
  }
  const isRow = (l) => /^\s*\|/.test(l || "");
  const headingRe = /^(#{1,6})\s+(.*)$/;
  const tableAt = (i) => {
    if (!isRow(lines[i]) || i + 1 >= lines.length || !isSepRow(lines[i + 1])) return null;
    const rows = [];
    let j = i + 2;
    while (j < lines.length && isRow(lines[j])) { rows.push(splitRow(lines[j])); j++; }
    return { header: splitRow(lines[i]), rows };
  };
  let table = null;
  for (let i = 0; i < lines.length && !table; i++) {
    const m = headingRe.exec(lines[i]);
    if (!m || !/rank/i.test(m[2])) continue;
    for (let k = i + 1; k < lines.length; k++) {
      const hm = headingRe.exec(lines[k]);
      if (hm && hm[1].length <= m[1].length) break;
      const t = tableAt(k);
      if (t) { table = t; break; }
    }
  }
  if (!table) {
    for (let k = 0; k < lines.length; k++) {
      const t = tableAt(k);
      if (t && /^ranks?$/i.test(cleanCell(t.header[0]))) { table = t; break; }
    }
  }
  if (!table) return [];
  const out = [];
  for (const cells of table.rows) {
    const rank = cleanCell(cells[0]);
    if (!rank) continue;
    const count = parseCount(cells[1]);
    const rest = cells.slice(count === null ? 1 : 2).map(cleanCell).filter(Boolean);
    out.push({ rank, count, extra: rest.join(", ") });
  }
  return out;
}

function assignMembers(ranks, members) {
  const byRank = new Map();
  for (const r of ranks || []) byRank.set(String(r.rank).toLowerCase(), []);
  const unranked = [];
  for (const m of members || []) {
    const roles = (m.roles || []).map((x) => linkName(x).toLowerCase());
    let hit = null;
    for (const r of ranks || []) {
      const k = String(r.rank).toLowerCase();
      if (roles.includes(k)) { hit = k; break; } // highest matching rank wins
    }
    if (hit) byRank.get(hit).push(m);
    else unranked.push(m);
  }
  return { byRank, unranked };
}

function chartRows(ranks, assigned, opts) {
  const maxNames = opts && opts.maxNames > 0 ? opts.maxNames : 8;
  const counts = (ranks || []).map((r) => r.count).filter((c) => typeof c === "number" && c > 0);
  const hi = counts.length ? Math.log10(Math.max.apply(null, counts)) : 0;
  return (ranks || []).map((r) => {
    const list = (assigned && assigned.byRank.get(String(r.rank).toLowerCase())) || [];
    let w;
    if (typeof r.count !== "number" || !(r.count > 0)) w = 40;
    else if (hi <= 0) w = 100;
    else w = 28 + 72 * (Math.log10(Math.max(r.count, 1)) / hi);
    w = Math.max(28, Math.min(100, w));
    return {
      rank: r.rank,
      count: r.count,
      extra: r.extra || "",
      shown: list.slice(0, maxNames),
      more: Math.max(0, list.length - maxNames),
      widthPct: Math.round(w * 10) / 10,
    };
  });
}

// entries: [{path, name, parents:[raw links]}] -> [{path,name}] nearest parent first
function parentChain(path, entries) {
  const byPath = new Map();
  const byName = new Map();
  for (const e of entries || []) {
    byPath.set(e.path, e);
    const k = String(e.name || "").toLowerCase();
    if (!byName.has(k)) byName.set(k, e);
  }
  const out = [];
  const seen = new Set([path]);
  let cur = byPath.get(path);
  while (cur && out.length < 4) {
    let next = null;
    for (const raw of cur.parents || []) {
      const n = linkName(raw).toLowerCase();
      const hit = n && byName.get(n);
      if (hit && !seen.has(hit.path)) { next = hit; break; }
    }
    if (!next) break;
    seen.add(next.path);
    out.push({ path: next.path, name: next.name });
    cur = next;
  }
  return out;
}

function makeDebounce(fn, ms) {
  let t = null;
  const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
  f.cancel = () => { clearTimeout(t); t = null; };
  return f;
}

// Lorebook v2 is checked every time the chart is drawn, so switching the styling on needs no reload.
const v2On = (root) => root?.ownerDocument?.documentElement.classList.contains("lorebook-v2") === true;

function fmtCount(n) {
  return typeof n === "number" ? n.toLocaleString("en-US") : "?";
}

// ---------- view ----------

function defineView(plugin, moveChart) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const excluded = () => {
    const ex = plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [];
    return (p) => ex.some((x) => x && p.startsWith(x)) || !azurPathVisible(p);
  };
  const fmOf = (f) => {
    const c = app.metadataCache.getFileCache(f);
    return (c && c.frontmatter) || null;
  };
  const isMarkdownFile = (f) => f instanceof obsidian.TFile && f.extension === "md";
  const isFactionFile = (f) => isMarkdownFile(f) && azurPathVisible(f.path) && azurIsFactionCategory(fmOf(f)?.category);
  const isHouse = (fm) => /^house$/i.test(flat(fm?.category)[0]?.trim() || "");

  function collectFactions(focusPath) {
    const inScope = azurScope(plugin.settings, focusPath);
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (!azurIsFactionCategory(fm?.category) || !azurEntryAsOf(fm, plugin.worldYear)) continue;
      out.push({ file: f, path: f.path, name: f.basename, parents: flat(fm.parent_factions), fm });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  function memberInfo(f, fm, matchesFaction) {
    const datedRoles = factionRoles(fm).filter(({ link }) => matchesFaction(link));
    const titles = new Set(datedRoles.map(({ title }) => factionRoleTitle(title).toLowerCase()));
    const legacyRoles = flat(fm.role).map(splitFactionRole)
      .filter(({ faction, title }) => !faction || (matchesFaction(faction) && !titles.has(title.toLowerCase())))
      .map(({ title }) => linkName(title)).filter(Boolean);
    const activeRoles = datedRoles.filter((role) => plugin.worldYear == null ? role.to === null : periodOverlaps(role, plugin.worldYear));
    return {
      path: f.path, name: f.basename, roles: [...new Set([...legacyRoles, ...activeRoles.map(({ title }) => factionRoleTitle(title))])],
      cover: flat(fm.cover_image)[0] || "",
    };
  }

  function scanMembers(faction) {
    const skip = excluded();
    const want = faction.basename.toLowerCase();
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (f.path === faction.path || skip(f.path)) continue;
      const fm = fmOf(f);
      if (!fm || !azurEntryAsOf(fm, plugin.worldYear)) continue;
      const matchesFaction = (link) => {
        const dest = app.metadataCache.getFirstLinkpathDest(linkTarget(link), f.path);
        return dest ? dest.path === faction.path : linkName(link).toLowerCase() === want;
      };
      if (!membershipLinks(fm).some(matchesFaction)) continue;
      const periods = entryRelationshipPeriods(fm).filter(({ key, link }) => key === "members" && matchesFaction(link));
      if (periods.length && !periods.some((period) => periodOverlaps(period, plugin.worldYear))) continue;
      out.push(memberInfo(f, fm, matchesFaction));
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  const resolve = (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path;

  function rosterContext(focusPath) {
    const { buildWorldGraph } = require("./world-graph-model");
    const inScope = azurScope(plugin.settings, focusPath);
    const entries = [];
    for (const file of app.vault.getMarkdownFiles()) {
      const fm = inScope(file.path) && fmOf(file);
      if (fm) entries.push({ path: file.path, name: file.basename, category: flat(fm.category)[0] || "", fm, file });
    }
    const graph = buildWorldGraph(entries, resolve);
    const rosters = factionRosters(graph);
    const houses = entries.filter(({ fm }) => isHouse(fm) && azurEntryAsOf(fm, plugin.worldYear))
      .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
    const members = (path) => (rosters.get(path)?.members || []).filter(({ node, spans }) =>
      azurEntryAsOf(node.fm, plugin.worldYear) && spans.some((span) => spanOverlaps(span, plugin.worldYear)))
      .map(({ node }) => memberInfo({ path: node.id, basename: node.name }, node.fm, (link) => resolve(linkTarget(link), node.id) === path));
    return { houses, graph, members };
  }

  class FactionView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = null;
      this.tok = 0;
      this.memberPaths = new Set();
      this.factionPaths = new Set();
      this.comparisonPath = "";
      this.housePath = "";
      this.expandedRank = null;
      this.followSoon = makeDebounce(() => this.follow(), 300);
      this.renderSoon = makeDebounce(() => this.render(), 600);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Faction chart"; }
    getIcon() { return "network"; }
    getState() { return { path: this.file ? this.file.path : null }; }

    async setState(state, result) {
      if (state?.path) {
        const file = app.vault.getAbstractFileByPath(state.path);
        this.file = isMarkdownFile(file) ? file : null;
      }
      await super.setState(state, result);
      await this.render();
    }

    async onOpen() {
      this.contentEl.addClass("azur-faction");
      const ws = app.workspace;
      this.registerEvent(ws.on("file-open", () => this.followSoon()));
      this.registerEvent(ws.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.followSoon(); }));
      this.registerEvent(app.metadataCache.on("changed", (file, data, cache) => {
        const fm = cache && cache.frontmatter;
        if (file.path === this.file?.path || this.factionPaths.has(file.path) || azurIsFactionCategory(fm?.category) ||
          (this.file && (this.memberPaths.has(file.path) || fm?.members || fm?.[FACTION_ROLES] || fm?.parent_factions ||
            (v2On(this.contentEl) && (isHouse(fm) || /^Faction Membership$/i.test(String(fm?.category || ""))))))) this.renderSoon();
      }));
      this.registerEvent(app.vault.on("delete", () => this.renderSoon()));
      this.registerEvent(app.vault.on("rename", () => this.renderSoon()));
      azurWatchV2(this, () => this.render());
      if (!this.file) this.follow(true);
      this.render();
    }

    async onClose() {
      this.followSoon.cancel();
      this.renderSoon.cancel();
      this.tok++;
    }

    follow(silent) {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        const f = mv && mv.file;
        if (!f || !isFactionFile(f)) return;
        if (this.file && this.file.path === f.path) return;
        this.file = f;
        if (!silent) this.render();
      } catch (e) { console.error("Lorebook Factions: follow failed", e); }
    }

    setFile(f) {
      if (!isFactionFile(f)) return;
      this.file = f;
      this.render();
    }

    openNote(path, ev) {
      const f = app.vault.getAbstractFileByPath(path);
      if (!(f instanceof obsidian.TFile) || !azurPathVisible(path)) return;
      let leaf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (leaf === this.leaf) leaf = app.workspace.getLeaf("tab");
      leaf.openFile(f).catch((e) => console.error("Lorebook Factions: open failed", e));
    }

    gotoFaction(path, ev) {
      if (obsidian.Keymap.isModEvent(ev)) return this.openNote(path, ev);
      const f = app.vault.getAbstractFileByPath(path);
      if (f instanceof obsidian.TFile) this.setFile(f);
    }

    coverUrl(m) {
      if (!m.cover) return null;
      const dest = app.metadataCache.getFirstLinkpathDest(linkTarget(m.cover), m.path);
      return dest ? app.vault.getResourcePath(dest) : null;
    }

    chip(parent, m, detail = "") {
      const b = parent.createEl("button", { cls: "azur-faction-chip", attr: { title: m.name, "aria-label": m.name } });
      const p = b.createDiv({ cls: "azur-faction-portrait" });
      const src = this.coverUrl(m);
      if (src) p.createEl("img", { attr: { src, alt: "", loading: "lazy" } });
      else p.createSpan({ text: (m.name.trim()[0] || "?").toUpperCase() });
      const label = b.createDiv({ cls: "azur-faction-cname", text: m.name });
      if (detail) label.createDiv({ cls: "azur-faction-person-detail", text: detail });
      b.addEventListener("click", (ev) => this.openNote(m.path, ev));
    }

    rankDisclosure(tier, bar, members, name, key) {
      if (members.length < 2) return;
      const toggle = bar.createEl("button", { cls: "azur-faction-andmore azur-faction-rank-toggle", text: "and " + (members.length - 1) + " more",
        attr: { type: "button", "aria-label": "Show all " + name + " members" } });
      const list = tier.createDiv({ cls: "azur-faction-expanded", attr: { role: "group", "aria-label": name + " roster" } });
      let populated = false;
      const sync = () => {
        const expanded = this.expandedRank === key;
        list.hidden = !expanded;
        bar.classList.toggle("is-expanded", expanded);
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.setAttribute("aria-label", (expanded ? "Hide " : "Show all ") + name + " members");
        toggle.textContent = expanded ? "Show fewer" : "and " + (members.length - 1) + " more";
        if (expanded && !populated) {
          const chips = list.createDiv({ cls: "azur-faction-chips" });
          members.slice(1).forEach((member) => this.chip(chips, member));
          populated = true;
        }
      };
      this.rankClosers.push(sync);
      toggle.addEventListener("click", () => {
        this.expandedRank = this.expandedRank === key ? null : key;
        this.rankClosers.forEach((update) => update());
      });
      sync();
    }

    renderRail(parent, context, comparisons, comparison, compareRanks, house) {
      if (!comparisons.length && !context.houses.length) return;
      const rail = parent.createEl("aside", { cls: "azur-faction-rail azur-view-control-panel", attr: { "aria-label": "Faction comparison and house leadership" } });
      const chooser = (section, choices, selected, name, field) => {
        if (choices.length < 2) return;
        const select = section.createEl("select", { cls: "azur-faction-rail-select", attr: { "aria-label": name } });
        choices.forEach(({ path, name: text }) => select.createEl("option", { value: path, text }));
        select.value = selected.path;
        select.addEventListener("change", () => { this[field] = select.value; this.railFocus = name; this.render(); });
      };
      if (comparison) {
        const section = rail.createEl("section");
        section.createEl("h3", { cls: "azur-faction-rail-title", text: comparison.name + " · ranks" });
        chooser(section, comparisons, comparison, "Compare faction", "comparisonPath");
        const joined = assignMembers(compareRanks, context.members(comparison.path));
        for (const rank of compareRanks) {
          const row = section.createDiv({ cls: "azur-faction-compare-row" });
          const title = row.createDiv({ cls: "azur-faction-compare-head" });
          title.createSpan({ cls: "azur-faction-compare-name", text: rank.rank });
          const count = plugin.worldYear == null ? rank.count : joined.byRank.get(rank.rank.toLowerCase()).length;
          if (count !== null) title.createSpan({ cls: "azur-faction-rail-label", text: fmtCount(count) });
          if (rank.extra) row.createDiv({ cls: "azur-faction-compare-detail", text: rank.extra });
        }
        if (!compareRanks.length) section.createEl("p", { cls: "azur-faction-compare-detail", text: "No ranks table found." });
      }
      if (house) {
        const section = rail.createEl("section");
        section.createEl("h3", { cls: "azur-faction-rail-title", text: house.name + " · leadership" });
        chooser(section, context.houses, house, "Choose house", "housePath");
        const year = plugin.worldYear;
        const range = year == null ? null : { from: year, to: year };
        const roles = new Map();
        const record = (link, role) => {
          const path = resolve(linkTarget(link), house.path);
          const node = context.graph.nodes.get(path);
          if (node?.actor === "character" && azurEntryAsOf(node.fm, year) && !roles.has(path)) roles.set(path, { node, role });
        };
        const leadership = houseLeadership(house.fm[HOUSE_LEADERSHIP]).filter((entry) => leadershipInRange(entry, range));
        for (const role of ["head", "heir"]) {
          const dated = leadership.filter((entry) => entry.role === role);
          const links = dated.length ? dated.map((entry) => entry.link) : flat(house.fm[role === "head" ? "house_head" : "house_heirs"]);
          links.forEach((link) => record(link, role === "head" ? "Head" : "Heir"));
        }
        const leaders = section.createDiv({ cls: "azur-faction-rail-members" });
        for (const { node, role } of roles.values()) {
          this.chip(leaders, { path: node.id, name: node.name, cover: flat(node.fm.cover_image)[0] }, role);
        }
        const members = context.members(house.path).filter((member) => !roles.has(member.path));
        members.slice(0, 2).forEach((member) => this.chip(leaders, member, "Member"));
        if (members.length > 2) {
          const more = leaders.createEl("details");
          more.createEl("summary", { text: (members.length - 2) + " more members" });
          members.slice(2).forEach((member) => this.chip(more, member, "Member"));
        }
        const headVisible = [...roles.values()].some(({ role }) => role === "Head");
        const editable = azurMayChange(house.fm);
        if (!headVisible || editable) {
          const leadershipBox = section.createDiv({ cls: "azur-faction-leadership-box" });
          if (!headVisible) leadershipBox.createDiv({ text: year == null ? "No head of the house is visible." : "No head of the house is visible for this date." });
          if (editable) leadershipBox.createEl("button", { cls: "mod-cta", text: "Record leadership", attr: { type: "button" } })
            .addEventListener("click", () => { if (azurPathVisible(house.path)) openHouseLeadership(plugin, house.file); });
        }
      }
      if (this.railFocus) {
        Array.from(rail.querySelectorAll("select")).find((select) => select.getAttribute("aria-label") === this.railFocus)?.focus();
        this.railFocus = null;
      }
    }

    onLorebookYearChange() { this.render(); }
    async render() {
      const token = ++this.tok;
      const root = this.contentEl;
      try {
        const v2 = v2On(root);
        let fm = this.file && fmOf(this.file);
        const file = isFactionFile(this.file) ? this.file : null;
        // A restored file may still be waiting for metadata. Keep it pending until its category is known.
        if (this.file && !file && (fm || !azurPathVisible(this.file.path))) this.file = null;
        const ents = collectFactions(file && file.path);
        const comparisons = v2 && file ? ents.filter((entry) => entry.path !== file.path) : [];
        const comparison = comparisons.find(({ path }) => path === this.comparisonPath) || comparisons[0];
        const [markdown, comparisonMarkdown] = await Promise.all([
          file ? app.vault.cachedRead(file) : "",
          comparison ? app.vault.cachedRead(comparison.file).catch(() => "") : "",
        ]);
        if (token !== this.tok) return;
        if (file) {
          fm = fmOf(file);
          if (!isFactionFile(file)) return this.render();
        }
        const scroll = root.scrollTop;
        root.empty();
        root.addClass("azur-faction");
        this.factionPaths = new Set(ents.map((entry) => entry.path));
        this.buildToolbar(root, ents, file);
        if (!file || !azurEntryAsOf(fm, plugin.worldYear)) {
          this.memberPaths.clear();
          const e = root.createDiv({ cls: "azur-faction-empty azur-ui-empty" });
          e.createEl("h3", { text: "No faction selected" });
          e.createEl("p", { text: "Open a faction entry, or pick one from the list above." });
          return;
        }
        const context = v2 ? rosterContext(file.path) : null;
        const house = context?.houses.find(({ path }) => path === this.housePath) || context?.houses[0];
        const members = context ? context.members(file.path) : scanMembers(file);
        this.memberPaths = new Set(members.map((m) => m.path));
        const ranks = parseRankTable(azurHideSecretsFor(markdown, fm));
        const assigned = assignMembers(ranks, members);
        const shownRanks = plugin.worldYear == null ? ranks : ranks.map((rank) => ({
          ...rank, count: assigned.byRank.get(rank.rank.toLowerCase()).length, extra: "",
        }));
        const rows = chartRows(shownRanks, assigned, { maxNames: 8 });
        const chain = parentChain(file.path, ents.map((e) => ({ path: e.path, name: e.name, parents: e.parents })));
        const subs = ents.filter((e) => e.path !== file.path && e.parents.some((p) => linkName(p).toLowerCase() === file.basename.toLowerCase()));
        const comparisonAvailable = comparison && isFactionFile(comparison.file);
        const compareOptions = comparisons.filter(({ file }) => isFactionFile(file));
        const compareRanks = comparisonAvailable ? parseRankTable(azurHideSecretsFor(comparisonMarkdown, fmOf(comparison.file))) : [];
        const withRail = v2 && (comparisonAvailable || house);
        const layout = withRail ? root.createDiv({ cls: "azur-faction-layout" }) : root;
        const main = withRail ? layout.createDiv({ cls: "azur-faction-main" }) : root;

        const head = main.createDiv({ cls: "azur-faction-head" });
        if (chain.length) {
          const bc = head.createDiv({ cls: "azur-faction-crumbs" });
          chain.slice().reverse().forEach((c) => {
            const a = bc.createEl("button", { cls: "azur-faction-crumb", text: c.name });
            a.addEventListener("click", (ev) => this.gotoFaction(c.path, ev));
          });
        }
        if (v2) {
          const crest = head.createDiv({ cls: "azur-faction-crest" });
          const src = this.coverUrl({ cover: flat(fm.cover_image)[0] || "", path: file.path });
          if (src) crest.createEl("img", { attr: { src, alt: "", loading: "lazy" } });
          else crest.createSpan({ text: (file.basename.trim()[0] || "?").toUpperCase() });
        }
        const title = head.createEl("h2", { cls: "azur-faction-title", text: file.basename });
        title.addEventListener("click", (ev) => this.openNote(file.path, ev));
        const meta = [fm.faction_type, fm.status].filter((x) => x).map(String);
        if (meta.length) head.createDiv({ cls: "azur-faction-meta", text: meta.join("  /  ") });

        if (!ranks.length) {
          const e = main.createDiv({ cls: "azur-faction-empty azur-ui-empty" });
          e.createEl("h3", { text: "No ranks table found" });
          e.createEl("p", { text: "Add a Ranks section to this note, listing ranks from highest to lowest. Members join a rank through the role field in their own frontmatter." });
          e.createEl("pre", { text: "### Ranks\n\n| Rank | Number of Members |\n| ---- | ----------------- |\n| Core | 1                 |\n| Link | 10                |" });
        } else {
          const toolbar = root.querySelector(".azur-faction-toolbar");
          if (v2 && toolbar) {
            const counted = rows.every((r) => typeof r.count === "number");
            const sum = rows.reduce((t, r) => t + (typeof r.count === "number" ? r.count : 0), 0);
            const note = toolbar.createSpan({ cls: "azur-faction-summary",
              text: rows.length + (rows.length === 1 ? " rank" : " ranks") + (counted ? " · " + (plugin.worldYear == null ? "about " : "") + fmtCount(sum) + " members" : "") });
            note.style.display = "none";
          }
          const pyr = main.createDiv({ cls: "azur-faction-pyramid" });
          this.rankClosers = [];
          rows.forEach((r, i) => {
            if (i > 0) pyr.createDiv({ cls: "azur-faction-link" });
            const tier = pyr.createDiv({ cls: "azur-faction-tier" });
            const bar = tier.createDiv({ cls: "azur-faction-bar" + (i % 2 ? " is-alt" : "") });
            const width = v2 ? 34 + 62 * i / Math.max(1, rows.length - 1) : r.widthPct;
            bar.style.width = width + "%";
            const top = bar.createDiv({ cls: "azur-faction-bar-head" });
            top.createSpan({ cls: "azur-faction-rank", text: r.rank });
            top.createSpan({ cls: "azur-faction-count", text: fmtCount(r.count) });
            if (r.extra) bar.createDiv({ cls: "azur-faction-extra", text: r.extra });
            if (r.shown.length) {
              const chips = bar.createDiv({ cls: "azur-faction-chips" });
              (v2 ? r.shown.slice(0, 1) : r.shown).forEach((m) => this.chip(chips, m));
              if (!v2 && r.more) chips.createDiv({ cls: "azur-faction-more", text: "+" + r.more + " more" });
              if (v2) this.rankDisclosure(tier, bar, assigned.byRank.get(r.rank.toLowerCase()), r.rank, file.path + "\0" + i);
            }
          });
        }

        if (assigned.unranked.length) {
          const sec = main.createDiv({ cls: "azur-faction-section" });
          sec.createEl("h3", { text: "Unranked members" });
          const chips = sec.createDiv({ cls: "azur-faction-chips" });
          assigned.unranked.forEach((m) => this.chip(chips, m));
        }
        if (subs.length) {
          const sec = main.createDiv({ cls: "azur-faction-section" });
          sec.createEl("h3", { text: "Sub-factions" });
          const list = sec.createDiv({ cls: "azur-faction-subs" });
          subs.forEach((s) => {
            const b = list.createEl("button", { cls: "azur-faction-sub" });
            b.createSpan({ cls: "azur-faction-subname", text: s.name });
            if (s.fm.faction_type) b.createSpan({ cls: "azur-faction-subtype", text: String(s.fm.faction_type) });
            b.addEventListener("click", (ev) => this.gotoFaction(s.path, ev));
          });
        }
        if (withRail) this.renderRail(layout, context, compareOptions, comparisonAvailable ? comparison : null, compareRanks, house);
        root.scrollTop = scroll;
      } catch (e) {
        console.error("Lorebook Factions: render failed", e);
      }
    }

    buildToolbar(root, ents, file) {
      const bar = root.createEl("header", { cls: "azur-faction-toolbar azur-view-bar" });
      bar.createEl("h2", { cls: "azur-view-title", text: "Faction chart" });
      const sel = bar.createEl("select", { cls: "azur-faction-select dropdown", attr: { "aria-label": "Faction" } });
      sel.createEl("option", { text: "Choose a faction", attr: { value: "" } });
      ents.forEach((e) => sel.createEl("option", { text: e.name, attr: { value: e.path } }));
      if (file && !ents.some((e) => e.path === file.path)) sel.createEl("option", { text: file.basename, attr: { value: file.path } });
      sel.value = file ? file.path : "";
      sel.addEventListener("change", () => {
        const f = app.vault.getAbstractFileByPath(sel.value);
        this.setFile(f);
      });
      if (v2On(root)) {
        const inSide = !!app.workspace.rightSplit && this.leaf.getRoot?.() === app.workspace.rightSplit;
        bar.createEl("button", { cls: "azur-faction-move", text: inSide ? "Open in tab" : "Open in side panel", attr: { type: "button" } })
          .addEventListener("click", () => moveChart(file, !inSide));
      }
      azurFoldViewHeader(this, plugin, root, bar);
    }
  }
  return { FactionView, isFactionFile };
}

// ---------- plugin hook ----------

function azurFactions(plugin) {
  try {
    if (plugin.settings && plugin.settings.factionChart === false) return;
    const obsidian = require("obsidian");
    const { FactionView, isFactionFile } = defineView(plugin, (file, side) => open(file, side));
    plugin.registerView(VIEW_TYPE, (leaf) => new FactionView(leaf));

    const open = async (file, side, sidebarOnly = false) => {
      try {
        const ws = plugin.app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        // One view, two places: a full tab (the default) or the right side panel.
        // Asking for the other place moves the view there.
        const inSide = !!leaf && typeof leaf.getRoot === "function" && leaf.getRoot() === ws.rightSplit;
        if (leaf && !!side !== inSide) { leaf.detach(); leaf = null; }
        if (!leaf) {
          leaf = side ? ws.getRightLeaf(false) : null;
          if (!leaf && sidebarOnly) return;
          if (!leaf) leaf = ws.getLeaf("tab");
          await leaf.setViewState({ type: VIEW_TYPE, active: true, state: file ? { path: file.path } : {} });
        } else if (file && leaf.view && typeof leaf.view.setFile === "function") {
          leaf.view.setFile(file);
        }
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Factions: open failed", e); }
    };

    plugin.azurOpenFactionChart = (file) => {
      if (isFactionFile(file) && azurPathVisible(file.path) && azurScope(plugin.settings, file.path)(file.path)) return open(file, true, true);
    };
    plugin.register(() => { delete plugin.azurOpenFactionChart; });

    plugin.addCommand({
      id: "open-faction-chart",
      name: "Open faction chart",
      callback: () => {
        const f = plugin.app.workspace.getActiveFile();
        open(f && isFactionFile(f) ? f : null);
      },
    });
    plugin.addCommand({
      id: "open-faction-chart-side",
      name: "Open faction chart in the side panel",
      callback: () => {
        const f = plugin.app.workspace.getActiveFile();
        open(f && isFactionFile(f) ? f : null, true);
      },
    });

    plugin.registerEvent(plugin.app.workspace.on("file-menu", (menu, file) => {
      try {
        if (!isFactionFile(file)) return;
        menu.addItem((item) => item.setTitle("Faction chart").setIcon("network").onClick(() => open(file)));
        menu.addItem((item) => item.setTitle("Faction chart in side panel").setIcon("panel-right").onClick(() => open(file, true)));
      } catch (e) { console.error("Lorebook Factions: menu failed", e); }
    }));
    void obsidian;
  } catch (e) {
    console.error("Lorebook Factions: init failed", e);
  }
}
azurFactions.helpers = { parseRankTable };
return azurFactions;
})();

module.exports = {
  azurFactions,
};

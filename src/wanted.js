"use strict";

const { allianceActor } = require("./alliances");
const { azurIsEntryFm, azurIsItemCategory, azurScope } = require("./world-scope");

// ---------- Wanted entries: names that are linked but have no note yet ----------
// Reads every link in the entries (properties and text), finds the names that lead nowhere and offers to write
// them: the guided form started on a guessed type and category, or a quick stub. The property that holds a
// link says what the name probably is: a `members` link is a faction, a `species` link a species.
// Nothing is written until you press a button.
const azurWanted = (function () {
"use strict";

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);
const NON_NOTE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|pdf|mp3|mp4|m4a|wav|ogg|webm|mov|base|canvas|json|css|js)$/i;
const E = (category) => ({ type: "Encyclopedia", category });
const PLACE = { type: "Location", category: "Region" };
const EVENT = { type: "History", category: "Historical Event" };
const KEY_GUESS = {
  species: E("Species"), members: E("Faction"), parent_factions: E("Faction"), factions_involved: E("Faction"), governing_faction: E("Faction"),
  associated_locations: PLACE, part_of: PLACE, caused_by: EVENT, led_to: EVENT,
  language: E("Language"), related_words: E("Word"),
  participants: E("Character"), creators: E("Character"), owners: E("Character"), used_by: E("Character"), derived_from: E("Item"), items: E("Item"),
};
const PEOPLE_KEYS = new Set(["parents", "children", "siblings", "spouses", "partners", "lovers", "family", "friends", "respect", "mentors", "subordinates", "rivals", "enemies", "deep_hatred", "afraid_of", "romantic", "complicated"]);
const SKIP_KEYS = new Set(["cover_image", "cover_focus", "created", "updated", "aliases", "alias", "tags", "cssclasses"]);

// What a name found under `key` in a note of this type and category probably is. null: no idea.
function guessFor(key, srcType, srcCategory) {
  if (!key) return null;
  if (key === "owners" && !azurIsItemCategory(srcCategory)) return null;
  const faction = allianceActor(srcCategory) === "organization";
  if (key === "allies") return E("Faction");
  if (key === "members") return faction ? E("Character") : E("Faction");
  if (KEY_GUESS[key]) return KEY_GUESS[key];
  if (PEOPLE_KEYS.has(key)) return faction ? E("Faction") : E("Character");
  if (key === "related_to") return { type: srcType || "Encyclopedia", category: srcCategory || "Concept" };
  return null;
}

// entries: [{ path, name, type, category, fm, links }] (links: the targets written in the text);
// resolve(target, sourcePath) is truthy when a note exists. Returns the names with no note, most wanted first.
function wantedFromEntries(entries, resolve) {
  const found = new Map();
  const add = (target, e, key) => {
    const raw = String(target).split("|")[0].split("#")[0].trim();
    const name = raw.split("/").pop().replace(/\.md$/i, "").trim();
    if (!name || NON_NOTE.test(name) || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return;
    if (resolve(raw, e.path)) return;
    const id = name.toLowerCase();
    let r = found.get(id);
    if (!r) { r = { name, notes: new Map(), keys: new Map(), votes: new Map() }; found.set(id, r); }
    r.notes.set(e.path, e.name);
    const label = key || "text";
    r.keys.set(label, (r.keys.get(label) || 0) + 1);
    const g = guessFor(key, e.type, e.category);
    if (g) { const k = g.type + "\u0000" + g.category; r.votes.set(k, (r.votes.get(k) || 0) + 1); }
  };
  for (const e of entries) {
    for (const key of Object.keys(e.fm || {})) {
      if (SKIP_KEYS.has(key)) continue;
      for (const item of flat(e.fm[key])) {
        const re = /\[\[([^\]]+)\]\]/g;
        let m;
        while ((m = re.exec(item))) add(m[1], e, key);
      }
    }
    for (const l of e.links || []) add(l, e, null);
  }
  return Array.from(found.values()).map((r) => {
    let best = null, bn = 0;
    for (const [k, n] of r.votes) if (n > bn || (n === bn && k < best)) { best = k; bn = n; }
    const [type, category] = best ? best.split("\u0000") : ["Encyclopedia", "Concept"];
    return {
      name: r.name,
      count: r.notes.size,
      notes: Array.from(r.notes, ([path, name]) => ({ path, name })).sort((a, b) => a.name.localeCompare(b.name)),
      keys: Array.from(r.keys.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0]),
      guess: { type, category },
      guessed: !!best,
    };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// The index in `choices` ([{ type, category }]) that best matches a guess.
function fitChoice(choices, guess) {
  let i = choices.findIndex((c) => c.type === guess.type && c.category === guess.category);
  if (i < 0) i = choices.findIndex((c) => c.type === guess.type);
  if (i < 0) i = choices.findIndex((c) => c.category === guess.category);
  return Math.max(0, i);
}

function azurWantedSetup(plugin) {
  const obsidian = require("obsidian");
  const { Modal, Notice } = obsidian;
  const app = plugin.app;

  function collect() {
    const active = app.workspace.getActiveFile && app.workspace.getActiveFile();
    const inScope = azurScope(plugin.settings, active ? active.path : "");
    const entries = [];
    for (const file of app.vault.getMarkdownFiles()) {
      if (!inScope(file.path)) continue;
      const cache = app.metadataCache.getFileCache(file), fm = cache && cache.frontmatter;
      if (!azurIsEntryFm(fm)) continue;
      entries.push({ path: file.path, name: file.basename, type: String(fm.type || ""), category: flat(fm.category)[0] || "", fm, links: ((cache && cache.links) || []).map((l) => l.link) });
    }
    return wantedFromEntries(entries, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source));
  }
  const labelOf = (c) => (c.type === "Encyclopedia" ? c.category : c.category + " (" + c.type + ")");

  class WantedModal extends Modal {
    onOpen() {
      this.setTitle("Names without a note");
      this.modalEl.addClass("azur-audit-modal");
      this.contentEl.addClass("azur-audit", "azur-wanted");
      this.choices = plugin.azurEntryForm ? plugin.azurEntryForm.choices() : [];
      this.render();
    }
    onClose() {
      clearTimeout(this.confirmStubs);
      this.contentEl.empty();
    }

    render() {
      const el = this.contentEl;
      el.empty();
      const list = collect();
      this.rows = [];
      const summary = el.createDiv({ cls: "azur-audit-summary" });
      const count = summary.createSpan({ cls: "azur-audit-count", text: list.length ? list.length + (list.length === 1 ? " name is" : " names are") + " linked but " + (list.length === 1 ? "has" : "have") + " no note yet" : "Every linked name has a note" });
      if (!list.length) return;
      if (!this.choices.length) { el.createDiv({ cls: "azur-audit-empty", text: "The entry form is not available, so nothing can be written from here." }); return; }

      const bar = el.createDiv({ cls: "azur-wanted-bar" });
      const search = bar.createEl("input", {
        cls: "azur-wanted-search", type: "search",
        attr: { placeholder: "Search names…", "aria-label": "Search names without a note" },
      });
      const all = bar.createEl("button", { cls: "azur-audit-button", attr: { type: "button" } });
      const ul = el.createEl("ul", { cls: "azur-audit-list" });
      for (const item of list) this.row(ul, item);
      const empty = el.createDiv({ cls: "azur-audit-empty", text: "No matching names.", attr: { role: "status" } });

      const pending = () => this.rows.filter((row) => !row.li.hidden && !row.done && !row.writing);
      this.updateBulk = () => {
        clearTimeout(this.confirmStubs);
        this.confirmStubs = null;
        all.disabled = this.writingAll || !pending().length;
        all.setText(this.writingAll ? "Writing stubs…" : search.value.trim() ? "Write matching stubs" : "Write them all as stubs");
      };
      const filter = () => {
        const query = search.value.trim().toLowerCase();
        let matches = 0;
        for (const row of this.rows) {
          row.li.hidden = !row.item.name.toLowerCase().includes(query);
          if (!row.li.hidden) matches++;
        }
        empty.hidden = matches > 0;
        count.setText(query
          ? `${matches} of ${list.length} names`
          : list.length + (list.length === 1 ? " linked name has" : " linked names have") + " no note yet");
        this.updateBulk();
      };
      search.addEventListener("input", filter);
      all.addEventListener("click", async () => {
        const rows = pending();
        if (!rows.length || this.writingAll) return;
        if (!this.confirmStubs) {
          this.confirmStubs = setTimeout(this.updateBulk, 4000);
          all.setText(`Write ${rows.length} ${rows.length === 1 ? "stub" : "stubs"}? Click again`);
          return;
        }
        this.writingAll = true;
        this.updateBulk();
        try {
          for (const row of rows) await this.stub(row);
        } finally {
          this.writingAll = false;
          this.updateBulk();
        }
      });
      filter();
    }

    row(ul, item) {
      const li = ul.createEl("li", { cls: "azur-audit-row azur-wanted-row" });
      const head = li.createDiv({ cls: "azur-audit-row-head" });
      head.createSpan({ cls: "azur-audit-name", text: item.name });
      head.createSpan({ cls: "azur-audit-count", text: item.count + (item.count === 1 ? " note" : " notes") });
      const sel = head.createEl("select", { cls: "dropdown azur-wanted-kind", attr: { "aria-label": "What " + item.name + " is" } });
      this.choices.forEach((c, i) => sel.createEl("option", { value: String(i), text: labelOf(c) }));
      sel.value = String(fitChoice(this.choices, item.guess));
      const write = head.createEl("button", { cls: "azur-audit-button", text: "Write…", attr: { type: "button", title: "Open the entry form with the name and type filled in" } });
      const quick = head.createEl("button", { cls: "azur-audit-button", text: "Quick stub", attr: { type: "button", title: "Write the note now and keep this list open" } });
      const refs = li.createDiv({ cls: "azur-audit-refs" });
      refs.createSpan({ cls: "azur-audit-message", text: "Linked from " + item.notes.slice(0, 4).map((n) => n.name).join(", ") + (item.notes.length > 4 ? " and " + (item.notes.length - 4) + " more" : "") + " (" + item.keys.map((k) => (k === "text" ? "in the text" : k.replace(/_/g, " "))).join(", ") + ")" });
      const row = { item, li, sel, quick, done: false, writing: false };
      this.rows.push(row);
      write.addEventListener("click", () => {
        const c = this.choices[Number(sel.value)];
        this.close();
        plugin.azurEntryForm.open({ name: item.name, type: c.type, category: c.category });
      });
      quick.addEventListener("click", () => this.stub(row));
    }

    async stub(row) {
      const c = this.choices[Number(row.sel.value)];
      try {
        const file = await plugin.azurEntryForm.stub({ name: row.item.name, type: c.type, category: c.category });
        row.done = true;
        row.li.empty();
        row.li.addClass("is-done");
        const head = row.li.createDiv({ cls: "azur-audit-row-head" });
        head.createSpan({ cls: "azur-audit-name", text: row.item.name });
        head.createSpan({ cls: "azur-audit-count", text: "written as " + labelOf(c) });
        const open = head.createEl("button", { cls: "azur-audit-button", text: "Open", attr: { type: "button" } });
        open.addEventListener("click", () => { app.workspace.openLinkText(file.path, "", false); this.close(); });
      } catch (e) {
        console.error("Lorebook: could not write " + row.item.name, e);
        new Notice("Could not write " + row.item.name + ": " + (e && e.message ? e.message : e));
      }
    }
  }

  plugin.addCommand({ id: "wanted-entries", name: "Write the missing names", callback: () => new WantedModal(app).open() });
}
azurWantedSetup.helpers = { wantedFromEntries, guessFor, fitChoice };
return azurWantedSetup;
})();

module.exports = {
  azurWanted,
};

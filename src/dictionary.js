"use strict";

const { azurFmVisible } = require("./privacy-model");
const { azurIsEntryFm, azurScope } = require("./world-scope");
const { azurEntryAsOf, azurFoldViewHeader } = require("./view-controls");

// ---------- Dictionary: the words of invented languages ----------
// An entry of the category Language describes a language (its family, script and alphabet); an entry of the
// category Word is one word of it (meaning, pronunciation, forms). The note's name is the word, so a Word entry
// named "kelva" means the word kelva wherever it is written. Reading view shows the definition of such a word on
// hover, a Dictionary tab lists the words in the order of the language's alphabet, and a selection in the editor
// can be looked up or added. Display only: it reads the entries and writes a note only through the New entry form.
// Notes in an excluded folder are a world of their own, as everywhere else.
const azurDictionary = (function () {
"use strict";

const VIEW_TYPE = "azur-dictionary";
const UNKNOWN = "Unknown language";
const MIN_LENGTH = 3;        // a shorter word is never marked in the text
const HOVER_DELAY = 350;
const SKIP_IN_TEXT = "code, pre, a, h1, h2, h3, h4, h5, h6, .frontmatter, .metadata-container, .properties, .azur-word, " +
  ".callout[data-callout='azur-auto'], .tag, .math, button, input, textarea, select, script, style, svg, .azur-hc, .internal-link, .external-link";

// ---------- pure helpers ----------

const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined || v === "" ? [] : [String(v)]);
const first = (v) => (flat(v)[0] || "").trim();
const norm = (s) => String(s === null || s === undefined ? "" : s).trim().replace(/\s+/g, " ").toLowerCase();
const noExt = (s) => String(s).replace(/\.md$/i, "");
const isNo = (v) => /^(?:no|false|off)$/i.test(String(v === null || v === undefined ? "" : v).trim());

// "[[Folder/Note#Head|Alias]]" -> "Folder/Note"; a plain name stays as it is
function linkTarget(raw) {
  const m = /\[\[([^\]]*)\]\]/.exec(String(raw));
  return noExt((m ? m[1] : String(raw)).split("|")[0].split("#")[0].trim());
}
// link markup out of a line of text: "[[Folder/Note|the Note]]" -> "the Note"
function plain(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]*)\]\]/g, (m, a) => a.split("#")[0].split("/").pop())
    .replace(/\s+/g, " ").trim();
}
const plainAll = (v, glue) => flat(v).map(plain).filter(Boolean).join(glue || "; ");

// "a b c č d" -> ["a", "b", "c", "č", "d"]; lower case, each letter once, in the order written. A digraph is a
// letter of its own: "a b c ch d".
function parseAlphabet(value) {
  const raw = Array.isArray(value) ? value.join(" ") : String(value === null || value === undefined ? "" : value);
  const seen = new Set(), out = [];
  for (const token of raw.split(/[\s,;]+/)) {
    const t = token.toLowerCase();
    if (t && !seen.has(t)) { seen.add(t); out.push(t); }
  }
  return out;
}

// The sort key of a name: the letters of the alphabet it starts with, the longest letter first, so that "ch" counts
// as one letter when the alphabet has it. A character outside the alphabet sorts after every letter.
function makeCollator(letters) {
  const rank = new Map(letters.map((l, i) => [l, i]));
  const bySize = letters.slice().sort((a, b) => b.length - a.length);
  return (name) => {
    const s = String(name).toLowerCase(), key = [];
    let i = 0;
    while (i < s.length) {
      const hit = bySize.find((l) => s.startsWith(l, i));
      if (hit) { key.push({ r: rank.get(hit), c: hit }); i += hit.length; continue; }
      const ch = String.fromCodePoint(s.codePointAt(i));
      key.push({ r: letters.length, c: ch });
      i += ch.length;
    }
    return key;
  };
}
function compareKeys(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i].r !== b[i].r) return a[i].r - b[i].r;
    if (a[i].c !== b[i].c) return a[i].c.localeCompare(b[i].c);
  }
  return a.length - b.length;
}
const tieBreak = (a, b) => String(a.name).localeCompare(String(b.name)) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

// The words in the order of an alphabet ("a b c č d"; a string or a list), case blind. Without an alphabet the
// order is the locale's. Returns a new list.
function sortWords(words, alphabet) {
  const letters = parseAlphabet(alphabet);
  if (!letters.length) {
    return words.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: "base" }) || tieBreak(a, b));
  }
  const collate = makeCollator(letters);
  return words.map((w) => ({ w, k: collate(w.name) })).sort((x, y) => compareKeys(x.k, y.k) || tieBreak(x.w, y.w)).map((x) => x.w);
}

// The letter a word is filed under in a list: a letter of the alphabet (or a digraph) it starts with, else its first character.
function initialOf(name, alphabet) {
  const s = String(name === null || name === undefined ? "" : name);
  if (!s) return "";
  const low = s.toLowerCase();
  const hit = parseAlphabet(alphabet).sort((a, b) => b.length - a.length).find((l) => low.startsWith(l));
  if (hit) return hit.charAt(0).toUpperCase() + hit.slice(1);
  return String.fromCodePoint(s.codePointAt(0)).toUpperCase();
}

// entries: [{ path, name, category, fm }] (the Language and Word entries of one world); resolve(target, sourcePath)
// may return the path a link points at. Returns { languages: Map(name -> language), words, index, byPath, paths }.
// A word whose language is not written as a note gets a language of that name; a word with no language goes into
// "Unknown language". index maps the lower case name and every form of a word to the words that carry it.
function buildDictionary(entries, resolve) {
  const list = (entries || []).filter((e) => e && e.path).slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const languages = new Map(), byPath = new Map(), byName = new Map(), paths = new Set(), words = [], index = new Map();
  const nameKey = (name) => { let key = name, n = 2; while (languages.has(key)) key = name + " (" + n++ + ")"; return key; };
  const addLanguage = (lang) => {
    lang.key = nameKey(lang.name);
    languages.set(lang.key, lang);
    if (!byName.has(norm(lang.name))) byName.set(norm(lang.name), lang);
    return lang;
  };
  for (const e of list) {
    if (norm(e.category) !== "language") continue;
    const fm = e.fm || {};
    paths.add(e.path);
    const lang = addLanguage({
      name: e.name, path: e.path, family: plainAll(fm.family), script: plainAll(fm.script),
      alphabet: parseAlphabet(fm.alphabet), speakers: flat(fm.speakers).map(plain).filter(Boolean),
      hover: !isNo(first(fm.hover_definitions)), words: [], unknown: false, missing: false,
    });
    byPath.set(e.path, lang);
  }
  let unknown = null;
  for (const e of list) {
    if (norm(e.category) !== "word") continue;
    const fm = e.fm || {};
    paths.add(e.path);
    const target = linkTarget(first(fm.language));
    let lang = null;
    if (target) {
      const via = resolve ? resolve(target, e.path) : undefined;
      if (via && byPath.has(via)) lang = byPath.get(via);
      if (!lang && target.includes("/")) lang = byPath.get(target + ".md") || null;
      const shortName = target.split("/").pop();
      if (!lang) lang = byName.get(norm(shortName)) || null;
      if (!lang) lang = addLanguage({ name: shortName, path: "", family: "", script: "", alphabet: [], speakers: [], hover: true, words: [], unknown: false, missing: true });
    } else {
      if (!unknown) unknown = addLanguage({ name: UNKNOWN, path: "", family: "", script: "", alphabet: [], speakers: [], hover: true, words: [], unknown: true, missing: false });
      lang = unknown;
    }
    const forms = Array.from(new Set(flat(fm.forms).map(plain).filter(Boolean)));
    const word = {
      path: e.path, name: e.name, language: lang.name, languageKey: lang.key, languagePath: lang.path, hover: lang.hover,
      meaning: plainAll(fm.meaning), pronunciation: plainAll(fm.pronunciation), partOfSpeech: first(fm.part_of_speech),
      forms, etymology: plainAll(fm.etymology), related: flat(fm.related_words).map(linkTarget).filter(Boolean),
    };
    words.push(word);
    lang.words.push(word);
    for (const key of new Set([word.name, ...forms].map(norm))) {
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(word);
    }
  }
  const wordsByPath = new Map(words.map((w) => [w.path, w]));
  return { languages, words, index, byPath: wordsByPath, languageByPath: byPath, paths };
}

// Words that match a search: its name, forms or meaning contain the text, case blind.
function filterWords(words, query) {
  const q = norm(query);
  if (!q) return words.slice();
  return words.filter((w) => [w.name, ...(w.forms || []), w.meaning].some((s) => norm(s).includes(q)));
}

// What a view lists: one group per language (all of them, or the one named), each with its words in the order
// of its alphabet. Languages in name order, the unknown one last; a language with nothing to show is left out.
function groups(dict, languageName, query) {
  const out = [];
  for (const lang of dict.languages.values()) {
    if (languageName && lang.key !== languageName && lang.name !== languageName) continue;
    const list = filterWords(lang.words, query);
    if (list.length) out.push({ language: lang, words: sortWords(list, lang.alphabet) });
  }
  out.sort((a, b) => (a.language.unknown ? 1 : 0) - (b.language.unknown ? 1 : 0) || String(a.language.name).localeCompare(String(b.language.name)));
  return out;
}

// One matcher per dictionary: whole words only, case blind, the longest name first, for the words of the
// languages that show their definitions. The edges are letters, digits and marks, not \b, so "č" or "ž" count.
const matchers = new WeakMap();
function matcherFor(dict) {
  if (matchers.has(dict)) return matchers.get(dict);
  const keys = [];
  for (const [key, list] of dict.index) {
    if (Array.from(key).length < MIN_LENGTH) continue;
    if (list.some((w) => w.hover)) keys.push(key);
  }
  let re = null;
  if (keys.length) {
    keys.sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
    const parts = keys.map((k) => k.replace(/[\\^$.*+?()[\]{}|\/]/g, "\\$&").replace(/ /g, "\\s+"));
    re = new RegExp("(?<![\\p{L}\\p{N}\\p{M}])(?:" + parts.join("|") + ")(?![\\p{L}\\p{N}\\p{M}])", "giu");
  }
  matchers.set(dict, re);
  return re;
}

// The words of the dictionary found in a text: [{ start, end, word }], in order, never overlapping. At each place
// the longest name wins ("kel va" before "kel"); a word of fewer than 3 characters or of a language whose
// hover_definitions is "No" is never found.
function findWords(dict, text) {
  const out = [];
  const s = String(text === null || text === undefined ? "" : text);
  const re = dict && s ? matcherFor(dict) : null;
  if (!re) return out;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(s))) {
    if (!m[0]) { re.lastIndex++; continue; }
    const word = (dict.index.get(norm(m[0])) || []).find((w) => w.hover);
    if (word) out.push({ start: m.index, end: m.index + m[0].length, word });
  }
  return out;
}

// The text cut into pieces at the found words: [{ text }, { text, word }, ...]
function pieces(text, found) {
  const out = [];
  let at = 0;
  for (const f of found) {
    if (f.start > at) out.push({ text: text.slice(at, f.start) });
    out.push({ text: text.slice(f.start, f.end), word: f.word });
    at = f.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

// Every word that goes by this text (its name or one of its forms)
const lookup = (dict, text) => (dict && dict.index.get(norm(text))) || [];

// A selection that can be looked up: one token or a short phrase on one line, without the punctuation round it.
// "" when it is not one.
function cleanSelection(text) {
  const s = String(text === null || text === undefined ? "" : text).trim();
  if (!s || /[\r\n]/.test(s)) return "";
  const t = s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/\s+/g, " ");
  if (!t || t.length > 40 || t.split(" ").length > 4) return "";
  return t;
}

// "/ˈkɛl.va/" for a pronunciation written without its slashes; one already in slashes or brackets stays
const slashed = (p) => (!p ? "" : /^[\/\[].*[\/\]]$/.test(p) ? p : "/" + p + "/");

// ---------- the view ----------

function defineView(plugin, api) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const makeDebounce = (fn, ms) => {
    let t = null;
    const f = () => { clearTimeout(t); t = setTimeout(() => { t = null; fn(); }, ms); };
    f.cancel = () => { clearTimeout(t); t = null; };
    return f;
  };

  class DictionaryView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      Object.assign(this, { focusPath: null, language: "", query: "", dict: null, closed: false });
      this.renderSoon = makeDebounce(() => this.render(), 500);
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Dictionary"; }
    getIcon() { return "book-a"; }
    async onOpen() {
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-dict");
      const bar = root.createEl("header", { cls: "azur-dict-toolbar azur-view-bar" });
      bar.createEl("h2", { cls: "azur-dict-title azur-view-title", text: "Dictionary" });
      this.selectEl = bar.createEl("select", { cls: "azur-dict-select", attr: { "aria-label": "Language" } });
      this.selectEl.addEventListener("change", () => { this.language = this.selectEl.value; this.draw(); });
      this.searchEl = bar.createEl("input", { cls: "azur-dict-search", attr: { type: "search", placeholder: "Search words, forms and meanings", "aria-label": "Search the dictionary" } });
      this.searchEl.addEventListener("input", () => { this.query = this.searchEl.value; this.draw(); });
      const add = bar.createEl("button", { cls: "azur-dict-btn", text: "Add word", attr: { type: "button" } });
      add.addEventListener("click", () => {
        const lang = this.dict && this.language ? this.dict.languages.get(this.language) : null;
        const none = this.dict && !api.groups(this.dict, this.language, this.query).length;
        api.addWord(lang || null, none ? this.query.trim() : "");
      });
      this.bodyEl = root.createDiv({ cls: "azur-dict-body" });
      azurFoldViewHeader(this, plugin, root, bar);
      this.follow();
      this.registerEvent(app.workspace.on("file-open", () => this.follow()));
      this.registerEvent(app.workspace.on("active-leaf-change", (leaf) => { if (leaf !== this.leaf) this.follow(); }));
      this.unsubscribe = api.onChange(() => this.renderSoon());
      this.render();
    }
    async onClose() {
      this.closed = true;
      this.renderSoon.cancel();
      if (this.unsubscribe) this.unsubscribe();
    }
    // The world is the one of the note that is open; with no note open yet, the main world.
    follow() {
      try {
        const mv = app.workspace.getActiveViewOfType(obsidian.MarkdownView), f = mv && mv.file;
        if (!f || f.path === this.focusPath) return;
        const before = api.homeOf(this.focusPath);
        this.focusPath = f.path;
        if (this.dict && api.homeOf(f.path) !== before) this.renderSoon();
      } catch (e) { console.error("Lorebook Dictionary: follow failed", e); }
    }
    openEntry(path, ev) {
      const f = app.vault.getAbstractFileByPath(path), lf = app.workspace.getLeaf(obsidian.Keymap.isModEvent(ev));
      if (!(f instanceof obsidian.TFile)) return;
      (lf === this.leaf ? app.workspace.getLeaf("tab") : lf).openFile(f).catch((e) => console.error("Lorebook Dictionary: open failed", e));
    }
    onLorebookYearChange() { this.render(); }
    render() {
      try {
        if (this.closed || !this.bodyEl) return;
        this.dict = api.get(this.focusPath, plugin.worldYear);
        const names = Array.from(this.dict.languages.values())
          .sort((a, b) => (a.unknown ? 1 : 0) - (b.unknown ? 1 : 0) || String(a.name).localeCompare(String(b.name)));
        if (this.language && !this.dict.languages.has(this.language)) this.language = "";
        this.selectEl.empty();
        this.selectEl.createEl("option", { value: "", text: "All languages" });
        for (const lang of names) this.selectEl.createEl("option", { value: lang.key, text: lang.name });
        this.selectEl.value = this.language;
        this.draw();
      } catch (e) {
        console.error("Lorebook Dictionary: render failed", e);
        if (!this.closed && this.bodyEl) { this.bodyEl.empty(); this.bodyEl.createDiv({ cls: "azur-dict-note", text: "The dictionary could not be read. See the developer console." }); }
      }
    }
    draw() {
      const body = this.bodyEl, dict = this.dict;
      body.empty();
      if (!dict) return;
      if (!dict.words.length) {
        body.createDiv({ cls: "azur-dict-note", text: "No words yet. Make a Language entry with New entry, then press Add word." });
        return;
      }
      const found = api.groups(dict, this.language, this.query);
      const v2 = this.contentEl.ownerDocument.documentElement.classList.contains("lorebook-v2");
      if (!found.length && !v2) {
        body.createDiv({ cls: "azur-dict-note", text: this.query.trim() ? "No word matches." : "No words in this language yet." });
        return;
      }
      // Lorebook v2 draws the board's three columns: the languages, the words, a definition card. In the classic
      // look none of this exists and the words keep their single column.
      let host = body, card = null;
      if (v2) {
        const nav = body.createEl("nav", { cls: "azur-dict-nav azur-view-control-panel", attr: { "aria-label": "Languages" } });
        nav.createDiv({ cls: "azur-dict-nav-head", text: "Languages" });
        const all = api.groups(dict, "", "");
        const item = (key, name, count) => {
          const selected = this.language === key;
          const b = nav.createEl("button", { cls: "azur-dict-nav-item" + (selected ? " is-active" : ""), attr: { type: "button", "aria-pressed": String(selected) } });
          b.createDiv({ cls: "azur-dict-nav-name", text: name });
          b.createDiv({ cls: "azur-dict-nav-count", text: count + (count === 1 ? " word" : " words") });
          b.addEventListener("click", () => {
            this.language = key;
            this.selectEl.value = key;
            this.draw();
            body.querySelector('.azur-dict-nav-item[aria-pressed="true"]')?.focus();
          });
        };
        item("", "All languages", all.reduce((n, g) => n + g.words.length, 0));
        for (const g of all) item(g.language.key, g.language.name, g.words.length);
        nav.createDiv({ cls: "azur-dict-tip", text: "The words of a language sort by its own alphabet when you set one." });
        host = body.createDiv({ cls: "azur-dict-main" });
        if (found.length) {
          const side = body.createEl("aside", { cls: "azur-dict-side", attr: { "aria-label": "Definition preview" } });
          side.createDiv({ cls: "azur-dict-nav-head", text: "In your writing" });
          card = side.createDiv({ cls: "azur-dict-card" });
          side.createDiv({ cls: "azur-dict-tip", text: "Words show their meaning on hover in Reading view. Select any word in a note and use Look up or add word." });
        }
      }
      if (!found.length) {
        host.createDiv({ cls: "azur-dict-note", text: this.query.trim() ? "No word matches." : "No words in this language yet." });
        return;
      }
      const showCard = (lang, w) => {
        if (!card) return;
        card.empty();
        card.createDiv({ cls: "azur-dict-card-label", text: "Word · " + lang.name });
        card.createDiv({ cls: "azur-dict-card-word", text: w.name });
        const sub = [w.pronunciation ? slashed(w.pronunciation) : "", w.partOfSpeech].filter(Boolean).join(" · ");
        if (sub) card.createDiv({ cls: "azur-dict-card-pron", text: sub });
        if (w.meaning) card.createDiv({ cls: "azur-dict-card-meaning", text: w.meaning });
      };
      let shown = false;
      const indices = new Map([...dict.languages.keys()].map((key, index) => [key, index]));
      const addRow = (section, lang, w) => {
        const row = section.createDiv({ cls: "azur-dict-row", attr: { role: "link", tabindex: "0" } });
        row.createSpan({ cls: "azur-dict-word", text: w.name });
        if (v2) row.createSpan({ cls: "azur-dict-lang-tag" + (indices.get(lang.key) % 2 ? " is-alt" : ""), text: lang.name });
        if (w.pronunciation) row.createSpan({ cls: "azur-dict-pron", text: slashed(w.pronunciation) });
        if (w.partOfSpeech) row.createSpan({ cls: "azur-dict-pos", text: w.partOfSpeech });
        if (w.meaning) row.createSpan({ cls: "azur-dict-meaning", text: w.meaning });
        row.addEventListener("click", (ev) => this.openEntry(w.path, ev));
        row.addEventListener("keydown", (ev) => { if (ev.key === "Enter") this.openEntry(w.path, ev); });
        if (card) {
          row.addEventListener("mouseenter", () => showCard(lang, w));
          row.addEventListener("focus", () => showCard(lang, w));
          if (!shown) { shown = true; showCard(lang, w); }
        }
      };
      const listWords = (section, words, alphabet) => {
        let previous = null, block = section;
        for (const word of words) {
          const letter = initialOf(word.name, alphabet);
          if (letter !== previous) {
            block = v2 ? section.createDiv({ cls: "azur-dict-lettergroup" }) : section;
            block.createDiv({ cls: "azur-dict-letter", text: letter });
            previous = letter;
          }
          addRow(block, dict.languages.get(word.languageKey), word);
        }
      };
      if (v2 && !this.language) {
        const section = host.createDiv({ cls: "azur-dict-lang" });
        listWords(section, sortWords(found.flatMap(({ words }) => words)), []);
        return;
      }
      for (const { language: lang, words } of found) {
        const sec = host.createDiv({ cls: "azur-dict-lang" });
        const head = sec.createDiv({ cls: "azur-dict-lang-head" });
        const title = head.createSpan({ cls: "azur-dict-lang-name", text: lang.name });
        if (lang.path) {
          title.addClass("is-link");
          title.setAttribute("role", "link");
          title.setAttribute("tabindex", "0");
          title.addEventListener("click", (ev) => this.openEntry(lang.path, ev));
          title.addEventListener("keydown", (ev) => { if (ev.key === "Enter") this.openEntry(lang.path, ev); });
        }
        const about = [lang.family, lang.script].filter(Boolean).join(" · ");
        if (about) head.createSpan({ cls: "azur-dict-lang-about", text: about });
        head.createSpan({ cls: "azur-dict-count", text: words.length + (words.length === 1 ? " word" : " words") });
        listWords(sec, words, lang.alphabet);
      }
    }
  }
  return { DictionaryView };
}

// ---------- plugin hook ----------

function azurDictionarySetup(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  // the excluded folder a note lives in is a world of its own; "" is the main world
  const homeOf = (path) => {
    const ex = (plugin.settings && Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : [])
      .filter(Boolean).map((p) => String(p).split("\\").join("/").replace(/\/+$/, "") + "/");
    return path ? ex.find((p) => String(path).startsWith(p)) || "" : "";
  };

  // One dictionary per world, built when it is first wanted and dropped (after a short pause) when a Language or
  // Word entry changes. With no Word entry in the vault nothing is marked, and a change to any other note is only
  // looked at, not rebuilt.
  const cache = new Map(), listeners = new Set();
  function build(path, year) {
    const inScope = azurScope(plugin.settings, path), entries = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (!fm) continue;
      const category = norm(first(fm.category));
      if (category !== "word" && category !== "language") continue;
      if (!azurIsEntryFm(fm) || !azurFmVisible(fm) || !azurEntryAsOf(fm, year)) continue;
      entries.push({ path: f.path, name: f.basename, category, fm });
    }
    return buildDictionary(entries, (target, source) => { const d = app.metadataCache.getFirstLinkpathDest(target, source); return d ? d.path : undefined; });
  }
  function get(path, year = null) {
    if (year != null) return build(path, year);
    const home = homeOf(path);
    let dict = cache.get(home);
    if (!dict) { dict = build(path); cache.set(home, dict); }
    return dict;
  }
  let timer = 0;
  const invalidate = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; cache.clear(); for (const fn of Array.from(listeners)) { try { fn(); } catch (e) { console.error("Lorebook Dictionary: update failed", e); } } }, 400);
  };
  const known = (path) => { for (const d of cache.values()) if (d.paths.has(path)) return true; return false; };
  const touched = (file) => {
    if (!file || file.extension !== "md") return;
    const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter;
    const category = fm ? norm(first(fm.category)) : "";
    if (category === "word" || category === "language" || known(file.path)) invalidate();
  };
  let settled = false;
  plugin.registerEvent(app.metadataCache.on("changed", touched));
  plugin.registerEvent(app.metadataCache.on("deleted", (file) => { if (file && known(file.path)) invalidate(); }));
  plugin.registerEvent(app.vault.on("rename", (file, old) => { if (known(old) || known(file.path)) invalidate(); }));
  // the first time the vault is indexed the notes may not have been read when the dictionary was first built
  plugin.registerEvent(app.metadataCache.on("resolved", () => { if (!settled) { settled = true; if (cache.size) invalidate(); } }));
  plugin.register(() => { clearTimeout(timer); cache.clear(); listeners.clear(); });

  // [[Name]] for a language, with its folder when another note has the same name
  const languageLink = (lang) => {
    if (!lang || lang.unknown) return null;
    if (!lang.path) return "[[" + lang.name + "]]";
    const base = lang.path.split("/").pop().replace(/\.md$/i, "");
    const twin = app.vault.getMarkdownFiles().some((f) => f.path !== lang.path && f.basename === base);
    return "[[" + (twin ? noExt(lang.path) : base) + "]]";
  };
  // the New entry form on a Word, with the language filled in when there is one
  function addWord(lang, name) {
    const form = plugin.azurEntryForm;
    if (!form) { new obsidian.Notice("The New entry form is not available."); return; }
    const seed = { name: name || "", type: "Encyclopedia", category: "Word" };
    const link = languageLink(lang);
    if (link) seed.values = { language: [link] };
    form.open(seed);
  }
  const api = { get, homeOf, groups, addWord, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };

  const openPath = (path, ev) => {
    const f = app.vault.getAbstractFileByPath(path);
    if (!(f instanceof obsidian.TFile)) return;
    app.workspace.getLeaf(ev ? obsidian.Keymap.isModEvent(ev) : false).openFile(f).catch((e) => console.error("Lorebook Dictionary: open failed", e));
  };

  // ---- the Dictionary tab ----
  try {
    const { DictionaryView } = defineView(plugin, api);
    plugin.registerView(VIEW_TYPE, (leaf) => new DictionaryView(leaf));
    const open = async () => {
      try {
        const ws = app.workspace;
        let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
        if (!leaf) await (leaf = ws.getLeaf("tab")).setViewState({ type: VIEW_TYPE, active: true });
        ws.revealLeaf(leaf);
      } catch (e) { console.error("Lorebook Dictionary: open failed", e); }
    };
    plugin.addCommand({ id: "open-dictionary", name: "Open dictionary", callback: () => open() });
  } catch (e) { console.error("Lorebook Dictionary: view failed to start", e); }

  // ---- look a word up ----
  class WordSuggest extends obsidian.FuzzySuggestModal {
    constructor(words) {
      super(app);
      this.words = words;
      this.setPlaceholder("Look up a word");
    }
    getItems() { return this.words; }
    getItemText(w) { return [w.name, ...w.forms, w.meaning, w.language].filter(Boolean).join(" "); }
    renderSuggestion(match, el) {
      const w = match.item;
      el.createDiv({ text: w.name });
      el.createDiv({ cls: "azur-dict-sub", text: [w.language, w.meaning].filter(Boolean).join(" · ") });
    }
    onChooseItem(w) { openPath(w.path); }
  }
  const currentPath = () => { const f = app.workspace.getActiveFile(); return f ? f.path : ""; };
  plugin.addCommand({
    id: "look-up-word",
    name: "Look up word",
    callback: () => {
      const dict = get(currentPath());
      if (!dict.words.length) { new obsidian.Notice("No words yet. Make a Language entry, then add words."); return; }
      new WordSuggest(dict.words).open();
    },
  });
  // a word found opens its note; none found offers the New entry form on a Word of that name
  function lookUp(text, sourcePath) {
    const dict = get(sourcePath), hits = lookup(dict, text);
    if (hits.length === 1) { openPath(hits[0].path); return; }
    if (hits.length > 1) { new WordSuggest(hits).open(); return; }
    const real = Array.from(dict.languages.values()).filter((l) => l.path);
    addWord(real.length === 1 ? real[0] : null, text);
  }
  plugin.registerEvent(app.workspace.on("editor-menu", (menu, editor, info) => {
    try {
      const text = cleanSelection(editor && editor.getSelection ? editor.getSelection() : "");
      if (!text) return;
      const shown = text.length > 28 ? text.slice(0, 27) + "…" : text;
      const source = info && info.file ? info.file.path : currentPath();
      menu.addItem((item) => item.setTitle("Look up or add word “" + shown + "”").setIcon("book-a").onClick(() => lookUp(text, source)));
    } catch (e) { console.error("Lorebook Dictionary: menu failed", e); }
  }));

  // ---- definitions on hover, in Reading view ----
  plugin.registerMarkdownPostProcessor((el, ctx) => {
    try {
      const source = (ctx && ctx.sourcePath) || "";
      const dict = get(source);
      if (!dict.words.length || typeof document === "undefined") return;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeValue.length < MIN_LENGTH || !/\S/.test(n.nodeValue)) continue;
        const parent = n.parentElement;
        if (!parent || parent.closest(SKIP_IN_TEXT)) continue;
        nodes.push(n);
      }
      for (const node of nodes) {
        const text = node.nodeValue;
        const found = findWords(dict, text).filter((f) => f.word.path !== source);
        if (!found.length) continue;
        const frag = document.createDocumentFragment();
        for (const p of pieces(text, found)) {
          if (!p.word) { frag.appendChild(document.createTextNode(p.text)); continue; }
          const span = document.createElement("span");
          span.className = "azur-word";
          span.dataset.azurWord = p.word.path;
          span.textContent = p.text;
          frag.appendChild(span);
        }
        node.parentNode.replaceChild(frag, node);
      }
    } catch (e) { console.error("Lorebook Dictionary: marking words failed", e); }
  });

  let hoverTimer = 0, card = null, anchor = null;
  function hide() {
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    anchor = null;
    if (card) { card.remove(); card = null; }
  }
  function place() {
    if (!card || !anchor || !anchor.isConnected) return;
    const r = anchor.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const x = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
    let y = r.bottom + 6;
    if (y + h > vh - 8) y = Math.max(8, r.top - h - 6);
    card.style.left = x + "px";
    card.style.top = y + "px";
  }
  function show(span) {
    hide();
    const dict = get(span.dataset.azurWord);
    const main = dict.byPath.get(span.dataset.azurWord);
    if (!main) return;
    // a spelling that two languages share shows both
    const same = lookup(dict, span.textContent).filter((w) => w.hover);
    const list = same.includes(main) ? same : [main];
    anchor = span;
    card = document.createElement("div");
    card.className = "azur-hc azur-hc-word";
    for (const w of list.slice(0, 4)) {
      const block = card.appendChild(document.createElement("div"));
      block.className = "azur-hc-wordblock";
      const name = block.appendChild(document.createElement("div"));
      name.className = "azur-hc-name";
      name.textContent = w.name;
      if (w.pronunciation) {
        const pron = name.appendChild(document.createElement("span"));
        pron.className = "azur-hc-pron";
        pron.textContent = " " + slashed(w.pronunciation);
      }
      const cat = block.appendChild(document.createElement("div"));
      cat.className = "azur-hc-cat";
      cat.textContent = [w.partOfSpeech, w.language].filter(Boolean).join(" · ");
      if (w.meaning) {
        const sum = block.appendChild(document.createElement("div"));
        sum.className = "azur-hc-sum";
        sum.textContent = w.meaning;
      }
    }
    document.body.appendChild(card);
    place();
  }
  const wordOf = (e) => (e && e.target && e.target.closest ? e.target.closest(".azur-word") : null);
  plugin.registerDomEvent(document, "mouseover", (e) => {
    const t = wordOf(e);
    if (!t || t === anchor) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => { if (t.isConnected) show(t); }, HOVER_DELAY);
  });
  plugin.registerDomEvent(document, "mouseout", (e) => {
    const t = wordOf(e);
    if (!t || (e.relatedTarget && t.contains(e.relatedTarget))) return;
    hide();
  });
  plugin.registerDomEvent(document, "click", (e) => {
    const t = wordOf(e);
    if (!t) return;
    // selecting words with the mouse ends in a click: leave that alone
    const selection = typeof window.getSelection === "function" ? window.getSelection() : null;
    if (selection && String(selection).length) return;
    e.preventDefault();
    e.stopPropagation();
    // on a phone the first tap shows the definition and the second opens the note
    if (document.body.classList.contains("is-mobile") && anchor !== t) { show(t); return; }
    hide();
    openPath(t.dataset.azurWord, e);
  }, true);
  plugin.registerEvent(app.workspace.on("active-leaf-change", hide));
  plugin.registerDomEvent(document, "keydown", () => hide());
  plugin.registerDomEvent(document, "pointerdown", (e) => { if (!wordOf(e)) hide(); }, true);
  plugin.registerDomEvent(document, "scroll", () => hide(), true);
  plugin.register(hide);
}
azurDictionarySetup.helpers = {
  buildDictionary, sortWords, findWords, filterWords, groups, initialOf, parseAlphabet, pieces, lookup, cleanSelection, slashed,
  UNKNOWN, MIN_LENGTH,
};
return azurDictionarySetup;
})();

module.exports = {
  azurDictionary,
};

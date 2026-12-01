"use strict";

const { azurIsEntryFm, azurLorePathInScope } = require("./world-scope");

const azurMentions = (function () {
// Lorebook Mentions: while typing, offer to turn the name of an existing
// Encyclopedia or Location note into a [[link]]. It only offers; nothing
// changes until the user accepts a suggestion (Enter or click).
// CommonJS, no build step. `obsidian` is required inside functions only,
// so the pure helpers load and test in plain node.

const WORD = "[\\p{L}\\p{N}][\\p{L}\\p{N}'’-]*";
const MAX_WORDS = 4;
const MIN_NAME = 3;
const MIN_PREFIX = 4;
const MAX_SUGGESTIONS = 4;
const DEBOUNCE_MS = 800;

// WORD_GROUPS[n - 1] matches the last n words before the cursor, preceded by
// a non-letter or the line start. Words are separated by single spaces, so a
// trailing space never matches.
const WORD_GROUPS = [];
for (let n = 1; n <= MAX_WORDS; n++) {
  WORD_GROUPS.push(new RegExp("(?:^|[^\\p{L}])(" + WORD + "(?: " + WORD + "){" + (n - 1) + "})$", "iu"));
}

// Pure. names: array of lowercased names. The longest word group wins.
// Returns { text, start } (text keeps the user's casing, start is an index
// into linePrefix) or null.
function findMention(linePrefix, names) {
  if (typeof linePrefix !== "string" || !linePrefix || !Array.isArray(names) || !names.length) return null;
  if (/\s$/.test(linePrefix)) return null;
  for (let i = MAX_WORDS - 1; i >= 0; i--) {
    const m = WORD_GROUPS[i].exec(linePrefix);
    if (!m) continue;
    const text = m[1];
    const key = text.toLowerCase();
    const exact = names.includes(key);
    const prefix = !exact && key.length >= MIN_PREFIX &&
      names.some(nm => nm.length > key.length && nm.startsWith(key));
    if (exact || prefix) return { text, start: m.index + m[0].length - text.length };
  }
  return null;
}

// Pure. True when the cursor sits inside a [[wiki link]], inline code,
// a markdown link target, or on a code fence line.
function isSkippedContext(linePrefix, lineText) {
  const line = typeof lineText === "string" ? lineText : linePrefix;
  if (/^\s*(```|~~~)/.test(line)) return true;
  if (linePrefix.lastIndexOf("[[") > linePrefix.lastIndexOf("]]")) return true;
  if ((linePrefix.match(/`/g) || []).length % 2 === 1) return true;
  if (linePrefix.lastIndexOf("](") > linePrefix.lastIndexOf(")")) return true;
  return false;
}

// Pure. getLine(i) returns line i. True when lineNo is inside a frontmatter
// block: line 0 is "---" and no closing "---" appears before lineNo.
function inFrontmatter(getLine, lineNo) {
  if (lineNo < 1 || getLine(0).trim() !== "---") return false;
  for (let i = 1; i < lineNo; i++) {
    if (getLine(i).trim() === "---") return false;
  }
  return true;
}

// Names index: lowercased name or alias -> { name, path, category }.
// Built lazily on first use. Changed files are re-read per path after one
// debounce timer (800 ms) on metadataCache changed, vault rename and delete.
function createIndex(plugin) {
  const entries = new Map();  // key -> entry
  const byPath = new Map();   // path -> Set of keys owned by that file
  const pending = new Set();  // paths to re-read after the debounce
  let keys = null;            // cached key array for findMention
  let built = false;
  let timer = null;

  const excluded = (path) => !azurLorePathInScope(plugin, null, path);

  function namesOf(file) {
    if (!file || file.extension !== "md" || excluded(file.path)) return [];
    const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
    if (!azurIsEntryFm(fm)) return [];
    const category = String(fm.category || fm.type).trim();
    const aliases = Array.isArray(fm.aliases) ? fm.aliases : [fm.aliases];
    const out = [];
    for (const raw of [file.basename, ...aliases]) {
      if (typeof raw !== "string") continue;
      const key = raw.trim().toLowerCase();
      if (key.length >= MIN_NAME) out.push([key, { name: file.basename, path: file.path, category }]);
    }
    return out;
  }

  function setPath(path, file) {
    const old = byPath.get(path);
    if (old) {
      for (const k of old) {
        const e = entries.get(k);
        if (e && e.path === path) entries.delete(k);
      }
    }
    byPath.delete(path);
    const mine = new Set();
    for (const [k, e] of namesOf(file)) {
      if (!entries.has(k)) {
        entries.set(k, e);
        mine.add(k);
      }
    }
    if (mine.size) byPath.set(path, mine);
    keys = null;
  }

  function ensureBuilt() {
    if (built) return;
    built = true;
    pending.clear();
    for (const f of plugin.app.vault.getMarkdownFiles()) setPath(f.path, f);
  }

  function flush() {
    timer = null;
    if (!built) {
      pending.clear();
      return;
    }
    for (const p of pending) setPath(p, plugin.app.vault.getAbstractFileByPath(p));
    pending.clear();
  }

  function schedule(...paths) {
    for (const p of paths) {
      if (typeof p === "string") pending.add(p);
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, DEBOUNCE_MS);
  }

  function cancel() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function names() {
    ensureBuilt();
    if (!keys) keys = Array.from(entries.keys());
    return keys;
  }

  function map() {
    ensureBuilt();
    return entries;
  }

  // a new name on this device or new groups: start again from the notes this viewer may see
  function reset() {
    entries.clear(); byPath.clear(); pending.clear();
    keys = null; built = false;
  }

  return { names, map, schedule, cancel, reset };
}

function azurMentions(plugin) {
  if (!plugin || (plugin.settings && plugin.settings.mentions === false)) return;
  const obsidian = require("obsidian");
  const app = plugin.app;
  const index = createIndex(plugin);
  const guard = (label, fn) => (...args) => {
    try {
      fn(...args);
    } catch (err) {
      console.error("Lorebook Mentions: " + label + " failed", err);
    }
  };

  plugin.registerEvent(app.metadataCache.on("changed", guard("changed", f => index.schedule(f.path))));
  plugin.registerEvent(app.vault.on("rename", guard("rename", (f, oldPath) => index.schedule(oldPath, f.path))));
  plugin.registerEvent(app.vault.on("delete", guard("delete", f => index.schedule(f.path))));
  plugin.register(() => index.cancel());
  if (plugin.privacyListeners) plugin.privacyListeners.push(() => index.reset());

  class MentionSuggest extends obsidian.EditorSuggest {
    constructor(appRef, pluginRef) {
      super(appRef);
      this.plugin = pluginRef;
    }

    onTrigger(cursor, editor, file) {
      try {
        const line = editor.getLine(cursor.line);
        const prefix = line.slice(0, cursor.ch);
        if (isSkippedContext(prefix, line)) return null;
        if (inFrontmatter(i => editor.getLine(i), cursor.line)) return null;
        const m = findMention(prefix, index.names());
        if (!m) return null;
        if (file && file.basename && m.text.toLowerCase() === file.basename.toLowerCase()) return null;
        return { start: { line: cursor.line, ch: m.start }, end: cursor, query: m.text };
      } catch (err) {
        console.error("Lorebook Mentions: onTrigger failed", err);
        return null;
      }
    }

    getSuggestions(ctx) {
      try {
        const q = ctx.query.toLowerCase();
        const entries = index.map();
        const out = [];
        const seen = new Set();
        const exact = entries.get(q);
        if (exact) {
          out.push(exact);
          seen.add(exact.path);
        }
        if (q.length >= MIN_PREFIX) {
          const longer = [];
          for (const [k, e] of entries) {
            if (k !== q && k.startsWith(q)) longer.push([k, e]);
          }
          longer.sort((a, b) => (a[0].length - b[0].length) || (a[0] < b[0] ? -1 : 1));
          for (const [, e] of longer) {
            if (!seen.has(e.path)) {
              out.push(e);
              seen.add(e.path);
            }
          }
        }
        return out.slice(0, MAX_SUGGESTIONS).map(e => ({ name: e.name, path: e.path, category: e.category }));
      } catch (err) {
        console.error("Lorebook Mentions: getSuggestions failed", err);
        return [];
      }
    }

    renderSuggestion(s, el) {
      el.createEl("b", { text: s.name });
      el.createEl("span", { text: "  " + s.category, attr: { style: "opacity:0.6;font-size:0.85em" } });
    }

    selectSuggestion(s) {
      try {
        const ctx = this.context;
        if (!ctx || !ctx.editor) return;
        const typed = ctx.query;
        const link = typed === s.name ? "[[" + s.name + "]]" : "[[" + s.name + "|" + typed + "]]";
        ctx.editor.replaceRange(link, ctx.start, ctx.end);
        ctx.editor.setCursor({ line: ctx.start.line, ch: ctx.start.ch + link.length });
      } catch (err) {
        console.error("Lorebook Mentions: selectSuggestion failed", err);
      }
    }
  }

  plugin.registerEditorSuggest(new MentionSuggest(app, plugin));
}
azurMentions.helpers = { findMention, isSkippedContext, inFrontmatter };
return azurMentions;
})();

module.exports = {
  azurMentions,
};

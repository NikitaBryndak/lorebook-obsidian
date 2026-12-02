#!/usr/bin/env node
/*
 * Makes the Lorebook look optional without changing how it renders.
 *
 * styles.css has two parts. The look (fonts, vellum, colours, typography, callouts) sits between
 * the markers [look-start] and [look-end].  The rest belongs to the plugin's own
 * panels and views and always applies.
 *
 * This script prefixes every selector inside the look part with
 *     :where(:root:not(.lorebook-plain))
 * :where() adds no specificity, so the look renders exactly as before. The plugin adds the class
 * `lorebook-plain` to <html> when the look is switched off in the settings; the look then stops
 * applying and Obsidian's own theme shows through. The script is idempotent: selectors that already
 * carry the prefix are left alone. The plugin build applies this automatically.
 *
 *   node scripts/gate-look.js          normalize selectors in styles/chronicle.css
 *   node scripts/gate-look.js --check  check selectors in styles/chronicle.css
 */
const fs = require("fs");
const path = require("path");

const START = "[look-start]";
const END = "[look-end]";
const GATE = ":where(:root:not(.lorebook-plain))";
const SAME = ":where(:not(.lorebook-plain))"; // for rules that target <html> itself

// ---------- a small CSS reader: comments, strings and parentheses are skipped ----------
function skipString(s, i) {
  const q = s[i];
  i++;
  while (i < s.length && s[i] !== q) i += s[i] === "\\" ? 2 : 1;
  return i + 1;
}
function skipComment(s, i) {
  const e = s.indexOf("*/", i + 2);
  return e < 0 ? s.length : e + 2;
}
function skipParens(s, i) {
  let d = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '"' || c === "'") { i = skipString(s, i) - 1; continue; }
    if (c === "(") d++;
    else if (c === ")") { d--; if (d === 0) return i + 1; }
  }
  return s.length;
}
// find the first top-level character from `chars` at or after i; returns -1 when none
function scan(s, i, chars) {
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === "/" && s[i + 1] === "*") { i = skipComment(s, i) - 1; continue; }
    if (c === '"' || c === "'") { i = skipString(s, i) - 1; continue; }
    if (c === "(") { i = skipParens(s, i) - 1; continue; }
    if (chars.includes(c)) return i;
  }
  return -1;
}
function matchBrace(s, open) {
  let d = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "/" && s[i + 1] === "*") { i = skipComment(s, i) - 1; continue; }
    if (c === '"' || c === "'") { i = skipString(s, i) - 1; continue; }
    if (c === "(") { i = skipParens(s, i) - 1; continue; }
    if (c === "{") d++;
    else if (c === "}") { d--; if (d === 0) return i; }
  }
  throw new Error("unbalanced braces");
}

// ---------- selectors ----------
function splitSelectors(sel) {
  const out = [];
  let from = 0;
  for (;;) {
    const i = scan(sel, from, ",");
    if (i < 0) { out.push(sel.slice(from)); break; }
    out.push(sel.slice(from, i));
    from = i + 1;
  }
  return out;
}
// the first compound selector: everything up to the first top-level space or combinator
function firstCompound(sel) {
  const i = scan(sel, 0, " \t\n\r>+~");
  return i < 0 ? sel.length : i;
}
function gateSelector(raw) {
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.match(/\s*$/)[0];
  const sel = raw.trim();
  if (!sel) return raw;
  if (sel.startsWith(GATE) || /^(?:html|:root)[^ ]*:where\(:not\(\.lorebook-plain\)\)/.test(sel)) return raw;
  const end = firstCompound(sel);
  const first = sel.slice(0, end);
  if (/^(?:html|:root)(?![\w-])/.test(first)) {
    // the rule targets <html> itself: add the condition to that same element (before any pseudo-element)
    const pe = first.indexOf("::");
    const at = pe < 0 ? end : pe;
    return lead + sel.slice(0, at) + SAME + sel.slice(at) + trail;
  }
  return lead + GATE + " " + sel + trail;
}

// ---------- walking a block of rules ----------
const RECURSE = /^@(media|supports|container|layer|scope)\b/i;
function gateBlock(css) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    // copy whitespace and comments
    const ws = css.slice(i).match(/^\s+/);
    if (ws) { out += ws[0]; i += ws[0].length; continue; }
    if (css[i] === "/" && css[i + 1] === "*") { const e = skipComment(css, i); out += css.slice(i, e); i = e; continue; }
    const brace = scan(css, i, "{;");
    if (brace < 0) { out += css.slice(i); break; }
    if (css[brace] === ";") { out += css.slice(i, brace + 1); i = brace + 1; continue; } // e.g. @charset
    const prelude = css.slice(i, brace);
    const close = matchBrace(css, brace);
    const body = css.slice(brace + 1, close);
    if (prelude.trim().startsWith("@")) {
      out += prelude + "{" + (RECURSE.test(prelude.trim()) ? gateBlock(body) : body) + "}";
    } else {
      if (scan(body, 0, "{") >= 0) throw new Error("nested rule not supported near: " + prelude.trim().slice(0, 80));
      out += splitSelectors(prelude).map(gateSelector).join(",") + "{" + body + "}";
    }
    i = close + 1;
  }
  return out;
}

function transform(source) {
  const a = source.indexOf(START);
  const b = source.indexOf(END);
  if (a < 0 || b < 0 || b < a) throw new Error("the look markers are missing from styles.css");
  const aEnd = source.indexOf("*/", a) + 2;
  const head = source.slice(0, aEnd);
  const region = source.slice(aEnd, source.lastIndexOf("/*", b));
  const tail = source.slice(source.lastIndexOf("/*", b));
  return head + gateBlock(region) + tail;
}

module.exports = { transform, gateSelector, gateBlock, splitSelectors };

if (require.main === module) {
  const file = path.join(__dirname, "..", "styles", "chronicle.css");
  const eol = (s) => s.replace(/\r\n/g, "\n");
  const before = eol(fs.readFileSync(file, "utf8"));
  const after = transform(before);
  if (process.argv.includes("--check")) {
    if (after !== before) { console.error("styles/chronicle.css has ungated selectors: run node scripts/gate-look.js"); process.exit(1); }
    console.log("styles/chronicle.css: look is gated");
  } else if (after !== before) {
    const crlf = fs.readFileSync(file, "utf8").includes("\r\n");
    fs.writeFileSync(file, crlf ? after.replace(/\n/g, "\r\n") : after);
    console.log("styles/chronicle.css: look gated");
  } else console.log("styles/chronicle.css: already gated");
}

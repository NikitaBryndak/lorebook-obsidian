"use strict";

const { parseYaml } = require("obsidian");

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

function applyFrontmatter(text, edits) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const blocks = [];
  let cur = null;
  for (const line of m[1].split(/\r?\n/)) {
    const match = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#:-][^:]*):(?=\s|$)/.exec(line);
    if (match) {
      const literal = match[0].slice(0, -1).trim();
      const key = /^["']/.test(literal) ? Object.keys(parseYaml(`${literal}: null`) || {})[0] : literal;
      cur = { key, lines: [line] };
      blocks.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    } else {
      blocks.push({ key: null, lines: [line] });
    }
  }
  const done = new Set();
  const kept = [];
  for (const b of blocks) {
    if (b.key !== null && Object.prototype.hasOwnProperty.call(edits, b.key)) {
      done.add(b.key);
      let end = b.lines.length;
      while (end > 1 && (/^\s*$/.test(b.lines[end - 1]) || /^#/.test(b.lines[end - 1]))) end--;
      const lines = [...(edits[b.key] || []), ...b.lines.slice(end)];
      if (lines.length) kept.push({ key: edits[b.key] ? b.key : null, lines });
    } else {
      kept.push(b);
    }
  }
  // A key the note does not have yet goes before the bookkeeping keys
  // (cover_image, complete, created, updated), not after them.
  const tail = ["cover_image", "complete", "created", "updated"];
  for (const [key, lines] of Object.entries(edits)) {
    if (done.has(key) || !lines) continue;
    const at = kept.findIndex((b) => b.key !== null && tail.includes(b.key));
    if (at < 0 || tail.includes(key)) kept.push({ key, lines });
    else kept.splice(at, 0, { key, lines });
  }
  const out = [];
  for (const b of kept) out.push(...b.lines);
  return "---" + eol + out.join(eol) + eol + "---" + m[2] + text.slice(m[0].length);
}

// Registers the guided entry and template commands and the new-entry ribbon icon.

module.exports = {
  applyFrontmatter,
  readFrontmatter,
};

"use strict";

let AZUR_COVER_SYNC = true;
const setCoverSync = (enabled) => { AZUR_COVER_SYNC = enabled; };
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

module.exports = {
  COVER_IMAGE_RE,
  COVER_WIDTH,
  coverName,
  setCoverSync,
  syncCover,
};

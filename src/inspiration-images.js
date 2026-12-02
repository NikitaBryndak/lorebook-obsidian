"use strict";

// Match only legacy galleries whose contents still have the generated format.
const GENERATED_GALLERY = /^<!-- lorebook:inspiration:start -->\r?\n## Inspiration\r?\n(?:\r?\n(?:\*(?:Years \d+-\d+|From year \d+|Until year \d+)\*\r?\n\r?\n)?!\[\[(?:(?!\]\])[^\r\n])+\]\]\r?\n)+<!-- lorebook:inspiration:end -->(?:\r?\n(?:\r?\n)?|$)/gm;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm;

function removeGeneratedInspiration(text) {
  if (!text.includes("<!-- lorebook:inspiration:start -->")) return text;
  const header = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[0] || "";
  const body = text.slice(header.length);
  const fences = body.matchAll(FENCE_LINE);
  let next = fences.next(), fence = "";
  let kept = header, start = 0;

  for (const gallery of body.matchAll(GENERATED_GALLERY)) {
    while (!next.done && next.value.index < gallery.index) {
      const [, marker, rest] = next.value;
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && !rest.trim()) fence = "";
      next = fences.next();
    }
    if (fence) continue;
    kept += body.slice(start, gallery.index);
    start = gallery.index + gallery[0].length;
  }
  return kept + body.slice(start);
}

module.exports = { removeGeneratedInspiration };

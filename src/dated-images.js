"use strict";

// One quoted list item per image keeps the property editable and preserves overlapping ranges.
function parseDatedImages(value) {
  return (Array.isArray(value) ? value : []).flatMap((raw) => {
    const match = /^(\d{3,4})?\.\.(\d{3,4})?\s+(.+)$/.exec(String(raw));
    if (!match) return [];
    const from = match[1] ? Number(match[1]) : null, to = match[2] ? Number(match[2]) : null;
    if (from !== null && to !== null && from > to) return [];
    return [{ from, to, image: match[3] }];
  });
}

function datedImagesForYear(value, year) {
  if (year === null || year === undefined) return [];
  return parseDatedImages(value).filter(({ from, to }) =>
    (from === null || from <= year) && (to === null || to >= year));
}

module.exports = { parseDatedImages, datedImagesForYear };

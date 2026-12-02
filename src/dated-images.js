"use strict";

// One quoted list item per image keeps the property editable and preserves overlapping ranges.
function parseDatedImages(value) {
  return (Array.isArray(value) ? value : []).flatMap((raw) => {
    const match = /^(\d{3,4})?\.\.(\d{3,4})?\s+([\s\S]+)$/.exec(String(raw));
    if (!match) return [];
    const from = match[1] ? Number(match[1]) : null, to = match[2] ? Number(match[2]) : null;
    if (from !== null && to !== null && from > to) return [];
    // A description follows a wikilink, so older bare paths with spaces still read as image paths.
    const link = /^(\[\[[^\r\n]+?\]\])(?:[ \t]+([\s\S]*))?$/.exec(match[3]);
    return [{ from, to, image: link ? link[1] : match[3], description: link?.[2]?.trim() || "" }];
  });
}

function datedImageLine({ from, to, image, description = "" }) {
  const year = (value) => value === null ? "" : String(value).padStart(4, "0");
  const link = image.startsWith("[[") ? image : "[[" + image + "]]";
  const note = description.trim();
  return year(from) + ".." + year(to) + " " + link + (note ? " " + note : "");
}

function datedImagesForYear(value, year) {
  if (year === null || year === undefined) return [];
  return parseDatedImages(value).filter(({ from, to }) =>
    (from === null || from <= year) && (to === null || to >= year));
}

module.exports = { parseDatedImages, datedImageLine, datedImagesForYear };

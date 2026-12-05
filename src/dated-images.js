"use strict";

const { azurLoreDate, LORE_DATE_TOKEN, loreDateValue, loreDateValueText, loreRangeEnd, loreRangeOverlaps, loreRangeStart } = require("./calendar");

const IMAGE_RANGE_RE = new RegExp(String.raw`^(${LORE_DATE_TOKEN})?\.\.(${LORE_DATE_TOKEN})?\s+([\s\S]+)$`);

// One quoted list item per image keeps the property editable and preserves overlapping ranges.
function parseDatedImages(value) {
  return [].concat(value ?? []).flatMap((raw) => {
    const match = IMAGE_RANGE_RE.exec(String(raw).trim());
    if (!match) return [];
    const from = loreDateValue(match[1]), to = loreDateValue(match[2]);
    if ((match[1] && from === null) || (match[2] && to === null) || loreRangeEnd(to) < loreRangeStart(from)) return [];
    // A description follows a wikilink, so older bare paths with spaces still read as image paths.
    const link = /^(\[\[[^\r\n]+?\]\])(?:[ \t]+([\s\S]*))?$/.exec(match[3]);
    return [{ from, to, image: link ? link[1] : match[3], description: link?.[2]?.trim() || "" }];
  });
}

function datedImageLine({ from, to, image, description = "" }) {
  const link = image.startsWith("[[") ? image : "[[" + image + "]]";
  const note = description.trim();
  return loreDateValueText(from) + ".." + loreDateValueText(to) + " " + link + (note ? " " + note : "");
}

function datedImagesForYear(value, year) {
  if (!azurLoreDate(year)) return [];
  return parseDatedImages(value).filter((period) => loreRangeOverlaps(period, year));
}

module.exports = { parseDatedImages, datedImageLine, datedImagesForYear };

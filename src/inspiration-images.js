"use strict";

const { parseDatedImages } = require("./dated-images");

function inspirationBlock(text, value) {
  const images = parseDatedImages(value);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const block = images.length ? [
    "<!-- lorebook:inspiration:start -->",
    "## Inspiration",
    ...images.flatMap(({ image, from, to }) => {
      const when = from !== null && to !== null ? "Years " + from + "–" + to :
        from !== null ? "From year " + from : to !== null ? "Until year " + to : "";
      const path = String(image).replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0];
      return ["", ...(when ? ["*" + when + "*", ""] : []), "![[" + path + "]]"];
    }),
    "<!-- lorebook:inspiration:end -->",
  ].join(eol) : "";
  const pattern = /<!-- lorebook:inspiration:start -->[\s\S]*?<!-- lorebook:inspiration:end -->/;
  if (pattern.test(text)) return text.replace(pattern, () => block);
  if (!block) return text;
  const record = /^> \[!azur-auto\][^\r\n]*/m.exec(text);
  if (record) return text.slice(0, record.index).replace(/\s*$/, "") + eol + eol + block + eol + eol + text.slice(record.index);
  return text.replace(/\s*$/, "") + eol + eol + block + eol;
}

module.exports = { inspirationBlock };

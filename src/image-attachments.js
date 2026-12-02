"use strict";

const { azurUsedTargets } = require("./privacy-model");

// Read the saved files so a late metadata-cache update cannot hide a new reference
// or report a reference that the editor has just removed.
async function trashUnusedImages(app, images) {
  const { vault, metadataCache } = app;
  const candidates = new Set(images);
  let kept = 0, failed = 0, trashed = 0;
  const keep = (file) => { candidates.delete(file); kept++; };
  try {
    const sources = vault.getFiles().filter((file) => /^(?:md|canvas|base)$/i.test(file.extension));
    for (const source of sources) {
      if (!candidates.size) break;
      const text = await vault.read(source);
      const lower = text.toLowerCase();
      // Bare filenames can also be references, such as a cover_image property or a Canvas file node.
      for (const file of candidates) {
        const name = file.name.toLowerCase();
        if (lower.includes(name) || lower.includes(encodeURIComponent(name).toLowerCase())) keep(file);
      }
      if (!candidates.size) break;
      for (const { target } of azurUsedTargets(text)) {
        const file = metadataCache.getFirstLinkpathDest(target, source.path);
        if (candidates.has(file)) keep(file);
      }
    }
  } catch (error) {
    console.error("Lorebook: could not check image references", error);
    return { kept, failed: candidates.size, trashed };
  }

  for (const file of candidates) {
    if (vault.getAbstractFileByPath(file.path) !== file) continue;
    try {
      await vault.trash(file, false);
      trashed++;
    } catch (error) {
      failed++;
      console.error("Lorebook: could not trash image", file.path, error);
    }
  }
  return { kept, failed, trashed };
}

module.exports = { trashUnusedImages };

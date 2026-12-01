"use strict";

// ---------- Portrait focus: where the face is in a picture ----------
// A square crop of a portrait (family tree cards, relations medallions, covers)
// should sit on the face, not on the middle of the picture. The focus is a point
// in percent of the picture's width and height.
//   1. A manual point wins: the `cover_focus` property, "48% 22%", set in the
//      Edit entry form by clicking on the picture.
//   2. Otherwise a quick attention search finds the likely face (edges, skin tones
//      and a bias toward the upper middle). It is computed once per picture and
//      remembered.
//   3. Until then, a sensible default: faces sit high in tall pictures.
// Display only: nothing here writes to a note.

function azurParseFocus(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) value = value.join(" ");
  if (typeof value === "object") value = [value.x, value.y, value.z === undefined ? "" : value.z * 100].join(" ");
  // "48% 22%" is the point; an optional third value, "200%", is how close the crop is (100% fits the picture)
  const m = String(value).match(/(-?\d+(?:\.\d+)?)\s*%?\s*[ ,;]\s*(-?\d+(?:\.\d+)?)%?(?:\s*[ ,;]\s*(\d+(?:\.\d+)?)\s*%?)?/);
  if (!m) return null;
  const clamp = (n) => Math.max(0, Math.min(100, Number(n)));
  const z = m[3] === undefined ? 1 : Math.max(1, Math.min(4, Number(m[3]) / 100));
  return { x: clamp(m[1]), y: clamp(m[2]), z };
}

function azurFormatFocus(f) {
  const z = f && f.z > 1.004 ? " " + Math.round(Math.min(4, f.z) * 100) + "%" : "";
  return Math.round(f.x) + "% " + Math.round(f.y) + "%" + z;
}

// A guess from the picture's proportions alone.
function azurDefaultFocus(w, h) {
  if (!(w > 0 && h > 0)) return { x: 50, y: 30 };
  const r = w / h;
  if (r < 0.85) return { x: 50, y: 22 };   // tall: head and shoulders are near the top
  if (r > 1.25) return { x: 50, y: 38 };   // wide: a face is usually mid-height
  return { x: 50, y: 32 };
}

// Finds the likely face in a small RGBA sample (data, width, height).
// Score per cell: local contrast + a skin-tone bonus, weighted by a prior that
// prefers the upper middle, then smoothed; the best cell wins.
function azurSaliencyFocus(data, w, h) {
  if (!(w > 2 && h > 2)) return { x: 50, y: 30 };
  const lum = new Float32Array(w * h), skin = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4] / 255, g = data[i * 4 + 1] / 255, b = data[i * 4 + 2] / 255;
    const a = data[i * 4 + 3] / 255;
    lum[i] = (0.299 * r + 0.587 * g + 0.114 * b) * a;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx === 0 ? 0 : (mx - mn) / mx;
    // skin: red leads, green above blue, moderate saturation, not too dark
    skin[i] = a > 0.5 && r > g && g > b * 0.9 && r - b > 0.06 && sat > 0.12 && sat < 0.65 && mx > 0.35 ? 1 : 0;
  }
  const score = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = lum[i + 1] - lum[i - 1], gy = lum[i + w] - lum[i - w];
      const edge = Math.sqrt(gx * gx + gy * gy);
      const dx = (x / w - 0.5) / 0.32, dy = (y / h - 0.36) / 0.3;
      const prior = Math.exp(-0.5 * (dx * dx + dy * dy));
      score[i] = (edge * 1.6 + skin[i] * 0.55) * (0.25 + prior);
    }
  }
  // box blur twice so a single sharp edge cannot win
  const blur = (src) => {
    const out = new Float32Array(w * h), R = Math.max(2, Math.round(Math.min(w, h) / 8));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, n = 0;
        for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++) {
          for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) { s += src[yy * w + xx]; n++; }
        }
        out[y * w + x] = s / n;
      }
    }
    return out;
  };
  const sm = blur(blur(score));
  let best = -1, bx = w / 2, by = h * 0.3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (sm[y * w + x] > best) { best = sm[y * w + x]; bx = x; by = y; }
  return { x: Math.round(((bx + 0.5) / w) * 100), y: Math.round(((by + 0.5) / h) * 100) };
}

// Where to place a picture of natW x natH so that it covers a boxW x boxH square
// and the focus point sits as near the middle of the box as the edges allow.
// Returns the image rectangle (x, y, w, h) inside the box.
function azurCropBox(natW, natH, boxW, boxH, focus) {
  const f = focus || { x: 50, y: 50 };
  const s = Math.max(boxW / natW, boxH / natH) * Math.max(1, Math.min(4, f.z || 1));   // z: zoom in beyond the fit
  const w = natW * s, h = natH * s;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const x = clamp(boxW / 2 - (f.x / 100) * w, boxW - w, 0);
  const y = clamp(boxH / 2 - (f.y / 100) * h, boxH - h, 0);
  return { x, y, w, h };
}

function azurFocusSetup(plugin) {
  const app = plugin.app;
  const sizes = new Map();     // path -> {w, h}
  const auto = new Map();      // path -> {x, y} (this session)
  const pending = new Map();   // path -> promise
  const listeners = new Set();
  const stamp = (file) => (file && file.stat ? file.stat.mtime : 0);
  const cacheKey = (file) => file.path;

  function stored(file) {
    const c = plugin.settings && plugin.settings.focusCache && plugin.settings.focusCache[cacheKey(file)];
    return c && c.mtime === stamp(file) ? { x: c.x, y: c.y, w: c.w, h: c.h } : null;
  }

  function imageFileFor(fm, sourcePath) {
    const raw = fm && fm.cover_image;
    if (!raw) return null;
    const name = String(Array.isArray(raw) ? raw[0] : raw).replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
    if (!name) return null;
    return app.metadataCache.getFirstLinkpathDest(name, sourcePath || "") || null;
  }

  async function measure(file) {
    const key = cacheKey(file);
    if (sizes.has(key)) return sizes.get(key);
    const buf = await app.vault.readBinary(file);
    const blob = new Blob([buf]);
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = url;
      });
      const natW = img.naturalWidth, natH = img.naturalHeight;
      const SAMPLE = 56, sc = SAMPLE / Math.max(natW, natH);
      const cw = Math.max(3, Math.round(natW * sc)), ch = Math.max(3, Math.round(natH * sc));
      const canvas = document.createElement("canvas");
      canvas.width = cw; canvas.height = ch;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, cw, ch);
      const px = ctx.getImageData(0, 0, cw, ch).data;
      const found = azurSaliencyFocus(px, cw, ch);
      const entry = { w: natW, h: natH, focus: found };
      sizes.set(key, { w: natW, h: natH });
      auto.set(key, found);
      if (plugin.settings) {
        plugin.settings.focusCache = plugin.settings.focusCache || {};
        plugin.settings.focusCache[key] = { mtime: stamp(file), x: found.x, y: found.y, w: natW, h: natH };
        if (plugin.saveSettings) plugin.saveSettings();
      }
      return entry;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const api = {
    // Sync: the manual point, else a remembered detection, else a default.
    get(fm, sourcePath) {
      const manual = azurParseFocus(fm && fm.cover_focus);
      if (manual) return manual;
      const file = imageFileFor(fm, sourcePath);
      if (file) {
        const hit = auto.get(cacheKey(file)) || stored(file);
        if (hit) return { x: hit.x, y: hit.y };
        const size = sizes.get(cacheKey(file));
        if (size) return azurDefaultFocus(size.w, size.h);
      }
      return azurDefaultFocus(0, 0);
    },
    // Natural size when known (from this session or the cache), else null.
    size(fm, sourcePath) {
      const file = imageFileFor(fm, sourcePath);
      if (!file) return null;
      const s = sizes.get(cacheKey(file)) || stored(file);
      return s && s.w ? { w: s.w, h: s.h } : null;
    },
    // Async: measure the picture and detect the face once; calls the listeners
    // when something new is known so views can draw again.
    ensure(fm, sourcePath) {
      const file = imageFileFor(fm, sourcePath);
      if (!file) return Promise.resolve(api.get(fm, sourcePath));
      const key = cacheKey(file);
      const have = stored(file);
      if (have && !sizes.has(key)) { sizes.set(key, { w: have.w, h: have.h }); auto.set(key, { x: have.x, y: have.y }); }
      if (sizes.has(key) && auto.has(key)) return Promise.resolve(api.get(fm, sourcePath));
      if (pending.has(key)) return pending.get(key);
      const p = measure(file)
        .then(() => { listeners.forEach((cb) => { try { cb(key); } catch (e) { console.error("Azur focus listener", e); } }); return api.get(fm, sourcePath); })
        .catch((e) => { console.error("Azur: could not find the face in " + file.path, e); sizes.set(key, { w: 0, h: 0 }); return azurDefaultFocus(0, 0); })
        .finally(() => pending.delete(key));
      pending.set(key, p);
      return p;
    },
    // Run the detection on a file regardless of the cache (for the form's "Find face" button).
    async detect(file) {
      sizes.delete(cacheKey(file)); auto.delete(cacheKey(file));
      const r = await measure(file);
      return r.focus;
    },
    crop: azurCropBox,
    format: azurFormatFocus,
    parse: azurParseFocus,
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    imageFileFor,
  };
  plugin.azurFocus = api;
  plugin.register(() => { listeners.clear(); delete plugin.azurFocus; });
}

module.exports = {
  azurCropBox,
  azurFocusSetup,
  azurFormatFocus,
  azurParseFocus,
};

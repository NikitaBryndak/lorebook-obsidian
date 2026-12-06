"use strict";

const { CFG } = require("./config");
const { azurRelations } = require("./relations-wheel");
const { azurFmVisible, azurHideSecretsFor, azurRewriteLinks } = require("./privacy-model");
const { azurWorldGraph } = require("./world-graph");
const { azurIsEntryFm, azurIsItemCategory, azurOutputFolder, azurScope } = require("./world-scope");

// ---------- Folio: one entry as an illuminated page, saved as a picture ----------
// Draws the open entry on a single page (A-series proportions): the name in a double frame, the portrait cropped
// on the face, a few facts, the Argumentum with a drop cap, the ties in the relation colours, and a square seal.
// The page uses the colours and typefaces of the look, so it follows the theme and light or dark mode. The
// picture is written as a new PNG into a Folios folder under your pictures folder (06 - FILES by default; or the entry's own excluded folder, so demo folios
// stay in the demo) and copied to the clipboard; no note is changed.
const azurFolio = (function () {
"use strict";

const PAGE = { w: 1240, h: 1754, portrait: 430 };
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);

// [folio-pure-start]
// Link markup and emphasis out of a line of text: "[[Shah|the Ghost]]" -> "the Ghost".
function plainText(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]*)\]\]/g, (m, a) => a.split("#")[0].split("/").pop())
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Greedy word wrap. widthOf(lineIndex) is the room for that line; measure(text) its width.
function wrapLines(text, widthOf, measure) {
  const lines = [];
  let cur = "";
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    const next = cur ? cur + " " + w : w;
    if (cur && measure(next) > widthOf(lines.length)) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// At most `max` lines; the last one ends in an ellipsis and still fits.
function clampLines(lines, max, widthOf, measure) {
  if (lines.length <= max) return lines;
  const out = lines.slice(0, max);
  let last = out[max - 1].replace(/[\s.,;:!?-]+$/, "");
  while (last && measure(last + "…") > widthOf(max - 1)) last = last.slice(0, -1).replace(/[\s.,;:!?-]+$/, "");
  out[max - 1] = last + "…";
  return out;
}

const FACTS = [
  ["Species", "species"], ["Role", "role"], ["Status", "status"], ["Threat", "threat_level"], ["Faction type", "faction_type"],
  ["Era", "era"], ["Member of", "members"], ["Part of", "part_of"], ["Governed by", "governing_faction"], ["Population", "population"],
  ["Places", "associated_locations"], ["Owner", "owners"],
];
function folioFacts(fm, max, clean = plainText) {
  const out = [];
  for (const [label, key] of FACTS) {
    if (key === "owners" && !azurIsItemCategory(fm?.category)) continue;
    const v = flat(fm && fm[key]).map(clean).filter((x) => x && x !== "[]");
    if (v.length) out.push([label, v.join(", ")]);
    if (out.length >= (max || 7)) break;
  }
  return out;
}

// "b. 0234, d. 0291" for a person, "0234 to 0291" for anything else
function folioDates(fm, category) {
  const y = (v) => { const x = flat(v)[0]; const m = x ? /^\s*(\d{3,4})/.exec(x) : null; return m ? m[1].padStart(4, "0") : ""; };
  const s = y(fm && fm.start), e = y(fm && fm.end);
  if (!s && !e) return "";
  if (/^character$/i.test(category || "")) return [s && "b. " + s, e && "d. " + e].filter(Boolean).join(", ");
  return s && e ? s + " to " + e : s ? "from " + s : "until " + e;
}

// The ties grouped by kind, in order of strength: [{ kind, names: [...], more }]
function folioTies(adj, names, order, maxKinds, maxNames) {
  const by = new Map();
  for (const { kind, name } of adj) { if (!by.has(kind)) by.set(kind, []); by.get(kind).push(name); }
  const kinds = Array.from(by.keys()).sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)));
  return kinds.slice(0, maxKinds || 6).map((kind) => {
    const list = by.get(kind).slice().sort((a, b) => a.localeCompare(b));
    return { kind, label: (names && names[kind]) || kind, names: list.slice(0, maxNames || 8), more: Math.max(0, list.length - (maxNames || 8)) };
  });
}

// model: { name, category, dates, facts, summary, ties, world }; pal: colours; fonts: { display, label, body, title };
// portrait: { bitmap, crop: { x, y, w, h } } or null. Draws the whole page on ctx and returns what it left out.
function drawFolio(ctx, m, pal, fonts, portrait, size) {
  const W = size.w, H = size.h, M = 76;
  const measure = (t) => ctx.measureText(t).width;
  const font = (px, fam) => px + "px " + fam;
  const spaced = (px) => { if ("letterSpacing" in ctx) ctx.letterSpacing = px + "px"; };
  const text = (t, x, y, f, colour, align, track) => { ctx.font = f; ctx.fillStyle = colour; ctx.textAlign = align || "left"; ctx.textBaseline = "alphabetic"; spaced(track || 0); ctx.fillText(t, x, y); spaced(0); };
  const left = { clipped: [] };

  // the page and its two frames, with a square at each corner
  // pal.look is "atlas" or "museum" in those looks of v2 and anything else (or nothing) elsewhere: Atlas rounds the corner marks and the seal,
  // Museum keeps one hairline frame, no corner marks and an open seal; every other look keeps the double frame and the squares.
  const look = pal.look === "atlas" || pal.look === "museum" ? pal.look : "";
  ctx.fillStyle = pal.paper; ctx.fillRect(0, 0, W, H);
  if (look === "museum") {
    ctx.strokeStyle = pal.gold; ctx.lineWidth = 2; ctx.strokeRect(40, 40, W - 80, H - 80);
  } else {
    ctx.strokeStyle = pal.gold; ctx.lineWidth = 4; ctx.strokeRect(34, 34, W - 68, H - 68);
    ctx.strokeStyle = pal.rubric; ctx.lineWidth = 1.5; ctx.strokeRect(50, 50, W - 100, H - 100);
    ctx.fillStyle = pal.rubric;
    for (const [x, y] of [[34, 34], [W - 34, 34], [34, H - 34], [W - 34, H - 34]]) {
      if (look === "atlas") { ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fill(); } else ctx.fillRect(x - 9, y - 9, 18, 18);
    }
  }

  // the heading
  const kicker = String(m.category || "Entry");
  text(pal.labelCase === "none" ? kicker : kicker.toUpperCase(), W / 2, 150, font(26, fonts.label), pal.muted, "center", pal.labelCase === "none" ? 3 : 7);
  let px = 96;
  ctx.font = font(px, fonts.display);
  while (px > 44 && measure(m.name) > W - 2 * M - 40) { px -= 4; ctx.font = font(px, fonts.display); }
  text(m.name, W / 2, 262, font(px, fonts.display), pal.rubric, "center");
  if (m.dates) text(m.dates, W / 2, 316, font(32, fonts.label), pal.muted, "center", 2);
  const ry = 360;
  ctx.strokeStyle = pal.gold; ctx.lineWidth = 2;
  if (look === "museum") { ctx.beginPath(); ctx.moveTo(M + 90, ry); ctx.lineTo(W - M - 90, ry); ctx.stroke(); } else {
    ctx.beginPath(); ctx.moveTo(M + 90, ry); ctx.lineTo(W / 2 - 24, ry); ctx.moveTo(W / 2 + 24, ry); ctx.lineTo(W - M - 90, ry); ctx.stroke();
    ctx.save(); ctx.translate(W / 2, ry); ctx.rotate(Math.PI / 4); ctx.fillStyle = pal.rubric; ctx.fillRect(-9, -9, 18, 18); ctx.restore();
  }

  // the portrait in a gilt frame
  const bx = M, by = 410, bs = PAGE.portrait;
  ctx.fillStyle = pal.gold; ctx.fillRect(bx - 12, by - 12, bs + 24, bs + 24);
  ctx.fillStyle = pal.paper; ctx.fillRect(bx - 5, by - 5, bs + 10, bs + 10);
  ctx.save(); ctx.beginPath(); ctx.rect(bx, by, bs, bs); ctx.clip();
  if (portrait && portrait.bitmap) {
    ctx.drawImage(portrait.bitmap, bx + portrait.crop.x, by + portrait.crop.y, portrait.crop.w, portrait.crop.h);
  } else {
    ctx.fillStyle = pal.card; ctx.fillRect(bx, by, bs, bs);
    text((m.name.trim()[0] || "?").toUpperCase(), bx + bs / 2, by + bs * 0.68, font(300, fonts.title), pal.gold, "center");
  }
  ctx.restore();
  ctx.strokeStyle = pal.rubric; ctx.lineWidth = 2; ctx.strokeRect(bx, by, bs, bs);

  // the facts beside it
  const fx = bx + bs + 64, fw = W - M - fx;
  let fy = by + 26;
  for (const [label, value] of m.facts) {
    ctx.font = font(32, fonts.body);
    const lines = clampLines(wrapLines(value, () => fw, measure), 2, () => fw, measure);
    const need = 26 + lines.length * 38 + 16;
    if (fy + need - 16 > by + bs) { left.clipped.push(label); continue; }
    text(label, fx, fy, font(22, fonts.label), pal.muted, "left", 2);
    lines.forEach((l, i) => text(l, fx, fy + 34 + i * 38, font(32, fonts.body), pal.ink));
    fy += need;
    ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(fx, fy - 20); ctx.lineTo(fx + fw, fy - 20); ctx.stroke();
  }

  // the Argumentum, with a drop cap
  let y = by + bs + 96;
  text("Argumentum", M, y, font(40, fonts.display), pal.rubric);
  ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(M, y + 18); ctx.lineTo(W - M, y + 18); ctx.stroke();
  y += 82;
  const footer = H - 262;
  const body = String(m.summary || "").trim();
  if (body) {
    const cap = body[0], rest = body.slice(1), capW = 128, lh = 54;
    ctx.font = font(36, fonts.body);
    const widthOf = (i) => (i < 3 ? W - 2 * M - capW : W - 2 * M);
    const tiesNeed = m.ties.length ? 70 + m.ties.length * 50 : 0;
    const room = Math.max(3, Math.min(9, Math.floor((footer - tiesNeed - 30 - y) / lh)));
    const lines = clampLines(wrapLines(rest, widthOf, measure), room, widthOf, measure);
    text(cap, M - 4, y + 2 * lh + 6, font(150, fonts.title), pal.rubric);
    ctx.font = font(36, fonts.body);
    lines.forEach((l, i) => text(l, M + (i < 3 ? capW : 0), y + i * lh, font(36, fonts.body), pal.ink));
    y += Math.max(lines.length, 3) * lh + 36;
  } else {
    text("Nothing has been written here yet.", M, y, font(34, fonts.body), pal.muted);
    y += 80;
  }

  // the ties, one row per kind
  if (m.ties.length && y < footer - 140) {
    text("Ties", M, y, font(40, fonts.display), pal.rubric);
    ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(M, y + 18); ctx.lineTo(W - M, y + 18); ctx.stroke();
    y += 76;
    const nx = M + 330, nw = W - M - nx;
    for (const t of m.ties) {
      ctx.font = font(32, fonts.body);
      const names = t.names.join(", ") + (t.more ? " and " + t.more + " more" : "");
      const lines = clampLines(wrapLines(names, () => nw, measure), 2, () => nw, measure);
      const need = Math.max(1, lines.length) * 44 + 14;
      if (y + need - 14 > footer) { left.clipped.push(t.label); continue; }
      ctx.fillStyle = pal.kinds[t.kind] || pal.gold; ctx.fillRect(M, y - 21, 46, 9);
      text(t.label, M + 66, y, font(30, fonts.label), pal.ink);
      lines.forEach((l, i) => text(l, nx, y + i * 44, font(32, fonts.body), pal.ink));
      y += need;
    }
  }

  // the foot: a square seal, the plugin's name, the world
  const sy = H - 214, ss = 110;
  ctx.strokeStyle = pal.hair; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(M, sy - 22); ctx.lineTo(W - M, sy - 22); ctx.stroke();
  const initial = (m.name.trim()[0] || "?").toUpperCase();
  if (look === "museum") {
    ctx.strokeStyle = pal.rubric; ctx.lineWidth = 3; ctx.strokeRect(W / 2 - ss / 2, sy, ss, ss);
    text(initial, W / 2, sy + ss * 0.7, font(66, fonts.title), pal.rubric, "center");
  } else if (look === "atlas") {
    ctx.fillStyle = pal.rubric; ctx.beginPath(); ctx.arc(W / 2, sy + ss / 2, ss / 2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = pal.paper; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(W / 2, sy + ss / 2, ss / 2 - 9, 0, Math.PI * 2); ctx.stroke();
    text(initial, W / 2, sy + ss * 0.7, font(66, fonts.title), pal.paper, "center");
  } else {
    ctx.fillStyle = pal.rubric; ctx.fillRect(W / 2 - ss / 2, sy, ss, ss);
    ctx.strokeStyle = pal.paper; ctx.lineWidth = 2; ctx.strokeRect(W / 2 - ss / 2 + 9, sy + 9, ss - 18, ss - 18);
    text(initial, W / 2, sy + ss * 0.7, font(66, fonts.title), pal.paper, "center");
  }
  text("Lorebook folio", M, sy + ss / 2 + 10, font(26, fonts.label), pal.muted, "left", 3);
  if (m.world) text(m.world, W - M, sy + ss / 2 + 10, font(26, fonts.label), pal.muted, "right", 3);
  return left;
}
// [folio-pure-end]

function azurFolioSetup(plugin) {
  const obsidian = require("obsidian");
  const { TFile, Notice } = obsidian;
  const app = plugin.app;
  const fmOf = (f) => { const c = app.metadataCache.getFileCache(f); return (c && c.frontmatter) || null; };
  const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml" };

  // a CSS colour (a variable, or the colour of a relation kind) as the browser computes it
  function colourOf(css, cls) {
    const probe = document.createElement("span");
    if (cls) probe.className = cls;
    probe.style.color = css;
    probe.style.position = "absolute"; probe.style.visibility = "hidden";
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c || "#000";
  }
  function palette() {
    const v = (name, fallback) => colourOf("var(" + name + ", " + fallback + ")");
    const kinds = {};
    for (const k of azurRelations.helpers.radioKinds) kinds[k.id] = colourOf("var(--azr-c)", "azur-relations-k-" + k.id);
    const root = document.documentElement && document.documentElement.classList, body = document.body.classList;
    const v2 = !!(root && root.contains("lorebook-v2"));
    const look = v2 ? (body.contains("lb2-atlas") ? "atlas" : body.contains("lb2-museum") ? "museum" : "chronicle") : "";
    const labelCase = v2 ? (getComputedStyle(document.body).getPropertyValue("--lb2-label-case") || "").trim() : "";
    return { look, labelCase, paper: v("--az-paper", "#eedfb4"), card: v("--az-card", "#f6ecd0"), ink: v("--az-ink", "#2a1e14"), muted: v("--az-muted", "#6b5a45"), rubric: v("--az-rubric", "#a02616"), gold: v("--az-gold", "#b8913a"), hair: v("--az-hair", "#cdb88a"), kinds };
  }
  function fontStacks() {
    const cs = getComputedStyle(document.body);
    const f = (name, fallback) => (cs.getPropertyValue(name) || "").trim() || fallback;
    return { display: f("--az-display", "serif"), label: f("--az-label", "serif"), body: f("--az-body", "serif"), title: f("--az-ustav", f("--az-display", "serif")) };
  }

  // the cover, read from the vault (so the canvas stays clean) and cropped round the face
  async function loadPortrait(fm, path, size) {
    const cover = flat(fm.cover_image)[0];
    const dest = cover ? app.metadataCache.getFirstLinkpathDest(azurWorldGraph.helpers.targetOf(cover), path) : null;
    if (!dest) return null;
    try {
      const buf = await app.vault.readBinary(dest);
      const bitmap = await createImageBitmap(new Blob([buf], { type: MIME[String(dest.extension).toLowerCase()] || "image/png" }));
      const af = plugin.azurFocus;
      let crop = null;
      try { if (af && af.crop) crop = af.crop(bitmap.width, bitmap.height, size, size, af.get(fm, path)); } catch (e) { crop = null; }
      if (!crop) { const k = Math.max(size / bitmap.width, size / bitmap.height); crop = { w: bitmap.width * k, h: bitmap.height * k, x: (size - bitmap.width * k) / 2, y: 0 }; }
      return { bitmap, crop };
    } catch (e) { console.error("Lorebook folio: could not read the picture", e); return null; }
  }

  function tiesOf(file) {
    const inScope = azurScope(plugin.settings, file.path), entries = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = fmOf(f);
      if (azurIsEntryFm(fm)) entries.push({ path: f.path, name: f.basename, category: flat(fm.category)[0] || "", type: String(fm.type || ""), fm });
    }
    const W = azurWorldGraph.helpers;
    const g = W.buildWorldGraph(entries, (t, s) => { const d = app.metadataCache.getFirstLinkpathDest(t, s); return d ? d.path : undefined; });
    return (g.adj.get(file.path) || []).map((x) => ({ kind: x.edge.kind, name: g.nodes.get(x.to).name }));
  }

  function folderFor(path) {
    const ex = (Array.isArray(plugin.settings.excludedFolders) ? plugin.settings.excludedFolders : []).filter(Boolean).map((p) => String(p).replace(/\/+$/, ""));
    return ex.find((p) => path.startsWith(p + "/")) || azurOutputFolder(plugin.settings, "folioFolder", "Folios");
  }

  async function make(file) {
    const fm = file instanceof TFile && file.extension === "md" ? fmOf(file) : null;
    if (!azurIsEntryFm(fm) || !azurFmVisible(fm)) { new Notice("Open a visible Lorebook entry first."); return null; }
    const notice = new Notice("Drawing the folio of " + file.basename + "…", 0);
    try {
      const md = await app.vault.cachedRead(file);
      const cleanLinks = (text) => azurRewriteLinks(text, (target) => {
        const linked = app.metadataCache.getFirstLinkpathDest(target, file.path);
        return !linked || linked.extension !== "md" || azurFmVisible(fmOf(linked));
      }, () => "").text;
      const category = flat(fm.category)[0] || String(fm.type || "");
      const kindNames = {};
      for (const k of azurRelations.helpers.radioKinds) kindNames[k.id] = k.label;
      const summary = plainText(cleanLinks(azurRelations.helpers.extractSummary(azurHideSecretsFor(md, fm)) || ""));
      const facts = folioFacts(fm, 7, (field) => plainText(cleanLinks(field)));
      const model = {
        name: file.basename, category, dates: folioDates(fm, category), facts, summary,
        ties: folioTies(tiesOf(file), kindNames, azurWorldGraph.helpers.KIND_PRIORITY, 6, 8),
        world: (CFG.worldName || "").trim() || app.vault.getName(),
      };
      const pal = palette(), fonts = fontStacks();
      const sample = model.name + model.category + model.summary;
      if (document.fonts && document.fonts.load) {
        await Promise.all([["40px", fonts.display], ["26px", fonts.label], ["36px", fonts.body], ["150px", fonts.title]].map(([px, fam]) => document.fonts.load(px + " " + fam, sample).catch(() => null)));
      }
      const portrait = await loadPortrait(fm, file.path, PAGE.portrait);
      const canvas = document.createElement("canvas");
      canvas.width = PAGE.w; canvas.height = PAGE.h;
      const ctx = canvas.getContext("2d");
      drawFolio(ctx, model, pal, fonts, portrait, PAGE);
      if (portrait && portrait.bitmap && portrait.bitmap.close) portrait.bitmap.close();
      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob) throw new Error("The browser could not make the picture");
      const folder = folderFor(file.path);
      if (!app.vault.getAbstractFileByPath(folder)) { try { await app.vault.createFolder(folder); } catch (e) { /* already there */ } }
      let path = folder + "/" + file.basename + " folio.png";
      for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = folder + "/" + file.basename + " folio " + i + ".png";
      const made = await app.vault.createBinary(path, await blob.arrayBuffer());
      let copied = false;
      try { if (navigator.clipboard && window.ClipboardItem) { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); copied = true; } } catch (e) { copied = false; }
      notice.hide();
      new Notice("Saved " + made.path + (copied ? " and copied it to the clipboard." : "."));
      try { await app.workspace.getLeaf("tab").openFile(made); } catch (e) { /* the file is saved either way */ }
      return made;
    } catch (e) {
      notice.hide();
      console.error("Lorebook folio failed", e);
      new Notice("Could not make the folio: " + (e && e.message ? e.message : e));
      return null;
    }
  }

  plugin.azurMakeFolio = make;
  plugin.addCommand({
    id: "make-folio",
    name: "Make a folio of this entry",
    checkCallback: (checking) => {
      const f = app.workspace.getActiveFile();
      if (!(f instanceof TFile) || f.extension !== "md") return false;
      if (!checking) make(f);
      return true;
    },
  });
}
azurFolioSetup.helpers = { plainText, wrapLines, clampLines, folioFacts, folioDates, folioTies, drawFolio, PAGE };
return azurFolioSetup;
})();

module.exports = {
  azurFolio,
};

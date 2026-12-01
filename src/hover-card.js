"use strict";

const { azurPathVisible } = require("./privacy-model");
const { azurRelations } = require("./relations-wheel");
const { azurWorldGraph } = require("./world-graph");
const { azurIsEntryFm, azurScope } = require("./world-scope");

// ---------- Entry hover card ----------
// Hover a link to an entry for a small dossier in the plugin's style: the portrait cropped on the face, the
// category, status and dates, the first sentence of the summary, and the strongest ties. It replaces
// Obsidian's whole-page preview for entries; hold Ctrl (Cmd) while hovering for the full preview. Display
// only: it reads the entries and never writes.
const azurHoverCard = (function () {
"use strict";

const DELAY = 300;
const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : v === null || v === undefined ? [] : [String(v)]);

function azurHoverCardSetup(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const NS = "http://www.w3.org/2000/svg";
  const summaries = new Map();
  let timer = 0, card = null, anchor = null, leaveFn = null;

  function hide() {
    clearTimeout(timer);
    if (anchor && leaveFn) anchor.removeEventListener("mouseleave", leaveFn);
    anchor = null; leaveFn = null;
    if (card) { card.remove(); card = null; }
    document.body.classList.remove("azur-hc-open");
  }

  // the face-cropped portrait, or an initial on plain paper
  function drawPortrait(holder, fm, path, name, size) {
    holder.replaceChildren();
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("width", size); s.setAttribute("height", size); s.setAttribute("viewBox", "0 0 " + size + " " + size);
    holder.appendChild(s);
    const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text !== undefined) e.textContent = text; s.appendChild(e); return e; };
    const cover = flat(fm.cover_image)[0], dest = cover ? app.metadataCache.getFirstLinkpathDest(azurWorldGraph.helpers.targetOf(cover), path) : null;
    if (dest) {
      const src = app.vault.getResourcePath(dest), af = plugin.azurFocus;
      let placed = false;
      try {
        const sz = af && af.size ? af.size(fm, path) : null;
        if (sz && sz.w > 0 && sz.h > 0) { const c = af.crop(sz.w, sz.h, size, size, af.get(fm, path)); mk("image", { href: src, x: c.x, y: c.y, width: c.w, height: c.h, preserveAspectRatio: "none" }); placed = true; }
      } catch (e) { /* fall back below */ }
      if (!placed) mk("image", { href: src, x: 0, y: 0, width: size, height: size, preserveAspectRatio: "xMidYMin slice" });
      return true;
    }
    mk("rect", { class: "azur-hc-plain", x: 0, y: 0, width: size, height: size });
    mk("text", { class: "azur-hc-initial", x: size / 2, y: size * 0.66, "text-anchor": "middle", "font-size": Math.round(size * 0.5) }, (name.trim()[0] || "?").toUpperCase());
    return false;
  }

  function ties(file) {
    const inScope = azurScope(plugin.settings, file.path), entries = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!inScope(f.path)) continue;
      const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (azurIsEntryFm(fm)) entries.push({ path: f.path, name: f.basename, category: flat(fm.category)[0] || "", type: String(fm.type || ""), fm });
    }
    const W = azurWorldGraph.helpers;
    const g = W.buildWorldGraph(entries, (t, s) => { const d = app.metadataCache.getFirstLinkpathDest(t, s); return d ? d.path : undefined; });
    const adj = (g.adj.get(file.path) || []).slice().sort((a, b) => W.KIND_PRIORITY.indexOf(a.edge.kind) - W.KIND_PRIORITY.indexOf(b.edge.kind));
    return adj.map((x) => ({ kind: x.edge.kind, name: g.nodes.get(x.to).name }));
  }

  function build(file, fm) {
    const el = document.createElement("div");
    el.className = "azur-hc";
    el.dataset.path = file.path;
    const top = el.appendChild(document.createElement("div"));
    top.className = "azur-hc-top";
    const frame = top.appendChild(document.createElement("div"));
    frame.className = "azur-hc-frame";
    const text = top.appendChild(document.createElement("div"));
    text.className = "azur-hc-text";
    const line = (cls, t) => { const d = text.appendChild(document.createElement("div")); d.className = cls; d.textContent = t; return d; };
    line("azur-hc-name", file.basename);
    const when = [flat(fm.start)[0], flat(fm.end)[0]].filter(Boolean).join(" to ");
    line("azur-hc-cat", [flat(fm.category)[0] || String(fm.type || ""), flat(fm.status)[0], when].filter(Boolean).join(" · "));
    const sum = el.appendChild(document.createElement("div"));
    sum.className = "azur-hc-sum";
    const rel = el.appendChild(document.createElement("div"));
    rel.className = "azur-hc-rel";
    const redraw = () => drawPortrait(frame, fm, file.path, file.basename, 84);
    redraw();
    try {
      const af = plugin.azurFocus;
      if (af && af.ensure) Promise.resolve(af.ensure(fm, file.path)).then(() => { if (card === el) redraw(); }).catch(() => {});
    } catch (e) { /* ignore */ }
    let list = [];
    try { list = ties(file); } catch (e) { console.error("Lorebook hover card: ties failed", e); }
    for (const t of list.slice(0, 5)) {
      const row = rel.appendChild(document.createElement("div"));
      row.className = "azur-hc-row azur-relations-k-" + t.kind;
      row.appendChild(document.createElement("span")).className = "azur-hc-line";
      const label = (azurRelations.helpers.radioKinds.find((k) => k.id === t.kind) || { label: t.kind }).label;
      row.appendChild(document.createElement("span")).textContent = label + ": " + t.name;
    }
    if (list.length > 5) { const more = rel.appendChild(document.createElement("div")); more.className = "azur-hc-more"; more.textContent = "and " + (list.length - 5) + " more"; }
    if (!list.length) rel.remove();
    const key = file.path + ":" + (file.stat ? file.stat.mtime : 0);
    const put = (t) => { if (card === el) { sum.textContent = t; place(); } };
    if (summaries.has(key)) put(summaries.get(key));
    else app.vault.cachedRead(file).then((md) => {
      const s = azurRelations.helpers.firstSentence(azurRelations.helpers.extractSummary(md), 200) || "";
      summaries.set(key, s);
      put(s);
    }).catch(() => {});
    return el;
  }

  function place() {
    if (!card || !anchor || !anchor.isConnected) return;
    const r = anchor.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    let x = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
    let y = r.bottom + 6;
    if (y + h > vh - 8) y = Math.max(8, r.top - h - 6);
    card.style.left = x + "px";
    card.style.top = y + "px";
  }

  function show(file, fm, el) {
    hide();
    anchor = el;
    card = build(file, fm);
    document.body.appendChild(card);
    document.body.classList.add("azur-hc-open");
    leaveFn = () => hide();
    anchor.addEventListener("mouseleave", leaveFn);
    place();
  }

  function onHover(e) {
    try {
      const ev = e && e.event, el = e && e.targetEl;
      if (!ev || !el || ev.ctrlKey || ev.metaKey) return;
      const target = String(e.linktext || "").split("#")[0].split("|")[0].trim();
      if (!target) return;
      const file = app.metadataCache.getFirstLinkpathDest(target, e.sourcePath || "");
      if (!file || file.extension !== "md" || file.path === e.sourcePath) return;
      const fm = (app.metadataCache.getFileCache(file) || {}).frontmatter;
      if (!azurIsEntryFm(fm)) return;
      if (!azurPathVisible(file.path)) {
        // no card for a note this viewer may not see, and Obsidian's own preview is kept away too
        document.body.classList.add("azur-hc-open");
        el.addEventListener("mouseleave", () => document.body.classList.remove("azur-hc-open"), { once: true });
        return;
      }
      if (card && card.dataset.path === file.path && anchor === el) return;
      clearTimeout(timer);
      timer = setTimeout(() => { if (el.isConnected) show(file, fm, el); }, DELAY);
      el.addEventListener("mouseleave", () => clearTimeout(timer), { once: true });
    } catch (err) { console.error("Lorebook hover card failed", err); }
  }

  plugin.registerEvent(app.workspace.on("hover-link", onHover));
  plugin.registerEvent(app.workspace.on("active-leaf-change", hide));
  plugin.registerDomEvent(document, "keydown", () => hide());
  plugin.registerDomEvent(document, "pointerdown", () => hide(), true);
  plugin.registerDomEvent(document, "scroll", () => hide(), true);
  plugin.register(hide);
  plugin.azurHoverCard = { hide, show: (file, fm, el) => show(file, fm, el) };
}
return azurHoverCardSetup;
})();

module.exports = {
  azurHoverCard,
};

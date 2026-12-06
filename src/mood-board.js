"use strict";

const { loreDateValueText } = require("./calendar");
const { COVER_IMAGE_RE, coverName } = require("./cover");
const { parseDatedImages } = require("./dated-images");
const { applyFrontmatter } = require("./frontmatter");
const { applySongs, readSongs, readSummary, songParse } = require("./note-text");
const { azurFmVisible, azurPathVisible } = require("./privacy-model");
const { azurFoldViewHeader } = require("./view-controls");
const { flat } = require("./world-graph-model");
const { azurIsEntryFm, azurScope } = require("./world-scope");

// ---------- Mood board ----------
// One board per entry: pictures pinned like polaroids, pull-quote lines, mood words, the entry's song and a palette
// strip, with a side panel that names the palette, the portrait and whether the board is shown on the entry itself.
//
// Pictures come from what the entry already has (cover_image, dated_images, inspiration_images) and the song from the
// "Theme song" section of the note. Everything the board adds lives IN THE ENTRY NOTE as properties, never in a
// sidecar file, so it syncs with the note and survives with it:
//
//   mood_pictures   pinned pictures in order, one quoted item each:  "[[Shah.png]] Shah, as Ghost"
//   mood_portrait   the picture picked as the entry's portrait:       "[[Shah.png]]"
//   mood_lines      pull-quote lines:                                 "I was a Ghost before I was anyone. | Shah, chapter 2"
//   mood_words      mood words:                                       ["patient", "unseen"]
//   mood_palette    named colours:                                    "Ghost grey #5b5f66"
//   mood_colour     the palette colour that marks the entry elsewhere "#2f5d8a" (the World graph and the Local graph ring)
//   mood_pinned     true: the board is shown at the top of the entry in Reading view
//   mood_seed       the layout seed ("Shuffle the board" adds one)
//
// Only these keys are ever written, through applyFrontmatter inside vault.process, so every other property keeps its
// place and its text. The view draws from the note and writes only when the reader changes the board.
const VIEW_TYPE = "azur-mood";

const PROPS = {
  pictures: "mood_pictures", portrait: "mood_portrait", lines: "mood_lines", words: "mood_words",
  palette: "mood_palette", colour: "mood_colour", pinned: "mood_pinned", seed: "mood_seed",
};
const MOOD_KEYS = Object.values(PROPS);
const LIMITS = { palette: 12, words: 16, lines: 12, pictures: 24 };

// ---------- pure helpers (the tests use them) ----------

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// "#2F5D8A" or "#2f8" -> "#2f5d8a" / "#22ff88"; anything else (names, rgb(), url(), css) is not a colour here
function parseHex(value) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? "").trim());
  if (!m) return null;
  const h = m[1].toLowerCase();
  return "#" + (h.length === 3 ? h.split("").map((c) => c + c).join("") : h);
}

// "Ghost grey #5b5f66", "#5b5f66 Ghost grey" or "#5b5f66" -> { name, hex }
function parsePaletteEntry(raw) {
  const text = clean(raw);
  const m = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])/i.exec(text);
  if (!m) return null;
  const hex = parseHex(m[0]);
  return hex ? { name: clean(text.slice(0, m.index) + " " + text.slice(m.index + m[0].length)), hex } : null;
}
const paletteLine = ({ name, hex }) => (clean(name) ? clean(name) + " " : "") + hex;
function parsePalette(value) {
  const seen = new Set(), out = [];
  for (const raw of flat(value)) {
    const entry = parsePaletteEntry(raw);
    if (entry && !seen.has(entry.hex)) { seen.add(entry.hex); out.push(entry); }
  }
  return out.slice(0, LIMITS.palette);
}

// "text | source" (the last bar splits the source off) -> { text, source }
function parseLine(raw) {
  const s = String(raw ?? "").trim();
  const at = s.lastIndexOf(" | ");
  const text = clean(at < 0 ? s : s.slice(0, at)), source = at < 0 ? "" : clean(s.slice(at + 3));
  return text ? { text, source } : null;
}
const quoteLine = ({ text, source }) => clean(text) + (clean(source) ? " | " + clean(source) : "");
const parseLines = (value) => flat(value).map(parseLine).filter(Boolean).slice(0, LIMITS.lines);

// mood words: a list, or one line with commas; trimmed, once each (any case)
function parseWords(value) {
  const seen = new Set(), out = [];
  for (const raw of flat(value).flatMap((v) => String(v).split(","))) {
    const w = clean(raw).slice(0, 32), k = w.toLowerCase();
    if (w && !seen.has(k)) { seen.add(k); out.push(w); }
  }
  return out.slice(0, LIMITS.words);
}

// the file a picture link names, lower case, so "[[Shah.png|200]]" and "Shah.png" are one picture
const imageKey = (image) => coverName(image).toLowerCase();
const imageLink = (image) => { const n = coverName(image); return n ? "[[" + n + "]]" : ""; };
const imageName = (image) => coverName(image).split("/").pop();
// "[[Shah.png]] Shah, as Ghost" or "Shah.png Shah, as Ghost" -> { image, caption }
function parsePicture(raw) {
  const s = String(raw ?? "").trim();
  const m = /^(!?\[\[[^\]]+\]\])\s*([\s\S]*)$/.exec(s) || /^(\S+\.(?:png|jpe?g|gif|webp|svg|bmp|avif))\s*([\s\S]*)$/i.exec(s);
  if (!m || !COVER_IMAGE_RE.test(coverName(m[1]))) return null;
  return { image: imageLink(m[1]), caption: clean(m[2]) };
}
const pictureLine = ({ image, caption }) => imageLink(image) + (clean(caption) ? " " + clean(caption) : "");
function parsePictures(value) {
  const seen = new Set(), out = [];
  for (const raw of flat(value)) {
    const p = parsePicture(raw);
    if (p && !seen.has(imageKey(p.image))) { seen.add(imageKey(p.image)); out.push(p); }
  }
  return out.slice(0, LIMITS.pictures);
}

const asBool = (v) => v === true || /^(true|yes|on)$/i.test(String(v ?? "").trim());
const asSeed = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, 1e9) : 0; };

// What the properties of a note say about its board, with defaults for everything missing.
function moodOf(fm) {
  const f = fm || {};
  const portrait = imageLink(flat(f[PROPS.portrait])[0]);
  return {
    pictures: parsePictures(f[PROPS.pictures]), portrait,
    lines: parseLines(f[PROPS.lines]), words: parseWords(f[PROPS.words]), palette: parsePalette(f[PROPS.palette]),
    colour: parseHex(flat(f[PROPS.colour])[0]), pinned: asBool(f[PROPS.pinned]), seed: asSeed(f[PROPS.seed]),
  };
}
const hasMood = (fm) => !!fm && MOOD_KEYS.some((k) => Object.hasOwn(fm, k));
// The colour the entry has chosen on its board, or null: what the graphs read. Only a plain hex colour ever comes out.
const moodColourOf = (fm) => parseHex(flat(fm && fm[PROPS.colour])[0]);

// The pictures the entry already has: its cover, its dated portraits, its inspiration pictures; each file once.
function entryPictures(fm) {
  const out = [], seen = new Set();
  const add = (image, caption, source) => {
    const key = imageKey(image);
    if (!key || !COVER_IMAGE_RE.test(key) || seen.has(key)) return;
    seen.add(key);
    out.push({ image: imageLink(image), caption, source });
  };
  const when = (p) => (p.from !== null ? " dated " + loreDateValueText(p.from) : p.to !== null ? " until " + loreDateValueText(p.to) : "");
  const cover = flat(fm && fm.cover_image)[0];
  if (cover) add(cover, "Portrait", "Cover image");
  for (const p of parseDatedImages(fm && fm.dated_images)) add(p.image, p.description || "Portrait" + when(p), "Dated portrait");
  for (const p of parseDatedImages(fm && fm.inspiration_images)) add(p.image, p.description || "Inspiration", "Inspiration");
  return out;
}
// The pictures on the board, in order: the ones pinned in the note, else everything the entry already has.
function boardPictures(fm) {
  const own = entryPictures(fm), byKey = new Map(own.map((p) => [imageKey(p.image), p]));
  const pinned = moodOf(fm).pictures;
  if (!pinned.length) return own.map((p) => ({ ...p, pinned: false }));
  return pinned.map((p) => {
    const known = byKey.get(imageKey(p.image));
    return { image: p.image, caption: p.caption || (known && known.caption) || imageName(p.image), source: known ? known.source : "Pinned on the board", pinned: true };
  });
}
// The picture picked as the portrait: the one named in the note if it is on the board, else the first picture.
function portraitOf(fm, pictures = boardPictures(fm)) {
  const said = moodOf(fm).portrait;
  const hit = said && pictures.find((p) => imageKey(p.image) === imageKey(said));
  return hit ? hit.image : pictures[0] ? pictures[0].image : "";
}

// A text with no sentence breaks of its own, shortened to one line for the side panel
function oneLine(summary, max = 150) {
  const text = clean(String(summary || "").replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/[*_`]/g, "").split(/\r?\n/)[0]);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1), sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[ ,;:.-]+$/, "") + "…";
}

// ----- the layout -----
// The board is laid out in a fixed space of 1036 by 792 units and drawn in percent, so it scales with its panel. A
// seed (kept in `mood_seed`) and the entry's path decide everything: the same inputs always give the same board.
const BOARD = { w: 1036, h: 792 };
const PIC_SLOTS = [[30, 30, 250, 300], [300, 60, 210, 250], [540, 24, 230, 290], [790, 50, 200, 240], [70, 360, 220, 250], [610, 350, 220, 260]];
const LINE_SLOTS = [[830, 320, 180], [320, 380, 260]];
const LINE_ROT = [2, -1];
const WORD_FLOW = { x: 330, y: 622, right: 800, row: 34, rows: 4 };
const SONG_SLOT = { x: 820, y: 690, w: 190 };
const PALETTE_SLOT = { x: 40, y: 650, chip: 44, max: 6 };

function hash32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(n, rand) {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  return order;
}
// the first `take` of n items, starting further along each time the seed moves, so a shuffle also brings others forward
const window_ = (n, take, offset) => Array.from({ length: Math.min(n, take) }, (_, i) => (offset + i) % n);

// counts: { pictures, lines, words: [text], song: bool, palette: n }. Every box is in board units; `rot` in degrees.
function boardLayout(key, seed, counts) {
  const s = asSeed(seed), rand = rng(hash32(String(key || "")) + Math.imul(s, 7919));
  const np = counts.pictures || 0, nl = counts.lines || 0, words = counts.words || [];
  const slots = shuffled(PIC_SLOTS.length, rand);
  const pictures = window_(np, PIC_SLOTS.length, np > PIC_SLOTS.length ? (s * 2) % np : 0).map((i, j) => {
    const [x, y, w, h] = PIC_SLOTS[slots[j]];
    return { i, x, y, w, h, rot: ((j * 37 + s * 13) % 9) - 4 };
  });
  const flip = s % 2 === 1;
  const lines = window_(nl, LINE_SLOTS.length, nl > LINE_SLOTS.length ? s % nl : 0).map((i, j) => {
    const slot = LINE_SLOTS[flip ? 1 - j : j] || LINE_SLOTS[j];
    return { i, x: slot[0], y: slot[1], w: slot[2], rot: LINE_ROT[flip ? 1 - j : j] || 0 };
  });
  // the words wrap in a band between the pictures and the foot of the board
  const tags = [];
  let x = WORD_FLOW.x, row = 0;
  for (const i of shuffled(words.length, rand)) {
    const w = Math.round(22 + 7.4 * String(words[i]).length);
    if (x + w > WORD_FLOW.right && x > WORD_FLOW.x) { x = WORD_FLOW.x; row++; }
    if (row >= WORD_FLOW.rows) break;
    tags.push({ i, x, y: WORD_FLOW.y + row * WORD_FLOW.row, w });
    x += w + 10;
  }
  const song = counts.song ? { ...SONG_SLOT } : null;
  const n = Math.min(counts.palette || 0, PALETTE_SLOT.max);
  const palette = n ? { x: PALETTE_SLOT.x, y: PALETTE_SLOT.y, chip: PALETTE_SLOT.chip, n } : null;
  return { pictures, lines, words: tags, song, palette };
}

// ----- writing the properties -----
// A patch is { property: value } with the values as the note would read them back: a list of strings, true, a number or a
// string; null (or empty) removes the property. Only the board's own keys are ever written.
function yamlList(key, items) {
  return items.length ? [key + ":", ...items.map((item) => "  - " + JSON.stringify(String(item)))] : null;
}
function moodEdits(patch) {
  const edits = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (!MOOD_KEYS.includes(key)) continue;
    const empty = value === null || value === undefined || value === "" || value === false || (Array.isArray(value) && !value.length) ||
      (key === PROPS.seed && !asSeed(value));
    if (empty) edits[key] = null;
    else if (Array.isArray(value)) edits[key] = yamlList(key, value);
    else if (typeof value === "boolean") edits[key] = [key + ": " + value];
    else if (typeof value === "number") edits[key] = [key + ": " + Math.floor(value)];
    else edits[key] = [key + ": " + JSON.stringify(String(value))];
  }
  return edits;
}
// The note text with the patch written into its properties; nothing else in the note moves.
const applyMood = (text, patch) => applyFrontmatter(text, moodEdits(patch));
// What the properties say once the patch is written (the view shows this while the write is still on its way)
function mergePatch(fm, patch) {
  const out = { ...(fm || {}) };
  for (const [key, value] of Object.entries(patch || {})) {
    if (!MOOD_KEYS.includes(key)) continue;
    if (moodEdits({ [key]: value })[key] === null) delete out[key]; else out[key] = value;
  }
  return out;
}
// The patch that stores the pictures of a board (the first change to the pictures keeps all of them, in order)
const picturePatch = (pictures) => ({ [PROPS.pictures]: pictures.slice(0, LIMITS.pictures).map(pictureLine) });

module.exports = {
  VIEW_TYPE, PROPS, MOOD_KEYS, BOARD, PIC_SLOTS,
  applyMood, boardLayout, boardPictures, entryPictures, hasMood, imageKey, mergePatch, moodColourOf, moodEdits, moodOf, oneLine,
  paletteLine, parseHex, parseLine, parseLines, parsePalette, parsePaletteEntry, parsePicture, parsePictures, parseWords,
  picturePatch, pictureLine, portraitOf, quoteLine,
  azurMood: null,
};

// ---------- the view ----------

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const catOf = (fm) => { const c = flat(fm && fm.category)[0]; return c ? String(c) : ""; };
  const pct = (v, of) => Math.round((v / of) * 10000) / 100 + "%";

  const fileOf = (path) => { const f = app.vault.getAbstractFileByPath(path); return f instanceof obsidian.TFile ? f : null; };
  const cacheFm = (file) => app.metadataCache.getFileCache(file)?.frontmatter;
  const showable = (file) => {
    if (!file || file.extension !== "md" || !azurPathVisible(file.path)) return false;
    const fm = cacheFm(file);
    return azurIsEntryFm(fm) && azurFmVisible(fm);
  };
  const srcOf = (link, from) => {
    const dest = link && app.metadataCache.getFirstLinkpathDest(coverName(link), from);
    return dest ? app.vault.getResourcePath(dest) : "";
  };
  // a picture, with the focus the plugin keeps for faces
  function setImage(img, link, fm, from) {
    const src = srcOf(link, from);
    if (!src) { img.removeAttribute("src"); return false; }
    if (img.dataset.link !== link) { img.src = src; img.dataset.link = link; }
    try {
      const focus = plugin.azurFocus, pic = { ...fm, cover_image: link };
      if (focus) {
        const p = focus.get(pic, from);
        if (p) img.style.objectPosition = p.x + "% " + p.y + "%";
        Promise.resolve(focus.ensure(pic, from)).catch(() => {});
      }
    } catch (e) { /* the default crop is fine */ }
    return true;
  }
  const songTitle = (url) => {
    const cached = plugin.settings && plugin.settings.songCache && plugin.settings.songCache[url];
    return cached && cached.title ? cached.title : "";
  };
  const SONG_WORD = { track: "Song", album: "Album", playlist: "Playlist", episode: "Episode", show: "Show", artist: "Artist" };

  class ImageSuggest extends obsidian.FuzzySuggestModal {
    constructor(onPick) { super(app); this.onPick = onPick; this.setPlaceholder("Choose a picture from the vault"); }
    getItems() { return app.vault.getFiles().filter((f) => COVER_IMAGE_RE.test(f.name)); }
    getItemText(file) { return file.path; }
    onChooseItem(file) { this.onPick(file); }
  }
  class EntrySuggest extends obsidian.FuzzySuggestModal {
    constructor(files, onPick) { super(app); this.files = files; this.onPick = onPick; this.setPlaceholder("Open the mood board of…"); }
    getItems() { return this.files; }
    getItemText(file) { return file.basename; }
    onChooseItem(file) { this.onPick(file); }
  }

  // Add a picture, a line, a mood word, a colour or a song; and take any of them off again.
  class EditModal extends obsidian.Modal {
    constructor(view) { super(app); this.view = view; this.kind = "picture"; this.draft = {}; }
    onOpen() { this.titleEl.setText("The board of " + this.view.name()); this.draw(); }
    onClose() { this.contentEl.empty(); }
    draw() {
      const box = this.contentEl, v = this.view;
      box.empty();
      const kinds = [["picture", "Picture"], ["line", "Line"], ["word", "Mood word"], ["colour", "Colour"], ["song", "Song"]];
      const tabs = box.createDiv({ cls: "azur-mood-kinds", attr: { role: "group", "aria-label": "What to add" } });
      for (const [id, label] of kinds) {
        const b = tabs.createEl("button", { text: label, cls: "azur-wg-btn" + (id === this.kind ? " is-on" : ""), attr: { type: "button", "aria-pressed": String(id === this.kind) } });
        b.addEventListener("click", () => { this.kind = id; this.draft = {}; this.draw(); });
      }
      const form = box.createDiv({ cls: "azur-mood-form" });
      const field = (label, make) => { const row = form.createDiv({ cls: "azur-mood-field" }); row.createEl("label", { text: label }); return make(row); };
      const input = (row, ph, key, type = "text") => {
        const i = row.createEl("input", { attr: { type, placeholder: ph || "" } });
        i.value = this.draft[key] || "";
        i.addEventListener("input", () => { this.draft[key] = i.value; });
        return i;
      };
      if (this.kind === "picture") {
        field("Picture", (row) => {
          const b = row.createEl("button", { text: this.draft.file ? this.draft.file.path : "Choose a picture…", attr: { type: "button" } });
          b.addEventListener("click", () => new ImageSuggest((f) => { this.draft.file = f; this.draw(); }).open());
        });
        field("Caption (optional)", (row) => input(row, "Shah, as Ghost", "caption"));
      } else if (this.kind === "line") {
        field("Line", (row) => { const t = row.createEl("textarea", { attr: { rows: "3", placeholder: "I was a Ghost before I was anyone." } }); t.value = this.draft.text || ""; t.addEventListener("input", () => { this.draft.text = t.value; }); });
        field("Where it comes from (optional)", (row) => input(row, "Shah, chapter 2", "source"));
      } else if (this.kind === "word") {
        field("Mood words, separated by commas", (row) => input(row, "patient, unseen", "words"));
      } else if (this.kind === "colour") {
        field("Name", (row) => input(row, "Ghost grey", "name"));
        field("Colour", (row) => {
          const c = row.createEl("input", { attr: { type: "color" } });
          c.value = parseHex(this.draft.hex) || "#5b5f66";
          this.draft.hex = c.value;
          c.addEventListener("input", () => { this.draft.hex = c.value; });
        });
      } else {
        field("Spotify link", (row) => input(row, "https://open.spotify.com/track/…", "song"));
      }
      const add = form.createEl("button", { text: "Add to the board", cls: "mod-cta", attr: { type: "button" } });
      add.addEventListener("click", () => this.submit());

      const have = box.createDiv({ cls: "azur-mood-have" });
      have.createEl("h4", { text: "On this board" });
      const row = (label, text, remove) => {
        const r = have.createDiv({ cls: "azur-mood-haverow" });
        r.createSpan({ cls: "azur-mood-have-kind", text: label });
        r.createSpan({ cls: "azur-mood-have-text", text });
        const b = r.createEl("button", { text: "Remove", attr: { type: "button", "aria-label": "Remove " + text } });
        b.addEventListener("click", async () => { await remove(); this.draw(); });
      };
      const m = v.model;
      if (m) {
        m.pictures.forEach((p, i) => row("Picture", p.caption || imageName(p.image), () => v.removePicture(i)));
        m.mood.lines.forEach((l, i) => row("Line", l.text, () => v.removeLine(i)));
        m.mood.words.forEach((w) => row("Word", w, () => v.removeWord(w)));
        m.mood.palette.forEach((c) => row("Colour", paletteLine(c), () => v.removeColour(c.hex)));
        m.songs.forEach((u) => row("Song", songTitle(u) || u, () => v.removeSong(u)));
        if (!have.querySelector(".azur-mood-haverow")) have.createDiv({ cls: "azur-mood-none", text: "Nothing yet." });
      }
    }
    async submit() {
      const d = this.draft, v = this.view;
      try {
        if (this.kind === "picture") {
          if (!d.file) { new obsidian.Notice("Choose a picture first."); return; }
          await v.addPicture(d.file, d.caption);
        } else if (this.kind === "line") {
          if (!clean(d.text)) { new obsidian.Notice("Write the line first."); return; }
          await v.addLine(d.text, d.source);
        } else if (this.kind === "word") {
          if (!parseWords(d.words).length) { new obsidian.Notice("Write at least one word."); return; }
          await v.addWords(d.words);
        } else if (this.kind === "colour") {
          const hex = parseHex(d.hex);
          if (!hex) { new obsidian.Notice("Choose a colour."); return; }
          await v.addColour(d.name, hex);
        } else {
          if (!songParse(d.song)) { new obsidian.Notice("That is not a Spotify link."); return; }
          await v.addSong(d.song);
        }
        this.draft = {};
        this.draw();
      } catch (e) { console.error("Lorebook Mood board: add failed", e); new obsidian.Notice("Could not change the board: " + (e && e.message)); }
    }
  }

  class MoodView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = "";
      this.model = null;
      this.sel = 0;
      this.pending = {};
      this.inflight = 0;
      this.token = 0;
      this.songs = [];
      this.summary = "";
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.model ? "Mood board · " + this.name() : "Mood board"; }
    getIcon() { return "palette"; }
    getState() { return { ...super.getState?.(), file: this.file }; }
    async setState(state, result) {
      if (state && typeof state.file === "string" && state.file) {
        const changed = state.file !== this.file;
        this.file = state.file;
        if (changed) { this.sel = 0; this.pending = {}; }
        if (changed && this.built) this.rebuild();
      }
      if (super.setState) await super.setState(state, result);
    }
    setFile(path) { this.file = path; this.sel = 0; this.pending = {}; this.rebuild(); }
    name() { return this.file.replace(/^.*\//, "").replace(/\.md$/i, ""); }

    async onOpen() {
      this.built = true;
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-wg", "azur-mood");
      this.bodyEl = root.createDiv({ cls: "azur-mood-shell" });
      const changed = (file) => {
        if (file && file.path === this.file && this.inflight === 0) this.pending = {};
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.rebuild(), 200);
      };
      this.registerEvent(app.metadataCache.on("changed", changed));
      this.registerEvent(app.vault.on("delete", () => changed(null)));
      this.registerEvent(app.vault.on("rename", (f, old) => { if (old === this.file) this.file = f.path; changed(null); }));
      try {
        const af = plugin.azurFocus;
        if (af && typeof af.onChange === "function") this.register(af.onChange(() => { clearTimeout(this.focusTimer); this.focusTimer = setTimeout(() => this.rebuild(), 500); }));
      } catch (e) { console.error("Lorebook Mood board: focus listener failed", e); }
      this.rebuild();
    }
    async onClose() { clearTimeout(this.settle); clearTimeout(this.timer); clearTimeout(this.focusTimer); }
    refresh() { this.rebuild(); }

    // ----- data -----
    async rebuild() {
      const token = ++this.token;
      const file = this.file ? fileOf(this.file) : null;
      if (!showable(file)) { this.model = null; this.render(); return; }
      let text = "";
      try { text = await app.vault.cachedRead(file); } catch (e) { /* the properties still show */ }
      if (token !== this.token) return;
      const fm = mergePatch(cacheFm(file), this.pending);
      const mood = moodOf(fm), pictures = boardPictures(fm);
      this.songs = readSongs(text);
      this.summary = oneLine(readSummary(text));
      this.model = { fm, mood, pictures, songs: this.songs, portrait: portraitOf(fm, pictures), category: catOf(fm), type: String(fm.type || "") };
      if (this.sel >= pictures.length) this.sel = 0;
      try { this.leaf.updateHeader?.(); } catch (e) { /* the tab keeps its old title until the next redraw */ }
      this.render();
    }
    boardEntries() {
      const scope = azurScope(plugin.settings, this.file), out = [];
      for (const f of app.vault.getMarkdownFiles()) {
        if (!scope(f.path) || !showable(f)) continue;
        out.push(f);
      }
      return out.sort((a, b) => a.basename.localeCompare(b.basename));
    }
    // ----- changing the board -----
    canEdit() { return showable(fileOf(this.file)); }
    async write(patch) {
      const file = fileOf(this.file);
      if (!file || !showable(file)) { new obsidian.Notice("This entry cannot be changed here."); return false; }
      this.pending = { ...this.pending, ...patch };
      this.inflight++;
      this.rebuild();
      try {
        await app.vault.process(file, (text) => applyMood(text, patch));
        return true;
      } catch (e) {
        console.error("Lorebook Mood board: write failed", e);
        for (const key of Object.keys(patch)) delete this.pending[key];
        new obsidian.Notice("Could not save the board: " + (e && e.message));
        return false;
      } finally {
        this.inflight--;
        this.rebuild();
        // the note's own cache takes over once it has caught up
        clearTimeout(this.settle);
        this.settle = setTimeout(() => { if (!this.inflight) { this.pending = {}; this.rebuild(); } }, 1500);
      }
    }
    pinned() { return this.model.pictures.map((p) => ({ image: p.image, caption: p.caption })); }
    shuffle() { return this.write({ [PROPS.seed]: this.model.mood.seed + 1 }); }
    pickColour(hex) { return this.write({ [PROPS.colour]: this.model.mood.colour === hex ? null : hex }); }
    pickPortrait(image) { return this.write({ [PROPS.portrait]: imageKey(this.model.portrait) === imageKey(image) && this.model.mood.portrait ? null : image }); }
    togglePinned() { return this.write({ [PROPS.pinned]: !this.model.mood.pinned }); }
    addPicture(file, caption) {
      const link = "[[" + app.metadataCache.fileToLinktext(file, this.file) + "]]";
      const list = this.pinned().filter((p) => imageKey(p.image) !== imageKey(link));
      return this.write(picturePatch([...list, { image: link, caption: clean(caption) }]));
    }
    removePicture(i) {
      const list = this.pinned(), gone = list.splice(i, 1)[0];
      const patch = picturePatch(list);
      // an emptied list would read as "use everything the entry has", so a board with no picture keeps a marker-free empty property
      if (!list.length) patch[PROPS.pictures] = null;
      if (gone && imageKey(gone.image) === imageKey(this.model.portrait)) patch[PROPS.portrait] = null;
      return this.write(patch);
    }
    addLine(text, source) { return this.write({ [PROPS.lines]: [...this.model.mood.lines, { text, source }].map(quoteLine) }); }
    removeLine(i) { return this.write({ [PROPS.lines]: this.model.mood.lines.filter((_, k) => k !== i).map(quoteLine) }); }
    addWords(text) { return this.write({ [PROPS.words]: parseWords([...this.model.mood.words, text]) }); }
    removeWord(word) { return this.write({ [PROPS.words]: this.model.mood.words.filter((w) => w !== word) }); }
    addColour(name, hex) {
      const rest = this.model.mood.palette.filter((c) => c.hex !== hex);
      return this.write({ [PROPS.palette]: [...rest, { name, hex }].slice(0, LIMITS.palette).map(paletteLine) });
    }
    removeColour(hex) {
      const patch = { [PROPS.palette]: this.model.mood.palette.filter((c) => c.hex !== hex).map(paletteLine) };
      if (this.model.mood.colour === hex) patch[PROPS.colour] = null;
      return this.write(patch);
    }
    async changeSongs(urls) {
      const file = fileOf(this.file);
      if (!file || !showable(file)) return;
      await app.vault.process(file, (text) => applySongs(text, urls));
      this.rebuild();
    }
    addSong(url) { return this.changeSongs([...this.songs, url]); }
    removeSong(url) { return this.changeSongs(this.songs.filter((u) => u !== url)); }

    openNote() {
      const file = fileOf(this.file);
      if (!file || !azurPathVisible(file.path)) return;
      app.workspace.getLeaf("tab").openFile(file).catch((e) => console.error("Lorebook Mood board: open failed", e));
    }
    edit() { if (this.model) new EditModal(this).open(); }

    // ----- the page -----
    btn(parent, text, fn, label, cls = "azur-wg-btn") {
      const b = parent.createEl("button", { cls, text, attr: { type: "button" } });
      if (label) b.setAttribute("aria-label", label);
      b.addEventListener("click", fn);
      return b;
    }
    render() {
      const root = this.bodyEl, m = this.model;
      root.empty();
      this.items = null;
      const bar = root.createEl("header", { cls: "azur-wg-toolbar azur-view-bar azur-mood-bar" });
      bar.createEl("h2", { cls: "azur-wg-title azur-view-title", text: "Mood board" });
      if (!m) {
        bar.createSpan({ cls: "azur-mood-sub", text: "Pictures, colours, words and songs pinned to one entry" });
        this.btn(bar, "Choose an entry…", () => this.chooseEntry(), "Choose an entry for the mood board");
        root.createDiv({ cls: "azur-mood-empty-page", text: "No entry available for this view." });
        return;
      }
      bar.createSpan({ cls: "azur-mood-sub", text: "Pictures, colours, words and songs pinned to one entry" });
      bar.createSpan({ cls: "azur-mood-fill" });
      const names = bar.createDiv({ cls: "azur-mood-entries", attr: { role: "group", "aria-label": "Entries with a board" } });
      const withBoard = this.boardEntries().filter((f) => hasMood(cacheFm(f)) || f.path === this.file).slice(0, 6);
      if (!withBoard.some((f) => f.path === this.file)) { const f = fileOf(this.file); if (f) withBoard.unshift(f); }
      for (const f of withBoard) {
        const on = f.path === this.file;
        const b = this.btn(names, f.basename, () => { if (!on) this.setFile(f.path); }, undefined, "azur-wg-btn" + (on ? " is-on" : ""));
        b.setAttribute("aria-pressed", String(on));
      }
      this.btn(bar, "Another entry…", () => this.chooseEntry(), "Choose another entry");
      this.btn(bar, "Shuffle the board", () => this.shuffle(), "Shuffle the board");

      const body = root.createDiv({ cls: "azur-mood-body" });
      const stage = body.createDiv({ cls: "azur-mood-stage" });
      this.boardEl = stage.createEl("section", { cls: "azur-mood-board", attr: { "aria-label": "The board" } });
      this.sideEl = body.createEl("aside", { cls: "azur-mood-side", attr: { "aria-label": "About this board" } });
      azurFoldViewHeader(this, plugin, root, bar, {});
      this.renderBoard();
      this.renderSide();
    }
    chooseEntry() {
      new EntrySuggest(this.boardEntries(), (f) => this.setFile(f.path)).open();
    }

    renderBoard() {
      const m = this.model, board = this.boardEl, mood = m.mood;
      board.empty();
      const it = this.items = { pics: [], lines: [], words: [], song: null, palette: null };
      const colour = mood.colour, hexAt = (i) => (mood.palette.length ? mood.palette[i % mood.palette.length].hex : "");
      let order = 0;
      const rise = (el) => el.style.setProperty("--mood-i", String(order++));
      m.pictures.forEach((p, i) => {
        const b = board.createEl("button", { cls: "azur-mood-card azur-mood-pic", attr: { type: "button", "aria-label": "Look at: " + p.caption } });
        const img = b.createEl("img", { cls: "azur-mood-img", attr: { alt: "" } });
        if (!setImage(img, p.image, m.fm, this.file)) b.addClass("is-missing");
        b.createSpan({ cls: "azur-mood-cap", text: p.caption });
        b.createSpan({ cls: "azur-mood-badge", text: "Portrait" });
        b.addEventListener("click", () => { this.sel = i; this.markSelection(); this.renderSide(); });
        rise(b);
        it.pics.push(b);
      });
      mood.lines.forEach((l) => {
        const q = board.createDiv({ cls: "azur-mood-card azur-mood-line" });
        q.createSpan({ cls: "azur-mood-linetext", text: l.text });
        if (l.source) q.createSpan({ cls: "azur-mood-linefrom", text: l.source });
        rise(q);
        it.lines.push(q);
      });
      mood.words.forEach((w, i) => {
        const t = board.createSpan({ cls: "azur-mood-word", text: w });
        const hex = hexAt(i);
        if (hex) t.style.setProperty("--mood-tag", hex);
        rise(t);
        it.words.push(t);
      });
      if (m.songs.length) {
        const url = m.songs[0], song = songParse(url);
        const a = board.createEl("a", { cls: "azur-mood-card azur-mood-song", attr: { href: url, target: "_blank", rel: "noopener noreferrer", "aria-label": "Open the song in Spotify" } });
        const disc = a.createSpan({ cls: "azur-mood-disc" });
        const rim = colour || hexAt(0), mid = hexAt(mood.palette.length > 4 ? 4 : 1);
        if (rim) disc.style.setProperty("--mood-disc", rim);
        if (mid) disc.style.setProperty("--mood-disc-2", mid);
        const text = a.createSpan({ cls: "azur-mood-songtext" });
        text.createSpan({ cls: "azur-mood-lab", text: (song && SONG_WORD[song.kind]) || "Song" });
        text.createSpan({ cls: "azur-mood-songname", text: songTitle(url) || "On Spotify" });
        if (m.songs.length > 1) text.createSpan({ cls: "azur-mood-songfrom", text: "and " + (m.songs.length - 1) + " more" });
        rise(a);
        it.song = a;
      }
      if (mood.palette.length) {
        const strip = board.createDiv({ cls: "azur-mood-card azur-mood-palette", attr: { role: "group", "aria-label": "Palette" } });
        it.chips = [];
        mood.palette.slice(0, PALETTE_SLOT.max).forEach((c) => {
          const chip = strip.createEl("button", { cls: "azur-mood-chip", attr: { type: "button", "aria-pressed": String(c.hex === colour), "aria-label": "Use " + (c.name || c.hex) + " for " + this.name() } });
          chip.style.background = c.hex;
          chip.addEventListener("click", () => this.pickColour(c.hex));
          it.chips.push(chip);
        });
        rise(strip);
        it.palette = strip;
      }
      if (!m.pictures.length && !mood.lines.length && !mood.words.length && !mood.palette.length && !m.songs.length) {
        const empty = board.createDiv({ cls: "azur-mood-blank" });
        empty.createSpan({ cls: "azur-mood-lab", text: "Nothing pinned yet" });
        empty.createSpan({ cls: "azur-mood-blank-text", text: "Pin a picture, a line, a few words, a colour or a song to start the board of " + this.name() + "." });
        const add = this.btn(empty, "Add a picture, a line or a song", () => this.edit());
        add.addClass("azur-mood-blank-add");
      }
      this.place();
      this.markSelection();
    }
    // put every part where the layout says; parts the layout leaves out are hidden
    place() {
      const m = this.model, it = this.items;
      if (!m || !it) return;
      const L = boardLayout(this.file, m.mood.seed, { pictures: m.pictures.length, lines: m.mood.lines.length, words: m.mood.words, song: !!it.song, palette: m.mood.palette.length });
      const at = (el, box) => {
        el.classList.remove("is-off");
        el.style.left = pct(box.x, BOARD.w); el.style.top = pct(box.y, BOARD.h);
        if (box.w) el.style.width = pct(box.w, BOARD.w);
        if (box.h) el.style.height = pct(box.h, BOARD.h);
        el.style.setProperty("--mood-rot", (box.rot || 0) + "deg");
      };
      const off = (list, keep) => list.forEach((el, i) => el.classList.toggle("is-off", !keep.has(i)));
      off(it.pics, new Set(L.pictures.map((b) => b.i))); L.pictures.forEach((b) => at(it.pics[b.i], b));
      off(it.lines, new Set(L.lines.map((b) => b.i))); L.lines.forEach((b) => at(it.lines[b.i], b));
      off(it.words, new Set(L.words.map((b) => b.i))); L.words.forEach((b) => at(it.words[b.i], b));
      if (it.song && L.song) at(it.song, L.song);
      if (it.palette && L.palette) {
        at(it.palette, { x: L.palette.x, y: L.palette.y, w: L.palette.chip * L.palette.n });
        it.palette.style.setProperty("--mood-chips", String(L.palette.n));
      }
    }
    markSelection() {
      const it = this.items, m = this.model;
      if (!it || !m) return;
      it.pics.forEach((b, i) => {
        b.classList.toggle("is-selected", i === this.sel);
        b.classList.toggle("is-portrait", !!m.pictures[i] && imageKey(m.pictures[i].image) === imageKey(m.portrait));
        b.setAttribute("aria-current", i === this.sel ? "true" : "false");
      });
      (it.chips || []).forEach((chip, i) => chip.classList.toggle("is-chosen", m.mood.palette[i] && m.mood.palette[i].hex === m.mood.colour));
    }

    renderSide() {
      const side = this.sideEl, m = this.model, mood = m.mood;
      side.empty();
      side.createDiv({ cls: "azur-mood-lab azur-mood-kind", text: [m.category, m.type !== m.category ? m.type : ""].filter(Boolean).join(" · ") || "Entry" });
      side.createEl("h3", { cls: "azur-mood-name", text: this.name() });
      if (this.summary) side.createEl("p", { cls: "azur-mood-blurb", text: this.summary });

      side.createEl("h4", { cls: "azur-mood-h", text: "Palette" });
      if (!mood.palette.length) side.createDiv({ cls: "azur-mood-none", text: "No colours yet. Add one to mark this entry with it." });
      for (const c of mood.palette) {
        const on = c.hex === mood.colour;
        const row = side.createEl("button", { cls: "azur-mood-swatchrow" + (on ? " is-on" : ""), attr: { type: "button", "aria-pressed": String(on) } });
        row.createSpan({ cls: "azur-mood-sw" }).style.background = c.hex;
        row.createSpan({ cls: "azur-mood-swname", text: c.name || c.hex });
        row.createSpan({ cls: "azur-mood-lab azur-mood-hex", text: c.hex.toUpperCase() });
        row.addEventListener("click", () => this.pickColour(c.hex));
      }
      if (mood.palette.length) {
        const chosen = mood.palette.find((c) => c.hex === mood.colour);
        side.createDiv({ cls: "azur-mood-use", text: chosen ? (chosen.name || chosen.hex) + " marks " + this.name() + " in the World graph and the Local graph." : "Choose a colour to mark " + this.name() + " in the World graph and the Local graph." });
      }

      side.createEl("h4", { cls: "azur-mood-h", text: "Picked on the board" });
      const pic = m.pictures[this.sel];
      if (pic) {
        const box = side.createDiv({ cls: "azur-mood-picked" });
        const img = box.createEl("img", { cls: "azur-mood-thumb", attr: { alt: "" } });
        setImage(img, pic.image, m.fm, this.file);
        const words = box.createSpan({ cls: "azur-mood-pickedtext" });
        words.createSpan({ cls: "azur-mood-pickedcap", text: pic.caption });
        words.createSpan({ cls: "azur-mood-lab", text: pic.source });
        const isPortrait = imageKey(pic.image) === imageKey(m.portrait);
        const acts = side.createDiv({ cls: "azur-mood-pickedacts" });
        const portrait = this.btn(acts, isPortrait ? "This is the portrait" : "Use as the portrait", () => this.pickPortrait(pic.image), isPortrait ? "This picture is the portrait of the entry" : "Use this picture as the portrait of the entry");
        portrait.setAttribute("aria-pressed", String(isPortrait));
        portrait.classList.toggle("is-on", isPortrait);
        if (pic.pinned) this.btn(acts, "Take off the board", () => this.removePicture(this.sel), "Take this picture off the board");
        else this.btn(acts, "Keep on the board", () => this.write(picturePatch(this.pinned())), "Pin the pictures of this entry to the board");
      } else side.createDiv({ cls: "azur-mood-none", text: "No pictures yet. The cover and dated portraits of an entry appear here by themselves." });

      const foot = side.createDiv({ cls: "azur-mood-actions" });
      const pin = this.btn(foot, mood.pinned ? "Shown at the top of the entry" : "Show this board on the entry", () => this.togglePinned(), mood.pinned ? "Stop showing the board at the top of the entry" : "Show this board at the top of the entry");
      pin.setAttribute("aria-pressed", String(mood.pinned));
      pin.classList.toggle("is-on", mood.pinned);
      this.btn(foot, "Add a picture, a line or a song", () => this.edit());
      this.btn(foot, "Open the page", () => this.openNote(), "Open this entry's note");
    }
  }
  return MoodView;
}

// ---------- the board at the top of the entry (Reading view) ----------
// An entry whose `mood_pinned` is true shows a compact board above its text: the portrait and two more pictures, a line,
// the words and the palette. It is drawn from the properties and never written back. Built from plain flex rows.
function pinnedStrip(plugin) {
  const obsidian = require("obsidian");
  const { MarkdownView, TFile } = obsidian;
  const app = plugin.app;
  const ROOT = "azur-mood-top";
  let timer = null;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  function build(file, fm) {
    const mood = moodOf(fm), pictures = boardPictures(fm), portrait = portraitOf(fm, pictures);
    const lead = pictures.filter((p) => imageKey(p.image) === imageKey(portrait)).concat(pictures.filter((p) => imageKey(p.image) !== imageKey(portrait))).slice(0, 3);
    if (!lead.length && !mood.lines.length && !mood.words.length && !mood.palette.length) return null;
    const box = el("section", ROOT);
    box.setAttribute("aria-label", "Mood board");
    const row = box.appendChild(el("div", ROOT + "-row"));
    for (const p of lead) {
      const dest = app.metadataCache.getFirstLinkpathDest(coverName(p.image), file.path);
      if (!dest) continue;
      const card = row.appendChild(el("figure", ROOT + "-pic"));
      const img = card.appendChild(el("img"));
      img.alt = ""; img.loading = "lazy"; img.src = app.vault.getResourcePath(dest);
      card.appendChild(el("figcaption", "", p.caption));
    }
    const side = row.appendChild(el("div", ROOT + "-text"));
    if (mood.lines[0]) {
      const q = side.appendChild(el("p", ROOT + "-line", mood.lines[0].text));
      if (mood.lines[0].source) q.appendChild(el("span", ROOT + "-from", mood.lines[0].source));
    }
    if (mood.words.length) {
      const tags = side.appendChild(el("div", ROOT + "-words"));
      mood.words.slice(0, 8).forEach((w, i) => {
        const t = tags.appendChild(el("span", ROOT + "-word", w));
        if (mood.palette.length) t.style.setProperty("--mood-tag", mood.palette[i % mood.palette.length].hex);
      });
    }
    if (mood.palette.length) {
      const strip = side.appendChild(el("div", ROOT + "-palette"));
      for (const c of mood.palette.slice(0, 8)) {
        const chip = strip.appendChild(el("span", ROOT + "-chip" + (c.hex === mood.colour ? " is-chosen" : "")));
        chip.style.background = c.hex; chip.title = c.name || c.hex;
      }
    }
    const open = box.appendChild(el("button", ROOT + "-open", "Open the board"));
    open.type = "button";
    open.addEventListener("click", () => plugin.azurMoodOpen && plugin.azurMoodOpen(file));
    return box;
  }

  const clear = (container) => container.querySelectorAll("." + ROOT).forEach((n) => n.remove());
  function renderView(view) {
    const container = view.containerEl, file = view.file;
    if (!container || !(file instanceof TFile)) return;
    const preview = container.querySelector(".markdown-preview-view");
    const sizer = view.getMode() === "preview" && preview && preview.querySelector(".markdown-preview-sizer");
    if (!sizer) { clear(container); return; }
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm || !azurIsEntryFm(fm) || !azurFmVisible(fm) || !moodOf(fm).pinned) { clear(container); return; }
    const sig = [file.path, file.stat && file.stat.mtime, document.body.className.match(/lb2-(chronicle|atlas|museum)/)?.[0] || ""].join("|");
    if (sizer.querySelector("." + ROOT) && sizer.dataset.moodSig === sig) return;
    clear(container);
    const strip = build(file, fm);
    sizer.dataset.moodSig = sig;
    if (!strip) return;
    // above the first section of the note, after the pusher and the inline title
    const section = sizer.querySelector(":scope > .markdown-preview-section");
    if (section) sizer.insertBefore(strip, section); else sizer.appendChild(strip);
  }
  function renderAll() {
    try {
      for (const leaf of app.workspace.getLeavesOfType("markdown")) if (leaf.view instanceof MarkdownView) renderView(leaf.view);
    } catch (e) { console.error("Lorebook Mood board: top of the entry failed", e); }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { timer = null; renderAll(); }, 250); };
  app.workspace.onLayoutReady(schedule);
  for (const name of ["file-open", "active-leaf-change", "layout-change"]) plugin.registerEvent(app.workspace.on(name, schedule));
  plugin.registerEvent(app.metadataCache.on("changed", schedule));
  plugin.register(() => {
    clearTimeout(timer);
    for (const leaf of app.workspace.getLeavesOfType("markdown")) if (leaf.view && leaf.view.containerEl) clear(leaf.view.containerEl);
  });
}

// ---------- registration ----------

function azurMood(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  const isEntry = (file) => {
    if (!file || file.extension !== "md" || !azurPathVisible(file.path)) return false;
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    return azurIsEntryFm(fm) && azurFmVisible(fm);
  };
  const open = async (file) => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { file: file.path } });
      } else if (leaf.view instanceof View) leaf.view.setFile(file.path);
      await ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook Mood board: open failed", e); }
  };
  plugin.azurMoodOpen = open;
  plugin.register(() => { delete plugin.azurMoodOpen; });
  plugin.addCommand({ id: "open-mood-board", name: "Open the mood board of this entry", checkCallback: (checking) => {
    const f = app.workspace.getActiveFile();
    if (!isEntry(f)) return false;
    if (!checking) open(f);
    return true;
  } });
  plugin.registerEvent(app.workspace.on("file-menu", (menu, file) => {
    if (file instanceof obsidian.TFile && isEntry(file)) menu.addItem((item) => item.setTitle("Open the mood board").setIcon("palette").onClick(() => open(file)));
  }));
  try { pinnedStrip(plugin); } catch (e) { console.error("Lorebook Mood board: pinned strip failed to start", e); }
}

azurMood.helpers = module.exports;
module.exports.azurMood = azurMood;

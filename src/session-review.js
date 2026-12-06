"use strict";

const { LOREBOOK_SESSIONS_FOLDER } = require("./config");
const { azurMayChange, azurPathVisible } = require("./privacy-model");
const { rebuildRecord, diplomacyRecordOptions } = require("./record");
const { helpers: { inFolder } } = require("./session-privacy");
const M = require("./session-model");
const A = require("./session-apply");
const llmEndpoint = require("./llm-endpoint").helpers;
const { azurFoldViewHeader, azurWatchV2 } = require("./view-controls");
const { azurIsEntryFm, azurScope } = require("./world-scope");

// ---------- Session review ----------
// The screen where a recorded session's proposals are read against the transcript and accepted, edited, rejected or
// parked. The recording is evidence, not canon: nothing is written to a note until it is accepted and applied, every
// written line links back to its moment in the transcript, and the whole session can be reverted. The decisions are
// kept in "<base> review.json" beside the proposals file; everything this screen stores stays in the recordings folder.

const VIEW_TYPE = "azur-session-review";
const FOLDER = LOREBOOK_SESSIONS_FOLDER;
const NO_AUDIO = "The recording is not in the vault";
const QUEUE_HINT = {
  quick: "Additive and high-confidence: new facts, empty fields, dated events. Safe to take in one go.",
  needs_call: "New entries, uncertain people, secrets, conflicts and anything that changes canon. One at a time.",
  parked: "Parked proposals wait here until you come back to them.",
};
const STATUS_WORD = { staged: "Staged", rejected: "Rejected", not_canon: "Not canon", dismissed: "Not a mistake", applied: "Written" };
// The pipeline's categories, by the name Lorebook's entry form uses
const CATEGORY_SYNONYM = { creature: "Character", person: "Character", npc: "Character", organisation: "Faction", organization: "Faction", group: "Faction", place: "Region", location: "Region", event: "Historical Event", object: "Item" };

const baseName = (path) => String(path || "").replace(/\.[^./]+$/, "").split("/").pop();
const dirOf = (path) => String(path || "").split("/").slice(0, -1).join("/");
const reviewPathOf = (path) => String(path).replace(/\.json$/i, "") + " review.json";
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
};

function proposalFiles(app) {
  return app.vault.getFiles().filter((f) => inFolder(f.path, FOLDER) && /proposals\.json$/i.test(f.name))
    .sort((a, b) => (a.path < b.path ? 1 : -1));
}

function defineView(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const fileAt = (path) => { const f = app.vault.getAbstractFileByPath(path); return f instanceof obsidian.TFile ? f : null; };
  const fmOf = (path) => { const f = fileAt(path); return f ? app.metadataCache.getFileCache(f)?.frontmatter : null; };
  const inWorld = (path) => azurScope(plugin.settings, "")(path);

  // ----- reading and writing the vault -----
  const io = {
    read: async (path) => { const f = fileAt(path); return f ? app.vault.read(f) : null; },
    process: (path, fn) => { const f = fileAt(path); if (!f) throw new Error(baseName(path) + " is gone."); return app.vault.process(f, fn); },
    create: async (path, text) => {
      const dir = dirOf(path);
      if (dir && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
      await app.vault.create(path, text);
    },
    trash: async (path) => {
      const f = fileAt(path);
      if (!f) return;
      if (app.fileManager && typeof app.fileManager.trashFile === "function") await app.fileManager.trashFile(f);
      else await app.vault.trash(f, true);
    },
    // a world note this viewer may see and change, or anything in the recordings folder (exempt from the world scope)
    mayWrite: (path) => {
      if (inFolder(path, FOLDER)) return /\.md$/i.test(path);
      if (!inWorld(path) || !azurPathVisible(path)) return false;
      const fm = fmOf(path);
      return !fm || azurMayChange(fm);
    },
  };
  const categoryFor = (raw) => {
    const choices = plugin.azurEntryForm ? plugin.azurEntryForm.choices() : [];
    const want = String(raw || "").trim().toLowerCase();
    const find = (c) => choices.find((x) => x.category.toLowerCase() === String(c).toLowerCase());
    return find(want) || find(CATEGORY_SYNONYM[want] || "") || find("Concept") || choices[0] || { type: "Encyclopedia", category: "Concept" };
  };
  const typeChoices = () => (plugin.azurEntryForm ? plugin.azurEntryForm.choices() : []);
  const env = {
    read: io.read,
    resolve: (target, source) => app.metadataCache.getFirstLinkpathDest(String(target).replace(/\.md$/i, ""), source || "")?.path || null,
    mayWrite: io.mayWrite,
    categoryFor,
    stubPlan: (seed) => {
      if (!plugin.azurEntryForm || !plugin.azurEntryForm.stubPlan) throw new A.Blocked("New entries need Lorebook's entry form, which did not start.");
      try { return plugin.azurEntryForm.stubPlan(seed); } catch (e) { throw new A.Blocked(e && e.message ? e.message : String(e)); }
    },
    finish: (text, path) => rebuildRecord(text, baseName(path), diplomacyRecordOptions(app, path)),
    sessionsFolder: FOLDER,
  };

  class ConfirmModal extends obsidian.Modal {
    constructor(title, build, confirmText, onConfirm) { super(app); this.title = title; this.build = build; this.confirmText = confirmText; this.onConfirm = onConfirm; }
    onOpen() {
      this.modalEl.addClass("azur-sess-modal");
      if (this.setTitle) this.setTitle(this.title); else this.titleEl.setText(this.title);
      const body = this.contentEl.createDiv({ cls: "azur-sess-modalbody" });
      this.build(body);
      const row = this.contentEl.createDiv({ cls: "azur-sess-modalrow" });
      const cancel = row.createEl("button", { cls: "azur-sess-btn", text: "Cancel", attr: { type: "button" } });
      cancel.addEventListener("click", () => this.close());
      if (this.confirmText) {
        const ok = row.createEl("button", { cls: "azur-sess-btn is-on mod-cta", text: this.confirmText, attr: { type: "button" } });
        ok.addEventListener("click", () => { this.close(); this.onConfirm(); });
      }
    }
    onClose() { this.contentEl.empty(); }
  }

  class SessionView extends obsidian.ItemView {
    constructor(leaf) {
      super(leaf);
      this.path = "";
      this.reset();
    }
    reset() {
      this.file = null;
      this.loadError = "";
      this.warnings = [];
      this.paras = [];
      this.transcriptMissing = "";
      this.located = new Map();
      this.review = M.emptyReview();
      this.scene = null;
      this.queue = "quick";
      this.openId = "";
      this.focusId = "";
      this.mode = {};
      this.drafts = {};
      this.plans = new Map();
      this.error = "";
      this.message = "";
      this.busy = false;
      this.audioSrc = "";
      this.playing = null;
    }
    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return this.file ? "Session review, " + (this.file.sessionDate || baseName(this.path)) : "Session review"; }
    getIcon() { return "mic"; }
    getState() { return { ...super.getState?.(), file: this.path }; }
    async setState(state, result) {
      if (state && typeof state.file === "string" && state.file !== this.path) {
        this.path = state.file;
        if (this.built) await this.loadSession();
      }
      if (super.setState) await super.setState(state, result);
    }
    async setFile(path) { this.path = path; await this.loadSession(); }

    async onOpen() {
      this.built = true;
      const root = this.contentEl;
      root.empty();
      root.addClass("azur-sess");
      this.shell = root.createDiv({ cls: "azur-sess-shell" });
      azurWatchV2(this, () => this.render());
      const touched = (file) => {
        if (!file || this.busy) return;
        if (file.path === this.path) { clearTimeout(this.reloadTimer); this.reloadTimer = setTimeout(() => this.loadSession(), 800); return; }
        if (file.path === reviewPathOf(this.path)) return;
        if (!this.plans.size) return;
        this.plans.clear();
        clearTimeout(this.planTimer);
        this.planTimer = setTimeout(() => { if (this.openId) this.render(); }, 600);
      };
      for (const ev of ["modify", "create", "delete", "rename"]) this.registerEvent(app.vault.on(ev, touched));
      await this.loadSession();
    }
    async onClose() {
      clearTimeout(this.reloadTimer); clearTimeout(this.planTimer);
      if (this.audio) { try { this.audio.pause(); } catch (e) { /* closed */ } }
    }

    // ----- data -----
    async loadSession() {
      const keep = this.file && this.path ? { scene: this.scene, queue: this.queue, openId: this.openId } : null;
      this.reset();
      if (!this.path) {
        const files = proposalFiles(app);
        if (files.length === 1) this.path = files[0].path;
      }
      if (this.path) {
        try {
          const f = fileAt(this.path);
          if (!f) throw new Error("The proposals file " + this.path + " is not in the vault any more.");
          const parsed = M.parseProposals(await app.vault.read(f));
          if (!parsed.ok) throw new Error(parsed.error);
          this.file = parsed.file;
          this.warnings = parsed.warnings;
          const tpath = this.file.transcript ? dirOf(this.path) + "/" + this.file.transcript.split("/").pop() : "";
          const tf = tpath && fileAt(tpath);
          if (tf) this.paras = M.parseTranscript(await app.vault.read(tf), this.file.coversSeconds[1]);
          else this.transcriptMissing = this.file.transcript ? "The transcript “" + this.file.transcript + "” is not beside the proposals file, so the evidence cannot be shown in context." : "The proposals file names no transcript.";
          this.located = M.locateAll(this.paras, this.file.proposals);
          const rf = fileAt(reviewPathOf(this.path));
          if (rf) {
            try { this.review = M.loadReview(await app.vault.read(rf), this.file); } catch (e) { console.error("Lorebook Session review: could not read the decisions", e); }
          }
          const rec = this.file.recording;
          const audio = rec ? (fileAt(dirOf(this.path) + "/" + rec) || app.metadataCache.getFirstLinkpathDest(rec, this.path)) : null;
          this.audioSrc = audio && /\.(m4a|mp3|wav|ogg|opus|webm|flac|aac)$/i.test(audio.path) ? app.vault.getResourcePath(audio) : "";
          this.scene = keep && this.file.scenes.some((s) => s.scene === keep.scene) ? keep.scene : this.firstScene();
          this.queue = keep ? keep.queue : this.bestQueue(this.scene);
          if (keep) this.openId = keep.openId;
        } catch (e) {
          this.loadError = e && e.message ? e.message : String(e);
          this.file = null;
        }
      }
      if (this.leaf && this.leaf.updateHeader) this.leaf.updateHeader();
      this.render();
    }
    firstScene() {
      const f = this.file;
      const open = f.scenes.find((s) => !s.skipped && f.proposals.some((p) => p.scene === s.scene && M.isOpen(p, this.review)));
      return (open || f.scenes.find((s) => !s.skipped) || f.scenes[0]).scene;
    }
    bestQueue(scene) {
      const c = M.queueCounts(this.inScene(scene), this.review);
      return c.needs_call ? "needs_call" : c.quick ? "quick" : "needs_call";
    }
    inScene(scene) { return this.file ? this.file.proposals.filter((p) => p.scene === scene) : []; }
    byId(id) { return this.file && this.file.proposals.find((p) => p.id === id); }
    saveReview() {
      const path = reviewPathOf(this.path);
      const text = JSON.stringify(Object.assign({ proposals: baseName(this.path) + ".json", saved: stamp() }, this.review), null, 2) + "\n";
      this.saving = (this.saving || Promise.resolve()).then(async () => {
        const f = fileAt(path);
        if (f) await app.vault.process(f, () => text);
        else await app.vault.create(path, text);
      }).catch((e) => { console.error("Lorebook Session review: could not save the decisions", e); this.error = "Could not save the decisions: " + (e && e.message ? e.message : e); this.render(); });
      return this.saving;
    }
    dispatch(action) {
      const next = M.reviewReduce(this.review, action);
      if (next === this.review) return false;
      this.review = next;
      this.plans.clear();
      this.saveReview();
      return true;
    }

    // ----- targets, in words -----
    // the title a new entry will have (the reviewer's, else the proposed name)
    titleOf(p) { return M.effectiveTitle(p, this.review); }
    targetPath(p) {
      const re = M.chosenTarget(this.review, p.id);
      if (re && re.startsWith("new:")) { const n = this.byId(re.slice(4)); return n ? "New: " + this.titleOf(n) : null; }
      if (re) return re;
      if (M.NOTES_ONLY.has(p.type)) return A.sessionNotesPath(FOLDER, this.file);
      if (p.type === "new_entry") return "New: " + this.titleOf(p);
      if (p.type === "event") {
        for (const x of Array.isArray(p.proposed.participants) ? p.proposed.participants : []) {
          const m = /\[\[([^\]|#]+)/.exec(String(x));
          const hit = m && env.resolve(m[1], "");
          if (hit) return hit;
        }
      }
      if (M.needsChoice(p, this.review)) {
        const named = !p.target.uncertain && p.target.name ? env.resolve(p.target.name, "") : null;
        if (named) return named;
        const stagedNew = !p.target.uncertain && this.file.proposals.find((x) => x.type === "new_entry" && this.review.decisions[x.id] && ["staged", "applied"].includes(this.review.decisions[x.id].status) && (x.proposed.name || x.target.name).toLowerCase() === p.target.name.toLowerCase());
        return stagedNew ? "New: " + this.titleOf(stagedNew) : null;
      }
      return p.target.path || (p.target.name ? env.resolve(p.target.name, "") : null);
    }
    targetWords(p) {
      const path = this.targetPath(p);
      if (path && path.startsWith("New: ")) return path.slice(5);
      if (path) return baseName(path);
      return p.target.name || "?";
    }
    // the note the pipeline suggested, in words (what "Reset to suggested" goes back to)
    suggestedWords(p) {
      if (p.type === "new_entry") return "a new entry, " + (p.proposed.name || p.target.name);
      return p.target.path ? baseName(p.target.path) : p.target.name || "?";
    }
    // the other side of a tie, or the outer place of a place, in words
    otherWords(p) {
      const o = M.overrideOf(this.review, p.id);
      if (o.otherPath) {
        if (o.otherPath.startsWith("new:")) { const n = this.byId(o.otherPath.slice(4)); return n ? this.titleOf(n) : "?"; }
        return o.otherName || baseName(o.otherPath);
      }
      const raw = String(M.effectiveProposed(p, this.review)[p.type === "tie" ? "other" : "outer"] || "");
      const m = /\[\[([^\]|#]+)/.exec(raw);
      return (m ? m[1] : raw).trim() || "?";
    }
    // where a new entry would be made, for the title and type as they are (or as drafted): { path, type, category },
    // { existing, path } when a note is in the way, or { error }
    stubPreview(p, draft) {
      const name = draft && draft.title !== undefined ? draft.title : this.titleOf(p);
      const kind = (draft && draft.entryType) || M.overrideOf(this.review, p.id).entryType;
      const seed = kind ? { name, type: kind.split("/")[0], category: kind.split("/").slice(1).join("/") } : Object.assign({ name }, categoryFor(p.proposed.category));
      try {
        const stub = env.stubPlan(Object.assign(seed, { minimal: true }));
        if (stub && !stub.existing) { const clash = env.resolve(baseName(stub.path), ""); if (clash) return { existing: clash, path: stub.path }; }
        return stub || { error: "There is no place for the note." };
      } catch (e) { return { error: e && e.message ? e.message : String(e) }; }
    }
    verbOf(p) {
      if (M.NOTES_ONLY.has(p.type)) return "Into the session notes";
      if (p.type === "contradiction") return "Against the note";
      if (p.type === "new_entry" && !M.chosenTarget(this.review, p.id)) return "New " + this.typeOf(p).category + " entry";
      if (p.type === "field" || p.type === "place_in_place") return "Fill on";
      if (p.type === "tie") return "Tie from";
      return "Write to";
    }
    // the type and category a new entry will have: the reviewer's, else the pipeline's
    typeOf(p) {
      const o = M.overrideOf(this.review, p.id).entryType;
      if (o) { const [type, ...rest] = o.split("/"); return { type, category: rest.join("/") }; }
      return categoryFor(p.proposed.category);
    }
    canStage(p) {
      if (p.type === "contradiction") return "A contradiction is never written automatically: open the note, or mark it as not a mistake.";
      if (M.needsChoice(p, this.review) && !this.targetPath(p)) return p.target.uncertain ? "Who this is about is uncertain. Choose the note first with Change note." : "There is no note for “" + p.target.name + "” yet. Choose one with Change note, or stage its new entry first.";
      return "";
    }

    // ----- audio -----
    play(sec) {
      if (!this.audioSrc) return;
      if (!this.audio) {
        this.audio = this.contentEl.createEl("audio", { cls: "azur-sess-audio", attr: { preload: "none" } });
        this.audio.src = this.audioSrc;
        this.audio.addEventListener("pause", () => { this.playing = null; this.renderPlayer(); });
        this.audio.addEventListener("ended", () => { this.playing = null; this.renderPlayer(); });
      }
      if (this.playing !== null && Math.abs(this.playing - sec) < 0.5 && !this.audio.paused) { this.audio.pause(); return; }
      try {
        this.audio.currentTime = Math.max(0, sec);
        const r = this.audio.play();
        if (r && r.catch) r.catch((e) => { this.error = "The recording could not play: " + e.message; this.render(); });
        this.playing = sec;
      } catch (e) { this.error = "The recording could not play: " + e.message; }
      this.renderPlayer();
    }
    playButton(parent, sec, label, cls) {
      const b = parent.createEl("button", { cls: "azur-sess-play " + (cls || ""), text: label, attr: { type: "button" } });
      if (!this.audioSrc) { b.disabled = true; b.setAttribute("title", NO_AUDIO); b.setAttribute("aria-label", NO_AUDIO); }
      else { b.setAttribute("aria-label", "Play from " + M.hms(sec)); b.addEventListener("click", () => this.play(sec)); }
      return b;
    }

    // ----- actions -----
    act(p, type, extra) {
      this.error = "";
      this.message = "";
      if (type === "accept") {
        const why = this.canStage(p);
        if (why) { this.error = why; if (!p.type.startsWith("contra")) this.mode = { [p.id]: "note" }; this.render(); return; }
      }
      const changed = this.dispatch(Object.assign({ type, id: p.id }, extra || {}));
      if (changed && ["accept", "reject", "park", "notCanon", "dismiss"].includes(type)) { this.mode = {}; if (this.openId === p.id) this.openId = ""; }
      this.render();
    }
    acceptAllQuick() {
      const ids = this.inScene(this.scene).filter((p) => M.queueOf(p, this.review) === "quick" && M.isOpen(p, this.review) && !this.canStage(p)).map((p) => p.id);
      this.dispatch({ type: "acceptMany", ids });
      this.render();
    }
    focusProposal(id) {
      const p = this.byId(id);
      if (!p) return;
      this.focusId = id;
      this.openId = id;
      this.mode = {};
      const q = M.queueOf(p, this.review);
      if (M.isOpen(p, this.review) || q === "parked") this.queue = q;
      if (p.scene !== this.scene) this.scene = p.scene;
      this.render();
      const card = this.shell.querySelector(".azur-sess-card[data-id=\"" + CSS.escape(id) + "\"]");
      if (card) card.scrollIntoView({ block: "nearest" });
    }
    showEvidence(p, ev) {
      if (p.scene !== this.scene) { this.scene = p.scene; this.render(); }
      this.focusId = p.id;
      this.render();
      const loc = (this.located.get(p.id) || []).find((x) => x.start === ev.start && x.quote === ev.quote);
      const line = loc && loc.para >= 0 ? this.shell.querySelector(".azur-sess-line[data-para=\"" + loc.para + "\"]") : null;
      if (line) line.scrollIntoView({ block: "center" });
      else this.message = "That moment is outside this scene's transcript.";
      this.play(ev.start);
    }
    // The note picker of the entry form (visible notes, searched by title, alias and path), narrowed to this world.
    pickTarget(p, kind) {
      if (!plugin.azurEntryForm || !plugin.azurEntryForm.pickNote) { this.error = "The entry picker is not available."; this.render(); return; }
      plugin.azurEntryForm.pickNote((file) => { this.mode = {}; this.act(p, kind === "other" ? "retargetOther" : "retarget", { path: file.path }); },
        (file) => inWorld(file.path) && azurIsEntryFm(app.metadataCache.getFileCache(file)?.frontmatter));
    }
    openNote(path) {
      const f = fileAt(path);
      if (!f || !azurPathVisible(path)) { this.error = "That note is not in the vault, or not shown to you."; this.render(); return; }
      app.workspace.getLeaf("tab").openFile(f).catch((e) => { this.error = "Could not open " + f.basename + ": " + e.message; this.render(); });
    }
    async planFor(p) {
      if (this.plans.has(p.id)) return this.plans.get(p.id);
      const deps = this.review.staged.filter((id) => { const x = this.byId(id); return x && x.type === "new_entry" && id !== p.id; });
      const promise = A.planSession(this.file, this.review, env, deps.concat(p.id)).catch((e) => ({ error: e && e.message ? e.message : String(e) }));
      this.plans.set(p.id, promise);
      return promise;
    }
    async startApply() {
      if (this.busy || !this.review.staged.length) return;
      this.busy = true;
      this.error = "";
      this.message = "";
      this.renderStage();
      let plan;
      try { plan = await A.planSession(this.file, this.review, env); } catch (e) { this.error = "Could not plan the changes: " + e.message; }
      this.busy = false;
      this.renderStage();
      if (!plan) return;
      const blocked = Object.entries(plan.items).filter(([, it]) => !it.ok);
      const n = Object.values(plan.items).filter((it) => it.ok).length;
      new ConfirmModal(plan.notes.length ? "Apply " + n + " change" + (n === 1 ? "" : "s") + " to " + plan.notes.length + " note" + (plan.notes.length === 1 ? "" : "s") : "Nothing can be applied yet",
        (body) => {
          body.createEl("p", { cls: "azur-sess-muted", text: "Each note gets exactly the lines below. If a note changes before you confirm, nothing is written. The text before and after is kept, so the session can be reverted." });
          for (const note of plan.notes) this.renderDiff(body, note);
          if (blocked.length) {
            body.createDiv({ cls: "azur-sess-lab azur-sess-subhead", text: "Not written, still staged (" + blocked.length + ")" });
            for (const [id, it] of blocked) {
              const p = this.byId(id);
              const row = body.createDiv({ cls: "azur-sess-blocked" });
              row.createSpan({ cls: "azur-sess-lab", text: M.TYPE_LABEL[p.type] });
              row.createSpan({ text: p.summary + " — " + it.message });
            }
          }
        }, plan.notes.length ? "Write to " + plan.notes.length + " note" + (plan.notes.length === 1 ? "" : "s") : "", () => this.apply(plan)).open();
    }
    async apply(plan) {
      if (this.busy) return;
      this.busy = true;
      this.renderStage();
      try {
        const receipt = await A.applySessionPlan(io, plan, { at: stamp() });
        this.dispatch({ type: "applied", receipt });
        await this.saving;
        this.message = "Written: " + receipt.proposals.length + " change" + (receipt.proposals.length === 1 ? "" : "s") + " in " + receipt.notes.length + " note" + (receipt.notes.length === 1 ? "" : "s") + ".";
        new obsidian.Notice("Session review: " + this.message);
      } catch (e) {
        this.error = e && e.message ? e.message : String(e);
      } finally {
        this.busy = false;
        this.render();
      }
    }
    startRevert() {
      const notes = A.receiptNotes(this.review.applied);
      if (!notes.length || this.busy) return;
      const made = notes.filter((n) => n.created).length;
      new ConfirmModal("Revert this session", (body) => {
        body.createEl("p", { text: (notes.length - made) + " note" + (notes.length - made === 1 ? "" : "s") + " go back to the text they had before the apply" + (made ? "; " + made + " note" + (made === 1 ? "" : "s") + " the apply made go to the trash" : "") + "." });
        body.createEl("p", { cls: "azur-sess-muted", text: "A note you changed since the apply stops the revert, and then nothing is touched." });
        const list = body.createEl("ul");
        for (const n of notes) list.createEl("li", { text: n.path + (n.created ? " (made by the apply)" : "") });
      }, "Revert", () => this.revert()).open();
    }
    async revert() {
      this.busy = true;
      this.renderStage();
      try {
        await A.revertSessionReceipts(io, this.review.applied);
        this.dispatch({ type: "reverted" });
        await this.saving;
        this.message = "Reverted: every note is back as it was. The changes are staged again.";
        new obsidian.Notice("Session review: " + this.message);
      } catch (e) {
        this.error = e && e.message ? e.message : String(e);
      } finally {
        this.busy = false;
        this.render();
      }
    }

    // ----- the page -----
    btn(parent, text, fn, cls, attrs) {
      const b = parent.createEl("button", { cls: "azur-sess-btn " + (cls || ""), text, attr: Object.assign({ type: "button" }, attrs || {}) });
      b.addEventListener("click", fn);
      return b;
    }
    render() {
      const root = this.shell;
      if (!root) return;
      const keepLines = root.querySelector(".azur-sess-lines")?.scrollTop || 0;
      const keepCards = root.querySelector(".azur-sess-cards")?.scrollTop || 0;
      root.empty();
      this.barEl = root.createEl("header", { cls: "azur-view-bar azur-sess-bar" });
      this.renderBar();
      azurFoldViewHeader(this, plugin, root, this.barEl, { panels: [] });
      if (!this.file) { this.renderEmpty(root); return; }
      this.renderScenes(root);
      const body = root.createDiv({ cls: "azur-sess-body" });
      this.leftEl = body.createEl("section", { cls: "azur-sess-left", attr: { "aria-label": "Transcript of the scene" } });
      this.rightEl = body.createEl("section", { cls: "azur-sess-right", attr: { "aria-label": "Proposals for the scene" } });
      this.renderLeft(this.leftEl);
      this.renderRight(this.rightEl);
      this.stageEl = root.createDiv({ cls: "azur-sess-stage", attr: { role: "status" } });
      this.renderStage();
      const l = root.querySelector(".azur-sess-lines"), c = root.querySelector(".azur-sess-cards");
      if (l) l.scrollTop = keepLines;
      if (c) c.scrollTop = keepCards;
    }
    renderBar() {
      const bar = this.barEl;
      bar.createEl("h2", { cls: "azur-view-title azur-sess-title", text: "Session review" });
      if (this.file) {
        const f = this.file;
        const open = f.proposals.filter((p) => M.isOpen(p, this.review)).length;
        const parts = ["Session of " + (f.sessionDate || "?")];
        if (f.inWorldDate.value) parts.push("in-world " + f.inWorldDate.value + (f.inWorldDate.status ? " (" + f.inWorldDate.status + ")" : ""));
        parts.push("covers " + M.hms(f.coversSeconds[0]) + " to " + M.hms(f.coversSeconds[1]));
        parts.push(f.proposals.length + " proposals, " + open + " still open");
        bar.createSpan({ cls: "azur-sess-lab azur-sess-sub", text: parts.join(" · ") });
      }
      bar.createSpan({ cls: "azur-sess-grow" });
      this.renderProcessing(bar);
      bar.createSpan({ cls: "azur-sess-principle", text: "The recording is evidence, not canon. Nothing is written until you accept and apply it." });
      if (proposalFiles(app).length > 1) this.btn(bar, "Another session", () => openPicker(plugin, (path) => this.setFile(path)), "");
    }
    // Read-only: where session processing would run. The words open the Lorebook settings at that section.
    renderProcessing(bar) {
      const where = llmEndpoint.describeEndpoint(plugin.settings && plugin.settings.sessionLlm);
      const note = bar.createEl("button", { cls: "azur-sess-lab azur-sess-proc", text: "Processing: " + where, attr: { type: "button", title: "Open the Lorebook settings, Session processing" } });
      note.addEventListener("click", () => {
        plugin.settingsSectionRequest = "Session processing";
        const open = plugin.hubCommands && plugin.hubCommands.get("open-lorebook-settings");
        if (open && typeof open.callback === "function") open.callback();
      });
    }
    renderEmpty(root) {
      const box = root.createDiv({ cls: "azur-sess-empty" });
      if (this.loadError) {
        box.createEl("h3", { cls: "azur-sess-h", text: "This proposals file cannot be read" });
        box.createDiv({ cls: "azur-sess-error", attr: { role: "alert" }, text: this.loadError });
        box.createEl("p", { cls: "azur-sess-muted", text: this.path });
      }
      const files = proposalFiles(app);
      if (!files.length) {
        if (!this.loadError) box.createEl("h3", { cls: "azur-sess-h", text: "No session to review yet" });
        box.createEl("p", { text: "Session review reads a proposals file, for example “2026-12-05 proposals.json”, written by the transcription pipeline into the folder “" + FOLDER + "”, next to the transcript note it names." });
        box.createEl("p", { cls: "azur-sess-muted", text: "That folder is kept out of the world, the player export and Hindsight. Nothing in your notes changes until you accept a proposal and apply it." });
      } else if (!this.loadError || files.length > 1) {
        box.createEl("h3", { cls: "azur-sess-h", text: "Choose a session" });
        const list = box.createDiv({ cls: "azur-sess-filelist" });
        for (const f of files) this.btn(list, f.basename, () => this.setFile(f.path), "azur-sess-filebtn");
      }
      this.btn(box, "Look again", () => this.loadSession(), "");
    }
    renderScenes(root) {
      const f = this.file;
      const nav = root.createEl("nav", { cls: "azur-sess-scenes", attr: { "aria-label": "Scenes" } });
      const head = nav.createDiv({ cls: "azur-sess-sceneshead" });
      head.createSpan({ cls: "azur-sess-lab azur-sess-acc", text: "Scenes" });
      const skipped = f.scenes.filter((s) => s.skipped).length;
      head.createSpan({ cls: "azur-sess-lab", text: f.scenes.length + " scenes" + (skipped ? " · " + skipped + " left out as table talk" : "") + " · marks under a scene are its proposals" });
      const track = nav.createDiv({ cls: "azur-sess-track" });
      f.scenes.forEach((s, i) => {
        const list = this.inScene(s.scene);
        const left = list.filter((p) => M.isOpen(p, this.review)).length;
        const on = s.scene === this.scene;
        const b = track.createEl("button", { cls: "azur-sess-scene" + (on ? " is-on" : "") + (s.skipped ? " is-skipped" : "") + (list.length && !left ? " is-done" : ""),
          attr: { type: "button", "aria-pressed": String(on), "aria-label": s.title + ", " + M.hms(s.start) + " to " + M.hms(s.end) + (s.skipped ? ", left out" : "") + ", " + left + " left", title: s.title } });
        b.style.flexGrow = String(Math.max(1, Math.round(s.end - s.start)));
        b.createSpan({ cls: "azur-sess-scenenum", text: String(i + 1) });
        b.createSpan({ cls: "azur-sess-scenetitle", text: s.skipped ? "Table talk" : s.title });
        b.createSpan({ cls: "azur-sess-sceneleft", text: left ? left + " left" : list.length ? "✓" : "" });
        const pips = b.createSpan({ cls: "azur-sess-pips", attr: { "aria-hidden": "true" } });
        for (const p of list) {
          const d = this.review.decisions[p.id];
          pips.createSpan({ cls: "azur-sess-pip" + (d ? " is-" + d.status : M.queueOf(p, this.review) === "needs_call" ? " is-call" : "") });
        }
        b.addEventListener("click", () => { this.scene = s.scene; this.openId = ""; this.mode = {}; this.queue = this.bestQueue(s.scene); this.render(); });
      });
    }
    renderPlayer() {
      const el = this.playerEl;
      if (!el || !el.isConnected) return;
      el.empty();
      el.createSpan({ cls: "azur-sess-dot" + (this.playing !== null ? " is-on" : "") });
      el.createSpan({ cls: "azur-sess-lab", text: !this.audioSrc ? NO_AUDIO + " (" + (this.file.recording || "no file named") + ")" : this.playing !== null ? "Playing from " + M.hms(this.playing) : "Audio paused" });
      if (this.audioSrc && this.playing !== null) this.btn(el, "Pause", () => this.audio && this.audio.pause(), "azur-sess-small");
    }
    renderLeft(left) {
      const f = this.file;
      const idx = f.scenes.findIndex((s) => s.scene === this.scene);
      const s = f.scenes[idx];
      const head = left.createDiv({ cls: "azur-sess-thead" });
      head.createSpan({ cls: "azur-sess-tnum", text: String(idx + 1) });
      const t = head.createDiv({ cls: "azur-sess-ttitle" });
      t.createSpan({ cls: "azur-sess-h", text: s.title });
      t.createSpan({ cls: "azur-sess-lab", text: M.hms(s.start) + " to " + M.hms(s.end) + " · " + this.inScene(s.scene).length + " proposals" + (s.kinds.length ? " · " + s.kinds.join(", ").replace(/_/g, " ") : "") });
      this.playButton(head, s.start, "Play the scene", "azur-sess-btn");
      if (s.summary || s.skipped) left.createDiv({ cls: "azur-sess-scenesum" + (s.skipped ? " is-skipped" : ""), text: (s.skipped ? "Left out by the pipeline" + (s.skipReason ? ": " + s.skipReason : "") + ". " : "") + s.summary });
      this.playerEl = left.createDiv({ cls: "azur-sess-player" });
      this.renderPlayer();
      const lines = left.createDiv({ cls: "azur-sess-lines" });
      if (this.transcriptMissing) { lines.createDiv({ cls: "azur-sess-muted azur-sess-pad", text: this.transcriptMissing }); return; }
      const paraIds = M.sceneParagraphs(this.paras, s);
      if (!paraIds.length) { lines.createDiv({ cls: "azur-sess-muted azur-sess-pad", text: "The transcript has nothing at this time." }); return; }
      const hitsBy = new Map(), chipsBy = new Map();
      for (const [id, evs] of this.located) {
        for (const e of evs) {
          if (e.para < 0 || !paraIds.includes(e.para)) continue;
          if (e.fallback) { if (!chipsBy.has(e.para)) chipsBy.set(e.para, []); chipsBy.get(e.para).push({ id, e }); }
          else { if (!hitsBy.has(e.para)) hitsBy.set(e.para, []); hitsBy.get(e.para).push({ id, from: e.from, to: e.to }); }
        }
      }
      for (const i of paraIds) {
        const para = this.paras[i];
        const row = lines.createDiv({ cls: "azur-sess-line" + (this.playing !== null && this.playing >= para.start && this.playing < para.end ? " is-playing" : ""), attr: { "data-para": String(i) } });
        const margin = row.createDiv({ cls: "azur-sess-margin" });
        this.playButton(margin, para.start, "▶", "azur-sess-playline");
        margin.createSpan({ cls: "azur-sess-ts", text: para.ts });
        const text = row.createDiv({ cls: "azur-sess-text", attr: { lang: "ru" } });
        for (const piece of M.paragraphPieces(para.text, hitsBy.get(i) || [])) {
          if (!piece.ids.length) { text.appendText(piece.text); continue; }
          const ds = piece.ids.map((id) => this.review.decisions[id]?.status).filter(Boolean);
          const state = ds.length === piece.ids.length ? (ds.every((x) => x === "rejected" || x === "not_canon" || x === "dismissed") ? " is-dropped" : ds.some((x) => x === "staged" || x === "applied") ? " is-staged" : " is-parked") : "";
          const hot = text.createEl("button", { cls: "azur-sess-hot" + state + (piece.ids.includes(this.focusId) ? " is-focus" : ""), text: piece.text,
            attr: { type: "button", "aria-label": "Evidence for: " + piece.ids.map((id) => this.byId(id)?.summary || id).join("; ") } });
          hot.addEventListener("click", () => this.focusProposal(piece.ids.includes(this.focusId) && piece.ids.length > 1 ? piece.ids[(piece.ids.indexOf(this.focusId) + 1) % piece.ids.length] : piece.ids[0]));
        }
        for (const { id, e } of chipsBy.get(i) || []) {
          const chip = row.createDiv({ cls: "azur-sess-chiprow" });
          const b = this.btn(chip, M.hms(e.start) + " · " + (e.quote.length > 60 ? e.quote.slice(0, 58) + "…" : e.quote), () => this.focusProposal(id), "azur-sess-tschip" + (id === this.focusId ? " is-focus" : ""));
          b.setAttribute("title", "This quote runs across two paragraphs, so it is marked by its time");
        }
      }
    }
    renderRight(right) {
      const list = this.inScene(this.scene);
      const counts = M.queueCounts(list, this.review);
      const qrow = right.createDiv({ cls: "azur-sess-qrow", attr: { role: "group", "aria-label": "Queues" } });
      for (const q of ["quick", "needs_call", "parked"]) {
        const b = this.btn(qrow, "", () => { this.queue = q; this.openId = ""; this.mode = {}; this.render(); }, "azur-sess-queue" + (q === this.queue ? " is-on" : ""), { "aria-pressed": String(q === this.queue) });
        b.createSpan({ text: M.QUEUE_LABEL[q] });
        b.createSpan({ cls: "azur-sess-qn", text: String(counts[q]) });
      }
      qrow.createSpan({ cls: "azur-sess-grow" });
      if (this.queue === "quick" && counts.quick) this.btn(qrow, "Accept all " + counts.quick + " quick", () => this.acceptAllQuick(), "is-on");
      right.createEl("p", { cls: "azur-sess-hint", text: QUEUE_HINT[this.queue] });
      if (this.error) right.createDiv({ cls: "azur-sess-error", attr: { role: "alert" }, text: this.error });
      if (this.message) right.createDiv({ cls: "azur-sess-note", text: this.message });
      if (this.warnings.length) right.createDiv({ cls: "azur-sess-muted", text: "Skipped in the file: " + this.warnings.join(" ") });
      const cards = right.createDiv({ cls: "azur-sess-cards" });
      const shown = list.filter((p) => (this.queue === "parked" ? M.queueOf(p, this.review) === "parked" : M.isOpen(p, this.review) && M.queueOf(p, this.review) === this.queue));
      for (const p of shown) this.renderCard(cards, p);
      if (!shown.length) cards.createDiv({ cls: "azur-sess-clear", text: this.queue === "parked" ? "Nothing parked in this scene." : "This queue is clear for the scene." });
      const handled = list.filter((p) => this.review.decisions[p.id] && this.review.decisions[p.id].status !== "parked");
      if (handled.length) {
        cards.createDiv({ cls: "azur-sess-lab azur-sess-handledhead", text: "Handled in this scene: " + handled.length });
        for (const p of handled) {
          const d = this.review.decisions[p.id];
          const row = cards.createDiv({ cls: "azur-sess-handled" });
          row.createSpan({ cls: "azur-sess-chip azur-sess-status is-" + d.status, text: STATUS_WORD[d.status] || d.status });
          const ho = M.overrideOf(this.review, p.id);
          const moved = ho.targetPath ? " · into " + (ho.targetPath.startsWith("new:") ? "a new entry" : ho.targetName || baseName(ho.targetPath)) : p.type === "new_entry" && ho.title ? " · as " + ho.title : "";
          const tl = row.createSpan({ cls: "azur-sess-handledtitle", text: p.summary + (d.reason ? " · " + d.reason : "") + moved });
          tl.setAttribute("title", p.summary);
          if (d.status !== "applied") this.btn(row, "Undo", () => this.act(p, "undo"), "azur-sess-link", { "aria-label": "Undo: " + p.summary });
        }
      }
    }
    renderCard(parent, p) {
      const isOpen = this.openId === p.id;
      const mode = this.mode[p.id];
      const d = this.review.decisions[p.id];
      const card = parent.createEl("article", { cls: "azur-sess-card" + (isOpen ? " is-open" : "") + (this.focusId === p.id ? " is-focus" : ""), attr: { "data-id": p.id, "data-type": p.type } });
      const top = card.createDiv({ cls: "azur-sess-top" });
      top.createSpan({ cls: "azur-sess-chip azur-sess-type", text: M.TYPE_LABEL[p.type] });
      top.createSpan({ cls: "azur-sess-chip azur-sess-auth is-" + p.authority, text: M.AUTHORITY_LABEL[p.authority] });
      if (p.decidedAtTable) top.createSpan({ cls: "azur-sess-chip azur-sess-table", text: "Decided at the table" });
      if (p.audience === "gm_only") top.createSpan({ cls: "azur-sess-chip azur-sess-gm", text: "GM only" });
      if (p.mentions > 1) top.createSpan({ cls: "azur-sess-chip azur-sess-said", text: "said " + p.mentions + " times" });
      top.createSpan({ cls: "azur-sess-grow" });
      if (p.confidence !== null) top.createSpan({ cls: "azur-sess-lab", text: Math.round(p.confidence * 100) + "% sure" });
      if (p.evidence.length) this.playButton(top, p.evidence[0].start, "▶ " + M.hms(p.evidence[0].start), "azur-sess-tsbtn");
      card.createDiv({ cls: "azur-sess-cardtitle", text: p.summary || M.originalText(p) });
      const toggle = (m) => { this.mode = this.mode[p.id] === m ? {} : { [p.id]: m }; this.render(); };
      const ov = M.overrideOf(this.review, p.id);
      const re = ov.targetPath || "";
      const movable = !M.NOTES_ONLY.has(p.type) && p.type !== "contradiction";
      const trow = card.createDiv({ cls: "azur-sess-target" });
      trow.createSpan({ cls: "azur-sess-lab", text: re ? "Adding to" : this.verbOf(p) });
      const tpath = this.targetPath(p);
      const gone = !!re && !re.startsWith("new:") && !fileAt(re);
      const tname = trow.createSpan({ cls: "azur-sess-targetname" + (tpath && !gone ? "" : " is-missing"), text: p.type === "contradiction" ? baseName(p.proposed.note_path || p.target.path || p.target.name) : M.NOTES_ONLY.has(p.type) ? baseName(A.sessionNotesPath(FOLDER, this.file)) : this.targetWords(p) });
      if (tpath && !tpath.startsWith("New: ")) tname.setAttribute("title", tpath);
      if (re) trow.createSpan({ cls: "azur-sess-lab azur-sess-was", text: "(changed from " + this.suggestedWords(p) + ")" });
      if (movable) {
        this.btn(trow, "Change note", () => toggle("note"), "azur-sess-link", { "aria-expanded": String(mode === "note"), "aria-label": "Change note for: " + p.summary });
        if (re) this.btn(trow, "Reset to suggested", () => this.act(p, "retarget", { path: "" }), "azur-sess-link", { "aria-label": "Reset to the suggested note for: " + p.summary });
      }
      if (gone) trow.createSpan({ cls: "azur-sess-how", text: "The note you chose is not in the vault any more. Choose it again." });
      else if (p.target.uncertain && !re && M.NEEDS_TARGET.has(p.type)) trow.createSpan({ cls: "azur-sess-how", text: "Uncertain who this is: choose with Change note." });
      else if (!tpath && M.NEEDS_TARGET.has(p.type)) trow.createSpan({ cls: "azur-sess-how", text: "No note yet for “" + p.target.name + "”." });
      else if (p.type === "new_entry" && p.target.uncertain && !re) trow.createSpan({ cls: "azur-sess-how", text: "It may be someone already in the vault; if so, use Change note." });
      if (p.type === "tie" || p.type === "place_in_place") {
        const orow = card.createDiv({ cls: "azur-sess-target" });
        const word = p.type === "tie" ? "With" : "Inside";
        orow.createSpan({ cls: "azur-sess-lab", text: ov.otherPath ? (p.type === "tie" ? "Other side" : "Parent") : word });
        orow.createSpan({ cls: "azur-sess-targetname", text: this.otherWords(p) });
        if (ov.otherPath) orow.createSpan({ cls: "azur-sess-lab azur-sess-was", text: "(changed from " + (String(p.proposed[p.type === "tie" ? "other" : "outer"] || "?").replace(/^\[\[|\]\]$/g, "")) + ")" });
        this.btn(orow, p.type === "tie" ? "Change other side" : "Change parent", () => toggle("other"), "azur-sess-link", { "aria-expanded": String(mode === "other") });
        if (ov.otherPath) this.btn(orow, "Reset to suggested", () => this.act(p, "retargetOther", { path: "" }), "azur-sess-link", { "aria-label": "Reset to the suggested " + (p.type === "tie" ? "other side" : "parent") });
      }
      if (p.type === "new_entry" && !re) {
        const prev = this.stubPreview(p);
        const o = card.createDiv({ cls: "azur-sess-pathpreview" });
        if (prev.path) o.createSpan({ cls: "azur-sess-lab", text: (prev.existing ? "Would be made at " : "Will be made at ") + prev.path });
        if (prev.existing) o.createSpan({ cls: "azur-sess-how", text: "A note with that title is already there. Change the title, or use the existing note." });
      }
      const first = (this.located.get(p.id) || [])[0];
      if (first && first.quote) {
        const qb = card.createDiv({ cls: "azur-sess-quote", attr: { lang: "ru" } });
        const qbtn = this.btn(qb, "“" + first.quote + "”", () => this.showEvidence(p, first), "azur-sess-quotebtn");
        qbtn.setAttribute("title", "Show it in the transcript");
      }
      if (Object.hasOwn(this.review.edits, p.id)) card.createDiv({ cls: "azur-sess-edited", text: "Edited: " + this.review.edits[p.id] });

      if (mode === "edit") {
        const box = card.createDiv({ cls: "azur-sess-sub" });
        box.createDiv({ cls: "azur-sess-lab azur-sess-acc", text: "Edit what will be written" + (p.type === "tie" ? " (the period, like 0680..)" : "") });
        const ta = box.createEl("textarea", { cls: "azur-sess-input", attr: { rows: "3", "aria-label": "Text to write" } });
        ta.value = this.drafts[p.id] ?? (M.effectiveProposed(p, this.review)[M.editKey(p)] ?? "");
        ta.addEventListener("input", () => { this.drafts[p.id] = ta.value; });
        const row = box.createDiv({ cls: "azur-sess-acts" });
        this.btn(row, "Done", () => { const text = ta.value; delete this.drafts[p.id]; this.mode = {}; this.act(p, "edit", { text, original: M.originalText(p) }); }, "is-on");
        this.btn(row, "Back to the proposal", () => { delete this.drafts[p.id]; this.mode = {}; this.act(p, "edit", { text: "", original: M.originalText(p) }); }, "");
        setTimeout(() => ta.focus(), 0);
      } else if (mode === "reject") {
        const box = card.createDiv({ cls: "azur-sess-sub" });
        box.createDiv({ cls: "azur-sess-lab azur-sess-acc", text: "Why reject it?" });
        const row = box.createDiv({ cls: "azur-sess-acts" });
        for (const r of M.REJECT_REASONS) this.btn(row, r, () => this.act(p, "reject", { reason: r }), "azur-sess-small");
        box.createDiv({ cls: "azur-sess-muted", text: "The reason is kept with the decision, for the next run of the pipeline." });
      } else if (mode === "note" || mode === "other") {
        this.renderPicker(card, p, mode);
      } else if (mode === "title") {
        this.renderTitleForm(card, p);
      }

      if (isOpen) this.renderMore(card, p);

      const acts = card.createDiv({ cls: "azur-sess-acts" });
      const showBtn = () => this.btn(acts, isOpen ? "Hide the change" : "Show the change", () => { this.openId = isOpen ? "" : p.id; this.mode = {}; this.render(); }, "azur-sess-small is-dashed", { "aria-expanded": String(isOpen) });
      if (d && d.status === "parked") {
        this.btn(acts, "Back to the queue", () => this.act(p, "undo"), "azur-sess-small is-on");
        showBtn();
      } else if (p.type === "contradiction") {
        const np = p.proposed.note_path || p.target.path;
        if (np) this.btn(acts, "Open the note", () => this.openNote(np), "azur-sess-small is-on");
        this.btn(acts, "Not a mistake", () => this.act(p, "dismiss"), "azur-sess-small");
        this.btn(acts, "Park for later", () => this.act(p, "park"), "azur-sess-small");
        showBtn();
      } else {
        const accept = this.btn(acts, p.authority === "player_guess" ? "Keep as an idea" : "Accept", () => this.act(p, "accept"), "azur-sess-small is-on");
        const why = this.canStage(p);
        if (why) accept.setAttribute("title", why);
        if (M.editKey(p)) this.btn(acts, "Edit", () => toggle("edit"), "azur-sess-small" + (mode === "edit" ? " is-pressed" : ""), { "aria-expanded": String(mode === "edit") });
        this.btn(acts, "Reject", () => toggle("reject"), "azur-sess-small" + (mode === "reject" ? " is-pressed" : ""), { "aria-expanded": String(mode === "reject") });
        this.btn(acts, "Park for later", () => this.act(p, "park"), "azur-sess-small");
        this.btn(acts, "Table talk, not canon", () => this.act(p, "notCanon"), "azur-sess-small");
        if (p.type === "new_entry" && !re) this.btn(acts, "Edit title", () => toggle("title"), "azur-sess-small" + (mode === "title" ? " is-pressed" : ""), { "aria-expanded": String(mode === "title") });
        showBtn();
      }
    }
    // The compact picker for "Change note" (and "Change other side" / "Change parent"): this session's names, new entries
    // staged in it, and a search of the vault's world notes (the entry form's own note picker).
    renderPicker(card, p, mode) {
      const other = mode === "other";
      const key = other ? "otherPath" : "targetPath";
      const now = M.overrideOf(this.review, p.id)[key] || "";
      const action = other ? "retargetOther" : "retarget";
      const box = card.createDiv({ cls: "azur-sess-sub" });
      box.createDiv({ cls: "azur-sess-lab azur-sess-acc", text: other ? (p.type === "tie" ? "Who is the other side of the tie?" : "Which place is it inside?") : p.type === "new_entry" ? "Add to an existing note instead of making a new one" : "Which note should this be added to?" });
      const row = box.createDiv({ cls: "azur-sess-acts" });
      const seen = new Set();
      const choose = (path, name) => { this.mode = {}; this.act(p, action, { path, name }); };
      for (const n of this.file.names.filter((x) => x.status === "EXISTING" && x.mapsTo).sort((a, b) => b.heard - a.heard)) {
        if (seen.size >= 8 || seen.has(n.mapsTo) || !fileAt(n.mapsTo) || !inWorld(n.mapsTo)) continue;
        seen.add(n.mapsTo);
        this.btn(row, n.group, () => choose(n.mapsTo, baseName(n.mapsTo)), "azur-sess-small" + (now === n.mapsTo ? " is-on" : ""), { title: n.mapsTo });
      }
      for (const x of this.file.proposals.filter((y) => y.type === "new_entry" && y.id !== p.id && this.review.staged.includes(y.id) && !M.chosenTarget(this.review, y.id))) {
        this.btn(row, "New: " + this.titleOf(x), () => choose("new:" + x.id, ""), "azur-sess-small" + (now === "new:" + x.id ? " is-on" : ""), { title: "The new entry staged in this session" });
      }
      this.btn(row, "Search the vault…", () => this.pickTarget(p, other ? "other" : "note"), "azur-sess-small");
      if (now) this.btn(row, "Reset to suggested", () => { this.mode = {}; this.act(p, action, { path: "" }); }, "azur-sess-small");
      box.createDiv({ cls: "azur-sess-muted", text: "Names from this session's name list, new entries you staged, or any entry you can see in this world. Your choice is kept with the review." });
    }
    // The title and type of a new note, checked as they are typed, with where the note would go.
    renderTitleForm(card, p) {
      const box = card.createDiv({ cls: "azur-sess-sub" });
      box.createDiv({ cls: "azur-sess-lab azur-sess-acc", text: "Title and type of the new note" });
      const ov = M.overrideOf(this.review, p.id);
      const original = M.norm(p.proposed.name || p.target.name);
      const input = box.createEl("input", { cls: "azur-sess-textinput", attr: { type: "text", "aria-label": "Title of the new note" } });
      input.value = this.drafts[p.id + ":title"] ?? this.titleOf(p);
      const choices = typeChoices();
      const cur = this.typeOf(p);
      let select = null;
      if (choices.length) {
        select = box.createEl("select", { cls: "azur-sess-select", attr: { "aria-label": "Type of the new note" } });
        for (const c of choices) select.createEl("option", { value: c.type + "/" + c.category, text: c.type === "Encyclopedia" ? c.category : c.type + ": " + c.category });
        select.value = this.drafts[p.id + ":type"] ?? cur.type + "/" + cur.category;
      }
      const preview = box.createDiv({ cls: "azur-sess-pathpreview" });
      const row = box.createDiv({ cls: "azur-sess-acts" });
      const done = this.btn(row, "Done", () => {
        const title = M.norm(input.value);
        const kind = select ? select.value : "";
        delete this.drafts[p.id + ":title"]; delete this.drafts[p.id + ":type"];
        this.mode = {};
        this.dispatch({ type: "retitle", id: p.id, title, original });
        this.dispatch({ type: "retype", id: p.id, entryType: kind, original: categoryFor(p.proposed.category).type + "/" + categoryFor(p.proposed.category).category });
        this.error = ""; this.message = "";
        this.render();
      }, "is-on");
      this.btn(row, "Back to the suggested title", () => {
        delete this.drafts[p.id + ":title"]; delete this.drafts[p.id + ":type"];
        this.mode = {};
        this.dispatch({ type: "retitle", id: p.id, title: "" });
        this.dispatch({ type: "retype", id: p.id, entryType: "" });
        this.render();
      }, "");
      const check = () => {
        preview.empty();
        this.drafts[p.id + ":title"] = input.value;
        if (select) this.drafts[p.id + ":type"] = select.value;
        const v = M.validateTitle(input.value);
        let ok = v.ok;
        if (!v.ok) preview.createDiv({ cls: "azur-sess-error", attr: { role: "alert" }, text: v.message });
        else {
          const prev = this.stubPreview(p, { title: M.norm(input.value), entryType: select ? select.value : "" });
          if (prev.error) { ok = false; preview.createDiv({ cls: "azur-sess-error", attr: { role: "alert" }, text: prev.error }); }
          else if (prev.existing) {
            ok = false;
            preview.createDiv({ cls: "azur-sess-error", attr: { role: "alert" }, text: "A note named “" + baseName(prev.path) + "” is already there (" + prev.existing + "). It is never overwritten." });
            this.btn(preview, "Use the existing note instead", () => {
              delete this.drafts[p.id + ":title"]; delete this.drafts[p.id + ":type"];
              this.mode = {};
              this.act(p, "retarget", { path: prev.existing, name: baseName(prev.existing) });
            }, "azur-sess-small is-on");
          } else preview.createSpan({ cls: "azur-sess-lab", text: "Will be made at " + prev.path });
        }
        done.disabled = !ok;
      };
      input.addEventListener("input", check);
      if (select) select.addEventListener("change", check);
      check();
      setTimeout(() => input.focus(), 0);
      if (ov.title) box.createDiv({ cls: "azur-sess-muted", text: "Suggested: " + original + ". Other proposals that link to the suggested title follow the new one when you apply." });
    }
    renderMore(card, p) {
      const more = card.createDiv({ cls: "azur-sess-more" });
      more.createEl("p", { cls: "azur-sess-muted", text: M.AUTHORITY_NOTE[p.authority] + (p.audience === "gm_only" ? " GM only: written inside a secret callout, so players do not see it." : "") + (p.decidedAtTable ? " The table settled it out loud." : "") });
      if (p.reasoning) more.createEl("p", { cls: "azur-sess-reason", text: "Why the pipeline thinks so: " + p.reasoning });
      if (p.revisedFrom) more.createEl("p", { cls: "azur-sess-muted", text: "Revised from an earlier reading: " + (typeof p.revisedFrom === "string" ? p.revisedFrom : JSON.stringify(p.revisedFrom)) });
      const evs = this.located.get(p.id) || [];
      if (evs.length) {
        more.createDiv({ cls: "azur-sess-lab azur-sess-subhead", text: evs.length > 1 ? "Evidence: said " + p.mentions + " times, " + evs.length + " quotes" : "Evidence" });
        for (const e of evs) {
          const row = more.createDiv({ cls: "azur-sess-evrow" });
          this.playButton(row, e.start, "▶ " + M.hms(e.start), "azur-sess-tsbtn");
          const q = this.btn(row, e.quote || "(no quote)", () => this.showEvidence(p, e), "azur-sess-evquote", { lang: "ru", title: e.fallback ? "Found by its time only" : "Show it in the transcript" });
          if (e.fallback) q.addClass("is-fallback");
        }
      }
      if (p.type === "contradiction") {
        more.createDiv({ cls: "azur-sess-lab azur-sess-subhead", text: "The recording against the vault" });
        const sides = more.createDiv({ cls: "azur-sess-sides" });
        const a = sides.createDiv({ cls: "azur-sess-side" });
        a.createDiv({ cls: "azur-sess-lab", text: "In the recording" });
        a.createDiv({ text: String(p.proposed.transcript_says || "") });
        const b = sides.createDiv({ cls: "azur-sess-side" });
        b.createDiv({ cls: "azur-sess-lab", text: "In the note " + baseName(p.proposed.note_path || p.target.path || "") });
        b.createDiv({ text: String(p.proposed.note_says || "") });
        more.createEl("p", { cls: "azur-sess-muted", text: "Contradictions are never applied. Open the note to change it by hand, or mark it as not a mistake." });
        return;
      }
      more.createDiv({ cls: "azur-sess-lab azur-sess-subhead", text: "The change, exactly as it will be written" });
      const holder = more.createDiv({ cls: "azur-sess-diffholder" });
      holder.createDiv({ cls: "azur-sess-muted", text: "Working out the change…" });
      this.planFor(p).then((plan) => {
        if (!holder.isConnected) return;
        holder.empty();
        if (plan.error) { holder.createDiv({ cls: "azur-sess-error", text: plan.error }); return; }
        const it = plan.items[p.id];
        if (!it || !it.ok) {
          holder.createDiv({ cls: "azur-sess-error", text: (it && it.kind === "conflict" ? "Conflict: " : "Cannot be written yet: ") + (it ? it.message : "unknown") });
          if (it && it.kind === "collision" && it.existing) this.btn(holder, "Use the existing note instead", () => this.act(p, "retarget", { path: it.existing, name: baseName(it.existing) }), "azur-sess-small is-on");
          return;
        }
        for (const note of plan.notes.filter((n) => n.ids.includes(p.id))) this.renderDiff(holder, note);
        holder.createDiv({ cls: "azur-sess-lab azur-sess-src", text: "Source: " + A.sourceLink(this.file, p).replace(/^\(|\)$/g, "") });
      });
    }
    renderDiff(parent, note) {
      const box = parent.createDiv({ cls: "azur-sess-diff" });
      const head = box.createDiv({ cls: "azur-sess-file" });
      head.createSpan({ text: note.path });
      head.createSpan({ cls: "azur-sess-lab azur-sess-acc", text: note.created ? "new note" : "changed" });
      for (const r of A.diffHunks(A.lineDiff(note.before, note.after), 2)) {
        const row = box.createDiv({ cls: "azur-sess-drow" + (r.op === "+" ? " is-add" : r.op === "-" ? " is-del" : r.op === "…" ? " is-gap" : "") });
        row.createSpan({ cls: "azur-sess-dop", text: r.op === " " ? "" : r.op });
        row.createSpan({ cls: "azur-sess-dtext", text: r.t });
      }
    }
    renderStage() {
      const bar = this.stageEl;
      if (!bar || !bar.isConnected || !this.file) return;
      bar.empty();
      const counts = M.stagedCounts(this.file, this.review, (p) => this.targetPath(p));
      if (this.review.applied.length) {
        const notes = A.receiptNotes(this.review.applied);
        const ids = this.review.applied.reduce((n, r) => n + r.proposals.length, 0);
        const rec = bar.createDiv({ cls: "azur-sess-receipt" });
        rec.createSpan({ cls: "azur-sess-mark", text: "✓" });
        const words = rec.createDiv({ cls: "azur-sess-receiptwords" });
        words.createSpan({ cls: "azur-sess-h", text: "Applied to " + notes.length + " note" + (notes.length === 1 ? "" : "s") });
        words.createSpan({ cls: "azur-sess-lab", text: ids + " change" + (ids === 1 ? "" : "s") + " written · each links to its moment in the transcript · before and after kept in the review file" });
        const chips = rec.createDiv({ cls: "azur-sess-chips" });
        for (const n of notes.slice(0, 5)) chips.createSpan({ cls: "azur-sess-notechip", text: baseName(n.path), attr: { title: n.path } });
        if (notes.length > 5) chips.createSpan({ cls: "azur-sess-notechip", text: "+" + (notes.length - 5) });
        const rv = this.btn(rec, "Revert this session", () => this.startRevert(), "azur-sess-revert");
        rv.disabled = this.busy;
      }
      const st = bar.createDiv({ cls: "azur-sess-staged" });
      st.createSpan({ cls: "azur-sess-count", text: counts.staged + " staged in " + counts.notes + " note" + (counts.notes === 1 ? "" : "s") });
      const chips = st.createDiv({ cls: "azur-sess-chips" });
      for (const n of counts.perNote.slice(0, 6)) chips.createSpan({ cls: "azur-sess-notechip", text: n.name + " ×" + n.n, attr: { title: n.path } });
      if (counts.perNote.length > 6) chips.createSpan({ cls: "azur-sess-notechip", text: "+" + (counts.perNote.length - 6) });
      st.createSpan({ cls: "azur-sess-grow" });
      const msg = this.busy ? "Working…" : this.message || "Each change links back to its moment in the recording.";
      st.createSpan({ cls: "azur-sess-stagemsg", text: msg });
      const apply = this.btn(st, "Apply " + counts.staged + " to the vault", () => this.startApply(), "is-on azur-sess-apply");
      apply.disabled = this.busy || !counts.staged;
    }
  }
  return SessionView;
}

function openPicker(plugin, onChoose) {
  const obsidian = require("obsidian");
  const files = proposalFiles(plugin.app);
  class Picker extends obsidian.FuzzySuggestModal {
    constructor() { super(plugin.app); this.setPlaceholder("Choose the session to review"); }
    getItems() { return files; }
    getItemText(f) { return f.basename; }
    onChooseItem(f) { onChoose(f.path); }
  }
  new Picker().open();
}

// ---------- registration ----------

function azurSessionReview(plugin) {
  const app = plugin.app;
  const View = defineView(plugin);
  plugin.registerView(VIEW_TYPE, (leaf) => new View(leaf));
  const open = async (path) => {
    try {
      const ws = app.workspace;
      let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { file: path || "" } });
      } else if (leaf.view instanceof View && path) await leaf.view.setFile(path);
      await ws.revealLeaf(leaf);
    } catch (e) { console.error("Lorebook Session review: open failed", e); }
  };
  plugin.addCommand({
    id: "open-session-review", name: "Open Session review",
    callback: () => {
      const files = proposalFiles(app);
      if (files.length > 1) openPicker(plugin, (path) => open(path));
      else open(files.length ? files[0].path : "");
    },
  });
}

module.exports = { VIEW_TYPE, azurSessionReview, proposalFiles, reviewPathOf };

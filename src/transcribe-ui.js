"use strict";

// ---------- Local transcription: the settings section, the plan and transcribe windows, the status bar ----------
// Desktop only. On a phone the settings section says so and shows no controls, and no command is added.
// Plain DOM and floats/flex only (no CSS grid), classes azur-tr-*.

const { LOREBOOK_SESSIONS_FOLDER } = require("./config");
const setup = require("./transcribe-setup");
const run = require("./transcribe-run");

const SECTION = "Transcription (local)";
const LANGUAGE_CHOICES = [["ru", "Russian"], ["en", "English"], ["auto", "Detect the language"]];
const DEVICE_CHOICES = [["auto", "Automatic (GPU if usable, else processor)"], ["cpu", "Processor only"], ["cuda", "NVIDIA GPU"]];

// plugin.transcribeDeps is a seam for tests: fake fs and child_process in place of the real ones.
const depsOf = (plugin) => plugin.transcribeDeps || setup.nodeDeps();
const obsidianModule = () => require("obsidian");
const isMobile = () => { const o = obsidianModule(); return !!(o.Platform && o.Platform.isMobile) || !setup.isDesktop(); };
const settingsOf = (plugin) => plugin.settings.transcribe || (plugin.settings.transcribe = setup.cleanSettings({}));
const save = (plugin) => plugin.saveSettings().catch((e) => console.error("Lorebook: could not save the transcription settings", e));
const vaultBase = (plugin) => { const a = plugin.app.vault.adapter; return a && typeof a.getBasePath === "function" ? a.getBasePath() : ""; };
const modelLabel = (id) => id + " (about " + setup.formatBytes(setup.MODELS[id].bytes) + ")";

function copyText(text) {
  const { Notice } = obsidianModule();
  try { navigator.clipboard.writeText(String(text)); new Notice("Copied."); } catch (e) { new Notice("Could not copy to the clipboard."); }
}

function openFolder(folder, deps) {
  try { deps.fs.mkdirSync(folder, { recursive: true }); } catch (e) { /* shown below if it cannot be opened */ }
  try {
    const electron = window.require && window.require("electron");
    if (electron && electron.shell && electron.shell.openPath) { electron.shell.openPath(folder); return; }
  } catch (e) { /* fall through */ }
  new (obsidianModule().Notice)("Could not open the folder. It is at: " + folder, 8000);
}

/** The path of a file chosen with an <input type="file">. Newer Electron removed File.path; webUtils replaced it. */
function pathOfFile(file) {
  try {
    const electron = window.require && window.require("electron");
    if (electron && electron.webUtils && electron.webUtils.getPathForFile) { const p = electron.webUtils.getPathForFile(file); if (p) return p; }
  } catch (e) { /* fall through */ }
  return file && file.path ? String(file.path) : "";
}

const chooseFile = (onPath, onMissing) => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = setup.isDesktop() ? run.AUDIO_EXTENSIONS.map((e) => "." + e).join(",") + ",audio/*,video/*" : "";
  input.addEventListener("change", () => {
    const f = input.files && input.files[0];
    const p = f ? pathOfFile(f) : "";
    if (p) onPath(p); else if (f) onMissing(f.name);
  });
  input.click();
};

const div = (parent, cls, text) => parent.createDiv({ cls, text });
function button(parent, label, onClick, opts = {}) {
  const b = parent.createEl("button", { text: label, cls: opts.cta ? "mod-cta" : opts.warn ? "mod-warning" : "" });
  if (opts.disabled) b.disabled = true;
  b.addEventListener("click", onClick);
  return b;
}
function bar(parent) {
  const outer = div(parent, "azur-tr-bar");
  outer.setAttribute("role", "progressbar");
  const fill = div(outer, "azur-tr-bar-fill");
  return { outer, set(fraction) { fill.style.width = Math.round(Math.max(0, Math.min(1, fraction || 0)) * 100) + "%"; outer.setAttribute("aria-valuenow", String(Math.round((fraction || 0) * 100))); } };
}

// ---------- the install, one at a time for the whole plugin ----------

function installerOf(plugin) {
  if (!plugin.transcribeInstall) plugin.transcribeInstall = { phase: "idle", lines: [], step: "", index: 0, count: 0, fraction: null, note: "", result: null, abort: null, listeners: new Set() };
  return plugin.transcribeInstall;
}
const notify = (ins) => { for (const fn of [...ins.listeners]) { try { fn(); } catch (e) { console.error("Lorebook: install listener failed", e); } } };

async function startInstall(plugin, plan) {
  const deps = depsOf(plugin);
  const ins = installerOf(plugin);
  if (!deps || ins.phase === "running") return;
  Object.assign(ins, { phase: "running", lines: [], step: "", index: 0, count: plan.steps.length, fraction: null, note: "", result: null, abort: new AbortController() });
  notify(ins);
  const res = await setup.runInstall(deps, plan, (p) => {
    if (p.stage === "step" || p.stage === "skip") { ins.step = p.title; ins.index = p.index; ins.fraction = null; ins.note = ""; if (p.stage === "skip") ins.lines.push(p.title + ": already done"); }
    else if (p.stage === "percent") { ins.fraction = p.fraction; ins.note = p.line || ""; }
    else if (p.stage === "line") { ins.lines.push(p.line); if (ins.lines.length > 300) ins.lines.shift(); ins.note = p.line; }
    notify(ins);
  }, ins.abort.signal);
  ins.result = res;
  ins.phase = res.ok ? "done" : res.cancelled ? "cancelled" : "failed";
  ins.abort = null;
  notify(ins);
  new (obsidianModule().Notice)(res.ok ? "Lorebook: the local speech engine is ready." : "Lorebook: " + res.message, res.ok ? 6000 : 12000);
}

// ---------- the plan window ----------

function planModal(plugin, env, opts) {
  const obsidian = obsidianModule();
  const deps = depsOf(plugin);
  const s = settingsOf(plugin);
  const folder = setup.engineFolderOf(deps, s);
  const choice = { model: opts.model || s.model, ffmpegHelper: !env.ffmpeg.ok, gpuLibs: false };
  class PlanModal extends obsidian.Modal {
    onOpen() {
      this.titleEl.setText("Install the local speech engine");
      this.contentEl.addClass("azur-tr-modal");
      this.draw();
    }
    plan() {
      const effectiveHelper = choice.ffmpegHelper && !env.ffmpeg.ok;
      const specs = setup.packageSpecs({ ffmpegHelper: effectiveHelper, gpuLibs: choice.gpuLibs });
      const paths = setup.enginePaths(folder, deps.platform);
      return setup.installPlan({
        engineFolder: folder, platform: deps.platform, model: choice.model, python: env.python.chosen || undefined, ffmpegFound: env.ffmpeg.ok, ffmpegHelper: effectiveHelper, gpuLibs: choice.gpuLibs,
        done: setup.completedSteps(deps, paths, choice.model, specs.join(" ")),
      });
    }
    draw() {
      const el = this.contentEl;
      el.empty();
      const plan = this.plan();
      const problems = setup.planProblems(plan, env);
      div(el, "azur-tr-lead", "Nothing is downloaded until you press Install. This is everything it will do.");
      new obsidian.Setting(el).setName("Speech model").setDesc("Bigger models hear names and rare words better and run slower.").addDropdown((d) => {
        for (const id of setup.MODEL_IDS) d.addOption(id, modelLabel(id));
        d.setValue(choice.model).onChange((v) => { choice.model = v; this.draw(); });
      });
      if (!env.ffmpeg.ok) {
        new obsidian.Setting(el).setName("ffmpeg was not found").setDesc("Lorebook can add a small ffmpeg (about 30 MB, from pypi.org) inside the engine, so you need nothing else. Without it the audio is still decoded, by a library that comes with the speech engine.")
          .addToggle((t) => t.setValue(choice.ffmpegHelper).onChange((v) => { choice.ffmpegHelper = v; this.draw(); }));
      }
      if (env.gpu.ok) {
        new obsidian.Setting(el).setName("Also install the NVIDIA libraries").setDesc("Found " + env.gpu.name + ". The CUDA libraries add about 1.3 GB and let the GPU transcribe, much faster. They have not been verified on a real machine yet; the processor is used if they fail. Optional.")
          .addToggle((t) => t.setValue(choice.gpuLibs).onChange((v) => { choice.gpuLibs = v; this.draw(); }));
      }
      div(el, "azur-tr-where", "Folder, on this computer only and outside the vault: " + plan.folder);
      const list = el.createEl("ol", { cls: "azur-tr-steps" });
      for (const step of plan.steps) {
        const li = list.createEl("li", { cls: step.done ? "is-done" : "" });
        div(li, "azur-tr-step-title", step.title + (step.done ? " (already done)" : ""));
        const meta = step.network ? "Download about " + setup.formatBytes(step.bytes) + " from " + step.host : "On this computer, no download";
        if (!step.done) div(li, "azur-tr-step-meta", meta);
        div(li, "azur-tr-step-detail", step.detail);
      }
      if (plan.hosts.length) div(el, "azur-tr-hosts", "Network, only now and only to: " + plan.hosts.map((h) => h.host + " (" + h.also + ") for " + h.why).join("; ") + ". Transcribing a recording later uses no network at all, and the audio never leaves this computer.");
      else div(el, "azur-tr-hosts", "Nothing needs downloading: everything is already here.");
      div(el, "azur-tr-totals", "Download about " + setup.formatBytes(plan.downloadBytes) + ". Disk needed about " + setup.formatBytes(plan.diskBytes) + (env.disk.freeBytes != null ? " (" + setup.formatBytes(env.disk.freeBytes) + " free)" : "") + ". Time about " + plan.minutes + " minutes or more, depending on the connection. You can cancel and carry on later.");
      for (const p of problems) div(el, "azur-tr-problem", p);
      const row = el.createDiv({ cls: "modal-button-container" });
      button(row, "Install", () => { this.close(); startInstall(plugin, this.plan()); }, { cta: true, disabled: problems.length > 0 });
      button(row, "Copy this plan", () => copyText(setup.describePlan(plan)));
      button(row, "Cancel", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }
  return new PlanModal(plugin.app);
}

async function openPlan(plugin, opts = {}) {
  const deps = depsOf(plugin);
  if (!deps) return;
  const s = settingsOf(plugin);
  const folder = setup.engineFolderOf(deps, s);
  const bad = setup.validateEngineFolder(folder, { vaultBase: vaultBase(plugin), platform: deps.platform });
  if (bad) { new (obsidianModule().Notice)("Lorebook: " + bad, 10000); return; }
  const wait = new (obsidianModule().Notice)("Lorebook: checking this computer\u2026", 0);
  let env;
  try { env = await setup.detectEnvironment(deps, { pythonPath: s.pythonPath, ffmpegPath: s.ffmpegPath, engineFolder: folder }); }
  finally { if (wait.hide) wait.hide(); }
  plugin.transcribeEnv = env;
  planModal(plugin, env, opts).open();
}

// ---------- the settings section ----------

function azurTranscribeSettings(plugin, container, rerender) {
  const obsidian = obsidianModule();
  container.empty();
  container.addClass("azur-tr");
  if (isMobile()) {
    div(container, "azur-tr-note", "Local transcription needs the desktop app: it runs a speech engine on your computer. Nothing here works on a phone or tablet. A transcript made on the desktop syncs like any other note.");
    return;
  }
  const deps = depsOf(plugin);
  if (!deps) { div(container, "azur-tr-note", "Local transcription could not start here: Obsidian did not allow access to the computer."); return; }
  const s = settingsOf(plugin);
  const ins = installerOf(plugin);
  const draw = () => { container.empty(); build(); };
  const build = () => {
    const folder = setup.engineFolderOf(deps, s);
    const status = setup.engineStatus(deps, folder, s.model);
    const paths = setup.enginePaths(folder, deps.platform);
    const state = setup.readState(deps, paths);

    div(container, "azur-tr-lead", "Turn a session recording into a transcript note, on this computer. The audio never leaves it: the network is used only while you install, to fetch the Python libraries from pypi.org and the speech model from huggingface.co.");
    const line = div(container, "azur-tr-status azur-tr-" + status.state, status.message);
    line.setAttribute("role", "status");

    // the environment, as found
    const env = plugin.transcribeEnv;
    const table = div(container, "azur-tr-env");
    const row = (name, value, bad) => { const r = div(table, "azur-tr-env-row" + (bad ? " is-bad" : "")); div(r, "azur-tr-env-name", name); div(r, "azur-tr-env-value", value); };
    if (env) {
      row("Python", env.python.ok ? env.python.chosen.text + " (" + env.python.chosen.label + ")" : env.python.problem, !env.python.ok);
      row("ffmpeg", env.ffmpeg.ok ? env.ffmpeg.version + (env.ffmpeg.source === "user" ? " (your path)" : " (on PATH)") : "Not found. The installer can add a small one.", false);
      row("NVIDIA GPU", env.gpu.ok ? env.gpu.name + ", driver " + env.gpu.driver : "None found. The processor is used, which is fine.", false);
      row("Disk", env.disk.freeBytes != null ? setup.formatBytes(env.disk.freeBytes) + " free where the engine lives" : "Free space unknown", false);
      row("Processor threads", String(env.cpu.threads), false);
    } else div(table, "azur-tr-env-empty", "Press Check this computer to see what is installed here: Python, ffmpeg, a GPU and free disk space.");
    new obsidian.Setting(container).setName("Check this computer").setDesc("Looks for Python 3.9 to 3.14, ffmpeg and an NVIDIA GPU. Installs nothing.")
      .addButton((b) => b.setButtonText("Check").onClick(async () => {
        b.setDisabled(true).setButtonText("Checking\u2026");
        try { plugin.transcribeEnv = await setup.detectEnvironment(deps, { pythonPath: s.pythonPath, ffmpegPath: s.ffmpegPath, engineFolder: folder }); }
        finally { draw(); }
      }));

    // where it lives
    const where = new obsidian.Setting(container).setName("Engine folder")
      .setDesc("On this computer only, outside the vault, so the vault's sync never copies the Python environment or the multi-gigabyte models. Currently: " + folder);
    where.addButton((b) => b.setButtonText("Open folder").onClick(() => openFolder(folder, deps)));
    where.addText((t) => t.setPlaceholder("Another folder (full path)").setValue(s.engineFolder || "").onChange(async (v) => {
      const next = v.trim();
      const bad = next ? setup.validateEngineFolder(next, { vaultBase: vaultBase(plugin), platform: deps.platform }) : "";
      if (bad) { new obsidian.Notice("Lorebook: " + bad, 8000); return; }
      s.engineFolder = next;
      await save(plugin);
    }));
    new obsidian.Setting(container).setName("Python and ffmpeg (optional)")
      .setDesc("Leave empty to find them automatically. Give the full path of python.exe or ffmpeg.exe to use a particular one.")
      .addText((t) => t.setPlaceholder("Python").setValue(s.pythonPath || "").onChange(async (v) => { s.pythonPath = v.trim(); await save(plugin); }))
      .addText((t) => t.setPlaceholder("ffmpeg").setValue(s.ffmpegPath || "").onChange(async (v) => { s.ffmpegPath = v.trim(); await save(plugin); }));

    // choices
    new obsidian.Setting(container).setName("Speech model").setDesc("small is quick and misses names; medium is the usual choice; large-v3 is the most accurate and the slowest. " + setup.MODELS[s.model].note + " Installed: " + (status.installedModels && status.installedModels.length ? status.installedModels.join(", ") : "none") + ".")
      .addDropdown((d) => {
        for (const id of setup.MODEL_IDS) d.addOption(id, modelLabel(id));
        d.setValue(s.model).onChange(async (v) => { s.model = v; await save(plugin); draw(); });
      });
    const speed = state.lastSpeed && state.lastSpeed.xrt > 0 ? "Last measured here: " + run.formatSpeed(state.lastSpeed.xrt) + " with " + state.lastSpeed.model + " (" + (state.lastSpeed.device || "processor") + "), so an hour of audio takes about " + run.formatDuration(3600 / state.lastSpeed.xrt) + "." : "How fast it is depends on your computer, and a long session can take hours on a processor. After the first run this shows what was measured here, and the progress view uses it for the time left.";
    div(container, "azur-tr-speed", speed);
    new obsidian.Setting(container).setName("Language").setDesc("The language spoken in the recording.")
      .addDropdown((d) => { for (const [v, l] of LANGUAGE_CHOICES) d.addOption(v, l); d.setValue(s.language).onChange(async (v) => { s.language = v; await save(plugin); }); });
    new obsidian.Setting(container).setName("Compute device").setDesc("Automatic uses an NVIDIA GPU (float16) when its libraries are installed and works, otherwise the processor (int8, all logical cores).")
      .addDropdown((d) => { for (const [v, l] of DEVICE_CHOICES) d.addOption(v, l); d.setValue(s.device).onChange(async (v) => { s.device = v; await save(plugin); }); });

    // install, progress, remove
    const busy = ins.phase === "running";
    const act = new obsidian.Setting(container).setName(status.state === "ready" ? "Install another model or repair" : status.state === "repair" ? "Repair" : "Install")
      .setDesc("Shows exactly what will be downloaded, from where, and how big it is, before anything happens. Steps already done are skipped.");
    act.addButton((b) => b.setButtonText(status.state === "not-installed" ? "Install\u2026" : "Repair or add a model\u2026").setCta().setDisabled(busy).onClick(() => openPlan(plugin)));
    if (status.state !== "not-installed") act.addButton((b) => b.setButtonText("Uninstall\u2026").setWarning().setDisabled(busy).onClick(() => uninstallModal(plugin, folder, deps, draw).open()));
    const jobs = plugin.sessionTranscription ? plugin.sessionTranscription.listJobs() : [];
    if (jobs.some((j) => j.status === "done")) {
      new obsidian.Setting(container).setName("Finished jobs").setDesc("Each finished job keeps its recognised text so name corrections can be reviewed. Clear them to free the space.")
        .addButton((b) => b.setButtonText("Clear finished jobs").onClick(() => { new obsidian.Notice("Lorebook: removed " + plugin.sessionTranscription.clearFinishedJobs() + " finished job(s)."); draw(); }));
    }
    const prog = div(container, "azur-tr-progress");
    if (ins.phase !== "idle") {
      const head = div(prog, "azur-tr-progress-head", ins.phase === "running" ? "Step " + (ins.index + 1) + " of " + ins.count + ": " + ins.step : ins.phase === "done" ? "The speech engine is installed." : ins.result ? ins.result.message : "");
      head.setAttribute("role", "status");
      if (ins.phase === "running") {
        const b = bar(prog);
        if (ins.fraction != null) b.set(ins.fraction); else prog.addClass("is-busy");
        div(prog, "azur-tr-progress-line", ins.note);
        button(prog, "Cancel", () => { if (ins.abort) ins.abort.abort(); });
      } else if (ins.phase === "failed" || ins.phase === "cancelled") {
        if (ins.result && ins.result.details) button(prog, "Copy details", () => copyText(ins.result.details));
        if (ins.phase === "failed") div(prog, "azur-tr-hint", "Nothing is lost: install again and it carries on from the step that failed.");
      }
    }
    div(container, "azur-tr-note", "Privacy: recordings and transcripts are read and written on this computer only. Transcribing uses no network at all. The recordings folder \u201c" + LOREBOOK_SESSIONS_FOLDER + "\u201d stays excluded from the world, the player export and Hindsight.");
  };
  // a settings page that was closed stops listening at the next update
  const listener = () => { if (container.isConnected === false) ins.listeners.delete(listener); else draw(); };
  ins.listeners.add(listener);
  build();
}

function uninstallModal(plugin, folder, deps, done) {
  const obsidian = obsidianModule();
  class UninstallModal extends obsidian.Modal {
    onOpen() {
      this.titleEl.setText("Remove the speech engine?");
      const size = setup.folderSize(deps, folder);
      div(this.contentEl, "azur-tr-lead", "This deletes " + folder + " (" + setup.formatBytes(size) + "): the Python environment, the downloaded models and any unfinished transcription jobs. Your notes and recordings are not touched. You can install again later.");
      const row = this.contentEl.createDiv({ cls: "modal-button-container" });
      button(row, "Remove " + setup.formatBytes(size), () => {
        const r = setup.uninstall(deps, folder, { vaultBase: vaultBase(plugin) });
        new obsidian.Notice("Lorebook: " + r.message, 8000);
        this.close();
        if (done) done();
      }, { warn: true });
      button(row, "Keep it", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }
  return new UninstallModal(plugin.app);
}

// ---------- the transcribe window ----------

function reviewModal(plugin, jobId) {
  const obsidian = obsidianModule();
  class ReviewModal extends obsidian.Modal {
    onOpen() {
      this.titleEl.setText("Names corrected from your notes");
      const api = plugin.sessionTranscription;
      const saved = api.corrections(jobId) || { summary: [], disabled: [] };
      const off = new Set(saved.disabled || []);
      const el = this.contentEl;
      el.addClass("azur-tr-modal");
      div(el, "azur-tr-lead", "Each line is a spelling the recogniser produced that looks like a name in your notes. Untick the ones that are wrong, then rewrite the note. The recognised text is kept, so nothing is lost.");
      if (!saved.summary.length) div(el, "azur-tr-note", "No names were corrected.");
      const list = el.createDiv({ cls: "azur-tr-corrections" });
      for (const c of saved.summary) {
        const key = c.from + ">" + c.to;
        const label = list.createEl("label", { cls: "azur-tr-correction" });
        const box = label.createEl("input", { attr: { type: "checkbox" } });
        box.checked = !off.has(key);
        box.addEventListener("change", () => { if (box.checked) off.delete(key); else off.add(key); });
        label.createSpan({ text: c.from + " \u2192 " + c.to, cls: "azur-tr-correction-pair" });
        label.createSpan({ text: "\u00d7" + c.count + (c.name ? " (" + c.name + ")" : ""), cls: "azur-tr-correction-meta" });
      }
      const row = el.createDiv({ cls: "modal-button-container" });
      if (saved.summary.length) button(row, "Rewrite the note", async () => {
        try { await api.rewriteNote(jobId, [...off]); new obsidian.Notice("Lorebook: the transcript note was rewritten."); this.close(); }
        catch (e) { new obsidian.Notice("Lorebook: " + (e && e.message ? e.message : e), 10000); }
      }, { cta: true });
      button(row, "Close", () => this.close());
    }
    onClose() { this.contentEl.empty(); }
  }
  return new ReviewModal(plugin.app);
}

function transcribeModal(plugin) {
  const obsidian = obsidianModule();
  class TranscribeModal extends obsidian.Modal {
    onOpen() {
      this.titleEl.setText("Transcribe a recording");
      this.contentEl.addClass("azur-tr-modal");
      this.form = null;
      this.unsubscribe = plugin.sessionTranscription.subscribe(() => this.onState());
      this.lastPhase = "";
      this.onState(true);
    }
    onClose() { if (this.unsubscribe) this.unsubscribe(); this.contentEl.empty(); }
    onState(force) {
      const st = plugin.sessionTranscription.state;
      if (!force && st.phase === this.lastPhase && st.phase === "running") { this.updateProgress(st); return; }
      this.lastPhase = st.phase;
      this.contentEl.empty();
      if (st.phase === "running") this.drawRunning(st);
      else if (st.phase === "done") this.drawDone(st);
      else if (st.phase === "paused" || st.phase === "cancelled" || st.phase === "failed") this.drawStopped(st);
      else this.drawForm();
    }

    drawForm() {
      const el = this.contentEl;
      const api = plugin.sessionTranscription;
      const s = settingsOf(plugin);
      const deps = depsOf(plugin);
      const status = api.engineStatus();
      if (status.state !== "ready") {
        div(el, "azur-tr-problem", status.state === "not-installed" ? "The speech engine is not installed yet." : status.message);
        div(el, "azur-tr-note", "Install it once in Lorebook settings, under Transcription (local). It takes a few minutes and some gigabytes, and shows you the plan first.");
        const row = el.createDiv({ cls: "modal-button-container" });
        button(row, "Open settings", () => { plugin.settingsSectionRequest = SECTION; const cmd = plugin.hubCommands && plugin.hubCommands.get("open-lorebook-settings"); this.close(); if (cmd) cmd.callback(); }, { cta: true });
        button(row, "Close", () => this.close());
        return;
      }
      const jobs = api.listJobs().filter((j) => j.status !== "done" && j.status !== "discarded");
      if (jobs.length) {
        const box = div(el, "azur-tr-jobs");
        div(box, "azur-tr-lead", "Unfinished transcriptions");
        for (const j of jobs) {
          const r = div(box, "azur-tr-job");
          div(r, "azur-tr-job-name", (j.audioName || "recording") + " \u2013 " + Math.round(((j.doneSec || 0) / (j.totalSec || 1)) * 100) + "% (" + j.status + ")");
          button(r, "Continue", () => { api.resume(j.id).catch((e) => new obsidian.Notice("Lorebook: " + e.message, 8000)); });
          button(r, "Discard", () => { api.discard(j.id); this.onState(true); });
        }
      }
      const f = this.form || (this.form = { path: "", name: "", date: "", inWorld: "", model: s.model, language: s.language, useVaultNames: s.useVaultNames !== false, correctNames: s.correctNames !== false, nameTouched: false });
      let nameInput = null, dateInput = null, startBtn = null, hint = null, pathInput = null;
      const refresh = () => {
        const r = f.path ? run.resolveAudioInput(plugin, f.path, deps) : null;
        if (hint) { hint.setText(!f.path ? "" : r && r.ok ? "Found: " + r.name + (r.inVault ? " (in your vault, read in place)" : " (read where it is; never copied into the vault)") + (r.warning ? ". " + r.warning : "") : r ? r.message : ""); hint.toggleClass("is-bad", !!r && !r.ok); }
        if (startBtn) startBtn.disabled = !(r && r.ok);
        return r;
      };
      const fromPath = () => {
        const r = refresh();
        if (!r || !r.ok) return;
        if (!f.date) f.date = run.guessRecordingDate(r.name, r.mtimeMs, 0);
        if (!f.nameTouched) f.name = run.defaultNoteName(f.date);
        if (nameInput) nameInput.setValue(f.name);
        if (dateInput) dateInput.setValue(f.date);
      };
      new obsidian.Setting(el).setName("Recording").setDesc("A file on this computer: m4a, mp3, wav and most others. It stays where it is.")
        .addText((t) => { pathInput = t; t.setPlaceholder("C:\\Users\\you\\Downloads\\session.m4a").setValue(f.path).onChange((v) => { f.path = v.trim(); fromPath(); }); })
        .addButton((b) => b.setButtonText("Browse\u2026").onClick(() => chooseFile((p) => { f.path = p; pathInput.setValue(p); fromPath(); }, (n) => new obsidian.Notice("Lorebook: Obsidian did not give the path of \u201c" + n + "\u201d. Paste the full path instead.", 8000))));
      hint = div(el, "azur-tr-hint");
      new obsidian.Setting(el).setName("Note name").setDesc("Saved in " + LOREBOOK_SESSIONS_FOLDER + ", which stays out of the world, the export and Hindsight.")
        .addText((t) => { nameInput = t; t.setValue(f.name).onChange((v) => { f.name = v; f.nameTouched = true; }); });
      new obsidian.Setting(el).setName("Date of the session").setDesc("Taken from the file name or the file's date; change it if it is wrong.")
        .addText((t) => { dateInput = t; t.inputEl.type = "date"; t.setValue(f.date).onChange((v) => { f.date = v; if (!f.nameTouched) { f.name = run.defaultNoteName(v); nameInput.setValue(f.name); } }); });
      new obsidian.Setting(el).setName("In-world date (optional)").setDesc("For example 0680-05-22. Written into the note's properties; leave empty to skip.")
        .addText((t) => t.setValue(f.inWorld).onChange((v) => { f.inWorld = v.trim(); }));
      new obsidian.Setting(el).setName("Model and language")
        .addDropdown((d) => { for (const id of setup.MODEL_IDS) if (status.installedModels.includes(id)) d.addOption(id, id); d.setValue(status.installedModels.includes(f.model) ? f.model : status.installedModels[0]).onChange((v) => { f.model = v; }); })
        .addDropdown((d) => { for (const [v, l] of LANGUAGE_CHOICES) d.addOption(v, l); d.setValue(f.language).onChange((v) => { f.language = v; }); });
      new obsidian.Setting(el).setName("Use vault names to help recognition").setDesc("Gives the recogniser the names of your world's notes and their aliases, so it hears them better. They stay on this computer.")
        .addToggle((t) => t.setValue(f.useVaultNames).onChange((v) => { f.useVaultNames = v; }));
      new obsidian.Setting(el).setName("Correct names afterwards").setDesc("Nudges words that look almost like a name in your notes to that name. Every change is listed for review, and the recognised text is kept.")
        .addToggle((t) => t.setValue(f.correctNames).onChange((v) => { f.correctNames = v; }));
      const st = setup.readState(deps, setup.enginePaths(setup.engineFolderOf(deps, s), deps.platform));
      div(el, "azur-tr-speed", st.lastSpeed && st.lastSpeed.xrt > 0 ? "Last speed here: " + run.formatSpeed(st.lastSpeed.xrt) + " (" + st.lastSpeed.model + "). Close this window any time; the job keeps running and shows in the status bar." : "Speed depends on the computer; it is measured on the first run. You can close this window; the job keeps running and shows in the status bar.");
      const row = el.createDiv({ cls: "modal-button-container" });
      startBtn = button(row, "Start", () => {
        const r = refresh();
        if (!r || !r.ok) return;
        const date = /^\d{4}-\d{2}-\d{2}$/.test(f.date) ? f.date : run.guessRecordingDate(r.name, r.mtimeMs, 0);
        plugin.sessionTranscription.start({
          audioPath: f.path, language: f.language, model: f.model, noteName: run.safeNoteName(f.name, run.defaultNoteName(date)), recordedDate: date, inWorldDate: f.inWorld,
          useVaultNames: f.useVaultNames, correctNames: f.correctNames,
        }).catch((e) => new obsidian.Notice("Lorebook: " + (e && e.message ? e.message : e), 10000));
      }, { cta: true, disabled: true });
      button(row, "Close", () => this.close());
      if (f.path) refresh();
    }

    drawRunning(st) {
      const el = this.contentEl;
      this.ui = {};
      div(el, "azur-tr-lead", (st.opts && st.opts.audioPath ? st.opts.audioPath.split(/[\\/]/).pop() : "Recording"));
      this.ui.head = div(el, "azur-tr-progress-head");
      this.ui.head.setAttribute("role", "status");
      this.ui.bar = bar(el);
      this.ui.stats = div(el, "azur-tr-stats");
      this.ui.text = div(el, "azur-tr-live");
      this.ui.text.setAttribute("lang", "ru");
      div(el, "azur-tr-hint", "You can close this window: the job keeps running, and the status bar shows it. Pause stops the engine and keeps everything recognised so far; continue picks up from there.");
      const row = el.createDiv({ cls: "modal-button-container" });
      button(row, "Pause", () => plugin.sessionTranscription.pause());
      button(row, "Cancel", () => plugin.sessionTranscription.cancel(), { warn: true });
      button(row, "Hide", () => this.close());
      this.updateProgress(st);
    }
    updateProgress(st) {
      const p = st.progress, ui = this.ui;
      if (!ui || !ui.head) return;
      if (!p) { ui.head.setText("Starting\u2026"); return; }
      const stage = p.stage === "starting" ? "Starting\u2026" : p.stage === "loading" ? "Loading the model\u2026" : p.stage === "log" ? "Working\u2026" : Math.round(p.fraction * 100) + "% of the recording";
      ui.head.setText(stage);
      ui.bar.set(p.fraction);
      ui.stats.setText([
        "Audio " + run.formatDuration(p.doneSec) + " of " + run.formatDuration(p.totalSec),
        "elapsed " + run.formatDuration(p.elapsedSec),
        "speed " + run.formatSpeed(p.xrt),
        p.etaSec != null ? "about " + run.formatDuration(p.etaSec) + " left" + (p.measured ? "" : " (a guess from the last run)") : "time left: measuring",
        p.device ? "on " + p.device : "",
      ].filter(Boolean).join("  \u00b7  "));
      if (p.text) ui.text.setText(p.text);
    }

    drawStopped(st) {
      const el = this.contentEl;
      div(el, st.phase === "failed" ? "azur-tr-problem" : "azur-tr-lead", st.message || "Stopped.");
      const row = el.createDiv({ cls: "modal-button-container" });
      if (st.jobId) button(row, st.phase === "failed" ? "Try again from here" : "Continue", () => plugin.sessionTranscription.resume(st.jobId).catch((e) => new obsidian.Notice("Lorebook: " + e.message, 8000)), { cta: true });
      if (st.details) button(row, "Copy details", () => copyText(st.details));
      if (st.jobId) button(row, "Discard job", () => { plugin.sessionTranscription.discard(st.jobId); plugin.sessionTranscription.reset(); });
      button(row, "New recording", () => plugin.sessionTranscription.reset());
      button(row, "Close", () => this.close());
    }

    drawDone(st) {
      const el = this.contentEl;
      const r = st.result || {};
      div(el, "azur-tr-lead", "The transcript is ready: " + r.path);
      div(el, "azur-tr-stats", (r.paragraphCount || 0) + " paragraphs from " + (r.segmentCount || 0) + " segments." + (r.count ? " " + r.count + " name" + (r.count === 1 ? "" : "s") + " corrected from your notes." : ""));
      if (r.warning) div(el, "azur-tr-problem", r.warning);
      const row = el.createDiv({ cls: "modal-button-container" });
      button(row, "Open transcript", () => { this.close(); openTranscript(plugin, r); }, { cta: true });
      button(row, "Open Session review", () => { this.close(); const cmd = plugin.hubCommands && plugin.hubCommands.get("open-session-review"); if (cmd) cmd.callback(); });
      if (r.count) button(row, "Review " + r.count + " correction" + (r.count === 1 ? "" : "s"), () => reviewModal(plugin, st.jobId).open());
      button(row, "Transcribe another", () => plugin.sessionTranscription.reset());
      button(row, "Close", () => { plugin.sessionTranscription.reset(); this.close(); });
    }
  }
  return new TranscribeModal(plugin.app);
}

function openTranscript(plugin, result) {
  try {
    const file = result.file || plugin.app.vault.getAbstractFileByPath(result.path);
    if (file) plugin.app.workspace.getLeaf(false).openFile(file);
  } catch (e) { console.error("Lorebook: could not open the transcript", e); }
}

// ---------- start-up ----------

function azurTranscribe(plugin) {
  const obsidian = obsidianModule();
  plugin.sessionTranscription = run.createSessionTranscription(plugin, { deps: plugin.transcribeDeps });
  if (!setup.isDesktop() || !depsOf(plugin)) return;
  plugin.addCommand({ id: "transcribe-recording", name: "Transcribe a recording\u2026", callback: () => transcribeModal(plugin).open() });

  // the running job in the status bar, so the window can be closed
  const item = plugin.addStatusBarItem();
  item.addClass("azur-tr-statusbar");
  item.addClass("is-hidden");
  item.setAttribute("aria-label", "Local transcription");
  const label = document.createElement("span");
  item.append(label);
  item.addEventListener("click", () => transcribeModal(plugin).open());
  let lastPhase = "";
  const off = plugin.sessionTranscription.subscribe((st) => {
    const p = st.progress;
    item.toggleClass("is-hidden", st.phase === "idle");
    if (st.phase === "running") label.setText("Transcribing " + (p ? Math.round(p.fraction * 100) + "%" + (p.etaSec != null ? " \u00b7 " + run.formatDuration(p.etaSec) + " left" : "") : "\u2026"));
    else if (st.phase === "paused") label.setText("Transcription paused");
    else if (st.phase === "cancelled") label.setText("Transcription cancelled");
    else if (st.phase === "failed") label.setText("Transcription failed");
    else if (st.phase === "done") label.setText("Transcript ready");
    if (st.phase !== lastPhase) {
      if (st.phase === "done") new obsidian.Notice("Lorebook: transcript ready: " + (st.result ? st.result.path : "") + (st.result && st.result.count ? " (" + st.result.count + " names corrected, review in the transcribe window)" : ""), 10000);
      else if (st.phase === "failed") new obsidian.Notice("Lorebook: " + st.message, 12000);
      lastPhase = st.phase;
    }
  });
  // closing Obsidian or reloading the plugin stops the engine; the job stays on disk to be continued
  plugin.register(() => {
    off();
    try { plugin.sessionTranscription.pause(); } catch (e) { /* nothing running */ }
    item.remove();
  });
}

module.exports = { azurTranscribe, azurTranscribeSettings, openPlan, transcribeModal, reviewModal, planModal, uninstallModal, installerOf, startInstall, pathOfFile, SECTION, helpers: { modelLabel, LANGUAGE_CHOICES, DEVICE_CHOICES } };

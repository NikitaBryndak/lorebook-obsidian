"use strict";

// ---------- Local transcription: turning a recording into the session transcript note ----------
// A recording (often outside the vault, in Downloads) is read from where it is and NEVER copied into the vault. A job lives
// in <engine folder>/jobs/<id>/ with its settings (job.json), the recognised segments as they arrive (segments.jsonl, one
// finished segment per line, so a crash, a PC sleep, Pause or Cancel loses nothing) and a log. Continuing a job starts the
// engine again from the end of the last finished segment. Running needs no network: the engine is started offline.
// The note it writes is the one Session review already reads: **[hh:mm:ss]** paragraphs under a short header.

const { LOREBOOK_SESSIONS_FOLDER } = require("./config");
const { hms } = require("./session-model");
const { helpers: sessionPrivacy } = require("./session-privacy");
const setup = require("./transcribe-setup");
const names = require("./transcribe-names");

/** A new paragraph starts after this much silence between segments, or once a paragraph runs longer than this (as the pilot's note was made). */
const PARA_GAP_SECONDS = 6;
const PARA_MAX_SECONDS = 75;
const AUDIO_EXTENSIONS = ["m4a", "mp3", "wav", "aac", "ogg", "oga", "opus", "flac", "wma", "mp4", "m4b", "mov", "mkv", "webm", "amr", "3gp", "aiff", "aif", "caf"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LANGUAGES = {
  ru: "Russian", en: "English", uk: "Ukrainian", be: "Belarusian", pl: "Polish", cs: "Czech", de: "German", fr: "French", es: "Spanish", it: "Italian",
  pt: "Portuguese", nl: "Dutch", sv: "Swedish", fi: "Finnish", tr: "Turkish", ja: "Japanese", zh: "Chinese", ko: "Korean", ar: "Arabic", he: "Hebrew",
};

const pathFor = (platform) => require("path")[platform === "win32" ? "win32" : "posix"];
const pad = (n, w = 2) => String(n).padStart(w, "0");

// ---------- the engine's progress lines ----------

/** One line of the engine's output as { kind, ... }. Anything that is not JSON is kept as a log line. */
function parseProgressLine(line) {
  let j = null;
  try { j = JSON.parse(line); } catch (e) { /* plain text */ }
  if (!j || typeof j !== "object" || typeof j.ev !== "string") return { kind: "log", message: String(line) };
  switch (j.ev) {
    case "seg": return { kind: "segment", t: Number(j.t) || 0, total: Number(j.total) || 0, text: String(j.text || ""), wall: Number(j.wall) || 0 };
    case "decoded": return { kind: "decoded", total: Number(j.total) || 0, decoder: String(j.decoder || "") };
    case "model": return { kind: "model", device: String(j.device || "cpu"), compute: String(j.compute || ""), threads: Number(j.threads) || 0 };
    case "language": return { kind: "language", language: String(j.language || ""), probability: Number(j.probability) || 0 };
    case "done": return { kind: "done", segments: Number(j.segments) || 0, total: Number(j.total) || 0, wall: Number(j.wall) || 0 };
    case "error": return { kind: "error", message: String(j.message || "The engine stopped."), errorKind: String(j.kind || "") };
    case "download": return { kind: "download", bytes: Number(j.bytes) || 0, expected: Number(j.expected) || 0 };
    default: return { kind: "log", message: String(j.message || line) };
  }
}

// ---------- the segments file: resume after a crash ----------

/**
 * Read segments.jsonl as the engine left it. A last line cut short by a crash or a kill is dropped, and so is anything after
 * the first line that is not a finished segment. Returns { segments, lastEnd, repaired, dropped }, `repaired` being the file's
 * text as it should be (every kept line, each ending in a newline).
 */
function parseSegmentsJsonl(text) {
  const segments = [];
  const lines = String(text || "").split(/\r?\n/);
  let dropped = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let j = null;
    try { j = JSON.parse(line); } catch (e) { /* cut short */ }
    if (j && Number.isFinite(j.start) && Number.isFinite(j.end) && typeof j.text === "string") segments.push({ start: j.start, end: j.end, text: j.text });
    else { dropped = lines.slice(i).filter((l) => l.trim()).length; break; }
  }
  const lastEnd = segments.reduce((m, s) => Math.max(m, s.end), 0);
  return { segments, lastEnd, repaired: segments.map((s) => JSON.stringify(s)).join("\n") + (segments.length ? "\n" : ""), dropped };
}

/** Where to carry on from: the end of the last finished segment. */
function resumePoint(text) {
  const r = parseSegmentsJsonl(text);
  return { resumeFrom: r.lastEnd, count: r.segments.length, repaired: r.repaired, dropped: r.dropped, segments: r.segments };
}

// ---------- time, speed, estimates ----------

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "unknown";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? h + ":" + pad(m) + ":" + pad(r) : m + ":" + pad(r);
}

function formatSpeed(xrt) {
  if (!(xrt > 0)) return "measuring";
  return (xrt >= 10 ? Math.round(xrt) : Math.round(xrt * 100) / 100) + "\u00d7 real time";
}

/**
 * Elapsed, audio processed, speed and the time left, from what the engine has reported.
 * wallSec is the engine's own clock since it began recognising (after loading and decoding); xrtHint is the last measured speed.
 */
function progressStats({ totalSec = 0, doneSec = 0, resumeFrom = 0, wallSec = 0, xrtHint = 0, elapsedBeforeSec = 0, runSec = 0 }) {
  const measured = wallSec >= 5 && doneSec > resumeFrom ? (doneSec - resumeFrom) / wallSec : 0;
  const xrt = measured || (xrtHint > 0 ? xrtHint : 0);
  const left = Math.max(0, totalSec - doneSec);
  return {
    elapsedSec: elapsedBeforeSec + runSec, doneSec, totalSec, fraction: totalSec > 0 ? Math.min(1, doneSec / totalSec) : 0,
    xrt, measured: measured > 0, etaSec: xrt > 0 && totalSec > 0 ? left / xrt : null,
  };
}

// ---------- the audio ----------

/** Where the recording is, as a path on disk: a full path (outside the vault, usually), or a vault path. Never copies it. */
function resolveAudioInput(plugin, input, deps) {
  const raw = String(input == null ? "" : input).trim().replace(/^["'\u201c]+|["'\u201d]+$/g, "");
  if (!raw) return { ok: false, message: "Choose a recording." };
  const p = pathFor(deps.platform);
  const adapter = plugin && plugin.app && plugin.app.vault && plugin.app.vault.adapter;
  const base = adapter && typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
  let full = raw, source = "disk";
  if (!p.isAbsolute(raw)) {
    if (!base) return { ok: false, message: "Use the full path of the recording, for example " + (deps.platform === "win32" ? "C:\\Users\\you\\Downloads\\session.m4a." : "/home/you/Downloads/session.m4a.") };
    full = p.join(base, ...raw.replace(/\\/g, "/").split("/").filter(Boolean));
    source = "vault";
  }
  let stat = null;
  try { stat = deps.fs.statSync(full); } catch (e) { /* missing */ }
  if (!stat || (typeof stat.isFile === "function" && !stat.isFile())) return { ok: false, message: "No file was found at " + full + "." };
  const name = p.basename(full);
  const ext = (/\.([A-Za-z0-9]+)$/.exec(name) || [])[1] || "";
  const norm = (x) => p.resolve(x).replace(/[\\/]+$/, "").toLowerCase();
  const inVault = source === "vault" || (!!base && (norm(full) + p.sep).startsWith(norm(base) + p.sep));
  return {
    ok: true, path: full, name, source, inVault, size: stat.size, mtimeMs: stat.mtimeMs || (stat.mtime && stat.mtime.getTime && stat.mtime.getTime()) || 0,
    warning: AUDIO_EXTENSIONS.includes(ext.toLowerCase()) ? "" : "The file type \u201c." + (ext || "?") + "\u201d is unusual; ffmpeg may still read it.",
  };
}

const isoDate = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const validDate = (y, m, d) => y >= 2000 && y <= 2099 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

/** The day the session was recorded: from the file name (Voice 261205_224621, 2026-12-05, 20261205), else from the file's date. */
function guessRecordingDate(fileName, mtimeMs, durationSec) {
  const name = String(fileName || "");
  let m = /(?<!\d)(\d{2})(\d{2})(\d{2})[_-]\d{6}(?!\d)/.exec(name);
  if (m && validDate(2000 + +m[1], +m[2], +m[3])) return (2000 + +m[1]) + "-" + m[2] + "-" + m[3];
  m = /(?<!\d)(20\d{2})[-_. ]?(\d{2})[-_. ]?(\d{2})(?!\d)/.exec(name);
  if (m && validDate(+m[1], +m[2], +m[3])) return m[1] + "-" + m[2] + "-" + m[3];
  const at = Number(mtimeMs) > 0 ? Number(mtimeMs) - (Number(durationSec) > 0 ? durationSec * 1000 : 0) : Date.now();
  return isoDate(new Date(at));
}

/** A note name that is safe in every file system and in links. */
function safeNoteName(name, fallback = "session transcript") {
  const s = String(name == null ? "" : name).replace(/\.md$/i, "").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  return s || fallback;
}

const defaultNoteName = (date) => date + " session transcript";

function uniquePath(exists, folder, name) {
  const base = String(folder).replace(/\/+$/, "") + "/";
  for (let i = 1; i < 1000; i++) {
    const p = base + name + (i === 1 ? "" : " " + i) + ".md";
    if (!exists(p)) return p;
  }
  return base + name + " " + Date.now() + ".md";
}

// ---------- the note ----------

const languageLabel = (code, detected) => (code === "auto" || !code ? (LANGUAGES[detected] || detected || "language detected automatically") + " (detected)" : LANGUAGES[code] || code);

/** A YAML scalar: plain when that is safe (as in the existing notes), else double-quoted. */
function yamlScalar(v) {
  const s = String(v);
  if (/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(s) || /:\s|\s#|\s$/.test(s) || /^(true|false|null|yes|no|on|off|~|[-+]?\d+(\.\d+)?)$/i.test(s) || /[\u0000-\u001f]/.test(s) || !s) return JSON.stringify(s);
  return s;
}

/** Consecutive segments joined into paragraphs: [{ start, text }]. */
function groupParagraphs(segments) {
  const paras = [];
  let cur = null;
  for (const s of segments || []) {
    const text = String(s.text == null ? "" : s.text).replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (cur && (s.start - cur.last.end >= PARA_GAP_SECONDS || s.start - cur.start > PARA_MAX_SECONDS)) cur = null;
    if (!cur) { cur = { start: s.start, last: s, texts: [] }; paras.push(cur); }
    cur.texts.push(text);
    cur.last = s;
  }
  return paras.map((p) => ({ start: p.start, text: p.texts.join(" ") }));
}

const longDate = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ""); return m ? +m[3] + " " + MONTHS[+m[2] - 1] + " " + m[1] : String(iso || ""); };

/**
 * The text of the transcript note, in the format the existing one has and Session review reads:
 * frontmatter (tags: session-transcript, recording, recorded, duration, transcribed_with, status), a title, one introduction
 * paragraph, then **[hh:mm:ss]** paragraphs. o: { segments, recordingName, recordedDate, durationSec, model, language,
 * detectedLanguage, inWorldDate, corrections: [{ from, to, count }] }.
 */
function buildTranscriptNote(o) {
  const fm = [
    "---", "tags:", "  - session-transcript",
    "recording: " + yamlScalar(o.recordingName || "recording"),
    "recorded: " + o.recordedDate,
  ];
  if (o.inWorldDate) fm.push("in_world_date: " + yamlScalar(o.inWorldDate));
  fm.push(
    "duration: " + hms(Math.round(o.durationSec || 0)),
    "transcribed_with: faster-whisper " + (o.model || "medium") + ", " + languageLabel(o.language, o.detectedLanguage) + ", local",
    "status: raw, not reviewed", "---",
  );
  const fixes = (o.corrections || []).slice(0, 3);
  const example = fixes.length ? " (for example " + fixes.map((c) => c.to + " may appear as " + c.from).join(", ") + ")" : "";
  const total = (o.corrections || []).reduce((a, c) => a + (c.count || 1), 0);
  const intro = "Automatic transcript of the session recording. Names are often misheard" + example + ". Nothing in your notes has been changed from this text yet."
    + (total ? " " + total + " name" + (total === 1 ? " was" : "s were") + " already corrected to the spelling in your notes; the recognised text is kept." : "");
  const body = groupParagraphs(o.segments).map((p) => "**[" + hms(p.start) + "]** " + p.text);
  return [fm.join("\n"), "", "# Session recording, " + longDate(o.recordedDate) + ": raw transcript", "", intro, "", body.join("\n\n")].join("\n").replace(/\s+$/, "") + "\n";
}

// ---------- the engine's command line ----------

/** The arguments for transcribe.py, as an array: nothing is ever joined into a shell string. */
function buildTranscribeArgs(a) {
  const args = [
    a.scriptPath, "--audio", a.audioPath, "--out", a.outPath, "--model", a.model, "--model-dir", a.modelDir,
    "--language", a.language || "ru", "--device", a.device || "auto", "--threads", String(Math.max(1, Math.round(a.threads || 4))),
  ];
  if (a.ffmpegPath) args.push("--ffmpeg", a.ffmpegPath);
  if (a.promptFile) args.push("--prompt-file", a.promptFile);
  args.push("--resume-from", String(a.resumeFrom > 0 ? a.resumeFrom : 0));
  return args.map(String);
}

/** The environment of a run: UTF-8, and OFFLINE. The speech model is already on disk; nothing may be fetched. */
function runEnv(deps) {
  return setup.engineEnv(deps, { online: false, extra: { HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1" } });
}

function friendlyRunError(lines, errorEvent) {
  if (errorEvent && errorEvent.errorKind === "locked") return errorEvent.message;
  if (errorEvent && errorEvent.errorKind === "missing") return errorEvent.message;
  const text = (lines || []).join("\n");
  if (/MemoryError|bad_alloc|out of memory|Cannot allocate memory|CUDA out of memory/i.test(text)) return "The computer ran out of memory. Close other programs, or use a smaller model (small or medium).";
  if (/Invalid data found|could not read|moov atom not found|Error opening input/i.test(text)) return "ffmpeg could not read this recording. The file may be damaged or unfinished.";
  if (/The speech model is not installed/i.test(text)) return "The speech model is not installed. Open Lorebook settings, Transcription, and repair the install.";
  if (errorEvent && errorEvent.message) return errorEvent.message;
  const meaningful = (lines || []).filter((l) => !/^\s/.test(l) && !/^Traceback|^File "/.test(l) && l.trim().length > 3).slice(-2);
  return meaningful.length ? "The engine stopped: " + meaningful.join(" ").slice(0, 300) : "The engine stopped unexpectedly. Use Copy details to see its output.";
}

// ---------- jobs on disk ----------

function newJobId(now, rand) {
  const d = now || new Date();
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + "-" + (rand || Math.random().toString(36).slice(2, 6)).padEnd(4, "0").slice(0, 4);
}

/** Which recording and settings a job is for. Same recording, model and language: the same job, so it can be continued. */
function fingerprint({ path, size, mtimeMs, model, language }) {
  const s = [path, size, Math.round(mtimeMs || 0), model, language].join("|");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}

const jobPaths = (deps, paths, id) => {
  const p = pathFor(deps.platform);
  const dir = p.join(paths.jobs, id);
  return { dir, job: p.join(dir, "job.json"), segments: p.join(dir, "segments.jsonl"), prompt: p.join(dir, "prompt.txt"), names: p.join(dir, "names.json"), corrections: p.join(dir, "corrections.json"), log: p.join(dir, "log.txt") };
};

function readJob(deps, paths, id) {
  try { const j = JSON.parse(deps.fs.readFileSync(jobPaths(deps, paths, id).job, "utf8")); return j && typeof j === "object" ? j : null; } catch (e) { return null; }
}

function writeJob(deps, paths, id, patch) {
  const jp = jobPaths(deps, paths, id);
  deps.fs.mkdirSync(jp.dir, { recursive: true });
  let cur = {};
  try { cur = JSON.parse(deps.fs.readFileSync(jp.job, "utf8")) || {}; } catch (e) { /* new */ }
  const next = Object.assign({ schema: 1, id }, cur, patch, { updatedAt: new Date().toISOString() });
  deps.fs.writeFileSync(jp.job, JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

/** Every job, newest first. A job the file says is running, with no run in this session, was interrupted (Obsidian closed, a crash). */
function listJobs(deps, paths, activeId) {
  let ids = [];
  try { ids = deps.fs.readdirSync(paths.jobs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (e) { return []; }
  return ids.map((id) => readJob(deps, paths, id)).filter(Boolean)
    .map((j) => (j.status === "running" && j.id !== activeId ? Object.assign({}, j, { status: "interrupted" }) : j))
    .sort((a, b) => String(b.createdAt || b.id).localeCompare(String(a.createdAt || a.id)));
}

/** A job for this recording that is not finished, to carry on with. */
function findContinuable(deps, paths, fp, activeId) {
  return listJobs(deps, paths, activeId).find((j) => j.fingerprint === fp && j.status !== "done" && j.status !== "discarded") || null;
}

// ---------- running a job ----------

/**
 * Transcribe a recording, or carry on with an unfinished job for it. Resolves { status: "done"|"paused"|"cancelled"|"failed", jobId,
 * doneSec, totalSec, elapsedSec, xrt, message, details }. `signal` is an AbortSignal: abort("pause") stops and keeps the job to be
 * continued; any other abort is Cancel (the finished segments are kept too). Throws only for things to fix before starting.
 * opts: { audioPath, language, model, glossaryTerms, nameList, meta, onProgress, signal, deps }
 */
async function transcribeRecording(plugin, opts) {
  const o = opts || {};
  const deps = o.deps || setup.nodeDeps();
  if (!deps) throw new Error("Transcription runs in the desktop app only.");
  const settings = plugin.settings.transcribe || {};
  const folder = setup.engineFolderOf(deps, settings);
  const paths = setup.enginePaths(folder, deps.platform);
  const model = setup.MODELS[o.model] ? o.model : setup.MODELS[settings.model] ? settings.model : "medium";
  const language = o.language || settings.language || "ru";
  const state = setup.readState(deps, paths);
  if (!deps.fs.existsSync(paths.python) || !state.installedAt) throw new Error("The speech engine is not installed. Open Lorebook settings, Transcription (local), and install it.");
  if (!setup.modelReady(deps, paths, model)) throw new Error("The " + model + " speech model is not downloaded. Open Lorebook settings, Transcription (local), and install it.");
  const audio = resolveAudioInput(plugin, o.audioPath, deps);
  if (!audio.ok) throw new Error(audio.message);
  setup.ensureScript(deps, paths);

  const fp = fingerprint({ path: audio.path, size: audio.size, mtimeMs: audio.mtimeMs, model, language });
  let job = o.jobId ? readJob(deps, paths, o.jobId) : findContinuable(deps, paths, fp, "");
  if (!job) job = writeJob(deps, paths, newJobId(), { fingerprint: fp, createdAt: new Date().toISOString(), status: "created", elapsedSec: 0, doneSec: 0, totalSec: 0 });
  const id = job.id;
  const jp = jobPaths(deps, paths, id);
  const meta = Object.assign({}, o.meta || {});
  job = writeJob(deps, paths, id, Object.assign({
    audioPath: audio.path, audioName: audio.name, audioInVault: audio.inVault, model, language, device: settings.device || "auto", status: "running",
  }, meta));
  if (o.nameList) deps.fs.writeFileSync(jp.names, JSON.stringify(o.nameList), "utf8");
  let promptFile = "";
  if (Array.isArray(o.glossaryTerms) && o.glossaryTerms.length) {
    if (!deps.fs.existsSync(jp.prompt)) deps.fs.writeFileSync(jp.prompt, names.buildPrompt(o.glossaryTerms, language), "utf8");
    promptFile = jp.prompt;
  } else if (deps.fs.existsSync(jp.prompt)) promptFile = jp.prompt;

  let existing = "";
  try { existing = deps.fs.readFileSync(jp.segments, "utf8"); } catch (e) { /* first run */ }
  const point = resumePoint(existing);
  if (point.dropped) deps.fs.writeFileSync(jp.segments, point.repaired, "utf8");
  else if (!existing) deps.fs.writeFileSync(jp.segments, "", "utf8");
  else if (!existing.endsWith("\n")) deps.fs.writeFileSync(jp.segments, existing + "\n", "utf8");

  const emit = (p) => { try { if (o.onProgress) o.onProgress(p); } catch (e) { /* a faulty listener must not stop the run */ } };
  const startedAt = Date.now();
  const before = Number(job.elapsedSec) || 0;
  const xrtHint = state.lastSpeed && state.lastSpeed.model === model ? Number(state.lastSpeed.xrt) || 0 : 0;
  const run = { total: Number(job.totalSec) || 0, done: point.resumeFrom, wall: 0, device: "", language: job.detectedLanguage || "", error: null, finished: false, decoder: "", segments: point.count };
  let lastSave = 0;
  const stats = () => progressStats({ totalSec: run.total, doneSec: run.done, resumeFrom: point.resumeFrom, wallSec: run.wall, xrtHint, elapsedBeforeSec: before, runSec: (Date.now() - startedAt) / 1000 });
  const save = (force) => {
    if (!force && Date.now() - lastSave < 5000) return;
    lastSave = Date.now();
    const s = stats();
    try { writeJob(deps, paths, id, { doneSec: run.done, totalSec: run.total, elapsedSec: s.elapsedSec, xrt: s.xrt || undefined, detectedLanguage: run.language, deviceUsed: run.device }); } catch (e) { /* the disk may be full; the segments file is what matters */ }
  };
  const logLines = [];
  const onLine = (line, kind) => {
    const ev = parseProgressLine(line);
    if (ev.kind !== "segment") { logLines.push(line); if (logLines.length > 400) logLines.shift(); }
    if (kind === "err" && ev.kind === "log") return;
    switch (ev.kind) {
      case "decoded": run.total = ev.total || run.total; run.decoder = ev.decoder; save(true); emit(Object.assign({ stage: "loading", text: "" }, stats())); break;
      case "model": run.device = ev.device + (ev.compute ? " " + ev.compute : ""); emit(Object.assign({ stage: "transcribing", device: run.device, text: "" }, stats())); break;
      case "language": run.language = ev.language; break;
      case "segment":
        run.done = Math.max(run.done, ev.t); run.total = ev.total || run.total; run.wall = ev.wall; run.segments++;
        save(false);
        emit(Object.assign({ stage: "transcribing", device: run.device, text: ev.text, segments: run.segments, language: run.language }, stats()));
        break;
      case "done": run.finished = true; break;
      case "error": run.error = ev; break;
      default: emit(Object.assign({ stage: "log", text: ev.message || "" }, stats()));
    }
  };
  emit(Object.assign({ stage: "starting", text: "" }, stats()));
  const args = buildTranscribeArgs({
    scriptPath: paths.script, audioPath: audio.path, outPath: jp.segments, model, modelDir: paths.modelDir(model), language,
    device: settings.device || "auto", threads: (deps.os.cpus() || []).length || 4, ffmpegPath: settings.ffmpegPath || "", promptFile, resumeFrom: point.resumeFrom,
  });
  const res = await setup.runCommand(deps, paths.python, args, { env: runEnv(deps), cwd: jp.dir, signal: o.signal, onLine });
  try { deps.fs.writeFileSync(jp.log, logLines.join("\n") + "\n", "utf8"); } catch (e) { /* optional */ }

  const s = stats();
  const out = { jobId: id, doneSec: run.done, totalSec: run.total, elapsedSec: s.elapsedSec, xrt: s.xrt, message: "", details: logLines.slice(-40).join("\n"), device: run.device, language: run.language };
  if (res.cancelled) {
    const paused = !!(o.signal && o.signal.reason === "pause");
    out.status = paused ? "paused" : "cancelled";
    out.message = paused ? "Paused. Continue later: nothing finished is lost." : "Cancelled. What was recognised is kept; continue the same recording to carry on.";
  } else if (res.code === 0 && run.finished) {
    out.status = "done";
    out.doneSec = run.total;
    if (s.measured && s.xrt > 0) { try { setup.writeState(deps, paths, { lastSpeed: { model, device: run.device, xrt: Math.round(s.xrt * 1000) / 1000, at: new Date().toISOString() } }); } catch (e) { /* optional */ } }
  } else {
    out.status = "failed";
    out.message = friendlyRunError(res.tail.concat(logLines), run.error);
    if (res.error) out.details += "\n" + res.error;
  }
  writeJob(deps, paths, id, { status: out.status, doneSec: out.doneSec, totalSec: run.total, elapsedSec: s.elapsedSec, xrt: s.xrt || undefined, detectedLanguage: run.language, deviceUsed: run.device, error: out.status === "failed" ? out.message : "" });
  emit(Object.assign({ stage: out.status, text: "" }, stats()));
  return out;
}

// ---------- writing the note ----------

async function ensureFolder(app, folder) {
  const parts = String(folder).split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? cur + "/" + part : part;
    if (!app.vault.getAbstractFileByPath(cur)) { try { await app.vault.createFolder(cur); } catch (e) { /* made meanwhile */ } }
  }
}

/** The pieces a finished job's note is made of: the corrected segments and the note text. */
function noteForJob(deps, paths, id, { disabled } = {}) {
  const jp = jobPaths(deps, paths, id);
  const job = readJob(deps, paths, id);
  if (!job) throw new Error("That transcription job is gone.");
  let raw = "";
  try { raw = deps.fs.readFileSync(jp.segments, "utf8"); } catch (e) { /* none */ }
  const parsed = parseSegmentsJsonl(raw);
  let nameList = [];
  try { nameList = JSON.parse(deps.fs.readFileSync(jp.names, "utf8")); } catch (e) { /* none saved */ }
  const correct = job.correctNames !== false && nameList.length > 0;
  const fixed = correct ? names.correctSegments(parsed.segments, nameList, { disabled: disabled && disabled.size ? disabled : undefined }) : { segments: parsed.segments, corrections: [], summary: [], count: 0 };
  const text = buildTranscriptNote({
    segments: fixed.segments, recordingName: job.audioName, recordedDate: job.recordedDate, durationSec: job.totalSec, model: job.model,
    language: job.language, detectedLanguage: job.detectedLanguage, inWorldDate: job.inWorldDate, corrections: fixed.summary,
  });
  return { job, text, corrections: fixed.corrections, summary: fixed.summary, count: fixed.count, segmentCount: parsed.segments.length, paragraphCount: groupParagraphs(fixed.segments).length };
}

/**
 * Write the note of a finished job into the sessions folder, never over another note. Resolves { path, file, summary, count,
 * warning }. The corrections are saved beside the job (corrections.json) so they can be reviewed and switched off later.
 */
async function writeTranscriptNote(plugin, deps, paths, id) {
  const app = plugin.app;
  const made = noteForJob(deps, paths, id);
  await ensureFolder(app, LOREBOOK_SESSIONS_FOLDER);
  const name = safeNoteName(made.job.noteName || defaultNoteName(made.job.recordedDate || isoDate(new Date())));
  const path = uniquePath((p) => !!app.vault.getAbstractFileByPath(p), LOREBOOK_SESSIONS_FOLDER, name);
  const file = await app.vault.create(path, made.text);
  const jp = jobPaths(deps, paths, id);
  deps.fs.writeFileSync(jp.corrections, JSON.stringify({ summary: made.summary, count: made.count, disabled: [] }, null, 1) + "\n", "utf8");
  writeJob(deps, paths, id, { status: "done", notePath: path });
  return {
    path, file, summary: made.summary, count: made.count, segmentCount: made.segmentCount, paragraphCount: made.paragraphCount,
    warning: sessionPrivacy.sessionsStayLocal(plugin.settings) ? "" : "The recordings folder is no longer in the excluded folders, so this transcript counts as part of the world.",
  };
}

/** Rewrite the job's note with some corrections switched off ("from>to" keys). Replaces the note's text. */
async function rewriteTranscriptNote(plugin, deps, paths, id, disabledKeys) {
  const job = readJob(deps, paths, id);
  const file = job && job.notePath ? plugin.app.vault.getAbstractFileByPath(job.notePath) : null;
  if (!file) throw new Error("The transcript note was moved or deleted, so it cannot be rewritten.");
  const disabled = new Set(disabledKeys || []);
  const made = noteForJob(deps, paths, id, { disabled });
  await plugin.app.vault.modify(file, made.text);
  deps.fs.writeFileSync(jobPaths(deps, paths, id).corrections, JSON.stringify({ summary: made.summary, count: made.count, disabled: [...disabled] }, null, 1) + "\n", "utf8");
  return { path: job.notePath, summary: made.summary, count: made.count };
}

// ---------- the one running job, for the whole plugin ----------

/**
 * plugin.sessionTranscription: starts, pauses, continues and cancels a transcription, writes the note when it finishes, and tells
 * listeners what is going on. One job at a time. The extraction step to come reads the result through readSegments/readTranscript.
 */
function createSessionTranscription(plugin, injected = {}) {
  const listeners = new Set();
  const st = { phase: "idle", jobId: "", progress: null, opts: null, controller: null, result: null, message: "", details: "" };
  const depsOf = () => injected.deps || setup.nodeDeps();
  const snapshot = () => ({ phase: st.phase, jobId: st.jobId, progress: st.progress, result: st.result, message: st.message, details: st.details, opts: st.opts });
  const emit = () => { for (const fn of [...listeners]) { try { fn(snapshot()); } catch (e) { console.error("Lorebook: transcription listener failed", e); } } };
  const settings = () => plugin.settings.transcribe || {};
  const pathsOf = (deps) => setup.enginePaths(setup.engineFolderOf(deps, settings()), deps.platform);

  async function execute(opts, jobId) {
    const deps = depsOf();
    if (!deps) throw new Error("Transcription runs in the desktop app only.");
    if (st.phase === "running") throw new Error("A transcription is already running.");
    const language = opts.language || settings().language || "ru";
    const glossary = opts.useVaultNames === false ? { terms: [] } : names.buildGlossary(plugin.app, plugin.settings, { language, sessionsFolder: LOREBOOK_SESSIONS_FOLDER });
    const nameList = opts.correctNames === false ? [] : names.buildNameList(plugin.app, plugin.settings);
    const controller = new AbortController();
    Object.assign(st, { phase: "running", controller, opts, result: null, message: "", details: "", jobId: jobId || "", progress: null });
    emit();
    let out;
    try {
      out = await transcribeRecording(plugin, {
        audioPath: opts.audioPath, language, model: opts.model, glossaryTerms: glossary.terms, nameList, jobId,
        meta: { noteName: opts.noteName, recordedDate: opts.recordedDate, inWorldDate: opts.inWorldDate || "", useVaultNames: opts.useVaultNames !== false, correctNames: opts.correctNames !== false },
        signal: controller.signal, deps,
        onProgress: (p) => { st.progress = p; emit(); },
      });
    } catch (e) {
      Object.assign(st, { phase: "failed", message: e && e.message ? e.message : String(e), details: String(e && e.stack || "") });
      emit();
      return snapshot();
    }
    st.jobId = out.jobId;
    st.message = out.message;
    st.details = out.details;
    if (out.status === "done") {
      try {
        st.result = await writeTranscriptNote(plugin, deps, pathsOf(deps), out.jobId);
        st.phase = "done";
      } catch (e) {
        st.phase = "failed";
        st.message = "The recording was transcribed, but the note could not be written: " + (e && e.message ? e.message : e);
      }
    } else st.phase = out.status;
    emit();
    return snapshot();
  }

  const api = {
    get state() { return snapshot(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    available() { return setup.isDesktop() && !!depsOf(); },
    engineStatus() { const d = depsOf(); return d ? setup.engineStatus(d, setup.engineFolderOf(d, settings()), settings().model || "medium") : { state: "unavailable", message: "Desktop only" }; },
    /** Start (or continue, for the same recording) a transcription. Resolves when it ends, pauses or fails. */
    start(opts) { return execute(opts, ""); },
    /** Continue a paused, cancelled, failed or interrupted job with the options it was started with. */
    resume(jobId, opts) {
      const deps = depsOf();
      const job = deps && readJob(deps, pathsOf(deps), jobId);
      if (!job) return Promise.reject(new Error("That transcription job is gone."));
      return execute(Object.assign({
        audioPath: job.audioPath, language: job.language, model: job.model, noteName: job.noteName, recordedDate: job.recordedDate, inWorldDate: job.inWorldDate,
        useVaultNames: job.useVaultNames !== false, correctNames: job.correctNames !== false,
      }, opts || {}), jobId);
    },
    pause() { if (st.phase === "running" && st.controller) st.controller.abort("pause"); },
    cancel() { if (st.phase === "running" && st.controller) st.controller.abort("cancel"); },
    listJobs() { const d = depsOf(); return d ? listJobs(d, pathsOf(d), st.phase === "running" ? st.jobId : "") : []; },
    discard(jobId) {
      const d = depsOf();
      if (!d || (st.phase === "running" && st.jobId === jobId)) return false;
      try { d.fs.rmSync(jobPaths(d, pathsOf(d), jobId).dir, { recursive: true, force: true }); return true; } catch (e) { return false; }
    },
    clearFinishedJobs() { const d = depsOf(); if (!d) return 0; let n = 0; for (const j of api.listJobs()) if (j.status === "done" && api.discard(j.id)) n++; return n; },
    /** The recognised segments of a job (text as recognised, before any name correction). */
    readSegments(jobId) { const d = depsOf(); if (!d) return []; try { return parseSegmentsJsonl(d.fs.readFileSync(jobPaths(d, pathsOf(d), jobId).segments, "utf8")).segments; } catch (e) { return []; } },
    /** Switch some name corrections off and rewrite the note. */
    async rewriteNote(jobId, disabledKeys) { const d = depsOf(); const r = await rewriteTranscriptNote(plugin, d, pathsOf(d), jobId, disabledKeys); if (st.result && st.jobId === jobId) { st.result = Object.assign({}, st.result, { summary: r.summary, count: r.count }); emit(); } return r; },
    corrections(jobId) { const d = depsOf(); if (!d) return null; try { return JSON.parse(d.fs.readFileSync(jobPaths(d, pathsOf(d), jobId).corrections, "utf8")); } catch (e) { return null; } },
    reset() { if (st.phase !== "running") { Object.assign(st, { phase: "idle", jobId: "", progress: null, result: null, message: "", details: "", opts: null }); emit(); } },
    // for the extraction step that comes later
    buildNote: buildTranscriptNote,
    groupParagraphs,
    parseNote: (text, coversEnd) => require("./session-model").parseTranscript(text, coversEnd),
    glossary: (language) => names.buildGlossary(plugin.app, plugin.settings, { language: language || settings().language || "ru", sessionsFolder: LOREBOOK_SESSIONS_FOLDER }),
  };
  return api;
}

module.exports = {
  PARA_GAP_SECONDS, PARA_MAX_SECONDS, AUDIO_EXTENSIONS, LANGUAGES,
  parseProgressLine, parseSegmentsJsonl, resumePoint, formatDuration, formatSpeed, progressStats, resolveAudioInput, guessRecordingDate,
  safeNoteName, defaultNoteName, uniquePath, languageLabel, yamlScalar, groupParagraphs, buildTranscriptNote, buildTranscribeArgs, runEnv,
  friendlyRunError, newJobId, fingerprint, jobPaths, readJob, writeJob, listJobs, findContinuable, transcribeRecording, noteForJob,
  writeTranscriptNote, rewriteTranscriptNote, createSessionTranscription,
};

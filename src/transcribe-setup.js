"use strict";

// ---------- Local transcription: the engine, how it is found, planned, installed and removed ----------
// The engine is a Python virtual environment with faster-whisper (CTranslate2), a speech model and a small script. It lives in
// a folder of its own OUTSIDE the vault, on this device only: the vault may be synced, and a venv with multi-GB models must
// never be. Everything here that touches the computer goes through `deps` (fs, os, path, child_process), which is fetched
// lazily and only on the desktop, so the mobile build never loads Node modules and tests can hand in fakes.
// Nothing in this file is run at start-up. The only network use is runInstall(), started by the user from the plan modal.

const { SCRIPT_VERSION, TRANSCRIBE_PY } = require("./transcribe-script");

// ---------- pinned versions: ALL of them are here. Check them again whenever the plugin is updated. ----------
// faster-whisper and ctranslate2 are the exact pair the author's working pipeline runs (Windows, Python 3.14). Everything
// they depend on is left to pip, inside bounds that keep a future major version from silently breaking the engine; pip picks
// the newest release that supports the Python in use. The two optional extras are not verified on a real machine yet.
const PINNED = {
  "faster-whisper": "==1.2.1",
  "ctranslate2": "==4.8.5",
  "numpy": "<3",
  "huggingface_hub": ">=0.21,<3",
  "tokenizers": "<1",
  "onnxruntime": "<2",
  "av": ">=11,<20",
};
// Only when no ffmpeg is on the computer and the user agrees: a pip package that carries one (about 30 MB).
const FFMPEG_HELPER = { "imageio-ffmpeg": ">=0.5.1,<1" };
// Only for an NVIDIA GPU, and only if the user asks for it: CUDA libraries for CTranslate2 (about 1.3 GB).
const GPU_LIBS = { "nvidia-cublas-cu12": "", "nvidia-cudnn-cu12": ">=9,<10" };

/** Python versions the engine is expected to work with: 3.9 up to and including 3.14 (3.14 is the one it was checked on). */
const PY_MIN = 9;
const PY_MAX = 14;
const PY_PREFERRED = [12, 11, 13, 14, 10, 9];

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;
const MODELS = {
  small: { repo: "Systran/faster-whisper-small", bytes: 0.5 * GB, label: "small", note: "Fastest, least accurate. Names and rare words suffer most." },
  medium: { repo: "Systran/faster-whisper-medium", bytes: 1.5 * GB, label: "medium", note: "A good balance, and the one the pilot used." },
  "large-v3": { repo: "Systran/faster-whisper-large-v3", bytes: 3 * GB, label: "large-v3", note: "Most accurate, slowest, and needs several GB of memory." },
};
const MODEL_IDS = Object.keys(MODELS);
const PACKAGES_DOWNLOAD_BYTES = 0.3 * GB;
const FFMPEG_HELPER_BYTES = 0.03 * GB;
const GPU_LIBS_BYTES = 1.3 * GB;
const HOSTS = {
  pypi: { host: "pypi.org", extra: "files.pythonhosted.org", why: "the Python libraries" },
  hub: { host: "huggingface.co", extra: "its download servers", why: "the speech model" },
};
const MIN_FREE_FACTOR = 1.3;

// ---------- the settings of this device ----------

/** The user's choices, kept in this device's own file (transcribe.json), never in the synced data.json. */
function cleanSettings(raw) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  return {
    engineFolder: str(r.engineFolder), pythonPath: str(r.pythonPath), ffmpegPath: str(r.ffmpegPath),
    model: MODELS[r.model] ? r.model : "medium",
    language: typeof r.language === "string" && /^(auto|[a-z]{2,3})$/.test(r.language) ? r.language : "ru",
    device: ["auto", "cpu", "cuda"].includes(r.device) ? r.device : "auto",
    useVaultNames: r.useVaultNames !== false, correctNames: r.correctNames !== false,
  };
}

// ---------- where things are ----------

const isDesktop = () => {
  try { const o = require("obsidian"); return !!(o.Platform && o.Platform.isDesktopApp); } catch (e) { return false; }
};

/** The Node modules the engine needs, or null on a phone (or anywhere they cannot be loaded). Never called on mobile. */
function nodeDeps() {
  if (!isDesktop()) return null;
  try {
    const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
    if (!fs || !cp || typeof cp.spawn !== "function") return null;
    return { fs, os, path, cp, platform: process.platform, env: process.env };
  } catch (e) { return null; }
}

const pathFor = (platform) => require("path")[platform === "win32" ? "win32" : "posix"];

/** The device-local default engine folder, outside the vault. */
function defaultEngineFolder({ platform, env = {}, home = "" }) {
  const p = pathFor(platform);
  if (platform === "win32") return p.join(env.LOCALAPPDATA || p.join(home, "AppData", "Local"), "Lorebook", "transcribe");
  if (platform === "darwin") return p.join(home, "Library", "Application Support", "Lorebook", "transcribe");
  return p.join(env.XDG_DATA_HOME || p.join(home, ".local", "share"), "Lorebook", "transcribe");
}

function enginePaths(root, platform) {
  const p = pathFor(platform);
  const venv = p.join(root, "venv");
  return {
    root, venv,
    python: platform === "win32" ? p.join(venv, "Scripts", "python.exe") : p.join(venv, "bin", "python"),
    models: p.join(root, "models"),
    modelDir: (model) => p.join(root, "models", model),
    engineJson: p.join(root, "engine.json"),
    script: p.join(root, "transcribe.py"),
    jobs: p.join(root, "jobs"),
  };
}

/** The folder in use: the one chosen on this device, or the default. */
function engineFolderOf(deps, settings) {
  const chosen = settings && typeof settings.engineFolder === "string" ? settings.engineFolder.trim() : "";
  return chosen || defaultEngineFolder({ platform: deps.platform, env: deps.env, home: deps.os.homedir() });
}

/** "" when the folder is fine, else a plain sentence. The folder must be outside the vault, because the vault is synced. */
function validateEngineFolder(folder, { vaultBase = "", platform = "linux" } = {}) {
  const p = pathFor(platform);
  const f = String(folder || "").trim();
  if (!f) return "Choose a folder.";
  if (!p.isAbsolute(f)) return "Use a full path, for example " + (platform === "win32" ? "C:\\Users\\you\\AppData\\Local\\Lorebook\\transcribe." : "/home/you/.local/share/Lorebook/transcribe.");
  const norm = (x) => { const r = p.resolve(x); return (platform === "win32" ? r.toLowerCase() : r).replace(/[\\/]+$/, ""); };
  const inside = (a, b) => { const x = norm(a), y = norm(b); return x === y || x.startsWith(y + (platform === "win32" ? "\\" : "/")); };
  if (vaultBase && (inside(f, vaultBase) || inside(vaultBase, f))) return "The engine folder must be outside the vault. The vault is synced, and the engine is several gigabytes that belong to this computer only.";
  if (p.parse(p.resolve(f)).root === p.resolve(f)) return "Pick a folder, not a whole drive.";
  return "";
}

/** The folders to add to PATH when launching tools: a desktop app on macOS does not see Homebrew's. */
function extraPathDirs(platform) {
  if (platform === "darwin") return ["/opt/homebrew/bin", "/usr/local/bin"];
  if (platform === "linux") return ["/usr/local/bin", "/snap/bin"];
  return [];
}

/** The environment for a process: UTF-8 everywhere. `online` is true only for the install steps that download. */
function engineEnv(deps, { online = false, extra = {} } = {}) {
  const env = Object.assign({}, deps.env);
  const sep = deps.platform === "win32" ? ";" : ":";
  const dirs = extraPathDirs(deps.platform).filter((d) => !(env.PATH || env.Path || "").split(sep).includes(d));
  const key = deps.platform === "win32" && env.Path !== undefined && env.PATH === undefined ? "Path" : "PATH";
  if (dirs.length) env[key] = [env[key] || "", ...dirs].filter(Boolean).join(sep);
  Object.assign(env, {
    PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", PYTHONNOUSERSITE: "1", PYTHONUNBUFFERED: "1",
    PIP_DISABLE_PIP_VERSION_CHECK: "1", PIP_NO_INPUT: "1", HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_DISABLE_PROGRESS_BARS: "1",
  });
  if (online) { delete env.HF_HUB_OFFLINE; delete env.TRANSFORMERS_OFFLINE; }
  else { env.HF_HUB_OFFLINE = "1"; env.TRANSFORMERS_OFFLINE = "1"; }
  return Object.assign(env, extra);
}

// ---------- running a command: an argument array, never a shell string ----------

/** Kill a process and everything it started: taskkill /T /F on Windows, the process group elsewhere. */
function killTree(deps, child) {
  if (!child || child.pid == null || child.exitCode !== null && child.exitCode !== undefined) return;
  try {
    if (deps.platform === "win32") {
      const k = deps.cp.spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", shell: false });
      if (k && typeof k.on === "function") k.on("error", () => { try { child.kill(); } catch (e) { /* gone */ } });
    } else {
      const kill = deps.kill || process.kill.bind(process);
      try { kill(-child.pid, "SIGTERM"); } catch (e) { child.kill("SIGTERM"); }
      const t = setTimeout(() => { try { kill(-child.pid, "SIGKILL"); } catch (e) { /* gone */ } }, 3000);
      if (t && t.unref) t.unref();
    }
  } catch (e) {
    try { child.kill(); } catch (e2) { /* gone */ }
  }
}

/**
 * Run cmd with an argument array. Lines of stdout and stderr (split on \n, \r\n and \r, which pip uses for progress) go to
 * onLine(line, "out"|"err"). Resolves { code, cancelled, timedOut, error, out, tail } and never rejects.
 */
function runCommand(deps, cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const { onLine, signal, env, cwd, timeoutMs } = opts;
    const out = [], tail = [];
    let child = null, done = false, cancelled = false, timedOut = false, timer = null;
    const finish = (res) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (signal && abort) signal.removeEventListener("abort", abort);
      resolve(Object.assign({ code: null, cancelled, timedOut, error: "", out, tail }, res));
    };
    const keep = (line, kind) => {
      if (!line.trim()) return;
      if (kind === "out" && out.length < 5000) out.push(line);
      tail.push(line);
      if (tail.length > 80) tail.shift();
      if (onLine) { try { onLine(line, kind); } catch (e) { /* a faulty listener must not stop the run */ } }
    };
    const abort = () => { cancelled = true; killTree(deps, child); };
    if (signal && signal.aborted) { cancelled = true; return finish({}); }
    try {
      child = deps.cp.spawn(cmd, args.map(String), {
        env, cwd, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"], detached: deps.platform !== "win32",
      });
    } catch (e) { return finish({ code: -1, error: e && e.message ? e.message : String(e) }); }
    if (signal) signal.addEventListener("abort", abort, { once: true });
    if (timeoutMs) timer = setTimeout(() => { timedOut = true; killTree(deps, child); }, timeoutMs);
    for (const [stream, kind] of [[child.stdout, "out"], [child.stderr, "err"]]) {
      if (!stream) continue;
      let buf = "";
      if (typeof stream.setEncoding === "function") stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        buf += chunk;
        const parts = buf.split(/\r\n|\n|\r/);
        buf = parts.pop();
        for (const line of parts) keep(line, kind);
      });
      stream.on("end", () => { if (buf) keep(buf, kind); buf = ""; });
    }
    child.on("error", (e) => finish({ code: -1, error: e && e.message ? e.message : String(e) }));
    child.on("close", (code) => finish({ code }));
  });
}

// ---------- reading what the computer has ----------

const PY_PROBE = "import sys; print('%d.%d.%d|%s' % (sys.version_info[0], sys.version_info[1], sys.version_info[2], sys.executable))";

/** "3.12.4|C:\\...\\python.exe" to { version: [3,12,4], text: "3.12.4", exe }, or null. */
function parsePythonProbe(lines) {
  for (const line of lines || []) {
    const m = /^(\d+)\.(\d+)\.(\d+)\|(.*)$/.exec(String(line).trim());
    if (m) return { version: [+m[1], +m[2], +m[3]], text: m[1] + "." + m[2] + "." + m[3], exe: m[4] };
  }
  return null;
}

/** Whether this Python can run the engine, with a sentence that says why not. */
function pythonVerdict(version) {
  const [maj, min] = version;
  const text = version.join(".");
  if (maj !== 3) return { ok: false, reason: "Python " + text + " is not supported. Install Python 3.12 from python.org." };
  if (min < PY_MIN) return { ok: false, reason: "Python " + text + " is too old: the speech libraries need Python 3." + PY_MIN + " or newer. Python 3.12 is a good choice." };
  if (min > PY_MAX) return { ok: false, reason: "Python " + text + " is too new: the speech libraries have not been checked with it yet. Install Python 3.12 beside it; Lorebook will find it." };
  return { ok: true, reason: "" };
}

/** The ways to start Python, most reliable first. "py" is the Windows launcher; a version after -3. picks that one. */
function pythonCandidates(platform, userPath) {
  const list = [];
  if (userPath && String(userPath).trim()) list.push({ cmd: String(userPath).trim(), args: [], label: String(userPath).trim(), user: true });
  if (platform === "win32") {
    for (const minor of PY_PREFERRED) list.push({ cmd: "py", args: ["-3." + minor], label: "py -3." + minor });
    list.push({ cmd: "python", args: [], label: "python" }, { cmd: "python3", args: [], label: "python3" });
  } else {
    for (const minor of PY_PREFERRED) list.push({ cmd: "python3." + minor, args: [], label: "python3." + minor });
    list.push({ cmd: "python3", args: [], label: "python3" }, { cmd: "python", args: [], label: "python" });
  }
  return list;
}

/** "ffmpeg version 6.1.1-essentials_build-www.gyan.dev Copyright ..." to "6.1.1-essentials_build-www.gyan.dev". */
function parseFfmpegVersion(lines) {
  for (const line of lines || []) {
    const m = /^ffmpeg version\s+(\S+)/i.exec(String(line).trim());
    if (m) return m[1];
  }
  return "";
}

/** "NVIDIA GeForce RTX 3060, 551.23, 12288 MiB" to { name, driver, memoryMiB }, or null. */
function parseNvidiaSmi(lines) {
  for (const line of lines || []) {
    const parts = String(line).split(",").map((s) => s.trim());
    if (parts.length >= 2 && parts[0] && /\d/.test(parts[1])) {
      const mem = /(\d+)\s*MiB/i.exec(parts[2] || "");
      return { name: parts[0], driver: parts[1], memoryMiB: mem ? +mem[1] : 0 };
    }
  }
  return null;
}

function freeBytes(deps, folder) {
  const p = pathFor(deps.platform);
  let dir = folder;
  try {
    for (let i = 0; i < 12 && dir && !deps.fs.existsSync(dir); i++) { const up = p.dirname(dir); if (up === dir) break; dir = up; }
    if (typeof deps.fs.statfsSync !== "function") return null;
    const s = deps.fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch (e) { return null; }
}

/**
 * What this computer offers: Python (a supported one, with the reasons the others were turned down), ffmpeg, an NVIDIA GPU,
 * free disk space in the engine folder's drive and the processor threads. Reads only; installs nothing.
 */
async function detectEnvironment(deps, { pythonPath = "", ffmpegPath = "", engineFolder = "" } = {}) {
  const env = engineEnv(deps, { online: true });
  const run = (cmd, args) => runCommand(deps, cmd, args, { env, timeoutMs: 15000 });
  const [pyResults, ff, gpu] = await Promise.all([
    Promise.all(pythonCandidates(deps.platform, pythonPath).map(async (c) => {
      const r = await run(c.cmd, [...c.args, "-c", PY_PROBE]);
      const info = r.code === 0 ? parsePythonProbe(r.out) : null;
      if (!info) return null;
      return Object.assign({ command: c.cmd, args: c.args, label: c.label, user: !!c.user }, info, pythonVerdict(info.version));
    })),
    (async () => {
      const cmd = ffmpegPath && ffmpegPath.trim() ? ffmpegPath.trim() : "ffmpeg";
      const r = await run(cmd, ["-version"]);
      const version = r.code === 0 ? parseFfmpegVersion(r.out) : "";
      return { ok: !!version, path: version ? (cmd === "ffmpeg" ? "" : cmd) : "", onPath: cmd === "ffmpeg", version, source: version ? (cmd === "ffmpeg" ? "path" : "user") : "none" };
    })(),
    (async () => {
      const r = await run("nvidia-smi", ["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"]);
      const info = r.code === 0 ? parseNvidiaSmi(r.out) : null;
      return info ? Object.assign({ ok: true }, info) : { ok: false, name: "", driver: "", memoryMiB: 0 };
    })(),
  ]);
  const found = [];
  const seen = new Set();
  for (const r of pyResults) {
    if (!r) continue;
    const key = r.exe.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(r);
  }
  const rank = (r) => (r.user ? -1 : PY_PREFERRED.indexOf(r.version[1]) < 0 ? 99 : PY_PREFERRED.indexOf(r.version[1]));
  const usable = found.filter((r) => r.ok).sort((a, b) => rank(a) - rank(b));
  const chosen = usable[0] || null;
  let problem = "";
  if (!found.length) problem = "No Python was found. Install Python 3.12 from python.org (tick \u201cAdd python.exe to PATH\u201d), then check again.";
  else if (!chosen) problem = found.map((r) => r.reason).filter(Boolean)[0];
  const threads = typeof deps.os.availableParallelism === "function" ? deps.os.availableParallelism() : (deps.os.cpus() || []).length || 4;
  const folder = engineFolder || engineFolderOf(deps, {});
  const free = freeBytes(deps, folder);
  return {
    platform: deps.platform,
    python: { ok: !!chosen, chosen, found, problem },
    ffmpeg: ff,
    gpu,
    disk: { folder, freeBytes: free },
    cpu: { threads },
  };
}

// ---------- the plan ----------

function formatBytes(n) {
  if (!(n > 0)) return "none";
  if (n < 0.1 * GB) return Math.max(1, Math.round(n / MB)) + " MB";
  return (Math.round(n / GB * 10) / 10) + " GB";
}

/** The requirement strings for pip, in one place. */
function packageSpecs({ ffmpegHelper = false, gpuLibs = false } = {}) {
  const join = (o) => Object.entries(o).map(([name, rule]) => name + rule);
  return [...join(PINNED), ...(ffmpegHelper ? join(FFMPEG_HELPER) : []), ...(gpuLibs ? join(GPU_LIBS) : [])];
}

/**
 * The explicit list of steps and sizes, BEFORE anything runs. Pure.
 * options: { engineFolder, platform, model, python: {command,args,version}, ffmpegFound, ffmpegHelper, gpuLibs, done: { venv, packages, model } }
 */
function installPlan(options) {
  const o = options || {};
  const model = MODELS[o.model] ? o.model : "medium";
  const platform = o.platform || "linux";
  const paths = enginePaths(o.engineFolder, platform);
  const done = o.done || {};
  const ffmpegHelper = !!o.ffmpegHelper && !o.ffmpegFound;
  const gpuLibs = !!o.gpuLibs;
  const specs = packageSpecs({ ffmpegHelper, gpuLibs });
  const py = o.python || { command: "python", args: [] };
  const packBytes = PACKAGES_DOWNLOAD_BYTES + (ffmpegHelper ? FFMPEG_HELPER_BYTES : 0) + (gpuLibs ? GPU_LIBS_BYTES : 0);
  const steps = [
    {
      id: "venv", title: "Create a private Python environment", network: false, host: "", bytes: 0, diskBytes: 20 * MB,
      detail: "A folder named venv inside the engine folder, made with " + [py.command, ...(py.args || [])].join(" ") + (py.version ? " (Python " + py.version.join(".") + ")" : "") + ". Nothing is installed into your own Python.",
      done: !!done.venv,
    },
    {
      id: "packages", title: "Install the speech libraries", network: true, host: HOSTS.pypi.host, bytes: packBytes, diskBytes: packBytes * 2,
      detail: specs.join(", ") + (ffmpegHelper ? ". The ffmpeg helper is there because ffmpeg was not found on this computer." : ""),
      done: !!done.packages,
    },
    { id: "script", title: "Write the transcription script", network: false, host: "", bytes: 0, diskBytes: 0, detail: "transcribe.py, written by Lorebook so that it always matches this version of the plugin.", done: false, always: true },
    {
      id: "model", title: "Download the " + MODELS[model].label + " speech model", network: true, host: HOSTS.hub.host, bytes: MODELS[model].bytes, diskBytes: MODELS[model].bytes,
      detail: MODELS[model].repo + " from huggingface.co, into the models folder. An interrupted download carries on where it stopped.",
      done: !!done.model,
    },
    { id: "selftest", title: "Check that it works", network: false, host: "", bytes: 0, diskBytes: 0, detail: "Loads the model and transcribes one second of silence, without the network.", done: false, always: true },
  ];
  const todo = steps.filter((s) => s.network && !s.done);
  const downloadBytes = todo.reduce((a, s) => a + s.bytes, 0);
  const diskBytes = Math.round(steps.filter((s) => !s.done).reduce((a, s) => a + s.diskBytes, 0) * MIN_FREE_FACTOR);
  const hosts = [];
  if (todo.some((s) => s.host === HOSTS.pypi.host)) hosts.push({ host: HOSTS.pypi.host, also: HOSTS.pypi.extra, why: HOSTS.pypi.why });
  if (todo.some((s) => s.host === HOSTS.hub.host)) hosts.push({ host: HOSTS.hub.host, also: HOSTS.hub.extra, why: HOSTS.hub.why });
  // About 4 MB/s, plus a few minutes for pip and the self-test: a guide, not a promise.
  const minutes = Math.max(2, Math.round(downloadBytes / (4 * MB) / 60) + 3);
  return { model, folder: paths.root, paths, steps, specs, python: py, hosts, downloadBytes, diskBytes, minutes, ffmpegHelper, gpuLibs };
}

/** The plan as the plain text the user is shown. */
function describePlan(plan) {
  const lines = [];
  lines.push("Install the local speech engine");
  lines.push("Folder (this computer only, outside the vault): " + plan.folder);
  lines.push("");
  plan.steps.forEach((s, i) => {
    const size = s.network ? (s.done ? "already done" : "download about " + formatBytes(s.bytes) + " from " + s.host) : s.done ? "already done" : "on this computer";
    lines.push((i + 1) + ". " + s.title + " (" + size + ")");
    lines.push("   " + s.detail);
  });
  lines.push("");
  if (plan.hosts.length) lines.push("Network: " + plan.hosts.map((h) => h.host + " (" + h.also + ", for " + h.why + ")").join(" and ") + ". Nothing else is contacted, and transcribing a recording later uses no network at all.");
  else lines.push("Network: nothing to download; everything is already here.");
  lines.push("Total download: about " + formatBytes(plan.downloadBytes) + ". Disk needed: about " + formatBytes(plan.diskBytes) + ". Time: about " + plan.minutes + " minutes or more, depending on the connection.");
  return lines.join("\n");
}

/** Problems that make installing pointless right now, as plain sentences. [] when nothing is in the way. */
function planProblems(plan, env) {
  const out = [];
  if (!env || !env.python || !env.python.ok) out.push(env && env.python && env.python.problem ? env.python.problem : "No supported Python was found.");
  if (env && env.disk && env.disk.freeBytes != null && env.disk.freeBytes < plan.diskBytes) out.push("Only " + formatBytes(env.disk.freeBytes) + " is free on that drive; about " + formatBytes(plan.diskBytes) + " is needed.");
  return out;
}

// ---------- the engine's own record ----------

function readState(deps, paths) {
  try {
    const raw = JSON.parse(deps.fs.readFileSync(paths.engineJson, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (e) { return {}; }
}

function writeState(deps, paths, patch) {
  const next = Object.assign({ schema: 1 }, readState(deps, paths), patch);
  deps.fs.mkdirSync(paths.root, { recursive: true });
  deps.fs.writeFileSync(paths.engineJson, JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

/** Whether a model folder holds a usable model: the weights and the config. */
function modelReady(deps, paths, model) {
  try {
    const dir = paths.modelDir(model);
    return deps.fs.statSync(pathFor(deps.platform).join(dir, "model.bin")).size > 50 * MB && deps.fs.existsSync(pathFor(deps.platform).join(dir, "config.json"));
  } catch (e) { return false; }
}

/** Which of the plan's steps are already finished, so a re-run skips them. */
function completedSteps(deps, paths, model, specKey) {
  const state = readState(deps, paths);
  const venvOk = deps.fs.existsSync(paths.python);
  return { venv: venvOk, packages: venvOk && state.packagesKey === specKey, model: modelReady(deps, paths, model) };
}

/** "not-installed", "ready" or "repair", with the line shown in the settings. */
function engineStatus(deps, folder, model) {
  const paths = enginePaths(folder, deps.platform);
  const state = readState(deps, paths);
  const hasAny = deps.fs.existsSync(paths.engineJson) || deps.fs.existsSync(paths.venv);
  if (!hasAny) return { state: "not-installed", message: "Not installed", installedModels: [] };
  const installedModels = MODEL_IDS.filter((m) => modelReady(deps, paths, m));
  const problems = [];
  if (!deps.fs.existsSync(paths.python)) problems.push("the Python environment is missing");
  if (!state.installedAt) problems.push("the last install did not finish");
  if (!installedModels.length) problems.push("no speech model is downloaded");
  else if (!installedModels.includes(model)) problems.push("the " + model + " model is not downloaded");
  if (problems.length) return { state: "repair", message: "Needs repair: " + problems.join(", "), installedModels, problems };
  const dev = state.device && state.device.device === "cuda" ? "GPU " + state.device.compute : "CPU " + ((state.device && state.device.compute) || "int8");
  return { state: "ready", message: "Ready: model " + model + ", " + dev, installedModels, engine: state };
}

/** The script on disk is rewritten whenever it differs from this plugin's copy. */
function ensureScript(deps, paths) {
  deps.fs.mkdirSync(paths.root, { recursive: true });
  let current = "";
  try { current = deps.fs.readFileSync(paths.script, "utf8"); } catch (e) { /* not there yet */ }
  if (current !== TRANSCRIBE_PY) deps.fs.writeFileSync(paths.script, TRANSCRIBE_PY, "utf8");
  return paths.script;
}

// ---------- installing ----------

/** Turn the end of pip's or the script's output into something a person can act on. */
function friendlyError(stepId, lines) {
  const text = (lines || []).join("\n");
  const has = (re) => re.test(text);
  if (has(/No space left|Errno 28|not enough space|There is not enough space/i)) return "The disk is full. Free some space on the drive that holds the engine folder and install again; it carries on where it stopped.";
  if (has(/Permission denied|Access is denied|PermissionError|Errno 13/i)) return "Lorebook could not write to the engine folder. Choose a folder you may write to, or close programs that may be using it.";
  if (has(/getaddrinfo|Name or service not known|Temporary failure in name resolution|Network is unreachable|Max retries exceeded|ConnectionError|ConnectTimeout|ReadTimeout|Connection (?:reset|aborted|refused)|timed out/i)) return "The download could not reach the internet (" + (stepId === "model" ? "huggingface.co" : "pypi.org") + "). Check the connection, a VPN or a firewall, then install again; it carries on where it stopped.";
  if (has(/SSL|CERTIFICATE_VERIFY_FAILED/i)) return "A secure connection could not be made, often because of a company proxy or an antivirus that inspects traffic. Try another network.";
  if (has(/No matching distribution found|Could not find a version that satisfies|no versions? of/i)) return "pip found no installable build of a speech library for this Python. A different Python (3.12 is the safe choice) usually fixes it.";
  if (has(/externally-managed-environment/i)) return "This Python refuses to create a private environment. Install Python 3.12 from python.org.";
  if (has(/No module named venv|ensurepip is not available/i)) return "This Python has no venv module. On Debian or Ubuntu, install the python3-venv package, then try again.";
  const meaningful = (lines || []).filter((l) => !/^\s/.test(l) && !/^Traceback|^File "|^\s*\^+$|^During handling/.test(l) && l.trim().length > 3).slice(-3);
  if (meaningful.length) return "The " + stepId + " step failed: " + meaningful.join(" ").slice(0, 400);
  return "The " + stepId + " step failed. Use Copy details to see the full output.";
}

function lastJson(lines, ev) {
  for (let i = (lines || []).length - 1; i >= 0; i--) {
    try { const j = JSON.parse(lines[i]); if (j && j.ev === ev) return j; } catch (e) { /* not json */ }
  }
  return null;
}

/**
 * Run the plan. Steps already done are skipped (the plan marks them), so running again after a failure or Cancel resumes.
 * onProgress({ stage: "step"|"line"|"percent"|"skip", stepId, index, count, title, line, fraction }); signal: an AbortSignal.
 * Resolves { ok, cancelled, stepId, message, details } and never rejects.
 */
async function runInstall(deps, plan, onProgress, signal) {
  const emit = (p) => { try { if (onProgress) onProgress(p); } catch (e) { /* a faulty listener must not stop the install */ } };
  const paths = plan.paths;
  const env = engineEnv(deps, { online: true });
  const specKey = plan.specs.join(" ");
  const count = plan.steps.length;
  let index = -1;
  try {
    deps.fs.mkdirSync(paths.root, { recursive: true });
    for (const step of plan.steps) {
      index++;
      if (signal && signal.aborted) return { ok: false, cancelled: true, stepId: step.id, message: "Cancelled. Run the install again to carry on.", details: "" };
      if (step.done && !step.always) { emit({ stage: "skip", stepId: step.id, index, count, title: step.title }); continue; }
      emit({ stage: "step", stepId: step.id, index, count, title: step.title });
      const onLine = (line) => emit({ stage: "line", stepId: step.id, index, count, line });
      let res;
      if (step.id === "venv") {
        res = await runCommand(deps, plan.python.command, [...(plan.python.args || []), "-m", "venv", paths.venv], { env, onLine, signal });
        if (res.code === 0) writeState(deps, paths, { python: { version: plan.python.version ? plan.python.version.join(".") : "", exe: plan.python.exe || "" } });
      } else if (step.id === "packages") {
        const args = ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary=:all:", ...plan.specs];
        res = await runCommand(deps, paths.python, args, { env, onLine, signal });
        if (res.code === 0) writeState(deps, paths, { packagesKey: specKey, pins: plan.specs });
      } else if (step.id === "script") {
        ensureScript(deps, paths);
        res = { code: 0, tail: [] };
      } else if (step.id === "model") {
        const args = [paths.script, "--download", "--model", plan.model, "--model-dir", paths.modelDir(plan.model), "--expected-bytes", String(Math.round(MODELS[plan.model].bytes))];
        res = await runCommand(deps, paths.python, args, {
          env, signal,
          onLine: (line) => {
            try {
              const j = JSON.parse(line);
              if (j && j.ev === "download" && j.expected > 0) { emit({ stage: "percent", stepId: step.id, index, count, fraction: Math.min(1, j.bytes / j.expected), line: formatBytes(j.bytes) + " of about " + formatBytes(j.expected) }); return; }
              if (j && j.ev === "error") { onLine(j.message); return; }
            } catch (e) { /* plain text */ }
            onLine(line);
          },
        });
        if (res.code === 0) writeState(deps, paths, { models: Object.assign({}, readState(deps, paths).models, { [plan.model]: { at: new Date().toISOString() } }) });
      } else if (step.id === "selftest") {
        const probe = await runCommand(deps, paths.python, [paths.script, "--probe"], { env: engineEnv(deps), signal, onLine });
        if (probe.cancelled) return { ok: false, cancelled: true, stepId: step.id, message: "Cancelled.", details: "" };
        const versions = lastJson(probe.out, "probe") || {};
        res = await runCommand(deps, paths.python, [paths.script, "--selftest", "--model", plan.model, "--model-dir", paths.modelDir(plan.model), "--device", "auto", "--threads", String(deps.os.cpus().length || 4)], { env: engineEnv(deps), signal, onLine: (line) => { try { const j = JSON.parse(line); if (j.ev === "model") emit({ stage: "line", stepId: step.id, index, count, line: "Loaded on " + j.device + " (" + j.compute + ")" }); else if (j.ev === "error") onLine(j.message); else onLine(line); } catch (e) { onLine(line); } } });
        const ok = res.code === 0 && lastJson(res.out, "selftest");
        if (ok) {
          const model = lastJson(res.out, "model") || {};
          writeState(deps, paths, {
            installedAt: new Date().toISOString(), model: plan.model, scriptVersion: SCRIPT_VERSION,
            device: { device: model.device || "cpu", compute: model.compute || "int8" },
            versions: { faster_whisper: versions.faster_whisper || "", ctranslate2: versions.ctranslate2 || "" },
          });
        } else if (res.code === 0) res = Object.assign({}, res, { code: 5 });
      }
      if (res.cancelled) return { ok: false, cancelled: true, stepId: step.id, message: "Cancelled. Run the install again to carry on where it stopped.", details: (res.tail || []).join("\n") };
      if (res.code !== 0) {
        const details = (res.tail || []).join("\n") + (res.error ? "\n" + res.error : "");
        const lines = (res.tail || []).concat(res.error ? [res.error] : []);
        return { ok: false, cancelled: false, stepId: step.id, message: friendlyError(step.id, lines), details };
      }
    }
    return { ok: true, cancelled: false, stepId: "", message: "The speech engine is ready.", details: "" };
  } catch (e) {
    return { ok: false, cancelled: false, stepId: "", message: friendlyError("install", [String(e && e.message)]), details: String(e && e.stack || e) };
  }
}

// ---------- removing ----------

/** Size in bytes of everything in a folder (counting stops at a sane limit of files). */
function folderSize(deps, folder) {
  const p = pathFor(deps.platform);
  let total = 0, seen = 0;
  const walk = (dir) => {
    let entries = [];
    try { entries = deps.fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      if (++seen > 200000) return;
      const full = p.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else { try { total += deps.fs.statSync(full).size; } catch (e) { /* skip */ } }
    }
  };
  walk(folder);
  return total;
}

/** Whether a folder is, by its contents, an engine folder this plugin made. */
function looksLikeEngine(deps, folder) {
  const paths = enginePaths(folder, deps.platform);
  return deps.fs.existsSync(paths.engineJson) || deps.fs.existsSync(paths.venv) || deps.fs.existsSync(paths.script);
}

/** Remove the engine folder. Refuses a folder that does not look like an engine. The caller has already asked the user. */
function uninstall(deps, folder, { vaultBase = "" } = {}) {
  const bad = validateEngineFolder(folder, { vaultBase, platform: deps.platform });
  if (bad) return { ok: false, message: bad };
  if (!deps.fs.existsSync(folder)) return { ok: true, message: "There was nothing to remove.", removedBytes: 0 };
  if (!looksLikeEngine(deps, folder)) return { ok: false, message: "That folder does not look like a Lorebook engine folder, so nothing was removed." };
  const bytes = folderSize(deps, folder);
  try {
    deps.fs.rmSync(folder, { recursive: true, force: true });
    return { ok: true, message: "Removed " + formatBytes(bytes) + ".", removedBytes: bytes };
  } catch (e) {
    return { ok: false, message: "Could not remove the folder (" + (e && e.message ? e.message : e) + "). Close anything using it and try again." };
  }
}

module.exports = {
  PINNED, FFMPEG_HELPER, GPU_LIBS, PY_MIN, PY_MAX, MODELS, MODEL_IDS, HOSTS, GB, MB,
  cleanSettings, isDesktop, nodeDeps, defaultEngineFolder, enginePaths, engineFolderOf, validateEngineFolder, engineEnv, extraPathDirs,
  killTree, runCommand, parsePythonProbe, pythonVerdict, pythonCandidates, parseFfmpegVersion, parseNvidiaSmi, detectEnvironment,
  formatBytes, packageSpecs, installPlan, describePlan, planProblems, readState, writeState, modelReady, completedSteps, engineStatus,
  ensureScript, friendlyError, runInstall, folderSize, uninstall, looksLikeEngine, PY_PROBE,
};

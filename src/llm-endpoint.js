"use strict";

// ---------- The endpoint for session processing ----------
// Session processing (reading a transcript and proposing changes to the notes) can use a language model. Which one is
// the user's choice: a server on this computer (LM Studio, Ollama), a server on their own network, or a hosted API.
//
// THE RULE: session text is only ever sent to the endpoint the user configured and confirmed in the Lorebook settings,
// and nothing else in the plugin may send it. Everything here is off until the user turns it on. A host that is not on
// this computer or the user's own network is REMOTE, and stays blocked until the user has confirmed that exact host.
// A feature that wants to send a transcript, a scene or a quote to a model must go through chat(), and must ask
// sessionTextMayBeSent(plugin) first; chat() refuses on its own as well, and never touches the network when it refuses.
//
// Where things are kept:
//  - settings.sessionLlm (kind, URL, model, limits, the confirmed remote host) lives in the vault's data.json, so a
//    whole table shares one set-up;
//  - settings.sessionLlmApiKey is DEVICE-LOCAL (session-llm.json, see settings-storage.js) and never syncs with the vault.
// The API key is never put in an error message, a log line or a Notice. Requests go through obsidian.requestUrl, so
// they work on desktop and mobile and are not stopped by CORS.

const DEFAULT_TIMEOUT_MS = 120000;
const ANTHROPIC_VERSION = "2023-06-01";
const ANTHROPIC_MAX_TOKENS = 4096;
const TEST_PROMPT = "Reply with the single word: ok";

const KINDS = ["openai", "anthropic"];

/** The choices in the settings dropdown. `url: null` keeps whatever address is there. */
const PRESETS = [
  { id: "lmstudio", name: "LM Studio (this computer)", kind: "openai", url: "http://localhost:1234/v1", short: "LM Studio" },
  { id: "ollama", name: "Ollama (this computer)", kind: "openai", url: "http://localhost:11434/v1", short: "Ollama" },
  { id: "openai", name: "OpenAI-compatible (custom URL)", kind: "openai", url: null, short: "OpenAI-compatible server" },
  { id: "anthropic", name: "Anthropic", kind: "anthropic", url: "https://api.anthropic.com", short: "Anthropic" },
  { id: "custom", name: "Custom", kind: null, url: null, short: "Custom endpoint" },
];

function defaultSettings() {
  return { enabled: false, kind: "openai", baseUrl: "", model: "", maxContextTokens: 32000, temperature: 0.2, confirmedRemoteHost: "" };
}

const clampNumber = (value, min, max, fallback) => {
  const n = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** A well-formed copy of what was saved: unknown or malformed values fall back to the defaults (which are off). */
function cleanSettings(raw) {
  const d = defaultSettings();
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  return {
    enabled: s.enabled === true,
    kind: KINDS.includes(s.kind) ? s.kind : d.kind,
    baseUrl: text(s.baseUrl),
    model: text(s.model),
    maxContextTokens: Math.round(clampNumber(s.maxContextTokens, 1000, 2000000, d.maxContextTokens)),
    temperature: clampNumber(s.temperature, 0, 2, d.temperature),
    confirmedRemoteHost: text(s.confirmedRemoteHost).toLowerCase(),
  };
}

// ---------- Addresses ----------

/** The URL object for a base address, or null unless it is a usable http(s) address. */
function parseBase(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  return url;
}

/** The host name of an address (lower case, no port, no brackets around an IPv6 address), or "". */
function hostOf(value) {
  const url = parseBase(value);
  return url ? url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase() : "";
}

function ipv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

function asHost(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return hostOf(raw);
  return hostOf("http://" + (raw.split(":").length > 2 && !raw.startsWith("[") ? "[" + raw + "]" : raw));
}

/**
 * True when the address is this computer or the user's own network: localhost, *.localhost, 127.0.0.0/8, ::1,
 * and the private ranges 10/8, 172.16/12, 192.168/16, 100.64/10 (Tailscale), plus IPv6 fc00::/7 and fe80::/10.
 * Anything else is remote. Accepts a full address or a bare host name.
 */
function isLocalHost(value) {
  const host = asHost(value);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const v4 = ipv4(host);
  if (v4) {
    const [a, b] = v4;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(":")) {
    if (host === "::1") return true;
    const first = parseInt(host.split(":")[0] || "0", 16);
    return Number.isFinite(first) && ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80);
  }
  return false;
}

/** "this-computer" for loopback, "network" for private ranges, otherwise "remote". */
function reach(value) {
  if (!isLocalHost(value)) return "remote";
  const host = asHost(value);
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || (ipv4(host) || [])[0] === 127 ? "this-computer" : "network";
}

/** Apply a new address. When the host changes, the confirmation of a remote host is cleared. Returns true when it was. */
function setBaseUrl(settings, value) {
  const next = String(value ?? "").trim();
  const hostChanged = hostOf(next) !== hostOf(settings.baseUrl);
  settings.baseUrl = next;
  if (hostChanged && settings.confirmedRemoteHost) {
    settings.confirmedRemoteHost = "";
    return true;
  }
  return false;
}

/** Choose a preset: fills the kind and, when the preset has one, the address. Returns true when a confirmation was cleared. */
function applyPreset(settings, id) {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return false;
  if (preset.kind) settings.kind = preset.kind;
  return preset.url != null ? setBaseUrl(settings, preset.url) : false;
}

/** The preset the settings match exactly, otherwise "custom". */
function presetFor(settings) {
  const url = String(settings?.baseUrl ?? "").trim().replace(/\/+$/, "");
  const hit = PRESETS.find((p) => p.url && p.url === url && p.kind === settings.kind);
  return hit ? hit.id : "custom";
}

// ---------- Status ----------

/**
 * Whether session text may be sent, and why not. `apiKey` is optional: pass the device-local key to also check that a
 * hosted Anthropic endpoint has one. Returns { ready, local, scope, host, problems[], warnings[] }.
 */
function endpointStatus(settings, apiKey) {
  const s = settings && typeof settings === "object" ? settings : {};
  const problems = [];
  const warnings = [];
  const url = parseBase(s.baseUrl);
  const host = url ? hostOf(s.baseUrl) : "";
  const local = !!url && isLocalHost(s.baseUrl);
  if (s.enabled !== true) problems.push("Session processing with a language model is turned off.");
  if (!String(s.baseUrl ?? "").trim()) problems.push("Enter the endpoint URL.");
  else if (!url) problems.push("The endpoint URL must be a full http:// or https:// address.");
  else if (url.username || url.password) problems.push("Remove the user name and password from the URL; use the API key field instead.");
  if (!String(s.model ?? "").trim()) problems.push("Enter the model name.");
  if (url && !local && s.confirmedRemoteHost !== host) problems.push(`Confirm that session transcripts may be sent to ${host}.`);
  if (url && !local && url.protocol === "http:") warnings.push("This remote address is not encrypted (http). Use https if the server supports it.");
  if (s.kind === "anthropic" && apiKey !== undefined && !String(apiKey ?? "").trim()) problems.push("Anthropic needs an API key.");
  return { ready: problems.length === 0, local, scope: url ? reach(s.baseUrl) : "", host, problems, warnings };
}

/** The one-line status shown under the settings and in the test results. */
function statusLine(status) {
  if (!status.host) return "No endpoint yet: " + (status.problems[0] || "enter a URL.");
  if (status.local) {
    return status.scope === "this-computer"
      ? `Local endpoint on ${status.host}: session text stays on this computer`
      : `Endpoint on your own network (${status.host}): session text stays on your own machines`;
  }
  return `Remote endpoint ${status.host}: session text will be sent there`;
}

/** A short name of the endpoint, for the Session review screen: "LM Studio on this computer". */
function describeEndpoint(settings) {
  const s = settings || {};
  if (s.enabled !== true) return "not configured";
  const status = endpointStatus(s);
  if (!status.ready) return "set-up incomplete";
  const preset = PRESETS.find((p) => p.url && p.url === String(s.baseUrl).trim().replace(/\/+$/, "") && p.kind === s.kind);
  const name = preset ? preset.short : s.model || "the endpoint";
  if (status.scope === "this-computer") return `${name} on this computer`;
  if (status.scope === "network") return `${name} on your network (${status.host})`;
  return `${name} (remote: ${status.host})`;
}

// ---------- Requests ----------

const trimSlash = (value) => String(value).trim().replace(/\/+$/, "");

/** The address requests go to. The base may or may not already end in /v1 or the endpoint's own path. */
function requestAddress(kind, baseUrl) {
  let base = trimSlash(baseUrl);
  if (kind === "anthropic") return base.replace(/\/v1\/messages$/, "").replace(/\/v1$/, "") + "/v1/messages";
  return base.replace(/\/chat\/completions$/, "") + "/chat/completions";
}

/**
 * The arguments for obsidian.requestUrl. `json` asks for a JSON answer: OpenAI's response_format, or for Anthropic an
 * instruction in the system prompt (the Messages API has no such switch).
 */
function buildRequest(settings, apiKey, { system = "", user = "", json = false } = {}, options = {}) {
  const key = String(apiKey ?? "").trim();
  const temperature = clampNumber(settings.temperature, 0, 2, 0.2);
  const base = { method: "POST", contentType: "application/json", throw: false };
  if (settings.kind === "anthropic") {
    const sys = (system ? String(system) : "") + (json ? (system ? "\n\n" : "") + "Reply with a single valid JSON value and nothing else." : "");
    const body = { model: settings.model, max_tokens: ANTHROPIC_MAX_TOKENS, temperature: Math.min(1, temperature), messages: [{ role: "user", content: String(user) }] };
    if (sys) body.system = sys;
    return Object.assign(base, {
      url: requestAddress("anthropic", settings.baseUrl),
      headers: { "anthropic-version": ANTHROPIC_VERSION, ...(key ? { "x-api-key": key } : {}) },
      body: JSON.stringify(body),
    });
  }
  const messages = [];
  if (system) messages.push({ role: "system", content: String(system) });
  messages.push({ role: "user", content: String(user) });
  const body = { model: settings.model, messages, temperature, stream: false };
  if (json && !options.noResponseFormat) body.response_format = { type: "json_object" };
  return Object.assign(base, {
    url: requestAddress("openai", settings.baseUrl),
    headers: key ? { Authorization: "Bearer " + key } : {},
    body: JSON.stringify(body),
  });
}

/** Take the API key (and anything that looks like a bearer token) out of a message, and keep it short. */
function scrub(message, apiKey) {
  let text = String(message ?? "");
  const key = String(apiKey ?? "").trim();
  if (key) text = text.split(key).join("[key hidden]");
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+\/=-]{8,}/gi, "$1[key hidden]").replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[key hidden]");
  return text.length > 400 ? text.slice(0, 400) + "…" : text;
}

const asJson = (value) => {
  if (value && typeof value === "object") return value;
  if (typeof value === "string") { try { return JSON.parse(value); } catch { return null; } }
  return null;
};

const errorText = (json) => {
  const e = json && json.error;
  if (typeof e === "string") return e;
  if (e && typeof e.message === "string") return e.message;
  if (json && typeof json.message === "string") return json.message;
  return "";
};

const STATUS_HINT = {
  400: "The server did not accept the request",
  401: "The API key was refused",
  403: "The server refused access",
  404: "Nothing answered at this address, or the model was not found",
  408: "The server timed out",
  429: "Too many requests, or the quota is used up",
};

/**
 * What came back, as { ok: true, text } or { ok: false, error }. `kind` is "openai" or "anthropic", `json` is the parsed
 * body (or its text) and `status` the HTTP status when known. The key is never part of the result.
 */
function parseResponse(kind, json, status) {
  const body = asJson(json);
  const failed = typeof status === "number" && (status < 200 || status >= 300);
  const detail = errorText(body);
  if (failed || (body && body.error)) {
    const hint = STATUS_HINT[status] || (status >= 500 ? "The server had a problem" : "The request failed");
    return { ok: false, error: `${typeof status === "number" ? hint + " (HTTP " + status + ")" : hint}${detail ? ": " + detail : ""}` };
  }
  if (!body) return { ok: false, error: "The server did not answer with JSON. Check that the URL is the API address, for example ending in /v1." };
  if (kind === "anthropic") {
    const parts = Array.isArray(body.content) ? body.content.filter((c) => c && c.type === "text" && typeof c.text === "string") : [];
    const text = parts.map((c) => c.text).join("");
    if (!text.trim()) return { ok: false, error: "The model returned no text" + (body.stop_reason ? " (stopped: " + body.stop_reason + ")" : "") + "." };
    return { ok: true, text };
  }
  const choices = Array.isArray(body.choices) ? body.choices : [];
  if (!choices.length) return { ok: false, error: "The server returned no choices. Check the model name." };
  const message = choices[0] && choices[0].message;
  const text = message && typeof message.content === "string" ? message.content : typeof choices[0].text === "string" ? choices[0].text : "";
  if (!text.trim()) return { ok: false, error: "The model returned an empty answer" + (choices[0].finish_reason ? " (finish reason: " + choices[0].finish_reason + ")" : "") + "." };
  return { ok: true, text };
}

// ---------- The client ----------

const keyOf = (plugin) => String(plugin?.settings?.sessionLlmApiKey ?? "").trim();

/** The state of the user's endpoint for this plugin, with the device-local key taken into account. */
function pluginStatus(plugin) {
  return endpointStatus(plugin?.settings?.sessionLlm, keyOf(plugin));
}

/**
 * The gate for the session extractor: true only when the endpoint is on, complete and, if remote, confirmed.
 * Call this before preparing any transcript text for sending.
 */
function sessionTextMayBeSent(plugin) {
  return pluginStatus(plugin).ready;
}

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function send(request, apiKey, timeoutMs) {
  const { requestUrl } = require("obsidian");
  let res;
  try {
    res = await withTimeout(Promise.resolve(requestUrl(request)), timeoutMs);
  } catch (e) {
    const timedOut = e && e.message === "timeout";
    throw new Error(timedOut
      ? `The endpoint did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
      : "Could not reach the endpoint: " + scrub(e && e.message || e, apiKey));
  }
  let json = null;
  try { json = res.json; } catch { json = null; }
  if (json == null && typeof res.text === "string") json = asJson(res.text);
  return { status: res.status, json, text: typeof res.text === "string" ? res.text : "" };
}

/**
 * Send one prompt to the user's endpoint and return the text of the answer. Throws an Error with a readable message,
 * and without touching the network, unless the endpoint is ready (see endpointStatus).
 */
async function chat(plugin, { system = "", user = "", json = false } = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const apiKey = keyOf(plugin);
  const status = endpointStatus(plugin?.settings?.sessionLlm, apiKey);
  if (!status.ready) throw new Error("The session endpoint is not ready: " + status.problems.join(" "));
  const settings = plugin.settings.sessionLlm;
  let reply = await send(buildRequest(settings, apiKey, { system, user, json }), apiKey, timeoutMs);
  // Some local servers (LM Studio) only take a schema for response_format; ask again without it and rely on the prompt.
  if (json && settings.kind === "openai" && reply.status === 400 && /response_format/i.test(JSON.stringify(reply.json) + reply.text)) {
    reply = await send(buildRequest(settings, apiKey, { system, user, json }, { noResponseFormat: true }), apiKey, timeoutMs);
  }
  const parsed = parseResponse(settings.kind, reply.json, reply.status);
  if (!parsed.ok) throw new Error(scrub(parsed.error, apiKey));
  return parsed.text;
}

/** A tiny round trip for the settings and the command. Never throws: { ok, ms, message }. */
async function testConnection(plugin, options) {
  const started = Date.now();
  try {
    const text = await chat(plugin, { system: "", user: TEST_PROMPT }, options);
    const ms = Date.now() - started;
    const shown = text.trim().replace(/\s+/g, " ");
    return { ok: true, ms, message: `Connected in ${ms} ms. The model answered: ${shown.length > 60 ? shown.slice(0, 60) + "…" : shown}` };
  } catch (e) {
    return { ok: false, ms: Date.now() - started, message: scrub(e && e.message || e, keyOf(plugin)) };
  }
}

/** The command "Check the session LLM endpoint". */
function azurSessionLlm(plugin) {
  plugin.addCommand({
    id: "session-llm-test",
    name: "Check the session LLM endpoint",
    callback: async () => {
      const { Notice } = require("obsidian");
      const status = pluginStatus(plugin);
      if (!status.ready) {
        new Notice("Session endpoint not ready: " + status.problems[0] + " Open Lorebook settings, Session processing.", 8000);
        return;
      }
      new Notice("Testing the session endpoint…", 2500);
      const result = await testConnection(plugin);
      new Notice((result.ok ? "Session endpoint works. " : "Session endpoint failed. ") + result.message, result.ok ? 6000 : 10000);
    },
  });
}

module.exports = {
  azurSessionLlm,
  chat,
  sessionTextMayBeSent,
  testConnection,
  helpers: {
    ANTHROPIC_VERSION, DEFAULT_TIMEOUT_MS, KINDS, PRESETS, TEST_PROMPT,
    applyPreset, buildRequest, cleanSettings, defaultSettings, describeEndpoint, endpointStatus, hostOf, isLocalHost,
    parseResponse, pluginStatus, presetFor, requestAddress, scrub, setBaseUrl, statusLine,
  },
};

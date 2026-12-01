"use strict";

/*
 * Lorebook Radio: a docked player for the Spotify songs listed in the "Theme song"
 * sections of your notes. Everything the user sees is our own UI (parchment dock,
 * stations, queue, progress). Spotify's embed is only the audio engine and stays
 * hidden unless the user logs in or turns on "Show player".
 *
 * Honest limits:
 * - Spotify embeds play full tracks only for a logged in Spotify account (Premium
 *   or free) and an Obsidian/Chromium build with Widevine. Otherwise they play
 *   30 second previews.
 * - The engine is a hidden Electron <webview>. We read its play state from media
 *   events and click Spotify's own play button. The button selectors are guesses
 *   (RADIO_PLAY_SELECTORS) and may break whenever Spotify changes the embed page.
 *   If no button is found the user gets a Notice and can use "Show player".
 * - Auto advance on the "ended" event applies to tracks and episodes. For albums,
 *   playlists and shows the embed itself moves between tracks, so use Next.
 * - Mobile has no webview: an iframe is shown visibly with no remote control, no
 *   progress and no auto advance. Our transport buttons are hidden there.
 * - Closing the dock removes the player view, which stops playback. Use the mini
 *   strip to keep music going while the dock is out of the way.
 * - Display only. This module never writes to notes.
 * - No polling and no observers. Updates come from vault and workspace events,
 *   webview events, and a few single shot timers (all cleaned up on unload).
 */

const RADIO_SPOTIFY_RE = /open\.spotify\.com\/(?:embed\/)?(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/g;
const RADIO_HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const RADIO_SECTION_NAMES = ["theme song", "theme songs", "song", "songs"];
const RADIO_AUTO_RE = /^>\s*\[!azur-auto\]/i;

// GUESSES about Spotify's embed page. Kept in one place so they are easy to fix.
const RADIO_PLAY_SELECTORS = [
  '[data-testid="play-pause-button"]',
  'button[aria-label^="Play"]',
  'button[aria-label*="play" i]',
];

const RADIO_EMBED_PREFIX = "https://open.spotify.com/embed/";
const RADIO_UPNEXT_COUNT = 6;

// Returns unique {kind, id} pairs from the song sections of a note's text.
// Handles plain links, embed urls and the src of pasted embed iframes.
function radioParseSongs(text) {
  const lines = String(text || "").split(/\r?\n/);
  const body = [];
  let inSection = false;
  for (const line of lines) {
    const heading = RADIO_HEADING_RE.exec(line);
    if (heading) {
      // Any heading ends the previous section; a song heading starts a new one.
      inSection = RADIO_SECTION_NAMES.includes(heading[1].trim().toLowerCase());
      continue;
    }
    if (RADIO_AUTO_RE.test(line)) {
      inSection = false;
      continue;
    }
    if (inSection) body.push(line);
  }

  const songs = [];
  const seen = new Set();
  for (const match of body.join("\n").matchAll(RADIO_SPOTIFY_RE)) {
    const kind = match[1];
    const id = match[2];
    const key = kind + "/" + id;
    if (seen.has(key)) continue;
    seen.add(key);
    songs.push({ kind: kind, id: id });
  }
  return songs;
}

function radioHeight(kind) {
  return kind === "track" || kind === "episode" ? 152 : 352;
}

function radioEmbedUrl(song) {
  return RADIO_EMBED_PREFIX + song.kind + "/" + song.id;
}

function radioPublicUrl(song) {
  return "https://open.spotify.com/" + song.kind + "/" + song.id;
}

function radioSongKey(song) {
  return song.kind + "/" + song.id;
}

function radioSameSong(a, b) {
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

function radioNoteName(path) {
  return String(path || "").split("/").pop().replace(/\.md$/i, "");
}

// m:ss, or h:mm:ss from one hour up. Unknown values show as 0:00.
function radioFormatTime(sec) {
  let s = Math.floor(Number(sec));
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = (r < 10 ? "0" : "") + r;
  if (h > 0) return h + ":" + (m < 10 ? "0" : "") + m + ":" + ss;
  return m + ":" + ss;
}

function radioTruncate(text, max) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, Math.max(0, max - 1)).trimEnd() + "…" : s;
}

// True when path equals or lies under any excluded folder entry.
function radioExcluded(path, folders) {
  if (!Array.isArray(folders)) return false;
  const p = String(path || "");
  for (const raw of folders) {
    const f = String(raw || "").replace(/^\/+|\/+$/g, "");
    if (!f) continue;
    if (p === f || p.startsWith(f + "/")) return true;
  }
  return false;
}

// Frontmatter category as a plain string ("" when missing).
function radioCategory(value) {
  let v = Array.isArray(value) ? value[0] : value;
  if (v === undefined || v === null) return "";
  v = String(v).replace(/^\[\[|\]\]$/g, "").trim();
  return v;
}

// Small seeded generator (mulberry32). Used by tests; the dock uses Math.random.
function radioMakeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates. Returns a new array; rng must return numbers in [0, 1).
function radioShuffle(list, rng) {
  const random = typeof rng === "function" ? rng : Math.random;
  const a = Array.from(list || []);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

/*
 * Builds a play queue from index entries.
 * entries: [{kind, id, path (or sourcePath/source), category}]
 * opts: {station: "note" | "all" | "cat:<Category>", notePath (for "note"),
 *        shuffle (default true), rng, avoidFirst ({kind,id} or "kind/id")}
 * Returns unique songs as [{kind, id, source, sourcePath}] (source and sourcePath
 * both hold the note path). Without shuffle the order is sorted by note path, then
 * by order inside the note. With shuffle, avoidFirst keeps the previous round's
 * last song from opening the new round when more than one song exists.
 */
function radioBuildQueue(entries, opts) {
  const o = opts || {};
  const station = o.station || "all";
  const random = typeof o.rng === "function" ? o.rng : Math.random;
  const shuffle = o.shuffle !== false;

  let list = [];
  for (const e of entries || []) {
    if (!e || !e.kind || !e.id) continue;
    list.push({
      kind: e.kind,
      id: e.id,
      path: String(e.sourcePath || e.source || e.path || ""),
      category: e.category,
    });
  }

  if (station === "note") {
    if (o.notePath) list = list.filter((e) => e.path === o.notePath);
  } else if (station.startsWith("cat:")) {
    const cat = station.slice(4);
    list = list.filter((e) => e.category === cat);
  }

  // Array.prototype.sort is stable, so songs keep their order inside a note.
  list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const seen = new Set();
  let out = [];
  for (const e of list) {
    const key = radioSongKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: e.kind, id: e.id, source: e.path, sourcePath: e.path });
  }

  if (shuffle) {
    out = radioShuffle(out, random);
    const avoid = o.avoidFirst
      ? (typeof o.avoidFirst === "string" ? o.avoidFirst : radioSongKey(o.avoidFirst))
      : "";
    if (avoid && out.length > 1 && radioSongKey(out[0]) === avoid) {
      const j = 1 + Math.floor(random() * (out.length - 1));
      const tmp = out[0];
      out[0] = out[j];
      out[j] = tmp;
    }
  }
  return out;
}

// Script injected into the Spotify embed page. It reports media events through
// console.log (read by the dock via the webview console-message event), exposes a
// play/pause click, and starts playback shortly after load when asked to.
function radioInjectedScript(selectors, autoplay) {
  if (window.__azurRadioInstalled) return;
  window.__azurRadioInstalled = true;
  var lastTick = 0;
  function send(name, el) {
    try {
      console.log("azur-radio:" + JSON.stringify({ e: name, t: el.currentTime, d: el.duration }));
    } catch (err) { /* ignore */ }
  }
  ["play", "pause", "ended", "timeupdate", "loadedmetadata"].forEach(function (name) {
    // Media events do not bubble, so listen in the capture phase.
    document.addEventListener(name, function (ev) {
      var el = ev.target;
      if (!el || (el.tagName !== "AUDIO" && el.tagName !== "VIDEO")) return;
      if (name === "timeupdate") {
        var now = Date.now();
        if (now - lastTick < 1000) return;
        lastTick = now;
      }
      send(name, el);
    }, true);
  });
  function findButton() {
    for (var i = 0; i < selectors.length; i++) {
      var b = document.querySelector(selectors[i]);
      if (b) return b;
    }
    return null;
  }
  window.__azurRadioToggle = function () {
    var b = findButton();
    if (!b) return false;
    b.click();
    return true;
  };
  if (autoplay) {
    setTimeout(function () {
      var media = document.querySelectorAll("audio,video");
      var playing = false;
      for (var i = 0; i < media.length; i++) {
        if (!media[i].paused) playing = true;
      }
      if (!playing) window.__azurRadioToggle();
    }, 1200);
  }
}

function radioInjectCode(autoplay) {
  return "(" + radioInjectedScript.toString() + ")(" + JSON.stringify(RADIO_PLAY_SELECTORS) + "," + (autoplay ? "true" : "false") + ")";
}

// One place that makes a Spotify player view. On desktop it is an Electron
// <webview> with its own saved cookie jar, so a Spotify login is remembered and
// the player runs in its own process. On mobile, or when webviews are missing, it
// falls back to a plain iframe.
const AZUR_SPOTIFY_PARTITION = "persist:lorebook-spotify";
function azurSpotifyView(src, height) {
  const hasWebview = typeof window !== "undefined" && !!(window.process && window.process.versions && window.process.versions.electron);
  let view;
  if (hasWebview) {
    view = document.createElement("webview");
    view.setAttribute("partition", AZUR_SPOTIFY_PARTITION);
    view.setAttribute("webpreferences", "autoplayPolicy=no-user-gesture-required");
    view.setAttribute("allowpopups", "");
    view.style.display = "block";
    view.style.width = "100%";
    view.style.height = height + "px";
  } else {
    view = document.createElement("iframe");
    view.setAttribute("width", "100%");
    view.setAttribute("height", String(height));
    view.setAttribute("allow", "encrypted-media; autoplay");
    view.style.border = "0";
  }
  view.setAttribute("src", src);
  view.dataset.azurWebview = hasWebview ? "1" : "";
  return view;
}
function azurSetSpotifyViewHeight(view, height) {
  if (view.dataset.azurWebview) view.style.height = height + "px";
  else view.setAttribute("height", String(height));
}

// ---------- Spotify app engine: pure helpers ----------

const RADIO_APP_REDIRECT = "obsidian://lorebook-spotify";
const RADIO_APP_SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing";
const RADIO_APP_WINDOW = 100;

/** Random PKCE code verifier, 64 characters from the unreserved set. */
function radioPkceVerifier() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = new Uint8Array(64);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

/** base64url(SHA-256(verifier)), as the PKCE S256 method asks. */
async function radioPkceChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data));
  let bin = "";
  for (let i = 0; i < digest.length; i++) bin += String.fromCharCode(digest[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The Spotify URI of a song: spotify:track:ID and so on. */
function radioSpotifyUri(song) {
  return "spotify:" + song.kind + ":" + song.id;
}

/**
 * The body of PUT /me/player/play for a queue. Tracks and episodes go out as a
 * window of up to `max` uris starting at `index`. Albums, playlists, shows and
 * artists play on their own as a context.
 */
function radioBuildPlayBody(queue, index, max) {
  const cur = queue[index];
  if (!cur) return null;
  if (cur.kind !== "track" && cur.kind !== "episode") return { context_uri: radioSpotifyUri(cur) };
  const uris = [];
  for (let i = index; i < queue.length && uris.length < (max || RADIO_APP_WINDOW); i++) {
    const s = queue[i];
    if (s.kind === "track" || s.kind === "episode") uris.push(radioSpotifyUri(s));
  }
  return { uris };
}

/** The `reason` of a Spotify API error body, e.g. NO_ACTIVE_DEVICE or PREMIUM_REQUIRED. */
function radioParseApiReason(json) {
  if (!json || typeof json !== "object") return "";
  const err = json.error;
  if (err && typeof err === "object" && typeof err.reason === "string") return err.reason;
  return "";
}

module.exports = {
  RADIO_APP_REDIRECT,
  RADIO_APP_SCOPES,
  RADIO_APP_WINDOW,
  RADIO_SECTION_NAMES,
  RADIO_UPNEXT_COUNT,
  azurSetSpotifyViewHeight,
  azurSpotifyView,
  radioBuildPlayBody,
  radioBuildQueue,
  radioCategory,
  radioEmbedUrl,
  radioExcluded,
  radioFormatTime,
  radioHeight,
  radioInjectCode,
  radioMakeRng,
  radioNoteName,
  radioParseApiReason,
  radioParseSongs,
  radioPkceChallenge,
  radioPkceVerifier,
  radioPublicUrl,
  radioSameSong,
  radioShuffle,
  radioSpotifyUri,
  radioTruncate,
};

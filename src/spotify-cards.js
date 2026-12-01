"use strict";

const { azurSpotifyView } = require("./radio-audio");

function azurSpotify(plugin) {
  const obsidian = require("obsidian");

  // Enabled unless the user switched it off explicitly.
  if (!plugin.settings) plugin.settings = {};
  if (plugin.settings.spotifyCards === false) return;
  if (!plugin.settings.songCache || typeof plugin.settings.songCache !== "object") {
    plugin.settings.songCache = {};
  }
  const cache = plugin.settings.songCache;

  const SELECTOR = 'iframe[src*="open.spotify.com/embed/"]';
  const SRC_RE = /open\.spotify\.com\/embed\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/;
  const LABELS = { track: "Song", album: "Album", playlist: "Playlist", episode: "Episode", show: "Show", artist: "Artist" };
  const OEMBED = "https://open.spotify.com/oembed?url=";
  const SAVE_DELAY = 2000;

  const inflight = new Map(); // public url -> promise, so each url is requested once
  let observer = null;
  let sweepFrame = 0;
  let saveTimer = 0;
  let saveDirty = false;
  let unloaded = false;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Save settings at most once per SAVE_DELAY after new cache entries.
  function scheduleSave() {
    saveDirty = true;
    if (saveTimer) return;
    saveTimer = window.setTimeout(flushSave, SAVE_DELAY);
  }

  function flushSave() {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = 0;
    if (!saveDirty) return;
    saveDirty = false;
    Promise.resolve()
      .then(() => plugin.saveSettings())
      .catch(() => {});
  }

  // Title and thumbnail from Spotify's public oEmbed. Never throws.
  function fetchMeta(pub) {
    if (cache[pub]) return Promise.resolve(cache[pub]);
    if (inflight.has(pub)) return inflight.get(pub);
    const p = Promise.resolve()
      .then(() => obsidian.requestUrl({
        url: OEMBED + encodeURIComponent(pub),
        method: "GET",
        throw: false,
      }))
      .then((res) => {
        if (!res || res.status !== 200) return null;
        let data = null;
        try { data = JSON.parse(res.text); } catch (e) { return null; }
        if (!data || !data.title) return null;
        const entry = {
          title: String(data.title),
          thumb: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
        };
        cache[pub] = entry;
        scheduleSave();
        return entry;
      })
      .catch(() => null)
      .finally(() => { inflight.delete(pub); });
    inflight.set(pub, p);
    return p;
  }

  const thumbs = new Map(); // thumbnail url -> promise of a data URL (kept for this session)
  function thumbData(url) {
    if (thumbs.has(url)) return thumbs.get(url);
    const p = Promise.resolve()
      .then(() => obsidian.requestUrl({ url, method: "GET", throw: false }))
      .then((res) => {
        if (!res || res.status !== 200 || !res.arrayBuffer) return null;
        const bytes = new Uint8Array(res.arrayBuffer);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        const type = (res.headers && (res.headers["content-type"] || res.headers["Content-Type"])) || "image/jpeg";
        return "data:" + type + ";base64," + btoa(bin);
      })
      .catch(() => null);
    thumbs.set(url, p);
    return p;
  }

  function buildCard(kind, id, src) {
    const pub = `https://open.spotify.com/${kind}/${id}`;
    const height = kind === "track" || kind === "episode" ? 152 : 352;

    const card = el("div", "azur-song");
    card.dataset.kind = kind;

    const cover = el("div", "azur-song-cover", "Spotify");
    const info = el("div", "azur-song-info");
    const label = el("span", "azur-song-label", LABELS[kind] || "Album");
    const title = el("span", "azur-song-title", "Loading...");
    info.append(label, title);

    const actions = el("div", "azur-song-actions");
    const play = el("button", "azur-song-play", "Play");
    play.type = "button";
    const open = el("a", "azur-song-open", "Open");
    open.href = pub;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    actions.append(play, open);

    card.append(cover, info, actions);

    // Keep editor clicks on the card from moving the cursor in Live Preview.
    card.addEventListener("mousedown", (e) => e.stopPropagation());

    // Player state: saved holds the card's own children while a player is shown.
    let saved = null;

    function closePlayer(refocus) {
      if (!saved) return;
      const nodes = saved;
      saved = null;
      card.classList.remove("is-playing");
      card.replaceChildren(...nodes);
      if (refocus) play.focus();
    }
    card._azurClose = closePlayer;

    play.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (saved) return;

      // Play starts the radio with this song, so it looks and behaves like the
      // radio everywhere. The small inline player below is only a fallback.
      if (typeof plugin.radioPlaySong === "function") {
        const activeNote = plugin.app.workspace.getActiveFile();
        plugin.radioPlaySong({ kind, id }, activeNote ? activeNote.path : "");
        return;
      }

      // Only one player at a time.
      document.querySelectorAll(".azur-song.is-playing").forEach((other) => {
        if (other !== card && typeof other._azurClose === "function") other._azurClose(false);
      });

      saved = Array.from(card.childNodes);

      const frame = azurSpotifyView(src, height);
      frame.setAttribute("title", "Spotify player");
      frame.setAttribute("title", "Spotify player");

      const closeBtn = el("button", "azur-song-close", "Close");
      closeBtn.type = "button";
      closeBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closePlayer(true);
      });

      card.classList.add("is-playing");
      card.replaceChildren(closeBtn, frame);
    });

    fetchMeta(pub).then((meta) => {
      if (!meta) {
        title.textContent = "Open in Spotify";
        return;
      }
      title.textContent = meta.title;
      if (meta.thumb) {
        const img = el("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.onerror = () => {
          img.remove();
          cover.classList.remove("has-img");
          cover.textContent = "Spotify";
        };
        cover.textContent = "";
        cover.append(img);
        cover.classList.add("has-img");
        // Obsidian blocks remote images, so the picture is fetched by the app and
        // shown as a data URL.
        thumbData(meta.thumb).then((data) => {
          if (data) img.src = data; else img.onerror();
        });
      }
    });

    return card;
  }

  function convert(iframe) {
    const src = iframe.getAttribute("src") || "";
    const m = SRC_RE.exec(src);
    if (!m) return;
    iframe.replaceWith(buildCard(m[1], m[2], src));
  }

  function sweep() {
    if (unloaded) return;
    const frames = document.querySelectorAll(SELECTOR);
    for (const f of frames) {
      if (f.closest(".azur-song")) continue; // our own player
      try { convert(f); } catch (e) { /* leave this one alone */ }
    }
  }

  // Cheap callback: only schedules one sweep per frame.
  function onMutations(records) {
    if (sweepFrame) return;
    let hit = false;
    for (const rec of records) {
      const nodes = rec.addedNodes;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        if (n.nodeType !== 1) continue;
        if (n.tagName === "IFRAME" || (n.querySelector && n.querySelector(SELECTOR))) {
          hit = true;
          break;
        }
      }
      if (hit) break;
    }
    if (!hit) return;
    sweepFrame = requestAnimationFrame(() => {
      sweepFrame = 0;
      sweep();
    });
  }

  observer = new MutationObserver(onMutations);
  observer.observe(document.body, { childList: true, subtree: true });

  plugin.app.workspace.onLayoutReady(() => sweep());

  plugin.register(() => {
    unloaded = true;
    observer.disconnect();
    if (sweepFrame) {
      cancelAnimationFrame(sweepFrame);
      sweepFrame = 0;
    }
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    flushSave();
  });
}

module.exports = {
  azurSpotify,
};

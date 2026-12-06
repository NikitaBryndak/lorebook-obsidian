"use strict";

const { CFG } = require("./config");
const { coverName } = require("./cover");
const { azurHideSecretsFor, azurPathVisible } = require("./privacy-model");
const { RADIO_APP_REDIRECT, RADIO_APP_SCOPES, RADIO_APP_WINDOW, RADIO_SECTION_NAMES, RADIO_UPNEXT_COUNT, azurSetSpotifyViewHeight, azurSpotifyView, radioBuildPlayBody, radioBuildQueue, radioCategory, radioEmbedUrl, radioExcluded, radioFormatTime, radioHeight, radioInjectCode, radioNoteName, radioParseApiReason, radioParseSongs, radioPkceChallenge, radioPkceVerifier, radioPublicUrl, radioSameSong, radioSpotifyUri, radioTruncate } = require("./radio-audio");

function azurRadio(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;

  const state = {
    disposed: false,
    open: false,
    mini: plugin.settings.radioMini === true,
    station: typeof plugin.settings.radioStation === "string" ? plugin.settings.radioStation : "",
    shuffle: plugin.settings.radioShuffle !== false,
    index: new Map(), // path -> { file, songs }
    indexed: false,
    indexing: false,
    indexPromise: null,
    queue: [],
    pos: -1,
    current: null, // { kind, id, source, sourcePath }
    playing: false,
    position: 0,
    duration: 0,
    showPlayer: false,
    login: false,
    ready: false, // webview dom-ready seen at least once
    autoplay: false, // autoplay flag for the next injection
    lastEnded: 0,
    upOpen: typeof document !== "undefined" && document.documentElement.classList.contains("lorebook-v2"),
    noteHasSongs: false,
    qseq: 0,
    bseq: 0,
    dock: null,
    view: null,
    webview: false,
    els: {},
    statusEl: null,
    timers: { save: null, render: null, note: null, index: null, poll: null, tick: null },
    appSeq: 0, // newest play request of the Spotify app engine
    appStart: 0, // queue index where the window sent to Spotify starts
    appLoaded: false, // the Spotify app holds our queue
    pkce: "",
    pending: new Set(),
    thumbs: new Map(), // public url -> data url
    metaSeen: new Set(),
    oembedTried: new Set(),
    metaQueue: [],
    metaActive: 0,
  };

  function fail(where, err) {
    console.error("Lorebook Radio: " + where, err);
  }

  // Wraps a handler so an error or a rejected promise is logged, never thrown.
  function safe(fn, where) {
    return function () {
      try {
        const r = fn.apply(null, arguments);
        if (r && typeof r.catch === "function") r.catch((e) => fail(where || "handler failed", e));
      } catch (e) {
        fail(where || "handler failed", e);
      }
    };
  }

  function activeFile() {
    const file = app.workspace.getActiveFile();
    return file && file.extension === "md" ? file : null;
  }

  function excludedFolders() {
    return CFG.excludedFolders;
  }

  // ---------- settings ----------

  function flushSave() {
    Promise.resolve()
      .then(() => plugin.saveSettings())
      .catch((e) => fail("could not save settings", e));
  }

  function saveSoon() {
    if (state.disposed) return;
    if (state.timers.save) clearTimeout(state.timers.save);
    state.timers.save = setTimeout(() => {
      state.timers.save = null;
      flushSave();
    }, 2000);
  }

  function persistOpen(open) {
    if (plugin.settings.radio !== true) return;
    plugin.settings.radioOpen = open;
    saveSoon();
  }

  function songCache() {
    if (!plugin.settings.songCache || typeof plugin.settings.songCache !== "object") plugin.settings.songCache = {};
    return plugin.settings.songCache;
  }

  // ---------- song data: titles and covers ----------

  function cachedMeta(song) {
    const c = plugin.settings.songCache;
    return (c && song && c[radioPublicUrl(song)]) || null;
  }

  function titleOf(song) {
    const m = cachedMeta(song);
    return m && m.title ? String(m.title) : "Song";
  }

  function thumbOf(song) {
    return song ? state.thumbs.get(radioPublicUrl(song)) || "" : "";
  }

  function categoryOfPath(path) {
    try {
      const rec = state.index.get(path);
      const file = rec ? rec.file : app.vault.getAbstractFileByPath(path);
      if (!file) return "";
      const cache = app.metadataCache.getFileCache(file);
      return radioCategory(cache && cache.frontmatter && cache.frontmatter.category);
    } catch (e) {
      return "";
    }
  }

  function sourcePortrait(path) {
    if (!path || !azurPathVisible(path)) return "";
    const file = app.vault.getAbstractFileByPath(path);
    const name = file && coverName(app.metadataCache.getFileCache(file)?.frontmatter?.cover_image);
    const image = name && app.metadataCache.getFirstLinkpathDest(name, path);
    return image && /^(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(image.extension) ? app.vault.getResourcePath(image) : "";
  }

  function pumpMeta() {
    while (!state.disposed && state.metaActive < 2 && state.metaQueue.length) {
      const job = state.metaQueue.shift();
      state.metaActive++;
      job()
        .catch((e) => fail("song info failed", e))
        .finally(() => {
          state.metaActive--;
          pumpMeta();
        });
    }
  }

  function arrayBufferToBase64(buf) {
    if (typeof obsidian.arrayBufferToBase64 === "function") return obsidian.arrayBufferToBase64(buf);
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function loadMeta(song, wantThumb) {
    const url = radioPublicUrl(song);
    const store = songCache();
    let entry = store[url];
    if ((!entry || !entry.title || (wantThumb && !entry.thumb)) && !state.oembedTried.has(url)) {
      state.oembedTried.add(url);
      const res = await obsidian.requestUrl({
        url: "https://open.spotify.com/oembed?url=" + encodeURIComponent(url),
        throw: false,
      });
      if (res && res.status === 200) {
        let data = null;
        try {
          data = res.json;
        } catch (e) {
          data = null;
        }
        if (data && typeof data.title === "string" && data.title) {
          entry = Object.assign({}, entry, {
            title: data.title,
            thumb: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
          });
          store[url] = entry;
          saveSoon();
        }
      }
    }
    if (wantThumb && entry && entry.thumb && !state.thumbs.has(url) && !state.disposed) {
      // Obsidian's CSP blocks remote images, so the cover becomes a data url.
      const res = await obsidian.requestUrl({ url: entry.thumb, throw: false });
      if (res && res.status === 200 && res.arrayBuffer) {
        let mime = "image/jpeg";
        const headers = res.headers || {};
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === "content-type" && /^image\//i.test(headers[k])) mime = String(headers[k]).split(";")[0];
        }
        if (state.thumbs.size >= 40) state.thumbs.delete(state.thumbs.keys().next().value);
        state.thumbs.set(url, "data:" + mime + ";base64," + arrayBufferToBase64(res.arrayBuffer));
      }
    }
    scheduleRender();
  }

  // Asks for a song's title (and optionally cover). Never blocks; failures only
  // leave the "Song" fallback in place.
  function wantMeta(song, wantThumb) {
    if (state.disposed || !song) return;
    const url = radioPublicUrl(song);
    const key = url + (wantThumb ? "#t" : "");
    if (state.metaSeen.has(key)) return;
    const cached = cachedMeta(song);
    const needText = !cached || !cached.title;
    const needThumb = wantThumb && (!cached || !cached.thumb || !state.thumbs.has(url));
    if (!needText && !needThumb) return;
    state.metaSeen.add(key);
    state.metaQueue.push(() => loadMeta(song, wantThumb));
    pumpMeta();
  }

  // ---------- index ----------

  function mayHaveSongs(file) {
    const cache = app.metadataCache.getFileCache(file);
    if (!cache) return true; // not cached yet: read it to be sure
    const heads = cache.headings;
    if (!heads) return false;
    return heads.some((h) => RADIO_SECTION_NAMES.includes(String(h.heading || "").trim().toLowerCase()));
  }

  async function indexFile(file, fresh) {
    if (!file || file.extension !== "md" || radioExcluded(file.path, excludedFolders())) {
      if (file) state.index.delete(file.path);
      return;
    }
    let text;
    try {
      text = fresh ? await app.vault.read(file) : await app.vault.cachedRead(file);
    } catch (e) {
      fail("could not read " + file.path, e);
      return;
    }
    const songs = radioParseSongs(azurHideSecretsFor(text, app.metadataCache.getFileCache(file)?.frontmatter));
    if (songs.length) state.index.set(file.path, { file: file, songs: songs });
    else state.index.delete(file.path);
  }

  // a new name on this device or new groups: what was indexed may now be seen differently
  if (plugin.privacyListeners) plugin.privacyListeners.push(() => {
    state.index.clear();
    scheduleRender();
    if (state.indexPromise) { state.indexPromise = null; state.indexed = false; ensureIndexed(); }
  });

  function ensureIndexed() {
    if (state.indexPromise) return state.indexPromise;
    state.indexing = true;
    state.indexPromise = (async () => {
      const files = app.vault.getMarkdownFiles();
      let n = 0;
      for (const file of files) {
        if (state.disposed) return;
        if (radioExcluded(file.path, excludedFolders())) continue;
        if (!mayHaveSongs(file)) continue;
        await indexFile(file, false);
        // Yield now and then so a large vault never freezes the window.
        if (++n % 40 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      state.indexed = true;
    })()
      .catch((e) => fail("indexing failed", e))
      .finally(() => {
        state.indexing = false;
        onIndexChanged();
      });
    return state.indexPromise;
  }

  function onIndexChanged() {
    scheduleRender();
  }

  function indexEntries() {
    const out = [];
    for (const [path, rec] of state.index) {
      if (!azurPathVisible(path)) continue;
      const category = categoryOfPath(path);
      for (const s of rec.songs) out.push({ kind: s.kind, id: s.id, path: path, category: category });
    }
    return out;
  }

  // Incremental refresh: one timer, only the files that changed.
  function queueIndexPath(path) {
    if (state.disposed || !state.indexPromise) return;
    state.pending.add(path);
    if (state.timers.index) clearTimeout(state.timers.index);
    state.timers.index = setTimeout(() => {
      state.timers.index = null;
      const paths = Array.from(state.pending);
      state.pending.clear();
      (async () => {
        for (const p of paths) {
          if (state.disposed) return;
          const f = app.vault.getAbstractFileByPath(p);
          if (f && f.extension === "md") await indexFile(f, true);
          else state.index.delete(p);
        }
        onIndexChanged();
        refreshNoteDot();
      })().catch((e) => fail("index update failed", e));
    }, 800);
  }

  function onVaultChange(file, oldPath) {
    if (!file) return;
    if (typeof oldPath === "string") queueIndexPath(oldPath);
    if (file.extension === "md") {
      queueIndexPath(file.path);
    } else if (file.extension === undefined) {
      // A folder was removed or renamed: refresh every indexed note under it.
      const prefix = (typeof oldPath === "string" ? oldPath : file.path) + "/";
      for (const p of Array.from(state.index.keys())) {
        if (p.startsWith(prefix)) queueIndexPath(p);
      }
    }
  }

  // ---------- stations and queue ----------

  async function songsOf(file) {
    if (!file) return [];
    try {
      if (!azurPathVisible(file.path)) return [];
      return radioParseSongs(azurHideSecretsFor(await app.vault.cachedRead(file), app.metadataCache.getFileCache(file)?.frontmatter));
    } catch (e) {
      fail("could not read note songs", e);
      return [];
    }
  }

  function stationList() {
    const cats = new Set();
    if (state.indexed) {
      for (const e of indexEntries()) if (e.category) cats.add(e.category);
    }
    const list = [
      { value: "note", label: "This note" },
      { value: "all", label: "All songs" },
    ];
    Array.from(cats).sort((a, b) => a.localeCompare(b)).forEach((c) => list.push({ value: "cat:" + c, label: "Category: " + c }));
    return list;
  }

  function resolveStation() {
    const saved = plugin.settings.radioStation;
    const entries = indexEntries();
    if (typeof saved === "string") {
      if (saved === "note") return "note";
      if (saved === "all" && entries.length) return "all";
      if (saved.startsWith("cat:") && entries.some((e) => e.category === saved.slice(4))) return saved;
    }
    return entries.length ? "all" : "note";
  }

  async function buildQueueNow(avoidFirst) {
    let entries = [];
    let notePath;
    if (state.station === "note") {
      const file = activeFile();
      notePath = file ? file.path : undefined;
      const cat = file ? categoryOfPath(file.path) : "";
      entries = (await songsOf(file)).map((s) => ({ kind: s.kind, id: s.id, path: file.path, category: cat }));
    } else {
      await ensureIndexed();
      entries = indexEntries();
    }
    return radioBuildQueue(entries, {
      station: state.station,
      shuffle: state.shuffle,
      rng: Math.random,
      avoidFirst: avoidFirst,
      notePath: notePath,
    });
  }

  // Builds the queue for the current station and plays its first song.
  async function startStation(autoplay) {
    const token = ++state.qseq;
    const q = await buildQueueNow(null);
    if (token !== state.qseq || state.disposed) return false;
    if (!q.length) {
      renderAll();
      return false;
    }
    state.queue = q;
    state.pos = 0;
    state.current = q[0];
    loadCurrent(autoplay);
    return true;
  }

  async function setStation(value, persist) {
    const prev = state.station;
    state.station = value;
    const ok = await startStation(true);
    if (!ok) {
      state.station = prev;
      new obsidian.Notice("Radio: no songs found for that station.");
      renderStations();
      return;
    }
    if (persist) {
      plugin.settings.radioStation = value;
      saveSoon();
    }
    renderAll();
  }

  async function setShuffle(on) {
    state.shuffle = !!on;
    plugin.settings.radioShuffle = state.shuffle;
    saveSoon();
    const cur = state.current;
    if (cur) {
      const q = await buildQueueNow(null);
      const i = q.findIndex((s) => radioSameSong(s, cur));
      if (state.shuffle) {
        // Keep the playing song first and reorder the rest.
        if (i >= 0) q.splice(i, 1);
        q.unshift(cur);
        state.queue = q;
        state.pos = 0;
      } else if (i >= 0) {
        state.queue = q;
        state.pos = i;
      } else {
        q.unshift(cur);
        state.queue = q;
        state.pos = 0;
      }
    }
    renderAll();
  }

  async function goNext(autoplay) {
    if (!state.queue.length || state.pos < 0) {
      await startStation(true);
      return;
    }
    if (state.pos + 1 < state.queue.length) {
      state.pos++;
    } else {
      // Loop: rebuild (reshuffled) and avoid opening with the song that just played.
      const last = state.current;
      let q = await buildQueueNow(last);
      if (!q.length) {
        q = radioBuildQueue(
          state.queue.map((s) => ({ kind: s.kind, id: s.id, path: s.sourcePath })),
          { station: "all", shuffle: state.shuffle, rng: Math.random, avoidFirst: last }
        );
      }
      if (!q.length) return;
      state.queue = q;
      state.pos = 0;
    }
    state.current = state.queue[state.pos];
    loadCurrent(autoplay !== false);
  }

  function goPrevious() {
    if (!state.queue.length || state.pos < 0) {
      startStation(true).catch((e) => fail("start failed", e));
      return;
    }
    // Like a CD player: late in a song, Previous restarts it first.
    if (state.pos > 0 && !(state.position > 3)) state.pos--;
    state.current = state.queue[state.pos];
    loadCurrent(true);
  }

  function jumpTo(index) {
    if (index < 0 || index >= state.queue.length) return;
    state.pos = index;
    state.current = state.queue[index];
    loadCurrent(true);
  }

  // ---------- engine ----------

  function execView(code) {
    if (!state.webview || !state.view || !state.ready) return Promise.resolve(undefined);
    try {
      return Promise.resolve(state.view.executeJavaScript(code)).catch(() => undefined);
    } catch (e) {
      return Promise.resolve(undefined);
    }
  }

  function navigate(url) {
    const v = state.view;
    if (!v) return;
    if (state.webview && state.ready) {
      try {
        const p = v.loadURL(url);
        if (p && typeof p.catch === "function") p.catch(() => {});
        return;
      } catch (e) {
        // fall through to the src attribute
      }
    }
    v.setAttribute("src", url);
  }

  function loadCurrent(autoplay) {
    const song = state.current;
    if (!song) return;
    if (appMode()) {
      // The Spotify app plays it; this panel is the remote control.
      state.position = 0;
      state.duration = 0;
      if (autoplay) state.playing = true;
      wantMeta(song, true);
      renderAll();
      appPlayCurrent(!!autoplay).catch((e) => fail("play failed", e));
      if (!autoplay) appPollSoon(600);
      return;
    }
    if (!state.view) return;
    state.autoplay = !!autoplay;
    state.playing = false;
    state.position = 0;
    state.duration = 0;
    wantMeta(song, true);
    if (!state.login) navigate(radioEmbedUrl(song));
    renderAll();
  }

  function setPlaying(p) {
    if (state.playing === p) return;
    state.playing = p;
    renderPlayState();
    renderStatus();
  }

  function onEnded() {
    const now = Date.now();
    if (now - state.lastEnded < 3000) return; // ignore a second ended right after
    state.lastEnded = now;
    const cur = state.current;
    if (!cur || (cur.kind !== "track" && cur.kind !== "episode")) return;
    goNext(true).catch((e) => fail("advance failed", e));
  }

  function onConsole(ev) {
    const msg = ev && typeof ev.message === "string" ? ev.message : "";
    if (msg.lastIndexOf("azur-radio:", 0) !== 0) return;
    if (state.login) return;
    let data;
    try {
      data = JSON.parse(msg.slice("azur-radio:".length));
    } catch (e) {
      return;
    }
    if (!data) return;
    const t = Number(data.t);
    const d = Number(data.d);
    if (isFinite(t)) state.position = t;
    if (isFinite(d) && d > 0) state.duration = d;
    if (data.e === "play") setPlaying(true);
    else if (data.e === "pause") setPlaying(false);
    else if (data.e === "ended") {
      setPlaying(false);
      onEnded();
    }
    renderProgress();
  }

  function finishLogin() {
    state.login = false;
    applyViewMode();
    renderButtons();
  }

  function onDomReady() {
    state.ready = true;
    const view = state.view;
    if (!view) return;
    let url = "";
    try {
      url = String(view.getURL());
    } catch (e) {
      url = "";
    }
    const isEmbed = url.indexOf("https://open.spotify.com/embed/") === 0;
    if (state.login) {
      // While the login page is shown: no injection, no auto advance.
      if (isEmbed) {
        finishLogin();
        state.autoplay = true;
      } else if (url.indexOf("https://open.spotify.com/") === 0) {
        finishLogin();
        if (state.current) {
          state.autoplay = true;
          navigate(radioEmbedUrl(state.current));
        }
        return;
      } else {
        return;
      }
    } else if (!isEmbed) {
      return;
    }
    const code = radioInjectCode(state.autoplay);
    try {
      Promise.resolve(view.executeJavaScript(code)).catch(() => {});
    } catch (e) {
      fail("inject failed", e);
    }
  }

  async function togglePlay() {
    if (!state.open) {
      await setOpen(true, false, true);
      return;
    }
    if (!state.current) {
      await startStation(true);
      return;
    }
    if (appMode()) {
      await appToggle();
      return;
    }
    if (!state.webview || state.login) return;
    const ok = await execView("!!(window.__azurRadioToggle && window.__azurRadioToggle())");
    if (ok !== true) {
      new obsidian.Notice("Radio: could not find the play button yet. Try Show player and press play there.");
    }
  }

  // Spotify login: the same view goes to Spotify's own login page and, once the
  // user is signed in, on to the player. The login lives in the view's own cookie
  // jar. Full tracks also need Widevine support in the Obsidian build.
  async function radioLogin() {
    if (appMode()) {
      new obsidian.Notice("Radio: the Spotify app is already connected, so no login is needed here.");
      return;
    }
    if (!state.open) await setOpen(true, false, false);
    if (!state.view) return;
    if (!state.webview) {
      new obsidian.Notice("Spotify login needs the desktop app.");
      return;
    }
    if (state.login) {
      // Second press cancels the login and returns to the player.
      finishLogin();
      if (state.current) loadCurrent(false);
      return;
    }
    state.login = true;
    state.playing = false;
    if (state.mini) setMini(false);
    const target = state.current ? radioEmbedUrl(state.current) : "https://open.spotify.com/";
    applyViewMode();
    renderAll();
    navigate("https://accounts.spotify.com/en/login?continue=" + encodeURIComponent(target));
    new obsidian.Notice("Sign in to Spotify in the radio panel. It hides again once the player loads.");
  }
  plugin.radioLogin = radioLogin;

  // Plays one song now, from a song card in a note. The radio opens if it is
  // closed. If the song is in the current queue the radio jumps to it, otherwise
  // the song goes to the front of the queue and the rest follows.
  async function playSong(song, sourcePath) {
    if (!song || !song.id) return;
    if (!state.open) await setOpen(true, false, false);
    if (!state.queue.length) {
      try {
        state.queue = await buildQueueNow(null);
      } catch (e) {
        state.queue = [];
      }
    }
    const q = state.queue.slice();
    const i = q.findIndex((s) => radioSameSong(s, song));
    if (i >= 0) {
      state.queue = q;
      state.pos = i;
      state.current = q[i];
    } else {
      const item = { kind: song.kind, id: song.id, source: sourcePath || "", sourcePath: sourcePath || "" };
      state.queue = [item].concat(q);
      state.pos = 0;
      state.current = item;
    }
    loadCurrent(true);
  }
  plugin.radioPlaySong = playSong;

  // ---------- Spotify app engine ----------
  // Controls the user's own Spotify app through the Spotify Web API. Obsidian has
  // no Widevine, so full tracks cannot play in the Preview engine; here the sound
  // comes from the Spotify app, and this panel is only the remote control.
  // Needs Spotify Premium (the API refuses playback control otherwise).

  function appSettings() {
    return plugin.settings;
  }

  function spotifyConnected() {
    const a = appSettings().spotifyAuth;
    return !!(a && a.refresh);
  }

  function appMode() {
    return appSettings().radioEngine !== "preview" && spotifyConnected();
  }

  function openExternal(url) {
    try {
      const electron = window.require && window.require("electron");
      if (electron && electron.shell) {
        electron.shell.openExternal(url);
        return;
      }
    } catch (e) {
      // fall through
    }
    window.open(url);
  }

  async function tokenRequest(params) {
    const res = await obsidian.requestUrl({
      url: "https://accounts.spotify.com/api/token",
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams(params).toString(),
      throw: false,
    });
    return { status: res.status, json: res.json };
  }

  function storeTokens(json, keepRefresh) {
    const prev = appSettings().spotifyAuth || {};
    appSettings().spotifyAuth = {
      access: json.access_token,
      refresh: json.refresh_token || keepRefresh || prev.refresh || "",
      expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    };
    saveSoon();
  }

  async function ensureToken() {
    const a = appSettings().spotifyAuth;
    if (!a || !a.refresh) return "";
    if (a.access && a.expires - Date.now() > 60000) return a.access;
    const r = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: a.refresh,
      client_id: appSettings().spotifyClientId || "",
    });
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      if (r.status === 400 || r.status === 401) {
        appSettings().spotifyAuth = null;
        saveSoon();
        new obsidian.Notice("Radio: the Spotify connection ended. Connect again in the plugin settings.");
        rebuildForEngine();
      }
      return "";
    }
    storeTokens(r.json, a.refresh);
    return appSettings().spotifyAuth.access;
  }

  // One API call with the bearer token. Refreshes once on 401 and waits once on 429.
  async function spotifyApi(method, path, opts) {
    const o = opts || {};
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await ensureToken();
      if (!token) return { status: 0, json: null };
      let url = "https://api.spotify.com/v1" + path;
      if (o.query) url += "?" + new URLSearchParams(o.query).toString();
      const req = { url, method, headers: { Authorization: "Bearer " + token }, throw: false };
      if (o.body !== undefined) {
        req.contentType = "application/json";
        req.body = JSON.stringify(o.body);
      }
      const res = await obsidian.requestUrl(req);
      if (res.status === 401 && attempt === 0) {
        const a = appSettings().spotifyAuth;
        if (a) a.expires = 0;
        continue;
      }
      if (res.status === 429 && attempt === 0) {
        const wait = Math.min(5, Number(res.headers && res.headers["retry-after"]) || 1);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      let json = null;
      try {
        json = res.text ? res.json : null;
      } catch (e) {
        json = null;
      }
      return { status: res.status, json };
    }
    return { status: 0, json: null };
  }

  async function connectSpotify() {
    const clientId = (appSettings().spotifyClientId || "").trim();
    if (!clientId) {
      new obsidian.Notice("Radio: paste your Spotify Client ID in the plugin settings first.");
      return;
    }
    const verifier = radioPkceVerifier();
    try {
      window.localStorage.setItem("azur-spotify-verifier", verifier);
    } catch (e) {
      // memory only
    }
    state.pkce = verifier;
    const challenge = await radioPkceChallenge(verifier);
    const url = "https://accounts.spotify.com/authorize?" + new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: RADIO_APP_REDIRECT,
      code_challenge_method: "S256",
      code_challenge: challenge,
      scope: RADIO_APP_SCOPES,
    }).toString();
    openExternal(url);
    new obsidian.Notice("Radio: approve access in your browser. Obsidian will take you back.");
  }

  async function onSpotifyRedirect(params) {
    let verifier = state.pkce;
    if (!verifier) {
      try {
        verifier = window.localStorage.getItem("azur-spotify-verifier") || "";
      } catch (e) {
        verifier = "";
      }
    }
    if (!params || !params.code || !verifier) {
      new obsidian.Notice("Radio: Spotify did not return a code. Try Connect again.");
      return;
    }
    const r = await tokenRequest({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: RADIO_APP_REDIRECT,
      client_id: (appSettings().spotifyClientId || "").trim(),
      code_verifier: verifier,
    });
    if (r.status !== 200 || !r.json || !r.json.access_token) {
      new obsidian.Notice("Radio: Spotify refused the connection. Check the Client ID and the redirect address.");
      return;
    }
    storeTokens(r.json, "");
    state.pkce = "";
    try {
      window.localStorage.removeItem("azur-spotify-verifier");
    } catch (e) {
      // ignore
    }
    appSettings().radioEngine = "app";
    saveSoon();
    new obsidian.Notice("Radio: Spotify connected.");
    rebuildForEngine();
  }

  function disconnectSpotify() {
    appSettings().spotifyAuth = null;
    appSettings().radioEngine = "preview";
    saveSoon();
    appPollStop();
    new obsidian.Notice("Radio: Spotify disconnected.");
    rebuildForEngine();
  }

  plugin.connectSpotify = connectSpotify;
  plugin.disconnectSpotify = disconnectSpotify;
  plugin.spotifyConnected = spotifyConnected;
  try {
    plugin.registerObsidianProtocolHandler("lorebook-spotify", safe(onSpotifyRedirect, "spotify redirect failed"));
  } catch (e) {
    fail("could not register the Spotify redirect handler", e);
  }

  // Switch engines: rebuild the dock so the webview exists only in Preview.
  function rebuildForEngine() {
    if (state.disposed) return;
    appPollStop();
    const wasOpen = state.open;
    if (state.dock) destroyDock();
    if (wasOpen) {
      buildDock();
      renderAll();
      if (appMode()) appPollStart();
      else if (state.current) loadCurrent(false);
    }
  }

  async function setEngine(engine) {
    if (engine === "app" && !spotifyConnected()) {
      new obsidian.Notice("Radio: connect Spotify in the plugin settings to use the Spotify app.");
      return;
    }
    appSettings().radioEngine = engine;
    saveSoon();
    rebuildForEngine();
  }

  // ----- device handling and playback -----

  async function findDevice() {
    const r = await spotifyApi("GET", "/me/player/devices");
    const list = r.json && Array.isArray(r.json.devices) ? r.json.devices : [];
    const usable = list.filter((d) => !d.is_restricted);
    return usable.find((d) => d.is_active) || usable.find((d) => d.type === "Computer") || usable[0] || null;
  }

  function handlePlayError(res) {
    const reason = radioParseApiReason(res.json);
    if (res.status === 403 && reason === "PREMIUM_REQUIRED") {
      new obsidian.Notice("Radio: Spotify Premium is needed to control playback. Using Preview instead.");
      appSettings().radioEngine = "preview";
      saveSoon();
      rebuildForEngine();
      return true;
    }
    return false;
  }

  // Sends the queue (from the current song) to the Spotify app.
  async function appPlayCurrent(autoplay) {
    const seq = ++state.appSeq;
    const body = radioBuildPlayBody(state.queue, state.pos, RADIO_APP_WINDOW);
    if (!body) return;
    state.appStart = state.pos;
    if (autoplay === false) {
      // Not asked to start sound: only make sure the queue is ready on the next play.
      state.appLoaded = false;
      return;
    }
    let res = await spotifyApi("PUT", "/me/player/play", { body });
    if (seq !== state.appSeq) return;
    if (res.status === 404 && radioParseApiReason(res.json) === "NO_ACTIVE_DEVICE") {
      const dev = await findDevice();
      if (!dev) {
        new obsidian.Notice("Radio: open the Spotify app on this computer once, then press play again.");
        return;
      }
      await spotifyApi("PUT", "/me/player", { body: { device_ids: [dev.id], play: false } });
      res = await spotifyApi("PUT", "/me/player/play", { query: { device_id: dev.id }, body });
      if (seq !== state.appSeq) return;
    }
    if (res.status >= 400) {
      if (!handlePlayError(res)) new obsidian.Notice("Radio: Spotify could not start playback (" + res.status + ").");
      return;
    }
    state.appLoaded = true;
    state.playing = true;
    renderPlayState();
    renderStatus();
    // The queue is already shuffled here, so Spotify must not shuffle again, and
    // repeat keeps the window looping.
    await spotifyApi("PUT", "/me/player/shuffle", { query: { state: "false" } });
    await spotifyApi("PUT", "/me/player/repeat", { query: { state: "context" } });
    appPollSoon(900);
  }

  async function appToggle() {
    if (!state.current) {
      await startStation(true);
      return;
    }
    if (!state.appLoaded) {
      await appPlayCurrent(true);
      return;
    }
    const wasPlaying = state.playing;
    state.playing = !wasPlaying;
    renderPlayState();
    renderStatus();
    const res = await spotifyApi("PUT", wasPlaying ? "/me/player/pause" : "/me/player/play");
    if (res.status >= 400 && !handlePlayError(res)) {
      state.playing = wasPlaying;
      renderPlayState();
      renderStatus();
    }
    appPollSoon(700);
  }

  // ----- state polling: chained timeouts, only while the dock is open -----

  function appPollStop() {
    if (state.timers.poll) clearTimeout(state.timers.poll);
    state.timers.poll = null;
    if (state.timers.tick) clearTimeout(state.timers.tick);
    state.timers.tick = null;
  }

  function appPollStart() {
    appPollSoon(800);
  }

  function appPollSoon(ms) {
    if (state.disposed || !state.open || !appMode()) return;
    if (state.timers.poll) clearTimeout(state.timers.poll);
    state.timers.poll = setTimeout(safe(appPoll, "poll failed"), ms);
  }

  function appTick() {
    state.timers.tick = null;
    if (state.disposed || !state.open || !state.playing || !appMode()) return;
    if (state.dock) {
      state.position += 1;
      renderProgress();
    }
    state.timers.tick = setTimeout(appTick, 1000);
  }

  async function appPoll() {
    state.timers.poll = null;
    if (state.disposed || !state.open || !appMode()) return;
    const res = await spotifyApi("GET", "/me/player");
    if (state.disposed || !state.open || !appMode()) return;
    const data = res.status === 200 ? res.json : null;
    if (data && data.item) {
      const id = data.item.id;
      let j = state.queue.findIndex((s, i) => s.id === id && i >= Math.max(0, state.pos - 1));
      if (j < 0) j = state.queue.findIndex((s) => s.id === id);
      if (j >= 0 && j !== state.pos) {
        state.pos = j;
        state.current = state.queue[j];
        wantMeta(state.current, true);
        renderAll();
        // a long queue is sent in windows: send the next one before this one runs out
        if (state.pos - state.appStart >= RADIO_APP_WINDOW - 10) appPlayCurrent(true).catch((e) => fail("window failed", e));
      }
      state.duration = (Number(data.item.duration_ms) || 0) / 1000;
      state.position = (Number(data.progress_ms) || 0) / 1000;
      state.playing = !!data.is_playing;
      state.appLoaded = true;
      renderPlayState();
      renderProgress();
      renderStatus();
      if (state.playing && !state.timers.tick) state.timers.tick = setTimeout(appTick, 1000);
    } else if (data === null && res.status === 204) {
      state.playing = false;
      renderPlayState();
      renderStatus();
    }
    appPollSoon(state.playing ? 4000 : 12000);
  }

  function openInSpotify() {
    const song = state.current;
    if (!song) return;
    openExternal(radioSpotifyUri(song));
  }

  // ---------- DOM helpers ----------

  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function setIconOnce(el, name) {
    if (!el || el.dataset.icon === name) return;
    el.dataset.icon = name;
    obsidian.setIcon(el, name);
  }

  function makeBtn(icon, label, onClick, cls) {
    const b = h("button", "azur-radio-btn" + (cls ? " " + cls : ""));
    b.type = "button";
    b.setAttribute("aria-label", label);
    setIconOnce(b, icon);
    b.addEventListener("click", safe(onClick, label + " failed"));
    return b;
  }

  function setLabel(btn, label) {
    if (btn && btn.getAttribute("aria-label") !== label) btn.setAttribute("aria-label", label);
  }

  function setCover(box, url) {
    if (!box) return;
    const img = box.querySelector("img");
    if (box.dataset.url === url) return;
    box.dataset.url = url;
    box.classList.toggle("has-img", !!url);
    if (img) {
      if (url) img.setAttribute("src", url);
      else img.removeAttribute("src");
    }
  }

  function makeCover(cls) {
    const box = h("div", "azur-radio-cover " + cls);
    const ph = h("span", "azur-radio-cover-ph");
    setIconOnce(ph, "music");
    const img = h("img", "azur-radio-img");
    img.alt = "";
    box.append(ph, img);
    return box;
  }

  // ---------- dock ----------

  // The dock can be dragged by its header or mini strip, and the drop point
  // is kept in plugin.settings.radioPos. Controls inside them never start a drag.
  const DOCK_NO_DRAG = "button, select, a, input, [role='progressbar']";

  function dockGripHit(target) {
    if (!target || typeof target.closest !== "function") return false;
    if (target.closest(DOCK_NO_DRAG)) return false;
    return !!target.closest(".azur-radio-head, .azur-radio-mini");
  }

  function setDockXY(dock, x, y) {
    dock.style.left = x + "px";
    dock.style.top = y + "px";
    dock.style.right = "auto";
    dock.style.bottom = "auto";
  }

  // Keeps a left/top pair inside the window. A panel bigger than the window pins to 0.
  function clampDockXY(dock, x, y) {
    const maxX = Math.max(0, window.innerWidth - (dock.offsetWidth || 0));
    const maxY = Math.max(0, window.innerHeight - (dock.offsetHeight || 0));
    return {
      x: Math.round(Math.min(Math.max(0, x), maxX)),
      y: Math.round(Math.min(Math.max(0, y), maxY)),
    };
  }

  function applyDockPos() {
    const dock = state.dock;
    const pos = plugin.settings.radioPos;
    if (!dock || !pos || document.body.classList.contains("is-phone")) return;
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
    const p = clampDockXY(dock, pos.x, pos.y);
    setDockXY(dock, p.x, p.y);
  }

  function resetDockPos() {
    const dock = state.dock;
    if (dock) {
      dock.style.left = "";
      dock.style.top = "";
      dock.style.right = "";
      dock.style.bottom = "";
    }
    plugin.settings.radioPos = null;
    saveSoon();
  }

  function makeDockDraggable(dock) {
    dock.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || document.body.classList.contains("is-phone")) return;
      if (!dockGripHit(ev.target)) return;
      const rect = dock.getBoundingClientRect();
      const offX = ev.clientX - rect.left;
      const offY = ev.clientY - rect.top;
      const startX = ev.clientX;
      const startY = ev.clientY;
      let dragging = false;
      let lastX = 0;
      let lastY = 0;

      const onMove = (e) => {
        if (!dragging) {
          if (Math.hypot(e.clientX - startX, e.clientY - startY) <= 4) return;
          dragging = true;
          dock.classList.add("is-dragging");
        }
        const p = clampDockXY(dock, e.clientX - offX, e.clientY - offY);
        lastX = p.x;
        lastY = p.y;
        setDockXY(dock, p.x, p.y);
      };
      const onEnd = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
        if (!dragging) return;
        dock.classList.remove("is-dragging");
        plugin.settings.radioPos = { x: lastX, y: lastY };
        saveSoon();
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });

    dock.addEventListener("dblclick", (ev) => {
      if (document.body.classList.contains("is-phone")) return;
      if (dockGripHit(ev.target)) resetDockPos();
    });
  }

  function buildDock() {
    if (state.dock) return;
    const els = {};
    state.els = els;

    const dock = h("div", "azur-radio");
    dock.setAttribute("role", "region");
    dock.setAttribute("aria-label", "Radio");
    dock.dataset.state = state.mini ? "mini" : "full";

    // The player view exists only in the Preview engine. In Spotify app mode
    // there is no web page at all, which saves a whole browser process.
    const appModeNow = appMode();
    dock.dataset.engine = appModeNow ? "app" : "preview";
    let view = null;
    if (appModeNow) {
      state.view = null;
      state.webview = false;
    } else {
      view = azurSpotifyView("about:blank", 1);
      view.classList.add("azur-radio-view");
      view.setAttribute("title", "Spotify player");
      state.view = view;
      state.webview = !!view.dataset.azurWebview;
      if (!state.webview) dock.classList.add("is-embed");
    }
    state.ready = false;

    // Mini strip.
    const mini = h("div", "azur-radio-mini");
    els.miniCover = makeCover("azur-radio-cover-mini");
    els.miniTitle = h("span", "azur-radio-mini-title", "Radio");
    els.miniSource = h("span", "azur-radio-mini-source");
    const miniTrack = h("span", "azur-radio-mini-track");
    miniTrack.setAttribute("aria-hidden", "true");
    els.miniFill = h("span", "azur-radio-mini-fill");
    miniTrack.append(els.miniFill);
    els.miniPlay = makeBtn("play", "Play", togglePlay, "azur-radio-engine");
    els.miniNext = makeBtn("skip-forward", "Next song", () => goNext(true), "azur-radio-engine");
    els.miniExpand = makeBtn("chevron-up", "Expand radio", () => setMini(false), "azur-radio-collapse");
    mini.append(els.miniCover, els.miniTitle, els.miniSource, miniTrack, els.miniPlay, els.miniNext, els.miniExpand);

    // Expanded layout.
    const full = h("div", "azur-radio-full");

    const head = h("div", "azur-radio-head");
    head.append(h("span", "azur-radio-label", "Radio"));
    const select = h("select", "azur-radio-select");
    select.setAttribute("aria-label", "Station");
    select.addEventListener("change", safe(() => setStation(select.value, true), "station change failed"));
    els.select = select;
    const stations = h("div", "azur-radio-station-chips");
    stations.setAttribute("role", "group");
    stations.setAttribute("aria-label", "Quick stations");
    els.stationChips = [
      { name: "All songs", match: (value) => value === "all" },
      { name: "Characters", match: (value) => value.toLowerCase() === "cat:character" },
      { name: "Factions", match: (value) => value.toLowerCase() === "cat:faction" },
    ].map(({ name, match }) => {
      const button = h("button", "azur-radio-btn azur-radio-station-chip", name);
      button.type = "button";
      button.addEventListener("click", safe(() => setStation(button.value, true), "station change failed"));
      stations.append(button);
      return { button, match };
    });
    els.collapse = makeBtn("chevron-down", "Minimise radio", () => setMini(true), "azur-radio-collapse");
    head.append(stations, select, els.collapse);

    const now = h("div", "azur-radio-now");
    els.cover = makeCover("azur-radio-cover-main");
    const info = h("div", "azur-radio-info");
    els.title = h("div", "azur-radio-title", "No song yet");
    els.from = h("div", "azur-radio-from");
    els.fromWord = h("span", "azur-radio-from-word", "from ");
    els.nowLabel = h("span", "azur-radio-now-label", "Now playing");
    els.fromLink = h("a", "azur-radio-link");
    els.fromLink.setAttribute("href", "#");
    els.fromLink.addEventListener("click", safe((ev) => {
      ev.preventDefault();
      if (state.current) return openNote(state.current);
    }, "open note failed"));
    els.from.append(els.fromWord, els.fromLink);
    els.cat = h("div", "azur-radio-cat");
    info.append(els.nowLabel, els.title, els.from, els.cat);
    now.append(els.cover, info);

    const progress = h("div", "azur-radio-progress azur-radio-engine");
    els.elapsed = h("span", "azur-radio-time", "0:00");
    els.bar = h("div", "azur-radio-bar");
    els.bar.setAttribute("role", "progressbar");
    els.bar.setAttribute("aria-label", "Playback position");
    els.bar.setAttribute("aria-valuemin", "0");
    els.bar.setAttribute("aria-valuemax", "100");
    els.bar.setAttribute("aria-valuenow", "0");
    els.fill = h("div", "azur-radio-fill");
    els.bar.appendChild(els.fill);
    els.total = h("span", "azur-radio-time azur-radio-time-total", "0:00");
    progress.append(els.elapsed, els.bar, els.total);

    const transport = h("div", "azur-radio-transport");
    const left = h("div", "azur-radio-tgroup azur-radio-engine");
    els.prev = makeBtn("skip-back", "Previous song", goPrevious);
    els.play = makeBtn("play", "Play", togglePlay, "azur-radio-btn-play");
    els.next = makeBtn("skip-forward", "Next song", () => goNext(true));
    left.append(els.prev, els.play, els.next);
    const right = h("div", "azur-radio-tgroup azur-radio-tright");
    els.shuffle = makeBtn("shuffle", "Shuffle", () => setShuffle(!state.shuffle));
    els.eye = makeBtn("eye", "Show player", () => {
      state.showPlayer = !state.showPlayer;
      applyViewMode();
      renderButtons();
    }, "azur-radio-engine azur-radio-preview-only");
    els.login = makeBtn("log-in", "Log in to Spotify", radioLogin, "azur-radio-engine azur-radio-preview-only");
    els.external = makeBtn("external-link", "Open this song in the Spotify app", safe(openInSpotify, "open in spotify failed"));
    els.engine = makeBtn("headphones", "Engine", safe(() => setEngine(appMode() ? "preview" : "app"), "engine switch failed"));
    els.close = makeBtn("x", "Close radio", () => setOpen(false, true, false));
    right.append(els.shuffle, els.external, els.engine, els.eye, els.login, els.close);
    transport.append(left, right);

    const up = h("div", "azur-radio-upnext");
    els.disclose = h("button", "azur-radio-disclose");
    els.disclose.type = "button";
    els.discloseIcon = h("span", "azur-radio-disclose-icon");
    setIconOnce(els.discloseIcon, "list-music");
    els.discloseText = h("span", "azur-radio-disclose-text", "Up next");
    els.discloseChevron = h("span", "azur-radio-disclose-chevron");
    setIconOnce(els.discloseChevron, "chevron-down");
    els.disclose.append(els.discloseIcon, els.discloseText, els.discloseChevron);
    els.disclose.addEventListener("click", safe(() => {
      state.upOpen = !state.upOpen;
      renderUpNext();
    }));
    els.list = h("ol", "azur-radio-list");
    els.list.hidden = true;
    up.append(els.disclose, els.list);

    full.append(head, now, progress, transport, up);
    dock.append(mini, full);
    if (view) dock.append(view);

    if (state.webview) {
      view.addEventListener("dom-ready", safe(onDomReady, "dom-ready failed"));
      view.addEventListener("console-message", safe(onConsole, "console message failed"));
    } else if (!appModeNow) {
      // Mobile fallback: iframe only, shown visibly, no remote control.
      state.mini = false;
      dock.dataset.state = "full";
    }

    makeDockDraggable(dock);
    document.body.appendChild(dock);
    state.dock = dock;
    applyDockPos();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => applyDockPos());
    applyViewMode();
  }

  function destroyDock() {
    appPollStop();
    if (state.dock) state.dock.remove();
    state.dock = null;
    state.view = null;
    state.els = {};
    state.ready = false;
    state.playing = false;
    state.login = false;
    state.showPlayer = false;
  }

  function setMini(mini) {
    if (!state.dock || (!state.webview && state.dock.dataset.engine !== "app")) return;
    state.mini = !!mini;
    state.dock.dataset.state = state.mini ? "mini" : "full";
    plugin.settings.radioMini = state.mini;
    saveSoon();
    applyViewMode();
    applyDockPos();   // the panel changes size: keep a dragged one inside the window
  }

  // The engine view is hidden unless logging in or "Show player" is on.
  function applyViewMode() {
    const v = state.view;
    if (!v || !state.dock) return;
    const full = state.dock.dataset.state !== "mini";
    const visible = !state.webview || ((state.login || state.showPlayer) && full);
    v.classList.toggle("is-hidden", !visible);
    v.classList.toggle("is-peek", visible && !state.login);
    const kind = state.current ? state.current.kind : "track";
    azurSetSpotifyViewHeight(v, visible ? (state.login ? 520 : radioHeight(kind)) : 1);
  }

  async function openNote(song) {
    const path = song.sourcePath || song.source;
    if (!path || !azurPathVisible(path)) return;
    let file = path ? app.vault.getAbstractFileByPath(path) : null;
    if (!file || file.extension !== "md") file = app.metadataCache.getFirstLinkpathDest(radioNoteName(path), "");
    if (file && azurPathVisible(file.path)) await app.workspace.getLeaf(false).openFile(file);
  }

  // ---------- rendering ----------

  function scheduleRender() {
    if (state.disposed || state.timers.render) return;
    state.timers.render = setTimeout(() => {
      state.timers.render = null;
      try {
        renderAll();
      } catch (e) {
        fail("render failed", e);
      }
    }, 60);
  }

  function renderAll() {
    if (state.disposed) return;
    renderNow();
    renderPlayState();
    renderProgress();
    renderStations();
    renderButtons();
    renderUpNext();
    renderStatus();
  }

  function renderNow() {
    const els = state.els;
    if (!state.dock) return;
    const current = state.current;
    const path = current?.sourcePath || current?.source;
    const cur = current && path && azurPathVisible(path) ? current : null;
    let title;
    if (cur) title = titleOf(cur);
    else if (state.indexing) title = "Gathering songs...";
    else title = "No song yet";
    setText(els.title, title);
    els.title.setAttribute("title", title);
    setText(els.miniTitle, title);
    setText(els.miniSource, cur ? radioNoteName(path) : "");
    els.nowLabel.hidden = !cur;
    if (cur) {
      setText(els.fromLink, radioNoteName(cur.sourcePath || cur.source));
      els.from.hidden = false;
      setText(els.cat, categoryOfPath(cur.sourcePath || cur.source));
      wantMeta(cur, true);
    } else {
      els.from.hidden = true;
      setText(els.cat, "");
    }
    const thumb = thumbOf(cur) || (cur && document.documentElement.classList.contains("lorebook-v2") ? sourcePortrait(path) : "");
    setCover(els.cover, thumb);
    setCover(els.miniCover, thumb);
  }

  function renderPlayState() {
    const els = state.els;
    if (!state.dock) return;
    const icon = state.playing ? "pause" : "play";
    const label = state.playing ? "Pause" : "Play";
    setIconOnce(els.play, icon);
    setLabel(els.play, label);
    setIconOnce(els.miniPlay, icon);
    setLabel(els.miniPlay, label);
    state.dock.classList.toggle("is-playing", state.playing);
  }

  function renderProgress() {
    const els = state.els;
    if (!state.dock) return;
    const d = state.duration;
    const pct = d > 0 ? Math.max(0, Math.min(100, (state.position / d) * 100)) : 0;
    els.fill.style.width = pct.toFixed(1) + "%";
    els.miniFill.style.width = pct.toFixed(1) + "%";
    els.bar.setAttribute("aria-valuenow", String(Math.round(pct)));
    setText(els.elapsed, radioFormatTime(state.position));
    setText(els.total, radioFormatTime(d));
  }

  function renderStations() {
    const els = state.els;
    if (!state.dock || !els.select) return;
    const list = stationList();
    const want = state.station || "note";
    if (!list.some((s) => s.value === want)) list.push({ value: want, label: want.startsWith("cat:") ? "Category: " + want.slice(4) : want });
    const sig = list.map((s) => s.value + "|" + s.label).join("\n");
    if (els.select.dataset.sig !== sig) {
      els.select.dataset.sig = sig;
      els.select.textContent = "";
      for (const s of list) {
        const opt = document.createElement("option");
        opt.value = s.value;
        opt.textContent = s.label;
        els.select.appendChild(opt);
      }
    }
    if (els.select.value !== want) els.select.value = want;
    for (const { button, match } of els.stationChips) {
      const value = list.find((station) => match(station.value))?.value || "";
      button.value = value;
      button.disabled = !value;
      button.setAttribute("aria-pressed", String(!!value && match(want)));
    }
  }

  function renderButtons() {
    const els = state.els;
    if (!state.dock) return;
    els.shuffle.setAttribute("aria-pressed", String(state.shuffle));
    els.eye.setAttribute("aria-pressed", String(state.showPlayer));
    els.login.setAttribute("aria-pressed", String(state.login));
    const viaApp = appMode();
    setIconOnce(els.engine, viaApp ? "monitor-speaker" : "headphones");
    setLabel(els.engine, viaApp ? "Playing through the Spotify app. Switch to Preview" : "Preview only. Switch to the Spotify app");
    els.engine.setAttribute("aria-pressed", String(viaApp));
    setLabel(els.login, state.login ? "Cancel Spotify login" : "Log in to Spotify");
    state.dock.classList.toggle("is-login", state.login);
  }

  function renderUpNext() {
    const els = state.els;
    if (!state.dock || !els.list) return;
    els.disclose.setAttribute("aria-expanded", String(state.upOpen));
    els.disclose.classList.toggle("is-open", state.upOpen);
    els.list.hidden = !state.upOpen;
    if (!state.upOpen) return;
    const v2 = document.documentElement.classList.contains("lorebook-v2");
    setText(els.discloseText, v2 ? "Next, from your notes" : "Up next");
    const items = state.pos >= 0 ? state.queue.slice(state.pos + 1, state.pos + 1 + RADIO_UPNEXT_COUNT)
      .map((song, offset) => ({ song, target: state.pos + 1 + offset }))
      .filter(({ song }) => azurPathVisible(song.sourcePath || song.source)) : [];
    els.list.textContent = "";
    if (!items.length) {
      const empty = h("li", "azur-radio-empty", state.queue.length ? "The round ends here and restarts in a new order." : "No songs queued yet.");
      els.list.appendChild(empty);
      return;
    }
    items.forEach(({ song, target }, i) => {
      wantMeta(song, false);
      const li = h("li", "azur-radio-li");
      const b = h("button", "azur-radio-item");
      b.type = "button";
      const num = h("span", "azur-radio-num", String(i + 1));
      const text = h("span", "azur-radio-item-text");
      text.append(
        h("span", "azur-radio-item-title", titleOf(song)),
        h("span", "azur-radio-item-note", radioNoteName(song.sourcePath || song.source))
      );
      if (v2) {
        const path = song.sourcePath || song.source;
        const src = sourcePortrait(path);
        const portrait = h(src ? "img" : "span", "azur-radio-queue-picture", src ? undefined : Array.from(radioNoteName(path))[0] || "");
        if (src) { portrait.src = src; portrait.alt = ""; portrait.loading = "lazy"; }
        else portrait.setAttribute("aria-hidden", "true");
        b.append(portrait, text);
        // Lorebook v2 only: the kind of note the song comes from, as a small tag at the end of the row.
        const kind = categoryOfPath(path);
        if (kind) { const tag = h("span", "azur-radio-kind", kind); tag.dataset.kind = kind.toLowerCase(); b.append(tag); }
      } else b.append(num, text);
      b.addEventListener("click", safe(() => jumpTo(target), "jump failed"));
      li.appendChild(b);
      els.list.appendChild(li);
    });
  }

  function renderStatus() {
    const st = state.statusEl;
    if (!st) return;
    const text = state.statusText;
    let label = "Radio";
    if (state.playing && state.current) label = radioTruncate(titleOf(state.current), 24);
    setText(text, label);
    st.classList.toggle("is-playing", state.playing);
    st.classList.toggle("has-songs", !state.open && state.noteHasSongs);
  }

  // ---------- following the active note ----------

  function refreshNoteDot() {
    songsOf(activeFile())
      .then((songs) => {
        state.noteHasSongs = songs.length > 0;
        renderStatus();
      })
      .catch((e) => fail("dot refresh failed", e));
  }

  async function syncNote() {
    const file = activeFile();
    const songs = await songsOf(file);
    if (state.disposed) return;
    state.noteHasSongs = songs.length > 0;
    renderStatus();
    if (!state.open || state.station !== "note" || !songs.length) return;
    if (state.current && songs.some((s) => radioSameSong(s, state.current))) return;
    // The "This note" station follows the note being read. Keep playing if music
    // was already on; otherwise just line the first song up.
    await startStation(state.playing);
  }

  function scheduleNoteSync() {
    if (state.disposed) return;
    if (state.timers.note) clearTimeout(state.timers.note);
    state.timers.note = setTimeout(() => {
      state.timers.note = null;
      syncNote().catch((e) => fail("sync failed", e));
    }, 400);
  }

  // ---------- open and close ----------

  async function begin(autoplay) {
    const token = ++state.bseq;
    if (state.current) {
      loadCurrent(autoplay);
      ensureIndexed();
      return;
    }
    if (plugin.settings.radioStation === "note") {
      state.station = "note";
      ensureIndexed(); // in the background, for the station list
    } else {
      renderAll();
      await ensureIndexed();
      if (token !== state.bseq || !state.open) return;
      state.station = resolveStation();
    }
    if (token !== state.bseq || !state.open) return;
    renderStations();
    await startStation(autoplay);
  }

  async function setOpen(open, persist, autoplay) {
    const was = state.open;
    state.open = !!open;
    if (state.open && !was) {
      buildDock();
      renderAll();
      if (persist) persistOpen(true);
      if (appMode()) appPollSoon(1200);
      await begin(!!autoplay);
    } else if (!state.open && was) {
      state.bseq++;
      state.qseq++;
      destroyDock();
      if (persist) persistOpen(false);
    }
    renderStatus();
  }

  // ---------- status bar item ----------

  const statusEl = plugin.addStatusBarItem();
  statusEl.classList.add("azur-radio-status");
  statusEl.setAttribute("aria-label", "Toggle radio");
  const statusIcon = document.createElement("span");
  statusIcon.className = "azur-radio-status-icon";
  obsidian.setIcon(statusIcon, "music");
  const statusText = document.createElement("span");
  statusText.className = "azur-radio-status-text";
  statusText.textContent = "Radio";
  statusEl.append(statusIcon, statusText);
  statusEl.addEventListener("click", safe(() => setOpen(!state.open, true, true), "status click failed"));
  state.statusEl = statusEl;
  state.statusText = statusText;

  // ---------- events and commands ----------

  plugin.registerEvent(app.workspace.on("file-open", scheduleNoteSync));
  plugin.registerEvent(app.workspace.on("active-leaf-change", scheduleNoteSync));
  plugin.registerEvent(app.vault.on("modify", safe((f) => onVaultChange(f), "modify handler failed")));
  plugin.registerEvent(app.vault.on("delete", safe((f) => onVaultChange(f), "delete handler failed")));
  plugin.registerEvent(app.vault.on("rename", safe((f, oldPath) => onVaultChange(f, oldPath), "rename handler failed")));
  plugin.registerDomEvent(window, "resize", () => { if (state.dock && plugin.settings.radioPos) applyDockPos(); });

  async function ensureOpen() {
    if (!state.open) await setOpen(true, false, true);
  }

  // Always available, regardless of plugin.settings.radio.
  plugin.addCommand({
    id: "toggle-radio",
    name: "Toggle radio",
    callback: safe(() => setOpen(!state.open, false, true)),
  });
  plugin.addCommand({
    id: "radio-play-pause",
    name: "Radio: play or pause",
    callback: safe(() => togglePlay()),
  });
  plugin.addCommand({
    id: "radio-next",
    name: "Radio: next song",
    callback: safe(async () => {
      const wasOpen = state.open;
      await ensureOpen();
      if (wasOpen) await goNext(true);
    }),
  });
  plugin.addCommand({
    id: "radio-previous",
    name: "Radio: previous song",
    callback: safe(async () => {
      const wasOpen = state.open;
      await ensureOpen();
      if (wasOpen) goPrevious();
    }),
  });
  plugin.addCommand({
    id: "radio-shuffle-all",
    name: "Radio: shuffle all songs",
    callback: safe(async () => {
      await ensureOpen();
      state.shuffle = true;
      plugin.settings.radioShuffle = true;
      state.station = "all";
      plugin.settings.radioStation = "all";
      saveSoon();
      await ensureIndexed();
      await startStation(true);
      renderAll();
    }),
  });
  plugin.addCommand({
    id: "radio-connect",
    name: "Connect Spotify (radio)",
    callback: safe(() => connectSpotify()),
  });
  plugin.addCommand({
    id: "radio-disconnect",
    name: "Disconnect Spotify (radio)",
    callback: safe(() => disconnectSpotify()),
  });
  plugin.addCommand({
    id: "radio-open-in-spotify",
    name: "Radio: open this song in the Spotify app",
    callback: safe(() => openInSpotify()),
  });
  plugin.addCommand({
    id: "radio-login",
    name: "Log in to Spotify (radio)",
    callback: safe(() => radioLogin()),
  });

  // Reopen at startup only when the feature is enabled and the dock was left
  // open. A passive reopen lines up a song but does not start playing it.
  app.workspace.onLayoutReady(() => {
    if (state.disposed) return;
    if (plugin.settings.radio === true && plugin.settings.radioOpen === true) {
      setOpen(true, false, false).catch((e) => fail("startup open failed", e));
    }
    refreshNoteDot();
  });

  plugin.register(() => {
    state.disposed = true;
    const pendingSave = !!state.timers.save;
    for (const k of Object.keys(state.timers)) {
      if (state.timers[k]) clearTimeout(state.timers[k]);
      state.timers[k] = null;
    }
    if (pendingSave) flushSave();
    state.open = false;
    destroyDock();
    statusEl.remove();
    state.statusEl = null;
    state.index.clear();
    state.thumbs.clear();
    state.metaQueue.length = 0;
    state.pending.clear();
    state.queue = [];
    state.current = null;
    if (plugin.radioLogin === radioLogin) delete plugin.radioLogin;
    if (plugin.radioPlaySong === playSong) delete plugin.radioPlaySong;
  });
}

module.exports = {
  azurRadio,
};

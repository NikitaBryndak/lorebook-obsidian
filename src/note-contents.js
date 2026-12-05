"use strict";

// ===== module: contents =====
// Folds the Properties panel when a note is opened. Display only: the reader can
// still open it, and it stays open until they switch to another note.
function azurFoldProperties(plugin) {
  const obsidian = require("obsidian");
  const app = plugin.app;
  const handled = new WeakMap(); // view -> path already folded
  const timers = [];

  const pass = () => {
    app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof obsidian.MarkdownView) || !view.file) return;
      if (handled.get(view) === view.file.path) return;
      const box = view.containerEl.querySelector(".metadata-container");
      if (!box) return;
      const head = box.querySelector(".metadata-properties-heading");
      if (!head) return;
      handled.set(view, view.file.path);
      if (!box.classList.contains("is-collapsed")) head.click();
    });
  };
  const run = () => {
    timers.splice(0).forEach(clearTimeout);
    [0, 250, 800].forEach((ms) => timers.push(setTimeout(() => { try { pass(); } catch (e) { console.error("[lorebook] fold properties", e); } }, ms)));
  };

  plugin.registerEvent(app.workspace.on("file-open", run));
  plugin.registerEvent(app.workspace.on("active-leaf-change", run));
  plugin.registerEvent(app.workspace.on("layout-change", run));
  plugin.register(() => timers.forEach(clearTimeout));
  run();
}

function azurMarginContents(plugin) {
  // Contents list in the left margin of reading view, on wide panes only.
  // It is a visual aid: it never writes to note files.
  const obsidian = require("obsidian");
  const MarkdownView = obsidian.MarkdownView;
  const app = plugin.app;

  // The additive table from @counter-style azur-cyrillic (theme.css, section 19).
  // Largest symbol first, so the letters run from the hundreds down to the units.
  const CYRILLIC_TABLE = [
    [900, "ц"], [800, "ѿ"], [700, "ѱ"], [600, "х"], [500, "ф"], [400, "у"],
    [300, "т"], [200, "с"], [100, "р"], [90, "ч"], [80, "п"], [70, "о"],
    [60, "ѯ"], [50, "н"], [40, "м"], [30, "л"], [20, "к"], [10, "і"],
    [9, "ѳ"], [8, "и"], [7, "з"], [6, "ѕ"], [5, "є"], [4, "д"], [3, "г"],
    [2, "в"], [1, "а"]
  ];

  // Space the margin needs beyond the text column: 30rem (about 480px).
  const MARGIN_REM = 27;
  // The text column width when the theme does not set --file-line-width: 44rem.
  const DEFAULT_LINE_REM = 44;
  // A heading counts as current when it is this many pixels from the top.
  const CURRENT_OFFSET = 80;

  let state = null;   // what is mounted right now, or null
  let timer = null;   // debounce timer for re-renders
  let frame = 0;      // pending scroll frame

  // Old Cyrillic numeral for n (1 to 999), with the titlo after it.
  function numeral(n) {
    if (!(n >= 1 && n <= 999)) return String(n) + "҃";
    let out = "";
    let left = n;
    for (const [value, letter] of CYRILLIC_TABLE) {
      while (left >= value) {
        out += letter;
        left -= value;
      }
    }
    return out + "҃";
  }

  // The number before a heading follows the look: Lorebook v2 writes section signs (Atlas) or two digits (Museum),
  // and nothing at all when its Ornaments are off. The notes' own headings are numbered by the stylesheet.
  function marker(n) {
    const cls = document.body.classList;
    if (cls.contains("lb2-atlas") || cls.contains("lb2-museum")) {
      if (!cls.contains("lb2-ornaments")) return "";
      return cls.contains("lb2-atlas") ? "§" + n : String(n).padStart(2, "0");
    }
    return numeral(n);
  }

  // Heading text as the reader sees it, with whitespace collapsed.
  function domText(el) {
    return (el.textContent || "").replace(/\s+/g, " ").trim();
  }

  // Strip the simple markdown a cached heading can carry, so it matches the rendered text.
  function cleanHeading(raw) {
    return String(raw || "")
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Root font size in px, used to turn rem values into px.
  function rootPx() {
    const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return isFinite(fs) && fs > 0 ? fs : 16;
  }

  // Turn a CSS length (px, rem or em) into px. Anything else gets the default width.
  function lengthPx(raw) {
    const v = String(raw || "").trim();
    const num = parseFloat(v);
    if (!isFinite(num)) return DEFAULT_LINE_REM * rootPx();
    if (v.endsWith("px")) return num;
    if (v.endsWith("rem") || v.endsWith("em")) return num * rootPx();
    return DEFAULT_LINE_REM * rootPx();
  }

  // True when the pane is wide enough to leave a margin for the list.
  function isWide(view) {
    const el = view.containerEl;
    const lineRaw = getComputedStyle(el).getPropertyValue("--file-line-width");
    const need = lengthPx(lineRaw) + MARGIN_REM * rootPx();
    return el.clientWidth >= need;
  }

  // Highlight the last section whose heading has reached the top area.
  function markCurrent(scrollEl, entries, buttons) {
    let current = -1;
    entries.forEach((entry, i) => {
      const t = entry.topOf();
      if (t !== null && t - scrollEl.scrollTop <= CURRENT_OFFSET) current = i;
    });
    buttons.forEach((btn, i) => {
      const on = i === current;
      btn.classList.toggle("azur-contents-current", on);
      if (on) btn.setAttribute("aria-current", "location");
      else btn.removeAttribute("aria-current");
    });
  }

  // Scroll the reader to a section. Falls back to the link system if the heading was not found.
  function goTo(view, scrollEl, entry, heading) {
    try {
      const pos = entry.topOf();
      if (pos !== null) {
        // Animated by hand: the browser's own smooth scroll is switched off when
        // Windows has animations turned off, and a click here should always glide.
        const target = Math.max(0, pos - 24);
        const from = scrollEl.scrollTop;
        const dist = target - from;
        if (state && state.cancelGlide) state.cancelGlide();
        if (Math.abs(dist) < 2) return;
        const duration = Math.min(900, 350 + Math.abs(dist) * 0.25);
        const t0 = performance.now();
        let raf = 0;
        const stop = () => {
          cancelAnimationFrame(raf);
          scrollEl.removeEventListener("wheel", stop);
          scrollEl.removeEventListener("touchstart", stop);
          if (state) state.cancelGlide = null;
        };
        const step = (now) => {
          const p = Math.min(1, (now - t0) / duration);
          const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; // ease in-out
          scrollEl.scrollTop = from + dist * e;
          if (p < 1) raf = requestAnimationFrame(step); else stop();
        };
        scrollEl.addEventListener("wheel", stop, { passive: true });
        scrollEl.addEventListener("touchstart", stop, { passive: true });
        if (state) state.cancelGlide = stop;
        raf = requestAnimationFrame(step);
      } else {
        view.setEphemeralState({ subpath: "#" + heading });
      }
    } catch (e) {
      console.error("[lorebook] contents: could not scroll to heading", e);
    }
  }

  // Remove the list and its listener, and undo any position we set.
  function teardown() {
    if (!state) return;
    try {
      if (state.scrollEl && state.onScroll) state.scrollEl.removeEventListener("scroll", state.onScroll);
      if (state.nav) state.nav.remove();
      if (state.fixedPosition && state.containerEl) state.containerEl.style.position = "";
    } catch (e) {
      console.error("[lorebook] contents: teardown failed", e);
    }
    state = null;
  }

  // Build the list for the active reading view, or leave it off.
  function render() {
    try {
      teardown();
      const view = app.workspace.getActiveViewOfType(MarkdownView);
      if (!view || !view.file || !view.containerEl) return;
      const sourceMode = typeof view.getMode === "function" && view.getMode() === "source";
      if (typeof view.getMode === "function" && view.getMode() !== "preview" && !sourceMode) return;
      const wide = isWide(view);

      const cache = app.metadataCache.getFileCache(view.file);
      const heads = ((cache && cache.headings) || []).filter((h) => h.level === 2);
      if (heads.length < 3) return;

      // Reading view scrolls the preview pane. The editor (Live Preview or source)
      // scrolls CodeMirror's own scroller, and draws only the lines on screen, so
      // positions there come from CodeMirror's height map.
      const cm = sourceMode && view.editor ? view.editor.cm : null;
      const scrollEl = sourceMode
        ? (cm && cm.scrollDOM)
        : (view.containerEl.querySelector(".markdown-reading-view > .markdown-preview-view") ||
           view.containerEl.querySelector(".markdown-preview-view"));
      if (!scrollEl) return;
      const sizer = scrollEl.querySelector(".markdown-preview-sizer") || scrollEl;

      // Every cached section heading is listed. Reading view draws sections
      // lazily, so the heading element is looked up when it is needed.
      const findEl = (want, index) => {
        const domHeads = Array.from(sizer.querySelectorAll("h2"))
          .filter((h) => !h.closest(".callout, .markdown-embed"));
        return domHeads.find((d) => domText(d) === want) || null;
      };
      const matched = heads.map((h, i) => {
        const want = cleanHeading(h.heading);
        if (cm) {
          return {
            h, want,
            topOf() {
              try {
                const doc = cm.state.doc;
                const line = Math.min(h.position.start.line + 1, doc.lines);
                const block = cm.lineBlockAt(doc.line(line).from);
                const pad = cm.documentPadding ? cm.documentPadding.top : 0;
                return block.top + pad;
              } catch (e) { return null; }
            },
          };
        }
        return {
          h, want,
          topOf() {
            const el = findEl(want, i);
            return el ? el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop : null;
          },
        };
      });
      if (matched.length < 3) return;

      const containerEl = view.containerEl;
      let fixedPosition = false;
      if (getComputedStyle(containerEl).position === "static") {
        containerEl.style.position = "relative";
        fixedPosition = true;
      }

      const nav = document.createElement("nav");
      nav.className = "azur-contents" + (wide ? "" : " is-compact");
      nav.setAttribute("aria-label", "Contents");

      // On a pane too narrow for the margin the list becomes a small drop-down.
      const title = document.createElement(wide ? "div" : "button");
      title.className = "azur-contents-title";
      title.textContent = "Contents";
      if (!wide) {
        title.type = "button";
        title.setAttribute("aria-expanded", "false");
        title.addEventListener("click", (ev) => {
          ev.preventDefault();
          const open = nav.classList.toggle("is-open");
          title.setAttribute("aria-expanded", open ? "true" : "false");
        });
      }

      const list = document.createElement("ol");
      list.className = "azur-contents-list";

      const buttons = [];
      matched.forEach((entry, i) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "azur-contents-item";

        const num = document.createElement("span");
        num.className = "azur-contents-num";
        num.textContent = marker(i + 1);

        const label = document.createElement("span");
        label.className = "azur-contents-text";
        label.textContent = entry.want;

        btn.append(num, label);
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          goTo(view, scrollEl, entry, cleanHeading(entry.h.heading));
          if (!wide) nav.classList.remove("is-open");
        });
        li.appendChild(btn);
        list.appendChild(li);
        buttons.push(btn);
      });

      nav.append(title, list);
      containerEl.appendChild(nav);

      const onScroll = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (state && state.scrollEl === scrollEl) markCurrent(scrollEl, matched, buttons);
        });
      };
      scrollEl.addEventListener("scroll", onScroll, { passive: true });

      state = { nav, scrollEl, onScroll, containerEl, fixedPosition };
      markCurrent(scrollEl, matched, buttons);
    } catch (e) {
      console.error("[lorebook] contents: render failed", e);
    }
  }

  // Debounced re-render, so bursts of events cost one pass.
  function scheduleRender() {
    clearTimeout(timer);
    timer = setTimeout(render, 300);
  }

  // Metadata changes only matter for the note on screen.
  function onCacheChanged(file) {
    try {
      const active = app.workspace.getActiveFile();
      if (active && file && file.path === active.path) scheduleRender();
    } catch (e) {
      console.error("[lorebook] contents: cache handler failed", e);
    }
  }

  const ws = app.workspace;
  plugin.registerEvent(ws.on("file-open", () => scheduleRender()));
  plugin.registerEvent(ws.on("active-leaf-change", () => scheduleRender()));
  plugin.registerEvent(ws.on("layout-change", () => scheduleRender()));
  plugin.registerEvent(app.metadataCache.on("changed", onCacheChanged));
  plugin.registerDomEvent(window, "resize", () => scheduleRender());

  plugin.register(() => {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    teardown();
  });

  scheduleRender();
}

module.exports = {
  azurFoldProperties,
  azurMarginContents,
};

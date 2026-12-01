"use strict";

const { AZUR_PRIVACY } = require("./privacy-model");
const { azurIsEntryFm } = require("./world-scope");

// ---------- The Lorebook menu: one place for every function ----------
// Common commands have palette shortcuts. The Lorebook menu reaches all actions.

const LOREBOOK_PALETTE = new Set(["menu", "new-entry", "edit-entry", "toggle-radio", "open-living-atlas", "look-up-word"]);

// Called first in onload: keeps a record of every command and ribbon icon, and
// hands only the chosen few on to Obsidian.
function azurHubSetup(plugin) {
  plugin.hubCommands = new Map();
  const realAdd = plugin.addCommand.bind(plugin);
  plugin.addCommand = (cmd) => {
    plugin.hubCommands.set(cmd.id, cmd);
    if (plugin.settings.allCommands === true || LOREBOOK_PALETTE.has(cmd.id)) return realAdd(cmd);
    return cmd;
  };
  const realRibbon = plugin.addRibbonIcon.bind(plugin);
  plugin.addRibbonIcon = (icon, title, cb) => {
    if (plugin.settings.allCommands === true || title === "Lorebook") return realRibbon(icon, title, cb);
    return null;
  };
}

// Where each function lives in the Lorebook menu.
//   sec    the section it is listed under
//   ctx    while a lore entry is open, it moves up into "This note"
//   alt    a second command shown as a small button on the same card (the side panel variant)
//   strip  shown as a small button in the row of the section instead of a line of its own
//   chip   a strip button that also shows its label (the others are icons only)
//   entryOnly  listed only while an entry is open
//   vis    one of the three choices of the "Visible to" control: private, public or show
//   when   only listed while Spotify is connected or disconnected
const LOREBOOK_HUB_SECTIONS = ["This note", "Create", "Explore", "Radio", "Tools", "Set up"];
const LOREBOOK_HUB_COLLAPSED = { "Radio": true, "Tools": true, "Set up": true }; // folded until the reader opens them
const LOREBOOK_HUB_ITEMS = [
  { sec: "Create", id: "new-entry", icon: "feather", label: "New entry", desc: "A note with the right properties, in the right folder" },
  { sec: "Create", id: "edit-entry", ctx: true, icon: "pencil", label: "Edit this entry", desc: "Properties, summary, picture, songs and face position" },
  { sec: "Create", id: "make-folio", ctx: true, icon: "scroll-text", label: "Folio of this entry", desc: "One illuminated page as a picture, to share or print" },
  { sec: "Create", id: "new-manuscript", icon: "book-open", label: "New manuscript", desc: "A book made of your chapter notes" },
  { sec: "Create", id: "manage-entry-templates", icon: "layout-template", label: "Entry templates", desc: "Custom categories, fields and starter Markdown" },
  { sec: "Explore", id: "open-relations", ctx: true, icon: "network", label: "Relations wheel", desc: "How an entry relates to the others" },
  { sec: "Explore", id: "open-family-tree", alt: "open-family-tree-side", ctx: true, icon: "git-branch", label: "Family tree", desc: "Parents, partners and children" },
  { sec: "Explore", id: "open-command-tree", ctx: true, icon: "git-fork", label: "Chain of command", desc: "Who answers to whom" },
  { sec: "Explore", id: "open-world-graph", icon: "share-2", label: "World graph", desc: "Every relation as a network of portraits, and the chain between two entries" },
  { sec: "Explore", id: "board-from-entry", ctx: true, icon: "layout-dashboard", label: "Board from relations", desc: "An editable canvas of who this entry is tied to" },
  { sec: "Explore", id: "board-from-family", ctx: true, icon: "network", label: "Board from family", desc: "An editable canvas of the family, by generation" },
  { sec: "Explore", id: "open-faction-chart", alt: "open-faction-chart-side", icon: "git-fork", label: "Faction chart", desc: "A chain of command, as a pyramid" },
  { sec: "Explore", id: "open-timeline", icon: "gantt-chart", label: "Timeline", desc: "Every dated entry on one chart" },
  { sec: "Explore", id: "open-location-tree", icon: "map", label: "Location tree", desc: "Places nested by what they belong to, with people" },
  { sec: "Explore", id: "open-story-threads", icon: "milestone", label: "Story Threads", desc: "Causes, cast, places and consequences of an event" },
  { sec: "Explore", id: "open-living-atlas", icon: "map-pin", label: "Living Atlas", desc: "Maps, and the lore behind each place" },
  { sec: "Explore", id: "open-diplomacy-web", icon: "swords", label: "Diplomacy web", desc: "How the factions stand to each other" },
  { sec: "Explore", id: "open-character-diplomacy-history", ctx: true, icon: "history", label: "Faction history", desc: "Memberships, treaties and transfers for this character" },
  { sec: "Explore", id: "open-world-stats", icon: "bar-chart-3", label: "World statistics", desc: "Counts, completion and gaps" },
  { sec: "Explore", id: "open-dictionary", icon: "book-a", label: "Dictionary", desc: "Words of your invented languages" },
  { sec: "Radio", id: "toggle-radio", strip: true, chip: true, icon: "music", label: "Radio", desc: "Open or close the docked song player" },
  { sec: "Radio", id: "radio-previous", strip: true, icon: "skip-back", label: "Previous song", desc: "" },
  { sec: "Radio", id: "radio-play-pause", strip: true, icon: "play", label: "Play or pause", desc: "" },
  { sec: "Radio", id: "radio-next", strip: true, icon: "skip-forward", label: "Next song", desc: "" },
  { sec: "Radio", id: "radio-shuffle-all", strip: true, icon: "shuffle", label: "Play every song, shuffled", desc: "" },
  { sec: "Radio", id: "radio-open-in-spotify", strip: true, icon: "external-link", label: "Open this song in Spotify", desc: "" },
  { sec: "Radio", id: "radio-connect", strip: true, chip: true, icon: "link", label: "Connect Spotify", desc: "Let the radio control your Spotify app", when: "disconnected" },
  { sec: "Radio", id: "radio-disconnect", strip: true, chip: true, icon: "unlink", label: "Disconnect Spotify", desc: "Stop the radio controlling your Spotify app", when: "connected" },
  { sec: "Tools", id: "wanted-entries", icon: "file-plus", label: "Write the missing names", desc: "Names that are linked but have no note yet, ready to write" },
  { sec: "Tools", id: "review-alliance-migration", icon: "git-merge", label: "Review alliance migration", desc: "Preview temporary factions for older character alliances" },
  { sec: "Tools", id: "tidy-ties-all", icon: "git-merge", label: "Tidy family links", desc: "Move dates and adopted/step/foster words out of the links, so Obsidian can open them" },
  { sec: "Tools", id: "compile-manuscript", ctx: true, icon: "book-marked", label: "Compile manuscript", desc: "Chapters into one book: Markdown, HTML or EPUB" },
  { sec: "Tools", id: "audit-chronicle", icon: "clipboard-check", label: "Audit the chronicle", desc: "Missing entries, dates and continuity contradictions" },
  { sec: "Tools", id: "date-calculator", icon: "calendar-days", label: "Date calculator", desc: "Weekdays, ages and differences in your calendar" },
  { sec: "Tools", id: "refresh-record", ctx: true, icon: "refresh-cw", label: "Refresh this Record", desc: "Rebuild the Record block of the open note" },
  { sec: "Tools", id: "refresh-all-records", icon: "refresh-ccw", label: "Refresh every Record", desc: "Rebuild the Record blocks in all notes" },
  { sec: "Tools", id: "make-note-private", ctx: true, entryOnly: true, vis: "private", icon: "lock", label: "Make this note private", desc: "Only you can see it" },
  { sec: "Tools", id: "make-note-public", ctx: true, entryOnly: true, vis: "public", icon: "unlock", label: "Make this note public", desc: "Everyone can see it again" },
  { sec: "Tools", id: "show-note-to", ctx: true, entryOnly: true, vis: "show", icon: "users", label: "Show this note to…", desc: "Pick groups or people" },
  { sec: "Tools", id: "export-for-group", icon: "package", label: "Export for a group…", desc: "A vault folder for your players, without what they may not see" },
  { sec: "Tools", id: "toggle-ties-panel", icon: "eye", label: "Show or hide Ties", desc: "The two-way relations panel" },
  { sec: "Set up", id: "colour-graph", icon: "palette", label: "Colour the graph by category", desc: "Colours Obsidian’s own graph view by entry category" },
  { sec: "Set up", id: "toggle-look", icon: "palette", label: "Switch the look on or off", desc: "The parchment look is recommended" },
  { sec: "Set up", id: "open-lorebook-settings", icon: "settings", label: "Lorebook settings", desc: "Themes, colours, features and the radio" },
  { sec: "Set up", id: "setup-vault", icon: "folder-plus", label: "Create folders and default bases", desc: "Sets up a new vault; never overwrites" },
];

function azurHub(plugin) {
  const obsidian = require("obsidian");

  const connected = () => !!(plugin.spotifyConnected && plugin.spotifyConnected());

  function run(cmd) {
    try {
      if (typeof cmd.callback === "function") cmd.callback();
      else if (typeof cmd.checkCallback === "function") cmd.checkCallback(false);
    } catch (e) {
      console.error("Lorebook: menu command failed", e);
    }
  }

  function usable(cmd) {
    try {
      if (typeof cmd.callback === "function") return true;
      if (typeof cmd.checkCallback === "function") return cmd.checkCallback(true) !== false;
    } catch (e) {
      return false;
    }
    return false;
  }

  // the lore entry that is open, if any: its functions are gathered at the top of the menu
  function openEntry() {
    try {
      const f = plugin.app.workspace.getActiveFile();
      if (!f || f.extension !== "md") return null;
      const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
      return azurIsEntryFm(fm) ? { file: f, fm } : null;
    } catch (e) {
      return null;
    }
  }

  plugin.addCommand({
    id: "open-lorebook-settings",
    name: "Open the Lorebook settings",
    callback: () => {
      const st = plugin.app.setting;
      if (st && typeof st.open === "function") { st.open(); if (typeof st.openTabById === "function") st.openTabById(plugin.manifest.id); }
      else new obsidian.Notice("Open Settings, then Lorebook.");
    }
  });

  class HubModal extends obsidian.Modal {
    onOpen() {
      const el = this.contentEl;
      el.empty();
      el.addClass("azur-hub");
      const s = plugin.settings;
      const entry = openEntry();
      const head = el.createDiv({ cls: "azur-hub-head" });
      head.createEl("h2", { cls: "azur-hub-title", text: "Lorebook" });
      if (entry) {
        const cat = [entry.fm.category, entry.fm.type].filter((x) => typeof x === "string" && x)[0];
        head.createDiv({ cls: "azur-hub-context", text: "Open: " + entry.file.basename + (cat ? " · " + cat : "") });
      }
      head.createDiv({
        cls: "azur-hub-privacy" + (AZUR_PRIVACY.viewer ? "" : " is-off"),
        text: AZUR_PRIVACY.viewer ? "You: " + AZUR_PRIVACY.viewer : "Privacy off",
        attr: { title: AZUR_PRIVACY.viewer ? "Private notes of other people are hidden from you" : "Privacy is off: no name set on this device, so every note is visible" },
      });
      const search = el.createEl("input", { cls: "azur-hub-search", type: "search", attr: { placeholder: "Find a function" } });
      const recentEl = el.createDiv({ cls: "azur-hub-recent" });
      const body = el.createDiv({ cls: "azur-hub-body" });
      // what the hovered function does: one line under the list, in place of a description on every button
      const hintEl = el.createDiv({ cls: "azur-hub-hint" });
      const showHint = (ev) => {
        const t = ev.target && ev.target.closest ? ev.target.closest("[data-hint]") : null;
        hintEl.setText(t ? t.dataset.hint : "");
      };
      el.addEventListener("mouseover", showHint);
      el.addEventListener("focusin", showHint);
      el.addEventListener("mouseleave", () => hintEl.setText(""));
      this.buttons = [];

      const listed = LOREBOOK_HUB_ITEMS.filter((it) => {
        if (!plugin.hubCommands.has(it.id)) return false;
        if (it.when === "connected") return connected();
        if (it.when === "disconnected") return !connected();
        if (it.entryOnly && !entry) return false;
        return true;
      });
      // who may see the open note, for the "Visible to" control
      const visState = (fm) => {
        const v = fm && fm.visible_to;
        const list = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : v === undefined || v === null ? null : [String(v).trim()].filter(Boolean);
        if (list === null || (list.length === 1 && /^everyone$/i.test(list[0])) || (typeof v === "string" && !v.trim())) return { key: "public", text: "Everyone" };
        if (!list.length) return { key: "private", text: "Only the author" };
        return { key: "show", text: list.join(", ") };
      };
      // an open entry pulls its own functions up into "This note"
      const home = (it) => (entry && it.ctx ? "This note" : it.sec);
      const collapsed = (sec) => {
        const saved = s.menuCollapsed && typeof s.menuCollapsed === "object" ? s.menuCollapsed[sec] : undefined;
        return typeof saved === "boolean" ? saved : LOREBOOK_HUB_COLLAPSED[sec] === true;
      };

      const run1 = (it, cmd) => {
        // remember what was used, for the recent row
        if (!it.strip) {
          const rec = (Array.isArray(s.menuRecent) ? s.menuRecent : []).filter((x) => x !== it.id);
          s.menuRecent = [it.id].concat(rec).slice(0, 4);
          plugin.saveSettings && plugin.saveSettings();
        }
        this.close();
        setTimeout(() => run(cmd), 40);
      };
      const mkButton = (parent, it, cls) => {
        const cmd = plugin.hubCommands.get(it.id);
        const b = parent.createEl("button", { cls });
        b.type = "button";
        b.disabled = !usable(cmd);
        b.addEventListener("click", () => run1(it, cmd));
        if (it.desc) b.dataset.hint = it.desc;   // shown on the line under the list, so no tooltip as well
        return b;
      };

      for (const sec of LOREBOOK_HUB_SECTIONS) {
        const mine = listed.filter((it) => home(it) === sec);
        if (!mine.length) continue;
        const block = body.createDiv({ cls: "azur-hub-section" });
        const heading = block.createDiv({ cls: "azur-hub-heading" });
        const chev = heading.createSpan({ cls: "azur-hub-chevron" });
        obsidian.setIcon(chev, "chevron-down");
        heading.createSpan({ text: sec });
        heading.tabIndex = 0;
        heading.setAttribute("role", "button");
        const grid = block.createDiv({ cls: "azur-hub-grid" });
        const setFolded = (on) => { block.toggleClass("is-collapsed", on); heading.setAttribute("aria-expanded", String(!on)); };
        setFolded(sec !== "This note" && collapsed(sec));
        const toggle = () => {
          const on = !block.hasClass("is-collapsed");
          setFolded(on);
          s.menuCollapsed = Object.assign({}, s.menuCollapsed, { [sec]: on });
          plugin.saveSettings && plugin.saveSettings();
        };
        heading.addEventListener("click", toggle);
        heading.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); } });

        const strip = mine.filter((it) => it.strip);
        if (strip.length) {
          const row = grid.createDiv({ cls: "azur-hub-strip" });
          for (const it of strip) {
            const b = mkButton(row, it, "azur-hub-item azur-hub-chip");
            b.setAttribute("aria-label", it.label);
            if (!it.desc) b.setAttribute("title", it.label);
            if (!b.dataset.hint) b.dataset.hint = it.label;
            obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
            if (it.chip) b.createSpan({ cls: "azur-hub-label", text: it.label });
            b.dataset.find = (it.label + " " + (it.desc || "") + " " + sec).toLowerCase();
            this.buttons.push(b);
          }
        }
        for (const it of mine.filter((x) => !x.strip && !x.vis)) {
          const card = grid.createDiv({ cls: "azur-hub-card" });
          const b = mkButton(card, it, "azur-hub-item");
          obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
          b.createSpan({ cls: "azur-hub-label", text: it.label });
          b.dataset.find = (it.label + " " + it.desc + " " + sec).toLowerCase();
          this.buttons.push(b);
          const altCmd = it.alt && plugin.hubCommands.get(it.alt);
          if (altCmd) {
            const a = mkButton(card, { id: it.alt, strip: true }, "azur-hub-alt");
            a.setAttribute("aria-label", it.label + ", small, in the side panel");
            a.setAttribute("title", "Open small, in the side panel");
            obsidian.setIcon(a, "panel-right");
          }
        }
        // the three privacy actions are one control: who may see the open note, and a way to change it
        const visItems = mine.filter((x) => x.vis);
        if (visItems.length && entry) {
          const st = visState(entry.fm);
          const row = grid.createDiv({ cls: "azur-hub-vis" });
          row.createSpan({ cls: "azur-hub-vis-label", text: "Visible to" });
          const seg = row.createDiv({ cls: "azur-hub-seg", attr: { role: "group", "aria-label": "Who can see this note" } });
          const names = { private: "Only me", public: "Everyone", show: "Choose…" };
          for (const key of ["private", "public", "show"]) {
            const it = visItems.find((x) => x.vis === key);
            if (!it) continue;
            const b = mkButton(seg, it, "azur-hub-item azur-hub-segbtn");
            obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
            b.createSpan({ cls: "azur-hub-label", text: names[key] });
            b.setAttribute("aria-pressed", String(st.key === key));
            b.toggleClass("is-current", st.key === key);
            b.dataset.find = (it.label + " " + it.desc + " " + sec + " visible private public share").toLowerCase();
            this.buttons.push(b);
          }
          row.createSpan({ cls: "azur-hub-vis-now", text: st.text });
        }
      }

      // the last few functions used, as small buttons above the sections
      const recents = (Array.isArray(s.menuRecent) ? s.menuRecent : [])
        .map((id) => listed.find((it) => it.id === id && !it.strip)).filter(Boolean);
      if (recents.length) {
        recentEl.createSpan({ cls: "azur-hub-recent-label", text: "Recent" });
        for (const it of recents) {
          const b = mkButton(recentEl, it, "azur-hub-chip azur-hub-recent-chip");
          obsidian.setIcon(b.createSpan({ cls: "azur-hub-icon" }), it.icon);
          b.createSpan({ text: it.label });
        }
      }

      const filter = () => {
        const q = search.value.trim().toLowerCase();
        el.toggleClass("is-searching", !!q);
        for (const b of this.buttons) {
          const hide = !!q && !b.dataset.find.includes(q);
          b.toggleClass("is-hidden", hide);
          const card = b.closest(".azur-hub-card");
          if (card) card.toggleClass("is-hidden", hide);
        }
        for (const st of body.querySelectorAll(".azur-hub-strip")) st.toggleClass("is-hidden", !st.querySelector(".azur-hub-item:not(.is-hidden)"));
        for (const v of body.querySelectorAll(".azur-hub-vis")) v.toggleClass("is-hidden", !v.querySelector(".azur-hub-item:not(.is-hidden)"));
        for (const sc of body.querySelectorAll(".azur-hub-section")) {
          sc.toggleClass("is-hidden", !sc.querySelector(".azur-hub-item:not(.is-hidden)"));
        }
        recentEl.toggleClass("is-hidden", !!q);
      };
      search.addEventListener("input", filter);

      // arrow keys walk through the visible buttons; the search box sits before the first one
      const walkable = () => [search].concat([...el.querySelectorAll("button.azur-hub-item, button.azur-hub-alt, .azur-hub-recent-chip, .azur-hub-heading")]
        .filter((b) => !b.disabled && !b.closest(".is-hidden") && !(b.closest(".is-collapsed") && !b.classList.contains("azur-hub-heading") && !el.hasClass("is-searching"))));
      el.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && ev.target === search) {
          ev.preventDefault();
          const first = this.buttons.find((b) => !b.hasClass("is-hidden") && !b.disabled);
          if (first) first.click();
          return;
        }
        const dir = ev.key === "ArrowDown" || ev.key === "ArrowRight" ? 1 : ev.key === "ArrowUp" || ev.key === "ArrowLeft" ? -1 : 0;
        if (!dir || (ev.target === search && (ev.key === "ArrowLeft" || ev.key === "ArrowRight"))) return;
        const list = walkable();
        const i = list.indexOf(ev.target);
        const next = list[Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + dir))];
        if (next) { ev.preventDefault(); next.focus(); }
      });
      setTimeout(() => search.focus(), 0);
    }

    onClose() {
      this.contentEl.empty();
    }
  }

  const open = () => new HubModal(plugin.app).open();
  // Ctrl + [ (Cmd + [ on a Mac) opens the menu; it can be changed under Settings, Hotkeys
  plugin.addCommand({ id: "menu", name: "Lorebook menu", hotkeys: [{ modifiers: ["Mod"], key: "[" }], callback: open });
  plugin.addRibbonIcon("library", "Lorebook", open);

  // A button at the top right of every note (and of the Lorebook views), next to
  // the usual note buttons, so the menu is always one click away.
  const app = plugin.app;
  const acted = new WeakSet();
  const actionEls = [];
  function ensureActions() {
    try {
      app.workspace.iterateAllLeaves((leaf) => {
        const v = leaf.view;
        if (!v || acted.has(v) || typeof v.addAction !== "function") return;
        const type = typeof v.getViewType === "function" ? String(v.getViewType()) : "";
        if (type !== "markdown" && type.indexOf("azur-") !== 0) return;
        acted.add(v);
        const el = v.addAction("library", "Lorebook menu", open);
        if (el) actionEls.push(el);
      });
    } catch (e) {
      console.error("Azur: menu button failed", e);
    }
  }
  plugin.registerEvent(app.workspace.on("layout-change", ensureActions));
  plugin.registerEvent(app.workspace.on("active-leaf-change", ensureActions));
  plugin.registerEvent(app.workspace.on("file-open", ensureActions));
  app.workspace.onLayoutReady(ensureActions);

  // And one in the status bar, beside the radio.
  const status = plugin.addStatusBarItem();
  status.addClass("azur-hub-status");
  status.setAttribute("aria-label", "Lorebook menu");
  const sIcon = document.createElement("span");
  sIcon.className = "azur-hub-status-icon";
  obsidian.setIcon(sIcon, "library");
  const sText = document.createElement("span");
  sText.textContent = "Lorebook";
  status.append(sIcon, sText);
  status.addEventListener("click", open);

  plugin.register(() => {
    for (const el of actionEls) el.remove();
    status.remove();
  });
}

module.exports = {
  azurHub,
  azurHubSetup,
};

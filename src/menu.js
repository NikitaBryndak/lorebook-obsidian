"use strict";

const { LORE_DATE_FORMAT } = require("./calendar");
const { AZUR_PRIVACY } = require("./privacy-model");
const { azurDateFilterValue } = require("./view-controls");
const { azurIsEntryFm } = require("./world-scope");

// ---------- The Lorebook menu: one place for every function ----------
// Common commands have palette shortcuts. The Lorebook menu reaches all actions.

const LOREBOOK_PALETTE = new Set(["menu", "new-entry", "edit-entry", "edit-relationship-history", "toggle-radio", "open-living-atlas", "look-up-word", "open-plot-planner", "new-plot-plan", "new-plot-point", "cycle-styling", "cycle-v2-look"]);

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
const LOREBOOK_HUB_SECTIONS = ["This note", "Create", "Explore", "People & factions", "Radio", "Tools", "Set up"];
const LOREBOOK_HUB_COLLAPSED = { "This note": true, "Explore": true, "People & factions": true, "Radio": true, "Tools": true, "Set up": true }; // folded until the reader opens them
const LOREBOOK_QUICK_ACTIONS = ["new-entry", "edit-entry", "open-world-graph", "open-living-atlas"];
const LOREBOOK_HUB_ITEMS = [
  { sec: "Create", id: "new-entry", icon: "feather", label: "New entry", desc: "A note with the right properties, in the right folder" },
  { sec: "Create", id: "edit-entry", ctx: true, icon: "pencil", label: "Edit this entry", desc: "Properties, summary, picture, songs and face position" },
  { sec: "Create", id: "make-folio", ctx: true, icon: "scroll-text", label: "Folio of this entry", desc: "One illuminated page as a picture, to share or print" },
  { sec: "Create", id: "new-manuscript", icon: "book-open", label: "New manuscript", desc: "A book made of your chapter notes" },
  { sec: "Create", id: "new-plot-plan", icon: "route", label: "New Chronicle plan", desc: "Start a period of history, a campaign, or a story" },
  { sec: "Create", id: "new-plot-point", icon: "milestone", label: "New Chronicle point", desc: "Capture an event or an idea" },
  { sec: "Create", id: "manage-entry-templates", icon: "layout-template", label: "Entry templates", desc: "Custom categories, fields and starter Markdown" },
  { sec: "People & factions", id: "open-relations", ctx: true, icon: "network", label: "Relations wheel", desc: "How an entry relates to the others" },
  { sec: "People & factions", id: "open-relationship-matrix", icon: "layout-grid", label: "Relationship matrix", desc: "Compare character pairs and add ties" },
  { sec: "People & factions", id: "open-family-tree", alt: "open-family-tree-side", ctx: true, icon: "git-branch", label: "Family tree", desc: "Parents, partners and children" },
  { sec: "People & factions", id: "open-command-tree", ctx: true, icon: "git-fork", label: "Chain of command", desc: "Who answers to whom" },
  { sec: "People & factions", id: "edit-relationship-history", ctx: true, icon: "history", label: "Edit relationships", desc: "Edit character ties or item ownership and their dates" },
  { sec: "Explore", id: "open-world-graph", icon: "share-2", label: "World graph", desc: "Every relation as a network of portraits, and the chain between two entries" },
  { sec: "Explore", id: "open-local-graph", ctx: true, icon: "target", label: "Local graph", desc: "One entry in the middle, with every tie within two steps drifting around it" },
  { sec: "Explore", id: "open-life-of", ctx: true, icon: "hourglass", label: "Life of this character", desc: "Browse dated portraits, ties and faction memberships by year" },
  { sec: "Explore", id: "open-provenance", ctx: true, icon: "gem", label: "Provenance of this item", desc: "Every hand an item passed through, by year" },
  { sec: "Explore", id: "open-mood-board", ctx: true, icon: "palette", label: "Mood board", desc: "Pictures, lines, colours and a song pinned to one entry" },
  { sec: "Explore", id: "open-continuity-desk", icon: "list-checks", label: "Continuity desk", desc: "Places where the world contradicts itself, with one-click fixes" },
  { sec: "People & factions", id: "board-from-entry", ctx: true, icon: "layout-dashboard", label: "Board from relations", desc: "An editable canvas of who this entry is tied to" },
  { sec: "People & factions", id: "board-from-family", ctx: true, icon: "workflow", label: "Board from family", desc: "An editable canvas of the family, by generation" },
  { sec: "People & factions", id: "open-faction-chart", alt: "open-faction-chart-side", icon: "git-fork", label: "Faction chart", desc: "A chain of command, as a pyramid" },
  { sec: "Explore", id: "open-timeline", icon: "gantt-chart", label: "Timeline", desc: "Every dated entry on one chart" },
  { sec: "Explore", id: "open-calendar", icon: "calendar-range", label: "Calendar", desc: "Browse birthdays and events by month" },
  { sec: "Explore", id: "open-location-tree", icon: "map", label: "Location tree", desc: "Places nested by what they belong to, with people" },
  { sec: "Explore", id: "open-story-threads", icon: "milestone", label: "Story Threads", desc: "Causes, cast, places and consequences of an event" },
  { sec: "Explore", id: "open-plot-planner", icon: "route", label: "Chronicle Planner", desc: "Connect events, people, and possibilities across periods of history" },
  { sec: "Explore", id: "open-living-atlas", icon: "map-pin", label: "Living Atlas", desc: "Maps, and the lore behind each place" },
  { sec: "People & factions", id: "open-diplomacy-web", icon: "swords", label: "Diplomacy web", desc: "How the factions stand to each other" },
  { sec: "People & factions", id: "open-character-diplomacy-history", ctx: true, icon: "history", label: "Faction history", desc: "Memberships, treaties and transfers for this character" },
  { sec: "Explore", id: "open-world-stats", icon: "bar-chart-3", label: "World statistics", desc: "Counts, completion and gaps" },
  { sec: "Explore", id: "open-dictionary", icon: "book-a", label: "Dictionary", desc: "Words of your invented languages" },
  { sec: "Radio", id: "toggle-radio", icon: "music", label: "Radio", desc: "Open or close the docked song player" },
  { sec: "Radio", id: "radio-previous", icon: "skip-back", label: "Previous song", desc: "" },
  { sec: "Radio", id: "radio-play-pause", icon: "play", label: "Play or pause", desc: "" },
  { sec: "Radio", id: "radio-next", icon: "skip-forward", label: "Next song", desc: "" },
  { sec: "Radio", id: "radio-shuffle-all", icon: "shuffle", label: "Play every song, shuffled", desc: "" },
  { sec: "Radio", id: "radio-open-in-spotify", icon: "external-link", label: "Open this song in Spotify", desc: "" },
  { sec: "Radio", id: "radio-connect", icon: "link", label: "Connect Spotify", desc: "Let the radio control your Spotify app", when: "disconnected" },
  { sec: "Radio", id: "radio-disconnect", icon: "unlink", label: "Disconnect Spotify", desc: "Stop the radio controlling your Spotify app", when: "connected" },
  { sec: "Tools", id: "open-session-review", icon: "mic", label: "Session review", desc: "Read what a session recording proposes, and write the accepted changes" },
  { sec: "Tools", id: "transcribe-recording", icon: "file-audio", label: "Transcribe a recording…", desc: "Turn a recording into the session transcript note, on this computer" },
  { sec: "Tools", id: "wanted-entries", icon: "file-plus", label: "Write the missing names", desc: "Names that are linked but have no note yet, ready to write" },
  { sec: "Tools", id: "review-alliance-migration", icon: "git-merge", label: "Review alliance migration", desc: "Preview temporary factions for older character alliances" },
  { sec: "Tools", id: "tidy-ties-all", icon: "link-2", label: "Tidy family links", desc: "Move dates and adopted/step/foster words out of the links, so Obsidian can open them" },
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
  { sec: "Set up", id: "toggle-look", icon: "paintbrush", label: "Switch the look on or off", desc: "Use the Lorebook look or your Obsidian theme" },
  { sec: "Set up", id: "cycle-styling", icon: "layers", label: "Switch styling", desc: "Obsidian, Lorebook classic or Lorebook v2" },
  { sec: "Set up", id: "cycle-v2-look", icon: "palette", label: "Switch the v2 look", desc: "Chronicle, Atlas or Museum" },
  { sec: "Set up", id: "session-llm-test", icon: "plug-zap", label: "Check the session LLM endpoint", desc: "Sends a one-word test to the model that processes sessions" },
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
      el.addClass("azur-hub", "azur-dialog");
      const entry = openEntry();
      const head = el.createDiv({ cls: "azur-hub-head" });
      head.createEl("h2", { cls: "azur-hub-title", text: "Lorebook" });
      if (entry) head.createSpan({ cls: "azur-hub-context", text: entry.file.basename });
      head.createSpan({
        cls: "azur-hub-privacy",
        text: AZUR_PRIVACY.viewer ? "Viewing as " + AZUR_PRIVACY.viewer : "Privacy off",
      });

      const searchRow = el.createDiv({ cls: "azur-hub-search-row" });
      obsidian.setIcon(searchRow.createSpan({ cls: "azur-hub-icon", attr: { "aria-hidden": "true" } }), "search");
      const search = searchRow.createEl("input", {
        cls: "azur-hub-search", type: "text",
        attr: { placeholder: "Search actions…", "aria-label": "Search Lorebook actions" },
      });
      const clear = searchRow.createEl("button", { cls: "azur-hub-icon-button", attr: { type: "button", "aria-label": "Clear search", title: "Clear search" } });
      obsidian.setIcon(clear, "x");
      const layout = el.createDiv({ cls: "azur-hub-layout" });
      const nav = layout.createEl("nav", { cls: "azur-hub-nav", attr: { "aria-label": "Action categories" } });
      const panel = layout.createDiv({ cls: "azur-hub-panel" });
      const results = el.createDiv({ cls: "azur-hub-results", attr: { role: "region", "aria-label": "Search results" } });
      const hint = el.createDiv({ cls: "azur-hub-hint" });

      const spotifyOnline = connected();
      const actions = [];
      for (const item of LOREBOOK_HUB_ITEMS) {
        if (item.entryOnly && !entry) continue;
        if (item.when && (item.when === "connected") !== spotifyOnline) continue;
        const cmd = plugin.hubCommands.get(item.id);
        if (!cmd) continue;
        // A command that needs a matching note stays listed while none is open, greyed, so it can be found and says what it needs.
        const blocked = !usable(cmd);
        if (blocked && !item.ctx) continue;
        const section = entry && item.ctx ? "This note" : item.sec;
        actions.push({ ...item, cmd, section, blocked });
        const alternate = plugin.hubCommands.get(item.alt);
        if (alternate && usable(alternate)) {
          actions.push({
            id: item.alt, cmd: alternate, section, icon: item.icon,
            label: item.label + " in side panel", desc: "Open beside the current note", side: true,
          });
        }
      }

      const actionButton = (parent, action, { named = true, searchResult = false, active } = {}) => {
        const button = parent.createEl("button", {
          cls: "azur-hub-item" + (named ? "" : " azur-hub-icon-button" + (action.side ? " azur-hub-side-action" : "")),
          attr: { type: "button", title: action.label, "aria-label": action.label },
        });
        const icon = button.createSpan({ cls: "azur-hub-icon", attr: { "aria-hidden": "true" } });
        obsidian.setIcon(icon, action.icon);
        if (action.side && !named) obsidian.setIcon(icon.createSpan({ cls: "azur-hub-side-marker" }), "panel-right");
        if (named && document.documentElement.classList.contains("lorebook-v2") && action.desc && !searchResult) {
          // Lorebook v2 only: the name with its one-line description under it, as a card.
          const words = button.createSpan({ cls: "azur-hub-words" });
          words.createSpan({ cls: "azur-hub-label", text: action.label });
          words.createSpan({ cls: "azur-hub-desc", text: action.desc });
        } else if (named) button.createSpan({ cls: "azur-hub-label", text: action.label });
        if (searchResult) button.createSpan({ cls: "azur-hub-meta", text: action.section });
        if (active !== undefined) button.setAttribute("aria-pressed", String(active));
        const explain = () => hint.setText((action.desc ? action.label + " · " + action.desc : action.label) + (action.blocked ? " (open a matching note first)" : ""));
        if (action.blocked) { button.addClass("is-blocked"); button.setAttribute("aria-disabled", "true"); }
        button.addEventListener("mouseenter", explain);
        button.addEventListener("focus", explain);
        button.addEventListener("mouseleave", () => {
          if (button.ownerDocument.activeElement !== button) hint.setText("");
        });
        button.addEventListener("blur", () => hint.setText(""));
        button.addEventListener("click", () => {
          if (action.blocked) { explain(); new obsidian.Notice(action.label + ": open a note it applies to first (for example a character, an item or another entry)."); return; }
          this.close();
          setTimeout(() => run(action.cmd), 40);
        });
        return button;
      };

      const quick = LOREBOOK_QUICK_ACTIONS.map((id) => actions.find((action) => action.id === id)).filter(Boolean);
      const categories = new Map();
      if (quick.length) categories.set("Quick actions", quick);
      for (const section of LOREBOOK_HUB_SECTIONS) {
        const group = actions.filter((action) => action.section === section);
        if (group.length) categories.set(section, group);
      }
      const categoryButtons = new Map();
      const select = (section) => {
        for (const [name, button] of categoryButtons) button.setAttribute("aria-pressed", String(name === section));
        panel.empty();
        panel.scrollTop = 0;
        hint.setText("");
        const group = categories.get(section) || [];
        const list = panel.createDiv({ cls: "azur-hub-actions" });
        for (const action of group) {
          if (action.vis || action.side) continue;
          const row = list.createDiv({ cls: "azur-hub-action-row" });
          actionButton(row, action);
          const alternate = group.find((candidate) => candidate.id === action.alt);
          if (alternate) actionButton(row, alternate, { named: false });
        }
        const visibility = group.filter((action) => action.vis);
        if (visibility.length) {
          const audience = entry.fm.visible_to;
          const names = (Array.isArray(audience) ? audience : [audience]).map((name) => String(name ?? "").trim()).filter(Boolean);
          const current = Array.isArray(audience) && !names.length ? "private"
            : !names.length || (names.length === 1 && /^everyone$/i.test(names[0])) ? "public" : "show";
          const row = panel.createDiv({ cls: "azur-hub-audience" });
          row.createDiv({ cls: "azur-hub-meta", text: "Visible to " + (current === "private" ? "the author" : current === "public" ? "everyone" : names.join(", ")) });
          const controls = row.createDiv({ cls: "azur-hub-shortcuts", attr: { role: "group", "aria-label": "Change note visibility" } });
          const labels = { private: "Only me", public: "Everyone", show: "Choose audience…" };
          for (const action of visibility) actionButton(controls, { ...action, label: labels[action.vis] }, { active: current === action.vis });
        }
        if (!group.length) panel.createDiv({ cls: "azur-hub-meta", text: "No Lorebook actions are available." });
      };
      for (const section of categories.keys()) {
        const button = nav.createEl("button", { text: section, attr: { type: "button" } });
        categoryButtons.set(section, button);
        button.addEventListener("click", () => select(section));
      }
      select(categories.keys().next().value);

      const updateSearch = () => {
        const query = search.value.trim().toLowerCase();
        clear.hidden = !search.value;
        layout.hidden = Boolean(query);
        results.hidden = !query;
        results.empty();
        results.scrollTop = 0;
        hint.setText("");
        if (!query) return;
        const words = query.split(/\s+/);
        const matches = actions.map((action) => {
          const label = action.label.toLowerCase();
          const text = [label, action.desc, action.section, action.sec].join(" ").toLowerCase();
          const rank = label === query ? 0 : label.startsWith(query) ? 1 : words.every((word) => label.includes(word)) ? 2 : 3;
          return { action, rank, matches: words.every((word) => text.includes(word)) };
        }).filter((result) => result.matches).sort((a, b) => a.rank - b.rank);
        for (const { action } of matches) actionButton(results, action, { searchResult: true });
        if (!matches.length) results.createDiv({ cls: "azur-hub-empty", text: "No matching actions.", attr: { role: "status" } });
      };
      search.addEventListener("input", updateSearch);
      const resetSearch = () => {
        search.value = "";
        updateSearch();
        search.focus();
      };
      clear.addEventListener("click", resetSearch);
      updateSearch();

      el.addEventListener("keydown", (ev) => {
        if (ev.isComposing) return;
        if (ev.key === "Escape" && search.value) {
          ev.preventDefault();
          ev.stopPropagation();
          resetSearch();
          return;
        }
        const buttons = [...(layout.hidden ? results : panel).querySelectorAll("button")];
        if (ev.key === "Enter" && ev.target === search) {
          ev.preventDefault();
          if (layout.hidden) buttons[0]?.click();
          return;
        }
        if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
        const index = buttons.indexOf(ev.target);
        if (ev.target !== search && index < 0) return;
        const next = ev.target === search && ev.key === "ArrowUp" ? buttons.at(-1)
          : [search, ...buttons][index + 1 + (ev.key === "ArrowDown" ? 1 : -1)];
        if (next) {
          ev.preventDefault();
          next.focus();
        }
      });
      search.focus();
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
  const viewActions = new Map();
  const editLabel = "Edit this note";
  const syncYears = () => {
    for (const { yearInput } of viewActions.values()) yearInput.value = plugin.worldYear ?? "";
  };
  function ensureActions() {
    try {
      const closedViews = new Set(viewActions.keys());
      app.workspace.iterateAllLeaves((leaf) => {
        const view = leaf.view;
        if (typeof view?.addAction !== "function") return;
        const type = view.getViewType();
        if (type !== "markdown" && !type.startsWith("azur-")) return;
        closedViews.delete(view);
        let actions = viewActions.get(view);
        if (!actions) {
          const menu = view.addAction("library", "Lorebook menu", open);
          const yearControl = menu.ownerDocument.createElement("label");
          yearControl.className = "azur-world-year";
          const label = yearControl.createSpan({ text: "Date" });
          label.setAttribute("aria-hidden", "true");
          const yearInput = yearControl.createEl("input", { type: "text", attr: {
            placeholder: "All", "aria-label": "Lorebook date", spellcheck: "false",
            title: `Use ${LORE_DATE_FORMAT}. Clear to use each view's own filters.`,
          } });
          yearInput.value = plugin.worldYear ?? "";
          const commit = () => {
            const date = azurDateFilterValue(yearInput.value);
            if (date === undefined) new obsidian.Notice(`Use a valid date in ${LORE_DATE_FORMAT} format.`);
            else plugin.setWorldYear(date);
            yearInput.value = plugin.worldYear ?? "";
          };
          yearInput.addEventListener("change", commit);
          yearInput.addEventListener("keydown", (event) => {
            if (event.key === "Enter") { event.preventDefault(); commit(); }
            else if (event.key === "Escape") { event.preventDefault(); yearInput.value = plugin.worldYear ?? ""; }
          });
          menu.before(yearControl);
          actions = { menu, yearControl, yearInput, edit: null };
          viewActions.set(view, actions);
        }
        if (type !== "markdown" || !plugin.azurEntryForm?.canEdit(view.file)) {
          actions.edit?.remove();
          actions.edit = null;
          return;
        }
        if (actions.edit) return;
        const edit = view.addAction("pencil", editLabel, () => {
          const file = view.file;
          const form = plugin.azurEntryForm;
          if (!form?.canEdit(file)) return;
          form.edit(file).catch((error) => new obsidian.Notice(`Could not open the entry editor: ${error.message}`));
        });
        edit.setAttribute("aria-label", editLabel);
        if (edit.tagName !== "BUTTON") {
          edit.setAttribute("role", "button");
          edit.tabIndex = 0;
          edit.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) edit.click();
          });
        }
        actions.menu?.before(edit);
        actions.edit = edit;
      });
      for (const view of closedViews) {
        const { menu, edit, yearControl } = viewActions.get(view);
        yearControl.remove();
        menu?.remove();
        edit?.remove();
        viewActions.delete(view);
      }
    } catch (e) {
      console.error("Lorebook: note toolbar failed", e);
    }
  }
  plugin.registerEvent(app.workspace.on("layout-change", ensureActions));
  plugin.registerEvent(app.workspace.on("lorebook:year-change", syncYears));
  plugin.registerEvent(app.workspace.on("active-leaf-change", ensureActions));
  plugin.registerEvent(app.workspace.on("file-open", ensureActions));
  plugin.registerEvent(app.metadataCache.on("changed", ensureActions));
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
    for (const { menu, edit, yearControl } of viewActions.values()) {
      yearControl.remove();
      menu?.remove();
      edit?.remove();
    }
    viewActions.clear();
    status.remove();
  });
}

module.exports = {
  azurHub,
  azurHubSetup,
};

"use strict";

const { azurCalendar } = require("./calendar");
const { CFG, LOREBOOK_DEFAULT_MONTHS, LOREBOOK_DEFAULT_SETTINGS, lbCleanRelations, lbSplitList } = require("./config");
const { setCoverSync } = require("./cover");
const { AZUR_DEFAULT_SCHEMA } = require("./entry-schema");
const { Notice } = require("obsidian");
const { azurGroupsText, azurParseGroups, azurViewer } = require("./privacy-model");
const { azurSetupVault } = require("./vault-setup");
const llmEndpoint = require("./llm-endpoint").helpers;
const { testConnection: llmTestConnection } = require("./llm-endpoint");
const transcribeUi = require("./transcribe-ui");

const AZUR_THEME_COLOURS = {
  paperLight: "#f2ece0",
  paperDark: "#16110c",
  accentLight: "#a02616",
  accentDark: "#e0654a"
};

// Each colour gets its own body class so a mode without a custom value
// keeps the theme's own rule for that mode.
const AZUR_COLOUR_KEYS = [
  { key: "paperLight", cls: "azur-custom-paper-light", prop: "--az-cp-light" },
  { key: "paperDark", cls: "azur-custom-paper-dark", prop: "--az-cp-dark" },
  { key: "accentLight", cls: "azur-custom-accent-light", prop: "--az-ca-light" },
  { key: "accentDark", cls: "azur-custom-accent-dark", prop: "--az-ca-dark" }
];

function azurIsHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

const AZUR_PRESETS = {
  azur: { name: "Azur vellum (default)", desc: "Ivory vellum and cinnabar ink.", ...AZUR_THEME_COLOURS },
  birch: { name: "Birch bark", desc: "Cool grey paper, teal ink. Calm and modern.", paperLight: "#e8e5dc", paperDark: "#15181a", accentLight: "#1f5f66", accentDark: "#6fc0c8" },
  lapis: { name: "Lapis", desc: "Pale blue paper with lapis lazuli and gold.", paperLight: "#e1e6ee", paperDark: "#0f1521", accentLight: "#274b87", accentDark: "#8fb0ec" },
  cloister: { name: "Cloister", desc: "Sage paper, verdigris green.", paperLight: "#dde5d0", paperDark: "#0f1612", accentLight: "#2f5f3f", accentDark: "#7dc29a" },
  madder: { name: "Madder rose", desc: "Blush paper, madder red.", paperLight: "#efdcd2", paperDark: "#1a1013", accentLight: "#8f3247", accentDark: "#e8909f" },
  ink: { name: "Ink and silver", desc: "Neutral paper and near-black ink. No colour at all.", paperLight: "#e7e5e0", paperDark: "#121214", accentLight: "#2b2b30", accentDark: "#d0d0d6" },
  ember: { name: "Ember", desc: "Warm charcoal in the dark, burnt orange accent.", paperLight: "#ead9c2", paperDark: "#1a1410", accentLight: "#b4561a", accentDark: "#f0904a" },
  cyberpunk: { name: "Cyberpunk", desc: "A full interface reskin with angular panels, terminal typography, and cyan and magenta accents.", paperLight: "#eef3fa", paperDark: "#0b0e18", accentLight: "#8b165e", accentDark: "#ff72c6" },
};

// Lorebook v2: one structural stylesheet, three looks. Each look is a body class (lb2-<id>) that supplies the pigments,
// typefaces and edge treatment; the layout is shared, so every view looks like the same book. The swatches are
// paper, accent and second accent, light mode then dark mode, for the picker in the settings.
const LB2_LOOKS = {
  chronicle: { name: "Chronicle", desc: "A living chronicle: vellum, cinnabar rubrics, ochre rules and Church Slavonic section numerals, set in Monomakh and Alegreya.", swatch: ["#f2ece0", "#a02616", "#805818", "#16110c", "#e0654a", "#d4a94a"] },
  atlas: { name: "Atlas", desc: "A surveyed atlas: warm chart paper under a faint survey grid, blue ink, burnt-sienna marks, section signs and round portraits like map medallions.", swatch: ["#efe6cf", "#2b5d7d", "#9a461f", "#101a22", "#7fb4d4", "#e08a58"] },
  museum: { name: "Museum", desc: "A gallery wall: white space, a light serif for titles, small capital labels and one red. Nothing decorative; the pictures do the work.", swatch: ["#fafaf7", "#b3261e", "#0f0f0f", "#0d0d0d", "#e76259", "#f2f2ee"] }
};

function azurColours(plugin) {
  const workspace = plugin.app.workspace;
  const documents = new Set([document]);
  const applyTo = (doc) => {
    const body = doc.body;
    const settings = plugin.settings || {};
    // A preset theme is a body class; the default look has none.
    // Switching the look off adds a class to <html>; the stylesheet then stops applying the look.
    const lookOn = settings.lookEnabled !== false;
    // Keep the class used by older Azur stylesheets for the same setting.
    body.classList.toggle("azur-lp-no-float", settings.livePreviewCover === false);
    doc.documentElement.classList.toggle("lorebook-plain", !lookOn);
    // Lorebook v2 is a second look layered over the same views. The classic presets and the colour pickers belong to
    // the classic look, so they stand down while v2 is on.
    const v2 = lookOn && settings.stylingVersion === "v2";
    const v2Look = Object.hasOwn(LB2_LOOKS, settings.v2Look) ? settings.v2Look : "chronicle";
    doc.documentElement.classList.toggle("lorebook-v2", v2);
    for (const id of Object.keys(LB2_LOOKS)) body.classList.toggle("lb2-" + id, v2 && id === v2Look);
    body.classList.toggle("lb2-still", v2 && settings.v2Motion === false);
    body.classList.toggle("lb2-ornaments", v2 && settings.v2Ornaments !== false);
    const preset = settings.themePreset;
    const chosen = lookOn && !v2 && typeof preset === "string" && preset !== "azur" && Object.hasOwn(AZUR_PRESETS, preset) ? preset : "";
    for (const id of Object.keys(AZUR_PRESETS)) body.classList.toggle("azur-theme-" + id, id === chosen);
    for (const { key, cls, prop } of AZUR_COLOUR_KEYS) {
      const value = settings[key];
      if (!v2 && azurIsHex(value)) {
        body.classList.add(cls);
        body.style.setProperty(prop, value);
      } else {
        body.classList.remove(cls);
        body.style.removeProperty(prop);
      }
    }
  };

  const apply = () => { documents.forEach(applyTo); if (plugin.azurCodexRefresh) plugin.azurCodexRefresh(); };
  plugin.applyColours = apply;
  apply();

  plugin.registerEvent(workspace.on("window-open", (_workspaceWindow, win) => {
    documents.add(win.document);
    applyTo(win.document);
  }));
  plugin.registerEvent(workspace.on("window-close", () => {
    for (const doc of documents) {
      if (doc !== document && (!doc.defaultView || doc.defaultView.closed)) documents.delete(doc);
    }
  }));
  workspace.onLayoutReady(() => {
    if (!documents.size) return;
    workspace.iterateAllLeaves((leaf) => {
      documents.add(leaf.containerEl.ownerDocument);
    });
    apply();
  });

  // The settings, menu, and palette share the same theme switch.
  plugin.setLook = async (on) => {
    plugin.settings.lookEnabled = !!on;
    await plugin.saveSettings();
    apply();
  };
  // "native" follows the Obsidian theme, "classic" is the original Lorebook look and its presets, "v2" is the redesign.
  plugin.stylingMode = () => plugin.settings.lookEnabled === false ? "native" : plugin.settings.stylingVersion === "v2" ? "v2" : "classic";
  plugin.setStyling = async (mode) => {
    plugin.settings.lookEnabled = mode !== "native";
    if (mode !== "native") plugin.settings.stylingVersion = mode === "v2" ? "v2" : "classic";
    await plugin.saveSettings();
    apply();
  };
  plugin.setV2Look = async (id) => {
    if (!Object.hasOwn(LB2_LOOKS, id)) return;
    plugin.settings.v2Look = id;
    await plugin.saveSettings();
    apply();
  };
  plugin.addCommand({
    id: "cycle-styling",
    name: "Switch styling: Obsidian, Lorebook classic, Lorebook v2",
    callback: async () => {
      const order = ["native", "classic", "v2"];
      const next = order[(order.indexOf(plugin.stylingMode()) + 1) % order.length];
      await plugin.setStyling(next);
      new Notice(next === "native" ? "Lorebook is using your Obsidian theme." : next === "v2" ? "Lorebook v2 styling is on." : "The classic Lorebook look is on.");
    }
  });
  plugin.addCommand({
    id: "cycle-v2-look",
    name: "Switch the v2 look: Chronicle, Atlas, Museum",
    callback: async () => {
      const ids = Object.keys(LB2_LOOKS);
      const now = Object.hasOwn(LB2_LOOKS, plugin.settings.v2Look) ? plugin.settings.v2Look : "chronicle";
      const next = ids[(ids.indexOf(now) + 1) % ids.length];
      await plugin.setV2Look(next);
      new Notice("Lorebook v2 look: " + LB2_LOOKS[next].name + (plugin.stylingMode() === "v2" ? "." : ". Turn on v2 styling in the settings to see it."));
    }
  });
  plugin.addCommand({
    id: "toggle-look",
    name: "Switch the Lorebook look on or off",
    callback: async () => {
      const on = plugin.settings.lookEnabled === false;
      await plugin.setLook(on);
      new Notice(on ? "The Lorebook look is on." : "Lorebook is using your Obsidian theme.");
    }
  });

  plugin.register(() => {
    for (const doc of documents) {
      doc.documentElement.classList.remove("lorebook-plain", "lorebook-v2");
      doc.body.classList.remove("azur-lp-no-float", "lb2-still", "lb2-ornaments");
      for (const id of Object.keys(LB2_LOOKS)) doc.body.classList.remove("lb2-" + id);
      for (const { cls, prop } of AZUR_COLOUR_KEYS) {
        doc.body.classList.remove(cls);
        doc.body.style.removeProperty(prop);
      }
      for (const id of Object.keys(AZUR_PRESETS)) doc.body.classList.remove("azur-theme-" + id);
    }
    documents.clear();
  });
}

function azurMakeSettingTab(plugin) {
  const obsidian = require("obsidian");

  const COLOUR_ROWS = [
    { key: "paperLight", name: "Paper, light mode" },
    { key: "paperDark", name: "Paper, dark mode" },
    { key: "accentLight", name: "Accent, light mode" },
    { key: "accentDark", name: "Accent, dark mode" }
  ];

  const TOGGLES = [
    { key: "storyThreads", name: "Story Threads", desc: "Causes, consequences, participants and places behind an event." },
    { key: "plotPlanner", name: "Chronicle Planner", desc: "Plan events, arcs, and possibilities across periods of world history." },
    { key: "livingAtlas", name: "Living Atlas", desc: "Offline maps with location pins and linked lore." },
    { key: "worldGraph", name: "World graph", desc: "The whole world as a network of portraits, with filters, hover dossiers and chains between two entries." },
    { key: "hoverCard", name: "Entry hover card", desc: "Hover a link to an entry for a small card with its portrait, summary and ties. Hold Ctrl (Cmd) for Obsidian's full page preview." },
    { key: "familyTree", name: "Family tree", desc: "Parents, children and partners of an entry, drawn as a tree." },
    { key: "locationTree", name: "Location tree", desc: "Places nested by what they belong to, with the people in each." },
    { key: "worldStats", name: "World statistics", desc: "Counts, completion and gaps of the whole world: words, ties, unfinished entries, missing summaries and covers." },
    { key: "dictionary", name: "Dictionary", desc: "A dictionary for invented languages: words show their definition on hover in Reading view, a Dictionary tab lists them in the order of the alphabet, and a selected word can be looked up or added." },
    { key: "manuscripts", name: "Manuscripts", desc: "Chapter notes compiled into one book, as a Markdown note, a print-ready HTML file or an EPUB, with a contents page, drop caps and scene breaks." },
    { key: "factionChart", name: "Faction chart", desc: "A chain-of-command pyramid built from a faction's Ranks table." },
    { key: "timeline", name: "In-world timeline", desc: "A chronological chart of every entry with a start date." },
    { key: "mentions", name: "Mentions as you type", desc: "Offers a link when you type the name of an entry. Nothing changes until you accept." },
    { key: "relations", name: "Relations wheel", desc: "A radial diagram of how an entry relates to the others. Open it from the command palette." },
    { key: "spotifyCards", name: "Spotify cards", desc: "Replaces embedded Spotify players with a light card. The player loads when you press Play." },
    { key: "livePreviewCover", name: "Align the cover right in Live Preview", desc: "Places portrait and square covers on the right of their own line. Turn it off to centre them.", live: true },
    { key: "foldProperties", name: "Fold Properties when a note opens" },
    { key: "foldTies", name: "Start the Ties panel folded" },
    { key: "contents", name: "Contents list" },
    { key: "explorerMarks", name: "File explorer marks", desc: "Shows folder icons, category initials on notes, and marks for maps, images and other attachments." },
    { key: "worldDates", name: "In-world dates beside start and end" },
    { key: "coverShape", name: "Detect cover picture shape" },
    { key: "ties", name: "Ties panel" }
  ];

  class LorebookSettingTab extends obsidian.PluginSettingTab {
    constructor(app, pluginRef) {
      super(app, pluginRef);
    }

    display() {
      const containerEl = this.containerEl;
      containerEl.empty();
      containerEl.addClass("azur-settings");
      const openSections = this.openSections ??= new Set(["Theme"]);
      if (plugin.settingsSectionRequest) { openSections.add(plugin.settingsSectionRequest); plugin.settingsSectionRequest = null; }
      const section = (name) => {
        const group = containerEl.createEl("details", { cls: "azur-settings-section" });
        group.open = openSections.has(name);
        group.createEl("summary", { text: name });
        group.addEventListener("toggle", () => {
          if (group.open) openSections.add(name);
          else openSections.delete(name);
        });
        return group.createDiv({ cls: "azur-settings-fields" });
      };

      // Theme presets
      const themeFields = section("Theme");
      const mode = plugin.stylingMode();
      const lookOn = mode !== "native";
      const v2On = mode === "v2";
      new obsidian.Setting(themeFields)
        .setName("Styling")
        .setDesc("Obsidian uses your own theme and leaves the plugin's panels plain. Classic is the original Lorebook look with its presets. Version 2 is the redesign: one design language across notes, trees, the graph, the timeline and every tool, in the look you choose below. Your choices for each are kept when you switch.")
        .addDropdown((dd) => {
          dd.addOption("native", "Obsidian (your theme)");
          dd.addOption("classic", "Lorebook classic");
          dd.addOption("v2", "Lorebook v2");
          dd.setValue(mode).onChange(async (value) => {
            await plugin.setStyling(value);
            this.display();
          });
        });
      if (v2On) {
        const lookNow = Object.hasOwn(LB2_LOOKS, plugin.settings.v2Look) ? plugin.settings.v2Look : "chronicle";
        const v2Setting = new obsidian.Setting(themeFields)
          .setName("v2 look")
          .setDesc(LB2_LOOKS[lookNow].desc)
          .addDropdown((dd) => {
            for (const id of Object.keys(LB2_LOOKS)) dd.addOption(id, LB2_LOOKS[id].name);
            dd.setValue(lookNow).onChange(async (value) => {
              await plugin.setV2Look(value);
              this.display();
            });
          });
        const chips = v2Setting.descEl.createDiv({ cls: "azur-preset-swatches" });
        for (const id of Object.keys(LB2_LOOKS)) {
          const look = LB2_LOOKS[id];
          const chip = chips.createEl("button", { cls: "azur-preset-chip" + (id === lookNow ? " is-on" : "") });
          chip.type = "button";
          chip.setAttribute("aria-label", look.name);
          chip.setAttribute("aria-pressed", String(id === lookNow));
          chip.setAttribute("title", look.name);
          for (const c of look.swatch) chip.createSpan({ cls: "azur-preset-swatch" }).style.background = c;
          chip.addEventListener("click", async () => {
            await plugin.setV2Look(id);
            this.display();
          });
        }
        new obsidian.Setting(themeFields)
          .setName("Ornaments")
          .setDesc("Section numerals before each heading: Church Slavonic letters, section signs or two-digit numbers, by look. Turn off for plain headings.")
          .addToggle((t) => t.setValue(plugin.settings.v2Ornaments !== false).onChange(async (value) => {
            plugin.settings.v2Ornaments = value;
            await plugin.saveSettings();
            plugin.applyColours();
          }));
        new obsidian.Setting(themeFields)
          .setName("Motion")
          .setDesc("Views rise into place and hovers glide. Always off when your system asks for reduced motion.")
          .addToggle((t) => t.setValue(plugin.settings.v2Motion !== false).onChange(async (value) => {
            plugin.settings.v2Motion = value;
            await plugin.saveSettings();
            plugin.applyColours();
          }));
        new obsidian.Setting(themeFields)
          .setName("Affiliations under the title")
          .setDesc("The line such as \"Observer of the Church of Vale\" and the faction seals under a character's title. A note can override this with the property show_affiliations: false (or true).")
          .addToggle((t) => t.setValue(plugin.settings.codexAffiliations !== false).onChange(async (value) => {
            plugin.settings.codexAffiliations = value;
            await plugin.saveSettings();
            plugin.applyColours();
          }));
      }
      const presetNow = Object.hasOwn(AZUR_PRESETS, plugin.settings.themePreset) ? plugin.settings.themePreset : "azur";
      if (lookOn && !v2On) {
      const themeSetting = new obsidian.Setting(themeFields)
        .setName("Look")
        .setDesc(AZUR_PRESETS[presetNow].desc)
        .addDropdown((dd) => {
          for (const id of Object.keys(AZUR_PRESETS)) dd.addOption(id, AZUR_PRESETS[id].name);
          dd.setValue(presetNow).onChange(async (value) => {
            plugin.settings.themePreset = value;
            await plugin.saveSettings();
            plugin.applyColours();
            this.display();
          });
        });
      // a row of swatches: paper and accent, light mode then dark mode
      const swatches = themeSetting.descEl.createDiv({ cls: "azur-preset-swatches" });
      for (const id of Object.keys(AZUR_PRESETS)) {
        const p = AZUR_PRESETS[id];
        const chip = swatches.createEl("button", { cls: "azur-preset-chip" + (id === presetNow ? " is-on" : "") });
        chip.setAttribute("aria-label", p.name);
        chip.setAttribute("aria-pressed", String(id === presetNow));
        chip.setAttribute("title", p.name);
        chip.type = "button";
        for (const c of [p.paperLight, p.accentLight, p.paperDark, p.accentDark]) {
          chip.createSpan({ cls: "azur-preset-swatch" }).style.background = c;
        }
        chip.addEventListener("click", async () => {
          plugin.settings.themePreset = id;
          await plugin.saveSettings();
          plugin.applyColours();
          this.display();
        });
      }
      }

      if (lookOn && !v2On) {
      // Colours
      const coloursFields = section("Colours");

      for (const row of COLOUR_ROWS) {
        const saved = plugin.settings[row.key];
        const preset = AZUR_PRESETS[presetNow];
        const current = azurIsHex(saved) ? saved : (preset && preset[row.key]) || AZUR_THEME_COLOURS[row.key];

        new obsidian.Setting(coloursFields)
          .setName(presetNow === "cyberpunk" ? row.name.replace("Paper", "Background") : row.name)
          .setDesc("Pick a colour or reset to the selected look’s default.")
          .addColorPicker((picker) =>
            picker.setValue(current).onChange(async (value) => {
              plugin.settings[row.key] = value;
              await plugin.saveSettings();
              plugin.applyColours();
            })
          )
          .addButton((button) =>
            button.setButtonText("Reset").onClick(async () => {
              plugin.settings[row.key] = "";
              await plugin.saveSettings();
              plugin.applyColours();
              this.display();
            })
          );
      }
      }

      // Features
      const featuresFields = section("Features");

      for (const toggle of TOGGLES) {
        const setting = new obsidian.Setting(featuresFields).setName(toggle.name);
        if (toggle.desc) setting.setDesc(toggle.desc);
        setting.addToggle((t) =>
          t.setValue(plugin.settings[toggle.key] !== false).onChange(async (value) => {
            plugin.settings[toggle.key] = value;
            await plugin.saveSettings();
            if (toggle.live) plugin.applyColours();
            else new obsidian.Notice("Reload Obsidian to apply");
          })
        );
      }

      new obsidian.Setting(featuresFields)
        .setName("Link selection across views")
        .setDesc("Choosing a character in the Local graph, World graph, Family tree or Timeline brings the other open views to them, and so does opening their note. Each view also has a Linked button.")
        .addToggle((t) =>
          t.setValue(plugin.settings.linkViews !== false).onChange(async (value) => {
            if (plugin.sharedFocus) plugin.sharedFocus.setLinked(value);
            else { plugin.settings.linkViews = value; await plugin.saveSettings(); }
          })
        );

      new obsidian.Setting(featuresFields)
        .setName("Show every command in the command palette")
        .setDesc("Off by default: the palette lists the common actions, including Living Atlas. Everything else is in the Lorebook menu. Turn on to list every command and ribbon icon; reload to apply.")
        .addToggle((t) =>
          t.setValue(plugin.settings.allCommands === true).onChange(async (value) => {
            plugin.settings.allCommands = value;
            await plugin.saveSettings();
            new obsidian.Notice("Reload Obsidian to apply");
          })
        );

      // New entries
      const newentriesFields = section("New entries");

      if (!plugin.settings.entryFolders || typeof plugin.settings.entryFolders !== "object") {
        plugin.settings.entryFolders = { ...LOREBOOK_DEFAULT_SETTINGS.entryFolders };
      }

      // One folder per entry type of the guided form. Created when missing.
      const types = new Set([...Object.keys(AZUR_DEFAULT_SCHEMA.types), ...Object.keys(plugin.settings.schema?.types || {})]);
      for (const typeName of types) {
        new obsidian.Setting(newentriesFields)
          .setName(`Folder for ${typeName} entries`)
          .setDesc("Where the guided command saves new notes of this type. The folder is created if it does not exist.")
          .addText((text) =>
            text
              .setPlaceholder(LOREBOOK_DEFAULT_SETTINGS.entryFolders[typeName] || typeName)
              .setValue(plugin.settings.entryFolders[typeName] || "")
              .onChange(async (value) => {
                plugin.settings.entryFolders[typeName] = value;
                await plugin.saveSettings();
              })
          );
      }

      new obsidian.Setting(newentriesFields)
        .setName("Files folder")
        .setDesc("Pictures imported from your device go in an Images folder under this one, boards in Boards and folios in Folios.")
        .addText((text) =>
          text
            .setPlaceholder(LOREBOOK_DEFAULT_SETTINGS.imageFolder)
            .setValue(plugin.settings.imageFolder || "")
            .onChange(async (value) => {
              plugin.settings.imageFolder = value;
              await plugin.saveSettings();
            })
        );

      new obsidian.Setting(newentriesFields)
        .setName("Keep the cover picture in step with the property")
        .setDesc("When cover_image is set or changed, the picture under the note title is added or swapped to match. A note with no cover_image is left alone.")
        .addToggle((t) =>
          t.setValue(plugin.settings.coverSync !== false).onChange(async (value) => {
            plugin.settings.coverSync = value;
            setCoverSync(value);
            await plugin.saveSettings();
          })
        );

      new obsidian.Setting(newentriesFields)
        .setName("Custom entry templates")
        .setDesc("Choose the category, fields, folder and starter Markdown for a new kind of entry.")
        .addButton((button) => button.setButtonText("Manage").onClick(() =>
          plugin.hubCommands.get("manage-entry-templates")?.callback()
        ));

      // World
      const worldFields = section("World");

      // A comma separated text field. A valid value is saved as you type; an invalid one is
      // not saved, and when you leave the field it is replaced by the last good value with a notice.
      const addListSetting = ({ key, name, desc, placeholder, problemFor }) => {
        new obsidian.Setting(worldFields).setName(name).setDesc(desc).addText((text) => {
          const shown = () => (plugin.settings[key] || []).join(", ");
          const problem = (raw) => (problemFor ? problemFor(lbSplitList(raw)) : "");
          text.setPlaceholder(placeholder).setValue(shown()).onChange(async (raw) => {
            if (problem(raw)) return;
            plugin.settings[key] = lbSplitList(raw);
            await plugin.saveSettings();
            plugin.applyConfig();
          });
          text.inputEl.addEventListener("blur", () => {
            const message = problem(text.getValue());
            if (!message) return;
            new obsidian.Notice(`${message} The previous value was kept.`);
            text.setValue(shown());
          });
        });
      };

      addListSetting({
        key: "entryTypes",
        name: "Entry types",
        desc: "Additional values of the type property that mark notes as entries. History and custom template types are included automatically.",
        placeholder: "Encyclopedia, Location, History",
        problemFor: (list) => (list.length ? "" : "Add at least one entry type."),
      });

      addListSetting({
        key: "excludedFolders",
        name: "Excluded folders",
        desc: "Notes in these folders are left out of the Ties panel and the audit, for example a folder of theme demos or templates. Separate with commas.",
        placeholder: "Templates, Drafts",
      });

      new obsidian.Setting(worldFields)
        .setName("Keep session recordings out of Hindsight")
        .setDesc("Session recordings and their transcripts are never sent. Lorebook keeps its session recordings folder out of the world, the player export and the audit through Excluded folders, and, while this is on, adds it to Hindsight's own list of excluded folders.")
        .addToggle((t) =>
          t.setValue(plugin.settings.keepSessionsOutOfHindsight !== false).onChange(async (value) => {
            plugin.settings.keepSessionsOutOfHindsight = value;
            await plugin.saveSettings();
          })
        );

      new obsidian.Setting(worldFields)
        .setName("World name")
        .setDesc("Optional. Added to the Record sentence for locations, as in \"X is a city location in <name>\". Run the refresh command to rewrite existing Record blocks.")
        .addText((text) =>
          text.setPlaceholder("Leave empty to omit").setValue(plugin.settings.worldName || "").onChange(async (value) => {
            plugin.settings.worldName = value;
            await plugin.saveSettings();
            plugin.applyConfig();
          })
        );

      new obsidian.Setting(worldFields)
        .setName("Use month names for in-world dates")
        .setDesc("Show full dates with the world's month names. Year-only dates show the year and its era when configured.")
        .addToggle((t) =>
          t.setValue(plugin.settings.monthsEnabled !== false).onChange(async (value) => {
            plugin.settings.monthsEnabled = value;
            await plugin.saveSettings();
            plugin.applyConfig();
          })
        );

      addListSetting({
        key: "months",
        name: "Month names",
        desc: "Exactly twelve names, from the first month to the last, separated by commas.",
        placeholder: LOREBOOK_DEFAULT_MONTHS.join(", "),
        problemFor: (list) => (list.length === 12 ? "" : `Month names need exactly 12 entries, but ${list.length} were given.`),
      });

      addListSetting({
        key: "dateKeys",
        name: "Date properties",
      desc: "Comma-separated properties that get in-world date text. Use YYYY or YYYY-MM-DD for their values.",
        placeholder: "start, end",
      });

      // Extra relation keys, as JSON.
      const relationsText = (value) =>
        value && Object.keys(value).length ? JSON.stringify(value, null, 2) : "";
      const parseRelations = (raw) => {
        const trimmed = String(raw || "").trim();
        if (!trimmed) return {};
        try { return lbCleanRelations(JSON.parse(trimmed)); } catch (e) { return null; }
      };
      new obsidian.Setting(worldFields)
        .setName("Extra relations")
        .setDesc("Add your own relation properties as a JSON object, from property name to the phrase used in the Record sentence, for example {\"patrons\": \"is supported by\"}. They also appear in the Ties panel. Leave empty for none.")
        .addTextArea((ta) => {
          ta.inputEl.rows = 5;
          ta.inputEl.style.width = "100%";
          ta.setPlaceholder("{\"patrons\": \"is supported by\"}").setValue(relationsText(plugin.settings.extraRelations));
          ta.onChange(async (raw) => {
            const parsed = parseRelations(raw);
            if (!parsed) return;
            plugin.settings.extraRelations = parsed;
            await plugin.saveSettings();
            plugin.applyConfig();
          });
          ta.inputEl.addEventListener("blur", () => {
            if (parseRelations(ta.getValue())) return;
            new obsidian.Notice("Extra relations must be a JSON object of text values. The previous value was kept.");
            ta.setValue(relationsText(plugin.settings.extraRelations));
          });
        });

      // Calendar: weekdays, days per month, a leap rule, eras. Every field is optional; empty = dates as they are today.
      const calendarFields = section("Calendar");
      calendarFields.createDiv({
        cls: "setting-item-description azur-cal-intro",
        text: "Optional. Give your world weekdays, month lengths, leap years and eras. Leave everything empty and dates look and behave exactly as before. A change applies at once; an entry that is not valid is not saved.",
      });
      const saveCalendar = async (patch) => {
        plugin.settings.calendar = azurCalendar.clean(Object.assign({}, plugin.settings.calendar, patch));
        await plugin.saveSettings();
        plugin.applyConfig();
      };
      // A short line under a setting's description, empty while the input is fine.
      const hintFor = (setting) => {
        const el = setting.descEl.createDiv({ cls: "azur-cal-hint" });
        return (message) => el.setText(message || "");
      };

      let firstWeekdayDropdown = null;
      const fillFirstWeekday = () => {
        const dd = firstWeekdayDropdown;
        if (!dd) return;
        const cal = plugin.settings.calendar;
        dd.selectEl.empty();
        if (!cal.weekdays.length) dd.addOption("0", "Add weekday names first");
        cal.weekdays.forEach((name, i) => dd.addOption(String(i), name));
        dd.setValue(String(cal.firstWeekday));
        dd.selectEl.disabled = !cal.weekdays.length;
      };

      const weekdaysSetting = new obsidian.Setting(calendarFields)
        .setName("Weekday names")
        .setDesc("Separated by commas, in order. Empty for no weekdays.");
      const weekdaysHint = hintFor(weekdaysSetting);
      weekdaysSetting.addText((text) => {
        text.setPlaceholder("Moonday, Fireday, Waterday, Windday, Earthday").setValue(azurCalendar.weekdaysText(plugin.settings.calendar)).onChange(async (raw) => {
          const parsed = azurCalendar.parseWeekdaysText(raw);
          weekdaysHint(parsed.problem);
          if (parsed.problem) return;
          await saveCalendar({ weekdays: parsed.value });
          fillFirstWeekday();
        });
        text.inputEl.addEventListener("blur", () => {
          text.setValue(azurCalendar.weekdaysText(plugin.settings.calendar));
          weekdaysHint("");
        });
      });

      new obsidian.Setting(calendarFields)
        .setName("First weekday")
        .setDesc("The weekday of day 1 of month 1 in year 1.")
        .addDropdown((dd) => {
          firstWeekdayDropdown = dd;
          fillFirstWeekday();
          dd.onChange(async (value) => {
            await saveCalendar({ firstWeekday: Number(value) });
          });
        });

      const monthDaysSetting = new obsidian.Setting(calendarFields)
        .setName("Days in each month")
        .setDesc("Twelve numbers, one per month, separated by commas. Empty for no limits: any day from 1 to 31 is accepted, and the date calculator counts 30 days to a month.");
      const monthDaysHint = hintFor(monthDaysSetting);
      monthDaysSetting.addText((text) => {
        text.setPlaceholder("30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35").setValue(azurCalendar.monthDaysText(plugin.settings.calendar)).onChange(async (raw) => {
          const parsed = azurCalendar.parseMonthDaysText(raw);
          monthDaysHint(parsed.problem);
          if (parsed.problem) return;
          await saveCalendar({ monthDays: parsed.value });
        });
        text.inputEl.addEventListener("blur", () => {
          text.setValue(azurCalendar.monthDaysText(plugin.settings.calendar));
          monthDaysHint("");
        });
      });

      const leapSetting = new obsidian.Setting(calendarFields)
        .setName("Leap years")
        .setDesc("Every N years (a year divisible by N, from year 1) the chosen month gets extra days. N = 0 for none.");
      const leapHint = hintFor(leapSetting);
      const leapDraft = Object.assign({}, plugin.settings.calendar.leap);
      const saveLeap = async () => {
        const checked = azurCalendar.checkLeap(leapDraft, plugin.settings.calendar.monthDays);
        leapHint(checked.problem);
        if (checked.problem) return;
        await saveCalendar({ leap: checked.value });
      };
      leapSetting.addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.style.width = "5em";
        text.inputEl.setAttribute("aria-label", "Every N years");
        text.setPlaceholder("every N").setValue(String(leapDraft.every)).onChange(async (raw) => {
          leapDraft.every = raw;
          await saveLeap();
        });
      });
      leapSetting.addDropdown((dd) => {
        dd.selectEl.setAttribute("aria-label", "Leap month");
        CFG.months.forEach((name, i) => dd.addOption(String(i + 1), name));
        dd.setValue(String(leapDraft.month));
        dd.onChange(async (value) => {
          leapDraft.month = value;
          await saveLeap();
        });
      });
      leapSetting.addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.style.width = "5em";
        text.inputEl.setAttribute("aria-label", "Extra days");
        text.setPlaceholder("days").setValue(String(leapDraft.extraDays)).onChange(async (raw) => {
          leapDraft.extraDays = raw;
          await saveLeap();
        });
      });

      const erasSetting = new obsidian.Setting(calendarFields)
        .setName("Eras")
        .setDesc("One per line: Name | short | start year. The short form labels the year (853 AS). The first year of an era is year 1 of it; a year before the first era shows as a plain number.");
      const erasHint = hintFor(erasSetting);
      erasSetting.addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = "100%";
        ta.setPlaceholder("Age of Sails | AS | 1\nAge of Ash | AA | 700").setValue(azurCalendar.erasText(plugin.settings.calendar));
        ta.onChange(async (raw) => {
          const parsed = azurCalendar.parseErasText(raw);
          erasHint(parsed.problem);
          if (parsed.problem) return;
          await saveCalendar({ eras: parsed.value });
        });
        ta.inputEl.addEventListener("blur", () => {
          if (!azurCalendar.parseErasText(ta.getValue()).problem) return;
          new obsidian.Notice("An era line is not valid. The previous eras were kept.");
          ta.setValue(azurCalendar.erasText(plugin.settings.calendar));
          erasHint("");
        });
      });

      // Privacy
      const privacyFields = section("Privacy");
      const privacyLine = privacyFields.createDiv({ cls: "azur-privacy-line" });
      const showPrivacy = () => {
        privacyLine.empty();
        privacyLine.toggleClass("is-off", !azurViewer());
        privacyLine.setText(azurViewer() ? "Privacy is on. Private notes of other people are hidden from you." : "Privacy is off: no name set on this device");
      };
      showPrivacy();
      new obsidian.Setting(privacyFields)
        .setName("Your name (this device only)")
        .setDesc("Each person sets their own name on their own device. It is kept on this device, not in the vault, so it never syncs. New notes get it as their author. Leave it empty to turn privacy off on this device: every note and secret is then visible. This is trust based: files can still be opened directly.")
        .addText((text) => {
          text.setPlaceholder("For example Nikita").setValue(azurViewer());
          const apply = () => {
            const v = text.getValue().trim();
            if (v === azurViewer()) return;
            plugin.setViewer(v);
            showPrivacy();
          };
          text.inputEl.addEventListener("change", apply);
          text.inputEl.addEventListener("blur", apply);
          text.inputEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter") apply(); });
        });
      new obsidian.Setting(privacyFields)
        .setName("Groups")
        .setDesc("Shared with everyone who uses this vault. One group per line, like Players: Alex, Mira. A note's visible_to property can name groups and people.")
        .addTextArea((ta) => {
          ta.inputEl.rows = 4;
          ta.inputEl.style.width = "100%";
          ta.setPlaceholder("Players: Alex, Mira\nCo-writers: Nikita, Sam").setValue(azurGroupsText(plugin.settings.groups));
          const apply = async () => {
            const parsed = azurParseGroups(ta.getValue());
            if (!parsed) {
              new obsidian.Notice("Groups need a name, a colon and a list of names on each line. The previous value was kept.");
              ta.setValue(azurGroupsText(plugin.settings.groups));
              return;
            }
            if (JSON.stringify(parsed) === JSON.stringify(plugin.settings.groups)) return;
            await plugin.setGroups(parsed);
          };
          ta.inputEl.addEventListener("change", apply);
          ta.inputEl.addEventListener("blur", apply);
        });
      new obsidian.Setting(privacyFields)
        .setName("Private properties")
        .setDesc("Properties that an export leaves out of every note, such as gm_notes. Separate with commas. Empty for none.")
        .addText((text) => text.setPlaceholder("gm_notes, plot_hooks").setValue((plugin.settings.privateProperties || []).join(", ")).onChange(async (raw) => {
          plugin.settings.privateProperties = lbSplitList(raw);
          await plugin.saveSettings();
        }));
      new obsidian.Setting(privacyFields)
        .setName("Export for a group")
        .setDesc("Makes a vault folder for your players, outside this vault, with only the notes they may see. Last folder: " + (plugin.settings.exportFolder || "none yet") + ".")
        .addButton((b) => b.setButtonText("Export…").onClick(() => plugin.hubCommands.get("export-for-group")?.callback()));

      // Session processing: the language model that reads session transcripts. Off until the user turns it on.
      const llmFields = section("Session processing");
      const llm = plugin.settings.sessionLlm;
      const llmUi = {};
      let llmResult = null;
      let llmTesting = false;
      let llmPreset = llmEndpoint.presetFor(llm);
      const llmSave = () => plugin.saveSettings().catch((e) => console.error("Lorebook: could not save the session endpoint settings", e));
      new obsidian.Setting(llmFields)
        .setName("Use an LLM to process session transcripts")
        .setDesc("Off by default. When on, the session processing that proposes changes from a transcript can send the transcript to the endpoint you set up here, and only to it. Nothing is sent while this is off or while the set-up below is incomplete.")
        .addToggle((t) => t.setValue(llm.enabled === true).onChange(async (value) => {
          llm.enabled = value;
          llmResult = null;
          llmDraw();
          await llmSave();
        }));
      new obsidian.Setting(llmFields)
        .setName("Endpoint")
        .setDesc("A preset fills the address and the kind of API. You can always edit the address by hand.")
        .addDropdown((dd) => {
          for (const p of llmEndpoint.PRESETS) dd.addOption(p.id, p.name);
          dd.setValue(llmPreset).onChange(async (value) => {
            llmPreset = value;
            llmEndpoint.applyPreset(llm, value);
            llmUi.url?.setValue(llm.baseUrl);
            llmResult = null;
            llmDraw();
            await llmSave();
          });
        });
      new obsidian.Setting(llmFields)
        .setName("Endpoint URL")
        .setDesc("The API address, for example http://localhost:1234/v1 for LM Studio. Changing the host clears your confirmation for a remote host.")
        .addText((text) => {
          llmUi.url = text;
          text.setPlaceholder("http://localhost:1234/v1").setValue(llm.baseUrl).onChange(async (value) => {
            llmEndpoint.setBaseUrl(llm, value);
            llmPreset = llmEndpoint.presetFor(llm) === "custom" ? (llmPreset === "openai" ? "openai" : "custom") : llmEndpoint.presetFor(llm);
            llmResult = null;
            llmDraw();
            await llmSave();
          });
        });
      new obsidian.Setting(llmFields)
        .setName("Model")
        .setDesc("The model name the server expects, for example the one loaded in LM Studio.")
        .addText((text) => text.setPlaceholder("model name").setValue(llm.model).onChange(async (value) => {
          llm.model = value.trim();
          llmResult = null;
          llmDraw();
          await llmSave();
        }));
      new obsidian.Setting(llmFields)
        .setName("API key")
        .setDesc("Kept in this device's own file, session-llm.json in the plugin folder, and never in the vault's data.json, so it does not sync to other devices. Leave it empty for a local server that needs no key.")
        .addText((text) => {
          text.inputEl.type = "password";
          text.inputEl.autocomplete = "off";
          text.setPlaceholder("Not needed for most local servers").setValue(plugin.settings.sessionLlmApiKey || "").onChange(async (value) => {
            plugin.settings.sessionLlmApiKey = value.trim();
            llmResult = null;
            llmDraw();
            await llmSave();
          });
        });
      const llmAdvanced = llmFields.createEl("details", { cls: "azur-llm-advanced" });
      llmAdvanced.createEl("summary", { text: "Advanced" });
      const llmNumber = (key, min, max, round) => (value) => {
        const n = Number(value);
        if (value.trim() === "" || !Number.isFinite(n)) return;
        llm[key] = round ? Math.round(Math.min(max, Math.max(min, n))) : Math.min(max, Math.max(min, n));
        llmSave();
      };
      const llmRow = new obsidian.Setting(llmAdvanced)
        .setName("Context size and temperature")
        .setDesc("How many tokens of a transcript to send in one request (left field), and how adventurous the model may be, 0 to 2 (right field). Lower temperatures are steadier.");
      llmRow.addText((text) => text.setPlaceholder("32000").setValue(String(llm.maxContextTokens)).onChange(llmNumber("maxContextTokens", 1000, 2000000, true)));
      llmRow.addText((text) => text.setPlaceholder("0.2").setValue(String(llm.temperature)).onChange(llmNumber("temperature", 0, 2, false)));
      const llmDynamic = llmFields.createDiv({ cls: "azur-llm-dynamic" });
      function llmDraw() {
        llmDynamic.empty();
        const status = llmEndpoint.pluginStatus(plugin);
        const line = llmDynamic.createDiv({ cls: "azur-llm-status" + (status.ready ? " is-ready" : status.host && status.local ? "" : status.host ? " is-remote" : ""), attr: { role: "status" } });
        line.setText(llmEndpoint.statusLine(status));
        if (llm.enabled && !status.ready) for (const problem of status.problems) llmDynamic.createDiv({ cls: "azur-llm-problem", text: problem });
        for (const warning of status.warnings) llmDynamic.createDiv({ cls: "azur-llm-problem", text: warning });
        if (status.host && !status.local) {
          new obsidian.Setting(llmDynamic)
            .setName(`I understand that session transcripts will be sent to ${status.host}`)
            .setDesc("Session recordings are private by default. This lets Lorebook send them to this one host. Changing the host asks you again.")
            .addToggle((t) => t.setValue(llm.confirmedRemoteHost === status.host).onChange(async (value) => {
              llm.confirmedRemoteHost = value ? status.host : "";
              llmResult = null;
              llmDraw();
              await llmSave();
            }));
        }
        const test = new obsidian.Setting(llmDynamic)
          .setName("Test connection")
          .setDesc("Sends one short test message to the endpoint. No transcript text is sent.")
          .addButton((b) => {
            b.setButtonText(llmTesting ? "Testing…" : "Test connection").setDisabled(llmTesting || !status.ready).onClick(async () => {
              llmTesting = true;
              llmDraw();
              try { llmResult = await llmTestConnection(plugin); }
              finally { llmTesting = false; }
              llmDraw();
            });
          });
        if (llmResult) test.descEl.createDiv({ cls: "azur-llm-result " + (llmResult.ok ? "is-ok" : "is-bad"), attr: { role: "status" }, text: llmResult.message });
      }
      llmDraw();

      // Local transcription: the speech engine on this computer, and the recording-to-transcript command.
      transcribeUi.azurTranscribeSettings(plugin, section(transcribeUi.SECTION), () => this.display());

      // Radio
      const radioFields = section("Radio");
      new obsidian.Setting(radioFields)
        .setName("Open the radio at start")
        .setDesc("A docked player that plays the Spotify songs from the notes' Theme song sections, shuffled and looping. You can also open it from the Radio item in the status bar.")
        .addToggle((t) =>
          t.setValue(plugin.settings.radio === true).onChange(async (value) => {
            plugin.settings.radio = value;
            await plugin.saveSettings();
            new obsidian.Notice("Reload Obsidian to apply");
          })
        );
      new obsidian.Setting(radioFields)
        .setName("Spotify app (full tracks)")
        .setDesc("Obsidian cannot play full Spotify tracks itself, so the radio can control your Spotify app instead. This needs Spotify Premium and the Spotify app open on this computer. Create a free app at developer.spotify.com/dashboard, add this redirect address to it: obsidian://lorebook-spotify , then paste its Client ID here and press Connect.")
        .addText((text) =>
          text
            .setPlaceholder("Client ID")
            .setValue(plugin.settings.spotifyClientId || "")
            .onChange(async (value) => {
              plugin.settings.spotifyClientId = value.trim();
              await plugin.saveSettings();
            })
        )
        .addButton((b) =>
          b.setButtonText(plugin.spotifyConnected && plugin.spotifyConnected() ? "Disconnect" : "Connect").setCta().onClick(async () => {
            if (plugin.spotifyConnected && plugin.spotifyConnected()) {
              if (plugin.disconnectSpotify) plugin.disconnectSpotify();
            } else if (plugin.connectSpotify) {
              await plugin.connectSpotify();
            }
            this.display();
          })
        );
      new obsidian.Setting(radioFields)
        .setName("Spotify login (Preview only)")
        .setDesc("Sign in to Spotify in the radio panel. The login is kept in the player's own storage. Full tracks also need an Obsidian build with audio decryption support; without it Spotify plays previews.")
        .addButton((b) =>
          b.setButtonText("Log in").onClick(async () => {
            if (plugin.radioLogin) await plugin.radioLogin();
          })
        );

      // Vault setup
      const vaultsetupFields = section("Vault setup");
      new obsidian.Setting(vaultsetupFields)
        .setName("Create folders and default bases")
        .setDesc("Creates the standard folders and the Encyclopedia, Atlas, Timeline and Here bases. Anything that already exists is left as it is.")
        .addButton((b) =>
          b.setButtonText("Create").setCta().onClick(async () => {
            await azurSetupVault(plugin);
          })
        );
    }
  }

  return new LorebookSettingTab(plugin.app, plugin);
}

module.exports = {
  azurColours,
  azurMakeSettingTab,
};

# Lorebook

Lorebook is a plugin for Obsidian, made for people who keep a fictional world in their vault. It turns notes into a chronicle: a parchment look modelled on Kievan Rus manuscripts, and tools that write and connect the notes of a world.

The look comes inside the plugin. While Lorebook is enabled, Obsidian loads its `styles.css`, so there is no separate theme to install.

## What you get

- Chronicle look: warm vellum paper, brown ink, red rubrics and Church Slavonic letterforms, in a light and a dark mode. The plugin applies it through `styles.css` while it is enabled.
- Guided New entry and Edit entry forms: create a note with consistent properties in the right folder, or open an existing entry in the same form and change it. Both support a cover picture and theme songs.
- Record block: a collapsed callout at the end of each entry, rebuilt from the note's properties as plain sentences with links.
- Ties panel: shows an entry's relations in both directions, including the ones other notes name back to it.
- Contents list: a numbered list of the note's sections in the margin.
- Record shelf: the Record folds under the cover picture of portrait notes.
- Spotify song cards: replaces embedded Spotify players with a light card that loads the player on request.
- Relations wheel: a radial diagram of how an entry relates to the others. See "Views" below.
- Mentions as you type: offers a link when you type the name of an entry.
- In-world timeline: a chronological chart of every entry with a start date.
- Faction chart: a chain-of-command pyramid built from a faction's Ranks table.
- Radio: a docked player for the Spotify songs in your notes. Off by default; see "Radio" below.
- In-world dates: shows a date such as 1204-05-15 beside the property in your own calendar, with your own month names.
- Cover sync: the picture under the note title follows the `cover_image` property.
- Vault setup button: creates the standard folders and four default bases, and never overwrites anything.
- Colour picker: sets the paper and accent colours for light and dark mode.
- Also: a chronicle audit that lists missing entries, one-sided ties, malformed dates and unfinished entries; cover shape detection (landscape, portrait or square); category marks in the file list; folding of the Properties panel.

## Install

### Community plugins

Once Lorebook is listed in the directory, open Settings, Community plugins, Browse, search for Lorebook, then Install and Enable.

### With BRAT

1. Install the BRAT plugin from Obsidian's community plugins and enable it.
2. Open the BRAT settings and choose "Add beta plugin". Enter this repository's address, `OWNER/lorebook-obsidian`, and confirm.
3. Enable Lorebook under Community plugins.

### By hand

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put the three files in `.obsidian/plugins/lorebook/` in your vault. Create the folder if it does not exist.
3. In Obsidian, open Settings, Community plugins, turn on community plugins if you have not, and enable Lorebook.

The `.obsidian` folder is hidden on some systems. Show hidden files in your file manager to find it.

## A note on the look

The look overrides the colours and fonts of whatever theme you have chosen, because it is a plugin stylesheet that loads on top of it. Disabling the plugin removes the look and returns your own theme. The plugin adds CSS classes and a callout type with the prefix `azur`, for example `azur-auto`. The styling depends on those names, so they are kept.

## Fonts

All four typefaces are embedded inside `styles.css` as base64 woff2, in the Latin, Latin-extended, Cyrillic and Cyrillic-extended subsets. Nothing is downloaded, the look works offline, and anyone who installs the plugin gets the fonts with it. This is why `styles.css` is large, about 750 KB.

- Monomakh for headings
- Ponomar for labels and small interface text
- Alegreya for body text
- Underdog for the note title and the initial of the summary

All four are released under the SIL Open Font License 1.1.

## Quick start

1. Run "New entry (guided)" from the command palette, or click the feather icon in the left ribbon.
2. Pick a type and category, give the entry a name, and fill in any fields you know. Everything except the name is optional. Theme songs are Spotify links, one per line.
3. Create the note. It opens with its properties filled in, and a Record block appears at its end a moment later.
4. To change an entry later, open it and run "Edit this entry (guided)", or right-click it in the file list and choose "Edit entry".
5. Open a second entry and list the first one in a relation property such as `allies`. The Ties panel on the first entry now shows the second.

The `examples/` folder holds three small notes you can copy into a vault to see the result: a character, a faction and a location. They link to each other by file name, so copy all three together. When you copy an entry for real use, rename the file to the entry's name, because the Record uses the file name in its sentences.

## Settings

Open Settings, Lorebook. The options are in four groups.

**Colours.** Paper and accent colours for light and dark mode. Each has a Reset button that returns it to the default colour.

**Features.** Switches for the Spotify cards, folding of Properties, the Ties panel (and whether it starts folded), the contents list, category marks, in-world dates, cover shape detection, and the six views (relations wheel, mentions, timeline, faction chart, family tree, location tree). After changing a switch, reload Obsidian.

**New entries.** The folder where the guided command saves each type of note, the folder for pictures added from the computer, and a switch that keeps the cover picture in step with the `cover_image` property.

**World.** These settings describe your own vault, and they apply as soon as you change them:

- Entry types: the `type` values that mark a note as an entry. Default: Encyclopedia, Location.
- Excluded folders: folders whose notes are left out of the Ties panel and the audit. Default: `00 - Theme demo`.
- World name: optional, added to the Record sentence for locations.
- Use month names for in-world dates: turns the date text on or off.
- Month names: exactly twelve names, separated by commas.
- Date properties: which properties get the in-world date text. Default: start, end.
- Extra relations: your own relation properties, as a JSON object from property name to phrase. For example `{"patrons": "is supported by"}`.

An invalid entry in a text field is not saved. When you leave the field, you see a message and the previous value returns.

**Vault setup.** A button that creates the standard folders and default bases. See the next section.

## Views

Six optional views read your notes and draw them. None of them changes a note. Each has its own switch under Features, on by default.

**Relations wheel.** A radial diagram of how an entry relates to the others, with the entry in the middle. Open it from the command palette or the file menu. Lines are drawn in eight relation colours: enemies, deep hatred, respect, family, friends, afraid of, romantic and complicated. Besides the usual relation properties, these optional properties hold links to other entries: `enemies`, `deep_hatred`, `respect`, `friends`, `afraid_of`, `romantic` and `complicated`. An optional `quote` property holds a line of speech, shown in the speech bubbles. See `docs/properties.md`.

**Mentions as you type.** When you type the name of an entry (or one of its aliases), a suggestion offers to turn it into a link. Nothing changes until you accept it with Enter or a click.

**In-world timeline.** A chronological chart of every entry that has a `start` date, with an `end` date where there is one. Entries with a malformed date, or an end before the start, are listed as problems. The dates are your own calendar, with the month names from the settings.

**Faction chart.** For a Faction entry, a chain-of-command pyramid built from a `### Ranks` table with the columns `| Rank | Number of Members |`. A member is placed on a rank when the `role` property of the member's note matches the rank name.

**Family tree.** For an entry, a classic chart of its family with the entry in the middle. It reads `parents`, `children` and `spouses`, each a list of links to other entries. A link is symmetric: once one note names another, the edge is drawn from both sides. `family` holds extended kin, such as cousins and in-laws. Kin do not set the generations; turn on "Show kin" to list them beneath the chart. Two modes are available: Lineage shows ancestors, descendants, siblings and spouses, and Whole family shows everyone connected to the entry. Open it from the command palette or the file menu.

**Location tree.** An outline of places, nested by `part_of`. A place without a `part_of` is a top-level root. Each place shows its `population` (with the sum of the places below it), its `safety_rating` (`Low`, `Medium` or `High`) and the `governing_faction` links that rule it. The people and factions whose `associated_locations` name a place appear under it. Open it from the command palette or the file menu.

## Lorebook menu

Every function of the plugin is in one searchable menu. Open it with the Lorebook icon in the left ribbon, or run the command "Lorebook menu". The menu lists notes (New entry, Edit this entry), views (Relations wheel, Timeline, Faction chart, Family tree, Location tree), the radio (open or close, play or pause, previous and next, shuffle, Spotify) and tools (audit, Record refresh, Ties, vault setup). Type in the search box to filter the list; Enter runs the first match.

The command palette lists only the menu, New entry, Edit this entry and Toggle radio, so it stays short. To list every command there as well, turn on "Show every command in the command palette" in the settings and reload Obsidian. Every command is still reached from the menu either way.

## Radio

An optional docked player that plays the Spotify songs listed in the "Theme song" sections of your notes. It is off by default. Turn on "Open the radio at start" in the settings, or open it from the Radio item in the status bar or from the command palette.

- Stations: This note (the songs of the open note), All songs (every song in the vault), or a Category (the songs of notes with that `category` property). Notes in your excluded folders are left out.
- Shuffle and loop: the queue is shuffled by default and starts again when it ends. Turn shuffle off to play in note order.
- Player: it uses the Lorebook look, with a progress bar, transport buttons and an up next list.
- Two engines, switched with the headphones button in the panel:
  - Spotify app (full tracks): the radio controls your own Spotify app through the Spotify Web API, so full tracks play. It needs Spotify Premium and the Spotify app open on this computer. Create a free app at developer.spotify.com/dashboard, add the redirect address `obsidian://lorebook-spotify` to it, paste its Client ID in the plugin settings ("Spotify app (full tracks)") and press Connect. The sign-in happens in your system browser. The tokens are kept in the plugin's `data.json`, so keep that file private. Disconnect removes them.
  - Preview: 30 second previews in an isolated web view. Obsidian has no support for protected audio, so full tracks cannot play inside Obsidian. This engine is used when you are not connected to Spotify. An optional "Log in" button signs you in to Spotify in that web view; the login is kept in the web view's own storage.
- Mobile: the features that need a desktop webview (remote control, progress, auto advance) are not there. On mobile the radio falls back to a plain Spotify player.

Limits:

- Full tracks play only through the Spotify app engine. Inside Obsidian (Preview engine) Spotify plays 30 second previews.
- Autoplay and play button detection rely on Spotify's embed page. If Spotify changes that page, they may stop working. The "Show player" option then lets you press play yourself.
- Auto advance applies to tracks and episodes. For albums, playlists and shows, Spotify moves between the parts itself, so use Next.
- Closing the dock stops playback. Use the mini strip to keep music going while the dock is out of the way.
- The radio only reads your notes. It never writes to them.

## Vault setup

To start a vault with the standard layout, open Settings, Lorebook, Vault setup and press "Create" under "Create folders and default bases". You can also run the command "Create folders and default bases" from the command palette.

It creates the folders `01 - Campaigns`, `02 - MOC`, `03 - Atlas`, `04 - Encyclopedia` and `05 - Files`, plus the folders you set for new entries and new pictures. It also writes the bases `Encyclopedia.base`, `Atlas.base`, `Timeline.base` and `Here.base` into `02 - MOC`. It never overwrites: anything that already exists is skipped, and a notice tells you what was created.

## Note properties

The plugin and its styling read a small set of properties: `type`, `category`, `status`, `start`, `end`, `era`, `cover_image`, `complete`, and a group of relation properties such as `allies` and `members`. Only `type` is required. The full list, with allowed values and what each one does, is in [docs/properties.md](docs/properties.md). The guided command is described in [docs/new-notes.md](docs/new-notes.md).

## Compatibility

- Obsidian 1.10.0 or later. The plugin is not marked desktop-only, but it has been used mainly on desktop. Check mobile before relying on it.
- The card styling for Bases applies only in versions of Obsidian that have Bases.
- The Style Settings plugin is optional. The look offers extra options when it is installed. One of them, "Blend pictures into the vellum", makes white picture backgrounds vanish, and dark pictures darken and warm. It is off by default.
- Spotify cards need network access. See "Network use and writes" below.

## Known limits

- The Record sentences are in English.
- The guided forms know two types, Encyclopedia and Location, with fixed categories and fields. The entry types setting changes which notes count as entries, not which forms exist.
- The built-in relation properties are fixed. Add your own with the Extra relations setting.
- There are always twelve months.
- Category marks in the file list use an internal part of Obsidian's file explorer. A future Obsidian update could stop them from showing. Nothing else depends on it.
- The contents list appears in reading view only, and only for notes with at least three level-2 headings.
- Changes to the Record sentences, such as the world name, reach existing notes only when you run "Refresh record blocks in all notes".
- The excluded folders setting does not stop the Record writer. Notes of an entry type get a Record block wherever they are.

## Network use and writes

Network use. The only network requests are for the Spotify song cards and the radio. When a card is shown, the plugin asks Spotify's public oEmbed address on `open.spotify.com` for the song title, and loads the cover thumbnail from Spotify's image servers. The player itself loads from `open.spotify.com` only when you press play on a card. Titles are cached in the plugin's settings, and thumbnails are kept in memory for the session. The radio, if you use it, loads `open.spotify.com` in an isolated webview with its own storage, and only after you open the radio. If you connect the Spotify app engine, the plugin also contacts `accounts.spotify.com` (sign-in and token refresh) and `api.spotify.com` (playback control and state). These two are contacted only after you press Connect, and the sign-in itself happens in your system browser. Nothing is requested if no note contains a Spotify player and you do not open the radio, or if you switch the cards off. There is no telemetry, no analytics and no account. The fonts are inside `styles.css`, so no font is fetched.

Writes. The plugin writes to your notes only in three ways:

- the Record block at the end of entry notes, including the "Refresh record blocks in all notes" command;
- cover sync, which adds or swaps the picture line under the title to follow `cover_image`, unless you turn it off;
- the guided editor, when you press Create or Save. Save writes only the parts you changed.

Vault setup creates folders and bases that do not yet exist, and never overwrites. The plugin does not read or write anything outside your vault, other than its own settings file.

## Tests

`test/smoke.js` loads the plugin against a small stand-in for the Obsidian API and checks that settings load, that the Record writer and cover sync work, that the editor's song and summary helpers work, and that the radio's song parser, shuffle and queue builder work. Run it with `node test/smoke.js`. It does not test anything that draws in the Obsidian window.

## Credits and license

Lorebook is released under the MIT license; see `LICENSE`. The look is modelled on Kievan Rus chronicles and Church Slavonic manuscripts. The embedded fonts, Monomakh, Ponomar, Alegreya and Underdog, are under the SIL Open Font License 1.1, and their copyright belongs to their authors.

To publish the plugin to the community directory, see [docs/PUBLISHING.md](docs/PUBLISHING.md).

# Lorebook

Lorebook is a plugin for Obsidian, made for people who keep a fictional world in their vault. It turns notes into a chronicle: a parchment look modelled on Kievan Rus manuscripts, and tools that write and connect the notes of a world.

The look comes inside the plugin. While Lorebook is enabled, Obsidian loads its `styles.css`, so there is no separate theme to install.

## What you get

- Chronicle look: warm vellum paper, brown ink, red rubrics and Church Slavonic letterforms, in a light and a dark mode. The plugin applies it through `styles.css` while it is enabled.
- Guided New entry and Edit entry forms: create a note with consistent properties in the right folder, or open an existing entry in the same form and change it. Both support a cover picture and theme songs.
- Record block: a collapsed callout at the end of each entry, rebuilt from the note's properties as plain sentences with links.
- Ties panel: shows an entry's relations in both directions, including the ones other notes name back to it.
- Contents list: a numbered list of the note's sections in the margin.
- Portrait notes: the cover picture floats beside the Argumentum, in reading view and Live Preview. The auto-generated Record always stays at the end of the note.
- Spotify song cards: replaces embedded Spotify players with a light card that loads the player on request.
- Relations wheel: a radial diagram of how an entry relates to the others. See "Views" below.
- Mentions as you type: offers a link when you type the name of an entry.
- In-world timeline: a chronological chart of every entry with a start date.
- Faction chart: a chain-of-command pyramid built from a faction's Ranks table.
- Missing names: a list of the names your notes link to that have no note yet, with a guess at what each one is, to write one by one or all at once as stubs.
- Entry hover card: hover a link to an entry for a small card with its portrait, summary and ties.
- Folio: one entry drawn as an illuminated page picture, to share or print.
- Radio: a docked player for the Spotify songs in your notes. Off by default; see "Radio" below.
- In-world dates: shows a date such as 1204-05-15 beside the property in your own calendar, with your own month names.
- Cover sync: the picture under the note title follows the `cover_image` property.
- Story Threads: see what led to an event, who took part, where it happened, and what followed. Open a character, faction or place to see its event history.
- Living Atlas: use an image from your vault as an offline map; pin locations and browse their sublocations, governing factions and events.
- Searchable link fields and custom entry templates: pick notes by title, alias or folder, and give your own categories fields, a folder and starter Markdown.
- Vault setup button: creates the standard folders and four default bases, and never overwrites anything.
- Colour picker: sets the paper and accent colours for light and dark mode.
- Also: a chronicle audit that finds missing entries, one-sided ties, malformed dates, unfinished entries, and contradictions in event chronology and location hierarchies; cover shape detection, category marks and property folding.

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

The look overrides the colours and fonts of whatever theme you have chosen, because it is a plugin stylesheet that loads on top of it. In the settings, **Theme** offers the default Azur vellum plus six premade palettes: Birch bark, Lapis, Cloister, Madder rose, Ink and silver, and Ember. Your own colour choices still win over a preset.

The look is optional but highly recommended: Lorebook is designed around it, and every view is drawn to match. If you prefer your own theme, turn off **Use the Lorebook look** in the settings (or run **Switch the Lorebook look on or off** from the Lorebook menu). Every feature keeps working; the panels then borrow your theme's colours and fonts. The plugin asks once before turning the look off, and a note at the top of the settings recommends keeping it on. Disabling the plugin removes the look and returns your own theme. The plugin adds CSS classes and a callout type with the prefix `azur`, for example `azur-auto`. The styling depends on those names, so they are kept.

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

The form is laid out in the order you work: type and category as buttons (it starts on the type and category you used last), then the name, with the folder the note will be saved to shown above and a warning if a note of that name already exists. Then the properties of the category: the dates and locations first, then groups such as Relations that fold away and start folded while empty. Picture (with the face position, set by clicking on the face), Summary and songs (a wide summary box, and one line per theme song with **+ Add song**), and Starter Markdown are folded until you open them, and show a badge once they hold something. The Finished tick and the buttons stay at the foot of the window. **Create and add another** saves the entry and reopens a blank form on the same category, for entering several at once. Ctrl or Cmd with Enter creates from anywhere in the form.

4. To change an entry later, open it and run "Edit this entry (guided)", or right-click it in the file list and choose "Edit entry".
5. Open a second entry and list the first one in a relation property such as `allies`. The Ties panel on the first entry now shows the second.

The `examples/` folder holds three small notes you can copy into a vault to see the result: a character, a faction and a location. They link to each other by file name, so copy all three together. When you copy an entry for real use, rename the file to the entry's name, because the Record uses the file name in its sentences.

To try the new views, copy [the Lorebook showcase](examples/Lorebook%20showcase) into your vault's `00 - Theme demo` folder and open its landing note. Story Threads, Living Atlas and the audit use the demo rather than canon when opened from a demo note. The showcase also holds `Brinescript - Casebook.canvas`, a demo investigation board: open it in the same folder to see the clue, exhibit and wanted-notice cards, the stamps, the colours and the threads.

## Settings

Open Settings, Lorebook. The options are in five groups.

**Colours.** Paper and accent colours for light and dark mode. Each has a Reset button that returns it to the default colour.

**Features.** Switches for the readers, note styling and worldbuilding views, including Story Threads and Living Atlas. After changing a switch, reload Obsidian.

**New entries.** Where the guided command saves each type of note, including History (`05 - Chronicle` by default). Use **Manage** to create and change custom entry templates. This section also controls where to copy pictures and whether to sync `cover_image`.

**World.** These settings describe your own vault, and they apply as soon as you change them:

- Entry types: which `type` values count as entries. Default: Encyclopedia, Location and History. History and types from custom templates are included automatically.
- Excluded folders: folders whose notes are left out of the Ties panel and the audit. Default: `00 - Theme demo`.
- World name: optional, added to the Record sentence for locations.
- Use month names for in-world dates: turns the date text on or off.
- Month names: exactly twelve names, separated by commas.
- Date properties: which properties get the in-world date text. Default: start, end.
- Extra relations: your own relation properties, as a JSON object from property name to phrase. For example `{"patrons": "is supported by"}`.

An invalid entry in a text field is not saved. When you leave the field, you see a message and the previous value returns.

**Privacy.** Your name on this device (not synced), the shared groups, the properties an export strips, and an Export button. See "Privacy and player export".

**Vault setup.** A button that creates the standard folders and default bases. See the next section.

## Views

The views read your notes. Living Atlas writes files only when you confirm map creation or save a pin.

**Relations wheel.** A radial diagram of how an entry relates to the others, with the entry in the middle. Open it from the command palette or the file menu. Lines are drawn in eight relation colours: enemies, deep hatred, respect, family, friends, afraid of, romantic and complicated. Besides the usual relation properties, these optional properties hold links to other entries: `enemies`, `deep_hatred`, `respect`, `friends`, `afraid_of`, `romantic` and `complicated`. An optional `quote` property holds a line of speech, shown in the speech bubbles. See `docs/properties.md`.

**Mentions as you type.** When you type the name of an entry (or one of its aliases), a suggestion offers to turn it into a link. Nothing changes until you accept it with Enter or a click.

**In-world timeline.** A chronological chart of every entry that has a `start` date, with an `end` date where there is one. Entries with a malformed date, or an end before the start, are listed as problems. The dates are your own calendar, with the month names from the settings.

**Faction chart.** For a Faction entry, a chain-of-command pyramid built from a `### Ranks` table with the columns `| Rank | Number of Members |`. A member is placed on a rank when the `role` property of the member's note matches the rank name.

**Portraits.** Small square pictures (the family tree and the relations wheel) are cropped around the face. The plugin finds the face automatically; to choose it yourself, click the face in the **Face position** picker of the Edit entry form, which stores `cover_focus` (for example `"48% 22%"`) in the note. A vertical **Zoom** slider beside the preview of the crop chooses how close it is, from the whole picture (100%) to four times closer; it is stored as a third value, `"48% 22% 200%"`, so older notes keep working.

**World graph.** The whole world as a network of portraits, in the Lorebook menu under Explore. Each entry with a relation is a square medallion cropped on the face, framed in its category's colour. Threads use the relation colours of the relations wheel (an arrowhead marks a one-way tie). A pair tied in several ways is one thread in its strongest kind, with a small coloured square on it for each kind of tie, so many ties between two entries never become many lines; **Ties** in the Filters panel switches to a thread for each kind side by side (up to three, the rest as squares). A marriage is drawn as a double rule, a partnership as dashes and a lover as dots. A word on each thread says what it is (ally, mentor–mentee, member, spouse); **Thread words** in the Filters panel shows them when zoomed in, always or never. Hover a thread for a card that says in sentences how the two are tied, with the years of a marriage; hover an entry for a dossier that names each tie (Mentor, Child, Member of) and counts the kinds. The chips double as the legend and show how many of each there are, and the Category and Kind chips above the stage filter them and double as the legend. The toolbar stays on one line: the Category and Kind chips, **Show everyone** and **Tidy the layout** are behind the **Filters** button, which shows how many filters are on. **Year** shows the world in a given year: a slider (with step and play buttons) runs over the dates in your notes, entries appear when their `start` year comes and fade once their `end` has passed (events never fade, entries without a start date are always shown), and a tie written with years, such as `[[Mira]] m. 0201, div. 0209`, is drawn only while it lasts. The dossier then says how old an entry is in that year. Hover an entry for a small dossier and to bring its ties forward; drag a card where you want it and it stays there; wheel or pinch to zoom, drag the background to pan. **Find a name** dims everything else, **Show everyone** adds entries with no relation yet, **Tidy** lays the cards out again. **Path** finds the shortest chain of relations between two entries you click and highlights it, and **Make a board** turns that chain into a canvas. The view reads your entries and never writes to a note. The setting "World graph" turns it off.

**Entry hover card.** Hover a link to an entry, in reading view, Live Preview, properties or a list, and a small card opens beneath it: the portrait cropped on the face, category, status and dates, the first sentence of the summary and the strongest ties. It stands in for Obsidian's page preview for entries; hold Ctrl (Cmd) while hovering for the full preview. It reads the entries and never writes. The setting "Entry hover card" turns it off.

**Missing names.** **Write the missing names** (Lorebook menu, Tools) lists every name your entries link to, in their properties or their text, that has no note yet, with how many notes link it and through which property. Each name starts on the type its property suggests: a `species` link is a species, a `members` link a faction, an `associated_locations` link a place, a `parents` or `allies` link a character (or a faction, in a faction's note). Change the type in the list, then **Write…** opens the guided form with the name and type filled in, **Quick stub** writes the note at once with empty properties, not marked finished, and **Write them all as stubs** does so for the whole list after one more click. Nothing is written until you press a button, and an existing note is never overwritten.

**Folio.** **Folio of this entry** (Lorebook menu, or the This note section) draws the open entry as one page: its name in a double frame, the portrait cropped on the face, a few facts, the Argumentum with a drop cap, its ties in the relation colours and a square seal. The page uses the colours and typefaces of the look, so it follows your theme and light or dark mode. The PNG is saved in a `Folios` folder under your pictures folder (`06 - FILES/Folios` by default; or in the entry's own excluded folder, so a demo folio stays in the demo), opened, and copied to the clipboard where the system allows it. No note is changed.

**Colouring Obsidian's graph.** **Colour the graph by category** (Lorebook menu, Set up) gives Obsidian's own graph view a colour group per entry category, in the theme's pigments, and keeps your own groups. It relies on an internal part of Obsidian's graph, so if it does nothing, open the graph view first and run it again.

**Boards and canvases.** The look dresses Obsidian's Canvas as an investigation board. Write a card as a callout to change its paper: `> [!clue]` is a sticky note held by tape, `> [!evidence]` an exhibit under a double frame, `> [!suspect]` a wanted notice. A tag stamps the card: `#confirmed`, `#unverified`, `#redacted` (the words are blacked out until you hover) or `#rumour`. Coloured cards and groups get a ribbon, a pin and a frame in their colour, and a picture becomes a print with a wide foot. Two commands make a board for you from the open entry: **Board from relations** (the entry in the middle, related entries grouped by kind, threads coloured and labelled) and **Board from family** (generations as rows, marriages and lovers labelled). They write an ordinary `.canvas` file into `06 - FILES/Boards` (under your pictures folder; or the entry's own excluded folder, so demo boards stay in the demo) that you can edit freely. See `Azur canvas demo.canvas` in the theme demo.

**Family tree.** For an entry, a classic chart of its family with the entry in the middle. It reads `parents`, `children`, `spouses` (married) and `partners` (unmarried) and `lovers` (neither married nor partnered, for example a secret affair), each a list of links to other entries. Lovers are drawn as a dotted rose line with a small heart, and appear on the relations wheel as a romantic tie. Spouses and partners are kept in the order you list them, so a person with several marriages is drawn with each union in turn, numbered I, II, III and joined by its own bar. The links stay plain, so Obsidian's Properties panel opens them. What is said about each tie lives in a separate list property, `tie_details`, with one line per person, for example `[[Mira]]: m. 0201, div. 0209`; a union that ends with a death is marked as ended. You never write it by hand: in **Edit this entry**, every parent, child, spouse, partner and lover has a box for the dates (or a menu for adopted, step and foster), and saving fills `tie_details`, keeps it in step with the links, and removes lines for people you took out. Because the line holds a real link, Obsidian keeps it right when a note is renamed. Notes from earlier versions that wrote the words after the link (`[[Mira]] m. 0201`) still work, and saving the entry, or the **Tidy family links** command (for one entry, or every entry at once), moves the words into `tie_details`. Lines are told apart by kind: a double gold line with rings for marriage, a dashed line with a dot for a partnership, an arrow for parent to child. Press **Legend** in the view for a key. A link is symmetric: once one note names another, the edge is drawn from both sides. `family` holds extended kin, such as cousins and in-laws. Kin do not set the generations; turn on "Show kin" to list them beneath the chart. A child is not always tied by birth: choose Adopted, Step or Foster beside the name in **Edit this entry** (stored as `[[Mira]]: adopted` in `tie_details`) and the line to that child is drawn dashed, dotted or dash-dotted, with its own row in the legend; such parents do not count towards the "too many parents" note. Four modes are available: Lineage shows ancestors, descendants, siblings and spouses, Ancestors shows only the line above the entry, Descendants shows only the line below it (a dynasty chart, with every partner), and Whole family shows everyone connected to the entry. **Save picture** draws the tree you see as a PNG, saved beside your folios and copied to the clipboard, to share or print. Open it from the command palette or the file menu.

**Location tree.** An outline of places, nested by `part_of`. A place without a `part_of` is a top-level root. Each place shows its `population` (with the sum of the places below it), its `safety_rating` (`Low`, `Medium` or `High`) and the `governing_faction` links that rule it. The people and factions whose `associated_locations` name a place appear under it. Open it from the command palette or the file menu.

**Story Threads.** Open an event and choose **Story Threads** in the Lorebook menu or the note's menu. It shows linked causes, consequences, participants, factions and locations. Open a character, faction or location for its dated event history. Existing Encyclopedia / Event notes work without migration; create new ones as History / Historical Event.

**Living Atlas.** Run **Open Living Atlas** from the command palette or choose **Explore the map** in the showcase. Choose **New map**, select a vault image or import one, then **Create map**. Use **Add pin** to choose a Location note and place it on the image. Zoom, find a place by name, or follow its parent and sublocations without leaving the map. **Open location note** opens the entry separately. See [map properties](docs/properties.md#living-atlas).

**Chronicle audit.** Its Continuity section compares linked events and characters with known dates, and follows `part_of` links to find location cycles. Reports link to the notes involved; neither missing dates nor warnings change your notes.

## Lorebook menu

Open **Lorebook menu** with Ctrl + [ (Cmd + [ on a Mac), from the command palette, or from the Lorebook ribbon icon. The shortcut can be changed under Settings, Hotkeys. Search for a command by name, including **Story Threads**, **Living Atlas**, **Audit the chronicle** and **Manage entry templates**. Enter runs the first match.

The menu is one line per function, so it fits on a screen. Hover or focus a function and the line under the list says what it does. It is grouped by what you are doing:

- **This note**: while a lore entry is open, its own functions come first (Edit this entry, Folio, Relations wheel, Family tree, boards, Refresh this Record). **Visible to** sits under them: three buttons, Only me, Everyone and Choose…, with the current choice marked and named. The top right says which note is open, and a small mark says whether privacy is on for you ("You: Nikita") or off.
- **Create** and **Explore**: new entries and templates; the views and maps.
- **Radio**, **Tools** and **Set up**: folded until you open them. Radio is one row: the radio, play, skip and shuffle, and the Spotify connection. Tools holds the missing names, the audit, Record refresh, Tidy family links and Export for a group. Set up has the look switch, the Lorebook settings and the vault setup.
- The family tree and the faction chart have a small side-panel button on their line.
- **Recent** shows the last four functions you used. Searching opens every section. Arrow keys move between buttons, and Enter in the search box runs the first match. The folded or open state of each section is remembered.

The command palette lists the menu, New entry, Edit this entry, Toggle radio and Open Living Atlas by default. To list every command there, turn on "Show every command in the command palette" and reload Obsidian.

## Radio

An optional docked player that plays the Spotify songs listed in the "Theme song" sections of your notes. Drag it by its header (or the mini strip) to put it anywhere; it remembers the place, and double-clicking the header sends it back to its corner. Dragging is off on a phone. It is off by default. Turn on "Open the radio at start" in the settings, or open it from the Radio item in the status bar or from the command palette.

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

It creates `01 - Campaigns`, `02 - MOC`, `03 - Atlas`, `04 - Encyclopedia`, `05 - Chronicle` and the configured files folder (`06 - FILES` by default) with an `Images` folder inside it, plus configured entry folders. It writes `Encyclopedia.base`, `Atlas.base`, `Timeline.base` and `Here.base` into `02 - MOC`. Existing folders and files are not overwritten.

## Note properties

The plugin and its styling read a small set of properties: `type`, `category`, `status`, `start`, `end`, `era`, `cover_image`, `complete`, and a group of relation properties such as `allies` and `members`. Only `type` is required. The full list, with allowed values and what each one does, is in [docs/properties.md](docs/properties.md). The guided command is described in [docs/new-notes.md](docs/new-notes.md).

## Compatibility

- Obsidian 1.10.0 or later, on desktop, phone and tablet.
- Mobile: the views have wrapping toolbars, finger-sized buttons, pinch to zoom in the family tree and the timeline, and a tap-to-preview, tap-again-to-open behaviour on the timeline. The timeline's, the world graph's and the location tree's filters fold behind a Filters button, on every screen. The grain layer of the look is switched off on mobile to keep scrolling smooth. There is no status bar on mobile, so use the Lorebook button in a note's header, the ribbon, or the command palette. The radio uses the plain Spotify player on mobile (see Radio).
- The card styling for Bases applies only in versions of Obsidian that have Bases.
- The Style Settings plugin is optional. The look offers extra options when it is installed. One of them, "Blend pictures into the vellum", makes white picture backgrounds vanish, and dark pictures darken and warm. It is off by default.
- Spotify cards need network access. See "Network use and writes" below.

## Known limits

- The Record sentences are in English.
- Built-in forms cover Encyclopedia, Location and History. Use **Manage entry templates** to add categories or types and choose their fields; specialized views still use their documented property names.
- The built-in relation properties are fixed. Add your own with the Extra relations setting.
- There are always twelve months.
- File explorer marks use an internal part of Obsidian's file explorer. Map notes show **M**, images **I**, and uncategorized notes use their type's initial or **N**. A future Obsidian update could affect the marks without affecting the notes.
- The contents list appears in reading view only, and only for notes with at least three level-2 headings.
- Changes to the Record sentences, such as the world name, reach existing notes only when you run "Refresh record blocks in all notes".
- The excluded folders setting does not stop the Record writer. Notes of an entry type get a Record block wherever they are.

## Privacy and player export

Lorebook can keep notes and secrets away from some of the people who share your vault, and it can make a copy of the vault for your players. This layer is trust based. A hidden note is left out of the Lorebook views and the file explorer, but the file is still in the vault. Anyone who can open the vault files, search, use the quick switcher or read the sync folder can still read it. For real secrecy, give players an export, not the vault.

**Who you are.** In Settings, Lorebook, Privacy, set "Your name (this device only)". The name is kept in this device's own storage, never in `data.json`, so each person sets their own and it never syncs. With a name set, new notes and quick stubs get `author: <name>`. An existing author is never overwritten. **If no name is set on a device, all privacy rules are off there:** every note and secret is visible and editable, and no author is written. The Lorebook menu and the Privacy settings say "Privacy is off: no name set on this device".

**Groups.** The Groups setting is shared with the vault. Write one group per line, like `Players: Alex, Mira`. A JSON object also works.

**Who sees a note.** Two properties on the note:

- `author`: who wrote it. The author always sees the note.
- `visible_to`: missing or `everyone` means everyone, so old notes stay visible. A list of names and groups means those people, plus the author. An empty list, `visible_to: []`, is a private draft that only the author sees.

Commands (author only, or anyone while privacy is off or the note has no author): **Make this note private**, **Make this note public** and **Show this note to…**. They edit only the properties. The New entry and Edit entry forms have a "Visible to" choice when a name is set.

**Secrets.** `> [!secret] Players` is shown only to the people and groups named after the type, and to the note's author. `> [!secret]` alone is for the author only. You can write several names with commas, or use `> [!secret|Players, Alex]`. For everyone else the callout is not shown in reading view or Live Preview. A secret you may read is drawn square, with a label such as "Secret: Players". Summaries on cards, folios and the radio ignore secret callouts.

**What is left out.** For a viewer who may not see a note, it is missing from the world graph, relations wheel, family tree, timeline, location tree, faction chart, Story Threads, Living Atlas, Ties panel (both directions), hover card, boards, folio, radio, mentions as you type, the audit and the file explorer. A link to such a note shows as plain text in the Ties panel, and gets no hover card. The missing-names list still counts a hidden note as existing, so nobody is offered a duplicate of a private note.

**Bases.** Obsidian's Bases (`.base` files, opened in a tab or embedded in a note) also leave out the rows, cards, list items and kanban cards of notes you may not see. Lorebook does this on screen only: it finds the note by the file name link of each item, so the file name must be one of the properties the view shows (it is by default). An item that shows no file name cannot be matched and stays visible. The hidden item leaves a blank slot in a table or cards grid, and the result count, group counts and summaries such as sums and totals still include hidden notes. Pop-out windows are not covered. Obsidian's own search and quick switcher still list private notes.

**Export for a group.** Run **Export for a group…** from the Lorebook menu (Tools), on a computer. Pick a group or a person and a folder outside the vault. The folder is remembered. The export is an Obsidian vault folder your players open themselves:

- only notes that the whole audience may see are included, judged as the audience and not as you. A group sees a note when `visible_to` names the group, or when every member may see it. Notes in excluded folders are left out;
- secret callouts the audience may not read are removed;
- links to left-out notes become plain text (the alias if there is one); in frontmatter, links in lists are dropped and a single link becomes text;
- `visible_to` is dropped, `author` stays, and every property named in "Private properties" is removed;
- only pictures and files that an exported note or canvas still uses are copied. Canvases lose the cards of left-out notes. Bases are copied as they are;
- the Lorebook plugin is copied to `.obsidian/plugins/` and switched on, so players get the same look. The plugin's `data.json` there holds only the world and look settings (entry types, months, relations, theme), never your name, groups, Spotify login or other personal settings;
- running it again replaces the files of the earlier export and removes files that are no longer shared. A `.lorebook-export.json` file marks the folder. If the folder has files and was not made by an export, you are asked first.

A short report shows how many notes were exported and left out, how many secrets were removed and how many files were copied. When players first open the folder, Obsidian asks them to turn on community plugins.

## Network use and writes

Network use. The only network requests are for the Spotify song cards and the radio. When a card is shown, the plugin asks Spotify's public oEmbed address on `open.spotify.com` for the song title, and loads the cover thumbnail from Spotify's image servers. The player itself loads from `open.spotify.com` only when you press play on a card. Titles are cached in the plugin's settings, and thumbnails are kept in memory for the session. The radio, if you use it, loads `open.spotify.com` in an isolated webview with its own storage, and only after you open the radio. If you connect the Spotify app engine, the plugin also contacts `accounts.spotify.com` (sign-in and token refresh) and `api.spotify.com` (playback control and state). These two are contacted only after you press Connect, and the sign-in itself happens in your system browser. Nothing is requested if no note contains a Spotify player and you do not open the radio, or if you switch the cards off. There is no telemetry, no analytics and no account. The fonts are inside `styles.css`, so no font is fetched.

Writes. Lorebook writes to existing entries only in these ways:

- the Record block at the end of entry notes, including the "Refresh record blocks in all notes" command;
- cover sync, which adds or swaps the picture line under the title to follow `cover_image`, unless you turn it off;
- the guided editor, when you press Create or Save. Save writes only the parts you changed;
- Missing names, when you press Write, Quick stub or Write them all as stubs: a new note, never over an existing one;
- Folio, which saves a new PNG picture and never touches a note;
- Living Atlas, when you explicitly save a location pin, which changes only `atlas_map`, `atlas_x` and `atlas_y`;
- the privacy commands (Make private, Make public, Show this note to) and the "Visible to" choice in the entry form, which change only `visible_to` and, when a note has no author, `author`;
- Export for a group, which writes a new vault folder you choose, outside your vault, and nothing inside your vault. Your name is stored in this device's local storage, not in a file of the vault.

**New map** creates a map note in `03 - Atlas`, even when started from **00 - Theme demo**. **Choose vault image** links to an existing image without moving it. **Import image** copies it to `06 - FILES/Images` (the Images folder under your files folder). Existing files are not replaced.

Vault setup creates folders and bases that do not yet exist, and never overwrites. The plugin does not read or write anything outside your vault, other than its own settings file and, only when you run Export for a group, the export folder you pick.

## Tests

`test/smoke.js` loads the plugin against a small stand-in for the Obsidian API and checks that settings load, that the Record writer and cover sync work, that the editor's song and summary helpers work, and that the radio's song parser, shuffle and queue builder work. Run it with `node test/smoke.js`. It does not test anything that draws in the Obsidian window.

The look in `styles.css` is wrapped so it can be switched off: every selector between the `[look-start]` and `[look-end]` comments carries a zero-specificity gate. After editing that part, run `node scripts/gate-look.js`; the smoke test fails when the file is out of date.

### Trying a build in a vault that uses BRAT

`node scripts/dev-plugin.js on` installs this repository as a second plugin, **Lorebook (dev)**, in the vault (give another vault with `--vault <path>`), turns it on and the released one off, so BRAT's updates cannot overwrite what you are testing. `sync` copies the latest `main.js` and `styles.css` into it. `off` turns the released plugin back on and copies the settings you made while testing into it (the old ones stay as `data.json.before-dev`). Reload Obsidian after `on` and `off`; `status` says which one is on.

## Credits and license

Lorebook is released under the MIT license; see `LICENSE`. The look is modelled on Kievan Rus chronicles and Church Slavonic manuscripts. The embedded fonts, Monomakh, Ponomar, Alegreya and Underdog, are under the SIL Open Font License 1.1, and their copyright belongs to their authors.

To publish the plugin to the community directory, see [docs/PUBLISHING.md](docs/PUBLISHING.md).

# Lorebook

Lorebook is a plugin for Obsidian, made for people who keep a fictional world in their vault. It turns notes into a chronicle: a parchment look modelled on Kievan Rus manuscripts, and tools that write and connect the notes of a world.

The look comes inside the plugin. While Lorebook is enabled, Obsidian loads its `styles.css`, so there is no separate theme to install.

## What you get

- Chronicle look: warm vellum paper, brown ink, red rubrics and Church Slavonic letterforms, in a light and a dark mode. The plugin applies it through `styles.css` while it is enabled.
- Guided New entry and Edit entry forms: create a note with consistent properties in the right folder, or open an existing entry in the same form and change it. Both support a cover picture and theme songs.
- Record block: a collapsed callout at the end of each entry, rebuilt from the note's properties as plain sentences with links.
- Ties panel: shows an entry's relations in both directions, including the ones other notes name back to it.
- Contents list: a numbered list of the note's sections in the margin.
- Portrait notes: the cover picture floats beside the Argumentum in reading view. In Live Preview it sits centred on its own line. The auto-generated Record always stays at the end of the note.
- Spotify song cards: replaces embedded Spotify players with a light card that loads the player on request.
- Relations wheel: a radial diagram of how an entry relates to the others. See "Views" below.
- Mentions as you type: offers a link when you type the name of an entry.
- In-world timeline: a chronological chart of every entry with a start date.
- World statistics: counts, completion and gaps of a whole world on one page. See "Views" below.
- Dictionary: a language of your own with its words, meanings and pronunciations. Words in your notes show their definition on hover in Reading view, and a Dictionary tab lists them in the order of your alphabet. See "Dictionary" below.
- Manuscript: gather chapter notes into one book, as a Markdown note, a print-ready HTML file or an EPUB, with a contents page, drop caps, scene breaks and a cast list. See "Manuscript" below.
- Faction chart: a chain-of-command pyramid built from a faction's Ranks table.
- Chain of command, membership and mentorship trees: the family tree's drawing for `subordinates`, `members` and `parent_factions`, or `mentors`. Any entry can be the focus, and you can rename the words or define a kind of your own. See "Family tree" below.
- Missing names: a list of the names your notes link to that have no note yet, with a guess at what each one is, to write one by one or all at once as stubs.
- Entry hover card: hover a link to an entry for a small card with its portrait, summary and ties.
- Folio: one entry drawn as an illuminated page picture, to share or print.
- Radio: a docked player for the Spotify songs in your notes. Off by default; see "Radio" below.
- In-world dates: shows a date such as 1204-05-15 beside the property in your own calendar, with your own month names.
- Calendar: optional weekdays, days per month, leap years and eras for your world, a date calculator, and an audit of days that do not exist. See "Calendar" below.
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

## Lorebook v2 styling

**Settings → Lorebook → Theme → Styling** chooses between three stylings, and your choices for each are kept when you switch:

- **Obsidian (your theme)** leaves your own theme in charge.
- **Lorebook classic** is the original look and its presets and colour pickers.
- **Lorebook v2** is a redesign of the whole workspace that comes in three looks. **Chronicle** is vellum, cinnabar and Church Slavonic section numerals. **Atlas** is chart paper under a survey grid, blue ink, section signs and round portraits. **Museum** is white space, a light serif and small capital labels.

Each look has a light and a dark mode that follow Obsidian's colour scheme. In v2, **Ornaments** switches the section numerals on and off, and **Motion** switches the rise of views and the glide of hovers (always off when your system asks for reduced motion). The command palette and the Lorebook menu have **Switch styling** and **Switch the v2 look**.

## A note on the look

Lorebook's look styles the whole workspace, including tabs, sidebars, search, settings, the command palette, and Lorebook's own views. In **Settings → Lorebook → Theme → Look**, choose Azur vellum, one of the six alternate chronicle palettes, or **Cyberpunk**. The chronicle presets carry the selected paper and ink colours through the workspace. Cyberpunk uses angular panels, bundled Unbounded and Manrope fonts, and cyan and magenta accents. Each look follows Obsidian's light and dark modes, and you can customise its paper and accent colours. See the [Cyberpunk design guidelines](docs/cyberpunk-design.md).

Turn off **Use the Lorebook look** in settings to keep your active Obsidian theme and use its colours and fonts in Lorebook. This mode keeps small layout adjustments in Lorebook’s panels and reading view. You can also switch from the Lorebook menu. The plugin uses the `azur` prefix for its CSS classes and generated Record callouts.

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
- Calendar: weekday names, first weekday, days in each month, leap years and eras. See "Calendar" below.

An invalid entry in a text field is not saved. When you leave the field, you see a message and the previous value returns.

**Privacy.** Your name on this device (not synced), the shared groups, the properties an export strips, and an Export button. See "Privacy and player export".

**Vault setup.** A button that creates the standard folders and default bases. See the next section.

Session recordings stay private. The folder `01 - Campaigns/Session recordings` (a recording, its transcript and anything made from them) is excluded by default, in new and existing vaults: it is left out of the world views, the Ties panel, the audit and the player export. While the Hindsight plugin is installed, Lorebook also adds it to Hindsight's own excluded folders, so the recordings are not sent to a memory bank. Remove the folder from Excluded folders, or turn off "Keep session recordings out of Hindsight", if you want otherwise.

**Session processing.** Off by default. A later step of Session review will use a language model to propose changes from a transcript, and this section chooses which one: LM Studio or Ollama on this computer, any OpenAI-compatible server (set its URL by hand), Anthropic, or a custom address. Enter the endpoint URL, the model name and, if the server needs one, an API key, then press **Test connection**, or run the command **Check the session LLM endpoint** (Lorebook menu, Set up). Servers on this computer or your own network (localhost, 127.x, 10.x, 172.16 to 172.31, 192.168.x, and Tailscale 100.64 to 100.127) count as your own machine. Any other host is remote, and Lorebook will not use it until you tick the box naming that exact host; changing the host asks you again. Session text is only ever sent to the endpoint you set up and confirmed here. The API key is kept in `session-llm.json`, a device-local file in the plugin folder, and is never written to the vault-synced `data.json`. Session review shows a one-line note of where processing runs, and a link to this section.

## Views

Use **Hide controls** in a view header to give the content the full pane. **Show controls** brings back the header and its panels. Each view remembers its folded state and keeps your filter settings.

The views read your notes. Living Atlas writes files only when you confirm map creation or save a pin.

**Relations wheel.** A radial diagram of how an entry relates to the others, with the entry in the middle. Open it from the command palette or the file menu. Lines are drawn in eight relation colours: enemies, deep hatred, respect, family, friends, afraid of, romantic and complicated. Besides the usual relation properties, these optional properties hold links to other entries: `enemies`, `deep_hatred`, `respect`, `friends`, `afraid_of`, `romantic` and `complicated`. An optional `quote` property holds a line of speech, shown in the speech bubbles. See `docs/properties.md`.

**Mentions as you type.** When you type the name of an entry (or one of its aliases), a suggestion offers to turn it into a link. Nothing changes until you accept it with Enter or a click.

**In-world timeline.** A chronological chart of every entry that has a `start` date, with an `end` date where there is one. Entries with a malformed date, or an end before the start, are listed as problems. The dates are your own calendar, with the month names from the settings. **Lanes** in the Filters panel splits the chart into horizontal bands, one per category, place (`associated_locations`, `part_of`) or faction (`factions_involved`, `parent_factions`, `governing_faction`, and `members` on anything but a faction), the busiest first, with an **Other** band for entries that have none; an entry that belongs to several is drawn in each of its lanes, and the choice is remembered. **None** goes back to the plain Group setting.

**Faction chart.** For a Faction entry, a chain-of-command pyramid built from a `### Ranks` table with the columns `| Rank | Number of Members |`. A member is placed on a rank when the `role` property of the member's note matches the rank name.

**Portraits.** Small square pictures (the family tree and the relations wheel) are cropped around the face. The plugin finds the face automatically; to choose it yourself, click the face in the **Face position** picker of the Edit entry form, which stores `cover_focus` (for example `"48% 22%"`) in the note. A vertical **Zoom** slider beside the preview of the crop chooses how close it is, from the whole picture (100%) to four times closer; it is stored as a third value, `"48% 22% 200%"`, so older notes keep working.

**World graph.** The whole world as a network of portraits, in the Lorebook menu under Explore. Each entry with a relation is a square medallion cropped on the face, framed in its category's colour. Threads use the relation colours of the relations wheel (an arrowhead marks a one-way tie). A pair tied in several ways is one thread in its strongest kind, with a small coloured square on it for each kind of tie, so many ties between two entries never become many lines; **Ties** in the Filters panel switches to a thread for each kind side by side (up to three, the rest as squares). A marriage is drawn as a double rule, a partnership as dashes and a lover as dots. A word on each thread says what it is (ally, mentor–mentee, member, spouse); **Thread words** in the Filters panel shows them when zoomed in, always or never. Hover a thread for a card that says in sentences how the two are tied, with the years of a marriage; hover an entry for a dossier that names each tie (Mentor, Child, Member of) and counts the kinds. The chips double as the legend and show how many of each there are, and the Category and Kind chips above the stage filter them and double as the legend. The toolbar stays on one line: the Category and Kind chips, **Show everyone** and **Tidy the layout** are behind the **Filters** button, which shows how many filters are on. **Year** shows the world in a given year: a slider (with step and play buttons) runs over the dates in your notes, entries appear when their `start` year comes and fade once their `end` has passed (events never fade, entries without a start date are always shown), and a tie written with years, such as `[[Mira]] m. 0201, div. 0209`, is drawn only while it lasts. The dossier then says how old an entry is in that year. Hover an entry for a small dossier and to bring its ties forward; drag a card where you want it and it stays there; wheel or pinch to zoom, drag the background to pan. **Find a name** dims everything else, **Show everyone** adds entries with no relation yet, **Tidy** lays the cards out again. **Path** finds the shortest chain of relations between two entries you click and highlights it, and **Make a board** turns that chain into a canvas. **Diplomacy** in the toolbar (or **Open diplomacy web** from the command palette, or Diplomacy web in the Lorebook menu under Explore) turns the graph into a diplomacy web for Factions and other organizations, with the ties that describe how groups stand to each other (`allies`, `friends`, `respect`, `rivals`, `enemies`, `deep_hatred`, `afraid_of`, `complicated`, and `members` or `parent_factions`, which are one "parent of" tie from the parent faction to its part). Each thread carries a short word (allied, rival, enemy, hates, fears, parent of) until you zoom far out, and an arrowhead where a tie runs one way (it points at the faction that is feared, respected or contained). Hover a faction for side-by-side **Members** and **Allies** lists. People from an allied faction are labelled with that affiliation. A faction with a roster appears even before it has ties to another faction. **Show everyone** includes empty groups. Use World to return to the whole graph. Select a faction to open its dossier beside the graph, with members, allies, and dated history. Use Joined or Left for a dated membership change on the faction note. Use New treaty for a pact, or choose Faction Transfer under History for a transfer that needs its own event. From a character note, use Faction history to review past memberships and moves. Filters contains Saved views and Review alliances. Saved views stay in local Obsidian storage. The alliance review previews exact temporary-faction rosters and keeps unresolved names pending until they are resolved. See [Dated diplomacy records](docs/properties.md#dated-diplomacy-records) for the note format. The setting "World graph" turns it off.

In the World Graph’s **Filters → View**, turn on **Hide ended entries** to hide entries and their connections from their recorded end year. In a range, the first selected year sets the cutoff. When the toggle is off, ended entries stay visible and fade after their end year. Saved views remember the toggle.

**Entry hover card.** Hover a link to an entry, in reading view, Live Preview, properties or a list, and a small card opens beneath it: the portrait cropped on the face, category, status and dates, the first sentence of the summary and the strongest ties. It stands in for Obsidian's page preview for entries; hold Ctrl (Cmd) while hovering for the full preview. It reads the entries and never writes. The setting "Entry hover card" turns it off.

**Missing names.** **Write the missing names** (Lorebook menu, Tools) lists every name your entries link to, in their properties or their text, that has no note yet, with how many notes link it and through which property. Each name starts on the type its property suggests: a `species` link is a species, a `members` link a faction, an `associated_locations` link a place, a `parents` or `allies` link a character (or a faction, in a faction's note). Change the type in the list, then **Write…** opens the guided form with the name and type filled in, **Quick stub** writes the note at once with empty properties, not marked finished, and **Write them all as stubs** does so for the whole list after one more click. Nothing is written until you press a button, and an existing note is never overwritten.

**Folio.** **Folio of this entry** (Lorebook menu, or the This note section) draws the open entry as one page: its name in a double frame, the portrait cropped on the face, a few facts, the Argumentum with a drop cap, its ties in the relation colours and a square seal. The page uses the colours and typefaces of the look, so it follows your theme and light or dark mode. The PNG is saved in a `Folios` folder under your pictures folder (`06 - FILES/Folios` by default; or in the entry's own excluded folder, so a demo folio stays in the demo), opened, and copied to the clipboard where the system allows it. No note is changed.

**Colouring Obsidian's graph.** **Colour the graph by category** (Lorebook menu, Set up) gives Obsidian's own graph view a colour group per entry category, in the theme's pigments, and keeps your own groups. It relies on an internal part of Obsidian's graph, so if it does nothing, open the graph view first and run it again.

**Boards and canvases.** The look dresses Obsidian's Canvas as an investigation board. Write a card as a callout to change its paper: `> [!clue]` is a sticky note held by tape, `> [!evidence]` an exhibit under a double frame, `> [!suspect]` a wanted notice. A tag stamps the card: `#confirmed`, `#unverified`, `#redacted` (the words are blacked out until you hover) or `#rumour`. Coloured cards and groups get a ribbon, a pin and a frame in their colour, and a picture becomes a print with a wide foot. Two commands make a board for you from the open entry: **Board from relations** (the entry in the middle, related entries grouped by kind, threads coloured and labelled) and **Board from family** (generations as rows, marriages and lovers labelled). They write an ordinary `.canvas` file into `06 - FILES/Boards` (under your pictures folder; or the entry's own excluded folder, so demo boards stay in the demo) that you can edit freely. See `Azur canvas demo.canvas` in the theme demo.

**Family tree.** For an entry, a classic chart of its family with the entry in the middle. It reads `parents`, `children`, `spouses` (married) and `partners` (unmarried) and `lovers` (neither married nor partnered, for example a secret affair), each a list of links to other entries. Lovers are drawn as a dotted rose line with a small heart, and appear on the relations wheel as a romantic tie. Spouses and partners are kept in the order you list them, so a person with several marriages is drawn with each union in turn, numbered I, II, III and joined by its own bar. The links stay plain, so Obsidian's Properties panel opens them. What is said about each tie lives in a separate list property, `tie_details`, with one line per person, for example `[[Mira]]: m. 0201, div. 0209`; a union that ends with a death is marked as ended. You never write it by hand: in **Edit this entry**, every parent, child, spouse, partner and lover has a box for the dates (or a menu for adopted, step and foster), and saving fills `tie_details`, keeps it in step with the links, and removes lines for people you took out. Because the line holds a real link, Obsidian keeps it right when a note is renamed. Notes from earlier versions that wrote the words after the link (`[[Mira]] m. 0201`) still work, and saving the entry, or the **Tidy family links** command (for one entry, or every entry at once), moves the words into `tie_details`. Lines are told apart by kind: a double gold line with rings for marriage, a dashed line with a dot for a partnership, an arrow for parent to child. Press **Legend** in the view for a key. A link is symmetric: once one note names another, the edge is drawn from both sides. `family` holds extended kin, such as cousins and in-laws. Kin do not set the generations; turn on "Show kin" to list them beneath the chart. A child is not always tied by birth: choose Adopted, Step or Foster beside the name in **Edit this entry** (stored as `[[Mira]]: adopted` in `tie_details`) and the line to that child is drawn dashed, dotted or dash-dotted, with its own row in the legend; such parents do not count towards the "too many parents" note. Four modes are available: Lineage shows ancestors, descendants, siblings and spouses, Ancestors shows only the line above the entry, Descendants shows only the line below it (a dynasty chart, with every partner), and Whole family shows everyone connected to the entry. **Save picture** draws the tree you see as a PNG, saved beside your folios and copied to the clipboard, to share or print. Open it from the command palette or the file menu.

**Other trees (chain of command, membership, mentorship).** The family tree view also draws other hierarchies with the same chart, zoom, legend and **Save picture**. The **Kind** menu in its toolbar chooses what it reads (the choice is remembered), and the commands **Open chain of command**, **Open membership tree** and **Open mentorship tree** (and Chain of command in the Lorebook menu under Explore) open it on the current entry. The entry can be of any category, a faction as well as a character. A property says which way the tree grows, and a link works from both sides, as it does for the family: once one note names another the line is drawn.

| Kind | Reads | Meaning |
| --- | --- | --- |
| Chain of command | `subordinates` | The entry that lists a note is above it: it commands it, and the note reports to it. |
| Membership | `members`, `parent_factions` | The group is above the entry that lists it: it contains it, and the entry belongs to it. On a Faction, `members` lists its people, who sit below it, as everywhere in the plugin. |
| Mentorship | `mentors` | The mentor is above the pupil: it teaches, and the pupil is taught by it. |

Marriages, partners, half-sibling notes, **Show kin** and the family legend do not appear in these trees; the legend has one line, named by the kind ("Commands", "Contains", "Teaches"), the cards' tooltips say "reports to Mira" or "commands Mira", and the notes under the chart report a cycle (someone above themselves). The four modes are Line, Above, Below and Whole tree.

To rename the words, or to define a kind such as a royal court, add `treeKinds` to the plugin's `data.json` (in `.obsidian/plugins/lorebook/`; there is no settings screen for it). Each item is merged over the built-in kind with the same `id`, and any field you leave out keeps its value; a new `id` adds a kind to the menu. `upKeys` are properties whose links are the entry's superiors, `downKeys` those whose links are its subordinates (a list, or one string with commas); `upWord` is what the one below says ("reports to") and `downWord` what the one above does ("commands"). The `family` kind can only be renamed.

```json
"treeKinds": [
  { "id": "command", "upWord": "answers to", "downWord": "leads" },
  { "id": "court", "label": "Royal court", "upKeys": ["liege"], "downKeys": ["vassals", "retainers"], "upWord": "serves", "downWord": "rules" }
]
```

**Local graph.** A second picture of the world beside the World graph, in the Lorebook menu under Explore (or **Show in the local graph** from a note's file menu). One entry sits in the middle with every entry tied to it around it, joined by soft curves in the relation colours and named on small labels. Entries one step further out stand back as pale ghosts, so you never see more than two steps. Choose a portrait and the camera glides to it: ties that are now further than two steps fade out and the ones that came within two steps fade in. Left alone, everything sways gently; **Drift** turns that off, and it is off whenever your system asks for reduced motion. **Circles** shows or hides the pale second ring, **Follow note** moves to the entry you open in a tab, **Back** returns to the previous centre, and **Find a name** jumps to any entry. Double-click a portrait, or use **Open the page**, to open its note.

**Alliances.** In **Lorebook → Edit this entry → Relations**, choose an organization as a character’s ally. A faction can also ally with another faction or an outside character. If characters need a group of their own, choose **Create temporary faction**, name it and add the characters to its **Members** list. The named faction has one shared note and a dashed frame. Alliances use a dash-dot line. Previously written character-to-character `allies` links stay in the notes so you can replace them in the editor. The World graph uses the new organization-based rules.

**Provenance of an item.** Open **Provenance of this item** in the Lorebook menu or **Show where this item has been** from an Item's file menu. A chain of hands shows who held the item and when, a ledger lists each hand-over (how it passed on, which note says so, written down or guessed), and a year scrubber shows who held it then. The chain is read from the Item's Owner links and their dated periods; **Add a hand-over** opens the entry editor on those. Owners without dates are listed apart, and hidden entries never appear.

**Life of a character.** Open **Life of this character** in the Lorebook menu or **Show the life of** from a character's file menu. Choose a year on the scrubber at the bottom and the page follows it: the portrait dated for that year (the latest dated image not after it; with none dated at all the cover stands in, and otherwise a dashed slot offers to add one), the ties that exist that year with the kind they had then (friends, then rival, then enemy), the role held, and the factions belonged to. The centre is a vertical line of everything the notes date: birth and death, ties from relationship periods and marriage dates, faction joins and leaves, historical events the character took part in, and dated portraits. Click an event to jump to its year; **Earlier** and **Later** step between events. A small gantt on the right shows when each faction was joined and left. Reading never writes to the notes, and anything undated is simply absent. The add-a-portrait and add-an-event slots open the entry editor, or the note itself when the editor is not available. Changes ease over about 0.4 seconds, and not at all with motion off or reduced motion.

**Mood board.** Open **Mood board** in the Lorebook menu (Explore), **Open the mood board of this entry** from the command list, or **Open the mood board** from an entry's file menu. Pictures the entry already has (cover, dated portraits, inspiration) are pinned like polaroids beside pull-quote lines, mood words, the entry's Theme song and a palette strip; **Shuffle the board** lays them out again. The side panel names the palette (choose a colour to mark the entry in the World graph and the Local graph), the picture picked as the portrait, and whether the board is **Shown at the top of the entry** in Reading view. Everything the board adds is stored in the entry's own properties (`mood_pictures`, `mood_portrait`, `mood_lines`, `mood_words`, `mood_palette`, `mood_colour`, `mood_pinned`, `mood_seed`), so it syncs and survives with the note; no other property is touched.
**Continuity desk.** Open **Continuity desk** under Explore in the Lorebook menu. It lists the places where your notes disagree with each other, in tabs for Dates, Ages, Ties, Places, Names and Factions: a tie dated differently on its two notes, a character older than 120 years, a tie dated before a birth, a tie only one side lists, one person at two unrelated places on the same days, a link misspelled by a letter or two, and a faction that still lists someone who left. Pick an issue to see the two conflicting lines side by side, open either note, and fix it. A button that changes notes (its label ends in …) first shows you the exact lines it would remove and add, lets you reword them, and writes nothing until you press **Write this change**; **Cancel** drops it. A fix rewrites only the lines shown (or adds one list item), refuses if the note has changed since the check, and can be undone for the rest of the session; undo puts back only those lines and keeps changes made elsewhere in the note since. **Not a mistake**, **One-sided on purpose** and similar choices are remembered in `continuity.json` in the plugin folder. The **Resolved** button in the header lists everything fixed in this session and everything left alone: **Undo this fix** takes a fix back, **Review again** returns an issue to the open list, and **Forget this decision** drops a decision that no longer matches anything. **Both are true: add a note** adds a line to `continuity_notes` on the note; **mark ageless** adds `ageless: true`. **Checking as you write** re-checks a moment after a note changes; **Check again** does it now. Year-only dates cannot prove two events overlap, so Places looks only at full dates. Hidden notes are never read or listed.

**Session review.** Open **Session review** under Tools in the Lorebook menu (command: Open Session review). It reads a proposals file, such as `2026-12-05 proposals.json`, that a transcription pipeline outside Lorebook writes into `01 - Campaigns/Session recordings` next to the transcript note it names. The recording is evidence, not canon: nothing is written to a note until you accept a proposal and press Apply. Across the top are the session's scenes (table talk the pipeline left out is hatched); the left column shows the chosen scene's transcript as it was recognised, untranslated, with timestamps in the margin and the quoted evidence marked, and a quote that runs across two paragraphs is shown as a timestamp chip. On the right, the scene's proposals sit in three queues, **Quick** (with **Accept all quick**), **Needs your call** and **Parked**. Each card shows its type, who said it (**GM narrated**, **Said in character**, **Player guess**), **Decided at the table**, **GM only** and how often it was said, with **Accept**, **Edit**, **Reject** (with a reason), **Park for later**, **Table talk, not canon** and, next to the target name, **Change note**: choose the note the suggestion is added to from the session's names, a new entry you staged, or a search of the notes in this world, and **Reset to suggested** puts it back. The card then reads “Adding to: X (changed from Y)”; a tie also has **Change other side** and a place **Change parent**. A new entry has **Edit title**, which edits the title and type, shows the path the note will have, and when that title is taken offers **Use the existing note instead**. **Show the change** shows the exact lines that will be written. A proposal about someone uncertain cannot be accepted until you choose the note. What you changed is kept in the review file (as `overrides`) and is what Apply, the preview, the stale check and Revert use; if you rename a new entry, links to its old name in the other proposals follow the new title when you apply. The staged bar counts what will be written and where; **Apply** shows every change once more and writes only if no note changed since. Facts and events are added as bullets under `## From session <date>` at the end of the note (a player's guess under `## Ideas`, a line said in character as “X says: …”, a GM-only line inside an author-only `> [!secret]` callout), each ending with a link to the transcript and the time, like `([[2026-12-05 session transcript]] 00:18:50)`. A field is filled only when it is empty; a tie is written on both notes with its period through the relationship writer; a new entry is a minimal note in its category's folder and never replaces a note: only `type` and `category` (an `aliases` key only if the proposal names one), the title, the proposal's description as a `> [!summary]` callout (a GM-only description goes in a secret callout instead) and the `## From session` lines, with no empty properties or headings, so a property appears only when a field proposal fills it; a place gets `part_of` only when empty. Who knows what, quotes and open threads are not written into world notes yet: they are collected in `<date> session notes.md` in the recordings folder. Contradictions are never applied; open the note or mark them as not a mistake. Your decisions and the receipt of each apply, with every note's text before and after, are kept in `<date> proposals review.json` beside the proposals file; losing it loses only the decisions. **Revert this session** puts each note back while it is still exactly what the apply wrote, moves notes the apply made to the trash while unchanged, and otherwise changes nothing. The play buttons play the recording from that moment when the file named in `recording` is in the vault; otherwise they are off. Not yet in this version: the name and date setup step before review, a written recap of the session, running the pipeline from inside Obsidian, and telling speakers apart.

**Shared focus.** Selecting a character in the Local graph, World graph, Family tree or Timeline brings the other open views to that character when their filters and dates include them. The Local graph glides to them, the World graph lights them and their ties and dims the rest (panning to them if they are off screen), the Family tree brings them to the middle, and the Timeline lights their bar and the bars of their ties and scrolls to them only when they are out of sight. Opening a character's note does the same, and entries that are not characters are left alone. Each of the four views has a **Linked** button (a diamond, filled while linked); switch it off and every view keeps its own centre, switch it on and they all come to the last choice. The **Linked** toolbar button and the **Link selection across views** setting control the same preference. With motion off the views jump instead of gliding.

**Relations Wheel drift.** **Drift** gently moves the surrounding portraits and their relationship lines. The centre stays in place. The wheel honours Lorebook's Motion setting and the system reduced-motion preference.

**Relationship matrix.** Every character against every other, in the Lorebook menu under People & factions. Each tied pair is a cell tinted by the kind of tie (Heart, Kin, Teachers, Friends, Rivals, Enemies, Membership, and Other for the rest) with a letter in it, so the kinds can be told apart without colour; two characters of the same house or faction are tied as members of it. The chips at the top switch a kind off, which ghosts its cells, and the choice is kept with the layout. Rows and columns are ordered by house, then faction, and the grid follows the world date. A big world is capped on purpose: the 30 most tied characters by default, **Everyone** for the 100 most tied, or a house or faction from the list (up to 100 people); the view says how many are left out. Choose a cell, or a name on an edge, to see the pair beside the grid: the tie in words, each kind it has and what the notes say of it, links to both notes and to the Local graph, how many pairs are tied, and who is **Most tied** (choose one to see their pairs). A pair with no tie offers to add one: pick the kind and **Add the tie**. A pair that is already tied offers **Add another kind of tie**. A tie is written the way the relationship editor writes it, into the notes of both characters (a teacher only into the student's note, under `mentors`, in whichever direction you choose), and only between two visible, editable notes that share an audience; **Remove the tie added here** takes back what the view wrote and leaves the rest of the notes as they were. Membership ties come from the groups a character belongs to, so they are changed in **Edit relationships**.

**Location tree.** An outline of places, nested by `part_of`. A place without a `part_of` is a top-level root. Each place shows its `population` (with the sum of the places below it), its `safety_rating` (`Low`, `Medium` or `High`) and the `governing_faction` links that rule it. The people and factions whose `associated_locations` name a place appear under it. Open it from the command palette or the file menu.

**World statistics.** A tab of chronicle cards that shows the state of the world at a glance, in the Lorebook menu under Explore or from the command palette (**Open world statistics**). It counts the entries of the world of the note you have open (the main world, or an excluded folder such as the theme demo when a note in it is open): entries by type and category, the words of the entry bodies (the Record block is not counted), and the ties, where a tie is a pair of entries joined by a relation link in either direction. It shows how many entries are finished (`complete: true`), overall and per category, with the unfinished ones listed. It lists what is worth fixing: entries with no summary, no ties at all, or no `cover_image`, and a count of links that point at notes that do not exist. It gives the span of in-world `start` years, the five entries updated last, and the eight with the most ties. Click an entry to open it (Ctrl or Cmd to open it in a new tab). Press **Refresh**, or wait: the page counts again by itself a moment after notes change. Turn it off in the settings under features.

**How finished is it.** The second tab of World statistics, next to Counts. It shows how complete each entry is against a short checklist, not against every property: a picture and a summary for all, and for a character also born (a start date), faction, two ties or more, home and dated events; for a place inside which place, who lives here and dated events; for a faction its members (and the head of a house); for an item its owner; for an event its date and who took part. A row counts only when the entry's category has that field in the schema, so optional fields are never missing, and treaty, membership and transfer records and dictionary words are not counted. It shows the completeness of the whole world and of each kind, one tile per entry (order by most missing, A to Z or as written), and for the selected entry a checklist with **Fill in** buttons that open the entry editor on that field. Rows that depend on other entries (who lives here, dated events) have an **Open** button instead. It also lists the names that notes link but that have no page yet, with how many notes name them; press one to open the entry form with the name filled in. Entries you may not see are not counted or listed.

**Story Threads.** Open an event and choose **Story Threads** in the Lorebook menu or the note's menu. It shows linked causes, consequences, participants, factions and locations. Open a character, faction or location for its dated event history. Existing Encyclopedia / Event notes work without migration; create new ones as History / Historical Event.

**Chronicle Planner.** Run **Open Chronicle Planner** or choose **Explore → Chronicle Planner** in the Lorebook menu. Switch plans using the period picker, which shows the earliest and latest dated points. Use **Years** to narrow the graph, notes, or chronology to a range. **Leads to** and **Relates to** can connect notes from separate plans in the same world. Select a linked point and choose **Go to** its period to follow the connection. Select a thread and choose **New linked thread** to create a connected thread in the same arc. **References** reveals all supporting links, and **Focus** shows a note’s neighbours.

Use **New note** to create an arc, thread, point, or possibility. To wire up two existing notes, select a plot note, click **Connect**, then select a graph node or choose **Find a note**. The relationship picker writes a wikilink to frontmatter. Use **Leads to** for a direct link between plot points or **Features character** for a cast link. The graph also reads other frontmatter links. Possibilities appear as branches and can link to a point where the story rejoins. Planning notes are kept out of player exports and manuscript compilation. The [Brinescript plan](examples/Lorebook%20showcase/Brinescript%20-%20Plot%20Plan.md) shows a shared point, a flashback, and two possible paths.

Use a plan for a period of world history or a story. New plans live under the configured Chronicle folder, in `Lorebook Plots/<plan>`, with `Arcs`, `Threads`, `Points`, and `Possibilities` folders. Choose **Timeline** to see dated planner points alongside world history in the selected year range. Points linked to a dated Historical Event appear on that event’s card. The generated **Record** makes statuses, dates, links, and other planning properties readable as sentences in the note body. It describes proposed dates and hypothetical branches as such. Use **Refresh this note’s record block** to generate it for an older note.

To remove a plan or a selected plot note, use **More → Delete** in the inspector or right-click its node. The confirmation lists how many related planning notes will go to the vault trash with it.

**Living Atlas.** Run **Open Living Atlas** from the command palette or choose **Explore the map** in the showcase. Choose **New map**, select a vault image or import one, then **Create map**. Use **Add pin** to choose a Location note and place it on the image. Zoom, find a place by name, or follow its parent and sublocations without leaving the map. **Open location note** opens the entry separately. See [map properties](docs/properties.md#living-atlas).

**Chronicle audit.** Its Continuity section compares linked events and characters with known dates, and follows `part_of` links to find location cycles. Reports link to the notes involved; neither missing dates nor warnings change your notes.

## Dictionary

For a language you have invented. Two categories of the Encyclopedia hold it: **Language** and **Word**.

1. Make a **Language** with New entry. Fill in its `family` and `script` as text, and its `alphabet`: the letters in sort order, separated by spaces, for example `a b c č d`. A digraph counts as one letter when you list it (`a b ch c d`), and a letter outside the Latin order sorts where you put it. Set `hover_definitions` to `No` to keep its words from showing a definition on hover (empty counts as Yes).
2. Make a **Word** for each word. The note's name is the word, so a Word named `kelva` is the word kelva wherever you write it. Pick its `language`, then give its `meaning`, `pronunciation` (IPA or a respelling, without slashes), `part_of_speech`, `etymology` and `related_words`. `forms` lists inflected or alternative spellings that count as the same word.
3. **Dictionary** (Lorebook menu, Explore, or **Open dictionary**) is a tab with a language menu, a search box that matches the word, its forms and its meaning, and **Add word**, which opens the New entry form on a Word with the selected language filled in. Words are listed in the order of the language's alphabet, under a letter heading. Click a word to open its note (Ctrl or Cmd for a new tab). The list follows the note you have open, so an excluded folder such as the theme demo has a dictionary of its own.

In **Reading view**, a word of your dictionary written in a note is underlined with a dotted line; hover it for a small card with the word, its pronunciation, part of speech, meaning and language, and click it to open the Word note. Whole words only, any case, names and forms alike; a name of fewer than 3 characters is never marked, and neither are links, headings, code, the Properties and the Record block. When two languages spell a word the same, the card shows both. On a phone, tap once for the card and again to open the note. Live Preview and the editor are not marked: this is Reading view only.

Select a word in the editor and open the context menu: **Look up or add word** opens the Word if there is one, or starts the New entry form on a Word of that name. The command **Look up word** (in the command palette) searches every word by name, form, meaning or language. A selection must be one line of at most four words.

The dictionary reads only the notes of the world you are in and respects the Visible to setting. It never changes a note except through the New entry form. Turn it off in the settings under features ("Dictionary").

## Manuscript

Gather chapter notes into one book, with a contents page, drop caps and scene breaks. Quill and World Anvil's Manuscripts do this in a hosted editor; Lorebook does it from plain Markdown notes. The manuscript and the chapters are ordinary notes; compiling reads them and writes only the files it makes.

**A manuscript** is a note with `type: Manuscript`. That is not an entry type, so it stays out of graphs and Records.

```yaml
---
type: Manuscript
title: The Brackwater Book
subtitle: A Tale of Salt and Water
author: Ann Writer
cover_image: "[[book-cover.png]]"
dedication: For Mira
epigraph: |
  Salt keeps what water takes.
  - an old ferry saying
language: en
chapters:
  - "[[Night before]]"
  - "[[The ferry]]"
  - "[[The harbour]]"
  - "[[Afterwards]]"
---
```

`title` and `author` are the book's; `subtitle`, `cover_image` (EPUB only), `dedication`, `epigraph` and `language` (default `en`) are optional. `chapters` is the order of the book. Quote the links, as for any property that holds links. Use **New manuscript** (Lorebook menu, Create) to start one: it asks for the title and the author, and optionally a folder, whose notes become the chapters in natural order (`Chapter 2` before `Chapter 10`; the notes directly in the folder, not its subfolders). The note is made next to that folder, or in the vault root.

**A chapter** is any note. Its optional properties:

| Property | Meaning |
| --- | --- |
| `chapter_title` | The chapter's title. Without it: the note's first `# heading`, else the note's name. |
| `kind` | `chapter` (the default), `prologue`, `epilogue`, `interlude`, `foreword` or `afterword`. Only chapters are numbered ("Chapter 1", "Chapter 2"), so Chapter 1 is the first real chapter whatever comes before it. The others are named and unnumbered. |
| `part` | A part title, for example `Book One`. A new part starts where it changes; a chapter without one stays in the part before it, except an epilogue or an afterword, which ends it. |

**Compile manuscript** (Lorebook menu, Tools; it uses the open note when that is a manuscript, otherwise it asks which one) shows the chapter list with kind, number and word count, then writes the formats you tick into `06 - FILES/Manuscripts` (the Manuscripts folder under your files folder), named after the title:

- **Markdown note**: one note, with the contents as internal heading links and a `#` heading for each chapter. Its `compiled_from` property marks it as made here. If the compile used anything private (a chapter or an entry with `visible_to`, or a secret callout you may read), the note is made private to you.
- **HTML (print-ready)**: one self-contained file with no scripts and no fonts, in the system serif (Georgia, Garamond, Times New Roman). On screen it is a parchment-coloured page; printed it is 6 by 9 inch pages with margins, page numbers at the bottom centre, each chapter on a new page, drop caps, and widow and orphan control. **To make a PDF**, open the file in a browser, print, choose "Save as PDF", set margins to none and switch off headers and footers.
- **EPUB**: a valid EPUB 3 with a contents (`nav`), one page per chapter, a title page, the appendices and the cover picture.

Options: a title page (with the dedication and epigraph), a contents page, a **Cast list** ("Dramatis personae") and a **Gazetteer** at the back, and the mark between scenes (`* * *`, `❦`, `⁂`, `◆` or a blank line). The cast and the gazetteer list the entries the chapters name: every Character, and every Location, by name with its summary callout (the Argumentum). Your choices are remembered. Compiled files are derived: running it again replaces a file it made earlier, but a file with the same name that Lorebook did not make is never touched; the new one gets a number (`The Book 2.html`).

**Writing for the book.**

- A line that is only `* * *`, `***`, `---`, `___`, `# # #` or `⁂` is a scene break. Several in a row count as one, and one at the start or end of a chapter is dropped. The first paragraph of a chapter and the first after a break are not indented; the first of a chapter gets a drop cap.
- `[[Links]]` become plain text (the alias if there is one, otherwise the name). The notes they name feed the cast and the gazetteer.
- Left out of the book: the properties, the first `# heading` (it is the title), the auto-generated Record, `%% comments %%` and `<!-- comments -->`, and the pictures and embeds (see below).
- Letters, messages and emails: a callout of the type `letter`, `message` or `email`, with an optional title, becomes an indented, ruled block.

```markdown
> [!letter] From the Council
> Dear Ilsa,
>
> Please come at once.
```

- Emphasis (`*em*`, `_em_`, `**strong**`, `~~strike~~`), inline code, web links, quotes, flat lists, `###` headings and hard line breaks (two spaces or a backslash at the end of a line) work. A single line break inside a paragraph is a space, as in Markdown.

**Privacy** is the one of the player export. A chapter you may not see is left out and marked as skipped in the list, and a link that does not resolve is flagged. Entries you may not see are left out of the cast and the gazetteer. Secret callouts meant for other people are removed. The option **Leave out every secret callout** (on by default) removes them all, yours too, which is what a book for readers wants; turn it off to keep the secrets your own name may read. With no name set on this device privacy is off and nothing is hidden by it.

**Not supported in this version:** pictures and embeds in chapters (they are dropped), tables and footnotes (passed through as plain lines of text), nested lists (flattened), raw HTML (shown as text), and Word export. For a Word file, or anything else, compile the Markdown note and convert it with Obsidian's Pandoc plugin. The compiled file is on its own: nothing in the manuscript or the chapter notes is changed. Turn the feature off in the settings under features ("Manuscripts").

## Calendar

Lorebook knows the twelve month names of your world. The Calendar settings go further, and every part is optional: with nothing set, dates read and look exactly as before.

- **Weekday names**, separated by commas, and the **first weekday**: the weekday of day 1 of month 1 in year 1. Any number of weekdays works.
- **Days in each month**: twelve numbers, one for each month. Once they are set, the audit reports a `start` or `end` whose day does not exist ("day 31 is past the end of Serpen in year 853"), and a month may be longer than 31 days (up to 99). Without them, any day from 1 to 31 is accepted, and the date calculator counts 30 days to a month.
- **Leap years**: every N years (a year divisible by N, counting from year 1) the chosen month gets extra days. Year zero and years below it are never leap years. A leap day written in a year that is not a leap year is reported by the audit as an invalid leap day.
- **Eras**: one per line, `Name | short | start year`. A year takes the last era that started on or before it, and the first year of an era is year 1 of it, so with `Age of Sails | AS | 1` the year 853 reads "853 AS". A year before the first era stays a plain number.

An example, for a world with a five-day week and a leap day every four years:

```
Weekday names:    Moonday, Fireday, Waterday, Windday, Earthday
First weekday:    Moonday
Days in each month: 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 35
Leap years:       every 4 years, month 12 (Studen), 1 extra day
Eras:             Age of Sails | AS | 1
                  Age of Ash | AA | 700
```

A full date such as `0853-09-19` displays the day, month and era from your calendar. A year-only date such as `0853` displays just the year and its era. Lorebook preserves that precision when saving and allows either format at either end of an inclusive date range.

Enter either format in the shared **Date** field at the top of a note or Lorebook view. In World Graph, **Date** opens the **From** and **To** fields for a local range. Type a full date to filter to the day, or move the slider to choose a year.

**Calendar view.** Open **Calendar** under Explore to browse a month. Day-specific character birth dates recur as birthdays, and events appear on their recorded date. The grid uses the configured month lengths, weekdays, leap years and eras.

**Date calculator.** Open **Date calculator** under Tools or use it next to the Calendar grid. It compares dates, adds or subtracts time, and calculates an entry's age from its `start`. With a year-only input, differences and ages are approximate. Adding days or months can return a range of possible dates.

## Lorebook menu

Open **Lorebook menu** with Ctrl + [ (Cmd + [ on a Mac), from the command palette, or from the Lorebook ribbon icon. The shortcut can be changed under Settings, Hotkeys. Search for a command by name, including **Story Threads**, **Living Atlas**, **Audit the chronicle** and **Manage entry templates**. Enter runs the first match.

The menu is one line per function, so it fits on a screen. Hover or focus a function and the line under the list says what it does. It is grouped by what you are doing:

- **This note**: while a lore entry is open, its own functions come first (Edit this entry, Folio, Relations wheel, Family tree, boards, Refresh this Record). **Visible to** sits under them: three buttons, Only me, Everyone and Choose…, with the current choice marked and named. The top right says which note is open, and a small mark says whether privacy is on for you ("You: Nikita") or off.
- **Create** and **Explore**: new entries and templates; the views and maps.
- **Radio**, **Tools** and **Set up**: folded until you open them. Radio is one row: the radio, play, skip and shuffle, and the Spotify connection. Tools holds the missing names, the audit, the date calculator, Record refresh, Tidy family links and Export for a group. Set up has the look switch, the Lorebook settings and the vault setup.
- The family tree and the faction chart have a small side-panel button on their line.
- **Recent** shows the last four functions you used. Searching opens every section. Arrow keys move between buttons, and Enter in the search box runs the first match. The folded or open state of each section is remembered.

The command palette lists the menu, New entry, Edit this entry, Look up word, Toggle radio and Open Living Atlas by default. To list every command there, turn on "Show every command in the command palette" and reload Obsidian.

## Radio

An optional docked player that plays the Spotify songs listed in the "Theme song" sections of your notes. Drag it by its header (or the mini strip) to put it anywhere; it remembers the place, and double-clicking the header sends it back to its corner. Dragging is off on a phone. It is off by default. Turn on "Open the radio at start" in the settings, or open it from the Radio item in the status bar or from the command palette.

- Stations: This note (the songs of the open note), All songs (every song in the vault), or a Category (the songs of notes with that `category` property). Notes in your excluded folders are left out.
- Shuffle and loop: the queue is shuffled by default and starts again when it ends. Turn shuffle off to play in note order.
- Player: it uses the Lorebook look, with a progress bar, transport buttons and an up next list.
- Two engines, switched with the headphones button in the panel:
  - Spotify app (full tracks): the radio controls your own Spotify app through the Spotify Web API, so full tracks play. It needs Spotify Premium and the Spotify app open on this computer. Create a free app at developer.spotify.com/dashboard, add the redirect address `obsidian://lorebook-spotify` to it, paste its Client ID in the plugin settings ("Spotify app (full tracks)") and press Connect. The sign-in happens in your system browser. The tokens are kept in the plugin's `spotify.json`. Disconnect removes them.
  - Preview: 30 second previews in an isolated web view. Obsidian has no support for protected audio, so full tracks cannot play inside Obsidian. This engine is used when you are not connected to Spotify. An optional "Log in" button signs you in to Spotify in that web view; the login is kept in the web view's own storage.
- Mobile: the features that need a desktop webview (remote control, progress, auto advance) are not there. On mobile the radio falls back to a plain Spotify player.

Limits:

- Full tracks play only through the Spotify app engine. Inside Obsidian (Preview engine) Spotify plays 30 second previews.
- Autoplay and play button detection rely on Spotify's embed page. If Spotify changes that page, they may stop working. The "Show player" option then lets you press play yourself.
- Auto advance applies to tracks and episodes. For albums, playlists and shows, Spotify moves between the parts itself, so use Next.
- Closing the dock stops playback. Use the mini strip to keep music going while the dock is out of the way.
- The radio only reads your notes. It never writes to them.

## Transcription (local)

Lorebook can turn a session recording (m4a, mp3, wav and most other audio) into the session transcript note that **Session review** reads, without leaving Obsidian and without sending the audio anywhere. It is desktop only: on a phone or tablet the settings section just says so, and no command is added.

It wraps what a manual pipeline does: [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (CTranslate2) with audio decoded by ffmpeg to 16 kHz mono float32. The model is `medium` by default (`small` and `large-v3` are offered), the language is Russian by default (English or automatic detection are choices), and it runs `int8` on the processor with one thread per logical core, or `float16` on an NVIDIA GPU when one can be used.

**Set it up once.** Open the settings, **Transcription (local)**. The section shows what it found on this computer (Python 3.9 to 3.14, ffmpeg, an NVIDIA GPU, free disk space), then **Install** opens a plan before anything happens: the steps, the size of each download, the hosts, the folder and a rough time. You confirm with **Install** or leave with **Cancel**. The steps are: make a private Python environment, install the pinned speech libraries from pypi.org, download the model from huggingface.co, write the transcription script and run a one-second self-test. If ffmpeg is missing the plan offers a small ffmpeg inside the engine (about 30 MB), so you need nothing else; without it the audio is still decoded by the PyAV library that comes with faster-whisper. If an NVIDIA GPU is found the plan can also add the CUDA libraries (about 1.3 GB). That optional part has not been verified on a real machine; the processor is used if it does not work.

Approximate downloads: the speech libraries about 0.3 GB, then the model: `small` about 0.5 GB, `medium` about 1.5 GB, `large-v3` about 3 GB. The install can be cancelled and run again: finished steps are skipped and an interrupted model download carries on where it stopped. A failure shows a short readable reason, never a Python traceback, and a **Copy details** button for the full output.

**Where it lives.** The engine is kept in a folder of its own, outside the vault, on this device only, because the vault may be synced and a Python environment with multi-gigabyte models must never be:

| System | Default folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Lorebook\transcribe` |
| macOS | `~/Library/Application Support/Lorebook/transcribe` |
| Linux | `$XDG_DATA_HOME/Lorebook/transcribe`, else `~/.local/share/Lorebook/transcribe` |

It holds `venv/` (the Python environment), `models/`, `engine.json` (versions, installed model, device, install date and the last measured speed), `transcribe.py` (written by the plugin, so it always matches the plugin's version) and `jobs/` (one folder per transcription). **Open folder** in the settings shows it, and you can choose another folder, but never one inside the vault. The choice is a device-local setting (`transcribe.json`). **Uninstall** shows the size and deletes the folder after you confirm.

**Transcribe a recording.** Run **Transcribe a recording…** (command palette, or the Lorebook menu under Tools). Choose the file with **Browse…** or paste its path: it can be anywhere on the computer, such as Downloads, or inside the vault. It is read where it is and **never copied into the vault**; the note names only the file. Then set the note name and date (the recording's date from the file name or the file's date is the default), an optional in-world date, the model, the language and two switches:

- **Use vault names to help recognition** (on): gives the recogniser a short prompt (about 200 tokens at most) of your world's note titles and aliases, most linked first and those under the campaign folder preferred, honouring the excluded folders. This is what stops Касандра being heard as Александра.
- **Correct names afterwards** (on): a conservative pass that nudges a capitalised word that is one or two letters from a name in your notes to that name, keeping its case ending (Кассандру becomes Касандру). It leaves common words, words of up to four letters, names that already match (Шах, Шаха), anything ambiguous and anything too far (Кантеляритетальная) alone. The recognised text is kept in the job, every correction is listed ("12 names corrected, review") and you can switch single corrections off and rewrite the note.

The progress view shows the audio processed, elapsed time, speed (times real time) and the time left, using the speed measured on the previous run until the first minutes of this one have been measured. How fast it is depends entirely on the computer; a long session can take hours on a processor. You can close the window: the job keeps running and the status bar shows it. **Pause** stops the engine and keeps everything recognised so far; **Cancel** also keeps it. Each finished segment is written at once to `jobs/<id>/segments.jsonl`, so a crash, a PC sleep or closing Obsidian loses nothing: starting the same recording again (or **Continue** in the window) carries on from the end of the last finished segment, in the same job.

When it finishes, the note is written to `01 - Campaigns/Session recordings` in the format of the existing transcript notes: properties (`tags: session-transcript`, `recording`, `recorded`, `duration`, `transcribed_with`, `status`, and `in_world_date` if you gave one), a title, a short introduction, and paragraphs that start with `**[hh:mm:ss]**`. A new paragraph starts after six seconds of silence or after 75 seconds of speech. You can open the transcript or Session review from the window. A note is never overwritten: a second one gets a number.

**Privacy.** The audio and the transcript never leave the computer. Transcribing uses no network at all: the engine is started in Hugging Face offline mode with `local_files_only`. The network is used only while you run the install you confirmed in the plan, to pypi.org (and files.pythonhosted.org) for the Python libraries and to huggingface.co (and its download servers) for the model. The recordings folder stays excluded from the world, the player export and Hindsight.

**Pinned versions.** `faster-whisper 1.2.1` and `ctranslate2 4.8.5` are pinned; everything else is left to pip inside safe bounds. All of them are constants at the top of `src/transcribe-setup.js` and should be checked whenever the plugin is updated.

**Uninstall.** Use **Uninstall** in the settings, or delete the engine folder yourself. Nothing else was installed: the environment is private to the folder and your own Python is not changed.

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
- Local transcription is desktop only; on a phone or tablet it is hidden and the plugin loads as usual.

## Known limits

- The Record sentences are in English.
- Built-in forms cover Encyclopedia, Location and History. Use **Manage entry templates** to add categories or types and choose their fields; specialized views still use their documented property names.
- The built-in relation properties are fixed. Add your own with the Extra relations setting.
- There are always twelve months.
- File explorer marks show folder icons, category initials on lore entries, **M** for maps and **I** for images. Other notes show their type's initial or **N**. Other attachments show a file icon.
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

Network use. Session processing sends requests only to the endpoint you configure under Session processing in the settings, and only once you turn it on (and, for a remote host, confirm that host); the Test connection button sends one short test message. The local transcription install (see Transcription (local)) uses the network only while you run the install you confirmed in its plan: `pypi.org` and `files.pythonhosted.org` for the Python libraries and `huggingface.co` and its download servers for the model; transcribing itself uses none, and your recordings and transcripts are never uploaded. Apart from those, the only network requests are for the Spotify song cards and the radio. When a card is shown, the plugin asks Spotify's public oEmbed address on `open.spotify.com` for the song title, and loads the cover thumbnail from Spotify's image servers. The player itself loads from `open.spotify.com` only when you press play on a card. Titles are cached in the plugin's settings, and thumbnails are kept in memory for the session. The radio, if you use it, loads `open.spotify.com` in an isolated webview with its own storage, and only after you open the radio. If you connect the Spotify app engine, the plugin also contacts `accounts.spotify.com` (sign-in and token refresh) and `api.spotify.com` (playback control and state). These two are contacted only after you press Connect, and the sign-in itself happens in your system browser. Nothing is requested if no note contains a Spotify player and you do not open the radio, or if you switch the cards off. There is no telemetry, no analytics and no account. The fonts are inside `styles.css`, so no font is fetched.

Writes. Lorebook writes to existing entries only in these ways:

- the Record block at the end of entry and Chronicle Planner notes, including the **Refresh record blocks in all notes** command;
- cover sync, which adds or swaps the picture line under the title to follow `cover_image`, unless you turn it off;
- the guided editor, when you press Create or Save. Save writes only the parts you changed;
- the Relationship Matrix, when you add or remove a relationship. It updates the relevant character notes and rebuilds their Records;
- Missing names, when you press Write, Quick stub or Write them all as stubs: a new note, never over an existing one;
- Session review, when you press Apply and confirm: the lines shown, added under a `## From session` or `## Ideas` heading, an empty property filled, a tie added on both notes, a new stub note, and `<date> session notes.md` and the review file in the recordings folder. **Revert this session** undoes it while the notes are unchanged;
- Transcribe a recording, which makes one new transcript note in the recordings folder and writes its engine, models and job files into the engine folder outside your vault. It never copies the recording into the vault;
- Folio, which saves a new PNG picture and never touches a note;
- Manuscript, which makes a new note (New manuscript) and writes compiled Markdown, HTML and EPUB files into the Manuscripts folder. It replaces only a file it compiled earlier, and never changes a chapter or the manuscript note;
- Living Atlas, when you explicitly save a location pin, which changes only `atlas_map`, `atlas_x` and `atlas_y`;
- the privacy commands (Make private, Make public, Show this note to) and the "Visible to" choice in the entry form, which change only `visible_to` and, when a note has no author, `author`;
- Export for a group, which writes a new vault folder you choose, outside your vault, and nothing inside your vault. Your name is stored in this device's local storage, not in a file of the vault.

**New map** creates a map note in `03 - Atlas`, even when started from **00 - Theme demo**. **Choose vault image** links to an existing image without moving it. **Import image** copies it to `06 - FILES/Images` (the Images folder under your files folder). Existing files are not replaced.

Vault setup creates folders and bases that do not yet exist, and never overwrites. The plugin does not read or write anything outside your vault, other than its own settings file and, only when you run Export for a group, the export folder you pick.

## Plugin data files

Lorebook stores shared settings in `data.json`, including the world, theme, privacy groups and most feature switches. The plugin folder also holds six other files.

| File | Contents |
| --- | --- |
| `workspace.json` | Recent commands, view options, graph positions and last-used folders. |
| `spotify.json` | Spotify cards, radio preferences and Spotify sign-in. |
| `cache.json` | Song details and automatic portrait crop measurements. |
| `session-llm.json` | The API key of the session-processing endpoint, if you entered one. |
| `continuity.json` | What you told the Continuity desk to leave alone ("One-sided on purpose", "Not a mistake"): a list of issue ids under `continuityAcked`. Delete an id to bring that issue back. |
| `transcribe.json` | Your choices for local transcription: engine folder, Python and ffmpeg paths, model, language and device. The engine itself is outside the vault (see Transcription (local)). |

Obsidian Sync can carry `data.json` to other devices. Each device keeps its own copies of the other files; `continuity.json` is a plain file in the plugin folder, so a file-level sync such as Syncthing carries it along unless you exclude it.

## Tests

`test/smoke.js` loads the plugin against a small stand-in for the Obsidian API and checks that settings load, that the Record writer and cover sync work, that the editor's song and summary helpers work, and that the radio's song parser, shuffle and queue builder work. Run it with `node test/smoke.js`. It does not test anything that draws in the Obsidian window.

## Repository layout

| Path | What lives there |
| --- | --- |
| [`src/`](src/) | Plugin JavaScript modules. Start at `plugin.js` for commands and feature registration. |
| [`styles/`](styles/) | Stylesheet sources for the themes, note UI and workspaces. |
| [`scripts/`](scripts/) | Build tools and the dev vault installer. |
| [`test/`](test/) | Smoke tests and feature regressions. |
| [`docs/`](docs/) and [`examples/`](examples/) | Guides, sample notes and the showcase vault content. |
| `lorebook-web/` | Companion web app with its own package and tests. |
| `archives/` | Local release bundles and ZIPs, ignored by Git. |

Run `node scripts/build.js` to regenerate `main.js` and `styles.css` at the repository root. The build preserves the stylesheet order listed in `scripts/build.js` and applies the optional Chronicle look's selector gate. Run `node scripts/build.js --check` to verify that both checked-in files match their sources.

### Trying a build in a vault that uses BRAT

`node scripts/dev-plugin.js on` installs this repository as a second plugin, **Lorebook (dev)**, and switches the vault over to it. It has a separate plugin ID, so BRAT updates the released copy independently. Use `--vault <path>` to select a vault. Both `on` and `sync` build and copy `main.js` and `styles.css` into the dev plugin. `off` re-enables the released plugin and copies back shared settings. Each copy keeps its own workspace, Spotify and cache data. The previous released settings are saved as `data.json.before-dev`. Reload Obsidian after switching or syncing. Use `status` to see which copy is enabled.

## Credits and license

Lorebook is released under the MIT license; see `LICENSE`. The look is modelled on Kievan Rus chronicles and Church Slavonic manuscripts. The embedded fonts, Monomakh, Ponomar, Alegreya and Underdog, are under the SIL Open Font License 1.1, and their copyright belongs to their authors.

To publish the plugin to the community directory, see [docs/PUBLISHING.md](docs/PUBLISHING.md).

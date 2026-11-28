# Lorebook

Lorebook is a theme and a plugin for Obsidian, made for people who keep a fictional world in their vault.

The theme is a parchment style modelled on Kievan Rus chronicles: warm vellum paper, brown ink, red rubrics, and Church Slavonic letterforms. The plugin adds tools for worldbuilding notes: a generated summary of each note's relations, two-way links between entries, in-world dates, and a guided form for new entries.

The theme and the plugin are separate. The theme works alone, but several of its features need the plugin.

## Features

- Record block: a collapsed callout at the end of each entry, rebuilt from the note's properties as plain sentences with links.
- Ties panel: shows an entry's relations in both directions, including the ones other notes name back to it.
- In-world dates: shows a date such as 1204-05-15 beside the property in your own calendar, with your own month names.
- New entry (guided): a form that creates a note with consistent properties, in the right folder.
- Chronicle audit: lists missing entries, one-sided ties, malformed dates, unfinished entries and missing pieces.
- Contents list (reading view and Live Preview): a numbered list of the note's sections in the margin.
- Record shelf under portrait covers: the Record folds under the cover picture of portrait notes.
- Spotify song cards: replaces embedded Spotify players with a light card that loads the player on request.
- Colour picker: sets the paper and accent colours for light and dark mode.
- Cover shape: detects whether a cover picture is landscape, portrait or square, and the theme lays the page out to match.
- Category marks in the file list: a small letter before each entry's name.
- Fold properties: folds the Properties panel when a note opens.

## Install

The repository holds the plugin in `plugin/` and the theme in `theme/`. Install both for the full result.

### With BRAT

BRAT installs plugins and themes straight from a GitHub repository.

1. Install the BRAT plugin from Obsidian's community plugins and enable it.
2. Open the BRAT settings and choose "Add beta plugin". Enter this repository's address, `OWNER/lorebook-obsidian`, and confirm.
3. Choose "Add beta theme" and enter the same address.
4. Enable Lorebook under Community plugins, and pick Lorebook under Settings, Appearance, Themes.

BRAT downloads from the repository's releases. For this to work, each release must carry `main.js` and `manifest.json` from `plugin/` and `theme.css` and `manifest.json` from `theme/` as attached files. Because both folders contain a file called `manifest.json`, you may need to publish the plugin and the theme as separate releases or repositories. See the BRAT documentation for the details.

### By hand

1. Copy the `plugin/` folder to `.obsidian/plugins/lorebook/` in your vault. `main.js` and `manifest.json` must sit directly inside it. `smoke.js` and `versions.json` are not needed there.
2. Copy the `theme/` folder to `.obsidian/themes/Lorebook/`. `theme.css` and `manifest.json` must sit directly inside it.
3. In Obsidian, open Settings, Community plugins, turn on community plugins if you have not, and enable Lorebook.
4. Open Settings, Appearance, and choose Lorebook under Themes.

The `.obsidian` folder is hidden on some systems. Show hidden files in your file manager to find it.

## Quick start

1. Run "New entry (guided)" from the command palette, or click the feather icon in the left ribbon.
2. Pick a type and category, give the entry a name, and fill in any fields you know. Everything except the name is optional.
3. Create the note. It opens with its properties filled in, and a Record block appears at its end a moment later.
4. Open a second entry and list the first one in a relation property such as `allies`. The Ties panel on the first entry now shows the second.

The `examples/` folder holds three small notes you can copy into a vault to see the result: a character, a faction and a location. They link to each other by file name, so copy all three together. When you copy an entry for real use, rename the file to the entry's name, because the Record uses the file name in its sentences.

## Settings

Open Settings, Lorebook. The options are in four groups.

**Colours.** Paper and accent colours for light and dark mode. Each has a Reset button that returns it to the theme's own colour.

**Features.** Switches for the Spotify cards, folding of Properties, the Ties panel (and whether it starts folded), the contents list, category marks, in-world dates, and cover shape detection. After changing a switch, reload Obsidian.

**New entries.** The folder where the guided command saves each type of note.

**World.** These settings describe your own vault, and they apply as soon as you change them:

- Entry types: the `type` values that mark a note as an entry. Default: Encyclopedia, Location.
- Excluded folders: folders whose notes are left out of the Ties panel and the audit. Default: `00 - Theme demo`.
- World name: optional, added to the Record sentence for locations.
- Use month names for in-world dates: turns the date text on or off.
- Month names: exactly twelve names, separated by commas.
- Date properties: which properties get the in-world date text. Default: start, end.
- Extra relations: your own relation properties, as a JSON object from property name to phrase. For example `{"patrons": "is supported by"}`.

An invalid entry in a text field is not saved. When you leave the field, you see a message and the previous value returns.

## Note properties

The plugin and the theme read a small set of properties: `type`, `category`, `status`, `start`, `end`, `era`, `cover_image`, `complete`, and a group of relation properties such as `allies` and `members`. Only `type` is required. The full list, with allowed values and what each one does, is in [docs/properties.md](docs/properties.md). The guided command is described in [docs/new-notes.md](docs/new-notes.md).

## Compatibility

- Obsidian 1.5.0 or later. The plugin is not marked desktop-only, but it has been used mainly on desktop. Check mobile before relying on it.
- The card styling for Bases applies only in versions of Obsidian that have Bases.
- The Style Settings plugin is optional. The theme offers extra options when it is installed.
- Spotify cards need network access. Titles and pictures come from Spotify's public oEmbed address and are cached in the plugin's settings.

## Known limits

- The Record block is the only thing the plugin writes into your notes. Everything else is display only. The Record sentences are in English.
- The guided form knows two types, Encyclopedia and Location, with fixed categories and fields. The entry types setting changes which notes count as entries, not which forms exist.
- The built-in relation properties are fixed. Add your own with the Extra relations setting.
- There are always twelve months.
- Category marks in the file list use an internal part of Obsidian's file explorer. A future Obsidian update could stop them from showing. Nothing else depends on it.
- The contents list appears in reading view only, and only for notes with at least three level-2 headings.
- Changes to the Record sentences, such as the world name, reach existing notes only when you run "Refresh record blocks in all notes".
- The excluded folders setting does not stop the Record writer. Notes of an entry type get a Record block wherever they are.
- The CSS classes and callout type that the plugin adds keep the prefix `azur`, for example `azur-auto`. The theme depends on those names.

## Tests

`plugin/smoke.js` loads the plugin against a small stand-in for the Obsidian API and checks that settings load and that the Record writer works. Run it with `node plugin/smoke.js`. It does not test anything that draws in the Obsidian window.

## License

The plugin and theme code are released under the MIT license. The fonts embedded in the theme are under the SIL Open Font License 1.1.

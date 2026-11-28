# Lorebook theme

A parchment theme styled after Kievan Rus chronicles: warm vellum paper, iron-gall ink, cinnabar red rubrics, and letterforms taken from Church Slavonic manuscripts. It has a light mode (vellum) and a dark mode (a chronicle read by candlelight).

## Install

Copy this folder to `.obsidian/themes/Lorebook/` in your vault, so that `theme.css` and `manifest.json` sit directly inside it. Then open Settings, Appearance, and pick Lorebook under Themes.

## Needs the Lorebook plugin

The theme styles plain notes by itself. These parts also need the Lorebook plugin from this repository:

- The Ties panel (two-way relations).
- The margin contents list.
- Song cards that replace embedded Spotify players.
- The colour picker for paper and accent colours.
- Cover shape detection (landscape, portrait or square covers).
- Category marks in the file list, in-world dates, the chronicle audit and the Record block styling.

The plugin adds CSS classes and data attributes with an `azur-` prefix. The theme depends on those names, so they are kept as they are.

## Fonts

The fonts are embedded in `theme.css` as base64 woff2 (Latin and Cyrillic subsets), so they load offline and are not blocked by Obsidian's content security policy. This is why the file is large, about 750 KB.

- Monomakh for headings
- Ponomar for labels and small interface text
- Alegreya for body text
- Underdog for the note title and the initial of the summary

All four are licensed under the SIL Open Font License 1.1.

## Style Settings

The theme works without the Style Settings plugin. When Style Settings is installed, it offers options such as the grain strength, page width, justified text, small capitals, Old Cyrillic section numbers and the red initial in the summary.

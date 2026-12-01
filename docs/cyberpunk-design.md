# Lorebook Cyberpunk design guidelines

Cyberpunk uses compact navigation, high-contrast reading surfaces and sharply framed overlays. Use the same hierarchy in Obsidian’s built-in views and Lorebook’s tools, from the command palette to the World Graph.

## Typography

| Role | Typeface | Use |
| --- | --- | --- |
| Display | Unbounded, weight 650–700 | Note titles, primary headings, dialog titles and feature names |
| Reading and interface | Manrope, weight 400–800 | Prose, descriptions, forms and button labels |
| Data and navigation | Platform monospace | Code, shortcuts, dates, tabs, menu rows and compact metadata |

Unbounded and Manrope are embedded in `styles.css` under the SIL Open Font License 1.1. Use the font stacks in the theme so missing glyphs fall back to the platform fonts. Preserve the casing of note titles, names and prose. Reserve spaced capitals for short section labels.

## Colour

| Role | Dark | Light | Application |
| --- | --- | --- | --- |
| Page | `#0b0e18` | `#eef3fa` | Reading and editing |
| Chrome | `#070a12` | `#d8e2f1` | Window rails, sidebars and tab bars |
| Panel | `#141a2b` | `#f9fbff` | Menus, dialogs and raised cards |
| Text | `#edf3ff` | `#14223b` | Primary text |
| Cyan | `#5be9f1` | `#00637a` | Links, focus and the edge of selected rows |
| Magenta | `#ff72c6` | `#8b165e` | Primary actions and key headings |

Use shared Obsidian and Lorebook tokens so controls inherit the active mode. Use semantic pigments for errors, warnings, success and relationship types. Pair colour with labels, icons or a visible shape change. Maintain at least 4.5:1 contrast for normal text in both default palettes.

## Surfaces and interaction

- Use square corners and thin borders. Reserve the cyan-to-magenta top rail and diagonal corner mark for overlays and floating panels.
- Give active tabs, selected results and focused controls a visible edge. Keep keyboard focus visible and preserve the native geometry of controls.
- Use the 24 px grid on spatial views such as Canvas, World Graph and Living Atlas. Use quiet backgrounds behind prose, and keep images at their original colour.
- Fit labels, menus and forms to narrow panes and mobile devices. Keep typography readable as space contracts, and allow controls and labels to wrap.
- Keep decorative effects static. Use typography, outlines and contrast to distinguish states.

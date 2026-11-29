# Creating and editing notes with the guided command

The guided command builds a new entry from a form, and the same form edits an entry that already exists. It writes the properties in a consistent order, chooses the right folder, and adds a summary callout if you give one. It never overwrites an existing note.

## Open the form

Either of these opens it:

- Run "New entry (guided)" from the command palette.
- Click the feather icon labelled "New entry" in the left ribbon.

## Fill in the form

1. **Type.** Choose `Encyclopedia` or `Location`. Changing the type resets the category and the fields below it.
2. **Category.** The list depends on the type. Encyclopedia offers Character, Faction, Species, Item, Event and Concept. Location offers Kingdom, Region, City and Landmark.
3. **Name.** Required. This becomes the file name and the title of the note. Any of these characters is removed from it: `\ / : * ? " < > | # ^ [ ]`. Pressing Enter in this field creates the note.
4. **Fields.** The form shows the fields for the chosen category. See the tables below. Leave any of them empty.
5. **Cover picture.** Optional. "Choose from vault" lists the pictures already in the vault, searchable by name. "Add from computer" copies a picture into the pictures folder (see below) and chooses it. "Clear" removes the choice. A chosen picture is written to `cover_image` and shown as `![[name|300]]` on the line under the title.
6. **Argumentum.** Optional. One or two sentences. If you write something, it is added to the note as a `> [!summary]` callout under the title. The styling shows that callout as the Argumentum.
7. **Theme songs.** Optional. Paste Spotify links, one per line (a track, album, playlist, episode, show or artist link, or a `spotify:` address). Each becomes a Spotify player under a `## Theme song` heading, which the plugin shows as a song card. Lines that are not Spotify links are ignored, and a link given twice is kept once.
8. **Finished.** A switch that sets `complete`. It is off for a new entry.
9. **Create.** The note is created and opened.

### How values are entered

| Field kind | What to type |
| --- | --- |
| List | Words separated by commas. Written as a YAML list. |
| Links | Note names separated by commas. Each is written as a quoted wiki link, such as `"[[Saltreach]]"`. The target does not need to exist yet. |
| Link | One note name. |
| Date | An in-world date as `YYYY-MM-DD`, or nothing. Any other format is refused with a message. |
| Number | Stored as written. |
| Choice | Pick from the list. The first, blank choice leaves it unset. |

## Edit an existing entry

The same form opens filled with an entry's current data. Either of these opens it:

- Open the note and run "Edit this entry (guided)" from the command palette.
- Right-click the note in the file list, or use the menu of its tab, and choose "Edit entry".

The fields start with the values already in the note, including the summary, the cover picture, the theme songs and the Finished switch. Change what you want and press Save.

Things to know:

- Only the changed parts are written. A property you did not touch keeps its exact text, and so does the rest of the note. If nothing changed, the form says "Nothing to change" and the note is left alone. When something changed, `updated` is set to the current time.
- The name cannot be edited here. To rename the entry, rename the note itself.
- The type cannot be changed. Changing the category keeps the values you have entered.
- A value that is not in the list of choices, such as a status you typed by hand, stays selectable so it is not lost.
- Theme songs written as Spotify links, one per line, become a Theme song section. If the note already has one, its players are replaced by the new list, and any other text in that section stays. Emptying the box removes the players, and the heading too when nothing else is under it.
- Clearing the cover picture removes the picture line under the title. Choosing a new one adds or swaps it, as described below.
- A note whose `type` is not one of the known types is refused with a message.

## Fields by category

Encyclopedia entries always have these common fields, written after the category's own fields: `era` (list), `start` (date), `end` (date) and `associated_locations` (links).

| Category | Fields |
| --- | --- |
| Character | `species` (link), `role` (list), `status`, `mentors`, `members`, `subordinates`, `threat_level` |
| Faction | `faction_type`, `status`, `allies`, `rivals`, `creators`, `parent_factions`, `threat_level` |
| Species | `status`, `related_to` |
| Item | `owners`, `derived_from`, `used_by` |
| Event | `participants`, `factions_involved`, `caused_by`, `led_to` |
| Concept | `related_to` |
| Kingdom, Region, City, Landmark | `part_of`, `governing_faction`, `population`, `safety_rating` |

Locations have no common fields. The allowed values for each choice are listed in [properties.md](properties.md).

## What the note looks like

For an Encyclopedia character the result is shaped like this:

```markdown
---
type: Encyclopedia
category: Character
species:
role:
  - Ferrywoman
status: Alive
mentors: []
members: []
subordinates: []
threat_level: Low
era: []
start: 1162-03-09
end:
associated_locations: []
cover_image: ""
complete: false
created: 2026-01-10T09:00
updated: 2026-01-10T09:00
---

# Ilsa Vandrel

> [!summary]
> The text you typed in the Argumentum box.
```

The note always includes a `cover_image` property, empty when you chose no picture, `complete` (false unless you turned on Finished), and the creation time in both `created` and `updated`. A few seconds later the plugin appends the Record block described in [properties.md](properties.md#the-record-block).

## The picture under the title

The picture under the title follows `cover_image`. When you set or change the property later, the plugin adds the picture line under the title if it is missing, or swaps the file in the existing line and keeps its width. An empty `cover_image` leaves the note alone, so a note without a picture stays without one. A note whose first line of content is not a `# Title` is not touched. The switch "Keep the cover picture in step with the property" in the settings turns this off.

## Where the note is saved

Each type has its own folder, set in the plugin settings under New entries. The defaults are `04 - Encyclopedia` for Encyclopedia and `03 - Atlas` for Location. Change them to match your vault. If a folder setting is empty, the folder is named after the type. The folder is created when it does not exist.

Pictures added from the computer are copied to the folder set under "Folder for new pictures". The default is `05 - Files`. If the file name is taken, a number is added to the new one, so nothing is overwritten.

If a note with the same name already exists in that folder, the command opens it and shows "already exists" instead of creating a second one.

## Limits

- The form knows two types, Encyclopedia and Location, with the categories and fields above. The "Entry types" setting controls which notes the plugin treats as entries, but it does not add new forms. A note of any other type can still be written by hand.
- The edit form covers the same fields as the new entry form. Other properties and the body text are edited in the note as usual.
- A schema for other types or fields can be supplied as a `schema` object in the plugin's `data.json`, in the same shape as the built-in one. This is not exposed in the settings tab and is not checked for mistakes.

## Relations in the form

Characters and factions have a "Relations" section in the New entry and Edit entry forms. Each field takes comma separated note names and says in one line what it means and which colour it has on the relations wheel: family (purple), allies and friends (green), respect, mentors, subordinates and member of (gold), rivals and enemies (red), deep hatred (black), afraid of (orange), romantic (pink) and complicated (blue). Fields you leave empty are not written to the note.

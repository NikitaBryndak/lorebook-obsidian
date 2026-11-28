# Creating notes with the guided command

The guided command builds a new entry from a form. It writes the properties in a consistent order, chooses the right folder, and adds a summary callout if you give one. It never overwrites an existing note.

## Open the form

Either of these opens it:

- Run "New entry (guided)" from the command palette.
- Click the feather icon labelled "New entry" in the left ribbon.

## Fill in the form

1. **Type.** Choose `Encyclopedia` or `Location`. Changing the type resets the category and the fields below it.
2. **Category.** The list depends on the type. Encyclopedia offers Character, Faction, Species, Item, Event and Concept. Location offers Kingdom, Region, City and Landmark.
3. **Name.** Required. This becomes the file name and the title of the note. Any of these characters is removed from it: `\ / : * ? " < > | # ^ [ ]`. Pressing Enter in this field creates the note.
4. **Fields.** The form shows the fields for the chosen category. See the tables below. Leave any of them empty.
5. **Argumentum.** Optional. One or two sentences. If you write something, it is added to the note as a `> [!summary]` callout under the title. The theme shows that callout as the Argumentum.
6. **Create.** The note is created and opened.

### How values are entered

| Field kind | What to type |
| --- | --- |
| List | Words separated by commas. Written as a YAML list. |
| Links | Note names separated by commas. Each is written as a quoted wiki link, such as `"[[Saltreach]]"`. The target does not need to exist yet. |
| Link | One note name. |
| Date | An in-world date as `YYYY-MM-DD`, or nothing. Any other format is refused with a message. |
| Number | Stored as written. |
| Choice | Pick from the list. The first, blank choice leaves it unset. |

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

The note always includes an empty `cover_image`, `complete: false`, and the creation time in both `created` and `updated`. A few seconds later the plugin appends the Record block described in [properties.md](properties.md#the-record-block).

## Where the note is saved

Each type has its own folder, set in the plugin settings under New entries. The defaults are `04 - Encyclopedia` for Encyclopedia and `03 - Atlas` for Location. Change them to match your vault. If a folder setting is empty, the folder is named after the type. The folder is created when it does not exist.

If a note with the same name already exists in that folder, the command opens it and shows "already exists" instead of creating a second one.

## Limits

- The form knows two types, Encyclopedia and Location, with the categories and fields above. The "Entry types" setting controls which notes the plugin treats as entries, but it does not add new forms. A note of any other type can still be written by hand.
- The form cannot edit an existing note. Change properties in Obsidian's properties panel.
- A schema for other types or fields can be supplied as a `schema` object in the plugin's `data.json`, in the same shape as the built-in one. This is not exposed in the settings tab and is not checked for mistakes.

# Note properties

Lorebook reads a note's properties (the YAML frontmatter) to decide how to show it, which relations it has, and what goes into its Record block. This page lists each property, what it means, whether it is required, and which values it accepts.

Only `type` is required. Every other property is optional, and a missing property simply means that the feature using it has nothing to show.

## Core properties

| Property | Required | Meaning |
| --- | --- | --- |
| `type` | Yes | Marks a note as an entry. The defaults are `Encyclopedia`, `Location` and `History`. History and custom template types are recognized automatically; other types can be allowed in settings. |
| `category` | Recommended | What kind of entry it is. The theme uses it for layout (a Character gets a dossier layout, a Faction and a Location get their own), and the Record block uses it to describe the entry. Free text, but the guided form offers the values below. |
| `aliases` | No | Standard Obsidian list of alternative names, such as nicknames or names in another language. The generated Record identifies them in one sentence. |
| `status` | No | The entry's current state, for example `Alive` or `Active`. |
| `threat_level` | No | A rating from `Low` to `Extreme`. It appears in the theme and the generated Record. |
| `start` | No | In-world start date (`YYYY` or `YYYY-MM-DD`). The Record describes it according to the entry category, such as birth for a Character or founding for a Faction. |
| `end` | No | Inclusive in-world end date (`YYYY` or `YYYY-MM-DD`). The Record describes it according to the entry category, such as death for a Character or the end of a historical event. |
| `era` | No | One or more era names, as a list. |
| `cover_focus` | No | Where the face is in the cover picture, as `"x% y%"`, with an optional third value for the zoom, `"x% y% 200%"` (100% fits the picture, up to 400%). Small square crops centre on it and zoom in as far as you set. When empty, the plugin finds the face itself. |
| `cover_image` | No | The entry's picture, as a link such as `"[[cover.png]]"`. The plugin measures it to choose a landscape, portrait or square layout. When empty, the first image embedded in the note is used. |
| `complete` | No | A checkbox. Tick it when the entry is finished. Unticked entries are listed under "Unfinished entries" in the audit, and their cards fade in Bases views that show the property. |
| `created` | No | Timestamp written once by the guided command, as `YYYY-MM-DDTHH:mm`. |
| `updated` | No | Same format. The plugin writes it at creation and does not change it afterwards. |
| `author` | No | Who wrote the note. Filled in by the guided form and quick stubs when a name is set on the device, and never overwritten. The author always sees the note and its secrets. Kept in exports. |
| `visible_to` | No | Who may see the note. Missing or `everyone`: everyone. A list of names and group names (groups are set in the Lorebook settings): those people and the author. `[]`: only the author. Left out of exports. |
| `cssclasses` | No | Standard Obsidian property. If it contains a class that starts with `azur-cover-` (`azur-cover-landscape`, `azur-cover-portrait` or `azur-cover-square`), that class is used and automatic cover detection is skipped for the note. |

### Values offered by the guided form

Categories for new `type: Encyclopedia` entries: `Character`, `Faction`, `Species`, `Item`, `Concept`, `Language`, `Word`. Existing `category: Event` entries remain supported.

Categories for `type: Location`: `Kingdom`, `Region`, `City`, `Landmark`.

Category for `type: History`: `Historical Event`. New events go into `05 - Chronicle` by default. Story Threads treats both event categories the same.

Values for `status`:

- Character: `Alive`, `Dead`, `Missing`, `Unknown`
- Faction: `Active`, `Disbanded`, `Hidden`, `Unknown`
- Species: `Extant`, `Extinct`, `Rare`, `Unknown`

Values for `threat_level`: `Low`, `Medium`, `High`, `Extreme`.

The form is a convenience. You can write any value by hand. The theme gives `Missing` and `Unknown` entries a dimmed look, and treats the categories Character, Faction, Location, City, Region and Place specially.

The Record block includes explicit character statuses such as `Alive` and `Missing`. For other entries it omits the default statuses `Alive` and `Active`.

In the `spouses` field and its associated `tie_details`, `m.` records a marriage date and `d.` records a divorce date. The Record spells out these events in separate sentences. This also works with annotations written directly after a spouse link in older notes.

## In-world dates

`start` and `end` hold dates in your world's calendar. Use `1204` when only the year is known, or `1204-05-15` for a specific day. Full dates use months 01 to 12 and the day limits from Calendar settings. Lorebook stores both formats as text and uses the world calendar for display. A year-only boundary covers the whole year, so an entry can start on `1204-05-15` and end in `1204`. The audit flags invalid dates and ranges that end before they begin. Generated Records preserve the date's precision. If the category has no specific meaning for a boundary, the Record describes the beginning or ending of the entry's recorded timeline.

You can change the month names, switch the month text off, or apply it to other properties in the plugin settings (see the README).

## Relation properties

### Houses

Create a **House** under Encyclopedia for a family, noble house, clan, or another lineage. Its optional type, words, heraldry, seat, head, heirs, and founders describe the house. These named roles do not automatically add characters to the roster or create family relationships. Use **Members** on the house or **Member of** on a character to record membership, and use the character's family fields for relationships.

The Diplomacy house dossier shows the recorded details and its roster. **Joined** and **Left** add dated membership changes. The house details describe what is written in the note, while the year filter applies to the roster. Related events can be linked through Story Threads and treaties can be created from the dossier.

A relation property holds links to other entries. Write each value as a quoted wiki link, in a list:

```yaml
allies:
  - "[[The Lantern Guild]]"
  - "[[Saltreach Council]]"
```

The Record block turns each relation into one sentence. The Ties panel shows the relation on the note that names it and, as the inverse label, on the note it points to.

| Property | Record sentence reads | Ties label on the target note |
| --- | --- | --- |
| `allies` | is allied with | Allied with |
| `rivals` | is a rival of | Rival of |
| `mentors` | was mentored by | Mentor of |
| `family` | is family of | Family of |
| `parents` | has as parents | Parent of |
| `children` | has as children | Child of |
| `spouses` | is married to | Married to |
| `partners` | is partnered with | Partner of |
| `lovers` | is the lover of | Lover of |
| `subordinates` | has as subordinates | Answers to |
| `creators` | was created by | Created |
| `parent_factions` | is part of | Contains |
| `owners` | is owned by | Owns |
| `counterparts` | is the counterpart of | Counterpart of |
| `derived_from` | is derived from | Source of |
| `used_by` | is used by | Uses |
| `participants` | involved the participants | Took part in |
| `factions_involved` | involved the factions | Took part in |
| `caused_by` | was caused by | Caused |
| `led_to` | led to | Followed from |
| `related_to` | is related to | Related |
| `enemies` | is an enemy of | Enemy of |
| `deep_hatred` | deeply hates | Hated by |
| `respect` | respects | Respected by |
| `friends` | is friends with | Friends with |
| `afraid_of` | is afraid of | Feared by |
| `romantic` | has romantic interest in | Romantic interest from |
| `complicated` | has a complicated bond with | Complicated with |

Use **Add owner** in an Item's **Relationships** section to record one or more owners. Each owner can have several periods with inclusive start and end years. Dated links are stored on the Item in `relationship_periods`, for example `owners 0680..0690 [[Shah]]`. Undated links use `owners`. The World Graph and Relations wheel apply the year filter to ownership, the owner's Ties panel lists the periods under **Owns**, and the Item's generated Record includes the dates.

You can also set ownership years from the character’s **Properties → Items**. Saving changes to a linked item updates its ownership on the Item note. An unresolved item keeps its dates on the character until the Item exists. Creating it through the guided form prefills the owner and periods. **Quick stub** writes the same ownership details.

Three more properties are handled in the same way with fixed wording:

- `members`: "has as members" on a Faction, "is a member of" on anything else. Shown as "Member of" on the target.
- `associated_locations`: "is associated with". Shown as "Associated with" on the target.
- `other_relations`: "is related to". Shown as "Related".

The audit treats `allies`, `rivals`, `family` and `counterparts` as symmetric. If A lists B under one of these, it reports it when B does not list A back.

You can add your own relation properties with the "Extra relations" setting, as a JSON object from property name to phrase, for example `{"patrons": "is supported by"}`.

The Record writes one sentence per relationship target, including links from custom relations, faction rosters, and historical events. A transfer sentence keeps its source and destination together so the direction of the transfer is clear.

In a character's **Faction ties** section, each membership has a list of roles with their own start and end years. A blank title means **Member**. A dated membership starts in the earliest recorded role start year. It ends when the latest role ends, or stays open if that role has no end year. Roles may share a promotion year at the boundary. Roles without dates remain available in the Record without changing the membership span. Existing dated memberships open as Member roles and are converted when you edit them. The editor saves role entries such as `0270.. [[Guild]]: Captain` or `.. [[Guild]]: Member` in `faction_roles`. The faction link in that entry supplies the character's membership. Legacy character `members` links still load, and factions and houses use `members` for their rosters.

In the guided editor and World graph, an `allies` link joins two organizations or a character and an organization. A temporary faction is a Faction note with `faction_type: Temporary alliance` and a `members` roster. In Diplomacy, **Members** lists people and groups that belong to the faction, and **Allies** lists outside allies with their affiliations when relevant.

### Dated diplomacy records

For ordinary membership changes, select a faction in Diplomacy and use **Joined** or **Left**. Lorebook appends one line to the faction's `membership_log`, such as `joined 0690-02-15 [[Character]]` or `left 0700 [[Character]]`. The dossier, Year filter, and Record use these lines. Use **History** notes for treaties or transfers that need their own event and links to its causes and consequences.

For a house, **Edit leadership history** in its Diplomacy dossier records dated heads and heirs directly on the house note. Each period has a start and an optional inclusive end; multiple heirs and overlapping periods are allowed. The selected Year range shows overlapping periods, while the full history remains visible below. An open end means no end has been recorded, not that a succession has been inferred. Existing `house_head` and `house_heirs` fields remain undated. The `house_leadership` property stores entries such as `head 0690-02-15 0700-01-01 [[Character]]` or `heir 0695-01-01 * [[Character]]`; the generated Record describes each period for Hindsight.

| Category | Properties |
| --- | --- |
| `Treaty` | `treaty_parties` lists at least two parties, including an organization and at most one character. `start` is required. An optional `end` is the last day of the treaty. |
| `Faction Membership` | Existing standalone membership notes remain readable. `membership_character` and `membership_faction` are single links. `start` is required. An optional `end` is the last day of the membership. |
| `Faction Transfer` | `membership_character`, `membership_from`, and `membership_faction` are single links. `start` is the day the character leaves one faction and joins the other. |

Use `caused_by` and `led_to` for related events. Dated records take precedence over matching undated graph ties. Transfers leave memberships in other factions alone. The graph filters by year, so a midyear transfer can show both factions in that year. The dossier and **Record (auto-generated)** keep the exact day.

The Record block puts the parties, dates, and related events in readable sentences for tools such as Hindsight that read the note body. Each history note is the source for its own facts.

### Images by year

The guided entry form's **Images** section holds the cover and additional images. Choose **Year-specific portrait** for images with optional inclusive start and end years. Uploads use the entry name and a number when needed. In World graph and Diplomacy, the selected window's ending year chooses the portrait. Overlapping ranges are allowed and the first match is shown by default. Move an image up to make it the default. The selected faction or character dossier also offers a choice when several images match. Without a matching dated image, Lorebook uses the entry's cover. Other views use the normal cover image.

Choose **Inspiration** for reference images you can manage in the entry editor. Both inspiration images and dated portraits accept optional ranges with year-only or full date endpoints. Lorebook includes the saved range in the generated Record. Removing an image in the entry editor moves the file to the vault trash when you save, provided it has no other references.

### Relationships

On a Character entry, open **Edit relationships** in the command palette or use **Edit this entry → Relationships**. Each relationship card contains all the periods for one type and one linked entry. Filter by name or type, group by type or character, and sort by name or year. Use **Faction ties** in the same section for alliances and memberships.

- Start and end dates are inclusive. Use a year or full date for either endpoint. Leave both blank for an undated tie, or leave one blank for an open range. **Add period** gives the same relationship another date range. Use a separate card for a different type with the same character.
- The editor shows dates from the other character's note for reference. Paste dates into the current note's **From** and **To** fields to record its character's perspective. Each character can give the same relationship a different start or end.
- Record a period on one character’s note. Reciprocal dates saved on the other character’s note appear with their source. Remove a card to remove the relationship and all its periods from the note you’re editing.
- In World Graph, select one year for a snapshot or a range to show every relationship that overlaps the window. Paths use the visible relationships in that window. Use a single year to find relationships that coexisted. The Relations Wheel and Family Tree also offer a year field. Clear it for the historical overview.
- Add **Siblings** on either character's note to show **Sibling** for both characters. On the World Graph, an active parent, child, sibling, spouse or partner tie takes precedence over **Kin** for that pair.
- Ties and the generated Record show the saved dates. The audit checks for malformed and overlapping periods. Use the existing diplomacy tools for faction alliances, treaties, and membership changes.

Periods are saved on the source character’s note in `relationship_periods`. For example, `friends 0230..0250 [[Characters/Ben]]` is a friendship from year 230 through 250, and `rivals 0251.. [[Characters/Ben]]` starts a rivalry in year 251.

Under **Faction ties**, set **From** and **To** for allies and memberships, including unresolved faction links. For example, `members 0250-04-15..0260 [[Guild]]` records membership from that day in 250 through year 260. Leave either date blank for an open range or both blank for an undated tie.

The Relations wheel uses a colour for each kind. These include Enemies (with `rivals`), Deep hatred, Friends (with `allies`), Family, Afraid of, Romantic, Complicated (with `creators` and `counterparts`), Respect (with `mentors`, `subordinates`, `parent_factions` and `members`), and Ownership (from `owners` on Items).

`parents`, `children`, `spouses`, `partners` and `lovers` hold plain `[[links]]`. What is said about a tie is kept in `tie_details`, a list with one line per person: `[[Mira]]: m. 0201, div. 0209` for a union, or `[[Mira]]: adopted` (also `step`, `foster`) for a parent or child who is not tied by birth. Edit this entry manages the list for you; it keeps it in step with the links. Older notes that wrote the words after the link still work, and the Tidy family links command moves them. The Family tree reads `parents`, `children`, `spouses` and `partners` as symmetric links: a link on either note draws the edge on both. `family` holds extended kin, such as cousins and in-laws. It is shown beside the tree when "Show kin" is on and does not set the generations. The Relations wheel draws `parents`, `children` and `spouses` in the family colour.

The tree views read some of the same properties as hierarchies: `subordinates` (chain of command, the lister is above), `members` and `parent_factions` (membership, the group is above; on a Faction `members` lists its people below it) and `mentors` (mentorship, the mentor is above). A kind of your own is defined by `treeKinds` in the plugin's `data.json`, for example `{"id": "court", "label": "Royal court", "upKeys": ["liege"], "downKeys": ["vassals"]}`. See "Other trees" under Family tree in the README.

`quote` is an optional property for the Relations wheel. It holds one short line of speech, as text, and is shown in the speech bubbles.

## Other properties used by the Record block

These are plain facts. The Record reports them as written.

| Property | Used for |
| --- | --- |
| `species` | A link. Added to the first sentence, as "of species X". |
| `role` | Legacy role titles still appear in the Record. Edit character faction roles under **Faction ties**. |
| `faction_type`, `item_type`, `tech_type`, `subtype` | Added to the first sentence, as "of type X". |
| `rarity`, `availability` | One sentence each. |
| `population`, `safety_rating` | For locations. A number and `Low`, `Medium` or `High`. |
| `part_of` | For locations. A list of links to the larger place. |
| `governing_faction` | For locations. A list of links. |
| `start_point`, `end_point` | For routes. Both are needed for the sentence "runs from X to Y". |
| `access_point` | For locations. Links to where it can be reached from. |

## Dictionary properties

An invented language is a `Language` entry and its words are `Word` entries, both with `type: Encyclopedia`. They are kept in the Encyclopedia folder. The note's name is the word. See the Dictionary section of the README.

`category: Language`

| Property | Used for |
| --- | --- |
| `family` | Text: the language family. Not a link, and not a relation. |
| `script` | Text: describes the writing system. |
| `alphabet` | Text: the letters in sort order, separated by spaces, for example `a b c č d`. A digraph listed as a letter (`ch`) is matched before its parts. The Dictionary tab sorts by it; without it the words are in locale order. |
| `speakers` | A list of links to the peoples, factions or species that speak it. |
| `hover_definitions` | `Yes` or `No`. `No` keeps the words of this language from showing a definition on hover in Reading view. Empty counts as `Yes`. |

`category: Word`

| Property | Used for |
| --- | --- |
| `language` | A link to a `Language` entry. A word with no language is listed under "Unknown language". |
| `meaning` | Text: the definition shown on hover. |
| `pronunciation` | Text: IPA or a respelling, written without slashes (the dictionary adds them). |
| `part_of_speech` | `noun`, `verb`, `adjective`, `adverb`, `pronoun`, `particle` or `other`. |
| `forms` | A list of inflected or alternative spellings that count as this word too. They are marked in Reading view and found by the search. |
| `etymology` | Text. |
| `related_words` | A list of links to other `Word` entries. |

The Record block says, for example, "kelva is a word of the language [[Kelvic]]." "kelva means water." "kelva is pronounced /ˈkɛl.va/."

## Manuscript properties

A book made of chapter notes. The manuscript is a note with `type: Manuscript` (not an entry type), and its chapters are ordinary notes. See the Manuscript section of the README.

| Property | Used for |
| --- | --- |
| `type` | `Manuscript`. |
| `title` | The book's title. Without it, the note's name. |
| `author` | The book's author, shown on the title page. This is also the property Lorebook's privacy reads as the note's author. |
| `subtitle` | Optional text under the title. |
| `cover_image` | Optional picture for the EPUB cover, as a link such as `"[[cover.png]]"` (png, jpg, gif, svg or webp). |
| `chapters` | The chapter notes in order, as a list of quoted links: `"[[The ferry]]"`. A link that does not resolve, or a chapter you may not see, is skipped. |
| `dedication` | Optional text for the dedication page. |
| `epigraph` | Optional text for the epigraph page. Markdown, several lines allowed. |
| `language` | Optional language code of the book, for the HTML and EPUB. Default `en`. |

A chapter is any note. These properties are optional:

| Property | Used for |
| --- | --- |
| `chapter_title` | The chapter's title. Without it: the first `# heading` of the note, else the note's name. |
| `kind` | `chapter` (default), `prologue`, `epilogue`, `interlude`, `foreword` or `afterword`. Only `chapter` is numbered. |
| `part` | A part title. A new part starts when it changes. A chapter without it stays in the part before it, except an epilogue or an afterword, which ends it. |

A compiled Markdown note has `compiled_from: "[[Manuscript]]"`, `book_author`, `compiled` and `words`; when it holds anything private it also has `author` (you) and `visible_to: []`.

## Living Atlas

Use **New map** in Living Atlas to create a note in `03 - Atlas` and choose an existing image or import one. A map note stores its image as `atlas_image: "[[Map.png]]"`. In the map note, an empty `lorebook-atlas` fenced code block shows an **Explore the map** button; put a wiki link to the map note inside the block to launch it from another note.

A pinned `type: Location` entry has:

```yaml
atlas_map: "[[Map note]]"
atlas_x: 36.5
atlas_y: 71
```

Coordinates are percentages (0–100) from the top-left of the image. Use Living Atlas to place or move a pin without editing YAML. A place's panel follows `part_of`, `governing_faction`, and events' `associated_locations`; the coordinates are only for drawing pins.

## Callouts

Callouts are blocks written with `> [!type]`. Lorebook and the theme give these types a meaning.

**`[!summary]`** is the entry's short summary, one or two sentences, placed under the title. The theme draws it as the Argumentum: it replaces the callout's label with the word "Argumentum" and gives the first letter a red initial. The audit looks for a `> [!summary]` line in every entry and lists the ones that lack it.

```markdown
> [!summary]
> Saltreach is a river town built on the north bank of the Brackwater.
```

**`[!gloss]`** is a margin note, drawn beside the line it follows, like a scribe's note in a manuscript. `[!marginalia]` does the same. On narrow panes and in Live Preview it is drawn inline instead, as an indented italic note with a thin red rule on its left.

**`[!chronicle]`** (also `[!annal]`), **`[!rumour]`** (also `[!rumor]`) and **`[!secret]`** are styled for in-world quotations. A `[!secret]` block is hidden until you point at it and does not print.

With a name set on the device, `[!secret]` is also private. `> [!secret] Players` is for the people and groups named after the type (commas separate several; `> [!secret|Players, Alex]` works too) and the note's author. `> [!secret]` alone is for the author only. Anyone else does not see it in reading view or Live Preview, and an export removes it. See the README, "Privacy and player export".

## The Record block

The Record is the one thing the plugin writes into your notes. It is a collapsed callout of the type `azur-auto`, added at the end of each entry:

```markdown
> [!azur-auto]- Record (auto-generated)
> - Saltreach is also known as “Salt Gate”.
> - Saltreach is a city location with a population of 4200.
> - Saltreach is governed by [[The Lantern Guild]].
```

It states, in complete sentences with the entry's name in each one, what the properties say. Its purpose is to make relations that exist only as properties present in the note text, so that search, link-based tools and AI tools that read the note body can find them.

How it behaves:

- It is built for notes whose `type` is in the entry types setting and for Chronicle Planner notes.
- It is rebuilt about a second and a half after the note's properties change, and is written only when the text would actually change.
- It is replaced in place. Do not edit it by hand, because the next rebuild overwrites your changes. Change the properties instead.
- Everything else in the note is left alone.
- The commands "Refresh this note's record block" and "Refresh record blocks in all notes" rebuild it on demand, which is useful after changing the world name or the extra relations.

The sentences use the note's file name or the Chronicle Planner note's title. When `aliases` is set, the Record gives the alternative names in one sentence. It skips empty values, duplicate aliases and the entry's name.

### Finding entries by alias in Hindsight

Keep aliases in Obsidian's `aliases` property. For notes that already have a Record, use **Refresh this Record** or **Refresh every Record** in the Lorebook menu, then let Hindsight sync the updated notes. With automatic sync off, use **Ingest current note** for one entry or **Sync vault now** for a batch. Ask the same factual question using the canonical name and the alias, and check that both answers cite the expected note. If two notes share a nickname, include a location or another distinguishing detail in the question.

For API filters, add a `name` entity label with type `multi-text` and tagging enabled in the Hindsight bank configuration. Describe it as the subject's canonical name and aliases explicitly identified as referring to that same subject, preserving spelling and script. Add the group alongside any existing entity labels. Hindsight extracts the label for individual facts, so reprocess existing documents whose facts need it. To find the alias fact, use `tags: ["name:Salt Gate"]` with `tags_match: "any_strict"`, copying the exact spelling and case of the tag returned by Hindsight. The Obsidian sync also sends the original alias as a tag for the whole note. Use that tag, such as `Salt Gate`, to search all facts from notes with that alias. [Hindsight entity labels](https://hindsight.ai/oss/developer/api/memory-banks#entity_labels) · [Hindsight recall filters](https://hindsight.ai/oss/developer/api/recall#tags)

### Preserving qualifiers in Hindsight

Add these instructions to the bank's **Retain mission** for lore notes:

> Extract one event, relationship, or source-attributed link per fact. Carry only the date stated for that fact and keep its precision. Interpret each date from the Record's wording, including explicit birth, death, founding and cessation events. Treat a generic timeline boundary as just a boundary. Keep a creator credit separate from a membership change. Preserve each dated interval and leave any unstated date boundary unset. Keep legacy links marked pending migration and attribute undated links to the note that lists them. Keep a witness and a person who discloses a secret separate unless the source identifies them as the same person. Keep uncertainty, quantities, partial effects, sequence and stated causes. Treat ingestion, file creation and modification timestamps as document metadata. Use explicit in-world dates for lore events.

For a bank with an **Observations mission**, include these instructions in it. When introducing a mission, review the existing consolidation rules because setting a mission replaces Hindsight's built-in consolidation rules. [Hindsight bank configuration](https://hindsight.ai/oss/developer/api/memory-banks#bank-configuration)

> Synthesize observations only from facts about the same event or relationship, with matching subjects, event or relationship types, date boundaries, attribution and qualifiers. Keep distinct relationships between the same characters in separate observations. Populate date fields from the facts supporting that specific observation and leave an unspecified boundary unset. Preserve partial effects separately from later actions. Keep conflicting claims separate and identify them as unresolved unless a source resolves the conflict.

Refresh the Records before re-ingesting a small sample. Inspect the fact, observation and Recall text and their date fields independently. Check that an undated creator credit has empty date fields beside a dated membership change. For a friendship that starts in year `0675` alongside a lovers period that ends in `0680`, the friendship's `occurred_end` should stay unset and the lovers observation should retain its end year. Ask for the date of each relationship by both character names to catch facts that are present but ranked below an unsupported result.

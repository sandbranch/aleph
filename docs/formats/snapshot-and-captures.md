# The snapshot and captures

What a phone app reads from a workspace folder and writes into it: the
contract between the desktop and the phone (M2,
`docs/plans/m2-snapshot-and-captures.md`), written down so a port to
another phone can be built from it alone. The iPhone app is the first
reader and writer; an Android app would be the second.

The phone never reads or writes the org files. It reads one JSON file the
desktop writes, and adds JSON files the desktop files and deletes.

## Versions

Each file carries `version`, an integer. A change a reader must know of
(a field removed or renamed, a meaning changed) raises it; a field added
that a reader may ignore doesn't. A reader refuses a version it doesn't
know, and tells the person in plain words why it can't show the file. Today
both are **1**.

A reader checks `version` before any other key, and reads the rest of a file
from a later desktop as far as it knows it (backlog #1808). An optional key in
a shape it doesn't know reads as absent, and the rest of its object is kept. A
node's `kind` it doesn't know draws as a plain node, a field's `type` as Free,
and a run's `t` as `text`, its `s` drawn plain. A required key missing or in
another shape fails the object holding it, and the failure climbs to the
nearest optional key, which is dropped: a broken run drops its node's `runs`,
and the row draws its `title`. A broken node fails the snapshot, which isn't
read. The iPhone app holds these rules in `packages/mobile/Aleph/SnapshotDecoding.swift`.

The executable form of this document is `packages/shared/src/snapshot-format.ts`:
`snapshotProblems(v)` and `captureProblems(v)` list what is wrong with a
file, empty when it is right. The desktop's tests hold what it writes to
them (`snapshot-format.test.ts`).

## The snapshot: `.aleph/snapshot.json`

Written whole by the desktop after its saves settle, by a rename, so a
reader never sees half of one. The folder service brings it to the phone.

| Key | Holds |
|---|---|
| `version` | `1` |
| `writtenAt` | when it was written, in ms since the epoch |
| `orgSha256` | the org files it was built from, as a hash a reader may compare to tell two snapshots apart |
| `resultsSha256` | the files its search results were run on (`orgSha256`, unless a quit wrote the outline after the last run) |
| `roots` | `{ home, library, calendar, tags, pinned[] }`: the outline's tops by node id, and the pins in the sidebar's order |
| `days` | each calendar day's node id by its date, `"2026-10-20"` |
| `tags` | each tag by its name as Org writes it: `{ id, color?, extends?[], fields?[] }`; `color` one of the twelve tag colours' names, or a colour of your own, `#` and six lowercase hex digits (since 2026-11-16: a reader that knows the twelve alone draws such a tag as one with no colour, so the version stays 1); `fields` the fields a node carrying the tag has, below (since 2026-12-23) |
| `fields` | each field by its definition's id: `{ name, type, multi }`, `type` one of `free`, `number`, `date`, `boolean` (`search-result` until 2026-11-24, when a field whose values are nodes became Free with Values · Nodes, `docs/plans/one-field-type-for-writing.md`; a reader draws a type it doesn't know as Free); a key no definition names is `key:<the key>`, typed as free; a `date` field also has `dateShow?`, `day`, `time` or `both`, what its cell shows of a value (`:DATE_SHOW:`, docs/plans/date-display.md), and a reader draws `both` when it is missing (since 2026-12-23: a reader that knows none of it draws the whole value, so the version stays 1), and `setBy?` when Aleph fills it in, below |
| `siteIcons` | optional: each site's icon by its site, a web link's host with `www.` off, a data URL (`data:image/…`), for the sites whose previews show on the desktop (Settings › Previews on, the site not switched off); a reader draws it before the site's links, and one it can't decode (an SVG) it leaves out (since 2026-11-17: a reader that knows none of it draws its links as before, so the version stays 1) |
| `linkPreviews` | optional: the page behind each web address the desktop shows a card for (a link's preview, docs/plans/web-link-pill.md), by the address as the rows' `web` runs name it, and only the addresses a row of the snapshot holds: `{ title?, siteName?, picture? }`, the page's title, the site's own name (`og:site_name`) and the page's picture, each a string when there and nothing else. A card with no `title` is a page behind a sign-in, which the desktop shows by its address. The desktop keeps each card's page in its app data as the card shows, and forgets it when the card is taken off its row. A reader draws a card under each row holding the address, one for each address in the text's order, and keeps the row's text as the file holds it: the desktop writes a page's title into the file when it labels a link, so the title shows in the card (since 2026-12-23: a reader that knows none of it draws its links as before, so the version stays 1). `picture` is below |
| `linkPreviews[…].picture` | optional: the page's picture as the desktop's card shows it, a copy the desktop shrank and wrote into the folder: its path there, `.aleph/link-pictures/` and a file name (a hash of the address, `.jpg`, or `.png` for a picture that is see-through somewhere), never an absolute path, a folder below that one or `..`. The copy is the picture's middle at the card's proportions, 3:2, at most 288 by 192 pixels: the desktop's 96 by 64 at three pixels a point, a few KB. The desktop's window makes the copy on a worker of its own when it shows the card and the folder lacks it, with the browser's decoder, so a page's PNG, JPEG, WebP, AVIF or GIF (its first frame) each gets one; its main process writes the bytes, and removes the file when the card is taken off its row or the page has no picture any more. A page behind a sign-in, one with no picture, and one whose picture the browser can't decode as a bitmap (an SVG) have none. The snapshot names the file without reading it, so it can be missing for a while (the desktop showed the card in another workspace, or the file hasn't synced yet): a reader draws the card without the picture then, and the desktop writes the file again the next time it shows the card. A reader draws it at the card's right, 96 by 64 points, filled and cut to its box, and opens no path outside the folder (since 2026-12-23: a reader that knows none of it draws the card without a picture, so the version stays 1) |
| `calendarTags` | optional: the tag each Calendar level gives its nodes (Settings › Calendar, `docs/plans/calendar-tags.md`), by name, a key of `tags`: `{ year?, month?, day? }`, a level with none left out, and the key left out when no level has one. A day draws its level's tag's Template rows from it, below (since 2026-12-23: a reader that knows none of it draws a day's own rows alone, as before, so the version stays 1) |
| `nodes` | every live block the outline reaches, and every field value, by id |

A node:

| Key | Holds |
|---|---|
| `title` | its text as plain text, for search and for a row with no markup |
| `runs?` | its text as runs, only when it holds markup (below) |
| `kind?` | `search`, `code`, `quote`, `trail`, `options`, `fields`, `template`, `formula` |
| `codeLanguage?` | on a code block, the id of the language its header names, one of the Mac's bundled languages: `bash`, `c`, `cpp`, `css`, `lisp`, `go`, `xml` (HTML), `java`, `javascript`, `json`, `markdown`, `python`, `rust`, `sql`, `typescript`, `yaml`. Left out when the header names none or one the Mac doesn't colour; the Mac's guess from the code is not carried. A reader colours the code by it, and draws plain code when it is absent or unknown (since 2026-12-23: a reader that knows none of it draws plain code, so the version stays 1) |
| `note?` | its note, one line |
| `task?` | `todo` or `done` |
| `closedAt?` | when a done task was ticked, ms, to the minute |
| `created`, `updated` | ms, to the minute |
| `tags?` | by name |
| `aliases?` | its other names |
| `icon?` | the emoji drawn before its name, `:ICON:` (docs/plans/page-icons-and-covers.md); none on a tag, a field, a Calendar node, or an image or video node (since 2026-12-16: a reader that knows none of it draws the name alone, so the version stays 1) |
| `date?` | on a Date value's node, whose whole text is one Org stamp: the value string, `2026-10-08`, `2026-10-08T14:00`, a range as two joined by `/`; `title` holds its label with the day and the time (since 2026-12-23: a reader that knows none of it draws the `title`, so the version stays 1) |
| `cover?` | its page's cover, the picture's path in the folder (`assets/NAME`), `:COVER:`; on the nodes that take an icon (since 2026-12-16: a reader that knows none of it draws the page with none, so the version stays 1) |
| `fields?` | `[{ field, values[], section? }]` in the drawer's order: `field` a key of `fields`; each value a node id, or its text when it has none |
| `fields[…].section?` | the heading this node lists under on the page of a node a value names, as the desktop answers it: the heading the node's tag gives the field (the first of its tags that sets one), else the field's own inverse name (`:INVERSE:`), else `Parts` for a part-of field. Written on a field with a value naming a node the snapshot holds, and left out where the node lists under "Appears as" (a field with no heading, a key no definition names). The heading depends on the order the node got its tags, which the snapshot doesn't hold, so the desktop works it out. A non-empty string (since 2026-12-23: a reader that knows none of it lists the node under "Appears as", so the version stays 1) |
| `rows?` | `[{ id, ref?, clone? }]`, the rows under it as the desktop lists them: in its view's order, done tasks left out where it hides them; `ref` a reference placement, `clone` a clone |
| `hiddenRows?` | the rows under it that its view leaves out of `rows` (done tasks while it hides them), by id, in the file's order: the list's structure, which a day's Template rows are matched against (below). A reader shows the list by `rows` and never draws these, and takes the list as each one's place, its path and its parent (since 2026-12-23: a reader that knows none of it shows the list as before, so the version stays 1) |
| `formula?` | a formula node's result as the desktop works it out (below); a node still being worked out when the snapshot is written has none, and a reader shows its `title` |
| `results?` | a search node's results, node ids in its order; on a formula node whose value is a list of nodes, the list's first nodes (below) |
| `searchLine?` | on a search node, what its search looks for as one sentence of plain words the Mac makes from its conditions: "Lists the nodes tagged #idea." A reader shows it as it is, under the node's title (since 2026-12-23: a reader that doesn't know it shows nothing, so the version stays 1) |
| `orphan?` | `true` for a node in the Library alone that nothing names |
| `places?` | its places outside the Library and Favorites, each as its parent's id, the oldest place first, under nodes the snapshot holds: on a node with two or more of them; two places under one parent are two entries. A node with one place has no key: its list's `rows` name it, or its `hiddenRows` when the list's view hides done tasks, so a reader takes a node's parents from both (since 2026-12-23, backlog #1819: until then a done task hidden in its one place carried the key too). A page's "Cloned in" reads them, since a place's age is in no file's line (since 2026-12-23: a reader that knows none of it takes the places from the nodes' `rows`, so the version stays 1) |
| `coordinates?` | a place's coordinates, `[latitude, longitude]` in degrees as the desktop keeps them (`:GEO:`): on a node the desktop's map shows, whose page lists Made here. A place's page lists the notes made there (`madeAt`) only when it has them, as the desktop does (since 2026-12-23: a reader that knows none of it lists Made here on every page some `madeAt` names, so the version stays 1) |
| `implied?` | the tags a Calendar level gives it (Settings › Calendar, `docs/plans/calendar-tags.md`), by name: no chip shows them, and their fields come before those of its `tags` (since 2026-12-23) |
| `hidden?` | the fields its tags give that × took off it, by definition id: one shows nowhere while it holds no value (since 2026-12-23) |
| `templateSource?` | on a copy of a tag's Template row, that row's id (`:TEMPLATE_SOURCE:`), when the snapshot holds it: a day holding the copy draws no row for it (below, since 2026-12-23) |
| `templateDeleted?` | the Template rows deleted from it (`:TEMPLATE_DELETED:`, `docs/plans/template-rows-you-delete.md`), by id, those the snapshot holds: a day draws none of them, nor the rows under them (below, since 2026-12-23) |
| `view?` | its list's view, on a search node and on a plain list alike: what each row shows besides its text, the heading where a group starts, and what the view chip names (below, since 2026-12-23) |
| `layout?` | how its rows lay out when they don't lay out as the outline (`:LAYOUT:`, `docs/plans/page-layouts.md`): `document`, `tabs` or `cards`. A reader draws a layout it doesn't know as the outline (since 2026-12-12: a reader that knows none of it draws the outline, so the version stays 1) |
| `cards?` | on a node whose `layout` is `cards`, what its cards draw besides their rows' text (below, since 2026-12-23) |

A run: `{ s, em?, t }` where `s` is its text, `em` its emphasis
(`bold`, `italic`, `underline`, `strike`, `highlight`), and `t` one of:
`text`; `code`; `link` with `id`, a node; `web` with `href`; `file` with
`path`, relative to the folder. A `text` run may hold `formula?`, a formula in a
sentence (below).

A formula, `formula?` on a node of `kind` `formula` (FX2, `docs/plans/fx2-formula-rows.md`):
`{ name?, value?, error?, items?, more?, links? }`, `items` and `more` a list's (below). `name` is the formula's name when it has one (`Rent` for `Rent =800`).
`value` is its result as the desktop shows it at rest: thousands grouped with a narrow no-break space,
the workspace's decimal mark, dates as the Calendar writes them, booleans as `TRUE` and `FALSE`.
`error` is `{ token, words }`, an error's token (`#DIV/0!`) and the few words saying why. `value` and
`error` are never both there. The node's `title` is its formula as the desktop shows it, for search.
The desktop works every value out and the phone only draws it, as it draws a search node's results,
so a value is as current as the snapshot (a formula reading today's date shows the desktop's last result).
A reader that doesn't know the field shows the `title`, so the version stays 1.
`links` names the nodes the formula's text links to, by id, in the order it names them, each once
(backlog #1838, since 2026-12-23): a formula row carries no `runs`, so a reader lists the row under each
of those nodes' Mentioned in from here, and leaves it out of their Unlinked mentions, as the desktop does.
It is there only beside a `value` or an `error`, so a formula still being worked out names none. A reader
that doesn't know it lists none, so the version stays 1.

A formula whose value is a list (FX6, `docs/plans/fx6-nodes-and-lists.md`, D30) carries the list in words
as its `value`, as the desktop shows it at rest: `None`, `Ana and Rui`, `Ana, Rui and 3 more`. Its items
come beside it, the first 200 at most, in the list's order:

- A list of nodes: the node's `results`, the ids of the items the snapshot holds, as a search node's are.
  A reader draws them under the node's `rows`, set apart, and opens each as any node.
- A list of plain values: `items` in its `formula`, each value as text, as the desktop shows a result.
  A reader draws them under the node's `rows`, set apart, as text that opens nothing.
- `more` in its `formula`: how many items the snapshot leaves out, a whole number above zero, there only
  when some are: those past the first 200, and a node the snapshot doesn't hold.

A list is of nodes or of plain values, so `results` and `items` never stand together. An empty list has
`value` `None` and neither. `items` and `more` never stand beside an `error`. A formula in a sentence that
gives a list holds the list in words as its `value` and no items. The three keys are additions: a
snapshot written before them holds none and reads as it did, and a reader that doesn't know them draws
the `value`, the list in words, so the version stays 1. A formula row of the invented budget, with a row
typed under it:

```json
"f2000000-0000-4000-a000-000000000016": {
  "title": "Costs =DESCENDANTS([[Monthly]])",
  "kind": "formula",
  "created": 1790766000000,
  "updated": 1790766000000,
  "formula": { "name": "Costs", "value": "800, 120 and 45" },
  "rows": [{ "id": "f2000000-0000-4000-a000-000000000017" }],
  "results": [
    "f2000000-0000-4000-a000-000000000004",
    "f2000000-0000-4000-a000-000000000005",
    "f2000000-0000-4000-a000-000000000006"
  ]
}
```

and a list of plain values: `"formula": { "name": "Halves", "value": "400, 60 and 22.5", "items": ["400", "60", "22.5"] }`.

A formula in a sentence (FX5, `docs/plans/fx5-formulas-in-a-sentence.md`) is a `text` run with one more
key, `formula?`: `{ value?, error? }`, written as a node's `formula` writes them, with no `name`. The
run's `s` is the formula as plain text, between `{=` and `}`, its links by their labels, so the node's
`title` is still its runs joined, and search finds the sentence by what was typed. A reader draws
`value`, or the error's `token`, where it would draw `s`. `formula` is `{}` while the desktop is still
working the value out: a reader draws `s` then, as does one that doesn't know the key, so the version
stays 1. Only a `text` run holds it. A node whose text is "We have {=Left*2} left", with Left at 620:

```json
"runs": [
  { "t": "text", "s": "We have " },
  { "t": "text", "s": "{=Left*2}", "formula": { "value": "1 240" } },
  { "t": "text", "s": " left" }
]
```

A property set by a formula (FX4, `docs/plans/fx4-formulas-in-fields.md`) is worked out by the desktop
for each node of the snapshot that has it, and comes in the node's `fields` as any other: one value,
its text as the desktop shows it at rest, or an error's token (`#REF!`). One still being worked out,
or empty, is left out. What the node held before the property was set by a formula is not written.
A value that is a formula is a node of `kind` `formula` with its `formula?`, and a reader draws its
`value`, or its error's token. The version stays 1.

The fields Aleph fills in, and the Required on an empty field (backlog #1774). A tag's `fields` is
`[{ field, required? }]`: the fields a node carrying the tag has, in the order the desktop lists them,
the fields of the tags it extends first, then its own. `required` is `true` when the nearest binding of
the field up the tag's lineage marks it Required, and never on a field Aleph or a formula fills in. A
Date field's `setBy` names the variable that fills it in from the node's own times, read only
(`docs/plans/system-variables.md`): `created`, the node's `created`; `edited`, its `updated`; `done`,
its `closedAt`, with no value while the task is open. A reader lists a node's fields as the desktop's
Properties table does:

1. For each tag in its `implied`, then each in its `tags`, the tag's `fields`, each field once, where it
   first comes. A field is Required when any of the node's tags requires it.
2. Then the node's `fields` that no tag gave, in their order.
3. Each field shows its value, worked out from the node's times when it has a `setBy`. A field with no
   value shows "Required" when it is Required, and nothing otherwise. A field in `hidden` with no value
   shows nothing.

On the desktop, the fields of a node with two tags follow the order the node got its tags, until the
next load of the files reads them in their heading's order, which is the `tags` order. The keys are
additions: a reader that knows none of them shows the values a node's `fields` hold, as before, so the
version stays 1.

A list's view (backlog #1778 for a search node, #1803 for a plain list, `docs/plans/views.md`), `view?` on
any node: `{ sort?, group?, hideDone?, show?, paths? }`, written only when the view sets one of them and is
not the list's resting view. The Library rests on its own order, Created newest first, which Aleph sets and
the chip never names: its `view` leaves that sort out and holds only what the person set beside it. The
desktop has already sorted, grouped and filtered the list by it: a search node's `results` and a plain
list's `rows` come in the view's order, done tasks left out where it hides them. So a reader uses it for
three things: what each row shows besides its text, the heading where a group starts, and the words of the
view chip under the list. Each field is named by its definition's id, one the snapshot's `fields` lists; a
field in the trash is named nowhere.

- `sort`: `{ by, field?, desc? }`, `by` one of `text`, `created`, `edited`, `field`; `field` the field
  when `by` is `field`; `desc` `true` when it runs high to low.
- `group`: the field the rows are grouped by. A reader heads each group before its first row: the first
  row of the list, and each row whose first value in the field differs from the row's before it, each
  list on its own (an open row's rows start their own). The heading is the first value: a node by its
  text, and a tap opens it; a value that is a block of the row's own reads as its text and opens nothing.
  That block is a node that no row's `rows` place and no other value names: each value the desktop makes
  has one, so two rows that hold the same words stand in one group. A Date value reads by its field's
  `dateShow`, a yes/no as `Yes` or `No`, and the rows with no value, which come last, under `No` and the field's
  name (`No value` for a field with no name).
- `hideDone`: `true` when done tasks are left out.
- `show`: the fields each row shows at the end of its line, in order, when the view names them; an
  empty list when it shows none. Left out, each row shows the sort's field when the list sorts by
  one, and none otherwise. A row shows its own values in those fields (its `fields`), a field it
  holds no value in left out: each value as its node's text (a Date value by its field's `dateShow`),
  or as its text when it is none. On a Cards list, a card shows the fields its list's `cards` name (below).
- `numbered`: `true` when the rows show their numbers (`:NUMBERED:`, `docs/plans/numbered-rows.md`; since
  2026-12-24, so the version stays 1). Left out under Tabs and Cards, which draw none. A reader counts the rows
  it draws, 1, 2, 3, again from 1 under each group's heading, and each row under a numbered one carries on
  (2.1), but a search's results, which are numbered only by the search node's own `numbered`. Laid out as a
  `document`, only the rows with rows under them take a number, counted among themselves.
- `paths`: `true` when each result of a search shows its path above it. The snapshot carries no path: a
  reader walks up the `rows` that hold the result, at each step through a place outside the Library
  first, then the oldest node, the Library after those and Favorites last. Root and Favorites are named
  nowhere, and a path that is the Library alone draws nothing. The desktop takes the oldest placement at
  each step. The snapshot holds no placement's age, so a reader takes the oldest node, and a node kept in
  two places outside the Library can show the other one. A done task under a list that hides done tasks
  walks up through that list, which names it in its `hiddenRows`. A plain list's rows draw no path.

The chip names the view as the desktop's does, each part apart from the next by ` · `: the layout
(`Document`, `Tabs`, `Cards`), the sort (`Created ↓`, `Text ↑`, a field's name and its arrow), `By` and the
group's field, `Done hidden`, `Numbered`, a plain list's filter (`Filtered: 3 of 12`, from its `filter`), `Paths`, and
`Shows` with the fields `show` names. The desktop's Library also says `Orphans` while a window lists its
orphans alone: that choice lives in the window and is never saved, so it never reaches the snapshot.

A reader that knows `view` only on a search node, as the phone did before #1803, draws a plain list's
rows in the order `rows` holds, with no headings and no chip; one that knows none of it draws the results
and the rows as before. So the version stays 1.

A Cards list's cards (backlog #1773, `docs/plans/page-layouts.md`), `cards?` on a node whose `layout` is
`cards`: `{ fit?, pictures?, fields? }`. The desktop works them out as it lays the list out on its own
screen, so a reader draws what the desktop draws and needs none of its rules. Each card is one of the
node's `rows`, or of its `results` on a search node, and the two maps key a card by that row's id. A card
neither map names draws its text alone.

- `fit`: `true` when the pictures show whole in their band. When it is left out, a picture fills its band,
  cropped at its centre.
- `pictures`: each card's picture, its path in the folder (`assets/NAME`). It is the node's cover, or the
  first image among the card's values in the field the list's view names, as the view says. A card with
  none draws no band.
- `fields`: the fields each card shows under its text, in order, by their definitions' ids, each a key of
  `fields`. They are the fields the view's Show names, or, when it names none, the card's own first three
  that hold a value. A card shows its own values in them (its `fields`), each as a search result shows a
  field (above). A field whose value the card's node doesn't carry shows nothing, and never "Required".

The desktop leaves `cards` out when no card draws a picture or a field and the pictures fill their bands.
A reader that knows none of it draws each card with its text alone, so the version stays 1. A list of
three cards, its pictures shown whole, with covers on the first two and a rating on the first and the last:

```json
"cards": {
  "fit": true,
  "pictures": {
    "f3000000-0000-4000-a000-000000000002": "assets/pear-tree.jpg",
    "f3000000-0000-4000-a000-000000000003": "assets/greenhouse.png"
  },
  "fields": {
    "f3000000-0000-4000-a000-000000000002": ["01a15854-6c8a-7be2-ac01-7de1192d19c1"],
    "f3000000-0000-4000-a000-000000000004": ["01a15854-6c8a-7be2-ac01-7de1192d19c1"]
  }
}
```

A day's Template rows (backlog #1586, `docs/plans/calendar-tags.md`, part 5). The tag Settings › Calendar
chooses for every day gives each day the rows of its Template, and of the Templates of the tags it extends.
The desktop draws each row a day holds no copy of on the day, where its copy would stand, and writes the
copy only when the row is changed (`drawnTemplateOf`). A reader draws the same rows from `calendarTags`, a
copy's `templateSource` and a day's `templateDeleted`:

1. The day's tag is `calendarTags.day`. A day whose own `tags` hold it draws nothing, because its copies
   are made and are its `rows`. A date `days` names no node for, one nothing was written on, draws the rows
   under its title.
2. The Templates are the tag's and those of the tags it extends, farthest first: walk `extends` from the
   tag, each tag once at its nearest, and take them by their distance, the farthest first and tags at one
   distance in the order they were met. A tag's Template is the first of its node's `rows` whose `kind` is
   `template`.
3. A Template's rows that copy are its `rows`, each with the rows under it that copy. A field's definition
   (a key of `fields`), a row of `kind` `fields`, `template` or `options`, and a row with an empty `title`
   that is no search copy nothing.
4. Each Template in turn is matched with the day, level by level. A row's copy is the first of the list's
   `rows` whose `templateSource` is the row. A copy in the list's `hiddenRows` (a ticked task on a day that
   hides done tasks) is a copy too: its row is neither drawn nor shown, and the rows drawn around it go
   where they would go without it. A row with no copy, and not in the day's `templateDeleted`, is
   drawn with every row under it. The rows drawn between two copies go right after the first copy, in the
   Template's order, or at the start of the list when no copy comes before them. A row with a copy has its
   own rows matched next, the same way, against the copy's `rows`. The day's `templateDeleted` counts at
   every depth. Each Template sees the rows the ones before it drew, so the nearest tag's rows come first.
5. A list whose `view` sorts, groups or shows fields shows its drawn rows first, in the order they were
   drawn, then its own `rows`.

A drawn row reads as its copy will: the Template row's text, its `kind` when it is `code`, `quote`,
`search`, `trail` or `formula`, and a code block's `codeLanguage`. A copy takes no task, note, tag, field,
icon or view, so the row shows none, and no task count. It is read only and opens no page, since it is no
node's until the desktop makes its copy. A drawn search shows no results: the desktop runs its query for
the day while it is on screen and keeps the results nowhere, and the Template search's own `results` were
run for the Template, so a reader draws it as a search not yet run. A drawn formula shows its `title`, the
formula as typed, for the same reason.

A list laid out as Cards draws its drawn rows as cards, each with its text alone, as the desktop does.

One case draws otherwise than the desktop. A row drawn under a copy goes by the rule above, and the
desktop places it by the Template row's place in its list, which the snapshot doesn't carry: the two agree
until the copy's own rows are moved in among the drawn ones. The keys are additions: a reader that knows none of them draws a day's own rows alone, and a snapshot from before them
has no `calendarTags`, so such a reader draws no Template row and never draws one twice. The version
stays 1.

Every id the snapshot names is a node it holds.

## A capture: `captures/<id>.json`

Written by the phone, one file a capture, named by its id, at the folder's
top. The desktop files it at the end of its day's rows and deletes the file
once the org file holds it. A file the desktop can't read is left where it
is, and named in its toast.

```json capture
{
  "version": 1,
  "day": "2026-11-14",
  "draft": {
    "id": "0193a4f2-6b1c-7d3e-9f00-2a4b6c8d0e12",
    "content": "Call Joana about the [[id:fd000000-0000-4000-a000-000000000004][fleet dashboard]]",
    "note": "",
    "tags": ["tarefa"],
    "task": "todo",
    "createdAt": 1794672000000
  }
}
```

| Key | Holds |
|---|---|
| `version` | `1` |
| `day` | the day it lands under, `YYYY-MM-DD`, on the phone's clock |
| `draft.id` | a UUID, which the row keeps |
| `draft.content` | the row's text, in Org's inline syntax: a link to a node is `[[id:<id>][label]]` |
| `draft.note` | its note, one line, or `""` |
| `draft.tags` | tag names, without `#` |
| `draft.task` | `null`, `todo` or `done` |
| `draft.createdAt` | ms since the epoch |

// The load version's guard (EA11, docs/plans/ea11-a-reload-that-takes-what-changed.md, §2).
//
// A kept index stands across builds while the load's version holds, so a
// change to what a load builds must raise it (`load-version.ts`). This loads
// a fixed workspace, the folder `corpus/workspace/` (EA12a) and
// `corpus/trash.org`, every kind of heading Aleph writes and the shapes an
// edit in Emacs leaves, and
// compares a digest of every table with the one recorded here for the
// version. When it fails, raise LOAD_VERSION and record the digest it prints.

import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../db/index.js'
import { loadFiles } from './load-files.js'
import { LOAD_VERSION } from './load-version.js'
import { createdOfId, joinFolder } from '@aleph/org'
import { present, wallTime } from '@aleph/shared'
import { listWholeFolder, readOrgTexts } from '../workspace-folder.js'

// Version 8's digest moved with migration v24 (EA14b): a load builds the kept
// graph, and an index version 8 loaded before builds the same at its first
// settle, so it stands. It moved again with v25 (docs/plans/graph-values.md),
// which builds every kept graph again at its first settle, for the same reason,
// and with v26 (EA14d, part 5: each node's group of places), which does too.
// Version 10 reads a field's heading and switch per tag (docs/plans/inverse-by-tag.md);
// 9 was a working build's, keyed by the tag's block, whose indexes rebuild.
// Version 11 keeps a tag's colour of its own, `:COLOR: #3a7bd5`, which a
// load before it took for no colour and gave one of the twelve.
// Version 12 keeps the spaces a heading's text ends in, as a save wrote them
// (2026-11-14): a load before it dropped them. Version 13 reads a
// definition's `:FROM_PARENT: t` (docs/plans/field-from-parent.md).
// Version 17 reads a tag's or a field's `:ALEPH_ROLE:`, what Aleph uses it for
// (CLAUDE.md, rule 12, docs/plans/own-tags-and-fields.md).
// Version 18 reads a row's `:LINK_PREVIEW: off`, its link's card taken off.
// Version 19 reads a field with no `:TYPE:` as Free, the type Text was
// renamed to (2026-11-17); the corpus's fields write `:TYPE: free`.
// Version 20 no longer reads `:LINK_PREVIEW: off`: a link's card is kept per
// view (docs/plans/web-link-pill.md), and the corpus's row with it is gone.
// Its digest moved without a raise when the load began filling the Map's
// pins (`place_pins`, `place_notes`, docs/plans/map-section.md, part 2):
// migration v37 fills them itself, so a kept index already holds what a load
// builds, and a rebuild would change nothing.
// Version 21 reads a block's `:TEMPLATE_DELETED:`, the Template rows taken
// out of it, which the broadcast leaves out (docs/plans/template-rows-you-delete.md):
// the corpus's "Write the thing" keeps its tag's Checklist out.
// Version 22 files a node whose only place is a `[[ref:…]]` line as it does
// one whose only place is its own: out of the Library, untagged, its line
// its own place; and counts a link-only row with rows under it as a place
// (docs/plans/exact-clones.md).
// Version 23 makes a month or a day the files leave out, that a trash
// entry's place needs, in date order among its siblings by their headings,
// where it went by id, first among months with random ids: the corpus's
// year reads as one and is sorted after, so its digest stays, and a year
// retitled outside Aleph is not (reload.test.ts's seed 46).
// Version 24 stores a value's label empty while it is its node's name, the
// node's name read wherever it shows (EA15b part 2, migration v40).
// Version 25 keeps the Library entry of an untagged node whose only place is
// a `[[ref:…]]` line, a row made with @ (your answer of 2026-11-19, which
// reverses 22's), counts a link with rows under it as no place, and counts
// each value naming a node in `block_places` (docs/plans/exact-clones.md,
// revised 2026-11-19, migration v41).
// Version 26 leaves a row whose text is one link to a node in no other place
// a link (exact-clones.md, decision 9, 2026-11-19): a load before it made the
// row a place of the node. The corpus's "Named with @, in no other place".
// Its digest moved without a raise with migration v42 (EA15b part 2d): an
// empty table, `labels_behind_names`. A load of files with no note fills it
// with nothing, so a kept index holds what a load builds.
// Its digest moved without a raise with migration v43 (EA15b part 5b):
// `list_rows`, each list's counts, which the migration counts itself, so a
// kept index holds what a load builds.
// Version 27 dates a field's value with no heading of its own from its id, or
// from its holders when its id holds no time, and a value written whole on its
// line as its holder (org-sync/unheaded-time.ts): a load before it gave each
// the load's own time. The corpus's Meeting gained a value of each kind.
// Version 28 reads a field's `:VALUES: nodes`, which a load before it read as
// freeform (docs/plans/one-field-type-for-writing.md); the corpus's `crew`.
// Version 29 reads a node's Properties outline (docs/plans/fields-as-rows.md,
// Part 1), which a load before it read as rows; the corpus's two screenings.
// Version 30 reads a property heading typed with no `:PROPERTY:` by its title,
// verbatim, where 29 made a slug of it, and a value heading's title holding
// brackets as its label (docs/plans/fields-as-rows.md, Part 2); the first
// screening's "Energy level" and "working title".
// Version 31 reads a property heading written as one link to its definition,
// and a month or a day of the Calendar written with no drawer, its id from its
// date and found so by a trash entry's calendar chain; and it gives a year,
// month or day its date's midnight as its times, leaving aside any its drawer
// holds (docs/plans/leaner-files.md). The corpus gained a bare November with a
// row on its 3rd, a trash entry naming that day, the second screening's
// rating as a link line, and a definition, mood, with no :TYPE: or :MULTI:.
// Its digest moved without a raise when the corpus gained a link line naming
// a value's node under a row, the first screening's mood under its row
// (docs/plans/values-as-places.md, step 9): a load already read it as a second
// place of the node. Version 32: a load holds in the Trash the values that
// live only in a trashed node's fields (docs/plans/values-as-places.md, step 4).
// Version 33 reads a heading with no drawer whose whole text is one link with
// no label, `[[id:X]]` as Emacs lets one be typed, as a place of its node, as
// it reads one with its label (the user's answer of 2026-11-26): a load before
// it made a row holding the link. The corpus's "A first step" placed again in
// Home so.
// Its digest moved without a raise with migration v46 (EA15b part 6): an
// empty table, `fields_owed`, the log of field rows an open settles. A load
// settles every row itself and leaves it empty, so a kept index holds what
// a load builds.
// Its digest moved without a raise with migration v47 (EA15b part 9, E39):
// `value_fields`, which fields name each node, filled by the migration at the
// upgrade and kept by its triggers, so a kept index holds what a load builds
// (the user's answer of 2026-11-30).
// Its digest moved without a raise with migration v50 (E106): `file_nodes`,
// the file nodes, filled by the migration at the upgrade and kept by its
// triggers, which a load rests and `fillLinks` fills, so a kept index holds
// what a load builds.
// Its digest moved without a raise when the corpus gained a row that is one link and nothing else, a block of its own
// that a load turns into a place of the node it names (`convertSoleLinkWrappers`, test audit ME6): with that repair
// switched off the digest differs, which it did not before.
// Version 34 binds a field whose definition is in the trash to it, by the id its property heading links (backlog
// #1366), where 33 read it as a field of its own named by its key; the first screening's "Venue".
// Version 35 reads a hidden mark and a view naming a field in the trash by its id, `prop@<id>` (backlog #1376), where
// 34 dropped them; the first screening sorts by the "Venue" in the trash, and a row named with @ hides it.
// Version 36 keeps a row of each definition on a node that holds a field in the trash and a live one of its name
// (backlog #1374, migration v51), where 35 put the live one's values in the trashed one's row; the first screening
// holds a second, live "Venue".
// Version 37 names a formula by its name, `Rent` for `Rent =800` (FX2, docs/plans/fx2-formula-rows.md, step 6,
// `labelOf`), where 36 named it by its whole text: a value whose line reads `[[id:X][Rent]]` stores its label as one
// that follows its node. The corpus's Budget, in Home: Rent, a formula with an IF over a link to it, its value in the
// page's mood, and a link line placing Rent on 2 October.
// Its digest moved without a raise when the corpus gained FX4's headings (docs/plans/fx4-formulas-in-fields.md, step 3):
// Price, Qty, Total set by a formula with its formula row under the definition, Note, an `#invoice` tag binding them,
// and Invoice 1 in Home holding values, a stale Total and a formula value; a load of the corpus without them holds 37's.
// Version 38 keeps the kind a value's own heading holds (FX4, docs/plans/fx4-formulas-in-fields.md, 2.7): a formula
// value loads as a formula, where 37 read every value's heading as plain text and the next save wrote it without its
// `:KIND:`. The corpus's Invoice 1 holds one, its Note.
// Its digest moved without a raise with migration v52 (backlog #1526): `tag_lineage` and `effective_tag_properties`,
// the tags' lineage kept as tables, filled by the migration at the upgrade and kept by its triggers, which a load rests
// and fills, so a kept index holds what a load builds. With the two tables left out the digest is the one before.
// Version 39 reads a formula in a sentence, `{=…}`, whole (FX5, docs/plans/fx5-formulas-in-a-sentence.md, 2.11): a
// marker inside one opens and closes no span, and its plain text is `{=` + its body with each link by its label + `}`,
// where 38 read the heading's markers as Org does, so a label and the search words of such a heading differ. The
// corpus's Budget holds three: one with a link, two in one heading, one inside bold.
// Version 40 reads a list's `:LAYOUT:` (docs/plans/document-view.md, migration v54), which a load
// before it took for a field of the node's. The corpus's Project lays out as a document.
// Version 41 reads a node's `:ICON:` and `:COVER:` (docs/plans/page-icons-and-covers.md, migration v55), which a
// load before it took for fields of the node's. The corpus's Project has both.
// Version 42 reads a list's `:CARD_PICTURE:` (docs/plans/page-icons-and-covers.md, part 4, migration v57), which a
// load before it took for a field of the node's. The corpus's Project takes its cards' pictures from its rating, fitted.
// Its digest moved without a raise with migration v58 (docs/plans/date-display.md): `date_show` on a
// definition, `both` for every field in the corpus, which no file names. A load reads `:DATE_SHOW:`, and no
// file written before this build holds the key, so a kept index holds what a load builds.
// Version 43 reads a value's label as following its node when it is the node's name as a save writes it, flattened
// (backlog #1654): a name holding Org's escape, markup typed as text, lost it in the file, and 42 read the label as one
// of your own. The corpus's Budget holds such a row, its value in the page's deposit.
// Version 44 reads a built row's `:TEXT:`, `:BUILT:` and `:TEXT_BY:`, and a tag's `:TEXT_BY: formula`
// (docs/plans/built-text.md, D5 to D7, migration v59), which a load before it took for fields of the node's: each row a
// tag with a formula builds gets its line, by D6's rule, and a row no tag builds reads as its `:TEXT:`. The corpus's
// `standup` and `retro` and seven rows, one for each case of the rule.
// Version 45 (backlog #104): a value line with no label naming an id no block has stays text, which the corpus does not hold, so the digest held.
// Its digest moved without a raise with migration v60 (docs/plans/built-text.md, D9, stage 3): a load ends with
// `builds_owed` holding every tag with a formula, so the session builds each row from what its file holds, and the
// migration logs the same at the upgrade, so a kept index holds what a load builds. The corpus's `standup` and `retro`.
// Version 46 (backlog #1783): when one id has a value line with no label and one with a label, the node takes the label
// whichever line comes first, where 45 made no node when the bare line came first. The corpus holds no such pair.
// Version 47 reads a trash entry's `:TRASHED_MENTION:` and `:TRASHED_VALUE:`, what a Delete everywhere changed, and
// `:TRASHED_FIELD:`, the row and field a value left, which a load before it read as fields of the entry, into the trash
// table's `unlinked` and `value_from` (migration v64, docs/plans/restore-puts-links-back.md). The corpus's trash file
// holds the three keys: a mention and a value on "Gone with its child", the value with its own label (#1809), a field
// and a loose key on two entries of its own.
// Version 48 (backlog #1830): a drawer's value written `[[id:X][]]` whose node has no heading is an empty value again,
// its node made, where 47 kept it as the text `[[id:X]]`; #104's rule holds for a bare Properties outline line alone.
// The corpus holds no such line, so the digest stays.
// Version 49 (backlog #1836): a link label's zero-width spaces read as the writer's escapes, a pair as one and one alone
// as nothing, where 48 took out only the ones beside a bracket. A value's line naming a node whose text holds a mention
// of a title ending in `]` now reads that mention whole, and a label written before with a zero-width space away from
// a bracket reads without it. The corpus holds neither, so the digest stays.
// Version 50 (backlog #1841): a node in the Trash has its places in the order its entry's `:TRASHED_FROM:` lines name
// them, home first, which is the order the index made them in, where 49 made them in the order the outline holds them.
// The order is the placements' rowids, which the digest leaves out, so it stays.
// Version 51 (backlog #1849): a formula's name is its label as typed, `+C+`, where 50 read Org's markup in it and named
// it `C`, so a formula's other name equal to its name as typed is its main name and dropped, where 50 kept it. The
// corpus holds no formula whose name forms markup, so the digest stays.
// Version 52 (backlog #1862): a value's node written in full under its holder reads the value's own label from its
// `:VALUE_LABEL:`, where 51 read that key as a field of the node and the value took the node's name. The corpus holds
// no such key, so the digest stays.
// Version 53 (backlog #1739): a row's text ends at its last character, as Org reads a title, where 51 kept the spaces a
// heading ended in and the ones Emacs puts before its tags. The corpus's row whose text ends in a space.
// Version 59 (backlog #1930): a formula or a code block written in full as a value reads the value's text as the label
// its node goes by (`labelOf`), where 52 took the node's whole text, so the corpus's formula value on Invoice 1 reads
// another text and the digest moves. A value with no row of its own that a row links to stays in its field, where 52
// filed it in the Library too; the corpus holds no such value.
// Version 60: 53 and 59 together, as they met on main: a row's text ends at its last character (#1739) and a
// formula or code block written as a value reads the value's text as its label (#1930), so the digest moves.
// Version 61 (backlog #1635): a year, a month or a day of the Calendar under two headings loads as one node, where 60
// loaded each heading as its own. The corpus writes every date once, so its digest stays.
// Version 63 (backlog #1981): a row with its own `:ID:` holding only a link to a node, under a value that node's own
// subtree holds, loads as a row holding the link, where 60 made it a placement of the node: the check a mention made a
// clone meets climbs through the field of a node with no row of its own (`standsBelow`). The corpus holds no such row,
// so the digest stays.
// Version 64 reads a list's `:NUMBERED: t` (docs/plans/numbered-rows.md), which a load before it took for a
// property of the person's called NUMBERED and left out; the view's row holds it. It was built as 62 on the cloud's
// branch, and main had taken 63 by the time it merged, so 62 was never a load's version.
// Version 65 (backlog #1961): the node a load writes in a done task's empty Boolean field takes an id worked out from the
// task and the field, and its task's time, where 64 gave it a random id and the load's time. The corpus holds no such
// task, so the digest stays.
// The digest moves without a raise with migration v69 (backlog #1292): `several` on `block_properties`, the mark of a
// property holding two values or more, filled by the migration at the upgrade and kept by its triggers, which stay on
// at a load, so a kept index holds what a load builds.
const RECORDED = { version: 65, digest: '7d71a76e2e46832a' }

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu

/** The corpus's home zone, which its times read in, wherever the Mac is (docs/plans/home-time-zone.md). */
const ZONE = 'Europe/Lisbon'

/** A time as the file writes one, in the corpus's zone, so the digest holds in any. */
function wallClock(ms: number): string {
  const d = wallTime(ms, ZONE)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.y}-${p(d.m)}-${p(d.d)} ${p(d.h)}:${p(d.min)}:${p(new Date(ms).getUTCSeconds())}`
}

/**
 * Tables no load builds: the calendar days' counts (v27), which the first
 * read after a load counts whole, as it does after the migration in an
 * index kept from before, so a load that leaves them asks no rebuild.
 */
const COUNTED_AT_READ = new Set(['day_rows', 'day_rows_pending'])

/**
 * Every table's rows, each as JSON: the ids a load mints (a placement's, a
 * value's, a block's for a heading with none) as one word, the load's clock
 * as another, a time the row's id holds as a third (EA12c), and every other
 * time as the wall clock the file wrote; a graph node's group, which its id
 * decides, with a minted id.
 */
function tables(db: Database, known: ReadonlySet<string>, from: number, to: number): Record<string, string[]> {
  const virtual = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").pluck().all() as string[]),
  )
  const shadow = (name: string) => [...virtual].some(v => name.startsWith(`${v}_`))
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[])
    .filter(n => !virtual.has(n) && !shadow(n) && !COUNTED_AT_READ.has(n))
  const out: Record<string, string[]> = {}
  for (const name of names) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>
    out[name] = rows
      .map(row => {
        const idTime = typeof row['id'] === 'string' ? createdOfId(row['id']) : null
        const minted = typeof row['id'] === 'string' && UUID.test(row['id']) && !known.has(present(row['id'].match(UUID))[0])
        UUID.lastIndex = 0
        return JSON.stringify(
          Object.fromEntries(
            Object.entries(row).map(([k, v]) => {
              // A graph node's group of places is its id's (EA14d, part 5).
              if (k === 'grp' && minted) return [k, '<its id>']
              if (typeof v === 'string') return [k, v.replace(UUID, id => (known.has(id) ? id : '<minted>'))]
              if (typeof v === 'number' && v === idTime) return [k, '<its id>']
              if (typeof v === 'number' && v >= 1e12) return [k, v >= from && v <= to ? '<now>' : wallClock(v)]
              return [k, v]
            }),
          ),
        )
      })
      .sort()
  }
  return out
}

describe('the load version', () => {
  it('holds while what a load of the corpus builds holds', () => {
    const corpus = join(import.meta.dirname, 'corpus')
    const folder = join(corpus, 'workspace')
    const files = readOrgTexts(folder, listWholeFolder(folder).keys())
    const text = joinFolder(files).text
    const trash = readFileSync(join(corpus, 'trash.org'), 'utf8')
    const known = new Set([...text.matchAll(UUID), ...trash.matchAll(UUID)].map(m => m[0]))
    const dir = mkdtempSync(join(tmpdir(), 'aleph-load-version-'))
    try {
      const db = openDatabase(dir)
      const from = Date.now() - 60_000
      try {
        loadFiles(db, text, { zone: ZONE, trash, now: Date.now() })
        const all = tables(db, known, from, Date.now() + 60_000)
        // A load that builds nothing would hold any version.
        expect(present(all['blocks']).length).toBeGreaterThan(50)
        const digest = createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 16)
        const counts = Object.entries(all).filter(([, rows]) => rows.length > 0).map(([t, rows]) => `${t} ${rows.length}`)
        expect(
          { version: LOAD_VERSION, digest },
          `what a load of corpus/ builds is not what version ${RECORDED.version} recorded: raise LOAD_VERSION in ` +
            `load-version.ts and record { version: ${RECORDED.version + 1}, digest: '${digest}' } here.\n` +
            `Rows: ${counts.join(', ')}`,
        ).toEqual(RECORDED)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

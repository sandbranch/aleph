// The reload by file (EA12a, docs/plans/ea12-the-folder-of-org-files.md, §2; split of reload.test.ts, docs/plans/split-reload.md, step 8): over random
// edits to the files made outside Aleph, a reload that reads only the changed files, in part, leaves the index holding what a full load of the
// folder builds, and asks for no file it can name by heading. Its comparison and its edits are those of `reload-plan.test.ts` (`reload-harness.ts`).
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../db/index.js'
import { planReload, planReloadSteps } from './reload-plan.js'
import type { WorkspaceTexts } from './reload-types.js'
import { renderWorkspace } from './sync.js'
import { splitText } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { graphDiff } from './test-support.js'
import { renderTrash } from './trash-render.js'
import { createBlock } from '../services/block-edits.js'
import { syncTagTemplate } from '../services/tag-blocks.js'
import { addPropertyValue } from '../services/block-properties.js'
import { loadWorkspace } from './load.js'
import { throughFolder } from './test-support.js'
import { DIRECTOR, FILM, SOURCE, WRITE, valueBlockOf } from '../../../test-support/writer-workspace.js'
import {
  NOW,
  UUID,
  corpus,
  headings,
  HOME,
  LIBRARY,
  headingLine,
  EDITS,
  edit,
  graphText,
  DONE_RENAMED,
  load,
  saved,
  stepped,
  stepThrough,
  oneEditAtSixSeeds,
  reads,
  compareByFiles,
  compareByFilesInSteps,
  placeTrailRowFirst,
  atHeading,
  copiedUnder,
  removed,
  idsOf,
} from '../../../test-support/reload-harness.js'

// ---------------------------------------------------------------------------
// By file (EA12a): the changed files alone, held to a full load of the folder
// ---------------------------------------------------------------------------
// The corpus's A detail, a Library page placed under A first step, in its
// month, and twice in home.org; and the day row that links Ana, whom
// home.org holds.
const DETAIL = 'fd000000-0000-4000-a000-000000000003'
const FIRST_STEP = 'fd000000-0000-4000-a000-000000000002'
const MET_ANA = /^(\*+ Met \[\[id:fd000000-0000-4000-a000-000000000004\]\[Ana\]\] again)$/mu

/**
 * A detail's heading removed from its Library month, and its link line under
 * A first step put at the first place under that row (F13).
 */
function detailLeavesTheLibrary(before: WorkspaceTexts): WorkspaceTexts {
  const lines = before.text.split('\n')
  const page = headings(lines).find((h) => h.id === DETAIL)
  if (page === undefined) throw new Error('the corpus holds no A detail')
  lines.splice(page.at, page.end - page.at)
  const under = () => {
    const step = headings(lines).find((h) => h.id === FIRST_STEP)
    if (step === undefined) throw new Error('the corpus holds no A first step')
    return headings(lines).filter((h) => h.at > step.at && h.at < step.end && h.level === step.level + 1)
  }
  const link = under().find((h) => h.id === null && h.title.startsWith(`[[id:${DETAIL}]`))
  if (link === undefined) throw new Error('A first step holds no A detail')
  const moved = lines.splice(link.at, link.end - link.at)
  const first = under()[0]
  lines.splice(first === undefined ? link.at : first.at, 0, ...moved)
  return { text: lines.join('\n'), trash: before.trash }
}

// The corpus's October in the Library: Meeting, a page with no rows, and
// Pasted task, a page holding its Checklist and a row under it.
const MEETING = 'a117222f-87b5-41f6-8daa-9a2adccfee0d'
const PASTED = '3d1caf21-20fc-4e93-b4d0-671bb0f8cd7c'
const UNDER_IT = '60067f49-1941-45b6-aa13-dd8894186ea8'
const LIBRARY_OCTOBER = 'library/2026-10.org'
// In home.org: the file row, which holds rows, the row before a plain one,
// that one, and the place of a Library page that a trash entry names as the
// row it went after.
const PAPER = '20224c57-9f74-46d3-8f1e-78b5ec99f298'
const ENDS_IN_A_SPACE = 'fd000000-0000-4000-a000-000000000099'
const NEW_ANA_AND_GHOST = 'e96a57e8-2ac0-4cbf-a27a-9c37456eb0a6'

// In the Library's October: Screening, the first holder of Lena Varga, a
// value typed in its crew field that Second screening holds too; the value
// of its hora field; and Tense, a value typed in Meeting's mood field, in no
// other place.
const SCREENING = '01a1f600-0000-7a00-a000-000000000031'
const LENA = '01a1f600-0000-7a00-a000-000000000032'
const HORA_VALUE = '01a1f600-0000-7a00-a000-000000000033'
const TENSE = '11111111-0000-4000-a000-0000000000a1'
// The corpus's September, a month of 2026 with a day of its own.
const SEPTEMBER = '5273ac7f-5e14-41ed-9ac9-2e085a0f8f7e'
// The corpus's Named with @, a Library page in no other place, and the row in home.org that is one link to it.
const NAMED_ONCE = '01a1f600-0000-7a00-a000-000000000011'
const LINK_TO_IT = '01a1f600-0000-7a00-a000-000000000012'
// Second screening, another holder of Lena Varga in its crew field, and A row
// first, its row made at 10:10; and A new row, a row of home.org with no other
// place, made at 09:52.
const SECOND_SCREENING = '01a1f600-0000-7a00-a000-000000000037'
const A_ROW_FIRST = '01a1f600-0000-7a00-a000-000000000038'
const NEW_ROW = '10b58839-ab20-4c6b-9fe2-d279e3fdcc4c'
const NEW_ROW_MADE = '[2026-10-28 Wed 09:52]'
// A row of home.org, a task's template copy left behind.
const LEFTOVER_COPY = '11111111-0000-4000-a000-000000000002'

/** A subtree copied as Emacs copies it, ids and all, the copy before the original. */
const copiedBefore = (id: string) => atHeading(id, (lines, h) => void lines.splice(h.at, 0, ...lines.slice(h.at, h.end)))

/** A heading one level deeper, with what is under it: a row of the row before it. */
const demoted = (id: string) =>
  atHeading(id, (lines, h) => {
    for (let i = h.at; i < h.end; i++) if (/^\*+ /u.test(present(lines[i]))) lines[i] = `*${String(lines[i])}`
  })

/** A trash entry for a row that went from under Pasted task, after the row under it. */
const TRASHED_AFTER_UNDER_IT =
  '* A row trashed from under the pasted task\n:PROPERTIES:\n:ID: 44444444-0000-4000-a000-000000000009\n' +
  ':CREATED: [2026-10-28 Wed 09:52]\n:UPDATED: [2026-10-28 Wed 09:52]\n:TRASHED: [2026-10-29 Thu 10:00]\n' +
  `:TRASHED_FROM: [[id:${PASTED}][Pasted task]] after [[id:${UNDER_IT}][under it]]\n:END:\n`

/**
 * Done, the option of the status field the corpus's tasks name, retitled in
 * its file outside Aleph: the holders' lines still read Done.
 */
function retitleDoneOutside(before: WorkspaceTexts): WorkspaceTexts {
  const heading = /^(\*+) Done\n(:PROPERTIES:\n:ID: fc000000-0000-4000-a000-000000000003\n)/mu
  if (!heading.test(before.text)) throw new Error('the corpus holds no Done option')
  return { ...before, text: before.text.replace(heading, `$1 ${DONE_RENAMED}\n$2`) }
}

describe('a reload by file builds what a full load of the folder builds (EA12a)', () => {
  // A node values name, retitled outside Aleph: the reload lists it behind
  // and stores its holders' labels empty, as a load of the files with the
  // note builds (EA15b part 2d; docs/engine.md, A rename's catch-up). Any
  // such node: the status field's option Done is the corpus's.
  it('a node values name, retitled outside, its holders left behind', () => {
    expect(compareByFiles(retitleDoneOutside)).toBe('')
  })

  // Backlog #105. The trash file writes no time finer than the minute, so
  // two entries trashed in the same one stand in the file's order, which a
  // load keeps. One another writer trashed, gained in the file after an entry
  // of its minute, stands after it once reloaded too, though the read in part
  // places only some of that minute's entries (a field's definition is in a
  // file it leaves out).
  it('a Trash entry gained outside, after one trashed in the same minute, stands in the file’s order', () => {
    const gained =
      '* A row another writer trashed\n:PROPERTIES:\n:ID: 44444444-0000-4000-a000-000000000051\n:CREATED: [2026-10-20 Tue 09:00]\n' +
      `:TRASHED: [2026-10-20 Tue 10:00]\n:TRASHED_FROM: [[id:${LIBRARY}][Library]]\n:END:\n`
    expect(compareByFiles((before) => ({ ...before, trash: `${before.trash.replace(/\n*$/u, '\n')}${gained}` }))).toBe('')
  })

  // Found by the walks once FX2 step 6's corpus held a page made after every other (Budget's Rent). A day's drawer
  // taken off in Emacs leaves its old id named by a Library line, so the reload makes it a stub, which `makeStub`
  // files last; a load's sort puts it before the pages made after it, and the reload refiles it there too.
  it('a day’s drawer taken off outside, its old id a stub the Library files before a page made after it', () => {
    const SUNDAY = '06509364-478c-4427-9795-da0c30ef6206'
    const bare = atHeading(SUNDAY, (lines, h) => void lines.splice(h.at + 1, lines.indexOf(':END:', h.at) - h.at))
    expect(compareByFiles(bare)).toBe('')
  })

  it('a trail’s row placed again under its own trail, first', () => {
    expect(compareByFiles(placeTrailRowFirst)).toBe('')
  })

  // Found by the one-edit walk once FX4 step 3 grew the corpus (2026-12-10). A month retitled outside into no date
  // leaves its month's file for its year's, which the folder lists after the months' files: the reload sorts the year's
  // list, which holds a heading read anew, as a load sorts it (`sortCalendar`).
  it('a month retitled into no date goes after its year’s dated months', () => {
    expect(compareByFiles(atHeading(SEPTEMBER, (lines, h) => void (lines[h.at] = headingLine(h, `${h.title} edited`, h.tags))))).toBe('')
  })

  // Found by the one-edit walk at 40 seeds once FX4 step 3 grew the corpus (2026-12-10). The row in home.org that is
  // one link to a page in no other place, copied with its ids under that page: the copy, a row of its own (its id is
  // home.org's), links the page from another row, a second place of it, so the row in home.org becomes a placement of
  // the page (`otherPlaces`). The reload reads that row anew among the rows linking a node a row read anew links.
  it('a row that is one link, copied with its ids under the page it links', () => {
    expect(compareByFiles(copiedUnder(LINK_TO_IT, NAMED_ONCE))).toBe('')
  })

  // F13 (EA15b part 4): the index says the Library holds the page, and the
  // text found no more. Its other places, in home.org, say which one writes
  // its heading now, so their file is asked for.
  it('a page that left the Library outside, placed in a file read and in one left out', () => {
    expect(compareByFiles(detailLeavesTheLibrary, { text: corpus.text, trash: '' })).toBe('')
  })

  // E51 (EA15b part 4): Ana has her row, in home.org, and other rows link
  // her from other files. A word typed in the day's row reads its month,
  // and asks for none of theirs.
  it('a row linking a page in another file reads its own file', () => {
    const read = reads.read
    let month = ''
    let folder: ReadonlySet<string> = new Set()
    const diff = compareByFiles(
      (texts) => {
        if (!MET_ANA.test(texts.text)) throw new Error('the corpus holds no row linking Ana from a day')
        const edited = texts.text.replace(MET_ANA, '$1 today')
        const was = splitText(texts.text, hostTimeZone(), NOW)
        folder = new Set(was.keys())
        month = present([...splitText(edited, hostTimeZone(), NOW)].find(([path, text]) => was.get(path) !== text))[0]
        return { ...texts, text: edited }
      },
      { text: corpus.text, trash: '' },
    )
    expect(diff).toBe('')
    expect(month).toMatch(/^calendar\/\d{4}-\d{2}\.org$/u)
    // The month, and the files of the nodes above it that the folder holds: the Calendar's and the year's.
    const above = ['calendar.org', month.replace(/-\d{2}\.org$/u, '.org')].filter((path) => folder.has(path))
    expect(reads.read - read).toBe(1 + above.length)
    expect(folder.size).toBeGreaterThan(1 + above.length)
  })

  // EA15b part 4b: A detail's heading goes from its Library month, and
  // home.org, which the first try leaves out, places it twice. The
  // comparison asks for that file before a step runs, so no try writes
  // anything it then rolls back.
  it('a page gone that another file places is asked for before any write', async () => {
    const ran = { ...stepped }
    expect(await compareByFilesInSteps(removed(DETAIL), { text: corpus.text, trash: '' })).toBe('')
    expect(reads.tries).toBeGreaterThan(1)
    expect(stepped.reloads - ran.reloads).toBe(1)
    expect(stepped.undone - ran.undone).toBe(0)
  })

  it('from the files Aleph wrote, unchanged', () => {
    expect(compareByFiles((texts) => texts)).toBe('')
  })

  // A value that keeps children is written under its first holder (FD5):
  // the film's director is the task's too, and the task, first by id,
  // lives in a Library month. A note typed under the film, in home.org,
  // reads the film's fields again, and leaves the value's heading where
  // the read doesn't reach.
  it('keeps a value’s heading under its first holder, in a file the read leaves out (FD5)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-reload-files-'))
    let from: WorkspaceTexts
    try {
      const db = openDatabase(dir)
      loadWorkspace(db, throughFolder(SOURCE))
      const ctx = { db, requestOrgSync: () => {} }
      const director = valueBlockOf(db, FILM)
      createBlock(ctx, 'a note on the director', null, director, 'a0')
      addPropertyValue(ctx, { id: 'w', blockId: WRITE, propertyId: DIRECTOR }, 'Directed by Ana', director)
      const { text, written } = renderWorkspace(db)
      from = { text, trash: renderTrash(db, written).text }
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    const read = reads.read
    const diff = compareByFiles(
      (texts) => ({ ...texts, text: texts.text.replace(/^(\*+ In the Mood for Love\n:PROPERTIES:\n(?:.*\n)*?:END:\n)/mu, '$1A note typed in Emacs.\n') }),
      from,
    )
    expect(diff).toBe('')
    // home.org alone: the Library month holding the value's heading was not read.
    expect(reads.read - read).toBe(1)
  })

  for (const name of Object.keys(EDITS)) {
    it(`after one edit: ${name}`, () => {
      const ran = oneEditAtSixSeeds(name, compareByFiles)
      // An edit that found nothing to change proves nothing.
      expect(ran.applied).toBeGreaterThan(0)
      expect(ran.failures).toBe('')
    }, 60_000)
  }

  /**
   * The walk by file from `from`: random edits, a few at a time, each
   * reload held to a full load of the folder. One in ten runs in steps.
   */
  const walkByFile = async (from: WorkspaceTexts): Promise<{ seeds: number; first: number; failures: string[] }> => {
    const seeds = Number(process.env['RELOAD_SEEDS'] ?? 60)
    const most = Number(process.env['RELOAD_EDITS'] ?? 4)
    const first = Number(process.env['RELOAD_FROM'] ?? 1)
    const failures: string[] = []
    for (let seed = first; seed <= seeds; seed++) {
      let done: string[] = []
      const change = (texts: WorkspaceTexts) => {
        const edited = edit(texts, seed, 1 + (seed % most))
        done = edited.done
        return edited.texts
      }
      // One in ten in steps, each try's plan a step at a time (EA15b part 4, step 7).
      const diff = seed % 10 === 0 ? await compareByFilesInSteps(change, from) : compareByFiles(change, from)
      if (diff !== '') failures.push(`seed ${seed} (${done.join('; ')}):\n${diff}`)
    }
    return { seeds, first, failures }
  }

  // `RELOAD_SEEDS=400 RELOAD_EDITS=6` runs a longer walk by hand, and
  // `RELOAD_FROM=62 RELOAD_SEEDS=62` one seed of it.
  it('after random edits, a few at a time, reading fewer files than the folder holds', async () => {
    const ran = { ...stepped }
    const { seeds, first, failures } = await walkByFile(corpus)
    expect(`${failures.length} of ${seeds - first + 1} differ\n${failures.slice(0, 3).join('\n\n')}`).toBe(`0 of ${seeds - first + 1} differ\n`)
    // The walk met the steps: a reload in ten ran through them.
    if (first === 1 && seeds >= 60) expect(stepped.reloads - ran.reloads).toBeGreaterThanOrEqual(4)
    // And their turns: each read and comparison ended its task between its pieces (EA15b part 4b, step 7b).
    if (first === 1 && seeds >= 60) expect(stepped.turns - ran.turns).toBeGreaterThanOrEqual(4 * 10)
    // The point of it: most reloads read a few of the files, which a walk
    // from a later seed, of a few, says nothing about.
    if (first === 1) expect(reads.read).toBeLessThan(reads.all / 2)
  }, 600_000)

  // The same walk with two entries more in the Trash, each with a place
  // under the Library and one under a page of rows (EA15b part 4d): the
  // shape a tagged node leaves when it is deleted from a page that lists it.
  // The walk's edits put them back and delete them for good among the rest.
  it('after the same random edits, with Trash entries that stood under the Library and under a page', async () => {
    const twoPlaces = (n: number, at: string, after: string, under: string, row: string | null) =>
      `* A node trashed from the Library and from under a page, ${n}\n:PROPERTIES:\n:ID: 44444444-0000-4000-a000-0000000000${n}\n` +
      `:CREATED: [2026-10-28 Wed 09:5${n % 10}]\n:TRASHED: [${at}]\n` +
      `:TRASHED_FROM: [[id:${LIBRARY}][Library]] after [[id:${after}][a page]]\n` +
      `:TRASHED_FROM+: [[id:${under}][a page]]${row === null ? '' : ` after [[id:${row}][a row]]`}\n:END:\n`
    const trash = corpus.trash + twoPlaces(71, '2026-10-30 Fri 10:00', MEETING, PASTED, UNDER_IT) + twoPlaces(72, '2026-10-31 Sat 10:00', DETAIL, MEETING, null)
    const { seeds, first, failures } = await walkByFile({ text: corpus.text, trash })
    expect(`${failures.length} of ${seeds - first + 1} differ\n${failures.slice(0, 3).join('\n\n')}`).toBe(`0 of ${seeds - first + 1} differ\n`)
  }, 600_000)

  // The deeper walk's seeds of 2026-11-11 (`RELOAD_SEEDS=400
  // RELOAD_EDITS=6`), held at their edits, after the walk, whose count of
  // the files read they would raise: each restores a row trashed from a day
  // that held nothing else, whose year the trash's entry made in the read's
  // old text while the folder holds it by a month the read left out.
  for (const seed of [4, 170, 290, 304, 331, 337]) {
    it(`the deeper walk’s seed ${seed}, at its edits`, () => {
      expect(compareByFiles((before) => edit(before, seed, 1 + (seed % 6)).texts)).toBe('')
    })
  }

  // The deeper walk's seed 295 of 2026-11-26. A value's node with no place
  // of its own is written in full under its first holder, and every other
  // holder writes its link line (docs/plans/fields-as-rows.md). Its heading
  // deleted outside Aleph, the other holder's line still names it: a load
  // makes it again from that line's label. The other holder's label is
  // stored empty, as one that follows its node, so the reload made the node
  // again with no name, and the next save would have written the empty name
  // into the file.
  it('a value’s heading gone from under its first holder keeps its name for the holder whose line names it', () => {
    expect(compareByFiles(removed(LENA))).toBe('')
    // The first holder's whole outline gone, as the walk removed it.
    expect(
      compareByFiles(
        atHeading(SCREENING, (lines, h) => {
          const outline = headings(lines).find((o) => o.at > h.at && o.at < h.end && o.level === h.level + 1 && o.title === 'Properties')
          if (outline === undefined) throw new Error('the screening holds no outline')
          lines.splice(outline.at, outline.end - outline.at)
        }),
      ),
    ).toBe('')
  })

  // Backlog #103. A value's node whose heading is gone, named by two holders'
  // lines that hold different labels for it, as only an edit outside Aleph
  // leaves them: a rename's catch-up writes every holder. A load makes the
  // node again from the line it reads first, in the file's order; the reload
  // took the first label the index stored, which the holder read anew had
  // moved to the end.
  it('a value’s heading made a line with another label than its other holder’s, the node named as the file’s first line names it', () => {
    const asLine = atHeading(LENA, (lines, h) => void lines.splice(h.at, h.end - h.at, `${'*'.repeat(h.level)} [[id:${LENA}][Lena V.]]`))
    expect(compareByFiles(asLine)).toBe('')
    // The other holder's heading, which the part read leaves out, is asked of the month: no file is read whole.
    expect(reads.tries).toBeGreaterThan(1)
    expect([...reads.parts]).toEqual([LIBRARY_OCTOBER])
    expect(reads.whole).toBe(0)
  })

  // Backlog #102. A node with one row, in a file the read leaves out, that a
  // holder read anew gains as a value: a field holding a row that exists
  // elsewhere files it in the Library. A page made in the same minute is
  // filed by the same reload. A load files the two in the order it makes
  // their blocks, the file's; the reload filed the one whose heading it had
  // read first and the other after it.
  it('a node a value gains in a holder read anew, its row in a file the read leaves out, files in the file’s order', async () => {
    const gainsValue = atHeading(SECOND_SCREENING, (lines, h) => {
      const at = lines.findIndex((l, i) => i > h.at && i < h.end && l.includes(`[[id:${LENA}]`))
      if (at === -1) throw new Error('the second screening holds no Lena Varga')
      lines.splice(at + 1, 0, `${present(/^\*+/u.exec(present(lines[at]))?.[0])} [[id:${NEW_ROW}][A new row]]`)
    })
    // The page made in the minute the row was, tagged, which files it.
    const filedWithIt = atHeading(A_ROW_FIRST, (lines, h) => {
      lines[h.at] = headingLine(h, h.title, [...h.tags, 'event'])
      for (let i = h.at; i < h.end; i++) lines[i] = present(lines[i]).replace(/^:CREATED: .*$/u, `:CREATED: ${NEW_ROW_MADE}`)
    })
    const edit = (before: WorkspaceTexts) => filedWithIt(gainsValue(before))
    expect(compareByFiles(edit)).toBe('')
    // The row's heading is asked of home.org, read in part: no file is read whole.
    expect(reads.tries).toBeGreaterThan(1)
    expect([...reads.parts].sort()).toEqual(['home.org', LIBRARY_OCTOBER])
    expect(reads.whole).toBe(0)
    // And in steps, the try that asks rolled back whole.
    expect(await compareByFilesInSteps(edit)).toBe('')
  })

  // Backlog #1512, the walk by file's copyElsewhere at seed 114. Screening
  // holds two fields of one name, its two Venue definitions (#1374). Copied
  // with its ids under a row of home.org, the copy loads as a page with both.
  // The comparison listed a holder's values by their field's name, so the two
  // Venues tied and stood as the database's plan read them: one order in the
  // reloaded index, the other in a load's, where the app and the writer show
  // them alike in both. It lists them in the app's order.
  it('a page holding two fields of one name, copied with its ids under a row of another file', () => {
    expect(compareByFiles(copiedUnder(SCREENING, LEFTOVER_COPY))).toBe('')
  })

  // Backlog #1512, the walk by file's copyElsewhere at seeds 29, 70, 79 and
  // 148. A row of home.org is one link to a node in no other place, so it
  // stays a row. Copied with its ids under a row of the Library, the copy is
  // a second row holding the node, which a load counts as its second place:
  // the row of home.org becomes a place of the node, as its blur would make
  // it. The reload reads October alone and looked at the rows holding a node
  // placed again, not one a row it read links to.
  it('a row that is one link, copied with its ids into another file, becomes a place of its node in the file left out', () => {
    expect(compareByFiles(copiedUnder(LINK_TO_IT, SECOND_SCREENING))).toBe('')
  })

  // The deeper walk's seed 317 of 2026-11-26. Tense lives in a field of
  // Meeting, its heading in Meeting's outline, which a read in part leaves
  // out. A link line places it under a row further down the file, so the
  // Library files it; a row between the two, made in the same minute, is
  // tagged, so the Library files it too. Pages made in one minute stand in
  // the order they were filed, the file's: the reload, which held no heading
  // of Tense, filed it last. Its heading is asked of the file it is in.
  it('a value’s node placed under a row files in the file’s order, its heading in the part a read leaves out', () => {
    const placedUnder = (id: string) =>
      atHeading(id, (lines, h) => void lines.splice(h.end, 0, `${'*'.repeat(h.level + 1)} [[id:${TENSE}][Tense, typed before ids held a time]]`))
    const tagged = atHeading(UNDER_IT, (lines, h) => void (lines[h.at] = headingLine(h, h.title, [...h.tags, 'event'])))
    expect(compareByFiles((before) => tagged(placedUnder(HORA_VALUE)(before)))).toBe('')
    // Its heading is asked of the month (EA15b part 4c, decision 8): a second try reads the month in part again, Tense's heading kept.
    expect(reads.tries).toBeGreaterThan(1)
    expect([...reads.parts]).toEqual([LIBRARY_OCTOBER])
    expect(idsOf(reads.after.get(LIBRARY_OCTOBER))).toContain(TENSE)
    expect(reads.whole).toBe(0)
    // Placed under a row of home.org, its heading in a file the read leaves out: that file is asked for.
    expect(compareByFiles(placedUnder(PAPER))).toBe('')
    expect(reads.tries).toBeGreaterThan(1)
  })

  // Backlog #92: the line with no label, as Emacs lets one be typed, reloads as the labelled one above does.
  it('a value’s node placed under a row by a line with no label reloads as a load reads it (backlog #92)', () => {
    const placedBare = (id: string) => atHeading(id, (lines, h) => void lines.splice(h.end, 0, `${'*'.repeat(h.level + 1)} [[id:${TENSE}]]`))
    // Among a Date value's rows, in its holder's outline, and under a row of home.org.
    expect(compareByFiles(placedBare(HORA_VALUE))).toBe('')
    expect(compareByFiles(placedBare(PAPER))).toBe('')
  })

  // Read in part (EA15b part 4): each changed file cut down to the headings
  // that differ. After the walk too, whose count of the files read they
  // would move.

  // A block written twice is kept whole, both times: which heading keeps
  // the id, and what the other's copy holds, is read from the two.
  it('a subtree copied in Emacs with its ids, the copy before the original', () => {
    expect(compareByFiles(copiedBefore(PASTED))).toBe('')
    expect(compareByFiles(copiedBefore(PAPER))).toBe('')
  })

  // The graft puts a trash entry after the row its place names: with that
  // row gone, its parent's list is read in full, entry and all.
  it('a row removed that a trash entry names as the row before it', () => {
    const named = (id: string) => (before: WorkspaceTexts) => {
      if (!before.trash.includes(`after [[id:${id}]`)) throw new Error(`no trash entry went after ${id}`)
      return before
    }
    expect(compareByFiles((before) => removed(UNDER_IT)(named(UNDER_IT)(before)), { text: corpus.text, trash: corpus.trash + TRASHED_AFTER_UNDER_IT })).toBe('')
    // The place of a Library page under Home, a line with no drawer.
    expect(
      compareByFiles((before) => {
        const lines = named(NEW_ANA_AND_GHOST)(before).text.split('\n')
        const at = lines.findIndex((line) => /^\*+ \[\[id:e96a57e8-/u.test(line))
        if (at === -1) throw new Error('Home holds no place of the page')
        lines.splice(at, 1)
        return { text: lines.join('\n'), trash: before.trash }
      }),
    ).toBe('')
  })

  // The row leaves one list and joins another, under the row before it:
  // both lists are read in full, the row whole in each.
  it('a heading demoted one level', () => {
    expect(compareByFiles(demoted(UNDER_IT))).toBe('')
    expect(compareByFiles(demoted(ENDS_IN_A_SPACE))).toBe('')
  })

  // The row under Pasted task, placed under Meeting as well, before its own
  // heading in the file: Pasted task reads alike in both texts and is left
  // out, with the place the index holds there, which the order of the two
  // is read from. The row is asked of that file, by its heading.
  it('a placement line added, to a row of an unchanged page of the same file', () => {
    const diff = compareByFiles(atHeading(MEETING, (lines, h) => void lines.splice(h.end, 0, `${'*'.repeat(h.level + 1)} [[id:${UNDER_IT}][under it]]`)))
    expect(diff).toBe('')
    // A second try reads the month in part again, the row's heading under Pasted task kept.
    expect(reads.tries).toBeGreaterThan(1)
    expect([...reads.parts]).toEqual([LIBRARY_OCTOBER])
    expect(idsOf(reads.after.get(LIBRARY_OCTOBER))).toContain(UNDER_IT)
    expect(reads.whole).toBe(0)
  })

  // What reading in part is for: a word changed in a large file reads its
  // row and the page above it, and no file whole.
  it('a plan of a text past a million characters yields between its pieces', () => {
    const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-01-05 Mon 10:00]\n:END:\n`
    const id = (page: number, row: number) => `99999999-0000-4000-a000-${String(page * 10 + row).padStart(12, '0')}`
    const pages: string[] = []
    for (let page = 1; page <= 6000; page++) {
      pages.push(`*** Page ${page}\n${drawer(id(page, 0))}`)
      for (let row = 1; row <= 2; row++) pages.push(`**** Row ${row} of page ${page}\n${drawer(id(page, row))}`)
    }
    const source = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer(HOME)}** Library\n${drawer(LIBRARY)}${pages.join('')}`
    const root = mkdtempSync(join(tmpdir(), 'aleph-reload-pieces-'))
    try {
      const first = load({ text: source, trash: '' }, join(root, 'first'))
      const before = saved(first)
      first.close()
      expect(before.text.length).toBeGreaterThan(1 << 20)
      const after = { ...before, text: before.text.replace('* Row 2 of page 3000\n', '* Row 2 of page 3000, edited\n') }
      expect(after.text).not.toBe(before.text)
      const opts = {
        syncTagTemplate: (dd: Database, tag: string, at: number) => {
          syncTagTemplate({ db: dd, requestOrgSync: () => {} }, tag, at)
        },
        now: NOW,
      }
      const kept = load(before, join(root, 'kept'))
      const twin = load(before, join(root, 'twin'))
      try {
        const pieces = planReloadSteps(kept, before, after, opts)
        let yields = 0
        let at = pieces.next()
        while (at.done !== true) {
          yields++
          at = pieces.next()
        }
        expect(yields).toBeGreaterThanOrEqual(6)
        const inPieces = at.value
        const inOne = planReload(twin, before, after, opts)
        if (!('steps' in inPieces) || !('steps' in inOne)) throw new Error('the reload planned no steps')
        expect(inPieces.size).toBe(inOne.size)
        expect(stepThrough(kept, inPieces)).toEqual(stepThrough(twin, inOne))
        const known = new Set([...after.text.matchAll(UUID)].map((m) => m[0]))
        expect(graphDiff(graphText(kept, known), graphText(twin, known))).toBe('')
      } finally {
        kept.close()
        twin.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})

// Backlog #2086. A value line of a Properties outline typed in Emacs as a link
// with no label to an id no block has keeps its text at a load
// (`bare-value-links.ts`, backlog #104): there is no name for the empty label
// to follow. A reload in place reads it by the same rule, and the next save
// writes the line back as it was typed.
describe('a value line with no label naming an id no block has, typed while Aleph runs (#2086)', () => {
  /** An id no block in the corpus has. */
  const NOBODY = '2086aaaa-0000-4000-a000-000000000099'
  /** The corpus's Budget's deposit, a field its Properties outline holds: its value line, naming a Library page. */
  const DEPOSIT_VALUE = /^(\*+ deposit\n\*+) \[\[id:01a1f600-0000-7a00-a000-00000000006f\]\[[^\n]*\]\]$/mu
  const BARE_LINE = `[[id:${NOBODY}]]`
  /** The deposit's value typed over as a bare link to NOBODY. */
  const typedBare = (before: WorkspaceTexts): WorkspaceTexts => {
    if (!DEPOSIT_VALUE.test(before.text)) throw new Error('the corpus holds no deposit value')
    return { ...before, text: before.text.replace(DEPOSIT_VALUE, `$1 ${BARE_LINE}`) }
  }

  it('the reload keeps the text a load keeps', () => {
    expect(compareByFiles(typedBare)).toBe('')
  })

  it('the next save writes the line back as typed', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-reload-bare-'))
    try {
      const first = load(corpus, join(root, 'first'))
      const before = saved(first)
      first.close()
      const kept = load(before, join(root, 'kept'))
      try {
        const after = typedBare(before)
        const reloaded = planReload(kept, before, after, { now: NOW })
        const done = 'steps' in reloaded ? stepThrough(kept, reloaded) : reloaded
        expect(done.ok).toBe(true)
        const text = saved(kept).text
        expect(text).toMatch(new RegExp(`^\\*+ deposit\\n\\*+ \\[\\[id:${NOBODY}\\]\\]\\n`, 'mu'))
        expect(text).not.toContain(`:ID: ${NOBODY}`)
      } finally {
        kept.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  // The index holds the line as text, from a load or a reload; a value typed under it, which reads the holder's values again, reads it by the same rule.
  it('a reload over an index holding the line as text, a value typed beside it, keeps the text a load keeps', () => {
    const another = (before: WorkspaceTexts): WorkspaceTexts => {
      const line = new RegExp(`^(\\*+) \\[\\[id:${NOBODY}\\]\\]$`, 'mu')
      if (!line.test(before.text)) throw new Error('the text holds no bare line')
      return { ...before, text: before.text.replace(line, `$1 ${BARE_LINE}\n$1 A second deposit`) }
    }
    expect(compareByFiles(another, typedBare(corpus))).toBe('')
  })
})

// A bare link line typed over a task-mapped field's value: the corpus's task Write the thing, DONE, whose status value names Done,
// the option its tag's task setting maps to done. A load keeps the line as text (`keepBareValueAsText`), then gives the field the
// keyword's word (`reconcileTaskFieldsAtLoad`, Q7), so the value names Done again; a reload in place builds the same.
describe('a value line with no label naming no node, typed over a DONE task’s status while Aleph runs', () => {
  const NOBODY = '7a5c0000-0000-4000-a000-000000000099'
  const WRITE_THE_THING = 'fd000000-0000-4000-a000-000000000006'
  /** Write the thing's status value, naming Done, typed over as a bare link to NOBODY. */
  const typedBare = atHeading(WRITE_THE_THING, (lines, h) => {
    const at = lines.findIndex((l, i) => i > h.at && i < h.end && /^\*+ \[\[id:fc000000-0000-4000-a000-000000000003\]\[Done\]\]$/u.test(l))
    if (at < 0) throw new Error('Write the thing holds no status value naming Done')
    lines[at] = present(lines[at]).replace(/\[\[id:[^\]]*\]\[Done\]\]/u, `[[id:${NOBODY}]]`)
  })

  it('the reload builds what a load builds', () => {
    expect(compareByFiles(typedBare)).toBe('')
  })
})

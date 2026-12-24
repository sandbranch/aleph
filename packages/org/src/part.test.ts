import { dayBlockId, monthBlockId, present } from '@aleph/shared'
import { describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { scanHeadings } from './cut.js'
import { parse } from './parse.js'
import { readInPart } from './part.js'
import { seeded } from '../test-support/org-tests.js'

// The parser as it is, its calls counted: the read in part parses a heading
// only when its shape leaves no other way to know it (backlog #1974).
vi.mock('./parse.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./parse.js')>()
  return { ...real, parse: vi.fn(real.parse) }
})

const row = (stars: number, id: string, text: string, more = '') => `${'*'.repeat(stars)} ${text}\n:PROPERTIES:\n:ID: ${id}\n:END:\n${more}`
const page = (id: string, rows: number) => row(1, id, `Page ${id}`) + Array.from({ length: rows }, (_, i) => row(2, `${id}-${i}`, `row ${i} of ${id}`) + row(3, `${id}-${i}-a`, 'under it')).join('')
const file = (pages: number, rows: number) => Array.from({ length: pages }, (_, i) => page(`p${i}`, rows)).join('')

/** Each heading a part keeps reads as the whole text's heading of that id does. */
function held(whole: string, part: string): void {
  const all = new Map(parse(whole, 'UTC').filter(b => b.id !== null).map(b => [b.id, b]))
  for (const b of parse(part, 'UTC')) if (b.id !== null) expect(b).toEqual(all.get(b.id))
}

describe('a changed file read in part (EA15b part 4)', () => {
  // docs/plans/fields-as-rows.md, Part 1: a node's Properties outline is its
  // own lines, so a value edited in place is read with its other values.
  it('keeps a node’s Properties outline whole with the node, when one value changes', () => {
    const outline = (rating: string) =>
      page('p0', 3).replace(
        /^(\* Page p0\n:PROPERTIES:\n:ID: p0\n:END:\n)/u,
        `$1** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** rating\n**** ${rating}\n*** mood\n**** calm\n**** tense\n`,
      ) + page('p1', 3)
    const before = outline('3')
    const after = outline('4')
    expect(after).not.toBe(before)
    const part = readInPart(before, after)
    const page0 = (text: string) => present(parse(text, 'UTC').find(b => b.id === 'p0'))
    expect(page0(part.after).properties).toEqual(page0(after).properties)
    expect(page0(part.before).properties).toEqual(page0(before).properties)
    expect(page0(part.after).properties).toEqual([['rating', '4'], ['mood', 'calm'], ['mood', 'tense']])
    // The node's rows, alike, are left out: its outline is its own lines.
    expect(part.after).not.toContain('row 1 of p0')
    expect(part.kept.after).toBeLessThan(part.headings.after)
  })

  // A heading typed outside Aleph between a node's own lines and its
  // Properties outline, deeper than the outline's properties, and kept whole:
  // emitted after the outline, it read as a value of its last property
  // (seen on the corpus's files once the corpus grew, 2026-11-25).
  it('keeps a child kept whole before the Properties outline written after it', () => {
    const text = (child: string) =>
      row(1, 'p0', 'Page p0') +
      `${child}** A row\n:PROPERTIES:\n:ID: p0-r\n:END:\n` +
      `** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** mood\n**** calm\n` +
      page('p1', 2)
    const before = text('')
    const after = text('**** typed outside\n')
    const part = readInPart(before, after)
    const page0 = (t: string) => present(parse(t, 'UTC').find(b => b.id === 'p0'))
    expect(page0(part.after).properties).toEqual(page0(after).properties)
    expect(page0(part.after).properties).toEqual([['mood', 'calm']])
  })

  // A load reads a Properties outline wherever its drawer opens among the
  // heading's own lines, and under the nearest heading above it at any
  // level. The part reads it by the same rule: read as a child of its
  // holder, it was left out with the holder's rows, and the holder lost its
  // values (backlog #1654: the corpus walk moved a page's `:END:` below its
  // Properties heading).
  it('keeps a Properties outline the load reads, whatever shape an edit outside left it in', () => {
    const outline = (shape: 'drawer moved' | 'line above the drawer' | 'a level skipped') =>
      shape === 'drawer moved'
        ? `* Page p0\n:PROPERTIES:\n:ID: p0\n** Properties\n:END:\n:PROPERTIES:\n:KIND: properties\n:END:\n*** mood\n**** calm\n`
        : shape === 'line above the drawer'
          ? `${row(1, 'p0', 'Page p0')}** Properties\na line typed above the drawer\n:PROPERTIES:\n:KIND: properties\n:END:\n*** mood\n**** calm\n`
          : `${row(1, 'p0', 'Page p0')}*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n**** mood\n***** calm\n`
    for (const shape of ['drawer moved', 'line above the drawer', 'a level skipped'] as const) {
      // A row with no drawer keys nothing, so the top list is read child by
      // child, and the page, alike in both texts, keeps its own lines alone.
      const text = (word: string) => `${outline(shape)}* A row typed outside\n${row(1, 'p1', `Page p1 ${word}`)}`
      const before = text('before')
      const after = text('after')
      const page0 = (t: string) => present(parse(t, 'UTC').find(b => b.id === 'p0'))
      expect(page0(before).properties, shape).toEqual([['mood', 'calm']])
      const part = readInPart(before, after)
      expect(part.before, shape).toContain('Page p0')
      expect(page0(part.before).properties, shape).toEqual([['mood', 'calm']])
      expect(page0(part.after).properties, shape).toEqual([['mood', 'calm']])
      held(before, part.before)
      held(after, part.after)
    }
  })

  // A Library month holds a Properties outline under thousands of its
  // headings. Each one parsed, on both sides, took a live reload of the
  // grown budget workspace's largest month from 13 to 60 ms (backlog #1974):
  // one written as Aleph writes it is known by its drawer alone.
  it('parses no Properties outline written as Aleph writes one', () => {
    const outline = (id: string, word: string) =>
      `${row(1, id, `Page ${id}`)}** Properties\n:PROPERTIES:\n:KIND: properties\n:CREATED: [2026-01-02 Fri 10:00]\n:END:\n*** mood\n**** ${word}\n${row(2, `${id}-r`, 'a row')}`
    const text = (word: string) => Array.from({ length: 50 }, (_, i) => outline(`p${i}`, i === 7 ? word : 'calm')).join('')
    const before = text('calm')
    const after = text('tense')
    const counted = vi.mocked(parse)
    counted.mockClear()
    const part = readInPart(before, after)
    expect(counted).not.toHaveBeenCalled()
    const page7 = (t: string) => present(parse(t, 'UTC').find(b => b.id === 'p7'))
    expect(page7(part.after).properties).toEqual([['mood', 'tense']])
    expect(page7(part.before).properties).toEqual([['mood', 'calm']])
    held(after, part.after)
  })

  it('keeps nothing of two texts that are alike', () => {
    const text = file(20, 5)
    const part = readInPart(text, text)
    expect(part.before).toBe('')
    expect(part.after).toBe('')
    expect(part.kept).toEqual({ before: 0, after: 0 })
  })

  it('keeps the way down to one word changed, and nothing beside it', () => {
    const before = file(200, 10)
    const after = before.replace('row 3 of p77', 'row 3 of p77 edited')
    const part = readInPart(before, after)
    expect(part.kept).toEqual({ before: 2, after: 2 })
    expect(part.after).toContain('row 3 of p77 edited')
    expect(part.ajar).toEqual(['p77', 'p77-3'])
    expect(part.topAjar).toBe(true)
    held(before, part.before)
    held(after, part.after)
  })

  it('keeps every row of a page that gained one, each by its own lines', () => {
    const before = file(50, 10)
    const after = before.replace(row(2, 'p9-4', 'row 4 of p9'), `** typed outside\n${row(2, 'p9-4', 'row 4 of p9')}`)
    const part = readInPart(before, after)
    // The page, and its ten rows; the new row beside them in the text found.
    expect(part.kept).toEqual({ before: 11, after: 12 })
    expect(part.after).toContain('** typed outside\n')
    expect(part.after).not.toContain('under it')
    held(before, part.before)
    held(after, part.after)
  })

  it('keeps a row moved to another page whole, on both sides', () => {
    const before = file(30, 4)
    const moved = row(2, 'p3-1', 'row 1 of p3') + row(3, 'p3-1-a', 'under it')
    const after = before.replace(moved, '').replace(row(1, 'p20', 'Page p20'), row(1, 'p20', 'Page p20') + moved)
    const part = readInPart(before, after)
    expect(part.before).toContain(moved)
    expect(part.after).toContain(moved)
    // Two pages, their rows, and the row moved with what is under it.
    expect(part.kept.before).toBe(2 + 8 + 1)
    held(before, part.before)
    held(after, part.after)
  })

  it('keeps whole a heading it can’t key, and one written twice', () => {
    const before = file(5, 2)
    const twice = before + page('p2', 2)
    const part = readInPart(before, twice)
    expect(part.topAjar).toBe(false)
    expect(parse(part.after, 'UTC').filter(b => b.id === 'p2')).toHaveLength(2)
    const bare = before.replace(':PROPERTIES:\n:ID: p1\n:END:\n', '')
    const other = readInPart(before, bare)
    expect(other.after).toContain('* Page p1\n** row 0 of p1')
  })

  it('names the node its top holds', () => {
    const top = ':PROPERTIES:\n:ID: month\n:END:\n#+title: 2026-10 October\n'
    const before = top + file(4, 2)
    const part = readInPart(before, before.replace('row 1 of p2', 'row one of p2'))
    expect(part.top).toBe('month')
    expect(part.before.startsWith(top)).toBe(true)
  })

  it('keys a month and its days written bare by their dates (docs/plans/leaner-files.md)', () => {
    const month = (title: string) =>
      `#+title: 2026-11 November\n* 2026-11-03 Tuesday\n${row(2, 'r3', title)}* 2026-11-04 Wednesday\n${row(2, 'r4', 'a row on the 4th')}`
    const before = month('a row on the 3rd')
    const after = month('a row on the 3rd, edited')
    const part = readInPart(before, after)
    expect(part.top).toBe(monthBlockId(2026, 11))
    expect(part.after).toContain('* 2026-11-03 Tuesday\n')
    expect(part.after).toContain('a row on the 3rd, edited')
    expect(part.after).not.toContain('2026-11-04')
    expect(part.after).not.toContain('a row on the 4th')
    expect(part.ajar).toEqual([dayBlockId(2026, 11, 3)])
  })

  // The corpus the reload's tests load (`packages/desktop/electron/main/org-sync/corpus/`):
  // every shape a file's headings take. Each file takes 40 edits of one
  // line, each read against the file as written, and against the text the
  // edits before it left, which holds what no save of Aleph's writes.
  /**
   * The walk, with a list read by its window and three headings asked for
   * when `asking` (EA15b part 4c): each read asks for three of the ids its
   * two texts hold, picked by a generator of their own, so the edits are
   * the same ones either way.
   */
  const walkCorpus = (asking: boolean): { kept: number; headings: number; windowed: number } => {
    const corpus = resolve(import.meta.dirname, '../../desktop/electron/main/org-sync/corpus/workspace')
    const files = (readdirSync(corpus, { recursive: true }) as string[]).filter(path => path.endsWith('.org')).sort()
    expect(files.length).toBeGreaterThanOrEqual(8)
    /**
     * Each heading `part` keeps, against the headings of its id in `whole`;
     * one with no id against those `whole` holds with none, so a heading
     * that lost its drawer on the way reads as no heading of the text.
     */
    const heldAmong = (label: string, whole: string, part: string): void => {
      const all = new Map<string | null, unknown[]>()
      for (const b of parse(whole, 'UTC')) {
        const list = all.get(b.id)
        if (list === undefined) all.set(b.id, [b])
        else list.push(b)
      }
      for (const b of parse(part, 'UTC')) expect(all.get(b.id) ?? [], `${label}: ${b.id ?? b.content}`).toContainEqual(b)
    }
    const count = { kept: 0, headings: 0, windowed: 0 }
    const asks = seeded(0x4c)
    /** How many headings of `text` each id of `keep` keys. */
    const keyed = (text: string, keep: ReadonlySet<string>): Map<string, number> => {
      const out = new Map<string, number>()
      for (const id of scanHeadings(text).ids) if (id !== null && keep.has(id)) out.set(id, (out.get(id) ?? 0) + 1)
      return out
    }
    const read = (label: string, before: string, after: string): void => {
      let keep: Set<string> | null = null
      if (asking) {
        const ids = [...new Set([...scanHeadings(before).ids, ...scanHeadings(after).ids].filter((id): id is string => id !== null))]
        keep = new Set(ids.length === 0 ? [] : [0, 1, 2].map(() => present(ids[Math.floor(asks() * ids.length)])))
      }
      const part = keep === null ? readInPart(before, after) : readInPart(before, after, { window: true, keep, open: new Set([...keep].slice(0, 1)), topSpans: true })
      heldAmong(`${label}, as written`, before, part.before)
      heldAmong(`${label}, as found`, after, part.after)
      if (keep !== null) {
        // Every heading asked for is kept, in each text.
        expect(keyed(part.before, keep), `${label}, asked of the text written`).toEqual(keyed(before, keep))
        expect(keyed(part.after, keep), `${label}, asked of the text found`).toEqual(keyed(after, keep))
        count.windowed += part.windowed.length + (part.topWindowed ? 1 : 0)
      }
      expect(part.kept.before, label).toBeLessThanOrEqual(part.headings.before)
      expect(part.kept.after, label).toBeLessThanOrEqual(part.headings.after)
      count.kept += part.kept.after
      count.headings += part.headings.after
    }
    files.forEach((path, n) => {
      const random = seeded(0x15b4 + n)
      const pick = (size: number) => Math.floor(random() * size)
      /** `text` with one line of it changed, and what the change was. */
      const edit = (text: string, step: number): { text: string; what: string } => {
        const lines = text.split('\n')
        // The last entry is what follows the text's last newline.
        const at = pick(Math.max(1, lines.length - 1))
        const kind = present(['changed', 'removed', 'written twice', 'a heading typed', 'moved down'][pick(5)])
        if (kind === 'changed') lines[at] = `${String(lines[at])} edited`
        else if (kind === 'removed') lines.splice(at, 1)
        else if (kind === 'written twice') lines.splice(at, 0, present(lines[at]))
        else if (kind === 'a heading typed') lines.splice(at, 0, `${'*'.repeat(1 + pick(4))} typed outside ${step}`)
        else if (at + 2 < lines.length) lines.splice(at, 2, present(lines[at + 1]), present(lines[at]))
        return { text: lines.join('\n'), what: `line ${at + 1} ${kind}` }
      }
      const written = readFileSync(join(corpus, path), 'utf8')
      let before = written
      for (let step = 0; step < 40; step++) {
        const once = edit(written, step)
        read(`${path} as written, edit ${step}, ${once.what}`, written, once.text)
        const after = edit(before, step)
        read(`${path} after ${step} edits, ${after.what}`, before, after.text)
        before = after.text
      }
    })
    return count
  }

  it('keeps headings that read as the whole text’s, over the corpus’s files with 40 one-line edits each', () => {
    // The parts keep headings, and leave headings out.
    const count = walkCorpus(false)
    expect(count.kept).toBeGreaterThan(0)
    expect(count.kept).toBeLessThan(count.headings)
  })

  it('keeps headings that read as the whole text’s over the same edits, with a window and three headings asked for at each', () => {
    const count = walkCorpus(true)
    expect(count.kept).toBeGreaterThan(0)
    expect(count.kept).toBeLessThan(count.headings)
    // Lists were read by their windows.
    expect(count.windowed).toBeGreaterThan(0)
  })
})

describe('a list read by its window, and the headings asked for (EA15b part 4c)', () => {
  const added = row(1, 'new', 'A page added') + row(2, 'new-0', 'its row')
  /** The ids of the headings `text` holds, in its order; `level` for those of one level alone. */
  const idsOf = (text: string, level?: number): Array<string | null> => {
    const h = scanHeadings(text)
    return h.ids.filter((_, i) => level === undefined || h.levels[i] === level)
  }
  const pages = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `p${from + i}`)

  it('a page added at the end of a month of 2,000 pages keeps the page and its neighbour', () => {
    const before = file(2000, 1)
    const after = before + added
    // Every page by its own lines, and the page added with its row: as it was.
    const all = readInPart(before, after)
    expect(all.kept).toEqual({ before: 2000, after: 2002 })
    const part = readInPart(before, after, { window: true })
    // The page, its row, and the page before it.
    expect(part.kept.after).toBeLessThanOrEqual(3)
    expect(all.windowed).toEqual([])
    expect(all.topWindowed).toBe(false)
    expect(part.kept).toEqual({ before: 1, after: 3 })
    expect(part.before).toBe(row(1, 'p1999', 'Page p1999'))
    expect(part.after).toBe(row(1, 'p1999', 'Page p1999') + added)
    expect(part.windowed).toEqual([])
    expect(part.topWindowed).toBe(true)
    // The top's list is read by its window, and written: it is not ajar. Its neighbour is.
    expect(part.topAjar).toBe(false)
    expect(part.ajar).toEqual(['p1999'])
    held(before, part.before)
    held(after, part.after)
  })

  it('a month that lost its last 200 of 2,000 pages keeps one page after', () => {
    const before = file(2000, 1)
    const after = file(1800, 1)
    expect(before.startsWith(after)).toBe(true)
    const part = readInPart(before, after, { window: true })
    expect(part.kept.after).toBe(1)
    expect(part.after).toBe(row(1, 'p1799', 'Page p1799'))
    // The page before them, and the 200 that went, whole: what went is read.
    expect(part.kept.before).toBe(1 + 200 * 3)
    expect(part.topWindowed).toBe(true)
    held(before, part.before)
  })

  it('a row added in the middle of a page keeps it between its two neighbours', () => {
    const before = file(20, 30)
    const typed = row(2, 'typed', 'typed outside')
    const after = before.replace(row(2, 'p5-15', 'row 15 of p5'), typed + row(2, 'p5-15', 'row 15 of p5'))
    expect(after).not.toBe(before)
    expect(readInPart(before, after).kept).toEqual({ before: 31, after: 32 })
    const part = readInPart(before, after, { window: true })
    expect(idsOf(part.before)).toEqual(['p5', 'p5-14', 'p5-15'])
    expect(idsOf(part.after)).toEqual(['p5', 'p5-14', 'typed', 'p5-15'])
    expect(part.windowed).toEqual(['p5'])
    expect(part.topWindowed).toBe(false)
    // The top's list reads alike; the page's is its window's, and its two neighbours hold rows left out.
    expect(part.topAjar).toBe(true)
    expect([...part.ajar].sort()).toEqual(['p5-14', 'p5-15'])
    held(before, part.before)
    held(after, part.after)
  })

  it('a page added at the start keeps the page after it, and one changed beside it stays', () => {
    const before = file(300, 2)
    const after = added + before.replace('row 1 of p2', 'row 1 of p2, edited')
    const part = readInPart(before, after, { window: true })
    // The alike run at the start is empty, and the one at the end stops at the page that changed.
    expect(idsOf(part.before)).toEqual(['p0', 'p1', 'p2', 'p2-1', 'p3'])
    expect(idsOf(part.after)).toEqual(['new', 'new-0', 'p0', 'p1', 'p2', 'p2-1', 'p3'])
    expect(part.topWindowed).toBe(true)
    held(after, part.after)
  })

  it('no window where a key repeats', () => {
    const before = file(50, 1)
    // A page written twice keeps every child, as it did.
    const twice = before + page('p2', 1) + added
    const part = readInPart(before, twice, { window: true })
    expect(part).toEqual(readInPart(before, twice))
    expect(part.kept).toEqual({ before: 49 + 3, after: 49 + 3 + 3 + 2 })
    expect(part.topWindowed).toBe(false)
    expect(parse(part.after, 'UTC').filter(b => b.id === 'p2')).toHaveLength(2)
    // So does a heading with no key, on either side.
    const bare = before + '* typed outside\n'
    expect(readInPart(before, bare, { window: true })).toEqual(readInPart(before, bare))
    expect(readInPart(bare, before, { window: true })).toEqual(readInPart(bare, before))
    expect(readInPart(before, bare, { window: true }).kept.after).toBe(51)
  })

  it('no window where a block is in the list as a heading and as a link line', () => {
    const before = file(50, 1)
    // The page placed again by a line typed first: a load keeps the last of
    // its two places, the heading's, which a window at the list's start
    // would leave out.
    const placedAgain = '* [[id:p40][p40]]\n' + before
    const part = readInPart(before, placedAgain, { window: true })
    expect(part).toEqual(readInPart(before, placedAgain))
    expect(part.topWindowed).toBe(false)
    expect(part.kept).toEqual({ before: 50, after: 51 })
    expect(readInPart(placedAgain, before, { window: true })).toEqual(readInPart(placedAgain, before))
  })

  it('an unchanged file keeps the asked headings and the way down to them', () => {
    const text = file(20, 5)
    const part = readInPart(text, text, { keep: new Set(['p3', 'p7-2', 'p11-4-a']) })
    expect(part.after).toBe(part.before)
    expect(idsOf(part.after)).toEqual(['p3', 'p7', 'p7-2', 'p11', 'p11-4', 'p11-4-a'])
    expect(part.kept).toEqual({ before: 6, after: 6 })
    expect(part.topAjar).toBe(true)
    // Each one kept with children left out, once: `p11-4` holds its one child.
    expect([...part.ajar].sort()).toEqual(['p11', 'p3', 'p7', 'p7-2'])
    expect(part.windowed).toEqual([])
    expect(part.topWindowed).toBe(false)
    held(text, part.after)
    // Nothing asked for, or nothing the file holds: nothing kept.
    expect(readInPart(text, text, { keep: new Set() }).after).toBe('')
    expect(readInPart(text, text, { keep: new Set(['elsewhere']) }).kept).toEqual({ before: 0, after: 0 })
  })

  // One text on both sides is cut once, and marked once for both. Held to
  // two cuts of it: the same text found with a comment line above its first
  // heading, which changes no heading, is cut on each side. Over the
  // corpus's files, each as written and after each of 30 one-line edits,
  // which leave ids written twice and headings with none.
  it('an unchanged file cut once reads as two cuts of it do', () => {
    const corpus = resolve(import.meta.dirname, '../../desktop/electron/main/org-sync/corpus/workspace')
    const files = (readdirSync(corpus, { recursive: true }) as string[]).filter(path => path.endsWith('.org')).sort()
    const random = seeded(0x4c3)
    const pick = (size: number) => Math.floor(random() * size)
    const above = '# a line typed above\n'
    let kept = 0
    for (const path of files) {
      let text = readFileSync(join(corpus, path), 'utf8')
      for (let step = 0; step <= 30; step++) {
        if (step > 0) {
          const lines = text.split('\n')
          const at = pick(Math.max(1, lines.length - 1))
          const kind = pick(3)
          if (kind === 0) lines.splice(at, 1)
          else if (kind === 1) lines.splice(at, 0, present(lines[at]))
          else lines.splice(at, 0, `${'*'.repeat(1 + pick(4))} typed outside ${step}`)
          text = lines.join('\n')
        }
        const ids = [...new Set(scanHeadings(text).ids.filter((id): id is string => id !== null))]
        const keep = new Set(ids.length === 0 ? [] : [0, 1, 2].map(() => present(ids[pick(ids.length)])))
        const once = readInPart(text, text, { window: true, keep })
        const twice = readInPart(text, above + text, { window: true, keep })
        const label = `${path} after ${step} edits, asked for ${[...keep].join(', ')}`
        expect(once.after, label).toBe(once.before)
        expect(once.before, label).toBe(twice.before)
        expect(above + once.after, label).toBe(twice.after)
        expect({ ...once, before: '', after: '', ajar: [...once.ajar].sort() }, label).toEqual({
          ...twice,
          before: '',
          after: '',
          ajar: [...twice.ajar].sort(),
          headings: once.headings,
        })
        kept += once.kept.after
      }
    }
    expect(kept).toBeGreaterThan(0)
  })

  it('keeps a link line of an asked heading, and the heading it is under', () => {
    const text = file(6, 2).replace(row(2, 'p4-1', 'row 1 of p4'), `** [[id:p1][Page p1]]\n${row(2, 'p4-1', 'row 1 of p4')}`)
    const part = readInPart(text, text, { keep: new Set(['p1']) })
    expect(part.after).toBe(row(1, 'p1', 'Page p1') + row(1, 'p4', 'Page p4') + '** [[id:p1][Page p1]]\n')
    expect(part.before).toBe(part.after)
    expect([...part.ajar].sort()).toEqual(['p1', 'p4'])
  })

  it('keeps the holder of an asked value its Properties outline writes in full', () => {
    const value = `**** A value\n:PROPERTIES:\n:ID: v1\n:END:\n***** a row of the value\n:PROPERTIES:\n:ID: v1-r\n:END:\n`
    const text =
      file(3, 2) +
      row(1, 'holder', 'A page with a value') +
      `** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** crew\n${value}` +
      row(2, 'holder-0', 'its row') +
      file(1, 2).replaceAll('p0', 'last')
    for (const id of ['v1', 'v1-r']) {
      const part = readInPart(text, text, { keep: new Set([id]) })
      expect(part.kept).toEqual({ before: 1, after: 1 })
      expect(part.after).toBe(row(1, 'holder', 'A page with a value') + `** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** crew\n${value}`)
      expect(part.ajar).toEqual(['holder'])
    }
  })

  it('keeps every child of a list where a key repeats or a child has none, when one of them is asked for', () => {
    // A row written twice and a heading with no id, in a page both texts hold alike.
    const twice = row(2, 'p1-0', 'row 0 of p1') + row(3, 'p1-0-a', 'under it')
    const bare = '** typed outside\n' + row(3, 'under-bare', 'a row under it')
    const text = page('p0', 2) + page('p1', 3) + twice + bare + page('p2', 2)
    const part = readInPart(text, text, { keep: new Set(['p1-2']) })
    // The page; its rows keyed once by their own lines; the row written twice and the heading with no id, whole.
    expect(part.after).toBe(row(1, 'p1', 'Page p1') + twice + row(2, 'p1-1', 'row 1 of p1') + row(2, 'p1-2', 'row 2 of p1') + twice + bare)
    expect(part.before).toBe(part.after)
    // The page holds every child: it is not ajar. Its rows kept by their own lines are.
    expect([...part.ajar].sort()).toEqual(['p1-1', 'p1-2'])
    held(text, part.after)
    // One asked for under the heading with no id is kept with it, whole.
    const under = readInPart(text, text, { keep: new Set(['under-bare']) })
    expect(under.after).toBe(part.after)
    expect([...under.ajar].sort()).toEqual(['p1-1', 'p1-2'])
  })

  it('a heading asked for that a part holds already changes nothing', () => {
    const before = file(60, 2)
    const after = before.replace('row 1 of p9', 'row 1 of p9, edited') + added
    const part = readInPart(before, after, { window: true })
    // The page added is whole, its neighbour and the row that changed by their own lines.
    expect(readInPart(before, after, { window: true, keep: new Set(['new-0', 'p59', 'p9-1', 'p9']) })).toEqual(part)
  })

  it('a heading asked for with its rows keeps every row of it, each by its own lines', () => {
    const before = file(40, 3)
    const open = readInPart(before, before, { window: true, open: new Set(['p10']) })
    expect(idsOf(open.before)).toEqual(['p10', 'p10-0', 'p10-1', 'p10-2'])
    expect(open.after).toBe(open.before)
    // The page holds its whole list: it is not ajar. Each row has a row under it left out.
    expect([...open.ajar].sort()).toEqual(['p10-0', 'p10-1', 'p10-2'])
    expect(open.topAjar).toBe(true)
    held(before, open.before)
    // Asked for by its heading alone, the page comes back with its rows left out.
    const closed = readInPart(before, before, { window: true, keep: new Set(['p10']) })
    expect(idsOf(closed.before)).toEqual(['p10'])
    expect(closed.ajar).toEqual(['p10'])
    // A page on the way to a word changed in one of its rows, asked for with its rows.
    const after = before.replace('row 1 of p10', 'row one of p10')
    const walked = readInPart(before, after, { window: true, open: new Set(['p10']) })
    expect(idsOf(walked.after)).toEqual(['p10', 'p10-0', 'p10-1', 'p10-2'])
    expect(walked.ajar).not.toContain('p10')
    expect(readInPart(before, after, { window: true }).ajar).toContain('p10')
  })

  it('a list read by its window, asked for with its rows, is read in full', () => {
    const rows = file(4, 30)
    const typed = row(2, 'typed', 'typed outside')
    const after = rows.replace(row(2, 'p2-15', 'row 15 of p2'), typed + row(2, 'p2-15', 'row 15 of p2'))
    expect(readInPart(rows, after, { window: true }).windowed).toEqual(['p2'])
    const part = readInPart(rows, after, { window: true, open: new Set(['p2']) })
    expect(part.windowed).toEqual([])
    expect(part.ajar).not.toContain('p2')
    expect(idsOf(part.before, 2)).toEqual(Array.from({ length: 30 }, (_, i) => `p2-${i}`))
    expect(idsOf(part.after, 2)).toEqual([...Array.from({ length: 15 }, (_, i) => `p2-${i}`), 'typed', ...Array.from({ length: 15 }, (_, i) => `p2-${i + 15}`)])
    held(rows, part.before)
    held(after, part.after)
  })

  it('the node a file’s top names, asked for with its rows, opens the file’s top list', () => {
    const top = ':PROPERTIES:\n:ID: month\n:END:\n#+title: 2026-10 October\n'
    const before = top + file(6, 2)
    const after = before.replace('row 1 of p2', 'row one of p2')
    expect(readInPart(before, after, { window: true }).topAjar).toBe(true)
    const part = readInPart(before, after, { window: true, open: new Set(['month']) })
    expect(part.topAjar).toBe(false)
    expect(idsOf(part.after, 1)).toEqual(pages(0, 5))
    held(after, part.after)
  })

  it('a heading kept in the left-out run of a top list that spans files stays alone', () => {
    const before = file(40, 2)
    const part = readInPart(before, before + added, { window: true, keep: new Set(['p10-1']), topSpans: true })
    expect(idsOf(part.before, 1)).toEqual(['p10', 'p39'])
    expect(idsOf(part.after, 1)).toEqual(['p10', 'p39', 'new'])
    expect(idsOf(part.before)).toEqual(['p10', 'p10-1', 'p39'])
    expect(part.topWindowed).toBe(true)
    held(before + added, part.after)
    // Under a page, the window widens as before: only the top's list spans files.
    const rows = file(4, 30)
    const typed = row(2, 'typed', 'typed outside')
    const under = readInPart(rows, rows.replace(row(2, 'p2-15', 'row 15 of p2'), typed + row(2, 'p2-15', 'row 15 of p2')), { window: true, keep: new Set(['p2-3']), topSpans: true })
    expect(idsOf(under.before, 2)).toEqual(Array.from({ length: 13 }, (_, i) => `p2-${i + 3}`))
  })

  it('a kept heading in a window’s left-out run widens the window to it', () => {
    const before = file(40, 2)
    // At the end: the window is the last page and the page added, and a row of the eleventh is asked for.
    const end = readInPart(before, before + added, { window: true, keep: new Set(['p10-1']) })
    // The kept children form one run, from the page asked into to the window.
    expect(idsOf(end.before, 1)).toEqual(pages(10, 39))
    expect(idsOf(end.after, 1)).toEqual([...pages(10, 39), 'new'])
    expect(idsOf(end.before)).toEqual(['p10', 'p10-1', ...pages(11, 39)])
    expect(end.kept).toEqual({ before: 31, after: 33 })
    expect(end.topWindowed).toBe(true)
    expect(end.topAjar).toBe(false)
    // Each page of the run holds rows left out, and so does the row asked for.
    expect([...end.ajar].sort()).toEqual([...pages(10, 39), 'p10-1'].sort())
    expect(end.ajar).toHaveLength(new Set(end.ajar).size)
    held(before, end.before)
    held(before + added, end.after)

    // At the start: the window is the page added and the first page, and the thirty-first is asked for.
    const start = readInPart(before, added + before, { window: true, keep: new Set(['p30']) })
    expect(idsOf(start.before)).toEqual(pages(0, 30))
    expect(idsOf(start.after)).toEqual(['new', 'new-0', ...pages(0, 30)])
    expect([...start.ajar].sort()).toEqual(pages(0, 30).sort())

    // Under a page: the run reaches from the window to the row asked for, on its side alone.
    const rows = file(4, 30)
    const typed = row(2, 'typed', 'typed outside')
    const under = readInPart(rows, rows.replace(row(2, 'p2-15', 'row 15 of p2'), typed + row(2, 'p2-15', 'row 15 of p2')), {
      window: true,
      keep: new Set(['p2-20-a', 'p2-3']),
    })
    expect(under.windowed).toEqual(['p2'])
    expect(idsOf(under.after, 2)).toEqual([...Array.from({ length: 12 }, (_, i) => `p2-${i + 3}`), 'typed', ...Array.from({ length: 6 }, (_, i) => `p2-${i + 15}`)])
    expect(idsOf(under.before, 2)).toEqual(Array.from({ length: 18 }, (_, i) => `p2-${i + 3}`))
    expect(idsOf(under.after, 3)).toEqual(['p2-20-a'])
    // `p2-20` holds its one row: it is not ajar. The others of the run are.
    expect(under.ajar).not.toContain('p2-20')
    expect(under.ajar).toContain('p2-3')
    expect(under.ajar).toContain('p2-19')
    expect(under.ajar).not.toContain('p2')
  })
})

// What a reload reads a part by, held over outlines made and edited at
// random: nothing that differs is left out, a heading with children left
// out is ajar with one list in both texts or read by its window, a window
// is one run of its list between neighbours both texts hold, and every
// heading asked for is there with the ones above it.
describe('a part, against the two outlines it was cut from (EA15b part 4c)', () => {
  interface Node {
    id: string
    title: string
    kids: Node[]
  }
  /** An outline as its lists: each node's parent and title, and each list by its parent, the top's under null. */
  interface Outline {
    nodes: Map<string, { parent: string | null; title: string }>
    lists: Map<string | null, string[]>
  }
  const render = (list: Node[], level = 1): string => list.map(n => row(level, n.id, n.title) + render(n.kids, level + 1)).join('')
  const outlineOf = (top: Node[]): Outline => {
    const out: Outline = { nodes: new Map(), lists: new Map() }
    const take = (list: Node[], parent: string | null): void => {
      out.lists.set(parent, list.map(n => n.id))
      for (const n of list) {
        out.nodes.set(n.id, { parent, title: n.title })
        take(n.kids, n.id)
      }
    }
    take(top, null)
    return out
  }
  /** Throws what `what` says unless `ok`: a walk of this size makes its message only when it fails. */
  const hold = (ok: boolean, what: () => string): void => {
    if (!ok) throw new Error(what())
  }
  const alike = (x: readonly string[] | undefined, y: readonly string[] | undefined): boolean =>
    x !== undefined && x.length === y?.length && x.every((id, k) => id === y[k])
  /** The headings a part's text holds, as lists, read from its stars and its ids alone. */
  const partOf = (text: string): Outline => {
    const h = scanHeadings(text)
    const out: Outline = { nodes: new Map(), lists: new Map([[null, []]]) }
    const open: number[] = []
    h.ids.forEach((id, i) => {
      while (open.length > 0 && present(h.levels[present(open[open.length - 1])]) >= present(h.levels[i])) open.pop()
      const parent = open.length === 0 ? null : present(h.ids[present(open[open.length - 1])])
      hold(id !== null && !out.nodes.has(id), () => `a heading with no id, or ${String(id)} twice`)
      out.nodes.set(present(id), { parent, title: '' })
      present(out.lists.get(parent)).push(present(id))
      out.lists.set(present(id), [])
      open.push(i)
    })
    return out
  }

  const check = (label: string, wasTop: Node[], isTop: Node[], opts: { window?: boolean; keep?: ReadonlySet<string> }): { windows: number; widened: number } => {
    const was = outlineOf(wasTop)
    const is = outlineOf(isTop)
    const part = readInPart(render(wasTop), render(isTop), opts)
    const b = partOf(part.before)
    const a = partOf(part.after)
    const ajar = new Set(part.ajar)
    const windowed = new Set(part.windowed)
    hold(part.ajar.length === ajar.size, () => `${label}: a heading ajar twice (${part.ajar.join(' ')})`)
    hold(opts.window === true || (part.windowed.length === 0 && !part.topWindowed), () => `${label}: a window unasked`)
    let windows = 0
    let widened = 0
    const sides = [
      { name: 'written', whole: was, kept: b, other: is, otherKept: a },
      { name: 'found', whole: is, kept: a, other: was, otherKept: b },
    ]
    for (const { name, whole, kept, other, otherKept } of sides) {
      const at = `${label}, as ${name}`
      // Each heading kept is under the heading the text has it under, which is kept.
      for (const [id, node] of kept.nodes) hold(whole.nodes.has(id) && node.parent === present(whole.nodes.get(id)).parent, () => `${at}: ${id} under ${String(node.parent)}`)
      // What is left out reads the same in the other text, where it is left out too.
      for (const [id, node] of whole.nodes) {
        if (kept.nodes.has(id)) continue
        const theirs = other.nodes.get(id)
        hold(theirs?.parent === node.parent && theirs.title === node.title, () => `${at}: ${id} left out, and it differs`)
        hold(alike(other.lists.get(id), whole.lists.get(id)), () => `${at}: ${id} left out, and its list differs`)
        hold(!otherKept.nodes.has(id), () => `${at}: ${id} left out of one text alone`)
      }
      // Each heading asked for is kept.
      for (const id of opts.keep ?? []) hold(kept.nodes.has(id) === whole.nodes.has(id), () => `${at}: ${id} asked for, and not kept`)
      // A list kept short of what the text holds is its parent's ajar list, the same in both texts, or its window.
      for (const [parent, list] of kept.lists) {
        const all = present(whole.lists.get(parent))
        if (list.length === all.length) continue
        const isAjar = parent === null ? part.topAjar : ajar.has(parent)
        const isWindowed = parent === null ? part.topWindowed : windowed.has(parent)
        hold(isAjar !== isWindowed, () => `${at}: the list of ${String(parent)} kept short, ajar ${String(isAjar)}, by a window ${String(isWindowed)}`)
        const theirs = other.lists.get(parent)
        if (isAjar) {
          hold(alike(theirs, all), () => `${at}: the ajar list of ${String(parent)} differs`)
          hold(parent === null || otherKept.nodes.has(parent), () => `${at}: ${String(parent)} ajar in one text alone`)
          continue
        }
        // One run of the list, and what is left out before it and after it is the other text's, in its order.
        const from = all.indexOf(present(list[0]))
        hold(alike(all.slice(from, from + list.length), list), () => `${at}: the window of ${String(parent)} is no one run (${list.join(' ')})`)
        const theirKept = present(otherKept.lists.get(parent))
        const theirFrom = present(theirs).indexOf(present(theirKept[0]))
        hold(alike(present(theirs).slice(0, theirFrom), all.slice(0, from)), () => `${at}: before the window of ${String(parent)}`)
        hold(alike(present(theirs).slice(theirFrom + theirKept.length), all.slice(from + list.length)), () => `${at}: after the window of ${String(parent)}`)
        // Where it leaves out a run, its end there is a neighbour both texts hold.
        hold(from === 0 || theirKept[0] === list[0], () => `${at}: no neighbour before, of ${String(parent)}`)
        hold(from + list.length === all.length || theirKept[theirKept.length - 1] === list[list.length - 1], () => `${at}: no neighbour after, of ${String(parent)}`)
        if (name === 'written') {
          windows++
          // Widened: a second child both hold, alike, kept past the neighbour.
          if (opts.keep !== undefined && from > 0 && list.length > 1 && list[1] === theirKept[1] && present(whole.nodes.get(present(list[1]))).title === present(other.nodes.get(present(list[1]))).title) widened++
        }
      }
    }
    return { windows, widened }
  }

  it('holds over 600 outlines edited at random, with and without a window and headings asked for', () => {
    const random = seeded(0x4c15)
    const pick = (size: number) => Math.floor(random() * size)
    let made = 0
    const fresh = (kids: number, deeper: number): Node => {
      const id = `n${made++}`
      return { id, title: `row ${id}`, kids: deeper === 0 ? [] : Array.from({ length: pick(kids + 1) }, () => fresh(kids, deeper - 1)) }
    }
    const copy = (list: Node[]): Node[] => list.map(n => ({ ...n, kids: copy(n.kids) }))
    /** Every list of the outline, the top's first. */
    const listsOf = (top: Node[]): Node[][] => {
      const out: Node[][] = [top]
      const take = (list: Node[]) => {
        for (const n of list) {
          out.push(n.kids)
          take(n.kids)
        }
      }
      take(top)
      return out
    }
    /** A place in `list`: an end of it as often as anywhere between. */
    const place = (list: Node[]) => present([0, list.length, pick(list.length + 1), pick(list.length + 1)][pick(4)])
    const edit = (top: Node[]): string => {
      const lists = listsOf(top)
      // The top's list as often as all the others: it is the long one.
      const list = pick(2) === 0 ? top : present(lists[pick(lists.length)])
      const kind = present(['retitled', 'removed', 'added', 'moved', 'swapped', 'the end cut'][pick(6)])
      if (kind === 'added') list.splice(place(list), 0, fresh(2, pick(3)))
      else if (list.length === 0) return 'nothing'
      else if (kind === 'retitled') {
        const n = present(list[pick(list.length)])
        n.title = `${n.title} edited`
      } else if (kind === 'removed') list.splice(pick(list.length), 1)
      else if (kind === 'moved') {
        const [n] = list.splice(pick(list.length), 1)
        // Anywhere but under itself.
        const to = listsOf(top)
        const target = present(to[pick(to.length)])
        target.splice(place(target), 0, present(n))
      } else if (kind === 'swapped') {
        const k = pick(list.length)
        if (k + 1 < list.length) list.splice(k, 2, present(list[k + 1]), present(list[k]))
      } else list.splice(list.length - pick(Math.min(4, list.length)) - 1)
      return kind
    }
    const count = { windows: 0, widened: 0 }
    for (let n = 0; n < 600; n++) {
      const was = Array.from({ length: 4 + pick(20) }, () => fresh(4, 2))
      const is = copy(was)
      const edits = Array.from({ length: 1 + pick(3) }, () => edit(is)).join(', ')
      const ids = [...outlineOf(was).nodes.keys(), ...outlineOf(is).nodes.keys()]
      const keep = new Set(Array.from({ length: 1 + pick(3) }, () => present(ids[pick(ids.length)])))
      const label = `outline ${n} (${edits}; asked ${[...keep].join(' ')})`
      check(`${label}, as it was read`, was, is, {})
      const windowed = check(`${label}, by window`, was, is, { window: true })
      check(`${label}, asked`, was, is, { keep })
      const both = check(`${label}, by window and asked`, was, is, { window: true, keep })
      // An unchanged text cut to what is asked of it.
      check(`${label}, unchanged and asked`, was, was, { window: true, keep })
      count.windows += windowed.windows
      count.widened += both.widened
    }
    // The walk met windows, and windows widened to a heading asked for.
    expect(count.windows).toBeGreaterThan(200)
    expect(count.widened).toBeGreaterThan(20)
  })
})

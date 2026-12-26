// The document view's export (docs/plans/document-view.md, parts 3 and 4): a
// node's rows as the tree the writers read, then the files they write.

import { describe, expect, it } from 'vitest'
import { withIndex } from '../../../test-support/with-index.js'
import { exportNode, fileSafe, readExportNode } from './document-export.js'
import type { Ctx } from './context.js'

const STAMP = '[2026-10-06 Tue 10:00]'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `ex000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`

const ESSAY = id(1)
const SHARED = id(9)
const RESULTS = id(20)

const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** A shared idea\n${drawer(SHARED)}` +
  `**** Its own row\n${drawer(id(10))}` +
  `*** Essay\n${drawer(ESSAY)}` +
  `**** Intro with *bold* and [[https://example.test/a][a site]]\n${drawer(id(2))}` +
  `**** Part one\n${drawer(id(3))}` +
  `***** First point\n${drawer(id(4))}` +
  `***** Details\n${drawer(id(5))}` +
  `****** Deep\n${drawer(id(6))}` +
  `**** TODO Plan the launch\n${drawer(id(7))}` +
  `***** DONE Book the hall\n${drawer(id(8))}` +
  `**** [[id:${SHARED}][A shared idea]]\n${drawer(id(11))}` +
  `**** \n${drawer(id(12), ':KIND: code\n')}#+begin_src sh\necho hi\n#+end_src\n` +
  `*** Pointed results\n${drawer(RESULTS, ':KIND: search\n:QUERY: {"filter":{"kind":"text","text":"point"}}\n')}`

const withCtx = <T>(fn: (ctx: Ctx) => Promise<T>): Promise<T> => withIndex(SOURCE, fn)

describe('exporting a node', () => {
  it('reads its rows as a tree of text, tasks, code and clones with their rows', async () => {
    await withCtx(async (ctx) => {
      const node = await readExportNode(ctx, ESSAY)
      expect(node.title).toBe('Essay')
      const text = (r: { runs: ReadonlyArray<{ text: string }> }) => r.runs.map((x) => x.text).join('')
      expect(node.rows.map(text)).toEqual(['Intro with bold and a site', 'Part one', 'Plan the launch', 'A shared idea', 'echo hi'])
      expect(node.rows[0]?.runs.find((r) => r.href !== undefined)?.href).toBe('https://example.test/a')
      expect(node.rows[0]?.runs.find((r) => r.marks?.includes('bold'))?.text).toBe('bold')
      expect(node.rows[1]?.children.map(text)).toEqual(['First point', 'Details'])
      expect(node.rows[2]?.task).toBe('open')
      expect(node.rows[2]?.children[0]?.task).toBe('done')
      expect(node.rows[3]?.children.map(text)).toEqual(['Its own row'])
      expect(node.rows[4]).toMatchObject({ kind: 'code', language: 'sh' })
    })
  })

  it('writes Markdown with headings by depth and Word with its styles', async () => {
    await withCtx(async (ctx) => {
      const md = await exportNode(ctx, ESSAY, 'markdown')
      expect(md.fileName).toBe('Essay.md')
      expect(md.bytes).toContain('# Essay')
      expect(md.bytes).toContain('## Part one')
      expect(md.bytes).toContain('### Details')
      expect(md.bytes).toContain('- [x] Book the hall')
      expect(md.bytes).toContain('```sh\necho hi\n```')
      const docx = await exportNode(ctx, ESSAY, 'word')
      expect(docx.fileName).toBe('Essay.docx')
      // A zip: the structure of the file is held in packages/export's tests.
      expect([...(docx.bytes as Uint8Array).slice(0, 2)]).toEqual([0x50, 0x4b])
    })
  })

  it('reads a search node as its results, one paragraph each', async () => {
    await withCtx(async (ctx) => {
      const node = await readExportNode(ctx, RESULTS)
      expect(node.rows.length).toBeGreaterThan(0)
      expect(node.rows.every((r) => r.children.length === 0)).toBe(true)
      const md = await exportNode(ctx, RESULTS, 'markdown')
      expect(md.bytes).toContain('First point')
      expect(md.bytes).not.toContain('## ')
    })
  })
})

describe('fileSafe', () => {
  it('names a file from a title, with nothing a file system refuses', () => {
    expect(fileSafe('Notes: a/b?')).toBe('Notes a b')
    expect(fileSafe('  ')).toBe('Untitled')
  })
})

// Numbered rows (docs/plans/numbered-rows.md): the export writes the numbers the page shows.
const TRIP = id(30)
const REPORT = id(40)
const view = (extra: string) => `:NUMBERED: t\n${extra}`
const NUMBERED =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** Trip\n${drawer(TRIP, view(':SORT: text\n'))}` +
  `**** Tent\n${drawer(id(31))}` +
  `**** Food\n${drawer(id(32))}` +
  `***** Oranges\n${drawer(id(33))}` +
  `***** Bread\n${drawer(id(34))}` +
  `*** Report\n${drawer(REPORT, view(':LAYOUT: document\n'))}` +
  `**** A paragraph\n${drawer(id(41))}` +
  `**** Findings\n${drawer(id(42))}` +
  `***** Said\n${drawer(id(43))}` +
  `**** Costs\n${drawer(id(44))}` +
  `***** Hall\n${drawer(id(45))}` +
  `****** Deposit\n${drawer(id(46))}`

describe('exporting a numbered node', () => {
  const read = (blockId: string) =>
    withIndex(NUMBERED, async (ctx) => {
      const out: string[] = []
      const walk = (rows: Awaited<ReturnType<typeof readExportNode>>['rows']) => {
        for (const r of rows) {
          out.push(`${r.number ?? '-'}${r.listed === true ? '.' : ''} ${r.runs.map((x) => x.text).join('')}`)
          walk(r.children)
        }
      }
      walk((await readExportNode(ctx, blockId)).rows)
      return out
    })

  it('numbers an outline’s rows in the order its view shows them, and those under them', async () => {
    expect(await read(TRIP)).toEqual(['1. Food', '1.1. Oranges', '1.2. Bread', '2. Tent'])
  })

  it('numbers a document’s headings alone, counted among headings', async () => {
    expect(await read(REPORT)).toEqual(['- A paragraph', '1 Findings', '- Said', '2 Costs', '2.1 Hall', '- Deposit'])
  })
})

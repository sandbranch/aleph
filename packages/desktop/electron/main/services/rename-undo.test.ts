// Undo of a rename puts back exactly what its labels did
// (docs/plans/clones-pills-links.md, item 7). Undo used to write the old
// text and relabel backwards, which also took a label that said the new
// name before the rename, and left the other name the new main name took
// dropped. Now the relabel returns what it changed, and undo restores that.

import { describe, expect, it } from 'vitest'
import { FORMULA_KIND, present, textOpLabels, type BlockKind, type TextOp } from '@aleph/shared'
import { getBlock } from './block-reads.js'
import { addTag, renameTag } from './tag-edits.js'
import { updateBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { restoreLabels, settleLabels, takeRelabelReceipt, writtenLabel } from './labels.js'
import { applyOutlineEdit, previewOutlineEdit } from './outline-edit.js'
import { setBlockKind } from './search.js'
import { withIndex } from '../../../test-support/with-index.js'

const STAMP = '[2026-10-06 Tue 10:00]'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const NINA = 'ru000000-0000-4000-a000-000000000001'
const DINNER = 'ru000000-0000-4000-a000-000000000002'
const NICK = 'ru000000-0000-4000-a000-000000000003'
const ME = 'ru000000-0000-4000-a000-000000000004'
const SPOUSE = 'ru000000-0000-4000-a000-000000000005'

/** "nina", also "Nini": mentioned by her name, and by her other name; a field holds her. */
const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Library\n${drawer('00000000-0000-0000-0000-000000000002')}` +
  `*** nina\n${drawer(NINA, ':ALIASES: Nini\n')}` +
  `*** Jantar com [[id:${NINA}][nina]] hoje\n${drawer(DINNER)}` +
  `*** A [[id:${NINA}][Nini]] riu-se\n${drawer(NICK)}` +
  `*** Eu\n${drawer(ME, `:spouse: [[id:${NINA}][nina]]\n`)}` +
  `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
  `*** spouse\n${drawer(SPOUSE, ':TYPE: free\n')}`

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  return withIndex(SOURCE, fn)
}

const text = (ctx: Ctx, id: string) => getBlock(ctx, id).content
const names = (ctx: Ctx) => ctx.db.prepare('SELECT aliases FROM blocks WHERE id = ?').pluck().get(NINA)
/** The value's label as the file writes it: a label that follows Nina is stored empty (EA15b part 2). */
const valueLabel = (ctx: Ctx) =>
  writtenLabel(ctx.db, ctx.db.prepare('SELECT id FROM block_property_values WHERE ref_block_id = ?').pluck().get(NINA) as string)

/** Undo of a text step, as the history replays it. */
function undo(ctx: Ctx, before: string, receipt: ReturnType<typeof settleLabels>) {
  updateBlock(ctx, NINA, before, null, { labels: 'keep' })
  if (receipt !== null) restoreLabels(ctx, receipt)
}

describe('undo of a rename', () => {
  it('typed to one of her other names: every label and the other name come back', () => {
    withCtx(ctx => {
      const before = { dinner: text(ctx, DINNER), nick: text(ctx, NICK), names: names(ctx), value: valueLabel(ctx) }
      updateBlock(ctx, NINA, 'Nin', null, { labels: 'later' })
      updateBlock(ctx, NINA, 'Nini', null, { labels: 'later' })
      const receipt = settleLabels(ctx, NINA)
      expect(text(ctx, DINNER)).toBe(`Jantar com [[id:${NINA}][Nini]] hoje`)
      expect(names(ctx)).toBeNull()
      undo(ctx, 'nina', receipt)
      expect(text(ctx, NINA)).toBe('nina')
      expect({ dinner: text(ctx, DINNER), nick: text(ctx, NICK), names: names(ctx), value: valueLabel(ctx) }).toEqual(before)
    })
  })

  it('made in one write: its receipt waits for the step that records it', () => {
    withCtx(ctx => {
      updateBlock(ctx, NINA, 'Nina Duarte', null)
      const receipt = takeRelabelReceipt(ctx.db, NINA)
      expect(receipt?.content).toBe('Nina Duarte')
      expect(receipt?.texts.map(t => t.id)).toEqual([DINNER])
      // Taken once.
      expect(takeRelabelReceipt(ctx.db, NINA)).toBeNull()
      undo(ctx, 'nina', receipt)
      expect(text(ctx, DINNER)).toBe(`Jantar com [[id:${NINA}][nina]] hoje`)
      expect(valueLabel(ctx)).toBe('nina')
    })
  })

  it('leaves a text edited since as it is now', () => {
    withCtx(ctx => {
      updateBlock(ctx, NINA, 'Nina Duarte', null)
      const receipt = takeRelabelReceipt(ctx.db, NINA)
      updateBlock(ctx, DINNER, `Jantar com [[id:${NINA}][Nina Duarte]] amanhã`, null)
      undo(ctx, 'nina', receipt)
      expect(text(ctx, DINNER)).toBe(`Jantar com [[id:${NINA}][Nina Duarte]] amanhã`)
    })
  })
})

// A rename edits the renamed node alone (EA13, question 9,
// docs/plans/ea13-devices-in-sync.md): the rows that show its name show the
// new one and keep their edit time, so a rename is one change between devices.
describe('a rename and the rows that show the name', () => {
  const edited = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT updated_at FROM blocks WHERE id = ?').pluck().get(id) as number

  it("keeps a mention's row's edit time, and its undo too", () => {
    withCtx(ctx => {
      const before = edited(ctx, DINNER)
      updateBlock(ctx, NINA, 'Nina Duarte', null)
      expect(text(ctx, DINNER)).toBe(`Jantar com [[id:${NINA}][Nina Duarte]] hoje`)
      expect(edited(ctx, DINNER)).toBe(before)
      expect(edited(ctx, NINA)).toBeGreaterThan(before)
      undo(ctx, 'nina', takeRelabelReceipt(ctx.db, NINA))
      expect(text(ctx, DINNER)).toBe(`Jantar com [[id:${NINA}][nina]] hoje`)
      expect(edited(ctx, DINNER)).toBe(before)
    })
  })

  it("keeps a tag's carriers' edit time", () => {
    withCtx(ctx => {
      addTag(ctx, DINNER, 'plans')
      ctx.db.prepare('UPDATE blocks SET updated_at = 1 WHERE id = ?').run(DINNER)
      renameTag(ctx, 'plans', 'outings')
      expect(ctx.db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(DINNER)).toEqual(['outings'])
      expect(edited(ctx, DINNER)).toBe(1)
    })
  })
})

// A change of a row's kind changes its name as a change of its text does
// (backlog #1730): `Rate =1+2` is named so as a plain row, and `Rate` as a
// formula. The labels follow once, each side's name read under its own kind,
// and the step's undo puts back exactly what they did.
describe('a change of kind and the labels that follow the name', () => {
  const RATE = 'ru000000-0000-4000-a000-000000000011'
  const HOLDER = 'ru000000-0000-4000-a000-000000000012'
  const NOTE = 'ru000000-0000-4000-a000-000000000013'
  /** Under the Library: the row, a field holding it under a label of your own, and a mention of it by its name. */
  const rows =
    `*** Rate =1+2\n${drawer(RATE)}` +
    `*** Ana\n${drawer(HOLDER, `:spouse: [[id:${RATE}][Rate]]\n`)}` +
    `*** See [[id:${RATE}][Rate =1+2]]\n${drawer(NOTE)}`
  const RATED = SOURCE.replace('** Properties\n', `${rows}** Properties\n`)
  /** The value's label as the index keeps it: empty while it follows the name (EA15b part 2). */
  const stored = (ctx: Ctx) => ctx.db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().get(RATE)
  const mention = (label: string) => `See [[id:${RATE}][${label}]]`
  const kindAndText = (ctx: Ctx, content: string, before: BlockKind | null, after: BlockKind | null, keepLabels = false) =>
    applyOutlineEdit(ctx, {
      ops: [{ kind: 'text', blockId: RATE, content, before: text(ctx, RATE), at: Date.now(), rowKind: { before, after }, ...(keepLabels ? { keepLabels: true as const } : {}) }],
    })

  it('by the kind alone: a label of your own the new name equals follows it, a mention takes it, and the undo puts both back', () => {
    withIndex(RATED, ctx => {
      expect([stored(ctx), text(ctx, NOTE)]).toEqual(['Rate', mention('Rate =1+2')])
      setBlockKind(ctx, RATE, FORMULA_KIND)
      expect([stored(ctx), text(ctx, NOTE)]).toEqual(['', mention('Rate')])
      const receipt = present(takeRelabelReceipt(ctx.db, RATE))
      setBlockKind(ctx, RATE, null, { labels: 'keep' })
      restoreLabels(ctx, receipt)
      expect([stored(ctx), text(ctx, NOTE)]).toEqual(['Rate', mention('Rate =1+2')])
      // The redo follows again.
      setBlockKind(ctx, RATE, FORMULA_KIND)
      expect([stored(ctx), text(ctx, NOTE)]).toEqual(['', mention('Rate')])
    })
  })

  it('with the text in one write: the labels follow once, from the name under the kind it had, and the undo puts them back', () => {
    withIndex(RATED, ctx => {
      // What the labels changed comes in the edit's answer (backlog #1837).
      const [receipt] = textOpLabels(kindAndText(ctx, 'Rate =1+2', null, FORMULA_KIND).receipts[0])
      expect([stored(ctx), text(ctx, NOTE)]).toEqual(['', mention('Rate')])
      kindAndText(ctx, 'Rate =1+2', FORMULA_KIND, null, true)
      restoreLabels(ctx, present(receipt))
      expect([stored(ctx), text(ctx, RATE), text(ctx, NOTE)]).toEqual(['Rate', 'Rate =1+2', mention('Rate =1+2')])
      // A new text with the kind: the mention said the plain row's name, which the formula's replaces.
      kindAndText(ctx, 'Rate =2+2', null, FORMULA_KIND)
      expect([stored(ctx), text(ctx, NOTE)]).toEqual(['', mention('Rate')])
    })
  })
})

// A text written at the key, an outline edit's text op, relabels as any write
// does, and the edit's answer carries what its labels changed (backlog
// #1837). The step keeps it, so its undo writes the text back with the labels
// kept and puts back exactly that, and its redo moves them again. Each node
// has a mention whose label follows its name, and a mention and a field's
// value whose labels of their own equal the name the edit gives it.
describe('a text edit made at the key and the labels that follow the name', () => {
  const NODE = 'ru000000-0000-4000-a000-000000000021'
  const HOLDER = 'ru000000-0000-4000-a000-000000000022'
  const FOLLOWS = 'ru000000-0000-4000-a000-000000000023'
  const OWN = 'ru000000-0000-4000-a000-000000000024'
  /** Under the Library: the node, named `name`; a mention of it by that name; a mention and a field labelled `label`. */
  const named = (name: string, label: string) =>
    SOURCE.replace(
      '** Properties\n',
      `*** ${name}\n${drawer(NODE)}` +
        `*** Ana\n${drawer(HOLDER, `:spouse: [[id:${NODE}][${label}]]\n`)}` +
        `*** See [[id:${NODE}][${name}]]\n${drawer(FOLLOWS)}` +
        `*** Also [[id:${NODE}][${label}]]\n${drawer(OWN)}` +
        '** Properties\n',
    )
  /** The labels as the index keeps them: each mention's, and the value's, empty while it follows the name (EA15b part 2). */
  const labels = (ctx: Ctx) => [text(ctx, FOLLOWS), text(ctx, OWN), ctx.db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().get(NODE)]
  const state = (follows: string, own: string, value: string) => [`See [[id:${NODE}][${follows}]]`, `Also [[id:${NODE}][${own}]]`, value]
  const op = (content: string, before: string, rowKind?: TextOp['rowKind']): TextOp => ({ kind: 'text', blockId: NODE, content, before, at: Date.now(), ...(rowKind ? { rowKind } : {}) })

  /** `edit` made at the key, then its step's undo and redo, as the history replays them with the receipt the answer gave. */
  function undoAndRedo(ctx: Ctx, edit: TextOp) {
    const before = labels(ctx)
    const answer = applyOutlineEdit(ctx, { ops: [edit] })
    const after = labels(ctx)
    const back = edit.rowKind ? { rowKind: { before: edit.rowKind.after, after: edit.rowKind.before } } : {}
    applyOutlineEdit(ctx, { ops: [{ ...edit, content: edit.before, before: edit.content, ...back, keepLabels: true }] })
    for (const receipt of textOpLabels(answer.receipts[0]).reverse()) restoreLabels(ctx, receipt)
    const undone = labels(ctx)
    applyOutlineEdit(ctx, { ops: [edit] })
    return { before, after, undone, redone: labels(ctx) }
  }

  it('a rename (Enter’s head, a merge, a paste’s first line): the undo puts every label back, and the redo moves them again', () => {
    withIndex(named('Rate draft', 'Rate'), ctx => {
      const { before, after, undone, redone } = undoAndRedo(ctx, op('Rate', 'Rate draft'))
      expect(before).toEqual(state('Rate draft', 'Rate', 'Rate'))
      expect(after).toEqual(state('Rate', 'Rate', ''))
      expect(undone).toEqual(before)
      expect(redone).toEqual(after)
    })
  })

  it('a formula made by typing =: the undo puts every label back, and the redo moves them again', () => {
    withIndex(named('Rate =1+2', 'Rate'), ctx => {
      const { before, after, undone, redone } = undoAndRedo(ctx, op('Rate =1+2', 'Rate =1+2', { before: null, after: FORMULA_KIND }))
      expect(before).toEqual(state('Rate =1+2', 'Rate', 'Rate'))
      expect(after).toEqual(state('Rate', 'Rate', ''))
      expect(undone).toEqual(before)
      expect(redone).toEqual(after)
    })
  })

  it('a formula unmade with a new text: the undo puts every label back, and the redo moves them again', () => {
    withIndex(named('Rate', 'Rate base'), ctx => {
      applyOutlineEdit(ctx, { ops: [op('Rate =', 'Rate =', { before: null, after: FORMULA_KIND })] })
      const { before, after, undone, redone } = undoAndRedo(ctx, op('Rate base', 'Rate =', { before: FORMULA_KIND, after: null }))
      expect(before).toEqual(state('Rate', 'Rate base', 'Rate base'))
      expect(after).toEqual(state('Rate base', 'Rate base', ''))
      expect(undone).toEqual(before)
      expect(redone).toEqual(after)
    })
  })

  // `Rate =` is named `Rate` as a formula, and so is the plain row Backspace on its `=` leaves:
  // `Rate ` is stored without the space it ends in (#1739), so no label has a new name to follow.
  it('the Backspace that unmakes a formula leaves every label as it was', () => {
    withIndex(named('Rate', 'Rate base'), ctx => {
      applyOutlineEdit(ctx, { ops: [op('Rate =', 'Rate =', { before: null, after: FORMULA_KIND })] })
      const { before, after, undone, redone } = undoAndRedo(ctx, op('Rate ', 'Rate =', { before: FORMULA_KIND, after: null }))
      expect(before).toEqual(state('Rate', 'Rate base', 'Rate base'))
      expect([after, undone, redone]).toEqual([before, before, before])
      expect(text(ctx, NODE)).toBe('Rate')
    })
  })
})

// A rename typed and then an edit at the key (Enter's split) before the
// typing ended (backlog #1854): the edit takes the labels from the name before
// the typing, and its undo puts them back there with the typing still on, so
// they follow the name once it ends, as they would have with no edit.
describe('an edit made at the key while a rename is still typed', () => {
  const PRICE = 'ru000000-0000-4000-a000-000000000031'
  const SEEN = 'ru000000-0000-4000-a000-000000000032'
  const RATED = 'ru000000-0000-4000-a000-000000000033'
  const PRICED = SOURCE.replace(
    '** Properties\n',
    `*** Price\n${drawer(PRICE)}*** See [[id:${PRICE}][Price]]\n${drawer(SEEN)}*** Own [[id:${PRICE}][Rate card]]\n${drawer(RATED)}** Properties\n`,
  )
  const labels = (ctx: Ctx) => [SEEN, RATED].map((id) => /\]\[(.*)\]\]/.exec(text(ctx, id))?.[1])
  const type = (ctx: Ctx, content: string) => updateBlock(ctx, PRICE, content, null, { labels: 'later' })
  const op = (content: string, before: string, keepLabels = false): TextOp => ({ kind: 'text', blockId: PRICE, content, before, at: Date.now(), ...(keepLabels ? { keepLabels: true as const } : {}) })
  const split = (ctx: Ctx, head: string, whole: string) => textOpLabels(applyOutlineEdit(ctx, { ops: [op(head, whole)] }).receipts[0])
  const unsplit = (ctx: Ctx, head: string, whole: string, receipts: ReturnType<typeof split>) => {
    applyOutlineEdit(ctx, { ops: [op(whole, head, true)] })
    for (const receipt of [...receipts].reverse()) restoreLabels(ctx, receipt)
  }

  it('its undo leaves the labels to follow the name at the typing’s end, and its redo moves them again', () => {
    withIndex(PRICED, (ctx) => {
      type(ctx, 'Rate card')
      const receipts = split(ctx, 'Rate', 'Rate card')
      expect(labels(ctx)).toEqual(['Rate', 'Rate card'])
      unsplit(ctx, 'Rate', 'Rate card', receipts)
      const again = split(ctx, 'Rate', 'Rate card')
      expect(labels(ctx)).toEqual(['Rate', 'Rate card'])
      unsplit(ctx, 'Rate', 'Rate card', again)
      const settled = settleLabels(ctx, PRICE)
      expect(labels(ctx)).toEqual(['Rate card', 'Rate card'])
      // The typing undone after it puts back what its end changed, and leaves the label of your own.
      updateBlock(ctx, PRICE, 'Price', null, { labels: 'keep' })
      restoreLabels(ctx, present(settled))
      expect(labels(ctx)).toEqual(['Price', 'Rate card'])
    })
  })

  it('split back to the name before the typing, which moves no label: its undo leaves them to follow all the same', () => {
    withIndex(PRICED, (ctx) => {
      type(ctx, 'Price list')
      const receipts = split(ctx, 'Price', 'Price list')
      expect(labels(ctx)).toEqual(['Price', 'Rate card'])
      unsplit(ctx, 'Price', 'Price list', receipts)
      settleLabels(ctx, PRICE)
      expect(labels(ctx)).toEqual(['Price list', 'Rate card'])
    })
  })

  it('the typing undone too leaves every label as it was before it', () => {
    withIndex(PRICED, (ctx) => {
      type(ctx, 'Rate card')
      unsplit(ctx, 'Rate', 'Rate card', split(ctx, 'Rate', 'Rate card'))
      applyOutlineEdit(ctx, { ops: [op('Price', 'Rate card')] })
      expect(labels(ctx)).toEqual(['Price', 'Rate card'])
      expect(settleLabels(ctx, PRICE)).toBeNull()
    })
  })

  it('a change of kind meanwhile: its undo leaves the labels to follow too', () => {
    withIndex(PRICED, (ctx) => {
      type(ctx, 'Rate =1+2')
      setBlockKind(ctx, PRICE, FORMULA_KIND)
      expect(labels(ctx)).toEqual(['Rate', 'Rate card'])
      const receipt = present(takeRelabelReceipt(ctx.db, PRICE))
      setBlockKind(ctx, PRICE, null, { labels: 'keep' })
      restoreLabels(ctx, receipt)
      settleLabels(ctx, PRICE)
      expect(labels(ctx)).toEqual(['Rate =1+2', 'Rate card'])
    })
  })

  it('an edit read ahead, or refused, leaves the labels waiting for the typing’s end', () => {
    withIndex(PRICED, (ctx) => {
      type(ctx, 'Rate card')
      const home = '00000000-0000-0000-0000-000000000002'
      expect(previewOutlineEdit(ctx, { ops: [op('Rate', 'Rate card')] }, [home])).not.toBeNull()
      expect(labels(ctx)).toEqual(['Price', 'Rate card'])
      expect(() => applyOutlineEdit(ctx, { ops: [op('Rate', 'Rate card'), { ...op('x', 'y'), blockId: 'no-such-row' }] })).toThrow(/no-such-row/)
      expect(labels(ctx)).toEqual(['Price', 'Rate card'])
      settleLabels(ctx, PRICE)
      expect(labels(ctx)).toEqual(['Rate card', 'Rate card'])
    })
  })
})

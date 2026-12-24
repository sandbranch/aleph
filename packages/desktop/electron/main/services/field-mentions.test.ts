// A mention into a field value (FD1, docs/plans/fields.md): which of a
// row's fields accept the node a pill in its text names.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { fieldsTakingNode } from './field-mentions.js'
import { createBlock } from './block-edits.js'
import { executeSearchQuery, setBlockKind } from './search.js'
import { getSearchQuery, setSearchQuery } from './search-queries.js'
import { present } from '@aleph/shared'

const STAMP = '[2026-10-09 Fri 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const ROW = 'fm000000-0000-4000-a000-000000000001'
const LARDO = 'fm000000-0000-4000-a000-000000000002'
const ANA = 'fm000000-0000-4000-a000-000000000003'
const CLIENT = 'fm000000-0000-4000-a000-000000000010'
const SOURCE_SEARCH = 'fm000000-0000-4000-a000-000000000011'
const STAGE = 'fm000000-0000-4000-a000-000000000012'
const OPTIONS = 'fm000000-0000-4000-a000-000000000013'
const ACTIVE = 'fm000000-0000-4000-a000-000000000014'
const ANYONE = 'fm000000-0000-4000-a000-000000000015'
const NOTE = 'fm000000-0000-4000-a000-000000000016'

const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, `Rebrand para a [[id:${LARDO}][Lardo]] com [[id:${ANA}][Ana]] e [[id:${ACTIVE}][activo]]  :projeto:`, ROW) +
  h(3, 'Lardo  :empresa:', LARDO) +
  h(3, 'Ana', ANA) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'projeto', 'fm000000-0000-4000-a000-000000000020') +
  h(4, 'Fields', 'fm000000-0000-4000-a000-000000000021', ':KIND: fields\n') +
  `***** [[ref:${CLIENT}][cliente]]\n` +
  `***** [[ref:${STAGE}][estado]]\n` +
  `***** [[ref:${ANYONE}][contacto]]\n` +
  `***** [[ref:${NOTE}][nota]]\n` +
  h(3, 'empresa', 'fm000000-0000-4000-a000-000000000022') +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'cliente', CLIENT, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n') +
  h(4, 'Empresas', SOURCE_SEARCH, ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["empresa"]}}\n') +
  h(3, 'estado', STAGE, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n') +
  h(4, 'Options', OPTIONS, ':KIND: options\n') +
  h(5, 'activo', ACTIVE) +
  h(3, 'contacto', ANYONE, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n') +
  h(3, 'nota', NOTE, ':TYPE: free\n')

/** The workspace with `firms` more #empresa nodes after Lardo, which loads first and so comes last in the source's order. */
const withFirms = (firms: number) =>
  SOURCE.replace(
    h(3, 'Ana', ANA),
    h(3, 'Ana', ANA) +
      Array.from({ length: firms }, (_, i) => h(3, `Firm ${String(i)}  :empresa:`, `fm000000-0000-4000-b000-${String(i).padStart(12, '0')}`)).join(''),
  )

const ROSTER = 'fm000000-0000-4000-a000-000000000017'

/** The workspace with a Nodes field a formula sets, on the same tag as the others. */
const withRoster = () =>
  SOURCE.replace(`***** [[ref:${NOTE}][nota]]\n`, `***** [[ref:${NOTE}][nota]]\n***** [[ref:${ROSTER}][equipa]]\n`) +
  h(3, 'equipa', ROSTER, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n:SET_BY: formula\n')

async function withWorkspace(fn: (ctx: Ctx) => Promise<void>, source = SOURCE): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-field-mentions-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, source)
    await fn({ db, requestOrgSync: () => {} })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('the fields a mention can go into', () => {
  it('offers a Nodes field whose source finds the node, and one with no source', () =>
    withWorkspace(async (ctx) => {
      expect((await fieldsTakingNode(ctx, ROW, LARDO)).sort()).toEqual([ANYONE, CLIENT].sort())
    }))

  it('leaves out a Nodes field whose source misses the node, and a freeform field', () =>
    withWorkspace(async (ctx) => {
      expect(await fieldsTakingNode(ctx, ROW, ANA)).toEqual([ANYONE])
    }))

  it('offers a fixed field whose options hold the node', () =>
    withWorkspace(async (ctx) => {
      expect((await fieldsTakingNode(ctx, ROW, ACTIVE)).sort()).toEqual([ANYONE, STAGE].sort())
    }))

  it('leaves out a field that already holds the node', () =>
    withWorkspace(async (ctx) => {
      const field = present(getBlockProperties(ctx, ROW).find((f) => f.propertyId === CLIENT))
      addPropertyValue(ctx, { id: field.id, blockId: ROW, propertyId: CLIENT }, 'Lardo', LARDO)
      expect(await fieldsTakingNode(ctx, ROW, LARDO)).toEqual([ANYONE])
    }))

  it('offers a Free field for no node while its values are freeform, and for any node once they are nodes', () =>
    withWorkspace(async (ctx) => {
      for (const node of [LARDO, ANA, ACTIVE]) expect(await fieldsTakingNode(ctx, ROW, node)).not.toContain(NOTE)
      updatePropertyDefinition(ctx, NOTE, { valuesMode: 'nodes' })
      for (const node of [LARDO, ANA, ACTIVE]) expect(await fieldsTakingNode(ctx, ROW, node)).toContain(NOTE)
    }))

  it('offers a Nodes field for a node its source finds past the 200th result', () =>
    withWorkspace(async (ctx) => {
      const listed = await executeSearchQuery(ctx, SOURCE_SEARCH, present(getSearchQuery(ctx, SOURCE_SEARCH)))
      expect(listed).toHaveLength(200)
      expect(listed.map((r) => r.block.id)).not.toContain(LARDO)
      expect(await fieldsTakingNode(ctx, ROW, LARDO)).toContain(CLIENT)
    }, withFirms(220)))

  it('reads a search among the options as the cell does: no option, its results none either', () =>
    withWorkspace(async (ctx) => {
      const search = createBlock(ctx, 'Empresas', null, OPTIONS, 'b0')
      setBlockKind(ctx, search.block.id, 'search')
      setSearchQuery(ctx, search.block.id, { filter: { kind: 'tag', op: 'has-any', tags: ['empresa'] } })
      expect(await fieldsTakingNode(ctx, ROW, ACTIVE)).toContain(STAGE)
      expect(await fieldsTakingNode(ctx, ROW, LARDO)).not.toContain(STAGE)
      expect(await fieldsTakingNode(ctx, ROW, search.block.id)).not.toContain(STAGE)
    }))

  it('offers a Nodes field whose only source asks for nothing for any node, as its cell lists any', () =>
    withWorkspace(async (ctx) => {
      setSearchQuery(ctx, SOURCE_SEARCH, { filter: { kind: 'all', children: [] } })
      expect(await fieldsTakingNode(ctx, ROW, ANA)).toContain(CLIENT)
    }))

  it('leaves out a field a formula sets, as the empty-field offers do', () =>
    withWorkspace(async (ctx) => {
      expect(getBlockProperties(ctx, ROW).find((f) => f.propertyId === ROSTER)?.propertySetBy).toBe('formula')
      expect(await fieldsTakingNode(ctx, ROW, ANA)).not.toContain(ROSTER)
    }, withRoster()))
})

// A field's heading and part-of switch per tag (docs/plans/inverse-by-tag.md):
// on a project's page, the meetings that name it list under Reuniões and the
// initiatives under Iniciativas, and only the initiatives are its parts. A
// holder answers to the first of its tags that carries the field; a tag with
// no heading leaves its holders in References.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FilterNode } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import type { Ctx } from './context.js'
import { renameTag } from './tag-edits.js'
import { getBlockReferences, getInverseRelations } from './references.js'
import { executeSearchQuery } from './search.js'
import { getTagFieldSettings, setTagFieldSetting } from './tag-field-settings.js'

const STAMP = '[2026-11-13 Fri 09:00]'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `ib000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const CC = id(1)
const LAUNCH = id(2)
const WEEKLY = id(3)
const IDEA = id(4)
const BOTH = id(5)
const TASK = id(6)
const AGENDA = id(7)
const SEARCH = id(8)
const PROJECTO = id(11)
const INICIATIVA = id(12)
const TAG_I = id(21)
const TAG_R = id(22)
const TAG_N = id(23)
const link = (to: string, label: string) => `[[id:${to}][${label}]]`
const fields = (n: number, ...refs: Array<[string, string]>) =>
  `**** Fields\n${drawer(id(n), ':KIND: fields\n')}${refs.map(([to, name]) => `***** [[ref:${to}][${name}]]\n`).join('')}`

// Command Center's initiative, meeting and note each name it as their
// projecto; one row is both an initiative and a meeting. A task is part of
// the initiative, and an agenda item part of the meeting, by `iniciativa`.
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Command Center
${drawer(CC)}*** Plan the launch  :iniciativa:
${drawer(LAUNCH, `:projecto: ${link(CC, 'Command Center')}\n`)}*** Weekly  :reunião:
${drawer(WEEKLY, `:projecto: ${link(CC, 'Command Center')}\n`)}*** An idea  :nota:
${drawer(IDEA, `:projecto: ${link(CC, 'Command Center')}\n`)}*** Kickoff  :iniciativa:reunião:
${drawer(BOTH, `:projecto: ${link(CC, 'Command Center')}\n`)}*** Write the brief
${drawer(TASK, `:iniciativa: ${link(LAUNCH, 'Plan the launch')}\n`)}*** Agenda
${drawer(AGENDA, `:iniciativa: ${link(WEEKLY, 'Weekly')}\n`)}*** Parts
${drawer(SEARCH, ':KIND: search\n')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** iniciativa
${drawer(TAG_I)}${fields(31, [PROJECTO, 'projecto'])}*** reunião
${drawer(TAG_R)}${fields(32, [PROJECTO, 'projecto'])}*** nota
${drawer(TAG_N)}${fields(33, [PROJECTO, 'projecto'])}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** projecto
${drawer(PROJECTO, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:INVERSE: Iniciativas\n:PART_OF: t\n:INVERSE_FOR: #reunião "Reuniões" #nota ""\n:PART_OF_FOR: #reunião nil #nota nil\n')}*** iniciativa
${drawer(INICIATIVA, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:PART_OF: t\n')}`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function withCtx<T>(fn: (ctx: Ctx) => T | Promise<T>, org = ORG): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-inverse-by-tag-'))
  dirs.push(dir)
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, org)
    return await fn({ db, requestOrgSync: () => {} })
  } finally {
    db.close()
  }
}

const sections = (ctx: Ctx, target = CC) =>
  getInverseRelations(ctx, target).map((s) => [s.name, s.entries.map((e) => e.block.id).sort()] as const)
const appearsAs = (ctx: Ctx, target = CC) =>
  getBlockReferences(ctx, target, 50, 0, 50, 0, 50, 0, null).appearsAsProperty.map((g) => [g.propertyId, g.entries.map((e) => e.block.id).sort()] as const)
const partOf = (target: string, depth?: number): FilterNode => ({ kind: 'relation', relation: 'part-of', target, ...(depth !== undefined ? { depth } : {}) })
const found = async (ctx: Ctx, filter: FilterNode) => (await executeSearchQuery(ctx, SEARCH, { filter })).map((r) => r.block.id).sort()

describe('a field’s heading and part-of switch per tag', () => {
  it('lists the initiatives and the meetings apart, and leaves a tag with no heading in References', () =>
    withCtx((ctx) => {
      // Kickoff carries both tags, which a load gives one time: it answers
      // to the first by name, iniciativa.
      expect(sections(ctx)).toEqual([
        ['Iniciativas', [LAUNCH, BOTH].sort()],
        ['Reuniões', [WEEKLY]],
      ])
      expect(appearsAs(ctx)).toEqual([[PROJECTO, [IDEA]]])
    }))

  it('follows the chain through the initiatives alone, at a depth and whole', () =>
    withCtx(async (ctx) => {
      expect(await found(ctx, partOf(CC, 1))).toEqual([LAUNCH, BOTH].sort())
      // The task is part of the initiative; the agenda, of the meeting, which is no part.
      expect(await found(ctx, partOf(CC))).toEqual([LAUNCH, BOTH, TASK].sort())
    }))

  it('answers a holder with both tags by the first by name, whichever it got first (#1799)', () =>
    withCtx(async (ctx) => {
      // A tag's time isn't in the files, so the tag that answers is the first
      // by name, as the file writes them, and a kept index agrees with a load.
      ctx.db.prepare("UPDATE block_tags SET created_at = created_at - 1000 WHERE block_id = ? AND tag = 'reunião'").run(BOTH)
      expect(sections(ctx)).toEqual([
        ['Iniciativas', [LAUNCH, BOTH].sort()],
        ['Reuniões', [WEEKLY]],
      ])
      expect(await found(ctx, partOf(CC))).toEqual([LAUNCH, BOTH, TASK].sort())
    }))

  it('reads and writes the settings by tag, only where a tag differs from the field', () =>
    withCtx((ctx) => {
      expect(getTagFieldSettings(ctx, PROJECTO).map((s) => [s.tag, s.inverseName, s.partOf])).toEqual([
        ['iniciativa', null, null],
        ['reunião', 'Reuniões', false],
        ['nota', '', false],
      ])
      // A setting equal to the field's own goes back to "as the field".
      setTagFieldSetting(ctx, PROJECTO, 'reunião', { inverseName: 'Iniciativas', partOf: true })
      expect(getTagFieldSettings(ctx, PROJECTO).find((s) => s.tag === 'reunião')).toMatchObject({ inverseName: null, partOf: null })
      setTagFieldSetting(ctx, PROJECTO, 'iniciativa', { partOf: false })
      const text = serializeWorkspace(ctx.db)
      expect(text).toContain(':INVERSE_FOR: #nota ""\n:PART_OF_FOR: #nota nil #iniciativa nil\n')
      return withCtx((again) => { expect(serializeWorkspace(again.db)).toBe(text) }, text)
    }))

  it('keeps a tag’s settings through its rename, in the file by its new name', () =>
    withCtx((ctx) => {
      renameTag(ctx, 'reunião', 'reuniões')
      expect(sections(ctx)).toEqual([
        ['Iniciativas', [LAUNCH, BOTH].sort()],
        ['Reuniões', [WEEKLY]],
      ])
      expect(serializeWorkspace(ctx.db)).toContain(':INVERSE_FOR: #reuniões "Reuniões" #nota ""\n')
    }))
})

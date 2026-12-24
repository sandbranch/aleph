// Tag inheritance (T7, docs/plans/t7-tag-inheritance.md): the file, the
// lineage, the fields and templates a child's blocks get, and the child's
// blocks counting as the parent's.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present, type FilterNode } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import {
  addTag,
  deleteTag,
  getTagUsage,
  removeTag,
} from './tag-edits.js'
import { getMissingRequiredProps, getTagFieldIds } from './tag-schema.js'
import { syncTagTemplate } from './tag-blocks.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import { readTaggedWindow } from './tagged-window.js'
import type { Ctx } from './context.js'
import { getBlockReferences } from './references.js'
import { batchTaggedCounts } from './complete-rows.js'
import { executeSearchQuery } from './search.js'
import { getInheritedTagFields, getTagExtends, setTagExtends } from './tag-extends.js'
import { restoreBlock } from './trash.js'

const STAMP = '[2026-09-30 Wed 12:00]'
const TAGS = '00000000-0000-0000-0000-000000000004'
const TASK = 'ee000000-0000-4000-a000-000000000001'
const ENG = 'ee000000-0000-4000-a000-000000000002'
const AREA = 'ee000000-0000-4000-a000-000000000003'
const TASK_FIELDS = 'ee000000-0000-4000-a000-000000000011'
const TASK_TEMPLATE = 'ee000000-0000-4000-a000-000000000012'
const ENG_FIELDS = 'ee000000-0000-4000-a000-000000000021'
const ENG_TEMPLATE = 'ee000000-0000-4000-a000-000000000022'
const AREA_FIELDS = 'ee000000-0000-4000-a000-000000000031'
const PRIORITY = 'ef000000-0000-4000-a000-000000000001'
const DUE = 'ef000000-0000-4000-a000-000000000002'
const REPO = 'ef000000-0000-4000-a000-000000000003'
const OWNER = 'ef000000-0000-4000-a000-000000000004'
const FIX = 'ea000000-0000-4000-a000-000000000001'
const DOCS = 'ea000000-0000-4000-a000-000000000002'
const BOTH = 'ea000000-0000-4000-a000-000000000003'
const PLAIN = 'ea000000-0000-4000-a000-000000000004'
const AREAWORK = 'ea000000-0000-4000-a000-000000000005'
const SEARCH = 'ea000000-0000-4000-a000-000000000099'

function heading(level: number, title: string, id: string, extra = ''): string {
  return `${'*'.repeat(level)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`
}

function def(id: string, name: string): string {
  return heading(3, name, id, ':TYPE: free\n:MULTI: false\n')
}

// #task binds priority (required) and due, and seeds "Notes".
// #engineering_task extends #task, binds repo, and seeds "Checklist".
// #area binds owner and due.
const SOURCE =
  heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  heading(2, 'Library', '00000000-0000-0000-0000-000000000002') +
  heading(3, 'Fix login  :engineering_task:', FIX) +
  heading(3, 'Write docs  :task:', DOCS) +
  heading(3, 'Both  :task:engineering_task:', BOTH) +
  heading(3, 'Plain', PLAIN) +
  heading(3, 'Area work  :task:area:', AREAWORK) +
  heading(3, 'shelf', SEARCH, ':KIND: search\n') +
  heading(2, 'Tags', TAGS) +
  heading(3, 'task', TASK, ':COLOR: teal\n') +
  heading(4, 'Fields', TASK_FIELDS, `:KIND: fields\n:REQUIRED: priority\n`) +
  `***** [[ref:${PRIORITY}][priority]]\n` +
  `***** [[ref:${DUE}][due]]\n` +
  heading(4, 'Template', TASK_TEMPLATE, ':KIND: template\n') +
  heading(5, 'Notes', 'ee000000-0000-4000-a000-000000000013') +
  heading(3, 'engineering_task', ENG, ':COLOR: blue\n:EXTENDS: task\n') +
  heading(4, 'Fields', ENG_FIELDS, ':KIND: fields\n') +
  `***** [[ref:${REPO}][repo]]\n` +
  heading(4, 'Template', ENG_TEMPLATE, ':KIND: template\n') +
  heading(5, 'Checklist', 'ee000000-0000-4000-a000-000000000023') +
  heading(3, 'area', AREA, ':COLOR: amber\n') +
  heading(4, 'Fields', AREA_FIELDS, ':KIND: fields\n') +
  `***** [[ref:${OWNER}][owner]]\n` +
  `***** [[ref:${DUE}][due]]\n` +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  def(PRIORITY, 'priority') +
  def(DUE, 'due') +
  def(REPO, 'repo') +
  def(OWNER, 'owner')

async function withCtx<T>(fn: (ctx: Ctx) => T | Promise<T>, source = SOURCE): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-inherit-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, source)
      return await fn({ db, requestOrgSync: () => {} })
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The fields a block reads, by definition id, with their source. */
function fieldRows(ctx: Ctx, blockId: string): Record<string, string> {
  return Object.fromEntries(
    getBlockProperties(ctx, blockId)
      .flatMap((p): Array<[string, string]> => (p.propertyId === null ? [] : [[p.propertyId, p.source]])),
  )
}

function contentsOf(ctx: Ctx, ids: string[]): string[] {
  const get = ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck()
  return ids.map(id => get.get(id) as string)
}

async function searchTags(ctx: Ctx, filter: FilterNode): Promise<string[]> {
  return (await executeSearchQuery(ctx, SEARCH, { filter }))
    .map(r => r.block.content)
    .sort()
}

describe('the file', () => {
  it('loads :EXTENDS: and writes it back unchanged', async () => {
    await withCtx(async (ctx) => {
      expect(getTagExtends(ctx, ENG).parents).toEqual(['task'])
      const once = serializeWorkspace(ctx.db)
      expect(once).toContain(':COLOR: blue\n:EXTENDS: task\n:END:')
      await withCtx(async (again) => { expect(serializeWorkspace(again.db)).toBe(once) }, once)
    })
  })

  it('keeps several parents in their order', async () => {
    const source = SOURCE.replace(':EXTENDS: task\n', ':EXTENDS: area task\n')
    await withCtx(async (ctx) => {
      expect(getTagExtends(ctx, ENG).parents).toEqual(['area', 'task'])
      expect(serializeWorkspace(ctx.db)).toContain(':EXTENDS: area task\n')
    }, source)
  })

  it('makes a tag a name matches nothing for', async () => {
    const source = SOURCE.replace(':EXTENDS: task\n', ':EXTENDS: task project\n')
    await withCtx(async (ctx) => {
      expect(getTagExtends(ctx, ENG).parents).toEqual(['task', 'project'])
      const tags = ctx.db
        .prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ?')
        .pluck()
        .all(TAGS)
      expect(tags).toContain('project')
    }, source)
  })

  it('drops the link that closes a cycle, and a tag naming itself', async () => {
    const source = SOURCE.replace(':COLOR: teal\n', ':COLOR: teal\n:EXTENDS: engineering_task task\n')
    await withCtx(async (ctx) => {
      // #task comes first in the file and keeps its link; #engineering_task's
      // would close the cycle.
      expect(getTagExtends(ctx, TASK).parents).toEqual(['engineering_task'])
      expect(getTagExtends(ctx, ENG).parents).toEqual([])
      const out = serializeWorkspace(ctx.db)
      expect(out.match(/:EXTENDS:/g)).toHaveLength(1)
    }, source)
  })
})

describe('inherited fields', () => {
  it('come from the parent, farthest first, with the nearest flag', async () => {
    await withCtx(async (ctx) => {
      expect(getInheritedTagFields(ctx, 'engineering_task')).toEqual([
        { propertyId: PRIORITY, fromTag: 'task', required: true },
        { propertyId: DUE, fromTag: 'task', required: false },
      ])
      expect(getInheritedTagFields(ctx, 'task')).toEqual([])
    })
  })

  it('reach down several levels', async () => {
    await withCtx(async (ctx) => {
      setTagExtends(ctx, AREA, ['engineering_task'])
      expect(getInheritedTagFields(ctx, 'area').map(f => [f.propertyId, f.fromTag])).toEqual([
        [PRIORITY, 'task'],
        [REPO, 'engineering_task'],
      ])
    })
  })

  it('from two parents are a union, required if either requires it', async () => {
    await withCtx(async (ctx) => {
      // #area binds due, which #task binds too; mark #area's required.
      ctx.db.prepare("UPDATE tag_properties SET required = 1 WHERE tag = 'area' AND property_id = ?").run(DUE)
      setTagExtends(ctx, ENG, ['task', 'area'])
      expect(getInheritedTagFields(ctx, 'engineering_task')).toEqual([
        { propertyId: PRIORITY, fromTag: 'task', required: true },
        { propertyId: DUE, fromTag: 'task', required: true },
        { propertyId: OWNER, fromTag: 'area', required: false },
      ])
    })
  })

  it('reach a child tag\'s blocks, as the tag\'s own fields', async () => {
    await withCtx(async (ctx) => {
      expect(fieldRows(ctx, FIX)).toEqual({ [PRIORITY]: 'tag', [DUE]: 'tag', [REPO]: 'tag' })
      // Required through #task.
      expect(getBlockProperties(ctx, FIX).find(p => p.propertyId === PRIORITY)?.isRequired).toBe(true)
      expect(getMissingRequiredProps(ctx, FIX, 'engineering_task').map(m => m.propertyId)).toEqual([PRIORITY])
    })
  })

  // Found 2026-10-19: a search on #backlog offered none of #tarefa's fields.
  it('are among the fields a search on the tag offers, with its own', async () => {
    await withCtx(async (ctx) => {
      expect(getTagFieldIds(ctx, 'engineering_task')).toEqual([PRIORITY, DUE, REPO].sort())
      expect(getTagFieldIds(ctx, 'task')).toEqual([PRIORITY, DUE].sort())
      setTagExtends(ctx, AREA, ['engineering_task'])
      expect(getTagFieldIds(ctx, 'area')).toEqual([PRIORITY, DUE, REPO, OWNER].sort())
    })
  })

  it('a child that binds the field itself sets its flag', async () => {
    const source = SOURCE.replace(
      `***** [[ref:${REPO}][repo]]\n`,
      `***** [[ref:${REPO}][repo]]\n***** [[ref:${PRIORITY}][priority]]\n`,
    )
    await withCtx(async (ctx) => {
      expect(getInheritedTagFields(ctx, 'engineering_task').map(f => f.propertyId)).toEqual([DUE])
      expect(getBlockProperties(ctx, FIX).find(p => p.propertyId === PRIORITY)?.isRequired).toBe(false)
      expect(getMissingRequiredProps(ctx, FIX, 'engineering_task')).toEqual([])
    }, source)
  })
})

describe('the tag that brings a field', () => {
  // Its colour is the field's bullet's (TASKS.md, your answers of 2026-10-13).
  const fromTags = (ctx: Ctx, blockId: string) =>
    Object.fromEntries(getBlockProperties(ctx, blockId).map((p): [string, string | null] => [String(p.propertyId), p.fromTag]))

  it('is the block\'s own tag for a field it inherits', async () => {
    await withCtx(async (ctx) => {
      expect(fromTags(ctx, FIX)).toEqual({ [PRIORITY]: 'engineering_task', [DUE]: 'engineering_task', [REPO]: 'engineering_task' })
    })
  })

  it('is the first of the block\'s tags by name, for a field two of its tags bring, as the file writes them', async () => {
    await withCtx(async (ctx) => {
      const first = fromTags(ctx, AREAWORK)
      expect(first).toEqual({ [PRIORITY]: 'task', [DUE]: 'area', [OWNER]: 'area' })
      // The time a tag was added doesn't matter: task, put back last, still comes after area.
      removeTag(ctx, AREAWORK, 'task')
      addTag(ctx, AREAWORK, 'task')
      expect(fromTags(ctx, AREAWORK)).toEqual(first)
      // A rebuild from the files gives every tag one time and the same answer.
      await withCtx(async (again) => { expect(fromTags(again, AREAWORK)).toEqual(first) }, serializeWorkspace(ctx.db))
    })
  })
})

describe('a block\'s fields follow every change', () => {
  it('a field another tag of the block binds stays when one tag comes off', async () => {
    await withCtx(async (ctx) => {
      expect(fieldRows(ctx, AREAWORK)[DUE]).toBe('tag')
      removeTag(ctx, AREAWORK, 'area')
      expect(fieldRows(ctx, AREAWORK)).toEqual({ [PRIORITY]: 'tag', [DUE]: 'tag' })
    })
  })

  it('taking a child tag off takes its inherited fields too', async () => {
    await withCtx(async (ctx) => {
      removeTag(ctx, FIX, 'engineering_task')
      expect(fieldRows(ctx, FIX)).toEqual({})
    })
  })

  it('extending a tag in use reaches its blocks; dropping the link takes the empty fields back', async () => {
    await withCtx(async (ctx) => {
      const r = setTagExtends(ctx, AREA, ['task'])
      expect(r).toMatchObject({ before: [], after: ['task'] })
      // Area work carries #area and #task already; nothing new there.
      expect(fieldRows(ctx, AREAWORK)).toEqual({ [OWNER]: 'tag', [DUE]: 'tag', [PRIORITY]: 'tag' })
      addTag(ctx, PLAIN, 'area')
      expect(fieldRows(ctx, PLAIN)).toEqual({ [OWNER]: 'tag', [DUE]: 'tag', [PRIORITY]: 'tag' })
      const priority = present(getBlockProperties(ctx, PLAIN).find(p => p.propertyId === PRIORITY))
      addPropertyValue(ctx, priority, 'high', null)
      setTagExtends(ctx, AREA, [])
      // The filled field stays, marked as no longer in the schema.
      expect(fieldRows(ctx, PLAIN)).toEqual({ [OWNER]: 'tag', [DUE]: 'tag', [PRIORITY]: 'trashed' })
    })
  })

  it('refuses a cycle, the tag itself, and a name with no tag', async () => {
    await withCtx(async (ctx) => {
      expect(() => setTagExtends(ctx, TASK, ['engineering_task'])).toThrow(/#task can't extend #engineering_task/)
      expect(() => setTagExtends(ctx, TASK, ['task'])).toThrow(/#task can't extend #task/)
      expect(() => setTagExtends(ctx, TASK, ['nothing'])).toThrow(/No tag called "nothing"/)
      expect(getTagExtends(ctx, TASK).parents).toEqual([])
    })
  })
})

describe('templates', () => {
  it('come along the lineage, the parent\'s first, once per source tag', async () => {
    await withCtx(async (ctx) => {
      const { seeded } = addTag(ctx, PLAIN, 'engineering_task')
      expect(contentsOf(ctx, seeded)).toEqual(['Notes', 'Checklist'])
      const marks = ctx.db
        .prepare('SELECT template_tag FROM blocks WHERE id = ?')
        .pluck()
      expect(seeded.map(id => marks.get(id))).toEqual(['task', 'engineering_task'])
      // #task's rows are there already.
      expect(addTag(ctx, PLAIN, 'task').seeded).toEqual([])
    })
  })

  it('a parent\'s Template reaches the blocks of the tags below it', async () => {
    await withCtx(async (ctx) => {
      syncTagTemplate(ctx, 'task', Date.now())
      const copies = ctx.db
        .prepare(
          "SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.template_tag = 'task'",
        )
        .pluck()
        .all(FIX)
      expect(copies).toEqual(['Notes'])
    })
  })

  it('extending a tag in use copies the parent\'s Template onto its blocks', async () => {
    await withCtx(async (ctx) => {
      // Area work carries #task, so it holds #task's Notes once the
      // Template reaches it (a test load broadcasts nothing).
      syncTagTemplate(ctx, 'task', Date.now())
      const { seeded } = setTagExtends(ctx, AREA, ['engineering_task'])
      expect(contentsOf(ctx, seeded)).toEqual(['Checklist'])
    })
  })
})

describe('a child\'s blocks are the parent\'s', () => {
  it('in a search tag clause', async () => {
    await withCtx(async (ctx) => {
      expect(await searchTags(ctx, { kind: 'tag', op: 'has-any', tags: ['task'] })).toEqual([
        'Area work',
        'Both',
        'Fix login',
        'Write docs',
      ])
      expect(await searchTags(ctx, { kind: 'tag', op: 'has-any', tags: ['engineering_task'] })).toEqual([
        'Both',
        'Fix login',
      ])
      expect(await searchTags(ctx, { kind: 'tag', op: 'has-all', tags: ['task', 'area'] })).toEqual(['Area work'])
    })
  })

  it('in "Tagged with this", once each, and in the tag\'s count', async () => {
    await withCtx(async (ctx) => {
      expect(readTaggedWindow(ctx, 'task', 0, 200).rows.map(e => e.block.content).sort()).toEqual([
        'Area work',
        'Both',
        'Fix login',
        'Write docs',
      ])
      expect(batchTaggedCounts(ctx, [TASK, ENG]).get(TASK)).toBe(4)
      expect(batchTaggedCounts(ctx, [TASK, ENG]).get(ENG)).toBe(2)
    })
  })

  it('References lists the tags that extend it', async () => {
    await withCtx(async (ctx) => {
      const refs = getBlockReferences(ctx, TASK, 10, 0, 10, 0, 10, 0, null)
      expect(refs.extendedBy.map(e => e.block.id)).toEqual([ENG])
    })
  })
})

describe('deleting a parent', () => {
  it('takes what the child inherited, leaves it out of the file, and comes back on restore', async () => {
    await withCtx(async (ctx) => {
      expect(getTagUsage(ctx, 'task').extendedByCount).toBe(1)
      deleteTag(ctx, 'task')
      expect(getTagExtends(ctx, ENG).parents).toEqual([])
      expect(fieldRows(ctx, FIX)).toEqual({ [REPO]: 'tag' })
      expect(serializeWorkspace(ctx.db)).not.toContain(':EXTENDS:')
      restoreBlock(ctx, TASK)
      expect(getTagExtends(ctx, ENG).parents).toEqual(['task'])
    })
  })
})

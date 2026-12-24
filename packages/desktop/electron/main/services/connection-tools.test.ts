// What a connection can do (docs/plans/mcp-and-api.md, docs/plans/mcp-guide.md,
// `connection-tools.ts`): its reads answer from Aleph's own, in Aleph's
// words; each write runs as its app, so a node it makes says so, and answers
// with the step a window keeps: its undo puts the workspace back, its redo
// makes the change again.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { calendarLabel, dayBlockId, LIBRARY_BLOCK_ID, present, TAGS_BLOCK_ID } from '@aleph/shared'
import {
  DAY,
  DAY_ROW,
  DETAIL,
  DIRECTOR,
  FIELDS,
  FILM,
  MONTH,
  HOME,
  MENTION,
  PERSON,
  PROJECT,
  SEARCH,
  SHARED,
  SOURCE,
  STEP,
  WRITE,
} from '../../../test-support/writer-workspace.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace, serializeWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import type { Ctx } from './context.js'
import { createBlock } from './block-edits.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { batchPlaceCounts } from './clone-rule.js'
import { applyStepOps, FORMER_TOOL_NAMES, GUIDE, runTool, TOOLS, type ToolAnswer } from './connection-tools.js'
import { getSearchQuery } from './search-queries.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-connection-tools-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ctx = (): Ctx => ({ db, requestOrgSync: () => {} })
const text = (id: string) => db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
const live = (id: string) => db.prepare('SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)').get(id) !== undefined
const parents = (id: string) => db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(id) as string[]
const blocks = () => db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number
const call = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>) => {
  const answer = await runTool(ctx(), 'Claude', name, args)
  // A read answers JSON; most writes answer a line for each op.
  const read = answer.text.startsWith('{') || answer.text.startsWith('[') ? (JSON.parse(answer.text) as T) : (undefined as T)
  return { answer, read }
}

/** The file without its edited times: a field's change, and its undo, each stamp the node holding it. */
const withoutEditedTimes = (file: string) => file.replace(/^:UPDATED: .*\n/gm, '')

/** A step's undo, run as you, and its redo, run as the app. */
const undo = (answer: ToolAnswer) => applyStepOps(ctx(), answer.step?.undo ?? [], null)
const redo = (answer: ToolAnswer) => applyStepOps(ctx(), answer.step?.redo ?? [], 'Claude')

/** The index is what a load of the files it writes builds, the trash file among them. */
const loadsAlike = () => {
  const { text: written, written: reached } = renderWorkspace(db)
  const trash = renderTrash(db, reached).text
  const againDir = mkdtempSync(join(tmpdir(), 'aleph-connection-tools-again-'))
  const again = openDatabase(againDir)
  try {
    loadWorkspace(again, written, { trash })
    expect(serializeWorkspace(again)).toBe(written)
  } finally {
    again.close()
    rmSync(againDir, { recursive: true, force: true })
  }
}

/** The words a model reads, with the spans it quotes (“…” and "…") left out. */
const prose = (s: string) => s.replace(/“[^”]*”/g, '').replace(/"[^"]*"/g, '')
const LEFT_OUT = /\b(blocks?|rows?|fields?|todo|entry|just|really|actually|simply|basically)\b/i

describe('a connection', () => {
  it('lists every tool with a title, what it touches, a description and a schema', () => {
    expect(TOOLS).toHaveLength(22)
    for (const t of TOOLS) {
      expect(t.title).not.toBe('')
      expect(t.description).not.toBe('')
      expect(t.inputSchema['type']).toBe('object')
      expect(t.annotations.openWorldHint).toBe(false)
    }
    expect(TOOLS.filter((t) => t.annotations.readOnlyHint).map((t) => t.name)).toEqual([
      'workspace_guide',
      'search',
      'search_by_meaning',
      'read_node',
      'references',
      'today',
      'tagged',
      'tags_and_properties',
      'property_values',
      'read_search_node',
    ])
    expect(TOOLS.filter((t) => t.annotations.destructiveHint === false).map((t) => t.name)).toEqual(['add_nodes', 'add_search_node'])
  })

  it('speaks Aleph’s words, and names only tools it has', () => {
    const descriptions = (schema: unknown): string[] =>
      schema !== null && typeof schema === 'object'
        ? Object.entries(schema as Record<string, unknown>).flatMap(([k, v]) => (k === 'description' && typeof v === 'string' ? [v] : descriptions(v)))
        : []
    for (const words of [GUIDE, ...TOOLS.flatMap((t) => [t.title, t.description, ...descriptions(t.inputSchema)])]) {
      expect(prose(words), words).not.toMatch(LEFT_OUT)
    }
    const names = new Set(TOOLS.map((t) => t.name))
    for (const named of GUIDE.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) expect(names, named).toContain(named)
    for (const named of ['search', 'references', 'tick', 'untick', 'tagged', 'read_node']) expect(GUIDE).toMatch(new RegExp(`\\b${named}\\b`))
  })

  it('answers the guide to a client that keeps the instructions from its model', async () => {
    const answer = await runTool(ctx(), 'Claude', 'workspace_guide', {})
    expect(answer.text).toBe(GUIDE)
    expect(answer.step).toBeUndefined()
  })

  it('names a day of the Calendar as Aleph shows it, as a place and along a path', async () => {
    const day = present(calendarLabel('day', '2026-09-30 Wednesday'))
    const { read } = await call<{ places: Array<{ parent: { id: string; text: string }; path: string }> }>('references', { id: DAY_ROW })
    const onDay = present(read.places.find((p) => p.parent.id === DAY))
    expect(onDay.parent.text).toBe(day)
    expect(onDay.path).toBe('Calendar › 2026 › September')
    const { read: month } = await call<{ rows: Array<{ id: string; text: string }> }>('read_node', { id: MONTH })
    expect(month.rows.find((r) => r.id === DAY)?.text).toBe(day)
  })

  it('reads a node with its child nodes, and finds it by its words', async () => {
    const { read: page } = await call<{ text: string; rows: Array<{ id: string }> }>('read_node', { id: PROJECT })
    expect(page.text).toBe('Project')
    expect(page.rows.map((r) => r.id)).toContain(STEP)
    const { read: found } = await call<Array<{ id: string }>>('search', { query: 'project' })
    expect(found.map((r) => r.id)).toContain(PROJECT)
  })

  it('makes nodes as the app, and its step takes them away and brings them back', async () => {
    const { answer, read } = await call<{ made: Array<{ id: string }> }>('add_nodes', {
      parent: HOME,
      nodes: [{ text: 'First from Claude' }, { text: 'Second', tags: ['task'] }],
    })
    expect(answer.step?.label).toBe('Claude: 2 nodes under Home')
    const made = db.prepare("SELECT id, origin FROM blocks WHERE content IN ('First from Claude', 'Second') ORDER BY content").all() as Array<{
      id: string
      origin: string
    }>
    expect(read.made.map((m) => m.id).sort()).toEqual(made.map((m) => m.id).sort())
    expect(made.map((m) => m.origin)).toEqual(['mcp Claude', 'mcp Claude'])
    expect(serializeWorkspace(db)).toContain(':ORIGIN: mcp Claude')
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(made.every((m) => !live(m.id))).toBe(true)
    applyStepOps(ctx(), present(answer.step).redo, 'Claude')
    expect(made.every((m) => live(m.id))).toBe(true)
  })

  it('puts nodes on a day by its date, making the day, and refuses a date that is none', async () => {
    const { read: onDay } = await call<{ made: Array<{ id: string }> }>('add_nodes', { parent: '2026-09-30', nodes: [{ text: 'On the last of September' }] })
    expect(parents(present(onDay.made[0]).id)).toEqual([DAY])
    const { read: newDay } = await call<{ parent: { id: string; text: string }; made: Array<{ id: string }> }>('add_nodes', {
      parent: '2026-10-02',
      nodes: [{ text: 'A new day' }],
    })
    expect(newDay.parent).toEqual({ id: dayBlockId(2026, 10, 2), text: 'Friday, 2 October' })
    expect(parents(present(newDay.made[0]).id)).toEqual([dayBlockId(2026, 10, 2)])
    const before = blocks()
    await expect(call('add_nodes', { parent: '2026-02-30', nodes: [{ text: 'Nowhere' }] })).rejects.toThrow(
      '“2026-02-30” is no date in the Calendar: write YYYY-MM-DD.',
    )
    expect(blocks()).toBe(before)
  })

  it('makes a task with properties, a node value and child nodes, all undone and redone as one', async () => {
    const { answer, read } = await call<{ made: Array<{ id: string; text: string }> }>('add_nodes', {
      parent: HOME,
      nodes: [
        {
          text: 'Plan the shoot',
          tags: ['task'],
          task: 'open',
          properties: { status: 'Todo', Director: { node: PERSON } },
          children: [{ text: 'Find a place', children: [{ text: 'Ask about the hall' }] }],
        },
      ],
    })
    expect(read.made.map((m) => m.text)).toEqual(['Plan the shoot', 'Find a place', 'Ask about the hall'])
    const [task, place, hall] = read.made.map((m) => m.id) as [string, string, string]
    expect(parents(place)).toEqual([task])
    expect(parents(hall)).toEqual([place])
    const { read: page } = await call<{ task: string; properties: Record<string, unknown[]> }>('read_node', { id: task })
    expect(page.task).toBe('open')
    expect(page.properties['status']).toEqual(['Todo'])
    expect(page.properties['director']).toEqual([{ node: PERSON, text: 'Ana' }])
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect([task, place, hall].some(live)).toBe(false)
    applyStepOps(ctx(), present(answer.step).redo, 'Claude')
    expect([task, place, hall].every(live)).toBe(true)

    const before = blocks()
    await expect(call('add_nodes', { parent: HOME, nodes: [{ text: 'Urgent', properties: { Priority: 'high' } }] })).rejects.toThrow(
      'no property named “Priority”. tags_and_properties lists the workspace’s properties.',
    )
    expect(blocks()).toBe(before)
  })

  it('tags a node by the tag’s own name, whatever its capitals: no second tag is made', async () => {
    const tagsBefore = db.prepare('SELECT COUNT(*) FROM placements WHERE parent_id = ?').pluck().get(TAGS_BLOCK_ID)
    await call('tag', { id: STEP, tag: 'Task' })
    expect(db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(STEP)).toEqual(['task'])
    expect(db.prepare('SELECT COUNT(*) FROM placements WHERE parent_id = ?').pluck().get(TAGS_BLOCK_ID)).toBe(tagsBefore)
    await call('tag', { id: PROJECT, tag: '#Task' })
    expect(db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(PROJECT)).toEqual(['task'])
  })

  it('reads a task, its properties, the nodes a row mentions, its places, and an empty day without making it', async () => {
    const { read: write } = await call<{ task: string; properties: Record<string, unknown[]> }>('read_node', { id: WRITE })
    expect(write.task).toBe('open')
    expect(write.properties['status']).toEqual(['Todo'])
    const { read: home } = await call<{ rows: Array<{ id: string; mentions?: unknown }> }>('read_node', { id: HOME })
    expect(home.rows.find((r) => r.id === MENTION)?.mentions).toEqual([{ id: PERSON, text: 'Ana' }])
    const { read: detail } = await call<{ places: number }>('read_node', { id: DETAIL })
    expect(detail.places).toBe(2)
    const before = blocks()
    const { read: empty } = await call<{ date: string; rows: unknown[] }>('read_node', { id: '2026-12-01' })
    expect(empty).toEqual({ date: '2026-12-01', text: 'Tuesday, 1 December', rows: [] })
    expect(blocks()).toBe(before)
  })

  it('lists a node’s places, its mentions and the properties holding it', async () => {
    const { read: detail } = await call<{ places: Array<{ parent: { id: string } }> }>('references', { id: DETAIL })
    expect(detail.places.map((p) => p.parent.id).sort()).toEqual([HOME, STEP].sort())
    const { read: person } = await call<{ mentions: Array<{ id: string }>; values: Array<{ property: string; holder: { id: string } }> }>('references', {
      id: PERSON,
    })
    expect(person.mentions.map((m) => m.id)).toContain(MENTION)
    expect(person.values).toContainEqual(expect.objectContaining({ property: 'director', holder: expect.objectContaining({ id: FILM }) }))
  })

  it('counts a node whose whole text is one link as a place of the linked node, as the guide says', async () => {
    const before = present(batchPlaceCounts(ctx(), [SHARED]).get(SHARED)).places
    const { read } = await call<{ made: Array<{ id: string }> }>('add_nodes', { parent: HOME, nodes: [{ text: `[[id:${SHARED}][A shared node]]` }] })
    expect(present(batchPlaceCounts(ctx(), [SHARED]).get(SHARED)).places).toBe(before + 1)
    const { read: refs } = await call<{ mentions: Array<{ id: string }> }>('references', { id: SHARED })
    expect(refs.mentions.map((m) => m.id)).toContain(present(read.made[0]).id)
  })

  it('makes a node whose whole text is one link to a node in another place a place of that node, undone as one', async () => {
    const before = blocks()
    const { answer, read } = await call<{ made: Array<{ id: string; newPlace?: boolean }> }>('add_nodes', {
      parent: PROJECT,
      nodes: [{ text: `[[id:${PERSON}][Ana]]` }],
    })
    expect(read.made).toEqual([{ id: PERSON, text: 'Ana', newPlace: true }])
    expect(parents(PERSON)).toContain(PROJECT)
    expect(db.prepare('SELECT is_reference FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PERSON, PROJECT)).toBe(1)
    expect(blocks()).toBe(before)
    // The index after the write is what a load of its files builds.
    loadsAlike()
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(parents(PERSON)).not.toContain(PROJECT)
    expect(blocks()).toBe(before)
    // Its redo makes the place again, and no node holding the link (#83);
    // undone and redone again, the same.
    for (let round = 0; round < 2; round++) {
      redo(answer)
      expect(db.prepare('SELECT is_reference FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PERSON, PROJECT)).toBe(1)
      expect(blocks()).toBe(before)
      loadsAlike()
      undo(answer)
      expect(parents(PERSON)).not.toContain(PROJECT)
      expect(blocks()).toBe(before)
    }
  })

  it('makes a child node whose whole text is one link to a node in another place a place of that node at once, as at the top (#82)', async () => {
    const before = blocks()
    const { answer, read } = await call<{ made: Array<{ id: string; text: string; newPlace?: boolean }> }>('add_nodes', {
      parent: PROJECT,
      nodes: [{ text: 'A meeting', children: [{ text: `[[id:${PERSON}][Ana]]` }, { text: 'Notes from it' }] }],
    })
    const meeting = present(read.made[0]).id
    expect(read.made.map((m) => m.text)).toEqual(['A meeting', 'Ana', 'Notes from it'])
    expect(read.made[1]).toEqual({ id: PERSON, text: 'Ana', newPlace: true })
    expect(parents(PERSON)).toContain(meeting)
    expect(db.prepare('SELECT is_reference FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PERSON, meeting)).toBe(1)
    // The meeting and its note: no node holding the link.
    expect(blocks()).toBe(before + 2)
    // The index after the write is what a load of its files builds.
    loadsAlike()
    // Its undo takes the meeting away whole: its place of Ana first, and nothing left in the Trash.
    undo(answer)
    expect(live(meeting)).toBe(false)
    expect(db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(meeting)).toBeUndefined()
    expect(parents(PERSON)).not.toContain(meeting)
    expect(blocks()).toBe(before)
    // Its redo brings the meeting back with its place of Ana first under it (#83).
    redo(answer)
    expect(live(meeting)).toBe(true)
    const under = db.prepare('SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position').pluck().all(meeting)
    expect(under).toEqual([PERSON, present(read.made[2]).id])
    expect(blocks()).toBe(before + 2)
    loadsAlike()
    undo(answer)
    expect(blocks()).toBe(before)
    expect(parents(PERSON)).not.toContain(meeting)
  })

  it('keeps a node whose whole text is one link to a node in no other place a node holding the link', async () => {
    db.prepare('DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(SHARED, HOME)
    const { read } = await call<{ made: Array<{ id: string }> }>('add_nodes', { parent: PROJECT, nodes: [{ text: `[[id:${SHARED}][A shared node]]` }] })
    expect(present(read.made[0]).id).not.toBe(SHARED)
    expect(text(present(read.made[0]).id)).toBe(`[[id:${SHARED}][A shared node]]`)
    expect(parents(present(read.made[0]).id)).toEqual([PROJECT])
  })

  // Backlog #1914: a node edit_node gives one link lands as the blur makes it (a connection is your own hand),
  // where it stayed a node holding the link until a rebuild.
  it('makes a node edit_node gives one link to a node in another place a place of that node, undone and redone as one', async () => {
    const { read } = await call<{ made: Array<{ id: string }> }>('add_nodes', { parent: PROJECT, nodes: [{ text: 'Someone to call' }] })
    const row = present(read.made[0]).id
    // The undo's text runs as you, and marks the node edited by you, as the undo of any edit does.
    const asBefore = (file: string) => withoutEditedTimes(file).replace(/^:ORIGIN: .*\n/gm, '')
    const files = asBefore(serializeWorkspace(db))
    const before = blocks()
    const reference = () => db.prepare('SELECT is_reference FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PERSON, PROJECT)
    const { answer } = await call('edit_node', { id: row, text: `[[id:${PERSON}][Ana]]` })
    // Ana's place, made with @, where the node stood, and no node holding the link.
    expect(reference()).toBe(1)
    expect(text(row)).toBeUndefined()
    expect(blocks()).toBe(before - 1)
    loadsAlike()
    for (let round = 0; round < 2; round++) {
      // Its undo takes the place away and leaves the node as it was, where it was.
      undo(answer)
      expect(parents(PERSON)).not.toContain(PROJECT)
      expect(text(row)).toBe('Someone to call')
      expect(asBefore(serializeWorkspace(db))).toBe(files)
      // Its redo makes the place again.
      redo(answer)
      expect(reference()).toBe(1)
      expect(text(row)).toBeUndefined()
      loadsAlike()
    }
  })

  it('makes a node edit_node gives one link a place of that node as the blur does when another node links to it, the node going to the Trash until the undo', async () => {
    const { read } = await call<{ made: Array<{ id: string }> }>('add_nodes', { parent: PROJECT, nodes: [{ text: 'Someone to call' }] })
    const row = present(read.made[0]).id
    await call('add_nodes', { parent: HOME, nodes: [{ text: `Ask [[id:${row}][Someone to call]] about lunch` }] })
    const { answer } = await call('edit_node', { id: row, text: `[[id:${PERSON}][Ana]]` })
    // The link to it keeps it: the blur sends it to the Trash, where it goes for good otherwise. The trash
    // file holds it, so a load keeps it there (backlog #1948).
    expect(parents(PERSON)).toContain(PROJECT)
    expect(live(row)).toBe(false)
    loadsAlike()
    undo(answer)
    expect(parents(PERSON)).not.toContain(PROJECT)
    expect(live(row)).toBe(true)
    expect(text(row)).toBe('Someone to call')
    expect(parents(row)).toEqual([PROJECT])
    loadsAlike()
    redo(answer)
    expect(parents(PERSON)).toContain(PROJECT)
    expect(live(row)).toBe(false)
    loadsAlike()
  })

  it('binds a property to a tag when add_nodes puts a link to its definition in the tag’s Fields, as the blur does, undone as one', async () => {
    const fieldsOfTask = async () =>
      (await call<{ tags: Array<{ name: string; properties?: string[] }> }>('tags_and_properties', {})).read.tags.find((t) => t.name === 'task')?.properties
    const { answer, read } = await call<{ made: Array<{ id: string; text: string; newPlace?: boolean }> }>('add_nodes', {
      parent: FIELDS,
      nodes: [{ text: `[[id:${DIRECTOR}][director]]` }],
    })
    expect(read.made).toEqual([{ id: DIRECTOR, text: 'director', newPlace: true }])
    expect(await fieldsOfTask()).toEqual(['status', 'director'])
    loadsAlike()
    undo(answer)
    expect(await fieldsOfTask()).toEqual(['status'])
    redo(answer)
    expect(await fieldsOfTask()).toEqual(['status', 'director'])
  })

  it('lists the tags and the properties, with what each gives', async () => {
    const { read } = await call<{
      tags: Array<{ name: string; properties?: string[]; extends?: string[] }>
      properties: Array<{ name: string; values: string; several: boolean; options?: string[] }>
    }>('tags_and_properties', {})
    expect(read.tags.find((t) => t.name === 'task')?.properties).toEqual(['status'])
    expect(read.tags.find((t) => t.name === 'note')?.extends).toEqual(['task'])
    expect(read.properties.find((p) => p.name === 'status')).toEqual({ name: 'status', values: 'text', several: false, options: ['Todo', 'Done'] })
    expect(read.properties.find((p) => p.name === 'director')?.values).toBe('text')
  })

  // Ad hoc keys (docs/plans/ad-hoc-keys.md, backlog #3): a key a node holds that no property defines is listed,
  // and a search finds it by name; a property given to a node by none of its tags lists the node under held.
  it('lists the keys no property defines, and a search node finds a node by one', async () => {
    loadWorkspace(db, SOURCE.replace(`:ID: ${PROJECT}\n`, `:ID: ${PROJECT}\n:mood: calm\n`))
    const { read: listed } = await call<{ keys?: string[] }>('tags_and_properties', {})
    expect(listed.keys).toEqual(['mood'])
    const { read } = await call<{ rows: Array<{ id: string }> }>('add_search_node', {
      parent: HOME,
      title: 'Calm ones',
      query: { kind: 'property', key: 'mood', op: 'eq', values: ['calm'] },
    })
    expect(read.rows.map((r) => r.id)).toEqual([PROJECT])
  })

  it('answers the nodes holding a property that none of their tags gives them', async () => {
    await call('set_property', { id: PROJECT, property: 'Director', node: PERSON })
    const { read } = await call<{ held?: Array<{ id: string }> }>('references', { id: DIRECTOR })
    expect(read.held?.map((r) => r.id)).toContain(PROJECT)
  })

  it('makes a Text property set_property names that none has, taking in the key nodes hold under it, all undone and redone', async () => {
    loadWorkspace(db, SOURCE.replace(`:ID: ${PROJECT}\n`, `:ID: ${PROJECT}\n:mood: calm\n`))
    const mood = async () => {
      const { properties } = (await call<{ properties: Record<string, unknown[]> }>('read_node', { id: PROJECT })).read
      return Object.entries(properties).flatMap(([key, values]) => (key.toLowerCase() === 'mood' ? values : []))
    }
    const { answer } = await call('set_property', { id: PROJECT, property: 'Mood', value: 'bright' })
    const { read } = await call<{ properties: Array<{ name: string; several: boolean }>; keys?: string[] }>('tags_and_properties', {})
    expect(read.properties).toContainEqual(expect.objectContaining({ name: 'Mood', several: true }))
    expect(read.keys ?? []).toEqual([])
    expect(await mood()).toEqual(['calm', 'bright'])
    loadsAlike()
    undo(answer)
    expect(await mood()).toEqual(['calm'])
    redo(answer)
    expect(await mood()).toEqual(['calm', 'bright'])
    await expect(call('clear_property', { id: PROJECT, property: 'Tone' })).rejects.toThrow('no property named “Tone”')
    await expect(call('set_property', { id: PROJECT, property: ' ', value: 'x' })).rejects.toThrow('property is needed.')
  })

  it('names a property whose values are nodes a node property, whatever its type', async () => {
    updatePropertyDefinition(ctx(), DIRECTOR, { valuesMode: 'nodes' })
    const { read } = await call<{ properties: Array<{ name: string; values: string }> }>('tags_and_properties', {})
    expect(read.properties.find((p) => p.name === 'director')?.values).toBe('node')
  })

  it('makes a search node, lists what it finds, and its step takes it away and brings it back', async () => {
    const { answer, read } = await call<{ id: string; total: number; rows: Array<{ id: string }> }>('add_search_node', {
      parent: HOME,
      title: 'Open tasks of mine',
      query: {
        kind: 'all',
        children: [
          { kind: 'tag', tags: ['#Task'] },
          { kind: 'task', state: 'open' },
        ],
      },
    })
    expect(answer.step?.label).toBe('Claude: search node “Open tasks of mine” under Home')
    expect(db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck().get(read.id)).toBe('search')
    const stored = JSON.parse(db.prepare('SELECT query_json FROM block_search_queries WHERE block_id = ?').pluck().get(read.id) as string)
    expect(stored).toEqual({
      filter: {
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-any', tags: ['task'] },
          { kind: 'task', state: 'todo' },
        ],
      },
    })
    expect(read.rows.map((r) => r.id)).toEqual([WRITE])
    expect(read.total).toBe(1)
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(db.prepare('SELECT 1 FROM block_search_queries WHERE block_id = ?').get(read.id)).toBeUndefined()
    applyStepOps(ctx(), present(answer.step).redo, 'Claude')
    expect(getSearchQuery(ctx(), read.id)).toEqual(stored)

    const before = blocks()
    await expect(call('add_search_node', { parent: HOME, query: { kind: 'property', key: 'Priority', op: 'eq', values: ['high'] } })).rejects.toThrow(
      'no property named “Priority”',
    )
    expect(blocks()).toBe(before)
  })

  it('reads a search node by pages', async () => {
    await call('add_nodes', {
      parent: HOME,
      nodes: [
        { text: 'One', tags: ['film'] },
        { text: 'Two', tags: ['film'] },
        { text: 'Three', tags: ['film'] },
      ],
    })
    const { read: made } = await call<{ id: string }>('add_search_node', { parent: HOME, query: { kind: 'tag', tags: ['film'] } })
    const { read: first } = await call<{ total: number; more: boolean; rows: unknown[] }>('read_search_node', { id: made.id, limit: 2 })
    expect([first.total, first.more, first.rows.length]).toEqual([3, true, 2])
    const { read: last } = await call<{ more: boolean; rows: unknown[] }>('read_search_node', { id: made.id, offset: 2 })
    expect([last.more, last.rows.length]).toEqual([false, 1])
  })

  it('edits a search, its undo putting the old one back, and refuses a node that is no search node', async () => {
    const { answer } = await call('edit_search_node', { id: SEARCH, query: { kind: 'task', state: 'any' } })
    expect(getSearchQuery(ctx(), SEARCH)).toEqual({ filter: { kind: 'task', state: 'any' } })
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(getSearchQuery(ctx(), SEARCH)).toEqual({ filter: { kind: 'relation', relation: 'descendant-of', target: PROJECT } })
    await expect(call('edit_search_node', { id: PROJECT, query: { kind: 'task', state: 'any' } })).rejects.toThrow('is no search node')
  })

  it('edits a node of yours, marking it, and its undo puts your text back', async () => {
    const { answer } = await call('edit_node', { id: STEP, text: 'A step, said better' })
    expect(text(STEP)).toBe('A step, said better')
    expect(db.prepare('SELECT changed_by FROM blocks WHERE id = ?').pluck().get(STEP)).toBe('Claude')
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(text(STEP)).toBe('A step')
  })

  it('ticks, moves and deletes, each undone exactly', async () => {
    const { answer: tick } = await call('tick', { id: STEP })
    expect(db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(STEP)).toBe('done')
    applyStepOps(ctx(), present(tick.step).undo, null)
    expect(db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(STEP)).toBeNull()
    const { answer: move } = await call('move_node', { id: STEP, to: HOME })
    expect(parents(STEP)).toContain(HOME)
    applyStepOps(ctx(), present(move.step).undo, null)
    expect(parents(STEP)).toEqual([PROJECT])
    const { answer: trash } = await call('delete_node', { id: STEP })
    expect(live(STEP)).toBe(false)
    applyStepOps(ctx(), present(trash.step).undo, null)
    expect(live(STEP)).toBe(true)
  })

  it('sets a property and clears it, each undone to the values it had and redone (test audit MA9)', async () => {
    const values = async (id: string, property: string) =>
      (await call<{ properties: Record<string, unknown[]> }>('read_node', { id })).read.properties[property]
    const { answer: set } = await call('set_property', { id: WRITE, property: 'status', value: 'Done' })
    expect(set.step?.label).toBe('Claude: status of Write the thing')
    expect(await values(WRITE, 'status')).toEqual(['Done'])
    undo(set)
    expect(await values(WRITE, 'status')).toEqual(['Todo'])
    redo(set)
    expect(await values(WRITE, 'status')).toEqual(['Done'])

    // The #task's status stays on it, with no value.
    const { answer: cleared } = await call('clear_property', { id: WRITE, property: 'status' })
    expect(await values(WRITE, 'status')).toEqual([])
    undo(cleared)
    expect(await values(WRITE, 'status')).toEqual(['Done'])
    redo(cleared)
    expect(await values(WRITE, 'status')).toEqual([])

    // A value written as its own line comes back as it was, in the file too.
    const file = withoutEditedTimes(serializeWorkspace(db))
    const { answer: unset } = await call('clear_property', { id: FILM, property: 'director' })
    expect(await values(FILM, 'director')).toEqual([])
    undo(unset)
    expect(await values(FILM, 'director')).toEqual(['Directed by Ana'])
    expect(withoutEditedTimes(serializeWorkspace(db))).toBe(file)
  })

  it("sets a node as a property's value, and refuses a value that is none of its options", async () => {
    const values = async (id: string, property: string) =>
      (await call<{ properties: Record<string, unknown[]> }>('read_node', { id })).read.properties[property]
    const file = withoutEditedTimes(serializeWorkspace(db))
    const { answer } = await call('set_property', { id: PROJECT, property: 'Director', node: PERSON })
    expect(await values(PROJECT, 'director')).toEqual([{ node: PERSON, text: 'Ana' }])
    expect(serializeWorkspace(db)).not.toBe(file)
    undo(answer)
    expect(withoutEditedTimes(serializeWorkspace(db))).toBe(file)
    await expect(call('set_property', { id: WRITE, property: 'status', value: 'Later' })).rejects.toThrow('“Later” is none of status’s options: Todo, Done.')
    await expect(call('set_property', { id: WRITE, property: 'status' })).rejects.toThrow('value or node is needed.')
    expect(await values(WRITE, 'status')).toEqual(['Todo'])
  })

  it('deletes an empty node for good, and its undo makes it again', async () => {
    const { block } = createBlock(ctx(), '', null, HOME, 'zz')
    const { answer } = await call('delete_node', { id: block.id })
    expect(live(block.id)).toBe(false)
    expect(db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(block.id)).toBeUndefined()
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(live(block.id)).toBe(true)
  })

  it('moves a node in two places from the place named', async () => {
    await expect(call('move_node', { id: DETAIL, to: PROJECT })).rejects.toThrow('name one with "from"')
    const { answer } = await call('move_node', { id: DETAIL, to: PROJECT, from: STEP })
    // Its Library entry aside, which filing keeps for a node in two places.
    const outside = () =>
      parents(DETAIL)
        .filter((p) => p !== LIBRARY_BLOCK_ID)
        .sort()
    expect(outside()).toEqual([HOME, PROJECT].sort())
    applyStepOps(ctx(), present(answer.step).undo, null)
    expect(outside()).toEqual([HOME, STEP].sort())
  })

  it('answers an unknown tool with the current tools, and a former name with its replacement', async () => {
    const names = TOOLS.map((t) => t.name)
    await expect(call('drop_tables', {})).rejects.toThrow(`no tool named “drop_tables”. The tools are ${names.join(', ')}.`)
    await expect(call('add_rows', {})).rejects.toThrow(`no tool named “add_rows”. add_nodes replaced it. The tools are ${names.join(', ')}.`)
    for (const [old, now] of Object.entries(FORMER_TOOL_NAMES)) {
      expect(names).toContain(now)
      expect(names).not.toContain(old)
    }
  })

  it('refuses a tool it has not, and a write missing what it needs', async () => {
    await expect(call('drop_tables', {})).rejects.toThrow('no tool named “drop_tables”.')
    await expect(call('add_nodes', { parent: HOME, nodes: [] })).rejects.toThrow('nodes is needed.')
    await expect(call('read_node', { id: 'fd0' })).rejects.toThrow('“fd0” is too short for an id: give 8 characters or more.')
    await expect(call('read_node', { id: 'fd000000' })).rejects.toThrow('more than one node has an id starting “fd000000”: give more of it.')
    await expect(call('read_node', { id: 'ab000000' })).rejects.toThrow('no node has an id starting “ab000000”.')
  })
})

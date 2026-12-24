// A search node's search in plain words (backlog #1826): one sentence for
// each kind of condition, the first task or kind clause naming what is
// listed, and the words for a search with none or one that can't be read.

import { describe, expect, it } from 'vitest'
import { SEARCH_LINE_EMPTY, SEARCH_LINE_UNREADABLE, searchLine } from './search-line.js'
import type { FilterNode } from './types/search.js'

const NAMES: Record<string, string> = { n1: 'Reading list', n2: 'Porto' }
const names = { node: (id: string) => NAMES[id] ?? null }
const line = (filter: FilterNode | null) => searchLine({ filter }, names)

describe('a search in plain words', () => {
  it('says what a tag clause looks for', () => {
    expect(line({ kind: 'tag', op: 'has-any', tags: ['idea'] })).toBe('Lists the nodes tagged #idea.')
    expect(line({ kind: 'tag', op: 'has-any', tags: ['idea', 'book'] })).toBe('Lists the nodes tagged #idea or #book.')
    expect(line({ kind: 'tag', op: 'has-all', tags: ['idea', 'book'] })).toBe('Lists the nodes tagged #idea and #book.')
    expect(line({ kind: 'tag', op: 'exists' })).toBe('Lists the nodes with a tag.')
    expect(line({ kind: 'tag', op: 'not-exists' })).toBe('Lists the nodes with no tag.')
    expect(line({ kind: 'not', child: { kind: 'tag', op: 'has-any', tags: ['idea', 'book'] } })).toBe('Lists the nodes tagged neither #idea nor #book.')
    expect(line({ kind: 'not', child: { kind: 'tag', op: 'has-any', tags: ['idea'] } })).toBe('Lists the nodes not tagged #idea.')
  })

  it('names what a task or kind clause lists, and qualifies it with the rest', () => {
    expect(line({ kind: 'task', state: 'todo' })).toBe('Lists the open tasks.')
    expect(
      line({
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-any', tags: ['errand'] },
          { kind: 'task', state: 'todo' },
          { kind: 'time', field: 'edited', op: 'within', days: 7 },
        ],
      }),
    ).toBe('Lists the open tasks tagged #errand and edited in the last 7 days.')
    expect(
      line({
        kind: 'all',
        children: [
          { kind: 'block-kind', is: 'code' },
          { kind: 'text', text: 'deploy' },
        ],
      }),
    ).toBe('Lists the code blocks containing “deploy”.')
    expect(line({ kind: 'not', child: { kind: 'task', state: 'done' } })).toBe('Lists the nodes that aren’t done tasks.')
  })

  it('joins the clauses of Any with “or”', () => {
    expect(
      line({
        kind: 'any',
        children: [
          { kind: 'task', state: 'todo' },
          { kind: 'text', text: 'plan', exact: true },
        ],
      }),
    ).toBe('Lists the nodes that are open tasks or containing exactly “plan”.')
  })

  it('names the node a relation clause takes', () => {
    expect(line({ kind: 'relation', relation: 'child-of', target: 'n1' })).toBe('Lists the nodes that are children of “Reading list”.')
    expect(line({ kind: 'relation', relation: 'descendant-of', target: 'this' })).toBe('Lists the nodes that are descendants of this node.')
    expect(line({ kind: 'relation', relation: 'links-to', target: 'this-parent' })).toBe('Lists the nodes that link to this node’s parent.')
    expect(line({ kind: 'not', child: { kind: 'relation', relation: 'references', target: 'n1' } })).toBe(
      'Lists the nodes that don’t reference “Reading list”.',
    )
    expect(line({ kind: 'relation', relation: 'part-of', target: 'n2', depth: 1 })).toBe('Lists the nodes directly part of “Porto”.')
    expect(line({ kind: 'relation', relation: 'made-at', target: 'n2' })).toBe('Lists the nodes made at “Porto”.')
    expect(line({ kind: 'relation', relation: 'linked-from', target: 'gone' })).toBe('Lists the nodes linked from a node that’s gone.')
  })

  it('says a property clause with its values', () => {
    const num = (raw: string) => ({ type: 'number' as const, raw })
    expect(line({ kind: 'property', key: 'rating', op: 'gte', values: [num('4')] })).toBe('Lists the nodes whose rating is at least 4.')
    expect(
      line({
        kind: 'property',
        key: 'status',
        op: 'has-any',
        values: [
          { type: 'free', raw: 'Doing' },
          { type: 'free', raw: 'Next' },
        ],
      }),
    ).toBe('Lists the nodes whose status is “Doing” or “Next”.')
    expect(line({ kind: 'property', key: 'status', op: 'neq', values: [{ type: 'free', raw: 'Done' }] })).toBe('Lists the nodes whose status isn’t “Done”.')
    expect(line({ kind: 'property', key: 'due', op: 'lt', values: [{ type: 'date', raw: '', dateConstant: 'today' }] })).toBe(
      'Lists the nodes whose due is before today.',
    )
    expect(line({ kind: 'property', key: 'due', op: 'eq', values: [{ type: 'date', raw: '2020-03-04' }] })).toBe(
      'Lists the nodes whose due is Wednesday, 4 March 2020.',
    )
    expect(line({ kind: 'property', key: 'met_at', op: 'eq', values: [{ type: 'free', raw: 'Porto', refBlockId: 'n2' }] })).toBe(
      'Lists the nodes whose met at is “Porto”.',
    )
    expect(line({ kind: 'property', key: 'due', op: 'exists', values: [] })).toBe('Lists the nodes whose due is filled in.')
    expect(line({ kind: 'property', key: 'due', op: 'not-exists', values: [] })).toBe('Lists the nodes whose due is empty.')
  })

  it('says the other clauses', () => {
    expect(line({ kind: 'meaning', text: 'slow mornings' })).toBe('Lists the nodes close in meaning to “slow mornings”.')
    expect(line({ kind: 'shape', shape: 'children' })).toBe('Lists the nodes with children.')
    expect(line({ kind: 'not', child: { kind: 'shape', shape: 'multi-placed' } })).toBe('Lists the nodes in one place.')
    expect(line({ kind: 'origin', from: 'app', edited: 'no' })).toBe('Lists the nodes added by an app and never edited by you.')
    expect(line({ kind: 'not', child: { kind: 'origin', from: 'elsewhere' } })).toBe('Lists the nodes typed in Aleph.')
    expect(line({ kind: 'time', field: 'created', op: 'on', date: 'today' })).toBe('Lists the nodes created today.')
    expect(line({ kind: 'time', field: 'done', op: 'within', days: 1 })).toBe('Lists the nodes done in the last 1 day.')
    expect(line({ kind: 'time', field: 'created', op: 'on', date: 'this-day' })).toBe('Lists the nodes created this day.')
    expect(line({ kind: 'time', field: 'edited', op: 'after', date: '2020-01-06T14:00' })).toBe('Lists the nodes edited after Monday, 6 January 2020 at 14:00.')
  })

  it('says when there is nothing to look for, or the search can’t be read', () => {
    expect(line(null)).toBe(SEARCH_LINE_EMPTY)
    expect(line({ kind: 'all', children: [] })).toBe(SEARCH_LINE_EMPTY)
    expect(searchLine(null, names)).toBe(SEARCH_LINE_EMPTY)
    expect(searchLine({ filter: null, unreadable: true }, names)).toBe(SEARCH_LINE_UNREADABLE)
  })
})

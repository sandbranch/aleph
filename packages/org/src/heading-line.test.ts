import { describe, expect, it } from 'vitest'
import { present, type TaskState } from '@aleph/shared'
import { headingAsLoaded, headingLine, readHeadingLine } from './heading-line.js'
import { parse } from './parse.js'

describe('a heading as a load reads it back', () => {
  it('keeps a text its line holds, with its box and tags', () => {
    expect(headingAsLoaded('Trip with [[id:a][Ana]]', 'todo', ['trip', 'pessoa'])).toEqual({ content: 'Trip with [[id:a][Ana]]', task: 'todo', tags: ['trip', 'pessoa'] })
  })

  it('loses first spaces, reads a leading keyword as a box and a closing colon run as tags, as a load of the file does', () => {
    expect(headingAsLoaded('  lead', null, []).content).toBe('lead')
    expect(headingAsLoaded('TODO later', null, [])).toEqual({ content: 'later', task: 'todo', tags: [] })
    expect(headingAsLoaded('ratio :a:', null, []).tags).toEqual(['a'])
    expect(headingAsLoaded('[[id:a][Ana]]  ', null, []).content).toBe('[[id:a][Ana]]')
  })

  it('reads as the parser reads the heading the writer writes', () => {
    const cases: Array<[string, TaskState | null, string[]]> = [['  lead', null, []], ['TODO later', null, []], ['see :x:', 'done', ['y']], ['plain', 'todo', ['t']]]
    for (const [content, task, tags] of cases) {
      const line = `* ${task === 'todo' ? 'TODO ' : task === 'done' ? 'DONE ' : ''}${content}${tags.length > 0 ? `  :${tags.join(':')}:` : ''}\n`
      const read = present(parse(line, 'UTC')[0])
      expect({ content: read.content, task: read.task, tags: read.tags }).toEqual(headingAsLoaded(content, task, tags))
    }
  })
})

describe('a text that starts with a space (#1690)', () => {
  it('is written as a load reads it, so a file holds the same row after a load', () => {
    expect(headingLine(' sad', null, undefined)).toBe(' sad')
    expect(readHeadingLine(headingLine(' sad', null, undefined)).content).toBe('sad')
    expect(headingLine('   ', null, undefined)).toBe(' ')
  })
})

describe('a text that ends in a space (#1739)', () => {
  it('is written without it, so the line reads back as the row after a load', () => {
    expect(headingLine('Daily sync  ', null, ['standup'])).toBe(' Daily sync  :standup:')
    expect(headingLine('Daily sync ', 'todo', undefined)).toBe(' TODO Daily sync')
    expect(headingLine('  ', 'todo', undefined)).toBe(' TODO ')
  })

  it('reads the same with its tags at the column Emacs puts them', () => {
    expect(readHeadingLine(` TODO Daily sync${' '.repeat(47)}:standup:`)).toEqual({ content: 'Daily sync', task: 'todo', tags: ['standup'] })
    expect(readHeadingLine(` DONE  [[id:a][Ana]]${' '.repeat(40)}:pessoa:`)).toEqual({ content: '[[id:a][Ana]]', task: 'done', tags: ['pessoa'] })
  })
})

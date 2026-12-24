import { describe, expect, it } from 'vitest'
import { CODE_LANGUAGES } from '@aleph/shared'
import { detectLanguage } from '@aleph/shared/code-detect'
import { codeTokens } from './code-highlight.js'

const slice = (code: string, id: string) => codeTokens(code, id).map((t) => [code.slice(t.start, t.end), t.color])

describe('colouring code (C3)', () => {
  it("finds tokens at the code's own offsets, entities and all", () => {
    const code = 'def greet(name):\n    return f"<{name}> & \'hi\'"  # say it'
    expect(slice(code, 'python')).toEqual([
      ['def', 'keyword'],
      ['greet', 'title'],
      ['name', 'attr'],
      ['return', 'keyword'],
      ['f"<', 'string'],
      ['{name}', 'meta'],
      [`> & 'hi'"`, 'string'],
      ['# say it', 'comment'],
    ])
  })

  it('reads the innermost scope, and folds the rest into eight colours', () => {
    const tokens = slice('const n: number = 42 // x', 'typescript')
    expect(tokens).toContainEqual(['const', 'keyword'])
    expect(tokens).toContainEqual(['number', 'type'])
    expect(tokens).toContainEqual(['42', 'number'])
    expect(tokens).toContainEqual(['// x', 'comment'])
  })

  it('colours nothing in a language the app lacks', () => {
    expect(codeTokens('main = putStrLn "hi"', 'haskell')).toEqual([])
    expect(codeTokens('x', null)).toEqual([])
  })

  it('every bundled grammar runs over its own sample', () => {
    for (const lang of CODE_LANGUAGES) {
      const code = 'x = "a" # 1\n<b>// c</b>'
      for (const t of codeTokens(code, lang.id)) expect(t.end).toBeLessThanOrEqual(code.length)
    }
  })

  it('detects a language only with confidence', () => {
    expect(detectLanguage('def greet(name):\n    return f"hello, {name}"\n\nprint(greet("x"))')).toBe('python')
    expect(detectLanguage('SELECT id, name FROM users WHERE id = 1 ORDER BY name;')).toBe('sql')
    expect(detectLanguage('const x = await fetch(url)\nconsole.log(x.json())')).toBe('javascript')
    expect(detectLanguage('this is just some text that is not code at all')).toBeNull()
    expect(detectLanguage('hi')).toBeNull()
  })
})

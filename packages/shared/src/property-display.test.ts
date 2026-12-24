import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatPropertyName } from './property-display.js'

const fixture = JSON.parse(readFileSync(new URL('../fixtures/property-display.json', import.meta.url), 'utf8')) as {
  names: Array<{ key: string; shown: string }>
}

describe('a property name as it is shown (the phone reads the same cases)', () => {
  for (const { key, shown } of fixture.names) {
    it(`shows "${key}" as "${shown}"`, () => {
      expect(formatPropertyName(key)).toBe(shown)
    })
  }
})

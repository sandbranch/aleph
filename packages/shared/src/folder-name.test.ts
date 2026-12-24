import { describe, expect, it } from 'vitest'
import { folderNameFor } from './folder-name.js'

describe('folderNameFor', () => {
  it('keeps a plain name as it is, and trims it', () => {
    expect(folderNameFor('Studio')).toBe('Studio')
    expect(folderNameFor('  Studio notes  ')).toBe('Studio notes')
  })

  it.each(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])('turns %s, which Windows refuses, into a dash', (ch) => {
    expect(folderNameFor(`Work ${ch} 2026`)).toBe('Work - 2026')
  })

  it('gives "Work: 2026/27" a dash for each refused character', () => {
    expect(folderNameFor('Work: 2026/27')).toBe('Work- 2026-27')
  })

  it('turns a control character into a dash', () => {
    expect(folderNameFor('Line\none')).toBe('Line-one')
    expect(folderNameFor('Tab\tone')).toBe('Tab-one')
  })

  it('drops a dot first or last and a space last', () => {
    expect(folderNameFor('.Studio')).toBe('Studio')
    expect(folderNameFor('Studio.')).toBe('Studio')
    expect(folderNameFor('Studio. . ')).toBe('Studio')
    expect(folderNameFor('Studio   ')).toBe('Studio')
    expect(folderNameFor('Studio.notes')).toBe('Studio.notes')
  })

  it('gives a device name a dash after it, whatever its case and extension', () => {
    expect(folderNameFor('CON')).toBe('CON-')
    expect(folderNameFor('nul')).toBe('nul-')
    expect(folderNameFor('Com1')).toBe('Com1-')
    expect(folderNameFor('LPT9.txt')).toBe('LPT9-.txt')
    expect(folderNameFor('Console')).toBe('Console')
  })

  it('is null when nothing is left', () => {
    expect(folderNameFor('')).toBeNull()
    expect(folderNameFor('   ')).toBeNull()
    expect(folderNameFor('...')).toBeNull()
    expect(folderNameFor('. . .')).toBeNull()
    expect(folderNameFor('///')).toBeNull()
  })

  it('keeps an emoji, alone or beside text', () => {
    expect(folderNameFor('🌱')).toBe('🌱')
    expect(folderNameFor('🌱 Garden: 2026')).toBe('🌱 Garden- 2026')
  })

  it('gives accents in either Unicode form the same folder, composed', () => {
    const composed = 'Caf\u00e9 notes'
    const decomposed = 'Cafe\u0301 notes'
    expect(folderNameFor(decomposed)).toBe(composed)
    expect(folderNameFor(composed)).toBe(composed)
  })

  it('cuts a name of 300 characters to a length systems allow, never inside a character', () => {
    const long = folderNameFor('a'.repeat(300))
    expect(long).toBe('a'.repeat(200))
    const emoji = folderNameFor('🌱'.repeat(300))
    expect(new TextEncoder().encode(emoji ?? '').length).toBeLessThanOrEqual(200)
    expect(emoji).toBe('🌱'.repeat(50))
    // A cut that lands on a space leaves no space at the end.
    expect(folderNameFor(`${'a'.repeat(199)} bbb`)).toBe('a'.repeat(199))
  })
})

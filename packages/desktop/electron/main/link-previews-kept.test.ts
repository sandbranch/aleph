// The pages of the cards shown, kept for the phone (backlog #1772,
// `link-previews-kept.ts`): each card's title and site's name by its address,
// in app data, read again at the next launch; a player kept as no card; a
// card taken off its row forgotten; the one kept longest ago going first
// past the limit.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LinkPreview } from '@aleph/shared'
import { forgetKeptLinkPreview, KEPT_PAGES, keepLinkPreview, keptLinkPreviews } from './link-previews-kept.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function appData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-link-previews-'))
  dirs.push(dir)
  return dir
}

const card = (url: string, title: string | null, siteName: string | null = null): LinkPreview => ({
  url,
  site: 'example.org',
  player: null,
  title,
  description: 'A description the phone does not draw.',
  image: 'data:image/png;base64,AAAA',
  siteName,
})

/** The kept pages as the next launch reads them: another app data's first, then this one's again. */
function relaunched(dir: string) {
  keptLinkPreviews(appData())
  return keptLinkPreviews(dir)
}

describe('the pages of the cards shown, kept for the phone', () => {
  it('keeps a card’s title and site’s name by its address, its picture and description left out, and reads them at the next launch', () => {
    const dir = appData()
    const shown = card('https://example.org/gardens', '  Notes on\n gardens ', 'Example Journal')
    expect(keepLinkPreview(dir, shown)).toBe(shown)
    keepLinkPreview(dir, card('https://example.org/in', null))
    expect(keptLinkPreviews(dir)).toEqual({
      'https://example.org/gardens': { title: 'Notes on gardens', siteName: 'Example Journal' },
      // A page behind a sign-in has neither: the phone shows its address, as the Mac does.
      'https://example.org/in': {},
    })
    expect(relaunched(dir)).toEqual({ 'https://example.org/gardens': { title: 'Notes on gardens', siteName: 'Example Journal' }, 'https://example.org/in': {} })
  })

  it('keeps no player, and lets a page with nothing to show pass', () => {
    const dir = appData()
    expect(keepLinkPreview(dir, null)).toBeNull()
    keepLinkPreview(dir, { ...card('https://youtu.be/abcdefgh', null), player: 'https://www.youtube-nocookie.com/embed/abcdefgh' })
    expect(keptLinkPreviews(dir)).toEqual({})
    expect(existsSync(join(dir, 'link-previews.json'))).toBe(false)
  })

  it('writes nothing for a page read again as it was, and again for one that changed', () => {
    const dir = appData()
    const file = join(dir, 'link-previews.json')
    keepLinkPreview(dir, card('https://example.org/a', 'A page'))
    rmSync(file)
    keepLinkPreview(dir, card('https://example.org/a', 'A page'))
    expect(existsSync(file)).toBe(false)
    keepLinkPreview(dir, card('https://example.org/a', 'A page, renamed'))
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([['https://example.org/a', { title: 'A page, renamed' }]])
  })

  it('forgets the page of a card taken off its row', () => {
    const dir = appData()
    keepLinkPreview(dir, card('https://example.org/a', 'A page'))
    keepLinkPreview(dir, card('https://example.org/b', 'B page'))
    forgetKeptLinkPreview(dir, 'https://example.org/a')
    forgetKeptLinkPreview(dir, 'https://example.org/never-kept')
    expect(relaunched(dir)).toEqual({ 'https://example.org/b': { title: 'B page' } })
  })

  it('keeps at most its limit, the page kept longest ago going first', () => {
    const dir = appData()
    const many = Array.from({ length: KEPT_PAGES }, (_, i) => [`https://example.org/${i}`, { title: `Page ${i}` }])
    writeFileSync(join(dir, 'link-previews.json'), JSON.stringify(many))
    // Read again, the first goes last: it is the one kept latest.
    keepLinkPreview(dir, card('https://example.org/0', 'Page 0, renamed'))
    keepLinkPreview(dir, card('https://example.org/new', 'A new page'))
    const kept = relaunched(dir)
    expect(Object.keys(kept)).toHaveLength(KEPT_PAGES)
    expect(kept['https://example.org/1']).toBeUndefined()
    expect(kept['https://example.org/0']).toEqual({ title: 'Page 0, renamed' })
    expect(kept['https://example.org/new']).toEqual({ title: 'A new page' })
  })

  it('reads a file it cannot use as empty, and an entry that is no page as none', () => {
    const dir = appData()
    writeFileSync(join(dir, 'link-previews.json'), '{ not json')
    expect(relaunched(dir)).toEqual({})
    writeFileSync(join(dir, 'link-previews.json'), JSON.stringify([['https://example.org/a', { title: 'A page', image: 'x' }], ['https://example.org/b'], 'c']))
    expect(relaunched(dir)).toEqual({ 'https://example.org/a': { title: 'A page' } })
  })
})

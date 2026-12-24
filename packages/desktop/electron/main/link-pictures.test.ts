// The pictures of the web link cards, for the phone (backlog #1788,
// `link-pictures.ts`): the window's copy written into the folder's
// `.aleph/link-pictures/` by a hash of its address, only when it is a JPEG
// or a PNG of a copy's size, looked for before the window makes another,
// and removed with its card; the kept pages name their pictures, and the
// pages past the limit take theirs with them. This process decodes nothing,
// so no picture library is faked: the bytes are a JPEG's and a PNG's first
// bytes.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isLinkPicturePath, type LinkPreview } from '@aleph/shared'
import { findLinkPicture, linkPicturePath, linkPicturesSettled, MAX_PICTURE_BYTES, pictureKind, removeLinkPicture, writeLinkPicture } from './link-pictures.js'
import { forgetKeptLinkPreview, KEPT_PAGES, keepLinkPictureBytes, keepLinkPreview, keptLinkPreviews, linkPictureWanted } from './link-previews-kept.js'

/** A JPEG's first bytes, and a few more. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
/** A PNG's signature, and a few more. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const GARDENS = 'https://example.org/gardens'

const dirs: string[] = []
afterEach(async () => {
  await linkPicturesSettled()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-link-pictures-'))
  dirs.push(dir)
  return dir
}

const pictures = (folder: string): string[] => {
  const at = join(folder, '.aleph', 'link-pictures')
  return existsSync(at) ? readdirSync(at).sort() : []
}
const nameOf = (path: string): string => path.split('/').pop() ?? ''

describe('a card’s picture in the folder', () => {
  it('tells a JPEG and a PNG by their first bytes, and nothing else', () => {
    expect(pictureKind(JPEG)).toBe('jpg')
    expect(pictureKind(PNG)).toBe('png')
    expect(pictureKind(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBeNull()
    expect(pictureKind(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(pictureKind(new Uint8Array([0xff, 0xd8]))).toBeNull()
  })

  it('writes the window’s copy by a hash of its address, its kind read from its bytes, and leaves no part behind', async () => {
    const folder = tempDir()
    const path = await writeLinkPicture(folder, GARDENS, JPEG)
    expect(path).toBe(linkPicturePath(GARDENS, 'jpg'))
    expect(path).toMatch(/^\.aleph\/link-pictures\/[0-9a-f]{32}\.jpg$/u)
    expect(isLinkPicturePath(path)).toBe(true)
    expect(new Uint8Array(readFileSync(join(folder, path ?? '')))).toEqual(JPEG)
    expect(pictures(folder)).toEqual([nameOf(path ?? '')])
    // Made again as a PNG (the page's picture is see-through now), the JPEG goes.
    expect(await writeLinkPicture(folder, GARDENS, PNG)).toBe(linkPicturePath(GARDENS, 'png'))
    expect(pictures(folder)).toEqual([nameOf(linkPicturePath(GARDENS, 'png'))])
    expect(linkPicturePath('https://example.org/other', 'jpg')).not.toBe(path)
  })

  it('refuses bytes that are no JPEG or PNG, and a copy past its size', async () => {
    const folder = tempDir()
    expect(await writeLinkPicture(folder, GARDENS, new TextEncoder().encode('<svg/> and more bytes'))).toBeNull()
    const huge = new Uint8Array(MAX_PICTURE_BYTES + 1)
    huge.set(JPEG)
    expect(await writeLinkPicture(folder, GARDENS, huge)).toBeNull()
    expect(existsSync(join(folder, '.aleph'))).toBe(false)
  })

  it('finds a picture there, the path its page names first, and none when it is missing', async () => {
    const folder = tempDir()
    expect(await findLinkPicture(folder, GARDENS)).toBeNull()
    await writeLinkPicture(folder, GARDENS, PNG)
    expect(await findLinkPicture(folder, GARDENS)).toBe(linkPicturePath(GARDENS, 'png'))
    expect(await findLinkPicture(folder, GARDENS, linkPicturePath(GARDENS, 'jpg'))).toBe(linkPicturePath(GARDENS, 'png'))
  })

  it('removes a card’s picture of either kind, a picture already gone being no failure, and a removal asked during a write lands after it', async () => {
    const folder = tempDir()
    await writeLinkPicture(folder, GARDENS, JPEG)
    writeFileSync(join(folder, linkPicturePath(GARDENS, 'png')), PNG)
    await removeLinkPicture(folder, GARDENS)
    expect(pictures(folder)).toEqual([])
    await removeLinkPicture(folder, GARDENS)
    // Written and taken off at once: the write goes first, then the removal.
    void writeLinkPicture(folder, GARDENS, JPEG)
    await removeLinkPicture(folder, GARDENS)
    expect(pictures(folder)).toEqual([])
  })
})

const card = (url: string, title: string | null, image: string | null = 'data:image/webp;base64,AAAA'): LinkPreview => ({
  url,
  site: 'example.org',
  player: null,
  title,
  description: null,
  image,
  siteName: null,
})

describe('the kept pages and their pictures', () => {
  it('want a picture the folder lacks, name the one the window hands over, and keep the name at the next launch', async () => {
    const appData = tempDir()
    const folder = tempDir()
    keepLinkPreview(appData, card(GARDENS, 'Notes on gardens'), folder)
    expect(keptLinkPreviews(appData)[GARDENS]).toEqual({ title: 'Notes on gardens' })
    expect(await linkPictureWanted(appData, folder, GARDENS)).toBe(true)
    expect(await keepLinkPictureBytes(appData, folder, GARDENS, JPEG)).toBe(true)
    const picture = linkPicturePath(GARDENS, 'jpg')
    expect(keptLinkPreviews(appData)[GARDENS]).toEqual({ title: 'Notes on gardens', picture })
    expect(existsSync(join(folder, picture))).toBe(true)
    // Shown again, the card finds its picture there: none is made.
    expect(await linkPictureWanted(appData, folder, GARDENS)).toBe(false)
    keptLinkPreviews(tempDir())
    expect(keptLinkPreviews(appData)[GARDENS]).toEqual({ title: 'Notes on gardens', picture })
    // Removed outside Aleph, it is wanted again the next time the card shows.
    rmSync(join(folder, picture))
    expect(await linkPictureWanted(appData, folder, GARDENS)).toBe(true)
  })

  it('name a picture found in the folder that the page doesn’t name yet', async () => {
    const appData = tempDir()
    const folder = tempDir()
    keepLinkPreview(appData, card(GARDENS, 'Notes on gardens'), folder)
    await writeLinkPicture(folder, GARDENS, PNG)
    expect(await linkPictureWanted(appData, folder, GARDENS)).toBe(false)
    expect(keptLinkPreviews(appData)[GARDENS]).toEqual({ title: 'Notes on gardens', picture: linkPicturePath(GARDENS, 'png') })
  })

  it('want and take nothing with no workspace open, for a page not kept, or bytes that are no picture', async () => {
    const appData = tempDir()
    const folder = tempDir()
    keepLinkPreview(appData, card(GARDENS, 'Notes on gardens'), folder)
    expect(await linkPictureWanted(appData, null, GARDENS)).toBe(false)
    expect(await linkPictureWanted(appData, folder, 'https://example.org/never-shown')).toBe(false)
    expect(await keepLinkPictureBytes(appData, null, GARDENS, JPEG)).toBe(false)
    expect(await keepLinkPictureBytes(appData, folder, 'https://example.org/never-shown', JPEG)).toBe(false)
    expect(await keepLinkPictureBytes(appData, folder, GARDENS, new TextEncoder().encode('not a picture'))).toBe(false)
    expect(pictures(folder)).toEqual([])
    expect(keptLinkPreviews(appData)[GARDENS]).toEqual({ title: 'Notes on gardens' })
  })

  it('remove the picture with its card taken off, during its write too, and with a page read again that has none now', async () => {
    const appData = tempDir()
    const folder = tempDir()
    keepLinkPreview(appData, card(GARDENS, 'Notes on gardens'), folder)
    keepLinkPreview(appData, card('https://example.org/b', 'B page'), folder)
    await keepLinkPictureBytes(appData, folder, 'https://example.org/b', JPEG)
    // Taken off while its picture is written: the write lands, then the file goes.
    const writing = keepLinkPictureBytes(appData, folder, GARDENS, JPEG)
    forgetKeptLinkPreview(appData, GARDENS, folder)
    expect(await writing).toBe(false)
    keepLinkPreview(appData, card('https://example.org/b', 'B page', null), folder)
    await linkPicturesSettled()
    expect(pictures(folder)).toEqual([])
    expect(keptLinkPreviews(appData)).toEqual({ 'https://example.org/b': { title: 'B page' } })
  })

  it('take a page’s picture with it past the limit, the page kept longest ago going first', async () => {
    const appData = tempDir()
    const folder = tempDir()
    const first = 'https://example.org/0'
    keepLinkPreview(appData, card(first, 'Page 0'), folder)
    await keepLinkPictureBytes(appData, folder, first, JPEG)
    // The rest of the limit, kept since.
    const kept = JSON.parse(readFileSync(join(appData, 'link-previews.json'), 'utf8')) as unknown[]
    const more = Array.from({ length: KEPT_PAGES - 1 }, (_, i) => [`https://example.org/${i + 1}`, { title: `Page ${i + 1}` }])
    writeFileSync(join(appData, 'link-previews.json'), JSON.stringify([...kept, ...more]))
    keptLinkPreviews(tempDir())
    keepLinkPreview(appData, card('https://example.org/new', 'A new page'), folder)
    await keepLinkPictureBytes(appData, folder, 'https://example.org/new', PNG)
    await linkPicturesSettled()
    const now = keptLinkPreviews(appData)
    expect(Object.keys(now)).toHaveLength(KEPT_PAGES)
    expect(now[first]).toBeUndefined()
    expect(pictures(folder)).toEqual([nameOf(linkPicturePath('https://example.org/new', 'png'))])
  })

  it('read a picture’s name from the kept file only when it is a path in the pictures’ folder', () => {
    const appData = tempDir()
    writeFileSync(
      join(appData, 'link-previews.json'),
      JSON.stringify([
        ['https://example.org/a', { title: 'A page', picture: '.aleph/link-pictures/abc.jpg' }],
        ['https://example.org/b', { title: 'B page', picture: '../outside.jpg' }],
      ]),
    )
    keptLinkPreviews(tempDir())
    expect(keptLinkPreviews(appData)).toEqual({
      'https://example.org/a': { title: 'A page', picture: '.aleph/link-pictures/abc.jpg' },
      'https://example.org/b': { title: 'B page' },
    })
  })
})

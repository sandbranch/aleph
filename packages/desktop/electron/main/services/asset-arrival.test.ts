// A picture or attachment iCloud keeps online only under a placeholder (#1900): asked for once, and served when it lands.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { download, evict } from '../../../test-support/icloud-placeholders.js'
import { askCloudForFile } from '../platform.js'
import { assetArrived, assetFileFor } from './asset-arrival.js'

const mac = vi.hoisted(() => ({ is: true }))
vi.mock('../platform.js', async (original) => ({
  ...(await original<typeof import('../platform.js')>()),
  get IS_MAC() {
    return mac.is
  },
  askCloudForFile: vi.fn(),
}))

let dir: string
let cache: string

beforeEach(() => {
  mac.is = true
  vi.mocked(askCloudForFile).mockReset()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  dir = mkdtempSync(join(tmpdir(), 'aleph-asset-arrival-'))
  cache = join(dir, 'cache')
  mkdirSync(join(dir, 'assets'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const picture = (name: string): string => {
  const file = join(dir, 'assets', name)
  writeFileSync(file, 'the bytes of a picture')
  return file
}

describe('an asset kept online only under a placeholder', () => {
  it.each([
    ['the picture', false],
    ['a card’s small copy', true],
  ])('is asked for, and %s is served once it lands', async (_what, small) => {
    const file = picture(`kite-${String(small)}.png`)
    evict(file)
    let served: string | null | undefined
    const asked = assetFileFor(cache, dir, `assets/kite-${String(small)}.png`, small).then((f) => (served = f))
    await vi.waitFor(() => {
      expect(askCloudForFile).toHaveBeenCalledExactlyOnceWith(file)
    })
    expect(served, 'nothing is served while only the placeholder stands').toBeUndefined()
    download(file)
    await asked
    expect(served).toBe(file)
    expect(readFileSync(file, 'utf8')).toBe('the bytes of a picture')
  })

  it('is asked for once, however many requests meet it, and several files in one request', async () => {
    const a = picture('pier.png')
    const b = picture('dune.pdf')
    evict(a)
    evict(b)
    const all = Promise.all([a, a, b, a].map((f) => assetArrived(f)))
    await vi.waitFor(() => {
      expect(askCloudForFile).toHaveBeenCalled()
    })
    const later = assetArrived(a)
    // Past a few looks for the file.
    await new Promise((done) => setTimeout(done, 1200))
    expect(vi.mocked(askCloudForFile).mock.calls).toEqual([[a, b]])
    download(a)
    download(b)
    expect(await all).toEqual([true, true, true, true])
    expect(await later).toBe(true)
  })

  it('stops waiting once the placeholder goes with no file', async () => {
    const file = picture('reed.png')
    evict(file)
    const asked = assetArrived(file)
    rmSync(join(dir, 'assets', '.reed.png.icloud'))
    expect(await asked).toBe(false)
  })

  it('is left alone where there is no such placeholder', async () => {
    mac.is = false
    const file = picture('moss.png')
    evict(file)
    expect(await assetArrived(file)).toBe(false)
    expect(askCloudForFile).not.toHaveBeenCalled()
  })
})

describe('an asset that is simply missing', () => {
  it('is asked of no one, and the request is answered at once', async () => {
    expect(await assetFileFor(cache, dir, 'assets/nothing.png', false)).toBeNull()
    expect(await assetFileFor(cache, dir, 'assets/nothing.png', true)).toBeNull()
    expect(await assetFileFor(cache, dir, '../outside.png', false)).toBeNull()
    await Promise.resolve()
    expect(askCloudForFile).not.toHaveBeenCalled()
  })
})

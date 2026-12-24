// A web link card's picture shrunk for the phone (backlog #1788): the rule
// that cuts its middle at the card's proportions and sizes the copy, the
// draw the worker runs (Chromium's decoder and canvas stood in for, as jsdom
// has neither), the messages the worker takes and gives, and the window's
// round: asked of the main process, made on the worker, handed back to it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinkPreview } from '@aleph/shared'
import {
  answerAsk,
  copySize,
  coverCrop,
  dataUrlBlob,
  LINK_PICTURE_SIZE,
  seeThrough,
  shrinkInBrowser,
  type LinkPictureAnswer,
  type LinkPictureAsk,
} from './link-picture-shrink.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

/** A Blob's bytes, read as jsdom can. */
function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => {
      resolve(new Uint8Array(reader.result as ArrayBuffer))
    }
    reader.readAsArrayBuffer(blob)
  })
}

describe('the copy’s rule', () => {
  it('cuts the middle of a picture at the card’s proportions, 3 to 2', () => {
    expect(LINK_PICTURE_SIZE).toEqual({ width: 288, height: 192 })
    // Wider than the card: its sides go.
    expect(coverCrop(1200, 630)).toEqual({ x: 127, y: 0, width: 945, height: 630 })
    // Taller: its top and bottom go.
    expect(coverCrop(600, 1200)).toEqual({ x: 0, y: 400, width: 600, height: 400 })
    expect(coverCrop(288, 192)).toEqual({ x: 0, y: 0, width: 288, height: 192 })
    expect(coverCrop(1, 1)).toEqual({ x: 0, y: 0, width: 1, height: 1 })
    expect(coverCrop(3000, 1)).toEqual({ x: 1499, y: 0, width: 2, height: 1 })
  })

  it('draws the cut part at 288 by 192, and a smaller part at its own size, never made larger', () => {
    expect(copySize(coverCrop(1200, 630))).toEqual({ width: 288, height: 192 })
    expect(copySize(coverCrop(600, 1200))).toEqual({ width: 288, height: 192 })
    expect(copySize(coverCrop(120, 80))).toEqual({ width: 120, height: 80 })
    expect(copySize(coverCrop(1, 1))).toEqual({ width: 1, height: 1 })
  })

  it('calls a picture see-through when one pixel isn’t opaque', () => {
    expect(seeThrough(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]))).toBe(false)
    expect(seeThrough(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 127]))).toBe(true)
    expect(seeThrough(new Uint8ClampedArray([]))).toBe(false)
  })

  it('reads a picture’s data URL as a Blob of its type, and nothing else', async () => {
    const blob = dataUrlBlob('data:image/webp;base64,AAEC')
    expect(blob?.type).toBe('image/webp')
    expect(blob === null ? null : await bytesOf(blob)).toEqual(new Uint8Array([0, 1, 2]))
    expect(dataUrlBlob('https://example.org/cover.png')).toBeNull()
    expect(dataUrlBlob('data:text/html;base64,AAEC')).toBeNull()
  })
})

/** Chromium's decoder and canvas, stood in for: a picture of `width` by `height`, its pixels' alpha `alpha`. */
function standIns(width: number, height: number, alpha: number) {
  const calls = { cut: [] as unknown[], closed: 0, drawn: [] as unknown[], encoded: [] as unknown[] }
  const bitmap = (w: number, h: number) => ({ width: w, height: h, close: () => calls.closed++ })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn((source: unknown, ...rest: unknown[]) => {
      if (source instanceof Blob) return Promise.resolve(bitmap(width, height))
      calls.cut.push(rest)
      const options = rest[4] as { resizeWidth: number; resizeHeight: number }
      return Promise.resolve(bitmap(options.resizeWidth, options.resizeHeight))
    }),
  )
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return {
          drawImage: (...args: unknown[]) => calls.drawn.push(args),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(alpha) }),
        }
      }
      convertToBlob(options: unknown) {
        calls.encoded.push({ size: [this.width, this.height], options })
        // jsdom's Blob reads no bytes back: the encoded picture as the worker reads it.
        return Promise.resolve({ arrayBuffer: () => Promise.resolve(new Uint8Array([9, 9]).buffer) })
      }
    },
  )
  return calls
}

describe('the worker’s draw', () => {
  it('cuts the middle, draws it at 288 by 192, closes both bitmaps, and writes a JPEG for an opaque picture', async () => {
    const calls = standIns(1200, 630, 255)
    const bytes = await shrinkInBrowser('data:image/webp;base64,AAEC')
    expect(bytes).toEqual(new Uint8Array([9, 9]).buffer)
    expect(calls.cut).toEqual([[127, 0, 945, 630, { resizeWidth: 288, resizeHeight: 192, resizeQuality: 'high' }]])
    expect(calls.closed).toBe(2)
    expect(calls.encoded).toEqual([{ size: [288, 192], options: { type: 'image/jpeg', quality: 0.8 } }])
  })

  it('writes a PNG for a picture that is see-through, at its own size when it is smaller', async () => {
    const calls = standIns(90, 60, 127)
    await shrinkInBrowser('data:image/png;base64,AAEC')
    expect(calls.encoded).toEqual([{ size: [90, 60], options: { type: 'image/png' } }])
  })

  it('makes nothing of an address that is no picture’s data URL', async () => {
    const calls = standIns(1200, 630, 255)
    expect(await shrinkInBrowser('https://example.org/cover.png')).toBeNull()
    expect(calls.encoded).toEqual([])
  })
})

describe('the worker’s messages', () => {
  it('answer an ask with its number and the copy’s bytes, handed over, or with none for a picture that can’t be read', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer
    expect(await answerAsk({ seq: 4, image: 'data:image/png;base64,AAEC' }, () => Promise.resolve(bytes))).toEqual([{ seq: 4, bytes }, [bytes]])
    expect(await answerAsk({ seq: 5, image: 'x' }, () => Promise.reject(new Error('no decoder')))).toEqual([{ seq: 5, bytes: null }, []])
    expect(await answerAsk({ seq: 6, image: 'x' }, () => Promise.resolve(null))).toEqual([{ seq: 6, bytes: null }, []])
  })

  it('come back from the worker’s thread as an answer to the ask it was sent', async () => {
    const posted: unknown[][] = []
    vi.spyOn(self, 'postMessage').mockImplementation((...args: unknown[]) => {
      posted.push(args)
    })
    await import('./link-pictures.worker.js')
    // jsdom draws nothing: the picture can't be read, and the answer says so.
    self.onmessage?.(new MessageEvent<LinkPictureAsk>('message', { data: { seq: 7, image: 'data:image/png;base64,AAEC' } }))
    await vi.waitFor(() => {
      expect(posted).toEqual([[{ seq: 7, bytes: null }, { transfer: [] }]])
    })
  })
})

const card = (image: string | null, player: string | null = null): LinkPreview => ({
  url: 'https://example.org/gardens',
  site: 'example.org',
  player,
  title: 'Notes on gardens',
  description: null,
  image,
  siteName: null,
})

/** The worker, stood in for: it answers each ask with the bytes `reply` gives. */
function fakeWorker(reply: (ask: LinkPictureAsk) => ArrayBuffer | null) {
  const asks: LinkPictureAsk[] = []
  vi.stubGlobal(
    'Worker',
    class {
      onmessage: ((event: MessageEvent<LinkPictureAnswer>) => void) | null = null
      postMessage(ask: LinkPictureAsk) {
        asks.push(ask)
        queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { seq: ask.seq, bytes: reply(ask) } })))
      }
      terminate() {
        // The stand-in holds nothing to let go of.
      }
    },
  )
  return asks
}

function bridge(wanted: boolean) {
  const written: Array<[string, ArrayBuffer]> = []
  const asked: string[] = []
  vi.stubGlobal('aleph', {
    linkPictureWanted: (url: string) => {
      asked.push(url)
      return Promise.resolve(wanted)
    },
    writeLinkPicture: (url: string, bytes: ArrayBuffer) => {
      written.push([url, bytes])
      return Promise.resolve(true)
    },
  })
  return { written, asked }
}

describe('the window’s round', () => {
  it('asks the main process, makes the copy on the worker from the picture the card holds, and hands its bytes back', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff]).buffer
    const asks = fakeWorker(() => bytes)
    const { written, asked } = bridge(true)
    const { makeLinkPicture } = await import('./link-pictures.js')
    await makeLinkPicture(card('data:image/webp;base64,AAEC'))
    expect(asked).toEqual(['https://example.org/gardens'])
    expect(asks).toEqual([{ seq: 1, image: 'data:image/webp;base64,AAEC' }])
    expect(written).toEqual([['https://example.org/gardens', bytes]])
  })

  it('makes nothing when the folder has the picture, for a player or a page with no picture, and asks once for a picture the worker can’t read', async () => {
    const asks = fakeWorker(() => null)
    const { written, asked } = bridge(false)
    const { makeLinkPicture } = await import('./link-pictures.js')
    await makeLinkPicture(card('data:image/png;base64,AAEC'))
    await makeLinkPicture(card(null))
    await makeLinkPicture(card('data:image/png;base64,AAEC', 'https://example.org/player'))
    await makeLinkPicture(null)
    expect(asked).toEqual(['https://example.org/gardens'])
    expect(asks).toEqual([])
    vi.stubGlobal('aleph', { ...window.aleph, linkPictureWanted: () => Promise.resolve(true) })
    await makeLinkPicture(card('data:image/svg+xml;base64,AAEC'))
    await makeLinkPicture(card('data:image/svg+xml;base64,AAEC'))
    expect(asks).toHaveLength(1)
    expect(written).toEqual([])
  })
})

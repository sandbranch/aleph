// A web link card's picture shrunk for the phone (backlog #1788): the rule,
// and the work `link-pictures.worker.ts` runs on a thread of its own. The
// phone draws a card's picture as the Mac's card does, 96 by 64 px, filled
// and cut (`object-fit: cover`), so the copy is the picture's middle at
// those proportions, 288 by 192 pixels at most (three pixels a point, the
// phone's screens) and never made larger: a JPEG, or a PNG when the picture
// is see-through somewhere. Chromium decodes it, so every kind a card shows
// gets one: PNG, JPEG, WebP, AVIF, and a GIF's first frame.

/** The copy's largest size: the card's picture, 96 by 64, at three pixels a point. */
export const LINK_PICTURE_SIZE = { width: 288, height: 192 } as const
const JPEG_QUALITY = 0.8

/** A rectangle of a picture, in its pixels. */
export interface PictureRect {
  x: number
  y: number
  width: number
  height: number
}

/** What the window asks the worker: the page's picture as the card holds it, a data URL. */
export interface LinkPictureAsk {
  seq: number
  image: string
}

/** The worker's answer: the copy's bytes, a JPEG's or a PNG's, or null for a picture it can't read. */
export interface LinkPictureAnswer {
  seq: number
  bytes: ArrayBuffer | null
}

/**
 * The part of a picture of `width` by `height` pixels the card shows: its
 * middle at the card's proportions, as the Mac's `object-fit: cover` draws it.
 */
export function coverCrop(width: number, height: number): PictureRect {
  const { width: w, height: h } = LINK_PICTURE_SIZE
  // Wider than the card: its sides are cut; taller, its top and bottom.
  if (width * h > height * w) {
    const cut = Math.max(1, Math.min(width, Math.round((height * w) / h)))
    return { x: Math.floor((width - cut) / 2), y: 0, width: cut, height }
  }
  const cut = Math.max(1, Math.min(height, Math.round((width * h) / w)))
  return { x: 0, y: Math.floor((height - cut) / 2), width, height: cut }
}

/** The copy's size for a part cut at the card's proportions: the largest size, or the part's own when it is smaller. */
export function copySize(crop: PictureRect): { width: number; height: number } {
  return crop.width > LINK_PICTURE_SIZE.width ? { ...LINK_PICTURE_SIZE } : { width: crop.width, height: crop.height }
}

/** Whether pixels of four bytes each, their alpha last, hold one that isn't opaque. */
export function seeThrough(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true
  return false
}

/** A data URL's bytes as a Blob of its type; null for anything but a picture's base64 data URL. */
export function dataUrlBlob(image: string): Blob | null {
  const head = /^data:(image\/[a-z0-9.+-]+);base64,/iu.exec(image)
  const type = head?.[1]
  if (head === null || type === undefined) return null
  const text = atob(image.slice(head[0].length))
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return new Blob([bytes], { type })
}

/** The worker's answer to `ask`, and what it hands over with it: the bytes move, they are not copied. */
export async function answerAsk(ask: LinkPictureAsk, shrink: (image: string) => Promise<ArrayBuffer | null>): Promise<[LinkPictureAnswer, Transferable[]]> {
  let bytes: ArrayBuffer | null
  try {
    bytes = await shrink(ask.image)
  } catch {
    // why: a picture that can't be read or drawn gets no copy, and the phone draws its card without one.
    bytes = null
  }
  return [{ seq: ask.seq, bytes }, bytes === null ? [] : [bytes]]
}

/**
 * The copy of the picture in `image`, made with Chromium's decoder and an
 * OffscreenCanvas, on the worker's thread: its bitmaps closed as soon as
 * they are drawn. Null for a picture Chromium can't decode (an SVG).
 */
export async function shrinkInBrowser(image: string): Promise<ArrayBuffer | null> {
  const blob = dataUrlBlob(image)
  if (blob === null) return null
  const whole = await createImageBitmap(blob)
  const crop = coverCrop(whole.width, whole.height)
  const size = copySize(crop)
  const part = await createImageBitmap(whole, crop.x, crop.y, crop.width, crop.height, {
    resizeWidth: size.width,
    resizeHeight: size.height,
    resizeQuality: 'high',
  })
  whole.close()
  const canvas = new OffscreenCanvas(size.width, size.height)
  const g = canvas.getContext('2d')
  if (g === null) {
    part.close()
    return null
  }
  g.drawImage(part, 0, 0)
  part.close()
  const png = seeThrough(g.getImageData(0, 0, size.width, size.height).data)
  const out = await canvas.convertToBlob(png ? { type: 'image/png' } : { type: 'image/jpeg', quality: JPEG_QUALITY })
  return out.arrayBuffer()
}

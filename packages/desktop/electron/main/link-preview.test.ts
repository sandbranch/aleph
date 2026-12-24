// A link's preview (MD3, `link-preview.ts`): the title, description and image
// read from a page's tags, its entities decoded, a page asking for a sign-in
// left out, a video site's player named without a read, and a read kept for
// the session unless it found nothing to show. The web is a fake `net.fetch`.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn<(url: string) => Promise<Response>>() }))

vi.mock('electron', () => ({ net: { fetch: fetchMock } }))

const { forgetLinkPreview, linkPreview } = await import('./link-preview.js')

interface Page {
  status?: number
  type?: string
  body?: string | Uint8Array
}

/** A fetch answering each address from `pages`; an address not listed answers 404. */
function web(pages: Record<string, Page>): void {
  fetchMock.mockImplementation((input) => {
    const page = pages[input]
    if (page === undefined) return Promise.resolve(new Response('', { status: 404 }))
    const raw = page.body ?? ''
    const body = typeof raw === 'string' ? raw : new Uint8Array(raw)
    return Promise.resolve(new Response(body, { status: page.status ?? 200, headers: { 'content-type': page.type ?? 'text/html; charset=utf-8' } }))
  })
}

const html = (head: string) => `<html><head>${head}</head><body></body></html>`
let address = 0
/** An address no earlier case read, so the session's cache holds nothing for it. */
const fresh = () => `https://news.example.com/story-${String(++address)}`

describe('a link’s preview', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })

  it('leaves out an image the page names at a file, or at a private or loopback address, and fetches a public https one', async () => {
    for (const named of ['file:///etc/hosts', 'http://192.168.1.1/logo.png', 'http://localhost:8080/a.png', 'http://[::1]/a.png', 'http://10.0.0.2/a.png']) {
      const url = fresh()
      web({
        [url]: { body: html(`<title>A</title><meta property="og:image" content="${named}">`) },
        [named]: { type: 'image/png', body: new Uint8Array([1]) },
      })
      const preview = await linkPreview(url)
      expect(preview?.image).toBeNull()
      expect(fetchMock.mock.calls.map((c) => c[0])).not.toContain(named)
    }
    const url = fresh()
    web({
      [url]: { body: html('<title>A</title><meta property="og:image" content="https://cdn.example.org/a.png">') },
      'https://cdn.example.org/a.png': { type: 'image/png', body: new Uint8Array([1]) },
    })
    expect((await linkPreview(url))?.image).toMatch(/^data:image\/png;base64,/)
  })

  it('reads the title, description, site name and image from the page’s tags, the image handed over as a data URL', async () => {
    const url = fresh()
    web({
      [url]: {
        body: html(`<meta property="og:title" content="The harbour opens">
          <meta property="og:description" content="Boats return">
          <meta property="og:site_name" content="Harbour News">
          <meta property="og:image" content="/pics/cover.png">`),
      },
      'https://news.example.com/pics/cover.png': { type: 'image/png; charset=binary', body: new Uint8Array([1, 2, 3]) },
    })
    expect(await linkPreview(url)).toEqual({
      url,
      site: 'news.example.com',
      player: null,
      title: 'The harbour opens',
      description: 'Boats return',
      image: `data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}`,
      siteName: 'Harbour News',
    })
  })

  it('takes Open Graph first, then Twitter’s tags, then the title tag and the plain description', async () => {
    const both = fresh()
    const twitter = fresh()
    const plain = fresh()
    web({
      [both]: {
        body: html(
          '<meta name="twitter:title" content="T"><meta property="og:title" content="O"><meta name="description" content="D"><meta property="og:description" content="OD">',
        ),
      },
      [twitter]: { body: html('<title>Page</title><meta name="twitter:title" content="T"><meta name="twitter:description" content="TD">') },
      [plain]: { body: html('<title> Page title </title><meta name="description" content="Plain words">') },
    })
    expect(await linkPreview(both)).toMatchObject({ title: 'O', description: 'OD' })
    expect(await linkPreview(twitter)).toMatchObject({ title: 'T', description: 'TD' })
    expect(await linkPreview(plain)).toMatchObject({ title: 'Page title', description: 'Plain words', image: null, siteName: null })
  })

  it('decodes the entities of a title and a tag’s content', async () => {
    const url = fresh()
    web({
      [url]: {
        body: html('<title>Fish &amp; chips &#8212; &#x41;&quot;&lt;b&gt;&quot;&#39;</title><meta name="description" content="a &amp; b &apos;c&apos;">'),
      },
    })
    expect(await linkPreview(url)).toMatchObject({ title: 'Fish & chips — A"<b>"\'', description: "a & b 'c'" })
  })

  it('leaves the image out when the address answers something that is no image, or nothing', async () => {
    const notImage = fresh()
    const gone = fresh()
    web({
      [notImage]: { body: html('<title>A</title><meta property="og:image" content="https://news.example.com/x">') },
      'https://news.example.com/x': { type: 'text/html', body: '<p>no</p>' },
      [gone]: { body: html('<title>B</title><meta property="og:image" content="https://news.example.com/missing.png">') },
    })
    expect((await linkPreview(notImage))?.image).toBeNull()
    expect((await linkPreview(gone))?.image).toBeNull()
  })

  it('gives a plain card for a page behind a sign-in, by its status or by its look', async () => {
    const refused = fresh()
    const form = fresh()
    web({
      [refused]: { status: 403 },
      [form]: { body: html('<title>Sign in to continue</title><meta name="description" content="Welcome"><form><input type="password"></form>') },
    })
    for (const url of [refused, form]) {
      expect(await linkPreview(url)).toEqual({ url, site: 'news.example.com', player: null, title: null, description: null, image: null, siteName: null })
    }
  })

  it('keeps a page whose title only says sign in, with no field asking for a password or an address', async () => {
    const url = fresh()
    web({ [url]: { body: html('<title>How to sign in to your bank</title><meta name="description" content="A guide">') } })
    expect(await linkPreview(url)).toMatchObject({ title: 'How to sign in to your bank', description: 'A guide' })
  })

  it('names a video site’s player and reads no page', async () => {
    const url = 'https://www.youtube.com/watch?v=abcdefghijk'
    const preview = await linkPreview(url)
    expect(preview).toEqual({
      url,
      site: 'youtube.com',
      player: 'https://www.youtube-nocookie.com/embed/abcdefghijk',
      title: null,
      description: null,
      image: null,
      siteName: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is null for an address that is no web page’s, and reads nothing for it', async () => {
    expect(await linkPreview('mailto:someone@example.com')).toBeNull()
    expect(await linkPreview('not an address')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is null for a page with no title and no description, and for one that is no HTML or too large', async () => {
    const empty = fresh()
    const text = fresh()
    const large = fresh()
    web({
      [empty]: { body: html('<meta property="og:image" content="/a.png">') },
      [text]: { type: 'application/json', body: '{"title":"x"}' },
      [large]: { body: html('<title>Big</title>') + ' '.repeat(1_000_001) },
    })
    expect(await linkPreview(empty)).toBeNull()
    expect(await linkPreview(text)).toBeNull()
    expect(await linkPreview(large)).toBeNull()
  })

  it('is null when the page cannot be reached', async () => {
    const url = fresh()
    fetchMock.mockRejectedValue(new Error('offline'))
    expect(await linkPreview(url)).toBeNull()
  })

  it('reads a page once for the session, and again after the card is put back on its row', async () => {
    const url = fresh()
    web({ [url]: { body: html('<title>First</title>') } })
    await linkPreview(url)
    web({ [url]: { body: html('<title>Second</title>') } })
    expect((await linkPreview(url))?.title).toBe('First')
    forgetLinkPreview(url)
    expect((await linkPreview(url))?.title).toBe('Second')
  })

  it('reads a page again next time when it had nothing to show', async () => {
    const url = fresh()
    web({})
    expect(await linkPreview(url)).toBeNull()
    web({ [url]: { body: html('<title>Back</title>') } })
    expect((await linkPreview(url))?.title).toBe('Back')
  })

  it('is null for a page whose read fails, and reads it again next time', async () => {
    const url = fresh()
    // A code point past Unicode's last: decoding the title throws.
    web({ [url]: { body: html('<title>Issue &#99999999;</title>') } })
    expect(await linkPreview(url)).toBeNull()
    web({ [url]: { body: html('<title>Back</title>') } })
    expect((await linkPreview(url))?.title).toBe('Back')
  })
})

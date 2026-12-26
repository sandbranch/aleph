// One list of hostile texts, sent through every field a stranger writes that reaches a page,
// and each served page read back by a real HTML parser. A page holds the same elements and
// attributes whatever its texts say, and shows each text as text.

import { publishedBlock, signBlock, signHandleRelease } from '@aleph/identity'
import { profileNameProblems, type PublishedProperty, type SignedBlock } from '@aleph/shared'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { blockOf, cardOf, claimOf } from '../test-support/documents.js'
import { day, MINUTE, startTestInstance } from '../test-support/instance.js'
import { ana, anaDesktop } from '../test-support/parties.js'

const HOSTILE = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "' onmouseover='alert(1)",
  '</style><script>',
  '</title></h1><script>alert(1)</script>',
  'javascript:alert(1)',
  ' JaV\taScRiPt:alert(1)',
  'data:text/html,<script>',
  '&lt;script&gt;',
  'a \u202Egnp.exe',
  'nul\u0000<b>',
]
/** What stands in each field of the page that the others are held against. */
const PLAIN = 'x'

const ELEMENTS = 'html head meta title link body main h1 dl dt dd ul li p a bdi strong em u s mark code pre blockquote footer'.split(' ')
const ATTRIBUTES = 'lang charset name content rel href type'.split(' ')

let instance: Awaited<ReturnType<typeof startTestInstance>>

interface Read {
  /** Every element with its attributes' names, and every comment, in the document's order. */
  shape: string[]
  links: string[]
  text: string
}

function read(page: string): Read {
  const found: Read = { shape: [], links: [], text: '' }
  const visit = (node: DefaultTreeAdapterMap['node']): void => {
    if ('tagName' in node) {
      found.shape.push(`${node.tagName}[${node.attrs.map((attr) => attr.name).join()}]`)
      found.links.push(...node.attrs.filter((attr) => attr.name === 'href').map((attr) => attr.value))
    }
    if (node.nodeName === '#comment') found.shape.push('#comment')
    if ('value' in node) found.text += node.value
    if ('childNodes' in node) node.childNodes.forEach(visit)
  }
  visit(parse(page))
  return found
}

/** Holds a page to the elements and attributes a page is made of, and to links a page may make. */
function expectOwnMarkupOnly(page: Read): void {
  for (const element of page.shape) {
    const [, name, attributes] = /^([^[]+)\[(.*)\]$/.exec(element) ?? []
    expect(ELEMENTS).toContain(name)
    for (const attribute of attributes === '' ? [] : (attributes ?? '').split(',')) expect(ATTRIBUTES).toContain(attribute)
  }
  for (const href of page.links) expect(href).toMatch(/^(https:\/\/|\/(?!\/))/)
}

async function get(path: string) {
  const response = await fetch(`${instance.origin}${path}`, { redirect: 'manual' })
  return { status: response.status, headers: response.headers, page: read(await response.text()) }
}

/**
 * The blocks of one case. `node-` holds the text in every field whose markup doesn't depend
 * on what the text says, and `marks-` puts it where the reader of a row looks for marks.
 */
function blocksOf(at: number, text: string): SignedBlock[] {
  const sign = (id: string, content: string, extra: { kind?: string; children?: string[]; properties?: PublishedProperty[] } = {}): SignedBlock => {
    const block = publishedBlock({ id: `${id}-${at}`, author: ana.key, content, createdAt: day(1), updatedAt: day(1), publishedAt: day(12), ...extra })
    return signBlock(block, anaDesktop.seed, anaDesktop.proof)
  }
  const rows = ['plain', 'web', 'named', 'code', 'quote']
  return [
    sign('node', text, {
      children: rows.map((row) => `${row}-${at}`),
      properties: [
        {
          name: text,
          values: [
            { type: 'free', raw: text },
            { type: 'free', raw: text, refBlockId: `plain-${at}` },
          ],
        },
      ],
    }),
    sign('plain', text),
    sign('web', `[[https://example.org/${text}][${text}]]`),
    sign('named', `[[id:plain-${at}][${text}]] [[id:none][${text}]] [[file:assets/a.pdf][${text}]]`),
    sign('code', text, { kind: 'code' }),
    sign('quote', text, { kind: 'quote' }),
    sign('marks', `*${text}*`, { children: [`formula-${at}`, `address-${at}`] }),
    sign('formula', `{=${text}} ~${text}~ /${text}/ ==${text}==`),
    sign('address', `[[${text}][a label]] [[https://example.org/a][${text}]]`),
  ]
}

/** The texts as they are stored, with the plain one first: its pages are what the others are held against. */
const CASES = [PLAIN, ...HOSTILE]
/** The author's name, where a card can hold the text; the plain name where no card can. */
const nameOf = (text: string): string => (profileNameProblems(text).length === 0 ? text : PLAIN)

beforeAll(async () => {
  instance = await startTestInstance()
  const claimed = await instance.client.claimHandle({ params: { name: 'ana' }, body: claimOf('ana') })
  const published = await instance.client.writeBlocks({ body: { publish: CASES.flatMap((text, at) => blocksOf(at, text)) } })
  if (!claimed.ok || !published.ok) throw new Error('the cases were refused')
})
afterAll(() => instance.close())

describe('a stranger’s text on a page', () => {
  it('is in the author’s name where a card takes it', () => {
    expect(HOSTILE.filter((text) => nameOf(text) === text).length).toBeGreaterThanOrEqual(5)
  })

  it('adds no element and no attribute, in any field, and arrives as text', async () => {
    let plain: string[] | undefined
    for (const [at, text] of CASES.entries()) {
      const card = cardOf(nameOf(text), { at: day(13) + at * MINUTE })
      expect((await instance.client.writeBlocks({ body: { profile: card } })).ok).toBe(true)
      const node = await get(`/@ana/node-${at}`)
      expect(node.status).toBe(200)
      expectOwnMarkupOnly(node.page)
      plain ??= node.page.shape
      expect(node.page.shape, text).toEqual(plain)
      // The parser drops a NUL between tags, as a browser does.
      expect(node.page.text).toContain(text.replaceAll('\u0000', ''))
      const marks = await get(`/@ana/marks-${at}`)
      expect(marks.status).toBe(200)
      expectOwnMarkupOnly(marks.page)
    }
  })

  it('adds nothing from an address either, in a page or a header', async () => {
    await instance.client.claimHandle({ params: { name: 'anna' }, body: claimOf('anna', { at: day(11) }) })
    const states = ['/@anna/', '/@ana/', '/@']
    const plain = await Promise.all(states.map((start) => get(`${start}${start === '/@' ? `${PLAIN}/${PLAIN}` : PLAIN}`)))
    for (const text of [...HOSTILE, 'a\r\nset-cookie: b']) {
      const sent = encodeURIComponent(text)
      for (const [i, start] of states.entries()) {
        const answer = await get(`${start}${start === '/@' ? `${sent}/${sent}` : sent}`)
        expect(answer.status).toBe(plain[i]?.status)
        expectOwnMarkupOnly(answer.page)
        expect(answer.page.shape, text).toEqual(plain[i]?.page.shape)
        expect(answer.headers.get('set-cookie')).toBeNull()
        expect(answer.headers.get('link')).toBeNull()
      }
    }
    expect(plain.map((answer) => answer.status)).toEqual([404, 301, 404])
  })

  it('can’t be the place an author says they moved to', () => {
    for (const movedTo of HOSTILE) {
      const release = () => signHandleRelease({ domain: 'aleph.example', author: ana.key, releasedAt: day(22), movedTo }, anaDesktop.seed, anaDesktop.proof)
      expect(release, movedTo).toThrow(/moved_to/)
    }
  })

  it('can’t be a block’s id, which the link header names', () => {
    for (const id of [...HOSTILE, 'a\r\nb']) expect(() => blockOf(id)).toThrow(/publishedBlock: id/)
  })
})

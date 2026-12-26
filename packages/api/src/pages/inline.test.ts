// Every line of text here is invented.

import { describe, expect, it } from 'vitest'
import { inlineHtml, linkedAddress, outwardLink } from './inline.js'

const published = new Set(['shelf'])
const written = (content: string): string => String(inlineHtml(content, (id) => (published.has(id) ? `/@ana/${id}` : null)))

const REL = 'rel="noopener noreferrer nofollow ugc"'

describe('a block’s text on a page', () => {
  it('arrives as text, a script among it', () => {
    expect(written('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('escapes a quote and an ampersand in a link’s label and address', () => {
    expect(written(`[[https://example.org/a?b=1&c='2'][Tom & "Ann"]]`)).toBe(
      `<a ${REL} href="https://example.org/a?b=1&amp;c=%272%27">Tom &amp; &quot;Ann&quot;</a>`,
    )
    expect(written(`[[https://example.org/it's][a "b"]]`)).toBe(`<a ${REL} href="https://example.org/it&#39;s">a &quot;b&quot;</a>`)
  })

  it('makes no link of an address with another scheme', () => {
    for (const content of ['[[javascript:alert(1)][a label]]', '[[data:text/html,<script>][a label]]']) {
      expect(written(content)).not.toContain('<a')
      expect(written(content)).toContain('a label')
      expect(written(content)).not.toContain('<script')
    }
  })

  it('links a published block to its page, and shows one that isn’t as its label', () => {
    expect(written('See [[id:shelf][the shelf]]')).toBe('See <a href="/@ana/shelf">the shelf</a>')
    expect(written('See [[id:attic][the attic]]')).toBe('See the attic')
  })

  it('shows a file link as its label, inline code as code and a formula’s text in code', () => {
    expect(written('[[file:assets/map.pdf][the map]]')).toBe('the map')
    expect(written('run ~ls <dir>~ now')).toBe('run <code>ls &lt;dir&gt;</code> now')
    expect(written('it is {=1+2} today')).toBe('it is <code>{=1+2}</code> today')
  })

  it('nests each emphasis', () => {
    expect(written('/quite *bold* here/')).toBe('<em>quite </em><strong><em>bold</em></strong><em> here</em>')
    expect(written('_u_ +s+ ==h==')).toBe('<u>u</u> <s>s</s> <mark>h</mark>')
  })
})

describe('an address a page may link to', () => {
  it('is one the browser reads as http, https or mailto', () => {
    expect(linkedAddress('https://example.org/a b')).toBe('https://example.org/a%20b')
    expect(linkedAddress('HTTP://Example.org')).toBe('http://example.org/')
    expect(linkedAddress('mailto:ana@example.org')).toBe('mailto:ana@example.org')
  })

  it.each([
    'javascript:alert(1)',
    ' JaVaScRiPt:alert(1)',
    ' java\tscript:alert(1) ',
    'java\nscript:alert(1)',
    'data:text/html,<script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//example.org',
    '/v1/instance',
    'not an address',
  ])('is not %j', (address) => {
    expect(linkedAddress(address)).toBeNull()
    expect(outwardLink(address, 'a label')).toBe('a label')
  })
})

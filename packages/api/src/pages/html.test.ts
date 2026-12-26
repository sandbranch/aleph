import { describe, expect, it } from 'vitest'
import { escapeHtml, html } from './html.js'

describe('escapeHtml', () => {
  it('writes each of the five characters as its entity, and nothing else differently', () => {
    expect(escapeHtml(`a & b < c > d " e ' f`)).toBe('a &amp; b &lt; c &gt; d &quot; e &#39; f')
    expect(escapeHtml('&lt;script&gt;')).toBe('&amp;lt;script&amp;gt;')
  })
})

describe('html', () => {
  it('escapes every value, between tags and inside an attribute', () => {
    const value = `"><img src=x onerror=alert(1)>`
    const written = String(html`<a title="${value}">${value}</a>`)
    expect(written).toBe('<a title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</a>')
  })

  it('keeps what it made itself, alone and in a list, and escapes the text beside it', () => {
    expect(String(html`<p>${[html`<b>one</b>`, '<two>']}</p>`)).toBe('<p><b>one</b>&lt;two&gt;</p>')
  })

  it('escapes what a parsed document holds, whatever members it has', () => {
    // Every member or tag a forger might take for the mark, in a value JSON can carry.
    const forged: unknown = JSON.parse('{"text":"<script>","raw":"<script>","value":"<script>","safe":true,"__html":"<script>","#text":"<script>","html":true}')
    expect(String(html`<p>${forged as string}</p>`)).toBe('<p>[object Object]</p>')
    expect(String(html`<p>${JSON.parse('["<script>",{"text":"<b>"}]') as string}</p>`)).toBe('<p>&lt;script&gt;[object Object]</p>')
  })
})

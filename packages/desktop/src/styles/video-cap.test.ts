// A video stops at the height a picture does (backlog #1796): one token,
// `--attachment-preview-max-height`, caps both. The phone holds its half in
// `PictureTests.swift`; the drawn result is `e2e/video-cap.spec.ts`.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (name: string) => readFileSync(join(__dirname, name), 'utf8')

describe('the figure cap', () => {
  it('is one token of 280 px', () => {
    expect(read('tokens.css')).toMatch(/--attachment-preview-max-height:\s*280px;/)
  })

  it('caps pictures and videos by that token, never a number of its own', () => {
    const css = read('outliner.css')
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`)
      expect(start, selector).toBeGreaterThan(-1)
      return css.slice(start, css.indexOf('}', start))
    }
    expect(rule('.attachment-image:not([data-sized]) > img')).toContain('max-height: var(--attachment-preview-max-height)')
    expect(rule('.attachment-figure--video:not([data-sized]) > video')).toContain('max-height: var(--attachment-preview-max-height)')
  })
})

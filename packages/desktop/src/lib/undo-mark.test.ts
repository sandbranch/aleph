// @vitest-environment jsdom
// The wash an undo leaves arrives at full strength and fades (design-system
// D44): its one keyframe is pinned at offset 0, since a lone keyframe with no
// offset sits at 1 and plays the wash backwards.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { markTouched } from './undo-mark.js'

afterEach(() => {
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('style')
})

describe('markTouched', () => {
  it('starts the wash at offset 0 so it fades out instead of in', () => {
    document.documentElement.style.setProperty('--accent-wash', 'rgb(10, 20, 30)')
    document.documentElement.style.setProperty('--motion-mark', '600ms')
    document.body.innerHTML = '<div class="outline-item-row" data-row-block-id="b1"></div>'
    const row = document.querySelector<HTMLElement>('.outline-item-row')
    if (row === null) throw new Error('no row')
    const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({ finished: new Promise(() => {}), id: '' }))
    Object.assign(row, { animate, getAnimations: () => [] })
    markTouched({ blocks: ['b1'], placements: [] })
    expect(animate).toHaveBeenCalledTimes(1)
    const [frames, options] = animate.mock.calls[0] ?? []
    expect(frames).toEqual([{ backgroundColor: 'rgb(10, 20, 30)', offset: 0 }])
    expect(options?.duration).toBe(600)
    expect(row.hasAttribute('data-undo-mark')).toBe(true)
  })

  it('washes a formula’s title at rest, its editor out of sight (#1493)', () => {
    document.body.innerHTML = '<div class="hoist-title-run"><div class="hoist-title" data-block-id="b1"></div><span class="formula-rest">43.55</span></div>'
    const marked = [...document.querySelectorAll<HTMLElement>('.hoist-title, .formula-rest')]
    const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({ finished: new Promise(() => {}), id: '' }))
    for (const el of marked) Object.assign(el, { animate, getAnimations: () => [] })
    markTouched({ blocks: ['b1'], placements: [] })
    expect(marked.map((el) => el.hasAttribute('data-undo-mark'))).toEqual([true, true])
  })
})

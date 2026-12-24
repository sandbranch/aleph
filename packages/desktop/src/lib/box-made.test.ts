import { describe, expect, it } from 'vitest'
import { boxesMade, boxFadeAt } from './box-made.js'

describe('boxFadeAt', () => {
  it('gives null for a box nothing announced', () => {
    expect(boxFadeAt('bm-none', 120, 10)).toBeNull()
  })

  it('starts a fresh box at 0 and carries a second mount on from there', () => {
    boxesMade(['bm-a'], 0)
    expect(boxFadeAt('bm-a', 120, 10)).toBe(0)
    expect(boxFadeAt('bm-a', 120, 60)).toBe(50)
  })

  it('lets a box that mounts after the fade has ended stand whole', () => {
    boxesMade(['bm-b'], 0)
    expect(boxFadeAt('bm-b', 120, 10)).toBe(0)
    expect(boxFadeAt('bm-b', 120, 200)).toBeNull()
  })

  it('lets a box first mounted more than a second after the gesture stand whole', () => {
    boxesMade(['bm-c'], 0)
    expect(boxFadeAt('bm-c', 120, 1001)).toBeNull()
  })

  it('fades again when announced again after a fade', () => {
    boxesMade(['bm-d'], 0)
    expect(boxFadeAt('bm-d', 120, 10)).toBe(0)
    expect(boxFadeAt('bm-d', 120, 200)).toBeNull()
    boxesMade(['bm-d'], 300)
    expect(boxFadeAt('bm-d', 120, 310)).toBe(0)
  })
})

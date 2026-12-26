// The graph's colours, resolved from the tokens (docs/plans/graph-canvas.md).
//
// The SVG graph read `--node-tint`, `--edge-stroke` and the ink steps
// through the cascade; a canvas can't. So each paint is a CSS expression
// written to a probe element's `color` inside `.graph-view` and read back
// computed: CSS keeps doing the mixing (`color-mix` in oklab) and the theme
// pairs (`light-dark()`), so a colour change in tokens.css needs nothing
// here. The weights are the ones the stylesheet carried
// (docs/plans/tag-colours.md, "The palette"): a tinted block's disc is the
// tint mixed into the surface at `--graph-disc-mix`, an edge stop the tint
// at 26%, a tag's ring the full tint.

import type { TagColorValue } from '@aleph/shared'
import { tagInkVar, tagTintVar } from './tag-tint.js'

interface TintPaints {
  /** The full tint: a tag's ring, and every lit colour. */
  tint: string
  /** A tinted block's disc at rest. */
  disc: string
  /** A tinted edge's stop at rest. */
  stop: string
}

export interface GraphPaints {
  surface: string
  inkMuted: string
  inkFaint: string
  inkGhost: string
  ruleStrong: string
  accent: string
  tints: ReadonlyMap<TagColorValue, TintPaints>
  /** Each lit colour, a tint or the accent, by the ink words take in it: one that reads on the surface. */
  inks: ReadonlyMap<string, string>
  /** The label face, as the container computes it. */
  family: string
  /** The bold weight, as `--weight-semibold` computes. */
  semibold: string
  /** The fades' durations in ms: in over base, out over slow; the far view's links cross-fade over quick. */
  motionQuick: number
  motionBase: number
  motionSlow: number
  /** The fades' curve, `--ease-out`'s four numbers. */
  ease: [number, number, number, number]
}

const DEFAULT_EASE: [number, number, number, number] = [0.16, 0.84, 0.28, 1]

function durationMs(raw: string, fallback: number): number {
  const s = raw.trim()
  if (s.endsWith('ms')) return Number.parseFloat(s) || fallback
  if (s.endsWith('s')) return (Number.parseFloat(s) || fallback / 1000) * 1000
  return fallback
}

function easeOf(raw: string): [number, number, number, number] {
  const m = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(raw)
  if (!m) return DEFAULT_EASE
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
}

/**
 * Resolve every paint the graph draws with, against `host` (the
 * `.graph-view` container, whose `--graph-disc-mix` the disc mix reads).
 * `names` are the tag colours in use, a colour once however many tags
 * wear it.
 *
 * Each paint has a probe of its own, and every probe is in place before the
 * first is read, so one style pass answers them all. One probe written and
 * read in turn cost a pass a paint, three for each tag colour, and each pass
 * restyled the whole view: a drag on a Settings colour strip, the Graph
 * kept behind the page, ran 177 of them a step (2026-11-22).
 */
export function resolveGraphPaints(host: HTMLElement, names: Iterable<TagColorValue>): GraphPaints {
  const probes: HTMLSpanElement[] = []
  const probe = (expr: string): HTMLSpanElement => {
    const span = document.createElement('span')
    span.style.position = 'absolute'
    span.style.visibility = 'hidden'
    span.style.pointerEvents = 'none'
    span.style.color = expr
    probes.push(span)
    return span
  }
  const tintProbes = [...new Set(names)].map(name => {
    const tint = tagTintVar(name)
    return {
      name,
      tint: probe(tint),
      ink: probe(tagInkVar(name)),
      disc: probe(`color-mix(in oklab, ${tint} var(--graph-disc-mix), var(--surface))`),
      stop: probe(`color-mix(in oklab, ${tint} 26%, var(--surface))`),
    }
  })
  const base = {
    surface: probe('var(--surface)'),
    inkMuted: probe('var(--ink-muted)'),
    inkFaint: probe('var(--ink-faint)'),
    inkGhost: probe('var(--ink-ghost)'),
    ruleStrong: probe('var(--rule-strong)'),
    accent: probe('var(--color-accent)'),
    accentInk: probe('var(--tag-ink-default)'),
  }
  host.append(...probes)
  const color = (el: HTMLElement): string => getComputedStyle(el).color
  try {
    const tints = new Map<TagColorValue, TintPaints>()
    for (const t of tintProbes) tints.set(t.name, { tint: color(t.tint), disc: color(t.disc), stop: color(t.stop) })
    const inks = new Map<string, string>([[color(base.accent), color(base.accentInk)]])
    for (const t of tintProbes) inks.set(color(t.tint), color(t.ink))
    const hostStyle = getComputedStyle(host)
    const rootStyle = getComputedStyle(document.documentElement)
    return {
      surface: color(base.surface),
      inkMuted: color(base.inkMuted),
      inkFaint: color(base.inkFaint),
      inkGhost: color(base.inkGhost),
      ruleStrong: color(base.ruleStrong),
      accent: color(base.accent),
      tints,
      inks,
      family: hostStyle.fontFamily,
      semibold: rootStyle.getPropertyValue('--weight-semibold').trim() || '600',
      motionQuick: durationMs(rootStyle.getPropertyValue('--motion-quick'), 120),
      motionBase: durationMs(rootStyle.getPropertyValue('--motion-base'), 180),
      motionSlow: durationMs(rootStyle.getPropertyValue('--motion-slow'), 280),
      ease: easeOf(rootStyle.getPropertyValue('--ease-out')),
    }
  } finally {
    for (const p of probes) p.remove()
  }
}

export type Rgba = [number, number, number, number]

/**
 * A resolved colour's channels, for the fades: read through a 1×1 canvas,
 * so any colour the engine parses converts, `oklab()` and `color()` alike.
 * Cached by string. Without a 2D context (a test runtime), `rgb()` and
 * `rgba()` parse and anything else reads as opaque grey.
 */
export class ColorChannels {
  private readonly cache = new Map<string, Rgba>()
  private ctx: CanvasRenderingContext2D | null | undefined

  of(css: string): Rgba {
    const hit = this.cache.get(css)
    if (hit) return hit
    const out = this.read(css)
    this.cache.set(css, out)
    return out
  }

  private read(css: string): Rgba {
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(css)
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
    if (this.ctx === undefined) {
      this.ctx = typeof document === 'undefined'
        ? null
        : document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    }
    const ctx = this.ctx
    if (!ctx) return [128, 128, 128, 1]
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = css
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    const a = Number(d[3]) / 255
    // The store is premultiplied: undo it for a translucent colour.
    if (a > 0 && a < 1) return [Number(d[0]) / a, Number(d[1]) / a, Number(d[2]) / a, a]
    return [Number(d[0]), Number(d[1]), Number(d[2]), a]
  }
}

/** `a` toward `b` by `t`, in sRGB, as the CSS transitions interpolated. */
export function mixRgba(a: Rgba, b: Rgba, t: number): string {
  if (t <= 0) return rgbaString(a)
  if (t >= 1) return rgbaString(b)
  const u = 1 - t
  return rgbaString([
    a[0] * u + b[0] * t,
    a[1] * u + b[1] * t,
    a[2] * u + b[2] * t,
    a[3] * u + b[3] * t,
  ])
}

function rgbaString([r, g, b, a]: Rgba): string {
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`
}

/**
 * A cubic Bézier easing from its two control points, as CSS reads
 * `cubic-bezier(x1, y1, x2, y2)`: `t` in 0..1 to progress in 0..1.
 */
export function cubicBezier([x1, y1, x2, y2]: readonly [number, number, number, number]): (t: number) => number {
  const ax = 1 - 3 * x2 + 3 * x1
  const bx = 3 * x2 - 6 * x1
  const cx = 3 * x1
  const ay = 1 - 3 * y2 + 3 * y1
  const by = 3 * y2 - 6 * y1
  const cy = 3 * y1
  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u
  const slopeX = (u: number) => (3 * ax * u + 2 * bx) * u + cx
  return (t: number) => {
    if (t <= 0) return 0
    if (t >= 1) return 1
    // Newton's method on x, then a bisection fallback.
    let u = t
    for (let i = 0; i < 8; i++) {
      const dx = sampleX(u) - t
      if (Math.abs(dx) < 1e-6) return sampleY(u)
      const d = slopeX(u)
      if (Math.abs(d) < 1e-6) break
      u -= dx / d
    }
    let lo = 0
    let hi = 1
    u = t
    while (hi - lo > 1e-6) {
      u = (lo + hi) / 2
      if (sampleX(u) < t) lo = u
      else hi = u
    }
    return sampleY(u)
  }
}

// The inks' contrast floors (backlog #1807), computed from tokens.css itself.
//
// Text that must be read takes `--ink-muted`, which holds 4.5:1 on every
// ground the app paints. `--ink-faint` and `--ink-ghost` are for decoration:
// the glyphs, strokes and chevrons that carry no words, and a control that is
// switched off. A chip's name takes its own ink, `--tag-<name>-ink`, which holds
// 4.5:1 on every ground a chip stands on. Under `prefers-contrast: more` each
// ink takes a step that holds a higher floor.
//
// The test reads the custom properties out of tokens.css, resolves their
// `var()` and `calc()` at the default appearance, and converts each OKLCH to
// the sRGB a screen shows. Where a token can't be read this way (a
// `color-mix` over a variable ground) its ground is built here from the same
// numbers.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { oklchToRgb } from '../lib/appearance-color.js'

const DIR = import.meta.dirname
const TOKENS = readFileSync(join(DIR, 'tokens.css'), 'utf8')

type Theme = 'light' | 'dark'
type Rgb = readonly [number, number, number]

/** The declarations of the first block that starts with `selector`, to its closing brace. */
function block(source: string, selector: string, from = 0): Map<string, string> {
  const start = source.indexOf(selector, from)
  expect(start, selector).toBeGreaterThan(-1)
  const end = source.indexOf('\n}', start)
  const out = new Map<string, string>()
  const body = source.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of body.matchAll(/^\s*(--[\w-]+)\s*:\s*([^;]+);/gm)) out.set(m[1] ?? '', (m[2] ?? '').replace(/\s+/g, ' ').trim())
  return out
}

const base = block(TOKENS, ':root {')
const moreAt = TOKENS.indexOf('@media (prefers-contrast: more)')
const more = new Map(base)
// The media block's first rule is the one for `:root`: its values replace the base's.
for (const [k, v] of block(TOKENS, ':root {', moreAt)) more.set(k, v)

/** Splits `a, b` at the top level. */
function topLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let last = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(last, i).trim())
      last = i + 1
    }
  }
  parts.push(text.slice(last).trim())
  return parts
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value')
  return value
}

/** `a + b * c - d / e` over plain numbers, left to right with * and / first. */
function arithmetic(expr: string): number {
  const tokens = expr.match(/\d*\.?\d+|[-+*/]/g) ?? []
  const terms: number[] = []
  let sign = 1
  let term: number | null = null
  let op = '*'
  for (const t of tokens) {
    if (/^[-+*/]$/.test(t)) {
      if (term === null && (t === '-' || t === '+')) sign *= t === '-' ? -1 : 1
      else if (t === '+' || t === '-') {
        terms.push(sign * must(term))
        term = null
        sign = t === '-' ? -1 : 1
        op = '*'
      } else op = t
    } else {
      const n = Number(t)
      term = term === null ? n : op === '*' ? term * n : term / n
    }
  }
  if (term !== null) terms.push(sign * term)
  return terms.reduce((a, b) => a + b, 0)
}

/** A value with its `var()`s replaced and its `calc()`s worked out. */
function resolve(value: string, tokens: Map<string, string>): string {
  let out = value
  for (let n = 0; n < 12 && out.includes('var('); n++) {
    out = out.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const found = tokens.get(name)
      expect(found, `${name} is declared`).toBeDefined()
      return found ?? ''
    })
  }
  for (let n = 0; n < 8 && out.includes('calc('); n++) {
    out = out.replace(/calc\(([^()]*)\)/g, (_, expr: string) => {
      expect(/^[\d.\s+\-*/]+$/.test(expr), `calc(${expr}) is arithmetic`).toBe(true)
      return String(arithmetic(expr))
    })
  }
  return out
}

function toRgb(value: string, theme: Theme, tokens: Map<string, string>): Rgb {
  let text = resolve(value, tokens)
  while (text.startsWith('light-dark(')) {
    const [light, dark] = topLevel(text.slice('light-dark('.length, -1))
    text = (theme === 'light' ? light : dark) ?? ''
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(text)
  if (hex) {
    const n = Number.parseInt(hex[1] ?? '', 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const ok = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(text)
  expect(ok, `${value} resolves to an oklch (${text})`).not.toBeNull()
  return oklchToRgb(Number(ok?.[1]), Number(ok?.[2]), Number(ok?.[3]))
}

const lin = (v: number) => {
  const c = v / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const luminance = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** sRGB mixed at `share` of the top, as `color-mix(in srgb)` over a ground does. */
const over = (top: Rgb, share: number, ground: Rgb): Rgb => {
  const mix = (k: 0 | 1 | 2) => top[k] * share + ground[k] * (1 - share)
  return [mix(0), mix(1), mix(2)]
}

function oklab([r, g, b]: Rgb): [number, number, number] {
  const [lr, lg, lb] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}
function fromOklab([L, a, b]: [number, number, number]): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const gamma = (v: number) => {
    const c = Math.min(1, Math.max(0, v))
    return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255)
  }
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}
/** `color-mix(in oklab, top share, ground)`: a wash of a tint on a ground. */
function wash(top: Rgb, share: number, ground: Rgb): Rgb {
  const [t, g] = [oklab(top), oklab(ground)]
  return fromOklab([0, 1, 2].map((i) => (t[i] ?? 0) * share + (g[i] ?? 0) * (1 - share)) as [number, number, number])
}

const WASH: Record<Theme, number> = { light: 0.1, dark: 0.14 }
const themes: Theme[] = ['light', 'dark']

/** The grounds the app's text sits on, in `tokens` (the base's, or Increase Contrast's). */
function grounds(theme: Theme, tokens: Map<string, string>): Record<string, Rgb> {
  const at = (name: string) => toRgb(tokens.get(name) ?? '', theme, tokens)
  const surface = at('--surface')
  const page = at('--ground')
  const ink = at('--ink')
  return {
    surface,
    ground: page,
    sunken: at('--surface-sunken'),
    hover: at('--surface-hover'),
    active: at('--surface-active'),
    code: over(ink, 0.07, surface),
    selected: over(ink, 0.1, page),
    'accent wash': at('--accent-wash'),
    'accent wash, hovered': at('--accent-wash-hover'),
  }
}

const inkOf = (name: string, theme: Theme, tokens: Map<string, string>) => toRgb(tokens.get(name) ?? '', theme, tokens)

describe('the inks', () => {
  for (const theme of themes) {
    it(`hold their floors on every ground, ${theme}`, () => {
      for (const [ground, rgb] of Object.entries(grounds(theme, base))) {
        expect(contrast(inkOf('--ink', theme, base), rgb), `ink on ${ground}`).toBeGreaterThanOrEqual(11)
        expect(contrast(inkOf('--ink-muted', theme, base), rgb), `muted on ${ground}`).toBeGreaterThanOrEqual(4.5)
      }
      // The faint and ghost inks sit below the text floor by design; they keep their order.
      const surface = must(grounds(theme, base).surface)
      const ratios = ['--ink', '--ink-muted', '--ink-faint', '--ink-ghost'].map((n) => contrast(inkOf(n, theme, base), surface))
      expect(ratios).toEqual([...ratios].sort((a, b) => b - a))
    })

    it(`take a stronger step under Increase Contrast, ${theme}`, () => {
      for (const [ground, rgb] of Object.entries(grounds(theme, more))) {
        expect(contrast(inkOf('--ink', theme, more), rgb), `ink on ${ground}`).toBeGreaterThanOrEqual(12)
        expect(contrast(inkOf('--ink-muted', theme, more), rgb), `muted on ${ground}`).toBeGreaterThanOrEqual(7)
        expect(contrast(inkOf('--ink-faint', theme, more), rgb), `faint on ${ground}`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(inkOf('--ink-ghost', theme, more), rgb), `ghost on ${ground}`).toBeGreaterThanOrEqual(3)
      }
      const surface = must(grounds(theme, base).surface)
      for (const name of ['--ink', '--ink-muted', '--ink-faint', '--ink-ghost']) {
        expect(contrast(inkOf(name, theme, more), surface), name).toBeGreaterThan(contrast(inkOf(name, theme, base), surface))
      }
    })
  }

  it('gives a tagged bullet the lightness its step has', () => {
    // The `-l` numbers follow the inks under Increase Contrast, as they do at rest.
    for (const step of ['muted', 'faint', 'ghost']) {
      const pair = /^light-dark\(oklch\((calc\(.+?\)\)|[\d.]+) [\d.]+ var\(--chrome-h\)\), oklch\(([\d.]+) /.exec(more.get(`--ink-${step}`) ?? '')
      expect(pair, step).not.toBeNull()
      expect([pair?.[1], pair?.[2]]).toContain(more.get(`--ink-${step}-l`))
    }
  })
})

const NAMES = ['neutral', 'purple', 'cyan', 'teal', 'magenta', 'red', 'maroon', 'green', 'blue', 'pink', 'yellow', 'aqua']

describe('a chip', () => {
  for (const theme of themes) {
    it(`holds 4.5:1 for its name on every ground its wash stands on, ${theme}`, () => {
      for (const name of NAMES) {
        const tint = toRgb(base.get(`--tag-${name}`) ?? '', theme, base)
        for (const [mode, tokens, floor] of [
          ['rest', base, 4.5],
          ['Increase Contrast', more, 7],
        ] as const) {
          const ink = toRgb(tokens.get(`--tag-${name}-ink`) ?? '', theme, tokens)
          for (const [ground, rgb] of Object.entries(grounds(theme, tokens))) {
            // The chip's wash, and the ground itself where a name stands bare (a tooltip, a swatch).
            expect(contrast(ink, wash(tint, WASH[theme], rgb)), `${name} on its wash over ${ground}, ${mode}`).toBeGreaterThanOrEqual(floor)
            expect(contrast(ink, rgb), `${name} on ${ground}, ${mode}`).toBeGreaterThanOrEqual(floor)
          }
        }
      }
    })

    it(`holds it for a tag with no colour, ${theme}`, () => {
      for (const [mode, tokens, floor] of [
        ['rest', base, 4.5],
        ['Increase Contrast', more, 7],
      ] as const) {
        const ink = toRgb(tokens.get('--tag-ink-default') ?? '', theme, tokens)
        const accent = toRgb(tokens.get('--accent') ?? '', theme, tokens)
        for (const [ground, rgb] of Object.entries(grounds(theme, tokens))) {
          expect(contrast(ink, wash(accent, WASH[theme], rgb)), `accent chip on ${ground}, ${mode}`).toBeGreaterThanOrEqual(floor)
        }
      }
    })

    it(`holds it for a colour of your own, at every hue, ${theme}`, () => {
      // Its tint sits at the lightness `CUSTOM_LIGHTNESS` gives (tag-tint.ts), its name at the token's.
      // Its wash over the lightest ground leaves least room under Increase Contrast, so that floor is 6.5.
      for (const [mode, tokens, floor] of [
        ['rest', base, 4.5],
        ['Increase Contrast', more, 6.5],
      ] as const) {
        const l = Number(tokens.get(`--tag-own-ink-l-${theme}`))
        for (let hue = 0; hue < 360; hue += 6) {
          const tint = oklchToRgb(theme === 'light' ? 0.5 : 0.74, 0.2, hue)
          const ink = oklchToRgb(l, 0.2, hue)
          for (const [ground, rgb] of Object.entries(grounds(theme, tokens))) {
            expect(contrast(ink, wash(tint, WASH[theme], rgb)), `hue ${hue} on ${ground}, ${mode}`).toBeGreaterThanOrEqual(floor)
          }
        }
      }
    })
  }
})

const DECORATION: Record<string, string[]> = {
  'graph.css': ['.graph-controls-chevron', '.graph-controls-action .icon'],
  'outliner.css': [
    '.formula-sign',
    '.inline-formula.is-open > .formula-mark',
    '.inline-formula.is-open > .formula-mark:last-child[data-formula-value]::after',
    '.formula-field.is-open .formula-field-mark',
    '.crumb--absent, .crumb--absent:hover',
    '.crumb-sep',
    '.connect-question-arrow',
    '.btn.code-block-copy',
    '.quote-page-mark',
    '.quote-page-mark.is-missing',
    '.sidebar-workspace-trigger-icon',
    '.sidebar-workspace-trigger:hover:not(:disabled) .sidebar-workspace-trigger-icon',
    '.global-search-icon',
    '.outline-item-add-row:hover .outline-item-add-toggle',
    '.outline-item-add-row:focus .outline-item-add-toggle',
    '.sidebar-folded-bar .titlebar-btn',
    '.btn.sidebar-item-action',
    '.sidebar-section-chevron',
    '.btn.remove-button',
    '.disclosure-toggle-icon',
    '.search-clause-drag-handle',
    'body[data-clause-dragging] .search-clause-drag-handle:hover',
    '.btn.link-label-reset',
    '.btn.view-chip-clear',
    '.btn.titlebar-tab-close',
  ],
  'pdf-viewer.css': ['.pdf-viewer-toolbar .pdf-viewer-btn:disabled'],
  'primitives.css': [
    '.btn:disabled, .workspace-setup-btn:disabled',
    '.input-box-icon',
    '.input:disabled, .input-box:has(:disabled)',
    '.property-decoration-multi',
    '.property-decoration-suggest',
    '.app-menu-icon',
    '.recent-workspace.is-missing .recent-workspace-name, .recent-workspace.is-missing .recent-workspace-dir',
    '.btn.recent-workspace-forget, .btn.recent-workspace-reveal',
    '.settings-row-bullet',
    '.settings-row-separator',
    '.inherited-field-mark',
  ],
}

describe('the faint and ghost inks', () => {
  it('colour decoration alone: a text that must be read takes the muted ink', () => {
    // Each place a stylesheet sets `color` to the faint or ghost ink is listed: a glyph, a chevron, a mark that
    // carries no words, or a control that is switched off. A new one fails until it is read and listed here.
    const found: Record<string, string[]> = {}
    for (const file of readdirSync(DIR)
      .filter((f) => f.endsWith('.css') && f !== 'tokens.css')
      .sort()) {
      const css = readFileSync(join(DIR, file), 'utf8')
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/(?<![-\w])color:\s*var\(--(?:ink-faint|ink-ghost|color-text-subdued|color-text-faint)\)/.test(m[2] ?? '')) continue
        const selector = (m[1] ?? '').split('*/').pop()?.replace(/\s+/g, ' ').trim() ?? ''
        ;(found[file] ??= []).push(selector)
      }
    }
    expect(found).toEqual(DECORATION)
  })
})

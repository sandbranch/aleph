// A tag's tint as CSS, and the blend of several (docs/plans/tag-colours.md).
//
// CSS does the mixing, so the theme switch and any later palette change
// need no code here: a tint is a `var()` and a blend is a `color-mix()`.

import { isCustomTagColor, normalTagColor, type TagColorValue, present } from '@aleph/shared'
import { maxChroma, oklchToRgb, rgbToOklch } from './appearance-color.js'

/**
 * A tag's colour as a CSS colour expression: one of the twelve, its
 * `--tag-<name>` token; one of your own, its hue and strength at the
 * lightness the tint takes on each theme's ground, the strength held where
 * the palette's is, so a chip's name and a bullet read as the palette's do
 * (your answers of 2026-11-13). The picked colour is the hue, not a shade.
 */
export function tagTintVar(color: TagColorValue): string {
  if (!isCustomTagColor(color)) return `var(--tag-${color})`
  return `light-dark(oklch(from ${color} ${CUSTOM_LIGHTNESS.light} min(c, ${CUSTOM_CHROMA}) h), oklch(from ${color} ${CUSTOM_LIGHTNESS.dark} min(c, ${CUSTOM_CHROMA}) h))`
}

/**
 * The ink a tag's chip draws its name in: the swatch's own, one of the twelve's
 * `--tag-<name>-ink`, the lightness at which the name holds 4.5:1 on every
 * ground a chip sits on (backlog #1807); one of your own, its hue and strength
 * at the lightness the names take, which Increase Contrast moves
 * (`--tag-own-ink-l-*`, `tokens.css`). The tint stays for the glyph, the
 * bullet and the wash.
 */
export function tagInkVar(color: TagColorValue): string {
  if (!isCustomTagColor(color)) return `var(--tag-${color}-ink)`
  return `light-dark(oklch(from ${color} var(--tag-own-ink-l-light) min(c, ${CUSTOM_CHROMA}) h), oklch(from ${color} var(--tag-own-ink-l-dark) min(c, ${CUSTOM_CHROMA}) h))`
}

/** Where a colour of your own sits in each theme: text on the surface at about 4.5:1, as the palette's names do. */
const CUSTOM_LIGHTNESS = { light: 0.5, dark: 0.74 }
/** The strongest a colour of your own draws, the palette's own top. */
const CUSTOM_CHROMA = 0.2

const hex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`

/**
 * A colour of your own from the picker's two strips
 * (docs/plans/tag-colour-picker.md): its hue in degrees, and its strength,
 * 0 to 1 of the palette's top; written as the drawer keeps it, at a
 * lightness between the themes' (each theme sets its own as it draws).
 */
export function ownTagColor(hue: number, strength: number): TagColorValue {
  const l = (CUSTOM_LIGHTNESS.light + CUSTOM_LIGHTNESS.dark) / 2
  return normalTagColor(hex(oklchToRgb(l, Math.min(strength * CUSTOM_CHROMA, maxChroma(l, hue)), hue))) ?? 'neutral'
}

/** A colour of your own read back onto the strips: its hue, and its strength of the palette's top. */
export function ownTagHueStrength(color: string): { hue: number; strength: number } {
  const n = Number.parseInt(color.replace('#', ''), 16)
  const { c, h } = rgbToOklch((n >> 16) & 255, (n >> 8) & 255, n & 255)
  return { hue: h, strength: Math.min(1, c / CUSTOM_CHROMA) }
}

/** The ink a colour of your own draws in `theme`, sRGB 0–255: what the picker's strips paint. */
export function ownTagInk(hue: number, strength: number, theme: 'light' | 'dark'): [number, number, number] {
  const l = CUSTOM_LIGHTNESS[theme]
  return oklchToRgb(l, Math.min(strength * CUSTOM_CHROMA, maxChroma(l, hue)), hue)
}

/**
 * One colour for a row with several tags, their mix in oklch: the lightness
 * and the strength hold, and the hue lands between theirs, the shorter way
 * round, so the mix reads as a colour (your answer of 2026-11-13: "a green
 * one and a blue one would render the node's bullet green"; XPTO's yellow
 * #iniciativa and blue #reunião make a green). Until then the mix was in
 * oklab, where opposed hues cancel toward grey, so a two-tag row couldn't
 * pass for a third tag; it read as a dim grey-blue instead.
 *
 * Nested mixes with weights that give each tag an equal share: the
 * accumulated mix of k-1 tags takes (k-1)/k against the k-th, so
 * `mix(mix(a, b) 66.67%, c)` for three. One tint comes back as it is; no
 * tints give null.
 */
export function blendTagTints(tints: readonly string[]): string | null {
  if (tints.length === 0) return null
  let mixed = present(tints[0])
  for (let k = 2; k <= tints.length; k++) {
    const share = k === 2 ? '' : ` ${Number((((k - 1) / k) * 100).toFixed(2))}%`
    mixed = `color-mix(in oklch, ${mixed}${share}, ${present(tints[k - 1])})`
  }
  return mixed
}

/**
 * The fill of a bullet's halo for a row with several tags (the backlog's
 * 01a1fe5d-4, your spec): a conic gradient through the tags' colours, in the
 * order they stand on the row, evenly spaced from 12 o'clock, the first
 * colour repeated as the last stop so the circle closes with no seam, and
 * blended in oklab, where far-apart hues keep an even brightness. Each stop
 * is the tint at the halo's step (`--halo-l`, the bullet's ladder,
 * `outliner.css`), as the glyph takes it, so one tag's halo and a mix's are
 * the same weight. Null for fewer than two tints: one tag's halo is a solid
 * disc in its colour, which the glyph's own colour already draws.
 */
export function haloGradient(tints: readonly string[]): string | null {
  if (tints.length < 2) return null
  const stop = (tint: string) => `oklch(from ${tint} var(--halo-l) c h)`
  const stops = [...tints, present(tints[0])].map(stop)
  return `conic-gradient(in oklab from 0deg, ${stops.join(', ')})`
}

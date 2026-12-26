// The one way a page is written. Everything a stranger wrote passes through `escapeHtml`,
// because `html` escapes each value it is given unless `html` itself made it.

/**
 * Markup that `html` made. Its mark is the private field, which only this class can put on
 * an object, so nothing that arrives in a parsed document can pass for it.
 */
class Markup {
  readonly #text: string

  constructor(text: string) {
    this.#text = text
  }

  /** The text of `value` when `html` made it, else null. */
  static textOf(value: unknown): string | null {
    return typeof value === 'object' && value !== null && #text in value ? value.#text : null
  }

  toString(): string {
    return this.#text
  }
}

// Only the type leaves this file, so no other file can make markup of a text it was handed.
export type { Markup as Html }

/** What `html` takes: text to escape, markup to keep, or a list of either. */
type Value = string | number | Markup | readonly Value[]

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** `text` as it is written between tags or inside a quoted attribute. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character)

function written(value: unknown): string {
  if (Array.isArray(value)) return value.map(written).join('')
  return Markup.textOf(value) ?? escapeHtml(String(value))
}

/** A template of markup. An attribute that takes a value is written in quotes. */
export function html(strings: TemplateStringsArray, ...values: Value[]): Markup {
  return new Markup(strings.reduce((out, part, at) => out + written(values[at - 1]) + part))
}

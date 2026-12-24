// A building block is drawn by its component, or this test fails.
//
// A review of 2026-11-21 found incoherent instances of what should be the
// same UI component. Twenty-nine text fields
// drew their look through nine classes of their own, and each time a field
// was added it copied the nearest one. A convention didn't hold it. This does.
//
// `components/buttons/TextInput.tsx` draws every text field, and the "Text
// field" block of `primitives.css` is the one place its box is painted
// (design-system D136; docs/plans/frontend-pass.md). Two rules hold that:
//
//   1. No `<input>` is written by hand outside TextInput (a checkbox, radio,
//      range, colour, file or hidden input is not a text field). The one
//      `<textarea>` is a note drawn as text.
//   2. No stylesheet but primitives.css gives a field's class a box: a height,
//      an edge, a corner, a fill or a shadow. A caller's class sets layout
//      (position, margin, width, flex) and nothing of the look.
//
// `components/buttons/Button.tsx` draws every command button (D138), by the
// same two rules:
//
//   3. No class token `btn` or `btn--…` is written outside Button: a button
//      that wants the look takes it from the component.
//   4. No stylesheet but primitives.css gives a `btn` class, or a class passed
//      to `<Button>`, a box: a caller's class sets layout and nothing of the
//      look. What a caller still paints is named in ALLOWED_BUTTON_CSS, which
//      the conversions of part 4b shrink.
//
// `components/buttons/Select.tsx` draws every dropdown (D139):
//
//   5. No `<select>` is written outside Select.
//   6. No stylesheet but primitives.css gives `.select`, or a class passed to
//      `<Select>`, a box. A caller's class sets layout alone.
//
// `components/EmptyState.tsx` draws every empty state (D140):
//
//   7. No element wears a class ending `-empty` or `-none` unless it is an
//      `<EmptyState>`. A state modifier (`is-empty`, `is-none`, `--empty`) is
//      no empty state and stands aside.
//
// One pressed look reaches every toggle (D146):
//
//   8. No `aria-pressed` is written by hand outside Button: a toggle is
//      `<Button pressed>`.
//   9. A `<Button>` that shows a panel (`aria-expanded`) is `pressed` while it
//      does.
//  10. No stylesheet paints `[aria-pressed…]`.
//  11. `--pressed-wash` and its hover are painted in the named places alone,
//      each with the accent's ink.
//
// Every allow-list may SHRINK and never grow, and a dead entry fails.
//
// If you are here because the test failed: use `<TextInput>` (look, size,
// dense, search, floating) or `<Button>` (variant, size, iconOnly, round) and
// move the look you wanted into a prop or into primitives.css. Adding to an
// allow-list is the wrong fix unless the component cannot draw it, and then
// the component grows, not the list.

import { readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cssRules, filesUnder } from '../../test-support/css-rule.js'
import { present } from '@aleph/shared'

const ROOT = resolve(process.cwd(), 'src')
const STYLES = join(ROOT, 'styles')

/** `file className` of a raw `<input>` that TextInput can't draw. Starts empty. */
const ALLOWED_RAW_INPUTS = new Set<string>([])

/** `file: selector` of a rule outside primitives.css that styles a field's box. Starts empty. */
const ALLOWED_FIELD_CSS = new Set<string>([])

/**
 * `file: selector` of a rule outside primitives.css that styles a command
 * button's box. Found when the guard was written (2026-11-22): a button on glass (the lightbox's close), the PDF
 * toolbar's own button size, the image menu's glass buttons, and two buttons sized by their row (Trash's
 * action, the page title's View button). Each goes when its button's own
 * variant or size can say it.
 */
const ALLOWED_BUTTON_CSS = new Set<string>([
  'outliner.css: .trash-entry-line .trash-entry-action',
  'outliner.css: .btn.attachment-image-btn',
  'outliner.css: .btn.attachment-image-btn:hover:not(:disabled)',
  'outliner.css: .attachment-lightbox--image .attachment-lightbox-close',
  'outliner.css: .attachment-lightbox--image .attachment-lightbox-close:hover:not(:disabled)',
  'outliner.css: .hoist-title-wrapper > .page-view-button, .section-title-wrapper > .page-view-button',
  'pdf-viewer.css: .pdf-viewer-toolbar .pdf-viewer-btn',
  'pdf-viewer.css: .pdf-viewer-toolbar .pdf-viewer-btn:disabled',
])

/**
 * Classes of a `<button>` that is not a command button: it is a row in a menu,
 * a chip, a word you can press, or a control with its own look (docs/plans/
 * frontend-pass.md, the Buttons table). A new class here is a new building
 * block: it wants a component of its own (MenuItem, Chip), so the list may
 * shrink and never grow.
 */
const BUTTON_ROLES = new Set<string>([
  // Rows in a menu, a picker or a list.
  'app-menu-item', 'block-context-menu-item', 'mention-autocomplete-item', 'mention-autocomplete-create', 'global-search-item',
  'settings-popover-item', 'picker-item', 'map-search-row', 'map-places-here-row', 'emoji-panel-emoji', 'tag-swatches-item',
  // Chips.
  'view-chip', 'file-chip', 'date-property-trigger', 'quote-page-mark', 'block-reference-count', 'block-tag-name', 'block-tag-remove',
  'search-clause-chip-label', 'search-clause-chip-remove',
  // Words that can be pressed.
  'settings-row-value', 'binding-required-word', 'inherited-field-source', 'hoist-title-also', 'page-made-in-place', 'view-group-head',
  'day-heading-label', 'sidebar-row-name', 'titlebar-tab-title', 'crumb-more', 'crumb', 'map-credit-link', 'date-value-picker-end',
  // Controls with a look of their own.
  'task-checkbox', 'sidebar-item', 'sidebar-section-head', 'sidebar-workspace-trigger', 'disclosure-toggle',
  'pdf-viewer-thumb', 'web-embed-card', 'overlay-surface', 'workspace-setup-btn', 'calendar-date-picker-cell',
  'code-block-language', // the code block's language picker
  'graph-controls-header', // a disclosure header (a shared one if a second appears)
  'search-setup-combinator', // a segmented toggle; onto SegmentedControl in a later pass
  'map-pin', 'map-dot', // map markers
])

/** `file: selector` of a rule outside primitives.css that styles a select's box. Starts empty. */
const ALLOWED_SELECT_CSS = new Set<string>([])

/** Classes ending `-empty` or `-none` on an element that is no empty state: a placeholder inside a control, a panel's name. */
const ALLOWED_EMPTY_CLASSES = new Set<string>([
  'date-property-empty', // "Pick a date", a span inside the date trigger's button
  'map-empty', // the Map's "No places yet" panel: a card with an action, named by its spec
])

/** The `<textarea>`s: a block's note, drawn as text in the row, with no box; and the field primitive's multi-line form. */
const RAW_TEXTAREAS = new Set([
  'components/BlockNote.tsx',
  // The field primitive's multi-line form, for text a person types in several lines, such as a recovery sheet.
  'components/buttons/TextInput.tsx',
])

const NOT_TEXT = new Set(['checkbox', 'radio', 'range', 'color', 'file', 'hidden'])

const BOX_PROPS = ['height', 'min-height', 'border', 'border-color', 'border-width', 'border-radius', 'background', 'background-color', 'box-shadow']

const FIELD_BASE = ['input', 'input-box', 'input-box-control', 'input--bare', 'input--inline', 'input--word', 'input--large', 'input--dense', 'input--floating']

const sources = filesUnder(ROOT)
  .filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))
  .map((f) => ({ file: relative(ROOT, f), text: stripComments(readFileSync(f, 'utf8')) }))

/** Comments off (a `//` counts only at a line start or after whitespace, so a URL stays). */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** The attributes of the tag opening at `from`, up to its closing `>` outside braces and quotes. */
function attributesAt(text: string, from: number): string {
  let depth = 0
  let quote = ''
  for (let i = from; i < text.length; i++) {
    const ch = present(text[i])
    if (quote) {
      if (ch === '\\') i++
      else if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'" || (depth > 0 && ch === '`')) quote = ch
    else if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (ch === '>' && depth === 0) return text.slice(from, i)
  }
  return text.slice(from)
}

function tagsOf(text: string, name: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(new RegExp(`<${name}(?=[\\s/])`, 'g'))) out.push(attributesAt(text, present(m.index) + m[0].length))
  return out
}

function literal(attrs: string, prop: string): string | null {
  const m = new RegExp(`(?:^|\\s)${prop}=(?:"([^"]*)"|\\{'([^']*)'\\})`).exec(attrs)
  return m ? (m[1] ?? m[2] ?? '') : null
}

function rawInputs(): Array<{ file: string; className: string; type: string | null }> {
  const out: Array<{ file: string; className: string; type: string | null }> = []
  for (const { file, text } of sources) {
    if (file === 'components/buttons/TextInput.tsx') continue
    for (const attrs of tagsOf(text, 'input')) {
      out.push({ file, className: literal(attrs, 'className') ?? '{expression}', type: literal(attrs, 'type') })
    }
  }
  return out
}

/** The class tokens of one tag: a literal's words, or the words an expression spells (a template's literal parts, quoted strings). */
function classTokens(attrs: string, props: string[]): string[] {
  const out: string[] = []
  for (const prop of props) {
    for (const token of (literal(attrs, prop) ?? '').split(/\s+/)) if (token) out.push(token)
    const expr = new RegExp(`${prop}=\\{([^}]*(?:\\{[^}]*\\}[^}]*)*)\\}`).exec(attrs)?.[1]
    if (expr) for (const m of expr.matchAll(/[\w-]+(?:[\w -]*)/g)) for (const token of m[0].split(/\s+/)) if (/^[a-z][\w-]*$/.test(token)) out.push(token)
  }
  return out
}

/** The classes a component's tags are given (a literal, or the words an expression spells), plus a base. */
function classesGivenTo(components: string[], base: Iterable<string>, props = ['className', 'boxClassName']): Set<string> {
  const out = new Set(base)
  for (const { text } of sources) {
    for (const name of components) {
      for (const attrs of tagsOf(text, name)) {
        for (const token of classTokens(attrs, props)) out.add(token)
      }
    }
  }
  return out
}

const fieldClasses = () => classesGivenTo(['TextInput'], FIELD_BASE)
/** `btn`, `btn--…`, and what a caller passes a Button (a state's `is-…` and `has-…` are shared by other elements). */
const BUTTON_PASSED = ['Button', 'MotionButton']
const passedToButtons = () => new Set([...classesGivenTo(BUTTON_PASSED, [], ['className'])].filter((c) => !/^(is|has)-/.test(c)))
const isButtonClass = (passed: Set<string>) => (c: string) => /^btn(--[\w-]+)?$/.test(c) || passed.has(c)

/** Split at the top level only: commas and combinators inside `:not(…)` stay. */
function splitTop(text: string, separators: RegExp): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++
    if (ch === ')' || ch === ']') depth--
    if (depth === 0 && separators.test(ch)) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  parts.push(cur)
  return parts.filter((p) => p.trim() !== '')
}

function boxRules(isFieldClass: (c: string) => boolean): string[] {
  const found: string[] = []
  for (const { file, selector, body } of cssRules(STYLES, (f) => f !== 'primitives.css' && f !== 'tokens.css')) {
    const declared = BOX_PROPS.filter((p) => new RegExp(`(^|;|\\s)${p}\\s*:`).test(body))
    if (declared.length === 0) continue
    for (const part of splitTop(selector, /,/)) {
      const last = splitTop(part.trim(), /[\s>+~]/).pop() ?? ''
      const compound = last.replace(/::?[\w-]+(\([^)]*\))?/g, '')
      const hit = [...compound.matchAll(/\.([\w-]+)/g)].some((c) => isFieldClass(present(c[1])))
      if (hit) found.push(`${file}: ${selector}`)
    }
  }
  return [...new Set(found)]
}

describe('a text field is drawn by TextInput', () => {
  it('no text field is drawn by hand', () => {
    const unexpected = rawInputs()
      .filter((i) => !(i.type !== null && NOT_TEXT.has(i.type)))
      .filter((i) => !ALLOWED_RAW_INPUTS.has(`${i.file} ${i.className}`))
      .map((i) => `${i.file}: <input className="${i.className}">`)
    expect(
      unexpected,
      'A text field is drawn by hand. Use `<TextInput>` (components/buttons/TextInput.tsx): look, size, dense, ' +
        'search, floating. Adding to ALLOWED_RAW_INPUTS is the wrong fix unless TextInput cannot draw it.',
    ).toEqual([])
  })

  it('the one textarea is the note', () => {
    const files = sources.filter((s) => tagsOf(s.text, 'textarea').length > 0).map((s) => s.file)
    expect(files.filter((f) => !RAW_TEXTAREAS.has(f)), 'A textarea is drawn by hand: it is a text field. Use TextInput, or name it in RAW_TEXTAREAS with the reason.').toEqual([])
  })

  it('the raw-input allow-list has no dead entries', () => {
    const standing = new Set(rawInputs().map((i) => `${i.file} ${i.className}`))
    expect([...ALLOWED_RAW_INPUTS].filter((k) => !standing.has(k)), 'ALLOWED_RAW_INPUTS names an input that is gone: delete the entry').toEqual([])
  })

  it('no stylesheet styles a text field\'s box outside primitives.css', () => {
    const unexpected = boxRules((c) => fieldClasses().has(c)).filter((r) => !ALLOWED_FIELD_CSS.has(r))
    expect(
      unexpected,
      'A field\'s look lives in primitives.css, once. Use a TextInput prop; a caller\'s class may set layout ' +
        '(position, margin, width, flex) and nothing of its look.',
    ).toEqual([])
  })

  it('the stylesheet allow-list has no dead entries', () => {
    const found = new Set(boxRules((c) => fieldClasses().has(c)))
    expect([...ALLOWED_FIELD_CSS].filter((r) => !found.has(r)), 'ALLOWED_FIELD_CSS names a rule that no longer styles a field: delete the entry').toEqual([])
  })

  it('primitives.css paints the field', () => {
    const css = readFileSync(join(STYLES, 'primitives.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const block = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => present(m[1]).split(',').some((s) => s.trim() === '.input'))?.[2] ?? ''
    for (const prop of ['height', 'border', 'border-radius', 'background-color']) {
      expect(block, `the .input rule must declare ${prop}`).toMatch(new RegExp(`(^|;|\\s)${prop}\\s*:`))
    }
  })
})

describe('a command button is drawn by Button', () => {
  it('no class token `btn` is written outside Button', () => {
    const found: string[] = []
    for (const { file, text } of sources) {
      if (file === 'components/buttons/Button.tsx') continue
      for (const m of text.matchAll(/\bclassName=(?:"([^"]*)"|\{((?:[^{}]|\{[^{}]*\})*)\})/g)) {
        const words = (m[1] ?? m[2] ?? '').split(/[^\w-]+/)
        if (words.some((w) => /^btn(--[\w-]+)?$/.test(w))) found.push(`${file}: className=${m[0].slice(10, 70)}`)
      }
    }
    expect(
      found,
      'A button takes its look from the `btn` classes by hand. Use `<Button>` (components/buttons/Button.tsx): variant, size, ' +
        'iconOnly, round. A caller keeps its own class for layout.',
    ).toEqual([])
  })

  it('no stylesheet styles a command button\'s box outside primitives.css', () => {
    const passed = passedToButtons()
    const unexpected = boxRules(isButtonClass(passed)).filter((r) => !ALLOWED_BUTTON_CSS.has(r))
    expect(
      unexpected,
      'A button\'s look lives in primitives.css, once. Use a Button prop (variant, size, iconOnly, round); a caller\'s ' +
        'class may set layout (position, margin, width, flex) and nothing of its look.',
    ).toEqual([])
  })

  it('the button stylesheet allow-list has no dead entries', () => {
    const passed = passedToButtons()
    const found = new Set(boxRules(isButtonClass(passed)))
    expect([...ALLOWED_BUTTON_CSS].filter((r) => !found.has(r)), 'ALLOWED_BUTTON_CSS names a rule that no longer styles a button: delete the entry').toEqual([])
  })

  it('primitives.css paints the button', () => {
    const css = readFileSync(join(STYLES, 'primitives.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const block = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => present(m[1]).split(',').some((s) => s.trim() === '.btn'))?.[2] ?? ''
    for (const prop of ['height', 'border', 'border-radius', 'background']) {
      expect(block, `the .btn rule must declare ${prop}`).toMatch(new RegExp(`(^|;|\\s)${prop}\\s*:`))
    }
  })

  it('every other <button> is a role', () => {
    const unnamed: string[] = []
    for (const { file, text } of sources) {
      if (file.startsWith('components/buttons/')) continue
      for (const name of ['button', 'motion.button']) {
        for (const attrs of tagsOf(text, name)) {
          const tokens = classTokens(attrs, ['className'])
          if (!tokens.some((c) => BUTTON_ROLES.has(c))) unnamed.push(`${file}: <${name} className="${literal(attrs, 'className') ?? '{expression}'}">`)
        }
      }
    }
    expect(
      unnamed,
      'A <button> that is no command button and no known role. A command button is `<Button>` (components/buttons/Button.tsx). ' +
        'A row, a chip or a control with a look of its own is a new building block: report it before adding it to BUTTON_ROLES.',
    ).toEqual([])
  })

  it('the role lists have no dead entries', () => {
    const standing = new Set<string>()
    for (const { file, text } of sources) {
      if (file.startsWith('components/buttons/')) continue
      for (const name of ['button', 'motion.button']) for (const attrs of tagsOf(text, name)) for (const c of classTokens(attrs, ['className'])) standing.add(c)
    }
    expect([...BUTTON_ROLES].filter((c) => !standing.has(c)), 'a role names a class no <button> carries: delete the entry').toEqual([])
  })
})

describe('a dropdown is drawn by Select', () => {
  it('no <select> is written outside Select', () => {
    const found = sources.filter((s) => s.file !== 'components/buttons/Select.tsx' && tagsOf(s.text, 'select').length > 0).map((s) => s.file)
    expect(found, 'A dropdown is drawn by hand. Use `<Select>` (components/buttons/Select.tsx).').toEqual([])
  })

  it('no stylesheet styles a select\'s box outside primitives.css', () => {
    const passed = classesGivenTo(['Select'], ['select'], ['className'])
    const unexpected = boxRules((c) => passed.has(c)).filter((r) => !ALLOWED_SELECT_CSS.has(r))
    expect(
      unexpected,
      'A select\'s look lives in primitives.css, once (`.select`). A caller\'s class may set layout (margin, width, flex) and nothing of its look.',
    ).toEqual([])
  })

  it('the select allow-list has no dead entries', () => {
    const passed = classesGivenTo(['Select'], ['select'], ['className'])
    const found = new Set(boxRules((c) => passed.has(c)))
    expect([...ALLOWED_SELECT_CSS].filter((r) => !found.has(r)), 'ALLOWED_SELECT_CSS names a rule that no longer styles a select: delete the entry').toEqual([])
  })

  it('primitives.css paints the select', () => {
    const css = readFileSync(join(STYLES, 'primitives.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const block = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => present(m[1]).split(',').some((s) => s.trim() === '.select'))?.[2] ?? ''
    for (const prop of ['height', 'border', 'border-radius', 'background']) {
      expect(block, `the .select rule must declare ${prop}`).toMatch(new RegExp(`(^|;|\\s)${prop}\\s*:`))
    }
  })
})

describe('an empty state is drawn by EmptyState', () => {
  const isEmptyClass = (c: string) => /(-empty|-none)$/.test(c) && !/(^is-|--)(empty|none)$/.test(c)

  function emptyClasses(): Array<{ file: string; tag: string; token: string }> {
    const out: Array<{ file: string; tag: string; token: string }> = []
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/<([A-Za-z][\w.]*)(?=[\s/])/g)) {
        const tag = present(m[1])
        if (tag === 'EmptyState') continue
        for (const token of classTokens(attributesAt(text, present(m.index) + m[0].length), ['className'])) {
          if (isEmptyClass(token)) out.push({ file, tag, token })
        }
      }
    }
    return out
  }

  it('no element wears an -empty or -none class unless it is an EmptyState', () => {
    const unexpected = emptyClasses().filter((e) => !ALLOWED_EMPTY_CLASSES.has(e.token)).map((e) => `${e.file}: <${e.tag} className="${e.token}">`)
    expect(
      unexpected,
      'An empty state is drawn by hand. Use `<EmptyState>` (components/EmptyState.tsx): size "page" or "list". ' +
        'Keep the old class on it for layout.',
    ).toEqual([])
  })

  it('the empty-class allow-list has no dead entries', () => {
    const standing = new Set(emptyClasses().map((e) => e.token))
    expect([...ALLOWED_EMPTY_CLASSES].filter((c) => !standing.has(c)), 'ALLOWED_EMPTY_CLASSES names a class nothing wears: delete the entry').toEqual([])
  })
})

describe('a toggle is drawn by the pressed look', () => {
  /** Classes of an element that says `aria-pressed` by hand: a swatch in a set, a word, a map marker. */
  const ARIA_PRESSED_ROLES = new Set<string>(['tag-swatches-item', 'binding-required-word', 'map-pin'])

  /** Classes of a `<Button aria-expanded>` that is no toggle: it stays unpressed. */
  const EXPANDS_UNPRESSED = new Set<string>([
    'sidebar-fold-toggle', // a disclosure, its chevron says it
    'toast-action', // opens a menu the next press closes
    'settings-default-tag', // a dropdown
    'settings-workspace-emoji', // a picker
  ])

  /** `file: selector` of a rule that paints the pressed washes: the Button's two states, and the References count, a chip, until `<Chip>` takes them. */
  const PRESSED_PAINTERS = new Set<string>([
    'primitives.css: .btn.btn--pressed',
    'primitives.css: .btn.btn--pressed:hover:not(:disabled), .btn.btn--pressed:active:not(:disabled)',
    'outliner.css: .block-reference-count.is-active',
    'outliner.css: .block-reference-count.is-active:hover',
  ])

  function everyTag(): Array<{ file: string; tag: string; attrs: string }> {
    const out: Array<{ file: string; tag: string; attrs: string }> = []
    for (const { file, text } of sources) {
      for (const m of text.matchAll(/<([A-Za-z][\w.]*)(?=[\s/])/g)) {
        out.push({ file, tag: present(m[1]), attrs: attributesAt(text, present(m.index) + m[0].length) })
      }
    }
    return out
  }

  const handPressed = () =>
    everyTag().filter((t) => !t.file.startsWith('components/buttons/') && /(^|\s)aria-pressed=/.test(t.attrs))

  const expandingButtons = () =>
    everyTag().filter((t) => t.tag === 'Button' && /(^|\s)aria-expanded=/.test(t.attrs))

  const pressedPainters = () =>
    cssRules(STYLES, (f) => f !== 'tokens.css').filter((r) => r.body.includes('var(--pressed-wash'))

  it('no aria-pressed is written by hand', () => {
    const found = handPressed()
      .filter((t) => !classTokens(t.attrs, ['className']).some((c) => ARIA_PRESSED_ROLES.has(c)))
      .map((t) => `${t.file}: <${t.tag} aria-pressed>`)
    expect(
      found,
      "A toggle's pressed state is `<Button pressed>`. A selection in a set or a word with a look of its own is a role: report it before adding it.",
    ).toEqual([])
  })

  it('the aria-pressed roles have no dead entries', () => {
    const standing = new Set(handPressed().flatMap((t) => classTokens(t.attrs, ['className'])))
    expect([...ARIA_PRESSED_ROLES].filter((c) => !standing.has(c)), 'ARIA_PRESSED_ROLES names a class nothing wears: delete the entry').toEqual([])
  })

  it('a Button that shows a panel is pressed while it does', () => {
    const found = expandingButtons()
      .filter((t) => !/(^|\s)pressed=/.test(t.attrs) && !classTokens(t.attrs, ['className']).some((c) => EXPANDS_UNPRESSED.has(c)))
      .map((t) => `${t.file}: <Button aria-expanded> with no pressed`)
    expect(found, 'A Button that shows a panel says so with `pressed={open}`, so the pressed look draws it (D146). A disclosure, a menu trigger or a picker is named in EXPANDS_UNPRESSED, with its reason.').toEqual([])
  })

  it('the unpressed expanders have no dead entries', () => {
    const standing = new Set(expandingButtons().flatMap((t) => classTokens(t.attrs, ['className'])))
    expect([...EXPANDS_UNPRESSED].filter((c) => !standing.has(c)), 'EXPANDS_UNPRESSED names a class no expanding Button wears: delete the entry').toEqual([])
  })

  it('no stylesheet paints [aria-pressed]', () => {
    const found = cssRules(STYLES)
      .filter((r) => r.selector.includes('[aria-pressed'))
      .map((r) => `${r.file}: ${r.selector}`)
    expect(found, 'The pressed look is `.btn--pressed`, set by `<Button pressed>`. A stylesheet paints no `[aria-pressed]` state.').toEqual([])
  })

  it('the pressed washes are painted in named places', () => {
    const found = pressedPainters().map((r) => `${r.file}: ${r.selector}`)
    expect(
      found.filter((r) => !PRESSED_PAINTERS.has(r)),
      '`--pressed-wash` is the one pressed look. Paint it through `<Button pressed>`; a chip may name it once <Chip> exists: report it before adding to PRESSED_PAINTERS.',
    ).toEqual([])
  })

  it('each pressed painter gives the accent ink', () => {
    for (const r of pressedPainters()) {
      const hover = r.body.includes('var(--pressed-wash-hover)')
      const ink = hover ? 'var(--accent-hover)' : 'var(--accent)'
      expect(r.body, `${r.file}: ${r.selector} paints the wash with ${ink} ink`).toMatch(new RegExp(`(^|;|\\s)color:\\s*${ink.replace(/[()]/g, '\\$&')}\\s*;`))
    }
  })

  it('the pressed painter list has no dead entries', () => {
    const standing = new Set(pressedPainters().map((r) => `${r.file}: ${r.selector}`))
    expect([...PRESSED_PAINTERS].filter((r) => !standing.has(r)), 'PRESSED_PAINTERS names a rule that no longer paints the wash: delete the entry').toEqual([])
  })
})

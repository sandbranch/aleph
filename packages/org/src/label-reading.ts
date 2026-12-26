// A link label's text read level by level (#2024): the label itself, then the
// label of each link in it and each link in a formula. A level is a stretch of
// the one text, read as if it stood alone, and what is left to read waits on a
// list, so no depth of links runs the engine's stack out. Each place of the
// text is read at one level, and what a level looks ahead to is found once
// (`LinkScan`), so reading takes time in proportion to the text's length.
// `flattenOrgLabel` (`links.ts`) is what reads through here.

import { formulaBodyParts, formulaWalks, labelClosers, LinkScan, present, readStyled, readWebLinkAt, webLinkBounds, type InlineSegment } from '@aleph/shared'

/** A stretch of the text that reads as a text of its own. */
interface Level {
  from: number
  to: number
}

/** A level, or a formula's body, waiting to be read; or text to put out as it is. */
type Step = string | (Level & { kind: 'level' | 'body' })

/** What a level keeps whole: an id or file link with where its label lies, a web link, a formula in a sentence. */
type Atom = { start: number; end: number } & ({ kind: 'link'; label: Level } | { kind: 'web' } | { kind: 'formula' })

/** A decoder takes one byte order mark off a stretch's start, and so does a stretch of a label's text. */
const withoutMark = (text: string): string => (text.startsWith('\ufeff') ? text.slice(1) : text)

/** A text being read, with what its levels look ahead to. */
class Label {
  private readonly scan: LinkScan
  private readonly idClose: (from: number) => number
  private readonly walks: (end: number) => (from: number) => number

  constructor(private readonly text: string) {
    this.scan = new LinkScan(text)
    // An id link's label counts the id links inside it alone; a file link's counts both kinds.
    this.idClose = labelClosers(text, (s, j) => s.startsWith('[[id:', j))
    this.walks = formulaWalks(text, this.scan)
  }

  /** The id or file link at `i` with a label of its own that closes inside the level. */
  private linkAt(i: number, to: number): Atom | null {
    const { text, scan } = this
    const isId = text.startsWith('[[id:', i)
    if (!isId && !text.startsWith('[[file:', i)) return null
    const addressEnd = scan.bracket(i + (isId ? 5 : 7))
    if (addressEnd < 0 || addressEnd + 1 >= to || text[addressEnd + 1] !== '[') return null
    const from = addressEnd + 2
    const close = isId ? this.idClose(from) : scan.labelClose(from)
    if (close < 0 || close + 2 > to) return null
    return { kind: 'link', start: i, end: close + 2, label: { from, to: close } }
  }

  /** The web link at `i` that ends inside the level. */
  private webAt(i: number, to: number): Atom | null {
    const web = webLinkBounds(this.text, i, this.scan)
    return web === null || web.end > to ? null : { kind: 'web', start: i, end: web.end }
  }

  /** The level's atoms in order, the one that starts first winning. */
  private atomsIn({ from, to }: Level): Atom[] {
    const { text } = this
    let closeFrom: ((from: number) => number) | null = null
    const atoms: Atom[] = []
    for (let i = from; i < to; ) {
      let atom: Atom | null = null
      if (text[i] === '[') atom = this.linkAt(i, to) ?? this.webAt(i, to)
      else if (text[i] === '{' && text[i + 1] === '=') {
        closeFrom ??= this.walks(to)
        const close = closeFrom(i + 2)
        if (close >= 0) atom = { kind: 'formula', start: i, end: close + 1 }
      }
      if (atom !== null) atoms.push(atom)
      i = atom === null ? i + 1 : atom.end
    }
    return atoms
  }

  /**
   * A level as what it puts out, in order: its text with no markers, a link as
   * its label, a formula as its text. Emphasis can hold a link (E1), so the
   * stretches between the atoms are read together. An atom is seen from
   * outside as its first and last characters alone, so those stand for it,
   * and reading a level costs nothing for what its links hold.
   */
  private levelSteps(level: Level): Step[] {
    const { text, scan } = this
    const segments: InlineSegment[] = []
    const atoms: Atom[] = []
    let at = level.from
    const textTo = (end: number) => {
      if (end > at) segments.push({ kind: 'text', text: withoutMark(text.slice(at, end)) })
    }
    for (const atom of this.atomsIn(level)) {
      textTo(atom.start)
      atoms[segments.length] = atom
      segments.push({ kind: 'atom', text: present(text[atom.start]) + present(text[atom.end - 1]) })
      at = atom.end
    }
    textTo(level.to)
    const steps: Step[] = []
    for (const piece of readStyled(segments)) {
      if (piece.kind !== 'atom') {
        steps.push(piece.text)
        continue
      }
      const atom = present(atoms[piece.index])
      if (atom.kind === 'link') steps.push({ kind: 'level', ...atom.label })
      else if (atom.kind === 'formula') steps.push('{=', { kind: 'body', from: atom.start + 2, to: atom.end - 1 }, '}')
      else {
        const web = present(readWebLinkAt(text, atom.start, scan))
        steps.push(web.label ?? web.href)
      }
    }
    return steps
  }

  /** A formula's body as what it puts out (FX5 2.8): no zero-width space, and each link in it read as a level. */
  private bodySteps({ from, to }: Level): Step[] {
    return formulaBodyParts(this.text, from, to, this.scan).map((part) => (typeof part === 'string' ? part : { kind: 'level', from: part[0], to: part[1] }))
  }

  read(): string {
    let out = ''
    // What is left to read, the next step last, so each level's steps go on back to front.
    const left: Step[] = [{ kind: 'level', from: 0, to: this.text.length }]
    while (left.length > 0) {
      const step = present(left.pop())
      if (typeof step === 'string') out += step
      else for (const next of (step.kind === 'level' ? this.levelSteps(step) : this.bodySteps(step)).reverse()) left.push(next)
    }
    return out
  }
}

/**
 * The text of a label with no line break: every id, file and web link in it as
 * its label (a web link with none as its address), a formula in a sentence as
 * its text, and code and emphasis with no markers. A half of a surrogate pair
 * standing alone reads as U+FFFD, as it does once the file is written.
 */
export function labelText(label: string): string {
  return new Label(label.replace(/\p{Surrogate}/gu, '\ufffd')).read()
}

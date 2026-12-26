// The rows a returning file holds that Aleph no longer holds (#2019,
// docs/plans/returning-files.md, step 3).
//
// A version of a file Aleph wrote can come back: a sync service's late copy,
// or a copy restored from a backup. The rows it holds that the index holds in
// no live place come back, at their place in that file, and everything else
// stays as Aleph has it. `withReturning` grafts their headings into Aleph's
// render of the file; the reload by heading then reads the result.
//
// Both texts are read by `scanHeadings`, so a heading is keyed as the writer's
// cut keys it: its drawer's `:ID:`, a placement line's link, or a Calendar day
// written bare. A heading that keys nothing (a Properties outline's) is part
// of the row it sits under, and comes back only with it.

import { present } from '@aleph/shared'
import { restar, scanHeadings } from './cut.js'

/** A heading of a text and the headings under it; the top stands for the file's preamble. */
interface Node {
  id: string | null
  full: boolean
  level: number
  /** Its own text, from its heading line to the next heading of any level. */
  text: string
  parent: Node | null
  children: Node[]
  /** Whether it came from the returning file. */
  grafted: boolean
}

/** A text read as a heading tree, with the node of each block it writes in full. */
interface Tree {
  top: Node
  homes: Map<string, Node>
  /** Every heading, in the text's order. */
  order: Node[]
}

function treeOf(text: string): Tree {
  const h = scanHeadings(text)
  const top: Node = { id: null, full: false, level: 0, text: text.slice(0, h.starts[0] ?? text.length), parent: null, children: [], grafted: false }
  const stack: Node[] = [top]
  const homes = new Map<string, Node>()
  const order: Node[] = []
  for (let i = 0; i < h.starts.length; i++) {
    const level = present(h.levels[i])
    while (stack.length > 1 && present(stack[stack.length - 1]).level >= level) stack.pop()
    const parent = present(stack[stack.length - 1])
    const id = h.ids[i] ?? null
    const full = h.full[i] === true
    const node: Node = { id, full, level, text: text.slice(present(h.starts[i]), h.starts[i + 1] ?? text.length), parent, children: [], grafted: false }
    parent.children.push(node)
    stack.push(node)
    order.push(node)
    if (full && id !== null && !homes.has(id)) homes.set(id, node)
  }
  return { top, homes, order }
}

/** The ids of the blocks `text` writes in full (its home headings), in its order. */
function homeIds(text: string): string[] {
  const h = scanHeadings(text)
  const out: string[] = []
  for (let i = 0; i < h.ids.length; i++) {
    const id = h.ids[i]
    if (id != null && h.full[i] === true) out.push(id)
  }
  return out
}

/** The ids of `file`'s home headings that `held` has no home heading for, in the file's order. */
export function homeIdsNotIn(file: string, held: string): string[] {
  const have = new Set(homeIds(held))
  const out = new Set<string>()
  for (const id of homeIds(file)) if (!have.has(id)) out.add(id)
  return [...out]
}

/**
 * `held` with the rows of `file` named in `back` grafted in, at their place in
 * `file`. A graft root is a home heading in `back` whose parent in `file` isn't
 * grafted. It brings the headings under it that are home headings in `back`,
 * the placement lines whose target `keepsLink` accepts or `back` holds, and
 * the headings that key nothing, each only while its parent comes. A live row
 * under it stays where Aleph has it, and its own returning rows are roots.
 *
 * A root goes under its nearest ancestor in `file` that the result holds, or
 * at the top. It takes the place of the outermost ancestor the result lacks
 * (itself, when its parent is held): after that heading's last earlier sibling
 * in `file` the result holds under the same parent, or first. Its headings
 * take the new parent's level plus one, the top's being 0. Every line of
 * `held` stays as it is.
 */
export function withReturning(held: string, file: string, back: ReadonlySet<string>, keepsLink: (id: string) => boolean): string {
  if (back.size === 0) return held
  const into = treeOf(held)
  const from = treeOf(file)
  const roots = graftRoots(from, into, back, keepsLink)
  if (roots.roots.length === 0) return held
  // An empty render has no top of its own: the file's names the node it is for.
  if (held === '') into.top.text = from.top.text
  for (const root of roots.roots) {
    const { parent, step } = placeOf(root, into)
    const graft = copied(root, parent.level + 1 - root.level, parent, roots.taken, into)
    parent.children.splice(anchorOf(step, parent), 0, graft)
  }
  return written(into.top)
}

/** The roots of the graft, in the file's order, and every heading it takes. */
function graftRoots(from: Tree, into: Tree, back: ReadonlySet<string>, keepsLink: (id: string) => boolean): { roots: Node[]; taken: Set<Node> } {
  const taken = new Set<Node>()
  const roots: Node[] = []
  const grafted = new Set<string>()
  for (const node of from.order) {
    const parentTaken = node.parent !== null && taken.has(node.parent)
    const { id } = node
    if (node.full && id !== null && back.has(id) && !into.homes.has(id) && !grafted.has(id)) {
      grafted.add(id)
      taken.add(node)
      if (!parentTaken) roots.push(node)
    } else if (parentTaken && (id === null || (!node.full && (keepsLink(id) || back.has(id))))) {
      taken.add(node)
    }
  }
  return { roots, taken }
}

/**
 * The node of the result a root goes under: its nearest ancestor in the file
 * the result writes in full, or the top. `step` is the heading of the file on
 * the way there that stands directly under it: the root, or the outermost of
 * its ancestors the result lacks, whose place the root takes.
 */
function placeOf(root: Node, into: Tree): { parent: Node; step: Node } {
  let step = root
  for (let a = root.parent; a !== null && a.parent !== null; a = a.parent) {
    const held = a.full && a.id !== null ? into.homes.get(a.id) : undefined
    if (held !== undefined) return { parent: held, step }
    step = a
  }
  return { parent: into.top, step }
}

/** Where `step`'s graft goes among `parent`'s children: after its last earlier sibling in the file that `parent` holds, or first. */
function anchorOf(step: Node, parent: Node): number {
  const at = new Map<string, number>()
  parent.children.forEach((c, i) => {
    if (c.id !== null) at.set(`${c.full ? 'h' : 'p'}${c.id}`, i)
  })
  const siblings = present(step.parent).children
  for (let i = siblings.indexOf(step) - 1; i >= 0; i--) {
    const s = present(siblings[i])
    const found = s.id === null ? undefined : at.get(`${s.full ? 'h' : 'p'}${s.id}`)
    if (found !== undefined) return found + 1
  }
  return 0
}

/** A copy of `node` and the headings under it the graft takes, moved `delta` levels, its homes known to the result. */
function copied(node: Node, delta: number, parent: Node, taken: ReadonlySet<Node>, into: Tree): Node {
  const text = node.text.endsWith('\n') ? node.text : `${node.text}\n`
  const out: Node = { id: node.id, full: node.full, level: node.level + delta, text: restar(text, delta), parent, children: [], grafted: true }
  if (out.full && out.id !== null) into.homes.set(out.id, out)
  for (const child of node.children) if (taken.has(child)) out.children.push(copied(child, delta, out, taken, into))
  return out
}

/** The text of a tree, in order; a grafted heading after a last line with no newline starts a line of its own. */
function written(top: Node): string {
  const out: string[] = []
  const walk = (node: Node): void => {
    if (node.grafted && out.length > 0 && !present(out[out.length - 1]).endsWith('\n')) out.push('\n')
    if (node.text !== '') out.push(node.text)
    for (const child of node.children) walk(child)
  }
  walk(top)
  return out.join('')
}

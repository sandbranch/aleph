// A property filled from the links in its node's text (backlog #1784,
// docs/plans/fill-from-links.md). An empty property that narrows what it
// accepts, whose node's own text links nodes it accepts, is offered them:
// a mark on its chip or its empty row, and a click fills it. The main
// process works out each offer, and whether one click fills it, so no
// component decides it.

import type { BlockProperty } from './block.js'
import { effectiveValuesMode, picksNodes } from './property-capabilities.js'

/** A node the text links that the property accepts. */
export interface FieldOfferNode {
  id: string
  /** The node's name, as plain text. */
  label: string
}

/** What one empty property of a node is offered from the node's text. */
export interface FieldOffer {
  /** The property's definition. */
  propertyId: string
  /** The linked nodes it accepts, each once, in the text's order. */
  nodes: FieldOfferNode[]
  /**
   * One click fills it: no other property of the node that narrows what it
   * accepts takes any of the nodes, and the property takes several values
   * or there is one node. Otherwise the click opens a picker of the nodes.
   */
  fills: boolean
}

/** What says whether a property narrows what it accepts, from its node's read. */
type Narrowing = Pick<BlockProperty, 'propertyId' | 'propertyType' | 'propertyValuesMode' | 'propertyHasSource'>

/**
 * Whether a property narrows what it accepts: its values are nodes and a
 * search under it asks for something, or it has fixed options. One that
 * takes any node doesn't, since every link would match it.
 */
export function fieldNarrows(field: Narrowing): boolean {
  if (field.propertyId === null) return false
  if (picksNodes(field.propertyType, field.propertyValuesMode)) return field.propertyHasSource
  return effectiveValuesMode(field.propertyType, field.propertyValuesMode) === 'fixed'
}

/**
 * Whether a property of a node may be offered the nodes its text links: it
 * narrows, you fill it (no variable or formula sets it), it wasn't taken off
 * the node with ×, and it holds no value.
 */
export function fieldMayBeOffered(field: Narrowing & Pick<BlockProperty, 'hidden' | 'propertySetBy' | 'values'>): boolean {
  return fieldNarrows(field) && field.hidden !== true && field.propertySetBy === null && field.values.length === 0
}

// Every sentence a page says (the N3 plan's section 4.10), written to `docs/voice-and-words.md`.

import { html, type Html } from './html.js'

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** The day of a time as a document writes it, in UTC, such as `23 December 2026`. */
const dayOf = (stamp: string): string => DATE.format(new Date(stamp))

export const handleOf = (name: string, domain: string): string => `@${name}@${domain}`

/** Under a node. `who` is the handle, after the author's name when they show one. */
export const publishedBy = (who: string | Html, publishedAt: string): Html => html`Published by ${who} on ${dayOf(publishedAt)}.`

export const AS_JSON = 'This node as JSON'

export const cutAt = (most: number): string => `This page shows the first ${most} nodes.`

export const unpublished = (unpublishedAt: string): string => `This node is no longer published. Its author unpublished it on ${dayOf(unpublishedAt)}.`

export const WITHHELD =
  'This node can’t be shown at the moment. It was published from a computer its author has since removed from their devices, and it will be back when they publish it again.'

export const NO_NODE = 'There’s no published node at this address.'

export const noName = (name: string, domain: string): string => `Nobody on ${domain} goes by @${name}.`

export const renamed = (former: string, current: string, domain: string): string => `@${former} now goes by @${current} on ${domain}.`

export const OPEN_NODE = 'Open the node'

export const gone = (name: string, domain: string): string => `@${name} is no longer on ${domain}.`

export const movedTo = (place: string | Html): Html => html`They’ve moved to ${place}.`

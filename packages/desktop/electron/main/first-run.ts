// The first workspace on a Mac starts with tips (docs/plans/first-run-tips.md).
//
// The Welcome screen shows while Aleph has no workspace, and the workspace
// it creates gets `first-run.org` in place of an empty file. Each tip is a
// row that shows its feature in place: a tagged row, a link, a search node.
//
// The template is plain org, and the open reads it like a file written in
// Emacs: a heading with no `:ID:` gets a fresh one, and the write after the
// load gives every heading its drawer. Only what a link or the calendar
// needs is filled in here:
//   {{id:name}}   a fresh id, the same one for each use of the name
//   {{year}} {{month}} {{day}}   today on the user's clock, as the calendar
//                                heads it ("2026", "2026-10 October",
//                                "2026-10-12 Monday")
//   {{today}}     today as a link to it is labelled ("Monday, 12 October")
// Lines before the first heading are notes for whoever edits the template,
// and are dropped.

import { MONTH_NAMES, newBlockId, dayHeading, formatDayLabel, monthHeading, present, nowDate } from '@aleph/shared'
import template from './first-run.org?raw'

/**
 * The template, filled in. `fixed` gives a name its id instead of a fresh
 * one: the tips put back into a workspace link to the day it already has.
 */
export function firstRunOrg(
  today: Date = nowDate(),
  newId: () => string = () => newBlockId(today.getTime()),
  fixed: Readonly<Record<string, string>> = {},
): string {
  const ids = new Map<string, string>(Object.entries(fixed))
  const body = template.slice(Math.max(0, template.search(/^\* /m)))
  const month = present(MONTH_NAMES[today.getMonth()])
  return body.replace(/\{\{(id:[\w-]+|year|month|day|today)\}\}/g, (_match, key: string) => {
    if (key === 'year') return String(today.getFullYear())
    if (key === 'month') return monthHeading(today.getFullYear(), today.getMonth() + 1)
    if (key === 'day') return dayHeading(today.getFullYear(), today.getMonth() + 1, today.getDate())
    if (key === 'today') return formatDayLabel(today.getDate(), month, today.getFullYear())
    const name = key.slice('id:'.length)
    let id = ids.get(name)
    if (id === undefined) {
      id = newId()
      ids.set(name, id)
    }
    return id
  })
}

/**
 * The tips again (#72, docs/plans/tips-again.md): the template's Notebook
 * rows, under one row named `title`, as Org text a paste reads. Its link to
 * today points at `dayId`, the day the workspace already has; the template's
 * Calendar and its other anchors are left out.
 */
export function tipsOrg(title: string, dayId: string, today: Date = nowDate(), newId: () => string = () => newBlockId(today.getTime())): string {
  const lines = firstRunOrg(today, newId, { today: dayId }).split('\n')
  const notebook = lines.findIndex((line) => /^\*\* Notebook\s*$/u.test(line))
  if (notebook === -1) throw new Error('the tips template has no Notebook')
  // Past the Notebook's own drawer, up to the next heading of its level or above.
  let start = notebook + 1
  if (lines[start] === ':PROPERTIES:') {
    while (start < lines.length && lines[start] !== ':END:') start++
    start++
  }
  let end = start
  while (end < lines.length && !/^\*{1,2} /u.test(lines[end] ?? '')) end++
  // Each tip one level up, under the title, which stands at the top.
  const tips = lines.slice(start, end).map((line) => (line.startsWith('***') ? line.slice(1) : line))
  return [`* ${title}`, ...tips].join('\n').trimEnd() + '\n'
}

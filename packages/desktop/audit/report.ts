#!/usr/bin/env -S npx tsx
// The efficiency audit's tables (docs/plans/efficiency-audit.md), from the
// runs `pnpm efficiency` saved in `audit/results/`.
//
//   pnpm efficiency:report                         every gesture, one row a size
//   pnpm efficiency:report --gesture "type a word" one gesture in detail, every size
//   pnpm efficiency:report 6k 25k                  only these runs, in this order
//   pnpm efficiency:report 25k --log               the app's own lines: opens, saves, reloads
//
// A gesture whose counts grow with the workspace while its effect stays the
// same is a finding: the overview marks a count that grew more than twice
// from the smallest run to the largest.

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Measured, Run } from './harness.js'
import { present } from '@aleph/shared'

const dir = resolve(import.meta.dirname, 'results')
const args = process.argv.slice(2)
let gesture: string | null = null
let top = 12
let log = false
const labels: string[] = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--gesture') gesture = present(args[++i])
  else if (args[i] === '--top') top = Number(args[++i])
  else if (args[i] === '--log') log = true
  else labels.push(present(args[i]))
}

const runs: Run[] = (labels.length > 0 ? labels.map(l => `${l}.json`) : readdirSync(dir).filter(f => f.endsWith('.json')))
  .map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Run)
  .sort((a, b) => (labels.length > 0 ? 0 : a.blocks - b.blocks))

/** A path with the run's folders named. */
function short(path: string): string {
  return path.replace(/^.*\/aleph-audit-[^/]+\/workspace/, '<workspace>').replace(/^.*\/aleph-audit-[^/]+\/userdata/, '<appdata>')
}

interface Row {
  /** Null in a run from before the probe measured it (EA3). */
  felt: number | null
  busy: number
  /** The longest the main process was held at once (EA15); null in a run from before. */
  held: number | null
  calls: number
  trips: number
  statements: number
  /** Runs of statements that read one of the large tables whole (`db/whole-scans.ts`; EA15's budgets allow none). */
  wholeScans: number
  sqlMs: number
  rowsRead: number
  changed: number
  writes: number
  writtenKB: number
  commits: number
  renders: number
  globalBumps: number
  longTaskMs: number
  mainCpu: number
  windowCpu: number
  residentMB: number | null
}

function row(m: Measured): Row {
  const written = m.main.files.filter(f => f.op === 'write' || f.op === 'append')
  const resident = m.memory === undefined ? null : Object.values(m.memory.resident).reduce((n, v) => n + v, 0)
  return {
    felt: m.window.felt === undefined ? null : Math.round(m.window.felt),
    busy: Math.round(m.busy),
    held: m.main.held ?? null,
    calls: Object.values(m.main.calls).reduce((n, c) => n + c.count, 0),
    trips: Object.values(m.main.trips).reduce((n, c) => n + c.count, 0),
    statements: m.main.sql.reduce((n, s) => n + s.count, 0),
    wholeScans: m.main.sql.filter(s => (s.whole?.length ?? 0) > 0).reduce((n, s) => n + s.count, 0),
    sqlMs: Math.round(m.main.sql.reduce((n, s) => n + s.ms, 0)),
    rowsRead: m.main.sql.reduce((n, s) => n + s.rows, 0),
    changed: m.main.sql.reduce((n, s) => n + s.changes, 0),
    writes: written.reduce((n, f) => n + f.count, 0),
    writtenKB: Math.round(written.reduce((n, f) => n + f.bytes, 0) / 1024),
    commits: m.window.commits.count,
    renders: m.window.commits.rendered,
    globalBumps: m.window.bumps['*'] ?? 0,
    longTaskMs: Math.round(m.window.longTasks.ms),
    mainCpu: m.cpu['Browser'] ?? 0,
    windowCpu: m.cpu['Tab'] ?? 0,
    residentMB: resident === null ? null : Math.round(resident),
  }
}

const COLUMNS: Array<[keyof Row, string]> = [
  ['felt', 'felt ms'],
  ['busy', 'busy ms'],
  ['held', 'main held ms'],
  ['calls', 'calls'],
  ['trips', 'trips'],
  ['statements', 'SQL'],
  ['wholeScans', 'whole scans'],
  ['sqlMs', 'SQL ms'],
  ['rowsRead', 'rows read'],
  ['changed', 'rows changed'],
  ['writes', 'file writes'],
  ['writtenKB', 'KB written'],
  ['commits', 'commits'],
  ['renders', 'renders'],
  ['globalBumps', 'global bumps'],
  ['longTaskMs', 'long tasks ms'],
  ['mainCpu', 'main cpu ms'],
  ['windowCpu', 'window cpu ms'],
  ['residentMB', 'MB resident'],
]

const table = (head: string[], rows: string[][]) =>
  [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.join(' | ')} |`)].join('\n')

const gestures = [...new Set(runs.flatMap(r => r.results.map(m => m.gesture)))]
const find = (run: Run, g: string) => run.results.find(m => m.gesture === g)

function overview(): void {
  console.log(`Runs: ${runs.map(r => `${r.label} (${r.blocks.toLocaleString('en')} blocks)`).join(', ')}\n`)
  for (const g of gestures) {
    const rows = runs.map(r => {
      const m = find(r, g)
      return m === undefined ? null : row(m)
    })
    const first = rows.find(r => r !== null)
    const last = [...rows].reverse().find(r => r !== null)
    console.log(`### ${g}\n`)
    console.log(
      table(
        ['', ...COLUMNS.map(([, h]) => h)],
        runs.map((r, i) => {
          const v = rows[i]
          if (v === null || v === undefined) return [r.label, ...COLUMNS.map(() => '–')]
          return [
            r.label,
            ...COLUMNS.map(([k]) => {
              const n = v[k]
              if (n === null) return '–'
              const from = first?.[k] ?? null
              // Grew more than twice from the smallest run.
              const grew = runs.length > 1 && v === last && from !== null && first !== last && n > 2 * from && n >= 10
              return `${n.toLocaleString('en')}${grew ? ' ▲' : ''}`
            }),
          ]
        }),
      ),
    )
    console.log('')
  }
}

function detail(name: string): void {
  for (const run of runs) {
    const m = find(run, name)
    if (m === undefined) continue
    const felt = m.window.felt === undefined ? '' : `${Math.round(m.window.felt)} ms felt, `
    console.log(`## ${name}, ${run.label} (${run.blocks.toLocaleString('en')} blocks)${m.path === undefined ? '' : `, ${m.path}`}: ${felt}${Math.round(m.busy)} ms busy\n`)
    const calls = Object.entries(m.main.calls).sort((a, b) => b[1].ms - a[1].ms).slice(0, top)
    // Of a call's wall time, what its handler's code ran (`syncMs`; runs from before it show a dash).
    const onMain = (c: string) => {
      const n = m.main.scopes[`ipc:${c}`]?.syncMs
      return n === undefined ? '–' : `${Math.round(n)}`
    }
    console.log(table(['call', 'count', 'ms', 'on main ms', 'KB out'], calls.map(([c, t]) => [c, `${t.count}`, `${Math.round(t.ms)}`, onMain(c), `${Math.round(t.bytesOut / 1024)}`])))
    console.log('')
    const sql = [...m.main.sql].sort((a, b) => b.ms - a.ms).slice(0, top)
    console.log(
      table(
        ['statement', 'db', 'runs', 'ms', 'rows', 'changed', 'by', 'scans'],
        sql.map(s => [
          `\`${s.sql.slice(0, 110).replace(/\|/g, '\\|')}\``,
          s.db,
          `${s.count}`,
          `${Math.round(s.ms)}`,
          `${s.rows}`,
          `${s.changes}`,
          Object.entries(s.scopes).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(', '),
          (s.scans ?? []).join('; '),
        ]),
      ),
    )
    console.log('')
    const files = m.main.files.filter(f => f.op !== 'stat').sort((a, b) => b.bytes - a.bytes || b.count - a.count).slice(0, top)
    if (files.length > 0) {
      console.log(
        table(
          ['file', 'op', 'count', 'KB', 'ms', 'by'],
          files.map(f => [short(f.path), f.op, `${f.count}`, `${Math.round(f.bytes / 1024)}`, `${Math.round(f.ms)}`, Object.keys(f.scopes).join(', ')]),
        ),
      )
      console.log('')
    }
    const git = Object.entries(m.main.git)
    if (git.length > 0) console.log(`git: ${git.map(([c, t]) => `${c} ×${t.count} ${Math.round(t.ms)} ms`).join(', ')}\n`)
    const sends = Object.entries(m.main.sends)
    if (sends.length > 0) console.log(`to the windows: ${sends.map(([c, t]) => `${c} ×${t.count} (${Math.round(t.bytes / 1024)} KB)`).join(', ')}\n`)
    console.log(`scopes: ${Object.entries(m.main.scopes).sort((a, b) => b[1].ms - a[1].ms).slice(0, top).map(([k, t]) => `${k} ×${t.count} ${Math.round(t.ms)} ms${t.syncMs === undefined ? '' : ` (${Math.round(t.syncMs)} on main)`}`).join(', ')}\n`)
    const comps = Object.entries(m.window.commits.byComponent).sort((a, b) => b[1] - a[1]).slice(0, top)
    console.log(
      `window: ${m.window.commits.count} commits, ${m.window.commits.rendered} renders (${m.window.commits.mounted} mounts, ${m.window.commits.unmounted} unmounts); ` +
        `${comps.map(([c, n]) => `${c} ${n}`).join(', ')}\n`,
    )
    console.log(`bumps: ${JSON.stringify(m.window.bumps)}; listeners notified: ${JSON.stringify(m.window.notified)}`)
    console.log(
      `long tasks: ${m.window.longTasks.count} (${Math.round(m.window.longTasks.ms)} ms, longest ${Math.round(m.window.longTasks.longest)}); ` +
        `long frames: ${m.window.longFrames.count} (${Math.round(m.window.longFrames.ms)} ms, blocking ${Math.round(m.window.longFrames.blocking)})`,
    )
    console.log(`cpu ms: ${JSON.stringify(m.cpu)}`)
    if (m.memory !== undefined) {
      const resident = Object.entries(m.memory.resident).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.replace(/^Utility:/, '')} ${v}`).join(', ')
      console.log(`memory MB: resident ${resident}; heaps: main ${m.memory.heap.main}, window ${m.memory.heap.window}`)
    }
    if (m.profile !== undefined) {
      console.log('')
      console.log(table(['the window ran', 'at', 'ms'], m.profile.map(r => [`\`${r.fn}\``, r.at, `${r.ms}`])))
    }
    if (m.animations !== undefined) {
      const running = m.animations.map(a => `${a.name} on ${a.target}${a.iterations === null ? ', for ever' : ''}`)
      console.log(`\nanimations running at its end: ${running.length === 0 ? 'none' : running.join('; ')}`)
    }
    console.log('')
  }
}

if (log) for (const run of runs) console.log(`## ${run.label}\n\n${(run.log ?? []).join('\n')}\n`)
else if (gesture !== null) detail(gesture)
else overview()

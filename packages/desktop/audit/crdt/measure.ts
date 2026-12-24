#!/usr/bin/env -S npx tsx
// EA7's measure (docs/plans/ea7-the-crdt-measured.md): Loro documents of a
// grown workspace, their size, their load and the memory they hold.
//
//   pnpm crdt-measure run --workspace <folder> --label 100k [--documents rich,tree,lists,lean] [--runs 5] [--keep <dir>] [--copies N] [--reuse]
//
// `run` loads the folder's org file into an index once (kept in `--keep`,
// or a folder of its own under the system's temporary one), then for each
// document builds it from the index in one process, and loads its snapshot
// in `--runs` fresh processes and once in Electron's own Node, so the
// memory each step reads is the document's alone. `--copies 10` builds
// each document from the index grown ten times (`Growth`), which is how a
// million is measured with no index of a million. `--reuse` keeps each
// document's earlier build and measures its loads again. The results go to
// `audit/results/crdt-<label>-<document>.json`.
//
// The steps it runs, each a process of its own:
//
//   pnpm crdt-measure index --workspace <folder> --out <dir>
//   pnpm crdt-measure build --index <dir> --document <name> --out <dir>
//   pnpm crdt-measure load --snapshot <file> --document <name> --sample <block>[:<node>]

import { spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync, zstdCompressSync } from 'node:zlib'
import { openDatabase } from '../../electron/main/db/index.js'
import { present } from '@aleph/shared'
import { loadWorkspace } from '../../electron/main/org-sync/load.js'
import { syncTagTemplate } from '../../electron/main/services/tag-blocks.js'
import { splitWrittenMark } from '@aleph/org'
import type { Database } from 'better-sqlite3'
import type * as Loro from 'loro-crdt'
import { AUTOMERGE, automerge, buildAutomerge, loadHandle, readAll as readAllAutomerge, writeOnce, type AutomergeName } from './automerge.js'
import { buildBuckets, type BuiltBuckets, type Day, type Merge, type Runs, type Take, type WriteRow } from './buckets.js'
import { buildCopy, buildDocument, loro, SHAPES, wasmBytes, type DocumentName } from './documents.js'
import { tempFolder } from './temp.js'
import { cross, crossingsOf, repair } from './merge-repairs.js'
import { BucketStore, GESTURES, Gestures, Translator, type Gesture, type WriteCost } from './writes.js'
const RUNTIME = (process.versions as { electron?: string }).electron === undefined ? `node ${process.versions.node}` : `electron ${process.versions.electron}`
const args = process.argv.slice(2)
const command = args[0]
function arg(name: string): string | undefined {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? undefined : args[i + 1]
}
function need(name: string): string {
  const v = arg(name)
  if (v === undefined) {
    console.error(`--${name} is needed`)
    process.exit(1)
  }
  return v
}

const here = import.meta.dirname
const desktop = resolve(here, '../..')
const results = resolve(here, '../results')

interface Memory {
  /** The process's resident memory. */
  rss: number
  /** The JS heap in use. */
  heap: number
  /** The WASM build's linear memory, which holds the document. */
  wasm: number
}

function memory(): Memory {
  ;(globalThis as { gc?: () => void }).gc?.()
  const m = process.memoryUsage()
  return { rss: m.rss, heap: m.heapUsed, wasm: wasmBytes() }
}

const time = <T>(f: () => T): [T, number] => {
  const start = performance.now()
  const out = f()
  return [out, performance.now() - start]
}

/** An org file of the workspace as Aleph reads it: its written mark taken off. */
function readWorkspaceFile(file: string): string {
  return splitWrittenMark(readFileSync(file, 'utf8')).body
}

/** The workspace's org file into an index at `out` (`index.db`). */
function index(): void {
  const folder = resolve(need('workspace'))
  const out = resolve(need('out'))
  const org = present(readdirSync(folder).find(f => f.endsWith('.org')))
  const text = readWorkspaceFile(join(folder, org))
  const trashPath = join(folder, '.aleph', 'trash.org')
  const trash = existsSync(trashPath) ? readWorkspaceFile(trashPath) : ''
  mkdirSync(out, { recursive: true })
  const db = openDatabase(out)
  const [, ms] = time(() =>
    { loadWorkspace(db, text, {
      syncTagTemplate: (dd, tag, now) => { syncTagTemplate({ db: dd, requestOrgSync: () => {} }, tag, now) },
      trash,
    }) },
  )
  const blocks = (db.prepare('SELECT COUNT(*) AS n FROM blocks').get() as { n: number }).n
  db.close()
  console.log(JSON.stringify({ blocks, loadMs: Math.round(ms) }))
}

/** One document built from the index, its snapshots written to `out`. */
function build(): void {
  if (AUTOMERGE.includes(need('document') as AutomergeName)) { buildAm(); return }
  const name = need('document') as DocumentName
  const out = resolve(need('out'))
  const db = openDatabase(resolve(need('index')))
  const before = memory()
  const [built, buildMs] = time(() => buildDocument(db, name, Number(arg('copies') ?? 1)))
  db.close()
  const after = memory()
  const [snapshot, snapshotMs] = time(() => built.doc.export({ mode: 'snapshot' }))
  const [shallow, shallowMs] = time(() => built.doc.export({ mode: 'shallow-snapshot', frontiers: built.doc.frontiers() }))
  writeFileSync(join(out, `${name}.snapshot`), snapshot)
  writeFileSync(join(out, `${name}.shallow`), shallow)
  console.log(
    JSON.stringify({
      document: name,
      blocks: built.blocks,
      places: built.places,
      sample: built.sample,
      buildMs: Math.round(buildMs),
      memory: { before, after },
      export: { snapshotMs: Math.round(snapshotMs), shallowMs: Math.round(shallowMs) },
      size: {
        snapshot: snapshot.byteLength,
        snapshotGzip: gzipSync(snapshot).byteLength,
        snapshotZstd: zstdCompressSync(snapshot).byteLength,
        shallow: shallow.byteLength,
        shallowGzip: gzipSync(shallow).byteLength,
        shallowZstd: zstdCompressSync(shallow).byteLength,
      },
    }),
  )
}

/** An Automerge document built from the index, saved to `out`; it has no shallow form. */
function buildAm(): void {
  const name = need('document') as AutomergeName
  const db = openDatabase(resolve(need('index')))
  const before = memory()
  const [built, buildMs] = time(() => buildAutomerge(db, name, Number(arg('copies') ?? 1)))
  db.close()
  const after = memory()
  const [saved, saveMs] = time(() => automerge().save(built.doc))
  writeFileSync(join(resolve(need('out')), `${name}.snapshot`), saved)
  console.log(
    JSON.stringify({
      document: name,
      blocks: built.blocks,
      places: built.places,
      sample: built.sample,
      buildMs: Math.round(buildMs),
      memory: { before, after },
      export: { snapshotMs: Math.round(saveMs) },
      size: { snapshot: saved.byteLength, snapshotGzip: gzipSync(saved).byteLength, snapshotZstd: zstdCompressSync(saved).byteLength },
    }),
  )
}

/** An Automerge document loaded into a handle in this fresh process, as `load` loads Loro's. */
function loadAm(): void {
  const name = need('document') as AutomergeName
  const block = present(need('sample').split(':')[0])
  const bytes = readFileSync(resolve(need('snapshot')))
  const base = memory()
  const [doc, loadMs] = time(() => loadHandle(bytes))
  const loaded = memory()
  const [, firstWriteMs] = time(() => { writeOnce(doc, name, block) })
  const written = memory()
  const [read, readAllMs] = time(() => readAllAutomerge(doc))
  const readAll = memory()
  console.log(
    JSON.stringify({
      runtime: RUNTIME,
      loadMs,
      firstWriteMs,
      readAllMs,
      nodesRead: read,
      memory: { base, loaded, written, readAll },
    }),
  )
}

/** Copy `--k` of the index grown `--copies` times, onto `--base`, its update written to `--out`. */
function copy(): void {
  const name = need('document') as DocumentName
  const db = openDatabase(resolve(need('index')))
  const base = readFileSync(resolve(need('base')))
  const [made, ms] = time(() => buildCopy(db, name, Number(need('copies')), base, Number(need('k'))))
  db.close()
  writeFileSync(resolve(need('out')), made.update)
  console.log(JSON.stringify({ k: Number(need('k')), blocks: made.blocks, places: made.places, ms: Math.round(ms), update: made.update.byteLength, memory: memory() }))
}

/**
 * A snapshot loaded in this fresh process: the load, the first write to
 * the sample block (which decodes what it touches), then a read of every
 * block, which is what a rebuild of the index from the document reads.
 */
function load(): void {
  if (AUTOMERGE.includes(need('document') as AutomergeName)) { loadAm(); return }
  const name = need('document') as DocumentName
  const shape = SHAPES[name]
  const [block, node] = need('sample').split(':') as [string, string | undefined]
  const bytes = readFileSync(resolve(need('snapshot')))
  const base = memory()
  const [doc, loadMs] = time(() => loro.LoroDoc.fromSnapshot(bytes))
  doc.setPeerId(2)
  const loaded = memory()

  const [, firstWriteMs] = time(() => {
    if (shape.outline === 'tree') {
      const data = present(doc.getTree('outline').getNodeByID(node as `${number}@${number}`)).data
      if (shape.text === 'text') {
        const t = data.get('text') as InstanceType<typeof loro.LoroText>
        t.insert(t.length, ' x')
      } else data.set('text', `${(data.get('text') as string | undefined) ?? ''} x`)
    } else {
      const blocks = doc.getMap('blocks')
      if (shape.fields === 'values') {
        const v = blocks.get(block) as Record<string, unknown>
        blocks.set(block, { ...v, text: `${(v['text'] as string | undefined) ?? ''} x` })
      } else {
        const m = blocks.get(block) as InstanceType<typeof loro.LoroMap>
        m.set('text', `${(m.get('text') as string | undefined) ?? ''} x`)
      }
    }
    doc.commit()
  })
  const written = memory()

  const [read, readAllMs] = time(() => {
    let n = 0
    if (shape.outline === 'tree') {
      for (const node of doc.getTree('outline').nodes()) {
        node.parent()
        node.fractionalIndex()
        node.data.toJSON()
        n++
      }
    } else {
      const blocks = doc.getMap('blocks')
      for (const k of blocks.keys()) {
        const v = blocks.get(k)
        if (v instanceof loro.LoroMap) v.toJSON()
        n++
      }
      const lists = doc.getMap('lists')
      for (const k of lists.keys()) (lists.get(k) as InstanceType<typeof loro.LoroMovableList>).toJSON()
    }
    return n
  })
  const readAll = memory()

  console.log(
    JSON.stringify({
      runtime: RUNTIME,
      loadMs,
      firstWriteMs,
      readAllMs,
      nodesRead: read,
      memory: { base, loaded, written, readAll },
    }),
  )
}

// --- run --------------------------------------------------------------------------

/** A step of this script in a process of its own, its JSON line back. */
function step(runtime: 'node' | 'electron', stepArgs: string[]): Record<string, unknown> {
  const script = resolve(here, 'measure.ts')
  const electron = resolve(desktop, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  const [bin, env] =
    runtime === 'node'
      ? [process.execPath, { ...process.env }]
      : [electron, { ...process.env, ELECTRON_RUN_AS_NODE: '1' }]
  const r = spawnSync(bin, ['--expose-gc', '--max-old-space-size=8192', '--import', 'tsx', script, ...stepArgs], {
    cwd: desktop,
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.status !== 0) throw new Error(`${String(stepArgs[0])} failed (${String(r.status ?? r.signal)}):\n${r.stderr}`)
  const line = present(r.stdout.trim().split('\n').at(-1))
  return JSON.parse(line) as Record<string, unknown>
}

const median = (xs: number[]) => present([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)])
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`

function run(): void {
  const workspace = resolve(need('workspace'))
  const label = need('label')
  const documents = (arg('documents') ?? 'rich,tree,lists,lean').split(',') as DocumentName[]
  const runs = Number(arg('runs') ?? 5)
  const copies = Number(arg('copies') ?? 1)
  const keep = resolve(arg('keep') ?? tempFolder('aleph-crdt-'))
  mkdirSync(keep, { recursive: true })

  if (!existsSync(join(keep, 'index.db'))) {
    const made = step('node', ['index', '--workspace', workspace, '--out', keep])
    console.log(`index: ${String(made['blocks'])} blocks, loaded in ${String(made['loadMs'])} ms`)
  }
  mkdirSync(results, { recursive: true })

  for (const name of documents) {
    const am = AUTOMERGE.includes(name as unknown as AutomergeName)
    let built: Record<string, unknown>
    try {
      const earlier = join(results, `crdt-${label}-${name}.json`)
      built = args.includes('--reuse') && existsSync(earlier)
        ? ((JSON.parse(readFileSync(earlier, 'utf8')) as Record<string, unknown>)['built'] as Record<string, unknown>)
        : step('node', ['build', '--index', keep, '--document', name, '--out', keep, '--copies', String(copies)])
    } catch (e) {
      // A build that can't finish is a result: at a million, WASM's 4 GB.
      const failed = String(e instanceof Error ? e.message : e).split('\n').slice(0, 12).join('\n')
      writeFileSync(join(results, `crdt-${label}-${name}.json`), `${JSON.stringify({ label, document: name, shape: SHAPES[name], measuredAt: new Date().toISOString(), loro: '1.17.1', failed }, null, 2)}\n`)
      console.log(`${label} ${name}: the build failed\n${failed}`)
      continue
    }
    const sample = built['sample'] as { block: string; node: string | null }
    const sampleArg = sample.node === null ? sample.block : `${sample.block}:${sample.node}`
    const loads: Array<Record<string, unknown>> = []
    for (let i = 0; i < runs; i++) {
      loads.push(step('node', ['load', '--snapshot', join(keep, `${name}.snapshot`), '--document', name, '--sample', sampleArg]))
    }
    // Automerge has no shallow form.
    const shallowLoad = am ? null : step('node', ['load', '--snapshot', join(keep, `${name}.shallow`), '--document', name, '--sample', sampleArg])
    const electronLoad = step('electron', ['load', '--snapshot', join(keep, `${name}.snapshot`), '--document', name, '--sample', sampleArg])
    const out = { label, document: name, shape: am ? null : SHAPES[name], measuredAt: new Date().toISOString(), library: am ? '@automerge/automerge 3.5.0' : 'loro-crdt 1.17.1', built, loads, shallowLoad, electronLoad }
    writeFileSync(join(results, `crdt-${label}-${name}.json`), `${JSON.stringify(out, null, 2)}\n`)

    const size = built['size'] as Record<string, number>
    const mem = built['memory'] as { after: Memory }
    const ms = (k: string) => loads.map(l => l[k] as number)
    const loaded = loads.map(l => present((l['memory'] as Record<string, Memory>)['loaded']))
    const readAll = loads.map(l => present((l['memory'] as Record<string, Memory>)['readAll']))
    if (am) {
      const rss = (step: string) => median(loads.map(l => present((l['memory'] as Record<string, Memory>)[step]).rss - present((l['memory'] as Record<string, Memory>)['base']).rss))
      console.log(
        [
          `${label} ${name}: ${String(built['blocks'])} blocks, ${String(built['places'])} places`,
          `  build ${String(built['buildMs'])} ms, then resident ${mb(mem.after.rss)}`,
          `  saved ${mb(present(size['snapshot']))} (zstd ${mb(present(size['snapshotZstd']))})`,
          `  load ${median(ms('loadMs')).toFixed(1)} ms (worst ${Math.max(...ms('loadMs')).toFixed(1)}), first write ${median(ms('firstWriteMs')).toFixed(1)} ms, read every block ${median(ms('readAllMs')).toFixed(0)} ms`,
          `  resident over the base: loaded +${mb(rss('loaded'))}, written +${mb(rss('written'))}, every block read +${mb(rss('readAll'))}`,
          `  in Electron's Node, load ${(electronLoad['loadMs'] as number).toFixed(1)} ms`,
        ].join('\n'),
      )
      continue
    }
    console.log(
      [
        `${label} ${name}: ${String(built['blocks'])} blocks, ${String(built['places'])} places`,
        `  build ${String(built['buildMs'])} ms, then the main process's WASM ${mb(mem.after.wasm)}`,
        `  snapshot ${mb(present(size['snapshot']))} (zstd ${mb(present(size['snapshotZstd']))}), shallow ${mb(present(size['shallow']))} (zstd ${mb(present(size['shallowZstd']))})`,
        `  load ${median(ms('loadMs')).toFixed(1)} ms (worst ${Math.max(...ms('loadMs')).toFixed(1)}), first write ${median(ms('firstWriteMs')).toFixed(1)} ms, read every block ${median(ms('readAllMs')).toFixed(0)} ms`,
        `  memory loaded: WASM ${mb(median(loaded.map(m => m.wasm)))}, resident +${mb(median(loaded.map((m, i) => m.rss - present((present(loads[i])['memory'] as Record<string, Memory>)['base']).rss)))}`,
        `  memory after reading every block: WASM ${mb(median(readAll.map(m => m.wasm)))}, resident ${mb(median(readAll.map(m => m.rss)))}`,
        `  shallow load ${(present(shallowLoad)['loadMs'] as number).toFixed(1)} ms; in Electron's Node, load ${(electronLoad['loadMs'] as number).toFixed(1)} ms, WASM ${mb(present((electronLoad['memory'] as Record<string, Memory>)['readAll']).wasm)}`,
      ].join('\n'),
    )
  }
}

const swift = resolve(desktop, '../mobile/CRDTMeasure/.build/release/crdt-measure')

/** A snapshot loaded on Loro's native core `runs` times, through the Swift package's build for the Mac. */
function nativeLoads(snapshot: string, name: DocumentName, sampleArg: string, runs: number): Array<Record<string, unknown>> {
  const loads: Array<Record<string, unknown>> = []
  for (let i = 0; i < runs; i++) {
    const r = spawnSync(swift, ['load', snapshot, name, sampleArg], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (r.status !== 0) throw new Error(`native load failed (${String(r.status ?? r.signal)}):\n${r.stderr}`)
    loads.push(JSON.parse(present(r.stdout.trim().split('\n').at(-1))) as Record<string, unknown>)
  }
  return loads
}

function printNative(label: string, name: DocumentName, loads: Array<Record<string, unknown>>): void {
  const ms = (k: string) => loads.map(l => l[k] as number)
  const fp = (step: string) => median(loads.map(l => present((l['memory'] as Record<string, { footprint: number }>)[step]).footprint))
  console.log(
    `${label} ${name}, native: load ${median(ms('loadMs')).toFixed(1)} ms, first write ${median(ms('firstWriteMs')).toFixed(1)} ms, ` +
      `read every block ${median(ms('readAllMs')).toFixed(0)} ms; footprint from the start: loaded +${mb(fp('loaded') - fp('start'))}, ` +
      `written +${mb(fp('written') - fp('start'))}, every block read +${mb(fp('readAll') - fp('start'))}`,
  )
}

/**
 * Each document's snapshot loaded on Loro's native core, through the Swift
 * package's build for the Mac (`packages/mobile/CRDTMeasure`, `swift build
 * -c release`), `--runs` times, added to its results as `nativeLoads`.
 */
function native(): void {
  const label = need('label')
  const keep = resolve(need('keep'))
  const documents = (arg('documents') ?? 'rich,tree,lists,lean').split(',') as DocumentName[]
  const runs = Number(arg('runs') ?? 5)
  for (const name of documents) {
    const file = join(results, `crdt-${label}-${name}.json`)
    const out = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const sample = (out['built'] as { sample: { block: string; node: string | null } }).sample
    const sampleArg = sample.node === null ? sample.block : `${sample.block}:${sample.node}`
    out['nativeLoads'] = nativeLoads(join(keep, `${name}.snapshot`), name, sampleArg, runs)
    writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`)
    printNative(label, name, out['nativeLoads'] as Array<Record<string, unknown>>)
  }
}

/** A step that may fail, its failure kept as the result. */
function attempt(f: () => Record<string, unknown>): Record<string, unknown> {
  try {
    return f()
  } catch (e) {
    return { failed: String(e instanceof Error ? e.message : e).split('\n').slice(0, 8).join('\n') }
  }
}

/**
 * A million, built as WASM can't in one process: each document's 100,000
 * snapshot from `--from` (the folder `run` kept) is the base, copy 0; each
 * further copy is written onto it in a process of its own (`copy`); the
 * native core merges base and updates into one document and writes its
 * snapshots into `--out`. Then the loads, as `run` makes them, and on the
 * native core. The results go to `audit/results/crdt-<label>-<document>.json`.
 *
 *   pnpm crdt-measure grow --from <dir> --base-label 100k --out <dir> --label 1m [--copies 10] [--documents …] [--runs 5]
 */
function grow(): void {
  const from = resolve(need('from'))
  const baseLabel = need('base-label')
  const outDir = resolve(need('out'))
  const label = need('label')
  const copies = Number(arg('copies') ?? 10)
  const runs = Number(arg('runs') ?? 5)
  const documents = (arg('documents') ?? 'lean,lists,tree,rich').split(',') as DocumentName[]
  mkdirSync(outDir, { recursive: true })
  for (const name of documents) {
    const base = join(from, `${name}.snapshot`)
    const baseRun = JSON.parse(readFileSync(join(results, `crdt-${baseLabel}-${name}.json`), 'utf8')) as Record<string, unknown>
    const sample = (baseRun['built'] as { sample: { block: string; node: string | null } }).sample
    const sampleArg = sample.node === null ? sample.block : `${sample.block}:${sample.node}`

    const madeCopies: Array<Record<string, unknown>> = []
    const updates: string[] = []
    for (let k = 1; k < copies; k++) {
      const file = join(outDir, `${name}.u${k}`)
      madeCopies.push(step('node', ['copy', '--index', from, '--document', name, '--copies', String(copies), '--k', String(k), '--base', base, '--out', file]))
      updates.push(file)
    }
    const snapshot = join(outDir, `${name}.snapshot`)
    const shallow = join(outDir, `${name}.shallow`)
    const m = spawnSync(swift, ['merge', snapshot, shallow, base, ...updates], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (m.status !== 0) throw new Error(`merge failed (${String(m.status ?? m.signal)}):\n${m.stderr}`)
    const merge = JSON.parse(present(m.stdout.trim().split('\n').at(-1))) as Record<string, unknown>
    for (const u of updates) rmSync(u)
    const snap = readFileSync(snapshot)
    const shal = readFileSync(shallow)
    const size = {
      snapshot: snap.byteLength,
      snapshotGzip: gzipSync(snap).byteLength,
      snapshotZstd: zstdCompressSync(snap).byteLength,
      shallow: shal.byteLength,
      shallowGzip: gzipSync(shal).byteLength,
      shallowZstd: zstdCompressSync(shal).byteLength,
    }
    const built = { copies: madeCopies, merge, size, sample }

    const native = attempt(() => ({ loads: nativeLoads(snapshot, name, sampleArg, runs) }))
    const loads: Array<Record<string, unknown>> = []
    for (let i = 0; i < runs; i++) loads.push(attempt(() => step('node', ['load', '--snapshot', snapshot, '--document', name, '--sample', sampleArg])))
    const shallowLoad = attempt(() => step('node', ['load', '--snapshot', shallow, '--document', name, '--sample', sampleArg]))
    const electronLoad = attempt(() => step('electron', ['load', '--snapshot', snapshot, '--document', name, '--sample', sampleArg]))
    const out = { label, document: name, shape: SHAPES[name], measuredAt: new Date().toISOString(), loro: '1.17.1', built, nativeLoads: native['loads'] ?? native, loads, shallowLoad, electronLoad }
    writeFileSync(join(results, `crdt-${label}-${name}.json`), `${JSON.stringify(out, null, 2)}\n`)

    console.log(`${label} ${name}: merged ${String((merge['blocks'] as number | undefined) ?? '')} in ${String(merge['mergeMs'])} ms, footprint ${mb(Number(merge['footprint']))}; snapshot ${mb(size.snapshot)} (zstd ${mb(size.snapshotZstd)}), shallow ${mb(size.shallow)} (zstd ${mb(size.shallowZstd)})`)
    if (native['loads'] !== undefined) printNative(label, name, native['loads'] as Array<Record<string, unknown>>)
    else console.log(`  native: ${String(native['failed'])}`)
    const ok = loads.filter(l => l['failed'] === undefined)
    if (ok.length > 0) {
      const ms = (k: string) => ok.map(l => l[k] as number)
      const mem = (step: string) => median(ok.map(l => present((l['memory'] as Record<string, Memory>)[step]).wasm))
      console.log(`  WASM: load ${median(ms('loadMs')).toFixed(1)} ms, first write ${median(ms('firstWriteMs')).toFixed(1)} ms, read every block ${median(ms('readAllMs')).toFixed(0)} ms; WASM loaded ${mb(mem('loaded'))}, written ${mb(mem('written'))}, every block read ${mb(mem('readAll'))}`)
    }
    if (ok.length < loads.length) console.log(`  WASM: ${loads.length - ok.length} of ${loads.length} loads failed: ${String(String(present(loads.find(l => l['failed'] !== undefined))['failed']).split('\n')[0])}`)
  }
}

/**
 * The results as tables, one row a document, for the ledger:
 *
 *   pnpm crdt-measure report 100k 1m
 */
function report(): void {
  const labels = args.slice(1)
  const files = readdirSync(results).filter(f => f.startsWith('crdt-') && f.endsWith('.json'))
  const pick = (r: Array<Record<string, unknown>>, k: string) => r.filter(l => l['failed'] === undefined).map(l => l[k] as number)
  const fmt = (n: number | undefined, unit: string, digits = 0) => (n === undefined || Number.isNaN(n) ? '–' : `${n.toFixed(digits)} ${unit}`)
  for (const label of labels) {
    console.log(`\n${label}\n`)
    console.log('| Document | Snapshot (zstd) | Load | First write | Read every block | WASM loaded / read | Native loaded / read |')
    console.log('|---|---|---|---|---|---|---|')
    for (const f of files.filter(f => f.startsWith(`crdt-${label}-`)).sort()) {
      const r = JSON.parse(readFileSync(join(results, f), 'utf8')) as Record<string, unknown>
      const name = String(r['document'])
      if (r['failed'] !== undefined) {
        console.log(`| ${name} | the build failed: ${(r['failed'] as string).split('\n').find(l => l.includes('memory')) ?? ''} | | | | | |`)
        continue
      }
      const size = (r['built'] as { size: Record<string, number> }).size
      const loads = (r['loads'] as Array<Record<string, unknown>> | undefined) ?? []
      const wasm = (step: string) => median(loads.filter(l => l['failed'] === undefined).map(l => present((l['memory'] as Record<string, Memory>)[step]).wasm))
      const rss = (step: string) => median(loads.filter(l => l['failed'] === undefined).map(l => present((l['memory'] as Record<string, Memory>)[step]).rss - present((l['memory'] as Record<string, Memory>)['base']).rss))
      const native = Array.isArray(r['nativeLoads']) ? (r['nativeLoads'] as Array<Record<string, unknown>>) : []
      const fp = (step: string) => median(native.map(l => present((l['memory'] as Record<string, { footprint: number }>)[step]).footprint - present((l['memory'] as Record<string, { footprint: number }>)['start']).footprint))
      const am = name.startsWith('am-')
      const mem = am ? `+${mb(rss('loaded'))} / +${mb(rss('readAll'))} resident` : loads.some(l => l['failed'] === undefined) ? `${mb(wasm('loaded'))} / ${mb(wasm('readAll'))}` : 'failed'
      const nat = native.length > 0 ? `+${mb(fp('loaded'))} / +${mb(fp('readAll'))}` : '–'
      console.log(
        `| ${name} | ${mb(present(size['snapshot']))} (${mb(present(size['snapshotZstd']))}) | ${fmt(median(pick(loads, 'loadMs')), 'ms')} | ${fmt(median(pick(loads, 'firstWriteMs')), 'ms')} | ${fmt(median(pick(loads, 'readAllMs')), 'ms')} | ${mem} | ${nat} |`,
      )
    }
  }
}

// --- buckets (docs/plans/ea7-the-crdt-measured.md, The buckets) ---------------------
//
//   pnpm crdt-measure buckets run --index <dir> --label 1m --n 1024 [--copies 10] [--runs 5] [--keep <dir>] [--reuse]
//
// `run` builds every bucket in a process of its own (`buckets build`), then
// loads a sample of them `--runs` times (`buckets load`) and every one once
// as a new device would (`buckets every`), in Node and in Electron's Node.
// The results go to `audit/results/crdt-buckets-<label>-<n>.json`. On the
// buckets `run` built, each a process of its own (`writes.ts`):
//
//   buckets writes   each gesture through the services, its operations cold and warm
//   buckets day      a heavy day's 5,000 writes, their updates to a log
//   buckets fold     that log folded by its writer, one update a bucket
//   buckets take     another device taking a log
//   buckets merge    two devices, half a day each with the crossings, merged and repaired
//   buckets report   the results as the ledger's tables

/** What `buckets build` wrote beside the snapshots. */
const BUILT = 'buckets.json'

function bucketsBuild(): void {
  const db = openDatabase(resolve(need('index')))
  const out = resolve(need('out'))
  mkdirSync(out, { recursive: true })
  const built = buildBuckets(db, Number(need('n')), Number(arg('copies') ?? 1), out)
  db.close()
  writeFileSync(join(out, BUILT), JSON.stringify(built))
  const sizes = built.buckets.map(b => b.snapshot)
  console.log(JSON.stringify({ n: built.n, copies: built.copies, blocks: built.blocks, buildMs: Math.round(built.buildMs), largest: Math.max(...sizes), total: sizes.reduce((s, x) => s + x, 0), memory: memory() }))
}

/** A bucket's file, loaded: the doc, and how long the load took. */
function loadBucket(dir: string, b: number): [Loro.LoroDoc, number] {
  const bytes = readFileSync(join(dir, `${b}.snapshot`))
  return time(() => loro.LoroDoc.fromSnapshot(bytes))
}

/**
 * Every block of a loaded bucket read, and every list: what a store or an
 * index takes from it. A container's handle keeps its document alive until
 * the handle goes, so each is let go as soon as it's read, as the app would.
 */
function readBucket(doc: Loro.LoroDoc): number {
  let n = 0
  const blocks = doc.getMap('blocks')
  for (const k of blocks.keys()) {
    const v = blocks.get(k)
    if (v instanceof loro.LoroMap) {
      v.toJSON()
      v.free()
    }
    n++
  }
  const lists = doc.getMap('lists')
  for (const k of lists.keys()) {
    const l = lists.get(k) as Loro.LoroMovableList
    l.toJSON()
    l.free()
  }
  blocks.free()
  lists.free()
  return n
}

/**
 * A sample of buckets loaded in this fresh process and kept: each one's
 * load, its first write (a word added to a block's text, which decodes the
 * map holding the bucket's blocks) and a read of every block; then the
 * memory the sample holds, per bucket.
 */
function bucketsLoad(): void {
  const dir = resolve(need('dir'))
  const built = JSON.parse(readFileSync(join(dir, BUILT), 'utf8')) as BuiltBuckets
  const count = Math.min(Number(arg('sample') ?? 32), built.n)
  const largest = built.buckets.reduce((a, b) => (b.snapshot > a.snapshot ? b : a))
  const picks = [...new Set([...Array.from({ length: count - 1 }, (_, i) => Math.floor((i * built.n) / (count - 1))), largest.bucket])]
  const base = memory()
  const kept: Loro.LoroDoc[] = []
  const loads = picks.map(b => {
    const info = present(built.buckets[b])
    const [doc, loadMs] = loadBucket(dir, b)
    doc.setPeerId(2)
    const [, firstWriteMs] = time(() => {
      if (info.sample === null) return
      const blocks = doc.getMap('blocks')
      const m = blocks.get(info.sample) as Loro.LoroMap
      m.set('text', `${(m.get('text') as string | undefined) ?? ''} x`)
      doc.commit()
      m.free()
      blocks.free()
    })
    const [read, readAllMs] = time(() => readBucket(doc))
    kept.push(doc)
    return { bucket: b, blocks: info.blocks, snapshot: info.snapshot, loadMs, firstWriteMs, readAllMs, read }
  })
  const held = memory()
  for (const doc of kept) doc.free()
  console.log(
    JSON.stringify({
      runtime: RUNTIME,
      loads,
      memory: { base, held, perBucket: { wasm: (held.wasm - base.wasm) / picks.length, rss: (held.rss - base.rss) / picks.length } },
    }),
  )
}

/**
 * Every bucket loaded in turn, every block read, the bucket let go: what a
 * new device reads to build its store or its index. WASM's memory never
 * shrinks, so its size at the end is the high-water mark.
 */
function bucketsEvery(): void {
  const dir = resolve(need('dir'))
  const built = JSON.parse(readFileSync(join(dir, BUILT), 'utf8')) as BuiltBuckets
  const base = memory()
  let read = 0
  let loadMs = 0
  const [, totalMs] = time(() => {
    for (let b = 0; b < built.n; b++) {
      const [doc, ms] = loadBucket(dir, b)
      loadMs += ms
      read += readBucket(doc)
      doc.free()
    }
  })
  console.log(
    JSON.stringify({
      runtime: RUNTIME,
      buckets: built.n,
      read,
      totalMs,
      loadMs,
      memory: { base, end: memory(), maxRss: process.resourceUsage().maxRSS * 1024 },
    }),
  )
}

const pct = (xs: number[], p: number) => present([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))])

function bucketsRun(): void {
  const label = need('label')
  const n = Number(need('n'))
  const copies = Number(arg('copies') ?? 1)
  const runs = Number(arg('runs') ?? 5)
  const keep = resolve(arg('keep') ?? tempFolder('aleph-buckets-'))
  const dir = join(keep, `buckets-${n}`)
  mkdirSync(results, { recursive: true })
  const built = args.includes('--reuse') && existsSync(join(dir, BUILT))
    ? { reused: true }
    : step('node', ['buckets', 'build', '--index', resolve(need('index')), '--n', String(n), '--copies', String(copies), '--out', dir])
  const info = JSON.parse(readFileSync(join(dir, BUILT), 'utf8')) as BuiltBuckets
  const loads: Array<Record<string, unknown>> = []
  for (let i = 0; i < runs; i++) loads.push(step('node', ['buckets', 'load', '--dir', dir]))
  const every = step('node', ['buckets', 'every', '--dir', dir])
  const electronEvery = step('electron', ['buckets', 'every', '--dir', dir])
  const out = { label, n, copies, measuredAt: new Date().toISOString(), library: 'loro-crdt 1.17.1', built, buckets: info.buckets, buildMs: info.buildMs, loads, every, electronEvery }
  writeFileSync(join(results, `crdt-buckets-${label}-${n}.json`), `${JSON.stringify(out, null, 2)}\n`)

  const b = info.buckets
  const sizes = b.map(x => x.snapshot)
  const all = loads.flatMap(l => l['loads'] as Array<{ loadMs: number; firstWriteMs: number; readAllMs: number }>)
  const per = loads.map(l => (l['memory'] as { perBucket: { wasm: number } }).perBucket.wasm)
  const ev = every as { totalMs: number; memory: { end: Memory; maxRss: number } }
  const eev = electronEvery as { totalMs: number; memory: { end: Memory } }
  console.log(
    [
      `${label}, ${n} buckets: ${info.blocks} blocks, ${b.reduce((s, x) => s + x.entries, 0)} entries; built in ${(info.buildMs / 1000).toFixed(1)} s`,
      `  blocks a bucket: median ${median(b.map(x => x.blocks))}, largest ${Math.max(...b.map(x => x.blocks))}`,
      `  snapshot: median ${mb(median(sizes))}, largest ${mb(Math.max(...sizes))}, all ${mb(sizes.reduce((s, x) => s + x, 0))} (zstd ${mb(b.reduce((s, x) => s + x.snapshotZstd, 0))}), shallow all ${mb(b.reduce((s, x) => s + x.shallow, 0))}`,
      `  load median ${median(all.map(x => x.loadMs)).toFixed(2)} ms (p95 ${pct(all.map(x => x.loadMs), 0.95).toFixed(2)}), first write ${median(all.map(x => x.firstWriteMs)).toFixed(2)} ms (p95 ${pct(all.map(x => x.firstWriteMs), 0.95).toFixed(2)}), read every block ${median(all.map(x => x.readAllMs)).toFixed(2)} ms`,
      `  memory a bucket holds, loaded and read: WASM ${mb(median(per))}`,
      `  every bucket in turn: ${(ev.totalMs / 1000).toFixed(1)} s, WASM at the end ${mb(ev.memory.end.wasm)}, peak resident ${mb(ev.memory.maxRss)}; in Electron's Node ${(eev.totalMs / 1000).toFixed(1)} s, WASM ${mb(eev.memory.end.wasm)}`,
    ].join('\n'),
  )
}

/** A copy of the index in `dir`, in a folder of its own. */
function copyIndex(dir: string): string {
  const to = tempFolder('aleph-writes-')
  for (const f of ['index.db', 'index.db-wal', 'index.db-shm']) {
    if (existsSync(join(resolve(dir), f))) copyFileSync(join(resolve(dir), f), join(to, f), constants.COPYFILE_FICLONE)
  }
  return to
}

/** A copy of the index in `dir`, opened: the gestures write it. */
function openCopy(dir: string): Database {
  return openDatabase(copyIndex(dir))
}

/** A write's cost as the results keep it: the updates by their size. */
function costOf(cost: WriteCost): Record<string, unknown> {
  const { updates, ...rest } = cost
  return { ...rest, updates: updates.map(([b, u]) => [b, u.byteLength]) }
}

/**
 * Each gesture of the catalogue through the services on a copy of the
 * index, its writes turned into the buckets' operations: cold, with no
 * bucket loaded, then undone, then made again warm, its buckets in the cache.
 *
 *   pnpm crdt-measure buckets writes --index <dir> --dir <buckets> --n <buckets> [--rounds 5] [--cap 64]
 */
function bucketsWrites(): void {
  const db = openCopy(need('index'))
  const store = new BucketStore(resolve(need('dir')), Number(need('n')), 2, Number(arg('cap') ?? 64))
  const gestures = new Gestures(db, 1)
  const translator = new Translator(db, store, 'mac')
  // Today with a few rows, so Tab has a row above to go under.
  for (let i = 0; i < 3; i++) gestures.run('enter')
  translator.translate()
  const out: Array<Record<string, unknown>> = []
  const measure = (g: Gesture, warmth: 'cold' | 'warm') => {
    if (warmth === 'cold') store.drop()
    const [made, serviceMs] = time(() => gestures.run(g))
    out.push({ gesture: made, warmth, serviceMs, ...costOf(translator.translate()) })
    return made
  }
  const rounds = Number(arg('rounds') ?? 5)
  for (let r = 0; r < rounds; r++) {
    for (const g of ['enter', 'type', 'tab', 'shiftTab', 'tick', 'tag', 'drag', 'delete', 'restore'] as Gesture[]) {
      if (measure(g, 'cold') !== g) continue
      measure('undo', 'warm')
      measure('redo', 'warm')
    }
    for (const g of ['paste', 'capture'] as Gesture[]) {
      measure(g, 'cold')
      measure(g, 'warm')
    }
  }
  console.log(JSON.stringify({ n: store.n, loads: store.loads, split: store.split, compactions: store.compactions, compactMs: store.compactMs, writes: out }))
}

/** A day's log: each update with its bucket, in the order made. */
function writeLog(file: string, log: Array<[number, Uint8Array]>): void {
  const parts: Buffer[] = []
  for (const [b, u] of log) {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(b, 0)
    head.writeUInt32LE(u.byteLength, 4)
    parts.push(head, Buffer.from(u))
  }
  writeFileSync(file, Buffer.concat(parts))
}

function readLog(file: string): Array<[number, Uint8Array]> {
  const buf = readFileSync(file)
  const out: Array<[number, Uint8Array]> = []
  for (let at = 0; at < buf.length; ) {
    const b = buf.readUInt32LE(at)
    const len = buf.readUInt32LE(at + 4)
    out.push([b, new Uint8Array(buf.subarray(at + 8, at + 8 + len))])
    at += 8 + len
  }
  return out
}

/**
 * A heavy day's 5,000 writes through the services on a copy of the index,
 * each turned into the buckets' operations with a cache of `--cap`; the
 * day's updates written to `--log`, for `buckets take`.
 *
 *   pnpm crdt-measure buckets day --index <dir> --dir <buckets> --n <buckets> --log <file> [--seed 1] [--cap 64] [--scale 1]
 */
function bucketsDay(): void {
  const db = openCopy(need('index'))
  const store = new BucketStore(resolve(need('dir')), Number(need('n')), 2, Number(arg('cap') ?? 64))
  const gestures = new Gestures(db, Number(arg('seed') ?? 1))
  const translator = new Translator(db, store, 'mac')
  const log: Array<[number, Uint8Array]> = []
  log.push(...translator.translate().updates)
  const plan = gestures.day(Number(arg('scale') ?? 1))
  const costs: Array<{ gesture: Gesture; serviceMs: number; cost: WriteCost }> = []
  const [, dayMs] = time(() => {
    for (const g of plan) {
      const [made, serviceMs] = time(() => gestures.run(g))
      const cost = translator.translate()
      log.push(...cost.updates)
      costs.push({ gesture: made, serviceMs, cost })
    }
  })
  writeLog(resolve(need('log')), log)
  const crdt = (c: WriteCost) => c.readMs + c.loadMs + c.opsMs + c.commitMs
  const byGesture: Record<string, unknown> = {}
  for (const g of GESTURES) {
    const cs = costs.filter(c => c.gesture === g)
    if (cs.length === 0) continue
    byGesture[g] = {
      count: cs.length,
      crdtMs: { median: median(cs.map(c => crdt(c.cost))), p95: pct(cs.map(c => crdt(c.cost)), 0.95), max: Math.max(...cs.map(c => crdt(c.cost))) },
      bytes: { median: median(cs.map(c => c.cost.bytes)), total: cs.reduce((s, c) => s + c.cost.bytes, 0) },
      buckets: median(cs.map(c => c.cost.buckets.length)),
    }
  }
  const all = costs.map(c => crdt(c.cost))
  const heaviest = [...costs]
    .sort((a, b) => crdt(b.cost) - crdt(a.cost))
    .slice(0, 8)
    .map(c => ({ gesture: c.gesture, crdtMs: crdt(c.cost), serviceMs: c.serviceMs, buckets: c.cost.buckets.length, loaded: c.cost.loaded, loadMs: c.cost.loadMs, bytes: c.cost.bytes }))
  console.log(
    JSON.stringify({
      n: store.n,
      cap: store.cap,
      writes: costs.length,
      heaviest,
      dayMs,
      serviceMs: costs.reduce((s, c) => s + c.serviceMs, 0),
      crdtMs: { total: all.reduce((s, x) => s + x, 0), median: median(all), p95: pct(all, 0.95), p99: pct(all, 0.99), max: Math.max(...all) },
      loads: store.loads,
      loadMs: store.loadMs,
      compactions: store.compactions,
      compactMs: store.compactMs,
      updates: log.length,
      bytes: log.reduce((s, [, u]) => s + u.byteLength, 0),
      buckets: new Set(log.map(([b]) => b)).size,
      byGesture,
      memory: memory(),
    }),
  )
}

/**
 * A day's log folded by the device that wrote it: one update a bucket,
 * from the bucket as it was before the day, for others to take whole.
 *
 *   pnpm crdt-measure buckets fold --dir <buckets> --log <file> --out <file>
 */
function bucketsFold(): void {
  const dir = resolve(need('dir'))
  const log = readLog(resolve(need('log')))
  const byBucket = new Map<number, Uint8Array[]>()
  for (const [b, u] of log) byBucket.set(b, [...(byBucket.get(b) ?? []), u])
  const folded: Array<[number, Uint8Array]> = []
  const [, ms] = time(() => {
    for (const [b, updates] of byBucket) {
      const [doc] = loadBucket(dir, b)
      const from = doc.oplogVersion()
      doc.importBatch(updates)
      folded.push([b, doc.export({ mode: 'update', from })])
      from.free()
      doc.free()
    }
  })
  writeLog(resolve(need('out')), folded)
  console.log(JSON.stringify({ buckets: byBucket.size, updates: log.length, bytes: log.reduce((s, [, u]) => s + u.byteLength, 0), foldedBytes: folded.reduce((s, [, u]) => s + u.byteLength, 0), ms }))
}

/**
 * Another device takes the day in this fresh process: each bucket the log
 * names loaded from the buckets as they were before it, its updates
 * imported, the events the import sends counted, and the bucket let go.
 *
 *   pnpm crdt-measure buckets take --dir <buckets> --log <file> [--compact]
 */
async function bucketsTake(): Promise<void> {
  const dir = resolve(need('dir'))
  const log = readLog(resolve(need('log')))
  const byBucket = new Map<number, Uint8Array[]>()
  for (const [b, u] of log) byBucket.set(b, [...(byBucket.get(b) ?? []), u])
  const base = memory()
  let loadMs = 0
  let importMs = 0
  let compactMs = 0
  let batches = 0
  let events = 0
  const start = performance.now()
  let i = 0
  for (const [b, updates] of byBucket) {
    const [doc, ms] = loadBucket(dir, b)
    loadMs += ms
    const sub = doc.subscribe(batch => {
      batches++
      events += batch.events.length
    })
    importMs += time(() => doc.importBatch(updates))[1]
    await Promise.resolve()
    sub()
    if (args.includes('--compact')) compactMs += time(() => doc.export({ mode: 'snapshot' }))[1]
    doc.free()
    // An event's diff can hold a container's handle, which keeps its
    // document alive until a finalizer runs, after the event loop turns:
    // the loop turns every 16 buckets, with a collection forced unless
    // `--no-gc`, which leaves it to V8.
    if (++i % 16 === 0) {
      if (!args.includes('--no-gc')) (globalThis as { gc?: () => void }).gc?.()
      await new Promise(r => setImmediate(r))
    }
  }
  const totalMs = performance.now() - start
  console.log(
    JSON.stringify({
      runtime: RUNTIME,
      buckets: byBucket.size,
      updates: log.length,
      bytes: log.reduce((s, [, u]) => s + u.byteLength, 0),
      totalMs,
      loadMs,
      importMs,
      compactMs,
      batches,
      events,
      memory: { base, end: memory(), maxRss: process.resourceUsage().maxRSS * 1024 },
    }),
  )
}

/** Another device's updates, taken into the buckets they name and kept. */
function takeInto(store: BucketStore, log: Array<[number, Uint8Array]>): { buckets: number; ms: number } {
  const byBucket = new Map<number, Uint8Array[]>()
  for (const [b, u] of log) byBucket.set(b, [...(byBucket.get(b) ?? []), u])
  const [, ms] = time(() => {
    for (const [b, updates] of byBucket) {
      store.doc(b).importBatch(updates)
      for (const u of updates) store.keep(b, u)
      store.trim()
    }
  })
  return { buckets: byBucket.size, ms }
}

/**
 * Two devices, each with its own copy of the index and of the buckets: a
 * base device makes today first, then each device makes half a day's
 * writes and the crossings (a row moved two ways, a row's text edited on
 * both, two rows each put under the other, a row tagged on both); each
 * takes the other's updates, makes the repairs its losing writes leave,
 * and takes the other's repairs. The buckets both touched are then
 * compared, which says whether the devices converged.
 *
 *   pnpm crdt-measure buckets merge --index <dir> --dir <buckets> --n <buckets> [--cap 64] [--scale 0.5]
 */
function bucketsMerge(): void {
  const dir = resolve(need('dir'))
  const n = Number(need('n'))
  const cap = Number(arg('cap') ?? 64)
  const scale = Number(arg('scale') ?? 0.5)

  // The base: today made, its updates the starting point of both devices.
  const baseDir = copyIndex(need('index'))
  const baseDb = openDatabase(baseDir)
  const baseStore = new BucketStore(dir, n, 4, cap)
  const baseTr = new Translator(baseDb, baseStore, 'base')
  new Gestures(baseDb, 0)
  const base = baseTr.translate().updates
  const crossings = crossingsOf(baseDb)
  baseDb.close()

  const device = (peer: number, name: string, seed: number) => {
    const db = openDatabase(copyIndex(baseDir))
    const store = new BucketStore(dir, n, peer, cap)
    for (const [b, u] of base) store.keep(b, u)
    const tr = new Translator(db, store, name)
    const gestures = new Gestures(db, seed)
    const log: Array<[number, Uint8Array]> = [...tr.translate().updates]
    const [, ms] = time(() => {
      for (const g of gestures.day(scale)) {
        gestures.run(g)
        log.push(...tr.translate().updates)
      }
    })
    return { db, store, tr, name, log, ms }
  }
  const a = device(2, 'mac', 1)
  const b = device(3, 'phone', 2)
  for (const [side, d] of [[0, a], [1, b]] as const) for (const c of cross(d.db, d.tr, crossings, side)) d.log.push(...c.updates)

  const aTakes = takeInto(a.store, b.log)
  const bTakes = takeInto(b.store, a.log)
  const aRepairs = repair(a, b.tr)
  const bRepairs = repair(b, a.tr)
  takeInto(a.store, bRepairs.log)
  takeInto(b.store, aRepairs.log)

  // Every bucket either device changed, the same on both: its state, with a
  // map's keys in order, since two documents may list them apart.
  const canonical = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canonical) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])])) : v
  const changed = new Set([...a.log, ...b.log, ...aRepairs.log, ...bRepairs.log].map(([bk]) => bk))
  let differ = 0
  const differences: Array<Record<string, unknown>> = []
  // A root map a device only read is there, empty, on that device alone: the same state.
  const roots = (j: Record<string, Record<string, unknown>>) => Object.fromEntries(Object.entries(j).filter(([, v]) => Object.keys(v ?? {}).length > 0))
  for (const bk of changed) {
    const ja = roots(canonical(a.store.doc(bk).toJSON()) as Record<string, Record<string, unknown>>)
    const jb = roots(canonical(b.store.doc(bk).toJSON()) as Record<string, Record<string, unknown>>)
    if (JSON.stringify(ja) !== JSON.stringify(jb)) {
      differ++
      // Where they differ: the containers and the keys.
      if (differences.length < 5) {
        for (const root of new Set([...Object.keys(ja), ...Object.keys(jb)])) {
          const ra = ja[root] ?? {}
          const rb = jb[root] ?? {}
          for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
            if (JSON.stringify(ra[k]) !== JSON.stringify(rb[k])) differences.push({ bucket: bk, root, key: k, mac: ra[k], phone: rb[k] })
          }
        }
      }
    }
    a.store.trim()
    b.store.trim()
  }
  const bytes = (log: Array<[number, Uint8Array]>) => log.reduce((s, [, u]) => s + u.byteLength, 0)
  console.log(
    JSON.stringify({
      n,
      cap,
      writes: { mac: a.log.length, phone: b.log.length },
      bytes: { mac: bytes(a.log), phone: bytes(b.log) },
      dayMs: { mac: a.ms, phone: b.ms },
      macTakes: aTakes,
      phoneTakes: bTakes,
      repairs: { mac: { ...aRepairs, log: undefined, bytes: bytes(aRepairs.log) }, phone: { ...bRepairs, log: undefined, bytes: bytes(bRepairs.log) } },
      changedBuckets: changed.size,
      differ,
      differences: differences.slice(0, 10),
      memory: memory(),
    }),
  )
}

/**
 * The buckets' results as the ledger's tables:
 *
 *   pnpm crdt-measure buckets report 1m 256 1024 4096
 */
function bucketsReport(): void {
  const [label, ...ns] = args.slice(2)
  const read = (name: string): unknown => {
    const file = join(results, `crdt-buckets-${String(label)}-${name}.json`)
    if (!existsSync(file) || readFileSync(file, 'utf8').trim() === '') return null
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  }
  const ms = (x: number | undefined, d = 1) => (x === undefined ? '–' : `${x.toFixed(d)} ms`)
  const s = (x: number) => `${(x / 1000).toFixed(1)} s`
  const crdt = (w: WriteRow) => w.readMs + w.loadMs + w.opsMs + w.commitMs

  console.log(`\n${String(label)}: a bucket\n`)
  console.log(`| | ${ns.map(n => `${n} buckets`).join(' | ')} |`)
  console.log(`|---|${ns.map(() => '---|').join('')}`)
  const runs = ns.map(n => (read(n) as Runs | null))
  const row = (name: string, f: (r: Runs) => string) => { console.log(`| ${name} | ${runs.map(r => (r === null ? '–' : f(r))).join(' | ')} |`) }
  row('Blocks a bucket, median (largest)', r => `${median(r.buckets.map(b => b.blocks))} (${Math.max(...r.buckets.map(b => b.blocks))})`)
  row('Snapshots, all (zstd)', r => `${mb(r.buckets.reduce((t, b) => t + b.snapshot, 0))} (${mb(r.buckets.reduce((t, b) => t + b.snapshotZstd, 0))})`)
  row('A bucket\'s snapshot, median', r => mb(median(r.buckets.map(b => b.snapshot))))
  const loads = (r: Runs) => r.loads.flatMap(l => l.loads)
  row('Load, median (p95)', r => `${ms(median(loads(r).map(l => present(l['loadMs']))), 2)} (${ms(pct(loads(r).map(l => present(l['loadMs'])), 0.95), 2)})`)
  row('First write, median (p95)', r => `${ms(median(loads(r).map(l => present(l['firstWriteMs']))), 2)} (${ms(pct(loads(r).map(l => present(l['firstWriteMs'])), 0.95), 2)})`)
  row('Read every block', r => ms(median(loads(r).map(l => present(l['readAllMs'])))))
  row('Memory a bucket holds (WASM)', r => mb(median(r.loads.map(l => l.memory.perBucket.wasm))))
  row('A new device reads every bucket', r => `${s(r.every.totalMs)}, ${s(r.electronEvery.totalMs)} in Electron`)
  row('Its peak WASM', r => mb(r.every.memory.end.wasm))

  console.log(`\n${String(label)}: a write, its CRDT work (median; cold, then warm)\n`)
  console.log(`| Gesture | ${ns.map(n => `${n} buckets`).join(' | ')} | Buckets it changes | Bytes |`)
  console.log(`|---|${ns.map(() => '---|').join('')}---|---|`)
  const writes = ns.map(n => (read(`${n}-writes`) as { writes: WriteRow[] } | null)?.writes)
  const pick = (ws: WriteRow[] | undefined, g: string, warmth: string) => ws?.filter(w => w.gesture === g && w.warmth === warmth) ?? []
  for (const g of ['enter', 'type', 'tab', 'shiftTab', 'tick', 'tag', 'drag', 'delete', 'restore', 'paste', 'capture', 'undo', 'redo']) {
    const cold = g === 'undo' || g === 'redo' ? 'warm' : 'cold'
    const cells = writes.map(ws => {
      const c = pick(ws, g, cold).map(crdt)
      const w = g === 'undo' || g === 'redo' ? [] : pick(ws, g === 'paste' || g === 'capture' ? g : 'redo', 'warm').map(crdt)
      return c.length === 0 ? '–' : `${ms(median(c))}${w.length > 0 ? `; ${ms(median(w), 2)}` : ''}`
    })
    const any = writes.find(ws => pick(ws, g, cold).length > 0)
    const sample = pick(any, g, cold)
    console.log(`| ${g} | ${cells.join(' | ')} | ${sample.length > 0 ? median(sample.map(w => w.buckets.length)) : '–'} | ${sample.length > 0 ? median(sample.map(w => w.bytes)) : '–'} |`)
  }

  console.log(`\n${String(label)}: a day of 5,000 writes, and another device taking it\n`)
  console.log(`| | ${ns.map(n => `${n} buckets`).join(' | ')} |`)
  console.log(`|---|${ns.map(() => '---|').join('')}`)
  const days = ns.map(n => (read(`${n}-day`) as Day | null))
  const takes = ns.map(n => (read(`${n}-take`) as Take | null))
  const etakes = ns.map(n => (read(`${n}-take-electron`) as Take | null))
  const drow = (name: string, f: (i: number) => string) => { console.log(`| ${name} | ${ns.map((_, i) => f(i)).join(' | ')} |`) }
  drow('A write\'s CRDT work, median / p95 / p99 / max', i => (days[i] === null ? '–' : `${ms(present(days[i]).crdtMs.median, 2)} / ${ms(present(days[i]).crdtMs.p95)} / ${ms(present(days[i]).crdtMs.p99)} / ${ms(present(days[i]).crdtMs.max)}`))
  drow('The day\'s CRDT work, all', i => (days[i] === null ? '–' : s(present(days[i]).crdtMs.total)))
  drow('Buckets it changed', i => (days[i] === null ? '–' : String(present(days[i]).buckets)))
  drow('Its updates (bytes)', i => (days[i] === null ? '–' : `${String(present(days[i]).updates)} (${mb(present(days[i]).bytes)})`))
  drow('Peak WASM of the device writing', i => (days[i] === null ? '–' : mb(present(days[i]).memory.wasm)))
  drow('Another device takes it', i => (takes[i] === null ? '–' : `${s(present(takes[i]).totalMs - present(takes[i]).compactMs)} (loads ${s(present(takes[i]).loadMs)}, imports ${s(present(takes[i]).importMs)})`))
  drow('In Electron\'s Node', i => (etakes[i] === null ? '–' : s(present(etakes[i]).totalMs)))
  drow('Compacting what it took', i => (takes[i] === null ? '–' : s(present(takes[i]).compactMs)))
  drow('Its peak WASM', i => (takes[i] === null ? '–' : mb(present(takes[i]).memory.end.wasm)))

  console.log(`\n${String(label)}: two devices, half a day each, merged\n`)
  console.log(`| | ${ns.map(n => `${n} buckets`).join(' | ')} |`)
  console.log(`|---|${ns.map(() => '---|').join('')}`)
  const merges = ns.map(n => (read(`${n}-merge`) as Merge | null))
  const mrow = (name: string, f: (m: Merge) => string) => { console.log(`| ${name} | ${merges.map(m => (m === null ? '–' : f(m))).join(' | ')} |`) }
  mrow('Each takes the other\'s', m => `${s(m.macTakes.ms)} and ${s(m.phoneTakes.ms)} (${String(m.macTakes.buckets)} and ${String(m.phoneTakes.buckets)} buckets)`)
  mrow('Repairs found (moved two ways, cycles, texts)', m => `${String(m.repairs.mac.found.movedTwoWays)}, ${String(m.repairs.mac.found.cycles)}, ${String(m.repairs.mac.found.texts + m.repairs.phone.found.texts)}`)
  mrow('Repairs written, by whose write lost', m => `${String(m.repairs.mac.written)} on the Mac, ${String(m.repairs.phone.written)} on the phone, in ${ms(m.repairs.mac.ms + m.repairs.phone.ms)}`)
  mrow('Buckets that differ after', m => `${String(m.differ)} of ${String(m.changedBuckets)}`)
}

function buckets(): void {
  const sub = args[1]
  if (sub === 'build') bucketsBuild()
  else if (sub === 'load') bucketsLoad()
  else if (sub === 'every') bucketsEvery()
  else if (sub === 'run') bucketsRun()
  else if (sub === 'writes') bucketsWrites()
  else if (sub === 'day') bucketsDay()
  else if (sub === 'take') void bucketsTake()
  else if (sub === 'merge') bucketsMerge()
  else if (sub === 'fold') bucketsFold()
  else if (sub === 'report') bucketsReport()
  else {
    console.error('pnpm crdt-measure buckets run|writes|day|take … (see the comments above `buckets`)')
    process.exit(1)
  }
}

if (command === 'index') index()
else if (command === 'buckets') buckets()
else if (command === 'build') build()
else if (command === 'load') load()
else if (command === 'run') run()
else if (command === 'native') native()
else if (command === 'copy') copy()
else if (command === 'grow') grow()
else if (command === 'report') report()
else {
  console.error('pnpm crdt-measure run --workspace <folder> --label <label> [--documents rich,tree,lists,lean] [--runs 5] [--keep <dir>]')
  process.exit(1)
}

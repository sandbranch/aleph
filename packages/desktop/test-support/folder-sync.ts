import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// A stand-in sync service between two copies of a workspace folder, for the session tests of two computers
// (writer-role, sync-order): moved out of writer-role.test.ts for backlog #1845, docs/plans/sync-order.md.

/**
 * A sync service between two copies of the folder, as iCloud is between two
 * computers: each copy's changes reach the other, until the network is cut.
 * Joined again, a file both copies changed keeps the version of copy `wins`
 * and puts the other beside it, `home 2.org`. A path `held` names crosses
 * neither way until it names it no more: the order a service brings files in.
 */
export class FolderSync {
  up = true
  /** A path the service has not brought yet: it crosses neither way. */
  held: (path: string) => boolean = () => false
  /** Each file as both copies last held it. */
  private base = new Map<string, Buffer>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly dirs: readonly [string, string],
    private readonly wins: 0 | 1,
    /** A folder outside both copies, where a file is staged before its rename. */
    private readonly staging: string,
  ) {}

  start(): void {
    this.timer = setInterval(() => {
      if (this.up) this.step()
    }, 100)
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer)
  }

  /** `data` at `path` in copy `side`, as the service brought it there. */
  arrive(side: 0 | 1, path: string, data: Buffer): void {
    this.put(side, path, data)
    this.base.set(path, data)
  }

  step(): void {
    const a = files(this.dirs[0])
    const b = files(this.dirs[1])
    for (const path of new Set([...a.keys(), ...b.keys()])) {
      if (this.held(path)) continue
      const x = a.get(path)
      const y = b.get(path)
      const o = this.base.get(path)
      if (same(x, y)) {
        if (x === undefined) this.base.delete(path)
        else this.base.set(path, x)
        continue
      }
      const xMoved = !same(x, o)
      const yMoved = !same(y, o)
      if (xMoved && !yMoved) this.both(path, x)
      else if (yMoved && !xMoved) this.both(path, y)
      else if (x === undefined || y === undefined) this.both(path, x ?? y)
      else {
        const [kept, set] = this.wins === 0 ? [x, y] : [y, x]
        this.both(path, kept)
        this.both(path.replace(/(\.[^./]+)$/, ' 2$1'), set)
      }
    }
  }

  private both(path: string, data: Buffer | undefined): void {
    this.put(0, path, data)
    this.put(1, path, data)
    if (data === undefined) this.base.delete(path)
    else this.base.set(path, data)
  }

  private put(side: 0 | 1, path: string, data: Buffer | undefined): void {
    const target = join(this.dirs[side], path)
    if (data === undefined) {
      rmSync(target, { force: true })
      return
    }
    if (existsSync(target) && readFileSync(target).equals(data)) return
    // Through a rename, as a sync service lands a file.
    const staged = join(this.staging, `sync-${side}`)
    writeFileSync(staged, data)
    mkdirSync(dirname(target), { recursive: true })
    renameSync(staged, target)
  }
}

const same = (x: Buffer | undefined, y: Buffer | undefined) => (x === undefined ? y === undefined : y !== undefined && x.equals(y))

/** Every file under `dir`, by its path in it. */
function files(dir: string, under = ''): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  for (const e of readdirSync(join(dir, under), { withFileTypes: true })) {
    const path = under === '' ? e.name : `${under}/${e.name}`
    if (e.isDirectory()) for (const [p, data] of files(dir, path)) out.set(p, data)
    else if (e.isFile()) {
      try {
        out.set(path, readFileSync(join(dir, path)))
      } catch {
        // Gone since the listing.
      }
    }
  }
  return out
}

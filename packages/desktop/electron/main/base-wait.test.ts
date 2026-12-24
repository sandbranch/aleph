// What the folder says of a base coming, for a computer new to the workspace (backlog #1365, #1435): another
// computer's folder is a sign of a base only while its lineage stands, that is it runs or its file names a base.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseComing } from './base-wait.js'
import { DocumentFolder, type DeviceFile } from './document/folder.js'
import { ROLE_STALE_MS } from './document/role.js'

const NOW = Date.UTC(2026, 10, 5, 12)
const LINEAGE = { seed: '11', seededAt: NOW - 3_600_000 }

describe('what the folder says of a base coming (#1435)', () => {
  let root: string
  let folder: string
  let app: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-base-wait-'))
    folder = join(root, 'workspace')
    app = join(root, 'app')
    mkdirSync(folder, { recursive: true })
    // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
    writeFileSync(join(folder, 'home.org'), '')
    mkdirSync(app, { recursive: true })
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  /** Another device's file in the folder, as it wrote it. */
  const other = (file: Omit<DeviceFile, 'name'>) => {
    new DocumentFolder(folder, 'other').writeDevice({ name: 'Another computer', ...file })
  }
  const coming = () => baseComing(app, folder, 'mine', NOW).kind

  it('a computer that runs, with a lineage and no base yet: one is coming', () => {
    other({ kind: 'desktop', seen: NOW - 10_000, ...LINEAGE })
    expect(coming()).toBe('devices')
  })

  it('a computer that closed before its first base: none is coming', () => {
    other({ kind: 'desktop', seen: 0, ...LINEAGE })
    expect(coming()).toBe('none')
  })

  it('a computer silent past ROLE_STALE_MS with no base: none is coming', () => {
    other({ kind: 'desktop', seen: NOW - ROLE_STALE_MS, ...LINEAGE })
    expect(coming()).toBe('none')
  })

  it('a computer that closed, whose file names a base the folder lacks yet: one is coming', () => {
    other({ kind: 'desktop', seen: 0, ...LINEAGE, base: 'v1' })
    expect(coming()).toBe('devices')
  })

  it('a phone, seen now: none is coming', () => {
    other({ kind: 'phone', seen: NOW })
    expect(coming()).toBe('none')
  })
})

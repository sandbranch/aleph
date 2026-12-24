// Claude Desktop's settings file (docs/plans/claude-desktop-setup.md), on
// files in a temporary folder, never the real one: a missing, an empty and a
// full file; each byte outside this Aleph's entry kept through set-up and
// removal; the entry told by its content, under any name; another channel's
// entry left alone, and a name taken; a file Aleph can't read or write left
// as it was, with the reason; the file changed between the read and the
// rename; permissions, a symlink and the backup; and no log line or answer
// that holds the token.

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_SUFFIX, CONFIG_FILE, entryName, findEntry, mcpEntry, mendEntry, removeEntry, setUpEntry, type McpEntry } from './claude-desktop.js'

// A hook run after each file written, which does nothing unless a test sets it.
const writes = vi.hoisted(() => ({ hook: null as ((path: string) => void) | null }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const writeFileSync: typeof fs.writeFileSync = (path, data, options) => {
    fs.writeFileSync(path, data, options)
    writes.hook?.(String(path))
  }
  return { ...fs, default: { ...fs, writeFileSync }, writeFileSync }
})

const TOKEN = 'f00dfeed0123456789abcdef0123456789abcdef01234567'
const EXE = '/Applications/Aleph.app/Contents/MacOS/Aleph'
const SCRIPT = '/Applications/Aleph.app/Contents/Resources/aleph-mcp.cjs'
const SOCKET = '/Users/ana/Library/Application Support/Aleph/connections.sock'
const DEV_SOCKET = '/Users/ana/Library/Application Support/Aleph Dev/connections.sock'

let folder = ''
const file = () => join(folder, CONFIG_FILE)
const text = () => readFileSync(file(), 'utf8')
const own = (over: { exe?: string; socket?: string; token?: string } = {}): McpEntry =>
  mcpEntry(over.exe ?? EXE, SCRIPT, over.socket ?? SOCKET, over.token ?? TOKEN)
const servers = () => (JSON.parse(text()) as { mcpServers: Record<string, unknown> }).mcpServers
/** Files left in the folder besides the settings and their backup: a write's temporary file, if one stayed. */
const strays = () => readdirSync(folder).filter((name) => name !== CONFIG_FILE && name !== CONFIG_FILE + BACKUP_SUFFIX)

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'aleph-claude-'))
})

afterEach(() => {
  writes.hook = null
  chmodSync(folder, 0o700)
  rmSync(folder, { recursive: true, force: true })
  vi.restoreAllMocks()
})

/** Claude's own settings, laid out as a person or another app might: four spaces, servers on one line and on several. */
const FULL = `{
    "globalShortcut": "Alt+Space",
    "mcpServers": {
        "files": {"command": "npx", "args": ["-y", "files-server", "/Users/ana/Desktop"]},
        "weather": {
            "command": "uvx",
            "env": { "API_KEY": "k-1234" }
        }
    },
    "preferences": { "menuBarEnabled": true }
}
`

describe('setting up', () => {
  it('makes a missing file with the entry alone, readable by its owner alone, and keeps no backup of nothing', () => {
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: true, key: 'aleph' })
    expect(text()).toBe(`${JSON.stringify({ mcpServers: { aleph: own() } }, null, 2)}\n`)
    expect(statSync(file()).mode & 0o777).toBe(0o600)
    expect(existsSync(file() + BACKUP_SUFFIX)).toBe(false)
    expect(findEntry(folder, own(), null)).toEqual({ kind: 'right', key: 'aleph' })
  })

  it('fills an empty file', () => {
    writeFileSync(file(), '')
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: true, key: 'aleph' })
    expect(servers()).toEqual({ aleph: own() })
  })

  it('keeps each byte outside the entry after set-up, and the file as it was after removal', () => {
    writeFileSync(file(), FULL)
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: true, key: 'aleph' })
    const after = text()
    const end = FULL.indexOf('\n    },\n    "preferences"')
    expect(after.slice(0, end)).toBe(FULL.slice(0, end))
    expect(after.slice(after.length - (FULL.length - end))).toBe(FULL.slice(end))
    // In the file's own layout: four spaces a step, on the line after the last server.
    expect(after.slice(end)).toMatch(/^,\n {8}"aleph": \{\n {12}"command": /)
    const read = JSON.parse(after) as Record<string, unknown>
    expect(read['mcpServers']).toEqual({ ...(JSON.parse(FULL) as { mcpServers: object }).mcpServers, aleph: own() })
    expect(read['preferences']).toEqual({ menuBarEnabled: true })

    expect(removeEntry(folder, own(), 'aleph')).toEqual({ ok: true, key: 'aleph' })
    expect(text()).toBe(FULL)
  })

  it('keeps a file on one line on one line, and Windows line ends as they are', () => {
    const flat = '{"mcpServers":{"files":{"command":"npx"}},"theme":"dark"}'
    writeFileSync(file(), flat)
    setUpEntry(folder, own(), 'aleph', null)
    expect(text()).toBe(`{"mcpServers":{"files":{"command":"npx"},"aleph":${JSON.stringify(own())}},"theme":"dark"}`)
    removeEntry(folder, own(), 'aleph')
    expect(text()).toBe(flat)

    const crlf = FULL.replace(/\n/g, '\r\n')
    writeFileSync(file(), crlf)
    setUpEntry(folder, own(), 'aleph', null)
    expect(text()).not.toMatch(/[^\r]\n/)
    removeEntry(folder, own(), 'aleph')
    expect(text()).toBe(crlf)
  })

  it('adds the servers to a file that has none, after its last setting', () => {
    writeFileSync(file(), '{\n  "theme": "dark"\n}\n')
    setUpEntry(folder, own(), 'aleph', null)
    expect(text()).toMatch(/^\{\n {2}"theme": "dark",\n {2}"mcpServers": \{\n {4}"aleph": \{\n/)
    expect(text().endsWith('\n    }\n  }\n}\n')).toBe(true)
    removeEntry(folder, own(), 'aleph')
    expect(text()).toBe('{\n  "theme": "dark",\n  "mcpServers": {}\n}\n')
  })

  it('takes an entry made by hand under another name for this Aleph’s, and updates it in place, keeping what else it holds', () => {
    const byHand = {
      command: '/Users/ana/Downloads/Aleph.app/Contents/MacOS/Aleph',
      args: [SCRIPT],
      env: { ELECTRON_RUN_AS_NODE: '1', ALEPH_SOCKET: SOCKET, ALEPH_TOKEN: 'an-old-one', ALEPH_MCP_LOG: '/tmp/mcp.log' },
    }
    writeFileSync(file(), JSON.stringify({ mcpServers: { 'my notes': byHand } }, null, 2))
    expect(findEntry(folder, own(), null)).toEqual({ kind: 'stale', key: 'my notes' })
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: true, key: 'my notes' })
    expect(servers()).toEqual({ 'my notes': { ...own(), env: { ...own().env, ALEPH_MCP_LOG: '/tmp/mcp.log' } } })
    expect(findEntry(folder, own(), null)).toEqual({ kind: 'right', key: 'my notes' })
  })

  it('leaves another channel’s entry alone, and gives a name something else holds a number after it', () => {
    const dev = mcpEntry('/Users/ana/aleph/Aleph.app/Contents/MacOS/Aleph', SCRIPT, DEV_SOCKET, 'devtoken')
    writeFileSync(file(), JSON.stringify({ mcpServers: { aleph: dev, 'aleph-2': { command: 'something-else' } } }, null, 2))
    expect(findEntry(folder, own(), null)).toEqual({ kind: 'none' })
    expect(mendEntry(folder, own(), null)).toEqual({ ok: true, key: null })
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: true, key: 'aleph-3' })
    expect(servers()).toEqual({ aleph: dev, 'aleph-2': { command: 'something-else' }, 'aleph-3': own() })
    expect(removeEntry(folder, own(), 'aleph-3')).toEqual({ ok: true, key: 'aleph-3' })
    expect(servers()).toEqual({ aleph: dev, 'aleph-2': { command: 'something-else' } })
  })

  it('names a new entry by the channel', () => {
    expect(entryName('Aleph')).toBe('aleph')
    expect(entryName('Aleph Dev')).toBe('aleph-dev')
    expect(entryName('Aleph Server')).toBe('aleph-server')
  })
})

describe('where the entry stands', () => {
  it('is out of date with another app path or token, and with another socket under the name Aleph wrote', () => {
    setUpEntry(folder, own(), 'aleph', null)
    expect(findEntry(folder, own(), null)).toEqual({ kind: 'right', key: 'aleph' })
    expect(findEntry(folder, own({ token: 'a-new-token' }), null)).toEqual({ kind: 'stale', key: 'aleph' })
    expect(findEntry(folder, own({ exe: '/Applications/Utilities/Aleph.app/Contents/MacOS/Aleph' }), null)).toEqual({ kind: 'stale', key: 'aleph' })
    // A socket that moved: the entry is this Aleph's by the name it wrote, and by nothing else.
    expect(findEntry(folder, own({ socket: '/Users/ana/elsewhere/connections.sock' }), 'aleph')).toEqual({ kind: 'stale', key: 'aleph' })
    expect(findEntry(folder, own({ socket: '/Users/ana/elsewhere/connections.sock' }), null)).toEqual({ kind: 'none' })
  })

  it('is mended when out of date, and a missing entry stays missing', () => {
    setUpEntry(folder, own(), 'aleph', null)
    expect(mendEntry(folder, own({ token: 'a-new-token' }), 'aleph')).toEqual({ ok: true, key: 'aleph' })
    expect(findEntry(folder, own({ token: 'a-new-token' }), 'aleph')).toEqual({ kind: 'right', key: 'aleph' })
    expect(mendEntry(folder, own({ token: 'a-new-token' }), 'aleph')).toEqual({ ok: true, key: null })

    writeFileSync(file(), FULL)
    expect(mendEntry(folder, own(), 'aleph')).toEqual({ ok: true, key: null })
    expect(text()).toBe(FULL)
  })
})

describe('a file Aleph leaves as it was', () => {
  it('says why for a file that isn’t JSON, a list where the servers go, or settings that aren’t an object', () => {
    for (const [written, problem] of [
      [`{"mcpServers": {"aleph": {"env": {"ALEPH_TOKEN": "${TOKEN}"}}},}`, 'not-json'],
      ['{"mcpServers": [{"command": "npx"}]}', 'not-settings'],
      ['["mcpServers"]', 'not-settings'],
    ] as const) {
      writeFileSync(file(), written)
      expect(findEntry(folder, own(), null)).toEqual({ kind: 'unreadable', problem })
      expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: false, problem })
      expect(removeEntry(folder, own(), 'aleph')).toEqual({ ok: false, problem })
      expect(text()).toBe(written)
      expect(existsSync(file() + BACKUP_SUFFIX)).toBe(false)
      expect(strays()).toEqual([])
    }
  })

  it('says the system refused, for a file it can’t read or a folder it can’t write in', () => {
    writeFileSync(file(), FULL)
    chmodSync(file(), 0o000)
    try {
      expect(findEntry(folder, own(), null)).toEqual({ kind: 'unreadable', problem: 'refused' })
    } finally {
      chmodSync(file(), 0o644)
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(folder, 0o500)
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: false, problem: 'refused' })
    chmodSync(folder, 0o700)
    expect(text()).toBe(FULL)
    expect(strays()).toEqual([])
  })
})

describe('a file Claude changes while Aleph writes', () => {
  /** Claude rewrites its file `times` times, each as a backup is written, which is after Aleph's read and before its rename. */
  function claudeWrites(times: number): void {
    let left = times
    writes.hook = (path) => {
      if (!path.includes(BACKUP_SUFFIX) || left === 0) return
      left--
      const hook = writes.hook
      writes.hook = null
      const now = JSON.parse(text()) as { mcpServers?: Record<string, unknown> }
      writeFileSync(file(), JSON.stringify({ ...now, mcpServers: { ...now.mcpServers, [`added-${left}`]: { command: 'npx' } } }, null, 2))
      writes.hook = hook
    }
  }

  it('starts over and keeps Claude’s change', () => {
    writeFileSync(file(), FULL)
    claudeWrites(1)
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: true, key: 'aleph' })
    expect(Object.keys(servers())).toEqual(['files', 'weather', 'added-0', 'aleph'])
    expect(strays()).toEqual([])
  })

  it('gives up after two starts over, the file as Claude left it', () => {
    writeFileSync(file(), FULL)
    claudeWrites(3)
    expect(setUpEntry(folder, own(), 'aleph', null)).toEqual({ ok: false, problem: 'busy' })
    expect(Object.keys(servers())).toEqual(['files', 'weather', 'added-2', 'added-1', 'added-0'])
    expect(strays()).toEqual([])
  })
})

describe('the file on disk', () => {
  it('keeps its permissions, and the backup holds the file as it was before each write, with the same', () => {
    writeFileSync(file(), FULL)
    chmodSync(file(), 0o640)
    setUpEntry(folder, own(), 'aleph', null)
    expect(statSync(file()).mode & 0o777).toBe(0o640)
    expect(readFileSync(file() + BACKUP_SUFFIX, 'utf8')).toBe(FULL)
    expect(statSync(file() + BACKUP_SUFFIX).mode & 0o777).toBe(0o640)
    const withEntry = text()
    removeEntry(folder, own(), 'aleph')
    expect(readFileSync(file() + BACKUP_SUFFIX, 'utf8')).toBe(withEntry)
  })

  it('follows a symlink to the real file, and leaves the link a link', () => {
    mkdirSync(join(folder, 'kept'))
    const real = join(folder, 'kept', 'claude.json')
    writeFileSync(real, FULL)
    symlinkSync(real, file())
    setUpEntry(folder, own(), 'aleph', null)
    expect(lstatSync(file()).isSymbolicLink()).toBe(true)
    expect((JSON.parse(readFileSync(real, 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers['aleph']).toEqual(own())
  })
})

it('puts the token in no log line and no answer', () => {
  const said: unknown[] = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      said.push(...args)
    })
  }
  const answers: unknown[] = []
  answers.push(setUpEntry(folder, own(), 'aleph', null), findEntry(folder, own(), null), mendEntry(folder, own({ token: 'next' }), 'aleph'))
  // A file that isn't JSON, its mistake next to the token, as a parser's message would quote it.
  writeFileSync(file(), `{"mcpServers": {"aleph": {"env": {"ALEPH_TOKEN": "${TOKEN}"}} oops}}`)
  answers.push(setUpEntry(folder, own(), 'aleph', null), findEntry(folder, own(), null))
  // A write the system refuses, of a file that holds the token.
  writeFileSync(file(), JSON.stringify({ mcpServers: { aleph: own({ token: 'old' }) } }))
  chmodSync(folder, 0o500)
  answers.push(setUpEntry(folder, own(), 'aleph', 'aleph'), removeEntry(folder, own(), 'aleph'))
  chmodSync(folder, 0o700)
  expect(said.length).toBeGreaterThan(0)
  for (const thing of [...said, ...answers]) expect(JSON.stringify(thing) as string | undefined).not.toContain(TOKEN)
})

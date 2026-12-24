// The connections you turn on (docs/plans/mcp-and-api.md). The API's port: a
// port another app holds is recorded, Settings reads it from the state, and
// switching the API on again once the port is free serves. The door: the MCP's
// socket and the API take the token Settings shows and refuse any other or
// none, running nothing, and a call they take runs its tool in the open
// workspace, sends its step to every window's undo and records it in the
// activity log (test audit ME4, MD14). Claude Desktop
// (docs/plans/claude-desktop-setup.md): its row's states as the file and the
// calls say them, a call as Claude making it connected, Aleph's own entry
// mended at launch and after a new token, and a missing one never added back.

import { createConnection, createServer, type Server } from 'node:net'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SOURCE, WRITE } from '../../test-support/writer-workspace.js'
import { openDatabase } from './db/index.js'
import { loadWorkspace } from './org-sync/load.js'
import type { ActivityLog } from './services/activity-log.js'
import type { Ctx } from './services/context.js'
import { runTool } from './services/connection-tools.js'
import type { PreferenceStore } from './preferences.js'
import { Connections, SOCKET_FILE, type ConnectionsDeps } from './connections.js'
import { CONFIG_FILE } from './services/claude-desktop.js'
import { present } from '@aleph/shared'

let holder: Server | null = null
let connections: Connections | null = null
let opened: Array<{ db: Database; dir: string }> = []

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => {
        resolve(port)
      })
    })
  })
}

function fakePreferences(): PreferenceStore {
  let prefs = { connections: { mcp: false, api: false, token: null as string | null, claudeDesktopEntry: null as string | null } }
  return {
    get: () => prefs,
    set: (patch: Partial<typeof prefs>) => {
      prefs = { ...prefs, ...patch }
    },
  } as unknown as PreferenceStore
}

function make(deps: Partial<Pick<ConnectionsDeps, 'appDataDir' | 'getCtx' | 'windows' | 'preferences' | 'exePath' | 'claudeDesktopFolder'>> = {}): Connections {
  connections = new Connections({
    appDataDir: deps.appDataDir ?? '/nonexistent',
    preferences: deps.preferences ?? fakePreferences(),
    getCtx: deps.getCtx ?? (() => null),
    windows: deps.windows ?? (() => []),
    exePath: deps.exePath ?? '/aleph',
    scriptPath: '/aleph-mcp.cjs',
    claudeDesktopFolder: deps.claudeDesktopFolder ?? null,
    appName: 'Aleph',
  })
  return connections
}

interface Logged {
  channel: string
  args: Record<string, unknown>
  result?: unknown
}

/** Connections with the writer workspace open, a window that keeps the steps it is sent, and an activity log that keeps its calls. */
function withWorkspace(opts: { open?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-conn-'))
  const db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
  opened.push({ db, dir })
  const sent: Array<{ channel: string; step: unknown }> = []
  const logged: Logged[] = []
  const activity: Pick<ActivityLog, 'beforeCall'> = {
    beforeCall: (_index, channel, args) => {
      const entry: Logged = { channel, args }
      logged.push(entry)
      return (result) => {
        entry.result = result
      }
    },
  }
  const ctx: Ctx = { db, requestOrgSync: () => {}, activity: activity as ActivityLog }
  const window = {
    webContents: {
      send: (channel: string, step: unknown) => {
        sent.push({ channel, step })
      },
    },
  }
  const c = make({ appDataDir: dir, getCtx: () => (opts.open === false ? null : ctx), windows: () => [window] })
  /** The task's status, as the connection's own read gives it. */
  const status = async () =>
    (JSON.parse((await runTool(ctx, 'A test', 'read_node', { id: WRITE })).text) as { properties: Record<string, unknown[]> }).properties['status']
  return { c, sent, logged, status, socket: join(dir, SOCKET_FILE) }
}

/** One line to the MCP's socket, as the command sends it, and the line it answers. */
function ask(socket: string, msg: Record<string, unknown>): Promise<{ id: unknown; result?: unknown; error?: string }> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket)
    let buffer = ''
    conn.setEncoding('utf8')
    conn.on('connect', () => conn.write(`${JSON.stringify(msg)}\n`))
    conn.on('data', (chunk: string) => {
      buffer += chunk
      const at = buffer.indexOf('\n')
      if (at < 0) return
      conn.end()
      resolve(JSON.parse(buffer.slice(0, at)) as { id: unknown; result?: unknown; error?: string })
    })
    conn.on('error', reject)
  })
}

const bearer = (token: string | undefined): RequestInit => (token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } })
const post = (url: string, token: string | undefined, body: string, app?: string): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    body,
    headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...(app === undefined ? {} : { 'x-aleph-app': app }) },
  })
const REFUSED = "The token isn't Aleph's: copy it again from Settings › Connections."

beforeEach(() => {
  holder = null
  connections = null
  opened = []
})

afterEach(async () => {
  connections?.stop()
  delete process.env['ALEPH_API_PORT']
  if (holder !== null)
    await new Promise<void>((resolve) =>
      present(holder).close(() => {
        resolve()
      }),
    )
  for (const { db, dir } of opened) {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('the local API on a port', () => {
  it('serves on ALEPH_API_PORT and says so in its address', async () => {
    const port = await freePort()
    process.env['ALEPH_API_PORT'] = String(port)
    const state = await make().set({ api: true })
    expect(state.apiBlocked).toBe(false)
    expect(state.apiUrl).toBe(`http://127.0.0.1:${port}`)
    expect((await fetch(`${state.apiUrl}/tools`)).status).toBe(401)
  })

  it('records a port another app holds, and serves once it is free', async () => {
    const port = await freePort()
    process.env['ALEPH_API_PORT'] = String(port)
    holder = createServer()
    await new Promise<void>((resolve) => present(holder).listen(port, '127.0.0.1', resolve))
    const c = make()
    const blocked = await c.set({ api: true })
    expect(blocked.api).toBe(true)
    expect(blocked.apiBlocked).toBe(true)

    await new Promise<void>((resolve) =>
      present(holder).close(() => {
        resolve()
      }),
    )
    holder = null
    expect((await c.set({ api: true })).apiBlocked).toBe(false)
  })

  it('clears the record when the API is turned off', async () => {
    const port = await freePort()
    process.env['ALEPH_API_PORT'] = String(port)
    holder = createServer()
    await new Promise<void>((resolve) => present(holder).listen(port, '127.0.0.1', resolve))
    const c = make()
    await c.set({ api: true })
    expect((await c.set({ api: false })).apiBlocked).toBe(false)
  })
})

describe('the MCP socket', () => {
  it('lists the tools for the token Settings shows, and refuses a wrong token or none', async () => {
    const { c, socket } = withWorkspace()
    const { token } = await c.set({ mcp: true })
    expect(token).toMatch(/^[0-9a-f]{48}$/)
    const listed = await ask(socket, { id: 1, token, method: 'list' })
    expect(listed.id).toBe(1)
    expect(listed.result).toHaveLength(22)
    expect(await ask(socket, { id: 2, token: `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`, method: 'list' })).toEqual({ id: 2, error: REFUSED })
    expect(await ask(socket, { id: 3, method: 'list' })).toEqual({ id: 3, error: REFUSED })
    expect(await ask(socket, { id: 4, token: '', method: 'list' })).toEqual({ id: 4, error: REFUSED })
  })

  it('runs a write for the right token, sending its step to the windows and logging it, and runs nothing for a wrong one', async () => {
    const { c, sent, logged, status, socket } = withWorkspace()
    const { token } = await c.set({ mcp: true })
    const args = { id: WRITE, property: 'status', value: 'Done' }

    expect(await ask(socket, { id: 1, token: 'not-the-token', app: 'Claude', tool: 'set_property', args })).toEqual({ id: 1, error: REFUSED })
    expect(await status()).toEqual(['Todo'])
    expect(sent).toEqual([])
    expect(logged).toEqual([])

    const done = await ask(socket, { id: 2, token, app: 'Claude', tool: 'set_property', args })
    expect(done.error).toBeUndefined()
    expect(await status()).toEqual(['Done'])
    expect(sent).toMatchObject([{ channel: 'aleph:connection-step', step: { app: 'Claude', label: 'Claude: status of Write the thing' } }])
    expect(logged).toEqual([{ channel: 'apply_connection_ops', args: { app: 'Claude', tool: 'set_property', ...args }, result: done.result }])
  })

  it('runs a read with no step and no log, and says so when no workspace is open', async () => {
    const { c, sent, logged, socket } = withWorkspace()
    const { token } = await c.set({ mcp: true })
    const read = await ask(socket, { id: 1, token, tool: 'read_node', args: { id: WRITE } })
    expect(JSON.parse(read.result as string)).toMatchObject({ id: WRITE })
    expect(sent).toEqual([])
    expect(logged).toEqual([])

    c.stop()
    const closed = withWorkspace({ open: false })
    const own = (await closed.c.set({ mcp: true })).token
    expect(await ask(closed.socket, { id: 2, token: own, tool: 'read_node', args: { id: WRITE } })).toEqual({ id: 2, error: 'No workspace is open in Aleph.' })
  })
})

describe('the local API', () => {
  it('serves the tools for the bearer Settings shows, and refuses a wrong bearer or none', async () => {
    process.env['ALEPH_API_PORT'] = String(await freePort())
    const { c } = withWorkspace()
    const { token, apiUrl } = await c.set({ api: true })
    const tools = await fetch(`${apiUrl}/tools`, bearer(token))
    expect(tools.status).toBe(200)
    expect(await tools.json()).toHaveLength(22)
    for (const wrong of [undefined, '', 'not-the-token', token.toUpperCase()]) {
      const refused = await fetch(`${apiUrl}/tools`, bearer(wrong))
      expect(refused.status).toBe(401)
      expect(await refused.json()).toEqual({ error: 'A bearer token from Settings › Connections is needed.' })
    }
  })

  it('runs a POST for the right bearer, as the app it names, and runs nothing for a wrong one', async () => {
    process.env['ALEPH_API_PORT'] = String(await freePort())
    const { c, sent, logged, status } = withWorkspace()
    const { token, apiUrl } = await c.set({ api: true })
    const body = JSON.stringify({ id: WRITE, property: 'status', value: 'Done' })

    expect((await post(`${apiUrl}/tools/set_property`, 'not-the-token', body)).status).toBe(401)
    expect((await post(`${apiUrl}/tools/set_property`, undefined, body)).status).toBe(401)
    expect(await status()).toEqual(['Todo'])
    expect(sent).toEqual([])
    expect(logged).toEqual([])

    const done = await post(`${apiUrl}/tools/set_property`, token, body, 'A shortcut')
    expect(done.status).toBe(200)
    expect(await status()).toEqual(['Done'])
    expect(sent.map((s) => s.step)).toMatchObject([{ app: 'A shortcut' }])
    expect(logged.map((l) => l.args['app'])).toEqual(['A shortcut'])

    await post(`${apiUrl}/tools/clear_property`, token, JSON.stringify({ id: WRITE, property: 'status' }))
    expect(sent.map((s) => s.step)).toMatchObject([{ app: 'A shortcut' }, { app: 'A script' }])
  })

  it('answers a body that is no JSON, a path it has not and a refused tool, each with its words', async () => {
    process.env['ALEPH_API_PORT'] = String(await freePort())
    const { c } = withWorkspace()
    const { token, apiUrl } = await c.set({ api: true })
    const noJson = await post(`${apiUrl}/tools/set_property`, token, '{ not json')
    expect([noJson.status, await noJson.json()]).toEqual([400, { error: 'The body is no JSON.' }])
    const elsewhere = await fetch(`${apiUrl}/nothing`, bearer(token))
    expect([elsewhere.status, await elsewhere.json()]).toEqual([404, { error: 'POST /tools/<name>, GET /tools or GET /guide.' }])
    const refused = await post(`${apiUrl}/tools/set_property`, token, JSON.stringify({ id: WRITE, property: 'status' }))
    expect([refused.status, await refused.json()]).toEqual([400, { error: 'value or node is needed.' }])
  })
})

describe('a new token', () => {
  it('is taken by the socket and the API from then on, and the old one refused', async () => {
    process.env['ALEPH_API_PORT'] = String(await freePort())
    const { c, socket } = withWorkspace()
    const old = (await c.set({ mcp: true, api: true })).token
    const { token, apiUrl, mcpConfig } = c.newToken()
    expect(token).toMatch(/^[0-9a-f]{48}$/)
    expect(token).not.toBe(old)
    expect(mcpConfig).toContain(token)
    expect((await fetch(`${apiUrl}/tools`, bearer(old))).status).toBe(401)
    expect((await fetch(`${apiUrl}/tools`, bearer(token))).status).toBe(200)
    expect(await ask(socket, { id: 1, token: old, method: 'list' })).toEqual({ id: 1, error: REFUSED })
    expect((await ask(socket, { id: 2, token, method: 'list' })).result).toHaveLength(22)
  })
})

describe('Claude Desktop', () => {
  let dirs: string[] = []
  afterEach(() => {
    const made = dirs
    dirs = []
    for (const dir of made) {
      // A folder a test made read-only is opened again so it can go.
      if (existsSync(dir)) chmodSync(dir, 0o700)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /** Connections with its app data, and a stand-in for Claude Desktop's settings folder beside it, never the real one. */
  function withClaude(opts: { claude?: boolean } = {}) {
    const appDataDir = mkdtempSync(join(tmpdir(), 'aleph-conn-'))
    const claude = mkdtempSync(join(tmpdir(), 'aleph-claude-'))
    dirs.push(appDataDir, claude)
    if (opts.claude === false) rmSync(claude, { recursive: true })
    const preferences = fakePreferences()
    const c = make({ appDataDir, claudeDesktopFolder: claude, preferences })
    const file = join(claude, CONFIG_FILE)
    const entry = () =>
      (JSON.parse(readFileSync(file, 'utf8')) as { mcpServers: Record<string, { command: string; env: Record<string, string> }> }).mcpServers['aleph']
    return { c, appDataDir, claude, preferences, file, entry, socket: join(appDataDir, SOCKET_FILE) }
  }

  const stateOf = (c: Connections) => c.state().claudeDesktop?.state

  it('shows nothing where Claude Desktop’s settings folder isn’t, or where Aleph doesn’t look for it', () => {
    expect(make().state().claudeDesktop).toBeNull()
    expect(withClaude({ claude: false }).c.state().claudeDesktop).toBeNull()
  })

  it('is set up with one press, waits for Claude, is connected by a call as Claude, and is taken out again', async () => {
    const { c, socket, entry, file } = withClaude()
    const { token } = await c.set({ mcp: true })
    expect(c.state().claudeDesktop).toEqual({ state: { kind: 'not-set-up' }, failed: null })
    expect(c.setUpClaudeDesktop().claudeDesktop).toEqual({ state: { kind: 'waiting' }, failed: null })
    // The entry is the lines Settings shows to copy.
    expect(entry()).toEqual((JSON.parse(c.state().mcpConfig) as { mcpServers: { aleph: unknown } }).mcpServers.aleph)

    // A call from another app, or with a token that isn't Aleph's, says nothing of Claude.
    await ask(socket, { id: 1, token, app: 'Cursor', method: 'list' })
    await ask(socket, { id: 2, token: 'not-the-token', app: 'Claude', method: 'list' })
    expect(stateOf(c)).toEqual({ kind: 'waiting' })
    const before = Date.now()
    await ask(socket, { id: 3, token, app: 'Claude', method: 'guide' })
    const connected = stateOf(c)
    expect(connected?.kind).toBe('connected')
    expect(connected?.kind === 'connected' && connected.at >= before).toBe(true)

    // The switch turned off leaves the entry, and the row's Remove with it.
    const written = readFileSync(file, 'utf8')
    expect((await c.set({ mcp: false })).claudeDesktop?.state.kind).toBe('connected')
    expect(readFileSync(file, 'utf8')).toBe(written)

    expect(c.removeFromClaudeDesktop().claudeDesktop).toEqual({ state: { kind: 'not-set-up' }, failed: null })
    expect(entry()).toBeUndefined()
  })

  it('says set up after Aleph opens again until Claude calls, and out of date, taken out or unreadable as the file says', async () => {
    const first = withClaude()
    const { token } = await first.c.set({ mcp: true })
    first.c.setUpClaudeDesktop()
    first.c.stop()
    const again = make({ appDataDir: first.appDataDir, claudeDesktopFolder: first.claude, preferences: first.preferences })
    expect(stateOf(again)).toEqual({ kind: 'set-up' })

    const entry = present(first.entry())
    writeFileSync(first.file, JSON.stringify({ mcpServers: { aleph: { ...entry, env: { ...entry.env, ALEPH_TOKEN: `${token}0` } } } }))
    expect(stateOf(again)).toEqual({ kind: 'out-of-date' })
    writeFileSync(first.file, JSON.stringify({ mcpServers: {} }))
    expect(stateOf(again)).toEqual({ kind: 'taken-out' })
    writeFileSync(first.file, '{ "mcpServers": ')
    expect(stateOf(again)).toEqual({ kind: 'unreadable', problem: 'not-json' })
  })

  it('mends its own entry after a new token and at launch, and never adds back one that was taken out', async () => {
    const { c, appDataDir, claude, preferences, file, entry } = withClaude()
    await c.set({ mcp: true })
    c.setUpClaudeDesktop()
    const { token } = c.newToken()
    expect(entry()?.env['ALEPH_TOKEN']).toBe(token)
    expect(stateOf(c)).toEqual({ kind: 'waiting' })
    c.stop()

    // The app moved: the next launch rewrites the command, and Claude has to restart.
    const moved = make({ appDataDir, claudeDesktopFolder: claude, preferences, exePath: '/Applications/Aleph 2.app/Contents/MacOS/Aleph' })
    expect(stateOf(moved)).toEqual({ kind: 'out-of-date' })
    moved.mendClaudeDesktop()
    expect(entry()?.command).toBe('/Applications/Aleph 2.app/Contents/MacOS/Aleph')
    expect(stateOf(moved)).toEqual({ kind: 'waiting' })

    writeFileSync(file, '{\n  "mcpServers": {}\n}\n')
    moved.mendClaudeDesktop()
    moved.newToken()
    expect(readFileSync(file, 'utf8')).toBe('{\n  "mcpServers": {}\n}\n')
    expect(stateOf(moved)).toEqual({ kind: 'taken-out' })
  })

  it('says the write failed when the system refuses it, and writes nothing', async () => {
    const { c, claude } = withClaude()
    await c.set({ mcp: true })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    chmodSync(claude, 0o500)
    expect(c.setUpClaudeDesktop().claudeDesktop).toEqual({ state: { kind: 'not-set-up' }, failed: 'refused' })
    expect(c.state().claudeDesktop).toEqual({ state: { kind: 'not-set-up' }, failed: null })
    warn.mockRestore()
  })
})

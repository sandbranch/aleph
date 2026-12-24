// Claude Desktop's settings file (docs/plans/claude-desktop-setup.md), and
// the one file that knows it. Settings › Connections adds this Aleph's entry
// under `mcpServers`, reads where it stands, updates it when the app, its
// socket or the token moved, and takes it out. A write changes that one
// member and leaves every other byte as it was (`json-members.ts`). It goes
// through a file beside the real one renamed over it, with the file's
// permissions, and keeps the file as it was beside it. When the file changed
// between the read and the rename, the write starts over, twice at most. No
// log line and no answer holds the token, or any other byte of the file.

import { randomBytes } from 'node:crypto'
import { chmodSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { insertMember, memberIndex, memberOf, objectAt, removeMember, replaceValue, topObject, type ObjectSpan } from './json-members.js'

export const CONFIG_FILE = 'claude_desktop_config.json'
/** The file as it was before Aleph's last write, beside it. */
export const BACKUP_SUFFIX = '.before-aleph'
/** The name `aleph-mcp.cjs` gives Claude Desktop's calls, whose `clientInfo` says `claude-ai`. */
export const CLAUDE_APP = 'Claude'
/** The command's script, by which an entry is told for Aleph's, whatever its name. */
const SCRIPT = /(^|[\\/])aleph-mcp\.cjs$/
/** A first try and two starts over, when Claude changes the file meanwhile. */
const TRIES = 3
/** A file Aleph makes holds the token, so only its owner reads it. */
const NEW_FILE_MODE = 0o600

export interface McpEntry {
  command: string
  args: string[]
  env: { ELECTRON_RUN_AS_NODE: string; ALEPH_SOCKET: string; ALEPH_TOKEN: string }
}

/** What an MCP app runs to reach this Aleph: the lines Settings shows to copy, and Claude Desktop's entry, both. */
export function mcpEntry(exePath: string, scriptPath: string, socketPath: string, token: string): McpEntry {
  return { command: exePath, args: [scriptPath], env: { ELECTRON_RUN_AS_NODE: '1', ALEPH_SOCKET: socketPath, ALEPH_TOKEN: token } }
}

/** A new entry's name, by the channel: `aleph` for Aleph, `aleph-dev` for Aleph Dev, `aleph-server` for Aleph Server, so no two overwrite each other. */
export function entryName(appName: string): string {
  return appName.trim().toLowerCase().replace(/\s+/g, '-')
}

/** Why the file can't be read: it isn't JSON, it isn't settings as Claude writes them, or the system refuses it. */
type Problem = 'not-json' | 'not-settings' | 'refused'

/** Where this Aleph's entry stands in the file. */
export type Found = { kind: 'unreadable'; problem: Problem } | { kind: 'none' } | { kind: 'right'; key: string } | { kind: 'stale'; key: string }

/** What a write did: the name it wrote under (null when nothing needed writing), or why it wrote nothing. */
export type Written = { ok: true; key: string | null } | { ok: false; problem: Problem | 'busy' }

type Plain = Record<string, unknown>
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v)
const errorCode = (err: unknown): string => (err as NodeJS.ErrnoException | null)?.code ?? 'an error'

function readBytes(file: string): { bytes: Buffer | null } | { problem: Problem } {
  try {
    return { bytes: readFileSync(file) }
  } catch (err) {
    // why: no file is a file with nothing in it yet; any other failure is the system refusing it.
    return errorCode(err) === 'ENOENT' ? { bytes: null } : { problem: 'refused' }
  }
}

/** The file's text and settings; an empty or missing file holds none. */
function parse(bytes: Buffer | null): { text: string; settings: Plain } | { problem: Problem } {
  const text = bytes === null ? '' : bytes.toString('utf8')
  const body = text.replace(/^\uFEFF/, '')
  if (body.trim() === '') return { text: '', settings: {} }
  let settings: unknown
  try {
    settings = JSON.parse(body)
  } catch {
    // why: the parser's own message quotes the file, which holds the token.
    return { problem: 'not-json' }
  }
  if (!isPlain(settings) || (settings['mcpServers'] !== undefined && !isPlain(settings['mcpServers']))) return { problem: 'not-settings' }
  return { text, settings }
}

const serversOf = (settings: Plain): Plain => (isPlain(settings['mcpServers']) ? settings['mcpServers'] : {})
const envOf = (entry: Plain): Plain => (isPlain(entry['env']) ? entry['env'] : {})
const entryAt = (servers: Plain, key: string): unknown => (Object.hasOwn(servers, key) ? servers[key] : undefined)

/** An entry that runs Aleph's command, whichever Aleph's. */
function runsAleph(entry: unknown): entry is Plain {
  return isPlain(entry) && Array.isArray(entry['args']) && entry['args'].some((a) => typeof a === 'string' && SCRIPT.test(a))
}

/**
 * This Aleph's entry: the one with its socket, made by Aleph or by hand under
 * any name; or, its socket moved, the one Aleph wrote under `remembered`.
 */
function ownKey(servers: Plain, own: McpEntry, remembered: string | null): string | null {
  for (const [key, entry] of Object.entries(servers)) {
    if (runsAleph(entry) && envOf(entry)['ALEPH_SOCKET'] === own.env.ALEPH_SOCKET) return key
  }
  return remembered !== null && runsAleph(entryAt(servers, remembered)) ? remembered : null
}

function isRight(entry: Plain, own: McpEntry): boolean {
  const env = envOf(entry)
  const args = entry['args'] as unknown[]
  return (
    entry['command'] === own.command &&
    args.length === 1 &&
    args[0] === own.args[0] &&
    env['ELECTRON_RUN_AS_NODE'] === '1' &&
    env['ALEPH_SOCKET'] === own.env.ALEPH_SOCKET &&
    env['ALEPH_TOKEN'] === own.env.ALEPH_TOKEN
  )
}

function place(settings: Plain, own: McpEntry, remembered: string | null): Found {
  const servers = serversOf(settings)
  const key = ownKey(servers, own, remembered)
  if (key === null) return { kind: 'none' }
  return isRight(entryAt(servers, key) as Plain, own) ? { kind: 'right', key } : { kind: 'stale', key }
}

/** Where this Aleph's entry stands in the settings file in `folder`. */
export function findEntry(folder: string, own: McpEntry, remembered: string | null): Found {
  const read = readBytes(join(folder, CONFIG_FILE))
  if ('problem' in read) return { kind: 'unreadable', problem: read.problem }
  const parsed = parse(read.bytes)
  if ('problem' in parsed) return { kind: 'unreadable', problem: parsed.problem }
  return place(parsed.settings, own, remembered)
}

/** The servers' object in the text; the caller has found it there. */
function serversSpan(text: string): ObjectSpan {
  const top = topObject(text)
  const servers = top === null ? undefined : memberOf(top, 'mcpServers')
  if (servers === undefined) throw new Error('The settings hold no servers.')
  return objectAt(text, servers.valueStart)
}

/** The text with the entry `key` replaced by this Aleph's, keeping what else the entry held. */
function withUpdate(text: string, settings: Plain, key: string, own: McpEntry): string {
  const was = entryAt(serversOf(settings), key) as Plain
  const member = memberOf(serversSpan(text), key)
  if (member === undefined) throw new Error('The entry is gone from the text.')
  return replaceValue(text, member, { ...was, command: own.command, args: own.args, env: { ...envOf(was), ...own.env } })
}

/** The text with a new entry `key`, the servers' object made when the file has none. */
function withEntry(text: string, settings: Plain, key: string, own: McpEntry): string {
  if (text.trim() === '') return `${JSON.stringify({ mcpServers: { [key]: own } }, null, 2)}\n`
  const top = topObject(text)
  if (top === null) throw new Error('The settings are no object.')
  return settings['mcpServers'] === undefined ? insertMember(text, top, 'mcpServers', { [key]: own }) : insertMember(text, serversSpan(text), key, own)
}

/** `name`, or with a number after it when something else holds it. */
function freeName(servers: Plain, name: string): string {
  let key = name
  for (let n = 2; Object.hasOwn(servers, key); n++) key = `${name}-${n}`
  return key
}

/** A change to the file's text: the new text and the name it wrote under, or null text for nothing to change. */
type Edit = (text: string, settings: Plain) => { next: string | null; key: string | null }

function writeWithMode(path: string, data: string | Buffer, mode: number): void {
  writeFileSync(path, data, { mode, flag: 'wx' })
  // The mode a new file takes passes through the umask.
  chmodSync(path, mode)
}

const tempBeside = (path: string): string => join(dirname(path), `.${basename(path)}.aleph-${randomBytes(4).toString('hex')}`)

/** The file as it was, beside it, replacing the last copy, with the file's permissions: other entries may hold secrets. */
function keepBackup(file: string, bytes: Buffer, mode: number): void {
  const backup = file + BACKUP_SUFFIX
  const temp = tempBeside(backup)
  try {
    writeWithMode(temp, bytes, mode)
    renameSync(temp, backup)
  } catch (err) {
    rmSync(temp, { force: true })
    throw err
  }
}

const sameBytes = (a: Buffer | null, b: Buffer | null): boolean => (a === null || b === null ? a === b : a.equals(b))

/**
 * Puts `next` in place of the file read as `before`, through a file beside the
 * real one (a symlink followed) renamed over it. Right before the rename the
 * file is read again: changed since, nothing is renamed and the caller starts
 * over.
 */
function replaceFile(file: string, before: Buffer | null, next: string): 'done' | 'changed' | 'refused' {
  let temp: string | null = null
  try {
    const real = before === null ? file : realpathSync(file)
    const mode = before === null ? NEW_FILE_MODE : statSync(real).mode & 0o7777
    temp = tempBeside(real)
    writeWithMode(temp, next, mode)
    if (before !== null) keepBackup(file, before, mode)
    const now = readBytes(file)
    if ('problem' in now || !sameBytes(now.bytes, before)) {
      rmSync(temp, { force: true })
      return 'changed'
    }
    renameSync(temp, real)
    return 'done'
  } catch (err) {
    if (temp !== null) rmSync(temp, { force: true })
    console.warn(`[claude-desktop] Claude Desktop's settings file was left as it was: ${errorCode(err)}`)
    return 'refused'
  }
}

/** Reads the file, makes `edit`, and writes it, starting over when the file changed between the two. */
function change(folder: string, edit: Edit): Written {
  const file = join(folder, CONFIG_FILE)
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const read = readBytes(file)
    if ('problem' in read) return { ok: false, problem: read.problem }
    const parsed = parse(read.bytes)
    if ('problem' in parsed) return { ok: false, problem: parsed.problem }
    const { next, key } = edit(parsed.text, parsed.settings)
    if (next === null) return { ok: true, key: null }
    const done = replaceFile(file, read.bytes, next)
    if (done === 'done') {
      console.info(`[claude-desktop] Aleph's entry "${String(key)}" changed in Claude Desktop's settings`)
      return { ok: true, key }
    }
    if (done === 'refused') return { ok: false, problem: 'refused' }
  }
  return { ok: false, problem: 'busy' }
}

/** Adds this Aleph's entry under `name` (or a free name after it), or updates the one it has. */
export function setUpEntry(folder: string, own: McpEntry, name: string, remembered: string | null): Written {
  return change(folder, (text, settings) => {
    const found = place(settings, own, remembered)
    if (found.kind === 'right') return { next: null, key: null }
    if (found.kind === 'stale') return { next: withUpdate(text, settings, found.key, own), key: found.key }
    const key = freeName(serversOf(settings), name)
    return { next: withEntry(text, settings, key, own), key }
  })
}

/** Updates this Aleph's entry when it is out of date, and does nothing else: a missing entry stays missing. */
export function mendEntry(folder: string, own: McpEntry, remembered: string | null): Written {
  return change(folder, (text, settings) => {
    const found = place(settings, own, remembered)
    return found.kind === 'stale' ? { next: withUpdate(text, settings, found.key, own), key: found.key } : { next: null, key: null }
  })
}

/** Takes this Aleph's entry out, and nothing else. */
export function removeEntry(folder: string, own: McpEntry, remembered: string | null): Written {
  return change(folder, (text, settings) => {
    const key = ownKey(serversOf(settings), own, remembered)
    if (key === null) return { next: null, key: null }
    const servers = serversSpan(text)
    return { next: removeMember(text, servers, memberIndex(servers, key)), key }
  })
}

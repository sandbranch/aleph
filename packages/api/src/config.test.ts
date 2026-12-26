// The configuration (the N3 plan's section 4.11): its defaults, what it refuses, and the
// committed `.env.example`, which has to start an instance on a developer's machine.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readConfig } from './config.js'
import { ana } from './test-support/parties.js'

const required = { ALEPH_PUBLIC_ORIGIN: 'https://aleph.example', ALEPH_DATA_DIR: '/data', ALEPH_SOURCE_URL: 'https://example.org/source' }
const read = (env: Record<string, string> = {}) => readConfig({ ...required, ...env })

const DEFAULT_LIMITS = {
  block_bytes: 1_048_576,
  request_bytes: 8_388_608,
  blocks_per_author: 100_000,
  bytes_per_author: 536_870_912,
  names_per_author: 5,
  items_per_write: 1000,
  removals_per_person: 100,
}

describe('the configuration', () => {
  it('has a default for everything but the origin, the data folder and the source', () => {
    expect(read()).toEqual({
      port: 3001,
      host: '127.0.0.1',
      publicOrigin: 'https://aleph.example',
      dataDir: '/data',
      sourceUrl: 'https://example.org/source',
      settings: {
        domain: 'aleph.example',
        registration: 'listed',
        registrationKeys: [],
        reservedNames: read().settings.reservedNames,
        limits: DEFAULT_LIMITS,
      },
    })
    expect(read().settings.reservedNames).toHaveLength(17)
    expect(read().settings.reservedNames).toEqual(expect.arrayContaining(['admin', 'support', 'webmaster']))
  })

  it('names every required variable that is missing, in one error', () => {
    expect(() => readConfig({ ALEPH_DATA_DIR: '' })).toThrow(/ALEPH_PUBLIC_ORIGIN isn't set\.\nALEPH_DATA_DIR isn't set\.\nALEPH_SOURCE_URL isn't set\./)
  })

  it.each([
    ['https://aleph.example', 'aleph.example', 'https://aleph.example'],
    ['https://Aleph.Example/', 'aleph.example', 'https://aleph.example'],
    ['https://aleph.example:8443', 'aleph.example:8443', 'https://aleph.example:8443'],
    ['http://localhost:3001', 'localhost:3001', 'http://localhost:3001'],
    ['http://127.0.0.1:3001', '127.0.0.1:3001', 'http://127.0.0.1:3001'],
  ])('takes the origin %s', (origin, domain, publicOrigin) => {
    const config = read({ ALEPH_PUBLIC_ORIGIN: origin })
    expect([config.settings.domain, config.publicOrigin]).toEqual([domain, publicOrigin])
  })

  it.each([
    'https://aleph.example/notes',
    'https://aleph.example?a=1',
    'https://aleph.example#a',
    'https://someone@aleph.example',
    'aleph.example',
    'ftp://aleph.example',
    'https://aleph_one.example',
    'http://aleph.example',
    'http://192.168.0.4:3001',
  ])('refuses the origin %s', (origin) => {
    expect(() => read({ ALEPH_PUBLIC_ORIGIN: origin })).toThrow('ALEPH_PUBLIC_ORIGIN must be')
  })

  it('refuses a registration that is neither word, and takes `open`', () => {
    expect(read({ ALEPH_REGISTRATION: 'open' }).settings.registration).toBe('open')
    expect(() => read({ ALEPH_REGISTRATION: 'anyone' })).toThrow('ALEPH_REGISTRATION must be listed or open.')
  })

  it('reads the keys and the names of a list, and refuses a key that is not 64 hex characters', () => {
    const config = read({ ALEPH_REGISTRATION_KEYS: ` ${ana.key}, ${'b'.repeat(64)} ,`, ALEPH_RESERVED_NAMES: 'root, shop' })
    expect(config.settings.registrationKeys).toEqual([ana.key, 'b'.repeat(64)])
    expect(config.settings.reservedNames).toEqual(['root', 'shop'])
    for (const key of ['a'.repeat(63), 'A'.repeat(64), 'ana']) {
      expect(() => read({ ALEPH_REGISTRATION_KEYS: `${ana.key},${key}` })).toThrow('ALEPH_REGISTRATION_KEYS must hold')
    }
  })

  it.each([
    ['ALEPH_MAX_BLOCK_BYTES', 'block_bytes'],
    ['ALEPH_MAX_REQUEST_BYTES', 'request_bytes'],
    ['ALEPH_MAX_BLOCKS_PER_AUTHOR', 'blocks_per_author'],
    ['ALEPH_MAX_BYTES_PER_AUTHOR', 'bytes_per_author'],
    ['ALEPH_MAX_NAMES_PER_AUTHOR', 'names_per_author'],
    ['ALEPH_MAX_ITEMS_PER_WRITE', 'items_per_write'],
    ['ALEPH_MAX_REMOVALS_PER_PERSON', 'removals_per_person'],
  ])('reads %s as a positive whole number', (name, limit) => {
    expect(read({ [name]: '7' }).settings.limits).toEqual({ ...DEFAULT_LIMITS, [limit]: 7 })
    for (const value of ['0', '-1', '1.5', '1e3', 'many', '9007199254740993']) {
      expect(() => read({ [name]: value })).toThrow(`${name} must be a whole number from 1 to`)
    }
  })

  it('takes 1,000 items for a write and refuses more', () => {
    expect(read({ ALEPH_MAX_ITEMS_PER_WRITE: '1000' }).settings.limits.items_per_write).toBe(1000)
    expect(() => read({ ALEPH_MAX_ITEMS_PER_WRITE: '1001' })).toThrow('ALEPH_MAX_ITEMS_PER_WRITE must be a whole number from 1 to 1000.')
  })

  it('takes a port from 0 to 65535 and a host', () => {
    expect(read({ PORT: '0', HOST: '0.0.0.0' })).toMatchObject({ port: 0, host: '0.0.0.0' })
    expect(() => read({ PORT: '65536' })).toThrow('PORT must be a whole number from 0 to 65535.')
  })

  it('reads the committed `.env.example`, whose values are the defaults', () => {
    const example = readFileSync(resolve(import.meta.dirname, '../../../.env.example'), 'utf8')
    const env = Object.fromEntries(
      example
        .split('\n')
        .filter((line) => /^[A-Z_]+=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    )
    expect(Object.keys(env).sort()).toEqual(
      [
        'ALEPH_DATA_DIR',
        'ALEPH_MAX_BLOCKS_PER_AUTHOR',
        'ALEPH_MAX_BLOCK_BYTES',
        'ALEPH_MAX_BYTES_PER_AUTHOR',
        'ALEPH_MAX_ITEMS_PER_WRITE',
        'ALEPH_MAX_NAMES_PER_AUTHOR',
        'ALEPH_MAX_REMOVALS_PER_PERSON',
        'ALEPH_MAX_REQUEST_BYTES',
        'ALEPH_PUBLIC_ORIGIN',
        'ALEPH_REGISTRATION',
        'ALEPH_REGISTRATION_KEYS',
        'ALEPH_RESERVED_NAMES',
        'ALEPH_SOURCE_URL',
        'HOST',
        'PORT',
      ].sort(),
    )
    const config = readConfig(env)
    expect(config.settings).toEqual({ ...read().settings, domain: 'localhost:3001' })
    expect(config).toMatchObject({ port: 3001, host: '127.0.0.1', dataDir: './instance-data' })
  })
})

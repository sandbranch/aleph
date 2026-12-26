// The instance's clock, domain and settings as the service tests give them: the defaults the
// plan lists, which a test narrows to reach one limit. And a whole instance in memory, for the
// tests that talk to it over HTTP. Every name is invented.

import { MAX_ITEMS_PER_WRITE, MAX_NAMES_PER_AUTHOR, MAX_REMOVALS_PER_PERSON, type InstanceLimits } from '@aleph/shared'
import { instanceClient } from '@aleph/shared/instance-api'
import { readConfig } from '../config.js'
import { startInstance } from '../server.js'
import type { InstanceSettings } from '../services/settings.js'
import { ana, bea, bookshops } from './parties.js'

export const DOMAIN = 'aleph.example'
/** The time the instance's clock shows. */
export const AT = Date.parse('2026-12-24T12:00:00Z')
export const MINUTE = 60_000
/** A time on a day of December 2026, at ten. The days before the 24th are before `AT`. */
export const day = (of: number): number => Date.parse(stamp(of))
/** The same time as the wire writes it. */
export const stamp = (of: number): string => `2026-12-${String(of).padStart(2, '0')}T10:00:00Z`

export const LIMITS: InstanceLimits = {
  block_bytes: 1_048_576,
  request_bytes: 8_388_608,
  blocks_per_author: 100_000,
  bytes_per_author: 536_870_912,
  names_per_author: MAX_NAMES_PER_AUTHOR,
  items_per_write: MAX_ITEMS_PER_WRITE,
  removals_per_person: MAX_REMOVALS_PER_PERSON,
}

/** An instance that gives names to Ana, Bea and the shared node, with `limits` over the defaults. */
export const settings = (over: Partial<InstanceSettings> = {}, limits: Partial<InstanceLimits> = {}): InstanceSettings => ({
  domain: DOMAIN,
  registration: 'listed',
  registrationKeys: [ana.key, bea.key, bookshops.key],
  reservedNames: ['admin', 'support'],
  limits: { ...LIMITS, ...limits },
  ...over,
})

/**
 * An instance over a database in memory, listening on a port of its own for `aleph.example`,
 * which gives names to Ana and the shared node. Its clock stands at `AT` until `setClock`
 * moves it, and `lines` keeps what it logged. `env` adds or replaces variables.
 */
export async function startTestInstance(env: Record<string, string> = {}) {
  const config = readConfig({
    ALEPH_PUBLIC_ORIGIN: `https://${DOMAIN}`,
    ALEPH_DATA_DIR: 'unused-in-memory',
    ALEPH_SOURCE_URL: 'https://example.org/source',
    ALEPH_REGISTRATION_KEYS: `${ana.key},${bookshops.key}`,
    PORT: '0',
    ...env,
  })
  const lines: string[] = []
  let at = AT
  const instance = await startInstance({ config, databasePath: ':memory:', clock: () => at, log: (line) => void lines.push(line) })
  return {
    ...instance,
    client: instanceClient({ origin: instance.origin }),
    lines,
    setClock(next: number): void {
      at = next
    },
  }
}

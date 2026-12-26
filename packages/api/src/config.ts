// The instance's configuration (the N3 plan's section 4.11): every variable read once and
// checked, so that an instance which starts is one its operator set up. A variable set to
// nothing counts as not set. `index.ts` passes `process.env` to it.

import { DOMAIN, MAX_ITEMS_PER_WRITE, MAX_NAMES_PER_AUTHOR, MAX_REMOVALS_PER_PERSON, type InstanceLimits } from '@aleph/shared'
import { publicKey } from '@aleph/shared/instance-api'
import type { InstanceSettings } from './services/settings.js'

export interface InstanceConfig {
  port: number
  /** The interface to listen on. */
  host: string
  /** The address people reach the instance at, such as `https://aleph.example`. */
  publicOrigin: string
  /** The folder that holds `instance.db`. */
  dataDir: string
  /** Where the source of the running code is offered (AGPL-3.0, section 13). */
  sourceUrl: string
  settings: InstanceSettings
}

type Env = Readonly<Record<string, string | undefined>>

const RESERVED_NAMES =
  'abuse,admin,administrator,aleph,help,hostmaster,info,instance,moderator,official,postmaster,root,security,staff,support,system,webmaster'

/** The hosts an instance may be reached at over plain `http`, which is a developer's own machine. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

const listOf = (text: string): string[] =>
  text
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')

/** What one reading of the environment gathers: a sentence for each variable that is wrong. */
function reader(env: Env) {
  const problems: string[] = []
  const read = (name: string): string | undefined => (env[name] === '' ? undefined : env[name])
  return {
    problems,
    read,
    required(name: string): string {
      const value = read(name)
      if (value === undefined) problems.push(`${name} isn't set.`)
      return value ?? ''
    },
    /** A whole number from `least` to `most`, or `fallback` when the variable isn't set. */
    number(name: string, fallback: number, least: number, most: number): number {
      const text = read(name)
      if (text === undefined) return fallback
      const value = Number(text)
      if (/^\d+$/.test(text) && value >= least && value <= most) return value
      problems.push(`${name} must be a whole number from ${least} to ${most}.`)
      return fallback
    },
  }
}

type Reader = ReturnType<typeof reader>

/** The origin and the domain of `ALEPH_PUBLIC_ORIGIN`, both empty when it is refused. */
function originOf(of: Reader): { publicOrigin: string; domain: string } {
  const refused = { publicOrigin: '', domain: '' }
  const text = of.required('ALEPH_PUBLIC_ORIGIN')
  if (text === '') return refused
  const url = URL.canParse(text) ? new URL(text) : null
  const bare = url !== null && url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '' && url.password === ''
  // `DOMAIN` is what a claim of a name is held to, so no name could ever be claimed for another host.
  if (url === null || !bare || (url.protocol !== 'https:' && url.protocol !== 'http:') || !DOMAIN.test(url.host)) {
    of.problems.push('ALEPH_PUBLIC_ORIGIN must be a scheme and a host with no path, such as https://aleph.example.')
    return refused
  }
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
    of.problems.push('ALEPH_PUBLIC_ORIGIN must be https, unless its host is localhost or 127.0.0.1.')
    return refused
  }
  return { publicOrigin: url.origin, domain: url.host }
}

function registrationOf(of: Reader): Pick<InstanceSettings, 'registration' | 'registrationKeys' | 'reservedNames'> {
  const registration = of.read('ALEPH_REGISTRATION') ?? 'listed'
  if (registration !== 'listed' && registration !== 'open') of.problems.push('ALEPH_REGISTRATION must be listed or open.')
  const registrationKeys = listOf(of.read('ALEPH_REGISTRATION_KEYS') ?? '')
  if (!registrationKeys.every((key) => publicKey.safeParse(key).success)) {
    of.problems.push('ALEPH_REGISTRATION_KEYS must hold keys of 64 lowercase hex characters, separated by commas.')
  }
  return {
    registration: registration === 'open' ? 'open' : 'listed',
    registrationKeys,
    reservedNames: listOf(of.read('ALEPH_RESERVED_NAMES') ?? RESERVED_NAMES),
  }
}

function limitsOf(of: Reader): InstanceLimits {
  const limit = (name: string, fallback: number, most = Number.MAX_SAFE_INTEGER): number => of.number(name, fallback, 1, most)
  return {
    block_bytes: limit('ALEPH_MAX_BLOCK_BYTES', 1_048_576),
    request_bytes: limit('ALEPH_MAX_REQUEST_BYTES', 8_388_608),
    blocks_per_author: limit('ALEPH_MAX_BLOCKS_PER_AUTHOR', 100_000),
    bytes_per_author: limit('ALEPH_MAX_BYTES_PER_AUTHOR', 536_870_912),
    names_per_author: limit('ALEPH_MAX_NAMES_PER_AUTHOR', MAX_NAMES_PER_AUTHOR),
    // The schema of a write holds each of its lists to this many, so a higher setting would promise more than a write can carry.
    items_per_write: limit('ALEPH_MAX_ITEMS_PER_WRITE', MAX_ITEMS_PER_WRITE, MAX_ITEMS_PER_WRITE),
    removals_per_person: limit('ALEPH_MAX_REMOVALS_PER_PERSON', MAX_REMOVALS_PER_PERSON),
  }
}

/** The configuration `env` gives, or one error that names every variable that is missing or wrong. */
export function readConfig(env: Env): InstanceConfig {
  const of = reader(env)
  const { publicOrigin, domain } = originOf(of)
  const dataDir = of.required('ALEPH_DATA_DIR')
  const sourceUrl = of.required('ALEPH_SOURCE_URL')
  const config: InstanceConfig = {
    port: of.number('PORT', 3001, 0, 65_535),
    host: of.read('HOST') ?? '127.0.0.1',
    publicOrigin,
    dataDir,
    sourceUrl,
    settings: { domain, ...registrationOf(of), limits: limitsOf(of) },
  }
  if (of.problems.length > 0) throw new Error(`The instance can't start:\n${of.problems.join('\n')}`)
  return config
}

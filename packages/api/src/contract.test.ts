// The contract: the committed document, the instance and the typed client, held to one
// another. Each case's request is built from the document and sent to a real instance, the
// answer is checked with Ajv (a second validator, independent of Zod) against the document,
// and the client is then given the same answer: it must build the same request and read it
// the same way. A route, a code or a shape that drifts in any of the three fails here.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkSignedBlock, makePublishGrant, signAs, signHandleClaim, signHandleRelease } from '@aleph/identity'
import { HANDLE_PURPOSE, RELEASE_PURPOSE, type InstanceErrorCode, type SignedHandleClaim, type SignedHandleRelease } from '@aleph/shared'
import { COMMON_ERRORS, INSTANCE_ROUTES, instanceClient, type InstanceClient, type RouteName, type RouteSpec } from '@aleph/shared/instance-api'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeRequestHandler } from './http/adapter.js'
import type { Handlers } from './routers/index.js'
import { blockOf, cardOf, claimOf, forcedBlockOf, tombstoneOf } from './test-support/documents.js'
import { AT, day, DOMAIN, MINUTE, startTestInstance } from './test-support/instance.js'
import { ana, anaDesktop, anaLaptop, beaLaptop, beasGrant, bea, bookshops, cai, removalOf, VOUCHED, type Device, type Party } from './test-support/parties.js'

interface Content {
  content: { 'application/json': { schema: object } }
}
interface Operation {
  operationId: string
  requestBody?: Content
  responses: Record<string, Content & { description: string }>
}
interface ApiDocument {
  paths: Record<string, Record<string, Operation>>
  components: object
}

const DOCUMENT_FILE = resolve(import.meta.dirname, '../../../docs/formats/instance-api.json')
const document = JSON.parse(readFileSync(DOCUMENT_FILE, 'utf8')) as ApiDocument

const ajv = new Ajv2020({ strict: true })
// The document's `components`, which a `$ref` of a response or a request points into.
ajv.addKeyword('components')
const validators = new Map<object, ValidateFunction>()

/** Whether `value` fits `schema` of the document, and what Ajv says against it when it doesn't. */
function fits(schema: object, value: unknown): void {
  const validate = validators.get(schema) ?? ajv.compile({ ...schema, components: document.components })
  validators.set(schema, validate)
  expect(validate(value) ? [] : validate.errors, JSON.stringify(value)).toEqual([])
}

/** The path, method and operation the document has under this route's name. */
function operationOf(name: RouteName): { path: string; method: string; operation: Operation } {
  for (const [path, methods] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (operation.operationId === name) return { path, method: method.toUpperCase(), operation }
    }
  }
  throw new Error(`The document has no operation ${name}.`)
}

/** The status the document gives each code the operation refuses with, read from its descriptions. */
function statusesOf(operation: Operation): Map<string, string> {
  return new Map(
    Object.entries(operation.responses)
      .filter(([status]) => status !== '200')
      .flatMap(([status, { description }]) => [...description.matchAll(/`([a-z-]+)`/g)].map((found) => [found[1] ?? '', status] as const)),
  )
}

interface Request {
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
}

interface ContractCase extends Request {
  /** The code the instance refuses with, or none for a success. */
  code?: InstanceErrorCode
  /** Variables of the instance, for a case that needs a limit of its own. */
  env?: Record<string, string>
  /** Brings a new instance to where the request is answered so. */
  prepare?: Step
  /** A request the client has no way to make, sent as it stands and not given back to it. */
  raw?: { method?: string; type?: string; body?: string }
}

type Step = (client: InstanceClient) => Promise<void>

async function done(call: Promise<{ ok: boolean; code?: string }>): Promise<void> {
  const result = await call
  if (!result.ok) throw new Error(`The instance could not be prepared: ${result.code ?? ''}`)
}

const after =
  (...steps: Step[]): Step =>
  async (client) => {
    for (const step of steps) await step(client)
  }

/** Ana's claim of `name`, at the 10th unless said. */
const claimAs =
  (name = 'ana', at = day(10)): Step =>
  (client) =>
    done(client.claimHandle({ params: { name }, body: claimOf(name, { at }) }))
const write =
  (body: Parameters<InstanceClient['writeBlocks']>[0]['body']): Step =>
  (client) =>
    done(client.writeBlocks({ body }))
const publish = (...signed: Array<ReturnType<typeof blockOf>>): Step => write({ publish: signed })
const remove =
  (device: Device): Step =>
  (client) =>
    done(client.removeDevice({ params: { person: device.owner.key, device: device.key }, body: removalOf(device, day(13)) }))

interface Leaving {
  author?: Party
  by?: Device
  at?: number
  domain?: string
}

const releaseOf = ({ author = ana, by = anaDesktop, at = day(20), domain = DOMAIN }: Leaving = {}): SignedHandleRelease =>
  signHandleRelease({ domain, author: author.key, releasedAt: at }, by.seed, by.proof)
const leave: Step = (client) => done(client.leave({ params: { author: ana.key }, body: releaseOf() }))

/** A release signed by `by` without the check a maker runs, for one the instance has to refuse. */
function forcedRelease(by: Device): SignedHandleRelease {
  const { release } = releaseOf()
  return { release, sig: signAs(RELEASE_PURPOSE, release, by.seed), signer: by.proof }
}

/** A claim of `author`'s signed by `by`, which the maker would refuse to sign. */
function forcedClaim(name: string, author: Party, by: Device, grant?: typeof beasGrant): SignedHandleClaim {
  const claim = { ...claimOf(name).claim, author: author.key }
  return { claim, sig: signAs(HANDLE_PURPOSE, claim, by.seed), signer: by.proof, ...(grant === undefined ? {} : { grant }) }
}

/** The same signature with its first character changed. */
const flipped = (sig: string): string => `${sig.startsWith('0') ? '1' : '0'}${sig.slice(1)}`
const tampered = <T extends { sig: string }>(signed: T): T => ({ ...signed, sig: flipped(signed.sig) })

/** The bytes a signature refusal can come from, one way for each code a check names. */
function badlySigned<T extends { sig: string; signer: Device['proof'] }>(signed: T): Array<[InstanceErrorCode, T]> {
  const { statement } = signed.signer
  return [
    ['bad-statement', { ...signed, signer: { ...signed.signer, statement: { ...statement, sig: flipped(statement.sig) } } }],
    ['wrong-device', { ...signed, signer: { ...signed.signer, device: anaLaptop.key } }],
    ['bad-signature', tampered(signed)],
  ]
}

const strangersGrant = makePublishGrant(bookshops.seed, cai.key, VOUCHED)
const claimAna = claimOf('ana')
const release = releaseOf()
const node = blockOf('node', { children: ['row'] })
const row = blockOf('row')
const named = { name: 'ana' }
const anaPath = { author: ana.key }
const nodePath = { author: ana.key, id: 'node' }
const laptopPath = { person: ana.key, device: anaLaptop.key }
const laptopRemoval = removalOf(anaLaptop, day(11))

const claim = (name: string, body: unknown, rest: Omit<ContractCase, 'params' | 'body'> = {}): ContractCase => ({ params: { name }, body, ...rest })
const leaving = (body: unknown, rest: Omit<ContractCase, 'params' | 'body'> = {}): ContractCase => ({ params: anaPath, body, ...rest })
const writing = (body: unknown, rest: Omit<ContractCase, 'body'> = {}): ContractCase => ({ body, ...rest })

/** The reads of one block, or of its tree, which refuse alike. */
const blockReads: ContractCase[] = [
  { params: nodePath, prepare: after(claimAs(), publish(node, row)) },
  { code: 'unpublished', params: nodePath, prepare: after(claimAs(), publish(node), write({ unpublish: [tombstoneOf('node', { at: day(14) })] })) },
  { code: 'withheld', params: nodePath, prepare: after(claimAs(), publish(blockOf('node', { by: anaLaptop })), remove(anaLaptop)) },
  { code: 'released', params: nodePath, prepare: after(claimAs(), publish(node), leave) },
]

/** Every route has a case for its success and for each code it lists. */
const CASES: Record<RouteName, readonly ContractCase[]> = {
  health: [{}],
  instance: [{}],
  apiDocument: [{}],
  wellKnown: [{ query: named, prepare: claimAs() }, {}],
  resolveHandle: [
    { params: named, prepare: claimAs() },
    { code: 'released', params: named, prepare: after(claimAs(), leave) },
  ],
  claimHandle: [
    claim('ana', claimAna),
    claim('ana', { ...claimAna, claim: { ...claimAna.claim, v: 2 } }, { code: 'unknown-version' }),
    ...badlySigned(claimAna).map(([code, body]) => claim('ana', body, { code })),
    claim('ana-two', claimOf('ana-two', { at: day(11) }), { code: 'removed', prepare: after(claimAs(), remove(anaDesktop)) }),
    claim('bookshops', forcedClaim('bookshops', bookshops, beaLaptop), { code: 'no-grant' }),
    claim('bookshops', forcedClaim('bookshops', bookshops, beaLaptop, strangersGrant), { code: 'bad-grant' }),
    claim('other', claimAna, { code: 'address-mismatch' }),
    claim('ana', signHandleClaim({ name: 'ana', domain: 'other.example', author: ana.key, claimedAt: day(10) }, anaDesktop.seed, anaDesktop.proof), {
      code: 'wrong-domain',
    }),
    claim('ana', claimOf('ana', { at: AT + 10 * MINUTE }), { code: 'ahead-of-clock' }),
    claim('ana', claimAna, { code: 'over-quota', env: { ALEPH_MAX_BYTES_PER_AUTHOR: '1' } }),
    claim('bea', claimOf('bea', { author: bea, by: beaLaptop }), { code: 'registration-closed' }),
    claim('admin', claimOf('admin'), { code: 'name-reserved' }),
    claim('ana', claimOf('ana', { author: bookshops, by: beaLaptop, grant: beasGrant }), { code: 'name-taken', prepare: claimAs() }),
    claim('ana-two', claimOf('ana-two', { at: day(11) }), { code: 'too-many-names', env: { ALEPH_MAX_NAMES_PER_AUTHOR: '1' }, prepare: claimAs() }),
    claim('ana-two', claimOf('ana-two', { at: day(11) }), { code: 'stale', prepare: claimAs('ana', day(12)) }),
  ],
  readAuthor: [{ params: anaPath, prepare: claimAs() }],
  listBlocks: [
    { params: anaPath, query: { limit: '1' }, prepare: after(claimAs(), publish(node, row)) },
    { code: 'released', params: anaPath, prepare: after(claimAs(), leave) },
  ],
  leave: [
    leaving(release, { prepare: claimAs() }),
    leaving({ ...release, release: { ...release.release, v: 2 } }, { code: 'unknown-version' }),
    ...badlySigned(release).map(([code, body]) => leaving(body, { code })),
    leaving(release, { code: 'removed', prepare: after(claimAs(), remove(anaDesktop)) }),
    leaving(forcedRelease(beaLaptop), { code: 'wrong-author' }),
    { code: 'address-mismatch', params: { author: bea.key }, body: release },
    leaving(releaseOf({ domain: 'other.example' }), { code: 'wrong-domain' }),
    leaving(releaseOf({ at: AT + 10 * MINUTE }), { code: 'ahead-of-clock' }),
    leaving(releaseOf({ at: day(9) }), { code: 'stale', prepare: claimAs() }),
  ],
  writeBlocks: [
    writing({ publish: [node, row], unpublish: [tombstoneOf('other')], profile: cardOf('Ana Lima') }, { prepare: claimAs() }),
    writing({ publish: [{ ...node, block: { ...node.block, v: 2 } }] }, { code: 'unknown-version' }),
    ...badlySigned(node).map(([code, signed]) => writing({ publish: [signed] }, { code })),
    writing({ publish: [node] }, { code: 'removed', prepare: after(claimAs(), remove(anaDesktop)) }),
    writing({ publish: [forcedBlockOf('node', { author: bookshops, by: beaLaptop })] }, { code: 'no-grant' }),
    writing({ publish: [forcedBlockOf('node', { author: bookshops, by: beaLaptop, grant: strangersGrant })] }, { code: 'bad-grant' }),
    writing({ publish: [blockOf('node', { at: AT + 10 * MINUTE })] }, { code: 'ahead-of-clock' }),
    writing({ publish: [node] }, { code: 'not-registered' }),
    writing({ publish: [node, row] }, { code: 'over-quota', env: { ALEPH_MAX_BLOCKS_PER_AUTHOR: '1' }, prepare: claimAs() }),
    writing({ publish: [blockOf('node', { at: day(11) })] }, { code: 'stale', prepare: after(claimAs(), publish(node)) }),
    writing({ publish: [blockOf('node', { content: 'Another list' })] }, { code: 'conflict', prepare: after(claimAs(), publish(node)) }),
    // Codes every route can answer, each once.
    writing({}, { code: 'malformed' }),
    writing({ publish: [node] }, { code: 'too-large', env: { ALEPH_MAX_REQUEST_BYTES: '100' } }),
    writing(undefined, { code: 'method-not-allowed', raw: { method: 'DELETE' } }),
    writing(undefined, { code: 'unsupported-media-type', raw: { type: 'text/plain', body: '{}' } }),
  ],
  readBlock: [...blockReads, { code: 'not-found', params: nodePath, prepare: claimAs() }],
  readTree: blockReads,
  readDevices: [{ params: { person: ana.key }, prepare: claimAs() }],
  readRemoval: [{ params: laptopPath, prepare: after(claimAs(), remove(anaLaptop)) }],
  removeDevice: [
    { params: laptopPath, body: laptopRemoval, prepare: claimAs() },
    { code: 'bad-statement', params: laptopPath, body: tampered(laptopRemoval) },
    { code: 'address-mismatch', params: { person: ana.key, device: anaDesktop.key }, body: laptopRemoval },
    { code: 'ahead-of-clock', params: laptopPath, body: removalOf(anaLaptop, AT + 10 * MINUTE) },
    { code: 'not-registered', params: laptopPath, body: laptopRemoval },
    {
      code: 'over-quota',
      params: { person: ana.key, device: anaDesktop.key },
      body: removalOf(anaDesktop, day(11)),
      env: { ALEPH_MAX_REMOVALS_PER_PERSON: '1' },
      prepare: after(claimAs(), remove(anaLaptop)),
    },
  ],
}

/** The address of a route as the document writes it, with each name and query member filled in. */
function urlOf(origin: string, path: string, { params = {}, query = {} }: Request): string {
  const url = new URL(
    path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params[name] ?? '')),
    origin,
  )
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  return url.href
}

interface Sent {
  url: string
  method: string
  body: string | undefined
}

/** What the typed client sends for a request, and what it makes of this answer to it. */
async function throughClient(origin: string, name: RouteName, request: Request, status: number, text: string) {
  const sent: Sent[] = []
  const client = instanceClient({
    origin,
    fetch: (url, init) => {
      sent.push({ url: url as string, method: init?.method ?? '', body: init?.body as string | undefined })
      return Promise.resolve(new Response(text, { status }))
    },
  })
  const call = client[name] as (input: Request) => Promise<{ ok: boolean; code?: string }>
  const result = await call(request)
  return { sent, code: result.ok ? undefined : result.code }
}

/** One case, on an instance of its own. */
async function run(name: RouteName, { code, env, prepare, raw, ...request }: ContractCase): Promise<void> {
  const instance = await startTestInstance(env)
  try {
    await prepare?.(instance.client)
    const { path, method, operation } = operationOf(name)
    const url = urlOf(instance.origin, path, request)
    const body = raw?.body ?? (request.body === undefined ? undefined : JSON.stringify(request.body))
    const headers: Record<string, string> = body === undefined ? {} : { 'content-type': raw?.type ?? 'application/json' }
    const response = await fetch(url, { method: raw?.method ?? method, headers, ...(body === undefined ? {} : { body }) })
    const text = await response.text()
    const answer = JSON.parse(text) as { error?: { code: string } }

    const status = code === undefined ? '200' : statusesOf(operation).get(code)
    expect([String(response.status), answer.error?.code], text).toEqual([status, code])
    const refusal = operation.responses[String(response.status)]
    if (refusal === undefined) throw new Error(`The document gives ${name} no status ${response.status}.`)
    fits(refusal.content['application/json'].schema, answer)
    // A body the instance accepts is one the document allows.
    if (code === undefined && operation.requestBody !== undefined) fits(operation.requestBody.content['application/json'].schema, request.body)
    if (name === 'readBlock' && code === undefined) expect(checkSignedBlock(answer, { removals: [] }).ok).toBe(true)

    if (raw === undefined) {
      const replayed = await throughClient(instance.origin, name, request, response.status, text)
      expect(replayed).toEqual({ sent: [{ url, method, body }], code })
    }
  } finally {
    await instance.close()
  }
}

const ROUTE_NAMES = Object.keys(CASES) as RouteName[]

/** The two codes of the instance's own faults, which only a handler that throws makes. */
const THROWN: Array<[InstanceErrorCode, Error]> = [
  ['internal', new Error('the disk is full')],
  ['unavailable', Object.assign(new Error('database is locked'), { errcode: 5 })],
]

describe.each(ROUTE_NAMES)('the contract of %s', (name) => {
  it.each(CASES[name].map((one, index) => ({ one, label: `${index + 1}: ${one.code ?? 'success'}` })))('$label', async ({ one }) => {
    await expect(run(name, one)).resolves.toBeUndefined()
  })
})

describe('the two codes of a fault on the instance’s side', () => {
  let server: Server
  let origin = ''
  let thrown = new Error('nothing has been thrown yet')

  beforeAll(async () => {
    const failing = Object.keys(INSTANCE_ROUTES).map((name) => [name, () => Promise.reject(thrown)] as const)
    const handlers = Object.assign({} as Handlers, Object.fromEntries(failing))
    server = createServer(makeRequestHandler(handlers, () => null, { requestBytes: 1000, log: () => {} }))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => {
    server.close()
    server.closeAllConnections()
  })

  it.each(THROWN)('answers `%s` as the document and the client have it', async (code, error) => {
    thrown = error
    const { path, operation } = operationOf('health')
    const response = await fetch(`${origin}${path}`)
    const text = await response.text()
    expect(String(response.status)).toBe(statusesOf(operation).get(code))
    fits(operation.responses[String(response.status)]?.content['application/json'].schema ?? {}, JSON.parse(text))
    expect((await throughClient(origin, 'health', {}, response.status, text)).code).toBe(code)
  })
})

describe('what the cases cover', () => {
  it('a success and each code of every route, and each code every route can answer', () => {
    const missing = ROUTE_NAMES.flatMap((name) => {
      const covered = new Set(CASES[name].map((one) => one.code))
      const { errors }: RouteSpec = INSTANCE_ROUTES[name]
      return [undefined, ...errors].filter((code) => !covered.has(code)).map((code) => `${name}: ${code ?? 'success'}`)
    })
    const answered = new Set([...Object.values(CASES).flatMap((cases) => cases.map((one) => one.code)), ...THROWN.map(([code]) => code)])
    expect([...missing, ...COMMON_ERRORS.filter((code) => !answered.has(code))]).toEqual([])
  })

  it('the codes the document lists for a route are those of the table and those every route can answer', () => {
    for (const name of ROUTE_NAMES) {
      const listed = [...statusesOf(operationOf(name).operation).keys()].sort()
      expect([name, listed]).toEqual([name, [...new Set<string>([...COMMON_ERRORS, ...INSTANCE_ROUTES[name].errors])].sort()])
    }
  })

  it('the instance serves the committed document', async () => {
    const instance = await startTestInstance()
    const served = await instance.client.apiDocument({})
    await instance.close()
    expect(served.ok ? served.value : served.code).toEqual(document)
  })
})

/** A signed document whose signature was changed, and the read that shows nothing of it was stored. */
interface Tampering {
  prepare: Step
  send: (client: InstanceClient) => Promise<{ ok: boolean; code?: string }>
  read: (client: InstanceClient) => Promise<unknown>
}

/** For each route that writes, the ways a changed signature can reach it. */
const TAMPERED: Record<string, Tampering[]> = {
  claimHandle: [
    {
      prepare: after(),
      send: (client) => client.claimHandle({ params: named, body: tampered(claimAna) }),
      read: (client) => client.resolveHandle({ params: named }),
    },
  ],
  leave: [
    {
      prepare: after(claimAs(), publish(node)),
      send: (client) => client.leave({ params: anaPath, body: tampered(release) }),
      read: async (client) => [await client.readAuthor({ params: anaPath }), await client.readBlock({ params: nodePath })],
    },
  ],
  writeBlocks: [
    {
      prepare: claimAs(),
      send: (client) => client.writeBlocks({ body: { publish: [tampered(node)] } }),
      read: (client) => client.readBlock({ params: nodePath }),
    },
    {
      prepare: after(claimAs(), publish(node)),
      send: (client) => client.writeBlocks({ body: { unpublish: [tampered(tombstoneOf('node', { at: day(14) }))] } }),
      read: (client) => client.readBlock({ params: nodePath }),
    },
    {
      prepare: claimAs(),
      send: (client) => client.writeBlocks({ body: { profile: tampered(cardOf('Ana Lima')) } }),
      read: (client) => client.readAuthor({ params: anaPath }),
    },
  ],
  removeDevice: [
    {
      prepare: claimAs(),
      send: (client) => client.removeDevice({ params: laptopPath, body: tampered(laptopRemoval) }),
      read: (client) => client.readRemoval({ params: laptopPath }),
    },
  ],
}

describe('a request with a signature that was changed', () => {
  it('has a case for every route that writes', () => {
    const writes = Object.values(document.paths).flatMap((methods) =>
      Object.entries(methods).flatMap(([method, { operationId }]) => (method === 'post' || method === 'put' ? [operationId] : [])),
    )
    expect(Object.keys(TAMPERED).sort()).toEqual(writes.sort())
  })

  const each = Object.entries(TAMPERED).flatMap(([name, cases]) => cases.map((one, index) => ({ ...one, label: `${name} ${index + 1}` })))

  it.each(each)('is refused by $label and stores nothing', async ({ prepare, send, read }) => {
    const instance = await startTestInstance()
    try {
      await prepare(instance.client)
      const before = await read(instance.client)
      const refused = await send(instance.client)
      expect([refused.ok, ['bad-signature', 'bad-statement'].includes(refused.code ?? '')]).toEqual([false, true])
      expect(await read(instance.client)).toEqual(before)
    } finally {
      await instance.close()
    }
  })
})

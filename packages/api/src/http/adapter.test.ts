// The instance's face to the network, over real HTTP: each limit and each rule of the
// adapter, one test for each.

import { createServer, request as send, type IncomingMessage, type RequestOptions, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { INSTANCE_ROUTES, type RouteSpec } from '@aleph/shared/instance-api'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Handlers } from '../routers/index.js'
import { startTestInstance } from '../test-support/instance.js'
import { claimOf } from '../test-support/documents.js'
import { ana } from '../test-support/parties.js'
import { makeRequestHandler } from './adapter.js'

const LIMIT = 2000

let instance: Awaited<ReturnType<typeof startTestInstance>>

beforeAll(async () => {
  instance = await startTestInstance({ ALEPH_MAX_REQUEST_BYTES: String(LIMIT) })
})
afterAll(() => instance.close())

const call = (path: string, init?: RequestInit) => fetch(`${instance.origin}${path}`, init)
const post = (body: BodyInit, type = 'application/json') => call('/v1/blocks', { method: 'POST', headers: { 'content-type': type }, body })

/** The status and the code of a refusal. */
async function refusal(answered: Response | Promise<Response>): Promise<[number, string]> {
  const response = await answered
  const { error } = (await response.json()) as { error: { code: string } }
  return [response.status, error.code]
}

/** A body of `bytes` bytes that is JSON and no write. */
const sized = (bytes: number) => `"${'a'.repeat(bytes - 2)}"`

/** What an answer says in the three headers every one carries. */
const shared = (headers: Headers) => ['access-control-allow-origin', 'x-content-type-options', 'referrer-policy'].map((name) => headers.get(name))
const SHARED = ['*', 'nosniff', 'no-referrer']

/** One request by `node:http`, which can send a path as it is and a body that never ends. */
function raw(origin: string, options: RequestOptions, body?: string, end = true): Promise<IncomingMessage & { text: string }> {
  return new Promise((done, failed) => {
    const request = send(origin, options, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => (text += chunk))
      response.on('end', () => {
        done(Object.assign(response, { text }))
      })
    })
    request.on('error', failed)
    if (body !== undefined) request.write(body)
    if (end) request.end()
  })
}

describe('matching a request to its route', () => {
  it('answers health', async () => {
    const response = await call('/health')
    expect([response.status, await response.json()]).toEqual([200, { ok: true }])
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
  })

  it.each(['/nowhere', '/', '/v1/handles', '/v1/handles/', '/v1/handles/ana/more', '/health/', '/V1/instance'])('answers `not-found` at %s', async (path) => {
    expect(await refusal(call(path))).toEqual([404, 'not-found'])
  })

  it('answers `method-not-allowed` with the methods the address takes', async () => {
    const response = await call('/v1/blocks', { method: 'DELETE' })
    expect(response.headers.get('allow')).toBe('POST, OPTIONS')
    expect(await refusal(response)).toEqual([405, 'method-not-allowed'])
    const read = await call('/v1/handles/ana', { method: 'POST' })
    expect(read.headers.get('allow')).toBe('GET, HEAD, PUT, OPTIONS')
    expect(read.status).toBe(405)
  })

  it('decodes a name of the path once', async () => {
    // `a%3Ab` is the id `a:b`, which nobody published. Sent undecoded it would be no id.
    expect(await refusal(call(`/v1/blocks/${ana.key}/a%3Ab`))).toEqual([404, 'not-found'])
    expect(await refusal(call(`/v1/blocks/${ana.key}/a%253Ab`))).toEqual([400, 'malformed'])
    expect(await refusal(call(`/v1/blocks/${ana.key}/%`))).toEqual([400, 'malformed'])
  })

  it('answers `malformed` for a name the route’s schema refuses', async () => {
    expect(await refusal(call('/v1/authors/ana'))).toEqual([400, 'malformed'])
    expect(await refusal(call(`/v1/authors/${'A'.repeat(64)}`))).toEqual([400, 'malformed'])
    const dots = await raw(instance.origin, { path: `/v1/blocks/${ana.key}/..` })
    expect([dots.statusCode, JSON.parse(dots.text)]).toMatchObject([400, { error: { code: 'malformed' } }])
  })

  it('answers `malformed` for a query the route’s schema refuses', async () => {
    for (const query of ['limit=0', 'limit=10000', 'limit=ten', 'device=ana']) {
      expect(await refusal(call(`/v1/authors/${ana.key}/blocks?${query}`))).toEqual([400, 'malformed'])
    }
    // A query that fits reaches the route, which knows no such author.
    expect(await refusal(call(`/v1/authors/${ana.key}/blocks?limit=9999&other=1`))).toEqual([404, 'not-found'])
  })

  it('gives a browser’s paths to the pages, and answers `not-found` where there is none', async () => {
    const page = await call('/@ana/node')
    expect([page.status, page.headers.get('content-type')]).toEqual([404, 'text/html; charset=utf-8'])
    expect((await call('/assets/page.css')).status).toBe(200)
    for (const path of ['/@ana', '/@ana/node/more', '/@ana/']) expect(await refusal(call(path))).toEqual([404, 'not-found'])
  })
})

describe('the body of a request that writes', () => {
  it('has to say it is JSON', async () => {
    expect(await refusal(post('{}', 'text/plain'))).toEqual([415, 'unsupported-media-type'])
    expect(await refusal(call('/v1/blocks', { method: 'POST' }))).toEqual([415, 'unsupported-media-type'])
    // With its parameters, and in any case, it is read.
    expect(await refusal(post('{}', 'Application/JSON; charset=utf-8'))).toEqual([400, 'malformed'])
  })

  it('has to be JSON', async () => {
    expect(await refusal(post('{"publish":'))).toEqual([400, 'malformed'])
  })

  it('has to be UTF-8, so that no character is replaced in what is stored', async () => {
    // A claim that would be accepted, with one byte that is no UTF-8 in a member beside it.
    const [before, after] = JSON.stringify({ ...claimOf('ana'), note: '|' }).split('|')
    const body = Buffer.concat([Buffer.from(before ?? ''), Buffer.from([0xff]), Buffer.from(after ?? '')])
    expect(await refusal(call('/v1/handles/ana', { method: 'PUT', headers: { 'content-type': 'application/json' }, body }))).toEqual([400, 'malformed'])
  })

  it('may be as large as the limit, and no larger', async () => {
    expect(await refusal(post(sized(LIMIT)))).toEqual([400, 'malformed'])
    expect(await refusal(post(sized(LIMIT + 1)))).toEqual([413, 'too-large'])
  })

  it('has its refusal read by a sender that is still writing', async () => {
    for (let turn = 0; turn < 10; turn++) expect(await refusal(post(sized(4_000_000)))).toEqual([413, 'too-large'])
    expect((await call('/health')).status).toBe(200)
  })

  it('is refused as soon as it passes the limit, without waiting for its end', async () => {
    const options = { method: 'POST', path: '/v1/blocks', headers: { 'content-type': 'application/json' } }
    const response = await raw(instance.origin, options, sized(LIMIT + 1), false)
    expect(response.statusCode).toBe(413)
  })

  it('is waited for no longer when its sender goes away', async () => {
    instance.lines.length = 0
    const request = send(instance.origin, { method: 'PUT', path: '/v1/handles/ana', headers: { 'content-type': 'application/json' } })
    request.on('error', () => {})
    request.write('{"claim":', () => setTimeout(() => request.destroy(), 20))
    await vi.waitFor(() => {
      expect(instance.lines).toEqual([expect.stringMatching(/^PUT claimHandle \d+ \d+ ms$/)])
    })
  })

  it('is signed on every route that takes one, since the adapter holds no body to its route’s schema', () => {
    const unsigned = Object.entries<RouteSpec>(INSTANCE_ROUTES).filter(([, route]) => route.method !== 'GET' && route.signed !== true)
    // The first route with an unsigned body adds that check to the adapter, with its test.
    expect(unsigned.map(([name]) => name)).toEqual([])
  })

  it('is judged by the document’s own check when the route is signed, not by its schema', async () => {
    // The schema takes only version 1, and the check names the version it doesn't know.
    const claim = claimOf('ana')
    const body = JSON.stringify({ ...claim, claim: { ...claim.claim, v: 2 } })
    expect(await refusal(call('/v1/handles/ana', { method: 'PUT', headers: { 'content-type': 'application/json' }, body }))).toEqual([400, 'unknown-version'])
  })
})

describe('what every answer carries', () => {
  it('the three headers, whatever the answer', async () => {
    for (const response of [
      await call('/health'),
      await call('/nowhere'),
      await call('/v1/blocks', { method: 'DELETE' }),
      await call('/v1/blocks', { method: 'OPTIONS' }),
      await post(sized(LIMIT + 1)),
      await call('/@ana/node'),
    ]) {
      expect(shared(response.headers)).toEqual(SHARED)
      await response.arrayBuffer()
    }
  })

  it('`no-cache` on a read that succeeds, and `no-store` on everything else', async () => {
    const cache = async (path: string, init?: RequestInit) => {
      const response = await call(path, init)
      await response.arrayBuffer()
      return response.headers.get('cache-control')
    }
    expect(await cache('/health')).toBe('no-cache')
    expect(await cache('/health', { method: 'HEAD' })).toBe('no-cache')
    expect(await cache('/nowhere')).toBe('no-store')
    expect(await cache(`/v1/authors/${ana.key}`)).toBe('no-store')
    const claim = { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claimOf('ana')) }
    const claimed = await call('/v1/handles/ana', claim)
    expect([claimed.status, claimed.headers.get('cache-control')]).toEqual([200, 'no-store'])
  })

  it('answers a browser that asks before it sends', async () => {
    for (const path of ['/v1/blocks', '/nowhere']) {
      const response = await call(path, { method: 'OPTIONS' })
      expect([response.status, await response.text()]).toEqual([204, ''])
      expect(response.headers.get('access-control-allow-methods')).toBe('GET, HEAD, POST, PUT, OPTIONS')
      expect(response.headers.get('access-control-allow-headers')).toBe('content-type')
    }
  })

  it('answers `HEAD` with the headers of `GET` and no body', async () => {
    const got = await call('/v1/instance')
    const length = (await got.arrayBuffer()).byteLength
    const head = await raw(instance.origin, { method: 'HEAD', path: '/v1/instance' })
    expect([head.statusCode, head.text]).toEqual([200, ''])
    expect(head.headers['content-length']).toBe(String(length))
    expect(head.headers['content-type']).toBe(got.headers.get('content-type'))
  })
})

describe('a server of the test’s own around the adapter', () => {
  it('asks the pages for a browser’s paths, and writes what they answer', async () => {
    const asked: string[] = []
    const pages = (path: string) => {
      asked.push(path)
      return path === '/@ana/gone' ? null : { status: 410, headers: { 'x-state': 'released' }, body: '<p>Ana Lima</p>' }
    }
    const server = createServer(makeRequestHandler({} as Handlers, pages, { requestBytes: LIMIT, log: () => {} }))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    for (const path of ['/@ana/node', '/assets/page.css']) {
      const page = await fetch(`${origin}${path}?from=a-note`)
      expect([page.status, await page.text()]).toEqual([410, '<p>Ana Lima</p>'])
      expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(page.headers.get('x-state')).toBe('released')
      expect(shared(page.headers)).toEqual(SHARED)
    }
    const head = await raw(origin, { method: 'HEAD', path: '/@ana/node' })
    expect([head.statusCode, head.text, head.headers['content-length']]).toEqual([410, '', '15'])
    expect(await refusal(fetch(`${origin}/@ana/gone`))).toEqual([404, 'not-found'])
    expect(await refusal(fetch(`${origin}/@ana/node`, { method: 'PUT' }))).toEqual([404, 'not-found'])
    expect(asked).toEqual(['/@ana/node', '/assets/page.css', '/@ana/node', '/@ana/gone'])
    server.close()
    server.closeAllConnections()
  })

  it('reads no more of a body once it has passed the limit', async () => {
    const server = createServer(makeRequestHandler({} as Handlers, () => null, { requestBytes: LIMIT, log: () => {} }))
    const sockets: Socket[] = []
    server.on('connection', (socket) => void sockets.push(socket))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const request = send(origin, { method: 'POST', path: '/v1/blocks', headers: { 'content-type': 'application/json' } })
    request.on('error', () => {})
    const answered = new Promise<IncomingMessage>((done) => request.once('response', done))
    request.write(sized(LIMIT + 1))
    expect((await answered).statusCode).toBe(413)
    request.write(Buffer.alloc(32_000_000))
    await new Promise((done) => setTimeout(done, 300))
    // What Node had already taken from the connection when it paused, and no more.
    expect(sockets[0]?.bytesRead).toBeLessThan(2_000_000)
    request.destroy()
    server.close()
    server.closeAllConnections()
  })
})

describe('a handler that throws', () => {
  const lines: string[] = []
  let thrown = new Error('the disk is full')
  let server: Server
  let origin = ''

  beforeAll(async () => {
    const failing = Object.keys(INSTANCE_ROUTES).map(
      (name) =>
        [
          name,
          () => {
            // One route refuses its promise and the rest throw, so that both are caught.
            if (name === 'writeBlocks') return Promise.reject(thrown)
            throw thrown
          },
        ] as const,
    )
    const handlers = Object.assign({} as Handlers, Object.fromEntries(failing))
    server = createServer(makeRequestHandler(handlers, () => null, { requestBytes: LIMIT, log: (line) => void lines.push(line) }))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => {
    server.close()
    server.closeAllConnections()
  })

  const write = () => fetch(`${origin}/v1/blocks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"secret":"a private line"}' })

  it('answers `internal`, and logs the route and the reason with no part of the body', async () => {
    for (const answered of [write(), fetch(`${origin}/health`)]) expect(await refusal(answered)).toEqual([500, 'internal'])
    await vi.waitFor(() => {
      expect(lines).toHaveLength(4)
    })
    expect(lines).toContain('writeBlocks failed: the disk is full')
    expect(lines).toContain('health failed: the disk is full')
    expect(lines.join('\n')).not.toContain('private')
    expect(lines.join('\n')).not.toContain('secret')
    expect(lines).toContainEqual(expect.stringMatching(/^POST writeBlocks 500 \d+ ms$/))
  })

  it('answers `unavailable` when SQLite was busy', async () => {
    thrown = Object.assign(new Error('database is locked'), { errcode: 5 })
    expect(await refusal(write())).toEqual([503, 'unavailable'])
  })
})

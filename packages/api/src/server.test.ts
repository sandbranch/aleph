// One whole pass through a running instance with the real client (the N3 plan's sections 4.4
// to 4.8), and what the server holds itself: its timeout, its port and its end.

import type { Server } from 'node:http'
import { signHandleRelease } from '@aleph/identity'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { blockOf, claimOf, tombstoneOf } from './test-support/documents.js'
import { day, DOMAIN, startTestInstance } from './test-support/instance.js'
import { ana, anaDesktop, anaLaptop, removalOf } from './test-support/parties.js'

const servers = vi.hoisted(() => [] as Server[])
vi.mock(import('node:http'), async (original) => {
  const http = await original()
  const createServer = ((...args: Parameters<typeof http.createServer>) => {
    const server = http.createServer(...args)
    servers.push(server)
    return server
  }) as typeof http.createServer
  return { ...http, createServer }
})

let instance: Awaited<ReturnType<typeof startTestInstance>>

beforeAll(async () => {
  instance = await startTestInstance()
})
afterAll(() => instance.close())

/** The value of a call that succeeds. */
async function value<T>(answered: Promise<{ ok: true; value: T } | { ok: false; code: string }>): Promise<T> {
  const answer = await answered
  if (!answer.ok) throw new Error(`refused: ${answer.code}`)
  return answer.value
}

const author = ana.key
const node = blockOf('node', { children: ['row-a', 'row-b'] })
const rowA = blockOf('row-a', { content: 'Poetry' })
const rowB = blockOf('row-b', { content: 'Travel', by: anaLaptop })

describe('a whole pass through an instance', () => {
  it('claims a name, publishes, reads, unpublishes, removes a computer and leaves', async () => {
    const { client } = instance
    expect(await value(client.claimHandle({ params: { name: 'ana' }, body: claimOf('ana') }))).toEqual({ result: 'claimed', name: 'ana', author })
    expect(await value(client.wellKnown({ query: { name: 'ana' } }))).toEqual({ names: { ana: author } })
    expect(await value(client.resolveHandle({ params: { name: 'ana' } }))).toMatchObject({ author, domain: DOMAIN, current: 'ana' })
    expect(await value(client.instance({}))).toMatchObject({ protocol: 1, domain: DOMAIN, registration: 'listed', source: 'https://example.org/source' })

    expect(await value(client.writeBlocks({ body: { publish: [node, rowA, rowB] } }))).toEqual({ published: ['stored', 'stored', 'stored'], unpublished: [] })
    expect(await value(client.readBlock({ params: { author, id: 'node' } }))).toEqual(node)
    expect(await value(client.readTree({ params: { author, id: 'node' } }))).toEqual({ blocks: [node, rowA, rowB], truncated: false })
    expect(await value(client.readTree({ params: { author, id: 'node' }, query: { limit: '2' } }))).toEqual({ blocks: [node, rowA], truncated: true })
    const listed = await value(client.listBlocks({ params: { author } }))
    expect(listed.blocks.map((block) => block.id)).toEqual(['node', 'row-a', 'row-b'])
    const fromLaptop = await value(client.listBlocks({ params: { author }, query: { device: anaLaptop.key, limit: '1' } }))
    expect(fromLaptop.blocks.map((block) => block.id)).toEqual(['row-b'])
    expect(await value(client.readAuthor({ params: { author } }))).toMatchObject({ name: 'ana', blocks: 3 })

    const tombstone = tombstoneOf('row-a', { at: day(14) })
    expect(await value(client.writeBlocks({ body: { unpublish: [tombstone] } }))).toEqual({ published: [], unpublished: ['unpublished'] })
    expect(await client.readBlock({ params: { author, id: 'row-a' } })).toMatchObject({ ok: false, code: 'unpublished', error: { tombstone } })

    const removal = removalOf(anaLaptop, day(15))
    const laptop = { person: author, device: anaLaptop.key }
    expect(await value(client.removeDevice({ params: laptop, body: removal }))).toEqual({ result: 'stored' })
    expect(await value(client.readRemoval({ params: laptop }))).toEqual(removal)
    expect(await value(client.readDevices({ params: { person: author } }))).toMatchObject({ removals: [removal] })
    expect(await client.readBlock({ params: { author, id: 'row-b' } })).toMatchObject({ ok: false, code: 'withheld', error: { removal } })
    expect(await value(client.readTree({ params: { author, id: 'node' } }))).toEqual({ blocks: [node], truncated: false })

    const release = signHandleRelease({ domain: DOMAIN, author, releasedAt: day(20) }, anaDesktop.seed, anaDesktop.proof)
    expect(await value(client.leave({ params: { author }, body: release }))).toEqual({ result: 'released', blocks_removed: 3 })
    expect(await client.readBlock({ params: { author, id: 'node' } })).toMatchObject({ ok: false, code: 'released', error: { release } })
    expect(await client.resolveHandle({ params: { name: 'ana' } })).toMatchObject({ ok: false, code: 'released' })
    expect(await value(client.apiDocument({}))).toMatchObject({ openapi: '3.1.0' })
  })

  it('reads the time from its clock', async () => {
    const { client } = instance
    instance.setClock(day(9))
    // A claim signed on the 10th is far ahead of a clock that shows the 9th.
    expect(await client.claimHandle({ params: { name: 'ana' }, body: claimOf('ana') })).toMatchObject({ code: 'ahead-of-clock' })
  })

  it('logs one line for each request, with no path or body in it', async () => {
    instance.lines.length = 0
    await instance.client.readAuthor({ params: { author } })
    await vi.waitFor(() => {
      expect(instance.lines).toEqual([expect.stringMatching(/^GET readAuthor 200 \d+ ms$/)])
    })
  })
})

describe('the server', () => {
  it('gives a sender 30 seconds for the whole of a request', () => {
    expect(servers[0]?.requestTimeout).toBe(30_000)
  })

  it('says why when its port is taken, and stops answering once closed', async () => {
    const other = await startTestInstance()
    const port = new URL(other.origin).port
    await expect(startTestInstance({ PORT: port })).rejects.toThrow('EADDRINUSE')
    await other.close()
    await expect(fetch(`${other.origin}/health`)).rejects.toThrow('fetch failed')
  })
})

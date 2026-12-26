// Node's HTTP server on one side and the route table on the other: a request is matched,
// held to the route's shapes and to the largest body, handed to the route's handler, and its
// answer written. What a route does is its handler's to say.

import type { IncomingMessage, ServerResponse } from 'node:http'
import { INSTANCE_ROUTES, type RouteName, type RouteSpec } from '@aleph/shared/instance-api'
import type { Handlers } from '../routers/index.js'
import { accept, type ServiceResult } from '../services/result.js'
import { readJsonBody } from './body.js'
import { sendBytes, sendError, sendHtml, sendJson, sendPreflight, type PageAnswer } from './respond.js'

/** The pages a browser gets, by path, or null where there is none. */
export type Pages = (path: string) => PageAnswer | null

interface Options {
  /** The largest request body, in bytes. */
  requestBytes: number
  log: (line: string) => void
}

const ROUTES = Object.entries(INSTANCE_ROUTES).map(([name, spec]) => {
  const route: RouteSpec = spec
  return { name: name as RouteName, route, segments: route.path.split('/') }
})

type Matched = (typeof ROUTES)[number] & { params: Record<string, string> }

/** A request held to a route, with its query. */
type Asked = Matched & { query: Record<string, string> }

const isName = (segment: string): boolean => segment.startsWith('{')

/** The path's names, each decoded once, when `asked` has the shape of `segments`. A badly encoded name is left as it came, for the route's schema to refuse. */
function paramsOf(segments: readonly string[], asked: readonly string[]): Record<string, string> | null {
  const fits = segments.length === asked.length && segments.every((segment, at) => (isName(segment) ? asked[at] !== '' : segment === asked[at]))
  if (!fits) return null
  return Object.fromEntries(segments.flatMap((segment, at) => (isName(segment) ? [[segment.slice(1, -1), decoded(asked[at] ?? '')] as const] : [])))
}

export function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    // why: a lone `%` is the sender's mistake, and no name a schema takes holds one, so it answers `malformed`.
    return segment
  }
}

/** The routes at `path`, whatever their method. */
function routesAt(path: string): Matched[] {
  const asked = path.split('/')
  return ROUTES.flatMap((entry) => {
    const params = paramsOf(entry.segments, asked)
    return params === null ? [] : [{ ...entry, params }]
  })
}

/** What an `allow` header lists for an address these routes answer. */
function allowed(routes: readonly Matched[]): string {
  const methods = routes.flatMap(({ route }) => (route.method === 'GET' ? ['GET', 'HEAD'] : [route.method]))
  return [...new Set([...methods, 'OPTIONS'])].join(', ')
}

/** The body of a request that writes. Every route that takes one is signed, so `@aleph/identity` judges it (D25). */
function bodyOf(request: IncomingMessage, route: RouteSpec, limit: number): Promise<ServiceResult<unknown>> {
  return route.method === 'GET' ? Promise.resolve(accept(undefined)) : readJsonBody(request, limit)
}

/** Holds a request to its route and calls its handler. */
async function answer(request: IncomingMessage, response: ServerResponse, asked: Asked, handlers: Handlers, limit: number): Promise<void> {
  const { name, route, params, query } = asked
  if (route.params?.safeParse(params).success === false || route.query?.safeParse(query).success === false) {
    sendError(response, { code: 'malformed' })
    return
  }
  const body = await bodyOf(request, route, limit)
  if (!body.ok) {
    sendError(response, body.error)
    return
  }
  const result = await handlers[name]({ params, query, body: body.value })
  if (!result.ok) sendError(response, result.error)
  else if (result.value instanceof Uint8Array) sendBytes(response, result.value)
  else sendJson(response, result.value)
}

/** SQLite's "busy": another connection holds the file, and asking again later can work. */
const isBusy = (error: unknown): boolean => (error as { errcode?: unknown } | null)?.errcode === 5

/** The request listener of an instance: `handlers` answer the routes of the table, and `pages` the paths a browser asks. */
export function makeRequestHandler(handlers: Handlers, pages: Pages, options: Options) {
  /** Answers one request, and tells which route it was for the log. */
  async function serve(request: IncomingMessage, response: ServerResponse, name: { route: string }): Promise<void> {
    if (request.method === 'OPTIONS') {
      sendPreflight(response)
      return
    }
    const url = request.url ?? '/'
    const mark = url.indexOf('?')
    const path = mark === -1 ? url : url.slice(0, mark)
    const method = request.method === 'HEAD' ? 'GET' : request.method
    if (path.startsWith('/@') || path === '/assets/page.css') {
      name.route = 'page'
      const page = method === 'GET' ? pages(path) : null
      if (page === null) sendError(response, { code: 'not-found' })
      else sendHtml(response, page)
      return
    }
    const routes = routesAt(path)
    const matched = routes.find(({ route }) => route.method === method)
    if (matched === undefined) {
      if (routes.length === 0) sendError(response, { code: 'not-found' })
      else sendError(response, { code: 'method-not-allowed' }, { allow: allowed(routes) })
      return
    }
    name.route = matched.name
    const query = Object.fromEntries(new URLSearchParams(mark === -1 ? '' : url.slice(mark + 1)))
    await answer(request, response, { ...matched, query }, handlers, options.requestBytes)
  }

  /** Answers a request whose handler threw, and keeps the reason for the operator. */
  function fail(response: ServerResponse, route: string, error: unknown): void {
    options.log(`${route} failed: ${error instanceof Error ? error.message : String(error)}`)
    if (response.headersSent) response.destroy()
    else sendError(response, { code: isBusy(error) ? 'unavailable' : 'internal' })
  }

  return (request: IncomingMessage, response: ServerResponse): void => {
    const started = performance.now()
    const name = { route: '-' }
    void serve(request, response, name)
      .catch((error: unknown) => {
        fail(response, name.route, error)
      })
      .then(() => {
        options.log(`${request.method ?? '-'} ${name.route} ${response.statusCode} ${Math.round(performance.now() - started)} ms`)
      })
  }
}

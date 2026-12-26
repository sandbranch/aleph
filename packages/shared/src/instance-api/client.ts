// The client of the instance's API: one function for each route of the table, so a caller
// names a route and gets its typed answer. It checks shapes and never signatures, so a
// reader that shows a block runs `checkSignedBlock` of `@aleph/identity` first. It never
// retries.

import type { z } from 'zod'
import type { InstanceError, InstanceErrorCode } from '../types/instance.js'
import { INSTANCE_ROUTES, type COMMON_ERRORS, type RouteName, type RouteSpec } from './routes.js'
import { errorAnswer } from './schemas.js'

/** What a route's function takes: what the route declares, and a signal that gives the call up. */
type Input<R> = (R extends { params: z.ZodType<infer P> } ? { params: P } : object) &
  (R extends { query: z.ZodType<infer Q> } ? { query?: Q } : object) &
  (R extends { body: z.ZodType<infer B> } ? { body: B } : object) & { signal?: AbortSignal }

type Ok<R> = R extends { ok: { answer: z.ZodType<infer A> } } ? A : never

/** The route's own codes, those every route can answer, and the client's two. */
type Failure<R> = (R extends { errors: ReadonlyArray<infer C> } ? C : never) | (typeof COMMON_ERRORS)[number] | 'unreachable' | 'bad-answer'

/**
 * How a call ended. `code` is the instance's own, or `unreachable` when no answer arrived
 * (its `status` is then 0), or `bad-answer` when the answer doesn't fit the schema.
 * `error` is the instance's whole refusal, with the document that says why.
 */
export type RouteResult<R> = { ok: true; value: Ok<R> } | { ok: false; code: Failure<R>; message: string; status: number; error?: InstanceError }

/** One function for each route, under the route's name. */
export type InstanceClient = {
  [K in RouteName]: (input: Input<(typeof INSTANCE_ROUTES)[K]>) => Promise<RouteResult<(typeof INSTANCE_ROUTES)[K]>>
}

/** The input of any route, as the code below reads it. */
interface Sent {
  params?: Record<string, string>
  query?: Record<string, string | undefined>
  body?: unknown
  signal?: AbortSignal
}

/** A result before the table gives it the route's types. */
type Result =
  | { ok: true; value: unknown }
  | { ok: false; code: InstanceErrorCode | 'unreachable' | 'bad-answer'; message: string; status: number; error?: InstanceError }

/** The route's path with each parameter encoded once, and the members of the query that have a value. */
function urlOf(origin: string, route: RouteSpec, sent: Sent): string {
  const path = route.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(sent.params?.[name] ?? ''))
  const url = new URL(path, origin)
  for (const [name, value] of Object.entries(sent.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, value)
  }
  return url.href
}

function requestOf(route: RouteSpec, sent: Sent): RequestInit {
  const headers: Record<string, string> = { accept: 'application/json' }
  const init: RequestInit = { method: route.method, headers }
  if (sent.body !== undefined) {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(sent.body)
  }
  if (sent.signal !== undefined) init.signal = sent.signal
  return init
}

const badAnswer = (status: number): Result => ({
  ok: false,
  code: 'bad-answer',
  message: "The instance's answer doesn't have the documented shape.",
  status,
})

/** The value of `text`, or nothing when it isn't JSON, which no answer's schema accepts. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    // why: a proxy's page or a cut answer is no JSON, and the caller answers `bad-answer` for it.
    return undefined
  }
}

/** What the answer of `route` with this status and text says. */
function resultOf(route: RouteSpec, status: number, text: string): Result {
  const json = jsonOf(text)
  if (status === route.ok.status) {
    const answer = route.ok.answer.safeParse(json)
    return answer.success ? { ok: true, value: answer.data } : badAnswer(status)
  }
  const refusal = errorAnswer.safeParse(json)
  if (!refusal.success) return badAnswer(status)
  const { error } = refusal.data
  return { ok: false, code: error.code, message: error.message, status, error }
}

async function call(send: typeof fetch, origin: string, route: RouteSpec, sent: Sent): Promise<Result> {
  const url = urlOf(origin, route, sent)
  const init = requestOf(route, sent)
  let status: number
  let text: string
  try {
    const response = await send(url, init)
    status = response.status
    text = await response.text()
  } catch {
    // why: a refused connection, an answer cut half way and an aborted call all leave no answer, which the caller is told.
    return { ok: false, code: 'unreachable', message: "The instance couldn't be reached.", status: 0 }
  }
  return resultOf(route, status, text)
}

/** A client of the instance at `origin`, such as `https://aleph.example`. */
export function instanceClient(options: { origin: string; fetch?: typeof fetch }): InstanceClient {
  // Held in a name of its own, because a browser's `fetch` refuses to be called as a member.
  const send = options.fetch ?? fetch
  const calls = Object.entries<RouteSpec>(INSTANCE_ROUTES).map(([name, route]) => [name, (sent: Sent) => call(send, options.origin, route, sent)] as const)
  // One function was made for each route of the table, which the compiler can't follow through the entries.
  return Object.assign({} as InstanceClient, Object.fromEntries(calls))
}

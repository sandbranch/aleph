// Every answer the instance writes, so that the headers all of them carry are set in one place.

import type { ServerResponse } from 'node:http'
import type { InstanceError } from '@aleph/shared'
import { ERROR_MESSAGES, ERROR_STATUS } from '@aleph/shared/instance-api'

/** What a page answers a browser with. */
export interface PageAnswer {
  status: number
  headers: Record<string, string>
  body: string
}

/** On every answer: any site may read it, and a browser takes its type as told and tells no one where it came from. */
const EVERY_ANSWER = {
  'access-control-allow-origin': '*',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}

/** Writes an answer. A `HEAD` request gets the same headers, and Node leaves the body out. */
function send(response: ServerResponse, status: number, headers: Record<string, string>, body: string | Uint8Array): void {
  response.writeHead(status, { ...EVERY_ANSWER, ...headers, 'content-length': Buffer.byteLength(body) })
  response.end(body)
}

/** JSON that is already text. A successful read may be kept and asked about again, and nothing else is kept. */
function sendText(response: ServerResponse, status: number, body: string | Uint8Array): void {
  const read = status === 200 && (response.req.method === 'GET' || response.req.method === 'HEAD')
  send(response, status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': read ? 'no-cache' : 'no-store' }, body)
}

export function sendJson(response: ServerResponse, value: object): void {
  sendText(response, 200, JSON.stringify(value))
}

/** A stored document, served as the bytes that were verified. */
export function sendBytes(response: ServerResponse, bytes: Uint8Array): void {
  sendText(response, 200, bytes)
}

/** A refusal, with the status and the sentence of its code. */
export function sendError(response: ServerResponse, error: Omit<InstanceError, 'message'>, headers: Record<string, string> = {}): void {
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value)
  sendText(response, ERROR_STATUS[error.code], JSON.stringify({ error: { ...error, message: ERROR_MESSAGES[error.code] } }))
}

/** A page, or its stylesheet. As with JSON, only a successful answer may be kept, so that a rename or an unpublish is seen at once. */
export function sendHtml(response: ServerResponse, page: PageAnswer): void {
  const kept = page.status === 200 ? 'no-cache' : 'no-store'
  send(response, page.status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': kept, ...page.headers }, page.body)
}

/** The answer to a browser that asks before it sends a request from another site. */
export function sendPreflight(response: ServerResponse): void {
  response.writeHead(204, {
    ...EVERY_ANSWER,
    'cache-control': 'no-store',
    'access-control-allow-methods': 'GET, HEAD, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'content-type',
  })
  response.end()
}

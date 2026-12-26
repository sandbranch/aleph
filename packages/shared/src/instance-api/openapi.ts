// The public document of the instance's API, in OpenAPI 3.1, made from the schemas and the
// route table. The committed copy is docs/formats/instance-api.json, and the instance serves
// the same at `/v1/openapi.json`.

import { z } from 'zod'
import type { InstanceErrorCode } from '../types/instance.js'
import { ERROR_STATUS } from './errors.js'
import { COMMON_ERRORS, INSTANCE_ROUTES, type RouteSpec } from './routes.js'
import { apiSchemas, errorAnswer } from './schemas.js'

const DIALECT = { target: 'draft-2020-12' } as const

const componentPath = (id: string): string => `#/components/schemas/${id}`

/** Every registered schema, referring to the others by their place in the document. */
function components(): Record<string, unknown> {
  const { schemas } = z.toJSONSchema(apiSchemas, { ...DIALECT, uri: componentPath, metadata: apiSchemas })
  // The dialect and the id are the document's to say, once.
  return Object.fromEntries(
    Object.entries(schemas).map(([id, schema]) => [id, Object.fromEntries(Object.entries(schema).filter(([name]) => name !== '$schema' && name !== '$id'))]),
  )
}

/** A JSON body that is the component `schema` is registered as. */
function jsonContent(schema: z.ZodType): Record<string, unknown> {
  const id = apiSchemas.get(schema)?.id
  if (id === undefined) throw new Error("openApiDocument: a route's body or answer is not a registered schema.")
  return { 'application/json': { schema: { $ref: componentPath(id) } } }
}

/** One parameter for each member of a path's or a query's object. A path's are all required, and a query's none. */
function parameters(schema: z.ZodType | undefined, where: 'path' | 'query'): Array<Record<string, unknown>> {
  if (schema === undefined) return []
  const { properties = {} } = z.toJSONSchema(schema, DIALECT)
  return Object.entries(properties).map(([name, member]) => ({ name, in: where, required: where === 'path', schema: member }))
}

/** The success, and one response for each status the route can refuse with, naming its codes. */
function responses(route: RouteSpec): Record<string, unknown> {
  const byStatus = new Map<number, InstanceErrorCode[]>()
  for (const code of new Set<InstanceErrorCode>([...COMMON_ERRORS, ...route.errors])) {
    const status = ERROR_STATUS[code]
    byStatus.set(status, [...(byStatus.get(status) ?? []), code])
  }
  const refusals = [...byStatus].map(([status, codes]): [string, unknown] => [
    String(status),
    { description: `Refused, with one of these codes: ${codes.map((code) => `\`${code}\``).join(', ')}.`, content: jsonContent(errorAnswer) },
  ])
  return {
    [route.ok.status]: { description: 'Done.', content: jsonContent(route.ok.answer) },
    ...Object.fromEntries(refusals),
  }
}

function operation(name: string, route: RouteSpec): Record<string, unknown> {
  const taken = [...parameters(route.params, 'path'), ...parameters(route.query, 'query')]
  return {
    operationId: name,
    summary: route.summary,
    ...(taken.length === 0 ? {} : { parameters: taken }),
    ...(route.body === undefined ? {} : { requestBody: { required: true, content: jsonContent(route.body) } }),
    responses: responses(route),
  }
}

/** The whole document. The same every time, so the committed copy can be held to it. */
export function openApiDocument(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const [name, route] of Object.entries<RouteSpec>(INSTANCE_ROUTES)) {
    paths[route.path] = { ...paths[route.path], [route.method.toLowerCase()]: operation(name, route) }
  }
  return { openapi: '3.1.0', info: { title: 'Aleph instance API', version: '1' }, paths, components: { schemas: components() } }
}

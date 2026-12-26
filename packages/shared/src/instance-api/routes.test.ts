import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ERROR_STATUS } from './errors.js'
import { COMMON_ERRORS, INSTANCE_ROUTES, type RouteSpec } from './routes.js'

const routes = Object.entries<RouteSpec>(INSTANCE_ROUTES)

const membersOf = (schema: z.ZodType | undefined): string[] => (schema === undefined ? [] : Object.keys(z.toJSONSchema(schema).properties ?? {}))

describe('the route table', () => {
  it('holds fifteen routes', () => {
    expect(routes).toHaveLength(15)
  })

  it.each(routes)('%s: its path starts with / and names exactly its parameters', (_name, route) => {
    expect(route.path.startsWith('/')).toBe(true)
    const named = [...route.path.matchAll(/\{([^}]*)\}/g)].map((found) => found[1])
    expect(named.toSorted()).toEqual(membersOf(route.params).toSorted())
  })

  it('shares no method and path between two routes', () => {
    const addresses = routes.map(([, route]) => `${route.method} ${route.path}`)
    expect(new Set(addresses).size).toBe(addresses.length)
  })

  it.each(routes)('%s: every code it lists has a status, and none is one every route answers', (_name, route) => {
    for (const code of route.errors) expect(ERROR_STATUS).toHaveProperty(code)
    expect(route.errors.filter((code) => (COMMON_ERRORS as readonly string[]).includes(code))).toEqual([])
    expect(new Set(route.errors).size).toBe(route.errors.length)
  })

  it.each(routes.filter(([, route]) => route.signed))('%s: a signed route takes a body', (_name, route) => {
    expect(route.body).toBeDefined()
  })
})

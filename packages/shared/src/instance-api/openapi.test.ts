import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openApiDocument } from './openapi.js'
import { INSTANCE_ROUTES } from './routes.js'

const COMMITTED = path.resolve(import.meta.dirname, '../../../../docs/formats/instance-api.json')

if (process.env['ALEPH_WRITE_FIXTURES'] === '1') writeFileSync(COMMITTED, `${JSON.stringify(openApiDocument(), null, 2)}\n`)

interface Document {
  openapi: string
  paths: Record<string, Record<string, { operationId: string }>>
  components: { schemas: Record<string, Record<string, unknown>> }
}

// Read back from its text, which is how every other program meets it.
const asText = JSON.stringify(openApiDocument())
const made = JSON.parse(asText) as Document

/** Every `$ref` anywhere inside `value`. */
function refsIn(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([name, member]) => (name === '$ref' ? [String(member)] : refsIn(member)))
}

describe('the public document', () => {
  it('is committed as the code makes it', () => {
    expect(JSON.parse(readFileSync(COMMITTED, 'utf8'))).toEqual(openApiDocument())
  })

  it('is OpenAPI 3.1 with one operation for each route', () => {
    expect(made.openapi).toBe('3.1.0')
    const operations = Object.values(made.paths).flatMap((methods) => Object.values(methods).map((operation) => operation.operationId))
    expect(operations.toSorted()).toEqual(Object.keys(INSTANCE_ROUTES).toSorted())
  })

  it('refers only to components it holds', () => {
    const refs = refsIn(made)
    expect(refs.length).toBeGreaterThan(0)
    const missing = refs.filter((ref) => !Object.hasOwn(made.components.schemas, ref.replace('#/components/schemas/', '')))
    expect(missing).toEqual([])
  })

  it('leaves the dialect and the id out of every component', () => {
    const held = Object.entries(made.components.schemas).filter(([, schema]) => '$schema' in schema || '$id' in schema)
    expect(held.map(([id]) => id)).toEqual([])
  })
})

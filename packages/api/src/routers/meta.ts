// The routes about the instance itself, and the well-known answer of a name.

import { INSTANCE_PROTOCOL } from '@aleph/shared'
import { openApiDocument } from '@aleph/shared/instance-api'
import type { InstanceConfig } from '../config.js'
import { accept } from '../services/result.js'
import type { RouteRequest, Services } from './types.js'

export function metaHandlers({ names }: Services, { settings, sourceUrl }: InstanceConfig) {
  // Worked out once: it is the same for every request.
  const document = openApiDocument()
  return {
    health: () => accept({ ok: true }),
    instance: () => {
      const { domain, registration, limits } = settings
      return accept({ protocol: INSTANCE_PROTOCOL, domain, registration, limits, source: sourceUrl })
    },
    apiDocument: () => accept(document),
    wellKnown: ({ query }: RouteRequest) => names.wellKnown(query['name']),
  }
}

// One handler for each route of the table. A handler calls a service and shapes its answer,
// and does nothing else.

import type { RouteName } from '@aleph/shared/instance-api'
import type { InstanceConfig } from '../config.js'
import type { ServiceResult } from '../services/result.js'
import { blockHandlers } from './blocks.js'
import { handleHandlers } from './handles.js'
import { metaHandlers } from './meta.js'
import { peopleHandlers } from './people.js'
import type { RouteRequest, Services } from './types.js'

type Answer = ServiceResult<object | Uint8Array>

/** One function for each route, so that a route with none fails the typecheck. */
export type Handlers = Record<RouteName, (request: RouteRequest) => Answer | Promise<Answer>>

export function makeHandlers(services: Services, config: InstanceConfig): Handlers {
  return {
    ...metaHandlers(services, config),
    ...handleHandlers(services),
    ...blockHandlers(services),
    ...peopleHandlers(services),
  }
}

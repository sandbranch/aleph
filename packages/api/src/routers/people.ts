// The routes of a person's devices and their removals.

import type { RouteRequest, Services } from './types.js'

/** The names of a removal's path. */
type DeviceAddress = Record<'person' | 'device', string>

export function peopleHandlers({ signers, clock }: Services) {
  return {
    readDevices: ({ params }: RouteRequest) => signers.devicesOf((params as Record<'person', string>).person),
    readRemoval: ({ params }: RouteRequest) => signers.removalOf(params as DeviceAddress),
    removeDevice: ({ params, body }: RouteRequest) => signers.storeRemoval(params as DeviceAddress, body, clock()),
  }
}

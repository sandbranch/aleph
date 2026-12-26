// What an instance's operator chose, as the services read it.

import type { InstanceInfo, InstanceLimits, PublicKeyHex } from '@aleph/shared'

export interface InstanceSettings {
  /** The host people reach the instance at, which every claim and release must name. */
  domain: string
  /** `listed` gives a first name only to a key of `registrationKeys`, and `open` to any key. */
  registration: InstanceInfo['registration']
  registrationKeys: readonly PublicKeyHex[]
  /** Names nobody may claim. */
  reservedNames: readonly string[]
  limits: InstanceLimits
}

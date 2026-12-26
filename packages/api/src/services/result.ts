// What every service answers: the value, or the code the instance refuses with and the
// document that lets a reader verify why. The adapter adds the code's status and message.

import type { InstanceError, InstanceErrorCode } from '@aleph/shared'

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: Omit<InstanceError, 'message'> }

export const accept = <T>(value: T): ServiceResult<T> => ({ ok: true, value })

export const refuse = (code: InstanceErrorCode, extra: Omit<InstanceError, 'code' | 'message'> = {}): ServiceResult<never> => ({
  ok: false,
  error: { code, ...extra },
})

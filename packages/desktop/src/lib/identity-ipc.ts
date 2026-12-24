// The identity service's calls, as the window makes them (docs/plans/n1-identity.md,
// 4.5): one wrapper a channel, over the bridge's method of the same name. The
// answers are results with a reason, never thrown errors, so a caller reads
// `ok` and goes on. `services/identity-service.ts` keeps the view and calls these.

import type { IdentityResult, IdentityView } from '@aleph/shared'

export const identityState = (): Promise<IdentityView> => window.aleph.identityState()
export const identityUnlock = (passphrase: string): Promise<IdentityResult> => window.aleph.identityUnlock(passphrase)
export const identityCreate = (passphrase: string | null): Promise<IdentityResult<{ words: string[] }>> => window.aleph.identityCreate(passphrase)
export const identitySheet = (): Promise<IdentityResult<{ words: string[] }>> => window.aleph.identitySheet()
export const identityChallenge = (): Promise<IdentityResult<{ ask: number[] }>> => window.aleph.identityChallenge()
export const identityConfirmSheet = (answers: string[]): Promise<IdentityResult> => window.aleph.identityConfirmSheet(answers)
export const identityRecover = (text: string, passphrase: string | null, other: boolean): Promise<IdentityResult> =>
  window.aleph.identityRecover(text, passphrase, other)
export const identityAsk = (): Promise<IdentityResult> => window.aleph.identityAsk()
export const identityCancelAsk = (): Promise<IdentityResult> => window.aleph.identityCancelAsk()
export const identityApprove = (words: string[]): Promise<IdentityResult<{ name: string }>> => window.aleph.identityApprove(words)
export const identityRemove = (device: string): Promise<IdentityResult> => window.aleph.identityRemove(device)
export const identityRejoin = (): Promise<IdentityResult> => window.aleph.identityRejoin()
export const identityForgetKey = (): Promise<IdentityResult> => window.aleph.identityForgetKey()
export const onIdentityChanged = (callback: () => void): (() => void) => window.aleph.onIdentityChanged(callback)

import { inspect } from 'node:util'

const HIDDEN = '[secret]'

/**
 * A holder for bytes that must never reach a log, a file or a screen by accident.
 * String conversion, JSON and Node's inspect all answer `[secret]`, so a seed that is
 * logged, templated or serialized shows nothing. The holder takes the array itself
 * (no copy), so `wipe()` zeroes the caller's bytes as well.
 */
export class Secret {
  readonly #bytes: Uint8Array
  #wiped = false

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
  }

  /** Runs `fn` with the bytes. The bytes are not to be kept or copied past the call. */
  use<T>(fn: (bytes: Uint8Array) => T): T {
    if (this.#wiped) throw new Error('This secret was wiped.')
    return fn(this.#bytes)
  }

  /** Zeroes the bytes. A later `use` throws. */
  wipe(): void {
    this.#bytes.fill(0)
    this.#wiped = true
  }

  toString(): string {
    return HIDDEN
  }

  toJSON(): string {
    return HIDDEN
  }

  [inspect.custom](): string {
    return HIDDEN
  }
}

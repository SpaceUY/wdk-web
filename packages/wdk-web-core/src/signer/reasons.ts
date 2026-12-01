import type { RejectedCode } from '../protocol/index.js'
import type { ErrorKind } from './ui-port.js'

// reason goes to the host and stays English; kind and text only pick the screen.
export type Failure = {
  code: RejectedCode
  reason: string
  kind: ErrorKind
  text?: string
}

const KIND_BY_CODE: Partial<Record<RejectedCode, ErrorKind>> = {
  'denied-by-policy': 'denied',
  'wrong-wallet': 'wrong-wallet',
  unsupported: 'unsupported',
}

export const CANCELLED_REASON = 'cancelled by the user'
export const CONFIRM_TIMEOUT_REASON = 'confirmation timed out'
export const PRESEND_TIMEOUT_REASON = 'request timed out'
export const GENERIC_REASON = 'something went wrong, try again'
export const WRONG_WALLET_REASON = 'this passkey does not open this wallet'

// A failure the flows raise on purpose. Its reason is always a fixed string.
export class SignerFailure extends Error {
  readonly code: RejectedCode
  readonly reason: string
  readonly text: string | undefined

  constructor(code: RejectedCode, reason: string, text?: string) {
    super(reason)
    this.name = 'SignerFailure'
    this.code = code
    this.reason = reason
    this.text = text
  }
}

// The passkey and backup packages own their error classes and core must not
// depend on all of them, so a thrown value is recognised by the name its class
// sets and by its `code`. Only those two fields are read, never the message.
function named(error: unknown, name: string): { code: unknown } | null {
  if (!(error instanceof Error) || error.name !== name) return null
  return { code: (error as { code?: unknown }).code }
}

// Maps any thrown value to a code and a fixed reason. Never reads error.message:
// adapter errors can carry provider URLs, tokens or other secrets.
export function toFailure(error: unknown): Failure {
  if (error instanceof SignerFailure) {
    return {
      code: error.code,
      reason: error.reason,
      kind: KIND_BY_CODE[error.code] ?? 'generic',
      ...(error.text !== undefined && { text: error.text }),
    }
  }
  const passkey = named(error, 'PasskeyError')
  if (passkey) {
    if (passkey.code === 'cancelled') {
      return { code: 'cancelled', reason: CANCELLED_REASON, kind: 'generic' }
    }
    if (passkey.code === 'no-prf' || passkey.code === 'unsupported') {
      return {
        code: 'unsupported',
        reason: 'this browser cannot protect a wallet with a passkey',
        kind: 'unsupported',
      }
    }
    return { code: 'failed', reason: GENERIC_REASON, kind: 'generic' }
  }
  if (named(error, 'WrongPasskeyError')) {
    return {
      code: 'wrong-wallet',
      reason: WRONG_WALLET_REASON,
      kind: 'wrong-wallet',
    }
  }
  if (named(error, 'SeedUnavailableError')) {
    return {
      code: 'seed-unavailable',
      reason: 'the encrypted seed is not available',
      kind: 'no-backup',
    }
  }
  const download = named(error, 'SeedDownloadError')
  if (download) {
    if (download.code === 'unauthorized') {
      return {
        code: 'failed',
        reason: 'session expired, sign in again',
        kind: 'session-expired',
      }
    }
    if (download.code === 'not-found') {
      return {
        code: 'failed',
        reason: 'no wallet backup found',
        kind: 'no-backup',
      }
    }
    return { code: 'failed', reason: GENERIC_REASON, kind: 'generic' }
  }
  return { code: 'failed', reason: GENERIC_REASON, kind: 'generic' }
}

// For work after a terminal message was posted or that must not fail a request.
export function ignoreErrors(fn: () => void): void {
  try {
    fn()
  } catch {
    // A broken UI or cache must not change the outcome of the request.
  }
}

export async function ignoreErrorsAsync(
  fn: () => Promise<void>
): Promise<void> {
  try {
    await fn()
  } catch {
    // Same as ignoreErrors.
  }
}

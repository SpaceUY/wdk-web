export type WdkWebErrorCode =
  | 'unsupported'
  | 'rejected'
  | 'denied'
  | 'wrong-wallet'
  | 'seed-unavailable'
  | 'invalid-request'
  | 'popup-blocked'
  | 'closed'
  | 'timeout'
  | 'failed'

export class WdkWebError extends Error {
  readonly code: WdkWebErrorCode

  constructor(code: WdkWebErrorCode, message: string) {
    super(message)
    this.name = 'WdkWebError'
    this.code = code
  }
}

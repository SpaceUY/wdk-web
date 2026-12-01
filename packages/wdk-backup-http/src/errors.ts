// ported from REF/packages/wdk-backup-passkey/src/download.ts (error mapping)
export type SeedDownloadErrorCode =
  | 'unauthorized'
  | 'not-found'
  | 'network'
  | 'invalid-response'
  | 'timeout'

const ERROR_MESSAGES: Record<SeedDownloadErrorCode, string> = {
  unauthorized: 'The seed backup request was not authorized.',
  'not-found': 'No encrypted seed was found.',
  network: 'The seed backup request could not reach the server.',
  'invalid-response': 'The seed backup request returned an invalid response.',
  timeout: 'The seed backup request timed out.',
}

export class SeedDownloadError extends Error {
  readonly code: SeedDownloadErrorCode

  constructor(code: SeedDownloadErrorCode) {
    super(ERROR_MESSAGES[code])
    this.name = 'SeedDownloadError'
    this.code = code
  }
}

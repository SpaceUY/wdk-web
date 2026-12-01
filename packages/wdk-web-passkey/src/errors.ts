export class WrongPasskeyError extends Error {
  readonly code = 'wrong-passkey'

  constructor() {
    super('The passkey does not open this encrypted seed')
    this.name = 'WrongPasskeyError'
  }
}

export class InvalidSeedFormatError extends Error {
  readonly code = 'invalid-seed-format'

  constructor(message = 'The encrypted seed has an invalid format') {
    super(message)
    this.name = 'InvalidSeedFormatError'
  }
}

export type PasskeyErrorCode =
  | 'cancelled'
  | 'not-allowed'
  | 'already-exists'
  | 'no-prf'
  | 'unsupported'
  | 'unknown'

export class PasskeyError extends Error {
  readonly code: PasskeyErrorCode

  constructor(code: PasskeyErrorCode) {
    super(`Passkey operation failed: ${code}`)
    this.name = 'PasskeyError'
    this.code = code
  }
}

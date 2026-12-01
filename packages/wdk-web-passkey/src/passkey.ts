// Passkey + PRF. The PRF output is never stored: seed-format.ts turns it into the key that
// encrypts and decrypts the seed.
// For a native app to use the same passkey, the rp id's domain must list the app in
// /.well-known/apple-app-site-association (iOS) or assetlinks.json (Android).
import { PasskeyError } from './errors.js'

export type SupportReport =
  | { supported: true }
  | {
      supported: false
      reason:
        | 'no-webauthn'
        | 'insecure-context'
        | 'no-platform-authenticator'
        | 'no-prf'
    }

type PrfClientResults = {
  enabled?: boolean
  results?: { first?: BufferSource }
}

type CapabilitiesApi = {
  getClientCapabilities?: () => Promise<Record<string, boolean>>
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length))
}

function mapDomError(error: unknown): PasskeyError {
  if (error instanceof PasskeyError) return error
  // Read the name from any object: a DOMException is not an Error in every environment.
  const name =
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    typeof error.name === 'string'
      ? error.name
      : ''
  if (name === 'NotAllowedError') return new PasskeyError('cancelled')
  if (name === 'InvalidStateError') return new PasskeyError('already-exists')
  if (name === 'SecurityError') return new PasskeyError('not-allowed')
  return new PasskeyError('unknown')
}

function credentialsContainer(): CredentialsContainer {
  const container =
    typeof navigator === 'undefined' ? undefined : navigator.credentials
  if (!container) throw new PasskeyError('unsupported')
  return container
}

function readPrf(
  credential: PublicKeyCredential
): PrfClientResults | undefined {
  const results = credential.getClientExtensionResults() as {
    prf?: PrfClientResults
  }
  return results.prf
}

/** Copies the browser's buffer so callers own (and may wipe) what they get. */
function toArrayBuffer(
  source: BufferSource | undefined
): ArrayBuffer | undefined {
  if (source === undefined) return undefined
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(
      source.buffer,
      source.byteOffset,
      source.byteLength
    ).slice().buffer
  }
  return new Uint8Array(source).slice().buffer
}

export async function detectPasskeySupport(): Promise<SupportReport> {
  if (typeof isSecureContext === 'undefined' || !isSecureContext) {
    return { supported: false, reason: 'insecure-context' }
  }
  if (typeof PublicKeyCredential === 'undefined') {
    return { supported: false, reason: 'no-webauthn' }
  }
  try {
    const platformAvailable =
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
    if (!platformAvailable)
      return { supported: false, reason: 'no-platform-authenticator' }
  } catch {
    return { supported: false, reason: 'no-platform-authenticator' }
  }
  const capabilities = await (PublicKeyCredential as unknown as CapabilitiesApi)
    .getClientCapabilities?.()
    .catch(() => undefined)
  if (capabilities?.['extension:prf'] === false)
    return { supported: false, reason: 'no-prf' }
  return { supported: true }
}

/**
 * `salt`: the PRF input (prfSalt). `rpName`: the app name the OS shows next to the passkey.
 * Safari returns the PRF output at creation; Chrome only on a later get(), so
 * `prfOutputAtCreate` may be missing.
 */
export async function createPasskey(input: {
  rpId: string
  rpName: string
  label: string
  salt: BufferSource
}): Promise<{ prfOutputAtCreate?: ArrayBuffer }> {
  const credentials = credentialsContainer()
  let credential: Credential | null
  try {
    credential = await credentials.create({
      publicKey: {
        rp: { id: input.rpId, name: input.rpName },
        user: {
          id: randomBytes(16),
          name: input.label,
          displayName: input.label,
        },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          residentKey: 'required',
          userVerification: 'required',
        },
        extensions: { prf: { eval: { first: input.salt } } },
      },
    })
  } catch (error) {
    throw mapDomError(error)
  }
  if (!credential) throw new PasskeyError('unknown')
  const prf = readPrf(credential as PublicKeyCredential)
  if (prf?.enabled === false) throw new PasskeyError('no-prf')
  const prfOutputAtCreate = toArrayBuffer(prf?.results?.first)
  return prfOutputAtCreate ? { prfOutputAtCreate } : {}
}

/** Discoverable unlock: the user picks their passkey; nothing about it is stored here. */
export async function getPrfOutput(input: {
  rpId: string
  salt: BufferSource
}): Promise<ArrayBuffer> {
  const credentials = credentialsContainer()
  let credential: Credential | null
  try {
    credential = await credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId: input.rpId,
        userVerification: 'required',
        extensions: { prf: { eval: { first: input.salt } } },
      },
    })
  } catch (error) {
    throw mapDomError(error)
  }
  if (!credential) throw new PasskeyError('unknown')
  const output = toArrayBuffer(
    readPrf(credential as PublicKeyCredential)?.results?.first
  )
  if (!output) throw new PasskeyError('no-prf')
  return output
}

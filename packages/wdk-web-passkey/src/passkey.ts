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

const PRF_OUTPUT_LENGTH = 32

/** The bytes of a buffer or view, or undefined when they cannot be read (e.g. a detached buffer). */
function viewOf(source: BufferSource): Uint8Array | undefined {
  try {
    return ArrayBuffer.isView(source)
      ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8Array(source)
  } catch {
    return undefined
  }
}

/** Copies a non-secret browser buffer (the credential id) so callers own what they get. */
function copyOf(source: BufferSource | undefined): ArrayBuffer | undefined {
  if (source === undefined) return undefined
  return viewOf(source)?.slice().buffer
}

/**
 * Takes the PRF output out of the browser's extension results: copies it, then zeroes the
 * browser's bytes so the only live copy is the caller's. A detached or read-only source cannot
 * make this throw. A copy that is not 32 bytes is wiped and counts as absent.
 */
function takePrfOutput(
  source: BufferSource | undefined
): ArrayBuffer | undefined {
  if (source === undefined) return undefined
  const view = viewOf(source)
  if (!view) return undefined
  const copy = view.slice()
  try {
    view.fill(0)
  } catch {
    // Read-only or detached source: nothing more can be wiped here.
  }
  if (copy.byteLength !== PRF_OUTPUT_LENGTH) {
    copy.fill(0)
    return undefined
  }
  return copy.buffer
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

type SignalApi = {
  signalUnknownCredential?: (options: {
    rpId: string
    credentialId: string
  }) => Promise<void>
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * Tells the passkey provider that a passkey this app just made is not wanted: it has no wallet
 * behind it (its provider could not give a PRF output, or a later step failed), so it would only
 * sit in the user's list. Uses the WebAuthn Signal API (`signalUnknownCredential`), which most
 * providers act on by removing the credential; browsers without it do nothing. Best effort: it
 * never throws, and a provider that ignores it leaves the passkey for the user to remove.
 *
 * Only call it for a passkey created in this same operation, before any seed was returned: a
 * passkey that protects a wallet must never be signalled away.
 */
export async function discardPasskey(input: {
  rpId: string
  credentialId: ArrayBuffer
}): Promise<void> {
  try {
    const api = (
      typeof PublicKeyCredential === 'undefined' ? undefined : PublicKeyCredential
    ) as unknown as SignalApi | undefined
    await api?.signalUnknownCredential?.({
      rpId: input.rpId,
      credentialId: toBase64Url(new Uint8Array(input.credentialId)),
    })
  } catch {
    // Nothing more can be done: the user can remove the passkey in their provider.
  }
}

/**
 * `salt`: the PRF input (prfSalt). `rpName`: the app name the OS shows next to the passkey.
 * Safari returns the PRF output at creation; Chrome only on a later get(), so
 * `prfOutputAtCreate` may be missing (also when it is not 32 bytes). `credentialId` lets that
 * later get() ask for this passkey only.
 */
export async function createPasskey(input: {
  rpId: string
  rpName: string
  label: string
  salt: BufferSource
}): Promise<{ prfOutputAtCreate?: ArrayBuffer; credentialId: ArrayBuffer }> {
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
  // Take (and wipe) the browser's PRF bytes first, so no early exit leaves them behind.
  const prf = readPrf(credential as PublicKeyCredential)
  const prfOutputAtCreate = takePrfOutput(prf?.results?.first)
  const credentialId = copyOf((credential as PublicKeyCredential).rawId)
  if (prf?.enabled === false || !credentialId || credentialId.byteLength === 0) {
    if (prfOutputAtCreate) new Uint8Array(prfOutputAtCreate).fill(0)
    // The provider already saved this passkey, and it can never protect a wallet.
    if (credentialId && credentialId.byteLength > 0) {
      await discardPasskey({ rpId: input.rpId, credentialId })
    }
    throw new PasskeyError(prf?.enabled === false ? 'no-prf' : 'unknown')
  }
  return prfOutputAtCreate
    ? { prfOutputAtCreate, credentialId }
    : { credentialId }
}

/**
 * Without `credentialId`: discoverable unlock, the user picks their passkey; nothing about it is
 * stored here. With `credentialId`: only that passkey is offered (the follow-up after creation).
 * Throws PasskeyError('no-prf') when the PRF output is missing or not 32 bytes.
 */
export async function getPrfOutput(input: {
  rpId: string
  salt: BufferSource
  credentialId?: ArrayBuffer
}): Promise<ArrayBuffer> {
  const credentials = credentialsContainer()
  let credential: Credential | null
  try {
    credential = await credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId: input.rpId,
        ...(input.credentialId === undefined
          ? {}
          : {
              allowCredentials: [
                { type: 'public-key', id: input.credentialId },
              ],
            }),
        userVerification: 'required',
        extensions: { prf: { eval: { first: input.salt } } },
      },
    })
  } catch (error) {
    throw mapDomError(error)
  }
  if (!credential) throw new PasskeyError('unknown')
  const output = takePrfOutput(
    readPrf(credential as PublicKeyCredential)?.results?.first
  )
  if (!output) throw new PasskeyError('no-prf')
  return output
}

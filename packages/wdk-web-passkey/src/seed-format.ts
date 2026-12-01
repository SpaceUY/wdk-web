// The seed is stored encrypted: the passkey's PRF output is the key that opens it.
//
// Format: "v1.<iv>.<ciphertext+tag>", base64url. AES-256-GCM, key = HKDF-SHA256(PRF output).
//   PRF input = sha256(prfLabel)   (prfLabel is also the AES-GCM additional data)
//   HKDF salt = hkdfSalt, HKDF info = hkdfInfo
// Never change the format values once users have wallets: their encrypted seeds would no longer open.
import { InvalidSeedFormatError, WrongPasskeyError } from './errors.js'

export type SeedFormat = {
  prfLabel: string
  hkdfSalt: string
  hkdfInfo: string
}

const VERSION = 'v1'
const IV_BYTES = 12
const PRF_BYTES = 32
const MAX_ENCRYPTED_LENGTH = 1024
const ENCRYPTED_PATTERN = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9._-]{1,62}$/

const encoder = new TextEncoder()

/**
 * Every value is derived from the integrator's namespace (e.g. "acme-wdk"):
 * prfLabel "<ns>-seed-v1", hkdfSalt "<ns>", hkdfInfo "<ns>-seed-wrap-v1".
 */
export function seedFormatFromNamespace(namespace: string): SeedFormat {
  const ns = namespace.trim()
  if (!NAMESPACE_PATTERN.test(ns)) {
    throw new InvalidSeedFormatError(
      'Invalid seed namespace: use 2-63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit'
    )
  }
  return {
    prfLabel: `${ns}-seed-v1`,
    hkdfSalt: ns,
    hkdfInfo: `${ns}-seed-wrap-v1`,
  }
}

function assertSeedFormat(format: SeedFormat): void {
  if (!format.prfLabel || !format.hkdfSalt || !format.hkdfInfo)
    throw new TypeError('Seed format values must not be empty')
}

/** The PRF input to send with every passkey create/get: SHA-256 of the format's prfLabel. */
export async function prfSalt(format: SeedFormat): Promise<ArrayBuffer> {
  assertSeedFormat(format)
  return crypto.subtle.digest('SHA-256', encoder.encode(format.prfLabel))
}

/** PRF output (32 bytes) → HKDF-SHA256 → AES-256-GCM key. Not extractable. */
async function seedKey(
  prfOutput: ArrayBuffer | Uint8Array,
  format: SeedFormat
): Promise<CryptoKey> {
  assertSeedFormat(format)
  if (prfOutput.byteLength !== PRF_BYTES)
    throw new TypeError('PRF output must be 32 bytes')
  const raw = new Uint8Array(prfOutput).slice()
  let ikm: CryptoKey
  try {
    ikm = await crypto.subtle.importKey('raw', raw, 'HKDF', false, [
      'deriveKey',
    ])
  } finally {
    raw.fill(0)
  }
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(format.hkdfSalt),
      info: encoder.encode(format.hkdfInfo),
    },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=')
  let binary: string
  try {
    binary = atob(padded)
  } catch {
    throw new InvalidSeedFormatError()
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** `iv` is for known-answer tests only: production always uses a fresh random IV. */
export async function encryptSeed(
  phrase: string,
  prfOutput: ArrayBuffer | Uint8Array,
  format: SeedFormat,
  iv?: Uint8Array
): Promise<string> {
  if (iv !== undefined && iv.byteLength !== IV_BYTES)
    throw new InvalidSeedFormatError()
  const key = await seedKey(prfOutput, format)
  const nonce = iv
    ? new Uint8Array(iv)
    : crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const plain = encoder.encode(phrase)
  try {
    const sealed = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: nonce,
        additionalData: encoder.encode(format.prfLabel),
      },
      key,
      plain
    )
    const encrypted = `${VERSION}.${toBase64Url(nonce)}.${toBase64Url(new Uint8Array(sealed))}`
    if (encrypted.length > MAX_ENCRYPTED_LENGTH)
      throw new InvalidSeedFormatError()
    return encrypted
  } finally {
    plain.fill(0)
  }
}

export async function decryptSeed(
  encryptedSeed: string,
  prfOutput: ArrayBuffer | Uint8Array,
  format: SeedFormat
): Promise<string> {
  if (
    encryptedSeed.length > MAX_ENCRYPTED_LENGTH ||
    !ENCRYPTED_PATTERN.test(encryptedSeed)
  ) {
    throw new InvalidSeedFormatError()
  }
  const [, ivPart = '', bodyPart = ''] = encryptedSeed.split('.')
  const iv = fromBase64Url(ivPart)
  if (iv.byteLength !== IV_BYTES) throw new InvalidSeedFormatError()
  const body = fromBase64Url(bodyPart)
  const key = await seedKey(prfOutput, format)
  let plain: Uint8Array
  try {
    plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: encoder.encode(format.prfLabel),
        },
        key,
        body
      )
    )
  } catch {
    // GCM's tag check fails for any other passkey (or another format): wrong key, not a corrupt seed.
    throw new WrongPasskeyError()
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(plain)
  } catch {
    throw new InvalidSeedFormatError()
  } finally {
    plain.fill(0)
  }
}

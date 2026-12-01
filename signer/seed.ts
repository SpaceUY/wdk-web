// The WDK seed is random (WDK generates it) and stored ENCRYPTED: the passkey's PRF output is the
// key that encrypts it. The integrator stores the encrypted copy (e.g. on its backend); it is useless
// without the passkey, so any device where the passkey syncs (iCloud Keychain, Google Password
// Manager) can unlock it.
//
// Format: "v1.<iv>.<ciphertext+tag>", base64url. AES-256-GCM, key = HKDF-SHA256(PRF output).
//
// Every label is derived from the integrator's NAMESPACE (e.g. "acme-wdk"):
//   PRF input  = sha256("<namespace>-seed-v1")   (also the AES-GCM additional data)
//   HKDF salt  = "<namespace>"
//   HKDF info  = "<namespace>-seed-wrap-v1"
// NEVER change the namespace once users have wallets: their encrypted seeds would no longer open.

const VERSION = 'v1'
const enc = new TextEncoder()

export type SeedLabels = { prfLabel: string; hkdfSalt: string; hkdfInfo: string }

export function seedLabels(namespace: string): SeedLabels {
  const ns = namespace.trim()
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/.test(ns)) {
    throw new Error(`Invalid seed namespace "${namespace}": use 2-63 lowercase letters, digits, ".", "_" or "-"`)
  }
  return { prfLabel: `${ns}-seed-v1`, hkdfSalt: ns, hkdfInfo: `${ns}-seed-wrap-v1` }
}

export const toB64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64Url = (value: string) =>
  Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4)), (c) =>
    c.charCodeAt(0),
  )

export class WrongPasskeyError extends Error {
  constructor() {
    super("This passkey can't unlock this wallet. Pick the passkey you created it with.")
    this.name = 'WrongPasskeyError'
  }
}

export type SeedCrypto = {
  /** The PRF input to send with every passkey create/get. */
  prfSalt(): Promise<ArrayBuffer>
  /** `iv` is for tests only: production always uses a fresh random IV. */
  encryptSeed(phrase: string, prfOutput: ArrayBuffer | Uint8Array, iv?: Uint8Array): Promise<string>
  decryptSeed(encryptedSeed: string, prfOutput: ArrayBuffer | Uint8Array): Promise<string>
}

export function createSeedCrypto(namespace: string): SeedCrypto {
  const labels = seedLabels(namespace)
  const aad = enc.encode(labels.prfLabel)

  /** PRF output (32 bytes) → HKDF-SHA256 → AES-256-GCM key. Not extractable. */
  async function seedKey(prfOutput: ArrayBuffer | Uint8Array): Promise<CryptoKey> {
    const ikm = await crypto.subtle.importKey('raw', prfOutput as BufferSource, 'HKDF', false, ['deriveKey'])
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(labels.hkdfSalt), info: enc.encode(labels.hkdfInfo) },
      ikm,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  }

  return {
    prfSalt: () => crypto.subtle.digest('SHA-256', enc.encode(labels.prfLabel)),

    async encryptSeed(phrase, prfOutput, iv = crypto.getRandomValues(new Uint8Array(12))) {
      const plain = enc.encode(phrase)
      try {
        const sealed = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad },
          await seedKey(prfOutput),
          plain,
        )
        return `${VERSION}.${toB64Url(iv)}.${toB64Url(new Uint8Array(sealed))}`
      } finally {
        plain.fill(0)
      }
    },

    async decryptSeed(encryptedSeed, prfOutput) {
      const [version, iv, sealed, extra] = encryptedSeed.split('.')
      if (version !== VERSION || !iv || !sealed || extra !== undefined) throw new Error('Unknown encrypted seed format')
      let plain: Uint8Array
      try {
        plain = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: fromB64Url(iv), additionalData: aad },
            await seedKey(prfOutput),
            fromB64Url(sealed),
          ),
        )
      } catch {
        // GCM's tag check fails for any other passkey (or another namespace): wrong key, not a corrupt seed.
        throw new WrongPasskeyError()
      }
      try {
        return new TextDecoder().decode(plain)
      } finally {
        plain.fill(0)
      }
    },
  }
}

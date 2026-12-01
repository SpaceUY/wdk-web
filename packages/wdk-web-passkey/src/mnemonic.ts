// The seed's lifecycle on top of a passkey: create (passkey + PRF → encrypted seed), read (PRF →
// seed, in memory only) and delete (drop the local encrypted copy). The mnemonic is returned to the
// caller and never stored, logged or put in an error here.
import type { EncryptedSeedStore } from './indexeddb-store.js'
import { createPasskey, getPrfOutput } from './passkey.js'
import { decryptSeed, encryptSeed, prfSalt, type SeedFormat } from './seed-format.js'

/**
 * Creates the passkey with the format's PRF salt, then generates the mnemonic and encrypts it.
 * When the browser returns no PRF output at creation (Chrome), the passkey is asked once more,
 * bound to the credential just created so the user cannot pick another passkey for this rp id.
 * `generate` runs only after the passkey is ready, so a cancelled prompt creates nothing.
 */
export async function createMnemonic(input: {
  format: SeedFormat
  rpId: string
  rpName: string
  label: string
  generate: () => string
}): Promise<{ mnemonic: string; encryptedSeed: string }> {
  const salt = await prfSalt(input.format)
  const created = await createPasskey({
    rpId: input.rpId,
    rpName: input.rpName,
    label: input.label,
    salt,
  })
  const prfOutput =
    created.prfOutputAtCreate ??
    (await getPrfOutput({
      rpId: input.rpId,
      salt,
      credentialId: created.credentialId,
    }))
  try {
    const mnemonic = input.generate()
    const encryptedSeed = await encryptSeed(mnemonic, prfOutput, input.format)
    return { mnemonic, encryptedSeed }
  } finally {
    new Uint8Array(prfOutput).fill(0)
  }
}

/** One passkey prompt, then decrypts. Errors (PasskeyError, WrongPasskeyError, InvalidSeedFormatError) propagate unchanged. */
export async function readMnemonic(input: {
  format: SeedFormat
  rpId: string
  encryptedSeed: string
}): Promise<string> {
  const salt = await prfSalt(input.format)
  const prfOutput = await getPrfOutput({ rpId: input.rpId, salt })
  try {
    return await decryptSeed(input.encryptedSeed, prfOutput, input.format)
  } finally {
    new Uint8Array(prfOutput).fill(0)
  }
}

/** Drops the local encrypted copy. The passkey itself can only be removed by the user, in the OS. */
export async function deleteMnemonic(input: {
  store: EncryptedSeedStore
  safeAddress: string
}): Promise<void> {
  await input.store.delete(input.safeAddress)
}

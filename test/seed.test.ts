import { describe, expect, it } from 'vitest'
import { createSeedCrypto, seedLabels, toB64Url, WrongPasskeyError } from '../signer/seed'

const PRF = Uint8Array.from({ length: 32 }, (_, i) => i)
const OTHER_PRF = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const IV = Uint8Array.from({ length: 12 }, (_, i) => i + 1)
const PHRASE =
  'chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome'

// Known-answer vector for namespace "example-wdk": pins the format byte for byte (PRF input, HKDF labels,
// AES-GCM with the fixed IV above), so any other implementation can check it produces the same output.
const EXAMPLE_VECTOR =
  'v1.AQIDBAUGBwgJCgsM.oL15csndP3Hihh6G4Atbd22FPpA7hl_MtTWsAVMtNLMVqOtI02p42El7fZolbqj--jpjLvkAN8l7dd444fCJ35VgcB4Vd9bAD1IXTGZdHFw82VyD2zan1YsQks8HNcNZ2jrDxpUPXXJDEoE2FvCvbulQCayEx-dwzPFTV7ScNOofy7J8cQnYNXIEUjGv6hmMa7YqcVyH89BzpZxonl4aEcbU6Vsquaw5X-cGvTer'

describe('seedLabels', () => {
  it('derives every label from the namespace', () => {
    expect(seedLabels('example-wdk')).toEqual({
      prfLabel: 'example-wdk-seed-v1',
      hkdfSalt: 'example-wdk',
      hkdfInfo: 'example-wdk-seed-wrap-v1',
    })
  })

  it.each(['', ' ', 'A', 'Acme', 'acme wdk', '-acme', 'a'.repeat(64)])('rejects %j', (ns) => {
    expect(() => seedLabels(ns)).toThrow(/Invalid seed namespace/)
  })
})

describe('createSeedCrypto (known-answer vector)', () => {
  const example = createSeedCrypto('example-wdk')

  it('derives the expected PRF input', async () => {
    expect(toB64Url(new Uint8Array(await example.prfSalt()))).toBe('NH-7yCapCSjhKXTM-hJKGcPgv_ep7nL8XC_8P0cXbMQ')
  })

  it('encrypts to the vector byte for byte', async () => {
    expect(await example.encryptSeed(PHRASE, PRF, IV)).toBe(EXAMPLE_VECTOR)
  })

  it('opens the vector', async () => {
    expect(await example.decryptSeed(EXAMPLE_VECTOR, PRF)).toBe(PHRASE)
  })
})

describe('createSeedCrypto', () => {
  const acme = createSeedCrypto('acme-wdk')

  it('round-trips with a random IV each time', async () => {
    const a = await acme.encryptSeed(PHRASE, PRF)
    const b = await acme.encryptSeed(PHRASE, PRF)
    expect(a).not.toBe(b)
    expect(await acme.decryptSeed(a, PRF)).toBe(PHRASE)
    expect(await acme.decryptSeed(b, PRF.buffer)).toBe(PHRASE)
  })

  it('refuses another passkey', async () => {
    const sealed = await acme.encryptSeed(PHRASE, PRF)
    await expect(acme.decryptSeed(sealed, OTHER_PRF)).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it("can't open another namespace's seed, even with the same passkey", async () => {
    await expect(acme.decryptSeed(EXAMPLE_VECTOR, PRF)).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('uses a different PRF input per namespace', async () => {
    const example = createSeedCrypto('example-wdk')
    expect(toB64Url(new Uint8Array(await acme.prfSalt()))).not.toBe(toB64Url(new Uint8Array(await example.prfSalt())))
  })

  it('detects a tampered ciphertext', async () => {
    const sealed = await acme.encryptSeed(PHRASE, PRF)
    const last = sealed.at(-1) === 'A' ? 'B' : 'A'
    await expect(acme.decryptSeed(sealed.slice(0, -1) + last, PRF)).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it.each(['', 'v1', 'v1.abc', 'v2.AQID.AQID', 'v1.AQID.AQID.extra'])('rejects malformed %j', async (value) => {
    await expect(acme.decryptSeed(value, PRF)).rejects.toThrow('Unknown encrypted seed format')
  })
})

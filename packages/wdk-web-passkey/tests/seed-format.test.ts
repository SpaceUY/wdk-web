import { describe, expect, it } from 'vitest'
import {
  InvalidSeedFormatError,
  WrongPasskeyError,
  decryptSeed,
  encryptSeed,
  prfSalt,
  seedFormatFromNamespace,
  type SeedFormat,
} from '../src/index.js'

const FORMAT: SeedFormat = {
  prfLabel: 'test-seed-v1',
  hkdfSalt: 'test',
  hkdfInfo: 'test-wrap-v1',
}
const MNEMONIC =
  'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima'
const PRF_OUTPUT = Uint8Array.from({ length: 32 }, (_, i) => i)
const OTHER_PRF_OUTPUT = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const IV = Uint8Array.from({ length: 12 }, (_, i) => i + 1)
const ENCRYPTED =
  'v1.AQIDBAUGBwgJCgsM.EvjBVYlGXOUC-sRrt198NNAU9NNoDCgQU4SaGQU4AXHNfIB-zY5AWjmwycC8qGlEtqEvFt1ucHDGtS1uTXgr0On3BJW-AzLdjqWoHKHMuqCTFM8tAncb3g'
const PRF_INPUT_BASE64URL = 'lw41_athkCoLRb6hkwH4mh2zcHAl8VLoTmy0s-CU5gk'

// Known-answer vector for namespace "example-wdk": pins the format byte for byte (PRF input, HKDF
// labels, AES-GCM with the fixed IV above), so any other implementation can check its output.
const EXAMPLE_PHRASE =
  'chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome'
const EXAMPLE_PRF_SALT = 'NH-7yCapCSjhKXTM-hJKGcPgv_ep7nL8XC_8P0cXbMQ'
const EXAMPLE_VECTOR =
  'v1.AQIDBAUGBwgJCgsM.oL15csndP3Hihh6G4Atbd22FPpA7hl_MtTWsAVMtNLMVqOtI02p42El7fZolbqj--jpjLvkAN8l7dd444fCJ35VgcB4Vd9bAD1IXTGZdHFw82VyD2zan1YsQks8HNcNZ2jrDxpUPXXJDEoE2FvCvbulQCayEx-dwzPFTV7ScNOofy7J8cQnYNXIEUjGv6hmMa7YqcVyH89BzpZxonl4aEcbU6Vsquaw5X-cGvTer'

const toBase64Url = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const flipChar = (value: string, index: number): string => {
  const replacement = value[index] === 'A' ? 'B' : 'A'
  return value.slice(0, index) + replacement + value.slice(index + 1)
}

describe('seedFormatFromNamespace', () => {
  it('derives every label from the namespace', () => {
    expect(seedFormatFromNamespace('example-wdk')).toEqual({
      prfLabel: 'example-wdk-seed-v1',
      hkdfSalt: 'example-wdk',
      hkdfInfo: 'example-wdk-seed-wrap-v1',
    })
  })

  it.each(['ab', 'a.b_c-d', '0wallet', 'a'.repeat(63)])('accepts %j', (ns) => {
    expect(seedFormatFromNamespace(ns).hkdfSalt).toBe(ns)
  })

  it.each([
    '',
    ' ',
    'A',
    'a',
    'Acme',
    'acme wdk',
    '-acme',
    '.acme',
    'a'.repeat(64),
  ])('rejects %j', (ns) => {
    expect(() => seedFormatFromNamespace(ns)).toThrow(InvalidSeedFormatError)
  })
})

describe('example-wdk known-answer vector', () => {
  const example = seedFormatFromNamespace('example-wdk')

  it('derives the expected PRF salt', async () => {
    const salt = await prfSalt(example)
    // WebCrypto may hand back another realm's ArrayBuffer under jsdom, so check the tag.
    expect(Object.prototype.toString.call(salt)).toBe('[object ArrayBuffer]')
    expect(toBase64Url(salt)).toBe(EXAMPLE_PRF_SALT)
  })

  it('encrypts to the vector byte for byte', async () => {
    await expect(
      encryptSeed(EXAMPLE_PHRASE, PRF_OUTPUT, example, IV)
    ).resolves.toBe(EXAMPLE_VECTOR)
  })

  it('opens the vector with a Uint8Array or an ArrayBuffer PRF output', async () => {
    await expect(
      decryptSeed(EXAMPLE_VECTOR, PRF_OUTPUT, example)
    ).resolves.toBe(EXAMPLE_PHRASE)
    await expect(
      decryptSeed(EXAMPLE_VECTOR, PRF_OUTPUT.slice().buffer, example)
    ).resolves.toBe(EXAMPLE_PHRASE)
  })

  it('refuses another PRF output', async () => {
    await expect(
      decryptSeed(EXAMPLE_VECTOR, OTHER_PRF_OUTPUT, example)
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('cannot be opened under another namespace with the same passkey', async () => {
    await expect(
      decryptSeed(EXAMPLE_VECTOR, PRF_OUTPUT, seedFormatFromNamespace('acme-wdk'))
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('leaves the caller PRF output and IV untouched', async () => {
    const prf = PRF_OUTPUT.slice()
    const iv = IV.slice()
    await encryptSeed(EXAMPLE_PHRASE, prf, example, iv)
    await decryptSeed(EXAMPLE_VECTOR, prf, example)
    expect(prf).toEqual(PRF_OUTPUT)
    expect(iv).toEqual(IV)
  })
})

describe('seed format', () => {
  it('opens a known vector', async () => {
    await expect(decryptSeed(ENCRYPTED, PRF_OUTPUT, FORMAT)).resolves.toBe(
      MNEMONIC
    )
  })

  it('encrypts exactly to the known vector', async () => {
    await expect(encryptSeed(MNEMONIC, PRF_OUTPUT, FORMAT, IV)).resolves.toBe(
      ENCRYPTED
    )
  })

  it('prf input is the SHA-256 of the label', async () => {
    const salt = await prfSalt(FORMAT)
    expect(salt.byteLength).toBe(32)
    expect(toBase64Url(salt)).toBe(PRF_INPUT_BASE64URL)
  })

  it('round trips with a random iv', async () => {
    const first = await encryptSeed(MNEMONIC, PRF_OUTPUT, FORMAT)
    const second = await encryptSeed(MNEMONIC, PRF_OUTPUT, FORMAT)
    expect(first).not.toBe(second)
    await expect(decryptSeed(first, PRF_OUTPUT, FORMAT)).resolves.toBe(MNEMONIC)
  })

  it.each([
    ['prfLabel', { ...FORMAT, prfLabel: 'other-seed-v1' }],
    ['hkdfSalt', { ...FORMAT, hkdfSalt: 'other' }],
    ['hkdfInfo', { ...FORMAT, hkdfInfo: 'other-wrap-v1' }],
  ])(
    'a different %s changes the ciphertext and cannot open the seed',
    async (_field, other) => {
      const sealed = await encryptSeed(MNEMONIC, PRF_OUTPUT, other, IV)
      expect(sealed).not.toBe(ENCRYPTED)
      await expect(
        decryptSeed(sealed, PRF_OUTPUT, FORMAT)
      ).rejects.toBeInstanceOf(WrongPasskeyError)
      await expect(
        decryptSeed(ENCRYPTED, PRF_OUTPUT, other)
      ).rejects.toBeInstanceOf(WrongPasskeyError)
      await expect(decryptSeed(sealed, PRF_OUTPUT, other)).resolves.toBe(
        MNEMONIC
      )
    }
  )

  it('a different prfLabel gives a different prf salt', async () => {
    const other = await prfSalt({ ...FORMAT, prfLabel: 'other-seed-v1' })
    expect(toBase64Url(other)).not.toBe(PRF_INPUT_BASE64URL)
  })

  it.each(['prfLabel', 'hkdfSalt', 'hkdfInfo'] as const)(
    'rejects an empty %s with a fixed TypeError',
    async (field) => {
      const empty = { ...FORMAT, [field]: '' }
      const failures = [
        await prfSalt(empty).then(neverResolves, asError),
        await encryptSeed(MNEMONIC, PRF_OUTPUT, empty).then(
          neverResolves,
          asError
        ),
        await decryptSeed(ENCRYPTED, PRF_OUTPUT, empty).then(
          neverResolves,
          asError
        ),
      ]
      for (const failure of failures) {
        expect(failure).toBeInstanceOf(TypeError)
        expect(failure.message).toBe('Seed format values must not be empty')
      }
    }
  )

  it('rejects another passkey', async () => {
    await expect(
      decryptSeed(ENCRYPTED, OTHER_PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('rejects a tampered ciphertext', async () => {
    const [version, iv, body] = ENCRYPTED.split('.')
    const tampered = `${version}.${iv}.${flipChar(body ?? '', 10)}`
    await expect(
      decryptSeed(tampered, PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('rejects a tampered tag', async () => {
    const tampered = flipChar(EXAMPLE_VECTOR, EXAMPLE_VECTOR.length - 1)
    await expect(
      decryptSeed(tampered, PRF_OUTPUT, seedFormatFromNamespace('example-wdk'))
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('rejects a tampered iv', async () => {
    const [version, iv, body] = ENCRYPTED.split('.')
    const tampered = `${version}.${flipChar(iv ?? '', 2)}.${body}`
    await expect(
      decryptSeed(tampered, PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('rejects a malformed string', async () => {
    const [, iv, body] = ENCRYPTED.split('.')
    const malformed = [
      '',
      'v1',
      'v1.abc',
      'v2.AQID.AQID',
      'v1.AQID.AQID',
      'v1.AQID.AQID.x',
      `v2.${iv}.${body}`,
      `v1.${iv}`,
      `v1.${iv}.`,
      `v1..${body}`,
      `v1.${iv}.${body}.extra`,
      `v1.${iv}.${body}=`,
      `v1.${iv}.bad+chars/here`,
      'not a seed',
    ]
    for (const value of malformed) {
      await expect(
        decryptSeed(value, PRF_OUTPUT, FORMAT)
      ).rejects.toBeInstanceOf(InvalidSeedFormatError)
    }
  })

  it('rejects an encrypted seed longer than 1024 chars', async () => {
    const [, iv] = ENCRYPTED.split('.')
    const oversized = `v1.${iv}.${'A'.repeat(1024)}`
    await expect(
      decryptSeed(oversized, PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
    await expect(
      encryptSeed('word '.repeat(300), PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
  })

  it('rejects an iv that is not 12 bytes', async () => {
    const [, , body] = ENCRYPTED.split('.')
    const shortIv = `v1.${toBase64Url(new Uint8Array(8))}.${body}`
    const longIv = `v1.${toBase64Url(new Uint8Array(16))}.${body}`
    await expect(
      decryptSeed(shortIv, PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
    await expect(
      decryptSeed(longIv, PRF_OUTPUT, FORMAT)
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
    await expect(
      encryptSeed(MNEMONIC, PRF_OUTPUT, FORMAT, new Uint8Array(8))
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
  })

  it('rejects a PRF output that is not 32 bytes', async () => {
    await expect(
      encryptSeed(MNEMONIC, new Uint8Array(16), FORMAT)
    ).rejects.toBeInstanceOf(TypeError)
    await expect(
      decryptSeed(ENCRYPTED, new Uint8Array(31), FORMAT)
    ).rejects.toBeInstanceOf(TypeError)
    await expect(
      decryptSeed(ENCRYPTED, new ArrayBuffer(33), FORMAT)
    ).rejects.toBeInstanceOf(TypeError)
  })

  it('error messages never include the mnemonic or the input string', async () => {
    const inputs = [
      `v2.${ENCRYPTED.slice(3)}`,
      `v1.${ENCRYPTED.split('.')[1]}.${'A'.repeat(1100)}`,
    ]
    const failures: Error[] = []
    for (const input of inputs) {
      failures.push(
        await decryptSeed(input, PRF_OUTPUT, FORMAT).then(
          neverResolves,
          asError
        )
      )
    }
    failures.push(
      await decryptSeed(ENCRYPTED, OTHER_PRF_OUTPUT, FORMAT).then(
        neverResolves,
        asError
      )
    )
    failures.push(
      await encryptSeed('word '.repeat(300), PRF_OUTPUT, FORMAT).then(
        neverResolves,
        asError
      )
    )
    for (const error of failures) {
      expect(error.message).not.toContain(MNEMONIC)
      expect(error.message).not.toContain('alpha bravo')
      expect(error.message).not.toContain('word word')
      for (const input of inputs) expect(error.message).not.toContain(input)
      expect(error.message).not.toContain(ENCRYPTED)
    }
  })
})

function neverResolves(): never {
  throw new Error('expected rejection')
}

function asError(error: unknown): Error {
  if (!(error instanceof Error)) throw new Error('expected an Error')
  return error
}

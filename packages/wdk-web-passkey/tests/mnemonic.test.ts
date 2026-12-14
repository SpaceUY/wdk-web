import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  InvalidSeedFormatError,
  PasskeyError,
  WrongPasskeyError,
  createMnemonic,
  decryptSeed,
  deleteMnemonic,
  prfSalt,
  readMnemonic,
  seedFormatFromNamespace,
  type EncryptedSeedStore,
} from '../src/index.js'

const FORMAT = seedFormatFromNamespace('example-wdk')
const PRF_OUTPUT = Uint8Array.from({ length: 32 }, (_, i) => i)
const OTHER_PRF_OUTPUT = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
const PHRASE =
  'chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome'
const EXAMPLE_VECTOR =
  'v1.AQIDBAUGBwgJCgsM.oL15csndP3Hihh6G4Atbd22FPpA7hl_MtTWsAVMtNLMVqOtI02p42El7fZolbqj--jpjLvkAN8l7dd444fCJ35VgcB4Vd9bAD1IXTGZdHFw82VyD2zan1YsQks8HNcNZ2jrDxpUPXXJDEoE2FvCvbulQCayEx-dwzPFTV7ScNOofy7J8cQnYNXIEUjGv6hmMa7YqcVyH89BzpZxonl4aEcbU6Vsquaw5X-cGvTer'
const ADDRESS = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
const CREDENTIAL_ID = Uint8Array.from({ length: 16 }, (_, i) => 200 + i)

type PrfResults = { enabled?: boolean; results?: { first?: ArrayBuffer } }

function credential(prf: PrfResults): unknown {
  return {
    rawId: CREDENTIAL_ID.slice().buffer,
    getClientExtensionResults: () => ({ prf }),
  }
}

function prfCredential(bytes: Uint8Array): unknown {
  return credential({ enabled: true, results: { first: bytes.slice().buffer } })
}

function stubCredentials(overrides: {
  create?: ReturnType<typeof vi.fn>
  get?: ReturnType<typeof vi.fn>
}) {
  const create = overrides.create ?? vi.fn()
  const get = overrides.get ?? vi.fn()
  vi.stubGlobal('navigator', { credentials: { create, get } })
  return { create, get }
}

type PrfOptions = {
  publicKey: {
    rp?: { id: string; name: string }
    rpId?: string
    allowCredentials?: { type: string; id: BufferSource }[]
    user?: { name: string }
    extensions: { prf: { eval: { first: BufferSource } } }
  }
}

function saltOf(fn: ReturnType<typeof vi.fn>, call = 0): Uint8Array {
  const options = fn.mock.calls[call]?.[0] as PrfOptions
  return new Uint8Array(options.publicKey.extensions.prf.eval.first as ArrayBuffer)
}

const CREATE_INPUT = {
  format: FORMAT,
  rpId: 'signer.test',
  rpName: 'Example',
  label: 'me',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createMnemonic', () => {
  it('uses the PRF output returned at creation', async () => {
    const { create, get } = stubCredentials({
      create: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })
    const generate = vi.fn(() => PHRASE)

    const result = await createMnemonic({ ...CREATE_INPUT, generate })

    expect(result.mnemonic).toBe(PHRASE)
    expect(result.encryptedSeed).toMatch(/^v1\./)
    await expect(
      decryptSeed(result.encryptedSeed, PRF_OUTPUT, FORMAT)
    ).resolves.toBe(PHRASE)
    expect(create).toHaveBeenCalledTimes(1)
    expect(get).not.toHaveBeenCalled()
    expect(generate).toHaveBeenCalledTimes(1)
    expect(saltOf(create)).toEqual(new Uint8Array(await prfSalt(FORMAT)))
    const options = create.mock.calls[0]?.[0] as PrfOptions
    expect(options.publicKey.rp).toEqual({ id: 'signer.test', name: 'Example' })
    expect(options.publicKey.user?.name).toBe('me')
  })

  it('calls getPrfOutput once when creation returns no PRF output', async () => {
    const { create, get } = stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
      get: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })

    const result = await createMnemonic({ ...CREATE_INPUT, generate: () => PHRASE })

    expect(create).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(1)
    const options = get.mock.calls[0]?.[0] as PrfOptions
    expect(options.publicKey.rpId).toBe('signer.test')
    expect(saltOf(get)).toEqual(new Uint8Array(await prfSalt(FORMAT)))
    await expect(
      decryptSeed(result.encryptedSeed, PRF_OUTPUT, FORMAT)
    ).resolves.toBe(PHRASE)
  })

  it('binds the follow-up prompt to the passkey just created', async () => {
    const { get } = stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
      get: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })

    await createMnemonic({ ...CREATE_INPUT, generate: () => PHRASE })

    const options = get.mock.calls[0]?.[0] as PrfOptions
    const allow = options.publicKey.allowCredentials
    expect(allow).toHaveLength(1)
    expect(allow?.[0]?.type).toBe('public-key')
    expect(new Uint8Array(allow?.[0]?.id as ArrayBuffer)).toEqual(CREDENTIAL_ID)
  })

  it.each([0, 16, 64])(
    'falls back to the bound follow-up prompt when creation returns a %i-byte PRF output',
    async (length) => {
      const { create, get } = stubCredentials({
        create: vi
          .fn()
          .mockResolvedValue(
            credential({
              enabled: true,
              results: { first: new Uint8Array(length).fill(9).buffer },
            })
          ),
        get: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
      })
      const generate = vi.fn(() => PHRASE)

      const result = await createMnemonic({ ...CREATE_INPUT, generate })

      expect(create).toHaveBeenCalledTimes(1)
      expect(get).toHaveBeenCalledTimes(1)
      expect(generate).toHaveBeenCalledTimes(1)
      const options = get.mock.calls[0]?.[0] as PrfOptions
      expect(
        new Uint8Array(options.publicKey.allowCredentials?.[0]?.id as ArrayBuffer)
      ).toEqual(CREDENTIAL_ID)
      await expect(
        decryptSeed(result.encryptedSeed, PRF_OUTPUT, FORMAT)
      ).resolves.toBe(PHRASE)
    }
  )

  it('does not generate a mnemonic when the passkey is not created', async () => {
    stubCredentials({
      create: vi.fn().mockRejectedValue(new DOMException('x', 'NotAllowedError')),
    })
    const generate = vi.fn(() => PHRASE)
    const error = await createMnemonic({ ...CREATE_INPUT, generate }).catch(
      (caught: unknown) => caught
    )
    expect(error).toBeInstanceOf(PasskeyError)
    expect(error).toMatchObject({ code: 'cancelled' })
    expect(generate).not.toHaveBeenCalled()
  })

  it('does not generate a mnemonic when the follow-up PRF call fails', async () => {
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
      get: vi.fn().mockResolvedValue(credential({})),
    })
    const generate = vi.fn(() => PHRASE)
    await expect(
      createMnemonic({ ...CREATE_INPUT, generate })
    ).rejects.toMatchObject({ code: 'no-prf' })
    expect(generate).not.toHaveBeenCalled()
  })

  it('never puts the mnemonic in an error message', async () => {
    stubCredentials({
      create: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })
    const long = 'word '.repeat(300)
    const error = await createMnemonic({
      ...CREATE_INPUT,
      generate: () => long,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(InvalidSeedFormatError)
    expect((error as Error).message).not.toContain('word word')
  })
})

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

describe('createMnemonic: a passkey that ends up with no wallet', () => {
  const CREDENTIAL_ID_B64 = base64Url(CREDENTIAL_ID)

  function stubSignal() {
    const signal = vi.fn(async () => undefined)
    vi.stubGlobal('PublicKeyCredential', { signalUnknownCredential: signal })
    return signal
  }

  it('asks the provider to drop the passkey when the provider cannot give a PRF output', async () => {
    const signal = stubSignal()
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
      get: vi.fn().mockResolvedValue(credential({ enabled: true })),
    })

    await expect(
      createMnemonic({ ...CREATE_INPUT, generate: () => PHRASE })
    ).rejects.toMatchObject({ code: 'no-prf' })

    expect(signal).toHaveBeenCalledWith({
      rpId: 'signer.test',
      credentialId: CREDENTIAL_ID_B64,
    })
  })

  it('also drops it when the user cancels the follow-up prompt, since no wallet will be made', async () => {
    const signal = stubSignal()
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
      get: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' })),
    })

    await expect(
      createMnemonic({ ...CREATE_INPUT, generate: () => PHRASE })
    ).rejects.toBeInstanceOf(PasskeyError)

    expect(signal).toHaveBeenCalledTimes(1)
  })

  it('drops it when the phrase cannot be generated after the passkey was made', async () => {
    const signal = stubSignal()
    stubCredentials({
      create: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })

    await expect(
      createMnemonic({
        ...CREATE_INPUT,
        generate: () => {
          throw new Error('no entropy')
        },
      })
    ).rejects.toThrow('no entropy')

    expect(signal).toHaveBeenCalledTimes(1)
  })

  it('keeps the passkey once the wallet material was made', async () => {
    const signal = stubSignal()
    stubCredentials({
      create: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })

    await createMnemonic({ ...CREATE_INPUT, generate: () => PHRASE })

    expect(signal).not.toHaveBeenCalled()
  })
})

describe('readMnemonic', () => {
  it('asks the passkey once and opens the encrypted seed', async () => {
    const { create, get } = stubCredentials({
      get: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })
    await expect(
      readMnemonic({
        format: FORMAT,
        rpId: 'signer.test',
        encryptedSeed: EXAMPLE_VECTOR,
      })
    ).resolves.toBe(PHRASE)
    expect(get).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    const options = get.mock.calls[0]?.[0] as PrfOptions
    expect(options.publicKey.rpId).toBe('signer.test')
    expect(options.publicKey.allowCredentials).toBeUndefined()
    expect(saltOf(get)).toEqual(new Uint8Array(await prfSalt(FORMAT)))
  })

  it('propagates WrongPasskeyError for another passkey', async () => {
    stubCredentials({
      get: vi.fn().mockResolvedValue(prfCredential(OTHER_PRF_OUTPUT)),
    })
    await expect(
      readMnemonic({
        format: FORMAT,
        rpId: 'signer.test',
        encryptedSeed: EXAMPLE_VECTOR,
      })
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('propagates InvalidSeedFormatError for a malformed seed', async () => {
    stubCredentials({
      get: vi.fn().mockResolvedValue(prfCredential(PRF_OUTPUT)),
    })
    await expect(
      readMnemonic({ format: FORMAT, rpId: 'signer.test', encryptedSeed: 'v2.AQID.AQID' })
    ).rejects.toBeInstanceOf(InvalidSeedFormatError)
  })

  it('propagates the passkey error', async () => {
    stubCredentials({
      get: vi.fn().mockRejectedValue(new DOMException('x', 'NotAllowedError')),
    })
    const error = await readMnemonic({
      format: FORMAT,
      rpId: 'signer.test',
      encryptedSeed: EXAMPLE_VECTOR,
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PasskeyError)
    expect(error).toMatchObject({ code: 'cancelled' })
  })
})

describe('deleteMnemonic', () => {
  it('deletes the encrypted seed for the address from the store', async () => {
    const store: EncryptedSeedStore = {
      get: vi.fn(async () => null),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    }
    await deleteMnemonic({ store, safeAddress: ADDRESS })
    expect(store.delete).toHaveBeenCalledTimes(1)
    expect(store.delete).toHaveBeenCalledWith(ADDRESS)
    expect(store.get).not.toHaveBeenCalled()
    expect(store.put).not.toHaveBeenCalled()
  })

  it('propagates a store failure', async () => {
    const failure = new Error('store failed')
    const store: EncryptedSeedStore = {
      get: vi.fn(async () => null),
      put: vi.fn(async () => undefined),
      delete: vi.fn(async () => {
        throw failure
      }),
    }
    await expect(deleteMnemonic({ store, safeAddress: ADDRESS })).rejects.toBe(
      failure
    )
  })
})

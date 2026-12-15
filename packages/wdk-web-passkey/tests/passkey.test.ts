import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PasskeyError,
  createPasskey,
  detectPasskeySupport,
  getPrfOutput,
} from '../src/index.js'

type PrfResults = {
  enabled?: boolean
  results?: { first?: ArrayBuffer | Uint8Array }
}

const prfBytes = Uint8Array.from({ length: 32 }, (_, i) => i)
const credentialIdBytes = Uint8Array.from({ length: 16 }, (_, i) => 200 + i)
const salt = Uint8Array.from({ length: 32 }, (_, i) => 100 + i)
const CREATE_INPUT = {
  rpId: 'signer.test',
  rpName: 'Example',
  label: 'me',
  salt,
}

function credential(
  prf: PrfResults | undefined,
  rawId: ArrayBuffer | null = credentialIdBytes.slice().buffer
): unknown {
  return {
    ...(rawId === null ? {} : { rawId }),
    getClientExtensionResults: () => (prf === undefined ? {} : { prf }),
  }
}

function detachedBuffer(length: number): ArrayBuffer {
  const buffer = new ArrayBuffer(length)
  structuredClone(buffer, { transfer: [buffer] })
  return buffer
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

function stubSupportEnvironment(options: {
  secure?: boolean
  webauthn?: boolean
  platform?: () => Promise<boolean>
  capabilities?: () => Promise<Record<string, boolean>>
}) {
  vi.stubGlobal('isSecureContext', options.secure ?? true)
  if (options.webauthn === false) {
    vi.stubGlobal('PublicKeyCredential', undefined)
    return
  }
  vi.stubGlobal('PublicKeyCredential', {
    isUserVerifyingPlatformAuthenticatorAvailable:
      options.platform ?? (async () => true),
    ...(options.capabilities
      ? { getClientCapabilities: options.capabilities }
      : {}),
  })
}

function bytesOf(buffer: ArrayBuffer | undefined): Uint8Array {
  if (!(buffer instanceof ArrayBuffer)) throw new Error('expected an ArrayBuffer')
  return new Uint8Array(buffer)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createPasskey', () => {
  it('returns prf output at create when present', async () => {
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(
          credential({ enabled: true, results: { first: prfBytes.slice().buffer } })
        ),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(bytesOf(result.prfOutputAtCreate)).toEqual(prfBytes)
  })

  it('copies a prf output returned as a view', async () => {
    const backing = new Uint8Array(40)
    backing.set(prfBytes, 4)
    const view = new Uint8Array(backing.buffer, 4, 32)
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(credential({ enabled: true, results: { first: view } })),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(result.prfOutputAtCreate?.byteLength).toBe(32)
    expect(bytesOf(result.prfOutputAtCreate)).toEqual(prfBytes)
    backing.fill(0)
    expect(bytesOf(result.prfOutputAtCreate)).toEqual(prfBytes)
  })

  it('returns no prf output at create when absent', async () => {
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(result.prfOutputAtCreate).toBeUndefined()
  })

  it('throws no-prf when prf is disabled', async () => {
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: false })),
    })
    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'no-prf',
    })
  })

  it('throws unknown when the browser returns null', async () => {
    stubCredentials({ create: vi.fn().mockResolvedValue(null) })
    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'unknown',
    })
  })

  it('requires user verification and a resident key', async () => {
    const { create } = stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
    })
    await createPasskey(CREATE_INPUT)
    const options = create.mock.calls[0]?.[0] as {
      publicKey: Record<string, unknown>
    }
    expect(options.publicKey.rp).toEqual({ id: 'signer.test', name: 'Example' })
    expect(options.publicKey.user).toMatchObject({
      name: 'me',
      displayName: 'me',
    })
    expect(options.publicKey.authenticatorSelection).toEqual({
      residentKey: 'required',
      userVerification: 'required',
    })
    expect(options.publicKey.pubKeyCredParams).toEqual([
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ])
    const extensions = options.publicKey.extensions as {
      prf: { eval: { first: BufferSource } }
    }
    expect(new Uint8Array(extensions.prf.eval.first as ArrayBuffer)).toEqual(
      salt
    )
  })

  it('accepts the salt as an ArrayBuffer', async () => {
    const { create } = stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: true })),
    })
    await createPasskey({ ...CREATE_INPUT, salt: salt.slice().buffer })
    const options = create.mock.calls[0]?.[0] as {
      publicKey: { extensions: { prf: { eval: { first: ArrayBuffer } } } }
    }
    expect(new Uint8Array(options.publicKey.extensions.prf.eval.first)).toEqual(
      salt
    )
  })

  it.each([
    ['NotAllowedError', 'cancelled'],
    ['InvalidStateError', 'already-exists'],
    ['SecurityError', 'not-allowed'],
    ['AbortError', 'unknown'],
  ])('maps %s to %s', async (name, code) => {
    stubCredentials({
      create: vi
        .fn()
        .mockRejectedValue(new DOMException('browser detail', name)),
    })
    const error = await createPasskey(CREATE_INPUT).catch(
      (caught: unknown) => caught
    )
    expect(error).toBeInstanceOf(PasskeyError)
    expect(error).toMatchObject({ code })
    expect((error as Error).message).not.toContain('browser detail')
  })

  it('throws unsupported without navigator.credentials', async () => {
    vi.stubGlobal('navigator', {})
    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'unsupported',
    })
  })

  it('returns a copy of the credential id', async () => {
    const rawId = credentialIdBytes.slice().buffer
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(credential({ enabled: true }, rawId)),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(bytesOf(result.credentialId)).toEqual(credentialIdBytes)
    new Uint8Array(rawId).fill(0)
    expect(bytesOf(result.credentialId)).toEqual(credentialIdBytes)
  })

  it('throws unknown when the credential has no id, and still zeroes the prf buffer', async () => {
    const source = prfBytes.slice().buffer
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(
          credential({ enabled: true, results: { first: source } }, null)
        ),
    })
    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'unknown',
    })
    expect(new Uint8Array(source)).toEqual(new Uint8Array(32))
  })

  it('throws unknown when the credential id is empty', async () => {
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(credential({ enabled: true }, new ArrayBuffer(0))),
    })
    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'unknown',
    })
  })

  it('zeroes the browser prf buffer when prf is reported disabled', async () => {
    const source = prfBytes.slice().buffer
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(credential({ enabled: false, results: { first: source } })),
    })
    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'no-prf',
    })
    expect(new Uint8Array(source)).toEqual(new Uint8Array(32))
  })

  it('zeroes the browser prf buffer after copying it', async () => {
    const source = prfBytes.slice().buffer
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(credential({ enabled: true, results: { first: source } })),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(bytesOf(result.prfOutputAtCreate)).toEqual(prfBytes)
    expect(new Uint8Array(source)).toEqual(new Uint8Array(32))
  })

  it('zeroes only the bytes of a prf view, not the rest of its buffer', async () => {
    const backing = new Uint8Array(40).fill(7)
    backing.set(prfBytes, 4)
    const view = new Uint8Array(backing.buffer, 4, 32)
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(credential({ enabled: true, results: { first: view } })),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(bytesOf(result.prfOutputAtCreate)).toEqual(prfBytes)
    expect(view).toEqual(new Uint8Array(32))
    expect(Array.from(backing.subarray(0, 4))).toEqual([7, 7, 7, 7])
    expect(Array.from(backing.subarray(36))).toEqual([7, 7, 7, 7])
  })

  it.each([0, 16, 31, 33, 64])(
    'treats a %i-byte prf output at create as absent and zeroes it',
    async (length) => {
      const source = new Uint8Array(length).fill(9)
      stubCredentials({
        create: vi
          .fn()
          .mockResolvedValue(
            credential({ enabled: true, results: { first: source.buffer } })
          ),
      })
      const result = await createPasskey(CREATE_INPUT)
      expect(result.prfOutputAtCreate).toBeUndefined()
      expect(bytesOf(result.credentialId)).toEqual(credentialIdBytes)
      expect(source).toEqual(new Uint8Array(length))
    }
  )

  it('treats a detached prf buffer at create as absent without throwing', async () => {
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(
          credential({ enabled: true, results: { first: detachedBuffer(32) } })
        ),
    })
    const result = await createPasskey(CREATE_INPUT)
    expect(result.prfOutputAtCreate).toBeUndefined()
  })
})

describe('getPrfOutput', () => {
  it('returns the prf output', async () => {
    const { get } = stubCredentials({
      get: vi
        .fn()
        .mockResolvedValue(
          credential({ results: { first: prfBytes.slice().buffer } })
        ),
    })
    const output = await getPrfOutput({ rpId: 'signer.test', salt })
    expect(output).toBeInstanceOf(ArrayBuffer)
    expect(new Uint8Array(output)).toEqual(prfBytes)
    const options = get.mock.calls[0]?.[0] as {
      publicKey: Record<string, unknown>
    }
    expect(options.publicKey.rpId).toBe('signer.test')
    expect(options.publicKey.userVerification).toBe('required')
    expect(options.publicKey.allowCredentials).toBeUndefined()
    const extensions = options.publicKey.extensions as {
      prf: { eval: { first: BufferSource } }
    }
    expect(new Uint8Array(extensions.prf.eval.first as ArrayBuffer)).toEqual(
      salt
    )
  })

  it('throws no-prf when get returns no prf result', async () => {
    stubCredentials({ get: vi.fn().mockResolvedValue(credential({})) })
    await expect(
      getPrfOutput({ rpId: 'signer.test', salt })
    ).rejects.toMatchObject({ code: 'no-prf' })
  })

  it('throws no-prf when the extension result is missing', async () => {
    stubCredentials({ get: vi.fn().mockResolvedValue(credential(undefined)) })
    await expect(
      getPrfOutput({ rpId: 'signer.test', salt })
    ).rejects.toMatchObject({ code: 'no-prf' })
  })

  it('throws unknown when the browser returns null', async () => {
    stubCredentials({ get: vi.fn().mockResolvedValue(null) })
    await expect(
      getPrfOutput({ rpId: 'signer.test', salt })
    ).rejects.toMatchObject({ code: 'unknown' })
  })

  it('maps NotAllowedError to cancelled', async () => {
    stubCredentials({
      get: vi.fn().mockRejectedValue(new DOMException('x', 'NotAllowedError')),
    })
    await expect(
      getPrfOutput({ rpId: 'signer.test', salt })
    ).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('throws unsupported without navigator.credentials', async () => {
    vi.stubGlobal('navigator', {})
    await expect(
      getPrfOutput({ rpId: 'signer.test', salt })
    ).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('binds the prompt to the given credential id', async () => {
    const { get } = stubCredentials({
      get: vi
        .fn()
        .mockResolvedValue(
          credential({ results: { first: prfBytes.slice().buffer } })
        ),
    })
    const credentialId = credentialIdBytes.slice().buffer
    const output = await getPrfOutput({
      rpId: 'signer.test',
      salt,
      credentialId,
    })
    expect(new Uint8Array(output)).toEqual(prfBytes)
    const options = get.mock.calls[0]?.[0] as {
      publicKey: { allowCredentials?: { type: string; id: BufferSource }[] }
    }
    const allow = options.publicKey.allowCredentials
    expect(allow).toHaveLength(1)
    expect(allow?.[0]?.type).toBe('public-key')
    expect(new Uint8Array(allow?.[0]?.id as ArrayBuffer)).toEqual(
      credentialIdBytes
    )
  })

  it('zeroes the browser prf buffer after copying it', async () => {
    const source = prfBytes.slice().buffer
    stubCredentials({
      get: vi.fn().mockResolvedValue(credential({ results: { first: source } })),
    })
    const output = await getPrfOutput({ rpId: 'signer.test', salt })
    expect(new Uint8Array(output)).toEqual(prfBytes)
    expect(new Uint8Array(source)).toEqual(new Uint8Array(32))
  })

  it('still returns the output when the browser buffer cannot be zeroed', async () => {
    stubCredentials({
      get: vi
        .fn()
        .mockResolvedValue(
          credential({ results: { first: prfBytes.slice().buffer } })
        ),
    })
    // A read-only buffer makes fill() throw; the copy must survive it.
    const fill = vi
      .spyOn(Uint8Array.prototype, 'fill')
      .mockImplementationOnce(() => {
        throw new TypeError('read-only')
      })
    try {
      const output = await getPrfOutput({ rpId: 'signer.test', salt })
      expect(new Uint8Array(output)).toEqual(prfBytes)
      expect(fill).toHaveBeenCalled()
    } finally {
      fill.mockRestore()
    }
  })

  it('throws no-prf for a detached prf buffer', async () => {
    stubCredentials({
      get: vi
        .fn()
        .mockResolvedValue(credential({ results: { first: detachedBuffer(32) } })),
    })
    const error = await getPrfOutput({ rpId: 'signer.test', salt }).catch(
      (caught: unknown) => caught
    )
    expect(error).toBeInstanceOf(PasskeyError)
    expect(error).toMatchObject({ code: 'no-prf' })
  })

  it.each([0, 16, 31, 33, 64])(
    'throws no-prf for a %i-byte prf output and zeroes it',
    async (length) => {
      const source = new Uint8Array(length).fill(9)
      stubCredentials({
        get: vi
          .fn()
          .mockResolvedValue(credential({ results: { first: source.buffer } })),
      })
      const error = await getPrfOutput({ rpId: 'signer.test', salt }).catch(
        (caught: unknown) => caught
      )
      expect(error).toBeInstanceOf(PasskeyError)
      expect(error).toMatchObject({ code: 'no-prf' })
      expect(source).toEqual(new Uint8Array(length))
    }
  )
})

describe('detectPasskeySupport', () => {
  it('detects insecure-context', async () => {
    stubSupportEnvironment({ secure: false })
    await expect(detectPasskeySupport()).resolves.toEqual({
      supported: false,
      reason: 'insecure-context',
    })
  })

  it('detects no-webauthn', async () => {
    stubSupportEnvironment({ webauthn: false })
    await expect(detectPasskeySupport()).resolves.toEqual({
      supported: false,
      reason: 'no-webauthn',
    })
  })

  it('detects no-platform-authenticator when it is unavailable', async () => {
    stubSupportEnvironment({ platform: async () => false })
    await expect(detectPasskeySupport()).resolves.toEqual({
      supported: false,
      reason: 'no-platform-authenticator',
    })
  })

  it('detects no-platform-authenticator when the check throws', async () => {
    stubSupportEnvironment({
      platform: async () => {
        throw new Error('boom')
      },
    })
    await expect(detectPasskeySupport()).resolves.toEqual({
      supported: false,
      reason: 'no-platform-authenticator',
    })
  })

  it('detects no-prf when capabilities report it missing', async () => {
    stubSupportEnvironment({
      capabilities: async () => ({ 'extension:prf': false }),
    })
    await expect(detectPasskeySupport()).resolves.toEqual({
      supported: false,
      reason: 'no-prf',
    })
  })

  it('reports supported when prf is available', async () => {
    stubSupportEnvironment({
      capabilities: async () => ({ 'extension:prf': true }),
    })
    await expect(detectPasskeySupport()).resolves.toEqual({ supported: true })
  })

  it('reports supported when the capabilities check fails', async () => {
    stubSupportEnvironment({
      capabilities: async () => {
        throw new Error('boom')
      },
    })
    await expect(detectPasskeySupport()).resolves.toEqual({ supported: true })
  })

  it('reports supported when capabilities are not exposed', async () => {
    stubSupportEnvironment({})
    await expect(detectPasskeySupport()).resolves.toEqual({ supported: true })
  })
})

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

describe('discarding a passkey that cannot be used', () => {
  const credentialIdB64 = base64Url(credentialIdBytes)

  function stubSignal(impl?: () => Promise<void>) {
    const signal = vi.fn(impl ?? (async () => undefined))
    vi.stubGlobal('PublicKeyCredential', { signalUnknownCredential: signal })
    return signal
  }

  it('asks the provider to drop the passkey it just made when the provider has no PRF', async () => {
    const signal = stubSignal()
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: false })),
    })

    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'no-prf',
    })

    expect(signal).toHaveBeenCalledTimes(1)
    expect(signal).toHaveBeenCalledWith({
      rpId: 'signer.test',
      credentialId: credentialIdB64,
    })
  })

  it('still reports no-prf when the browser has no signal API', async () => {
    vi.stubGlobal('PublicKeyCredential', {})
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: false })),
    })

    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'no-prf',
    })
  })

  it('still reports no-prf when the signal call fails', async () => {
    stubSignal(async () => {
      throw new Error('signal failed')
    })
    stubCredentials({
      create: vi.fn().mockResolvedValue(credential({ enabled: false })),
    })

    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'no-prf',
    })
  })

  it('keeps a passkey that works', async () => {
    const signal = stubSignal()
    stubCredentials({
      create: vi
        .fn()
        .mockResolvedValue(
          credential({ enabled: true, results: { first: prfBytes.slice().buffer } })
        ),
    })

    await createPasskey(CREATE_INPUT)

    expect(signal).not.toHaveBeenCalled()
  })

  it('has nothing to discard when creation itself failed', async () => {
    const signal = stubSignal()
    stubCredentials({ create: vi.fn().mockResolvedValue(null) })

    await expect(createPasskey(CREATE_INPUT)).rejects.toMatchObject({
      code: 'unknown',
    })

    expect(signal).not.toHaveBeenCalled()
  })
})


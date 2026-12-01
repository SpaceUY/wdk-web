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
const salt = Uint8Array.from({ length: 32 }, (_, i) => 100 + i)
const CREATE_INPUT = {
  rpId: 'signer.test',
  rpName: 'Example',
  label: 'me',
  salt,
}

function credential(prf: PrfResults | undefined): unknown {
  return { getClientExtensionResults: () => (prf === undefined ? {} : { prf }) }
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

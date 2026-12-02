import { describe, expect, it, vi } from 'vitest'
import {
  SeedDownloadError,
  createHttpBackupProvider,
  fromBackend,
  type HttpBackupProvider,
} from '../src/index.js'

const SEED = 'v1.AAAA_-aa.BBBB_-bb'
const SAFE = '0x6b87C33dF02111f0c27E47DbBF36D456dF48e3c0'

function fakeProvider(
  overrides: Partial<HttpBackupProvider> = {}
): HttpBackupProvider {
  return {
    uploadEncryptedKey: vi.fn(async () => {}),
    downloadEncryptedKey: vi.fn(async () => SEED),
    ...overrides,
  }
}

describe('fromBackend', () => {
  it('load downloads with the request and returns the seed', async () => {
    const provider = fakeProvider()
    const source = fromBackend(provider)
    const request = { accessToken: 'tok' }
    expect(await source.load({ safeAddress: SAFE, request })).toBe(SEED)
    expect(provider.downloadEncryptedKey).toHaveBeenCalledWith(request)
  })

  it('load turns a null download into SeedDownloadError not-found', async () => {
    const source = fromBackend(
      fakeProvider({ downloadEncryptedKey: async () => null })
    )
    const error = await source
      .load({ safeAddress: SAFE, request: {} })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SeedDownloadError)
    expect((error as SeedDownloadError).code).toBe('not-found')
  })

  it('load propagates provider errors unchanged', async () => {
    const failure = new SeedDownloadError('unauthorized')
    const source = fromBackend(
      fakeProvider({
        downloadEncryptedKey: async () => {
          throw failure
        },
      })
    )
    await expect(source.load({ safeAddress: SAFE, request: {} })).rejects.toBe(
      failure
    )
  })

  it('save uploads the seed with the request', async () => {
    const provider = fakeProvider()
    const source = fromBackend(provider)
    const request = { accessToken: 'tok' }
    await source.save?.({ safeAddress: SAFE, encryptedSeed: SEED, request })
    expect(provider.uploadEncryptedKey).toHaveBeenCalledWith(SEED, request, SAFE)
  })

  it('works end to end over a stub fetch', async () => {
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'GET'
        ? new Response(JSON.stringify({ encryptedSeed: SEED }), {
            status: 200,
          })
        : new Response(null, { status: 404 })) as typeof fetch
    const source = fromBackend(
      createHttpBackupProvider({
        url: 'https://backup.example/seed',
        fetchImpl,
      })
    )
    expect(await source.load({ safeAddress: SAFE, request: {} })).toBe(SEED)
    const error = await source
      .save?.({ safeAddress: SAFE, encryptedSeed: SEED, request: {} })
      .catch((e: unknown) => e)
    expect((error as SeedDownloadError).code).toBe('not-found')
  })

  it('source error messages carry no seed or token', async () => {
    const source = fromBackend(
      fakeProvider({ downloadEncryptedKey: async () => null })
    )
    const error = (await source
      .load({ safeAddress: SAFE, request: { accessToken: 'tok-secret' } })
      .catch((e: unknown) => e)) as Error
    expect(error.message).not.toContain('tok-secret')
    expect(error.message).not.toContain(SAFE)
  })
})

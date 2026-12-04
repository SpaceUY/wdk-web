// Runs in jsdom and imports the modules it tests directly, never the signer barrel.
import { describe, expect, it, vi } from 'vitest'
import {
  InvalidSeedFormatError,
  PasskeyError,
  WrongPasskeyError,
} from '@space-uy/wdk-web-passkey'
import { toFailure } from '../../../src/signer/reasons.js'
import {
  SeedUnavailableError,
  cached,
  fromRequest,
} from '../../../src/signer/runtime/seed-sources.js'

const SAFE = `0x${'1a'.repeat(20)}`
const SEED = 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB'
const OTHER_SEED = 'v1.CCCCCCCCCCCCCCCC.DDDDDDDDDDDDDDDDDDDDDDDD'

function memoryStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get: vi.fn(async (address: string) => map.get(address) ?? null),
    put: vi.fn(async (address: string, seed: string) => {
      map.set(address, seed)
    }),
    delete: vi.fn(async (address: string) => {
      map.delete(address)
    }),
  }
}

describe('fromRequest', () => {
  it('returns the encrypted seed of the request', async () => {
    await expect(
      fromRequest().load({ safeAddress: SAFE, request: { encryptedSeed: SEED } })
    ).resolves.toBe(SEED)
  })

  it('throws SeedUnavailableError without one, which maps to seed-unavailable', async () => {
    const error = await fromRequest()
      .load({ safeAddress: SAFE, request: { accessToken: 'token' } })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SeedUnavailableError)
    expect(toFailure(error)).toEqual({
      code: 'seed-unavailable',
      reason: 'the encrypted seed is not available',
      kind: 'no-backup',
    })
  })

  it('cannot save', () => {
    expect(fromRequest().save).toBeUndefined()
  })
})

describe('cached', () => {
  it('returns the store hit without calling the source', async () => {
    const store = memoryStore({ [SAFE]: SEED })
    const source = { load: vi.fn(async () => OTHER_SEED) }
    await expect(
      cached(source, store).load({ safeAddress: SAFE, request: {} })
    ).resolves.toBe(SEED)
    expect(source.load).not.toHaveBeenCalled()
  })

  it('on a miss loads from the source with the same input and stores the result', async () => {
    const store = memoryStore()
    const source = { load: vi.fn(async () => SEED) }
    const input = { safeAddress: SAFE, request: { accessToken: 'token' } }
    await expect(cached(source, store).load(input)).resolves.toBe(SEED)
    expect(source.load).toHaveBeenCalledWith(input)
    expect(store.put).toHaveBeenCalledWith(SAFE, SEED)
  })

  it('stores nothing when the source fails', async () => {
    const store = memoryStore()
    const source = {
      load: vi.fn(async (): Promise<string> => {
        throw new SeedUnavailableError()
      }),
    }
    await expect(
      cached(source, store).load({ safeAddress: SAFE, request: {} })
    ).rejects.toBeInstanceOf(SeedUnavailableError)
    expect(store.put).not.toHaveBeenCalled()
  })

  it('saves through the source and into the store', async () => {
    const store = memoryStore()
    const save = vi.fn(async () => undefined)
    const input = { safeAddress: SAFE, encryptedSeed: SEED, request: {} }
    await cached({ load: async () => SEED, save }, store).save?.(input)
    expect(save).toHaveBeenCalledWith(input)
    expect(store.map.get(SAFE)).toBe(SEED)
  })

  it('saves into the store when the source cannot save', async () => {
    const store = memoryStore()
    await cached(fromRequest(), store).save?.({
      safeAddress: SAFE,
      encryptedSeed: SEED,
      request: {},
    })
    expect(store.map.get(SAFE)).toBe(SEED)
  })
})

// reasons.ts matches errors by name: these are the real classes, so one that
// forgets to set its name cannot silently degrade to `failed`.
describe('toFailure with the real error classes', () => {
  it('maps the passkey package errors', () => {
    expect(toFailure(new WrongPasskeyError())).toMatchObject({
      code: 'wrong-wallet',
      kind: 'wrong-wallet',
    })
    expect(toFailure(new PasskeyError('cancelled'))).toMatchObject({
      code: 'cancelled',
    })
    expect(toFailure(new PasskeyError('no-prf'))).toMatchObject({
      code: 'unsupported',
      kind: 'unsupported',
    })
    expect(toFailure(new PasskeyError('unknown'))).toMatchObject({
      code: 'failed',
    })
    expect(toFailure(new InvalidSeedFormatError())).toMatchObject({
      code: 'failed',
    })
  })

  it('maps SeedUnavailableError', () => {
    expect(toFailure(new SeedUnavailableError())).toMatchObject({
      code: 'seed-unavailable',
      kind: 'no-backup',
    })
  })
})

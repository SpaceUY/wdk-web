import {
  InvalidSeedFormatError,
  WrongPasskeyError,
  decryptSeed,
  prfSalt,
  type EncryptedSeedStore,
} from '@spaceuy/wdk-web-passkey'
import type { SeedRequest, SeedSource } from '../../protocol/index.js'
import {
  GENERIC_REASON,
  SignerFailure,
  WRONG_WALLET_REASON,
  ignoreErrorsAsync,
} from '../reasons.js'
import type { FlowContext } from './runtime.js'

// The request carried no encrypted seed although the signer reads it from
// there. toFailure maps it by name to `seed-unavailable`.
export class SeedUnavailableError extends Error {
  readonly code = 'seed-unavailable'

  constructor() {
    super('The encrypted seed is not available')
    this.name = 'SeedUnavailableError'
  }
}

// The host passes the encrypted seed with every request.
export function fromRequest(): SeedSource {
  return {
    async load({ request }) {
      if (request.encryptedSeed === undefined) throw new SeedUnavailableError()
      return request.encryptedSeed
    },
  }
}

// The local store first; on a miss, the source, and the result is stored.
// Keys are lowercase Safe addresses, as the runtime passes them.
export function cached(
  source: SeedSource,
  store: EncryptedSeedStore
): SeedSource {
  return {
    async load(input) {
      const hit = await store.get(input.safeAddress)
      if (hit !== null) return hit
      const encryptedSeed = await source.load(input)
      await store.put(input.safeAddress, encryptedSeed)
      return encryptedSeed
    },
    async save(input) {
      await source.save?.(input)
      await store.put(input.safeAddress, input.encryptedSeed)
    },
  }
}

// Only the fields a seed source may read.
export function seedRequest(req: SeedRequest): SeedRequest {
  return {
    ...(req.encryptedSeed !== undefined && { encryptedSeed: req.encryptedSeed }),
    ...(req.accessToken !== undefined && { accessToken: req.accessToken }),
  }
}

const PRF_BYTES = 32

// What a flow does with the opened seed: 'mismatch' when the seed belongs to
// another wallet than the request names, so nothing was done.
export type WalletAttempt<T> = 'mismatch' | { ok: T }

const noop = (): void => undefined

function wipe(buffer: ArrayBuffer): void {
  new Uint8Array(buffer).fill(0)
}

// load the seed → passkey → decrypt → act. A seed that the passkey cannot open
// or that opens another wallet ends with wrong-wallet. When a local store is
// configured the stored copy may be stale: it is dropped and the seed loaded
// once more; a different seed gets one more try with the same PRF (no second
// prompt). The PRF bytes are wiped on every exit, also when the prompt answers
// after the request gave up.
export async function openWallet<T>(
  ctx: FlowContext,
  input: { safeAddress: string; request: SeedRequest },
  act: (mnemonic: string) => Promise<WalletAttempt<T>>
): Promise<T> {
  const { deps, flow } = ctx
  const load = (): Promise<string> =>
    flow.guard(
      deps.seedSource.load({
        safeAddress: input.safeAddress,
        request: input.request,
      })
    )
  const encrypted = await load()
  const salt = await flow.guard(prfSalt(deps.seedFormat))
  const prfRequest = deps.passkey.getPrf({ rpId: deps.rpId, salt })
  let prf: ArrayBuffer
  try {
    prf = await flow.race(prfRequest)
  } catch (error) {
    prfRequest.then(wipe).catch(noop)
    throw error
  }
  try {
    flow.check()
    if (prf.byteLength !== PRF_BYTES) {
      throw new SignerFailure('failed', GENERIC_REASON)
    }
    const attempt = async (seed: string): Promise<WalletAttempt<T>> => {
      let mnemonic: string
      try {
        mnemonic = await flow.guard(decryptSeed(seed, prf, deps.seedFormat))
      } catch (error) {
        if (
          error instanceof WrongPasskeyError ||
          error instanceof InvalidSeedFormatError
        ) {
          return 'mismatch'
        }
        throw error
      }
      return flow.guard(act(mnemonic))
    }
    let outcome = await attempt(encrypted)
    const store = deps.seedStore
    if (outcome === 'mismatch' && store !== undefined) {
      await flow.guard(
        ignoreErrorsAsync(() => store.delete(input.safeAddress))
      )
      const reloaded = await load()
      if (reloaded !== encrypted) outcome = await attempt(reloaded)
    }
    if (outcome === 'mismatch') {
      throw new SignerFailure('wrong-wallet', WRONG_WALLET_REASON)
    }
    return outcome.ok
  } finally {
    wipe(prf)
  }
}

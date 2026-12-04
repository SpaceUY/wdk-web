import {
  InvalidSeedFormatError,
  WrongPasskeyError,
  decryptSeed,
  prfSalt,
  type EncryptedSeedStore,
} from '@space-uy/wdk-web-passkey'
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

type Layers = { source: SeedSource; store: EncryptedSeedStore }

// What a cached() source wraps, so the runtime can tell a stored seed from a
// loaded one and reload from the source without the store.
const layers = new WeakMap<SeedSource, Layers>()

// The local store first; on a miss, the source, and the result is stored.
// Keys are lowercase Safe addresses, as the runtime passes them. The runtime
// reads the two layers itself, and stores a seed only once it opened the
// expected wallet.
export function cached(
  source: SeedSource,
  store: EncryptedSeedStore
): SeedSource {
  const wrapper: SeedSource = {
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
  layers.set(wrapper, { source, store })
  return wrapper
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
// or that opens another wallet ends with wrong-wallet. Only a seed that came
// from the local store of a cached() source may be stale: then the seed is
// loaded once more from the source alone and gets one more try with the same
// PRF (no second prompt). The stored copy is replaced only once the reloaded
// seed opened the expected wallet; until then it is never deleted or
// overwritten, so a wrong passkey leaves it as it was. The PRF bytes are wiped
// on every exit, also when the prompt answers after the request gave up.
export async function openWallet<T>(
  ctx: FlowContext,
  input: { safeAddress: string; request: SeedRequest },
  act: (mnemonic: string) => Promise<WalletAttempt<T>>
): Promise<T> {
  const { deps, flow } = ctx
  const layer = layers.get(deps.seedSource)
  const source = layer?.source ?? deps.seedSource
  const load = (): Promise<string> =>
    source.load({ safeAddress: input.safeAddress, request: input.request })
  const stored =
    layer === undefined
      ? null
      : await flow.guard(layer.store.get(input.safeAddress))
  const encrypted = stored ?? (await flow.guard(load()))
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
    // Writes a seed that just opened the expected wallet. Not awaited: after
    // a send, the host must hear execute-sent whatever the store does.
    const keep = (seed: string): void => {
      if (layer === undefined) return
      void ignoreErrorsAsync(() => layer.store.put(input.safeAddress, seed))
    }
    const first = await attempt(encrypted)
    if (first !== 'mismatch') {
      if (stored === null) keep(encrypted)
      return first.ok
    }
    if (stored !== null) {
      // A reload that fails counts as no better seed.
      const reloaded = await flow.guard(
        Promise.resolve()
          .then(load)
          .catch(() => null)
      )
      if (reloaded !== null && reloaded !== stored) {
        const second = await attempt(reloaded)
        if (second !== 'mismatch') {
          keep(reloaded)
          return second.ok
        }
      }
    }
    throw new SignerFailure('wrong-wallet', WRONG_WALLET_REASON)
  } finally {
    wipe(prf)
  }
}

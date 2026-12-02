import type { HostToSigner } from '../../protocol/index.js'
import { CANCELLED_REASON, SignerFailure, ignoreErrors } from '../reasons.js'
import type { SignerUi } from '../ui-port.js'
import type { FlowContext } from './runtime.js'
import { openWallet, seedRequest } from './seed-sources.js'

type RevealRequest = Extract<HostToSigner, { type: 'reveal-request' }>

// How a phrase on screen ended: the user is done, it timed out, the page was
// hidden, a new request replaced it, the host cancelled it, the runtime
// stopped, or the screen failed.
export type PhraseEnd =
  | 'done'
  | 'timeout'
  | 'hidden'
  | 'replaced'
  | 'host'
  | 'stopped'
  | 'error'

export type PhraseHandle = { end(reason: PhraseEnd): void }

// Shows the words until the first end. Every end wipes the screen at once,
// then reports once. The words exist only in this screen: they are never
// posted, logged or put in an error.
export function startPhrase(input: {
  ui: SignerUi
  words: readonly string[]
  timeoutMs: number
  onEnd(reason: PhraseEnd): void
}): PhraseHandle {
  let ended = false
  const end = (reason: PhraseEnd): void => {
    if (ended) return
    ended = true
    clearTimeout(timer)
    ignoreErrors(() => input.ui.wipe())
    input.onEnd(reason)
  }
  const timer = setTimeout(() => end('timeout'), input.timeoutMs)
  let shown: Promise<'done'>
  try {
    shown = input.ui.showPhrase({
      words: input.words,
      expiresInMs: input.timeoutMs,
    })
  } catch (error) {
    shown = Promise.reject(error)
  }
  shown.then(
    () => end('done'),
    () => end('error')
  )
  return { end }
}

// Resolves once the phrase is on screen (handed to `show`); the runtime then
// owns it until it ends. A throw means nothing was shown.
export async function handleReveal(
  req: RevealRequest,
  ctx: FlowContext,
  show: (words: readonly string[]) => void
): Promise<void> {
  const { deps, flow, network } = ctx
  const safe = req.expectedAddress.toLowerCase()
  const answer = await flow.ask(() => deps.ui.showRevealIntro())
  if (answer === 'cancel') {
    throw new SignerFailure('cancelled', CANCELLED_REASON)
  }
  deps.ui.showWorking({ step: 'open' })
  const words = await openWallet(
    ctx,
    {
      safeAddress: safe,
      request: seedRequest(req),
    },
    (mnemonic) =>
      deps.wallet.withOwner(mnemonic, async (owner) => {
        const safeAddress = deps.wallet
          .predictSafeAddress(owner.address, network)
          .toLowerCase()
        if (safeAddress !== safe) return 'mismatch' as const
        return { ok: mnemonic.split(' ') }
      })
  )
  flow.check()
  show(words)
}

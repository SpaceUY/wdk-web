import type { HostToSigner } from '../../protocol/index.js'
import { presentMessage } from '../presenter.js'
import { CANCELLED_REASON, SignerFailure, ignoreErrors } from '../reasons.js'
import type { FlowContext } from './runtime.js'
import { openWallet, seedRequest } from './seed-sources.js'

export const INVALID_REQUEST_REASON = 'invalid request'

// D18: a personal-sign over exactly 32 bytes is what Safe reads as an eth_sign
// signature over a transaction hash, so such a message is never signed.
const REFUSED_MESSAGE_BYTES = 32
// Something a person can see: not whitespace and not a format character.
const VISIBLE = /[^\p{White_Space}\p{Cf}]/u

// The runtime checks this itself, so a message that got past the protocol
// validator is still refused before any screen or passkey prompt.
export function isSignableMessage(message: string): boolean {
  if (!VISIBLE.test(message)) return false
  return new TextEncoder().encode(message).length !== REFUSED_MESSAGE_BYTES
}

type SignMessageRequest = Extract<
  HostToSigner,
  { type: 'sign-message-request' }
>

// Resolves after message-signed is posted. A throw means nothing was posted.
export async function handleSignMessage(
  req: SignMessageRequest,
  ctx: FlowContext
): Promise<void> {
  const { deps, flow, network, post } = ctx
  if (!isSignableMessage(req.message)) {
    throw new SignerFailure('invalid-request', INVALID_REQUEST_REASON)
  }
  const safe = req.expectedAddress.toLowerCase()
  const view = presentMessage({
    message: req.message,
    safeAddress: safe,
    hostOrigin: deps.hostOrigin,
    locale: ctx.locale,
  })
  const answer = await flow.ask(() => deps.ui.showConfirm({ view }))
  if (answer === 'cancel') {
    throw new SignerFailure('cancelled', CANCELLED_REASON)
  }
  deps.ui.showWorking({ step: 'sign' })
  const signed = await openWallet(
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
        flow.check()
        return {
          ok: {
            signature: await owner.signPersonalMessage(req.message),
            ownerAddress: owner.address,
            safeAddress,
          },
        }
      })
  )
  flow.check()
  post({ v: 1, type: 'message-signed', id: req.id, ...signed })
  ignoreErrors(() => deps.ui.showResult({ status: 'signed' }))
}

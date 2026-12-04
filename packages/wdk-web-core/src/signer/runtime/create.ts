// ported from REF/packages/wdk-web-core/src/signer/create.ts
import { encryptSeed, prfSalt } from '@space-uy/wdk-web-passkey'
import type { HostToSigner } from '../../protocol/index.js'
import {
  CANCELLED_REASON,
  GENERIC_REASON,
  SignerFailure,
  ignoreErrors,
  ignoreErrorsAsync,
} from '../reasons.js'
import type { BaseContext } from './runtime.js'
import { INVALID_REQUEST_REASON, isSignableMessage } from './sign-message.js'

export const CLOSE_DELAY_MS = 1500

const PRF_BYTES = 32
const SAFE_ADDRESS = /^0x[0-9a-f]{40}$/

type CreateContext = Extract<HostToSigner, { type: 'create-context' }>

// After stop() the popup is going away: nothing is stored, saved or posted.
function stopGuard(ctx: BaseContext): void {
  if (ctx.stopped()) throw new SignerFailure('cancelled', CANCELLED_REASON)
}

// Resolves after wallet-created is posted. Any throw means nothing was posted.
export async function handleCreate(
  req: CreateContext,
  ctx: BaseContext
): Promise<void> {
  const { deps, network, post } = ctx
  // D18: checked again here, whatever the validator let through.
  if (!isSignableMessage(req.challenge.message)) {
    throw new SignerFailure('invalid-request', INVALID_REQUEST_REASON)
  }
  if ((await deps.ui.showCreate({ label: req.label })) === 'cancel') {
    throw new SignerFailure('cancelled', CANCELLED_REASON)
  }
  deps.ui.showWorking({ step: 'create' })
  const salt = await prfSalt(deps.seedFormat)
  const created = await deps.passkey.create({
    rpId: deps.rpId,
    rpName: deps.rpName,
    label: req.label,
    salt,
  })
  // Chrome returns no PRF at creation: ask once more, for this passkey only.
  const prf =
    created.prfOutputAtCreate ??
    (await deps.passkey.getPrf({
      rpId: deps.rpId,
      salt,
      ...(created.credentialId !== undefined && {
        credentialId: created.credentialId,
      }),
    }))
  try {
    stopGuard(ctx)
    if (prf.byteLength !== PRF_BYTES) {
      throw new SignerFailure('failed', GENERIC_REASON)
    }
    const mnemonic = deps.wallet.generateMnemonic()
    const encryptedSeed = await encryptSeed(mnemonic, prf, deps.seedFormat)
    const { ownerAddress, ownerSignature } = await deps.wallet.withOwner(
      mnemonic,
      async (owner) => ({
        ownerAddress: owner.address,
        ownerSignature: await owner.signPersonalMessage(req.challenge.message),
      })
    )
    const safeAddress = deps.wallet
      .predictSafeAddress(ownerAddress, network)
      .toLowerCase()
    if (!SAFE_ADDRESS.test(safeAddress)) {
      throw new SignerFailure('failed', GENERIC_REASON)
    }
    stopGuard(ctx)
    const store = deps.seedStore
    await store?.put(safeAddress, encryptedSeed)
    try {
      await deps.seedSource.save?.({
        safeAddress,
        encryptedSeed,
        request: req.accessToken === undefined ? {} : { accessToken: req.accessToken },
      })
    } catch (error) {
      // The host never learns this wallet: leave no stored copy behind. The
      // key is the Safe of a mnemonic generated just now, so it held nothing.
      if (store !== undefined) {
        await ignoreErrorsAsync(() => store.delete(safeAddress))
      }
      throw error
    }
    post({
      v: 1,
      type: 'wallet-created',
      safeAddress,
      ownerAddress,
      ownerSignature,
      nonce: req.challenge.nonce,
      encryptedSeed,
    })
    ignoreErrors(() => deps.ui.showResult({ status: 'created' }))
  } finally {
    new Uint8Array(prf).fill(0)
  }
}

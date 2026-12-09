// ported from REF/packages/wdk-web-core/src/signer/execute.ts
import type { Call, HostToSigner } from '../../protocol/index.js'
import { DEFAULT_DECODERS, type DecodedCall } from '../decoders/index.js'
import { checkCalls } from '../policies.js'
import { createDefaultPresenter, type ConfirmView } from '../presenter.js'
import {
  CANCELLED_REASON,
  GENERIC_REASON,
  SignerFailure,
  ignoreErrors,
} from '../reasons.js'
import type { BaseContext, FlowContext } from './runtime.js'
import { openWallet, seedRequest } from './seed-sources.js'

export const WAIT_TIMEOUT_MS = 120_000
export const WAIT_POLL_MS = 3_000
// waitForUserOperation can hang on a stuck bundler request, so the runtime
// answers on its own clock a little after the wait timeout.
export const WAIT_GRACE_MS = 5_000

export const NO_NETWORK_REASON = 'this signer cannot send transactions'
export const NO_RULES_REASON = 'no policy rules are configured'
export const DENIED_REASON = 'the transaction is not allowed by policy'

const HASH = /^0x[0-9a-fA-F]{64}$/

type ExecuteRequest = Extract<HostToSigner, { type: 'execute-request' }>
type WaitOutcome = {
  status: 'confirmed' | 'failed' | 'timeout'
  txHash?: string
}

// The rules engine names its refusal by class name; nothing else of the error
// (operation, rule names, message) reaches the host.
function isPolicyViolation(error: unknown): boolean {
  return error instanceof Error && error.name === 'PolicyViolationError'
}

function waitForOutcome(
  ctx: BaseContext,
  userOpHash: string
): Promise<WaitOutcome> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve({ status: 'timeout' }),
      WAIT_TIMEOUT_MS + WAIT_GRACE_MS
    )
    const settle = (outcome: WaitOutcome): void => {
      clearTimeout(timer)
      resolve(outcome)
    }
    try {
      ctx.deps.wallet
        .waitForUserOperation({
          network: ctx.network,
          userOpHash,
          timeoutMs: WAIT_TIMEOUT_MS,
          pollMs: WAIT_POLL_MS,
        })
        .then(settle, () => settle({ status: 'timeout' }))
    } catch {
      settle({ status: 'timeout' })
    }
  })
}

// Never throws: the request already left, so it must end with execute-status.
async function finish(
  req: ExecuteRequest,
  userOpHash: string,
  ctx: FlowContext
): Promise<void> {
  const { deps, post } = ctx
  // After release() a newer request may own the screen: only the owner shows.
  const showResult = (status: 'sent' | WaitOutcome['status']): void => {
    if (ctx.ownsScreen?.() === false) return
    ignoreErrors(() => deps.ui.showResult({ status }))
  }
  showResult('sent')
  const outcome = await waitForOutcome(ctx, userOpHash)
  const txHash =
    outcome.txHash !== undefined && HASH.test(outcome.txHash)
      ? outcome.txHash
      : undefined
  post({
    v: 1,
    type: 'execute-status',
    id: req.id,
    status: outcome.status,
    ...(txHash !== undefined && { txHash }),
  })
  showResult(outcome.status)
}

// A presenter that throws or rejects fails the request closed, with a fixed
// reason: nothing the presenter says reaches the host.
function buildView(
  ctx: FlowContext,
  items: { call: Call; decoded: DecodedCall }[],
  safe: string,
  attestation: string | undefined
): Promise<ConfirmView> {
  const { deps } = ctx
  const present = deps.present ?? createDefaultPresenter({ asset: deps.asset })
  return Promise.resolve()
    .then(() =>
      present({
        calls: items,
        safeAddress: safe,
        chainId: ctx.network.chainId,
        locale: ctx.locale,
        hostOrigin: deps.hostOrigin,
        gas: ctx.network.gas,
        ...(attestation !== undefined && { attestation }),
      })
    )
    .catch(() => {
      throw new SignerFailure('failed', GENERIC_REASON)
    })
}

// Resolves once execute-status is posted; the signer is released at
// execute-sent. A throw before execute-sent means nothing was posted; the
// runtime answers with rejected, or stays silent when the host cancelled.
export async function handleExecute(
  req: ExecuteRequest,
  ctx: FlowContext
): Promise<void> {
  const { deps, flow } = ctx
  if (!ctx.canExecute) {
    throw new SignerFailure('unsupported', NO_NETWORK_REASON)
  }
  // Display safety: every call must be decoded, or the whole batch is refused.
  const checked = checkCalls(
    req.calls,
    deps.policies.decoders ?? DEFAULT_DECODERS
  )
  if (!checked.ok) throw new SignerFailure('denied-by-policy', checked.reason)
  // With no rules the wallet would hand out an ungoverned account.
  const rules = deps.policies.rules
  if (rules.length === 0) {
    throw new SignerFailure('denied-by-policy', NO_RULES_REASON)
  }
  const safe = req.expectedAddress.toLowerCase()
  const view = await flow.guard(buildView(ctx, checked.decoded, safe, req.attestation))
  const answer = await flow.ask(() => deps.ui.showConfirm({ view }))
  if (answer === 'cancel') {
    throw new SignerFailure('cancelled', CANCELLED_REASON)
  }

  deps.ui.showWorking({ step: 'open' })
  let userOpHash: string
  try {
    const sent = await openWallet(
      ctx,
      { safeAddress: safe, request: seedRequest(req) },
      (mnemonic) =>
        deps.wallet.withSafeAccount(
          mnemonic,
          ctx.network,
          async (account) => {
            if (account.address.toLowerCase() !== safe) {
              return 'mismatch' as const
            }
            flow.commit()
            ignoreErrors(() => deps.ui.showWorking({ step: 'send' }))
            return { ok: await account.sendCalls(req.calls) }
          },
          { policies: rules }
        )
    )
    userOpHash = sent.userOpHash
  } catch (error) {
    if (isPolicyViolation(error)) {
      throw new SignerFailure('denied-by-policy', DENIED_REASON)
    }
    throw error
  }

  ctx.post({ v: 1, type: 'execute-sent', id: req.id, userOpHash })
  // The host holds the hash now: free the signer, the status follows detached.
  ctx.released?.()
  await finish(req, userOpHash, ctx)
}

import WDK from '@tetherto/wdk'
import WdkPolicies, { type Policy } from '@tetherto/wdk-policies'
import WalletManagerEvm, {
  WalletAccountReadOnlyEvm,
} from '@tetherto/wdk-wallet-evm'
import WalletManagerEvmErc4337, {
  WalletAccountReadOnlyEvmErc4337,
} from '@tetherto/wdk-wallet-evm-erc-4337'
import type { Call } from '../../protocol/index.js'
import { toWdkConfig, type NetworkConfig } from './network.js'

export type WdkPolicy = Policy

export type OwnerHandle = {
  address: string
  signPersonalMessage(message: string): Promise<string>
}

export type SafeAccount = {
  address: string
  sendCalls(calls: readonly Call[]): Promise<{ userOpHash: string; fee?: bigint }>
}

// The wallet key WDK registers the Safe under; policies bind to it.
const WALLET = 'ethereum'
const MNEMONIC_WORDS = 24

// WDK types registerWallet against the base WalletManager and its generic
// config; the 4337 manager and its config are a narrower pair of the same shape.
type RegisterWallet = Parameters<WDK['registerWallet']>
const SafeWalletManager =
  WalletManagerEvmErc4337 as unknown as RegisterWallet[1]

export function generateMnemonic(): string {
  return WDK.getRandomSeedPhrase(MNEMONIC_WORDS)
}

// The mnemonic is a JS string and cannot be wiped. It only enters these
// functions, is never kept past the callback, and dispose() wipes derived keys.
export async function withOwner<T>(
  mnemonic: string,
  fn: (owner: OwnerHandle) => Promise<T>
): Promise<T> {
  const manager = new WalletManagerEvm(mnemonic, {})
  try {
    const account = await manager.getAccount(0)
    const address = await account.getAddress()
    return await fn({
      address,
      signPersonalMessage: (message) => account.sign(message),
    })
  } finally {
    manager.dispose()
  }
}

// EIP-191 check against the address; no provider needed. A malformed
// signature is a failed verification, not an error.
export async function verifyPersonalMessage(input: {
  address: string
  message: string
  signature: string
}): Promise<boolean> {
  try {
    const reader = new WalletAccountReadOnlyEvm(input.address, {})
    return await reader.verify(input.message, input.signature)
  } catch {
    return false
  }
}

// Built through WDK so wdk-policies can govern the account: with policies the
// account handed out is the policy proxy, and a DENY throws
// PolicyViolationError before the wallet touches the network.
export async function withSafeAccount<T>(
  mnemonic: string,
  network: NetworkConfig,
  fn: (account: SafeAccount) => Promise<T>,
  options?: { policies?: readonly WdkPolicy[] }
): Promise<T> {
  const wdk = new WDK(mnemonic).registerWallet(
    WALLET,
    SafeWalletManager,
    toWdkConfig(network) as unknown as RegisterWallet[2]
  )
  let policies: WdkPolicies | undefined
  try {
    if (options?.policies) {
      policies = new WdkPolicies()
      policies.attach(wdk, WALLET).register([...options.policies])
    }
    const account = await wdk.getAccount(WALLET, 0)
    const address = await account.getAddress()
    return await fn({
      address,
      sendCalls: async (calls) => {
        // Plain data only: the policy engine structuredClones the arguments.
        const result = await account.sendTransaction(
          calls.map((call) => ({
            to: call.to,
            value: BigInt(call.value),
            data: call.data,
          }))
        )
        return { userOpHash: result.hash, fee: result.fee }
      },
    })
  } finally {
    try {
      policies?.dispose()
    } finally {
      wdk.dispose()
    }
  }
}

export function predictSafeAddress(
  ownerAddress: string,
  network: NetworkConfig
): string {
  return WalletAccountReadOnlyEvmErc4337.predictSafeAddress(
    ownerAddress,
    toWdkConfig(network)
  )
}

// A bundler that answers with an error this many times in a row is not going to answer: report
// `failed` instead of making the user wait for the whole timeout.
const MAX_CONSECUTIVE_RECEIPT_ERRORS = 5
// Floor for the polling interval, so a zero or tiny `pollMs` cannot hammer the bundler.
const MIN_POLL_MS = 500

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitForUserOperation(input: {
  network: NetworkConfig
  userOpHash: string
  timeoutMs: number
  pollMs: number
}): Promise<{ status: 'confirmed' | 'failed' | 'timeout'; txHash?: string }> {
  // A receipt is looked up by hash on the bundler alone, so the reader needs no
  // Safe address.
  const reader = new WalletAccountReadOnlyEvmErc4337(
    undefined as unknown as string,
    toWdkConfig(input.network)
  )
  const deadline = Date.now() + input.timeoutMs
  const pollMs = Math.max(
    Number.isFinite(input.pollMs) ? input.pollMs : MIN_POLL_MS,
    MIN_POLL_MS
  )
  let consecutiveErrors = 0
  while (Date.now() < deadline) {
    let receipt: Awaited<ReturnType<typeof reader.getUserOperationReceipt>> | undefined
    try {
      receipt = await reader.getUserOperationReceipt(input.userOpHash)
      consecutiveErrors = 0
    } catch {
      consecutiveErrors += 1
      if (consecutiveErrors >= MAX_CONSECUTIVE_RECEIPT_ERRORS) {
        return { status: 'failed' }
      }
    }
    if (receipt) {
      return {
        status: receipt.success ? 'confirmed' : 'failed',
        txHash: receipt.receipt.transactionHash,
      }
    }
    await sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 0)))
  }
  return { status: 'timeout' }
}

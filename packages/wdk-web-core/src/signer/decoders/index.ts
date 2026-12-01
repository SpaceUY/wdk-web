import type { Call } from '../../protocol/index.js'
import { erc20ApproveDecoder, erc20TransferDecoder } from './erc20.js'
import { erc4626DepositDecoder, erc4626RedeemDecoder } from './erc4626.js'
import { erc7540RequestRedeemDecoder } from './erc7540.js'

export type DecodedCall =
  | { kind: 'erc20.transfer'; target: string; to: string; amount: bigint }
  | { kind: 'erc20.approve'; target: string; spender: string; amount: bigint }
  | {
      kind: 'erc4626.deposit'
      target: string
      assets: bigint
      receiver: string
    }
  | {
      kind: 'erc4626.redeem'
      target: string
      shares: bigint
      receiver: string
      owner: string
    }
  | {
      kind: 'erc7540.requestRedeem'
      target: string
      shares: bigint
      controller: string
      owner: string
    }

// null = this decoder does not understand the call.
export type CallDecoder = (call: Call) => DecodedCall | null
export { erc20ApproveDecoder, erc20TransferDecoder } from './erc20.js'
export { erc4626DepositDecoder, erc4626RedeemDecoder } from './erc4626.js'
export { erc7540RequestRedeemDecoder } from './erc7540.js'

export const DEFAULT_DECODERS: readonly CallDecoder[] = [
  erc20TransferDecoder,
  erc20ApproveDecoder,
  erc4626DepositDecoder,
  erc4626RedeemDecoder,
  erc7540RequestRedeemDecoder,
]

// null = undecodable. A decoder that throws counts as one that does not answer.
export function decodeCall(
  call: Call,
  decoders: readonly CallDecoder[] = DEFAULT_DECODERS
): DecodedCall | null {
  for (const decoder of decoders) {
    let decoded: DecodedCall | null
    try {
      decoded = decoder(call)
    } catch {
      continue
    }
    if (decoded) return decoded
  }
  return null
}

// The example's rules: the wallet may send one thing, an ERC-20 `transfer` of the configured asset
// with no native value. Every other write is refused, because a rule engine with no matching
// ALLOW rule denies (and with no asset configured there are no rules at all, so every write is
// refused). A real integrator replaces this file with its own rules.
import {
  decodeCall,
  type AssetDisplay,
  type SignerPolicies,
  type WdkPolicy,
} from '@space-uy/wdk-web-core/signer'

type CallLike = { to: string; value: bigint | string; data: string }

function isAssetTransfer(call: CallLike, asset: string): boolean {
  if (BigInt(call.value) !== 0n) return false
  const decoded = decodeCall({ to: call.to, value: '0', data: call.data })
  return decoded?.kind === 'erc20.transfer' && decoded.target === asset
}

export function examplePolicy(asset: AssetDisplay): WdkPolicy {
  const target = asset.address.toLowerCase()
  return {
    id: 'example-asset-transfers',
    name: `Transfer ${asset.symbol} only`,
    scope: 'project',
    rules: [
      {
        name: 'allow-asset-transfer',
        operation: 'sendTransaction',
        action: 'ALLOW',
        conditions: [
          // sendCalls hands the policy engine the whole batch as the first argument.
          ({ args }) => {
            const calls = args[0]
            return (
              Array.isArray(calls) &&
              calls.length > 0 &&
              calls.every((call: CallLike) => isAssetTransfer(call, target))
            )
          },
        ],
      },
    ],
  }
}

// null asset = nothing to allow: an empty rule list makes the signer refuse every write.
export function examplePolicies(asset: AssetDisplay | null): SignerPolicies {
  return { rules: asset === null ? [] : [examplePolicy(asset)] }
}

import type { EvmErc4337WalletConfig } from '@tetherto/wdk-wallet-evm-erc-4337'

export type GasConfig =
  | { mode: 'sponsored'; sponsorshipPolicyId?: string }
  | {
      mode: 'token'
      paymasterAddress: string
      paymasterToken: string
      maxFee: bigint
    }

export type NetworkConfig = {
  chainId: number
  rpcUrl: string
  bundlerUrl: string
  paymasterUrl: string
  entryPointAddress: string
  safeModulesVersion: '0.3.0'
  gas: GasConfig
}

// EntryPoint v0.7, the one the 0.3.0 Safe 4337 module targets.
const ENTRY_POINT_V07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'

// Nothing listens here (discard port on loopback): any call fails fast and never leaves the device.
const PLACEHOLDER_URL = 'http://127.0.0.1:9'

// The Safe address depends only on the owner key, the chain and the Safe modules version, so
// with placeholder endpoints the signer can still create wallets and sign messages. It cannot
// send transactions.
export function offlineNetwork(chainId: number): NetworkConfig {
  return {
    chainId,
    rpcUrl: PLACEHOLDER_URL,
    bundlerUrl: PLACEHOLDER_URL,
    paymasterUrl: PLACEHOLDER_URL,
    entryPointAddress: ENTRY_POINT_V07,
    safeModulesVersion: '0.3.0',
    gas: { mode: 'sponsored' },
  }
}

// The wallet library has no entry point option: it always targets EntryPoint v0.7. Refuse any
// other address instead of silently ignoring it. The message is fixed and carries no input.
function assertEntryPointV07(entryPointAddress: string): void {
  if (
    typeof entryPointAddress !== 'string' ||
    entryPointAddress.toLowerCase() !== ENTRY_POINT_V07.toLowerCase()
  ) {
    throw new Error('Unsupported entry point: only EntryPoint v0.7 is supported.')
  }
}

export function toWdkConfig(network: NetworkConfig): EvmErc4337WalletConfig {
  assertEntryPointV07(network.entryPointAddress)
  const common = {
    chainId: network.chainId,
    provider: network.rpcUrl,
    bundlerUrl: network.bundlerUrl,
    paymasterUrl: network.paymasterUrl,
    safeModulesVersion: network.safeModulesVersion,
  }
  const { gas } = network
  if (gas.mode === 'token') {
    return {
      ...common,
      isSponsored: false,
      paymasterAddress: gas.paymasterAddress,
      paymasterToken: { address: gas.paymasterToken },
      transferMaxFee: gas.maxFee,
      // sendCalls goes through sendTransaction, which checks this cap and not transferMaxFee.
      transactionMaxFee: gas.maxFee,
    }
  }
  return {
    ...common,
    isSponsored: true,
    ...(gas.sponsorshipPolicyId !== undefined && {
      sponsorshipPolicyId: gas.sponsorshipPolicyId,
    }),
  }
}

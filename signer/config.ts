// The signer's build-time settings, read from VITE_* variables (process env or .env.local).
// See the README for the full list.
import { seedLabels } from './seed'

export type Env = Record<string, string | undefined>

const viteEnv = (): Env => import.meta.env as unknown as Env

// ---------- integrator settings ----------

export type SignerSettings = {
  /** Derives every seed-encryption label. Required: changing it later locks users out of their seeds. */
  seedNamespace: string
  /** Shown on the signer's screens and as the passkey's relying-party name ("Acme"). */
  appName: string
  /** The site allowed to talk to the signer. */
  hostOrigin: string
  /** Optional extra line on the "can't unlock here" screen, e.g. "Use the Acme app to move funds." */
  unsupportedHint: string | null
}

export function readSettings(env: Env = viteEnv()): SignerSettings {
  const seedNamespace = env.VITE_WDK_SEED_NAMESPACE?.trim()
  if (!seedNamespace) {
    throw new Error('VITE_WDK_SEED_NAMESPACE is not set. Pick one per product (e.g. "acme-wdk") and never change it.')
  }
  seedLabels(seedNamespace) // validates it
  return {
    seedNamespace,
    appName: env.VITE_WDK_APP_NAME?.trim() || 'Wallet',
    hostOrigin: new URL(env.VITE_HOST_ORIGIN?.trim() || 'http://localhost:5173').origin,
    unsupportedHint: env.VITE_WDK_UNSUPPORTED_HINT?.trim() || null,
  }
}

// ---------- ERC-4337 network ----------

export type WdkNetworkConfig = {
  chainId: number
  provider: string
  bundlerUrl: string
  paymasterUrl: string
  paymasterAddress: string
  entryPointAddress: string
  safeModulesVersion: string
  paymasterToken: { address: string }
  transferMaxFee: number
}

export const NETWORK_VARS = [
  'VITE_WDK_RPC_URL',
  'VITE_WDK_BUNDLER_URL',
  'VITE_WDK_PAYMASTER_URL',
  'VITE_WDK_PAYMASTER_ADDRESS',
  'VITE_WDK_ENTRY_POINT_ADDRESS',
  'VITE_WDK_PAYMASTER_TOKEN_ADDRESS',
  'VITE_WDK_TRANSFER_MAX_FEE',
] as const

// Without network vars the signer still works offline: the Safe ADDRESS depends only on the owner
// key, the chain and the Safe modules version, so it can create wallets and sign messages with
// placeholder endpoints. Placeholders can't send transactions.
const OFFLINE: WdkNetworkConfig = {
  chainId: 11155111, // Sepolia
  provider: 'http://127.0.0.1:9',
  bundlerUrl: 'http://127.0.0.1:9',
  paymasterUrl: 'http://127.0.0.1:9',
  paymasterAddress: '0x0000000000000000000000000000000000000001',
  entryPointAddress: '0x0000000071727De22E5E9d8BAf0edAc6f37da032', // EntryPoint v0.7
  safeModulesVersion: '0.3.0',
  paymasterToken: { address: '0x0000000000000000000000000000000000000002' },
  transferMaxFee: 0,
}

export function readConfig(env: Env = viteEnv()): { config: WdkNetworkConfig; offline: boolean } {
  const chainId = Number(env.VITE_WDK_CHAIN_ID?.trim() || OFFLINE.chainId)
  const safeModulesVersion = env.VITE_WDK_SAFE_MODULES_VERSION?.trim() || OFFLINE.safeModulesVersion
  const missing = NETWORK_VARS.filter((k) => !env[k]?.trim())
  if (missing.length > 0) return { offline: true, config: { ...OFFLINE, chainId, safeModulesVersion } }
  return {
    offline: false,
    config: {
      chainId,
      provider: env.VITE_WDK_RPC_URL!,
      bundlerUrl: env.VITE_WDK_BUNDLER_URL!,
      paymasterUrl: env.VITE_WDK_PAYMASTER_URL!,
      paymasterAddress: env.VITE_WDK_PAYMASTER_ADDRESS!,
      entryPointAddress: env.VITE_WDK_ENTRY_POINT_ADDRESS!,
      safeModulesVersion,
      paymasterToken: { address: env.VITE_WDK_PAYMASTER_TOKEN_ADDRESS! },
      transferMaxFee: Number(env.VITE_WDK_TRANSFER_MAX_FEE),
    },
  }
}

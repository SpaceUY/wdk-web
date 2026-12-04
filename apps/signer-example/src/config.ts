// The signer's build-time settings, read from VITE_* variables (process env or .env.local).
// Nothing here touches the network or the DOM, so it can be tested on its own.
import { seedFormatFromNamespace, type SeedFormat } from '@space-uy/wdk-web-passkey'
import type { SignerToHost } from '@space-uy/wdk-web-core'
import type { AssetDisplay, NetworkConfig } from '@space-uy/wdk-web-core/signer'

export type Env = Record<string, string | undefined>

export class ConfigError extends Error {
  readonly variable: string

  constructor(variable: string, problem: string) {
    super(`${variable} ${problem}`)
    this.name = 'ConfigError'
    this.variable = variable
  }
}

export type SignerConfig = {
  /** Derives every seed-encryption label. Changing it later locks users out of their seeds. */
  seedNamespace: string
  seedFormat: SeedFormat
  /** Shown on the signer's screens and as the passkey's relying-party name. */
  appName: string
  /** The one site allowed to talk to the signer. */
  hostOrigin: string
  chainId: number
  /** null = no-network mode: the signer can create wallets and sign messages, not send. */
  network: NetworkConfig | null
  /** Where encrypted seeds are fetched from and saved to; null = the host sends the seed itself. */
  backupUrl: string | null
  /** The one token the example rules let the wallet transfer; null = every write is refused. */
  asset: AssetDisplay | null
  /** Every URL the page may call, for the Content-Security-Policy. Must match the list in vite.config.ts. */
  endpoints: string[]
}

const DEFAULT_APP_NAME = 'Example Wallet'
const DEFAULT_HOST_ORIGIN = 'http://localhost:5173'
const DEFAULT_CHAIN_ID = 11155111
const DEFAULT_ASSET_SYMBOL = 'TOKEN'
const DEFAULT_ASSET_DECIMALS = 6
const MAX_DECIMALS = 36

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const DIGITS = /^(0|[1-9]\d*)$/

const NETWORK_VARS = [
  'VITE_WDK_RPC_URL',
  'VITE_WDK_BUNDLER_URL',
  'VITE_WDK_PAYMASTER_URL',
  'VITE_WDK_ENTRY_POINT_ADDRESS',
] as const

const viteEnv = (): Env => import.meta.env as unknown as Env

function optional(env: Env, name: string): string | undefined {
  const value = env[name]?.trim()
  return value ? value : undefined
}

function required(env: Env, name: string): string {
  const value = optional(env, name)
  if (value === undefined) throw new ConfigError(name, 'is not set')
  return value
}

function parseUrl(value: string, name: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ConfigError(name, 'is not a valid URL')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ConfigError(name, 'must be an http(s) URL')
  }
  return url
}

function address(value: string, name: string): string {
  if (!ADDRESS.test(value)) throw new ConfigError(name, 'is not an address (0x + 40 hex digits)')
  return value
}

function wholeNumber(value: string, name: string): bigint {
  if (!DIGITS.test(value)) throw new ConfigError(name, 'must be a whole number')
  return BigInt(value)
}

function readNamespace(env: Env): { seedNamespace: string; seedFormat: SeedFormat } {
  const seedNamespace = optional(env, 'VITE_WDK_SEED_NAMESPACE')
  if (seedNamespace === undefined) {
    throw new ConfigError(
      'VITE_WDK_SEED_NAMESPACE',
      'is not set. Pick one per product (e.g. "acme-wdk") and never change it.'
    )
  }
  try {
    return { seedNamespace, seedFormat: seedFormatFromNamespace(seedNamespace) }
  } catch {
    throw new ConfigError(
      'VITE_WDK_SEED_NAMESPACE',
      'is not valid: use 2-63 lowercase letters, digits, ".", "_" or "-", starting with a letter or digit'
    )
  }
}

function readChainId(env: Env): number {
  const value = optional(env, 'VITE_WDK_CHAIN_ID')
  if (value === undefined) return DEFAULT_CHAIN_ID
  const chainId = DIGITS.test(value) ? Number(value) : 0
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new ConfigError('VITE_WDK_CHAIN_ID', 'must be a positive integer')
  }
  return chainId
}

function readGas(env: Env): NetworkConfig['gas'] {
  const mode = optional(env, 'VITE_WDK_GAS_MODE') ?? 'sponsored'
  if (mode === 'sponsored') {
    const sponsorshipPolicyId = optional(env, 'VITE_WDK_SPONSORSHIP_POLICY_ID')
    return sponsorshipPolicyId === undefined ? { mode } : { mode, sponsorshipPolicyId }
  }
  if (mode === 'token') {
    return {
      mode,
      paymasterAddress: address(required(env, 'VITE_WDK_PAYMASTER_ADDRESS'), 'VITE_WDK_PAYMASTER_ADDRESS'),
      paymasterToken: address(required(env, 'VITE_WDK_PAYMASTER_TOKEN'), 'VITE_WDK_PAYMASTER_TOKEN'),
      maxFee: wholeNumber(required(env, 'VITE_WDK_MAX_FEE'), 'VITE_WDK_MAX_FEE'),
    }
  }
  throw new ConfigError('VITE_WDK_GAS_MODE', 'must be "sponsored" or "token"')
}

// All four endpoint variables absent = no-network mode. Some but not all is a mistake, not a mode.
function readNetwork(env: Env, chainId: number): NetworkConfig | null {
  if (NETWORK_VARS.every((name) => optional(env, name) === undefined)) return null
  const rpcUrl = required(env, 'VITE_WDK_RPC_URL')
  const bundlerUrl = required(env, 'VITE_WDK_BUNDLER_URL')
  const paymasterUrl = required(env, 'VITE_WDK_PAYMASTER_URL')
  const entryPointAddress = required(env, 'VITE_WDK_ENTRY_POINT_ADDRESS')
  parseUrl(rpcUrl, 'VITE_WDK_RPC_URL')
  parseUrl(bundlerUrl, 'VITE_WDK_BUNDLER_URL')
  parseUrl(paymasterUrl, 'VITE_WDK_PAYMASTER_URL')
  address(entryPointAddress, 'VITE_WDK_ENTRY_POINT_ADDRESS')
  return {
    chainId,
    rpcUrl,
    bundlerUrl,
    paymasterUrl,
    entryPointAddress,
    safeModulesVersion: '0.3.0',
    gas: readGas(env),
  }
}

function readAsset(env: Env): AssetDisplay | null {
  const raw = optional(env, 'VITE_WDK_ASSET_ADDRESS')
  if (raw === undefined) return null
  const decimalsRaw = optional(env, 'VITE_WDK_ASSET_DECIMALS')
  const decimals = decimalsRaw === undefined ? DEFAULT_ASSET_DECIMALS : DIGITS.test(decimalsRaw) ? Number(decimalsRaw) : -1
  if (decimals < 0 || decimals > MAX_DECIMALS) {
    throw new ConfigError('VITE_WDK_ASSET_DECIMALS', `must be a whole number from 0 to ${MAX_DECIMALS}`)
  }
  return {
    address: address(raw, 'VITE_WDK_ASSET_ADDRESS'),
    symbol: optional(env, 'VITE_WDK_ASSET_SYMBOL') ?? DEFAULT_ASSET_SYMBOL,
    decimals,
  }
}

export function loadConfig(env: Env = viteEnv()): SignerConfig {
  const { seedNamespace, seedFormat } = readNamespace(env)
  const chainId = readChainId(env)
  const hostOrigin = parseUrl(optional(env, 'VITE_HOST_ORIGIN') ?? DEFAULT_HOST_ORIGIN, 'VITE_HOST_ORIGIN').origin
  const network = readNetwork(env, chainId)
  const backupRaw = optional(env, 'VITE_WDK_BACKUP_URL')
  if (backupRaw !== undefined) parseUrl(backupRaw, 'VITE_WDK_BACKUP_URL')
  const backupUrl = backupRaw ?? null
  return {
    seedNamespace,
    seedFormat,
    appName: optional(env, 'VITE_WDK_APP_NAME') ?? DEFAULT_APP_NAME,
    hostOrigin,
    chainId,
    network,
    backupUrl,
    asset: readAsset(env),
    endpoints: [
      ...(network ? [network.rpcUrl, network.bundlerUrl, network.paymasterUrl] : []),
      ...(backupUrl ? [backupUrl] : []),
    ],
  }
}

// What the signer tells the host when it cannot start. The host's SDK drops any message the protocol
// validator rejects (chainId must be a positive integer), so use the configured chain id when it is
// valid and the default otherwise.
export function misconfiguredReady(env: Env = viteEnv()): SignerToHost {
  let chainId = DEFAULT_CHAIN_ID
  try {
    chainId = readChainId(env)
  } catch {
    // An invalid chain id is one of the reasons the signer is misconfigured; keep the default.
  }
  return { v: 1, type: 'ready', supported: false, reason: 'misconfigured', chainId, canExecute: false }
}

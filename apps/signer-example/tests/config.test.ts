import { describe, expect, it } from 'vitest'
import { parseSignerToHost } from '@space-uy/wdk-web-core'
import { ConfigError, loadConfig, misconfiguredReady } from '../src/config'

const ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'
const ASSET = `0x${'ab'.repeat(20)}`
const PAYMASTER = `0x${'cd'.repeat(20)}`
const PAYMASTER_TOKEN = `0x${'ef'.repeat(20)}`

const base = { VITE_WDK_SEED_NAMESPACE: 'example-wdk' }

const endpoints = {
  VITE_WDK_RPC_URL: 'https://rpc.example.com/v1/key',
  VITE_WDK_BUNDLER_URL: 'https://bundler.example.com/rpc',
  VITE_WDK_PAYMASTER_URL: 'https://paymaster.example.com/rpc',
  VITE_WDK_ENTRY_POINT_ADDRESS: ENTRY_POINT,
}

function failure(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env)
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return error as ConfigError
  }
  throw new Error('loadConfig did not throw')
}

describe('loadConfig: required namespace', () => {
  it('throws a message naming VITE_WDK_SEED_NAMESPACE when it is absent', () => {
    const error = failure({})
    expect(error.variable).toBe('VITE_WDK_SEED_NAMESPACE')
    expect(error.message).toContain('VITE_WDK_SEED_NAMESPACE')
  })

  it('throws when it is blank', () => {
    expect(failure({ VITE_WDK_SEED_NAMESPACE: '   ' }).message).toContain('VITE_WDK_SEED_NAMESPACE')
  })

  it('throws, naming the variable, when it is not a valid namespace', () => {
    const error = failure({ VITE_WDK_SEED_NAMESPACE: 'Not Valid!' })
    expect(error.variable).toBe('VITE_WDK_SEED_NAMESPACE')
    expect(error.message).toContain('VITE_WDK_SEED_NAMESPACE')
  })
})

describe('loadConfig: no-network mode', () => {
  it('uses the defaults and no network when no endpoint is set', () => {
    const config = loadConfig(base)
    expect(config).toMatchObject({
      seedNamespace: 'example-wdk',
      appName: 'Example Wallet',
      hostOrigin: 'http://localhost:5173',
      chainId: 11155111,
      network: null,
      backupUrl: null,
      asset: null,
    })
    expect(config.seedFormat).toEqual({
      prfLabel: 'example-wdk-seed-v1',
      hkdfSalt: 'example-wdk',
      hkdfInfo: 'example-wdk-seed-wrap-v1',
    })
    expect(config.endpoints).toEqual([])
  })

  it('reads the app name, host origin and chain id', () => {
    const config = loadConfig({
      ...base,
      VITE_WDK_APP_NAME: ' Acme Wallet ',
      VITE_HOST_ORIGIN: 'https://app.example.com/some/path',
      VITE_WDK_CHAIN_ID: '1',
    })
    expect(config.appName).toBe('Acme Wallet')
    expect(config.hostOrigin).toBe('https://app.example.com')
    expect(config.chainId).toBe(1)
    expect(config.network).toBeNull()
  })

  it('refuses a chain id that is not a positive integer', () => {
    for (const value of ['0', '-1', '1.5', 'abc']) {
      expect(failure({ ...base, VITE_WDK_CHAIN_ID: value }).variable).toBe('VITE_WDK_CHAIN_ID')
    }
  })

  it('refuses a host origin that is not a URL', () => {
    expect(failure({ ...base, VITE_HOST_ORIGIN: 'not a url' }).variable).toBe('VITE_HOST_ORIGIN')
  })

  it('refuses a partial network, naming the first missing variable', () => {
    const error = failure({ ...base, VITE_WDK_RPC_URL: endpoints.VITE_WDK_RPC_URL })
    expect(error.variable).toBe('VITE_WDK_BUNDLER_URL')
    expect(error.message).toContain('VITE_WDK_BUNDLER_URL')
  })
})

describe('loadConfig: sponsored gas', () => {
  it('builds a sponsored network by default', () => {
    const config = loadConfig({ ...base, ...endpoints, VITE_WDK_CHAIN_ID: '11155111' })
    expect(config.network).toEqual({
      chainId: 11155111,
      rpcUrl: endpoints.VITE_WDK_RPC_URL,
      bundlerUrl: endpoints.VITE_WDK_BUNDLER_URL,
      paymasterUrl: endpoints.VITE_WDK_PAYMASTER_URL,
      entryPointAddress: ENTRY_POINT,
      safeModulesVersion: '0.3.0',
      gas: { mode: 'sponsored' },
    })
    expect(config.endpoints).toEqual([
      endpoints.VITE_WDK_RPC_URL,
      endpoints.VITE_WDK_BUNDLER_URL,
      endpoints.VITE_WDK_PAYMASTER_URL,
    ])
  })

  it('carries the sponsorship policy id', () => {
    const config = loadConfig({
      ...base,
      ...endpoints,
      VITE_WDK_GAS_MODE: 'sponsored',
      VITE_WDK_SPONSORSHIP_POLICY_ID: 'policy-1',
    })
    expect(config.network?.gas).toEqual({ mode: 'sponsored', sponsorshipPolicyId: 'policy-1' })
  })

  it('refuses an endpoint that is not an http(s) URL', () => {
    const env = { ...base, ...endpoints, VITE_WDK_BUNDLER_URL: 'ftp://bundler.example.com' }
    expect(failure(env).variable).toBe('VITE_WDK_BUNDLER_URL')
  })

  it('refuses an entry point that is not an address', () => {
    const env = { ...base, ...endpoints, VITE_WDK_ENTRY_POINT_ADDRESS: '0x1234' }
    expect(failure(env).variable).toBe('VITE_WDK_ENTRY_POINT_ADDRESS')
  })

  it('refuses an unknown gas mode', () => {
    expect(failure({ ...base, ...endpoints, VITE_WDK_GAS_MODE: 'free' }).variable).toBe('VITE_WDK_GAS_MODE')
  })
})

describe('loadConfig: token gas', () => {
  const token = {
    ...base,
    ...endpoints,
    VITE_WDK_GAS_MODE: 'token',
    VITE_WDK_PAYMASTER_ADDRESS: PAYMASTER,
    VITE_WDK_PAYMASTER_TOKEN: PAYMASTER_TOKEN,
    VITE_WDK_MAX_FEE: '1000000',
  }

  it('builds a token-paid network', () => {
    expect(loadConfig(token).network?.gas).toEqual({
      mode: 'token',
      paymasterAddress: PAYMASTER,
      paymasterToken: PAYMASTER_TOKEN,
      maxFee: 1_000_000n,
    })
  })

  it.each(['VITE_WDK_PAYMASTER_ADDRESS', 'VITE_WDK_PAYMASTER_TOKEN', 'VITE_WDK_MAX_FEE'])(
    'requires %s',
    (name) => {
      expect(failure({ ...token, [name]: undefined }).variable).toBe(name)
    }
  )

  it('refuses a max fee that is not a whole number', () => {
    expect(failure({ ...token, VITE_WDK_MAX_FEE: '1.5' }).variable).toBe('VITE_WDK_MAX_FEE')
  })
})

describe('loadConfig: seed backup', () => {
  it('has no backup url unless configured', () => {
    expect(loadConfig(base).backupUrl).toBeNull()
  })

  it('reads the backup url and adds it to the endpoints the CSP allows', () => {
    const config = loadConfig({ ...base, ...endpoints, VITE_WDK_BACKUP_URL: 'https://backup.example.com/seed' })
    expect(config.backupUrl).toBe('https://backup.example.com/seed')
    expect(config.endpoints).toContain('https://backup.example.com/seed')
  })

  it('allows the backup url without a network', () => {
    const config = loadConfig({ ...base, VITE_WDK_BACKUP_URL: 'https://backup.example.com/seed' })
    expect(config.network).toBeNull()
    expect(config.endpoints).toEqual(['https://backup.example.com/seed'])
  })

  it('refuses a backup url that is not a URL', () => {
    expect(failure({ ...base, VITE_WDK_BACKUP_URL: 'backup' }).variable).toBe('VITE_WDK_BACKUP_URL')
  })
})

describe('loadConfig: asset', () => {
  it('reads the asset with its defaults', () => {
    expect(loadConfig({ ...base, VITE_WDK_ASSET_ADDRESS: ASSET }).asset).toEqual({
      address: ASSET,
      symbol: 'TOKEN',
      decimals: 6,
    })
  })

  it('reads symbol and decimals', () => {
    const config = loadConfig({
      ...base,
      VITE_WDK_ASSET_ADDRESS: ASSET,
      VITE_WDK_ASSET_SYMBOL: 'USDT',
      VITE_WDK_ASSET_DECIMALS: '18',
    })
    expect(config.asset).toEqual({ address: ASSET, symbol: 'USDT', decimals: 18 })
  })

  it('refuses an asset that is not an address', () => {
    expect(failure({ ...base, VITE_WDK_ASSET_ADDRESS: '0xabc' }).variable).toBe('VITE_WDK_ASSET_ADDRESS')
  })

  it('refuses decimals outside 0-36', () => {
    for (const value of ['-1', '37', '1.5', 'x']) {
      const env = { ...base, VITE_WDK_ASSET_ADDRESS: ASSET, VITE_WDK_ASSET_DECIMALS: value }
      expect(failure(env).variable).toBe('VITE_WDK_ASSET_DECIMALS')
    }
  })
})

describe('misconfiguredReady', () => {
  const expectAccepted = (env: Record<string, string | undefined>, chainId: number) => {
    const message = misconfiguredReady(env)
    // The host's SDK drops anything the real validator rejects, so it would wait forever.
    expect(parseSignerToHost(message)).not.toBeNull()
    expect(message).toMatchObject({
      v: 1,
      type: 'ready',
      supported: false,
      reason: 'misconfigured',
      canExecute: false,
      chainId,
    })
  }

  it('passes the protocol validator with the default chain id', () => {
    expectAccepted({}, 11155111)
  })

  it('uses the configured chain id when it is valid', () => {
    expectAccepted({ VITE_WDK_CHAIN_ID: '1' }, 1)
  })

  it('falls back to the default when the chain id is invalid', () => {
    for (const value of ['0', '-1', '1.5', 'abc', '']) {
      expectAccepted({ VITE_WDK_CHAIN_ID: value }, 11155111)
    }
  })
})

import { describe, expect, it } from 'vitest'
import { NETWORK_VARS, readConfig, readSettings } from '../signer/config'

describe('readSettings', () => {
  it('requires a seed namespace', () => {
    expect(() => readSettings({})).toThrow(/VITE_WDK_SEED_NAMESPACE is not set/)
    expect(() => readSettings({ VITE_WDK_SEED_NAMESPACE: '  ' })).toThrow(/VITE_WDK_SEED_NAMESPACE is not set/)
  })

  it('rejects an invalid namespace', () => {
    expect(() => readSettings({ VITE_WDK_SEED_NAMESPACE: 'Acme Wallet' })).toThrow(/Invalid seed namespace/)
  })

  it('fills in defaults', () => {
    expect(readSettings({ VITE_WDK_SEED_NAMESPACE: 'acme-wdk' })).toEqual({
      seedNamespace: 'acme-wdk',
      appName: 'Wallet',
      hostOrigin: 'http://localhost:5173',
      unsupportedHint: null,
    })
  })

  it('reads every setting and normalizes the host to an origin', () => {
    expect(
      readSettings({
        VITE_WDK_SEED_NAMESPACE: ' acme-wdk ',
        VITE_WDK_APP_NAME: 'Acme',
        VITE_HOST_ORIGIN: 'https://app.acme.com/some/path',
        VITE_WDK_UNSUPPORTED_HINT: 'Use the Acme app.',
      }),
    ).toEqual({
      seedNamespace: 'acme-wdk',
      appName: 'Acme',
      hostOrigin: 'https://app.acme.com',
      unsupportedHint: 'Use the Acme app.',
    })
  })
})

describe('readConfig', () => {
  const full = {
    VITE_WDK_RPC_URL: 'https://rpc.example',
    VITE_WDK_BUNDLER_URL: 'https://bundler.example',
    VITE_WDK_PAYMASTER_URL: 'https://paymaster.example',
    VITE_WDK_PAYMASTER_ADDRESS: '0x00000000000000000000000000000000000000aa',
    VITE_WDK_ENTRY_POINT_ADDRESS: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
    VITE_WDK_PAYMASTER_TOKEN_ADDRESS: '0x00000000000000000000000000000000000000bb',
    VITE_WDK_TRANSFER_MAX_FEE: '100000',
  }

  it('is offline (Sepolia, no sending) without network vars', () => {
    const { offline, config } = readConfig({})
    expect(offline).toBe(true)
    expect(config.chainId).toBe(11155111)
    expect(config.safeModulesVersion).toBe('0.3.0')
  })

  it.each(NETWORK_VARS)('stays offline when %s is missing', (name) => {
    expect(readConfig({ ...full, [name]: '' }).offline).toBe(true)
  })

  it('keeps the chain and Safe version when offline', () => {
    const { config } = readConfig({ VITE_WDK_CHAIN_ID: '1', VITE_WDK_SAFE_MODULES_VERSION: '0.3.1' })
    expect(config.chainId).toBe(1)
    expect(config.safeModulesVersion).toBe('0.3.1')
  })

  it('builds the network config from the vars', () => {
    const { offline, config } = readConfig({ ...full, VITE_WDK_CHAIN_ID: '1' })
    expect(offline).toBe(false)
    expect(config).toMatchObject({
      chainId: 1,
      provider: 'https://rpc.example',
      bundlerUrl: 'https://bundler.example',
      paymasterToken: { address: full.VITE_WDK_PAYMASTER_TOKEN_ADDRESS },
      transferMaxFee: 100000,
    })
  })
})

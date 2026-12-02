import { describe, expect, it } from 'vitest'
import {
  offlineNetwork,
  toWdkConfig,
  type NetworkConfig,
} from '../../../src/signer/wallet/network.js'

const base = {
  chainId: 11155111,
  rpcUrl: 'https://rpc.invalid',
  bundlerUrl: 'https://bundler.invalid',
  paymasterUrl: 'https://paymaster.invalid',
  entryPointAddress: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
  safeModulesVersion: '0.3.0',
} as const

describe('toWdkConfig', () => {
  it('builds a sponsored config with the policy id', () => {
    const network: NetworkConfig = {
      ...base,
      gas: { mode: 'sponsored', sponsorshipPolicyId: 'sp_test' },
    }
    expect(toWdkConfig(network)).toEqual({
      chainId: 11155111,
      provider: 'https://rpc.invalid',
      bundlerUrl: 'https://bundler.invalid',
      paymasterUrl: 'https://paymaster.invalid',
      safeModulesVersion: '0.3.0',
      isSponsored: true,
      sponsorshipPolicyId: 'sp_test',
    })
  })

  it('omits the policy id when not given', () => {
    const network: NetworkConfig = { ...base, gas: { mode: 'sponsored' } }
    const config = toWdkConfig(network)
    expect(config).toEqual({
      chainId: 11155111,
      provider: 'https://rpc.invalid',
      bundlerUrl: 'https://bundler.invalid',
      paymasterUrl: 'https://paymaster.invalid',
      safeModulesVersion: '0.3.0',
      isSponsored: true,
    })
    expect(config).not.toHaveProperty('sponsorshipPolicyId')
  })

  it('builds a token config with the paymaster, the token and the fee cap', () => {
    const network: NetworkConfig = {
      ...base,
      gas: {
        mode: 'token',
        paymasterAddress: '0x1111111111111111111111111111111111111111',
        paymasterToken: '0x2222222222222222222222222222222222222222',
        maxFee: 250000n,
      },
    }
    expect(toWdkConfig(network)).toEqual({
      chainId: 11155111,
      provider: 'https://rpc.invalid',
      bundlerUrl: 'https://bundler.invalid',
      paymasterUrl: 'https://paymaster.invalid',
      safeModulesVersion: '0.3.0',
      isSponsored: false,
      paymasterAddress: '0x1111111111111111111111111111111111111111',
      paymasterToken: { address: '0x2222222222222222222222222222222222222222' },
      transferMaxFee: 250000n,
      // sendCalls goes through sendTransaction, which only honours this cap
      transactionMaxFee: 250000n,
    })
  })

  it('does not leak sponsorship fields into a token config', () => {
    const config = toWdkConfig({
      ...base,
      gas: {
        mode: 'token',
        paymasterAddress: '0x1111111111111111111111111111111111111111',
        paymasterToken: '0x2222222222222222222222222222222222222222',
        maxFee: 1n,
      },
    })
    expect(config).not.toHaveProperty('sponsorshipPolicyId')
  })
})

describe('toWdkConfig entry point', () => {
  const sponsored = { ...base, gas: { mode: 'sponsored' } } as const

  it('accepts EntryPoint v0.7 in any letter case', () => {
    for (const entryPointAddress of [
      '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
      '0x0000000071727de22e5e9d8baf0edac6f37da032',
      '0x0000000071727DE22E5E9D8BAF0EDAC6F37DA032',
    ]) {
      expect(() => toWdkConfig({ ...sponsored, entryPointAddress })).not.toThrow()
    }
  })

  it('refuses any other entry point with a fixed message', () => {
    const v06 = '0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789'
    for (const entryPointAddress of [v06, '', '0x', `${base.entryPointAddress}00`]) {
      let message = ''
      try {
        toWdkConfig({ ...sponsored, entryPointAddress })
      } catch (error) {
        message = (error as Error).message
      }
      expect(message).toBe('Unsupported entry point: only EntryPoint v0.7 is supported.')
    }
  })

  it('refuses another entry point in token mode too', () => {
    expect(() =>
      toWdkConfig({
        ...base,
        entryPointAddress: '0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789',
        gas: {
          mode: 'token',
          paymasterAddress: '0x1111111111111111111111111111111111111111',
          paymasterToken: '0x2222222222222222222222222222222222222222',
          maxFee: 1n,
        },
      })
    ).toThrow('Unsupported entry point')
  })
})

describe('offlineNetwork', () => {
  it('keeps the chain and uses the 0.3.0 Safe modules', () => {
    const network = offlineNetwork(84532)
    expect(network.chainId).toBe(84532)
    expect(network.safeModulesVersion).toBe('0.3.0')
    expect(network.entryPointAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })

  it('points every endpoint at a local placeholder', () => {
    const network = offlineNetwork(11155111)
    for (const url of [network.rpcUrl, network.bundlerUrl, network.paymasterUrl]) {
      expect(new URL(url).hostname).toBe('127.0.0.1')
    }
  })

  it('maps to a valid WDK config', () => {
    expect(toWdkConfig(offlineNetwork(11155111))).toMatchObject({
      chainId: 11155111,
      safeModulesVersion: '0.3.0',
    })
  })
})

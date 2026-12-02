// @vitest-environment node
// Real WDK under jsdom fails ethers' cross-realm Uint8Array checks, so this file runs in Node.
// The browser bundling of wdk-policies is proven in policies-bundle.test.ts.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Buffer } from 'buffer'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import WDK from '@tetherto/wdk'
import { WalletAccountEvmErc4337 } from '@tetherto/wdk-wallet-evm-erc-4337'
import WdkPolicies, {
  PolicyConfigurationError,
  PolicyViolationError,
} from '@tetherto/wdk-policies'
import {
  offlineNetwork,
  type NetworkConfig,
} from '../../../src/signer/wallet/network.js'
import {
  generateMnemonic,
  predictSafeAddress,
  verifyPersonalMessage,
  waitForUserOperation,
  withOwner,
  withSafeAccount,
  type WdkPolicy,
} from '../../../src/signer/wallet/wdk-account.js'

// The app installs the global Buffer (T-010); tests do it themselves.
beforeAll(() => {
  globalThis.Buffer ??= Buffer as unknown as typeof globalThis.Buffer
})

// D16 vectors.
const MNEMONIC =
  'chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome'
const OWNER = '0x0A7F345a161491C88BE8eDF6929cbe209D91D7c7'
const SAFE = '0x6b87C33dF02111f0c27E47DbBF36D456dF48e3c0'
const CHAIN_ID = 11155111
const MESSAGE = 'wdk-web test message'
const USER_OP_HASH = `0x${'ab'.repeat(32)}`
const TX_HASH = `0x${'cd'.repeat(32)}`
const CALL = { to: OWNER, value: '1', data: '0x' }

type RpcRequest = { id: number; method: string; params: unknown[] }
type RpcHandler = (request: RpcRequest) => unknown

// A local JSON-RPC endpoint standing in for the RPC node, bundler and paymaster. It records
// every request so a test can prove whether the wallet touched the network.
async function startRpcStub(handler: RpcHandler): Promise<{
  url: string
  requests: RpcRequest[]
  close(): Promise<void>
}> {
  const requests: RpcRequest[] = []
  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const parsed = JSON.parse(body) as RpcRequest | RpcRequest[]
      const batch = Array.isArray(parsed) ? parsed : [parsed]
      const replies = batch.map((request) => {
        requests.push(request)
        try {
          return { jsonrpc: '2.0', id: request.id, result: handler(request) }
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32601, message: (error as Error).message },
          }
        }
      })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(Array.isArray(parsed) ? replies : replies[0]))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

// Answers only the chain id; every other method fails, so a send stops at its first real call.
const chainOnly: RpcHandler = (request) => {
  if (request.method === 'eth_chainId') return `0x${CHAIN_ID.toString(16)}`
  if (request.method === 'net_version') return String(CHAIN_ID)
  throw new Error(`stub: ${request.method} not supported`)
}

function stubNetwork(url: string): NetworkConfig {
  return {
    ...offlineNetwork(CHAIN_ID),
    rpcUrl: url,
    bundlerUrl: url,
    paymasterUrl: url,
  }
}

function policy(action: 'ALLOW' | 'DENY'): WdkPolicy {
  return {
    id: `send-${action.toLowerCase()}`,
    name: `${action} sendTransaction`,
    scope: 'project',
    rules: [
      {
        name: `${action.toLowerCase()}-send`,
        operation: 'sendTransaction',
        action,
        conditions: [],
      },
    ],
  }
}

let stub: Awaited<ReturnType<typeof startRpcStub>> | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await stub?.close()
  stub = undefined
})

describe('owner (D16 vectors)', () => {
  it('derives the vector owner address', async () => {
    const address = await withOwner(MNEMONIC, (owner) =>
      Promise.resolve(owner.address)
    )
    expect(address).toBe(OWNER)
  })

  it('signs a personal message that verifies for the owner only', async () => {
    const signature = await withOwner(MNEMONIC, (owner) =>
      owner.signPersonalMessage(MESSAGE)
    )
    await expect(
      verifyPersonalMessage({ address: OWNER, message: MESSAGE, signature })
    ).resolves.toBe(true)
    await expect(
      verifyPersonalMessage({ address: SAFE, message: MESSAGE, signature })
    ).resolves.toBe(false)
    await expect(
      verifyPersonalMessage({
        address: OWNER,
        message: `${MESSAGE}!`,
        signature,
      })
    ).resolves.toBe(false)
  })

  it('treats a malformed signature as not verified', async () => {
    await expect(
      verifyPersonalMessage({ address: OWNER, message: MESSAGE, signature: '0x1234' })
    ).resolves.toBe(false)
  })
})

describe('safe address (D16 vectors)', () => {
  it('predicts the vector Safe from the owner', () => {
    expect(predictSafeAddress(OWNER, offlineNetwork(CHAIN_ID))).toBe(SAFE)
  })

  it('withSafeAccount gives the same Safe, offline', async () => {
    const address = await withSafeAccount(
      MNEMONIC,
      offlineNetwork(CHAIN_ID),
      (account) => Promise.resolve(account.address)
    )
    expect(address).toBe(SAFE)
  })

  it('keeps the Safe address with policies attached', async () => {
    const address = await withSafeAccount(
      MNEMONIC,
      offlineNetwork(CHAIN_ID),
      (account) => Promise.resolve(account.address),
      { policies: [policy('DENY')] }
    )
    expect(address).toBe(SAFE)
  })
})

describe('generateMnemonic', () => {
  it('returns 24 fresh words', () => {
    expect(generateMnemonic().split(' ')).toHaveLength(24)
    expect(generateMnemonic()).not.toBe(generateMnemonic())
  })
})

describe('withSafeAccount policies', () => {
  it('a DENY rule rejects sendCalls before any network call', async () => {
    stub = await startRpcStub(chainOnly)
    const error = await withSafeAccount(
      MNEMONIC,
      stubNetwork(stub.url),
      (account) => account.sendCalls([CALL]),
      { policies: [policy('DENY')] }
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PolicyViolationError)
    expect(stub.requests).toEqual([])
  })

  it('a DENY rule still disposes WDK and the policies once each', async () => {
    stub = await startRpcStub(chainOnly)
    const wdkDispose = vi.spyOn(WDK.prototype, 'dispose')
    const policiesDispose = vi.spyOn(WdkPolicies.prototype, 'dispose')
    await expect(
      withSafeAccount(
        MNEMONIC,
        stubNetwork(stub.url),
        (account) => account.sendCalls([CALL]),
        { policies: [policy('DENY')] }
      )
    ).rejects.toBeInstanceOf(PolicyViolationError)
    expect(wdkDispose).toHaveBeenCalledTimes(1)
    expect(policiesDispose).toHaveBeenCalledTimes(1)
  })

  it('an ALLOW rule lets sendCalls reach the network', async () => {
    stub = await startRpcStub(chainOnly)
    const error = await withSafeAccount(
      MNEMONIC,
      stubNetwork(stub.url),
      (account) => account.sendCalls([CALL]),
      { policies: [policy('ALLOW')] }
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(PolicyViolationError)
    expect(stub.requests.length).toBeGreaterThan(0)
  })

  it('an empty policy list fails closed before any network call', async () => {
    stub = await startRpcStub(chainOnly)
    const fn = vi.fn((account: { sendCalls: (calls: (typeof CALL)[]) => Promise<unknown> }) =>
      account.sendCalls([CALL])
    )
    await expect(
      withSafeAccount(MNEMONIC, stubNetwork(stub.url), fn, { policies: [] })
    ).rejects.toBeInstanceOf(PolicyConfigurationError)
    expect(fn).not.toHaveBeenCalled()
    expect(stub.requests).toEqual([])
  })

  it('without policies sendCalls reaches the network ungoverned', async () => {
    stub = await startRpcStub(chainOnly)
    const error = await withSafeAccount(
      MNEMONIC,
      stubNetwork(stub.url),
      (account) => account.sendCalls([CALL])
    ).catch((caught: unknown) => caught)
    expect(error).not.toBeInstanceOf(PolicyViolationError)
    expect(stub.requests.length).toBeGreaterThan(0)
  })
})

// The cap is enforced by the wallet library inside sendTransaction; these tests pin that it holds
// on the sendCalls path, so a library bump that stops honouring the config key fails here.
describe('token-mode fee cap', () => {
  const MAX_FEE = 100n
  const tokenNetwork: NetworkConfig = {
    ...offlineNetwork(CHAIN_ID),
    gas: {
      mode: 'token',
      paymasterAddress: '0x1111111111111111111111111111111111111111',
      paymasterToken: '0x2222222222222222222222222222222222222222',
      maxFee: MAX_FEE,
    },
  }

  function quote(fee: bigint) {
    vi.spyOn(
      WalletAccountEvmErc4337.prototype as unknown as {
        _prepareForSend(): Promise<{ fee: bigint }>
      },
      '_prepareForSend'
    ).mockResolvedValue({ fee })
    return vi
      .spyOn(
        WalletAccountEvmErc4337.prototype as unknown as {
          _sendUserOperation(): Promise<string>
        },
        '_sendUserOperation'
      )
      .mockResolvedValue(USER_OP_HASH)
  }

  it('refuses a quote above the cap and sends nothing', async () => {
    const send = quote(MAX_FEE + 1n)
    const error = await withSafeAccount(
      MNEMONIC,
      tokenNetwork,
      (account) => account.sendCalls([CALL]),
      { policies: [policy('ALLOW')] }
    ).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).name).toBe('MaximumFeeExceededError')
    expect(send).not.toHaveBeenCalled()
  })

  it('sends a quote equal to the cap and reports the fee', async () => {
    const send = quote(MAX_FEE)
    await expect(
      withSafeAccount(
        MNEMONIC,
        tokenNetwork,
        (account) => account.sendCalls([CALL]),
        { policies: [policy('ALLOW')] }
      )
    ).resolves.toEqual({ userOpHash: USER_OP_HASH, fee: MAX_FEE })
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('withSafeAccount disposal', () => {
  it('disposes WDK and the policies when fn throws', async () => {
    const wdkDispose = vi.spyOn(WDK.prototype, 'dispose')
    const policiesDispose = vi.spyOn(WdkPolicies.prototype, 'dispose')
    await expect(
      withSafeAccount(
        MNEMONIC,
        offlineNetwork(CHAIN_ID),
        () => Promise.reject(new Error('boom')),
        { policies: [policy('ALLOW')] }
      )
    ).rejects.toThrow('boom')
    expect(wdkDispose).toHaveBeenCalledTimes(1)
    expect(policiesDispose).toHaveBeenCalledTimes(1)
  })

  it('disposes WDK and the policies after success', async () => {
    const wdkDispose = vi.spyOn(WDK.prototype, 'dispose')
    const policiesDispose = vi.spyOn(WdkPolicies.prototype, 'dispose')
    await withSafeAccount(
      MNEMONIC,
      offlineNetwork(CHAIN_ID),
      () => Promise.resolve(),
      { policies: [policy('ALLOW')] }
    )
    expect(wdkDispose).toHaveBeenCalledTimes(1)
    expect(policiesDispose).toHaveBeenCalledTimes(1)
  })

  it('disposes WDK when a policy fails to register', async () => {
    const wdkDispose = vi.spyOn(WDK.prototype, 'dispose')
    const invalid = { id: '', name: '', scope: 'project', rules: [] } as unknown as WdkPolicy
    await expect(
      withSafeAccount(
        MNEMONIC,
        offlineNetwork(CHAIN_ID),
        () => Promise.resolve(),
        { policies: [invalid] }
      )
    ).rejects.toThrow()
    expect(wdkDispose).toHaveBeenCalledTimes(1)
  })

  it('disposes WDK without policies', async () => {
    const wdkDispose = vi.spyOn(WDK.prototype, 'dispose')
    const policiesDispose = vi.spyOn(WdkPolicies.prototype, 'dispose')
    await expect(
      withSafeAccount(MNEMONIC, offlineNetwork(CHAIN_ID), () =>
        Promise.reject(new Error('boom'))
      )
    ).rejects.toThrow('boom')
    expect(wdkDispose).toHaveBeenCalledTimes(1)
    expect(policiesDispose).not.toHaveBeenCalled()
  })
})

describe('waitForUserOperation', () => {
  function receipt(success: boolean) {
    return {
      userOpHash: USER_OP_HASH,
      sender: SAFE,
      nonce: '0x0',
      actualGasCost: '0x1',
      actualGasUsed: '0x1',
      success,
      logs: [],
      receipt: {
        transactionHash: TX_HASH,
        blockNumber: '0x1',
        cumulativeGasUsed: '0x1',
        gasUsed: '0x1',
        transactionIndex: '0x0',
        logs: [],
        status: '0x1',
      },
    }
  }

  function input(url: string) {
    return {
      network: stubNetwork(url),
      userOpHash: USER_OP_HASH,
      timeoutMs: 2000,
      pollMs: 5,
    }
  }

  it('confirms a successful user operation', async () => {
    stub = await startRpcStub((request) => {
      if (request.method === 'eth_getUserOperationReceipt') return receipt(true)
      return chainOnly(request)
    })
    await expect(waitForUserOperation(input(stub.url))).resolves.toEqual({
      status: 'confirmed',
      txHash: TX_HASH,
    })
    expect(stub.requests.map((r) => r.params)).toContainEqual([USER_OP_HASH])
  })

  it('fails a reverted user operation', async () => {
    stub = await startRpcStub((request) => {
      if (request.method === 'eth_getUserOperationReceipt') return receipt(false)
      return chainOnly(request)
    })
    await expect(waitForUserOperation(input(stub.url))).resolves.toEqual({
      status: 'failed',
      txHash: TX_HASH,
    })
  })

  it('keeps polling through errors and null receipts', async () => {
    let calls = 0
    stub = await startRpcStub((request) => {
      if (request.method !== 'eth_getUserOperationReceipt') return chainOnly(request)
      calls += 1
      if (calls === 1) throw new Error('hiccup')
      if (calls === 2) return null
      return receipt(true)
    })
    await expect(waitForUserOperation(input(stub.url))).resolves.toEqual({
      status: 'confirmed',
      txHash: TX_HASH,
    })
    expect(calls).toBe(3)
  })

  it('clamps pollMs to at least 500 ms between lookups', async () => {
    const stamps: number[] = []
    stub = await startRpcStub((request) => {
      if (request.method !== 'eth_getUserOperationReceipt') return chainOnly(request)
      stamps.push(Date.now())
      return stamps.length < 3 ? null : receipt(true)
    })
    await expect(
      waitForUserOperation({ ...input(stub.url), pollMs: 0, timeoutMs: 5000 })
    ).resolves.toMatchObject({ status: 'confirmed' })
    expect(stamps).toHaveLength(3)
    // Timer jitter can shave a few ms off a 500 ms sleep.
    expect(stamps[1]! - stamps[0]!).toBeGreaterThanOrEqual(480)
    expect(stamps[2]! - stamps[1]!).toBeGreaterThanOrEqual(480)
  })

  it('fails after 5 consecutive receipt errors instead of waiting for the timeout', async () => {
    let calls = 0
    stub = await startRpcStub((request) => {
      if (request.method !== 'eth_getUserOperationReceipt') return chainOnly(request)
      calls += 1
      throw new Error('bundler unreachable')
    })
    const started = Date.now()
    await expect(
      waitForUserOperation({ ...input(stub.url), timeoutMs: 60_000 })
    ).resolves.toEqual({ status: 'failed' })
    expect(calls).toBe(5)
    expect(Date.now() - started).toBeLessThan(10_000)
  }, 15_000)

  it('does not count errors separated by a successful lookup as consecutive', async () => {
    let calls = 0
    stub = await startRpcStub((request) => {
      if (request.method !== 'eth_getUserOperationReceipt') return chainOnly(request)
      calls += 1
      // 4 errors, a null receipt (the bundler answered), 4 errors, then the receipt.
      if (calls === 5) return null
      if (calls === 10) return receipt(true)
      throw new Error('hiccup')
    })
    await expect(
      waitForUserOperation({ ...input(stub.url), timeoutMs: 60_000 })
    ).resolves.toMatchObject({ status: 'confirmed' })
    expect(calls).toBe(10)
  }, 15_000)

  it('times out without a receipt', async () => {
    stub = await startRpcStub((request) => {
      if (request.method === 'eth_getUserOperationReceipt') return null
      return chainOnly(request)
    })
    await expect(
      waitForUserOperation({ ...input(stub.url), timeoutMs: 60 })
    ).resolves.toEqual({ status: 'timeout' })
  })
})

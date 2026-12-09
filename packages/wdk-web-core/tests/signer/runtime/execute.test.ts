// @vitest-environment node
// ported from REF/packages/wdk-web-core/tests/signer/runtime.execute.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PolicyViolationError } from '@tetherto/wdk-policies'
import { PasskeyError } from '@space-uy/wdk-web-passkey'
import { cached, fromRequest } from '../../../src/signer/runtime/seed-sources.js'
import type { Presenter } from '../../../src/signer/presenter.js'
import {
  ACCESS_TOKEN,
  ALLOW_SEND,
  CHAIN_ID,
  ENCRYPTED_SEED,
  MNEMONIC,
  OTHER_PRF,
  OTHER_SAFE,
  PRF_HEX,
  SAFE,
  SEED_FOR_OTHER_PASSKEY,
  SEED_FOR_OTHER_WALLET,
  TOKEN,
  TRANSFER_CALL,
  TX_HASH,
  UNKNOWN_CALL,
  USER_OP_HASH,
  allZero,
  createHarness,
  createMemoryStore,
  everything,
  executeRequest,
  noPrf,
  quiet,
  signRequest,
  terminals,
  until,
  untilTerminal,
  type Harness,
  type HarnessOptions,
} from '../fakes.js'

vi.mock('@space-uy/wdk-web-passkey', () =>
  import('../../../../wdk-web-passkey/src/index.js')
)

let harness: Harness | undefined

afterEach(() => {
  harness?.runtime.stop()
  harness = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const start = (options: HarnessOptions = {}): Harness => {
  harness = createHarness(options)
  return harness
}

// The real class: an upstream rename would degrade denied-by-policy to failed.
const policyViolation = (): Error =>
  new PolicyViolationError({
    operation: 'sendTransaction',
    policyId: 'project-policy',
    ruleName: 'allow-only-asset',
    reason: 'allow-only-asset',
    code: 'RULE_DENIED',
  })

describe('runtime execute flow: policies', () => {
  it('refuses with denied-by-policy when no rules are configured, before any screen or passkey', async () => {
    const h = start({ rules: [] })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'denied-by-policy',
      reason: 'no policy rules are configured',
    })
    expect(h.ui.names()).not.toContain('showConfirm')
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.seedSource.load).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
  })

  it('refuses a batch with one undecodable call among decodable ones as a whole (Review Focus 4)', async () => {
    const h = start()
    h.send(executeRequest({ calls: [TRANSFER_CALL, UNKNOWN_CALL, TRANSFER_CALL] }))
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'denied-by-policy',
      reason: `call 2 cannot be decoded (target ${TOKEN}, selector 0xdeadbeef)`,
    })
    expect(h.ui.names()).not.toContain('showConfirm')
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
    expect(h.ui.calls).toContainEqual({
      name: 'showError',
      arg: { kind: 'denied' },
    })
  })

  it('uses the integrator decoders instead of the defaults', async () => {
    const h = start({ decoders: [() => null] })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'denied-by-policy' })
  })

  it('hands the integrator rules to the wallet layer', async () => {
    const h = start()
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(h.policiesSeen).toEqual([[ALLOW_SEND]])
  })

  it('maps a rule violation to denied-by-policy with a fixed reason', async () => {
    const h = start()
    h.wallet.withSafeAccount.mockImplementationOnce(async (_m, _n, fn) =>
      fn({
        address: SAFE,
        sendCalls: async () => {
          throw policyViolation()
        },
      })
    )
    h.send(executeRequest())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'denied-by-policy',
      reason: 'the transaction is not allowed by policy',
    })
    expect(everything(h)).not.toContain('allow-only-asset')
  })
})

describe('runtime execute flow: confirmation', () => {
  it('shows the default presenter view of the decoded calls', async () => {
    const h = start()
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    const confirm = h.ui.calls.find((c) => c.name === 'showConfirm')
    expect(confirm?.arg).toMatchObject({
      view: { title: expect.any(String), operations: [expect.any(Object)] },
    })
  })

  it('passes the decoded calls, the Safe, the chain, the locale, the host and the gas to the presenter', async () => {
    const present = vi.fn<Presenter>(async () => ({
      title: 't',
      rows: [],
      operations: [],
    }))
    const h = start({ present })
    h.send(executeRequest({ expectedAddress: SAFE.toUpperCase().replace('0X', '0x'), locale: 'pt-BR' }))
    await until(() => terminals(h.posted).length === 1)
    expect(present).toHaveBeenCalledWith({
      calls: [
        {
          call: TRANSFER_CALL,
          decoded: expect.objectContaining({ kind: 'erc20.transfer' }),
        },
      ],
      safeAddress: SAFE,
      chainId: CHAIN_ID,
      locale: { language: 'pt', tag: 'pt-BR' },
      hostOrigin: 'https://app.example.test',
      gas: { mode: 'sponsored' },
    })
  })

  it('passes attestation to the presenter', async () => {
    const present = vi.fn<Presenter>(async () => ({
      title: 't',
      rows: [],
      operations: [],
    }))
    const attestation = 'eyJhbGciOiJFUzI1NiJ9.eyJhIjoxfQ.c2ln_-09'
    const h = start({ present })
    h.send(executeRequest({ attestation }))
    await until(() => terminals(h.posted).length === 1)
    expect(present).toHaveBeenCalledWith(
      expect.objectContaining({ attestation })
    )
  })

  it('leaves attestation out of the presenter input when the request has none', async () => {
    const present = vi.fn<Presenter>(async () => ({
      title: 't',
      rows: [],
      operations: [],
    }))
    const h = start({ present })
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(present.mock.calls[0]?.[0]).not.toHaveProperty('attestation')
  })

  it('a presenter failure ends the request with a fixed reason', async () => {
    const h = start({
      present: async () => {
        throw new Error(`presenter ${MNEMONIC}`)
      },
    })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'failed',
      reason: 'something went wrong, try again',
    })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('a user cancel never calls the passkey', async () => {
    const h = start()
    h.ui.answers.confirm = 'cancel'
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({
      id: 'req-1',
      code: 'cancelled',
    })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.seedSource.load).not.toHaveBeenCalled()
  })
})

describe('runtime execute flow: seed and wallet', () => {
  it('loads the seed from the source with the request fields only', async () => {
    const h = start()
    h.send(executeRequest({ accessToken: ACCESS_TOKEN }))
    await until(() => terminals(h.posted).length === 1)
    expect(h.seedSource.load).toHaveBeenCalledWith({
      safeAddress: SAFE,
      request: { encryptedSeed: ENCRYPTED_SEED, accessToken: ACCESS_TOKEN },
    })
  })

  it('answers seed-unavailable when the request carries no seed for fromRequest', async () => {
    const h = start()
    const request = executeRequest()
    delete request.encryptedSeed
    h.send(request)
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'seed-unavailable',
      reason: 'the encrypted seed is not available',
    })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('a wrong passkey ends with wrong-wallet and nothing sent (Review Focus 3)', async () => {
    const h = start({ seedStore: null })
    h.send(executeRequest({ encryptedSeed: SEED_FOR_OTHER_PASSKEY }))
    expect(await untilTerminal(h)).toMatchObject({
      id: 'req-1',
      code: 'wrong-wallet',
    })
    expect(h.sent).toEqual([])
    expect(h.ui.calls).toContainEqual({
      name: 'showError',
      arg: { kind: 'wrong-wallet' },
    })
  })

  it("another wallet's seed ends with wrong-wallet and nothing sent (Review Focus 3)", async () => {
    const h = start({ seedStore: null })
    h.send(executeRequest({ encryptedSeed: SEED_FOR_OTHER_WALLET }))
    expect(await untilTerminal(h)).toMatchObject({
      id: 'req-1',
      code: 'wrong-wallet',
    })
    expect(h.sent).toEqual([])
  })

  it('a corrupt seed ends with wrong-wallet', async () => {
    const h = start({ seedStore: null })
    h.send(executeRequest({ encryptedSeed: 'v1.AAAA.AAAA' }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(h.sent).toEqual([])
  })

  it('drops a stale cached seed and opens the reloaded one with the same passkey prompt', async () => {
    const store = createMemoryStore({ [SAFE]: SEED_FOR_OTHER_WALLET })
    const backend = { load: vi.fn(async () => ENCRYPTED_SEED) }
    const h = start({ seedSource: cached(backend, store), seedStore: store })
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]?.type).toBe('execute-status')
    expect(h.passkey.getPrf).toHaveBeenCalledTimes(1)
    expect(backend.load).toHaveBeenCalledTimes(1)
    expect(store.map.get(SAFE)).toBe(ENCRYPTED_SEED)
    expect(store.delete).not.toHaveBeenCalled()
    expect(h.sent).toEqual([[TRANSFER_CALL]])
  })

  it('a cache hit never calls the backend', async () => {
    const store = createMemoryStore({ [SAFE]: ENCRYPTED_SEED })
    const backend = { load: vi.fn(async () => ENCRYPTED_SEED) }
    const h = start({ seedSource: cached(backend, store), seedStore: store })
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(backend.load).not.toHaveBeenCalled()
  })


  it('maps a passkey prompt cancel and no-prf', async () => {
    const h = start()
    h.passkey.getPrf.mockRejectedValueOnce(new PasskeyError('cancelled'))
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'cancelled' })
    h.passkey.getPrf.mockRejectedValueOnce(noPrf())
    h.send(executeRequest({ id: 'req-2' }))
    await until(() => terminals(h.posted).length === 2)
    expect(terminals(h.posted)[1]).toMatchObject({
      id: 'req-2',
      code: 'unsupported',
    })
  })

  it('wipes the PRF after success, after a wrong wallet and after a send failure', async () => {
    const h = start({ seedStore: null })
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    h.send(executeRequest({ id: 'req-2', encryptedSeed: SEED_FOR_OTHER_WALLET }))
    await until(() => terminals(h.posted).length === 2)
    h.wallet.withSafeAccount.mockImplementationOnce(async (_m, _n, fn) =>
      fn({
        address: SAFE,
        sendCalls: async () => {
          throw new Error('bundler down')
        },
      })
    )
    h.send(executeRequest({ id: 'req-3' }))
    await until(() => terminals(h.posted).length === 3)
    expect(terminals(h.posted)[2]).toMatchObject({ id: 'req-3', code: 'failed' })
    expect(h.prfIssued).toHaveLength(3)
    for (const prf of h.prfIssued) expect(allZero(prf)).toBe(true)
  })

  it('rejects a PRF of the wrong length and wipes it', async () => {
    const h = start()
    h.passkey.getPrf.mockImplementationOnce(async () =>
      h.issuePrf(new Uint8Array(16).fill(3))
    )
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'failed' })
    expect(allZero(h.prfIssued[0] as ArrayBuffer)).toBe(true)
    expect(h.wallet.withSafeAccount).not.toHaveBeenCalled()
  })
})

// Review I-3: only a seed that came from the local store is retried from the
// source, and the stored copy changes only once a reloaded seed opened the
// expected Safe.
describe('runtime execute flow: the stored seed', () => {
  const wrongPasskey = (h: Harness): void => {
    h.passkey.getPrf.mockImplementation(async () => h.issuePrf(OTHER_PRF))
  }

  it('R3: a wrong passkey on a stored seed ends with wrong-wallet and keeps the stored copy', async () => {
    const store = createMemoryStore({ [SAFE]: ENCRYPTED_SEED })
    const h = start({ seedSource: cached(fromRequest(), store), seedStore: store })
    wrongPasskey(h)
    const request = executeRequest()
    delete request.encryptedSeed
    h.send(request)
    expect(await untilTerminal(h)).toMatchObject({
      id: 'req-1',
      code: 'wrong-wallet',
    })
    expect(h.sent).toEqual([])
    expect(store.delete).not.toHaveBeenCalled()
    expect(store.put).not.toHaveBeenCalled()
    expect(store.map.get(SAFE)).toBe(ENCRYPTED_SEED)

    // The right passkey still opens the stored wallet.
    h.passkey.getPrf.mockImplementation(async () => h.issuePrf())
    h.send({ ...request, id: 'req-2' })
    await until(() => terminals(h.posted).length === 2)
    expect(terminals(h.posted)[1]).toMatchObject({
      type: 'execute-status',
      id: 'req-2',
    })
    expect(h.sent).toEqual([[TRANSFER_CALL]])
  })

  it('R4: a bad seed from the request ends with wrong-wallet, never retried, and the store is untouched', async () => {
    const store = createMemoryStore({ [SAFE]: ENCRYPTED_SEED })
    const h = start({ seedStore: store })
    h.send(executeRequest({ encryptedSeed: SEED_FOR_OTHER_PASSKEY }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(h.seedSource.load).toHaveBeenCalledTimes(1)
    expect(store.get).not.toHaveBeenCalled()
    expect(store.delete).not.toHaveBeenCalled()
    expect(store.put).not.toHaveBeenCalled()
    expect(store.map.get(SAFE)).toBe(ENCRYPTED_SEED)
    expect(h.sent).toEqual([])
  })

  it("another wallet's seed from the request is not retried either", async () => {
    const store = createMemoryStore()
    const h = start({ seedStore: store })
    h.send(executeRequest({ encryptedSeed: SEED_FOR_OTHER_WALLET }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(h.seedSource.load).toHaveBeenCalledTimes(1)
    expect(h.wallet.withSafeAccount).toHaveBeenCalledTimes(1)
    expect(store.map.size).toBe(0)
  })

  it('a stored seed whose reload also fails to open keeps the stored copy', async () => {
    const store = createMemoryStore({ [SAFE]: SEED_FOR_OTHER_WALLET })
    const backend = { load: vi.fn(async () => SEED_FOR_OTHER_PASSKEY) }
    const h = start({ seedSource: cached(backend, store), seedStore: store })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(backend.load).toHaveBeenCalledTimes(1)
    expect(store.delete).not.toHaveBeenCalled()
    expect(store.put).not.toHaveBeenCalled()
    expect(store.map.get(SAFE)).toBe(SEED_FOR_OTHER_WALLET)
    expect(h.sent).toEqual([])
  })

  it('a stored seed whose reload throws ends with wrong-wallet and keeps the stored copy', async () => {
    const store = createMemoryStore({ [SAFE]: SEED_FOR_OTHER_WALLET })
    const backend = {
      load: vi.fn(async (): Promise<string> => {
        throw new Error('backend down')
      }),
    }
    const h = start({ seedSource: cached(backend, store), seedStore: store })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(store.delete).not.toHaveBeenCalled()
    expect(store.map.get(SAFE)).toBe(SEED_FOR_OTHER_WALLET)
  })

  it('replaces the stored copy only after the reloaded seed opened the expected Safe', async () => {
    const store = createMemoryStore({ [SAFE]: SEED_FOR_OTHER_WALLET })
    const backend = { load: vi.fn(async () => ENCRYPTED_SEED) }
    const h = start({ seedSource: cached(backend, store), seedStore: store })
    const seenAtOpen: (string | undefined)[] = []
    h.wallet.withSafeAccount.mockImplementation(async (mnemonic, _n, fn) => {
      seenAtOpen.push(store.map.get(SAFE))
      return fn({
        address: mnemonic === MNEMONIC ? SAFE : OTHER_SAFE,
        sendCalls: async () => ({ userOpHash: USER_OP_HASH }),
      })
    })
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]?.type).toBe('execute-status')
    // Both opens still saw the stale copy: nothing changed before the proof.
    expect(seenAtOpen).toEqual([SEED_FOR_OTHER_WALLET, SEED_FOR_OTHER_WALLET])
    expect(store.put).toHaveBeenCalledTimes(1)
    expect(store.put).toHaveBeenCalledWith(SAFE, ENCRYPTED_SEED)
    expect(store.delete).not.toHaveBeenCalled()
  })

  // Review I-A: the realistic stale copy was sealed by an older passkey (or is
  // unreadable). It fails at decryption, not at the Safe check, and must still
  // be reloaded from the source and replaced once the reload opens the Safe.
  it.each([
    ['sealed by an older passkey', SEED_FOR_OTHER_PASSKEY],
    ['unreadable', 'not-a-seed'],
  ])(
    'a stored copy %s is reloaded from the source and replaced after the reload opened the Safe',
    async (_name, staleSeed) => {
      const store = createMemoryStore({ [SAFE]: staleSeed })
      const backend = { load: vi.fn(async () => ENCRYPTED_SEED) }
      const h = start({ seedSource: cached(backend, store), seedStore: store })
      const seenAtOpen: (string | undefined)[] = []
      const sentCalls: unknown[] = []
      h.wallet.withSafeAccount.mockImplementation(async (mnemonic, _n, fn) => {
        seenAtOpen.push(store.map.get(SAFE))
        return fn({
          address: mnemonic === MNEMONIC ? SAFE : OTHER_SAFE,
          sendCalls: async (calls: unknown) => {
            sentCalls.push(calls)
            return { userOpHash: USER_OP_HASH }
          },
        })
      })
      h.send(executeRequest())
      await until(() => terminals(h.posted).length === 1)
      expect(terminals(h.posted)[0]?.type).toBe('execute-status')
      expect(h.passkey.getPrf).toHaveBeenCalledTimes(1)
      expect(backend.load).toHaveBeenCalledTimes(1)
      expect(sentCalls).toEqual([[TRANSFER_CALL]])
      // The stale copy never reached a wallet; the store still held it when
      // the reloaded seed opened the Safe.
      expect(seenAtOpen).toEqual([staleSeed])
      expect(store.put).toHaveBeenCalledTimes(1)
      expect(store.put).toHaveBeenCalledWith(SAFE, ENCRYPTED_SEED)
      expect(store.map.get(SAFE)).toBe(ENCRYPTED_SEED)
      expect(store.delete).not.toHaveBeenCalled()
    }
  )

  it('a store miss stores the loaded seed only once it opened the expected Safe', async () => {
    const store = createMemoryStore()
    const backend = { load: vi.fn(async () => SEED_FOR_OTHER_WALLET) }
    const h = start({ seedSource: cached(backend, store), seedStore: store })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(backend.load).toHaveBeenCalledTimes(1)
    expect(store.put).not.toHaveBeenCalled()

    backend.load.mockImplementation(async () => ENCRYPTED_SEED)
    h.send(executeRequest({ id: 'req-2' }))
    await until(() => terminals(h.posted).length === 2)
    expect(terminals(h.posted)[1]?.type).toBe('execute-status')
    expect(store.map.get(SAFE)).toBe(ENCRYPTED_SEED)
  })
})

describe('runtime execute flow: sending and status', () => {
  it('posts execute-sent then execute-status', async () => {
    const h = start()
    h.send(executeRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(h.posted.filter((m) => m.type !== 'ready')).toEqual([
      { v: 1, type: 'execute-sent', id: 'req-1', userOpHash: USER_OP_HASH },
      {
        v: 1,
        type: 'execute-status',
        id: 'req-1',
        status: 'confirmed',
        txHash: TX_HASH,
      },
    ])
    expect(h.sent).toEqual([[TRANSFER_CALL]])
    expect(h.wallet.waitForUserOperation).toHaveBeenCalledWith({
      network: h.deps.network,
      userOpHash: USER_OP_HASH,
      timeoutMs: 120_000,
      pollMs: 3_000,
    })
  })

  it('drops a txHash that is not a 32-byte hash', async () => {
    const h = start()
    h.wallet.waitForUserOperation.mockResolvedValueOnce({
      status: 'failed',
      txHash: 'nope',
    })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'execute-status',
      id: 'req-1',
      status: 'failed',
    })
  })

  it('answers timeout when waitForUserOperation rejects', async () => {
    const h = start()
    h.wallet.waitForUserOperation.mockRejectedValueOnce(new Error('rpc'))
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ status: 'timeout' })
  })

  it('releases busy once execute-sent is posted: a new request is not refused while the status wait goes on', async () => {
    const h = start()
    let release: (value: { status: 'confirmed' }) => void = () => undefined
    h.wallet.waitForUserOperation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    h.send(executeRequest())
    await until(() => h.posted.some((m) => m.type === 'execute-sent'))
    h.send(signRequest({ id: 'req-2' }))
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]).toMatchObject({
      type: 'message-signed',
      id: 'req-2',
    })
    expect(h.posted.some((m) => m.type === 'rejected')).toBe(false)
    // The old request's status still arrives, under its own id, and does not
    // draw over the screen of the request that owns it.
    const uiBefore = h.ui.calls.length
    release({ status: 'confirmed' })
    await until(() => terminals(h.posted).length === 2)
    expect(terminals(h.posted)[1]).toMatchObject({
      type: 'execute-status',
      id: 'req-1',
      status: 'confirmed',
    })
    expect(
      h.ui.calls
        .slice(uiBefore)
        .filter((c) => c.name === 'showResult' && (c.arg as { status: string }).status === 'confirmed')
    ).toEqual([])
  })

  it('still refuses a request that arrives before execute-sent', async () => {
    const h = start()
    h.ui.holdConfirm()
    h.send(executeRequest())
    await until(() => h.ui.names().includes('showConfirm'))
    h.send(executeRequest({ id: 'req-2' }))
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]).toMatchObject({
      id: 'req-2',
      code: 'failed',
      reason: 'busy',
    })
  })

  it('a UI failure after sending does not become a rejection', async () => {
    const h = start()
    h.ui.showResult = () => {
      throw new Error('render')
    }
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'execute-status',
      status: 'confirmed',
    })
  })

  it('never posts the mnemonic, the PRF or the access token', async () => {
    const h = start()
    h.send(executeRequest({ accessToken: ACCESS_TOKEN }))
    await until(() => terminals(h.posted).length === 1)
    h.wallet.withSafeAccount.mockRejectedValueOnce(
      new Error(`${MNEMONIC} ${PRF_HEX} ${ACCESS_TOKEN}`)
    )
    h.send(executeRequest({ id: 'req-2', accessToken: ACCESS_TOKEN }))
    await until(() => terminals(h.posted).length === 2)
    const all = everything(h) + JSON.stringify(h.ui.calls)
    for (const secret of [MNEMONIC, 'chase drill', PRF_HEX, ACCESS_TOKEN]) {
      expect(all).not.toContain(secret)
    }
  })
})

describe('runtime execute flow: no-network mode', () => {
  it('reports canExecute false and refuses execute with unsupported before any screen', async () => {
    const h = start({ network: null, chainId: CHAIN_ID })
    await until(() => h.posted.some((m) => m.type === 'ready'))
    expect(h.posted[0]).toEqual({
      v: 1,
      type: 'ready',
      supported: true,
      chainId: CHAIN_ID,
      canExecute: false,
    })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'unsupported',
      reason: 'this signer cannot send transactions',
    })
    expect(h.ui.names()).not.toContain('showConfirm')
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('reports canExecute true with a network', async () => {
    const h = start()
    await until(() => h.posted.some((m) => m.type === 'ready'))
    expect(h.posted[0]).toMatchObject({ canExecute: true, chainId: CHAIN_ID })
  })
})

describe('runtime execute flow: deadlines', () => {
  it('the confirm screen times out as cancelled and frees the signer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = start()
    h.ui.answers.confirm = new Promise(() => undefined)
    h.send(executeRequest())
    await vi.waitFor(() => expect(h.ui.names()).toContain('showConfirm'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(terminals(h.posted)[0]).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'cancelled',
      reason: 'confirmation timed out',
    })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('a never-settling passkey prompt ends at the pre-send deadline and its late PRF is wiped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = start()
    let answer: (value: ArrayBuffer) => void = () => undefined
    h.passkey.getPrf.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    h.send(executeRequest())
    await vi.waitFor(() => expect(h.passkey.getPrf).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(300_000)
    expect(terminals(h.posted)[0]).toMatchObject({
      id: 'req-1',
      code: 'cancelled',
      reason: 'request timed out',
    })
    const late = h.issuePrf()
    answer(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(allZero(late)).toBe(true)
    expect(h.sent).toEqual([])
  })
})

describe('runtime messages', () => {
  it('ignores another origin and another source window', async () => {
    const h = start()
    h.send(executeRequest(), { origin: 'https://app.example.test.evil.test' })
    h.send(executeRequest(), { origin: 'http://app.example.test' })
    h.send(executeRequest(), { source: {} })
    await quiet(50)
    expect(terminals(h.posted)).toEqual([])
    expect(h.ui.names()).not.toContain('showConfirm')
  })

  it('answers invalid-request for a bad request with a valid id', async () => {
    const h = start()
    h.send(executeRequest({ calls: [], extra: 1 }))
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'req-1',
      code: 'invalid-request',
      reason: 'invalid request',
    })
  })

  it('drops unknown or unversioned messages without a reply', async () => {
    const h = start()
    h.send({ v: 2, type: 'execute-request', id: 'x' })
    h.send({ v: 1, type: 'what', id: 'x' })
    h.send('not an object')
    await quiet(50)
    expect(terminals(h.posted)).toEqual([])
  })

  it('ignores execute-request in popup mode', async () => {
    const h = start({ mode: 'create-popup' })
    h.send(executeRequest())
    await quiet(50)
    expect(terminals(h.posted)).toEqual([])
  })

  it('stops listening after stop()', async () => {
    const h = start()
    h.runtime.stop()
    h.send(executeRequest())
    await quiet(50)
    expect(h.listeners.message.size).toBe(0)
    expect(h.listeners.visibility.size).toBe(0)
    expect(h.ui.names()).not.toContain('showConfirm')
  })

  it('posts nothing when the host origin is not an exact origin', async () => {
    const h = start({ hostOrigin: 'not a url' })
    await quiet(30)
    expect(h.target.postMessage).not.toHaveBeenCalled()
  })

  it('throws at start when the chain id breaks D23', () => {
    expect(() => createHarness({ network: null })).toThrow(/chainId/)
    expect(() => createHarness({ network: null, chainId: 0 })).toThrow(/chainId/)
    expect(() => createHarness({ network: null, chainId: 1.5 })).toThrow(/chainId/)
    expect(() => createHarness({ chainId: 1 })).toThrow(/chainId/)
    expect(() => createHarness({ chainId: CHAIN_ID }).runtime.stop()).not.toThrow()
  })

  it('posts ready unsupported and refuses requests without a passkey call', async () => {
    const h = start({ support: { supported: false, reason: 'no-prf' } })
    await until(() => h.posted.some((m) => m.type === 'ready'))
    expect(h.posted[0]).toEqual({
      v: 1,
      type: 'ready',
      supported: false,
      reason: 'no-prf',
      chainId: CHAIN_ID,
      canExecute: true,
    })
    h.send(executeRequest())
    expect(await untilTerminal(h)).toMatchObject({ code: 'unsupported' })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('uses the Safe the request names, lowercased', async () => {
    const h = start()
    h.send(executeRequest({ expectedAddress: OTHER_SAFE }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
  })
})

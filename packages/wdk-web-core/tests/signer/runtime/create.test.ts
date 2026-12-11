// @vitest-environment node
// ported from REF/packages/wdk-web-core/tests/signer/runtime.create.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PasskeyError,
  WrongPasskeyError,
  decryptSeed,
  prfSalt,
} from '@space-uy/wdk-web-passkey'
import { Buffer } from 'buffer'
import {
  createHttpBackupProvider,
  fromBackend,
} from '../../../../wdk-backup-http/src/index.js'
import { cached, fromRequest } from '../../../src/signer/runtime/seed-sources.js'
import {
  predictSafeAddress,
  verifyPersonalMessage,
  waitForUserOperation,
  withOwner,
  withSafeAccount,
} from '../../../src/signer/wallet/wdk-account.js'
import {
  ACCESS_TOKEN,
  CHAIN_ID,
  MNEMONIC,
  OWNER,
  PRF,
  SAFE,
  SEED_FORMAT,
  SIGNATURE,
  allZero,
  createContext,
  createHarness,
  createMemoryStore,
  noPrf,
  quiet,
  terminals,
  untilTerminal,
  type Harness,
} from '../fakes.js'

// vitest.config.ts gives the node environment the `source` condition too; this
// mock keeps the test on the passkey source even if that config changes.
vi.mock('@space-uy/wdk-web-passkey', () =>
  import('../../../../wdk-web-passkey/src/index.js')
)

// Lets a test hand the runtime a message the protocol validator would drop.
const validator = vi.hoisted(() => ({ bypass: false }))
vi.mock('../../../src/protocol/validate.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../src/protocol/validate.js')>()
  return {
    ...actual,
    parseHostToSignerWithId: (data: unknown) =>
      validator.bypass
        ? { ok: data }
        : actual.parseHostToSignerWithId(data),
  }
})

// D16 vectors.
const D16_OWNER = '0x0A7F345a161491C88BE8eDF6929cbe209D91D7c7'
const D16_SAFE = '0x6b87C33dF02111f0c27E47DbBF36D456dF48e3c0'

let harness: Harness | undefined

afterEach(() => {
  harness?.runtime.stop()
  harness = undefined
  validator.bypass = false
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const popup = (options: Parameters<typeof createHarness>[0] = {}): Harness => {
  harness = createHarness({ mode: 'create-popup', ...options })
  return harness
}

describe('runtime create flow', () => {
  it('creates, stores and posts wallet-created with owner, Safe and challenge signature', async () => {
    const h = popup()
    h.send(createContext())
    const result = await untilTerminal(h)
    expect(result).toMatchObject({
      v: 1,
      type: 'wallet-created',
      safeAddress: SAFE,
      ownerAddress: OWNER,
      ownerSignature: SIGNATURE,
      nonce: 'nonce-1',
    })
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    expect(await decryptSeed(result.encryptedSeed, PRF, SEED_FORMAT)).toBe(
      MNEMONIC
    )
    expect(h.store?.put).toHaveBeenCalledWith(SAFE, result.encryptedSeed)
    expect(h.ui.calls).toContainEqual({
      name: 'showResult',
      arg: { status: 'created' },
    })
    expect(h.passkey.create).toHaveBeenCalledWith({
      rpId: 'signer.example.test',
      rpName: 'Example',
      label: 'Example wallet',
      salt: await prfSalt(SEED_FORMAT),
    })
  })

  it('calls seedSource.save when present', async () => {
    const save = vi.fn(async () => undefined)
    const h = popup({
      seedSource: { load: async () => '', save },
      seedStore: null,
    })
    h.send(createContext())
    const result = await untilTerminal(h)
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    expect(save).toHaveBeenCalledWith({
      safeAddress: SAFE,
      encryptedSeed: result.encryptedSeed,
      request: {},
    })
  })

  it('passes the create-context access token to seedSource.save, and nothing else of it', async () => {
    const save = vi.fn(async () => undefined)
    const h = popup({
      seedSource: { load: async () => '', save },
      seedStore: null,
    })
    h.send(createContext({ accessToken: ACCESS_TOKEN }))
    const result = await untilTerminal(h)
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    expect(save).toHaveBeenCalledWith({
      safeAddress: SAFE,
      encryptedSeed: result.encryptedSeed,
      request: { accessToken: ACCESS_TOKEN },
    })
    expect(JSON.stringify(h.posted)).not.toContain(ACCESS_TOKEN)
  })

  describe('with a real fromBackend and a backend that checks the token', () => {
    const URL = 'https://backup.example.test/seed'
    const stubBackend = () => {
      const puts: { authorization: string | null; body: unknown }[] = []
      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        const authorization = new Headers(init?.headers).get('Authorization')
        puts.push({ authorization, body: JSON.parse(String(init?.body)) })
        return new Response(null, {
          status: authorization === `Bearer ${ACCESS_TOKEN}` ? 204 : 401,
        })
      }) as typeof fetch
      return { fetchImpl, puts }
    }

    it('uploads with Authorization: Bearer <token> and the Safe address', async () => {
      const { fetchImpl, puts } = stubBackend()
      const h = popup({
        seedSource: fromBackend(createHttpBackupProvider({ url: URL, fetchImpl })),
        seedStore: null,
      })
      h.send(createContext({ accessToken: ACCESS_TOKEN }))
      const result = await untilTerminal(h)
      if (result.type !== 'wallet-created') throw new Error('unexpected')
      expect(puts).toEqual([
        {
          authorization: `Bearer ${ACCESS_TOKEN}`,
          body: { safeAddress: SAFE, encryptedSeed: result.encryptedSeed },
        },
      ])
    })

    it('without a token the backend answers 401: creation fails and the local copy is removed', async () => {
      const { fetchImpl, puts } = stubBackend()
      const store = createMemoryStore()
      const h = popup({
        seedSource: fromBackend(createHttpBackupProvider({ url: URL, fetchImpl })),
        seedStore: store,
      })
      h.send(createContext())
      const result = await untilTerminal(h)
      expect(result.type).toBe('rejected')
      expect(puts).toHaveLength(1)
      expect(puts[0]?.authorization).toBeNull()
      expect(store.map.has(SAFE)).toBe(false)
    })
  })

  it('saves through cached() into its store and the source', async () => {
    const store = createMemoryStore()
    const save = vi.fn(async () => undefined)
    const h = popup({
      seedSource: cached({ load: async () => '', save }, store),
      seedStore: null,
    })
    h.send(createContext())
    const result = await untilTerminal(h)
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    expect(save).toHaveBeenCalledTimes(1)
    expect(store.map.get(SAFE)).toBe(result.encryptedSeed)
  })

  it('works with a source that cannot save', async () => {
    const h = popup({ seedSource: fromRequest(), seedStore: null })
    h.send(createContext())
    expect((await untilTerminal(h)).type).toBe('wallet-created')
  })

  it('posts nothing when the seed source cannot save it', async () => {
    const h = popup({
      seedSource: {
        load: async () => '',
        save: async () => {
          throw new Error(`upload failed ${MNEMONIC}`)
        },
      },
    })
    h.send(createContext())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      code: 'failed',
      reason: 'something went wrong, try again',
    })
    expect(h.posted.some((m) => m.type === 'wallet-created')).toBe(false)
  })

  it('leaves no store entry when the seed source cannot save it', async () => {
    const store = createMemoryStore()
    const h = popup({
      seedSource: {
        load: async () => '',
        save: async () => {
          throw new Error('upload failed')
        },
      },
      seedStore: store,
    })
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'rejected',
      code: 'failed',
    })
    expect(store.put).toHaveBeenCalledTimes(1)
    expect(store.map.size).toBe(0)
  })

  it('stores, saves and posts nothing when stop() came during the passkey prompt', async () => {
    const save = vi.fn(async () => undefined)
    const h = popup({ seedSource: { load: async () => '', save } })
    let finish: (value: { prfOutputAtCreate: ArrayBuffer; credentialId: ArrayBuffer }) => void =
      () => undefined
    h.passkey.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    h.send(createContext())
    await vi.waitFor(() => expect(h.passkey.create).toHaveBeenCalled())
    h.runtime.stop()
    const prf = h.issuePrf()
    finish({ prfOutputAtCreate: prf, credentialId: new ArrayBuffer(1) })
    await quiet(50)
    expect(h.store?.put).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(h.wallet.generateMnemonic).not.toHaveBeenCalled()
    expect(allZero(prf)).toBe(true)
    expect(terminals(h.posted)).toEqual([])
  })

  it('seals the seed with the configured seed format only', async () => {
    const h = popup()
    h.send(createContext())
    const result = await untilTerminal(h)
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    await expect(
      decryptSeed(result.encryptedSeed, PRF, {
        ...SEED_FORMAT,
        hkdfInfo: 'other-wrap-v1',
      })
    ).rejects.toBeInstanceOf(WrongPasskeyError)
  })

  it('lowercases the predicted Safe address before it is a store key', async () => {
    const h = popup()
    h.send(createContext())
    await untilTerminal(h)
    expect(h.wallet.predictSafeAddress).toHaveReturnedWith(
      SAFE.toUpperCase().replace('0X', '0x')
    )
    expect([...(h.store?.map.keys() ?? [])]).toEqual([SAFE])
  })

  it('refuses a predicted address that is not a plain address', async () => {
    const h = popup()
    h.wallet.predictSafeAddress.mockReturnValue('../not-an-address')
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'rejected',
      code: 'failed',
    })
    expect(h.store?.put).not.toHaveBeenCalled()
  })

  it('uses the PRF from create when present', async () => {
    const h = popup()
    h.send(createContext())
    await untilTerminal(h)
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('asks get for the new passkey when create returns no PRF', async () => {
    const h = popup()
    const credentialId = new Uint8Array([9, 9]).buffer
    h.passkey.create.mockResolvedValue({ credentialId })
    h.send(createContext())
    const result = await untilTerminal(h)
    expect(result.type).toBe('wallet-created')
    expect(h.passkey.getPrf).toHaveBeenCalledTimes(1)
    expect(h.passkey.getPrf).toHaveBeenCalledWith({
      rpId: 'signer.example.test',
      salt: await prfSalt(SEED_FORMAT),
      credentialId,
    })
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    expect(await decryptSeed(result.encryptedSeed, PRF, SEED_FORMAT)).toBe(
      MNEMONIC
    )
  })

  it('signs the challenge with the owner and predicts on the configured network', async () => {
    const h = popup()
    h.send(createContext())
    await untilTerminal(h)
    expect(h.signed).toEqual(['Register this wallet\nnonce-1'])
    expect(h.wallet.predictSafeAddress).toHaveBeenCalledWith(
      OWNER,
      h.deps.network
    )
  })

  it('cancel posts rejected cancelled without a passkey call', async () => {
    const h = popup()
    h.ui.answers.create = 'cancel'
    h.send(createContext())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      code: 'cancelled',
      reason: 'cancelled by the user',
    })
    expect(h.passkey.create).not.toHaveBeenCalled()
    expect(h.wallet.generateMnemonic).not.toHaveBeenCalled()
    expect(h.store?.put).not.toHaveBeenCalled()
    expect(h.closeWindow).not.toHaveBeenCalled()
  })

  it('no-prf posts rejected unsupported', async () => {
    const h = popup()
    h.passkey.create.mockRejectedValue(noPrf())
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'rejected',
      code: 'unsupported',
    })
    expect(h.wallet.generateMnemonic).not.toHaveBeenCalled()
  })

  it('maps a cancelled passkey prompt to cancelled', async () => {
    const h = popup()
    h.passkey.create.mockRejectedValue(new PasskeyError('cancelled'))
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'rejected',
      code: 'cancelled',
    })
  })

  it('wipes the PRF bytes after success, after get and after a throw', async () => {
    const ok = popup()
    ok.send(createContext())
    await untilTerminal(ok)
    expect(ok.prfIssued).toHaveLength(1)
    expect(allZero(ok.prfIssued[0] as ArrayBuffer)).toBe(true)
    ok.runtime.stop()
    vi.unstubAllGlobals()

    const viaGet = popup()
    viaGet.passkey.create.mockResolvedValue({
      credentialId: new ArrayBuffer(1),
    })
    viaGet.send(createContext())
    await untilTerminal(viaGet)
    expect(allZero(viaGet.prfIssued[0] as ArrayBuffer)).toBe(true)
    viaGet.runtime.stop()
    vi.unstubAllGlobals()

    const thrown = popup()
    thrown.wallet.generateMnemonic.mockImplementation(() => {
      throw new Error(`boom ${MNEMONIC}`)
    })
    thrown.send(createContext())
    expect(await untilTerminal(thrown)).toMatchObject({
      type: 'rejected',
      code: 'failed',
    })
    expect(allZero(thrown.prfIssued[0] as ArrayBuffer)).toBe(true)
    expect(JSON.stringify(thrown.posted)).not.toContain('chase')
  })

  it('rejects a PRF of the wrong length and wipes it', async () => {
    const h = popup()
    h.passkey.create.mockImplementation(async () => ({
      prfOutputAtCreate: h.issuePrf(new Uint8Array(16).fill(7)),
      credentialId: new ArrayBuffer(1),
    }))
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'rejected',
      code: 'failed',
      reason: 'something went wrong, try again',
    })
    expect(allZero(h.prfIssued[0] as ArrayBuffer)).toBe(true)
    expect(h.wallet.generateMnemonic).not.toHaveBeenCalled()
  })

  it('posts nothing when the seed cannot be stored', async () => {
    const h = popup()
    h.store?.put.mockRejectedValue(new Error('quota'))
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'rejected',
      code: 'failed',
    })
    expect(h.posted.some((m) => m.type === 'wallet-created')).toBe(false)
  })

  it('closes the popup after success', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = popup()
    h.send(createContext())
    await untilTerminal(h)
    expect(h.closeWindow).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1500)
    expect(h.closeWindow).toHaveBeenCalledTimes(1)
  })

  it('does not close the popup after stop()', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = popup()
    h.send(createContext())
    await untilTerminal(h)
    h.runtime.stop()
    vi.advanceTimersByTime(5000)
    expect(h.closeWindow).not.toHaveBeenCalled()
  })

  it('rejects busy for a second create-context while one is pending', async () => {
    const h = popup()
    let release: (answer: 'confirm' | 'cancel') => void = () => undefined
    h.ui.answers.create = new Promise((resolve) => {
      release = resolve
    })
    h.send(createContext())
    await vi.waitFor(() => expect(h.ui.names()).toContain('showCreate'))
    h.send(createContext({ label: 'Second' }))
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      code: 'failed',
      reason: 'busy',
    })
    release('confirm')
    await vi.waitFor(() => expect(terminals(h.posted)).toHaveLength(2))
    expect(terminals(h.posted)[1]?.type).toBe('wallet-created')
  })

  it('ignores a second create-context after a wallet was created', async () => {
    const h = popup()
    h.send(createContext())
    await untilTerminal(h)
    h.send(createContext({ label: 'Again' }))
    await quiet(50)
    expect(h.passkey.create).toHaveBeenCalledTimes(1)
    expect(terminals(h.posted)).toHaveLength(1)
  })

  it('ignores create-context in iframe mode', async () => {
    harness = createHarness({ mode: 'iframe' })
    harness.send(createContext())
    await quiet(50)
    expect(harness.ui.names()).not.toContain('showCreate')
    expect(terminals(harness.posted)).toEqual([])
  })
})

// AC7: create works in no-network mode, with the chain from deps.chainId (D23).
describe('runtime create flow: no-network mode', () => {
  it('posts wallet-created and predicts the Safe on the configured chain', async () => {
    const h = popup({ network: null, chainId: CHAIN_ID })
    h.send(createContext())
    expect(await untilTerminal(h)).toMatchObject({
      type: 'wallet-created',
      safeAddress: SAFE,
      ownerAddress: OWNER,
    })
    expect(h.wallet.predictSafeAddress).toHaveBeenCalledTimes(1)
    // The fake only declares the owner; the runtime passes the network too.
    const [owner, network] = h.wallet.predictSafeAddress.mock
      .calls[0] as unknown as [
      string,
      { chainId: number },
    ]
    expect(owner).toBe(OWNER)
    expect(network.chainId).toBe(CHAIN_ID)
  })

  it('with the real wallet layer, creates the D16 Safe and signs the challenge with the D16 owner', async () => {
    globalThis.Buffer ??= Buffer as unknown as typeof globalThis.Buffer
    const h = popup({
      network: null,
      chainId: CHAIN_ID,
      wallet: {
        generateMnemonic: () => MNEMONIC,
        withOwner,
        withSafeAccount,
        predictSafeAddress,
        waitForUserOperation,
      },
    })
    h.send(createContext())
    const result = await untilTerminal(h)
    expect(result).toMatchObject({
      type: 'wallet-created',
      safeAddress: D16_SAFE.toLowerCase(),
      ownerAddress: D16_OWNER,
    })
    if (result.type !== 'wallet-created') throw new Error('unexpected')
    expect(
      await verifyPersonalMessage({
        address: D16_OWNER,
        message: 'Register this wallet\nnonce-1',
        signature: result.ownerSignature,
      })
    ).toBe(true)
  }, 30_000)
})

describe('runtime create flow: D18', () => {
  const thirtyTwoBytes = 'a'.repeat(32)

  it('refuses a 32-byte challenge that reached the runtime without the validator', async () => {
    validator.bypass = true
    const h = popup()
    h.send(createContext({ challenge: { message: thirtyTwoBytes, nonce: 'n' } }))
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      code: 'invalid-request',
      reason: 'invalid request',
    })
    expect(h.ui.names()).not.toContain('showCreate')
    expect(h.passkey.create).not.toHaveBeenCalled()
    expect(h.signed).toEqual([])
  })

  it('counts UTF-8 bytes, not characters', async () => {
    validator.bypass = true
    // 16 two-byte characters: 16 characters, 32 bytes.
    const h = popup()
    h.send(createContext({ challenge: { message: 'é'.repeat(16), nonce: 'n' } }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'invalid-request' })
    expect(h.passkey.create).not.toHaveBeenCalled()
  })

  it('refuses a challenge with nothing visible', async () => {
    validator.bypass = true
    const h = popup()
    h.send(createContext({ challenge: { message: ' ​\n', nonce: 'n' } }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'invalid-request' })
    expect(h.passkey.create).not.toHaveBeenCalled()
  })

  it('signs a 31- or 33-byte challenge', async () => {
    const h = popup()
    h.send(createContext({ challenge: { message: 'a'.repeat(33), nonce: 'n' } }))
    expect((await untilTerminal(h)).type).toBe('wallet-created')
    expect(h.signed).toEqual(['a'.repeat(33)])
  })
})

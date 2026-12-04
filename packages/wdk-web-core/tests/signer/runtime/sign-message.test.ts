// @vitest-environment node
// Real WDK under jsdom fails ethers' cross-realm Uint8Array checks, so this file runs in Node.
import { Buffer } from 'buffer'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  generateMnemonic,
  predictSafeAddress,
  verifyPersonalMessage,
  waitForUserOperation,
  withOwner,
  withSafeAccount,
} from '../../../src/signer/wallet/wdk-account.js'
import {
  CHAIN_ID,
  OTHER_SAFE,
  OWNER,
  SAFE,
  SEED_FOR_OTHER_PASSKEY,
  SEED_FOR_OTHER_WALLET,
  SIGNATURE,
  allZero,
  createHarness,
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

// The app installs the global Buffer (T-010); tests do it themselves.
beforeAll(() => {
  globalThis.Buffer ??= Buffer as unknown as typeof globalThis.Buffer
})

// D16 vectors.
const D16_OWNER = '0x0A7F345a161491C88BE8eDF6929cbe209D91D7c7'
const D16_SAFE = '0x6b87C33dF02111f0c27E47DbBF36D456dF48e3c0'

const REAL_WALLET = {
  generateMnemonic,
  withOwner,
  withSafeAccount,
  predictSafeAddress,
  waitForUserOperation,
}

let harness: Harness | undefined

afterEach(() => {
  harness?.runtime.stop()
  harness = undefined
  validator.bypass = false
  vi.unstubAllGlobals()
})

const start = (options: HarnessOptions = {}): Harness => {
  harness = createHarness(options)
  return harness
}

describe('runtime sign-message flow', () => {
  it('signs with the real D16 owner in no-network mode; the signature verifies and the Safe is the D16 Safe', async () => {
    const h = start({
      network: null,
      chainId: CHAIN_ID,
      wallet: REAL_WALLET,
    })
    const message = 'Sign in to the example app\nnonce-7'
    h.send(signRequest({ message, expectedAddress: D16_SAFE }))
    const result = await untilTerminal(h)
    expect(result).toMatchObject({
      v: 1,
      type: 'message-signed',
      id: 'sign-1',
      ownerAddress: D16_OWNER,
      safeAddress: D16_SAFE.toLowerCase(),
    })
    if (result.type !== 'message-signed') throw new Error('unexpected')
    expect(
      await verifyPersonalMessage({
        address: D16_OWNER,
        message,
        signature: result.signature,
      })
    ).toBe(true)
    expect(
      await verifyPersonalMessage({
        address: OWNER,
        message,
        signature: result.signature,
      })
    ).toBe(false)
  }, 30_000)

  it('shows the message on the confirm screen, then signs and shows the result', async () => {
    const h = start()
    h.send(signRequest())
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'message-signed',
      id: 'sign-1',
      signature: SIGNATURE,
      ownerAddress: OWNER,
      safeAddress: SAFE,
    })
    const confirm = h.ui.calls.find((c) => c.name === 'showConfirm')
    expect(JSON.stringify(confirm?.arg)).toContain('nonce-7')
    expect(h.ui.names()).toEqual(
      expect.arrayContaining(['showConfirm', 'showWorking', 'showResult'])
    )
    expect(h.ui.calls).toContainEqual({
      name: 'showResult',
      arg: { status: 'signed' },
    })
    expect(h.signed).toEqual(['Sign in to the example app\nnonce-7'])
    expect(allZero(h.prfIssued[0] as ArrayBuffer)).toBe(true)
  })

  it('a user cancel signs nothing and never prompts', async () => {
    const h = start()
    h.ui.answers.confirm = 'cancel'
    h.send(signRequest())
    expect(await untilTerminal(h)).toMatchObject({
      id: 'sign-1',
      code: 'cancelled',
    })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.signed).toEqual([])
  })

  it('a wrong passkey ends with wrong-wallet and nothing signed (Review Focus 3)', async () => {
    const h = start({ seedStore: null })
    h.send(signRequest({ encryptedSeed: SEED_FOR_OTHER_PASSKEY }))
    expect(await untilTerminal(h)).toMatchObject({
      id: 'sign-1',
      code: 'wrong-wallet',
    })
    expect(h.signed).toEqual([])
  })

  it("another wallet's seed ends with wrong-wallet and nothing signed (Review Focus 3)", async () => {
    const h = start({ seedStore: null })
    h.send(signRequest({ encryptedSeed: SEED_FOR_OTHER_WALLET }))
    expect(await untilTerminal(h)).toMatchObject({
      id: 'sign-1',
      code: 'wrong-wallet',
    })
    expect(h.signed).toEqual([])
  })

  it('a request for another Safe ends with wrong-wallet and nothing signed', async () => {
    const h = start()
    h.send(signRequest({ expectedAddress: OTHER_SAFE }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(h.signed).toEqual([])
  })

  it('works in no-network mode with the fake wallet too', async () => {
    const h = start({ network: null, chainId: CHAIN_ID })
    h.send(signRequest())
    expect((await untilTerminal(h)).type).toBe('message-signed')
    expect(h.wallet.predictSafeAddress).toHaveBeenCalledWith(
      OWNER,
      expect.objectContaining({ chainId: CHAIN_ID })
    )
  })

  it('answers busy while another request runs', async () => {
    const h = start()
    h.ui.holdConfirm()
    h.send(signRequest())
    await until(() => h.ui.names().includes('showConfirm'))
    h.send(signRequest({ id: 'sign-2' }))
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]).toMatchObject({
      id: 'sign-2',
      reason: 'busy',
    })
  })
})

describe('runtime sign-message flow: D18', () => {
  const thirtyTwoBytes = 'x'.repeat(32)

  it('refuses a 32-byte message that reached the runtime without the validator, before any screen or prompt', async () => {
    validator.bypass = true
    const h = start()
    h.send(signRequest({ message: thirtyTwoBytes }))
    expect(await untilTerminal(h)).toEqual({
      v: 1,
      type: 'rejected',
      id: 'sign-1',
      code: 'invalid-request',
      reason: 'invalid request',
    })
    expect(h.ui.names()).not.toContain('showConfirm')
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.seedSource.load).not.toHaveBeenCalled()
    expect(h.signed).toEqual([])
  })

  it('counts UTF-8 bytes: 8 four-byte characters are refused', async () => {
    validator.bypass = true
    const h = start()
    h.send(signRequest({ message: '\u{1F600}'.repeat(8) }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'invalid-request' })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('refuses a message with nothing visible', async () => {
    validator.bypass = true
    const h = start()
    h.send(signRequest({ message: '​ \n' }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'invalid-request' })
    expect(h.signed).toEqual([])
  })

  it('the validator answers invalid-request for a 32-byte message too', async () => {
    const h = start()
    h.send(signRequest({ message: thirtyTwoBytes }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'invalid-request' })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
  })

  it('signs 31 and 33 bytes', async () => {
    const h = start()
    h.send(signRequest({ message: 'x'.repeat(31) }))
    await until(() => terminals(h.posted).length === 1)
    h.send(signRequest({ id: 'sign-2', message: 'x'.repeat(33) }))
    await until(() => terminals(h.posted).length === 2)
    await quiet(10)
    expect(h.signed).toEqual(['x'.repeat(31), 'x'.repeat(33)])
  })
})

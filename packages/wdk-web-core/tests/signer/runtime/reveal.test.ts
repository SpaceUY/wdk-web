// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAIN_ID,
  MNEMONIC,
  SEED_FOR_OTHER_PASSKEY,
  SEED_FOR_OTHER_WALLET,
  allZero,
  cancelRequest,
  createContext,
  createHarness,
  everything,
  quiet,
  revealRequest,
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

const WORDS = MNEMONIC.split(' ')

const phraseShown = (h: Harness): Promise<void> =>
  until(() => h.ui.names().includes('showPhrase'))

const revealed = (h: Harness) => h.posted.filter((m) => m.type === 'revealed')

describe('runtime reveal flow', () => {
  it('intro → passkey → phrase; revealed only after done, words never posted, wiped on done', async () => {
    const h = start({ revealTimeoutMs: 60_000 })
    h.send(revealRequest())
    await phraseShown(h)
    const names = h.ui.names()
    expect(names.indexOf('showRevealIntro')).toBeLessThan(names.indexOf('showPhrase'))
    expect(h.passkey.getPrf).toHaveBeenCalledTimes(1)
    expect(h.ui.calls.find((c) => c.name === 'showPhrase')?.arg).toEqual({
      words: WORDS,
      expiresInMs: 60_000,
    })
    expect(allZero(h.prfIssued[0] as ArrayBuffer)).toBe(true)
    await quiet(20)
    expect(revealed(h)).toEqual([])
    expect(h.ui.names()).not.toContain('wipe')

    h.ui.donePhrase()
    await until(() => revealed(h).length === 1)
    expect(revealed(h)).toEqual([{ v: 1, type: 'revealed', id: 'reveal-1' }])
    expect(h.ui.names()).toContain('wipe')
    expect(h.ui.names().indexOf('wipe')).toBeLessThan(h.ui.names().lastIndexOf('showIdle'))
    for (const word of new Set(WORDS)) {
      expect(everything(h)).not.toMatch(new RegExp(`\\b${word}\\b`))
    }
  })

  it('defaults to a 3-minute phrase and wipes when it times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = start()
    h.send(revealRequest())
    await vi.waitFor(() => expect(h.ui.names()).toContain('showPhrase'))
    expect(h.ui.calls.find((c) => c.name === 'showPhrase')?.arg).toMatchObject({
      expiresInMs: 180_000,
    })
    // vi.waitFor advances fake time a little while it polls.
    await vi.advanceTimersByTimeAsync(170_000)
    expect(h.ui.names()).not.toContain('wipe')
    expect(revealed(h)).toEqual([])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.ui.names()).toContain('wipe')
    expect(revealed(h)).toHaveLength(1)
  })

  it('wipes when the page is hidden', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.hide()
    expect(h.ui.names()).toContain('wipe')
    expect(revealed(h)).toHaveLength(1)
  })

  it('wipes on a cancel-request without id and tells the host nothing', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(cancelRequest())
    expect(h.ui.names()).toContain('wipe')
    h.ui.donePhrase()
    await quiet(20)
    expect(terminals(h.posted)).toEqual([])
  })

  it('wipes on a cancel-request for its id and tells the host nothing', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(cancelRequest('reveal-1'))
    expect(h.ui.names()).toContain('wipe')
    await quiet(20)
    expect(terminals(h.posted)).toEqual([])
  })

  it('ignores a cancel-request for another id', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(cancelRequest('other'))
    expect(h.ui.names()).not.toContain('wipe')
  })

  it('wipes on any new request, answers revealed, and runs the new request', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(signRequest())
    expect(h.ui.names()).toContain('wipe')
    expect(revealed(h)).toHaveLength(1)
    await until(() => h.posted.some((m) => m.type === 'message-signed'))
  })

  it('wipes on a new request that fails validation, then answers it invalid-request', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(signRequest({ id: 'bad', message: '' }))
    expect(h.ui.names()).toContain('wipe')
    expect(revealed(h)).toHaveLength(1)
    expect(terminals(h.posted)).toEqual([
      expect.objectContaining({ type: 'revealed', id: 'reveal-1' }),
      expect.objectContaining({
        type: 'rejected',
        id: 'bad',
        code: 'invalid-request',
      }),
    ])
  })

  it('wipes on a create-context, which the iframe does not run', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(createContext())
    expect(h.ui.names()).toContain('wipe')
    expect(revealed(h)).toHaveLength(1)
    expect(h.ui.names()).not.toContain('showCreate')
  })

  it('a new reveal request replaces the phrase', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.send(revealRequest({ id: 'reveal-2' }))
    expect(h.ui.names()).toContain('wipe')
    await until(() => h.ui.names().filter((n) => n === 'showPhrase').length === 2)
    h.ui.donePhrase()
    await until(() => revealed(h).length === 2)
    expect(revealed(h).map((m) => 'id' in m && m.id)).toEqual([
      'reveal-1',
      'reveal-2',
    ])
  })

  it('a cancelled intro never prompts', async () => {
    const h = start()
    h.ui.answers.revealIntro = 'cancel'
    h.send(revealRequest())
    expect(await untilTerminal(h)).toMatchObject({
      id: 'reveal-1',
      code: 'cancelled',
    })
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.ui.names()).not.toContain('showPhrase')
  })

  it('a wrong passkey shows nothing (Review Focus 3)', async () => {
    const h = start({ seedStore: null })
    h.send(revealRequest({ encryptedSeed: SEED_FOR_OTHER_PASSKEY }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(h.ui.names()).not.toContain('showPhrase')
  })

  it("another wallet's seed shows nothing (Review Focus 3)", async () => {
    const h = start({ seedStore: null })
    h.send(revealRequest({ encryptedSeed: SEED_FOR_OTHER_WALLET }))
    expect(await untilTerminal(h)).toMatchObject({ code: 'wrong-wallet' })
    expect(h.ui.names()).not.toContain('showPhrase')
  })

  it('a failing phrase screen is wiped and rejected', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.ui.failPhrase()
    expect(await untilTerminal(h)).toMatchObject({
      id: 'reveal-1',
      code: 'failed',
    })
    expect(h.ui.names()).toContain('wipe')
  })

  it('stop() wipes the phrase', async () => {
    const h = start()
    h.send(revealRequest())
    await phraseShown(h)
    h.runtime.stop()
    expect(h.ui.names()).toContain('wipe')
  })

  it('works in no-network mode', async () => {
    const h = start({ network: null, chainId: CHAIN_ID })
    h.send(revealRequest())
    await phraseShown(h)
  })
})

// @vitest-environment node
// Review Focus 2: the host closes the dialog while a passkey prompt is open.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OWNER,
  USER_OP_HASH,
  allZero,
  cancelRequest,
  createContext,
  createHarness,
  executeRequest,
  pendingPrompt,
  quiet,
  revealRequest,
  signRequest,
  terminals,
  until,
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

// Screens that would show, sign, send or reveal something.
const ACTING = ['showPhrase', 'showResult', 'showError', 'showConfirm', 'showRevealIntro']

const requests = [
  ['execute', executeRequest],
  ['sign-message', signRequest],
  ['reveal', revealRequest],
] as const

describe('cancel-request without id during a passkey prompt', () => {
  for (const [name, request] of requests) {
    it(`${name}: nothing is shown, signed, sent or revealed when the prompt resolves`, async () => {
      const h = start()
      const prompt = pendingPrompt(h)
      h.send(request())
      await until(() => h.passkey.getPrf.mock.calls.length === 1)
      const before = h.ui.calls.length

      h.send(cancelRequest())
      expect(h.ui.names().slice(before)).toEqual(['wipe', 'showIdle'])
      const late = prompt.answer()
      await quiet(50)

      const after = h.ui.names().slice(before + 2)
      expect(after.filter((n) => ACTING.includes(n))).toEqual([])
      expect(h.ui.names().slice(before)).not.toContain('showPhrase')
      expect(h.signed).toEqual([])
      expect(h.sent).toEqual([])
      expect(h.wallet.withOwner).not.toHaveBeenCalled()
      expect(h.wallet.withSafeAccount).not.toHaveBeenCalled()
      expect(h.posted.filter((m) => m.type !== 'ready')).toEqual([])
      expect(allZero(late)).toBe(true)
    })

    it(`${name}: the signer takes the next request at once`, async () => {
      const h = start()
      const prompt = pendingPrompt(h)
      h.send(request())
      await until(() => h.passkey.getPrf.mock.calls.length === 1)
      h.send(cancelRequest())
      h.send(signRequest({ id: 'next' }))
      await until(() => h.posted.some((m) => m.type === 'message-signed'))
      prompt.answer()
      await quiet(30)
      expect(terminals(h.posted)).toEqual([
        expect.objectContaining({ type: 'message-signed', id: 'next' }),
      ])
    })
  }

  it('ends the request at once and clears its deadline when the prompt never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = start()
    pendingPrompt(h)
    h.send(signRequest())
    await vi.waitFor(() => expect(h.passkey.getPrf).toHaveBeenCalled())
    expect(vi.getTimerCount()).toBe(1)
    h.send(cancelRequest())
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(terminals(h.posted)).toEqual([])
  })

  it('a cancel for the request id behaves the same', async () => {
    const h = start()
    const prompt = pendingPrompt(h)
    h.send(signRequest())
    await until(() => h.passkey.getPrf.mock.calls.length === 1)
    h.send(cancelRequest('sign-1'))
    prompt.answer()
    await quiet(50)
    expect(h.signed).toEqual([])
    expect(terminals(h.posted)).toEqual([])
    expect(h.ui.names()).not.toContain('showResult')
  })

  it('a cancel for another id is ignored', async () => {
    const h = start()
    const prompt = pendingPrompt(h)
    h.send(signRequest())
    await until(() => h.passkey.getPrf.mock.calls.length === 1)
    h.send(cancelRequest('other'))
    prompt.answer()
    await until(() => h.posted.some((m) => m.type === 'message-signed'))
  })
})

// The wallet opens (WDK construction, policy registration) after the seed was
// decrypted: the guard around it has already given up, but the callback still
// runs later. Only the checks inside the callbacks stop it.
describe('cancel-request without id while the wallet opens', () => {
  const gate = (): { wait: Promise<void>; release(): void } => {
    let release: () => void = () => undefined
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    return { wait, release: () => release() }
  }

  it('execute: nothing is sent and nothing posted when withSafeAccount opens late', async () => {
    const h = start()
    const g = gate()
    let entered = false
    let account: { sendCalls: ReturnType<typeof vi.fn> } | undefined
    h.wallet.withSafeAccount.mockImplementationOnce(async (_m, _n, fn) => {
      entered = true
      await g.wait
      const sendCalls = vi.fn(async () => ({ userOpHash: USER_OP_HASH }))
      account = { sendCalls }
      return fn({ address: `0x${'1a'.repeat(20)}`, sendCalls })
    })
    h.send(executeRequest())
    await until(() => entered)
    const before = h.ui.calls.length
    h.send(cancelRequest())
    g.release()
    await quiet(50)

    expect(account?.sendCalls).not.toHaveBeenCalled()
    expect(h.posted.filter((m) => m.type !== 'ready')).toEqual([])
    expect(
      h.ui.calls
        .slice(before)
        .filter((c) => c.name === 'showWorking' || ACTING.includes(c.name))
    ).toEqual([])
  })

  it('sign-message: nothing is signed and nothing posted when withOwner opens late', async () => {
    const h = start()
    const g = gate()
    let entered = false
    const sign = vi.fn(async () => `0x${'12'.repeat(65)}`)
    h.wallet.withOwner.mockImplementationOnce(async (_m, fn) => {
      entered = true
      await g.wait
      return fn({ address: OWNER, signPersonalMessage: sign })
    })
    h.send(signRequest())
    await until(() => entered)
    h.send(cancelRequest())
    g.release()
    await quiet(50)

    expect(sign).not.toHaveBeenCalled()
    expect(h.posted.filter((m) => m.type !== 'ready')).toEqual([])
    expect(h.ui.names()).not.toContain('showResult')
  })

  it('reveal: nothing is shown and nothing posted when withOwner opens late', async () => {
    const h = start()
    const g = gate()
    let entered = false
    h.wallet.withOwner.mockImplementationOnce(async (_m, fn) => {
      entered = true
      await g.wait
      return fn({ address: OWNER, signPersonalMessage: vi.fn() })
    })
    h.send(revealRequest())
    await until(() => entered)
    h.send(cancelRequest())
    g.release()
    await quiet(50)

    expect(h.ui.names()).not.toContain('showPhrase')
    expect(h.posted.filter((m) => m.type !== 'ready')).toEqual([])
  })
})

describe('cancel-request at other moments', () => {
  it('during the confirm screen frees the signer and shows idle, silently', async () => {
    const h = start()
    h.ui.holdConfirm()
    h.send(executeRequest())
    await until(() => h.ui.names().includes('showConfirm'))
    h.send(cancelRequest())
    await quiet(30)
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(terminals(h.posted)).toEqual([])
    expect(h.ui.names()).toContain('showIdle')
  })

  it('while the seed loads, nothing is prompted or sent', async () => {
    let release: (seed: string) => void = () => undefined
    const h = start({
      seedSource: {
        load: () =>
          new Promise((resolve) => {
            release = resolve
          }),
      },
    })
    h.send(executeRequest())
    await until(() => h.seedSource.load.mock.calls.length === 1)
    h.send(cancelRequest())
    release('v1.AAAA.AAAA')
    await quiet(30)
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(terminals(h.posted)).toEqual([])
  })

  it('after execute-sent is ignored and execute-status still arrives', async () => {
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
    h.send(cancelRequest())
    h.send(cancelRequest('req-1'))
    release({ status: 'confirmed' })
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]).toMatchObject({
      type: 'execute-status',
      id: 'req-1',
    })
  })

  // The policy rules run inside sendCalls, after commit(): the point of no
  // return comes before the policy evaluation, so a cancel there is ignored.
  it('while sendCalls runs (policy evaluation included) is ignored: the operation may already have left', async () => {
    const h = start()
    let finishSend: () => void = () => undefined
    h.wallet.withSafeAccount.mockImplementationOnce(async (_m, _n, fn) =>
      fn({
        address: `0x${'1a'.repeat(20)}`,
        sendCalls: () =>
          new Promise((resolve) => {
            finishSend = () => resolve({ userOpHash: USER_OP_HASH })
          }),
      })
    )
    h.send(executeRequest())
    await until(() => h.ui.calls.some((c) => c.name === 'showWorking' && (c.arg as { step: string }).step === 'send'))
    h.send(cancelRequest())
    finishSend()
    await until(() => terminals(h.posted).length === 1)
    expect(h.posted.map((m) => m.type)).toContain('execute-sent')
  })

  it('with nothing in flight wipes and shows idle', async () => {
    const h = start()
    h.send(cancelRequest())
    expect(h.ui.names()).toEqual(expect.arrayContaining(['wipe', 'showIdle']))
    expect(terminals(h.posted)).toEqual([])
  })

  it('a cancelled handler that settles late does not free the next request', async () => {
    const h = start()
    const first = pendingPrompt(h)
    h.send(signRequest({ id: 'first' }))
    await until(() => h.passkey.getPrf.mock.calls.length === 1)
    h.send(cancelRequest('first'))
    h.ui.holdConfirm()
    h.send(signRequest({ id: 'second' }))
    await until(() => h.ui.names().filter((n) => n === 'showConfirm').length === 2)
    first.answer()
    await quiet(30)
    h.send(signRequest({ id: 'third' }))
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]).toMatchObject({ id: 'third', reason: 'busy' })
  })

  it('stop() ends a request at its confirm screen: a later confirm sends nothing', async () => {
    const h = start()
    let answer: (value: 'confirm' | 'cancel') => void = () => undefined
    h.ui.answers.confirm = new Promise((resolve) => {
      answer = resolve
    })
    h.send(executeRequest())
    await until(() => h.ui.names().includes('showConfirm'))
    h.runtime.stop()
    answer('confirm')
    await quiet(50)
    expect(h.passkey.getPrf).not.toHaveBeenCalled()
    expect(h.wallet.withSafeAccount).not.toHaveBeenCalled()
    expect(h.sent).toEqual([])
    expect(h.posted.filter((m) => m.type !== 'ready')).toEqual([])
  })

  it('stop() ends a request waiting on its passkey prompt', async () => {
    const h = start()
    const prompt = pendingPrompt(h)
    h.send(signRequest())
    await until(() => h.passkey.getPrf.mock.calls.length === 1)
    h.runtime.stop()
    const late = prompt.answer()
    await quiet(50)
    expect(h.wallet.withOwner).not.toHaveBeenCalled()
    expect(h.signed).toEqual([])
    expect(allZero(late)).toBe(true)
  })

  it('is ignored in create-popup mode', async () => {
    const h = start({ mode: 'create-popup' })
    h.send(createContext())
    h.send(cancelRequest())
    await until(() => terminals(h.posted).length === 1)
    expect(terminals(h.posted)[0]?.type).toBe('wallet-created')
    expect(h.ui.names()).not.toContain('wipe')
  })

  it('from another origin is ignored', async () => {
    const h = start()
    const prompt = pendingPrompt(h)
    h.send(signRequest())
    await until(() => h.passkey.getPrf.mock.calls.length === 1)
    h.send(cancelRequest(), { origin: 'https://evil.example.test' })
    prompt.answer()
    await until(() => h.posted.some((m) => m.type === 'message-signed'))
  })
})

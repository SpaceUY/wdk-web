// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WdkWebError, createWdkWeb, type WdkWeb } from '../../src/index.js'

const ORIGIN = 'https://signer.example.test'
const SAFE = '0x1111111111111111111111111111111111111111'
const OWNER = '0x3333333333333333333333333333333333333333'
const TOKEN = '0x4444444444444444444444444444444444444444'
const RECIPIENT = '0x2222222222222222222222222222222222222222'
const CALL = { to: RECIPIENT, value: '0', data: '0xa9059cbb' }
const HASH = `0x${'a'.repeat(64)}`
const TX_HASH = `0x${'b'.repeat(64)}`
const SIGNATURE = `0x${'ab'.repeat(65)}`
const SEED = 'v1.abc.def'
const READY = {
  v: 1,
  type: 'ready',
  supported: true,
  chainId: 11155111,
  canExecute: true,
}
const LOOKALIKE_ORIGINS = [
  'http://signer.example.test',
  'https://signer.example.test:8443',
  'https://sub.signer.example.test',
  'https://signer.example.test.evil.test',
  'https://example.test',
  'null',
]

type Mock = ReturnType<typeof vi.fn>
type PostMock = { mock: { calls: unknown[][] } }
type Posted = Record<string, unknown> & { id: string; type: string }

type FakePopup = {
  closed: boolean
  postMessage: Mock
  close: Mock
  focus: Mock
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

// Runs pending promise jobs without letting any queued task (a timer or a
// dialog close event) run.
async function microtasks() {
  for (let index = 0; index < 20; index++) await Promise.resolve()
}

function emit(source: unknown, data: unknown, origin = ORIGIN) {
  const event = new MessageEvent('message', { data, origin })
  Object.defineProperty(event, 'source', { value: source })
  window.dispatchEvent(event)
}

function fakePopup(): FakePopup {
  return {
    closed: false,
    postMessage: vi.fn(),
    close: vi.fn(),
    focus: vi.fn(),
  }
}

function mockOpen(popup: FakePopup | null) {
  return vi
    .spyOn(window, 'open')
    .mockReturnValue(popup as unknown as Window | null)
}

function getFrame(): HTMLIFrameElement {
  const frame = document.querySelector('iframe')
  if (!frame) throw new Error('iframe not found')
  return frame
}

function getDialog(): HTMLDialogElement {
  const dialog = document.querySelector('dialog')
  if (!dialog) throw new Error('dialog not found')
  return dialog
}

function settle<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  )
}

function posted(framePost: PostMock): Posted[] {
  return framePost.mock.calls.map((call) => call[0] as Posted)
}

function lastPosted(framePost: PostMock): Posted {
  const all = posted(framePost)
  const last = all.at(-1)
  if (!last) throw new Error('nothing posted')
  return last
}

function cancels(framePost: PostMock) {
  return posted(framePost).filter((message) => message.type === 'cancel-request')
}

function wipes(framePost: PostMock) {
  return cancels(framePost).filter((message) => !('id' in message))
}

let closeEvents = 0

// jsdom has no dialog behaviour. This follows the HTML spec closely enough
// for the client: close() drops `open` at once but fires `close` from a
// queued task, as browsers do. A synchronous `close` would hide the bug
// where a late close event cancels the request that followed.
function installDialog() {
  HTMLDialogElement.prototype.showModal = function showModal() {
    if (this.hasAttribute('open')) return
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close() {
    if (!this.hasAttribute('open')) return
    this.removeAttribute('open')
    setTimeout(() => {
      // A dialog left over from an earlier test does not count.
      if (this.isConnected) closeEvents += 1
      this.dispatchEvent(new Event('close'))
    }, 0)
  }
}

// What the browser does on Escape or a back gesture.
function userCloses() {
  getDialog().close()
}

function setup(options: { signerOrigin?: string; name?: string } = {}) {
  const web = createWdkWeb({ signerOrigin: ORIGIN, ...options })
  const frameWindow = getFrame().contentWindow as Window
  const framePost = vi
    .spyOn(frameWindow, 'postMessage')
    .mockImplementation(() => undefined)
  return { web, frameWindow, framePost }
}

type Harness = ReturnType<typeof setup>

async function startExecute(
  harness: Harness,
  getAccessToken: () => Promise<string> = vi.fn().mockResolvedValue('token')
) {
  emit(harness.frameWindow, READY)
  const settled = settle(
    harness.web.execute({ calls: [CALL], expectedAddress: SAFE, getAccessToken })
  )
  await flush()
  return { id: lastPosted(harness.framePost).id, settled }
}

async function startSign(harness: Harness, message = 'hello') {
  emit(harness.frameWindow, READY)
  const settled = settle(
    harness.web.signMessage({
      message,
      expectedAddress: SAFE,
      encryptedSeed: SEED,
    })
  )
  await flush()
  return { id: lastPosted(harness.framePost).id, settled }
}

async function startReveal(harness: Harness) {
  emit(harness.frameWindow, READY)
  const settled = settle(
    harness.web.revealRecoveryPhrase({
      expectedAddress: SAFE,
      encryptedSeed: SEED,
    })
  )
  await flush()
  return { id: lastPosted(harness.framePost).id, settled }
}

function signed(id: string) {
  return {
    v: 1,
    type: 'message-signed',
    id,
    signature: SIGNATURE,
    ownerAddress: OWNER,
    safeAddress: SAFE,
  }
}

function sent(id: string) {
  return { v: 1, type: 'execute-sent', id, userOpHash: HASH }
}

function status(id: string, value = 'confirmed') {
  return { v: 1, type: 'execute-status', id, status: value }
}

let web: WdkWeb | null = null

beforeEach(() => {
  closeEvents = 0
  installDialog()
})

afterEach(() => {
  web?.destroy()
  web = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('createWdkWeb', () => {
  it('creates a closed dialog with the signer iframe at creation', () => {
    ;({ web } = setup())
    const frame = getFrame()
    expect(getDialog().open).toBe(false)
    expect(frame.getAttribute('src')).toBe(`${ORIGIN}/?lang=en-US`)
    expect(frame.getAttribute('allow')).toBe(
      `publickey-credentials-get ${ORIGIN}; publickey-credentials-create ${ORIGIN}`
    )
  })

  it('titles the frame and labels the dialog with the name option', () => {
    ;({ web } = setup({ name: 'Example' }))
    expect(getFrame().title).toBe('Example Signer')
    expect(getDialog().getAttribute('aria-label')).toBe('Example Signer')
  })

  it('uses a neutral title without a name', () => {
    ;({ web } = setup())
    expect(getFrame().title).toBe('Signer')
    expect(getDialog().getAttribute('aria-label')).toBe('Signer')
  })

  it.each(['', '   ', 'x'.repeat(65), 5])(
    'ignores an unusable name %j',
    (name) => {
      ;({ web } = setup({ name: name as string }))
      expect(getFrame().title).toBe('Signer')
    }
  )

  it('sizes the dialog and its iframe together so no viewport clips the iframe', () => {
    ;({ web } = setup())
    const { style } = getDialog()
    expect(style.maxWidth).toBe('100vw')
    expect(style.maxHeight).toBe('100dvh')
    expect(style.width).toBe('min(480px, 100vw)')
    expect(style.height).toBe('min(720px, 100dvh)')
    const frameStyle = getFrame().style
    expect(frameStyle.width).toBe('100%')
    expect(frameStyle.height).toBe('100%')
    expect(frameStyle.display).toBe('block')
  })

  it('resolves ready when the iframe reports ready', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, {
      ...READY,
      supported: false,
      reason: 'no-prf',
      canExecute: false,
    })
    await expect(web.ready).resolves.toEqual({
      supported: false,
      reason: 'no-prf',
      chainId: 11155111,
      canExecute: false,
    })
  })

  it('throws failed for an unparsable signerOrigin without echoing it', () => {
    for (const bad of ['', 'secret-value', '/relative', undefined, null, 5]) {
      let thrown: unknown
      try {
        createWdkWeb({ signerOrigin: bad as unknown as string })
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(WdkWebError)
      expect((thrown as WdkWebError).code).toBe('failed')
      expect((thrown as WdkWebError).message).toBe('invalid signer origin')
    }
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('throws failed for an opaque origin', () => {
    for (const bad of ['file:///tmp/x', 'data:text/plain,x', 'about:blank']) {
      expect(() => createWdkWeb({ signerOrigin: bad })).toThrow(
        'invalid signer origin'
      )
    }
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('throws failed when document.body is missing', () => {
    const { body } = document
    body.remove()
    try {
      expect(() => createWdkWeb({ signerOrigin: ORIGIN })).toThrow(WdkWebError)
    } finally {
      document.documentElement.append(body)
    }
  })
})

describe('origin checks', () => {
  it.each(LOOKALIKE_ORIGINS)(
    'ignores ready and results from the lookalike origin %s',
    async (origin) => {
      const harness = setup()
      web = harness.web
      let ready = false
      void web.ready.then(() => {
        ready = true
      })
      emit(harness.frameWindow, READY, origin)
      await flush()
      expect(ready).toBe(false)

      const { id, settled } = await startExecute(harness)
      let done = false
      void settled.then(() => {
        done = true
      })
      emit(harness.frameWindow, sent(id), origin)
      emit(harness.frameWindow, status(id), origin)
      emit(
        harness.frameWindow,
        { v: 1, type: 'rejected', id, code: 'cancelled', reason: 'x' },
        origin
      )
      await flush()
      expect(done).toBe(false)
      expect(getDialog().open).toBe(true)
    }
  )

  it.each(LOOKALIKE_ORIGINS)(
    'ignores popup messages from the lookalike origin %s',
    async (origin) => {
      ;({ web } = setup())
      const popup = fakePopup()
      mockOpen(popup)
      const getChallenge = vi.fn().mockResolvedValue({ message: 'm', nonce: 'n' })
      void web.createWallet({ label: 'wallet', getChallenge }).catch(() => undefined)
      emit(popup, READY, origin)
      await flush()
      expect(getChallenge).not.toHaveBeenCalled()
      expect(popup.postMessage).not.toHaveBeenCalled()
    }
  )

  it('honours the exact origin even when signerOrigin has a path', async () => {
    const harness = setup({ signerOrigin: `${ORIGIN}/some/path?x=1` })
    web = harness.web
    await startExecute(harness)
    expect(harness.framePost).toHaveBeenCalledTimes(1)
    expect(harness.framePost.mock.calls[0]?.[1]).toBe(ORIGIN)
  })

  it('ignores messages from another window', async () => {
    const harness = setup()
    web = harness.web
    let ready = false
    void web.ready.then(() => {
      ready = true
    })
    emit({}, READY)
    emit(null, READY)
    await flush()
    expect(ready).toBe(false)

    const { id, settled } = await startExecute(harness)
    let done = false
    void settled.then(() => {
      done = true
    })
    emit(window, status(id))
    emit(fakePopup(), status(id, 'failed'))
    await flush()
    expect(done).toBe(false)
  })

  it('ignores malformed and unknown messages without throwing', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    let done = false
    void settled.then(() => {
      done = true
    })
    for (const data of [
      null,
      'text',
      42,
      { ...status(id), extra: 1 },
      { ...status(id), v: 0 },
      { v: 1, type: 'unknown', id },
      { v: 1, type: 'revealed', id: 'x'.repeat(65) },
    ]) {
      expect(() => emit(harness.frameWindow, data)).not.toThrow()
    }
    await flush()
    expect(done).toBe(false)
  })
})

describe('execute', () => {
  it('asks for the access token only after ready, right before posting', async () => {
    const harness = setup()
    web = harness.web
    const getAccessToken = vi.fn().mockResolvedValue('token')
    const promise = web
      .execute({ calls: [CALL], expectedAddress: SAFE, getAccessToken })
      .catch(() => undefined)
    await flush()
    expect(getAccessToken).not.toHaveBeenCalled()
    expect(harness.framePost).not.toHaveBeenCalled()
    expect(getDialog().open).toBe(false)
    emit(harness.frameWindow, READY)
    await flush()
    expect(getAccessToken).toHaveBeenCalledTimes(1)
    expect(lastPosted(harness.framePost)).toEqual({
      v: 1,
      type: 'execute-request',
      id: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/),
      calls: [CALL],
      expectedAddress: SAFE,
      accessToken: 'token',
    })
    expect(getDialog().open).toBe(true)
    web.destroy()
    await promise
  })

  it('forwards attestation in the execute-request message', async () => {
    const harness = setup()
    web = harness.web
    const attestation = 'eyJhbGciOiJFUzI1NiJ9.eyJhIjoxfQ.c2ln_-09'
    emit(harness.frameWindow, READY)
    void web
      .execute({ calls: [CALL], expectedAddress: SAFE, encryptedSeed: SEED, attestation })
      .catch(() => undefined)
    await flush()
    expect(lastPosted(harness.framePost)).toMatchObject({
      type: 'execute-request',
      attestation,
    })
  })

  it('omits attestation when none is given', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    void web
      .execute({ calls: [CALL], expectedAddress: SAFE, encryptedSeed: SEED })
      .catch(() => undefined)
    await flush()
    expect(lastPosted(harness.framePost)).not.toHaveProperty('attestation')
  })

  it('rejects an invalid attestation as invalid-request without posting', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    await expect(
      web.execute({
        calls: [CALL],
        expectedAddress: SAFE,
        encryptedSeed: SEED,
        attestation: 'not-a-token',
      })
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(harness.framePost).not.toHaveBeenCalled()
  })

  it('passes the encrypted seed and never asks for a token it was not given', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    void web
      .execute({ calls: [CALL], expectedAddress: SAFE, encryptedSeed: SEED })
      .catch(() => undefined)
    await flush()
    const message = lastPosted(harness.framePost)
    expect(message).toMatchObject({ type: 'execute-request', encryptedSeed: SEED })
    expect(message).not.toHaveProperty('accessToken')
  })

  it('resolves on execute-status and closes the dialog', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    emit(harness.frameWindow, sent(id))
    emit(harness.frameWindow, { ...status(id), txHash: TX_HASH })
    await expect(settled).resolves.toEqual({
      value: { userOpHash: HASH, status: 'confirmed', txHash: TX_HASH },
    })
    expect(getDialog().open).toBe(false)
    await flush()
    expect(wipes(harness.framePost)).toHaveLength(0)
  })

  it('rejects failed when execute-status arrives before execute-sent', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    emit(harness.frameWindow, status(id))
    await expect(settled).resolves.toMatchObject({ error: { code: 'failed' } })
    expect(getDialog().open).toBe(false)
  })

  it('maps rejected codes to WdkWebError codes', async () => {
    const expected = {
      cancelled: 'rejected',
      'denied-by-policy': 'denied',
      'wrong-wallet': 'wrong-wallet',
      'invalid-request': 'invalid-request',
      unsupported: 'unsupported',
      'seed-unavailable': 'seed-unavailable',
      failed: 'failed',
    } as const
    for (const [code, mapped] of Object.entries(expected)) {
      const harness = setup()
      const { id, settled } = await startExecute(harness)
      emit(harness.frameWindow, { v: 1, type: 'rejected', id, code, reason: 'because' })
      const outcome = await settled
      const error = (outcome as { error: unknown }).error
      expect(error).toBeInstanceOf(WdkWebError)
      expect((error as WdkWebError).code).toBe(mapped)
      expect(getDialog().open).toBe(false)
      harness.web.destroy()
    }
  })

  it('ignores a message for another request id or without an id', async () => {
    const harness = setup()
    web = harness.web
    const { settled } = await startExecute(harness)
    let done = false
    void settled.then(() => {
      done = true
    })
    emit(harness.frameWindow, status('other'))
    emit(harness.frameWindow, { v: 1, type: 'rejected', code: 'cancelled', reason: 'no' })
    await flush()
    expect(done).toBe(false)
    expect(getDialog().open).toBe(true)
  })

  it('ignores a result meant for another kind of request', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    let done = false
    void settled.then(() => {
      done = true
    })
    emit(harness.frameWindow, signed(id))
    emit(harness.frameWindow, { v: 1, type: 'revealed', id })
    await flush()
    expect(done).toBe(false)
  })

  it('rejects unsupported without asking for a token when the signer is unsupported', async () => {
    const harness = setup()
    web = harness.web
    const getAccessToken = vi.fn().mockResolvedValue('token')
    emit(harness.frameWindow, { ...READY, supported: false, reason: 'no-prf' })
    await expect(
      web.execute({ calls: [CALL], expectedAddress: SAFE, getAccessToken })
    ).rejects.toMatchObject({ code: 'unsupported' })
    expect(getAccessToken).not.toHaveBeenCalled()
    expect(harness.framePost).not.toHaveBeenCalled()
  })

  it('rejects unsupported without posting when the signer cannot execute', async () => {
    const harness = setup()
    web = harness.web
    const getAccessToken = vi.fn().mockResolvedValue('token')
    emit(harness.frameWindow, { ...READY, canExecute: false })
    await expect(
      web.execute({ calls: [CALL], expectedAddress: SAFE, getAccessToken })
    ).rejects.toMatchObject({ code: 'unsupported' })
    expect(getAccessToken).not.toHaveBeenCalled()
    expect(harness.framePost).not.toHaveBeenCalled()
    expect(getDialog().open).toBe(false)
  })

  it('rejects failed without leaking the token error when getAccessToken throws', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    const error = await web
      .execute({
        calls: [CALL],
        expectedAddress: SAFE,
        getAccessToken: vi.fn().mockRejectedValue(new Error('secret-token')),
      })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WdkWebError)
    expect((error as WdkWebError).code).toBe('failed')
    expect((error as WdkWebError).message).not.toContain('secret-token')
    expect(harness.framePost).not.toHaveBeenCalled()
  })

  it.each([
    ['no calls', { calls: [], expectedAddress: SAFE }],
    ['a bad address', { calls: [CALL], expectedAddress: '0x12' }],
    ['a bad call', { calls: [{ ...CALL, value: '-1' }], expectedAddress: SAFE }],
    ['an oversized seed', { calls: [CALL], expectedAddress: SAFE, encryptedSeed: 'x'.repeat(1025) }],
    ['a token getter that is not a function', { calls: [CALL], expectedAddress: SAFE, getAccessToken: 'token' }],
  ])('rejects invalid-request without posting for %s', async (_, input) => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    await expect(web.execute(input as never)).rejects.toMatchObject({
      code: 'invalid-request',
    })
    expect(harness.framePost).not.toHaveBeenCalled()
    expect(getDialog().open).toBe(false)
  })

  it('rejects instead of throwing for a missing input', async () => {
    ;({ web } = setup())
    for (const call of [
      () => web?.execute(undefined as never),
      () => web?.signMessage(null as never),
      () => web?.revealRecoveryPhrase(undefined as never),
      () => web?.sendTransfer(undefined as never),
    ]) {
      let result: Promise<unknown> | undefined
      expect(() => {
        result = call()
      }).not.toThrow()
      await expect(result).rejects.toMatchObject({ code: 'invalid-request' })
    }
  })

  it('does not ask for a token when an encrypted seed is also given', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    const getAccessToken = vi.fn().mockResolvedValue('token')
    void web
      .execute({
        calls: [CALL],
        expectedAddress: SAFE,
        encryptedSeed: SEED,
        getAccessToken,
      })
      .catch(() => undefined)
    await flush()
    expect(getAccessToken).not.toHaveBeenCalled()
    const message = lastPosted(harness.framePost)
    expect(message).toMatchObject({ type: 'execute-request', encryptedSeed: SEED })
    expect(message).not.toHaveProperty('accessToken')
  })

  it.each([
    ['signMessage', (web: WdkWeb, extra: object) =>
      web.signMessage({ message: 'hello', expectedAddress: SAFE, ...extra })],
    ['revealRecoveryPhrase', (web: WdkWeb, extra: object) =>
      web.revealRecoveryPhrase({ expectedAddress: SAFE, ...extra })],
  ])('%s does not ask for a token when an encrypted seed is also given', async (_, call) => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    const getAccessToken = vi.fn().mockResolvedValue('token')
    void call(web, { encryptedSeed: SEED, getAccessToken }).catch(() => undefined)
    await flush()
    expect(getAccessToken).not.toHaveBeenCalled()
    expect(lastPosted(harness.framePost)).not.toHaveProperty('accessToken')
  })

  it.each([
    ['a number', 5],
    ['an empty string', ''],
    ['an oversized string', 'x'.repeat(4097)],
    ['undefined', undefined],
    ['an object', { secret: 'leak-me' }],
  ])('rejects invalid-request without posting or echoing when the token is %s', async (_, value) => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    const error = await web
      .execute({
        calls: [CALL],
        expectedAddress: SAFE,
        getAccessToken: vi.fn().mockResolvedValue(value as never),
      })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(WdkWebError)
    expect((error as WdkWebError).code).toBe('invalid-request')
    expect((error as WdkWebError).message).not.toContain('leak-me')
    expect((error as WdkWebError).message).not.toContain('xxxx')
    expect(harness.framePost).not.toHaveBeenCalled()
    expect(getDialog().open).toBe(false)
  })

  it('resolves pending with the known hash when a rejection follows execute-sent', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    emit(harness.frameWindow, sent(id))
    emit(harness.frameWindow, { v: 1, type: 'rejected', id, code: 'failed', reason: 'late' })
    await expect(settled).resolves.toEqual({
      value: { userOpHash: HASH, status: 'pending' },
    })
    expect(getDialog().open).toBe(false)
  })

  it('still rejects with the mapped code when the rejection comes before execute-sent', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    emit(harness.frameWindow, { v: 1, type: 'rejected', id, code: 'denied-by-policy', reason: 'no' })
    await expect(settled).resolves.toMatchObject({ error: { code: 'denied' } })
  })
})

describe('waiting for the signer', () => {
  const calls: [string, (web: WdkWeb) => Promise<unknown>][] = [
    ['execute', (web: WdkWeb) =>
      web.execute({ calls: [CALL], expectedAddress: SAFE, encryptedSeed: SEED })],
    ['signMessage', (web: WdkWeb) =>
      web.signMessage({ message: 'hello', expectedAddress: SAFE, encryptedSeed: SEED })],
    ['revealRecoveryPhrase', (web: WdkWeb) =>
      web.revealRecoveryPhrase({ expectedAddress: SAFE, encryptedSeed: SEED })],
    ['sendTransfer', (web: WdkWeb) =>
      web.sendTransfer({
        token: TOKEN,
        to: RECIPIENT,
        amount: 1n,
        expectedAddress: SAFE,
        encryptedSeed: SEED,
      })],
  ]

  it.each(calls)('%s rejects timeout after 30 s without a ready and closes the dialog', async (_, call) => {
    vi.useFakeTimers()
    const harness = setup()
    web = harness.web
    const settled = settle(call(web))
    await vi.advanceTimersByTimeAsync(29_999)
    let done = false
    void settled.then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(settled).resolves.toMatchObject({ error: { code: 'timeout' } })
    expect(getDialog().open).toBe(false)
    expect(harness.framePost).not.toHaveBeenCalled()
  })

  it('does not time out once the signer is ready', async () => {
    vi.useFakeTimers()
    const harness = setup()
    web = harness.web
    const getAccessToken = vi.fn().mockResolvedValue('token')
    const settled = settle(
      web.execute({ calls: [CALL], expectedAddress: SAFE, getAccessToken })
    )
    await vi.advanceTimersByTimeAsync(10_000)
    emit(harness.frameWindow, READY)
    await vi.advanceTimersByTimeAsync(60_000)
    let done = false
    void settled.then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    expect(getDialog().open).toBe(true)
    expect(lastPosted(harness.framePost)).toMatchObject({ type: 'execute-request' })
  })

  it('a replaced request keeps no timer that rejects the new one early', async () => {
    vi.useFakeTimers()
    const harness = setup()
    web = harness.web
    const first = settle(
      web.signMessage({ message: 'one', expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await vi.advanceTimersByTimeAsync(20_000)
    const second = settle(
      web.signMessage({ message: 'two', expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await expect(first).resolves.toMatchObject({ error: { code: 'rejected' } })
    await vi.advanceTimersByTimeAsync(15_000)
    let done = false
    void second.then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(second).resolves.toMatchObject({ error: { code: 'timeout' } })
  })
})

describe('one request at a time', () => {
  it('a replaced request is rejected while the dialog stays open and the new one proceeds', async () => {
    const harness = setup()
    web = harness.web
    const first = await startExecute(harness)
    expect(getDialog().open).toBe(true)
    const second = settle(
      web.signMessage({ message: 'second', expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await expect(first.settled).resolves.toMatchObject({
      error: {
        code: 'failed',
        message: expect.stringContaining('may have been sent'),
      },
    })
    // Let any queued close event run before the new request goes on.
    await flush()
    await flush()
    expect(closeEvents).toBe(0)
    expect(getDialog().open).toBe(true)
    const request = lastPosted(harness.framePost)
    expect(request).toMatchObject({ type: 'sign-message-request', message: 'second' })
    expect(request.id).not.toBe(first.id)
    expect(cancels(harness.framePost)).toEqual([
      { v: 1, type: 'cancel-request', id: first.id },
    ])
    emit(harness.frameWindow, signed(request.id))
    await expect(second).resolves.toEqual({
      value: { signature: SIGNATURE, ownerAddress: OWNER, safeAddress: SAFE },
    })
  })

  it('a replaced request that already sent resolves pending and is not cancelled', async () => {
    const harness = setup()
    web = harness.web
    const first = await startExecute(harness)
    emit(harness.frameWindow, sent(first.id))
    void web
      .revealRecoveryPhrase({ expectedAddress: SAFE, encryptedSeed: SEED })
      .catch(() => undefined)
    await expect(first.settled).resolves.toEqual({
      value: { userOpHash: HASH, status: 'pending' },
    })
    await flush()
    expect(cancels(harness.framePost)).toHaveLength(0)
    expect(getDialog().open).toBe(true)
    expect(lastPosted(harness.framePost).type).toBe('reveal-request')
  })

  it('a late close event from a finished request does not cancel the next one', async () => {
    const harness = setup()
    web = harness.web
    const first = await startExecute(harness)
    emit(harness.frameWindow, sent(first.id))
    emit(harness.frameWindow, status(first.id))
    await expect(first.settled).resolves.toMatchObject({ value: { status: 'confirmed' } })
    expect(getDialog().open).toBe(false)
    // The next request starts before the close event of the first is fired
    // and is still waiting on its token when that event arrives.
    let release: (token: string) => void = () => undefined
    const second = settle(
      web.execute({
        calls: [CALL],
        expectedAddress: SAFE,
        getAccessToken: () =>
          new Promise<string>((resolve) => {
            release = resolve
          }),
      })
    )
    await flush()
    expect(closeEvents).toBe(1)
    release('token-2')
    await flush()
    expect(getDialog().open).toBe(true)
    const request = lastPosted(harness.framePost)
    expect(request).toMatchObject({ type: 'execute-request', accessToken: 'token-2' })
    expect(wipes(harness.framePost)).toHaveLength(0)
    emit(harness.frameWindow, sent(request.id))
    emit(harness.frameWindow, status(request.id))
    await expect(second).resolves.toMatchObject({ value: { status: 'confirmed' } })
  })

  it('a late close event does not cancel a next request already shown', async () => {
    const harness = setup()
    web = harness.web
    const first = await startReveal(harness)
    emit(harness.frameWindow, { v: 1, type: 'revealed', id: first.id })
    await expect(first.settled).resolves.toEqual({ value: undefined })
    // Shown within microtasks, before the queued close event fires.
    const second = settle(
      web.signMessage({ message: 'next', expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await microtasks()
    await flush()
    expect(closeEvents).toBe(1)
    expect(getDialog().open).toBe(true)
    const request = lastPosted(harness.framePost)
    expect(request.type).toBe('sign-message-request')
    expect(wipes(harness.framePost)).toHaveLength(0)
    emit(harness.frameWindow, signed(request.id))
    await expect(second).resolves.toMatchObject({ value: { signature: SIGNATURE } })
  })

  it('two late close events in a row do not cancel the third request', async () => {
    const harness = setup()
    web = harness.web
    const first = await startSign(harness)
    emit(harness.frameWindow, {
      v: 1,
      type: 'rejected',
      id: first.id,
      code: 'cancelled',
      reason: 'no',
    })
    await first.settled
    const second = settle(
      web.revealRecoveryPhrase({ expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await microtasks()
    const secondId = lastPosted(harness.framePost).id
    emit(harness.frameWindow, {
      v: 1,
      type: 'rejected',
      id: secondId,
      code: 'wrong-wallet',
      reason: 'no',
    })
    await expect(second).resolves.toMatchObject({ error: { code: 'wrong-wallet' } })
    const third = await startSign(harness, 'third')
    expect(closeEvents).toBe(2)
    expect(getDialog().open).toBe(true)
    expect(wipes(harness.framePost)).toHaveLength(0)
    emit(harness.frameWindow, signed(third.id))
    await expect(third.settled).resolves.toMatchObject({ value: { signature: SIGNATURE } })
  })

  it('a second createWallet while one is pending rejects busy without touching the popup', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    const open = mockOpen(popup)
    const challenge = { message: 'sign this', nonce: 'nonce-1' }
    const first = web.createWallet({
      label: 'wallet',
      getChallenge: vi.fn().mockResolvedValue(challenge),
    })
    await expect(
      web.createWallet({
        label: 'wallet',
        getChallenge: vi.fn().mockResolvedValue(challenge),
      })
    ).rejects.toMatchObject({ code: 'failed', message: 'busy' })
    expect(open).toHaveBeenCalledTimes(1)
    expect(popup.focus).toHaveBeenCalledTimes(1)
    emit(popup, READY)
    await flush()
    emit(popup, {
      v: 1,
      type: 'wallet-created',
      safeAddress: SAFE,
      ownerAddress: OWNER,
      ownerSignature: SIGNATURE,
      nonce: 'nonce-1',
      encryptedSeed: SEED,
    })
    await expect(first).resolves.toMatchObject({ safeAddress: SAFE })
    expect(popup.close).not.toHaveBeenCalled()
  })
})

describe('the user closes the dialog', () => {
  it('posts cancel-request without id and fails a posted execute that has not reported execute-sent, saying it may have been sent', async () => {
    const harness = setup()
    web = harness.web
    const { settled } = await startExecute(harness)
    userCloses()
    await expect(settled).resolves.toMatchObject({
      error: {
        code: 'failed',
        message: expect.stringContaining('may have been sent'),
      },
    })
    expect(cancels(harness.framePost)).toEqual([{ v: 1, type: 'cancel-request' }])
    expect(harness.framePost.mock.calls.at(-1)?.[1]).toBe(ORIGIN)
  })

  it('rejects a pending message signature and a pending reveal the same way', async () => {
    for (const start of [startSign, startReveal]) {
      const harness = setup()
      const { settled } = await start(harness)
      userCloses()
      await expect(settled).resolves.toMatchObject({ error: { code: 'rejected' } })
      expect(wipes(harness.framePost)).toHaveLength(1)
      harness.web.destroy()
    }
  })

  it('resolves pending for an execute that was already sent', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    emit(harness.frameWindow, sent(id))
    userCloses()
    await expect(settled).resolves.toEqual({
      value: { userOpHash: HASH, status: 'pending' },
    })
    expect(wipes(harness.framePost)).toHaveLength(1)
  })

  it('cancels a request that replaced another and was not posted yet', async () => {
    const harness = setup()
    web = harness.web
    await startExecute(harness)
    let release: (token: string) => void = () => undefined
    const second = settle(
      web.execute({
        calls: [CALL],
        expectedAddress: SAFE,
        getAccessToken: () =>
          new Promise<string>((resolve) => {
            release = resolve
          }),
      })
    )
    await flush()
    expect(getDialog().open).toBe(true)
    userCloses()
    await expect(second).resolves.toMatchObject({ error: { code: 'rejected' } })
    const before = harness.framePost.mock.calls.length
    release('token-2')
    await flush()
    expect(harness.framePost.mock.calls.length).toBe(before)
    expect(getDialog().open).toBe(false)
  })

  it('a throwing postMessage never breaks the close', async () => {
    const harness = setup()
    web = harness.web
    const { settled } = await startExecute(harness)
    harness.framePost.mockImplementation(() => {
      throw new Error('gone')
    })
    userCloses()
    await expect(settled).resolves.toMatchObject({ error: { code: 'failed' } })
  })
})

describe('signMessage', () => {
  it('posts a sign-message-request and resolves with the signature', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startSign(harness, 'Sign in\nnonce 1')
    expect(lastPosted(harness.framePost)).toEqual({
      v: 1,
      type: 'sign-message-request',
      id,
      message: 'Sign in\nnonce 1',
      expectedAddress: SAFE,
      encryptedSeed: SEED,
    })
    expect(getDialog().open).toBe(true)
    emit(harness.frameWindow, signed(id))
    await expect(settled).resolves.toEqual({
      value: { signature: SIGNATURE, ownerAddress: OWNER, safeAddress: SAFE },
    })
  })

  it('leaves the signed screen up for a moment, then closes the dialog', async () => {
    vi.useFakeTimers()
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    const settled = settle(
      web.signMessage({ message: 'hello', expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await vi.advanceTimersByTimeAsync(0)
    emit(harness.frameWindow, signed(lastPosted(harness.framePost).id))
    await settled
    expect(getDialog().open).toBe(true)
    await vi.advanceTimersByTimeAsync(1500)
    expect(getDialog().open).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(wipes(harness.framePost)).toHaveLength(0)
  })

  it('a request started during the signed screen keeps the dialog open', async () => {
    vi.useFakeTimers()
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    void web
      .signMessage({ message: 'one', expectedAddress: SAFE, encryptedSeed: SEED })
      .catch(() => undefined)
    await vi.advanceTimersByTimeAsync(0)
    emit(harness.frameWindow, signed(lastPosted(harness.framePost).id))
    const next = settle(
      web.revealRecoveryPhrase({ expectedAddress: SAFE, encryptedSeed: SEED })
    )
    await vi.advanceTimersByTimeAsync(5000)
    expect(getDialog().open).toBe(true)
    expect(lastPosted(harness.framePost).type).toBe('reveal-request')
    let done = false
    void next.then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
  })

  it.each(['', 'x'.repeat(1025), 'bell\u0007'])(
    'rejects invalid-request without posting for message %j',
    async (message) => {
      const harness = setup()
      web = harness.web
      emit(harness.frameWindow, READY)
      await expect(
        web.signMessage({ message, expectedAddress: SAFE, encryptedSeed: SEED })
      ).rejects.toMatchObject({ code: 'invalid-request' })
      expect(harness.framePost).not.toHaveBeenCalled()
    }
  )

  it('is allowed when the signer cannot execute', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, { ...READY, canExecute: false })
    void web
      .signMessage({ message: 'hello', expectedAddress: SAFE, encryptedSeed: SEED })
      .catch(() => undefined)
    await flush()
    expect(lastPosted(harness.framePost).type).toBe('sign-message-request')
  })

  it('maps a rejection and closes the dialog', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startSign(harness)
    emit(harness.frameWindow, {
      v: 1,
      type: 'rejected',
      id,
      code: 'wrong-wallet',
      reason: 'another wallet',
    })
    await expect(settled).resolves.toMatchObject({ error: { code: 'wrong-wallet' } })
    expect(getDialog().open).toBe(false)
  })
})

describe('revealRecoveryPhrase', () => {
  it('posts a reveal-request and resolves with nothing on revealed', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startReveal(harness)
    expect(lastPosted(harness.framePost)).toEqual({
      v: 1,
      type: 'reveal-request',
      id,
      expectedAddress: SAFE,
      encryptedSeed: SEED,
    })
    emit(harness.frameWindow, { v: 1, type: 'revealed', id })
    await expect(settled).resolves.toEqual({ value: undefined })
    expect(getDialog().open).toBe(false)
    await flush()
    expect(wipes(harness.framePost)).toHaveLength(0)
  })

  it('fetches the access token right before posting', async () => {
    const harness = setup()
    web = harness.web
    const order: string[] = []
    harness.framePost.mockImplementation(() => {
      order.push('post')
    })
    emit(harness.frameWindow, READY)
    void web
      .revealRecoveryPhrase({
        expectedAddress: SAFE,
        getAccessToken: async () => {
          order.push('token')
          return 'token'
        },
      })
      .catch(() => undefined)
    await flush()
    expect(order).toEqual(['token', 'post'])
    expect(lastPosted(harness.framePost)).toMatchObject({ accessToken: 'token' })
  })

  it('does not ask for a token when it was replaced before ready', async () => {
    const harness = setup()
    web = harness.web
    const getAccessToken = vi.fn().mockResolvedValue('token')
    const first = settle(
      web.revealRecoveryPhrase({ expectedAddress: SAFE, getAccessToken })
    )
    void web
      .signMessage({ message: 'hello', expectedAddress: SAFE, encryptedSeed: SEED })
      .catch(() => undefined)
    await expect(first).resolves.toMatchObject({ error: { code: 'rejected' } })
    emit(harness.frameWindow, READY)
    await flush()
    expect(getAccessToken).not.toHaveBeenCalled()
    expect(posted(harness.framePost).map((message) => message.type)).toEqual([
      'sign-message-request',
    ])
  })
})

describe('sendTransfer', () => {
  it('posts exactly one ERC-20 transfer call to the token', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    const settled = settle(
      web.sendTransfer({
        token: TOKEN,
        to: '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01',
        amount: 1_000_000n,
        expectedAddress: SAFE,
        encryptedSeed: SEED,
      })
    )
    await flush()
    const request = lastPosted(harness.framePost)
    expect(request).toMatchObject({
      type: 'execute-request',
      expectedAddress: SAFE,
      encryptedSeed: SEED,
    })
    expect(request.calls).toEqual([
      {
        to: TOKEN,
        value: '0',
        data:
          '0xa9059cbb' +
          '000000000000000000000000abcdef0123456789abcdef0123456789abcdef01' +
          '00000000000000000000000000000000000000000000000000000000000f4240',
      },
    ])
    emit(harness.frameWindow, sent(request.id))
    emit(harness.frameWindow, status(request.id))
    await expect(settled).resolves.toEqual({
      value: { userOpHash: HASH, status: 'confirmed' },
    })
  })

  it('encodes the largest uint256 amount', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    void web
      .sendTransfer({
        token: TOKEN,
        to: RECIPIENT,
        amount: 2n ** 256n - 1n,
        expectedAddress: SAFE,
      })
      .catch(() => undefined)
    await flush()
    const [call] = lastPosted(harness.framePost).calls as { data: string }[]
    expect(call?.data).toBe(
      `0xa9059cbb000000000000000000000000${RECIPIENT.slice(2)}${'f'.repeat(64)}`
    )
  })

  it.each([
    ['a negative amount', { amount: -1n }],
    ['an amount above uint256', { amount: 2n ** 256n }],
    ['a number amount', { amount: 5 }],
    ['a bad token', { token: '0x123' }],
    ['a bad recipient', { to: 'someone' }],
  ])('rejects invalid-request without posting for %s', async (_, override) => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    await expect(
      web.sendTransfer({
        token: TOKEN,
        to: RECIPIENT,
        amount: 1n,
        expectedAddress: SAFE,
        ...override,
      } as never)
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(harness.framePost).not.toHaveBeenCalled()
  })
})

describe('destroy', () => {
  it('removes the dialog and the listener and rejects everything pending with closed', async () => {
    const harness = setup()
    web = harness.web
    const popup = fakePopup()
    mockOpen(popup)
    const create = settle(
      web.createWallet({
        label: 'wallet',
        getChallenge: async () => ({ message: 'm', nonce: 'n' }),
      })
    )
    const execution = await startExecute(harness)
    web.destroy()
    await expect(execution.settled).resolves.toMatchObject({ error: { code: 'closed' } })
    await expect(create).resolves.toMatchObject({ error: { code: 'closed' } })
    expect(popup.close).toHaveBeenCalled()
    expect(document.querySelector('dialog')).toBeNull()
    expect(document.querySelector('iframe')).toBeNull()
    expect(wipes(harness.framePost)).toHaveLength(1)
    expect(() => emit(harness.frameWindow, status(execution.id))).not.toThrow()
  })

  it('rejects an execute that was already sent with closed', async () => {
    const harness = setup()
    web = harness.web
    const { id, settled } = await startExecute(harness)
    emit(harness.frameWindow, sent(id))
    web.destroy()
    await expect(settled).resolves.toMatchObject({ error: { code: 'closed' } })
  })

  it('stops listening for messages', async () => {
    const harness = setup()
    const remove = vi.spyOn(window, 'removeEventListener')
    harness.web.destroy()
    expect(remove).toHaveBeenCalledWith('message', expect.any(Function))
    emit(harness.frameWindow, READY)
    await expect(harness.web.ready).rejects.toMatchObject({ code: 'closed' })
  })

  it('rejects every call afterwards with closed', async () => {
    const harness = setup()
    harness.web.destroy()
    const input = { expectedAddress: SAFE, encryptedSeed: SEED }
    await expect(harness.web.execute({ ...input, calls: [CALL] })).rejects.toMatchObject({ code: 'closed' })
    await expect(harness.web.signMessage({ ...input, message: 'm' })).rejects.toMatchObject({ code: 'closed' })
    await expect(harness.web.revealRecoveryPhrase(input)).rejects.toMatchObject({ code: 'closed' })
    await expect(
      harness.web.sendTransfer({ ...input, token: TOKEN, to: RECIPIENT, amount: 1n })
    ).rejects.toMatchObject({ code: 'closed' })
    await expect(
      harness.web.createWallet({ label: 'w', getChallenge: async () => ({ message: 'm', nonce: 'n' }) })
    ).rejects.toMatchObject({ code: 'closed' })
  })

  it('posts nothing for a request whose token arrives after destroy', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    let release: (token: string) => void = () => undefined
    const settled = settle(
      web.execute({
        calls: [CALL],
        expectedAddress: SAFE,
        getAccessToken: () =>
          new Promise<string>((resolve) => {
            release = resolve
          }),
      })
    )
    await flush()
    web.destroy()
    const before = harness.framePost.mock.calls.length
    release('token')
    await expect(settled).resolves.toMatchObject({ error: { code: 'closed' } })
    await flush()
    expect(harness.framePost.mock.calls.length).toBe(before)
    expect(posted(harness.framePost).some((message) => message.type === 'execute-request')).toBe(false)
  })
})

describe('createWallet', () => {
  const challenge = { message: 'sign this', nonce: 'nonce-1' }
  const walletCreated = {
    v: 1,
    type: 'wallet-created',
    safeAddress: SAFE,
    ownerAddress: OWNER,
    ownerSignature: SIGNATURE,
    nonce: 'nonce-1',
    encryptedSeed: SEED,
  }

  it('rejects popup-blocked when window.open returns null or throws', async () => {
    ;({ web } = setup())
    mockOpen(null)
    await expect(
      web.createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
    ).rejects.toMatchObject({ code: 'popup-blocked' })
    vi.spyOn(window, 'open').mockImplementation(() => {
      throw new DOMException('blocked by policy', 'SecurityError')
    })
    await expect(
      web.createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
    ).rejects.toMatchObject({ code: 'popup-blocked' })
  })

  it('opens the popup synchronously, before any await', () => {
    ;({ web } = setup())
    const open = mockOpen(fakePopup())
    void web
      .createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch(() => undefined)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(
      `${ORIGIN}/?mode=create&lang=en-US`,
      'wdk-signer',
      'popup,width=460,height=680'
    )
  })

  it('resolves the created wallet', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const getChallenge = vi.fn().mockResolvedValue(challenge)
    const promise = web.createWallet({ label: 'My wallet', getChallenge })
    expect(getChallenge).not.toHaveBeenCalled()
    emit(popup, READY)
    await flush()
    expect(getChallenge).toHaveBeenCalledTimes(1)
    expect(popup.postMessage).toHaveBeenCalledWith(
      { v: 1, type: 'create-context', label: 'My wallet', challenge },
      ORIGIN
    )
    emit(popup, walletCreated)
    await expect(promise).resolves.toEqual({
      safeAddress: SAFE,
      ownerAddress: OWNER,
      ownerSignature: SIGNATURE,
      nonce: 'nonce-1',
      encryptedSeed: SEED,
    })
  })

  it('asks for the access token after the popup is ready and sends it in create-context', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const getAccessToken = vi.fn().mockResolvedValue('tok.en-1')
    const promise = web.createWallet({
      label: 'My wallet',
      getChallenge: vi.fn().mockResolvedValue(challenge),
      getAccessToken,
    })
    await flush()
    expect(getAccessToken).not.toHaveBeenCalled()
    emit(popup, READY)
    await flush()
    expect(getAccessToken).toHaveBeenCalledTimes(1)
    expect(popup.postMessage).toHaveBeenCalledWith(
      {
        v: 1,
        type: 'create-context',
        label: 'My wallet',
        challenge,
        accessToken: 'tok.en-1',
      },
      ORIGIN
    )
    emit(popup, walletCreated)
    await expect(promise).resolves.toMatchObject({ safeAddress: SAFE })
  })

  it('sends no accessToken when no getAccessToken was given', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    void web
      .createWallet({ label: 'w', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch(() => undefined)
    emit(popup, READY)
    await flush()
    expect(popup.postMessage.mock.calls[0]?.[0]).not.toHaveProperty('accessToken')
  })

  it('fails when getAccessToken throws or yields something that is not a token, and closes the popup', async () => {
    for (const [getAccessToken, code] of [
      [() => Promise.reject(new Error('secret-detail')), 'failed'],
      [() => Promise.resolve(42 as unknown as string), 'invalid-request'],
      [() => Promise.resolve('has space'), 'invalid-request'],
    ] as const) {
      ;({ web } = setup())
      const popup = fakePopup()
      mockOpen(popup)
      const promise = web.createWallet({
        label: 'w',
        getChallenge: vi.fn().mockResolvedValue(challenge),
        getAccessToken,
      })
      emit(popup, READY)
      await expect(promise).rejects.toMatchObject({ code })
      expect(popup.postMessage).not.toHaveBeenCalled()
      expect(popup.close).toHaveBeenCalled()
      web.destroy()
    }
  })

  it('refuses a getAccessToken that is not a function before opening the popup', async () => {
    ;({ web } = setup())
    const open = mockOpen(fakePopup())
    await expect(
      web.createWallet({
        label: 'w',
        getChallenge: vi.fn().mockResolvedValue(challenge),
        getAccessToken: 'nope' as never,
      })
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(open).not.toHaveBeenCalled()
  })

  it('maps a popup rejection to a WdkWebError and closes the popup', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const promise = web.createWallet({
      label: 'wallet',
      getChallenge: vi.fn().mockResolvedValue(challenge),
    })
    emit(popup, { v: 1, type: 'rejected', code: 'cancelled', reason: 'no' })
    await expect(promise).rejects.toMatchObject({ code: 'rejected' })
    expect(popup.close).toHaveBeenCalled()
  })

  it('rejects unsupported when the popup is unsupported', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const getChallenge = vi.fn().mockResolvedValue(challenge)
    const promise = web.createWallet({ label: 'wallet', getChallenge })
    emit(popup, { ...READY, supported: false, reason: 'no-prf' })
    await expect(promise).rejects.toMatchObject({ code: 'unsupported' })
    expect(getChallenge).not.toHaveBeenCalled()
    expect(popup.close).toHaveBeenCalled()
  })

  it('ignores popup messages from another window', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const getChallenge = vi.fn().mockResolvedValue(challenge)
    void web.createWallet({ label: 'wallet', getChallenge }).catch(() => undefined)
    emit(fakePopup(), READY)
    await flush()
    expect(getChallenge).not.toHaveBeenCalled()
  })

  it.each([
    ['an empty message', { message: '', nonce: 'n' }],
    ['an empty nonce', { message: 'm', nonce: '' }],
  ])('rejects invalid-request without posting for %s', async (_, value) => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const promise = web.createWallet({
      label: 'wallet',
      getChallenge: vi.fn().mockResolvedValue(value),
    })
    emit(popup, READY)
    await expect(promise).rejects.toMatchObject({ code: 'invalid-request' })
    expect(popup.postMessage).not.toHaveBeenCalled()
    expect(popup.close).toHaveBeenCalled()
  })

  it('rejects failed without leaking the error when getChallenge throws', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const promise = web.createWallet({
      label: 'wallet',
      getChallenge: vi.fn().mockRejectedValue(new Error('secret-detail')),
    })
    emit(popup, READY)
    const error = await promise.catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'failed' })
    expect((error as Error).message).not.toContain('secret-detail')
  })

  it('rejects closed one poll after it first saw the popup closed', async () => {
    vi.useFakeTimers()
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    let outcome: unknown = null
    void web
      .createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch((error: unknown) => {
        outcome = error
      })
    popup.closed = true
    await vi.advanceTimersByTimeAsync(500)
    expect(outcome).toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    expect(outcome).toMatchObject({ code: 'closed' })
  })

  it('still accepts a wallet-created that arrives right after the popup closed', async () => {
    vi.useFakeTimers()
    ;({ web } = setup())
    const popup = fakePopup()
    mockOpen(popup)
    const settled = settle(
      web.createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
    )
    popup.closed = true
    await vi.advanceTimersByTimeAsync(500)
    emit(popup, walletCreated)
    await expect(settled).resolves.toMatchObject({ value: { safeAddress: SAFE } })
  })

  it('rejects timeout after createTimeoutMs and closes the popup', async () => {
    vi.useFakeTimers()
    web = createWdkWeb({ signerOrigin: ORIGIN, createTimeoutMs: 2000 })
    const popup = fakePopup()
    mockOpen(popup)
    const settled = settle(
      web.createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
    )
    await vi.advanceTimersByTimeAsync(1999)
    expect(popup.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(settled).resolves.toMatchObject({ error: { code: 'timeout' } })
    expect(popup.close).toHaveBeenCalled()
  })

  it('accepts a new create after the first one settled', async () => {
    ;({ web } = setup())
    const first = fakePopup()
    const open = mockOpen(first)
    const firstSettled = web
      .createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch((error: unknown) => error)
    emit(first, { v: 1, type: 'rejected', code: 'cancelled', reason: 'no' })
    await firstSettled
    open.mockReturnValue(fakePopup() as unknown as Window)
    void web
      .createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch(() => undefined)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['an empty label', ''],
    ['a blank label', '   '],
    ['an oversized label', 'x'.repeat(65)],
    ['a label with a control character', 'bell\u0007'],
    ['a label that is not a string', 5],
  ])('rejects invalid-request before opening the popup or asking for a challenge for %s', async (_, label) => {
    ;({ web } = setup())
    const open = mockOpen(fakePopup())
    const getChallenge = vi.fn().mockResolvedValue(challenge)
    await expect(
      web.createWallet({ label: label as string, getChallenge })
    ).rejects.toMatchObject({ code: 'invalid-request' })
    expect(open).not.toHaveBeenCalled()
    expect(getChallenge).not.toHaveBeenCalled()
  })

  it('an invalid label does not make the next create busy', async () => {
    ;({ web } = setup())
    const open = mockOpen(fakePopup())
    await web
      .createWallet({ label: '', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch(() => undefined)
    void web
      .createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch(() => undefined)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('ignores a ready and a wallet-created that come from the dialog frame', async () => {
    ;({ web } = setup())
    const harness = { frameWindow: getFrame().contentWindow as Window }
    const popup = fakePopup()
    mockOpen(popup)
    const getChallenge = vi.fn().mockResolvedValue(challenge)
    let done = false
    void web.createWallet({ label: 'wallet', getChallenge }).then(
      () => {
        done = true
      },
      () => {
        done = true
      }
    )
    emit(harness.frameWindow, READY)
    emit(harness.frameWindow, walletCreated)
    emit(harness.frameWindow, { v: 1, type: 'rejected', code: 'cancelled', reason: 'no' })
    await flush()
    expect(getChallenge).not.toHaveBeenCalled()
    expect(done).toBe(false)
    expect(popup.postMessage).not.toHaveBeenCalled()
    expect(popup.close).not.toHaveBeenCalled()
  })

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, 999, 1_800_001, 2 ** 31, '5000'])(
    'falls back to the default timeout for createTimeoutMs %j',
    async (value) => {
      vi.useFakeTimers()
      web = createWdkWeb({ signerOrigin: ORIGIN, createTimeoutMs: value as number })
      const popup = fakePopup()
      mockOpen(popup)
      const settled = settle(
        web.createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      )
      await vi.advanceTimersByTimeAsync(299_999)
      expect(popup.close).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await expect(settled).resolves.toMatchObject({ error: { code: 'timeout' } })
    }
  )

  it.each([1000, 1_800_000])('honours createTimeoutMs %i at the edge of the range', async (value) => {
    vi.useFakeTimers()
    web = createWdkWeb({ signerOrigin: ORIGIN, createTimeoutMs: value })
    const popup = fakePopup()
    mockOpen(popup)
    const settled = settle(
      web.createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
    )
    await vi.advanceTimersByTimeAsync(value - 1)
    expect(popup.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(settled).resolves.toMatchObject({ error: { code: 'timeout' } })
  })

  it('does not touch the dialog', async () => {
    ;({ web } = setup())
    mockOpen(fakePopup())
    void web
      .createWallet({ label: 'wallet', getChallenge: vi.fn().mockResolvedValue(challenge) })
      .catch(() => undefined)
    await flush()
    expect(getDialog().open).toBe(false)
  })
})

describe('locale', () => {
  it('posts the canonical per-call tag', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    void web
      .signMessage({ message: 'm', expectedAddress: SAFE, encryptedSeed: SEED, locale: 'PT-br' })
      .catch(() => undefined)
    await flush()
    expect(lastPosted(harness.framePost)).toMatchObject({ locale: 'pt-BR' })
  })

  it('drops an unsupported per-call locale', async () => {
    const harness = setup()
    web = harness.web
    emit(harness.frameWindow, READY)
    void web
      .execute({ calls: [CALL], expectedAddress: SAFE, encryptedSeed: SEED, locale: 'fr' })
      .catch(() => undefined)
    await flush()
    expect(lastPosted(harness.framePost)).not.toHaveProperty('locale')
  })

  it('opens the popup and posts create-context with the per-call tag', async () => {
    ;({ web } = setup())
    const popup = fakePopup()
    const open = mockOpen(popup)
    void web
      .createWallet({
        label: 'wallet',
        getChallenge: vi.fn().mockResolvedValue({ message: 'm', nonce: 'n' }),
        locale: 'es-ar',
      })
      .catch(() => undefined)
    expect(open.mock.calls[0]?.[0]).toBe(`${ORIGIN}/?mode=create&lang=es-AR`)
    emit(popup, READY)
    await flush()
    expect(popup.postMessage.mock.calls[0]?.[0]).toMatchObject({ locale: 'es-AR' })
  })
})

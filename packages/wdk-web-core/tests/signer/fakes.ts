// ported from REF/packages/wdk-web-core/tests/signer/fakes.ts
import { expect, vi } from 'vitest'
import {
  PasskeyError,
  encryptSeed,
  type SeedFormat,
  type SupportReport,
} from '@spaceuy/wdk-web-passkey'
import type {
  Call,
  SeedSource,
  SignerToHost,
} from '../../src/protocol/index.js'
import type { WdkPolicy } from '../../src/signer/wallet/wdk-account.js'
import type { Presenter } from '../../src/signer/presenter.js'
import type { SignerUi } from '../../src/signer/ui-port.js'
import {
  startSignerRuntime,
  type SignerRuntimeDeps,
} from '../../src/signer/runtime/runtime.js'
import { fromRequest } from '../../src/signer/runtime/seed-sources.js'
import type { NetworkConfig } from '../../src/signer/wallet/network.js'

export const HOST_ORIGIN = 'https://app.example.test'
export const CHAIN_ID = 11155111
export const SAFE = `0x${'1a'.repeat(20)}`
export const OTHER_SAFE = `0x${'2b'.repeat(20)}`
export const OWNER = `0x${'3c'.repeat(20)}`
export const OTHER_OWNER = `0x${'6f'.repeat(20)}`
export const TOKEN = `0x${'4d'.repeat(20)}`
export const RECEIVER = `0x${'5e'.repeat(20)}`
export const USER_OP_HASH = `0x${'ab'.repeat(32)}`
export const TX_HASH = `0x${'cd'.repeat(32)}`
export const SIGNATURE = `0x${'12'.repeat(65)}`
export const ACCESS_TOKEN = 'access-token-secret-value'
// D16 phrase.
export const MNEMONIC =
  'chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome'
export const OTHER_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art'
export const SEED_FORMAT: SeedFormat = {
  prfLabel: 'test-seed-v1',
  hkdfSalt: 'test',
  hkdfInfo: 'test-wrap-v1',
}
export const PRF = Uint8Array.from({ length: 32 }, (_, i) => i + 1)
export const OTHER_PRF = Uint8Array.from({ length: 32 }, (_, i) => 255 - i)
export const PRF_HEX = Array.from(PRF, (b) => b.toString(16).padStart(2, '0')).join('')

export const ENCRYPTED_SEED = await encryptSeed(MNEMONIC, PRF, SEED_FORMAT)
export const SEED_FOR_OTHER_PASSKEY = await encryptSeed(
  MNEMONIC,
  OTHER_PRF,
  SEED_FORMAT
)
export const SEED_FOR_OTHER_WALLET = await encryptSeed(
  OTHER_MNEMONIC,
  PRF,
  SEED_FORMAT
)

export const TRANSFER_CALL: Call = {
  to: TOKEN,
  value: '0',
  data: `0xa9059cbb${'0'.repeat(24)}${RECEIVER.slice(2)}${1_500_000n.toString(16).padStart(64, '0')}`,
}
// No registered decoder knows this selector.
export const UNKNOWN_CALL: Call = {
  to: TOKEN,
  value: '0',
  data: `0xdeadbeef${'0'.repeat(64)}`,
}

export const ALLOW_SEND: WdkPolicy = {
  id: 'allow-send',
  name: 'allow sendTransaction',
  scope: 'project',
  rules: [
    {
      name: 'allow-send',
      operation: 'sendTransaction',
      action: 'ALLOW',
      conditions: [],
    },
  ],
} as unknown as WdkPolicy

export const NETWORK: NetworkConfig = {
  chainId: CHAIN_ID,
  rpcUrl: 'https://rpc.example.test/key-in-url',
  bundlerUrl: 'https://bundler.example.test/key-in-url',
  paymasterUrl: 'https://paymaster.example.test/key-in-url',
  entryPointAddress: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
  safeModulesVersion: '0.3.0',
  gas: { mode: 'sponsored' },
}

export type Answer = 'confirm' | 'cancel'

type Held<T> = { promise: Promise<T>; resolve(value: T): void }

function held<T>(): Held<T> {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

export type FakeUi = SignerUi & {
  calls: { name: string; arg: unknown }[]
  names(): string[]
  answers: {
    create: Answer | Error | Promise<Answer>
    confirm: Answer | Error | Promise<Answer>
    revealIntro: Answer | Error | Promise<Answer>
  }
  // The next confirm stays open until showIdle, like the real screen.
  holdConfirm(): void
  // The phrase screen answers 'done' only when the test says so.
  donePhrase(): void
  failPhrase(): void
}

export function createFakeUi(): FakeUi {
  const calls: FakeUi['calls'] = []
  const answers: FakeUi['answers'] = {
    create: 'confirm',
    confirm: 'confirm',
    revealIntro: 'confirm',
  }
  let releaseConfirm: ((answer: Answer) => void) | null = null
  let holdNextConfirm = false
  let phrase: { resolve(): void; reject(): void } | null = null
  const record =
    (name: string) =>
    (arg?: unknown): void => {
      calls.push({ name, arg })
    }
  const ask = async (
    name: string,
    arg: unknown,
    answer: Answer | Error | Promise<Answer>
  ): Promise<Answer> => {
    calls.push({ name, arg })
    if (name === 'showConfirm' && holdNextConfirm) {
      holdNextConfirm = false
      return new Promise<Answer>((resolve) => {
        releaseConfirm = resolve
      })
    }
    if (answer instanceof Error) throw answer
    return answer
  }
  return {
    calls,
    answers,
    names: () => calls.map((call) => call.name),
    holdConfirm() {
      holdNextConfirm = true
    },
    donePhrase() {
      phrase?.resolve()
    },
    failPhrase() {
      phrase?.reject()
    },
    setLocale: record('setLocale'),
    showIdle(): void {
      calls.push({ name: 'showIdle', arg: undefined })
      releaseConfirm?.('cancel')
      releaseConfirm = null
    },
    showUnsupported: record('showUnsupported'),
    showCreate: (input) => ask('showCreate', input, answers.create),
    showConfirm: (input) => ask('showConfirm', input, answers.confirm),
    showWorking: record('showWorking'),
    showResult: record('showResult'),
    showError: record('showError'),
    showRevealIntro: () =>
      ask('showRevealIntro', undefined, answers.revealIntro),
    showPhrase(input) {
      // A copy: the test must see what was shown even after the runtime drops it.
      calls.push({
        name: 'showPhrase',
        arg: { words: [...input.words], expiresInMs: input.expiresInMs },
      })
      return new Promise<'done'>((resolve, reject) => {
        phrase = { resolve: () => resolve('done'), reject: () => reject(new Error('screen')) }
      })
    },
    wipe: record('wipe'),
  }
}

export function createMemoryStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    get: vi.fn(async (address: string) => map.get(address) ?? null),
    put: vi.fn(async (address: string, seed: string) => {
      map.set(address, seed)
    }),
    delete: vi.fn(async (address: string) => {
      map.delete(address)
    }),
  }
}

// Fake WDK wallet: the owner and the Safe depend on the mnemonic, like the real one.
const OWNER_BY_MNEMONIC: Record<string, string> = {
  [MNEMONIC]: OWNER,
  [OTHER_MNEMONIC]: OTHER_OWNER,
}
const SAFE_BY_OWNER: Record<string, string> = {
  [OWNER]: SAFE,
  [OTHER_OWNER]: OTHER_SAFE,
}

export function createFakeWallet() {
  const signed: string[] = []
  const sent: (readonly Call[])[] = []
  const policiesSeen: (readonly WdkPolicy[] | undefined)[] = []
  const wallet = {
    generateMnemonic: vi.fn(() => MNEMONIC),
    withOwner: vi.fn(
      async <T>(
        mnemonic: string,
        fn: (owner: {
          address: string
          signPersonalMessage(message: string): Promise<string>
        }) => Promise<T>
      ): Promise<T> =>
        fn({
          address: OWNER_BY_MNEMONIC[mnemonic] ?? OTHER_OWNER,
          signPersonalMessage: async (message) => {
            signed.push(message)
            return SIGNATURE
          },
        })
    ),
    withSafeAccount: vi.fn(
      async <T>(
        mnemonic: string,
        _network: unknown,
        fn: (account: {
          address: string
          sendCalls(calls: readonly Call[]): Promise<{ userOpHash: string }>
        }) => Promise<T>,
        options?: { policies?: readonly WdkPolicy[] }
      ): Promise<T> => {
        policiesSeen.push(options?.policies)
        const owner = OWNER_BY_MNEMONIC[mnemonic] ?? OTHER_OWNER
        return fn({
          address: SAFE_BY_OWNER[owner] ?? OTHER_SAFE,
          sendCalls: async (calls) => {
            sent.push(calls)
            return { userOpHash: USER_OP_HASH }
          },
        })
      }
    ),
    // Checksummed-looking: the runtime lowercases it.
    predictSafeAddress: vi.fn((owner: string) =>
      (SAFE_BY_OWNER[owner] ?? OTHER_SAFE).toUpperCase().replace('0X', '0x')
    ),
    waitForUserOperation: vi.fn(
      async (): Promise<{
        status: 'confirmed' | 'failed' | 'timeout'
        txHash?: string
      }> => ({ status: 'confirmed', txHash: TX_HASH })
    ),
  }
  return { wallet, signed, sent, policiesSeen }
}

export type Harness = ReturnType<typeof createHarness>

export type HarnessOptions = {
  mode?: SignerRuntimeDeps['mode']
  support?: SupportReport
  detect?: () => Promise<SupportReport>
  network?: NetworkConfig | null
  chainId?: number
  rules?: SignerRuntimeDeps['policies']['rules']
  decoders?: SignerRuntimeDeps['policies']['decoders']
  seedSource?: SeedSource
  seedStore?: ReturnType<typeof createMemoryStore> | null
  closeWindow?: () => void
  hostOrigin?: string
  present?: Presenter
  revealTimeoutMs?: number
  // Real WDK functions in place of the fake wallet (tests in the node environment).
  wallet?: SignerRuntimeDeps['wallet']
}

type Listener = (event: unknown) => void

// startSignerRuntime listens on the global window and document. These stand in
// for both, so a test drives the real entry point.
function stubGlobals() {
  const listeners = { message: new Set<Listener>(), visibility: new Set<Listener>() }
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: vi.fn((type: string, listener: Listener) => {
      if (type === 'visibilitychange') listeners.visibility.add(listener)
    }),
    removeEventListener: vi.fn((type: string, listener: Listener) => {
      if (type === 'visibilitychange') listeners.visibility.delete(listener)
    }),
  }
  vi.stubGlobal(
    'addEventListener',
    vi.fn((type: string, listener: Listener) => {
      if (type === 'message') listeners.message.add(listener)
    })
  )
  vi.stubGlobal(
    'removeEventListener',
    vi.fn((type: string, listener: Listener) => {
      if (type === 'message') listeners.message.delete(listener)
    })
  )
  vi.stubGlobal('document', doc)
  return { listeners, doc }
}

export function createHarness(options: HarnessOptions = {}) {
  const posted: SignerToHost[] = []
  const target = {
    postMessage: vi.fn((message: SignerToHost) => {
      posted.push(message)
    }),
  }
  const ui = createFakeUi()
  const store =
    options.seedStore === null
      ? undefined
      : (options.seedStore ?? createMemoryStore())
  const prfIssued: ArrayBuffer[] = []
  const issuePrf = (bytes: Uint8Array = PRF): ArrayBuffer => {
    const buffer = bytes.slice().buffer
    prfIssued.push(buffer)
    return buffer
  }
  const passkey = {
    detect: vi.fn(
      options.detect ??
        (async (): Promise<SupportReport> =>
          options.support ?? { supported: true })
    ),
    create: vi.fn(
      async (): Promise<{
        prfOutputAtCreate?: ArrayBuffer
        credentialId: ArrayBuffer
      }> => ({
        prfOutputAtCreate: issuePrf(),
        credentialId: new Uint8Array([7, 7, 7]).buffer,
      })
    ),
    getPrf: vi.fn(async (): Promise<ArrayBuffer> => issuePrf()),
  }
  const fake = createFakeWallet()
  const source = options.seedSource ?? fromRequest()
  const seedSource = {
    load: vi.fn((input: Parameters<SeedSource['load']>[0]) => source.load(input)),
    ...(source.save !== undefined && {
      save: vi.fn((input: Parameters<NonNullable<SeedSource['save']>>[0]) =>
        (source.save as NonNullable<SeedSource['save']>)(input)
      ),
    }),
  }
  const closeWindow = vi.fn(options.closeWindow)
  const globals = stubGlobals()

  const deps: SignerRuntimeDeps = {
    hostOrigin: options.hostOrigin ?? HOST_ORIGIN,
    rpId: 'signer.example.test',
    rpName: 'Example',
    seedFormat: SEED_FORMAT,
    network: options.network === undefined ? NETWORK : options.network,
    ...(options.chainId !== undefined && { chainId: options.chainId }),
    policies: {
      rules: options.rules ?? [ALLOW_SEND],
      ...(options.decoders !== undefined && { decoders: options.decoders }),
    },
    asset: { address: TOKEN, symbol: 'TKN', decimals: 6 },
    seedSource,
    ...(store !== undefined && { seedStore: store }),
    ui,
    passkey,
    wallet:
      options.wallet ?? (fake.wallet as unknown as SignerRuntimeDeps['wallet']),
    mode: options.mode ?? 'iframe',
    target,
    closeWindow,
    ...(options.present !== undefined && { present: options.present }),
    ...(options.revealTimeoutMs !== undefined && {
      revealTimeoutMs: options.revealTimeoutMs,
    }),
  }

  const runtime = startSignerRuntime(deps)

  const send = (
    data: unknown,
    event: { origin?: string; source?: unknown } = {}
  ): void => {
    const message = {
      data,
      origin: event.origin ?? HOST_ORIGIN,
      source: 'source' in event ? event.source : target,
    }
    for (const listener of [...globals.listeners.message]) listener(message)
  }

  const hide = (): void => {
    globals.doc.visibilityState = 'hidden'
    for (const listener of [...globals.listeners.visibility]) listener({})
  }

  return {
    deps,
    runtime,
    posted,
    target,
    ui,
    store,
    seedSource,
    passkey,
    wallet: fake.wallet,
    signed: fake.signed,
    sent: fake.sent,
    policiesSeen: fake.policiesSeen,
    closeWindow,
    prfIssued,
    issuePrf,
    send,
    hide,
    listeners: globals.listeners,
  }
}

const walletFields = (overrides: Record<string, unknown>) => ({
  expectedAddress: SAFE,
  encryptedSeed: ENCRYPTED_SEED,
  ...overrides,
})

export const executeRequest = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  v: 1,
  type: 'execute-request',
  id: 'req-1',
  calls: [TRANSFER_CALL],
  ...walletFields(overrides),
})

export const signRequest = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  v: 1,
  type: 'sign-message-request',
  id: 'sign-1',
  message: 'Sign in to the example app\nnonce-7',
  ...walletFields(overrides),
})

export const revealRequest = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  v: 1,
  type: 'reveal-request',
  id: 'reveal-1',
  ...walletFields(overrides),
})

export const createContext = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  v: 1,
  type: 'create-context',
  label: 'Example wallet',
  challenge: { message: 'Register this wallet\nnonce-1', nonce: 'nonce-1' },
  ...overrides,
})

export const cancelRequest = (id?: string): Record<string, unknown> => ({
  v: 1,
  type: 'cancel-request',
  ...(id !== undefined && { id }),
})

const TERMINAL = new Set([
  'wallet-created',
  'execute-status',
  'message-signed',
  'revealed',
  'rejected',
])

export function terminals(posted: readonly SignerToHost[]): SignerToHost[] {
  return posted.filter((m) => TERMINAL.has(m.type))
}

export function terminal(
  posted: readonly SignerToHost[]
): SignerToHost | undefined {
  return terminals(posted)[0]
}

export async function untilTerminal(h: { posted: SignerToHost[] }) {
  await vi.waitFor(() => expect(terminal(h.posted)).toBeDefined(), {
    timeout: 5000,
  })
  return terminal(h.posted) as SignerToHost
}

export async function until(check: () => boolean): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000 })
}

export const quiet = (ms = 30): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function everything(h: Harness): string {
  const replacer = (_key: string, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value
  return JSON.stringify({ posted: h.posted }, replacer)
}

export const allZero = (buffer: ArrayBuffer): boolean =>
  new Uint8Array(buffer).every((b) => b === 0)

export const noPrf = (): PasskeyError => new PasskeyError('no-prf')

// A passkey prompt the test answers later.
export function pendingPrompt(h: Harness) {
  const prompt = held<ArrayBuffer>()
  h.passkey.getPrf.mockImplementationOnce(() => prompt.promise)
  return {
    answer(bytes: Uint8Array = PRF): ArrayBuffer {
      const buffer = h.issuePrf(bytes)
      prompt.resolve(buffer)
      return buffer
    },
  }
}

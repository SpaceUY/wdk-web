// Fixtures for the end-to-end suite: a virtual passkey with PRF, a wallet created from a public test
// phrase, and a mocked RPC / bundler / paymaster. The host and the signer are the example apps, served
// on $HOST_PORT and $SIGNER_PORT (see playwright.config.ts).
import {
  test as base,
  expect,
  type BrowserContext,
  type Frame,
  type Page,
  type Route,
} from '@playwright/test'

export { expect }
// The signer's own catalog of screen texts: the specs read titles and buttons from it.
export { MESSAGES } from '../../packages/wdk-web-core/src/signer/ui/messages'

const SIGNER_PORT = Number(process.env.SIGNER_PORT ?? 5174)
const HOST_PORT = Number(process.env.HOST_PORT ?? 5173)

export const HOST_ORIGIN = `http://localhost:${HOST_PORT}`
export const SIGNER_ORIGIN = `http://localhost:${SIGNER_PORT}`
// The mocked RPC, bundler and paymaster. Nothing listens here; requests are answered by `network`.
export const BACKEND_ORIGIN = `http://localhost:${SIGNER_PORT + 2}`

// The asset the example signer's rules allow (set in playwright.config.ts) and a recipient.
export const ASSET = {
  address: '0x1111111111111111111111111111111111111111',
  symbol: 'TST',
}
export const RECIPIENT = '0x2222222222222222222222222222222222222222'

// Public test vector (a phrase that never held funds): the owner and the Safe it predicts on chain
// 11155111 with Safe modules 0.3.0.
export const VECTOR = {
  mnemonic:
    'chase drill window assault bread travel lizard kidney gadget mass ecology rural prevent salt cinnamon autumn across afraid alone rifle hub enhance mom welcome',
  ownerAddress: '0x0A7F345a161491C88BE8eDF6929cbe209D91D7c7',
  safeAddress: '0x6b87C33dF02111f0c27E47DbBF36D456dF48e3c0',
}

// The example signer's seed format (namespace "example-wdk"): the same values passkey's
// seedFormatFromNamespace derives. Never changes once wallets exist.
const SEED_FORMAT = {
  prfLabel: 'example-wdk-seed-v1',
  hkdfSalt: 'example-wdk',
  hkdfInfo: 'example-wdk-seed-wrap-v1',
}

const STORAGE_KEY = 'example-wallet'

export type HostWallet = { safeAddress: string; encryptedSeed: string }

export type RpcCall = { method: string; params: unknown }

export type NetworkMock = {
  rpc: RpcCall[]
  bundler: RpcCall[]
  paymaster: RpcCall[]
  // true: the bundler answers every send with a JSON-RPC error.
  bundlerFails: boolean
  userOpHash: string
  txHash: string
}

export type Output = { state: string; text: string }

declare global {
  interface Window {
    signerMessages: unknown[]
    received: unknown[]
    cspViolations: string[]
    passkeyHold: { held: boolean; pending: (() => void)[]; release(): Promise<void> }
  }
}

// ---- virtual authenticator ------------------------------------------------------------------

export async function attachAuthenticator(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  })
}

// Creates a passkey on the signer's origin, then encrypts the phrase with the frozen seed format using
// only WebCrypto, so the signer opens it exactly as it would open a seed it made itself.
async function encryptVectorSeed(page: Page): Promise<string> {
  await page.goto(`${SIGNER_ORIGIN}/_headers`)
  return page.evaluate(
    async ({ mnemonic, format }) => {
      const encoder = new TextEncoder()
      const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(format.prfLabel)))
      await navigator.credentials.create({
        publicKey: {
          rp: { id: 'localhost', name: 'Example Wallet' },
          user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'e2e', displayName: 'e2e' },
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
          extensions: { prf: {} },
        },
      })
      const assertion = (await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          rpId: 'localhost',
          userVerification: 'required',
          extensions: { prf: { eval: { first: salt } } },
        },
      })) as PublicKeyCredential | null
      const results = assertion?.getClientExtensionResults() as
        | { prf?: { results?: { first?: ArrayBuffer } } }
        | undefined
      const prf = results?.prf?.results?.first
      if (!prf) throw new Error('the virtual authenticator returned no PRF output')
      if (prf.byteLength !== 32) throw new Error('PRF output is not 32 bytes')

      const ikm = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey'])
      const key = await crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: encoder.encode(format.hkdfSalt),
          info: encoder.encode(format.hkdfInfo),
        },
        ikm,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt']
      )
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv, additionalData: encoder.encode(format.prfLabel) },
          key,
          encoder.encode(mnemonic)
        )
      )
      const b64url = (bytes: Uint8Array): string =>
        btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      return `v1.${b64url(iv)}.${b64url(sealed)}`
    },
    { mnemonic: VECTOR.mnemonic, format: SEED_FORMAT }
  )
}

// ---- mocked RPC, bundler, paymaster ---------------------------------------------------------

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization,content-type,accept',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
}

const hex = (value: bigint | number, bytes = 0): string =>
  `0x${BigInt(value).toString(16).padStart(bytes * 2, '0')}`

type JsonRpcRequest = { id?: unknown; method?: string; params?: unknown }

// What each endpoint answers. Anything not listed is an error that names the method, so a new call
// in the wallet library shows up as a failing test instead of a silent default.
function answer(endpoint: 'rpc' | 'bundler' | 'paymaster', request: JsonRpcRequest, mock: NetworkMock): unknown {
  const method = request.method ?? ''
  const fail = (message: string): never => {
    throw Object.assign(new Error(message), { rpc: true })
  }
  if (endpoint === 'rpc') {
    switch (method) {
      case 'eth_chainId':
        return hex(11155111)
      case 'eth_getCode':
        return '0x'
      case 'eth_call':
        // EntryPoint.getNonce and any other read: a zero word.
        return hex(0, 32)
      case 'eth_gasPrice':
        return hex(1_000_000_000)
      case 'eth_maxPriorityFeePerGas':
        return hex(100_000_000)
      case 'eth_blockNumber':
        return hex(1)
      case 'eth_getBalance':
        return hex(0)
      case 'eth_getBlockByNumber':
        return {
          number: hex(1),
          hash: `0x${'1'.repeat(64)}`,
          parentHash: `0x${'0'.repeat(64)}`,
          timestamp: hex(1_700_000_000),
          baseFeePerGas: hex(1_000_000_000),
          gasLimit: hex(30_000_000),
          gasUsed: hex(0),
          transactions: [],
        }
      case 'eth_feeHistory':
        return { oldestBlock: hex(1), baseFeePerGas: [hex(1_000_000_000), hex(1_000_000_000)], gasUsedRatio: [0], reward: [[hex(100_000_000)]] }
      default:
        return fail(`e2e: unmocked rpc method ${method}`)
    }
  }
  if (endpoint === 'bundler') {
    switch (method) {
      case 'eth_chainId':
        return hex(11155111)
      case 'eth_supportedEntryPoints':
        return ['0x0000000071727De22E5E9d8BAf0edAc6f37da032']
      case 'eth_estimateUserOperationGas':
        return {
          preVerificationGas: hex(60_000),
          verificationGasLimit: hex(300_000),
          callGasLimit: hex(120_000),
          paymasterVerificationGasLimit: hex(60_000),
          paymasterPostOpGasLimit: hex(30_000),
        }
      case 'eth_sendUserOperation':
        if (mock.bundlerFails) return fail('e2e: the bundler rejected the operation')
        return mock.userOpHash
      case 'eth_getUserOperationReceipt':
        return {
          userOpHash: mock.userOpHash,
          sender: VECTOR.safeAddress,
          nonce: hex(0),
          success: true,
          actualGasCost: hex(1),
          actualGasUsed: hex(1),
          logs: [],
          receipt: {
            transactionHash: mock.txHash,
            blockHash: `0x${'2'.repeat(64)}`,
            blockNumber: hex(2),
            transactionIndex: hex(0),
            cumulativeGasUsed: hex(1),
            gasUsed: hex(1),
            status: '0x1',
            logs: [],
          },
        }
      default:
        return fail(`e2e: unmocked bundler method ${method}`)
    }
  }
  switch (method) {
    case 'pm_supportedEntryPoints':
      return ['0x0000000071727De22E5E9d8BAf0edAc6f37da032']
    case 'pm_getPaymasterStubData':
    case 'pm_getPaymasterData':
    case 'pm_sponsorUserOperation':
      return {
        paymaster: `0x${'4'.repeat(40)}`,
        paymasterData: '0x',
        paymasterVerificationGasLimit: hex(60_000),
        paymasterPostOpGasLimit: hex(30_000),
        preVerificationGas: hex(60_000),
        verificationGasLimit: hex(300_000),
        callGasLimit: hex(120_000),
        sponsor: { name: 'e2e' },
      }
    default:
      return fail(`e2e: unmocked paymaster method ${method}`)
  }
}

async function mockNetwork(context: BrowserContext, mock: NetworkMock): Promise<void> {
  await context.route(`${BACKEND_ORIGIN}/**`, async (route: Route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS })
      return
    }
    const path = new URL(request.url()).pathname
    const endpoint = path === '/bundler' ? 'bundler' : path === '/paymaster' ? 'paymaster' : 'rpc'
    let body: unknown
    try {
      body = JSON.parse(request.postData() ?? 'null')
    } catch {
      body = null
    }
    const handle = (call: JsonRpcRequest): unknown => {
      mock[endpoint].push({ method: call.method ?? '', params: call.params })
      try {
        return { jsonrpc: '2.0', id: call.id ?? null, result: answer(endpoint, call, mock) }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'error'
        return { jsonrpc: '2.0', id: call.id ?? null, error: { code: -32000, message } }
      }
    }
    const payload = Array.isArray(body) ? body.map((call) => handle(call as JsonRpcRequest)) : handle((body ?? {}) as JsonRpcRequest)
    await route.fulfill({
      status: 200,
      headers: CORS_HEADERS,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

// ---- host page and signer frame helpers -----------------------------------------------------

// The state the example host starts with: what it keeps in localStorage for a wallet.
const hostWallets = new WeakMap<Page, HostWallet | null>()

export async function openHost(page: Page): Promise<void> {
  const stored = hostWallets.get(page) ?? null
  await page.addInitScript(
    ({ origin, signerOrigin, key, wallet }) => {
      if (window.top !== window || location.origin !== origin) return
      if (wallet) localStorage.setItem(key, JSON.stringify(wallet))
      // Everything the signer posts to the host, as the host receives it.
      window.signerMessages = []
      window.addEventListener('message', (event) => {
        if (event.origin === signerOrigin) window.signerMessages.push(event.data)
      })
    },
    { origin: HOST_ORIGIN, signerOrigin: SIGNER_ORIGIN, key: STORAGE_KEY, wallet: stored }
  )
  await page.goto(`${HOST_ORIGIN}/`)
  await expect(page.locator('#status')).toHaveAttribute('data-state', /^(ready|unsupported|error)$/)
  await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready')
}

export function signerFrame(page: Page): Frame {
  const frame = page.frames().find((candidate) => candidate.url().startsWith(SIGNER_ORIGIN))
  if (!frame) throw new Error('the signer iframe is not loaded')
  return frame
}

export async function hostMessages(page: Page): Promise<unknown[]> {
  return page.evaluate(() => window.signerMessages)
}

// Everything the signer (the iframe, or the creation popup) received from the host so far.
export async function signerReceived(target: Page | Frame): Promise<{ type?: string }[]> {
  return (await target.evaluate(() => window.received)) as { type?: string }[]
}

export async function waitForOutput(page: Page): Promise<Output> {
  const output = page.locator('#output')
  await expect(output).toHaveAttribute('data-state', /^(ok|error)$/, { timeout: 45_000 })
  return {
    state: (await output.getAttribute('data-state')) ?? '',
    text: (await output.textContent()) ?? '',
  }
}

export async function readHostWallet(page: Page): Promise<HostWallet | null> {
  const raw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)
  return raw === null ? null : (JSON.parse(raw) as HostWallet)
}

export type SignerStore = {
  databases: string[]
  keys: string[]
  values: string[]
  localStorageLength: number
  sessionStorageLength: number
}

// Reads the signer origin's own storage from a page on that origin that runs none of the signer's code.
export async function readSignerStore(reader: Page): Promise<SignerStore> {
  await reader.goto(`${SIGNER_ORIGIN}/_headers`)
  return reader.evaluate(async (): Promise<SignerStore> => {
    const databases = (await indexedDB.databases()).map((database) => database.name ?? '')
    if (!databases.includes('wdk-web-passkey')) {
      return {
        databases,
        keys: [],
        values: [],
        localStorageLength: localStorage.length,
        sessionStorageLength: sessionStorage.length,
      }
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('wdk-web-passkey')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const read = <T>(operation: (store: IDBObjectStore) => IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        const request = operation(db.transaction('encrypted-seeds', 'readonly').objectStore('encrypted-seeds'))
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const keys = (await read((store) => store.getAllKeys())) as string[]
    const values = (await read((store) => store.getAll())) as string[]
    db.close()
    return {
      databases,
      keys,
      values,
      localStorageLength: localStorage.length,
      sessionStorageLength: sessionStorage.length,
    }
  })
}

// Makes the signer's next passkey prompts stay open, until releasePasskey.
export async function holdPasskey(page: Page): Promise<void> {
  await signerFrame(page).evaluate(() => {
    window.passkeyHold.held = true
  })
}

// How many passkey prompts the signer has open right now.
export async function openPrompts(page: Page): Promise<number> {
  return signerFrame(page).evaluate(() => window.passkeyHold.pending.length)
}

// Lets the open prompts answer, and gives the signer a moment to react to the answers.
export async function releasePasskey(page: Page): Promise<void> {
  const frame = signerFrame(page)
  await frame.evaluate(() => window.passkeyHold.release())
  await frame.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 2000)))
}

// `securitypolicyviolation` events the signer frame recorded, as "<directive> <blocked uri>".
export async function signerViolations(page: Page): Promise<string[]> {
  return signerFrame(page).evaluate(() => window.cspViolations)
}

// ---- fixtures -------------------------------------------------------------------------------

type Fixtures = {
  network: NetworkMock
  consoleErrors: string[]
  externalRequests: string[]
  authenticator: void
  wallet: HostWallet
  // Changes what the host has stored, before the host page opens.
  hostWallet: (change: Partial<HostWallet>) => Promise<void>
}

export const test = base.extend<Fixtures>({
  network: [
    async ({ context }, use) => {
      const mock: NetworkMock = {
        rpc: [],
        bundler: [],
        paymaster: [],
        bundlerFails: false,
        userOpHash: `0x${'ab'.repeat(32)}`,
        txHash: `0x${'cd'.repeat(32)}`,
      }
      await mockNetwork(context, mock)
      await use(mock)
    },
    { auto: true },
  ],

  // Every page of the context, popups included, records the policy violations it raises, and on the
  // signer's origin the messages it receives.
  context: async ({ context }, use) => {
    await context.addInitScript((signerOrigin: string) => {
      window.cspViolations = []
      document.addEventListener('securitypolicyviolation', (event) => {
        window.cspViolations.push(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}:${event.columnNumber} ${event.sample}`)
      })
      window.received = []
      if (location.origin === signerOrigin) {
        window.addEventListener('message', (event) => {
          window.received.push(event.data)
        })
        // A passkey prompt that stays open: while `held`, a get() waits here instead of reaching the
        // authenticator, and `release()` lets every waiting one through. The authenticator still
        // answers each one for real; only the moment it answers is under the test's control.
        const credentials = navigator.credentials
        const realGet = credentials.get.bind(credentials)
        const hold = { held: false, pending: [] as (() => void)[], release: () => Promise.resolve() }
        hold.release = async () => {
          hold.held = false
          const waiting = hold.pending.splice(0)
          for (const resume of waiting) resume()
          await Promise.resolve()
        }
        window.passkeyHold = hold
        credentials.get = (options) => {
          if (!hold.held) return realGet(options)
          return new Promise((resolve, reject) => {
            hold.pending.push(() => {
              realGet(options).then(resolve, reject)
            })
          })
        }
      }
    }, SIGNER_ORIGIN)
    await use(context)
  },

  consoleErrors: [
    async ({ context }, use) => {
      const errors: string[] = []
      const watch = (page: Page): void => {
        page.on('console', (message) => {
          if (message.type() === 'error') errors.push(`${page.url()} :: ${message.text()}`)
        })
        page.on('pageerror', (error) => {
          errors.push(`${page.url()} :: uncaught ${error.name}`)
        })
      }
      context.pages().forEach(watch)
      context.on('page', watch)
      await use(errors)
    },
    { auto: true },
  ],

  // Nothing the host or the signer does may leave localhost.
  externalRequests: [
    async ({ context }, use) => {
      const external: string[] = []
      context.on('request', (request) => {
        const url = new URL(request.url())
        if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:') return
        if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') external.push(request.url())
      })
      await use(external)
      expect(external, 'requests that left localhost').toEqual([])
    },
    { auto: true },
  ],

  authenticator: async ({ page }, use) => {
    await attachAuthenticator(page)
    await use()
  },

  wallet: async ({ page, authenticator }, use) => {
    void authenticator
    const encryptedSeed = await encryptVectorSeed(page)
    const wallet = { encryptedSeed, safeAddress: VECTOR.safeAddress.toLowerCase() }
    hostWallets.set(page, wallet)
    await use(wallet)
  },

  hostWallet: async ({ page }, use) => {
    await use(async (change) => {
      const current = hostWallets.get(page)
      if (!current) throw new Error('use the wallet fixture first')
      hostWallets.set(page, { ...current, ...change })
    })
  },
})

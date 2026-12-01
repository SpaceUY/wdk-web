// The signer. The seed is random (WDK) and stored only encrypted with the user's passkey (the host
// keeps that copy, e.g. on its backend). The signer decrypts it with the passkey only when needed,
// holds it in memory for that one action, and draws its own screens. The host site can ask for
// things and carries the encrypted copy; it never sees the seed.
import './styles.css'
import { Buffer } from 'buffer'
import { biometricName, isFromOrigin, type AddressKind, type Challenge, type HostToSigner, type SignerToHost } from '../src/protocol'
import { readConfig, readSettings, type SignerSettings } from './config'
import { createPasskey, describeSupport, getPrfOutput } from './passkey'
import { createSeedCrypto } from './seed'
import { formatUnits, getTokenBalance, getTokenInfo, isAddress, parseUnits, type TokenInfo } from './token'

// bip39 (used inside WDK) expects Node's global Buffer.
;(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer

// Safari won't create a passkey inside a cross-origin iframe, so creation runs in a top-level popup.
const isCreatePopup = new URLSearchParams(location.search).get('mode') === 'create' && window.opener !== null

const BIO = biometricName()
const view = document.getElementById('view') as HTMLElement
const logEl = document.getElementById('log') as HTMLElement
const log = (msg: string) => {
  logEl.textContent += msg + '\n'
  // eslint-disable-next-line no-console -- POC: the signer's technical log, never secrets
  console.log(msg)
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`

// A signer without its settings must not run: a wrong seed namespace would lock users out.
function loadSettings(): SignerSettings {
  try {
    return readSettings()
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    view.innerHTML = `<div class="state"><span class="dot bad"></span><h2>Signer not configured</h2></div><p>${esc(message)}</p>`
    throw e
  }
}
const settings = loadSettings()
const APP = esc(settings.appName)
const HOST_ORIGIN = settings.hostOrigin
const seeds = createSeedCrypto(settings.seedNamespace)
document.title = `${settings.appName} Signer`
document.getElementById('brand')!.textContent = `${settings.appName} Signer`

const toHost = (msg: SignerToHost) => {
  const target = isCreatePopup ? window.opener : window.parent !== window ? window.parent : null
  target?.postMessage(msg, HOST_ORIGIN)
}

// Readable messages for the WebAuthn errors a user can actually hit.
function explain(e: unknown): string {
  const name = e instanceof Error ? e.name : ''
  const message = e instanceof Error ? e.message : String(e)
  if (name === 'NotAllowedError') return `The ${BIO} prompt was cancelled or timed out.`
  if (name === 'InvalidStateError') return 'A passkey for this wallet already exists on this device.'
  if (name === 'SecurityError') return 'This page is not allowed to use passkeys here (origin or HTTPS problem).'
  if (/PRF/i.test(message)) return "This browser's passkey can't unlock a wallet (no PRF support)."
  return message
}

// Loads WDK, runs `fn` with account 0, and always disposes WDK (wipes the key from memory).
// Always the user's Safe (ERC-4337). Its address is computed offline, so the POC needs no network.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- WDK's account type isn't exported for this use
async function withAccount<T>(phrase: string, fn: (account: any, kind: AddressKind) => Promise<T>): Promise<T> {
  const { config } = readConfig()
  const { default: WDK } = await import('@tetherto/wdk')
  const { default: Manager } = await import('@tetherto/wdk-wallet-evm-erc-4337')
  // WDK's beta typings constrain the manager to the base class, whose config is optional; the 4337
  // manager requires one (we always pass it), so its constructor type doesn't match. Runtime is fine.
  type AnyManager = Parameters<InstanceType<typeof WDK>['registerWallet']>[1]
  const wdk = new WDK(phrase).registerWallet('ethereum', Manager as unknown as AnyManager, config)
  try {
    const account = await wdk.getAccount('ethereum', 0)
    return await fn(account, 'safe')
  } finally {
    wdk.dispose()
  }
}

// Face ID → PRF output → decrypts the backend's encrypted copy of the seed, in memory only.
async function unlockPhrase(encryptedSeed: string): Promise<string> {
  const t0 = performance.now()
  const prf = await getPrfOutput(await seeds.prfSalt())
  log(`passkey unlocked, PRF ${prf.byteLength} bytes, ${Math.round(performance.now() - t0)} ms`)
  const words = await seeds.decryptSeed(encryptedSeed, prf)
  log('encrypted seed opened with the passkey')
  return words
}

// ---------- screens ----------

function screenIdle() {
  view.innerHTML = `<div class="state"><span class="dot good"></span><h2>Locked</h2></div>
     <p>Your key is stored only encrypted. Your passkey opens it for a moment each time you confirm with ${BIO}.</p>`
}

let createContext: { label: string; challenge: Challenge } | null = null

function screenCreate() {
  view.innerHTML = `
    <h2>Create your wallet</h2>
    <p class="lead">A wallet that only you control.</p>
    <ul class="points">
      <li>${BIO} is your key. No seed phrase to write down.</li>
      <li>${APP} never sees your key. It only keeps an encrypted copy that just your passkey can open.</li>
      <li>Your passkey syncs to your other devices through iCloud Keychain or Google Password Manager.</li>
    </ul>
    <div class="actions"><button class="primary" id="go" ${createContext ? '' : 'disabled'}>Create with ${BIO}</button></div>`
  document.getElementById('go')!.addEventListener('click', onCreate)
}

function screenWorking(title: string, detail: string) {
  view.innerHTML = `<div class="state"><span class="dot wait"></span><h2>${esc(title)}</h2></div><p>${esc(detail)}</p>`
}

function screenCreated(address: string, kind: AddressKind) {
  view.innerHTML = `
    <div class="state"><span class="dot good"></span><h2>Your wallet is ready</h2></div>
    <dl class="rows">
      <div class="row"><dt>${kind === 'safe' ? 'Wallet' : 'Owner key'}</dt><dd class="mono">${esc(short(address))}</dd></div>
      <div class="row"><dt>Key</dt><dd>Encrypted with your passkey</dd></div>
    </dl>
    ${isCreatePopup ? '<p>You can close this window.</p>' : ''}`
}

function screenConfirm(id: string, message: string, expectedAddress: string, encryptedSeed: string) {
  view.innerHTML = `
    <h2>Confirm with ${BIO}</h2>
    <p>${APP} is asking you to sign. Check the details here, not on the website.</p>
    <dl class="rows">
      <div class="row"><dt>Action</dt><dd>Sign a message</dd></div>
      <div class="row"><dt>Message</dt><dd>${esc(message)}</dd></div>
      <div class="row"><dt>Asked by</dt><dd class="mono">${esc(new URL(HOST_ORIGIN).host)} ✓</dd></div>
    </dl>
    <div class="actions">
      <button class="primary" id="ok">Confirm with ${BIO}</button>
      <button class="ghost" id="no">Cancel</button>
    </div>`
  document.getElementById('ok')!.addEventListener('click', () => onSign(id, message, expectedAddress, encryptedSeed))
  document.getElementById('no')!.addEventListener('click', () => {
    toHost({ type: 'rejected', id, reason: 'cancelled by the user' })
    screenIdle()
  })
}

function screenSigned(signature: string, valid: boolean) {
  view.innerHTML = `
    <div class="state"><span class="dot good"></span><h2>Signed</h2></div>
    <dl class="rows">
      <div class="row"><dt>Signature</dt><dd class="mono">${esc(signature.slice(0, 18))}…</dd></div>
      <div class="row"><dt>Verified</dt><dd class="${valid ? 'ok' : 'err'}">${valid ? 'Yes' : 'No'}</dd></div>
      <div class="row"><dt>Key</dt><dd>Wiped from memory</dd></div>
    </dl>`
}

const networkName = (chainId: number) => (chainId === 1 ? 'Ethereum' : chainId === 11155111 ? 'Sepolia (testnet)' : `Chain ${chainId}`)
const explorerTx = (chainId: number, hash: string) =>
  `https://${chainId === 1 ? '' : 'sepolia.'}etherscan.io/tx/${hash}`

type SendPlan = { id: string; to: string; amount: bigint; token: TokenInfo; expectedAddress: string; encryptedSeed: string }

// Everything on this screen comes from the chain and the signer's own config, not from the host,
// except the recipient and amount it proposed (shown as-is).
async function screenConfirmSend(id: string, to: string, amountText: string, expectedAddress: string, encryptedSeed: string) {
  const reject = (reason: string) => toHost({ type: 'rejected', id, reason })
  const { config, offline } = readConfig()
  if (offline) {
    reject('The signer has no network config, so it can sign but not send')
    return screenError('Sending needs the VITE_WDK_* network config in the signer.')
  }
  if (!isAddress(to)) {
    reject('Invalid recipient address')
    return screenError(`"${to}" is not an Ethereum address.`)
  }
  screenWorking('Checking…', 'Reading the token and your balance.')
  let plan: SendPlan
  let balance: bigint
  try {
    const token = await getTokenInfo(config.provider, config.paymasterToken.address)
    plan = { id, to, amount: parseUnits(amountText, token.decimals), token, expectedAddress, encryptedSeed }
    balance = await getTokenBalance(config.provider, token.address, expectedAddress)
  } catch (e) {
    reject(explain(e))
    return screenError(explain(e))
  }
  const { token } = plan
  const maxFee = BigInt(config.transferMaxFee)
  const enough = balance >= plan.amount
  view.innerHTML = `
    <h2>Send ${esc(formatUnits(plan.amount, token.decimals))} ${esc(token.symbol)}</h2>
    <p>${APP} is asking you to send. Check the details here, not on the website.</p>
    <dl class="rows">
      <div class="row"><dt>To</dt><dd class="mono">${esc(to)}</dd></div>
      <div class="row"><dt>Network</dt><dd>${esc(networkName(config.chainId))}</dd></div>
      <div class="row"><dt>Gas</dt><dd>Paid in ${esc(token.symbol)}, up to ${esc(formatUnits(maxFee, token.decimals))}</dd></div>
      <div class="row"><dt>Your balance</dt><dd class="${enough ? '' : 'err'}">${esc(formatUnits(balance, token.decimals))} ${esc(token.symbol)}</dd></div>
      <div class="row"><dt>Asked by</dt><dd class="mono">${esc(new URL(HOST_ORIGIN).host)} ✓</dd></div>
    </dl>
    ${enough ? '' : `<p class="err">Not enough ${esc(token.symbol)}. Fund your wallet first (gas is paid in ${esc(token.symbol)} too).</p>`}
    <div class="actions">
      <button class="primary" id="ok" ${enough ? '' : 'disabled'}>Send with ${BIO}</button>
      <button class="ghost" id="no">Cancel</button>
    </div>`
  document.getElementById('ok')!.addEventListener('click', () => onSend(plan))
  document.getElementById('no')!.addEventListener('click', () => {
    reject('cancelled by the user')
    screenIdle()
  })
}

function screenSent(chainId: number, amount: string, fee: string, txHash: string | null, status: 'pending' | 'confirmed' | 'failed' | 'timeout') {
  const title = { pending: 'Sent, confirming…', confirmed: 'Sent', failed: 'Transaction failed', timeout: 'Still confirming' }[status]
  const dot = { pending: 'wait', confirmed: 'good', failed: 'bad', timeout: 'wait' }[status]
  view.innerHTML = `
    <div class="state"><span class="dot ${dot}"></span><h2>${title}</h2></div>
    <dl class="rows">
      <div class="row"><dt>Amount</dt><dd>${esc(amount)}</dd></div>
      <div class="row"><dt>Gas paid</dt><dd>${esc(fee)}</dd></div>
      <div class="row"><dt>Key</dt><dd>Wiped from memory</dd></div>
      ${txHash ? `<div class="row"><dt>Transaction</dt><dd><a href="${esc(explorerTx(chainId, txHash))}" target="_blank" rel="noopener">${esc(short(txHash))} ↗</a></dd></div>` : ''}
    </dl>
    ${status === 'timeout' ? '<p>It was accepted but not mined yet. Check the explorer in a minute.</p>' : ''}`
}

function screenError(text: string, retry?: () => void) {
  view.innerHTML = `
    <div class="state"><span class="dot bad"></span><h2>Something went wrong</h2></div>
    <p>${esc(text)}</p>
    ${retry ? '<div class="actions"><button class="ghost" id="retry">Try again</button></div>' : ''}`
  if (retry) document.getElementById('retry')!.addEventListener('click', retry)
}

function screenUnsupported(reason: string) {
  view.innerHTML = `
    <div class="state"><span class="dot bad"></span><h2>Can't unlock your wallet here</h2></div>
    <p>${esc(reason)}</p>
    ${settings.unsupportedHint ? `<p>${esc(settings.unsupportedHint)}</p>` : ''}`
  toHost({ type: 'unsupported', reason })
}

// ---------- actions ----------

async function onCreate() {
  const ctx = createContext
  if (!ctx) return
  try {
    screenWorking(`Waiting for ${BIO}…`, 'Confirm to create your passkey.')
    const salt = await seeds.prfSalt()
    const created = await createPasskey(ctx.label, salt, settings.appName)
    log(`passkey created, prf.enabled=${String(created.prfEnabled)}, PRF at create=${created.prfOutputAtCreate ? 'yes' : 'no'}`)
    let prf = created.prfOutputAtCreate
    if (!prf) {
      screenWorking('One more time…', 'Your browser needs a second confirmation to unlock the new key.')
      prf = await getPrfOutput(salt)
    }
    screenWorking('Creating your wallet…', `Creating your key, locking it with your passkey and proving it to ${settings.appName}.`)
    const { default: WDK } = await import('@tetherto/wdk')
    const seedWords: string = WDK.getRandomSeedPhrase(24)
    const encryptedSeed = await seeds.encryptSeed(seedWords, prf)
    log('random seed created by WDK and encrypted with the passkey (PRF → HKDF → AES-GCM)')
    const result = await withAccount(seedWords, async (a, kind) => ({
      address: (await a.getAddress()) as string,
      signature: (await a.sign(ctx.challenge.message)) as string,
      kind,
    }))
    log(`${result.kind === 'safe' ? 'Safe' : 'owner key'} address ${result.address}, challenge signed`)
    toHost({
      type: 'wallet-created',
      address: result.address,
      addressKind: result.kind,
      signature: result.signature,
      nonce: ctx.challenge.nonce,
      encryptedSeed,
    })
    screenCreated(result.address, result.kind)
    setTimeout(() => window.close(), 1800)
  } catch (e) {
    log(`create failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`)
    if (/PRF/i.test(String(e))) screenUnsupported(explain(e))
    else screenError(explain(e), screenCreate)
  }
}

async function onSign(id: string, message: string, expectedAddress: string, encryptedSeed: string) {
  try {
    screenWorking(`Waiting for ${BIO}…`, 'Unlocking your key just for this signature.')
    const seedWords = await unlockPhrase(encryptedSeed)
    const result = await withAccount(seedWords, async (a, kind) => {
      const address = (await a.getAddress()) as string
      // The backend's copy must be this wallet's: refuse before signing anything.
      if (address.toLowerCase() !== expectedAddress.toLowerCase()) {
        throw new Error(`This passkey belongs to another wallet (${short(address)}). Pick the passkey for this wallet.`)
      }
      const signature: string = await a.sign(message)
      const valid: boolean = await a.verify(message, signature)
      return { signature, valid, address, kind }
    })
    log(`signed, verifies=${result.valid}`)
    toHost({ type: 'signed', id, signature: result.signature, valid: result.valid, address: result.address, addressKind: result.kind })
    screenSigned(result.signature, result.valid)
  } catch (e) {
    log(`sign failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`)
    toHost({ type: 'rejected', id, reason: explain(e) })
    if (/PRF/i.test(String(e))) screenUnsupported(explain(e))
    else screenError(explain(e))
  }
}

const RECEIPT_POLL_MS = 3000
const RECEIPT_TIMEOUT_MS = 120_000

async function onSend(plan: SendPlan) {
  const id = plan.id
  const coin = plan.token
  const { config } = readConfig()
  const fmt = (v: bigint) => `${formatUnits(v, coin.decimals)} ${coin.symbol}`
  try {
    screenWorking(`Waiting for ${BIO}…`, 'Unlocking your key just for this transaction.')
    const seedWords = await unlockPhrase(plan.encryptedSeed)
    // The key lives only inside withAccount; the read-only account keeps no key, just the address.
    const sent = await withAccount(seedWords, async (a) => {
      const address = (await a.getAddress()) as string
      if (address.toLowerCase() !== plan.expectedAddress.toLowerCase()) {
        throw new Error(`This passkey belongs to another wallet (${short(address)}). Pick the passkey for this wallet.`)
      }
      screenWorking('Sending…', `Building the transaction and paying gas in ${coin.symbol}.`)
      const { address: token } = coin
      const result = (await a.transfer({ token, recipient: plan.to, amount: plan.amount })) as { hash: string; fee: bigint }
      return { hash: result.hash, fee: result.fee, watcher: await a.toReadOnlyAccount() }
    })
    const { hash, fee, watcher } = sent
    log(`UserOperation sent ${hash}, fee ${fmt(fee)}`)
    toHost({ type: 'sent', id, userOpHash: hash, fee: fmt(fee), amount: fmt(plan.amount) })
    screenSent(config.chainId, fmt(plan.amount), fmt(fee), null, 'pending')

    const deadline = Date.now() + RECEIPT_TIMEOUT_MS
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, RECEIPT_POLL_MS))
      const receipt = (await watcher.getTransactionReceipt(hash).catch(() => null)) as { hash: string; status: number | null } | null
      if (!receipt) continue
      const status = receipt.status === 1 ? 'confirmed' : 'failed'
      log(`mined ${receipt.hash}, ${status}`)
      toHost({ type: 'send-status', id, status, txHash: receipt.hash })
      return screenSent(config.chainId, fmt(plan.amount), fmt(fee), receipt.hash, status)
    }
    toHost({ type: 'send-status', id, status: 'timeout' })
    screenSent(config.chainId, fmt(plan.amount), fmt(fee), null, 'timeout')
  } catch (e) {
    log(`send failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`)
    toHost({ type: 'rejected', id, reason: explain(e) })
    if (/PRF/i.test(String(e))) screenUnsupported(explain(e))
    else screenError(explain(e))
  }
}

// ---------- recovery phrase ----------
// The words are drawn only here, never sent to the host and never logged. They're wiped from the
// screen when the user is done, after REVEAL_MS, when the page is hidden, or when the host closes
// the dialog. (JS strings can't be zeroed; dropping every reference is the most a page can do.)

const REVEAL_MS = 3 * 60_000
// The reveal request currently allowed to show words: a 'hide' or any new request clears it, so a
// Face ID prompt that finishes after the user closed the dialog shows nothing.
let activeReveal: string | null = null
let wipeReveal: (() => void) | null = null

function screenRevealIntro(id: string, expectedAddress: string, encryptedSeed: string) {
  view.innerHTML = `
    <h2>Your recovery phrase</h2>
    <p class="warn">Anyone with these words can take everything in your wallet. Write them on paper and keep them offline. ${APP} will never ask for them.</p>
    <p>They're the only way back in if you lose your passkey on every device.</p>
    <div class="actions">
      <button class="primary" id="ok">Show with ${BIO}</button>
      <button class="ghost" id="no">Cancel</button>
    </div>`
  document.getElementById('ok')!.addEventListener('click', () => onReveal(id, expectedAddress, encryptedSeed))
  document.getElementById('no')!.addEventListener('click', () => {
    activeReveal = null
    toHost({ type: 'rejected', id, reason: 'cancelled by the user' })
    screenIdle()
  })
}

function screenPhrase(id: string, words: string[]) {
  const list = document.createElement('ol')
  list.className = 'words'
  for (const word of words) {
    const item = document.createElement('li')
    item.textContent = word
    list.append(item)
  }
  words.fill('')
  view.innerHTML = `<h2>Write these ${list.childElementCount} words down</h2>
    <p>In this order. Don't take a screenshot or paste them anywhere online.</p>`
  view.append(list)
  view.insertAdjacentHTML(
    'beforeend',
    `<p>They hide by themselves in ${REVEAL_MS / 60_000} minutes.</p>
     <div class="actions"><button class="primary" id="done">I wrote them down</button></div>`,
  )
  const timer = setTimeout(() => wipeReveal?.(), REVEAL_MS)
  wipeReveal = () => {
    clearTimeout(timer)
    wipeReveal = null
    activeReveal = null
    const showing = list.isConnected
    list.replaceChildren()
    toHost({ type: 'revealed', id })
    if (showing) screenIdle()
  }
  document.getElementById('done')!.addEventListener('click', () => wipeReveal?.())
}

async function onReveal(id: string, expectedAddress: string, encryptedSeed: string) {
  try {
    screenWorking(`Waiting for ${BIO}…`, 'Unlocking your key to show the phrase.')
    const seedWords = await unlockPhrase(encryptedSeed)
    const address = await withAccount(seedWords, async (a) => (await a.getAddress()) as string)
    if (address.toLowerCase() !== expectedAddress.toLowerCase()) {
      throw new Error(`This passkey belongs to another wallet (${short(address)}). Pick the passkey for this wallet.`)
    }
    if (activeReveal !== id) return log('recovery phrase dropped: the request was closed or replaced')
    log('recovery phrase shown on screen (never logged, never sent to the host)')
    screenPhrase(id, seedWords.split(' '))
  } catch (e) {
    log(`reveal failed: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`)
    toHost({ type: 'rejected', id, reason: explain(e) })
    if (/PRF/i.test(String(e))) screenUnsupported(explain(e))
    else screenError(explain(e))
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) wipeReveal?.()
})

// ---------- host messages: only from the known host origin ----------

window.addEventListener('message', (event) => {
  if (!isFromOrigin(event, HOST_ORIGIN)) return
  const data = event.data as HostToSigner
  if (isCreatePopup && data?.type === 'create-context' && typeof data.challenge?.message === 'string') {
    createContext = { label: String(data.label).slice(0, 64), challenge: data.challenge }
    log('got the registration challenge from the host')
    screenCreate()
  }
  if (isCreatePopup) return
  // Any request or a 'hide' ends a revealed phrase first.
  if (['sign-request', 'send-request', 'reveal-request', 'hide'].includes(data?.type)) {
    activeReveal = null
    wipeReveal?.()
  }
  if (data?.type === 'hide') return screenIdle()
  const encryptedSeed = String((data as { encryptedSeed?: unknown })?.encryptedSeed ?? '').slice(0, 1024)
  if (data?.type === 'reveal-request' && typeof data.id === 'string') {
    activeReveal = data.id
    screenRevealIntro(data.id, String(data.expectedAddress), encryptedSeed)
  }
  if (data?.type === 'sign-request' && typeof data.id === 'string' && typeof data.message === 'string') {
    screenConfirm(data.id, data.message.slice(0, 280), String(data.expectedAddress), encryptedSeed)
  }
  if (data?.type === 'send-request' && typeof data.id === 'string') {
    void screenConfirmSend(data.id, String(data.to).trim(), String(data.amount).slice(0, 40), String(data.expectedAddress), encryptedSeed)
  }
})

// ---------- boot ----------

document.getElementById('origin-chip')!.textContent = `${location.host} · isolated`
window.addEventListener('error', (e) => log(`window error: ${e.message}`))
window.addEventListener('unhandledrejection', (e) => log(`unhandled rejection: ${String(e.reason)}`))

async function boot() {
  const support = await describeSupport()
  log(support)
  const cfg = readConfig()
  log(cfg.offline ? `chain ${cfg.config.chainId}, offline POC config: Safe address only, no transactions` : `network: chain ${cfg.config.chainId}`)
  const supported = typeof window.PublicKeyCredential !== 'undefined' && !/prf extension = false/.test(support)
  if (!supported) return screenUnsupported("This browser can't use passkeys to unlock a wallet.")
  if (isCreatePopup) screenCreate()
  else screenIdle()
  toHost({ type: 'ready', supported, canSend: !cfg.offline, chainId: cfg.config.chainId })
}
boot()

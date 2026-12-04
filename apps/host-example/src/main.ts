// The example host site: it embeds the signer through `@space-uy/wdk-web-core` and asks it to create a
// wallet, sign a message, send an asset and show the recovery phrase. It never sees the seed.
import './styles.css'
import { createWdkWeb, WdkWebError, type CreatedWallet } from '@space-uy/wdk-web-core'

const SIGNER_ORIGIN = (import.meta.env.VITE_SIGNER_ORIGIN as string | undefined)?.trim() || 'http://localhost:5174'
const STORAGE_KEY = 'example-wallet'

// DEMO ONLY: a real site keeps the encrypted seed on its backend, next to the user's account. It is
// kept here, in localStorage, so the example needs no server.
type Stored = { safeAddress: string; encryptedSeed: string }

function load(): Stored | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return null
    const value = JSON.parse(raw) as Partial<Stored>
    if (typeof value.safeAddress === 'string' && typeof value.encryptedSeed === 'string') {
      return { safeAddress: value.safeAddress, encryptedSeed: value.encryptedSeed }
    }
  } catch {
    // Unreadable storage is the same as no wallet.
  }
  return null
}

function save(wallet: CreatedWallet): Stored {
  const stored = { safeAddress: wallet.safeAddress, encryptedSeed: wallet.encryptedSeed }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored))
  } catch {
    // Without storage the wallet works until the page closes.
  }
  return stored
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function field(label: string, input: HTMLInputElement): HTMLLabelElement {
  return el('label', {}, label, input)
}

const status = el('p', { id: 'status', className: 'status' }, 'Waiting for the signer…')
status.dataset.state = 'waiting'
const wallet = el('p', { id: 'wallet', className: 'mono' })
const output = el('pre', { id: 'output', className: 'output' })
const token = el('input', { id: 'token', placeholder: '0x… token address', autocomplete: 'off' })
const to = el('input', { id: 'to', placeholder: '0x… recipient', autocomplete: 'off' })
const amount = el('input', { id: 'amount', placeholder: 'amount in the token’s smallest unit', inputMode: 'numeric', autocomplete: 'off' })
const message = el('input', { id: 'message', value: 'Sign in to the example site', autocomplete: 'off' })

const create = el('button', { id: 'create', type: 'button', disabled: true }, 'Create wallet')
const sign = el('button', { id: 'sign', type: 'button', disabled: true }, 'Sign message')
const send = el('button', { id: 'send', type: 'button', disabled: true }, 'Send asset')
const reveal = el('button', { id: 'reveal', type: 'button', disabled: true }, 'Show recovery phrase')

document.getElementById('app')!.append(
  el('h1', {}, 'Example site'),
  el(
    'p',
    { className: 'note' },
    'Demo only: this page keeps the wallet’s address and encrypted seed in localStorage. A real site keeps them on its backend.'
  ),
  status,
  wallet,
  el('div', { className: 'actions' }, create),
  el('div', { className: 'card' }, field('Message', message), sign),
  el('div', { className: 'card' }, field('Token', token), field('To', to), field('Amount', amount), send),
  el('div', { className: 'actions' }, reveal),
  output
)

const sdk = createWdkWeb({ signerOrigin: SIGNER_ORIGIN, name: 'Example' })
let stored = load()

function render(): void {
  wallet.textContent = stored ? `Wallet: ${stored.safeAddress}` : 'No wallet yet.'
  const ready = status.dataset.state === 'ready'
  create.disabled = !ready
  for (const button of [sign, send, reveal]) button.disabled = !ready || stored === null
}

function show(text: string, state: 'ok' | 'error'): void {
  output.textContent = text
  output.dataset.state = state
}

async function run(work: () => Promise<unknown>): Promise<void> {
  output.textContent = 'Working…'
  output.dataset.state = 'pending'
  try {
    const result = await work()
    show(result === undefined ? 'Done.' : JSON.stringify(result, null, 2), 'ok')
  } catch (error) {
    show(error instanceof WdkWebError ? `${error.code}: ${error.message}` : 'Unexpected error', 'error')
  }
}

function requireWallet(): Stored {
  if (stored === null) throw new WdkWebError('invalid-request', 'create a wallet first')
  return stored
}

sdk.ready.then(
  (info) => {
    status.dataset.state = info.supported ? 'ready' : 'unsupported'
    status.textContent = info.supported
      ? `Signer ready (chain ${info.chainId}${info.canExecute ? '' : ', no network: it can create and sign only'})`
      : `Signer unsupported: ${info.reason ?? 'unknown reason'}`
    render()
  },
  () => {
    status.dataset.state = 'error'
    status.textContent = 'The signer did not answer.'
    render()
  }
)

create.addEventListener('click', () =>
  void run(async () => {
    const created = await sdk.createWallet({
      label: 'Example wallet',
      // DEMO ONLY: a real site gets a one-time message from its backend and checks the signature there.
      getChallenge: () => Promise.resolve({ message: `Link this wallet to the example site (${crypto.randomUUID()})`, nonce: crypto.randomUUID() }),
    })
    stored = save(created)
    render()
    return { safeAddress: created.safeAddress, ownerAddress: created.ownerAddress }
  })
)

sign.addEventListener('click', () =>
  void run(() => {
    const { safeAddress, encryptedSeed } = requireWallet()
    return sdk.signMessage({ message: message.value, expectedAddress: safeAddress, encryptedSeed })
  })
)

send.addEventListener('click', () =>
  void run(() => {
    const { safeAddress, encryptedSeed } = requireWallet()
    return sdk.sendTransfer({
      token: token.value.trim(),
      to: to.value.trim(),
      amount: BigInt(amount.value.trim()),
      expectedAddress: safeAddress,
      encryptedSeed,
    })
  })
)

reveal.addEventListener('click', () =>
  void run(() => {
    const { safeAddress, encryptedSeed } = requireWallet()
    return sdk.revealRecoveryPhrase({ expectedAddress: safeAddress, encryptedSeed })
  })
)

window.addEventListener('pagehide', () => sdk.destroy())
render()

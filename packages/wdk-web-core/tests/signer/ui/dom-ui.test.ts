// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecodedCall } from '../../../src/signer/decoders/index.js'
import type { Locale, ResolvedLocale } from '../../../src/protocol/index.js'
import {
  createDefaultPresenter,
  type ConfirmView,
} from '../../../src/signer/presenter.js'
import { createDomSignerUi } from '../../../src/signer/ui/dom-ui.js'
import type { AssetDisplay, SignerUi } from '../../../src/signer/ui-port.js'

const addr = (byte: string): string => `0x${byte.repeat(20)}`

const SAFE = addr('a1')
const VAULT = addr('b2')
const TKN = addr('c3')
const OTHER_TOKEN = addr('d4')
const RECIPIENT = addr('e5')
const SPENDER = addr('f6')
const RECEIVER = addr('17')
const OWNER = addr('28')
const CONTROLLER = addr('39')

const HOST = 'app.example.test'
const asset: AssetDisplay = { address: TKN, symbol: 'TKN', decimals: 6 }

type Pair = [label: string, value: string]

const EN: ResolvedLocale = { language: 'en', tag: 'en-US' }

const MARKET: Record<Locale, ResolvedLocale> = {
  es: { language: 'es', tag: 'es-MX' },
  en: EN,
  pt: { language: 'pt', tag: 'pt-BR' },
}

let root: HTMLElement
let ui: SignerUi

beforeEach(() => {
  document.body.replaceChildren()
  root = document.createElement('div')
  document.body.append(root)
  ui = createDomSignerUi(root)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const chainName = (chainId: number): string =>
  chainId === 11155111 ? 'Testnet' : 'Other chain'

const confirmInput = async (
  calls: readonly DecodedCall[],
  overrides: {
    chainId?: number
    asset?: AssetDisplay
    locale?: ResolvedLocale
  } = {}
): Promise<{ view: ConfirmView }> => ({
  view: await createDefaultPresenter({
    asset: overrides.asset ?? asset,
    chainName,
  })({
    calls: calls.map((decoded) => ({
      call: { to: decoded.target, value: '0', data: '0x' },
      decoded,
    })),
    safeAddress: SAFE,
    chainId: overrides.chainId ?? 11155111,
    locale: overrides.locale ?? EN,
    hostOrigin: `https://${HOST}`,
    gas: { mode: 'sponsored' },
  }),
})

const button = (className: string): HTMLButtonElement => {
  const found = root.querySelector<HTMLButtonElement>(`button.${className}`)
  if (!found) throw new Error(`no button ${className}`)
  return found
}

const buttonPairs = (): [className: string, text: string | null][] =>
  [...root.querySelectorAll('button')].map((b) => [b.className, b.textContent])

const pairsOf = (group: Element): Pair[] =>
  [...group.querySelectorAll(':scope > .wdkw-row')].map((row) => [
    row.querySelector('.wdkw-label')?.textContent ?? '',
    row.querySelector('.wdkw-value')?.textContent ?? '',
  ])

const groups = (): Element[] => [...root.querySelectorAll('.wdkw-rows')]

const titleText = (): string | null =>
  root.querySelector('.wdkw-title')?.textContent ?? null

const stateValue = (): string | null =>
  root.querySelector('.wdkw-state > .wdkw-value')?.textContent ?? null

const pressKey = (target: Element, key: string): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(event)
  return event
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const stateOf = async <T extends string>(
  promise: Promise<T>
): Promise<'pending' | T> =>
  Promise.race([promise, flush().then(() => 'pending' as const)])

// jsdom marks every dispatched event untrusted and isTrusted cannot be
// redefined, so a trusted key press is simulated by calling the listener.
const primaryKeydownListeners = () => {
  const spy = vi.spyOn(EventTarget.prototype, 'addEventListener')
  return (primary: HTMLButtonElement): ((event: KeyboardEvent) => void) => {
    const index = spy.mock.calls.findIndex(
      (call, i) => call[0] === 'keydown' && spy.mock.contexts[i] === primary
    )
    const listener = spy.mock.calls[index]?.[1]
    if (typeof listener !== 'function') throw new Error('no keydown listener')
    return listener as (event: KeyboardEvent) => void
  }
}

const fakeKey = (init: {
  key: string
  repeat: boolean
  isTrusted: boolean
}) => {
  const preventDefault = vi.fn()
  const event = { ...init, preventDefault } as unknown as KeyboardEvent
  return { event, preventDefault }
}

const transfer: DecodedCall = {
  kind: 'erc20.transfer',
  target: TKN,
  to: RECIPIENT,
  amount: 1234567n,
}

const approve: DecodedCall = {
  kind: 'erc20.approve',
  target: TKN,
  spender: SPENDER,
  amount: 5000000n,
}

const deposit: DecodedCall = {
  kind: 'erc4626.deposit',
  target: VAULT,
  assets: 5000000n,
  receiver: RECEIVER,
}

const redeem: DecodedCall = {
  kind: 'erc4626.redeem',
  target: VAULT,
  shares: 77n,
  receiver: RECEIVER,
  owner: OWNER,
}

const requestRedeem: DecodedCall = {
  kind: 'erc7540.requestRedeem',
  target: VAULT,
  shares: 88n,
  controller: CONTROLLER,
  owner: OWNER,
}

const WORDS = [
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'foxtrot',
  'golf',
  'hotel',
  'india',
  'juliet',
  'kilo',
  'lima',
] as const

describe('createDomSignerUi', () => {
  it('the root has aria-live polite', () => {
    expect(root.getAttribute('aria-live')).toBe('polite')
  })

  describe('showConfirm', () => {
    it('shows the summary rows with their exact values', async () => {
      void ui.showConfirm(await confirmInput([transfer, approve]))
      expect(titleText()).toBe('Confirm transaction')
      expect(pairsOf(groups()[0] as Element)).toEqual([
        ['Requested by', HOST],
        ['Network', 'Testnet'],
        ['Safe', SAFE],
        ['Calls', '2'],
      ])
    })

    it('shows the full safe address in monospace', async () => {
      void ui.showConfirm(await confirmInput([transfer]))
      const safeRow = [...root.querySelectorAll('.wdkw-row')].find(
        (row) => row.querySelector('.wdkw-label')?.textContent === 'Safe'
      )
      const value = safeRow?.querySelector('.wdkw-value')
      expect(value?.textContent).toBe(SAFE)
      expect(value?.classList.contains('wdkw-mono')).toBe(true)
    })

    it('renders one exact group per call, in order', async () => {
      void ui.showConfirm(
        await confirmInput([
          transfer,
          approve,
          deposit,
          redeem,
          requestRedeem,
        ])
      )
      expect(groups().slice(1).map(pairsOf)).toEqual([
        [
          ['', 'Send 1.234567 TKN'],
          ['To', RECIPIENT],
        ],
        [
          ['', 'Allow 0xf6f6…f6f6 to use 5 TKN'],
          ['Spender', SPENDER],
        ],
        [
          ['', "Deposit 5,000,000 raw units of the vault's asset"],
          ['Amount', '5,000,000 raw units'],
          ['Vault', VAULT],
          ['Receiver', RECEIVER],
        ],
        [
          ['', 'Withdraw 77 vault shares'],
          ['Shares', '77 raw units'],
          ['Vault', VAULT],
          ['Receiver', RECEIVER],
          ['Owner', OWNER],
        ],
        [
          ['', 'Request withdrawal of 88 vault shares'],
          ['Shares', '88 raw units'],
          ['Vault', VAULT],
          ['Controller', CONTROLLER],
          ['Owner', OWNER],
        ],
      ])
    })

    it('does not format a non-asset token with the asset decimals', async () => {
      void ui.showConfirm(
        await confirmInput([
          { ...transfer, target: OTHER_TOKEN, amount: 1000000n },
        ])
      )
      expect(groups().slice(1).map(pairsOf)).toEqual([
        [
          ['', 'Send 1,000,000 raw units of another token'],
          ['Token', OTHER_TOKEN],
          ['To', RECIPIENT],
        ],
      ])
    })

    it('renders only the text the view holds, as text', () => {
      const view: ConfirmView = {
        title: '<b>title</b>',
        rows: [{ label: '<i>label</i>', value: '<u>value</u>' }],
        operations: [
          { title: '<s>op</s>', rows: [{ label: 'x', value: '<em>y</em>' }] },
        ],
      }
      void ui.showConfirm({ view })
      expect(titleText()).toBe('<b>title</b>')
      expect(groups().map(pairsOf)).toEqual([
        [['<i>label</i>', '<u>value</u>']],
        [
          ['', '<s>op</s>'],
          ['x', '<em>y</em>'],
        ],
      ])
      expect(root.querySelector('b, i, u, s, em')).toBeNull()
    })

    it('a value containing <img src=x> renders as text', () => {
      const value = '<img src=x onerror=alert(1)>'
      void ui.showConfirm({
        view: {
          title: value,
          rows: [{ label: value, value }],
          operations: [{ title: value, rows: [{ label: value, value }] }],
        },
      })
      expect(root.querySelector('img')).toBeNull()
      expect(root.textContent).toContain(value)
    })

    it('has exactly the two buttons with their labels', async () => {
      void ui.showConfirm(await confirmInput([transfer]))
      expect(buttonPairs()).toEqual([
        ['wdkw-primary', 'Confirm with passkey'],
        ['wdkw-secondary', 'Cancel'],
      ])
    })

    it('focus is on the primary button', async () => {
      void ui.showConfirm(await confirmInput([transfer]))
      expect(document.activeElement).toBe(button('wdkw-primary'))
    })

    it('confirm resolves on click', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      button('wdkw-primary').click()
      await expect(result).resolves.toBe('confirm')
    })

    it('cancel resolves on click', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      button('wdkw-secondary').click()
      await expect(result).resolves.toBe('cancel')
    })

    it('escape cancels', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      pressKey(document.body, 'Escape')
      await expect(result).resolves.toBe('cancel')
    })

    it('a trusted Enter on the primary button confirms', async () => {
      const listenerFor = primaryKeydownListeners()
      const result = ui.showConfirm(await confirmInput([transfer]))
      const { event, preventDefault } = fakeKey({
        key: 'Enter',
        repeat: false,
        isTrusted: true,
      })
      listenerFor(button('wdkw-primary'))(event)
      expect(preventDefault).toHaveBeenCalled()
      await expect(result).resolves.toBe('confirm')
    })

    it('a repeated Enter does not confirm and blocks the native click', async () => {
      const listenerFor = primaryKeydownListeners()
      const result = ui.showConfirm(await confirmInput([transfer]))
      const { event, preventDefault } = fakeKey({
        key: 'Enter',
        repeat: true,
        isTrusted: true,
      })
      listenerFor(button('wdkw-primary'))(event)
      expect(preventDefault).toHaveBeenCalled()
      expect(await stateOf(result)).toBe('pending')
      button('wdkw-primary').click()
      await expect(result).resolves.toBe('confirm')
    })

    it('an untrusted Enter does not confirm and blocks the native click', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      const event = pressKey(button('wdkw-primary'), 'Enter')
      expect(event.isTrusted).toBe(false)
      expect(event.defaultPrevented).toBe(true)
      expect(await stateOf(result)).toBe('pending')
      button('wdkw-secondary').click()
      await expect(result).resolves.toBe('cancel')
    })

    it('another key on the primary button does not confirm', async () => {
      const listenerFor = primaryKeydownListeners()
      const result = ui.showConfirm(await confirmInput([transfer]))
      const { event, preventDefault } = fakeKey({
        key: 'a',
        repeat: false,
        isTrusted: true,
      })
      listenerFor(button('wdkw-primary'))(event)
      expect(preventDefault).not.toHaveBeenCalled()
      expect(await stateOf(result)).toBe('pending')
    })

    it('Enter on the cancel button does not confirm', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      pressKey(button('wdkw-secondary'), 'Enter')
      expect(await stateOf(result)).toBe('pending')
    })

    it('resolves once: a later click or key changes nothing', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      button('wdkw-primary').click()
      button('wdkw-secondary').click()
      pressKey(document.body, 'Escape')
      await expect(result).resolves.toBe('confirm')
    })

    it('stops listening to keys after it resolves', async () => {
      const first = ui.showConfirm(await confirmInput([transfer]))
      button('wdkw-secondary').click()
      await first
      ui.showWorking({ step: 'open' })
      const second = ui.showConfirm(await confirmInput([transfer]))
      button('wdkw-primary').click()
      await expect(second).resolves.toBe('confirm')
    })

    it('a screen that replaces a pending confirm cancels it', async () => {
      const result = ui.showConfirm(await confirmInput([transfer]))
      ui.showWorking({ step: 'open' })
      await expect(result).resolves.toBe('cancel')
    })

    it('rejects with a fixed message when the view is malformed', async () => {
      const malformed = { view: { title: 'x' } } as unknown as {
        view: ConfirmView
      }
      let result: Promise<'confirm' | 'cancel'> | undefined
      expect(() => {
        result = ui.showConfirm(malformed)
      }).not.toThrow()
      const error = await (result as Promise<unknown>).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('confirmation screen failed')
    })

    it('a failed build shows nothing new and keeps the pending prompt', async () => {
      const pending = ui.showConfirm(await confirmInput([transfer]))
      const before = root.innerHTML
      const failed = ui.showConfirm({
        view: { title: 'x' },
      } as unknown as { view: ConfirmView })
      await expect(failed).rejects.toThrow('confirmation screen failed')
      expect(root.innerHTML).toBe(before)
      expect(await stateOf(pending)).toBe('pending')
      button('wdkw-primary').click()
      await expect(pending).resolves.toBe('confirm')
    })

    it('shows a signed message exactly as received, as text', () => {
      const message = '<img src=x>\nline two'
      void ui.showConfirm({
        view: {
          title: 'Sign message',
          rows: [{ label: 'Message', value: message }],
          operations: [],
        },
      })
      expect(root.querySelector('img')).toBeNull()
      expect(pairsOf(groups()[0] as Element)).toEqual([['Message', message]])
    })
  })

  describe('showCreate', () => {
    it('shows the wallet name row and the title', () => {
      void ui.showCreate({ label: 'My wallet' })
      expect(titleText()).toBe('Create your wallet')
      expect(pairsOf(groups()[0] as Element)).toEqual([
        ['Wallet name', 'My wallet'],
      ])
      expect(buttonPairs()).toEqual([
        ['wdkw-primary', 'Create with passkey'],
        ['wdkw-secondary', 'Cancel'],
      ])
    })

    it('a label with markup renders as text', () => {
      const label = '<img src=x onerror=alert(1)><b>bold</b>'
      void ui.showCreate({ label })
      expect(root.querySelector('img')).toBeNull()
      expect(root.querySelector('b')).toBeNull()
      expect(pairsOf(groups()[0] as Element)[0]).toEqual(['Wallet name', label])
    })

    it('focus is on the primary button', () => {
      void ui.showCreate({ label: 'My wallet' })
      expect(document.activeElement).toBe(button('wdkw-primary'))
    })

    it('confirm resolves on click', async () => {
      const result = ui.showCreate({ label: 'My wallet' })
      button('wdkw-primary').click()
      await expect(result).resolves.toBe('confirm')
    })

    it('cancel resolves on click', async () => {
      const result = ui.showCreate({ label: 'My wallet' })
      button('wdkw-secondary').click()
      await expect(result).resolves.toBe('cancel')
    })

    it('escape cancels', async () => {
      const result = ui.showCreate({ label: 'My wallet' })
      pressKey(document.body, 'Escape')
      await expect(result).resolves.toBe('cancel')
    })

    it('a repeated Enter does not confirm', async () => {
      const listenerFor = primaryKeydownListeners()
      const result = ui.showCreate({ label: 'My wallet' })
      const { event } = fakeKey({ key: 'Enter', repeat: true, isTrusted: true })
      listenerFor(button('wdkw-primary'))(event)
      expect(await stateOf(result)).toBe('pending')
    })

    it('rejects with a fixed message and does not throw synchronously', async () => {
      const label = Symbol('not a string') as unknown as string
      let result: Promise<'confirm' | 'cancel'> | undefined
      expect(() => {
        result = ui.showCreate({ label })
      }).not.toThrow()
      await expect(result).rejects.toThrow('confirmation screen failed')
    })
  })

  describe('showRevealIntro', () => {
    it('warns and offers the two buttons', () => {
      void ui.showRevealIntro()
      expect(titleText()).toBe('Show your recovery phrase')
      expect(root.querySelector('.wdkw-screen > .wdkw-value')?.textContent).toBe(
        'Anyone with these words can take everything in your wallet. Make sure nobody is watching and never share them.'
      )
      expect(buttonPairs()).toEqual([
        ['wdkw-primary', 'Show recovery phrase'],
        ['wdkw-secondary', 'Cancel'],
      ])
      expect(document.activeElement).toBe(button('wdkw-primary'))
    })

    it('confirm resolves on click, cancel on click or Escape', async () => {
      const first = ui.showRevealIntro()
      button('wdkw-primary').click()
      await expect(first).resolves.toBe('confirm')
      const second = ui.showRevealIntro()
      button('wdkw-secondary').click()
      await expect(second).resolves.toBe('cancel')
      const third = ui.showRevealIntro()
      pressKey(document.body, 'Escape')
      await expect(third).resolves.toBe('cancel')
    })

    it('a repeated Enter does not confirm', async () => {
      const listenerFor = primaryKeydownListeners()
      const result = ui.showRevealIntro()
      const { event } = fakeKey({ key: 'Enter', repeat: true, isTrusted: true })
      listenerFor(button('wdkw-primary'))(event)
      expect(await stateOf(result)).toBe('pending')
    })
  })

  describe('showPhrase', () => {
    it('renders the words numbered, in order, as text', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      expect(titleText()).toBe('Your recovery phrase')
      const items = [...root.querySelectorAll('ol.wdkw-words > li')]
      expect(items).toHaveLength(12)
      expect(
        items.map((item) => [
          item.querySelector('.wdkw-index')?.textContent,
          item.querySelector('.wdkw-word')?.textContent,
        ])
      ).toEqual(WORDS.map((word, i) => [String(i + 1), word]))
    })

    it('shows the warning and when the screen closes', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      const texts = [...root.querySelectorAll('p.wdkw-value')].map(
        (node) => node.textContent
      )
      expect(texts).toEqual([
        'Write these words down in order and keep them offline. Never take a screenshot or type them anywhere.',
        'This screen closes in 3 minutes',
      ])
    })

    it.each([
      [90_000, 'This screen closes in 2 minutes'],
      [60_000, 'This screen closes in 1 minute'],
      [1, 'This screen closes in 1 minute'],
      [0, 'This screen closes in 1 minute'],
      [-5, 'This screen closes in 1 minute'],
      [Number.NaN, 'This screen closes in 1 minute'],
    ])('expiresInMs %s shows "%s"', (expiresInMs, text) => {
      void ui.showPhrase({ words: WORDS, expiresInMs })
      expect(
        [...root.querySelectorAll('p.wdkw-value')].map((n) => n.textContent)
      ).toContain(text)
    })

    it('has only the done button, focused', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      expect(buttonPairs()).toEqual([['wdkw-primary', 'I wrote them down']])
      expect(document.activeElement).toBe(button('wdkw-primary'))
    })

    it('resolves done on click', async () => {
      const result = ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      button('wdkw-primary').click()
      await expect(result).resolves.toBe('done')
    })

    it('resolves once and then stops reacting', async () => {
      const result = ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      button('wdkw-primary').click()
      button('wdkw-primary').click()
      await expect(result).resolves.toBe('done')
    })

    it('Escape does not dismiss the phrase', async () => {
      const result = ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      pressKey(document.body, 'Escape')
      expect(await stateOf(result)).toBe('pending')
      expect(root.textContent).toContain('alpha')
    })

    it('a trusted Enter confirms; a held or untrusted Enter does not', async () => {
      const listenerFor = primaryKeydownListeners()
      const result = ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      const done = button('wdkw-primary')
      const held = fakeKey({ key: 'Enter', repeat: true, isTrusted: true })
      listenerFor(done)(held.event)
      expect(held.preventDefault).toHaveBeenCalled()
      const untrusted = pressKey(done, 'Enter')
      expect(untrusted.defaultPrevented).toBe(true)
      expect(await stateOf(result)).toBe('pending')
      const trusted = fakeKey({ key: 'Enter', repeat: false, isTrusted: true })
      listenerFor(done)(trusted.event)
      await expect(result).resolves.toBe('done')
    })

    it('renders a word with markup as text', () => {
      void ui.showPhrase({
        words: ['<img src=x onerror=alert(1)>', ...WORDS.slice(1)],
        expiresInMs: 1000,
      })
      expect(root.querySelector('img')).toBeNull()
      expect(root.querySelector('.wdkw-word')?.textContent).toBe(
        '<img src=x onerror=alert(1)>'
      )
    })

    it('rejects with a fixed message for no words or a non-text word', async () => {
      await expect(
        ui.showPhrase({ words: [], expiresInMs: 1000 })
      ).rejects.toThrow('recovery phrase screen failed')
      await expect(
        ui.showPhrase({
          words: [Symbol('x') as unknown as string],
          expiresInMs: 1000,
        })
      ).rejects.toThrow('recovery phrase screen failed')
      expect(root.textContent).toBe('')
    })

    it('does not keep the caller words array and does not change it', () => {
      const words = [...WORDS]
      void ui.showPhrase({ words, expiresInMs: 1000 })
      expect(words).toEqual([...WORDS])
    })

    it('a screen that replaces the phrase removes every word', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      ui.showWorking({ step: 'send' })
      for (const word of WORDS) expect(root.textContent).not.toContain(word)
    })
  })

  describe('wipe', () => {
    it('leaves no word in root.textContent', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      expect(root.textContent).toContain('alpha')
      ui.wipe()
      for (const word of WORDS) expect(root.textContent).not.toContain(word)
      expect(root.textContent).toBe('')
      expect(root.childElementCount).toBe(0)
      expect(root.innerHTML).toBe('')
    })

    it('leaves no word anywhere in the document', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      ui.wipe()
      expect(document.documentElement.outerHTML).not.toContain('alpha')
    })

    it('a pending phrase never resolves after a wipe', async () => {
      const result = ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      ui.wipe()
      expect(await stateOf(result)).toBe('pending')
    })

    it('cancels a pending prompt', async () => {
      const result = ui.showCreate({ label: 'My wallet' })
      ui.wipe()
      await expect(result).resolves.toBe('cancel')
      expect(root.textContent).toBe('')
    })

    it('clears the text selection', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      const selection = document.getSelection()
      const range = document.createRange()
      range.selectNodeContents(root)
      selection?.removeAllRanges()
      selection?.addRange(range)
      expect(selection?.toString()).toContain('alpha')
      ui.wipe()
      expect(document.getSelection()?.toString()).toBe('')
    })

    it('is safe to call twice and when nothing is shown', () => {
      ui.wipe()
      ui.wipe()
      expect(root.childElementCount).toBe(0)
    })

    it('the next screen works after a wipe', async () => {
      ui.wipe()
      const result = ui.showCreate({ label: 'My wallet' })
      button('wdkw-primary').click()
      await expect(result).resolves.toBe('confirm')
    })
  })

  describe('state screens', () => {
    it('showWorking replaces the screen', async () => {
      void ui.showConfirm(await confirmInput([transfer]))
      ui.showWorking({ step: 'open' })
      await flush()
      expect(root.querySelectorAll('.wdkw-screen')).toHaveLength(1)
      expect(root.querySelector('button')).toBeNull()
      expect(titleText()).toBe('Opening your wallet')
      expect(stateValue()).toBe('Confirm with your passkey')
    })

    it.each([
      ['create', 'Creating your wallet', 'Confirm with your passkey'],
      ['open', 'Opening your wallet', 'Confirm with your passkey'],
      ['send', 'Sending your transaction', 'This can take a moment'],
      ['sign', 'Signing your message', 'Confirm with your passkey'],
    ] as const)('showWorking %s', (step, title, detail) => {
      ui.showWorking({ step })
      expect([titleText(), stateValue()]).toEqual([title, detail])
    })

    it('showIdle clears the screen', () => {
      ui.showWorking({ step: 'create' })
      ui.showIdle()
      expect(root.childElementCount).toBe(0)
    })

    it('showIdle removes a phrase from the screen', () => {
      void ui.showPhrase({ words: WORDS, expiresInMs: 180_000 })
      ui.showIdle()
      expect(root.textContent).toBe('')
    })

    it('showUnsupported shows the title and the reason', () => {
      ui.showUnsupported('no-prf')
      expect(titleText()).toBe('Passkeys are not supported here')
      expect(stateValue()).toBe('no-prf')
    })

    it.each([
      ['created', 'Wallet created'],
      ['sent', 'Transaction sent'],
      ['confirmed', 'Transaction confirmed'],
      ['failed', 'Transaction failed'],
      ['timeout', 'Still waiting for confirmation'],
      ['signed', 'Message signed'],
    ] as const)('showResult %s has the title %s', (status, title) => {
      ui.showResult({ status })
      expect(titleText()).toBe(title)
      expect(stateValue()).toBeNull()
    })

    it('showResult shows the detail as text', () => {
      ui.showResult({ status: 'failed', detail: '<b>no</b>' })
      expect(stateValue()).toBe('<b>no</b>')
      expect(root.querySelector('b')).toBeNull()
    })

    it('showError uses the error class and renders text', () => {
      ui.showError({ kind: 'denied', text: '<i>bad</i>' })
      expect(root.querySelector('.wdkw-state.wdkw-error')).not.toBeNull()
      expect(titleText()).toBe('Something went wrong')
      expect(stateValue()).toBe('<i>bad</i>')
      expect(root.querySelector('i')).toBeNull()
    })
  })

  describe('appName', () => {
    it('shows the app name above the title of every screen, as text', async () => {
      const named = createDomSignerUi(root, { appName: '<b>Example</b> app' })
      const screens: (() => void)[] = [
        () => void named.showCreate({ label: 'w' }),
        () => void named.showRevealIntro(),
        () =>
          void named.showPhrase({ words: WORDS, expiresInMs: 1000 }),
        () => named.showWorking({ step: 'open' }),
        () => named.showResult({ status: 'sent' }),
        () => named.showError({ kind: 'generic' }),
      ]
      for (const show of screens) {
        show()
        expect(root.querySelector('.wdkw-screen > .wdkw-app')?.textContent).toBe(
          '<b>Example</b> app'
        )
        expect(root.querySelector('b')).toBeNull()
      }
      void named.showConfirm(await confirmInput([transfer]))
      expect(root.querySelector('.wdkw-app')?.textContent).toBe(
        '<b>Example</b> app'
      )
    })

    it('shows nothing extra without an app name', () => {
      ui.showResult({ status: 'sent' })
      expect(root.querySelector('.wdkw-app')).toBeNull()
    })
  })

  describe('CSP readiness', () => {
    it('no element has an inline style attribute or an inline handler', async () => {
      const confirm = await confirmInput([transfer, approve, redeem])
      const named = createDomSignerUi(root, { appName: 'Example' })
      const screens: (() => void)[] = [
        () => void named.showConfirm(confirm),
        () => void named.showCreate({ label: 'My wallet' }),
        () => void named.showRevealIntro(),
        () => void named.showPhrase({ words: WORDS, expiresInMs: 180_000 }),
        () => named.showWorking({ step: 'sign' }),
        () => named.showResult({ status: 'signed' }),
        () => named.showError({ kind: 'denied', text: 'bad' }),
        () => named.showUnsupported('no-prf'),
      ]
      for (const show of screens) {
        show()
        expect(root.querySelectorAll('[style]')).toHaveLength(0)
        for (const element of root.querySelectorAll('*')) {
          for (const name of element.getAttributeNames()) {
            expect(name.startsWith('on')).toBe(false)
          }
        }
        expect(root.querySelector('script')).toBeNull()
      }
    })
  })
})

const buttonLabels = (): string[] =>
  [...root.querySelectorAll('button')].map((node) => node.textContent ?? '')

const makeUi = (locale?: ResolvedLocale): SignerUi => {
  const made = createDomSignerUi(root)
  if (locale !== undefined) made.setLocale(locale)
  return made
}

type Expected = {
  confirmTitle: string
  confirmButton: string
  createTitle: string
  createButton: string
  cancel: string
  walletName: string
  unsupportedTitle: string
  working: Record<'create' | 'open' | 'send' | 'sign', [string, string]>
  results: Record<
    'created' | 'sent' | 'confirmed' | 'failed' | 'timeout' | 'signed',
    string
  >
  errorTitle: string
  errors: Record<
    | 'generic'
    | 'wrong-wallet'
    | 'unsupported'
    | 'session-expired'
    | 'no-backup'
    | 'denied'
    | 'misconfigured',
    string
  >
  revealTitle: string
  revealButton: string
  phraseTitle: string
  doneButton: string
  expires: string
}

const EXPECTED: Record<Locale, Expected> = {
  en: {
    confirmTitle: 'Confirm transaction',
    confirmButton: 'Confirm with passkey',
    createTitle: 'Create your wallet',
    createButton: 'Create with passkey',
    cancel: 'Cancel',
    walletName: 'Wallet name',
    unsupportedTitle: 'Passkeys are not supported here',
    working: {
      create: ['Creating your wallet', 'Confirm with your passkey'],
      open: ['Opening your wallet', 'Confirm with your passkey'],
      send: ['Sending your transaction', 'This can take a moment'],
      sign: ['Signing your message', 'Confirm with your passkey'],
    },
    results: {
      created: 'Wallet created',
      sent: 'Transaction sent',
      confirmed: 'Transaction confirmed',
      failed: 'Transaction failed',
      timeout: 'Still waiting for confirmation',
      signed: 'Message signed',
    },
    errorTitle: 'Something went wrong',
    errors: {
      generic: 'Something went wrong. Try again.',
      'wrong-wallet': 'This passkey does not open this wallet.',
      unsupported: 'This browser cannot protect a wallet with a passkey.',
      'session-expired': 'Your session expired. Sign in again.',
      'no-backup': 'We could not find a backup of this wallet.',
      denied: 'This transaction is not allowed.',
      misconfigured: 'This signer is not configured correctly. Try again later.',
    },
    revealTitle: 'Show your recovery phrase',
    revealButton: 'Show recovery phrase',
    phraseTitle: 'Your recovery phrase',
    doneButton: 'I wrote them down',
    expires: 'This screen closes in 3 minutes',
  },
  es: {
    confirmTitle: 'Confirma la transacción',
    confirmButton: 'Confirmar con passkey',
    createTitle: 'Crea tu billetera',
    createButton: 'Crear con passkey',
    cancel: 'Cancelar',
    walletName: 'Nombre de la billetera',
    unsupportedTitle: 'No se pueden usar passkeys aquí',
    working: {
      create: ['Creando tu billetera', 'Confirma con tu passkey'],
      open: ['Abriendo tu billetera', 'Confirma con tu passkey'],
      send: ['Enviando tu transacción', 'Esto puede tardar un momento'],
      sign: ['Firmando tu mensaje', 'Confirma con tu passkey'],
    },
    results: {
      created: 'Billetera creada',
      sent: 'Transacción enviada',
      confirmed: 'Transacción confirmada',
      failed: 'La transacción falló',
      timeout: 'Seguimos esperando la confirmación',
      signed: 'Mensaje firmado',
    },
    errorTitle: 'Algo salió mal',
    errors: {
      generic: 'Algo salió mal. Inténtalo de nuevo.',
      'wrong-wallet': 'Esta passkey no abre esta billetera.',
      unsupported:
        'Este navegador no puede proteger una billetera con una passkey.',
      'session-expired': 'Tu sesión expiró. Inicia sesión de nuevo.',
      'no-backup': 'No encontramos un respaldo de esta billetera.',
      denied: 'Esta transacción no está permitida.',
      misconfigured:
        'Este firmador no está configurado correctamente. Inténtalo más tarde.',
    },
    revealTitle: 'Muestra tu frase de recuperación',
    revealButton: 'Mostrar frase de recuperación',
    phraseTitle: 'Tu frase de recuperación',
    doneButton: 'Ya las anoté',
    expires: 'Esta pantalla se cierra en 3 minutos',
  },
  pt: {
    confirmTitle: 'Confirme a transação',
    confirmButton: 'Confirmar com passkey',
    createTitle: 'Crie sua carteira',
    createButton: 'Criar com passkey',
    cancel: 'Cancelar',
    walletName: 'Nome da carteira',
    unsupportedTitle: 'Não é possível usar passkeys aqui',
    working: {
      create: ['Criando sua carteira', 'Confirme com sua passkey'],
      open: ['Abrindo sua carteira', 'Confirme com sua passkey'],
      send: ['Enviando sua transação', 'Isso pode levar um momento'],
      sign: ['Assinando sua mensagem', 'Confirme com sua passkey'],
    },
    results: {
      created: 'Carteira criada',
      sent: 'Transação enviada',
      confirmed: 'Transação confirmada',
      failed: 'A transação falhou',
      timeout: 'Ainda aguardando a confirmação',
      signed: 'Mensagem assinada',
    },
    errorTitle: 'Algo deu errado',
    errors: {
      generic: 'Algo deu errado. Tente novamente.',
      'wrong-wallet': 'Esta passkey não abre esta carteira.',
      unsupported:
        'Este navegador não consegue proteger uma carteira com uma passkey.',
      'session-expired': 'Sua sessão expirou. Entre novamente.',
      'no-backup': 'Não encontramos um backup desta carteira.',
      denied: 'Esta transação não é permitida.',
      misconfigured:
        'Este assinador não está configurado corretamente. Tente novamente mais tarde.',
    },
    revealTitle: 'Mostre sua frase de recuperação',
    revealButton: 'Mostrar frase de recuperação',
    phraseTitle: 'Sua frase de recuperação',
    doneButton: 'Já anotei',
    expires: 'Esta tela fecha em 3 minutos',
  },
}

describe.each(['en', 'es', 'pt'] as const)('screens in %s', (language) => {
  const expected = EXPECTED[language]
  const locale = MARKET[language]

  it('renders the confirm screen', async () => {
    const local = makeUi(locale)
    void local.showConfirm(await confirmInput([transfer], { locale }))
    expect(titleText()).toBe(expected.confirmTitle)
    expect(buttonLabels()).toEqual([expected.confirmButton, expected.cancel])
  })

  it('renders the create screen', () => {
    makeUi(locale).showCreate({ label: 'My wallet' }).catch(() => {})
    expect(titleText()).toBe(expected.createTitle)
    expect(buttonLabels()).toEqual([expected.createButton, expected.cancel])
    expect(pairsOf(groups()[0] as Element).map(([label]) => label)).toEqual([
      expected.walletName,
    ])
  })

  it.each(['create', 'open', 'send', 'sign'] as const)(
    'renders the working step %s',
    (step) => {
      makeUi(locale).showWorking({ step })
      expect([titleText(), stateValue()]).toEqual(expected.working[step])
    }
  )

  it.each([
    'created',
    'sent',
    'confirmed',
    'failed',
    'timeout',
    'signed',
  ] as const)('renders the result %s', (status) => {
    makeUi(locale).showResult({ status })
    expect(titleText()).toBe(expected.results[status])
  })

  it.each([
    'generic',
    'wrong-wallet',
    'unsupported',
    'session-expired',
    'no-backup',
    'denied',
    'misconfigured',
  ] as const)('renders the error kind %s', (kind) => {
    makeUi(locale).showError({ kind })
    expect(root.querySelector('.wdkw-state.wdkw-error')).not.toBeNull()
    expect(titleText()).toBe(expected.errorTitle)
    expect(stateValue()).toBe(expected.errors[kind])
  })

  it('shows the given text for denied and misconfigured', () => {
    const local = makeUi(locale)
    local.showError({ kind: 'denied', text: 'text from the app' })
    expect(stateValue()).toBe('text from the app')
    local.showError({ kind: 'misconfigured', text: 'other app text' })
    expect(stateValue()).toBe('other app text')
  })

  it.each([
    'generic',
    'wrong-wallet',
    'unsupported',
    'session-expired',
    'no-backup',
  ] as const)('ignores a text sent with the kind %s', (kind) => {
    makeUi(locale).showError({ kind, text: 'host supplied' })
    expect(stateValue()).toBe(expected.errors[kind])
  })

  it('renders the unsupported title with the given reason', () => {
    makeUi(locale).showUnsupported('already localized')
    expect(titleText()).toBe(expected.unsupportedTitle)
    expect(stateValue()).toBe('already localized')
  })

  it('renders the reveal intro and the phrase screens', () => {
    const local = makeUi(locale)
    void local.showRevealIntro()
    expect(titleText()).toBe(expected.revealTitle)
    expect(buttonLabels()).toEqual([expected.revealButton, expected.cancel])
    void local.showPhrase({ words: WORDS, expiresInMs: 180_000 })
    expect(titleText()).toBe(expected.phraseTitle)
    expect(buttonLabels()).toEqual([expected.doneButton])
    expect(
      [...root.querySelectorAll('p.wdkw-value')].map((n) => n.textContent)
    ).toContain(expected.expires)
  })
})

describe('language selection', () => {
  const PT = MARKET.pt
  const ES = MARKET.es

  it('defaults to English', () => {
    makeUi().showResult({ status: 'created' })
    expect(titleText()).toBe('Wallet created')
  })

  it.each([
    { language: 'fr', tag: 'fr' },
    { language: 'es', tag: 'es_MX' },
    { language: 'es', tag: '' },
  ])('falls back to English for the invalid locale %j', (value) => {
    makeUi(value as unknown as ResolvedLocale).showResult({
      status: 'created',
    })
    expect(titleText()).toBe('Wallet created')
  })

  it('setLocale changes the next screen and not the one on screen', () => {
    const local = makeUi(EN)
    local.showResult({ status: 'created' })
    local.setLocale(PT)
    expect(titleText()).toBe('Wallet created')
    local.showResult({ status: 'created' })
    expect(titleText()).toBe('Carteira criada')
  })

  it('setLocale does not change a prompt that is already shown', async () => {
    const local = makeUi(EN)
    const pending = local.showConfirm(await confirmInput([transfer]))
    local.setLocale(ES)
    expect(titleText()).toBe('Confirm transaction')
    button('wdkw-primary').click()
    await pending
    void local.showConfirm(await confirmInput([transfer], { locale: ES }))
    expect(titleText()).toBe('Confirma la transacción')
    expect(buttonLabels()).toEqual(['Confirmar con passkey', 'Cancelar'])
  })

  it('takes the language from the tag, so the two cannot disagree', () => {
    const local = makeUi(EN)
    local.setLocale({ language: 'en', tag: 'pt-BR' })
    local.showResult({ status: 'created' })
    expect(titleText()).toBe('Carteira criada')
  })

  it('the phrase expiry follows the tag for the number', () => {
    const local = makeUi({ language: 'es', tag: 'es-AR' })
    void local.showPhrase({ words: WORDS, expiresInMs: 60_000 * 1500 })
    expect(
      [...root.querySelectorAll('p.wdkw-value')].map((n) => n.textContent)
    ).toContain('Esta pantalla se cierra en 1.500 minutos')
  })
})

describe('amounts in the confirm screen', () => {
  const tokenAsset: AssetDisplay = { address: TKN, symbol: 'Tkn', decimals: 6 }
  const big: DecodedCall = { ...transfer, amount: 1234500000n }

  const operationTitles = async (
    locale: ResolvedLocale,
    calls: readonly DecodedCall[]
  ): Promise<(string | undefined)[]> => {
    const input = await confirmInput(calls, { asset: tokenAsset, locale })
    void makeUi(locale).showConfirm(input)
    return groups()
      .slice(1)
      .map((group) => pairsOf(group)[0]?.[1])
  }

  it.each([
    [{ language: 'es', tag: 'es-MX' }, 'Enviar 1,234.5 Tkn'],
    [{ language: 'es', tag: 'es-AR' }, 'Enviar 1.234,5 Tkn'],
  ] as [ResolvedLocale, string][])(
    'shows the amount for %j as %s',
    async (locale, expected) => {
      expect(await operationTitles(locale, [big])).toEqual([expected])
    }
  )

  it.each([
    [{ language: 'en', tag: 'en-US' }, '1,000'],
    [{ language: 'es', tag: 'es-AR' }, '1.000'],
  ] as [ResolvedLocale, string][])(
    'formats the call count with the tag %j',
    async (locale, expected) => {
      const input = await confirmInput(
        Array.from({ length: 1000 }, () => transfer),
        { locale }
      )
      void makeUi(locale).showConfirm(input)
      const [summary] = groups()
      expect(pairsOf(summary as Element)[3]?.[1]).toBe(expected)
    }
  )
})

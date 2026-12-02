import { parseLocale } from '../../protocol/index.js'
import type { SignerUi } from '../ui-port.js'
import { MESSAGES } from './messages.js'

type Choice = 'confirm' | 'cancel'

const SCREEN_FAILED = 'confirmation screen failed'
const PHRASE_FAILED = 'recovery phrase screen failed'

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

function row(doc: Document, label: string, value: string): HTMLElement {
  const container = el(doc, 'div', 'wdkw-row')
  container.append(
    el(doc, 'span', 'wdkw-label', label),
    el(
      doc,
      'span',
      ADDRESS.test(value) ? 'wdkw-value wdkw-mono' : 'wdkw-value',
      value
    )
  )
  return container
}

function titleRow(doc: Document, title: string): HTMLElement {
  const container = el(doc, 'div', 'wdkw-row')
  container.append(el(doc, 'span', 'wdkw-value', title))
  return container
}

function button(
  doc: Document,
  className: 'wdkw-primary' | 'wdkw-secondary',
  text: string
): HTMLButtonElement {
  const node = el(doc, 'button', className, text)
  node.type = 'button'
  return node
}

function stateScreen(
  doc: Document,
  title: string,
  detail?: string,
  error = false
) {
  const screen = el(
    doc,
    'div',
    error ? 'wdkw-screen wdkw-state wdkw-error' : 'wdkw-screen wdkw-state'
  )
  screen.append(el(doc, 'h1', 'wdkw-title', title))
  if (detail !== undefined) screen.append(el(doc, 'p', 'wdkw-value', detail))
  return screen
}

// The native click of a held key must never confirm: Enter is handled here
// and only a fresh, trusted press counts.
function onTrustedEnter(node: HTMLElement, action: () => void): void {
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (event.repeat || event.isTrusted === false) return
    action()
  })
}

// Whole minutes, rounded up, never below one.
function minutesOf(ms: number): bigint {
  if (!Number.isFinite(ms) || ms <= 60_000) return 1n
  return BigInt(Math.ceil(ms / 60_000))
}

export function createDomSignerUi(
  root: HTMLElement,
  options: { appName?: string } = {}
): SignerUi {
  const doc = root.ownerDocument
  root.setAttribute('aria-live', 'polite')
  const { appName } = options
  let cancelPending: (() => void) | null = null
  let locale = parseLocale(undefined)

  function present(screen: HTMLElement): void {
    cancelPending?.()
    if (appName) screen.prepend(el(doc, 'p', 'wdkw-app', appName))
    root.replaceChildren(screen)
  }

  function prompt(
    screen: HTMLElement,
    primary: HTMLButtonElement,
    secondary: HTMLButtonElement
  ): Promise<Choice> {
    present(screen)
    return new Promise<Choice>((resolve) => {
      let settled = false

      const settle = (choice: Choice): void => {
        if (settled) return
        settled = true
        doc.removeEventListener('keydown', onDocumentKey)
        cancelPending = null
        resolve(choice)
      }
      const onDocumentKey = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        settle('cancel')
      }

      primary.addEventListener('click', () => settle('confirm'))
      onTrustedEnter(primary, () => settle('confirm'))
      secondary.addEventListener('click', () => settle('cancel'))
      doc.addEventListener('keydown', onDocumentKey)
      cancelPending = () => settle('cancel')
      primary.focus()
    })
  }

  function buildPrompt(
    build: () => {
      screen: HTMLElement
      primary: HTMLButtonElement
      secondary: HTMLButtonElement
    }
  ): Promise<Choice> {
    try {
      const { screen, primary, secondary } = build()
      return prompt(screen, primary, secondary)
    } catch {
      return Promise.reject(new Error(SCREEN_FAILED))
    }
  }

  function actions(
    primary: HTMLButtonElement,
    secondary?: HTMLButtonElement
  ): HTMLElement {
    const container = el(doc, 'div', 'wdkw-actions')
    container.append(primary)
    if (secondary) container.append(secondary)
    return container
  }

  function clearSelection(): void {
    doc.getSelection()?.removeAllRanges()
  }

  return {
    setLocale(next) {
      locale = parseLocale(next.tag)
    },

    showIdle() {
      cancelPending?.()
      cancelPending = null
      root.replaceChildren()
    },

    showUnsupported(reason) {
      present(
        stateScreen(doc, MESSAGES[locale.language].unsupportedTitle, reason)
      )
    },

    showCreate({ label }) {
      const m = MESSAGES[locale.language]
      return buildPrompt(() => {
        const screen = el(doc, 'div', 'wdkw-screen')
        const rows = el(doc, 'div', 'wdkw-rows')
        rows.append(row(doc, m.walletName, label))
        const primary = button(doc, 'wdkw-primary', m.createButton)
        const secondary = button(doc, 'wdkw-secondary', m.cancel)
        screen.append(
          el(doc, 'h1', 'wdkw-title', m.createTitle),
          rows,
          actions(primary, secondary)
        )
        return { screen, primary, secondary }
      })
    },

    showConfirm({ view }) {
      const m = MESSAGES[locale.language]
      return buildPrompt(() => {
        const screen = el(doc, 'div', 'wdkw-screen')
        screen.append(el(doc, 'h1', 'wdkw-title', view.title))
        if (view.rows.length > 0) {
          const summary = el(doc, 'div', 'wdkw-rows')
          for (const item of view.rows) {
            summary.append(row(doc, item.label, item.value))
          }
          screen.append(summary)
        }

        for (const operation of view.operations) {
          const group = el(doc, 'div', 'wdkw-rows')
          group.append(titleRow(doc, operation.title))
          for (const detail of operation.rows) {
            group.append(row(doc, detail.label, detail.value))
          }
          screen.append(group)
        }

        const primary = button(doc, 'wdkw-primary', m.confirmButton)
        const secondary = button(doc, 'wdkw-secondary', m.cancel)
        screen.append(actions(primary, secondary))
        return { screen, primary, secondary }
      })
    },

    showWorking({ step }) {
      const { title, detail } = MESSAGES[locale.language].working[step]
      present(stateScreen(doc, title, detail))
    },

    showResult({ status, detail }) {
      present(
        stateScreen(doc, MESSAGES[locale.language].results[status], detail)
      )
    },

    showError({ kind, text }) {
      const m = MESSAGES[locale.language]
      const shown =
        (kind === 'denied' || kind === 'misconfigured') && text
          ? text
          : m.errors[kind]
      present(stateScreen(doc, m.errorTitle, shown, true))
    },

    showRevealIntro() {
      const m = MESSAGES[locale.language]
      return buildPrompt(() => {
        const screen = el(doc, 'div', 'wdkw-screen')
        const primary = button(doc, 'wdkw-primary', m.revealButton)
        const secondary = button(doc, 'wdkw-secondary', m.cancel)
        screen.append(
          el(doc, 'h1', 'wdkw-title', m.revealTitle),
          el(doc, 'p', 'wdkw-value', m.revealWarning),
          actions(primary, secondary)
        )
        return { screen, primary, secondary }
      })
    },

    showPhrase({ words, expiresInMs }) {
      const m = MESSAGES[locale.language]
      let screen: HTMLElement
      let done: HTMLButtonElement
      try {
        if (words.length === 0) throw new Error(PHRASE_FAILED)
        screen = el(doc, 'div', 'wdkw-screen')
        const list = el(doc, 'ol', 'wdkw-words')
        words.forEach((word, index) => {
          const item = el(doc, 'li', 'wdkw-item')
          item.append(
            el(doc, 'span', 'wdkw-index', String(index + 1)),
            el(doc, 'span', 'wdkw-word', word)
          )
          list.append(item)
        })
        done = button(doc, 'wdkw-primary', m.doneButton)
        screen.append(
          el(doc, 'h1', 'wdkw-title', m.phraseTitle),
          el(doc, 'p', 'wdkw-value', m.phraseWarning),
          list,
          el(
            doc,
            'p',
            'wdkw-value',
            m.phraseExpires(minutesOf(expiresInMs), locale.tag)
          ),
          actions(done)
        )
      } catch {
        return Promise.reject(new Error(PHRASE_FAILED))
      }
      present(screen)
      // No Escape and no cancel: the phrase leaves the screen on "done", on
      // wipe() or when another screen replaces it, and a wiped phrase never
      // settles, so nothing waits on words that are gone.
      return new Promise<'done'>((resolve) => {
        const shown = done
        shown.addEventListener('click', () => resolve('done'))
        onTrustedEnter(shown, () => resolve('done'))
        shown.focus()
      })
    },

    wipe() {
      cancelPending?.()
      cancelPending = null
      root.replaceChildren()
      clearSelection()
      const active = doc.activeElement
      if (active instanceof HTMLElement) active.blur()
    },
  }
}

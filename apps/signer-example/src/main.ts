// The example signer: the page the host site embeds. It wires the runtime from `@spaceuy/wdk-web-core`
// to this app's settings, rules and screens. The seed is random, stored only encrypted with the
// user's passkey, and opened in this page's memory for one action at a time.
import './styles.css'
import { Buffer } from 'buffer'
import { createHttpBackupProvider, fromBackend } from '@spaceuy/wdk-backup-http'
import type { SignerToHost } from '@spaceuy/wdk-web-core'
import {
  createDomSignerUi,
  cached,
  fromRequest,
  generateMnemonic,
  predictSafeAddress,
  startSignerRuntime,
  waitForUserOperation,
  withOwner,
  withSafeAccount,
  type SeedSource,
  type SignerRuntimeDeps,
} from '@spaceuy/wdk-web-core/signer'
import {
  createIndexedDbSeedStore,
  createPasskey,
  detectPasskeySupport,
  getPrfOutput,
} from '@spaceuy/wdk-web-passkey'
import { loadConfig, type SignerConfig } from './config'
import { examplePolicies } from './policy'

// bip39 inside WDK expects Node's global Buffer.
;(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer

type Target = NonNullable<SignerRuntimeDeps['target']>

// Safari won't create a passkey inside a cross-origin iframe, so creation runs in a top-level
// popup the host opens with `?mode=create`. Then the host is `window.opener`, not the parent.
function pickTarget(): { mode: SignerRuntimeDeps['mode']; target: Target | null } {
  const opener = window.opener as Target | null
  if (new URLSearchParams(window.location.search).get('mode') === 'create' && opener) {
    return { mode: 'create-popup', target: opener }
  }
  return { mode: 'iframe', target: window.parent !== window ? window.parent : null }
}

// Without a settings file the signer must not run (a wrong namespace would lock users out of their
// seeds). Say so on the page, and tell the host so it stops waiting.
function reportMisconfigured(root: HTMLElement, target: Target | null, hostOrigin: string, error: unknown): void {
  const text = error instanceof Error ? error.message : 'This signer is not configured correctly.'
  const title = document.createElement('h1')
  title.className = 'wdkw-title'
  title.textContent = 'This signer is not configured'
  const detail = document.createElement('p')
  detail.className = 'wdkw-value'
  detail.textContent = text
  root.replaceChildren(title, detail)
  if (target === null) return
  const message: SignerToHost = {
    v: 1,
    type: 'ready',
    supported: false,
    reason: 'misconfigured',
    chainId: 0,
    canExecute: false,
  }
  try {
    target.postMessage(message, hostOrigin)
  } catch {
    // The host window may be gone; there is nobody to tell.
  }
}

// With a backup url, seeds come from the backup and are cached on this device; without one, the
// host sends the encrypted seed with each request.
function seedSourceFor(config: SignerConfig): SeedSource {
  if (config.backupUrl === null) return fromRequest()
  const backend = fromBackend(createHttpBackupProvider({ url: config.backupUrl }))
  return cached(backend, createIndexedDbSeedStore())
}

function start(root: HTMLElement): void {
  const { mode, target } = pickTarget()
  let config: SignerConfig
  try {
    config = loadConfig()
  } catch (error) {
    // The host origin may be the very setting that is wrong; fall back to the default only for this message.
    const hostOrigin = import.meta.env.VITE_HOST_ORIGIN?.trim() || 'http://localhost:5173'
    reportMisconfigured(root, target, hostOrigin, error)
    return
  }
  document.title = config.appName
  try {
    startSignerRuntime({
      hostOrigin: config.hostOrigin,
      rpId: window.location.hostname,
      rpName: config.appName,
      seedFormat: config.seedFormat,
      network: config.network,
      chainId: config.chainId,
      policies: examplePolicies(config.asset),
      // The presenter needs an asset to name amounts; with none, writes are refused before it is used.
      asset: config.asset ?? { address: `0x${'0'.repeat(40)}`, symbol: 'TOKEN', decimals: 6 },
      seedSource: seedSourceFor(config),
      seedStore: createIndexedDbSeedStore(),
      ui: createDomSignerUi(root, { appName: config.appName }),
      mode,
      target,
      closeWindow: () => window.close(),
      passkey: { detect: detectPasskeySupport, create: createPasskey, getPrf: getPrfOutput },
      wallet: { generateMnemonic, withOwner, withSafeAccount, predictSafeAddress, waitForUserOperation },
    })
  } catch (error) {
    reportMisconfigured(root, target, config.hostOrigin, error)
  }
}

const root = document.getElementById('view')
if (root !== null) start(root)

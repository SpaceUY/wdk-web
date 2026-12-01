import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { headersFile, metaCsp, securityHeaders, type HeaderInput } from './build/security-headers'
import { seedLabels } from './signer/seed'

// iOS lets a native app use this domain's passkeys only if the domain lists the app in this file (and
// the app lists the domain back as webcredentials:<domain>). The dev server serves it; the build
// writes it to dist/signer/.well-known/.
function appleAppSiteAssociation(appIds: string[]): Plugin {
  const body = JSON.stringify({ webcredentials: { apps: appIds } })
  return {
    name: 'apple-app-site-association',
    configureServer(server) {
      server.middlewares.use('/.well-known/apple-app-site-association', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(body)
      })
    },
    generateBundle() {
      if (appIds.length === 0) return
      this.emitFile({ type: 'asset', fileName: '.well-known/apple-app-site-association', source: body })
    },
  }
}

// Build only: a strict Content-Security-Policy in the page, plus `_headers` for the host with the
// parts a <meta> tag can't carry (frame-ancestors). The dev server needs inline styles and a
// websocket for hot reload, so it runs without them; `vite preview` serves the real headers.
function securityHeadersPlugin(input: HeaderInput, hasAasa: boolean): Plugin {
  return {
    name: 'signer-security-headers',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: metaCsp(input) }, injectTo: 'head-prepend' },
    ],
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile(input, { appleAppSiteAssociation: hasAasa }) })
    },
  }
}

// The signer runs on its own origin so the host page can't read its memory.
// Polyfills WDK needs in a browser are listed here on purpose: each one is a spike finding.
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '')
  // A signer built without its namespace would lock users out of their seeds: fail the build.
  if (command === 'build') {
    if (!env.VITE_WDK_SEED_NAMESPACE?.trim()) {
      throw new Error('VITE_WDK_SEED_NAMESPACE is not set. Pick one per product (e.g. "acme-wdk") and never change it.')
    }
    seedLabels(env.VITE_WDK_SEED_NAMESPACE)
  }
  // e.g. https://my-signer.ngrok-free.app when tunneled (the passkey's rp id is that hostname).
  const signerOrigin = env.VITE_SIGNER_ORIGIN?.trim()
  const tunneled = Boolean(signerOrigin?.startsWith('https://'))
  // e.g. ABCDE12345.com.example.app (Apple Team ID + bundle id), comma-separated.
  const appIds = (env.APPLE_APP_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const headers: HeaderInput = {
    hostOrigin: env.VITE_HOST_ORIGIN?.trim() || 'http://localhost:5173',
    endpoints: [env.VITE_WDK_RPC_URL, env.VITE_WDK_BUNDLER_URL, env.VITE_WDK_PAYMASTER_URL].map((u) => u?.trim() ?? ''),
  }

  return {
    root: 'signer',
    envDir: '..',
    plugins: [appleAppSiteAssociation(appIds), securityHeadersPlugin(headers, appIds.length > 0)],
    server: {
      port: 5174,
      strictPort: true,
      allowedHosts: tunneled ? [new URL(signerOrigin!).hostname] : [],
      // Behind the tunnel the page is https on 443; point hot reload there instead of :5174.
      hmr: tunneled ? { clientPort: 443, protocol: 'wss' } : undefined,
    },
    // `pnpm preview:signer`: the built signer with the production headers, to test them locally.
    preview: { port: 5174, strictPort: true, headers: securityHeaders(headers) },
    resolve: {
      alias: {
        // wdk-safe-protocol-kit imports Node's `buffer`.
        buffer: 'buffer/',
        // wdk-wallet-evm only uses sodium_memzero; the browser build of sodium is not needed.
        'sodium-universal': fileURLToPath(new URL('./signer/shims/sodium-universal.ts', import.meta.url)),
      },
    },
    optimizeDeps: { exclude: ['sodium-universal'] },
    build: { outDir: '../dist/signer', emptyOutDir: true, target: 'es2022' },
  }
})

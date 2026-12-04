import { fileURLToPath } from 'node:url'
import { defaultClientConditions, loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
// Vite loads this file before any `source` condition applies, so a package import would need the
// workspace's `dist` to be built first. The relative path is the same module, `@space-uy/wdk-web-core/build`.
import { wdkSignerSecurity } from '../../packages/wdk-web-core/src/build/index'

// The signer runs on its own origin so the host page can't read its memory.
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), '')
  // The example runs without a .env file: the dev server uses the same demo namespace as the build
  // script. A real signer sets its own and never changes it; `loadConfig` refuses to run without one.
  if (command === 'serve' && !env.VITE_WDK_SEED_NAMESPACE?.trim()) process.env.VITE_WDK_SEED_NAMESPACE = 'example-wdk'
  // Every URL the page may call. `src/config.ts` is the source of truth for what they mean; the CSP
  // only needs the list.
  const endpoints = [
    env.VITE_WDK_RPC_URL,
    env.VITE_WDK_BUNDLER_URL,
    env.VITE_WDK_PAYMASTER_URL,
    env.VITE_WDK_BACKUP_URL,
  ].flatMap((url) => (url?.trim() ? [url.trim()] : []))
  const appleAppIds = (env.APPLE_APP_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  // e.g. https://my-signer.ngrok-free.app when tunneled (the passkey's rp id is that hostname).
  const signerOrigin = env.VITE_SIGNER_ORIGIN?.trim()
  const tunneled = Boolean(signerOrigin?.startsWith('https://'))
  const port = Number(process.env.SIGNER_PORT ?? 5174)

  return {
    plugins: wdkSignerSecurity({
      hostOrigin: env.VITE_HOST_ORIGIN?.trim() || 'http://localhost:5173',
      endpoints,
      appleAppIds,
    }),
    server: {
      port,
      strictPort: true,
      allowedHosts: tunneled ? [new URL(signerOrigin!).hostname] : [],
      // Behind the tunnel the page is https on 443; point hot reload there instead of the dev port.
      hmr: tunneled ? { clientPort: 443, protocol: 'wss' } : undefined,
    },
    // `pnpm preview`: the built signer with the production headers, to test them locally.
    preview: { port, strictPort: true },
    resolve: {
      // The workspace packages publish `dist`; their `source` entry lets the app build without them.
      conditions: ['source', ...defaultClientConditions],
      alias: {
        // wdk-safe-protocol-kit imports Node's `buffer`.
        buffer: 'buffer/',
        // wdk-wallet-evm only uses sodium_memzero; the browser build of sodium is not needed.
        'sodium-universal': fileURLToPath(new URL('./src/shims/sodium-universal.ts', import.meta.url)),
      },
    },
    test: { environment: 'jsdom', include: ['tests/**/*.test.ts'] },
    optimizeDeps: { exclude: ['sodium-universal'] },
    build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  }
})

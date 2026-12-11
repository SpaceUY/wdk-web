import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { conditions: ['source'] },
  // Vitest resolves imports through Vite's SSR environment, which ignores `resolve.conditions`.
  // Without this, @space-uy/wdk-web-passkey resolves to its dist once it is built, and a cache
  // from an earlier run makes the runtime tests fail to resolve it.
  ssr: { resolve: { conditions: ['source'] } },
  test:{ environment: 'jsdom', include: ['tests/**/*.test.ts'] },
})

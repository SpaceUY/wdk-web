import { defineConfig, devices } from '@playwright/test'

// Ports come from the shell so several checkouts can run at once. The mocked backend (RPC, bundler,
// paymaster) never listens: the fixtures answer its requests inside the browser. fixtures.ts derives
// the same three origins.
const SIGNER_PORT = Number(process.env.SIGNER_PORT ?? 5174)
const HOST_PORT = Number(process.env.HOST_PORT ?? 5173)
const BACKEND_ORIGIN = `http://localhost:${SIGNER_PORT + 2}`
const SIGNER_ORIGIN = `http://localhost:${SIGNER_PORT}`
const HOST_ORIGIN = `http://localhost:${HOST_PORT}`

// What the signer is built with. The asset and the entry point are the values the specs expect.
const signerEnv = {
  SIGNER_PORT: String(SIGNER_PORT),
  VITE_WDK_SEED_NAMESPACE: 'example-wdk',
  VITE_HOST_ORIGIN: HOST_ORIGIN,
  VITE_WDK_CHAIN_ID: '11155111',
  VITE_WDK_RPC_URL: `${BACKEND_ORIGIN}/rpc`,
  VITE_WDK_BUNDLER_URL: `${BACKEND_ORIGIN}/bundler`,
  VITE_WDK_PAYMASTER_URL: `${BACKEND_ORIGIN}/paymaster`,
  VITE_WDK_ENTRY_POINT_ADDRESS: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
  VITE_WDK_GAS_MODE: 'sponsored',
  VITE_WDK_ASSET_ADDRESS: '0x1111111111111111111111111111111111111111',
  VITE_WDK_ASSET_SYMBOL: 'TST',
  VITE_WDK_ASSET_DECIMALS: '6',
}

export default defineConfig({
  testDir: 'specs',
  outputDir: 'test-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: process.env.CI ? 1 : 2,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  webServer: [
    {
      // The built signer with the production headers: the specs, and the CSP spec above all, run
      // against what ships, not against the dev server.
      command: 'pnpm --filter signer-example build && pnpm --filter signer-example preview',
      cwd: '../..',
      url: SIGNER_ORIGIN,
      env: signerEnv,
      reuseExistingServer: false,
      timeout: 240_000,
    },
    {
      command: 'pnpm --filter host-example dev',
      cwd: '../..',
      url: HOST_ORIGIN,
      env: { HOST_PORT: String(HOST_PORT), VITE_SIGNER_ORIGIN: SIGNER_ORIGIN },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
})

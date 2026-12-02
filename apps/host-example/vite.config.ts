import { fileURLToPath } from 'node:url'
import { defaultClientConditions, defineConfig } from 'vite'

export default defineConfig({
  resolve: {
    // The workspace packages publish `dist`; their `source` entry lets the app run without building them.
    conditions: ['source', ...defaultClientConditions],
  },
  envDir: fileURLToPath(new URL('.', import.meta.url)),
  server: { port: Number(process.env.HOST_PORT ?? 5173), strictPort: true },
  preview: { port: Number(process.env.HOST_PORT ?? 5173), strictPort: true },
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
})

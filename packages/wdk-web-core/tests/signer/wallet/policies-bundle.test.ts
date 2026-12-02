// @vitest-environment node
import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { build, type Plugin, type Rollup } from 'vite'

const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const ENTRY = 'virtual:policies-entry'
const RESOLVED_ENTRY = `\0${ENTRY}`
const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
])

// Proves D11 does not apply: the `default` entry of wdk-policies bundles for the browser through
// Vite itself, with no Node built-in and no `bare` runtime pulled in.
describe('@tetherto/wdk-policies browser bundle', () => {
  it('builds with Vite for the browser without Node built-ins', async () => {
    const builtinImports: string[] = []
    const resolvedPolicies: string[] = []
    const bundledModules: string[] = []
    const warnings: string[] = []

    const probe: Plugin = {
      name: 'policies-bundle-probe',
      enforce: 'pre',
      resolveId(source, importer) {
        // Vite resolves a library entry against the root before plugins see it.
        if (source === ENTRY || source.endsWith(`/${ENTRY}`)) return RESOLVED_ENTRY
        if (NODE_BUILTINS.has(source)) builtinImports.push(`${source} <- ${importer}`)
        return null
      },
      load(id) {
        if (id !== RESOLVED_ENTRY) return null
        return [
          "import WdkPolicies, { PolicyViolationError } from '@tetherto/wdk-policies'",
          'export function governed() {',
          '  const policies = new WdkPolicies()',
          "  policies.register({ id: 'deny', name: 'deny', scope: 'project', rules: [",
          "    { name: 'deny-send', operation: 'sendTransaction', action: 'DENY', conditions: [] },",
          '  ] })',
          '  return { policies, PolicyViolationError }',
          '}',
        ].join('\n')
      },
      moduleParsed(info) {
        bundledModules.push(info.id)
        if (info.id.includes('/@tetherto/wdk-policies/')) resolvedPolicies.push(info.id)
      },
    }

    const result = await build({
      configFile: false,
      root: PACKAGE_ROOT,
      logLevel: 'silent',
      plugins: [probe],
      build: {
        write: false,
        minify: false,
        lib: { entry: ENTRY, formats: ['es'], fileName: 'policies' },
        rollupOptions: {
          onwarn(warning) {
            warnings.push(warning.message)
          },
        },
      },
    })

    const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[]
    const code = outputs
      .flatMap((output) => output.output)
      .map((chunk) => (chunk.type === 'chunk' ? chunk.code : ''))
      .join('\n')

    expect(builtinImports).toEqual([])
    expect(warnings.filter((message) => /externalized|browser compatibility|node:/i.test(message))).toEqual([])
    // No `bare-*` runtime package may enter the browser bundle, whoever imports it.
    expect(bundledModules.length).toBeGreaterThan(50)
    expect(bundledModules.filter((id) => /node_modules\/(\.pnpm\/)?bare-/.test(id))).toEqual([])
    expect(code).not.toContain('__vite-browser-external')
    expect(code).not.toContain('bare-node-runtime')
    expect(code).toContain('PolicyViolationError')
    // The browser build takes the `default` export condition, not `bare`.
    expect(resolvedPolicies.some((id) => id.endsWith('/@tetherto/wdk-policies/index.js'))).toBe(true)
    expect(resolvedPolicies.some((id) => id.endsWith('/@tetherto/wdk-policies/bare.js'))).toBe(false)
  }, 60_000)
})

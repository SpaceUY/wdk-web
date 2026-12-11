// @vitest-environment node
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const require = createRequire(import.meta.url)

// Static imports and re-exports, side-effect imports and dynamic imports.
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g

function specifiers(source: string): string[] {
  return [...source.matchAll(SPECIFIER)].map((match) => match[2] as string)
}

// Follows every import from the entry and returns what it reached, plus every
// specifier that is not a relative path inside the allowed folders.
function walk(entry: string, root: string, allowed: string[]) {
  const reached = new Set<string>()
  const violations: string[] = []
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop() as string
    if (reached.has(file)) continue
    reached.add(file)
    for (const specifier of specifiers(readFileSync(file, 'utf8'))) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
        violations.push(`${relative(root, file)} imports ${specifier}`)
        continue
      }
      const target = resolve(dirname(file), specifier)
      const inside = allowed.some((folder) =>
        target.startsWith(join(root, folder) + sep)
      )
      if (!inside) {
        violations.push(`${relative(root, file)} imports ${relative(root, target)}`)
        continue
      }
      queue.push(target)
    }
  }
  return {
    reached: [...reached].map((file) => relative(root, file)).sort(),
    violations,
  }
}

describe('host SDK entry', () => {
  let outDir = ''

  beforeAll(() => {
    // The real build config, written to a scratch folder so the test does not
    // depend on (or clobber) a previous `build`. `--noCheck` because the build
    // config resolves the other packages from their `dist`, which a fresh clone
    // does not have yet; `pnpm typecheck` checks the types.
    outDir = mkdtempSync(join(tmpdir(), 'wdk-web-core-dist-'))
    execFileSync(
      process.execPath,
      [
        require.resolve('typescript/bin/tsc'),
        '-p',
        join(packageRoot, 'tsconfig.build.json'),
        '--outDir',
        outDir,
        '--noCheck',
      ],
      { cwd: packageRoot, stdio: 'pipe' }
    )
  }, 120_000)

  afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true })
  })

  it('built dist/index.js imports nothing outside dist/client and dist/protocol', () => {
    const { reached, violations } = walk(join(outDir, 'index.js'), outDir, [
      'client',
      'protocol',
    ])
    expect(violations).toEqual([])
    expect(reached).toContain('index.js')
    expect(reached).toContain(join('client', 'index.js'))
    expect(reached).toContain(join('client', 'client.js'))
    expect(reached).toContain(join('protocol', 'index.js'))
  })

  it('the walker reports a bare import and an import outside the allowed folders', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'wdk-web-core-walk-'))
    try {
      writeFileSync(
        join(scratch, 'index.js'),
        "export { a } from './client/a.js'\nimport './signer/b.js'\n"
      )
      mkdirSync(join(scratch, 'client'))
      mkdirSync(join(scratch, 'signer'))
      writeFileSync(
        join(scratch, 'client', 'a.js'),
        "import { Buffer } from 'buffer'\nexport const a = () => import('../signer/b.js')\n"
      )
      writeFileSync(join(scratch, 'signer', 'b.js'), 'export {}\n')
      const { violations } = walk(join(scratch, 'index.js'), scratch, [
        'client',
        'protocol',
      ])
      expect(violations.sort()).toEqual(
        [
          'client/a.js imports buffer',
          'client/a.js imports signer/b.js',
          'index.js imports signer/b.js',
        ].map((line) => line.replaceAll('/', sep))
      )
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})

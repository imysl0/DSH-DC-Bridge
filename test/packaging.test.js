import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const packaging = await readFile(new URL('../scripts/package-offline.mjs', import.meta.url), 'utf8')

test('offline bundles prune TypeScript and the type-only packages installed for it', () => {
  assert.match(packaging, /const typeOnlyModules = \['typescript', '@types', 'undici-types'\]/)
  assert.match(
    packaging,
    /for \(const name of typeOnlyModules\) \{[\s\S]{0,250}rmSync\(join\(inner, 'node_modules', name\), \{ recursive: true, force: true \}\)/,
  )
  assert.match(packaging, /if \(existsSync\(join\(inner, 'node_modules', name\)\)\) throw new Error/)
})

test('offline bundles drop npm’s hidden lockfile after pruning packages', () => {
  assert.match(
    packaging,
    /rmSync\(join\(inner, 'node_modules', '\.package-lock\.json'\), \{ force: true \}\)/,
  )
})

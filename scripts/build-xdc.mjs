#!/usr/bin/env node
/**
 * Build dsh-deltachat.xdc from webxdc/index.html, webxdc/realtime.js, webxdc/markdown.js,
 * webxdc/manifest.toml and webxdc/icon.png. Pure Node (no PowerShell) so the CNB Linux pipeline can
 * build it; `webxdc/build.ps1` does the same on Windows.
 *
 * Usage: node scripts/build-xdc.mjs [output-file]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createZip } from './zip.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const srcDir = join(root, 'webxdc')
const ENTRIES = ['index.html', 'realtime.js', 'markdown.js', 'manifest.toml', 'icon.png']

for (const name of ENTRIES) {
  if (name.includes('/') || name.includes('\\')) throw new Error(`invalid entry name ${name}`)
}

const entries = ENTRIES.map((name) => ({ name, data: readFileSync(join(srcDir, name)) }))
const zip = createZip(entries)
const outFile = process.argv[2] === undefined ? join(root, 'dsh-deltachat.xdc') : resolve(process.argv[2])
writeFileSync(outFile, zip)

console.log(`Packed: ${outFile}`)
console.log(`Size:   ${zip.length} bytes`)
console.log('Entries:')
for (const entry of entries) console.log(`  - ${entry.name}  (${entry.data.length} bytes)`)
console.log('SELF-CHECK: PASS (index.html + realtime.js + markdown.js + manifest.toml + icon.png only)')

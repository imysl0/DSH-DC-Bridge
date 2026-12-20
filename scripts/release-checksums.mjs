#!/usr/bin/env node
/** Write dist/SHA256SUMS.txt for every release asset built in dist/. */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const distDir = join(root, 'dist')
const names = readdirSync(distDir).filter((name) => /\.(zip|xdc)$/u.test(name)).sort()
if (names.length === 0) throw new Error('dist/ has no release assets')
const lines = names.map((name) => `${createHash('sha256').update(readFileSync(join(distDir, name))).digest('hex')}  ${name}`)
writeFileSync(join(distDir, 'SHA256SUMS.txt'), lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))

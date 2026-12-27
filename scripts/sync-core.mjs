#!/usr/bin/env node
/**
 * Verify the vendored Delta Chat core and install it over the npm binary.
 *
 *   node scripts/sync-core.mjs           # verify, then install into node_modules
 *   node scripts/sync-core.mjs --check   # verify only (CI before packaging)
 *   node scripts/sync-core.mjs --download# fetch missing files from the release
 *
 * The core is a self-hosted build (see vendor/deltachat-core/manifest.json)
 * that restores unencrypted chats, so it cannot come from npm. Binaries live
 * in vendor/deltachat-core/<platform>/ and are pinned by size and SHA-256.
 */
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const vendorDir = join(root, 'vendor', 'deltachat-core')
const manifest = JSON.parse(readFileSync(join(vendorDir, 'manifest.json'), 'utf8'))

const args = new Set(process.argv.slice(2))
const checkOnly = args.has('--check')
const allowDownload = args.has('--download')

/** npm platform package directory and binary file for one target. */
const NPM_DIRS = {
  'win32-x64': 'stdio-rpc-server-win32-x64',
  'linux-x64': 'stdio-rpc-server-linux-x64',
}

/** @returns the vendored binary path of one platform. */
function vendorBinary(target) {
  return join(vendorDir, target, manifest.platforms[target].binary)
}

/** @returns lowercase hex SHA-256 of a file. */
function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** @returns true when the file matches the manifest size and digest. */
function verify(target) {
  const entry = manifest.platforms[target]
  const path = vendorBinary(target)
  if (!existsSync(path)) {
    console.error(`missing ${path}`)
    return false
  }
  const size = statSync(path).size
  if (size !== entry.size) {
    console.error(`${target}: size ${size} != ${entry.size}`)
    return false
  }
  const digest = sha256(path)
  if (digest !== entry.sha256) {
    console.error(`${target}: sha256 ${digest} != ${entry.sha256}`)
    return false
  }
  return true
}

/** Download one release asset into the vendor tree and verify it. */
async function download(target) {
  const entry = manifest.platforms[target]
  const url = `${manifest.release}/${entry.asset}`
  const path = vendorBinary(target)
  mkdirSync(dirname(path), { recursive: true })
  console.log(`downloading ${url}`)
  const response = await fetch(url, { headers: { 'user-agent': 'dsh-deltachat-sync-core' }, redirect: 'follow' })
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`)
  writeFileSync(path, Buffer.from(await response.arrayBuffer()))
  if (!verify(target)) throw new Error(`${target}: downloaded file does not match the manifest`)
}

/** Copy the verified binary over the npm platform package, if that exists. */
function install(target) {
  const entry = manifest.platforms[target]
  const npmDir = NPM_DIRS[target]
  const packageDir = join(root, 'node_modules', '@deltachat', npmDir)
  if (npmDir === undefined || !existsSync(packageDir)) {
    console.log(`${target}: npm package not installed, skipped`)
    return
  }
  const targetPath = join(packageDir, entry.binary)
  copyFileSync(vendorBinary(target), targetPath)
  try {
    chmodSync(targetPath, 0o755)
  } catch {
    // Windows has no executable bit.
  }
  if (sha256(targetPath) !== entry.sha256) throw new Error(`${target}: installed binary does not match`)
  console.log(`${target}: installed ${manifest.version} into node_modules/@deltachat/${npmDir}`)
}

const targets = Object.keys(manifest.platforms)
let failed = false
for (const target of targets) {
  if (!verify(target)) {
    if (!allowDownload) {
      failed = true
      continue
    }
    await download(target)
  }
  if (!checkOnly) install(target)
}

if (failed) {
  console.error('vendor/deltachat-core is incomplete; run with --download to fetch the release assets')
  process.exit(1)
}
console.log(`deltachat core ${manifest.version} (${manifest.branch}) verified`)

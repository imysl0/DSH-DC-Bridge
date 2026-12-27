#!/usr/bin/env node
/**
 * Build one offline bundle for the CNB release pipeline.
 *
 *   node scripts/package-offline.mjs win32-x64
 *   node scripts/package-offline.mjs linux-x64
 *
 * The plugin is pure JS except for the Delta Chat core binary, which comes
 * from the platform-specific @deltachat/stdio-rpc-server-<os>-<arch>
 * package. So an offline bundle (node_modules included) is platform-specific:
 * win32-x64 and linux-x64 are built separately. The webxdc mini-app is
 * platform independent and is copied to dist/ as a separate .xdc asset too.
 *
 * Output: dist/dsh-deltachat-<version>-offline-<win|linux>-x64.zip
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createZip } from './zip.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tag = process.env.RELEASE_TAG || process.env.CNB_BRANCH || `v${pkg.version}`
const version = String(tag).replace(/^v/, '')
const target = process.argv[2]

/** Platform package, its directory name inside node_modules and its core binary. */
const PLATFORMS = {
  'win32-x64': { npm: '@deltachat/stdio-rpc-server-win32-x64@2.73.0', dir: 'stdio-rpc-server-win32-x64', binary: 'deltachat-rpc-server.exe', label: 'win-x64' },
  'linux-x64': { npm: '@deltachat/stdio-rpc-server-linux-x64@2.73.0', dir: 'stdio-rpc-server-linux-x64', binary: 'deltachat-rpc-server', label: 'linux-x64' },
}
const platform = PLATFORMS[target]
if (platform === undefined) {
  console.error(`usage: node scripts/package-offline.mjs <${Object.keys(PLATFORMS).join('|')}>`)
  process.exit(2)
}
if (!existsSync(join(root, 'dsh-deltachat.xdc'))) {
  console.error('dsh-deltachat.xdc is missing; run `node scripts/build-xdc.mjs` first')
  process.exit(1)
}

const distDir = join(root, 'dist')
mkdirSync(distDir, { recursive: true })
// Stage outside the repository: npm walks up from the cwd and would otherwise
// see the repo's own node_modules and report "up to date" without installing.
const stageDir = mkdtempSync(join(tmpdir(), `dsh-deltachat-pack-${platform.label}-`))
const inner = join(stageDir, 'dsh-deltachat')
rmSync(stageDir, { recursive: true, force: true })
mkdirSync(inner, { recursive: true })

/** Expand one `files` entry (literal path or `dir/*.ext` glob). */
function copyFilesEntry(entry) {
  const glob = entry.includes('*')
  if (glob) {
    const index = entry.lastIndexOf('/')
    const dir = index === -1 ? '.' : entry.slice(0, index)
    const pattern = entry.slice(index + 1)
    const re = new RegExp('^' + pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
    for (const name of readdirSync(join(root, dir))) {
      if (!re.test(name)) continue
      const from = join(root, dir, name)
      const to = join(inner, dir, name)
      mkdirSync(dirname(to), { recursive: true })
      cpSync(from, to, { recursive: true })
    }
    return
  }
  const from = join(root, entry)
  if (!existsSync(from)) throw new Error(`package files entry missing: ${entry}`)
  const to = join(inner, entry)
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, { recursive: true })
}
// package.json itself is always part of an npm package, even when `files` does not list it.
for (const entry of ['package.json', ...(pkg.files ?? [])]) copyFilesEntry(entry)

// npm is run through its JS entry point when possible (works with PowerShell's
// blocked npm.ps1 and with the node:22 image's npm).
function npmInvocation() {
  const candidates = [
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]
  for (const path of candidates) if (existsSync(path)) return { cmd: process.execPath, prefix: [path] }
  return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', prefix: [] }
}
const npm = npmInvocation()
const specs = ['@deepseek-ai/schemastery@3.19.0', '@deltachat/jsonrpc-client@2.73.0', '@deltachat/stdio-rpc-server@2.73.0', platform.npm]
console.log(`Installing: ${specs.join(' ')}`)
const install = spawnSync(npm.cmd, [...npm.prefix, 'install', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', '--force', ...specs], {
  cwd: inner,
  stdio: 'inherit',
  env: { ...process.env, npm_config_cache: join(stageDir, '.npm-cache') },
})
if (install.status !== 0) throw new Error(`npm install failed with status ${install.status}`)

// npm installs these through yerpc's type-generation dependencies, but no
// runtime file imports them. Keep them out of the offline bundle; also drop
// the TypeScript bin shims that would otherwise point at a missing package.
const typeOnlyModules = ['typescript', '@types', 'undici-types']
for (const name of typeOnlyModules) {
  rmSync(join(inner, 'node_modules', name), { recursive: true, force: true })
  if (existsSync(join(inner, 'node_modules', name))) throw new Error(`failed to prune type-only package: ${name}`)
}
const binDir = join(inner, 'node_modules', '.bin')
if (existsSync(binDir)) {
  for (const name of readdirSync(binDir)) {
    if (/^(?:tsc|tsserver)(?:\.cmd|\.ps1)?$/.test(name)) rmSync(join(binDir, name), { force: true })
  }
}
// npm records the packages it installed in a hidden lockfile inside
// node_modules. Drop it after pruning so the bundle does not carry metadata
// that names packages no longer present.
rmSync(join(inner, 'node_modules', '.package-lock.json'), { force: true })

// Keep only the target platform's Delta Chat core package.
const dcDir = join(inner, 'node_modules', '@deltachat')
for (const name of readdirSync(dcDir)) {
  if (name.startsWith('stdio-rpc-server-') && name !== platform.dir) rmSync(join(dcDir, name), { recursive: true, force: true })
}
const binary = join(dcDir, platform.dir, platform.binary)
if (!existsSync(binary)) throw new Error(`missing Delta Chat core binary: ${binary}`)
// The shipped core is a self-hosted build (vendor/deltachat-core), not the
// npm one: replace the package's binary and check it against the manifest.
const core = JSON.parse(readFileSync(join(root, 'vendor', 'deltachat-core', 'manifest.json'), 'utf8'))
const coreEntry = core.platforms[target]
if (coreEntry === undefined) throw new Error(`no vendored core for ${target}`)
const vendoredBinary = join(root, 'vendor', 'deltachat-core', target, coreEntry.binary)
if (!existsSync(vendoredBinary)) throw new Error(`missing vendored core binary: ${vendoredBinary}`)
copyFileSync(vendoredBinary, binary)
const installed = createHash('sha256').update(readFileSync(binary)).digest('hex')
if (installed !== coreEntry.sha256) throw new Error(`vendored core ${target} does not match the manifest`)
console.log(`Delta Chat core ${core.version} (${core.branch}) for ${target}`)
if (platform.label === 'linux-x64') {
  try { chmodSync(binary, 0o755) } catch { /* Windows checkouts may not support chmod */ }
}

// Zip the staged folder as `dsh-deltachat/...`.
const entries = []
function walk(dir, prefix) {
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, dirent.name)
    const rel = prefix === '' ? dirent.name : `${prefix}/${dirent.name}`
    const stat = statSync(path)
    if (stat.isDirectory()) walk(path, rel)
    else if (stat.isFile()) {
      // Keep the core binary executable in the archive regardless of the host
      // filesystem (a Windows checkout has no executable bits).
      const executable = /\/(deltachat-rpc-server)(\.exe)?$/u.test('/' + rel)
      entries.push({
        name: `dsh-deltachat/${rel}`,
        data: readFileSync(path),
        mode: executable ? 0o755 : 0o644,
      })
    }
  }
}
walk(inner, '')
const zipName = `dsh-deltachat-${version}-offline-${platform.label}.zip`
const zipPath = join(distDir, zipName)
const zip = createZip(entries, { level: 6 })
writeFileSync(zipPath, zip)
console.log(`Packed ${zipName}: ${zip.length} bytes, ${entries.length} files`)
console.log(`SHA256 ${createHash('sha256').update(zip).digest('hex')}  ${zipName}`)
rmSync(stageDir, { recursive: true, force: true })

// The mini-app is platform independent: publish it as a standalone .xdc too.
cpSync(join(root, 'dsh-deltachat.xdc'), join(distDir, `dsh-deltachat-${version}.xdc`))

// Release notes (written by the first platform step; both write the same text).
const notes = [
  `# 紫鲸 · Purple Whale ${tag}`,
  '',
  'DeepSeek Harness × Delta Chat 桥接插件（包名 `dsh-deltachat`）。',
  '',
  '## 下载',
  '',
  '| 文件 | 说明 |',
  '|---|---|',
  `| dsh-deltachat-${version}-offline-win-x64.zip | Windows x64 离线包：内置 Delta Chat 核心与全部依赖，解压后 Add plugin，无需联网 |`,
  `| dsh-deltachat-${version}-offline-linux-x64.zip | Linux x64 离线包：同上（内置 linux-x64 核心） |`,
  `| dsh-deltachat-${version}.xdc | webxdc 小程序（平台无关）：在 Delta Chat 里发送并打开，或发 /app |`,
  '| SHA256SUMS.txt | 以上文件的 SHA-256 校验和 |',
  '',
  '## 安装离线包',
  '',
  '解压得到 `dsh-deltachat/` 文件夹 → DSH Web → Plugins → Add plugin → 选中该文件夹。详见 `INSTALL-OFFLINE.md`。',
  '',
  '> 原生 Delta Chat 核心是平台相关的，所以离线包按平台分（win-x64 / linux-x64），不能混用。',
  '> 小程序 `.xdc` 是单个平台无关文件，两个离线包里也都带着一份。',
  '',
  '完整更新日志见仓库 `CHANGELOG.md`。',
  '',
].join('\n')
writeFileSync(join(distDir, 'RELEASE_NOTES.md'), notes, 'utf8')

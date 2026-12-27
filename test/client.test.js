import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const configSource = await readFile(new URL('../src/config.js', import.meta.url), 'utf8')

test('the settings relay row has an edit button and a modal editor', () => {
  assert.match(source, /const RELAYS_PATH = '\/dsh-deltachat\/relays'/)
  assert.match(source, /relaysEditTitle: '修改中继'/)
  assert.match(source, /relaysEditHint: '添加或删除这个账号正在使用的中继；最后一个中继不能删除。'/)
  assert.match(source, /const \[relaysOpen, setRelaysOpen\] = React\.useState\(false\)/)
  assert.match(source, /relaysOpen\s*\n\s*\? h\('div'/)
  assert.match(source, /fetch\(RELAYS_PATH, \{/)
  assert.match(source, /void changeRelay\(\{ op: 'add', relay: domain \}\)/)
  assert.match(source, /void changeRelay\(\{ op: 'remove', addr: address \}\)/)
})

test('the relay editor disables deleting the last relay before it calls the route', () => {
  assert.match(source, /relayLast: '最后一个中继不能删除。'/)
  assert.match(source, /const last = activeRelays\.length <= 1/)
  assert.match(source, /disabled: busy \|\| relayBusy \|\| last/)
  assert.match(source, /if \(activeRelays\.length <= 1\) \{[\s\S]*?setRelayError\(t\('relayLast'\)\)/)
  assert.match(source, /activeRelays\.length === 1 \? h\('div'.*?t\('relayLast'\)\)/)
})

test('the plugin UI language can follow DSH or be overridden, with Chinese fallback', () => {
  assert.match(configSource, /language: z\.union\(\['auto', 'zh', 'en'\]\)\.default\('auto'\)\.volatile\(\)/)
  assert.match(source, /function resolvePluginLanguage\(choice, dshLanguage\)/)
  assert.match(source, /if \(tag === 'en' \|\| tag\.startsWith\('en-'\)\) return 'en'/)
  assert.match(source, /if \(tag === 'zh' \|\| tag\.startsWith\('zh-'\)\) return 'zh'/)
  assert.match(source, /return 'zh'/)
  assert.match(source, /React\.useSyncExternalStore\(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot\)/)
  assert.match(source, /h\('option', \{ value: 'auto' \}, t\('languageAuto'\)\)/)
  assert.match(source, /h\('option', \{ value: 'zh' \}, t\('languageZh'\)\)/)
  assert.match(source, /h\('option', \{ value: 'en' \}, t\('languageEn'\)\)/)
})

test('saving the manual mode or its credentials completes first-run setup', () => {
  const modeWrites = source.match(/saveConfig\(\{ accountMode: mode, setupDone: true \}\)/g) ?? []
  assert.equal(modeWrites.length, 2, 'both the onboarding choice and the settings save mark setupDone')
  assert.match(
    source,
    /if \(config\?\.value\?\.accountMode === 'manual' && config\.value\.setupDone !== true\) \{\s*const completed = await saveConfig\(\{ setupDone: true \}\)/,
  )
})

test('stored manual credentials repair a stale setupDone flag', () => {
  assert.match(source, /const manualCredentials = credInfo\[ADDRESS_REF\]\?\.configured === true && credInfo\[PASSWORD_REF\]\?\.configured === true/)
  assert.match(source, /if \(!manualCredentials\) return[\s\S]{0,200}void saveConfig\(\{ setupDone: true \}\)/)
})

test('saving credentials after choosing manual mode commits manual mode and setupDone together', () => {
  assert.match(
    source,
    /const saveManualCredentials = async \(\) => \{[\s\S]{0,500}?if \(value\?\.accountMode !== 'manual' \|\| value\?\.setupDone !== true\) \{[\s\S]{0,200}?saveConfig\(\{ accountMode: 'manual', setupDone: true \}\)/,
  )
  assert.match(source, /onClick: \(\) => void saveManualCredentials\(\)/)
})

test('the settings page shows storage usage and offers a one-click cleanup', () => {
  assert.match(source, /const STORAGE_PATH = '\/dsh-deltachat\/storage'/)
  assert.match(source, /function formatBytes\(bytes\)/)
  assert.match(source, /storageTitle: '空间占用'/)
  assert.match(source, /storageClean: '一键清理'/)
  assert.match(source, /storageTitle: 'Storage'/)
  assert.match(source, /storageDone: '已清理，释放 \{size\}。'/)
  assert.match(source, /const \[storage, setStorage\] = React\.useState\(null\)/)
  assert.match(source, /const loadStorage = React\.useCallback\(async \(\) => \{/)
  assert.match(source, /const cleanupStorage = React\.useCallback\(async \(\) => \{/)
  assert.match(source, /fetch\(STORAGE_PATH, \{ method: 'POST' \}\)/)
  assert.match(source, /void bot\.cleanupStorage\(\)/)
  assert.match(source, /STORAGE_PARTS\.filter/)
  assert.match(source, /storageTitle: '空间占用'[\s\S]*?storage: \{/)
  assert.match(source, /autoCleanupLabel: '每日自动清理'/)
  assert.match(source, /void bot\.saveConfig\(\{ autoCleanup: event\.target\.checked \}\)/)
  assert.match(source, /saveConfig\(\{ cleanupKeepMessages: keepMessages, cleanupKeepUpdates: keepUpdates \}\)/)
  assert.match(configSource, /autoCleanup: z\.boolean\(\)\.default\(true\)\.volatile\(\)/)
  assert.match(configSource, /cleanupKeepMessages: z\.number\(\)\.min\(1\)\.default\(50\)\.volatile\(\)/)
  assert.match(configSource, /cleanupKeepUpdates: z\.number\(\)\.min\(1\)\.default\(3\)\.volatile\(\)/)
  assert.match(configSource, /deleteDeviceAfterDays: z\.number\(\)\.min\(0\)\.default\(2\)\.volatile\(\)/)
  assert.match(source, /retainDays: '2'/)
})

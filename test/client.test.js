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

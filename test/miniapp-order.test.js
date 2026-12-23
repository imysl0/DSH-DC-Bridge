import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const start = html.indexOf('  function mergeNoticeItems(')
const end = html.indexOf('  function collectMessages() {', start)
assert.ok(start > 0 && end > start, 'the notice/message ordering helper exists')
const helper = html.slice(start, end)

function merge(messages, notices, noticeTimes, files = []) {
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(helper + '\nthis.mergeNoticeItems = mergeNoticeItems', sandbox)
  return sandbox.mergeNoticeItems(messages, notices, noticeTimes, files)
}

test('notices are merged into message order by their bot timestamps', () => {
  const messages = [
    { role: 'user', text: 'question', at: 100 },
    { role: 'assistant', text: 'answer', at: 300 },
  ]
  const merged = JSON.parse(JSON.stringify(merge(messages, ['⏹ 已停止。', 'pong'], [200, 400])))
  assert.deepEqual(merged.map((item) => `${item.role}:${item.text}`), [
    'user:question',
    'notice:⏹ 已停止。',
    'assistant:answer',
    'notice:pong',
  ])
  assert.equal(messages.length, 2, 'the durable message objects are not mutated')
  assert.equal(Object.hasOwn(messages[0], '__order'), false)
})

test('notices move above messages that arrive after them', () => {
  const merged = JSON.parse(JSON.stringify(merge(
    [{ role: 'user', text: 'after the stop', at: 900 }],
    ['⏹ 已停止。'],
    [500],
  )))
  assert.deepEqual(merged.map((item) => item.role), ['notice', 'user'])
})

test('snapshots without timestamps keep the old messages-then-notices fallback', () => {
  const messages = [{ role: 'user', text: 'old snapshot' }]
  const merged = JSON.parse(JSON.stringify(merge(messages, ['notice'], [])))
  assert.deepEqual(merged.map((item) => item.role), ['user', 'notice'])
})

test('file cards are merged by timestamp and keep their metadata', () => {
  const files = [{ id: 'file-1', name: 'report.txt', size: 12, at: 200, downloadable: true, tooLarge: false }]
  const merged = JSON.parse(JSON.stringify(merge(
    [{ role: 'user', text: 'question', at: 100 }],
    ['pong'],
    [400],
    files,
  )))
  assert.deepEqual(merged.map((item) => item.role), ['user', 'file', 'notice'])
  assert.deepEqual(merged[1], { id: 'file-1', name: 'report.txt', size: 12, at: 200, downloadable: true, tooLarge: false, role: 'file' })
})

test('old image cards return to their own place even when the snapshot has no notices', () => {
  const merged = JSON.parse(JSON.stringify(merge(
    [
      { role: 'assistant', text: 'new answer', at: 900 },
      { role: 'user', text: 'new question', at: 800 },
    ],
    [],
    [],
    [{ id: 'old-image', name: 'mockup-chat.png', size: 12, at: 100, downloadable: true, tooLarge: false }],
  )))
  assert.deepEqual(merged.map((item) => item.role), ['file', 'user', 'assistant'])
})

test('file-only snapshots still render without timestamps', () => {
  const merged = JSON.parse(JSON.stringify(merge([], [], [], [{ id: 'file-1', name: 'a.bin', size: 1 }])))
  assert.deepEqual(merged.map((item) => item.role), ['file'])
})

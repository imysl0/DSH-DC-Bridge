import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const start = html.indexOf('  function clearLocalUploadTimer(')
const end = html.indexOf('  /* ---------------- 渲染 ---------------- */', start)
assert.ok(start > 0 && end > start, 'the optimistic upload helpers exist')
const helpers = html.slice(start, end)

function page() {
  let nextId = 0
  const timers = []
  const sends = []
  const sandbox = {
    T: (text) => text,
    fmtClock: (ms) => {
      const seconds = Math.floor(ms / 1000)
      return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
    },
    localUploads: [],
    UPLOAD_CONFIRM_TIMEOUT: 60000,
    uuid: () => `local-${++nextId}`,
    setTimeout: (fn) => {
      const id = timers.length + 1
      timers.push({ id, fn, cleared: false })
      return id
    },
    clearTimeout: (id) => {
      const timer = timers.find((item) => item.id === id && !item.cleared)
      if (timer) timer.cleared = true
    },
    sendUpload: (...args) => { sends.push(args); return true },
    renderMessages: () => {},
    state: { messages: [] },
    hasEcho: (aid) => sandbox.state.messages.some((message) => message.aid === aid),
  }
  vm.createContext(sandbox)
  vm.runInContext(helpers + '\nthis.pushLocalUpload = pushLocalUpload; this.localUploadMessage = localUploadMessage; this.syncLocalUploads = syncLocalUploads; this.resendLocalUpload = resendLocalUpload', sandbox)
  return { sandbox, timers, sends }
}

const imageItem = (id) => ({ id, kind: 'image', name: 'cat.jpg', mime: 'image/jpeg', data: 'QUJD', size: 3, status: 'sending' })

test('an optimistic image is a local user bubble with its data URL and caption', () => {
  const { sandbox } = page()
  const record = sandbox.pushLocalUpload([imageItem('act-1')], '看看这张', null)
  const message = sandbox.localUploadMessage(record)
  assert.equal(message.role, 'user')
  assert.equal(message.text, '看看这张')
  assert.equal(message.local, 'wait')
  assert.equal(message.localUpload, record.id)
  assert.equal(message.images[0].data, 'data:image/jpeg;base64,QUJD')
  assert.equal(message.images[0].name, 'cat.jpg')
  assert.equal(record.echoAid, 'act-1')
})

test('an optimistic file keeps its filename while it is still being sent', () => {
  const { sandbox } = page()
  const item = { id: 'act-file', kind: 'file', name: 'notes.md', mime: 'text/markdown', data: 'QQ==', size: 5, status: 'sending' }
  const message = sandbox.localUploadMessage(sandbox.pushLocalUpload([item], 'read this', null))
  assert.match(message.text, /^\[File "notes\.md" from the DSH mini-app\]\nread this$/u)
})

test('upload completion, host errors and snapshots with the echo update the local bubble', () => {
  const { sandbox } = page()
  const record = sandbox.pushLocalUpload([imageItem('act-acked')], 'ok', null)
  sandbox.syncLocalUploads({ acked: ['act-acked'], actionErrors: [] })
  assert.equal(record.status, 'acked')

  const failed = sandbox.pushLocalUpload([imageItem('act-failed')], 'bad', null)
  sandbox.syncLocalUploads({ acked: ['act-failed'], actionErrors: [{ id: 'act-failed', message: '没有送达' }] })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.error, '没有送达')
  assert.equal(sandbox.localUploadMessage(failed).localError, '没有送达')

  sandbox.state.messages = [{ aid: 'act-failed', role: 'user', text: 'bad' }]
  sandbox.syncLocalUploads({ acked: ['act-failed'], actionErrors: [] })
  assert.equal(sandbox.localUploads.includes(failed), false, 'the real snapshot bubble replaces the local one')
})

test('a failed upload retries with new action ids and a new batch id', () => {
  const { sandbox, sends } = page()
  const record = sandbox.pushLocalUpload([imageItem('one'), imageItem('two')], 'cap', 'batch-old')
  record.status = 'failed'
  sandbox.resendLocalUpload(record)
  assert.equal(record.status, 'wait')
  assert.notEqual(record.batchId, 'batch-old')
  assert.equal(record.echoAid, 'batch-' + record.batchId)
  assert.equal(record.items[0].id === 'one' || record.items[1].id === 'two', false)
  assert.deepEqual(sends.map((call) => call[6] === true), [true, true, false, false])
  assert.equal(sends[2][4].batchId, record.batchId)
  assert.equal(sends[3][4].text, undefined)
})

test('a lost upload turns into a retryable failure after the confirmation timeout', () => {
  const { sandbox, timers } = page()
  let renders = 0
  sandbox.renderMessages = () => { renders += 1 }
  const record = sandbox.pushLocalUpload([imageItem('act-timeout')], 'slow', null)
  const timer = timers.at(-1)
  assert.ok(timer && !timer.cleared)
  timer.fn()
  assert.equal(record.status, 'failed')
  assert.match(record.error, /发送超时/u)
  assert.equal(renders, 1)
})

test('local uploads are inserted after the snapshot messages', () => {
  assert.match(html, /for \(var u = 0; u < localUploads\.length; u\+\+\) out\.push\(localUploadMessage\(localUploads\[u\]\)\)/)
  assert.match(html, /pushLocalUpload\(items, caption, batchId\)/)
  assert.match(html, /syncLocalUploads\(p\)/)
})

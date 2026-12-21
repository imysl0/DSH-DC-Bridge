import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const start = html.indexOf('  function sendStagedItems(')
const end = html.indexOf('  function doSend() {', start)
assert.ok(start > 0 && end > start, 'the staged sender exists')
const sender = html.slice(start, end)
const limitMatch = /var MAX_UPLOAD_BATCH = (\d+);/.exec(html)
assert.ok(limitMatch, 'the client batch limit exists')
const MAX_UPLOAD_BATCH = Number(limitMatch[1])
assert.equal(MAX_UPLOAD_BATCH, 30, 'the limit must stay within the 30-id ack ring')

function page(send) {
  const toasts = []
  const sandbox = {
    el: { input: { value: 'caption' } },
    MAX_UPLOAD_BATCH,
    uuid: () => 'batch-test-id',
    sendUpload: send,
    showToast: (text) => toasts.push(text),
    toasts,
    autoGrow: () => {},
    renderStaged: () => {},
    updateSendState: () => {},
    T: (text) => text,
  }
  vm.createContext(sandbox)
  vm.runInContext(sender + '\nthis.sendStagedItems = sendStagedItems', sandbox)
  return sandbox
}

const staged = (name, id) => ({ id, kind: 'image', name, mime: 'image/jpeg', data: 'QQ==', status: 'ready' })

test('sending multiple staged attachments labels one ordered batch and preflights every payload', () => {
  const calls = []
  const sandbox = page((kind, name, mime, data, extra, actionId, checkOnly) => {
    calls.push({ kind, name, extra, actionId, checkOnly })
    return true
  })
  const items = [staged('first.jpg', 'id-1'), staged('second.jpg', 'id-2')]
  sandbox.sendStagedItems(items, '一起看')

  assert.equal(calls.length, 4)
  assert.deepEqual(calls.map((call) => call.checkOnly === true), [true, true, false, false])
  for (const call of calls) assert.equal(call.extra.batchId, 'batch-test-id')
  assert.equal(calls[0].extra.index, 0)
  assert.equal(calls[0].extra.total, 2)
  assert.equal(calls[0].extra.text, '一起看')
  assert.equal(calls[1].extra.index, 1)
  assert.equal(Object.hasOwn(calls[1].extra, 'text'), false)
  assert.equal(calls[0].actionId, 'id-1')
  assert.equal(calls[2].actionId, 'id-1')
  assert.equal(calls[3].actionId, 'id-2')
  assert.equal(calls[2].name, 'first.jpg')
  assert.equal(calls[3].name, 'second.jpg')
  assert.equal(items[0].status, 'sending')
  assert.equal(items[1].status, 'sending')
  assert.equal(sandbox.el.input.value, '')
})

test('a batch with an oversized part is not sent at all and keeps the caption', () => {
  let checks = 0
  const calls = []
  const sandbox = page((kind, name, mime, data, extra, actionId, checkOnly) => {
    checks += 1
    calls.push({ name, checkOnly })
    return checks === 1
  })
  const items = [staged('ok.jpg', 'id-1'), staged('too-big.jpg', 'id-2')]
  sandbox.sendStagedItems(items, '保留这段文字')
  assert.equal(JSON.stringify(calls), JSON.stringify([{ name: 'ok.jpg', checkOnly: true }, { name: 'too-big.jpg', checkOnly: true }]))
  assert.equal(items[0].status, 'ready')
  assert.equal(items[1].status, 'ready')
  assert.equal(sandbox.el.input.value, 'caption')
})

test('a single attachment keeps the old one-action path with its caption', () => {
  const calls = []
  const sandbox = page((kind, name, mime, data, extra) => { calls.push(extra); return true })
  const item = staged('only.jpg', 'id-1')
  sandbox.sendStagedItems([item], '只有一张')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, '只有一张')
  assert.equal(Object.hasOwn(calls[0], 'batchId'), false)
})

test('more than 30 attachments are refused client-side instead of overflowing the ack ring', () => {
  let sent = 0
  const sandbox = page(() => { sent += 1; return true })
  const items = Array.from({ length: MAX_UPLOAD_BATCH + 1 }, (_, index) => staged(`image-${index}.jpg`, `id-${index}`))
  sandbox.sendStagedItems(items, '说明')
  assert.equal(sent, 0)
  assert.equal(items[0].status, 'ready')
  assert.equal(sandbox.el.input.value, 'caption')
  assert.match(sandbox.toasts[0], /一次最多发送 30 个附件/)
})

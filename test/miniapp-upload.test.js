import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { MAX_UPLOAD_FILE_CHUNKS } from '../src/upload-chunks.js'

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

test('sent attachments leave the composer and become an optimistic message at once', () => {
  const sandbox = page(() => true)
  let rendered = 0
  const optimistic = []
  const list = [staged('only.jpg', 'id-1')]
  sandbox.staged = list
  sandbox.pushLocalUpload = (items, caption, batchId) => { optimistic.push({ items, caption, batchId }) }
  sandbox.renderMessages = () => { rendered += 1 }
  sandbox.el.input.value = 'caption'
  sandbox.sendStagedItems(list, 'caption')
  assert.equal(optimistic.length, 1)
  assert.equal(optimistic[0].caption, 'caption')
  assert.equal(optimistic[0].batchId, null)
  assert.equal(optimistic[0].items[0].name, 'only.jpg')
  assert.equal(sandbox.staged.length, 0)
  assert.equal(rendered, 1)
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

const pickerStart = html.indexOf('  async function addImageFile(')
const pickerEnd = html.indexOf('  /** Duration of an audio file', pickerStart)
assert.ok(pickerStart > 0 && pickerEnd > pickerStart, 'the image picker handlers exist')
const picker = html.slice(pickerStart, pickerEnd)

function pickerPage(blobToBase64) {
  const toasts = []
  const staged = []
  const counts = { renders: 0, updates: 0 }
  const sandbox = {
    staged,
    toasts,
    T: (text) => text,
    showToast: (text) => toasts.push(text),
    uuid: () => `image-${staged.length + 1}`,
    uploadLimit: () => 100_000,
    blobToBase64,
    shrinkImage: async () => null,
    renderStaged: () => { counts.renders += 1 },
    updateSendState: () => { counts.updates += 1 },
  }
  vm.createContext(sandbox)
  vm.runInContext(picker + '\nthis.addImageFile = addImageFile;this.onImagePicked = onImagePicked', sandbox)
  return { sandbox, staged, toasts, counts }
}

const imageFile = (name, size = 100) => ({ name, type: 'image/jpeg', size })

test('the image picker accepts multiple files', () => {
  assert.match(html, /<input id="file-image"[^>]*\bmultiple\b/)
})

test('one image pick stages every selected image in FileList order', async () => {
  const { sandbox, staged, toasts, counts } = pickerPage(async (file) => `base64:${file.name}`)
  const target = { files: [imageFile('first.jpg'), imageFile('second.jpg'), imageFile('third.jpg')], value: 'picked' }
  await sandbox.onImagePicked({ target })

  assert.deepEqual(Array.from(staged, (item) => item.name), ['first.jpg', 'second.jpg', 'third.jpg'])
  assert.deepEqual(Array.from(staged, (item) => item.data), ['base64:first.jpg', 'base64:second.jpg', 'base64:third.jpg'])
  assert.deepEqual(Array.from(staged, (item) => item.status), ['ready', 'ready', 'ready'])
  assert.equal(counts.renders, 3, 'the staged list is refreshed as images finish converting')
  assert.equal(counts.updates, 3)
  assert.equal(target.value, '', 'the same files can be picked again')
  assert.deepEqual(Array.from(toasts), ['已选择多张图片，点发送键发送'])
})

test('one failed image does not prevent the other selected images from being staged', async () => {
  const { sandbox, staged, toasts } = pickerPage(async (file) => {
    if (file.name === 'bad.jpg') throw new Error('boom')
    return `base64:${file.name}`
  })
  const target = { files: [imageFile('first.jpg'), imageFile('bad.jpg'), imageFile('third.jpg')], value: 'picked' }
  await sandbox.onImagePicked({ target })

  assert.deepEqual(Array.from(staged, (item) => item.name), ['first.jpg', 'third.jpg'])
  assert.deepEqual(Array.from(toasts), ['图片发送失败：boom', '部分图片已加入附件，点发送键发送'])
})

const uploadStart = html.indexOf('  function buildUploadPayload(')
const uploadEnd = html.indexOf('  function pickImage() {', uploadStart)
assert.ok(uploadStart > 0 && uploadEnd > uploadStart, 'the upload sender exists')
const uploadCode = html.slice(uploadStart, uploadEnd)

function uploadPage(limit) {
  const posted = []
  const toasts = []
  const sandbox = {
    T: (text) => text,
    showToast: (text) => toasts.push(text),
    post: (payload) => posted.push(payload),
    uuid: () => 'fallback-id',
    uploadLimit: () => limit,
    MAX_UPLOAD_FILE_CHUNKS,
  }
  vm.createContext(sandbox)
  vm.runInContext(uploadCode + '\nthis.sendUpload = sendUpload', sandbox)
  return { sandbox, posted, toasts }
}

test('the client chunk limit matches the host collector', () => {
  const match = /var MAX_UPLOAD_FILE_CHUNKS = (\d+);/.exec(html)
  assert.ok(match)
  assert.equal(Number(match[1]), MAX_UPLOAD_FILE_CHUNKS)
})

test('a small file stays one upload action', () => {
  const { sandbox, posted, toasts } = uploadPage(100_000)
  assert.equal(sandbox.sendUpload('file', 'notes.md', 'text/markdown', 'aGVsbG8=', undefined, 'file-1', false), true)
  assert.equal(posted.length, 1)
  assert.equal(posted[0].kind, 'file')
  assert.equal(posted[0].id, 'file-1')
  assert.equal(posted[0].chunkTotal, undefined)
  assert.deepEqual(Array.from(toasts), ['文件已发出，等待机器人接收…'])
})

test('an oversized file is split into ordered chunks sharing one action id', () => {
  const original = Buffer.from('x'.repeat(40_000)).toString('base64')
  const { sandbox, posted, toasts } = uploadPage(20_000)
  const extra = { text: 'read this', batchId: 'batch-1', index: 0, total: 1 }

  assert.equal(sandbox.sendUpload('file', 'big.bin', 'application/octet-stream', original, extra, 'file-big', true), true)
  assert.equal(posted.length, 0, 'the size preflight sends nothing')
  assert.equal(sandbox.sendUpload('file', 'big.bin', 'application/octet-stream', original, extra, 'file-big', false), true)

  assert.ok(posted.length > 1)
  assert.equal(posted.every((payload) => payload.id === 'file-big'), true)
  assert.deepEqual(Array.from(posted, (payload) => payload.chunkIndex), Array.from({ length: posted.length }, (_, index) => index))
  assert.equal(posted.every((payload) => payload.chunkTotal === posted.length), true)
  assert.equal(posted.map((payload) => payload.data).join(''), original)
  assert.equal(posted[0].text, 'read this')
  assert.equal(posted.slice(1).every((payload) => !Object.hasOwn(payload, 'text')), true)
  assert.equal(posted.every((payload) => payload.batchId === 'batch-1' && payload.index === 0 && payload.total === 1), true)
  assert.equal(posted.every((payload) => JSON.stringify({ payload }).length <= 20_000 - 512), true)
  assert.deepEqual(Array.from(toasts), ['文件已发出，等待机器人接收…'])
})

test('an oversized image is still rejected instead of being split', () => {
  const { sandbox, posted, toasts } = uploadPage(2_000)
  assert.equal(sandbox.sendUpload('image', 'huge.png', 'image/png', 'a'.repeat(3_000), undefined, 'img-huge', false), false)
  assert.equal(posted.length, 0)
  assert.match(toasts[0], /^文件太大（/)
})

const filePickerStart = html.indexOf('  async function addGenericFile(')
const filePickerEnd = html.indexOf('  /** Duration of an audio file', filePickerStart)
assert.ok(filePickerStart > 0 && filePickerEnd > filePickerStart, 'the file picker handlers exist')
const filePicker = html.slice(filePickerStart, filePickerEnd)

function filePickerPage() {
  const staged = []
  const toasts = []
  const counts = { renders: 0, updates: 0 }
  const sandbox = {
    staged, toasts,
    T: (text) => text,
    showToast: (text) => toasts.push(text),
    uuid: () => `file-${staged.length + 1}`,
    maxChunkedFileBytes: () => 1_000_000,
    showUploadTooLarge: (kind, size, limit) => toasts.push(`文件太大（${size}/${limit}）`),
    blobToBase64: async (file) => `base64:${file.name}`,
    renderStaged: () => { counts.renders += 1 },
    updateSendState: () => { counts.updates += 1 },
  }
  vm.createContext(sandbox)
  vm.runInContext(filePicker + '\nthis.addGenericFile = addGenericFile;this.onFilePicked = onFilePicked', sandbox)
  return { sandbox, staged, toasts, counts }
}

test('the file picker stages readable files in order and rejects an oversized one', async () => {
  const { sandbox, staged, toasts, counts } = filePickerPage()
  const target = {
    files: [
      { name: 'notes.md', type: 'text/markdown', size: 5 },
      { name: 'huge.bin', type: '', size: 1_000_001 },
      { name: 'report.pdf', type: 'application/pdf', size: 12 },
    ],
    value: 'picked',
  }
  await sandbox.onFilePicked({ target })
  assert.deepEqual(Array.from(staged, (item) => item.name), ['notes.md', 'report.pdf'])
  assert.deepEqual(Array.from(staged, (item) => item.kind), ['file', 'file'])
  assert.deepEqual(Array.from(staged, (item) => item.size), [5, 12])
  assert.equal(staged[0].data, 'base64:notes.md')
  assert.equal(staged[1].mime, 'application/pdf')
  assert.equal(staged[0].status, 'ready')
  assert.equal(target.value, '')
  assert.equal(counts.renders, 2)
  assert.equal(counts.updates, 2)
  assert.match(toasts[0], /^文件太大（/)
  assert.equal(toasts[1], '部分文件已加入附件，点发送键发送')
})

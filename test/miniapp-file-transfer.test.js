import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createHash, webcrypto } from 'node:crypto'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const start = html.indexOf('  function fileSizeText(')
const end = html.indexOf('  function renderMessages() {', start)
assert.ok(start > 0 && end > start, 'the file transfer helpers exist')
const helpers = html.slice(start, end)
const bytes = Buffer.from('hello file')
const sha256 = createHash('sha256').update(bytes).digest('hex')

/**
 * Poll until `check` holds. The transfer finishes after `crypto.subtle.digest`
 * returns from the thread pool and the Blob is built, so a fixed sleep loses
 * the race on a loaded machine.
 */
async function waitFor(check, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the file transfer to settle')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function page() {
  const posted = []
  const forwards = []
  const toasts = []
  const timers = []
  let requestIds = ['req-1', 'req-2', 'req-3']
  const sandbox = {
    T: (text) => text,
    esc: (text) => String(text),
    state: {
      files: [
        { id: 'file-1', name: 'hello.txt', size: bytes.length, downloadable: true, tooLarge: false },
        { id: 'file-2', name: 'second.txt', size: bytes.length, downloadable: true, tooLarge: false },
      ],
    },
    fileTransfers: {},
    post: (payload) => posted.push(payload),
    uuid: () => requestIds.shift(),
    renderMessages: () => {},
    showToast: (text) => toasts.push(text),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: () => {},
    document: {},
    atob: globalThis.atob,
    Blob: globalThis.Blob,
    Uint8Array: globalThis.Uint8Array,
    window: {
      webxdc: {
        sendUpdate: () => {},
        sendToChat: (payload) => { forwards.push(payload); return Promise.resolve() },
      },
      crypto: webcrypto,
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(helpers + '\nthis.fileCardHtml = fileCardHtml; this.requestFileDownload = requestFileDownload; this.onFileTransferUpdate = onFileTransferUpdate', sandbox)
  return { sandbox, posted, forwards, toasts, timers }
}

test('a small file card requests chunks, verifies SHA-256, and forwards a Blob', async () => {
  const { sandbox, posted, forwards } = page()
  const card = sandbox.fileCardHtml({ id: 'file-1', name: 'hello.txt', size: bytes.length, downloadable: true, tooLarge: false })
  assert.match(card, /data-file-download="file-1"/)
  assert.match(card, /data-file-forward="file-1"/)

  sandbox.requestFileDownload('file-1', 'forward')
  assert.equal(posted.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(posted[0])), {
    v: 1, id: 'req-1', type: 'file-request', fileId: 'file-1',
  })
  assert.equal(sandbox.fileTransfers['file-1'].status, 'requesting')

  sandbox.onFileTransferUpdate({
    type: 'file-chunk', fileId: 'file-1', transferId: 'req-1', index: 0, total: 1,
    data: bytes.toString('base64'), size: bytes.length, sha256, name: 'hello.txt',
  })
  await waitFor(() => sandbox.fileTransfers['file-1'].status === 'done')
  assert.equal(sandbox.fileTransfers['file-1'].status, 'done')
  assert.equal(forwards.length, 1)
  assert.equal(forwards[0].file.name, 'hello.txt')
  assert.equal(await forwards[0].file.blob.text(), 'hello file')
})

test('a bad file checksum turns the transfer into an error instead of forwarding', async () => {
  const { sandbox, forwards } = page()
  sandbox.requestFileDownload('file-2', 'forward')
  sandbox.onFileTransferUpdate({
    type: 'file-chunk', fileId: 'file-2', transferId: 'req-1', index: 0, total: 1,
    data: bytes.toString('base64'), size: bytes.length, sha256: '00'.repeat(32), name: 'second.txt',
  })
  await waitFor(() => sandbox.fileTransfers['file-2'].status === 'error')
  assert.equal(sandbox.fileTransfers['file-2'].status, 'error')
  assert.equal(forwards.length, 0)
})

test('a file over 5MB gets a hint card but no download or forward buttons', () => {
  const { sandbox } = page()
  const card = sandbox.fileCardHtml({ id: 'file-big', name: 'big.bin', size: 5 * 1024 * 1024 + 1, downloadable: false, tooLarge: true })
  assert.match(card, /文件超过 5MB/)
  assert.equal(card.includes('data-file-download'), false)
  assert.equal(card.includes('data-file-forward'), false)
})

test('a finished image card shows its inline preview instead of only a filename', () => {
  const { sandbox } = page()
  sandbox.state.files.push({ id: 'img-card-1', name: 'shot.png', size: bytes.length, downloadable: true, tooLarge: false })
  sandbox.fileTransfers['img-card-1'] = { status: 'done', url: 'blob:full-image', chunks: [], total: 1, received: 1 }
  const card = sandbox.fileCardHtml({ id: 'img-card-1', name: 'shot.png', size: bytes.length, downloadable: true, tooLarge: false })
  assert.match(card, /class="file-image-preview"/)
  assert.match(card, /src="blob:full-image"/)
  assert.match(card, /image-card/)
})

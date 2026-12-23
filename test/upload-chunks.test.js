import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUploadChunkQueue, MAX_UPLOAD_FILE_CHUNKS } from '../src/upload-chunks.js'

const chunk = (index, total, data, extra = {}) => ({
  kind: 'file', name: 'report.pdf', mime: 'application/pdf',
  chunkIndex: index, chunkTotal: total, data, ...extra,
})

test('file chunks are reassembled in order and submitted once', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submitted = []
  const queue = createUploadChunkQueue({
    timeoutMs: 1_000,
    submit: async (item) => { submitted.push(item); await gate },
    onTimeout: () => { throw new Error('unexpected timeout') },
  })

  const second = queue.add(10, chunk(1, 3, 'JD', { batchId: 'batch-1', index: 0, total: 1 }), 'file-1')
  const third = queue.add(10, chunk(2, 3, 'RA==', { batchId: 'batch-1', index: 0, total: 1 }), 'file-1')
  assert.equal(submitted.length, 0, 'nothing is submitted before every chunk is present')
  const first = queue.add(10, chunk(0, 3, 'QU', { text: 'read this', batchId: 'batch-1', index: 0, total: 1 }), 'file-1')
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(submitted.length, 1)
  assert.deepEqual(submitted[0], {
    chatId: 10,
    actionId: 'file-1',
    upload: {
      kind: 'file', name: 'report.pdf', mime: 'application/pdf', data: 'QUJDRA==',
      text: 'read this', batchId: 'batch-1', index: 0, total: 1,
    },
  })

  let settled = false
  void Promise.all([first, second, third]).then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(settled, false, 'all chunk waiters wait for the shared submission')
  release()
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true])
  queue.dispose()
})

test('an incomplete file times out without submitting the partial data', async () => {
  let submitted = 0
  let timedOut
  const queue = createUploadChunkQueue({
    timeoutMs: 20,
    submit: async () => { submitted += 1 },
    onTimeout: (info) => { timedOut = info },
  })
  const done = queue.add(10, chunk(0, 2, 'QQ=='), 'file-2')
  assert.equal(await done, false)
  assert.equal(submitted, 0)
  assert.deepEqual(timedOut, { chatId: 10, actionId: 'file-2', received: 1, total: 2 })
  queue.dispose()
})

test('chunk validation rejects invalid counts and inconsistent duplicate parts', () => {
  const queue = createUploadChunkQueue({ timeoutMs: 1_000, submit: async () => {} })
  assert.throws(() => queue.add(10, chunk(0, 1, 'QQ=='), 'file-3'), /分片数量超出上限/)
  assert.throws(() => queue.add(10, chunk(0, MAX_UPLOAD_FILE_CHUNKS + 1, 'QQ=='), 'file-3'), /分片数量超出上限/)
  const first = queue.add(10, chunk(0, 2, 'QQ=='), 'file-4')
  assert.equal(queue.add(10, chunk(0, 2, 'QQ=='), 'file-4'), first, 'the same chunk is idempotent')
  assert.throws(() => queue.add(10, chunk(0, 2, 'Qg=='), 'file-4'), /重复的序号/)
  assert.throws(() => queue.add(10, { ...chunk(1, 2, 'Qg=='), name: 'other.pdf' }, 'file-4'), /文件名不一致/)
  queue.dispose()
})

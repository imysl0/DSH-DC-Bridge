import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUploadBatchQueue } from '../src/upload-batch.js'

const part = (index, name, extra = {}) => ({
  batchId: 'batch-1', index, total: 2, kind: 'image', name,
  mime: 'image/jpeg', data: 'QQ==', ...extra,
})

test('upload batches are submitted once in app order regardless of arrival order', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const submitted = []
  const queue = createUploadBatchQueue({
    timeoutMs: 1_000,
    submit: async (batch) => { submitted.push(batch); await gate; return true },
    onTimeout: () => { throw new Error('unexpected timeout') },
  })

  const first = queue.add(10, part(1, 'second.jpg', { text: 'ignored on a non-first part' }), 'action-2')
  const second = queue.add(10, part(0, 'first.jpg', { text: '这是说明' }), 'action-1')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(submitted.length, 1)
  assert.deepEqual(submitted[0].uploads.map((upload) => upload.name), ['first.jpg', 'second.jpg'])
  assert.equal(submitted[0].caption, '这是说明')
  assert.equal(submitted[0].chatId, 10)
  assert.equal(submitted[0].batchId, 'batch-1')

  let settled = false
  void Promise.all([first, second]).then(() => { settled = true })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(settled, false, 'the parts wait for the shared batch submission')
  release()
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  queue.dispose()
})

test('an incomplete upload batch times out without submitting anything', async () => {
  let submitted = 0
  let timedOut
  const queue = createUploadBatchQueue({
    timeoutMs: 20,
    submit: async () => { submitted += 1 },
    onTimeout: (info) => { timedOut = info },
  })
  const done = queue.add(10, part(0, 'first.jpg', { text: 'caption' }), 'action-1')
  assert.equal(await done, false)
  assert.equal(submitted, 0)
  assert.deepEqual(timedOut, { chatId: 10, batchId: 'batch-1', received: 1, total: 2 })
  queue.dispose()
})

test('a duplicate batch index is rejected, and submit errors reject every waiter', async () => {
  const queue = createUploadBatchQueue({ timeoutMs: 1_000, submit: async () => { throw new Error('boom') } })
  assert.throws(() => queue.add(10, { ...part(0, 'x.jpg'), total: 31 }, 'too-many'), /超出上限/)
  const first = queue.add(10, part(1, 'second.jpg'), 'action-2')
  assert.throws(() => queue.add(10, part(1, 'again.jpg'), 'another-action'), /重复的序号/)
  const second = queue.add(10, part(0, 'first.jpg'), 'action-1')
  await assert.rejects(Promise.all([first, second]), /boom/)
  queue.dispose()
})

test('a batch can mix a generic file with images', async () => {
  const submitted = []
  const queue = createUploadBatchQueue({ timeoutMs: 1_000, submit: async (batch) => { submitted.push(batch) } })
  const file = { ...part(1, 'report.pdf'), kind: 'file', mime: 'application/pdf' }
  await Promise.all([
    queue.add(10, part(0, 'shot.jpg'), 'action-1'),
    queue.add(10, file, 'action-2'),
  ])
  assert.deepEqual(submitted[0].uploads.map((upload) => upload.kind), ['image', 'file'])
  queue.dispose()
})

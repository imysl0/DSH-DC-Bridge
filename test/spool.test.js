import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createSpool } from '../src/spool.js'

/** @returns a directory for one test's spool. */
async function scratch() {
  return mkdtemp(join(tmpdir(), 'dsh-spool-'))
}

/** Write one request the way the command line does. */
async function request(dir, id, op) {
  await writeFile(join(dir, `${id}.json`), JSON.stringify({ op, id, createdAt: Date.now() }) + '\n')
}

/** Wait for one result file and return its parsed body. */
async function result(dir, id, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  const path = join(dir, `${id}.result.json`)
  for (;;) {
    try {
      return JSON.parse(await readFile(path, 'utf8'))
    } catch {
      if (Date.now() > deadline) throw new Error(`no result for ${id}`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}

test('a request that never settles fails on its own timeout instead of blocking the queue', async () => {
  const dir = await scratch()
  const started = Date.now()
  const spool = createSpool({
    dir,
    intervalMs: 20,
    timeoutMs: 80,
    ready: () => true,
    onError: () => {},
    handle: async (payload) => {
      if (payload.op === 'stuck') return new Promise(() => {})
      return { op: payload.op, ok: true }
    },
  })
  await spool.start()
  try {
    await request(dir, '1-stuck', 'stuck')
    const stuck = await result(dir, '1-stuck')
    assert.equal(stuck.ok, false)
    assert.match(stuck.error, /timed out after/u)
    assert.ok(Date.now() - started < 2_000, 'the timeout is short, not the 30 s default')

    // The drain is not wedged: the next request still runs.
    await request(dir, '2-next', 'next')
    const next = await result(dir, '2-next')
    assert.deepEqual(next, { ok: true, result: { op: 'next', ok: true } })
  } finally {
    spool.stop()
  }
})

test('a request left over from a previous process is reclaimed on start', async () => {
  const dir = await scratch()
  const seen = []
  await writeFile(join(dir, '9-orphan.processing'), JSON.stringify({ op: 'status', id: '9-orphan' }) + '\n')
  const spool = createSpool({
    dir,
    intervalMs: 20,
    timeoutMs: 500,
    ready: () => true,
    onError: () => {},
    handle: async (payload) => { seen.push(payload.op); return { reclaimed: true } },
  })
  await spool.start()
  try {
    const recovered = await result(dir, '9-orphan')
    assert.deepEqual(recovered, { ok: true, result: { reclaimed: true } })
    assert.deepEqual(seen, ['status'])
  } finally {
    spool.stop()
  }
})

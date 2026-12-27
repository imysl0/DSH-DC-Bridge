/**
 * File spool for requests from outside the Host process (the `dsh-deltachat`
 * command): a sender writes one request file, the running plugin handles it
 * and writes a result file next to it. Senders need no network access to the
 * Host, only write access to the DSH home, and requests wait while the bot is
 * stopped.
 */
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spoolDir } from './constants.js'

/** Result files older than this are removed by the plugin. */
const RESULT_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Write one request atomically.
 * @param request - `{ op, ... }`.
 * @param dir - spool directory.
 * @returns the request id.
 */
export async function enqueue(request, dir = spoolDir()) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`
  const temporary = join(dir, `${id}.tmp`)
  await writeFile(temporary, JSON.stringify({ ...request, id, createdAt: Date.now() }) + '\n', { mode: 0o600 })
  await rename(temporary, join(dir, `${id}.json`))
  return id
}

/**
 * Wait for the plugin's result for one request.
 * @param id - request id from {@link enqueue}.
 * @param timeoutMs - how long to wait.
 * @param dir - spool directory.
 * @returns the result document, or undefined after the timeout.
 */
export async function waitForResult(id, timeoutMs, dir = spoolDir()) {
  const path = join(dir, `${id}.result.json`)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const result = JSON.parse(await readFile(path, 'utf8'))
      await rm(path, { force: true })
      return result
    } catch {
      // Not written yet.
    }
    if (Date.now() >= deadline) return undefined
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * Remove a request that was never picked up.
 * @param id - request id.
 * @param dir - spool directory.
 * @returns true when it was still waiting and is gone now.
 */
export async function withdraw(id, dir = spoolDir()) {
  try {
    await rm(join(dir, `${id}.json`))
    return true
  } catch {
    return false
  }
}

/**
 * Plugin side: handle spooled requests one at a time.
 * @param options - `{ handle, ready, onError, dir, intervalMs, timeoutMs }`:
 *   `handle` resolves one request to its result; `ready` says whether requests
 *   can be handled now; `timeoutMs` fails a request that never settles so one
 *   stuck call cannot block every later command.
 * @returns `{ start, stop, drain }`.
 */
export function createSpool({ handle, ready, onError, dir = spoolDir(), intervalMs = 1000, timeoutMs = 30_000 }) {
  let timer
  let watcher
  let draining
  let again = false
  let running = false
  /** Requests this instance is handling right now; a restart must not pick them up again. */
  const inFlight = new Set()

  async function recover() {
    for (const name of await readdir(dir).catch(() => [])) {
      if (!name.endsWith('.processing')) continue
      const id = name.slice(0, -'.processing'.length)
      if (inFlight.has(id)) continue
      await rename(join(dir, name), join(dir, `${id}.json`)).catch(() => {})
    }
  }

  async function sweep(names) {
    for (const name of names) {
      if (!name.endsWith('.result.json')) continue
      const path = join(dir, name)
      const info = await stat(path).catch(() => undefined)
      if (info !== undefined && Date.now() - info.mtimeMs > RESULT_TTL_MS) await rm(path, { force: true })
    }
  }

  async function drainOnce() {
    if (!ready()) return
    const names = (await readdir(dir).catch(() => [])).sort()
    await sweep(names)
    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith('.result.json')) continue
      if (!ready()) return
      const id = name.slice(0, -'.json'.length)
      const claimed = join(dir, `${id}.processing`)
      try {
        await rename(join(dir, name), claimed)
      } catch {
        continue
      }
      inFlight.add(id)
      let outcome
      try {
        const request = JSON.parse(await readFile(claimed, 'utf8'))
        outcome = { ok: true, result: await handleWithTimeout(request) }
      } catch (error) {
        outcome = { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) }
      }
      try {
        await writeFile(join(dir, `${id}.result.json`), JSON.stringify(outcome) + '\n', { mode: 0o600 })
        await rm(claimed, { force: true })
      } catch (error) {
        onError(error)
      } finally {
        inFlight.delete(id)
      }
    }
  }

  function drain() {
    if (draining !== undefined) {
      again = true
      return draining
    }
    draining = (async () => {
      do {
        again = false
        await drainOnce()
      } while (again)
    })().catch(onError).finally(() => { draining = undefined })
    return draining
  }

  /**
   * Resolve with the request's result, or reject when it takes too long.
   * @param request - parsed request.
   * @returns the handler's result.
   */
  function handleWithTimeout(request) {
    const result = Promise.resolve().then(() => handle(request))
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return result
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`request ${request?.op ?? 'unknown'} timed out after ${Math.round(timeoutMs / 1000)}s`))
      }, timeoutMs)
      timer.unref?.()
      result.then(
        (value) => { clearTimeout(timer); resolve(value) },
        (error) => { clearTimeout(timer); reject(error) },
      )
    })
  }

  async function start() {
    if (running) return
    running = true
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await recover()
    // Stopped while getting ready.
    if (!running) return
    try {
      watcher = watch(dir, () => { void drain() })
      watcher.on('error', () => {})
    } catch {
      // The interval still picks requests up.
    }
    timer = setInterval(() => { void drain() }, intervalMs)
    timer.unref?.()
    void drain()
  }

  function stop() {
    running = false
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
    watcher?.close()
    watcher = undefined
  }

  return { start, stop, drain }
}

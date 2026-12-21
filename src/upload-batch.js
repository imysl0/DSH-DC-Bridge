/**
 * Collect webxdc upload actions that belong to one mini-app send.
 *
 * Delta Chat delivers every webxdc update separately, and the host handles
 * those updates concurrently. The mini-app therefore labels each part with a
 * batch id, its original index and the total count. This collector waits for
 * every index before submitting one ordered prompt to DSH. No partial batch is
 * ever handed to the agent; a missing part is reported by `onTimeout`.
 */

/** How long an incomplete batch stays alive before it is reported and dropped. */
export const UPLOAD_BATCH_TIMEOUT_MS = 120_000
/** The webxdc ack ring keeps 30 ids, so one batch must never exceed that. */
export const MAX_UPLOAD_BATCH_PARTS = 30

/**
 * Create one collector for a bot instance.
 * @param options - `{ submit, onTimeout?, timeoutMs? }`: `submit` receives
 *   `{ chatId, batchId, caption, uploads }` with the uploads in app order.
 * @returns `{ add, dispose }`.
 */
export function createUploadBatchQueue({ submit, onTimeout, timeoutMs = UPLOAD_BATCH_TIMEOUT_MS }) {
  if (typeof submit !== 'function') throw new TypeError('upload batch submit must be a function')
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('upload batch timeout must be a positive number')
  }

  const batches = new Map()
  let closed = false

  const keyOf = (chatId, batchId) => `${chatId}\u0000${batchId}`

  function timeoutBatch(key, batch) {
    if (closed || batches.get(key) !== batch || batch.completing) return
    batches.delete(key)
    batch.timer = undefined
    const info = {
      chatId: batch.chatId, batchId: batch.batchId, received: batch.parts.size, total: batch.total,
    }
    try { onTimeout?.(info) } catch { /* a notification failure must not leave callers hanging */ }
    // Callers only use this to stop waiting for an ack; the notice explains the failure.
    batch.resolve(false)
  }

  function completeBatch(key, batch) {
    if (closed) {
      if (batches.get(key) === batch) batches.delete(key)
      batch.resolve(false)
      return
    }
    batch.completing = true
    if (batch.timer !== undefined) clearTimeout(batch.timer)
    batch.timer = undefined
    const uploads = []
    for (let index = 0; index < batch.total; index++) {
      const part = batch.parts.get(index)
      if (part === undefined) {
        // Defensive only: parts.size === total and every index is validated,
        // so this cannot happen for an intact map.
        finish(key, batch, false, new Error(`附件批次缺少第 ${index + 1} 项`))
        return
      }
      uploads.push(part.upload)
    }
    Promise.resolve()
      .then(() => submit({ chatId: batch.chatId, batchId: batch.batchId, caption: batch.caption, uploads }))
      .then(
        () => finish(key, batch, true),
        (error) => finish(key, batch, false, error),
      )
  }

  function finish(key, batch, ok, error) {
    if (batches.get(key) === batch) batches.delete(key)
    if (ok) batch.resolve(true)
    else batch.reject(error instanceof Error ? error : new Error(String(error)))
  }

  /**
   * Add one arriving part. The returned promise waits until the whole batch
   * has been submitted to DSH, so the webxdc ack is not sent for a part whose
   * batch is still incomplete.
   * @param chatId - chat that owns the webxdc instance.
   * @param upload - the upload action payload.
   * @param actionId - the action id, used to ignore a duplicate part.
   * @returns a promise resolving to `true` on submission, or `false` on timeout.
   */
  function add(chatId, upload, actionId) {
    if (closed) throw new Error('upload batch collector is closed')
    if (upload === null || typeof upload !== 'object') throw new Error('无效的附件批次')
    if (typeof upload.batchId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(upload.batchId)) {
      throw new Error('无效的附件批次 id')
    }
    if (!Number.isSafeInteger(upload.total) || upload.total < 2 || upload.total > MAX_UPLOAD_BATCH_PARTS) {
      throw new Error('附件批次数量超出上限')
    }
    if (!Number.isSafeInteger(upload.index) || upload.index < 0 || upload.index >= upload.total) {
      throw new Error('无效的附件批次序号')
    }
    if (upload.kind !== 'image' && upload.kind !== 'voice') throw new Error('无效的附件类型')
    const key = keyOf(chatId, upload.batchId)
    let batch = batches.get(key)
    if (batch === undefined) {
      let resolve
      let reject
      const done = new Promise((res, rej) => { resolve = res; reject = rej })
      batch = {
        chatId, batchId: upload.batchId, total: upload.total, parts: new Map(), caption: '',
        done, resolve, reject, timer: undefined, completing: false,
      }
      batch.timer = setTimeout(() => timeoutBatch(key, batch), timeoutMs)
      batch.timer.unref?.()
      batches.set(key, batch)
    } else if (batch.total !== upload.total) {
      throw new Error('同一批附件的数量不一致')
    }
    const existing = batch.parts.get(upload.index)
    if (existing !== undefined) {
      if (existing.actionId === actionId) return batch.done
      throw new Error('附件批次收到重复的序号')
    }
    if (upload.index === 0 && typeof upload.text === 'string') batch.caption = upload.text
    batch.parts.set(upload.index, { upload, actionId })
    if (!batch.completing && batch.parts.size === batch.total) completeBatch(key, batch)
    return batch.done
  }

  /** Drop pending batches on plugin unload so their waiters do not leak. */
  function dispose() {
    closed = true
    for (const [key, batch] of batches) {
      if (batch.timer !== undefined) clearTimeout(batch.timer)
      batch.resolve(false)
      batches.delete(key)
    }
  }

  return { add, dispose }
}

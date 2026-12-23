/**
 * Reassemble a file uploaded from the mini-app.
 *
 * A webxdc update is small (about 128 KB), so a normal file is split into
 * indexed base64 chunks by the app. All chunks carry the same action id so
 * the existing upload ack removes the staged file only after the whole file
 * has been reassembled and submitted. No partial file is handed to the agent.
 */

/** How long an incomplete file stays alive before it is reported and dropped. */
export const UPLOAD_CHUNK_TIMEOUT_MS = 120_000
/** Keep one upload comfortably below the webxdc status-update ring limits. */
export const MAX_UPLOAD_FILE_CHUNKS = 64

/**
 * Create one file-chunk collector for a bot instance.
 * @param options - `{ submit, onTimeout?, timeoutMs? }`: `submit` receives
 *   `{ chatId, actionId, upload }` with the complete upload and must return a
 *   promise (or a value) when the upload has been handed to the agent.
 * @returns `{ add, dispose }`.
 */
export function createUploadChunkQueue({ submit, onTimeout, timeoutMs = UPLOAD_CHUNK_TIMEOUT_MS }) {
  if (typeof submit !== 'function') throw new TypeError('upload chunk submit must be a function')
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('upload chunk timeout must be a positive number')
  }

  const uploads = new Map()
  let closed = false
  const keyOf = (chatId, actionId) => `${chatId}\u0000${actionId}`

  function finish(key, transfer, ok, error) {
    if (uploads.get(key) === transfer) uploads.delete(key)
    if (transfer.timer !== undefined) clearTimeout(transfer.timer)
    transfer.timer = undefined
    if (ok) transfer.resolve(true)
    else transfer.reject(error instanceof Error ? error : new Error(String(error)))
  }

  function timeoutUpload(key, transfer) {
    if (closed || uploads.get(key) !== transfer || transfer.completing) return
    uploads.delete(key)
    transfer.timer = undefined
    try {
      onTimeout?.({ chatId: transfer.chatId, actionId: transfer.actionId, received: transfer.parts.size, total: transfer.total })
    } catch { /* a notification failure must not leave callers hanging */ }
    transfer.resolve(false)
  }

  function completeUpload(key, transfer) {
    transfer.completing = true
    if (transfer.timer !== undefined) clearTimeout(transfer.timer)
    transfer.timer = undefined

    let data = ''
    for (let index = 0; index < transfer.total; index++) {
      const part = transfer.parts.get(index)
      if (part === undefined) {
        finish(key, transfer, false, new Error(`文件分片缺少第 ${index + 1} 段`))
        return
      }
      data += part.upload.data
    }
    const upload = { kind: 'file', name: transfer.name, mime: transfer.mime, data }
    if (transfer.caption.length > 0) upload.text = transfer.caption
    if (transfer.firstBatch !== undefined) {
      upload.batchId = transfer.firstBatch.batchId
      upload.index = transfer.firstBatch.index
      upload.total = transfer.firstBatch.total
    }

    Promise.resolve()
      .then(() => submit({ chatId: transfer.chatId, actionId: transfer.actionId, upload }))
      .then(
        () => finish(key, transfer, true),
        (error) => finish(key, transfer, false, error),
      )
  }

  function add(chatId, upload, actionId) {
    if (closed) throw new Error('upload chunk collector is closed')
    if (upload === null || typeof upload !== 'object') throw new Error('无效的文件分片')
    if (upload.kind !== 'file') throw new Error('无效的文件分片类型')
    if (typeof actionId !== 'string' || actionId.length === 0) throw new Error('缺少文件分片动作 id')
    const total = upload.chunkTotal
    const index = upload.chunkIndex
    if (!Number.isSafeInteger(total) || total < 2 || total > MAX_UPLOAD_FILE_CHUNKS) throw new Error('文件分片数量超出上限')
    if (!Number.isSafeInteger(index) || index < 0 || index >= total) throw new Error('无效的文件分片序号')
    if (typeof upload.name !== 'string' || upload.name.length === 0) throw new Error('缺少文件名')
    if (typeof upload.mime !== 'string' || upload.mime.length === 0) throw new Error('缺少文件类型')
    if (typeof upload.data !== 'string' || upload.data.length === 0) throw new Error('文件分片为空')

    const key = keyOf(chatId, actionId)
    let transfer = uploads.get(key)
    if (transfer === undefined) {
      let resolve
      let reject
      const done = new Promise((res, rej) => { resolve = res; reject = rej })
      transfer = {
        chatId, actionId, total, name: upload.name, mime: upload.mime, caption: '',
        parts: new Map(), done, resolve, reject, timer: undefined, completing: false,
      }
      transfer.timer = setTimeout(() => timeoutUpload(key, transfer), timeoutMs)
      uploads.set(key, transfer)
    } else {
      if (transfer.total !== total) throw new Error('同一文件的分片数量不一致')
      if (transfer.name !== upload.name) throw new Error('同一文件的分片文件名不一致')
      if (transfer.mime !== upload.mime) throw new Error('同一文件的分片类型不一致')
    }

    const existing = transfer.parts.get(index)
    if (existing !== undefined) {
      if (existing.actionId === actionId && existing.upload.data === upload.data) return transfer.done
      throw new Error('文件分片收到重复的序号')
    }
    if (index === 0 && typeof upload.text === 'string') transfer.caption = upload.text
    if (transfer.firstBatch === undefined
      && typeof upload.batchId === 'string'
      && Number.isSafeInteger(upload.index)
      && Number.isSafeInteger(upload.total)) {
      transfer.firstBatch = { batchId: upload.batchId, index: upload.index, total: upload.total }
    }
    transfer.parts.set(index, { upload, actionId })
    if (!transfer.completing && transfer.parts.size === transfer.total) completeUpload(key, transfer)
    return transfer.done
  }

  /** Drop pending uploads on plugin unload so their waiters do not leak. */
  function dispose() {
    closed = true
    for (const [key, transfer] of uploads) {
      if (transfer.timer !== undefined) clearTimeout(transfer.timer)
      transfer.resolve(false)
      uploads.delete(key)
    }
  }

  return { add, dispose }
}

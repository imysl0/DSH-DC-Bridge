/**
 * Optional webxdc realtime lane for Purple Whale.
 *
 * The durable status-update channel stays authoritative for state and actions.
 * This module only forwards short-lived reasoning frames from DSH's
 * agent/assistant-stream to currently connected mini-app peers. Nothing here
 * is written to the store, a snapshot or a chat: a frame that misses every
 * connected peer is gone. The channel is per webxdc instance and is only
 * enabled for a one-to-one chat; group members must never receive reasoning
 * meant for another participant.
 *
 * Wire format (JSON encoded to UTF-8, realtime data is binary):
 *   app → bot: { v: 1, scope: 'dsh-dc-rt', rt: 'hello' | 'ping' | 'bye', nonce }
 *   bot → app: { v: 1, scope: 'dsh-dc-rt', rt: 'ready' | 'pong', nonce }
 *   bot → app: { v: 1, scope: 'dsh-dc-rt', rt: 'think', op: 'start' | 'delta' |
 *               'end' | 'clear', sessionId, ... }
 *
 * `delta` has an `attemptId` and a zero-based per-attempt `seq`. A gap means
 * the receiver must not pretend its partial text is complete. `at` is the
 * sender's clock and lets the app tell a newly committed state snapshot from
 * an older one without comparing clocks across devices.
 */

/** JSON scope shared with webxdc/realtime.js. */
export const REALTIME_SCOPE = 'dsh-dc-rt'

/** webxdc realtime data items are limited to 128000 bytes. */
const MAX_DATA_BYTES = 128_000
/** A coalesced reasoning frame stays far below that limit, even with CJK text. */
const MAX_DELTA_CHARS = 6_000
const DEFAULT_STREAM_INTERVAL_MS = 120
const DEFAULT_CONNECTION_TTL_MS = 15_000
const ADVERTISEMENT_COOLDOWN_MS = 1_500

/**
 * Split text on code-unit boundaries without cutting a surrogate pair in half.
 * @param {string} text - reasoning text.
 * @param {number} [maxChars] - maximum UTF-16 code units per frame.
 * @returns {string[]} non-empty parts.
 */
function splitText(text, maxChars = MAX_DELTA_CHARS) {
  const parts = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + maxChars)
    if (end < text.length) {
      const last = text.charCodeAt(end - 1)
      const next = text.charCodeAt(end)
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1
    }
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

/**
 * @param deps - host adapters. `resolveInstance(msgId)` discovers and registers
 *   an unknown webxdc message, `instanceForChat(chatId)` reads the current
 *   instance, `sessionIdForChat(chatId)` reads its bound DSH session,
 *   `chatsForSession(sessionId)` lists every chat bound to it and
 *   `isEligibleChat(chatId)` answers whether realtime is allowed for the chat
 *   (the bridge restricts it to one-to-one chats).
 * @returns `{ start, stop, onSessionEvent, forgetMessage }`.
 */
export function createRealtimeBridge({
  ctx,
  requireRuntime,
  resolveInstance,
  instanceForChat,
  sessionIdForChat,
  chatsForSession,
  isEligibleChat,
  reportError = () => {},
  warn = () => {},
  streamIntervalMs = DEFAULT_STREAM_INTERVAL_MS,
  connectionTtlMs = DEFAULT_CONNECTION_TTL_MS,
  now = () => Date.now(),
}) {
  /** webxdc instance message id → `{ chatId, nonces: Map<nonce, lastSeen> }`. */
  const connections = new Map()
  /** session id → the attempt whose reasoning may still be arriving. */
  const attempts = new Map()
  /** chat id → whether the one-to-one restriction accepted it (stable per chat). */
  const eligible = new Map()
  /** webxdc instance message id → last advertisement we sent. */
  const advertised = new Map()
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let started = false
  let accountId
  let disposeStream

  /** @returns the current runtime, or undefined while the bot is stopping. */
  function runtime() {
    try {
      return requireRuntime()
    } catch {
      return undefined
    }
  }

  /** @returns whether `value` looks like a handshake nonce rather than arbitrary peer input. */
  function validNonce(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 200
  }

  /** @returns a parsed realtime message, or undefined for non-protocol data. */
  function decode(data) {
    let bytes
    if (data instanceof Uint8Array) bytes = data
    else if (Array.isArray(data)) bytes = Uint8Array.from(data)
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data)
    else return undefined
    if (bytes.length === 0 || bytes.length > MAX_DATA_BYTES) return undefined
    try {
      const value = JSON.parse(decoder.decode(bytes))
      if (value === null || typeof value !== 'object' || value.v !== 1 || value.scope !== REALTIME_SCOPE) return undefined
      return value
    } catch {
      return undefined
    }
  }

  /** @returns the raw UTF-8 bytes for one protocol frame. */
  function encode(frame) {
    return Array.from(encoder.encode(JSON.stringify(frame)))
  }

  /** Send one frame; realtime has no delivery result, so failures are only logged. */
  function send(msgId, frame) {
    if (!started) return false
    const bytes = encode(frame)
    if (bytes.length > MAX_DATA_BYTES) {
      warn(`webxdc realtime frame too large for message ${msgId}: ${bytes.length} bytes`)
      return false
    }
    const current = runtime()
    if (current === undefined) return false
    void current.dc.rpc.sendWebxdcRealtimeData(current.accountId, msgId, bytes).catch((error) => {
      warn(`webxdc realtime send to ${msgId}: ${error?.message ?? String(error)}`)
    })
    return true
  }

  /** @returns a currently allowed chat for an instance, or undefined. */
  async function allowedChat(msgId) {
    let chatId
    try {
      chatId = await resolveInstance(msgId)
    } catch (error) {
      reportError('webxdc realtime instance', error)
      return undefined
    }
    if (chatId === undefined) return undefined
    const key = String(chatId)
    if (!eligible.has(key)) {
      try {
        eligible.set(key, (await isEligibleChat(chatId)) === true)
      } catch (error) {
        reportError('webxdc realtime eligibility', error)
        eligible.set(key, false)
      }
    }
    return eligible.get(key) === true ? chatId : undefined
  }

  /** Drop expired peers; @returns whether any live peer remains. */
  function live(connection) {
    const cutoff = now() - connectionTtlMs
    for (const [nonce, seen] of connection.nonces) {
      if (seen < cutoff) connection.nonces.delete(nonce)
    }
    return connection.nonces.size > 0
  }

  /** @returns the connection record for an instance, creating it on first use. */
  function connectionOf(msgId, chatId) {
    let connection = connections.get(msgId)
    if (connection === undefined) {
      connection = { chatId, nonces: new Map() }
      connections.set(msgId, connection)
    } else {
      connection.chatId = chatId
    }
    return connection
  }

  /** Reply to one hello/ping; replies carry the nonce that asked. */
  async function handleData(event) {
    if (!started) return
    const msgId = Number(event?.msgId)
    if (!Number.isSafeInteger(msgId) || msgId <= 0) return
    const chatId = await allowedChat(msgId)
    if (chatId === undefined) return
    const frame = decode(event?.data)
    if (frame === undefined || typeof frame.rt !== 'string' || !validNonce(frame.nonce)) return
    const connection = connectionOf(msgId, chatId)
    if (frame.rt === 'hello') {
      connection.nonces.set(frame.nonce, now())
      send(msgId, { v: 1, scope: REALTIME_SCOPE, rt: 'ready', nonce: frame.nonce })
      return
    }
    if (frame.rt === 'ping') {
      if (!connection.nonces.has(frame.nonce)) return
      connection.nonces.set(frame.nonce, now())
      send(msgId, { v: 1, scope: REALTIME_SCOPE, rt: 'pong', nonce: frame.nonce })
      return
    }
    if (frame.rt === 'bye') {
      connection.nonces.delete(frame.nonce)
      if (connection.nonces.size === 0) connections.delete(msgId)
    }
  }

  /**
   * A joined app advertises itself; answer with our own advertisement so the
   * core can connect the bot side, which has no webview.
   */
  async function handleAdvertisement(event) {
    if (!started) return
    const msgId = Number(event?.msgId)
    if (!Number.isSafeInteger(msgId) || msgId <= 0) return
    if ((await allowedChat(msgId)) === undefined) return
    const previous = advertised.get(msgId)
    if (previous !== undefined && now() - previous < ADVERTISEMENT_COOLDOWN_MS) return
    advertised.set(msgId, now())
    try {
      const current = runtime()
      if (current === undefined) return
      await current.dc.rpc.sendWebxdcRealtimeAdvertisement(current.accountId, msgId)
    } catch (error) {
      warn(`webxdc realtime advertisement for ${msgId}: ${error?.message ?? String(error)}`)
    }
  }

  /** @returns the instances that may receive this session's live reasoning now. */
  function targets(sessionId) {
    const result = []
    let chatIds
    try {
      chatIds = chatsForSession(sessionId)
    } catch {
      return result
    }
    for (const chatId of Array.isArray(chatIds) ? chatIds : []) {
      let currentSession
      try {
        currentSession = sessionIdForChat(chatId)
      } catch {
        continue
      }
      // Switching a chat to another session must stop the old session's stream
      // there; the app shows one session at a time.
      if (currentSession !== sessionId) continue
      let msgId
      try {
        msgId = instanceForChat(chatId)
      } catch {
        continue
      }
      if (msgId === undefined) continue
      const connection = connections.get(msgId)
      if (connection === undefined || !live(connection)) {
        if (connection !== undefined) connections.delete(msgId)
        continue
      }
      result.push(msgId)
    }
    return result
  }

  /** Send one think frame to every eligible instance of a session. */
  function broadcast(sessionId, frame, to = targets(sessionId)) {
    for (const msgId of to) send(msgId, frame)
  }

  /** Send the pending reasoning buffer after the coalescing interval. */
  function flush(sessionId) {
    const active = attempts.get(sessionId)
    if (active === undefined) return
    if (active.timer !== undefined) {
      clearTimeout(active.timer)
      active.timer = undefined
    }
    if (active.buffer.length === 0) return
    const text = active.buffer
    active.buffer = ''
    const to = targets(sessionId)
    if (to.length === 0) {
      // Nobody is listening right now: do not turn the thought into durable
      // state just to deliver it later. A future attempt may start fresh.
      active.started = false
      active.seq = 0
      return
    }
    if (!active.started) {
      active.started = true
      active.seq = 0
      broadcast(sessionId, {
        v: 1, scope: REALTIME_SCOPE, rt: 'think', op: 'start', sessionId,
        attemptId: active.attemptId, turn: active.turn, step: active.step,
        seq: active.seq, at: now(),
      }, to)
    }
    for (const part of splitText(text)) {
      broadcast(sessionId, {
        v: 1, scope: REALTIME_SCOPE, rt: 'think', op: 'delta', sessionId,
        attemptId: active.attemptId, turn: active.turn, step: active.step,
        seq: active.seq, text: part, at: now(),
      }, to)
      active.seq += 1
    }
  }

  /** Clear the live reasoning of a session without storing it anywhere. */
  function clearReasoning(sessionId) {
    const active = attempts.get(sessionId)
    if (active?.timer !== undefined) clearTimeout(active.timer)
    attempts.delete(sessionId)
    broadcast(sessionId, { v: 1, scope: REALTIME_SCOPE, rt: 'think', op: 'clear', sessionId, at: now() })
  }

  /**
   * Consume DSH's transient assistant stream. Only reasoning-delta chunks
   * matter: the durable answer and all controls still travel as updates.
   */
  function onAssistantStream(agent, frame) {
    const sessionId = agent?.session?.id
    if (!started || typeof sessionId !== 'string' || frame === null || typeof frame !== 'object') return
    if (frame.type === 'start') {
      const previous = attempts.get(sessionId)
      if (previous?.timer !== undefined) clearTimeout(previous.timer)
      const active = {
        attemptId: frame.attemptId, turn: frame.turn, step: frame.step,
        buffer: '', seq: 0, started: false, timer: undefined,
      }
      attempts.set(sessionId, active)
      // Starting a new attempt replaces any text from the previous one in the
      // app; if there is already a realtime listener, announce the new attempt
      // even when this model returns no reasoning at all.
      const to = targets(sessionId)
      if (to.length > 0) {
        active.started = true
        broadcast(sessionId, {
          v: 1, scope: REALTIME_SCOPE, rt: 'think', op: 'start', sessionId,
          attemptId: active.attemptId, turn: active.turn, step: active.step,
          seq: active.seq, at: now(),
        }, to)
      }
      return
    }
    const active = attempts.get(sessionId)
    if (active === undefined || active.attemptId !== frame.attemptId) return
    if (frame.type === 'chunk') {
      const chunk = frame.chunk
      if (chunk?.type !== 'reasoning-delta' || typeof chunk.text !== 'string' || chunk.text.length === 0) return
      active.buffer += chunk.text
      if (active.buffer.length >= MAX_DELTA_CHARS) flush(sessionId)
      else if (active.timer === undefined) {
        active.timer = setTimeout(() => {
          active.timer = undefined
          flush(sessionId)
        }, streamIntervalMs)
        active.timer.unref?.()
      }
      return
    }
    if (frame.type === 'end') {
      flush(sessionId)
      if (active.started) {
        broadcast(sessionId, {
          v: 1, scope: REALTIME_SCOPE, rt: 'think', op: 'end', sessionId,
          attemptId: active.attemptId, turn: active.turn, step: active.step,
          outcome: frame.outcome?.kind === 'abandoned' ? 'abandoned' : 'committed',
          at: now(),
        })
      }
      attempts.delete(sessionId)
    }
  }

  /**
   * Observe durable turn boundaries. A turn end clears the last visible
   * reasoning even when no assistant-stream end was seen (for example after a
   * reconnect or a plugin reload); a turn start drops stale attempt state.
   */
  function onSessionEvent(session, event) {
    const sessionId = session?.id
    if (!started || typeof sessionId !== 'string') return
    if (event?.type === 'turn/end') clearReasoning(sessionId)
    else if (event?.type === 'turn/start') {
      const active = attempts.get(sessionId)
      if (active?.timer !== undefined) clearTimeout(active.timer)
      attempts.delete(sessionId)
    }
  }

  /** Forget an instance that was deleted or replaced in its chat. */
  function forgetMessage(msgId) {
    if (!connections.delete(msgId)) return
    try {
      const current = runtime()
      if (current === undefined) return
      void current.dc.rpc.leaveWebxdcRealtime(current.accountId, msgId).catch(() => {})
    } catch { /* shutdown */ }
  }

  /**
   * @returns whether the chat's current mini-app instance has a live realtime
   *   peer, so a progress snapshot would actually reach someone.
   */
  function canReach(chatId) {
    let msgId
    try {
      msgId = instanceForChat(chatId)
    } catch {
      return false
    }
    if (msgId === undefined) return false
    const connection = connections.get(msgId)
    return connection !== undefined && live(connection)
  }

  /**
   * Send an ephemeral state snapshot over the realtime lane. It is never
   * stored: when no peer is listening the caller falls back to a durable push.
   * @param chatId - chat id.
   * @param payload - the snapshot object (same shape as a status update).
   * @returns whether the frame was accepted for sending.
   */
  function sendSnapshot(chatId, payload) {
    if (!started) return false
    let msgId
    try {
      msgId = instanceForChat(chatId)
    } catch {
      return false
    }
    if (msgId === undefined) return false
    const connection = connections.get(msgId)
    if (connection === undefined || !live(connection)) return false
    return send(msgId, { v: 1, scope: REALTIME_SCOPE, rt: 'snap', payload })
  }

  /** Start listening: core realtime events plus the DSH reasoning stream. */
  function start(dc, account) {
    if (started) return
    started = true
    accountId = account
    dc.on('WebxdcRealtimeData', (eventAccount, event) => {
      if (eventAccount === accountId) void handleData(event).catch((error) => reportError('webxdc realtime data', error))
    })
    dc.on('WebxdcRealtimeAdvertisementReceived', (eventAccount, event) => {
      if (eventAccount === accountId) void handleAdvertisement(event).catch((error) => reportError('webxdc realtime advertisement', error))
    })
    if (typeof ctx?.on === 'function') {
      disposeStream = ctx.on('agent/assistant-stream', ({ agent, frame }) => onAssistantStream(agent, frame), { global: true })
    }
  }

  /** Stop listening, drop every timer and release joined gossip channels. */
  function stop() {
    if (!started) return
    started = false
    if (typeof disposeStream === 'function') disposeStream()
    disposeStream = undefined
    for (const active of attempts.values()) if (active.timer !== undefined) clearTimeout(active.timer)
    attempts.clear()
    let current
    try { current = runtime() } catch { current = undefined }
    for (const msgId of connections.keys()) {
      try {
        if (current !== undefined) void current.dc.rpc.leaveWebxdcRealtime(current.accountId, msgId).catch(() => {})
      } catch { /* shutdown */ }
    }
    connections.clear()
    eligible.clear()
    advertised.clear()
    accountId = undefined
  }

  return { start, stop, onSessionEvent, forgetMessage, canReach, sendSnapshot }
}

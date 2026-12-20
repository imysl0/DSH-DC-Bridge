import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { createRealtimeBridge, REALTIME_SCOPE } from '../src/realtime.js'

const clientSource = await readFile(new URL('../webxdc/realtime.js', import.meta.url), 'utf8')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A tiny deterministic clock for the mini-app controller. */
function makeClock() {
  let current = 0
  let nextId = 1
  const tasks = new Map()
  function add(fn, ms, every) {
    const id = nextId++
    tasks.set(id, { fn, at: current + Math.max(0, ms), every })
    return id
  }
  return {
    now: () => current,
    setTimeout: (fn, ms) => add(fn, ms, null),
    setInterval: (fn, ms) => add(fn, ms, Math.max(1, ms)),
    clear: (id) => tasks.delete(id),
    advance(ms) {
      const end = current + ms
      for (;;) {
        let chosen
        for (const [id, task] of tasks) {
          if (task.at <= end && (chosen === undefined || task.at < chosen.task.at)) chosen = { id, task }
        }
        if (chosen === undefined) break
        current = chosen.task.at
        if (chosen.task.every === null) tasks.delete(chosen.id)
        else chosen.task.at += chosen.task.every
        chosen.task.fn()
      }
      current = end
    },
  }
}

/** Load webxdc/realtime.js with a fake webxdc host and deterministic timers. */
function clientHarness({ api = true, timing } = {}) {
  const clock = makeClock()
  const frames = []
  const joined = { count: 0, left: 0 }
  let listener
  let nonce = 0
  const host = {}
  if (api) {
    host.joinRealtimeChannel = () => {
      joined.count += 1
      return {
        setListener(fn) { listener = fn },
        send(data) { frames.push({ live: true, ...JSON.parse(decoder.decode(data)) }) },
        leave() { joined.left += 1; listener = undefined },
      }
    }
  }
  const window = { webxdc: host, TextEncoder, TextDecoder }
  const sandbox = {
    window, TextEncoder, TextDecoder, console,
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    setInterval: (fn, ms) => clock.setInterval(fn, ms),
    clearTimeout: (id) => clock.clear(id),
    clearInterval: (id) => clock.clear(id),
  }
  vm.createContext(sandbox)
  vm.runInContext(clientSource, sandbox)
  const phases = []
  const thinking = []
  const controller = window.DSHRealtime.create({
    host,
    now: clock.now,
    makeNonce: () => `n${++nonce}`,
    timing: timing ?? { helloRetryMs: 20, connectTimeoutMs: 80, pingMs: 20, staleMs: 45, watchdogMs: 5 },
    onChange: (phase, reason) => phases.push({ phase, reason }),
    onThinking: (frame) => thinking.push(frame),
  })
  function deliver(frame) {
    if (listener === undefined) throw new Error('no realtime listener')
    listener(encoder.encode(JSON.stringify({ v: 1, scope: REALTIME_SCOPE, ...frame })))
  }
  return { controller, clock, frames, phases, thinking, host, joined, deliver }
}

test('mini-app realtime: hello/ready handshake, heartbeat, live frames and fallback', () => {
  const t = clientHarness()
  assert.equal(t.controller.getPhase(), 'disabled')

  t.controller.setEnabled(true)
  assert.equal(t.controller.getPhase(), 'connecting')
  assert.equal(t.joined.count, 1)
  assert.equal(t.frames[0].rt, 'hello')
  const nonce = t.frames[0].nonce

  // A ready for another channel generation is not our handshake.
  t.deliver({ rt: 'ready', nonce: 'someone-else' })
  assert.equal(t.controller.getPhase(), 'connecting')
  t.deliver({ rt: 'ready', nonce })
  assert.equal(t.controller.getPhase(), 'connected')
  t.deliver({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a1', seq: 0 })
  assert.equal(t.thinking.length, 1, 'think frames reach the app only after ready')

  // Heartbeat: a ping goes out and a pong keeps the channel alive.
  t.clock.advance(20)
  assert.ok(t.frames.some((frame) => frame.rt === 'ping' && frame.nonce === nonce))
  t.deliver({ rt: 'pong', nonce })
  t.clock.advance(20)
  t.deliver({ rt: 'pong', nonce })
  assert.equal(t.controller.getPhase(), 'connected')

  // Without pongs the app falls back instead of claiming a live connection.
  t.clock.advance(80)
  assert.equal(t.controller.getPhase(), 'fallback')
  assert.ok(t.joined.left >= 1, 'the failed channel is released')

  // It can try again, on a fresh generation, without changing the preference.
  t.controller.retry()
  assert.equal(t.controller.getPhase(), 'connecting')
  assert.equal(t.joined.count, 2)
  assert.notEqual(t.frames.findLast((frame) => frame.rt === 'hello').nonce, nonce)
})

test('mini-app realtime: missing API, hidden page, and shutdown use the fallback path', () => {
  const unsupported = clientHarness({ api: false })
  unsupported.controller.setEnabled(true)
  assert.equal(unsupported.controller.getPhase(), 'unsupported')
  // Late webxdc injection is picked up by retry/visibility.
  unsupported.host.joinRealtimeChannel = () => ({ setListener() {}, send() {}, leave() {} })
  unsupported.controller.retry()
  assert.equal(unsupported.controller.getPhase(), 'connecting')
  unsupported.controller.destroy()
  assert.equal(unsupported.controller.getPhase(), 'disabled')

  const t = clientHarness()
  t.controller.setEnabled(true)
  const nonce = t.frames[0].nonce
  t.deliver({ rt: 'ready', nonce })
  assert.equal(t.controller.getPhase(), 'connected')
  t.controller.setVisible(false)
  assert.equal(t.controller.getPhase(), 'waiting')
  assert.equal(t.joined.left, 1)
  assert.equal(t.frames.at(-1).rt, 'bye')
  t.controller.setVisible(true)
  assert.equal(t.controller.getPhase(), 'connecting')
  assert.equal(t.joined.count, 2)

  // Turning the feature off releases the channel and stays off.
  t.controller.setEnabled(false)
  assert.equal(t.controller.getPhase(), 'disabled')
  assert.equal(t.controller.isEnabled(), false)
})

/** Host adapter for the bot-side realtime bridge, with only the used RPCs. */
function botHarness() {
  const clock = { value: 1_000 }
  const messages = []
  const advertisements = []
  const left = []
  const dcHandlers = new Map()
  let streamHandler
  const bindings = {
    11: { msgId: 555, session: 'session-1' },
    12: { msgId: 556, session: 'session-1' },
  }
  const rpc = {
    sendWebxdcRealtimeData: async (account, msgId, data) => {
      messages.push({ account, msgId, frame: JSON.parse(decoder.decode(Uint8Array.from(data))) })
    },
    sendWebxdcRealtimeAdvertisement: async (_account, msgId) => { advertisements.push(msgId) },
    leaveWebxdcRealtime: async (_account, msgId) => { left.push(msgId) },
  }
  const dc = {
    on(name, handler) { dcHandlers.set(name, [...(dcHandlers.get(name) ?? []), handler]) },
    rpc,
  }
  const bridge = createRealtimeBridge({
    ctx: {
      on(name, handler) {
        if (name === 'agent/assistant-stream') streamHandler = handler
        return () => { streamHandler = undefined }
      },
    },
    requireRuntime: () => ({ accountId: 7, dc }),
    resolveInstance: async (msgId) => msgId === 555 ? 11 : msgId === 556 ? 12 : undefined,
    instanceForChat: (chatId) => bindings[chatId]?.msgId,
    sessionIdForChat: (chatId) => bindings[chatId]?.session,
    chatsForSession: (sessionId) => Object.keys(bindings).filter((chatId) => bindings[chatId].session === sessionId).map(Number),
    isEligibleChat: async (chatId) => chatId === 11,
    warn: () => {},
    reportError: () => {},
    streamIntervalMs: 20,
    connectionTtlMs: 100,
    now: () => clock.value,
  })
  bridge.start(dc, 7)
  function emit(name, account, event) {
    for (const handler of dcHandlers.get(name) ?? []) handler(account, event)
  }
  function data(msgId, frame) {
    emit('WebxdcRealtimeData', 7, { msgId, data: Array.from(encoder.encode(JSON.stringify({ v: 1, scope: REALTIME_SCOPE, ...frame }))) })
  }
  function stream(frame) {
    assert.ok(streamHandler, 'agent/assistant-stream listener is registered')
    streamHandler({ agent: { session: { id: 'session-1' } }, frame })
  }
  return { bridge, clock, messages, advertisements, left, emit, data, stream }
}

test('bot realtime: one-to-one handshake, coalesced reasoning, and the clear at turn end', async () => {
  const t = botHarness()
  t.emit('WebxdcRealtimeAdvertisementReceived', 7, { msgId: 555 })
  await sleep(5)
  assert.deepEqual(t.advertisements, [555])

  t.data(555, { rt: 'hello', nonce: 'app-1' })
  await sleep(5)
  assert.deepEqual(t.messages.filter((entry) => entry.msgId === 555).map((entry) => entry.frame.rt), ['ready'])
  t.data(555, { rt: 'ping', nonce: 'app-1' })
  await sleep(5)
  assert.equal(t.messages.at(-1).frame.rt, 'pong')

  t.stream({ type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 1 })
  let think = t.messages.filter((entry) => entry.frame.rt === 'think')
  assert.deepEqual(think.map((entry) => entry.frame.op), ['start'])

  // Two reasoning deltas inside one interval are coalesced; a text delta is
  // not reasoning and must not enter this stream.
  t.stream({ type: 'chunk', attemptId: 'a1', revision: 2, index: 0, time: 1, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } })
  t.stream({ type: 'chunk', attemptId: 'a1', revision: 3, index: 1, time: 2, chunk: { type: 'reasoning-delta', index: 0, text: 'Hel' } })
  t.stream({ type: 'chunk', attemptId: 'a1', revision: 4, index: 2, time: 3, chunk: { type: 'reasoning-delta', index: 0, text: 'lo' } })
  t.stream({ type: 'chunk', attemptId: 'a1', revision: 5, index: 3, time: 4, chunk: { type: 'text-delta', index: 1, text: 'not reasoning' } })
  await sleep(35)
  think = t.messages.filter((entry) => entry.frame.rt === 'think')
  const deltas = think.filter((entry) => entry.frame.op === 'delta')
  assert.deepEqual(deltas.map((entry) => [entry.frame.seq, entry.frame.text]), [[0, 'Hello']])
  assert.ok(!think.some((entry) => entry.frame.text === 'not reasoning'))

  t.stream({ type: 'chunk', attemptId: 'a1', revision: 6, index: 4, time: 5, chunk: { type: 'reasoning-delta', index: 0, text: ' world' } })
  await sleep(35)
  think = t.messages.filter((entry) => entry.frame.rt === 'think')
  assert.deepEqual(think.filter((entry) => entry.frame.op === 'delta').map((entry) => [entry.frame.seq, entry.frame.text]), [[0, 'Hello'], [1, ' world']])

  t.stream({ type: 'end', attemptId: 'a1', revision: 7, index: 5, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 4 } })
  assert.equal(t.messages.at(-1).frame.op, 'end')
  t.bridge.onSessionEvent({ id: 'session-1' }, { type: 'turn/end' })
  assert.equal(t.messages.at(-1).frame.op, 'clear')
  assert.equal(t.messages.at(-1).frame.sessionId, 'session-1')

  // After clear, late chunks from the attempt cannot reappear.
  const count = t.messages.length
  t.stream({ type: 'chunk', attemptId: 'a1', revision: 8, index: 6, time: 6, chunk: { type: 'reasoning-delta', index: 0, text: 'late' } })
  await sleep(30)
  assert.equal(t.messages.length, count)
})

test('bot realtime: groups never connect, and a silent peer expires', async () => {
  const t = botHarness()
  t.data(556, { rt: 'hello', nonce: 'group-app' })
  await sleep(5)
  assert.equal(t.messages.filter((entry) => entry.msgId === 556).length, 0, 'a group chat is not eligible')

  t.data(555, { rt: 'hello', nonce: 'app-1' })
  await sleep(5)
  assert.equal(t.messages.filter((entry) => entry.msgId === 555 && entry.frame.rt === 'ready').length, 1)

  // No ping for longer than the TTL: the next attempt is not sent anywhere.
  t.clock.value += 101
  const before = t.messages.length
  t.stream({ type: 'start', attemptId: 'a2', revision: 1, turn: 2, step: 1 })
  t.stream({ type: 'chunk', attemptId: 'a2', revision: 2, index: 0, time: 1, chunk: { type: 'reasoning-delta', index: 0, text: 'too late' } })
  await sleep(30)
  assert.equal(t.messages.length, before, 'expired peers receive no reasoning')
  t.bridge.stop()
})

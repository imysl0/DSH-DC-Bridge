import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWebxdc, snapshotJson } from '../src/webxdc.js'
import { createTurns } from '../src/turns.js'
import { viewTypeOf } from '../src/core.js'
import { parseCommand, COMMANDS } from '../src/commands.js'
import { REALTIME_SCOPE } from '../src/realtime.js'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

test('snapshot JSON makes lone UTF-16 surrogates safe for the core parser', () => {
  const json = snapshotJson({ text: 'x\ud83d', nested: ['ok', '\udc00'] })
  assert.equal(json.includes('\\ud83d'), false)
  const parsed = JSON.parse(json).payload
  assert.equal(parsed.text, 'x\uFFFD')
  assert.equal(parsed.nested[1], '\uFFFD')
})

test('every snapshot shrink step uses the safe serializer', async () => {
  const source = await readFile(new URL('../src/webxdc.js', import.meta.url), 'utf8')
  assert.equal(source.includes('JSON.stringify({ payload: snapshot })'), false)
  assert.equal((source.match(/= snapshotJson\(snapshot\)/gu) ?? []).length, 6)
})

/** Build the module with mocked dependencies and captured side effects. */
function setup({ events = [], records = [], surfaces = {}, usageTurns, agentPreset, services = {}, busyMessages, realtimeIntervalMs, uploadOutcome, progressFallbackMs = 50, realtimeQuietMs = 10, realtimeMinGapMs = 0 } = {}) {
  const sent = []
  const realtimeSent = []
  const realtimeAdvertisements = []
  const dispatched = []
  const uploaded = []
  const sessionsStarted = []
  const workspacesAdded = []
  const adminCalls = []
  const contextCalls = []
  const switchCalls = []
  const realNotices = []
  const infos = []
  const errors = []
  const dcHandlers = new Map()
  const storeData = { webxdc: {}, chats: { '11': { sessionId: 'session-1', cwd: 'C:/ws' } } }
  const store = {
    get data() { return storeData },
    chat: (chatId) => storeData.chats[String(chatId)],
    chatOfSession: (sessionId) => (sessionId === 'session-1' ? 11 : undefined),
    chatsOfSession: (sessionId) => (sessionId === 'session-1' ? [11] : []),
    noteWebxdcInstance: async (chatId, msgId) => { storeData.webxdc[String(chatId)] = msgId },
    forgetWebxdc: async (chatId) => { delete storeData.webxdc[String(chatId)] },
    webxdcPref: (chatId) => storeData.webxdcPrefs?.[String(chatId)] ?? {},
    setWebxdcPref: async (chatId, patch) => {
      storeData.webxdcPrefs = storeData.webxdcPrefs ?? {}
      storeData.webxdcPrefs[String(chatId)] = { ...(storeData.webxdcPrefs[String(chatId)] ?? {}), ...patch }
    },
  }
  const rpc = {
    sendWebxdcStatusUpdate: async (accountId, msgId, json, descr) => { sent.push({ accountId, msgId, json, descr }) },
    sendWebxdcRealtimeData: async (accountId, msgId, data) => {
      realtimeSent.push({ accountId, msgId, frame: JSON.parse(new TextDecoder().decode(Uint8Array.from(data))) })
    },
    sendWebxdcRealtimeAdvertisement: async (accountId, msgId) => { realtimeAdvertisements.push({ accountId, msgId }) },
    leaveWebxdcRealtime: async () => {},
    getWebxdcStatusUpdates: async () => JSON.stringify([{ serial: 1, payload: undefined }]),
    getBasicChatInfo: async () => ({ chatId: 11, name: 'Tester', chatType: 'Single' }),
    getMessage: async (accountId, msgId) => ({ id: msgId, chatId: 11, viewType: 'Webxdc' }),
  }
  const dc = {
    on: (name, handler) => { dcHandlers.set(name, handler) },
    rpc,
  }
  const ctx = {
    on(name, handler) {
      if (name === 'agent/assistant-stream') streamHandler = handler
      return () => { streamHandler = undefined }
    },
    get(name) {
      if (Object.prototype.hasOwnProperty.call(services, name)) return services[name]
      if (name === 'sessionQuery') {
        return {
          readSurface: async (id) => ({ events: surfaces[id] ?? events }),
          readTitleSnapshot: async () => ({ title: { title: '会话标题' } }),
          listSessions: async () => records,
        }
      }
      if (name === 'workspaceRegistry') {
        return { list: () => [{ title: '工作区', path: 'C:/ws', sessionIds: ['session-1'] }], archivedSessionIds: [] }
      }
      if (name === 'agents') {
        return { get: () => ({ status: 'idle', session: { id: 'session-1', header: { cwd: 'C:/ws', ...(agentPreset === undefined ? {} : { agentPreset }) } } }) }
      }
      if (name === 'sessionProjections' && usageTurns !== undefined) {
        return { getProjections: () => ({ values: { tokenCost: { turns: usageTurns, currency: 'CNY' } } }) }
      }
      return undefined
    },
  }
  let streamHandler
  const bridge = {
    notice: async (chatId, text) => { realNotices.push({ chatId, text }) },
    prompts: { pending: () => ({ approvals: 0, question: false }) },
    store: () => store,
  }
  const facts = { running: true, state: 'running', primary: 'bot@example.org', connectivity: 4000 }
  const module = createWebxdc({
    ctx,
    getStore: () => store,
    storeReady: Promise.resolve(),
    requireRuntime: () => ({ dc, accountId: 7 }),
    bridge,
    describe: async () => facts,
    getBusyMessages: () => busyMessages ?? 'steer',
    dispatchText: async (chatId, text, actionId) => { dispatched.push({ chatId, text, actionId }) },
    dispatchUpload: async (chatId, upload, actionId) => {
      uploaded.push({ chatId, upload, actionId })
      return typeof uploadOutcome === 'function' ? uploadOutcome(chatId, upload, actionId) : undefined
    },
    switchSession: async (chatId, request) => { switchCalls.push({ chatId, request }) },
    newSession: async (chatId, choice) => { sessionsStarted.push({ chatId, choice }) },
    addWorkspace: async (chatId, choice) => { workspacesAdded.push({ chatId, choice }) },
    adminSession: async (chatId, adminAction) => { adminCalls.push({ chatId, action: adminAction }) },
    setContext: async (chatId, payload) => { contextCalls.push({ chatId, payload }) },
    info: (line) => { infos.push(String(line)) },
    warn: () => {},
    reportError: (scope, error) => { errors.push({ scope, error }) },
    messageOf: (error) => error?.message ?? String(error),
    quietMs: 5,
    minGapMs: 0,
    realtimeIntervalMs,
    progressFallbackMs,
    realtimeQuietMs,
    realtimeMinGapMs,
  })
  const flush = () => new Promise((resolve) => { setTimeout(resolve, 15) })
  return { module, sent, realtimeSent, realtimeAdvertisements, dispatched, uploaded, sessionsStarted, workspacesAdded, adminCalls, contextCalls, switchCalls, realNotices, infos, errors, dc, rpc, dcHandlers, store, flush, stream: (frame) => streamHandler({ agent: { session: { id: 'session-1' } }, frame }) }
}

/** Feed one app action through the registered core event. */
function action(handlers, payload, { msgId = 555, serial = 1, accountId = 7 } = {}) {
  rpcOfHandlers(handlers).payload = payload
  rpcOfHandlers(handlers).serial = serial
  handlers.get('WebxdcStatusUpdate')(accountId, { msgId, statusUpdateSerial: serial })
}

let lastRpc
function rpcOfHandlers() { return lastRpc }

async function waitFor(check, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for a snapshot')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('a webxdc message becomes the chat instance and its first state goes out', async () => {
  const t = setup()
  // Wire the reader the handler will call.
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  assert.equal(t.store.data.webxdc['11'], 555, 'the instance is persisted')
  assert.equal(t.sent.length, 1, 'one state push after the instance appears')
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.equal(snapshot.type, 'state')
  assert.equal(snapshot.v, 1)
  assert.equal(snapshot.seq, 1)
  assert.equal(typeof snapshot.epoch, 'number', 'the snapshot names its bot instance')
  assert.equal(snapshot.session.title, '会话标题')
  assert.equal(snapshot.session.busy, false)
  assert.deepEqual(snapshot.status, { running: true, state: 'running', primary: 'bot@example.org', connectivity: 4000, pending: 0, question: false })
  assert.equal(t.sent[0].msgId, 555)
  assert.equal(t.sent[0].descr, null)
})

test('the snapshot names the session agent preset', async () => {
  const t = setup({ agentPreset: 'cordis' })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.deepEqual(snapshot.session.preset, { id: 'cordis', name: '创造模式' })
})

test('actions are executed once, acked, and a resent id does not run again', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '在' }] } } },
      { seq: 3, type: 'user/message', data: { content: [{ type: 'text', text: 'copy' }], source: { kind: 'deltachat-post' } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  action(t.dcHandlers, { v: 1, id: 'act-1', type: 'send', text: 'hello app' })
  await t.flush()
  assert.deepEqual(t.dispatched, [{ chatId: 11, text: 'hello app', actionId: 'act-1' }])

  // The same id again: not executed, but acked again.
  action(t.dcHandlers, { v: 1, id: 'act-1', type: 'send', text: 'hello app' })
  await t.flush()
  assert.equal(t.dispatched.length, 1, 'a resent action runs once')

  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('act-1'), 'the id is acked for the app')
  assert.deepEqual(snapshot.messages.map((m) => m.role), ['user', 'assistant'], 'the chat copy is not part of the conversation')
  assert.deepEqual(snapshot.messages.map((m) => m.text), ['你好', '在'])
})

test('the bot ignores its own state payloads and unknown actions become notices', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const pushes = t.sent.length

  action(t.dcHandlers, { v: 1, id: 'state-1', type: 'state', messages: [] })
  await t.flush()
  assert.equal(t.dispatched.length, 0)
  assert.equal(t.sent.length, pushes, 'own snapshots are not re-pushed')

  action(t.dcHandlers, { v: 1, id: 'bad-1', type: 'frobnicate' })
  await t.flush()
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.notices.some((text) => text.includes('未知操作')), `notices: ${JSON.stringify(snapshot.notices)}`)
  assert.ok(snapshot.acked.includes('bad-1'), 'even a failed action is acked so the app stops resending')
})

test('an upload action reaches the upload dispatcher once and is acked', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  const upload = { v: 1, id: 'up-1', type: 'upload', kind: 'image', name: 'cat.jpg', mime: 'image/jpeg', data: 'QUJD', text: 'look' }
  action(t.dcHandlers, upload)
  await t.flush()
  assert.equal(t.uploaded.length, 1)
  assert.equal(t.uploaded[0].chatId, 11)
  assert.equal(t.uploaded[0].actionId, 'up-1')
  assert.equal(t.uploaded[0].upload.name, 'cat.jpg')
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('up-1'), 'the upload is acked')

  action(t.dcHandlers, upload)
  await t.flush()
  assert.equal(t.uploaded.length, 1, 'a resent upload runs once')
})

test('upload chunks sharing one action id are dispatched separately and acked once', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  const first = { v: 1, id: 'chunk-1', type: 'upload', kind: 'file', name: 'a.bin', mime: 'application/octet-stream', data: 'QQ==', chunkIndex: 0, chunkTotal: 2 }
  action(t.dcHandlers, first, { serial: 2 })
  await t.flush()
  action(t.dcHandlers, { ...first, data: 'R0dH', chunkIndex: 1 }, { serial: 3 })
  await t.flush()
  assert.deepEqual(t.uploaded.map((item) => item.upload.chunkIndex), [0, 1])
  assert.deepEqual(t.uploaded.map((item) => item.actionId), ['chunk-1', 'chunk-1'])

  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.acked.filter((id) => id === 'chunk-1').length, 1, 'the shared ack id is stored once')
})

test('a new-session action carries the picked workspace and preset and is acked', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  const actionPayload = { v: 1, id: 'ns-1', type: 'new-session', workspace: '/work/two', preset: 'cordis' }
  action(t.dcHandlers, actionPayload)
  await t.flush()
  assert.equal(t.sessionsStarted.length, 1)
  assert.deepEqual(t.sessionsStarted[0], { chatId: 11, choice: actionPayload })
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('ns-1'))
})

test('a workspace-create action carries the directory path and is acked', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  const actionPayload = { v: 1, id: 'ws-add-1', type: 'workspace-create', path: 'D:/code/new-project' }
  action(t.dcHandlers, actionPayload)
  await t.flush()
  assert.deepEqual(t.workspacesAdded, [{ chatId: 11, choice: actionPayload }])
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('ws-add-1'))
})

test('a switch-session action carries the stable session id and is acked', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  const request = { v: 1, id: 'sw-1', type: 'switch-session', sessionId: 'session-2' }
  action(t.dcHandlers, request)
  await t.flush()
  assert.deepEqual(t.switchCalls, [{ chatId: 11, request }])
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('sw-1'))
})

test('session-admin and context actions reach their handlers and are acked', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  action(t.dcHandlers, { v: 1, id: 'sa-1', type: 'session-admin', op: 'pin', sessionId: 'session-1' })
  await t.flush()
  assert.equal(t.adminCalls.length, 1)
  assert.equal(t.adminCalls[0].action.op, 'pin')
  assert.equal(t.adminCalls[0].action.sessionId, 'session-1')

  action(t.dcHandlers, { v: 1, id: 'ctx-1', type: 'context', off: false, restore: 'all' }, { serial: 2 })
  await t.flush()
  assert.equal(t.contextCalls.length, 1)
  assert.deepEqual(t.contextCalls[0].payload, { v: 1, id: 'ctx-1', type: 'context', off: false, restore: 'all' })
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('sa-1'))
  assert.ok(snapshot.acked.includes('ctx-1'))
  assert.equal(snapshot.context.off, false)
})

test('command actions run through the command bridge and capture their output', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  action(t.dcHandlers, { v: 1, id: 'cmd-1', type: 'command', name: 'ping', args: '' })
  await t.flush()
  assert.deepEqual(t.realNotices.map((entry) => entry.text), [], 'a command run in the mini-app answers only there')
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.deepEqual(snapshot.notices, ['pong'], 'the app sees it too')

  action(t.dcHandlers, { v: 1, id: 'cmd-2', type: 'command', name: 'not-a-command', args: '' })
  await t.flush()
  const after = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(after.notices.some((text) => text.includes('未知命令')))
})

test('command notices of the old session are dropped when the chat switches sessions', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  action(t.dcHandlers, { v: 1, id: 'cmd-1', type: 'command', name: 'ping', args: '' })
  await t.flush()
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.deepEqual(snapshot.notices, ['pong'])

  t.module.pushNow(11)
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.deepEqual(snapshot.notices, ['pong'], 'on the same session the notice stays')

  t.store.data.chats['11'].sessionId = 'session-2'
  t.module.pushNow(11)
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.deepEqual(snapshot.notices, [], 'the old session command output is gone after a switch')
})

test('a snapshot stays under the status-update size limit', async () => {
  const big = 'x'.repeat(200_000)
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: big }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'short' }] } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  assert.ok(t.sent.length === 1)
  assert.ok(t.sent[0].json.length <= 90_000, `json is ${t.sent[0].json.length} bytes`)
})

test('a large Timeline is shrunk before chat history is shed', async () => {
  const big = 'x'.repeat(70_000)
  const tasks = Array.from({ length: 60 }, (_, index) => ({
    id: `task-${index}`, parent: null, title: `Task ${index}`, description: 'description '.repeat(20),
    status: 'active', done: [1, 2], timeShare: 1, remaining: 1000, mode: 'serial',
    note: 'note '.repeat(60), details: 'details '.repeat(200), priority: null, createdAt: 1, updatedAt: 2,
  }))
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: big }], source: { kind: 'user' } } },
    ],
    services: {
      sessionProjections: {
        getProjections: () => ({
          values: {
            timeline: {
              activeTreeId: 'tree-1',
              trees: [{ id: 'tree-1', title: 'Large tree', description: '', createdAt: 1, tasks }],
              reports: [], annotations: [],
            },
          },
        }),
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  assert.ok(t.sent[0].json.length <= 90_000, `json is ${t.sent[0].json.length} chars`)
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.ok(snapshot.messages.some((message) => message.role === 'user' && message.text === big), 'the chat message survives')
  assert.ok(snapshot.taskTimeline === null || snapshot.taskTimeline.truncated === true || snapshot.taskTimeline.trees[0].tasks.length < 60)
})

test('the mini-app file is sent as a webxdc instance, not a plain file', () => {
  assert.equal(viewTypeOf('C:/apps/dsh-deltachat.xdc'), 'Webxdc')
  assert.ok(COMMANDS.some(([name]) => name === 'app'))
  assert.deepEqual(parseCommand('/app'), { name: 'app', args: '' })
})

test('an instance the bot sent itself is registered from its first update', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  // No onInstance: message 270 was sent by the bot, so no incoming message
  // ever announced it. The app's first hello has to discover it.
  action(t.dcHandlers, { v: 1, id: 'hello-1', type: 'hello' })
  await t.flush()
  assert.equal(t.store.data.webxdc['11'], 555, 'the instance is registered from the update')
  assert.equal(t.sent.length, 1, 'and the state goes out')
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.equal(snapshot.type, 'state')
  assert.ok(snapshot.acked.includes('hello-1'))
})

test('assistant bubbles carry compact turn usage instead of the chat trailer text', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'hello' }] } } },
      { seq: 3, type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: 'no cost here' }] } } },
    ],
    usageTurns: [{ turn: 1, tokens: 1234, amount: 0.0021 }],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[0].json).payload
  const assistant = snapshot.messages.filter((m) => m.role === 'assistant')
  assert.deepEqual(assistant.map((m) => m.text), ['hello', 'no cost here'])
  assert.equal(assistant[0].usage, '1.2k · ¥0.0021')
  assert.equal(assistant[1].usage, undefined)
})

test('the delivery setting is stored, echoed, and chat-only hides assistant bubbles', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hello' }] } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.deepEqual(snapshot.settings, {
    delivery: 'both',
    notifyDelivery: 'chat',
    fileDelivery: 'chat',
    showProgress: true,
    busyMessages: 'steer',
  }, 'defaults')
  assert.deepEqual(snapshot.messages.map((m) => m.role), ['user', 'assistant'])

  action(t.dcHandlers, { v: 1, id: 'set-1', type: 'setting', key: 'delivery', value: 'chat' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.delivery, 'chat')
  assert.deepEqual(snapshot.messages.map((m) => m.role), ['user'], 'chat-only hides assistant bubbles')
  assert.equal(t.store.data.webxdcPrefs['11'].delivery, 'chat')
  assert.ok(snapshot.acked.includes('set-1'))

  action(t.dcHandlers, { v: 1, id: 'set-2', type: 'setting', key: 'delivery', value: 'app' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.delivery, 'app')
  assert.deepEqual(snapshot.messages.map((m) => m.role), ['user', 'assistant'], 'app-only keeps assistant bubbles')

  action(t.dcHandlers, { v: 1, id: 'set-3', type: 'setting', key: 'delivery', value: 'bogus' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.notices.some((text) => text.includes('未知的消息显示方式')))

  action(t.dcHandlers, { v: 1, id: 'set-4', type: 'setting', key: 'notifyDelivery', value: 'app' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.notifyDelivery, 'app')
  assert.equal(t.store.data.webxdcPrefs['11'].notifyDelivery, 'app')

  action(t.dcHandlers, { v: 1, id: 'set-5', type: 'setting', key: 'fileDelivery', value: 'both' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.fileDelivery, 'both')
  assert.equal(t.store.data.webxdcPrefs['11'].fileDelivery, 'both')

  action(t.dcHandlers, { v: 1, id: 'set-6', type: 'setting', key: 'showProgress', value: 'false' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.showProgress, false)
  assert.equal(t.store.data.webxdcPrefs['11'].showProgress, false)
})

test('app-only delivery sends no chat text; switching back to both does again', async () => {
  const sent = []
  let delivery = 'app'
  const store = { chatOfSession: () => 11, chatsOfSession: () => [11], webxdcPref: () => ({ delivery }) }
  const turns = createTurns({
    ctx: {},
    getStore: () => store,
    isRunning: () => true,
    setting: () => true,
    outbound: {
      queueOut: (_chatId, task) => task(),
      notice: async () => {},
      sendText: async (_chatId, text) => { sent.push(text) },
      sendFiles: async () => {},
      checkFiles: async () => [],
    },
    reactions: { attach() {}, finishTurn: async () => {} },
    chatState: () => ({ lastInbound: undefined }),
    publishStatus: async () => {},
    fireAndForget: (_scope, task) => task(),
    messageOf: (error) => String(error?.message ?? error),
  })
  const session = { id: 'session-1' }
  const runTurn = async (turn, text) => {
    turns.onSessionEvent(session, { type: 'turn/start', data: { turn } })
    turns.onSessionEvent(session, { type: 'user/message', data: { source: { kind: 'user', rpcId: `deltachat:11:${turn}` }, content: [{ type: 'text', text: 'q' }] } })
    turns.onSessionEvent(session, { type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text }] } } })
    turns.onSessionEvent(session, { type: 'turn/end', data: { turn, reason: { kind: 'done' } } })
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await runTurn(1, 'answer one')
  assert.equal(sent.length, 0, 'app-only sends no chat text')
  delivery = 'both'
  await runTurn(2, 'answer two')
  assert.equal(sent.length, 1)
  assert.ok(sent[0].includes('answer two'))
})

test('app-only answer display keeps error and completion fallbacks in the app', async () => {
  const answerNotices = []
  const chatTexts = []
  const store = {
    chatOfSession: () => 11,
    chatsOfSession: () => [11],
    webxdcPref: () => ({ delivery: 'app' }),
  }
  const turns = createTurns({
    ctx: {},
    getStore: () => store,
    isRunning: () => true,
    setting: () => true,
    outbound: {
      queueOut: (_chatId, task) => task(),
      notice: async (_chatId, text) => { chatTexts.push(text) },
      sendText: async (_chatId, text) => { chatTexts.push(text) },
      sendFiles: async () => {},
      checkFiles: async () => [],
    },
    deliverAnswerNotice: async (_chatId, text) => { answerNotices.push(text) },
    reactions: { attach() {}, finishTurn: async () => {} },
    chatState: () => ({ lastInbound: undefined }),
    publishStatus: async () => {},
    fireAndForget: (_scope, task) => task(),
    messageOf: (error) => String(error?.message ?? error),
  })
  const session = { id: 'session-1' }
  const runTurn = async (turn, reason, answer) => {
    turns.onSessionEvent(session, { type: 'turn/start', data: { turn } })
    turns.onSessionEvent(session, { type: 'user/message', data: { source: { kind: 'user', rpcId: `deltachat:11:${turn}` }, content: [{ type: 'text', text: 'q' }] } })
    if (answer === undefined) turns.onSessionEvent(session, { type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: 'Checking.' }, { type: 'tool-call' }] } } })
    else turns.onSessionEvent(session, { type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: answer }] } } })
    turns.onSessionEvent(session, { type: 'turn/end', data: { turn, reason } })
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  await runTurn(1, { kind: 'error', error: { message: 'rate limited' } })
  assert.deepEqual(answerNotices, ['❌ rate limited'])
  await runTurn(2, { kind: 'completed' })
  assert.equal(answerNotices.at(-1), '✅ 完成。')
  assert.deepEqual(chatTexts, [], 'none of the answer fallbacks leaks to the chat')
})

test('mini-app prompts carry their action id back into the snapshot messages', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'from app' }], source: { kind: 'user', rpcId: 'deltachat:11:xdc:act-9' } } },
      { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '[Tester 的消息(11, 42)]\ntyped in chat' }], source: { kind: 'user', rpcId: 'deltachat:11:42' } } },
      { seq: 3, type: 'user/message', data: { content: [{ type: 'text', text: 'typed in web' }], source: { kind: 'user', rpcId: 'b2c15b1f-aef1-4e12-b306-ea999237c10f' } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.equal(snapshot.messages[0].aid, 'act-9', 'the app prompt names its action id')
  assert.equal(snapshot.messages[0].origin, 'app')
  assert.equal(snapshot.messages[1].text, 'typed in chat', 'the sender line is stripped for display')
  assert.equal(snapshot.messages[1].aid, undefined, 'a chat-typed message has no action id')
  assert.equal(snapshot.messages[1].origin, 'chat')
  assert.equal(snapshot.messages[2].origin, 'web', 'a Web UI prompt is a bare uuid')
})

test('a voice prompt becomes a voice bubble with its transcript, not the raw header', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '[Delta Chat voice message "voice.webm", 0:08, transcribed by DSH speech-to-text (DeepSeek); the transcript may contain mistakes, and the file is attached to check it]\n你好世界' }], source: { kind: 'user', rpcId: 'deltachat:11:88' } } },
      { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '[Voice message "voice2.webm" from the DSH mini-app, 0:03; the file is attached]' }], source: { kind: 'user', rpcId: 'deltachat:11:xdc:act-7' } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.equal(snapshot.messages[0].text, '你好世界')
  assert.equal(snapshot.messages[0].voice.duration, '0:08')
  assert.equal(snapshot.messages[0].voice.by, 'DSH speech-to-text (DeepSeek)')
  assert.ok(!snapshot.messages[0].text.includes('Delta Chat voice message'))
  assert.equal(snapshot.messages[1].text, '')
  assert.equal(snapshot.messages[1].voice.problem, 'off')
  assert.equal(snapshot.messages[1].origin, 'app')
  assert.equal(snapshot.messages[1].aid, 'act-7')
})

test('context injections are not shown as user messages', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '<system-reminder>\nTime sampled…' }], source: { kind: 'time-context' } } },
      { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: 'a real prompt' }], source: { kind: 'user', rpcId: 'deltachat:11:42' } } },
      { seq: 3, type: 'user/message', data: { content: [{ type: 'text', text: '<system-reminder>\nPTC environment…' }], source: { kind: 'ptc-mode' } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.deepEqual(snapshot.messages.map((m) => m.text), ['a real prompt'])
})

test('a 1:1 snapshot carries the contact profile picture for the avatar', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-xdc-avatar-'))
  const file = join(dir, 'avatar.jpg')
  await writeFile(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]))
  try {
    const t = setup()
    const read = { payload: undefined, serial: 1 }
    lastRpc = read
    t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
    t.rpc.getBasicChatInfo = async () => ({ chatId: 11, name: '世林', chatType: 'Single', profileImage: file })
    t.module.start(t.dc, 7)
    await t.module.onInstance({ chatId: 11, id: 555 })
    await waitFor(() => t.sent.length > 0)
    const snapshot = JSON.parse(t.sent[0].json).payload
    assert.equal(snapshot.user.name, '世林')
    assert.match(snapshot.user.avatar, /^data:image\/jpeg;base64,/)

    const group = setup()
    const groupRead = { payload: undefined, serial: 1 }
    lastRpc = groupRead
    group.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: groupRead.serial, payload: groupRead.payload }])
    group.rpc.getBasicChatInfo = async () => ({ chatId: 11, name: '群聊', chatType: 'Group', profileImage: file })
    group.module.start(group.dc, 7)
    await group.module.onInstance({ chatId: 11, id: 555 })
    await group.flush()
    const grouped = JSON.parse(group.sent[0].json).payload
    assert.equal(grouped.user.name, '群聊')
    assert.equal(grouped.user.avatar, undefined, 'a group photo is not one member’s avatar')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a snapshot carries plan, goal, todos, timeline and the busy-message mode', async () => {
  const t = setup({
    busyMessages: 'queue',
    services: {
      planMode: { get: () => ({ active: true, pending: false }) },
      goals: { get: () => ({ objective: '发布 v2.13', phase: 'active', activation: 'armed', roundsStarted: 2, maxGoalRounds: 10 }) },
      sessionProjections: {
        getProjections: () => ({
          values: {
            todos: [{ content: '写代码', status: 'in_progress' }, { content: '发版', status: 'pending' }],
            turnOutline: [{ turn: 1, seq: 4, prompt: '你好', response: '世界' }],
            sessionStats: {
              turns: 141, steps: 2924, llmMs: 45000000, toolMs: 10000000,
              ttftMs: 18000000, ttftSteps: 2924, decodeMs: 27000000, decodeTokens: 2400000,
              extra: 'not copied',
            },
            contextPressure: { pressureTokens: 210000, projectedTokens: 228000, contextWindow: 1000000 },
            contextBreakdown: { systemTokens: 5900, toolsTokens: 10600, messageTokens: 158000 },
            tokenUsage: { uncachedInputTokens: 12689784, outputTokens: 2103418, cacheReadTokens: 831416832, cacheWriteTokens: 0 },
            tokenCost: { amount: 44.041, currency: 'CNY', days: { '2026-12-20': {} }, turns: [] },
          },
        }),
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[0].json).payload
  assert.deepEqual(snapshot.plan, { active: true })
  assert.equal(snapshot.goal.objective, '发布 v2.13')
  assert.equal(snapshot.goal.activation, 'armed')
  assert.deepEqual(snapshot.todos, [{ content: '写代码', status: 'in_progress' }, { content: '发版', status: 'pending' }])
  assert.deepEqual(snapshot.timeline, [{ turn: 1, seq: 4, prompt: '你好', response: '世界' }])
  assert.deepEqual(snapshot.stats, {
    turns: 141, steps: 2924, llmMs: 45000000, toolMs: 10000000,
    ttftMs: 18000000, ttftSteps: 2924, decodeMs: 27000000, decodeTokens: 2400000,
  }, 'session timing fields ride the snapshot and unknown fields are dropped')
  assert.deepEqual(snapshot.contextPressure, { pressureTokens: 210000, projectedTokens: 228000, contextWindow: 1000000 })
  assert.deepEqual(snapshot.contextBreakdown, { systemTokens: 5900, toolsTokens: 10600, messageTokens: 158000 })
  assert.deepEqual(snapshot.tokenUsage, { uncachedInputTokens: 12689784, outputTokens: 2103418, cacheReadTokens: 831416832, cacheWriteTokens: 0 })
  assert.equal(snapshot.tokenCost.amount, 44.041)
  assert.equal(snapshot.tokenCost.currency, 'CNY')
  assert.equal(snapshot.tokenCost.text, '≈ ¥44.041')
  assert.equal(snapshot.tokenCost.days, undefined, 'the heavy cost ledgers stay out of the snapshot')
  assert.equal(snapshot.settings.busyMessages, 'queue')
  assert.equal(snapshot.capabilities.plan, true)
  assert.equal(snapshot.capabilities.plugins, false)
})

test('a snapshot carries the compact DSH Timeline and its edits reach the Timeline service', async () => {
  const edits = []
  const timeline = {
    async edit(input) {
      edits.push(input)
      if (input.action === 'control') {
        return {
          action: 'control',
          annotation: {
            id: 'note-1', target: input.target, text: input.text, reply: null, createdAt: 1,
            control: { action: input.intent, delivery: 'sending', outcome: null },
          },
          dispatch: true,
          context: { treeTitle: '发布', taskTitle: '写文档', target: input.target },
        }
      }
      return { action: input.action }
    },
  }
  const t = setup({
    services: {
      timeline,
      sessionProjections: {
        getProjections: () => ({
          values: {
            timeline: {
              activeTreeId: 'tree-1',
              trees: [{
                id: 'tree-1', title: '发布', description: 'd', createdAt: 1, lastTaskUpdate: 2,
                tasks: [
                  { id: 'task-1', parent: null, title: '写文档', description: '', status: 'active', done: [1, 3], timeShare: 1, remaining: 100, mode: 'serial', note: '正在写', details: '', priority: 'P1', createdAt: 1, updatedAt: 2 },
                ],
              }],
              reports: [],
              annotations: [],
            },
          },
        }),
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.taskTimeline.active, true)
  assert.equal(snapshot.taskTimeline.activeTreeId, 'tree-1')
  assert.equal(snapshot.taskTimeline.trees[0].title, '发布')
  assert.equal(snapshot.taskTimeline.trees[0].tasks[0].progress, 1 / 3)
  assert.deepEqual(snapshot.timeline, [], 'the existing turn-outline field stays intact')

  action(t.dcHandlers, { v: 1, id: 'timeline-1', type: 'timeline', op: 'control', treeId: 'tree-1', taskId: 'task-1', intent: 'pause' })
  await t.flush()
  assert.equal(edits[0].action, 'control')
  assert.equal(edits[0].target.task, 'task-1')
  assert.equal(edits[1].action, 'delivery')
  assert.equal(edits[1].delivery, 'accepted')
  assert.equal(t.dispatched.length, 1)
  assert.match(t.dispatched[0].text, /时间线 · 工作控制/)
  assert.match(t.dispatched[0].text, /写文档/)

  action(t.dcHandlers, { v: 1, id: 'timeline-2', type: 'timeline', op: 'priority', treeId: 'tree-1', taskId: 'task-1', priority: 'P0' })
  await t.flush()
  assert.equal(edits.at(-1).action, 'priority')
  assert.equal(edits.at(-1).priority, 'P0')
})

test('the theme setting is validated, stored and echoed in the snapshot', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  assert.equal(JSON.parse(t.sent[0].json).payload.settings.theme, undefined)

  action(t.dcHandlers, { v: 1, id: 'theme-1', type: 'setting', key: 'theme', value: 'beige' })
  await t.flush()
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.theme, 'beige')
  assert.equal(t.store.data.webxdcPrefs['11'].theme, 'beige')

  action(t.dcHandlers, { v: 1, id: 'theme-2', type: 'setting', key: 'theme', value: 'bogus' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.notices.some((text) => text.includes('未知主题')))
  assert.equal(snapshot.settings.theme, 'beige')
})

test('the language setting is validated, stored and echoed in the snapshot', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  assert.equal(JSON.parse(t.sent[0].json).payload.settings.language, undefined, 'default follows Delta Chat')

  action(t.dcHandlers, { v: 1, id: 'language-1', type: 'setting', key: 'language', value: 'en' })
  await t.flush()
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.language, 'en')
  assert.equal(t.store.data.webxdcPrefs['11'].language, 'en')

  action(t.dcHandlers, { v: 1, id: 'language-2', type: 'setting', key: 'language', value: 'auto' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.settings.language, 'auto')

  action(t.dcHandlers, { v: 1, id: 'language-3', type: 'setting', key: 'language', value: 'bogus' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.notices.some((text) => text.includes('未知语言')))
  assert.equal(snapshot.settings.language, 'auto')
})

test('plan and compact actions call the DSH host services', async () => {
  let planActive = false
  const planCalls = []
  const commandCalls = []
  const t = setup({
    services: {
      planMode: {
        get: () => ({ active: planActive }),
        set: (agent, active) => { planCalls.push(active); planActive = active; return 'committed' },
      },
      commands: {
        execute: async (agent, line, attachments, signal) => {
          commandCalls.push({ line, attachments, hasSignal: Boolean(signal) })
          return { commandId: 'c1', result: { kind: 'success', text: 'Compacted 12 items, saved 800 tokens.' } }
        },
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  action(t.dcHandlers, { v: 1, id: 'plan-1', type: 'plan', active: true })
  await t.flush()
  assert.deepEqual(planCalls, [true])
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.deepEqual(snapshot.plan, { active: true })
  assert.ok(snapshot.capabilities.plan)
  assert.ok(snapshot.notices.some((text) => text.includes('计划模式已开启')))

  action(t.dcHandlers, { v: 1, id: 'compact-1', type: 'compact' })
  await t.flush()
  assert.equal(commandCalls.length, 1)
  assert.equal(commandCalls[0].line, '/compact')
  assert.equal(commandCalls[0].attachments.length, 0)
  assert.equal(commandCalls[0].hasSignal, true)
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.notices.some((text) => text.includes('Compacted 12 items')))
})

test('retry sends the last human prompt again through the normal text path', async () => {
  const t = setup({
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '第一问' }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第一答' }] } } },
      { seq: 3, type: 'user/message', data: { content: [{ type: 'text', text: '第二问' }], source: { kind: 'user' } } },
      { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '第二答' }] } } },
    ],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  action(t.dcHandlers, { v: 1, id: 'retry-1', type: 'retry' })
  await t.flush()
  assert.equal(t.dispatched.length, 1)
  assert.equal(t.dispatched[0].text, '第二问')
  assert.equal(t.dispatched[0].actionId, 'retry-1')
})

test('snapshot messages carry small thumbnails from the attachment store', async () => {
  const calls = []
  const t = setup({
    events: [{
      seq: 1,
      type: 'user/message',
      data: {
        content: [
          { type: 'text', text: '看一下这张图' },
          { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/jpeg', width: 800, height: 600, bytes: 100 } },
        ],
        source: { kind: 'user' },
      },
    }],
    services: {
      attachments: {
        readImageRequest: async (ref, target) => {
          calls.push({ ref, target })
          return { mediaType: 'image/jpeg', width: 320, height: 240, data: Buffer.from('thumb') }
        },
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const message = JSON.parse(t.sent[0].json).payload.messages[0]
  assert.equal(message.text, '看一下这张图')
  assert.equal(message.imageCount, 1)
  assert.equal(message.images.length, 1)
  assert.equal(message.images[0].id, 'att-1')
  assert.equal(message.images[0].data, 'data:image/jpeg;base64,' + Buffer.from('thumb').toString('base64'))
  assert.ok(calls[0].target.imageTargetBytes <= calls[0].target.maxImageBytes)
})

test('mini-app picture prompt labels are hidden while the images remain', async () => {
  const t = setup({
    events: [{
      seq: 1,
      type: 'user/message',
      data: {
        source: { kind: 'user', rpcId: 'deltachat:11:xdc:upload-77' },
        content: [
          { type: 'text', text: '[Picture 1/2 "a.jpg" from the DSH mini-app]\n[Picture 2/2 "b.jpg" from the DSH mini-app]\nboth' },
          { type: 'image', attachment: { attachmentId: 'att-a', mediaType: 'image/jpeg', width: 10, height: 10, bytes: 20 } },
          { type: 'image', attachment: { attachmentId: 'att-b', mediaType: 'image/jpeg', width: 10, height: 10, bytes: 20 } },
        ],
      },
    }],
    services: {
      attachments: {
        readImageRequest: async (ref) => ({ mediaType: 'image/jpeg', width: 1, height: 1, data: Buffer.from(ref.attachmentId) }),
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const message = JSON.parse(t.sent[0].json).payload.messages[0]
  assert.equal(message.text, 'both')
  assert.equal(message.origin, 'app')
  assert.equal(message.aid, 'upload-77')
  assert.equal(message.imageCount, 2)
  assert.deepEqual(message.images.map((image) => image.id).sort(), ['att-a', 'att-b'])
})

test('assistant Markdown local images render and image-request returns the original bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wx-image-'))
  const imagePath = join(dir, 'shot.png')
  const fullBytes = Buffer.from('full-size-image-bytes')
  await writeFile(imagePath, fullBytes)
  const saved = []
  const t = setup({
    events: [{
      seq: 1,
      type: 'assistant/message',
      data: { turn: 1, message: { content: [{ type: 'text', text: `Look:\n![shot](<${imagePath}>)\nAfter` }] } },
    }],
    services: {
      attachments: {
        saveImage: async (input) => {
          saved.push(input)
          return { attachmentId: 'md-shot-1', mediaType: 'image/png', width: 2, height: 2, bytes: input.data.length, name: input.name }
        },
        readImageRequest: async () => ({ mediaType: 'image/png', width: 2, height: 2, data: Buffer.from('thumb') }),
        readImage: async (ref) => ({ ref, data: fullBytes }),
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  // The snapshot needs the quiet timer, a disk read for the local image and a
  // JSON build; poll instead of guessing a sleep (a loaded machine loses that race).
  await waitFor(() => t.sent.length > 0)
  const snapshot = JSON.parse(t.sent[0].json).payload
  const message = snapshot.messages[0]
  assert.match(message.text, /^Look:/u)
  assert.equal(message.text.includes('!['), false)
  assert.equal(message.text.includes(imagePath), false)
  assert.equal(message.imageCount, 1)
  assert.equal(message.images[0].id, 'md-shot-1')
  assert.equal(message.images[0].data, 'data:image/png;base64,' + Buffer.from('thumb').toString('base64'))
  assert.equal(saved.length, 1)
  assert.equal(saved[0].mediaType, 'image/png')

  action(t.dcHandlers, { v: 1, id: 'full-image-1', type: 'image-request', imageId: 'md-shot-1' })
  await waitFor(() => t.sent.some((sent) => JSON.parse(sent.json).payload?.type === 'file-chunk'))
  const chunks = t.sent.map((sent) => JSON.parse(sent.json).payload).filter((payload) => payload?.type === 'file-chunk')
  const rebuilt = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data, 'base64')))
  assert.deepEqual(rebuilt, fullBytes)
  assert.ok(chunks.every((chunk) => chunk.total === chunks.length && chunk.size === fullBytes.length))
  assert.equal(chunks[0].mime, 'image/png')
  assert.equal(chunks[0].sha256, createHash('sha256').update(fullBytes).digest('hex'))
  await rm(dir, { recursive: true, force: true })
})

test('failed upload actions are reported in the snapshot for a retryable local bubble', async () => {
  const t = setup({ uploadOutcome: () => false })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  action(t.dcHandlers, { v: 1, id: 'upload-failed-1', type: 'upload', kind: 'image', name: 'cat.jpg', mime: 'image/jpeg', data: 'QUJD' })
  await t.flush()
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.acked.includes('upload-failed-1'))
  assert.deepEqual(snapshot.actionErrors, [{ id: 'upload-failed-1', message: '发送没有完成，请重试' }])
})

test('plugin panel lists bundles and toggles or installs only offered targets', async () => {
  const calls = []
  const bundles = [
    { name: 'blue', meta: { title: 'Blue' }, description: '第一个插件', version: '1.0.0', installed: true, enabled: true, official: false, removable: true, rows: [], overrides: [] },
    { name: 'newbie', meta: { title: { zh: '新插件', en: 'New' } }, description: 'official bundle', version: '1.0.0', installed: false, enabled: false, official: true, installTarget: { spec: 'newbie@1.0.0', version: '1.0.0' }, rows: [], overrides: [] },
  ]
  const pluginManager = {
    listBundles: async () => bundles.map((bundle) => ({ ...bundle })),
    setBundleEnabled: async (name, enabled) => { calls.push(['set', name, enabled]); return { changed: true, application: 'applied' } },
    installBundle: async (spec) => { calls.push(['install', spec]); return { changed: true, application: 'applied' } },
  }
  const t = setup({ services: { pluginManager } })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  assert.equal(JSON.parse(t.sent[0].json).payload.capabilities.plugins, true)

  action(t.dcHandlers, { v: 1, id: 'pl-1', type: 'plugins', op: 'list' })
  await t.flush()
  let snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(snapshot.plugins.bundles.length, 2)
  assert.equal(snapshot.plugins.bundles[0].title, 'Blue')
  assert.equal(snapshot.plugins.bundles[1].title, '新插件')
  assert.equal(snapshot.plugins.bundles[1].spec, 'newbie@1.0.0')

  action(t.dcHandlers, { v: 1, id: 'pl-2', type: 'plugins', op: 'set', name: 'blue', enabled: false })
  await t.flush()
  assert.deepEqual(calls[0], ['set', 'blue', false])

  action(t.dcHandlers, { v: 1, id: 'pl-3', type: 'plugins', op: 'install', spec: 'newbie@1.0.0' })
  await t.flush()
  assert.deepEqual(calls[1], ['install', 'newbie@1.0.0'])

  action(t.dcHandlers, { v: 1, id: 'pl-4', type: 'plugins', op: 'install', spec: 'C:/evil/plugin' })
  await t.flush()
  snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.equal(calls.length, 2, 'an arbitrary local path is not installed')
  assert.ok(snapshot.notices.some((text) => text.includes('官方目录')))
})

test('plan action falls back to /plan through the commands service', async () => {
  const calls = []
  const t = setup({
    services: {
      commands: {
        execute: async (agent, line) => {
          calls.push(line)
          return { commandId: 'c-plan', result: { kind: 'success', text: 'Plan mode selected.' } }
        },
      },
    },
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  action(t.dcHandlers, { v: 1, id: 'plan-fallback', type: 'plan', active: true })
  await t.flush()
  assert.deepEqual(calls, ['/plan'])
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.capabilities.plan)
  assert.ok(snapshot.notices.some((text) => text.includes('Plan mode selected')))
})

test('realtime reasoning is opt-in, handshaked, ephemeral, and never enters a snapshot', async () => {
  const t = setup({ realtimeIntervalMs: 10 })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  // The app's join produces an advertisement; the bot answers to establish
  // its side, then the app's hello gets a ready.
  t.dcHandlers.get('WebxdcRealtimeAdvertisementReceived')(7, { msgId: 555 })
  await t.flush()
  assert.equal(t.realtimeAdvertisements.length, 1)
  const frameBytes = (frame) => Array.from(new TextEncoder().encode(JSON.stringify({ v: 1, scope: REALTIME_SCOPE, ...frame })))
  t.dcHandlers.get('WebxdcRealtimeData')(7, { msgId: 555, data: frameBytes({ rt: 'hello', nonce: 'app-1' }) })
  await t.flush()
  assert.equal(t.realtimeSent.at(-1).frame.rt, 'ready')
  assert.equal(t.realtimeSent.at(-1).frame.nonce, 'app-1')

  t.stream({ type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 1 })
  t.stream({ type: 'chunk', attemptId: 'a1', revision: 2, index: 0, time: 1, chunk: { type: 'reasoning-delta', index: 0, text: 'private-thought' } })
  await new Promise((resolve) => setTimeout(resolve, 30))
  const think = t.realtimeSent.filter((entry) => entry.frame.rt === 'think').map((entry) => entry.frame)
  assert.deepEqual(think.map((frame) => frame.op), ['start', 'delta'])
  assert.equal(think[1].text, 'private-thought')

  // A normal snapshot still contains only the durable conversation, not the
  // realtime buffer.
  t.module.pushNow(11)
  await t.flush()
  assert.ok(!t.sent.some((entry) => entry.json.includes('private-thought')))

  t.module.onSessionEvent({ id: 'session-1' }, { type: 'turn/end' })
  assert.equal(t.realtimeSent.at(-1).frame.op, 'clear')
})

test('progress events use realtime and write no stored snapshot while a peer is listening', async () => {
  const t = setup({ realtimeIntervalMs: 10, realtimeQuietMs: 10, realtimeMinGapMs: 0, progressFallbackMs: 500 })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const sentBefore = t.sent.length

  // No realtime peer yet: progress falls back to a throttled stored snapshot.
  t.module.onBoundSessionEvent(11, { type: 'assistant/message', data: {} })
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(t.sent.length, sentBefore + 1, 'one durable fallback snapshot without realtime')
  t.module.onBoundSessionEvent(11, { type: 'assistant/message', data: {} })
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(t.sent.length, sentBefore + 1, 'progress is coalesced on the stored lane')

  // With a realtime peer, progress goes out as an ephemeral snapshot frame.
  const frameBytes = (frame) => Array.from(new TextEncoder().encode(JSON.stringify({ v: 1, scope: REALTIME_SCOPE, ...frame })))
  t.dcHandlers.get('WebxdcRealtimeData')(7, { msgId: 555, data: frameBytes({ rt: 'hello', nonce: 'app-1' }) })
  await t.flush()
  t.module.onBoundSessionEvent(11, { type: 'assistant/message', data: {} })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(t.sent.length, sentBefore + 1, 'no stored snapshot for progress while realtime is connected')
  const snap = t.realtimeSent.filter((entry) => entry.frame.rt === 'snap')
  assert.equal(snap.length, 1)
  assert.equal(snap[0].msgId, 555)
  assert.equal(snap[0].frame.payload.type, 'state')
  assert.equal(snap[0].frame.payload.chatId, 11)

  // Key events always write a stored snapshot.
  t.module.onBoundSessionEvent(11, { type: 'turn/end' })
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(t.sent.length, sentBefore + 2, 'turn boundaries still write a stored snapshot')
})

test('snapshot messages and notices carry timestamps for chronological ordering', async () => {
  const t = setup({
    events: [{ seq: 1, time: 1_234, type: 'user/message', data: { content: [{ type: 'text', text: 'timed' }], source: { kind: 'user', rpcId: 'deltachat:11:42' } } }],
  })
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()

  let snapshot = JSON.parse(t.sent.at(-1).json).payload
  assert.equal(snapshot.messages[0].at, 1_234)
  t.module.note(11, '⏹ 已停止。')
  t.module.pushNow(11)
  await t.flush()
  snapshot = JSON.parse(t.sent.at(-1).json).payload
  assert.equal(snapshot.notices.at(-1), '⏹ 已停止。')
  assert.equal(typeof snapshot.noticeTimes.at(-1), 'number')
  assert.equal(snapshot.noticeTimes.length, snapshot.notices.length)
})

test('saved app notifications survive reload but obsolete Web-mirror notices are dropped', async () => {
  const t = setup()
  t.store.data.webxdcNotices = {
    '11': {
      sessionId: 'session-1',
      items: [
        { text: '🖥 来自 Web：\nold duplicate', at: 1 },
        { text: 'saved app notice', at: 2 },
      ],
    },
  }
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)
  await t.flush()
  await t.module.onInstance({ chatId: 11, id: 555 })
  await t.flush()
  const snapshot = JSON.parse(t.sent[t.sent.length - 1].json).payload
  assert.ok(snapshot.notices.includes('saved app notice'))
  assert.equal(snapshot.notices.some((text) => text.includes('来自 Web')), false)
})

test('switching mini-app instances is recorded for the status sheet', async () => {
  const t = setup()
  const read = { payload: undefined, serial: 1 }
  lastRpc = read
  t.rpc.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: read.serial, payload: read.payload }])
  t.module.start(t.dc, 7)

  await t.module.onInstance({ chatId: 11, id: 111 })
  await waitFor(() => t.sent.some((entry) => entry.msgId === 111))
  await t.module.onInstance({ chatId: 11, id: 222 })
  await waitFor(() => t.sent.some((entry) => entry.msgId === 222))
  assert.ok(t.infos.some((line) => line.includes('111 -> 222 (new-message)')), 'a new .xdc message is logged as a switch')

  // An app opened from an older .xdc message keeps talking: follow it and record it.
  action(t.dcHandlers, { v: 1, id: 'hello-old', type: 'hello' }, { msgId: 111 })
  await waitFor(() => {
    const last = t.sent.at(-1)
    if (last === undefined || last.msgId !== 111) return false
    try { return JSON.parse(last.json).payload.miniApp.id === 111 } catch { return false }
  })
  assert.ok(t.infos.some((line) => line.includes('222 -> 111 (older-instance)')))

  const snapshot = JSON.parse(t.sent.at(-1).json).payload
  assert.equal(snapshot.miniApp.id, 111)
  const reasons = snapshot.miniApp.switches.map((entry) => entry.why)
  assert.deepEqual(reasons, ['new-message', 'new-message', 'older-instance'])
  assert.equal(snapshot.miniApp.switches[0].from, null, 'the first instance has no predecessor')
  assert.equal(snapshot.miniApp.switches[2].from, 222)
  assert.equal(snapshot.miniApp.switches[2].to, 111)
  assert.equal(typeof snapshot.miniApp.switches[2].at, 'number')
})

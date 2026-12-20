import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWebxdc } from '../src/webxdc.js'
import { createTurns } from '../src/turns.js'
import { viewTypeOf } from '../src/core.js'
import { parseCommand, COMMANDS } from '../src/commands.js'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Build the module with mocked dependencies and captured side effects. */
function setup({ events = [], records = [], surfaces = {}, usageTurns, agentPreset } = {}) {
  const sent = []
  const dispatched = []
  const uploaded = []
  const sessionsStarted = []
  const adminCalls = []
  const contextCalls = []
  const realNotices = []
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
    getWebxdcStatusUpdates: async () => JSON.stringify([{ serial: 1, payload: undefined }]),
    getBasicChatInfo: async () => ({ chatId: 11, name: 'Tester', chatType: 'Single' }),
    getMessage: async (accountId, msgId) => ({ id: msgId, chatId: 11, viewType: 'Webxdc' }),
  }
  const dc = {
    on: (name, handler) => { dcHandlers.set(name, handler) },
    rpc,
  }
  const ctx = {
    get(name) {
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
    dispatchText: async (chatId, text, actionId) => { dispatched.push({ chatId, text, actionId }) },
    dispatchUpload: async (chatId, upload, actionId) => { uploaded.push({ chatId, upload, actionId }) },
    newSession: async (chatId, choice) => { sessionsStarted.push({ chatId, choice }) },
    adminSession: async (chatId, adminAction) => { adminCalls.push({ chatId, action: adminAction }) },
    setContext: async (chatId, payload) => { contextCalls.push({ chatId, payload }) },
    info: () => {},
    warn: () => {},
    reportError: (scope, error) => { errors.push({ scope, error }) },
    messageOf: (error) => error?.message ?? String(error),
    quietMs: 5,
    minGapMs: 0,
  })
  const flush = () => new Promise((resolve) => { setTimeout(resolve, 15) })
  return { module, sent, dispatched, uploaded, sessionsStarted, adminCalls, contextCalls, realNotices, errors, dc, rpc, dcHandlers, store, flush }
}

/** Feed one app action through the registered core event. */
function action(handlers, payload, { msgId = 555, serial = 1, accountId = 7 } = {}) {
  rpcOfHandlers(handlers).payload = payload
  rpcOfHandlers(handlers).serial = serial
  handlers.get('WebxdcStatusUpdate')(accountId, { msgId, statusUpdateSerial: serial })
}

let lastRpc
function rpcOfHandlers() { return lastRpc }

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
  assert.deepEqual(t.realNotices.map((entry) => entry.text), ['pong'], 'the chat still gets the command output')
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

test('assistant bubbles carry the turn usage trailer, like the chat answers', async () => {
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
  const assistant = snapshot.messages.filter((m) => m.role === 'assistant').map((m) => m.text)
  assert.deepEqual(assistant, ['hello\n\n用量 1.2k tok · 本轮消费 ≈ ¥0.0021', 'no cost here'])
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
  assert.deepEqual(snapshot.settings, { delivery: 'both' }, 'both is the default')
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
    await t.flush()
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

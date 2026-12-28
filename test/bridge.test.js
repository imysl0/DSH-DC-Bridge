import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { test } from 'node:test'
import { createBridge } from '../src/app.js'
import { makeDeltaChat, makeHost, settle, until } from './fake.js'

/** Start a bridge on fakes and wait until it runs; `keepState` keeps `state.json` from earlier tests. */
async function start({ keepState = false, wrapCore, services: extraServices, ...options } = {}) {
  if (!keepState) await rm(join(process.env.DSH_HOME, 'deltachat', 'state.json'), { force: true })
  const host = makeHost(options)
  Object.assign(host.services, extraServices ?? {})
  const chat = makeDeltaChat()
  if (wrapCore !== undefined) wrapCore(chat.core)
  createBridge(host.ctx, host.config, chat.core)
  for (let attempt = 0; attempt < 50 && !chat.calls.some((call) => call.name === 'getFreshMsgs'); attempt += 1) await settle(10)
  return { host, chat }
}

/** @returns the bot's `status.json` document. */
async function statusFile() {
  const { readFile } = await import('node:fs/promises')
  return JSON.parse(await readFile(join(process.env.DSH_HOME, 'deltachat', 'status.json'), 'utf8'))
}

/** @returns the reactions the bot set on one message, oldest first. */
const reactionsOn = (chat, msgId) => chat.calls.filter((call) => call.name === 'sendReaction' && call.args[1] === msgId).map((call) => call.args[2])

/** Run one turn of a session through the bridge's event listener. */
function runTurn(host, sessionId, turn, { requestId, answer, reason = { kind: 'completed' }, source }) {
  host.sessionEvent(sessionId, 'turn/start', { turn })
  if (requestId !== undefined) host.sessionEvent(sessionId, 'user/message', { id: 'u', role: 'user', content: [{ type: 'text', text: 'x' }], source: { kind: 'user', rpcId: requestId } })
  if (source !== undefined) host.sessionEvent(sessionId, 'user/message', { id: 'w', role: 'user', content: [{ type: 'text', text: 'from the web' }], source })
  host.sessionEvent(sessionId, 'assistant/message', { turn, step: 1, message: { content: [{ type: 'text', text: 'Checking.' }, { type: 'tool-call' }] } })
  if (answer !== undefined) host.sessionEvent(sessionId, 'assistant/message', { turn, step: 2, message: { content: [{ type: 'text', text: answer }] } })
  host.sessionEvent(sessionId, 'turn/end', { turn, reason })
}

const texts = (chat) => chat.sent.map((message) => message.text)

test('an allowed message becomes a prompt in a new session, and the answer comes back as plain text', async () => {
  const { host, chat } = await start()
  const msgId = await chat.handled(chat.addIncoming({ text: 'hello' }))
  assert.equal(host.prompts.length, 1)
  const [prompt] = host.prompts
  assert.equal(prompt.requestId, `deltachat:10:${msgId}`)
  assert.equal(prompt.mode, 'queue')
  assert.match(prompt.content[0].text, /^\[Tester 的消息\(10, \d+\)\]\nhello$/u)
  assert.ok(chat.calls.some((call) => call.name === 'markseenMsgs' && call.args[1][0] === msgId))
  runTurn(host, prompt.sessionId, 1, { requestId: prompt.requestId, answer: 'Hi **there**.' })
  await until(() => chat.sent.length > 0, 'the answer')
  assert.deepEqual(texts(chat), ['Hi there.'])
  assert.equal(chat.sent[0].quotedMessageId, null)
  host.dispose()
})

test('a stranger is ignored and remembered, with no read receipt', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'let me in', fromId: 12 }))
  assert.equal(host.prompts.length, 0)
  assert.deepEqual(chat.sent, [])
  assert.ok(chat.calls.some((call) => call.name === 'marknoticedChat'))
  assert.ok(!chat.calls.some((call) => call.name === 'markseenMsgs'))
  const status = await (await import('node:fs/promises')).readFile(`${process.env.DSH_HOME}/deltachat/state.json`, 'utf8')
  assert.match(status, /contact-12/u)
  host.dispose()
})

test('a message during a running turn is steered into it and marked with a reaction', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'first' }))
  const sessionId = host.prompts[0].sessionId
  host.agents.get(sessionId).status = 'running'
  const second = await chat.handled(chat.addIncoming({ text: 'also this' }))
  assert.equal(host.prompts[1].mode, 'steer')
  assert.ok(chat.calls.some((call) => call.name === 'sendReaction' && call.args[1] === second && call.args[2][0] === '👀'))
  host.dispose()
})

test('the answer quotes its prompt when newer messages arrived meanwhile', async () => {
  const { host, chat } = await start()
  const first = await chat.handled(chat.addIncoming({ text: 'first' }))
  const { sessionId, requestId } = host.prompts[0]
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  await chat.handled(chat.addIncoming({ text: '/ping' }))
  host.sessionEvent(sessionId, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Answer.' }] } })
  host.sessionEvent(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => texts(chat).includes('Answer.'), 'the answer')
  const answer = chat.sent.find((message) => message.text === 'Answer.')
  assert.equal(answer.quotedMessageId, first)
  host.dispose()
})

test('turns started elsewhere are mirrored, failures reported, and [SILENT] posts nothing', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  runTurn(host, sessionId, 1, { source: { kind: 'user', rpcId: 'web-1' }, answer: 'Web answer' })
  runTurn(host, sessionId, 2, { requestId, reason: { kind: 'error', error: { message: 'rate limited' } } })
  runTurn(host, sessionId, 3, { requestId, answer: '[SILENT]' })
  runTurn(host, sessionId, 4, { requestId, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await until(() => chat.sent.length >= 3, 'three messages')
  await settle()
  assert.deepEqual(texts(chat), ['🖥 来自 Web：\nfrom the web', 'Web answer', '❌ rate limited'])
  host.dispose()
})

test('with mirroring off only Delta Chat turns are delivered', async () => {
  const { host, chat } = await start({ config: { mirrorTurns: false } })
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  runTurn(host, sessionId, 1, { source: { kind: 'user', rpcId: 'web-1' }, answer: 'Web answer' })
  runTurn(host, sessionId, 2, { requestId, answer: 'Mine' })
  await until(() => texts(chat).includes('Mine'), 'the answer')
  await settle()
  assert.deepEqual(texts(chat), ['Mine'])
  host.dispose()
})

test('commands pick models by number, start new sessions and stop turns', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  await chat.handled(chat.addIncoming({ text: '/model' }))
  assert.match(texts(chat).at(-1), /1\. Provider One \(1\) ✅\n2\. Provider Two \(2\)/u)
  await chat.handled(chat.addIncoming({ text: '/model 2' }))
  assert.match(texts(chat).at(-1), /2\. Model Three/u)
  await chat.handled(chat.addIncoming({ text: '/model 2 2' }))
  assert.equal(texts(chat).at(-1), '🤖 模型：Model Three')
  assert.deepEqual(host.selected.at(-1), { sessionId, provider: 'p2', model: 'm3' })
  host.agents.get(sessionId).status = 'running'
  await chat.handled(chat.addIncoming({ text: '/stop' }))
  assert.equal(host.agents.get(sessionId).cancelled, 1)
  assert.equal(texts(chat).at(-1), '⏹ 已停止。')
  host.agents.get(sessionId).status = 'idle'
  await chat.handled(chat.addIncoming({ text: '/new' }))
  assert.match(texts(chat).at(-1), /^🆕 新会话/u)
  await chat.handled(chat.addIncoming({ text: 'next' }))
  const next = host.prompts.at(-1)
  assert.notEqual(next.sessionId, sessionId)
  assert.deepEqual(host.agents.get(next.sessionId).model.selection, { provider: 'p2', model: 'm3' })
  await chat.handled(chat.addIncoming({ text: '/help' }))
  assert.match(texts(chat).at(-1), /^命令：\n\/help/u)
  host.dispose()
})

test('switching sessions while a turn runs keeps the turn running and stops sending it here', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const first = host.prompts[0].sessionId
  await chat.handled(chat.addIncoming({ text: '/new' }))
  await chat.handled(chat.addIncoming({ text: 'second session' }))
  const second = host.prompts.at(-1).sessionId
  assert.notEqual(second, first)
  host.services.sessionQuery.listSessions = async () => [
    { header: { id: first, cwd: '/work/one', createdAt: 1 } },
    { header: { id: second, cwd: '/work/one', createdAt: 2 } },
  ]
  await chat.handled(chat.addIncoming({ text: '/sessions 1 2' }))
  assert.match(texts(chat).at(-1), /本聊天现在继续/u)
  const promptId = await chat.handled(chat.addIncoming({ text: 'work on the first again' }))
  const { requestId } = host.prompts.at(-1)
  assert.equal(host.prompts.at(-1).sessionId, first)
  const agent = host.agents.get(first)
  agent.status = 'running'
  host.sessionEvent(first, 'turn/start', { turn: 1 })
  host.sessionEvent(first, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  await chat.handled(chat.addIncoming({ text: '/sessions 1 1' }))
  await until(() => /本聊天现在继续/u.test(texts(chat).at(-1) ?? ''), 'the switch notice')
  assert.match(texts(chat).at(-1), /没有停止/u)
  assert.equal(agent.cancelled, 0, 'the running turn was not cancelled')
  assert.equal(agent.status, 'running')
  host.sessionEvent(first, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Old answer' }] } })
  host.sessionEvent(first, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await settle()
  assert.ok(!texts(chat).includes('Old answer'), 'the switched-away chat gets no answer for the old session')
  await chat.handled(chat.addIncoming({ text: 'now here' }))
  assert.equal(host.prompts.at(-1).sessionId, second)
  assert.ok(chat.calls.some((call) => call.name === 'sendReaction' && call.args[1] === promptId && call.args[2].length === 0), 'the old working sign is cleared')
  host.dispose()
})

test('the mini-app switches by stable session id and refuses an archived or missing target', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const first = host.prompts[0].sessionId
  await chat.handled(chat.addIncoming({ text: '/new' }))
  await chat.handled(chat.addIncoming({ text: 'second session' }))
  const second = host.prompts.at(-1).sessionId
  assert.notEqual(second, first)

  host.services.sessionQuery.listSessions = async () => [
    { header: { id: first, cwd: '/work/one', createdAt: 1 } },
    { header: { id: second, cwd: '/work/one', createdAt: 2 } },
  ]
  host.services.workspaceRegistry.archivedSessionIds = []
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const snapshots = []
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { snapshots.push(JSON.parse(json).payload) }
  let serial = 0
  const switchTo = (id, sessionId) => {
    serial += 1
    const payload = { v: 1, id, type: 'switch-session', sessionId }
    chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial, payload }])
    chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: serial })
  }

  host.services.workspaceRegistry.archivedSessionIds = [first]
  switchTo('sw-archived', first)
  await until(() => snapshots.some((snapshot) => snapshot.acked.includes('sw-archived')), 'the archived rejection', 2_000)
  assert.ok(snapshots.at(-1).notices.some((text) => text.includes('已在电脑端归档')), `notices: ${JSON.stringify(snapshots.at(-1).notices)}`)
  await chat.handled(chat.addIncoming({ text: 'still second' }))
  assert.equal(host.prompts.at(-1).sessionId, second, 'the archived target is not selected')

  host.services.workspaceRegistry.archivedSessionIds = []
  switchTo('sw-ok', first)
  await until(
    () => snapshots.some((snapshot) => snapshot.session?.id === first && snapshot.acked.includes('sw-ok')),
    'the session switch snapshot',
    2_000,
  )
  await chat.handled(chat.addIncoming({ text: 'now first' }))
  assert.equal(host.prompts.at(-1).sessionId, first)

  host.services.sessionQuery.listSessions = async () => [
    { header: { id: first, cwd: '/work/one', createdAt: 1 } },
  ]
  switchTo('sw-missing', second)
  await until(() => snapshots.some((snapshot) => snapshot.acked.includes('sw-missing')), 'the missing-session rejection', 2_000)
  assert.ok(snapshots.at(-1).notices.some((text) => text.includes('已经不存在')), `notices: ${JSON.stringify(snapshots.at(-1).notices)}`)
  await chat.handled(chat.addIncoming({ text: 'still first' }))
  assert.equal(host.prompts.at(-1).sessionId, first, 'the missing target is not selected')
  host.dispose()
})

test('desktop archive and unarchive events refresh the mini-app session list', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  host.services.sessionQuery.listSessions = async () => [
    { header: { id: sessionId, cwd: '/work/one', createdAt: 1 } },
  ]
  const snapshots = []
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { snapshots.push(JSON.parse(json).payload) }
  await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  await until(() => snapshots.length > 0, 'the initial snapshot', 1_500)
  assert.ok(snapshots.at(-1).workspaces.some((workspace) => workspace.sessions.some((session) => session.id === sessionId)))

  const beforeArchive = snapshots.length
  host.services.workspaceRegistry.archivedSessionIds = [sessionId]
  host.emit('workspace/session-archived', { sessionId })
  await until(
    () => snapshots.slice(beforeArchive).some((snapshot) => snapshot.workspaces.some((workspace) => workspace.archived.some((session) => session.id === sessionId))),
    'the archive refresh snapshot',
    6_500,
  )

  const beforeUnarchive = snapshots.length
  host.services.workspaceRegistry.archivedSessionIds = []
  host.emit('workspace/session-unarchiving', { sessionId })
  await until(
    () => snapshots.slice(beforeUnarchive).some((snapshot) => snapshot.workspaces.some((workspace) => workspace.sessions.some((session) => session.id === sessionId))),
    'the unarchive refresh snapshot',
    6_500,
  )
  host.dispose()
})

test('a file can be routed to the mini-app only, listed as a card, and downloaded in chunks', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  const updates = []
  let serial = 0
  let payload
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { updates.push(JSON.parse(json).payload) }
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial, payload }])
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const send = (next) => {
    serial += 1
    payload = next
    chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: serial })
  }

  send({ v: 1, id: 'file-mode', type: 'setting', key: 'fileDelivery', value: 'app' })
  await until(() => updates.some((item) => item.type === 'state' && item.settings?.fileDelivery === 'app'), 'the app-only file setting', 2_000)

  const filePath = join(process.env.DSH_HOME, 'deltachat', 'sample-report.txt')
  const fileBody = Buffer.alloc(100_000)
  for (let index = 0; index < fileBody.length; index += 1) fileBody[index] = (index * 31) % 251
  await writeFile(filePath, fileBody)
  const sentBefore = chat.sent.length
  host.sessionEvent(sessionId, 'deliverables/presented', { files: [{ path: filePath }] })
  const statePath = join(process.env.DSH_HOME, 'deltachat', 'state.json')
  await until(() => {
    try {
      const saved = JSON.parse(readFileSync(statePath, 'utf8'))
      return Object.values(saved.files ?? {}).some((file) => file.name === 'sample-report.txt')
    } catch {
      return false
    }
  }, 'the file index entry', 2_000)

  send({ v: 1, id: 'hello-file-card', type: 'hello' })
  await until(() => updates.some((item) => item.type === 'state' && item.files?.some((file) => file.name === 'sample-report.txt')), 'the file card snapshot', 2_000)
  const snapshot = updates.find((item) => item.type === 'state' && item.files?.some((file) => file.name === 'sample-report.txt'))
  const card = snapshot.files.find((file) => file.name === 'sample-report.txt')
  assert.equal(card.downloadable, true)
  assert.equal(card.tooLarge, false)
  assert.equal(chat.sent.length, sentBefore, 'an app-only file creates no Delta Chat message')

  send({ v: 1, id: 'file-download', type: 'file-request', fileId: card.id })
  await until(() => updates.some((item) => item.type === 'file-chunk'), 'the file chunks', 2_000)
  const chunks = updates.filter((item) => item.type === 'file-chunk')
  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].fileId, card.id)
  assert.equal(chunks[0].transferId, 'file-download')
  assert.deepEqual(chunks.map((chunk) => chunk.index), [0, 1])
  assert.ok(chunks.every((chunk) => chunk.total === 2))
  assert.ok(chunks.every((chunk) => chunk.size === fileBody.length))
  const rebuilt = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data, 'base64')))
  assert.deepEqual(rebuilt, fileBody)
  assert.equal(chunks[0].sha256, createHash('sha256').update(fileBody).digest('hex'))
  host.dispose()
})

test('a file over 5MB falls back to chat and gets a non-downloadable mini-app hint', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  const updates = []
  let serial = 0
  let payload
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { updates.push(JSON.parse(json).payload) }
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial, payload }])
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const send = (next) => {
    serial += 1
    payload = next
    chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: serial })
  }
  send({ v: 1, id: 'file-mode-app', type: 'setting', key: 'fileDelivery', value: 'app' })
  await until(() => updates.some((item) => item.type === 'state' && item.settings?.fileDelivery === 'app'), 'the app file setting', 2_000)

  const filePath = join(process.env.DSH_HOME, 'deltachat', 'big-file.bin')
  await writeFile(filePath, Buffer.alloc(5 * 1024 * 1024 + 1))
  host.sessionEvent(sessionId, 'deliverables/presented', { files: [{ path: filePath }] })
  await until(() => chat.sent.some((message) => message.file === filePath), 'the large chat attachment', 2_000)

  const statePath = join(process.env.DSH_HOME, 'deltachat', 'state.json')
  await until(() => {
    try {
      const saved = JSON.parse(readFileSync(statePath, 'utf8'))
      return Object.values(saved.files ?? {}).some((file) => file.name === 'big-file.bin')
    } catch {
      return false
    }
  }, 'the large file hint entry', 2_000)
  send({ v: 1, id: 'hello-big-file', type: 'hello' })
  await until(() => updates.some((item) => item.type === 'state' && item.files?.some((file) => file.name === 'big-file.bin')), 'the large file hint snapshot', 2_000)
  const snapshot = updates.find((item) => item.type === 'state' && item.files?.some((file) => file.name === 'big-file.bin'))
  const card = snapshot.files.find((file) => file.name === 'big-file.bin')
  assert.equal(card.tooLarge, true)
  assert.equal(card.downloadable, false)
  assert.equal(chat.sent.filter((message) => message.file === filePath).length, 1, 'the fallback file is in chat exactly once')
  host.dispose()
})

test('notification display is separate from answers and app-only notices survive in state', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  const updates = []
  let serial = 0
  let payload
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { updates.push(JSON.parse(json).payload) }
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial, payload }])
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const send = (next) => {
    serial += 1
    payload = next
    chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: serial })
  }
  send({ v: 1, id: 'notify-mode-app', type: 'setting', key: 'notifyDelivery', value: 'app' })
  await until(() => updates.some((item) => item.type === 'state' && item.settings?.notifyDelivery === 'app'), 'the app notification setting', 2_000)

  const sentBefore = chat.sent.length
  host.sessionEvent(sessionId, 'user/message', {
    source: { kind: 'schedule', rpcId: 'schedule-notice-1' },
    content: [{ type: 'text', text: 'from schedule notice' }],
  })
  const statePath = join(process.env.DSH_HOME, 'deltachat', 'state.json')
  await until(() => {
    try {
      const saved = JSON.parse(readFileSync(statePath, 'utf8'))
      return saved.webxdcNotices?.['10']?.items?.some((entry) => entry.text.includes('from schedule notice'))
    } catch {
      return false
    }
  }, 'the persisted app notice', 2_000)
  assert.equal(chat.sent.length, sentBefore, 'an app-only notification does not enter the chat')
  send({ v: 1, id: 'hello-notice-1', type: 'hello' })
  await until(() => updates.some((item) => item.type === 'state' && item.notices?.some((text) => text.includes('from schedule notice'))), 'the app notification snapshot', 2_000)
  assert.equal(updates.some((item) => item.type === 'state' && item.files?.length > 0), false)

  send({ v: 1, id: 'notify-mode-both', type: 'setting', key: 'notifyDelivery', value: 'both' })
  await until(() => updates.some((item) => item.type === 'state' && item.settings?.notifyDelivery === 'both'), 'the both notification setting', 2_000)
  host.sessionEvent(sessionId, 'user/message', {
    source: { kind: 'schedule', rpcId: 'schedule-notice-2' },
    content: [{ type: 'text', text: 'from schedule both' }],
  })
  await until(() => chat.sent.some((message) => String(message.text).includes('from schedule both')), 'the mirrored notification in chat', 2_000)
  send({ v: 1, id: 'hello-notice-2', type: 'hello' })
  await until(() => updates.some((item) => item.type === 'state' && item.notices?.some((text) => text.includes('from schedule both'))), 'the mirrored notification in the app', 2_000)

  const agent = host.agents.get(sessionId)
  const webPrompt = { source: { kind: 'user', rpcId: 'web-dup-1' }, content: [{ type: 'text', text: 'from web duplicate' }] }
  agent.session.append('user/message', webPrompt)
  const webEvent = agent.session.snapshotEvents().at(-1)
  webEvent.seq = 9999
  webEvent.time = Date.now()
  host.sessionEvent(sessionId, 'user/message', webPrompt)
  await until(() => chat.sent.some((message) => String(message.text).includes('from web duplicate')), 'the chat-side Web mirror', 2_000)
  send({ v: 1, id: 'hello-notice-3', type: 'hello' })
  await until(() => updates.some((item) => item.type === 'state' && item.messages?.some((message) => message.role === 'user' && message.text === 'from web duplicate')), 'the original Web message in the app', 2_000)
  const withWebPrompt = [...updates].reverse().find((item) => item.type === 'state' && item.messages?.some((message) => message.role === 'user' && message.text === 'from web duplicate'))
  assert.equal(withWebPrompt.notices.some((text) => text.includes('来自 Web')), false, 'the app shows only the original user bubble')
  host.dispose()
})

test('the mini-app new-session action chooses the workspace and preset of the next session', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const oldSession = host.prompts[0].sessionId
  host.services.agentPresets = {
    list: async () => [{ id: 'standard' }, { id: 'cordis' }],
    remoteExportList: async () => ({ presets: [{ id: 'standard', isDefault: true }, { id: 'cordis' }] }),
  }
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const payload = { v: 1, id: 'ns-1', type: 'new-session', workspace: '/work/two', preset: 'cordis' }
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: 1, payload }])
  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: 1 })
  await settle(150)
  const state = JSON.parse(await (await import('node:fs/promises')).readFile(join(process.env.DSH_HOME, 'deltachat', 'state.json'), 'utf8'))
  assert.equal(state.chats['10'].sessionId, undefined, 'the old session is released')
  assert.equal(state.chats['10'].cwd, '/work/two')
  assert.equal(state.chats['10'].preset, 'cordis')
  const created = []
  const originalCreate = host.services.sessionController.create
  host.services.sessionController.create = async (request) => { created.push(request); return originalCreate(request) }
  await chat.handled(chat.addIncoming({ text: 'fresh' }))
  assert.deepEqual(created.at(-1), { cwd: '/work/two', agentPreset: 'cordis' })
  assert.notEqual(host.prompts.at(-1).sessionId, oldSession)
  host.dispose()
})

test('the mini-app can add an existing directory as a workspace and gets clear path errors', async () => {
  const { host, chat } = await start()
  const before = host.services.workspaceRegistry.list()
  const added = []
  host.services.workspaceRegistry.list = () => [...before, ...added]
  host.services.workspaceRegistry.create = async (path) => {
    const workspace = { id: 'w-new', path, title: 'new', sessionIds: [], attachSession: async () => {} }
    added.push(workspace)
    return workspace
  }
  const updates = []
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { updates.push(JSON.parse(json).payload) }
  let serial = 0
  let payload
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial, payload }])
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))

  payload = { v: 1, id: 'ws-add-1', type: 'workspace-create', path: '/work/new' }
  serial += 1
  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: serial })
  await until(() => updates.some((item) => item.type === 'state' && item.acked?.includes('ws-add-1')), 'the workspace add ack', 1_500)
  assert.deepEqual(added.map((workspace) => workspace.path), ['/work/new'])
  assert.ok(updates.some((item) => item.workspaces?.some((workspace) => workspace.path === '/work/new')), 'the new workspace appears in the picker')

  payload = { v: 1, id: 'ws-add-bad', type: 'workspace-create', path: 'relative/folder' }
  serial += 1
  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: serial })
  await until(() => updates.some((item) => item.notices?.some((text) => text.includes('绝对路径'))), 'a clear absolute-path error', 1_500)
  assert.equal(added.length, 1, 'an invalid path never creates a workspace')
  host.dispose()
})

test('a multi-image mini-app batch becomes one ordered prompt only after every part arrives', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const agent = host.agents.get(host.prompts[0].sessionId)
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const image = (id, index, name, extra = {}) => ({
    v: 1, id, type: 'upload', kind: 'image', name, mime: 'image/jpeg',
    data: Buffer.from(name).toString('base64'), batchId: 'batch-1', index, total: 2, ...extra,
  })
  const updates = [
    { serial: 1, payload: image('batch-part-2', 1, 'second.jpg') },
    { serial: 2, payload: image('batch-part-1', 0, 'first.jpg', { text: '一起看这两张' }) },
  ]
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify(updates)

  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: 1 })
  await settle(120)
  assert.equal(host.prompts.length, 1, 'the first part is held while the other part is missing')

  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: 2 })
  await until(() => agent.received.length + agent.steered.length === 1, 'one combined batch prompt', 1_000)
  const message = agent.received[0] ?? agent.steered[0]
  assert.equal(message.source.rpcId, 'deltachat:10:xdc:batch-batch-1')
  const text = message.content.find((block) => block.type === 'text')?.text
  assert.equal(text, [
    '[Picture 1/2 "first.jpg" from the DSH mini-app]',
    '[Picture 2/2 "second.jpg" from the DSH mini-app]',
    '一起看这两张',
  ].join('\n'))
  assert.deepEqual(
    message.content.filter((block) => block.type === 'image').map((block) => block.attachment.id),
    ['img-first.jpg', 'img-second.jpg'],
  )
  host.dispose()
})

test('a chunked file from the mini-app is reassembled into one file prompt', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const agent = host.agents.get(host.prompts[0].sessionId)
  const instId = await chat.handled(chat.addIncoming({ viewType: 'Webxdc', file: 'x.xdc', fileName: 'x.xdc' }))
  const chunk = (serial, index, data, extra = {}) => ({
    serial,
    payload: {
      v: 1, id: 'file-1', type: 'upload', kind: 'file', name: 'notes.txt', mime: 'text/plain',
      data, chunkIndex: index, chunkTotal: 2, ...extra,
    },
  })
  const updates = [
    chunk(1, 1, 'bG8='),
    chunk(2, 0, 'aGVs', { text: 'please read' }),
  ]
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify(updates)

  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: 1 })
  await settle(120)
  assert.equal(host.prompts.length, 1, 'the first chunk is held while the other chunk is missing')

  chat.emit('WebxdcStatusUpdate', 1, { msgId: instId, statusUpdateSerial: 2 })
  await until(() => agent.received.length + agent.steered.length === 1, 'one reassembled file prompt', 1_000)
  const message = agent.received[0] ?? agent.steered[0]
  assert.equal(message.source.rpcId, 'deltachat:10:xdc:file-1')
  assert.equal(message.content.find((block) => block.type === 'text')?.text, '[File "notes.txt" from the DSH mini-app]\nplease read')
  assert.deepEqual(message.content.filter((block) => block.type === 'file').map((block) => block.attachment.id), ['file-notes.txt'])
  host.dispose()
})

test('/fork opens a group with the allowed members, bound to the forked session', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  await chat.handled(chat.addIncoming({ text: '/fork Side quest' }))
  const group = [...chat.chats.values()].find((entry) => entry.name === 'Side quest')
  assert.deepEqual(group.contacts, [11])
  assert.match(texts(chat).at(-1), /已把 fork 建进新群 "Side quest"/u)
  await chat.handled(chat.addIncoming({ text: 'in the fork', chatId: group.id }))
  assert.equal(host.prompts.at(-1).sessionId, `${sessionId}-fork`)
  host.dispose()
})

test('the send service delivers, records the send, and a quote of it names the job', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const sessionId = host.prompts[0].sessionId
  const result = await host.service().send({ to: 10, text: 'Plan for **today**', from: { job: 'Daily plan' } })
  assert.equal(result.recorded, true)
  assert.equal(texts(chat).at(-1), 'Plan for today')
  const events = host.agents.get(sessionId).session.snapshotEvents()
  assert.match(events.at(-1).data.content[0].text, /^\[Sent to Delta Chat chat "Test Person" by job "Daily plan"\]\nPlan for \*\*today\*\*/u)
  await chat.handled(chat.addIncoming({ text: 'ok', quote: { kind: 'WithMessage', messageId: result.messageIds[0], text: 'Plan for today' } }))
  assert.match(host.prompts.at(-1).content[0].text, /\[Replying to a message job "Daily plan" sent here:\]\nPlan for \*\*today\*\*/u)
  await assert.rejects(host.service().send({ to: 99, text: 'x' }), /未知聊天 99/u)
  await assert.rejects(host.service().send({ to: 10, files: ['relative.txt'] }), /文件路径必须是绝对路径/u)
  host.dispose()
})

test('a question from a Delta Chat turn is asked in the chat and answered by number', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  const agent = host.agents.get(sessionId)
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  const [handler] = agent.handlers.get('user-questions/request')
  const answer = handler({ questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }, () => 'unhandled')
  await settle()
  assert.match(texts(chat).at(-1), /❓ Which\?\n\n1\. A\n2\. B/u)
  chat.addIncoming({ text: '2' })
  assert.deepEqual(await answer, { answers: [{ id: 'q1', selected: ['B'] }] })
  assert.equal(host.prompts.length, 1)
  const [approval] = agent.handlers.get('approval/request')
  const outcome = approval({ toolName: 'bash', reason: 'rm -rf build' }, () => 'unhandled')
  await settle()
  assert.match(texts(chat).at(-1), /需要批准 bash/u)
  chat.addIncoming({ text: '/allow' })
  assert.equal(await outcome, 'allowed-once')
  host.dispose()
})

test('a reply typed in the mini-app answers a pending question and accepts an approval', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  const agent = host.agents.get(sessionId)
  const { enqueue, waitForResult } = await import('../src/spool.js')
  const snapshots = []
  chat.handlers.sendWebxdcStatusUpdate = async (_account, _msgId, json) => { snapshots.push(JSON.parse(json).payload) }
  await waitForResult(await enqueue({ op: 'webxdc-push', chat: 10, msg: 555 }), 8000)
  let payload
  chat.handlers.getWebxdcStatusUpdates = async () => JSON.stringify([{ serial: 1, payload }])
  const sendFromApp = (id, text) => {
    payload = { v: 1, id, type: 'send', text }
    chat.emit('WebxdcStatusUpdate', 1, { msgId: 555, statusUpdateSerial: 1 })
  }
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  const [ask] = agent.handlers.get('user-questions/request')
  const answer = ask({ questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }, () => 'unhandled')
  await settle()
  await until(() => snapshots.some((snapshot) => snapshot.prompt?.question?.options?.length === 2), 'the question options in a snapshot', 800)
  const questionSnapshot = snapshots.find((snapshot) => snapshot.prompt?.question?.options?.length === 2)
  assert.equal(questionSnapshot.prompt.question.question, 'Which?')
  assert.deepEqual(questionSnapshot.prompt.question.options.map((option) => option.label), ['A', 'B'])
  assert.equal(questionSnapshot.prompt.question.multiSelect, false)
  sendFromApp('app-answer-1', 'B')
  assert.deepEqual(await answer, { answers: [{ id: 'q1', selected: ['B'] }] })
  assert.equal(host.prompts.length, 1, 'a mini-app answer did not become a new prompt')
  const [approval] = agent.handlers.get('approval/request')
  const outcome = approval({ toolName: 'bash', reason: 'ls' }, () => 'unhandled')
  await settle()
  await until(() => snapshots.some((snapshot) => snapshot.prompt?.approvals?.some((entry) => entry.toolName === 'bash')), 'the approval in a snapshot', 800)
  const approvalSnapshot = snapshots.find((snapshot) => snapshot.prompt?.approvals?.some((entry) => entry.toolName === 'bash'))
  assert.equal(approvalSnapshot.prompt.approvals[0].reason, 'ls')
  sendFromApp('app-answer-2', '/allow')
  assert.equal(await outcome, 'allowed-once')
  assert.equal(host.prompts.length, 1, '/allow from the mini-app did not become a prompt')
  host.dispose()
})

/** Add a second allowed chat (a group with the same tester) and bind it to `sessionId` via /sessions. */
async function shareSession(host, chat, sessionId) {
  chat.chats.set(20, { id: 20, name: 'Phone', chatType: 'Group', isContactRequest: false, isDeviceChat: false, contacts: [11] })
  host.services.sessionQuery.listSessions = async () => [{ header: { id: sessionId, cwd: '/work/one', createdAt: Date.now() } }]
  await chat.handled(chat.addIncoming({ chatId: 20, text: '/sessions 1 1' }))
}

test('two chats can share one session: a prompt from either joins it and the answer goes to both', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId } = host.prompts[0]
  await shareSession(host, chat, sessionId)
  await chat.handled(chat.addIncoming({ chatId: 20, text: 'from the phone' }))
  const prompt = host.prompts.at(-1)
  assert.equal(prompt.sessionId, sessionId, 'the second chat continues the same session')
  assert.equal(host.agents.size, 1, 'no second session was created')
  runTurn(host, sessionId, 1, { requestId: prompt.requestId, answer: 'Shared answer' })
  await until(() => chat.sent.filter((message) => message.text === 'Shared answer').length === 2, 'the answer in both chats')
  assert.deepEqual(chat.sent.filter((message) => message.text === 'Shared answer').map((message) => message.chatId).sort((a, b) => a - b), [10, 20])
  host.dispose()
})

test('questions and approvals are asked in every bound chat; the first answer wins', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  await shareSession(host, chat, sessionId)
  const agent = host.agents.get(sessionId)
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  const [ask] = agent.handlers.get('user-questions/request')
  const answer = ask({ questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }, () => 'unhandled')
  await settle()
  assert.match(texts(chat).at(-1), /❓ Which\?/u)
  assert.ok(chat.sent.some((message) => message.chatId === 20 && /❓ Which\?/u.test(message.text)), 'the question reaches the second chat too')
  chat.addIncoming({ chatId: 20, text: '2' })
  assert.deepEqual(await answer, { answers: [{ id: 'q1', selected: ['B'] }] })
  const [approval] = agent.handlers.get('approval/request')
  const outcome = approval({ toolName: 'bash', reason: 'rm -rf build' }, () => 'unhandled')
  await settle()
  assert.ok(chat.sent.filter((message) => /需要批准 bash/u.test(message.text)).map((message) => message.chatId).sort((a, b) => a - b).join(',') === '10,20', 'the approval reaches both chats')
  chat.addIncoming({ chatId: 20, text: '/allow' })
  assert.equal(await outcome, 'allowed-once')
  await settle()
  chat.addIncoming({ chatId: 10, text: '/allow' })
  await until(() => texts(chat).at(-1) === '没有等待中的工具请求。', 'the shared approval is gone for the other chat')
  assert.equal(host.prompts.length, 1, '/allow did not create a prompt')
  host.dispose()
})

test('the command line can allow a key and join only allowed invites', async () => {
  const { host, chat } = await start()
  const edits = []
  host.ctx.fiber = { entry: 'entry-1' }
  host.services.configEditor = {
    async edit(entry, change) {
      const next = change({ allowedUsers: host.config.allowedUsers.get() })
      edits.push({ entry, next })
      host.config.allowedUsers.value = next.allowedUsers
    },
  }
  const { enqueue, waitForResult } = await import('../src/spool.js')
  const allowed = await waitForResult(await enqueue({ op: 'allow', fingerprint: '3c1f 9e0a 5b7d 2468 ace0 1357 9bdf 0246 8ace 1357', name: 'Friend' }), 5000)
  assert.deepEqual(allowed, { ok: true, result: { fingerprint: '3C1F9E0A5B7D2468ACE013579BDF02468ACE1357', name: 'Friend' } })
  assert.equal(edits[0].entry, 'entry-1')
  assert.equal(host.config.allowedUsers.get().length, 2)
  chat.handlers.checkQr = async (_account, link) => ({ kind: 'askVerifyContact', fingerprint: link.endsWith('friend') ? '3C1F 9E0A 5B7D 2468 ACE0 1357 9BDF 0246 8ACE 1357' : 'AAAA BBBB CCCC DDDD EEEE FFFF 0000 1111 2222 3333' })
  chat.handlers.secureJoin = async () => 42
  const refused = await waitForResult(await enqueue({ op: 'join', link: 'https://i.delta.chat/#stranger' }), 5000)
  assert.equal(refused.ok, false)
  assert.match(refused.error, /不在 allowedUsers 里/u)
  const joined = await waitForResult(await enqueue({ op: 'join', link: 'https://i.delta.chat/#friend' }), 5000)
  assert.deepEqual(joined.result, { chatId: 42, name: 'Friend', fingerprint: '3C1F9E0A5B7D2468ACE013579BDF02468ACE1357' })
  host.dispose()
})

test('allow falls back to the bot allowlist when the config editor refuses', async () => {
  const { host } = await start()
  host.ctx.fiber = { entry: 'entry-1' }
  host.services.configEditor = {
    async edit() { throw new Error('HMR transactions cannot be nested') },
  }
  const { enqueue, waitForResult } = await import('../src/spool.js')
  const allowed = await waitForResult(await enqueue({ op: 'allow', fingerprint: 'AAAA BBBB CCCC DDDD EEEE FFFF 0000 1111 2222 3333', name: 'Gracie' }), 5000)
  assert.deepEqual(allowed, { ok: true, result: { fingerprint: 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333', name: 'Gracie' } })
  const state = JSON.parse(await (await import('node:fs/promises')).readFile(`${process.env.DSH_HOME}/deltachat/state.json`, 'utf8'))
  assert.equal(state.allowed['AAAABBBBCCCCDDDDEEEEFFFF0000111122223333'].name, 'Gracie')
  const status = await waitForResult(await enqueue({ op: 'status' }), 5000)
  assert.equal(status.ok, true)
  assert.equal(status.result.allowedUsers, 2)
  host.dispose()
})

test('the bot waits for the first-run choice before creating an account', async () => {
  let starts = 0
  const { host } = await start({
    config: { setupDone: false },
    wrapCore: (core) => {
      const original = core.startServer
      core.startServer = (...args) => {
        starts += 1
        return original(...args)
      }
    },
  })
  for (let attempt = 0; attempt < 300 && (await statusFile()).state !== 'needs-setup'; attempt += 1) await settle(10)
  assert.equal((await statusFile()).state, 'needs-setup')
  assert.equal(starts, 0)
  const status = await statusFile()
  assert.match(status.detail, /初始设置/u)
  host.dispose()
})

test('manual mode passes the stored credentials to the account setup', async () => {
  let captured
  const { host } = await start({
    config: { accountMode: 'manual', setupDone: true },
    services: {
      credentials: {
        resolve: async (ref) => ({ value: ref === 'DELTACHAT_ACCOUNT_ADDRESS' ? 'me@example.org' : 'hunter2', source: 'file' }),
      },
    },
    wrapCore: (core) => {
      const original = core.ensureAccount
      core.ensureAccount = async (dc, options) => {
        captured = options
        return original(dc, options)
      }
    },
  })
  await until(() => captured !== undefined, 'the account setup', 300)
  assert.equal(captured.mode, 'manual')
  assert.equal(captured.address, 'me@example.org')
  assert.equal(captured.password, 'hunter2')
  assert.equal(captured.deleteDeviceAfter, 2 * 86_400, 'the default retention reaches the setup')
  assert.equal((await statusFile()).state, 'running')
  host.dispose()
})

test('manual mode with stored credentials starts even when an older setupDone flag is false', async () => {
  let captured
  const { host } = await start({
    config: { accountMode: 'manual', setupDone: false },
    services: {
      credentials: {
        resolve: async (ref) => ({ value: ref === 'DELTACHAT_ACCOUNT_ADDRESS' ? 'me@example.org' : 'hunter2', source: 'file' }),
      },
    },
    wrapCore: (core) => {
      const original = core.ensureAccount
      core.ensureAccount = async (dc, options) => {
        captured = options
        return original(dc, options)
      }
    },
  })
  await until(() => captured !== undefined, 'the manual account setup despite the stale flag', 500)
  assert.equal(captured.mode, 'manual')
  assert.equal(captured.address, 'me@example.org')
  assert.equal(captured.password, 'hunter2')
  for (let attempt = 0; attempt < 100 && (await statusFile()).state !== 'running'; attempt += 1) await settle(10)
  assert.equal((await statusFile()).state, 'running')
  host.dispose()
})

test('a manual account reads its credentials again while the store is still loading', async () => {
  let reads = 0
  let captured
  const stored = { DELTACHAT_ACCOUNT_ADDRESS: 'me@example.org', DELTACHAT_ACCOUNT_PASSWORD: 'hunter2' }
  const { host } = await start({
    config: { accountMode: 'manual', setupDone: true },
    services: {
      credentials: {
        // A cold boot can ask before the store loaded its document: the first
        // read of both references is empty, the next one answers.
        resolve: async (ref) => {
          reads += 1
          return reads <= 2 ? undefined : { value: stored[ref], source: 'file' }
        },
      },
    },
    wrapCore: (core) => {
      const original = core.ensureAccount
      core.ensureAccount = async (dc, options) => {
        captured = options
        return original(dc, options)
      }
    },
  })
  await until(() => captured !== undefined, 'the account setup after the store loaded', 300)
  assert.equal(captured.mode, 'manual')
  assert.equal(captured.address, 'me@example.org')
  assert.equal(captured.password, 'hunter2')
  assert.equal((await statusFile()).state, 'running')
  host.dispose()
})

test('the answer carries the turn usage when the token-cost projection is installed', async () => {
  const { host, chat } = await start({
    services: {
      sessionProjections: {
        snapshot: () => ({ values: { tokenCost: { currency: 'CNY', turns: [{ turn: 1, tokens: 12_345, amount: 0.0021 }] } } }),
      },
    },
  })
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  runTurn(host, sessionId, 1, { requestId, answer: 'Hi.' })
  await until(() => chat.sent.length > 0, 'the answer')
  assert.deepEqual(texts(chat), ['Hi.\n\n用量 12.3k tok · 本轮消费 ≈ ¥0.0021'])
  host.dispose()
})

test('showCost off leaves the usage out, and no token-cost plugin means no trailer', async () => {
  const off = await start({
    config: { showCost: false },
    services: {
      sessionProjections: {
        snapshot: () => ({ values: { tokenCost: { currency: 'CNY', turns: [{ turn: 1, tokens: 12_345, amount: 0.0021 }] } } }),
      },
    },
  })
  await off.chat.handled(off.chat.addIncoming({ text: 'hello' }))
  const first = off.host.prompts[0]
  runTurn(off.host, first.sessionId, 1, { requestId: first.requestId, answer: 'Hi.' })
  await until(() => off.chat.sent.length > 0, 'the answer without the trailer')
  assert.deepEqual(texts(off.chat), ['Hi.'])
  off.host.dispose()

  const plain = await start()
  await plain.chat.handled(plain.chat.addIncoming({ text: 'hello' }))
  const second = plain.host.prompts[0]
  runTurn(plain.host, second.sessionId, 1, { requestId: second.requestId, answer: 'Hi.' })
  await until(() => plain.chat.sent.length > 0, 'the answer with no projection')
  assert.deepEqual(texts(plain.chat), ['Hi.'])
  plain.host.dispose()
})

test('the reset deletes the account, keeps the allowlist and starts a fresh profile', async () => {
  let starts = 0
  const { host, chat } = await start({
    wrapCore: (core) => {
      const original = core.startServer
      core.startServer = (...args) => {
        starts += 1
        return original(...args)
      }
    },
  })
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const before = JSON.parse(await (await import('node:fs/promises')).readFile(`${process.env.DSH_HOME}/deltachat/state.json`, 'utf8'))
  assert.ok(before.chats['10'])
  const { enqueue, waitForResult } = await import('../src/spool.js')
  const reset = await waitForResult(await enqueue({ op: 'reset-account' }), 8000)
  assert.equal(reset.ok, true, reset.error)
  assert.equal(reset.result.running, true)
  assert.equal(starts, 2)
  const after = JSON.parse(await (await import('node:fs/promises')).readFile(`${process.env.DSH_HOME}/deltachat/state.json`, 'utf8'))
  assert.deepEqual(after.chats, {})
  assert.equal(reset.result.allowedUsers, 1)
  host.dispose()
})

test('the settings page can stop and start the bot through enabled', async () => {
  const { host } = await start()
  host.config.enabled.value = false
  host.emit('settings/document-updated', 'deltachat-bot')
  for (let attempt = 0; attempt < 300 && (await statusFile()).state !== 'disabled'; attempt += 1) await settle(10)
  assert.equal((await statusFile()).state, 'disabled')
  host.config.enabled.value = true
  host.emit('settings/document-updated', 'deltachat-bot')
  for (let attempt = 0; attempt < 300 && (await statusFile()).state !== 'running'; attempt += 1) await settle(10)
  assert.equal((await statusFile()).state, 'running')
  host.dispose()
})

test('the settings page reads status over the loopback route and resets only from its own origin', async () => {
  const { host } = await start()
  const routes = host.services.webServer.routes
  const statusRoute = routes.find((route) => route.path === '/dsh-deltachat/status')
  const resetRoute = routes.find((route) => route.path === '/dsh-deltachat/account/reset')
  assert.ok(statusRoute !== undefined, 'the status route is registered')
  assert.ok(resetRoute !== undefined, 'the reset route is registered')
  const denied = await statusRoute.resource(new Request('http://127.0.0.1:58994/dsh-deltachat/status', { headers: { host: 'evil.example' } }))
  assert.equal(denied.status, 403)
  const status = await statusRoute.resource(new Request('http://127.0.0.1:58994/dsh-deltachat/status', { headers: { host: '127.0.0.1:58994' } }))
  const body = await status.text()
  assert.equal(status.status, 200, body)
  const facts = JSON.parse(body)
  assert.equal(facts.running, true)
  assert.equal(facts.state, 'running', 'the running branch carries its state')
  assert.equal(facts.deleteDeviceAfterDays, 2, 'the retention default rides the status payload')
  assert.equal(facts.accountMode, 'relay')
  assert.equal(facts.setupDone, true)
  assert.ok(typeof facts.invite === 'string')
  assert.equal(facts.qr, '<svg/>', 'the QR document rides the status payload')
  const responses = []
  const response = () => ({ writeHead: (code) => responses.push(code), end: (body) => responses.push(body) })
  await resetRoute.handler(
    { headers: { host: '127.0.0.1:58994', origin: 'http://evil.example' }, method: 'POST' },
    response(),
  )
  assert.equal(responses[0], 403)
  await resetRoute.handler(
    { headers: { host: '127.0.0.1:58994', origin: 'http://127.0.0.1:58994' }, method: 'POST' },
    response(),
  )
  assert.equal(responses[2], 200, responses[3])
  assert.equal(JSON.parse(responses[3]).ok, true)
  host.dispose()
})

test('the settings page relay editor adds/removes transports and refuses to remove the last one', async () => {
  const { host, chat } = await start()
  const relaysRoute = host.services.webServer.routes.find((route) => route.path === '/dsh-deltachat/relays')
  assert.ok(relaysRoute !== undefined, 'the relay route is registered')
  const request = (body, extraHeaders = {}) => relaysRoute.resource(new Request('http://127.0.0.1:58994/dsh-deltachat/relays', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:58994',
      origin: 'http://127.0.0.1:58994',
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  }))

  const forbidden = await request({ op: 'add', relay: 'new.example' }, { origin: 'http://evil.example' })
  assert.equal(forbidden.status, 403)

  let response = await request({ op: 'add', relay: 'new.example' })
  let body = await response.json()
  assert.equal(response.status, 200)
  assert.ok(body.relays.includes('bot@new.example'))
  assert.ok(chat.calls.some((call) => call.name === 'addTransportFromQr' && call.args[1] === 'dcaccount:new.example'))

  response = await request({ op: 'add', relay: 'https://bad.example/path' })
  assert.equal(response.status, 400, 'a URL is not a relay domain')
  assert.equal(chat.calls.filter((call) => call.name === 'addTransportFromQr').length, 1)

  response = await request({ op: 'remove', addr: 'bot@relay.example' })
  body = await response.json()
  assert.equal(response.status, 200)
  assert.ok(!body.relays.includes('bot@relay.example'))

  while (body.relays.length > 1) {
    response = await request({ op: 'remove', addr: body.relays[0] })
    body = await response.json()
    assert.equal(response.status, 200)
  }
  const deleteCalls = chat.calls.filter((call) => call.name === 'deleteTransport').length
  response = await request({ op: 'remove', addr: body.relays[0] })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /最后一个中继不能删除/u)
  assert.equal(chat.calls.filter((call) => call.name === 'deleteTransport').length, deleteCalls)
  host.dispose()
})

test('the settings page reads storage usage and cleans up only from its own origin', async () => {
  const { host } = await start()
  const routes = host.services.webServer.routes
  const storageRoute = routes.find((route) => route.path === '/dsh-deltachat/storage')
  assert.ok(storageRoute !== undefined, 'the storage route is registered')
  const get = await storageRoute.resource(new Request('http://127.0.0.1:58994/dsh-deltachat/storage', {
    headers: { host: '127.0.0.1:58994' },
  }))
  const before = await get.json()
  assert.equal(get.status, 200)
  assert.equal(before.ok, true)
  assert.equal(typeof before.totalBytes, 'number')
  assert.ok(before.categories && typeof before.categories.database === 'number')
  const post = (origin) => storageRoute.resource(new Request('http://127.0.0.1:58994/dsh-deltachat/storage', {
    method: 'POST',
    headers: { host: '127.0.0.1:58994', origin },
  }))
  assert.equal((await post('http://evil.example')).status, 403)
  const response = await post('http://127.0.0.1:58994')
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  assert.equal(body.ok, true)
  assert.ok(body.after !== undefined && typeof body.after.totalBytes === 'number')
  assert.equal(typeof body.messagesRemoved, 'number')
  assert.ok(Array.isArray(body.backupsRemoved))
  host.dispose()
})

test('chat sessions are titled DeltaChat-<person>-<task>, from the people file when set', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const file = join(await mkdtemp(join(tmpdir(), 'people-')), 'people.json')
  const { TESTER_FINGERPRINT } = await import('./fake.js')
  await writeFile(file, JSON.stringify({ deltachat_keys: { [TESTER_FINGERPRINT]: 'Sam' } }))
  const { host, chat } = await start({ config: { peopleFile: file } })
  await chat.handled(chat.addIncoming({ text: 'book the train please' }))
  const sessionId = host.prompts[0].sessionId
  const session = host.agents.get(sessionId).session
  const title = () => host.services.sessionTitle.get(session)?.title
  assert.equal(title(), 'DeltaChat-Sam-Test Person')
  session.append('user/message', { source: { kind: 'user', rpcId: host.prompts[0].requestId }, content: [{ type: 'text', text: host.prompts[0].content[0].text }] })
  host.sessionEvent(sessionId, 'request/header', {})
  await until(() => title() !== 'DeltaChat-Sam-Test Person', 'the generated title')
  host.sessionEvent(sessionId, 'session/title', { source: { kind: 'fallback' } })
  await until(() => title() === 'DeltaChat-Sam-book the train please', 'the prefixed title')
  await chat.handled(chat.addIncoming({ text: '/rename Train trip' }))
  assert.equal(title(), 'DeltaChat-Sam-Train trip')
  host.dispose()
})

test('a message shows ⏳ while its turn runs, removed once the answer is out; commands get none', async () => {
  const { host, chat } = await start()
  const msgId = await chat.handled(chat.addIncoming({ text: 'hello' }))
  assert.deepEqual(reactionsOn(chat, msgId), [['⏳']])
  const { sessionId, requestId } = host.prompts[0]
  runTurn(host, sessionId, 1, { requestId, answer: 'Hi.' })
  await until(() => reactionsOn(chat, msgId).length === 2, 'the removal')
  assert.deepEqual(reactionsOn(chat, msgId), [['⏳'], []])
  const answerAt = chat.calls.findIndex((call) => call.name === 'sendMsg' && call.args[2].text === 'Hi.')
  const removedAt = chat.calls.findIndex((call) => call.name === 'sendReaction' && call.args[1] === msgId && call.args[2].length === 0)
  assert.ok(answerAt >= 0 && answerAt < removedAt)
  const help = await chat.handled(chat.addIncoming({ text: '/help' }))
  assert.deepEqual(reactionsOn(chat, help), [])
  const { openState } = await import('../src/state.js')
  assert.deepEqual((await openState()).reactions(), {})
  host.dispose()
})

test('a steered message shows 👀 until the running turn ends', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'first' }))
  const { sessionId, requestId } = host.prompts[0]
  const agent = host.agents.get(sessionId)
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  agent.status = 'running'
  const second = await chat.handled(chat.addIncoming({ text: 'also this' }))
  assert.deepEqual(reactionsOn(chat, second), [['👀']])
  agent.inbox.nextStep = []
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: host.prompts[1].requestId } })
  host.sessionEvent(sessionId, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Both done.' }] } })
  agent.status = 'idle'
  host.sessionEvent(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => reactionsOn(chat, second).length === 2, 'the removal')
  assert.deepEqual(reactionsOn(chat, second), [['👀'], []])
  host.dispose()
})

test('a queued message keeps ⏳ through the running turn and loses it after its own', async () => {
  const { host, chat } = await start({ config: { busyMessages: 'queue' } })
  const first = await chat.handled(chat.addIncoming({ text: 'first' }))
  const { sessionId, requestId } = host.prompts[0]
  const agent = host.agents.get(sessionId)
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  agent.status = 'running'
  const second = await chat.handled(chat.addIncoming({ text: 'later' }))
  assert.equal(host.prompts[1].mode, 'queue')
  assert.deepEqual(reactionsOn(chat, second), [['⏳']])
  host.sessionEvent(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => reactionsOn(chat, first).length === 2, 'the first removal')
  await settle()
  assert.deepEqual(reactionsOn(chat, second), [['⏳']])
  agent.inbox.nextTurn = []
  runTurn(host, sessionId, 2, { requestId: host.prompts[1].requestId, answer: 'Later done.' })
  await until(() => reactionsOn(chat, second).length === 2, 'the second removal')
  host.dispose()
})

test('reactions go when a turn fails, is stopped, or its messages are cleared', async () => {
  const { host, chat } = await start({ config: { busyMessages: 'queue' } })
  const failed = await chat.handled(chat.addIncoming({ text: 'try this' }))
  const { sessionId, requestId } = host.prompts[0]
  const agent = host.agents.get(sessionId)
  runTurn(host, sessionId, 1, { requestId, reason: { kind: 'error', error: { message: 'rate limited' } } })
  await until(() => reactionsOn(chat, failed).length === 2, 'the removal after a failure')
  assert.ok(texts(chat).includes('❌ rate limited'))

  const running = await chat.handled(chat.addIncoming({ text: 'long job' }))
  host.sessionEvent(sessionId, 'turn/start', { turn: 2 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: host.prompts[1].requestId } })
  agent.status = 'running'
  const cleared = await chat.handled(chat.addIncoming({ text: 'never mind' }))
  await chat.handled(chat.addIncoming({ text: '/clear' }))
  await until(() => reactionsOn(chat, cleared).length === 2, 'the removal after /clear')
  assert.deepEqual(reactionsOn(chat, running), [['⏳']])

  const waiting = await chat.handled(chat.addIncoming({ text: 'and this' }))
  await chat.handled(chat.addIncoming({ text: '/stop' }))
  agent.status = 'idle'
  host.sessionEvent(sessionId, 'turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  await until(() => reactionsOn(chat, running).length === 2 && reactionsOn(chat, waiting).length === 2, 'the removal after /stop')
  host.dispose()
})

test('reactions left by an earlier run are removed at start when their session is idle', async () => {
  const { openState } = await import('../src/state.js')
  const before = await openState()
  await before.noteReaction(9001, 10)
  const { host, chat } = await start({ keepState: true })
  await until(() => reactionsOn(chat, 9001).length === 1, 'the removal')
  assert.deepEqual(reactionsOn(chat, 9001), [[]])
  assert.deepEqual((await openState()).reactions(), {})
  host.dispose()
})

test('a session cannot send its answer text into its own chat, and text sent with files is not repeated', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  const from = { sessionId, label: `session ${sessionId}` }
  await assert.rejects(host.service().send({ to: 10, text: 'Hi there.', from }), (error) => error.retryable === false && /请把文本写进你的回答/u.test(error.message))
  const file = join(process.env.DSH_HOME, 'note.txt')
  await (await import('node:fs/promises')).writeFile(file, 'notes')
  await host.service().send({ to: 10, text: 'Here are the notes.', files: [file], from })
  const before = chat.sent.length
  host.sessionEvent(sessionId, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Here are the notes.' }] } })
  host.sessionEvent(sessionId, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await settle(50)
  assert.equal(chat.sent.length, before)
  assert.ok(!texts(chat).includes('✅ 完成。'))
  host.dispose()
})

test('another session or a job may still send text into the chat during its turn', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId, requestId } = host.prompts[0]
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  const result = await host.service().send({ to: 10, text: 'From elsewhere.', from: { sessionId: 'other-session' } })
  assert.equal(result.recorded, true)
  assert.equal(texts(chat).at(-1), 'From elsewhere.')
  host.dispose()
})

test('helpers of a chat turn share one status message, edited as they start and finish', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'look into it' }))
  const { sessionId, requestId } = host.prompts[0]
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  host.addChild(sessionId, 'child-a', 'Research prices')
  host.addChild(sessionId, 'child-b', 'Check stock')
  host.emit('subagent/start', { runId: 'r1', id: 'child-a', provider: 'spawn', local: true })
  host.emit('subagent/start', { runId: 'r2', id: 'child-b', provider: 'spawn', local: true })
  await until(() => texts(chat).some((text) => text.startsWith('🤖')), 'the status message', 600)
  const status = chat.sent.find((message) => message.text.startsWith('🤖'))
  assert.equal(status.text, '🤖 2 个助手 进行中：\n⏳ Research prices（m1, 不足 1 分钟）\n⏳ Check stock（m1, 不足 1 分钟）')
  const edits = () => chat.calls.filter((call) => call.name === 'sendEditRequest').map((call) => [call.args[1], call.args[2]])
  host.emit('subagent/end', { runId: 'r1', id: 'child-a', stopReason: 'completed' })
  await until(() => edits().length === 1, 'the first edit', 600)
  assert.deepEqual(edits()[0], [status.id, '🤖 1 个助手 进行中：\n✓ Research prices（m1, 不足 1 分钟）\n⏳ Check stock（m1, 不足 1 分钟）'])
  host.emit('subagent/end', { runId: 'r2', id: 'child-b', stopReason: 'error' })
  await until(() => edits().length === 2, 'the final edit', 600)
  assert.deepEqual(edits()[1], [status.id, '🤖 2 个助手 已完成：\n✓ Research prices（m1, 不足 1 分钟）\n✗ Check stock（m1, 不足 1 分钟，error）'])
  // A later helper opens a new status message; the finished one stays as it is.
  host.addChild(sessionId, 'child-c', 'Summarize')
  host.emit('subagent/start', { runId: 'r3', id: 'child-c', provider: 'spawn', local: true })
  await until(() => chat.sent.filter((message) => message.text.startsWith('🤖')).length === 2, 'a new status message', 600)
  assert.equal(edits().length, 2)
  host.dispose()
})

test('helpers of sessions not bound to a chat, or of undelivered turns, are not shown; /agents lists reports', async () => {
  const { host, chat } = await start({ config: { mirrorTurns: false } })
  await chat.handled(chat.addIncoming({ text: 'hello' }))
  const { sessionId } = host.prompts[0]
  host.addChild('session-elsewhere', 'child-x', 'Other work')
  host.emit('subagent/start', { runId: 'rx', id: 'child-x', provider: 'spawn', local: true })
  // A turn started from the Web UI, with mirroring off.
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  const child = host.addChild(sessionId, 'child-y', 'Draft reply')
  host.emit('subagent/start', { runId: 'ry', id: 'child-y', provider: 'spawn', local: true })
  await settle(1800)
  assert.ok(!texts(chat).some((text) => text.startsWith('🤖')))
  child.session.append('assistant/message', { message: { content: [{ type: 'text', text: 'Draft is **ready**.' }] } })
  await chat.handled(chat.addIncoming({ text: '/agents' }))
  await until(() => texts(chat).some((text) => text.startsWith('本会话的助手')), 'the /agents list')
  assert.match(texts(chat).at(-1), /^本会话的助手：\n\n1\. ✓ Draft reply · 0 分钟前\nDraft is ready\.$/u)
  host.dispose()
})

test('without message edits the helper status goes out as a new message', async () => {
  const { host, chat } = await start()
  chat.handlers.sendEditRequest = async () => { throw new Error('editing is not supported') }
  await chat.handled(chat.addIncoming({ text: 'look into it' }))
  const { sessionId, requestId } = host.prompts[0]
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  host.addChild(sessionId, 'child-a', 'Research prices')
  host.emit('subagent/start', { runId: 'r1', id: 'child-a', provider: 'spawn', local: true })
  await until(() => texts(chat).some((text) => text.startsWith('🤖')), 'the status message', 600)
  host.emit('subagent/end', { runId: 'r1', id: 'child-a', stopReason: 'completed' })
  await until(() => texts(chat).includes('🤖 1 个助手 已完成：\n✓ Research prices（m1, 不足 1 分钟）'), 'the status as a new message', 600)
  host.dispose()
})

test('a helper announced before its parent lists it gets its label at a later update', async () => {
  const { host, chat } = await start()
  await chat.handled(chat.addIncoming({ text: 'look into it' }))
  const { sessionId, requestId } = host.prompts[0]
  host.sessionEvent(sessionId, 'turn/start', { turn: 1 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'user', rpcId: requestId } })
  const child = host.addChild(sessionId, 'child-late-1', 'Late label')
  const catalog = await host.services.subagents.listChildren(sessionId)
  host.services.subagents.listChildren = async () => []
  host.emit('subagent/start', { runId: 'r1', id: 'child-late-1', provider: 'spawn', local: true })
  await until(() => texts(chat).some((text) => text.startsWith('🤖')), 'the status message', 600)
  assert.match(texts(chat).find((text) => text.startsWith('🤖')), /⏳ helper child-la/u)
  host.services.subagents.listChildren = async () => catalog
  host.emit('subagent/end', { runId: 'r1', id: child.id, stopReason: 'completed' })
  await until(() => chat.calls.some((call) => call.name === 'sendEditRequest' && /✓ Late label/u.test(call.args[2])), 'the labelled edit', 600)
  host.dispose()
})

test('with mirroring off, a turn woken by a helper report still answers the chat that delegated', async () => {
  const { host, chat } = await start({ config: { mirrorTurns: false } })
  await chat.handled(chat.addIncoming({ text: 'delegate this' }))
  const { sessionId, requestId } = host.prompts[0]
  runTurn(host, sessionId, 1, { requestId, answer: 'Started a helper.' })
  await until(() => texts(chat).includes('Started a helper.'), 'the first answer')
  host.sessionEvent(sessionId, 'turn/start', { turn: 2 })
  host.sessionEvent(sessionId, 'user/message', { source: { kind: 'subagent-settled' } })
  host.sessionEvent(sessionId, 'assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'The helper found it.' }] } })
  host.sessionEvent(sessionId, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await until(() => texts(chat).includes('The helper found it.'), 'the follow-up answer')
  host.dispose()
})

test('a successful start removes pre-upgrade account copies and keeps the live account', async () => {
  const { mkdir, rm, writeFile } = await import('node:fs/promises')
  const { existsSync } = await import('node:fs')
  const { randomUUID } = await import('node:crypto')
  const accounts = join(process.env.DSH_HOME, 'deltachat', 'accounts')
  const live = randomUUID()
  const copy = `${live}.pre-2.74-20261227-131055`
  await mkdir(join(accounts, live), { recursive: true })
  await writeFile(join(accounts, live, 'note.txt'), 'live')
  await writeFile(join(accounts, 'accounts.toml'), 'selected_account = 1\n')
  await mkdir(join(accounts, copy), { recursive: true })
  await writeFile(join(accounts, copy, 'dc.db'), 'copy')
  try {
    const { host } = await start()
    for (let attempt = 0; attempt < 100 && existsSync(join(accounts, copy)); attempt += 1) await settle(10)
    assert.equal(existsSync(join(accounts, copy)), false, 'the upgrade copy is removed after the profile runs')
    assert.equal(existsSync(join(accounts, live, 'note.txt')), true, 'the live account directory stays')
    assert.equal(existsSync(join(accounts, 'accounts.toml')), true, 'the core accounts index is never treated as a backup')
    host.dispose()
  } finally {
    await rm(accounts, { recursive: true, force: true })
  }
})

test('startup runs the automatic cleanup when the data directory is over the threshold', async () => {
  const { mkdir, rm, writeFile } = await import('node:fs/promises')
  const { existsSync } = await import('node:fs')
  const root = join(process.env.DSH_HOME, 'deltachat')
  const marker = join(root, 'cleanup.json')
  const big = join(root, 'big.bin')
  const backup = join(root, 'accounts', 'stray-upgrade-copy')
  await rm(marker, { force: true })
  await rm(join(root, 'accounts'), { recursive: true, force: true })
  await mkdir(backup, { recursive: true })
  await writeFile(join(backup, 'dc.db'), 'copy')
  await writeFile(join(root, 'accounts', 'accounts.toml'), 'selected_account = 1\n')
  await writeFile(big, Buffer.alloc(6 * 1024 * 1024, 7))
  try {
    const { host } = await start()
    for (let attempt = 0; attempt < 100 && !existsSync(marker); attempt += 1) await settle(10)
    assert.equal(existsSync(marker), true, 'the automatic cleanup ran and was recorded')
    assert.equal(existsSync(backup), false, 'the account backup was removed')
    assert.equal(existsSync(join(root, 'accounts', 'accounts.toml')), true, 'the automatic cleanup keeps the core accounts index')
    assert.equal(existsSync(big), true, 'unrelated files are never deleted')
    host.dispose()
  } finally {
    await rm(big, { force: true })
    await rm(marker, { force: true })
    await rm(join(root, 'accounts'), { recursive: true, force: true })
  }
})

/**
 * Chat commands. They follow the Telegram bot's commands; where Telegram
 * shows buttons, a command lists numbered choices and the same command with
 * the number picks one (`/model` lists providers, `/model 2` its models,
 * `/model 2 5` selects). Delta Chat apps make `/command` words tappable in
 * bot chats.
 */
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { messageData } from './core.js'
import { allowedEntry, vcardFingerprint } from './identity.js'
import { CONTROL_HANDLERS, liveAgent, pick, sessionOf } from './controls.js'
import { clearChatInbox, controllerOf, listWorkspaces, recentAssistantTexts, sessionTitle, sessionsInWorkspace, workspaceDirectory } from './sessions.js'
import { clip, toPlainText } from './text.js'
import { chatTitle } from './titles.js'

/** Commands and their help lines, in the order /help shows them. */
export const COMMANDS = [
  ['help', '列出命令'],
  ['new', '在此开始一个新会话'],
  ['stop', '停止正在运行的轮次'],
  ['clear', '丢弃仍在队列里等待的消息'],
  ['status', '机器人与会话状态'],
  ['current', '显示本聊天的会话'],
  ['last', '显示最近的回答：/last [1-5]'],
  ['agents', '列出本会话的助手及其最后报告'],
  ['sessions', '浏览工作区与会话，在此继续其中一个'],
  ['workspace', '在另一个工作区开新会话'],
  ['fork', '把本会话 fork 进新群：/fork [名字]'],
  ['rename', '重命名本聊天的会话（及群名）'],
  ['goal', '目标：/goal <目标>，edit、pause、resume、clear'],
  ['menu', '模型、推理强度、访问模式与上下文'],
  ['model', '选择模型'],
  ['effort', '选择推理强度'],
  ['mode', '选择访问模式'],
  ['context', '会话的上下文占用'],
  ['allow', '允许等待中的工具请求'],
  ['deny', '拒绝等待中的工具请求'],
  ['invite', '显示机器人的邀请链接'],
  ['id', '显示聊天与密钥 id'],
  ['ping', '检查机器人是否响应'],
  ['restart', '重新连接 Delta Chat'],
  ['app', '把小程序（webxdc）发到本聊天'],
]

const NAMES = new Set([...COMMANDS.map(([command]) => command), 'start'])

/** Workspaces and sessions listed at most. */
const LIST_LIMIT = 15

/**
 * Read a command from a message.
 * @param text - message text.
 * @returns `{ name, args }`, or undefined when the text is not a known command
 *   (a path such as `/home/...` stays an ordinary message).
 */
export function parseCommand(text) {
  const match = String(text ?? '').trim().match(/^\/([A-Za-z]+)(?:@\S+)?(?:\s+([\s\S]*))?$/u)
  if (match === null) return undefined
  const name = match[1].toLowerCase()
  if (!NAMES.has(name)) return undefined
  return { name: name === 'start' ? 'help' : name, args: (match[2] ?? '').trim() }
}

/** @returns the help text. */
export function helpText() {
  return ['命令：', ...COMMANDS.map(([command, line]) => `/${command} — ${line}`), '', '其他内容会作为普通消息进入本聊天的 DSH 会话。'].join('\n')
}

/** @returns a relative age, such as "5 分钟前". */
function age(timestamp) {
  if (typeof timestamp !== 'number') return ''
  const minutes = Math.round((Date.now() - timestamp) / 60_000)
  if (minutes < 60) return `${Math.max(0, minutes)} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

/**
 * Run one command.
 * @param bridge - runtime handles from app.js.
 * @param from - `{ chatId, chatInfo, sender, msgId }`.
 * @param command - `{ name, args }`.
 */
export async function runCommand(bridge, from, command) {
  const handler = HANDLERS[command.name]
  await handler(bridge, from, command.args)
}

function isRunning(agent) {
  return agent !== undefined && agent.status !== undefined && agent.status !== 'idle'
}

/** Refuse a command while the chat's session runs a turn. */
async function refuseWhileRunning(bridge, chatId, what) {
  if (!isRunning(liveAgent(bridge, chatId))) return false
  await bridge.notice(chatId, `请先停止正在运行的轮次 (/stop)，然后再${what}。`)
  return true
}

/** Start the chat's next session in a directory, keeping the old one in DSH. */
async function startFresh(bridge, chatId, cwd) {
  const store = bridge.store()
  await bridge.reactions.releaseChat(chatId)
  const previous = await store.release(chatId)
  const record = store.data.chats[String(chatId)] ?? {}
  store.data.chats[String(chatId)] = { ...record, cwd }
  await store.save()
  const title = previous === undefined ? undefined : await sessionTitle(bridge.ctx, previous)
  return title
}

/** Text of a goal's state. */
function goalStatus(view) {
  if (view === undefined) return '🎯 尚未设置目标。\n\n用 /goal <目标> 设置一个。'
  const phase = view.activation === 'armed' || view.phase !== 'active' ? view.phase : `${view.phase}，未激活`
  return `🎯 目标（${phase}，第 ${view.roundsStarted}/${view.maxGoalRounds} 轮）：\n${view.objective}\n\n/goal edit <目标> · /goal pause · /goal resume · /goal clear`
}

const HANDLERS = {
  async help(bridge, { chatId }) {
    await bridge.notice(chatId, helpText())
  },

  async ping(bridge, { chatId }) {
    await bridge.notice(chatId, 'pong')
  },

  async id(bridge, { chatId, chatInfo, sender }) {
    const { dc, accountId } = bridge.runtime()
    const vcard = await dc.rpc.makeVcard(accountId, [1]).catch(() => '')
    const own = vcardFingerprint(vcard)
    await bridge.notice(chatId, [
      `聊天：${chatId}（${chatInfo.chatType}，"${chatInfo.name}"）`,
      `你的密钥：${sender.fingerprint}`,
      ...(own ? [`机器人密钥：${own}`] : []),
      `会话：${sessionOf(bridge, chatId) ?? '暂无'}`,
    ].join('\n'))
  },

  async status(bridge, { chatId }) {
    const facts = await bridge.describe()
    const agent = liveAgent(bridge, chatId)
    const sessionId = sessionOf(bridge, chatId)
    const lines = [
      `Delta Chat 机器人：${facts.running ? '运行中' : facts.state}`,
      ...(facts.running ? [
        `地址：${facts.primary}`,
        `中继：${facts.relays.map((addr) => addr.split('@')[1]).join(', ')}`,
        `连接：${facts.connectivity >= 4000 ? '已连接' : facts.connectivity >= 3000 ? '连接中' : facts.connectivity >= 2000 ? '正在连接' : '离线'}`,
        `运行时长：${Math.round(facts.uptimeSeconds / 60)} 分钟`,
        `已授权人数：${facts.allowedUsers}${facts.pending.length > 0 ? `，${facts.pending.length} 个被忽略的联系人` : ''}`,
      ] : []),
      `会话：${sessionId ?? '暂无'}`,
      ...(sessionId === undefined ? [] : [`标题：${await sessionTitle(bridge.ctx, sessionId)}`]),
      `智能体：${isRunning(agent) ? '运行中' : '空闲'}`,
    ]
    const asked = bridge.prompts.pending(chatId, sessionId)
    if (asked.question) lines.push('有一个问题等待你回答。')
    if (asked.approvals > 0) lines.push(`${asked.approvals} 个工具请求等待 /allow 或 /deny。`)
    await bridge.notice(chatId, lines.join('\n'))
  },

  async current(bridge, { chatId }) {
    const sessionId = sessionOf(bridge, chatId)
    if (sessionId === undefined) {
      await bridge.notice(chatId, '本聊天还没有会话；你的下一条消息会开始一个。')
      return
    }
    const record = bridge.store().chat(chatId)
    await bridge.notice(chatId, `${await sessionTitle(bridge.ctx, sessionId)}\n会话：${sessionId}\n工作目录：${record?.cwd ?? '?'}`)
  },

  async new(bridge, { chatId }) {
    const running = isRunning(liveAgent(bridge, chatId))
    const record = bridge.store().chat(chatId)
    const previous = await startFresh(bridge, chatId, record?.cwd ?? bridge.setting('cwd', process.cwd()))
    await bridge.notice(chatId, `🆕 新会话：你的下一条消息会开始它。${previous === undefined ? '' : `\n之前的会话仍保留在 DSH 中：${previous}`}${running ? '\n上一个会话的轮次仍在运行，回答会留在那个会话里。' : ''}`)
  },

  async stop(bridge, { chatId }) {
    const agent = liveAgent(bridge, chatId)
    bridge.prompts.cancelChat(chatId, sessionOf(bridge, chatId))
    if (!isRunning(agent)) {
      await bridge.notice(chatId, '当前没有正在运行的任务。')
      return
    }
    const turn = bridge.currentTurn(agent.session?.id ?? agent.id)
    if (turn !== undefined) turn.stopped = true
    try {
      agent.inbox?.clear?.()
    } catch {
      // Inbox unavailable.
    }
    try {
      agent.cancel({ kind: 'user' })
    } catch {
      // Already idle.
    }
    await bridge.notice(chatId, '⏹ 已停止。')
  },

  async clear(bridge, { chatId }) {
    const removed = clearChatInbox(liveAgent(bridge, chatId), chatId)
    await bridge.reactions.sweep(chatId)
    await bridge.notice(chatId, removed === 0 ? '🧹 没有等待中的消息。' : `🧹 已丢弃 ${removed} 条等待中的消息。`)
  },

  async last(bridge, { chatId }, args) {
    const sessionId = sessionOf(bridge, chatId)
    if (sessionId === undefined) {
      await bridge.notice(chatId, '本聊天还没有会话。')
      return
    }
    const requested = Number.parseInt(args || '1', 10)
    const limit = Number.isFinite(requested) ? Math.min(5, Math.max(1, requested)) : 1
    const texts = await recentAssistantTexts(bridge.ctx, sessionId, limit)
    if (texts.length === 0) {
      await bridge.notice(chatId, '本会话还没有回答。')
      return
    }
    for (const [index, text] of [...texts].reverse().entries()) {
      const label = texts.length === 1 ? '最近的回答' : `回答 ${index + 1}/${texts.length}`
      await bridge.notice(chatId, `${label}：\n\n${toPlainText(text)}`)
    }
  },

  async agents(bridge, { chatId }) {
    const sessionId = sessionOf(bridge, chatId)
    if (sessionId === undefined) {
      await bridge.notice(chatId, '本聊天还没有会话。')
      return
    }
    const helpers = await bridge.helpers.list(sessionId)
    if (helpers === undefined) {
      await bridge.notice(chatId, '当前 DSH 不支持助手。')
      return
    }
    if (helpers.length === 0) {
      await bridge.notice(chatId, '本会话还没有启动过助手。')
      return
    }
    const lines = ['本会话的助手：']
    for (const [index, helper] of helpers.entries()) {
      lines.push('', `${index + 1}. ${helper.running ? '⏳' : '✓'} ${helper.label} · ${age(helper.createdAt)}`)
      lines.push(helper.report ? clip(toPlainText(helper.report), 400) : helper.running ? '(进行中)' : '(无报告)')
    }
    await bridge.notice(chatId, lines.join('\n'))
  },

  async sessions(bridge, { chatId }, args) {
    const workspaces = listWorkspaces(bridge.ctx).slice(0, LIST_LIMIT)
    const directoryOf = (workspace) => workspaceDirectory(bridge.ctx, workspace) ?? workspace.path ?? ''
    const [first, second] = args.split(/\s+/u).filter(Boolean)
    if (first === undefined) {
      if (workspaces.length === 0) {
        await bridge.notice(chatId, '没有已注册的工作区。')
        return
      }
      const here = bridge.store().chat(chatId)?.cwd
      await bridge.notice(chatId, [
        '工作区：',
        ...workspaces.map((workspace, index) => {
          const directory = directoryOf(workspace)
          return `${index + 1}. ${workspace.title || basename(directory)} (${directory})${directory === here ? ' ✅' : ''}`
        }),
        '',
        '/sessions <编号> 列出工作区 <编号> 的会话。',
      ].join('\n'))
      return
    }
    const workspace = pick(workspaces, first)
    if (workspace === undefined) {
      await bridge.notice(chatId, `没有工作区 ${first}；/sessions 列出它们。`)
      return
    }
    const deleted = bridge.store().data?.deletedSessions ?? {}
    const records = (await sessionsInWorkspace(bridge.ctx, workspace, LIST_LIMIT, bridge.signal)).filter((record) => deleted[record.header.id] === undefined)
    if (second === undefined) {
      const store = bridge.store()
      const lines = [`${workspace.title || basename(directoryOf(workspace))} 中的会话：`, '0. 新会话']
      for (const [index, record] of records.entries()) {
        const id = record.header.id
        const boundTo = store.chatsOfSession(id)
        const mark = boundTo.includes(chatId) ? ' ✅' : boundTo.length > 0 ? ' 🔗' : ''
        lines.push(`${index + 1}. ${clip(await sessionTitle(bridge.ctx, id, record.header), 60)} · ${age(record.header.createdAt)}${mark}`)
      }
      lines.push('', `/sessions ${first} <n> 在本聊天继续会话 n（0 开始新会话）。一个会话可以同时被多个聊天使用，🔗 表示别的聊天也在用。`)
      await bridge.notice(chatId, lines.join('\n'))
      return
    }
    if (second === '0' || second === 'new') {
      const directory = directoryOf(workspace)
      await startFresh(bridge, chatId, directory)
      await bridge.notice(chatId, `🆕 你的下一条消息会在 ${workspace.title || basename(directory)} 中开始一个新会话。`)
      return
    }
    const record = pick(records, second)
    if (record === undefined) {
      await bridge.notice(chatId, `没有会话 ${second}；/sessions ${first} 列出它们。`)
      return
    }
    const sessionId = record.header.id
    const wasRunning = isRunning(liveAgent(bridge, chatId))
    await bridge.reactions.releaseChat(chatId)
    await bridge.store().bind(chatId, { sessionId, cwd: record.header.cwd ?? directoryOf(workspace) })
    await bridge.ensureAgent(chatId)
    await bridge.notice(chatId, `✅ 本聊天现在继续：${await sessionTitle(bridge.ctx, sessionId, record.header)}${wasRunning ? '\n上一个会话的轮次仍在运行（没有停止），回答会留在那个会话里。' : ''}`)
  },

  async workspace(bridge, from, args) {
    if (args.length === 0) {
      await HANDLERS.sessions(bridge, from, '')
      await bridge.notice(from.chatId, '/workspace <编号> 在工作区 <编号> 中开新会话。')
      return
    }
    await HANDLERS.sessions(bridge, from, `${args.split(/\s+/u)[0]} new`)
  },

  async fork(bridge, { chatId }, args) {
    const sessionId = sessionOf(bridge, chatId)
    if (sessionId === undefined) {
      await bridge.notice(chatId, '本聊天还没有可 fork 的会话。')
      return
    }
    if (await refuseWhileRunning(bridge, chatId, 'fork')) return
    const controller = controllerOf(bridge.ctx)
    if (typeof controller?.fork !== 'function') {
      await bridge.notice(chatId, '当前 DSH 不支持 fork。')
      return
    }
    const result = await controller.fork({ sessionId })
    const forkId = typeof result === 'string' ? result : result?.sessionId
    if (typeof forkId !== 'string') throw new Error('The fork returned no session id.')
    const title = clip(args.replace(/^["']|["']$/gu, '').trim() || `${await sessionTitle(bridge.ctx, sessionId)} 的副本`, 100)
    const { dc, accountId, fingerprints } = bridge.runtime()
    const allowed = bridge.allowedList()
    const groupId = await dc.rpc.createGroupChat(accountId, title, false)
    for (const contactId of await dc.rpc.getChatContacts(accountId, chatId)) {
      if (contactId <= 9) continue
      if (allowedEntry(allowed, await fingerprints.get(contactId)) !== undefined) await dc.rpc.addContactToChat(accountId, groupId, contactId)
    }
    const record = bridge.store().chat(chatId)
    await bridge.store().bind(groupId, { sessionId: forkId, cwd: record?.cwd })
    await bridge.store().describeChat(groupId, { person: title, chatName: title, titlePersons: [record?.person].filter(Boolean) })
    await bridge.ensureAgent(groupId)
    await bridge.applyTitle(forkId)
    await dc.rpc.sendMsg(accountId, groupId, messageData({ text: `🔀 本群继续 "${await sessionTitle(bridge.ctx, sessionId)}" 的 fork 会话。原会话仍在它原本的聊天里。` }))
    await bridge.notice(chatId, `🔀 已把 fork 建进新群 "${title}"。`)
  },

  async rename(bridge, { chatId, chatInfo }, args) {
    const sessionId = sessionOf(bridge, chatId)
    const name = args.trim()
    if (name.length === 0 || name.length > 120) {
      await bridge.notice(chatId, '用法：/rename <新名字>（最多 120 个字符）')
      return
    }
    // A group is renamed, and its session's title follows; in a one-to-one
    // chat the session's conversation title is set.
    if (chatInfo.chatType === 'Group') {
      const { dc, accountId } = bridge.runtime()
      await dc.rpc.setChatName(accountId, chatId, name)
      await bridge.store().describeChat(chatId, { person: name, chatName: name })
      if (sessionId !== undefined) await bridge.applyTitle(sessionId)
      await bridge.notice(chatId, `✏️ 群已重命名为 "${name}"。`)
      return
    }
    if (sessionId === undefined) {
      await bridge.notice(chatId, '本聊天还没有可重命名的会话。')
      return
    }
    const record = bridge.store().chat(chatId)
    const title = chatTitle(record?.person ?? chatInfo.name, name)
    const service = bridge.ctx.get('sessionTitle')
    const session = (await bridge.ensureAgent(chatId)).session
    if (service !== undefined) service.rename(session, title)
    else await controllerOf(bridge.ctx)?.rename?.({ sessionId, title })
    await bridge.notice(chatId, `✏️ 会话已重命名为 "${title}"。`)
  },

  async goal(bridge, { chatId }, args) {
    const goals = bridge.ctx.get('goals')
    if (goals === undefined) {
      await bridge.notice(chatId, '当前 DSH 不支持目标。')
      return
    }
    const agent = await bridge.ensureAgent(chatId, { claim: true })
    const [action = ''] = args.split(/\s+/u)
    const verb = action.toLowerCase()
    let view = goals.get(agent)
    if (args.length === 0) {
      await bridge.notice(chatId, goalStatus(view))
      return
    }
    if (verb === 'clear' || verb === 'delete') {
      if (view !== undefined) goals.clear(agent, { id: view.id, revision: view.revision })
      await bridge.notice(chatId, view === undefined ? '🎯 没有可清除的目标。' : '🎯 目标已清除。')
      return
    }
    if (verb === 'pause') {
      if (view === undefined) {
        await bridge.notice(chatId, '🎯 没有可暂停的目标。')
        return
      }
      view = goals.pause(agent, { id: view.id, revision: view.revision })
      await bridge.notice(chatId, goalStatus(view))
      return
    }
    if (verb === 'resume') {
      if (view === undefined || view.phase === 'complete') {
        await bridge.notice(chatId, view === undefined ? '🎯 尚未设置目标。' : '🎯 目标已经完成。')
        return
      }
      if (!(view.phase === 'active' && view.activation === 'armed')) view = goals.resume(agent, { id: view.id, revision: view.revision })
      await bridge.notice(chatId, goalStatus(view))
      return
    }
    const objective = verb === 'edit' || verb === 'set' ? args.slice(action.length).trim() : args
    if (objective.length === 0) {
      await bridge.notice(chatId, '用法：/goal <目标>')
      return
    }
    if (view !== undefined && view.phase !== 'complete') {
      view = goals.edit(agent, { id: view.id, revision: view.revision }, { objective })
      if (view.phase !== 'active' || view.activation !== 'armed') {
        try {
          view = goals.resume(agent, { id: view.id, revision: view.revision })
        } catch (error) {
          bridge.warn(`goal resume after edit failed: ${error?.message ?? error}`)
        }
      }
    } else {
      if (view !== undefined) goals.clear(agent, { id: view.id, revision: view.revision })
      view = goals.create(agent, { objective })
    }
    bridge.chatState(chatId).goalPhase = view.phase
    await bridge.notice(chatId, goalStatus(view))
  },

  ...CONTROL_HANDLERS,

  async allow(bridge, { chatId }) {
    const tool = bridge.prompts.settleApproval(chatId, true, sessionOf(bridge, chatId))
    await bridge.notice(chatId, tool === undefined ? '没有等待中的工具请求。' : `✅ 已允许 ${tool}。`)
  },

  async deny(bridge, { chatId }) {
    const tool = bridge.prompts.settleApproval(chatId, false, sessionOf(bridge, chatId))
    await bridge.notice(chatId, tool === undefined ? '没有等待中的工具请求。' : `❌ 已拒绝 ${tool}。`)
  },

  async invite(bridge, { chatId }) {
    const { link } = await bridge.invite()
    await bridge.notice(chatId, `本机器人的邀请链接（对方仍需在 allowedUsers 里才能和它说话）：\n${link}`)
  },

  async restart(bridge, { chatId }) {
    await bridge.notice(chatId, '♻️ 正在重新连接 Delta Chat…')
    bridge.restart('command')
  },

  async app(bridge, { chatId }) {
    const { dc, accountId } = bridge.runtime()
    const path = fileURLToPath(new URL('../dsh-deltachat.xdc', import.meta.url))
    await dc.rpc.sendMsg(accountId, chatId, messageData({ file: path, filename: 'dsh-deltachat.xdc', viewtype: 'Webxdc' }))
    await bridge.notice(chatId, '📱 小程序已发到本聊天：点消息上的 Start 打开。会话列表、发消息、常用命令都在里面。')
  },
}

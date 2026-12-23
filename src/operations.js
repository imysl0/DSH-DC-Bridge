/**
 * What the bot offers outside chats: the send service, the chat list, the
 * invite, joining someone's invite, allowing a key, and its status.
 */
import { randomUUID } from 'node:crypto'
import { dataDir, POST_SOURCE_KIND } from './constants.js'
import { allowedEntry, normalizeFingerprint } from './identity.js'
import { finalError } from './outbound.js'
import { recordMessage, resolveAgent } from './sessions.js'
import { clip } from './text.js'

/**
 * The address an invite link names as the profile's primary relay address.
 * @param link - invite link.
 * @returns the address, or undefined.
 */
export function primaryAddress(link) {
  const match = String(link ?? '').match(/[#&]a=([^&]+)/u)
  return match === null ? undefined : decodeURIComponent(match[1].replace(/\+/gu, ' '))
}

/**
 * Create the operations.
 * @param deps - `{ ctx, getStore, storeReady, requireRuntime, getRuntime, getStatus, setting, outbound, currentTurn, writeInvite, info, reportError, messageOf }`.
 */
export function createOperations({ ctx, getStore, storeReady, requireRuntime, getRuntime, getStatus, setting, getAllowed, outbound, deliverFiles, currentTurn, writeInvite, info, reportError, messageOf }) {
  const { notice, sendFiles, checkFiles } = outbound
  const deliverCheckedFile = deliverFiles ?? ((chatId, file) => sendFiles(chatId, [file]))

  /**
   * Send text, files or a reaction into a chat on behalf of a job, a session
   * or a command, and record it in the session bound to that chat.
   * @param request - `{ to, text, files, from, replyTo, reaction }`: `to` is
   *   the chat id; `from` `{ job, sessionId, label }` names the sender;
   *   `replyTo` quotes a message; `reaction` reacts to `replyTo` instead of
   *   sending text.
   * @returns where it went and whether the session recorded it.
   */
  async function sendToChat(request) {
    await storeReady
    const store = getStore()
    const { dc, accountId } = requireRuntime()
    const chatId = Number(request?.to)
    if (!Number.isSafeInteger(chatId) || chatId <= 9) throw finalError(`未知聊天 ${request?.to}；在聊天里发 /id 可以看到它的 id。`)
    const chatInfo = await dc.rpc.getBasicChatInfo(accountId, chatId).catch(() => undefined)
    if (chatInfo === undefined || chatInfo.isDeviceChat) throw finalError(`未知聊天 ${chatId}；在聊天里发 /id 可以看到它的 id。`)
    const replyTo = request?.replyTo === undefined || request?.replyTo === null ? undefined : Number(request.replyTo)
    if (typeof request?.reaction === 'string') {
      if (!Number.isSafeInteger(replyTo)) throw finalError('反应需要 replyTo：要反应的消息 id。')
      await dc.rpc.sendReaction(accountId, replyTo, request.reaction.length === 0 ? [] : [request.reaction])
      return { chatId, reacted: replyTo }
    }
    const text = typeof request?.text === 'string' ? request.text.trim() : ''
    const paths = Array.isArray(request?.files) ? request.files.map(String) : []
    if (text.length === 0 && paths.length === 0) throw finalError('没有可发送的内容：请给出文本或文件。')
    const from = request?.from ?? {}
    const sessionId = store.chat(chatId)?.sessionId
    const ownTurn = typeof from.sessionId === 'string' && from.sessionId === sessionId ? currentTurn(sessionId) : undefined
    // The answer of a turn this chat receives is delivered by itself, so text
    // a session sends into its own chat would arrive twice.
    const delivered = ownTurn !== undefined && (ownTurn.ours || ownTurn.goal || ownTurn.mirrored)
    if (delivered && paths.length === 0) {
      throw finalError('本会话已绑定到该聊天，轮次结束时回答会自动发到那里：请把文本写进你的回答，而不是发送它。')
    }
    const files = await checkFiles(paths)
    const messageIds = []
    if (text.length > 0) {
      const ids = await notice(chatId, text, { plain: false, quote: replyTo })
      if (Array.isArray(ids)) messageIds.push(...ids)
    }
    for (const file of files) {
      const ids = await deliverCheckedFile(chatId, file, { source: 'send' })
      if (Array.isArray(ids)) messageIds.push(...ids)
    }
    if (ownTurn !== undefined) {
      ownTurn.sent = true
      if (text.length > 0) ownTurn.sentTexts.push(text)
    }
    await store.noteSent({
      chatId,
      messageIds,
      text,
      files: files.map((file) => file.name),
      job: typeof from.job === 'string' && from.job.trim() ? from.job.trim() : null,
      fromSession: typeof from.sessionId === 'string' ? from.sessionId : null,
      label: typeof from.label === 'string' ? from.label : null,
    })
    let recorded = false
    let recordError
    if (typeof sessionId === 'string') {
      try {
        const agent = await resolveAgent(ctx, sessionId)
        const self = sessionId === from.sessionId
        const by = self ? ' by this session' : from.job ? ` by job "${from.job}"` : from.sessionId ? ` by session ${from.sessionId}` : from.label ? ` by ${from.label}` : ''
        const header = `Sent to Delta Chat chat "${chatInfo.name}"${by}`
        const content = [{ type: 'text', text: `[${header}]${text ? `\n${text}` : ''}${files.length > 0 ? `\n[Files: ${files.map((file) => file.name).join(', ')}]` : ''}` }]
        recordMessage(agent, { id: randomUUID(), role: 'user', content, source: { kind: POST_SOURCE_KIND, form: 'notice', summary: clip(header, 120), chatId, self } })
        recorded = true
      } catch (error) {
        recordError = messageOf(error)
        reportError('send-record', error)
      }
    }
    return { chatId, chat: chatInfo.name, messageIds, sessionId: sessionId ?? null, recorded, ...(recordError ? { recordError } : {}) }
  }

  /** Known chats: every chat bound to a session, with its name. */
  async function listChats() {
    await storeReady
    const store = getStore()
    const { dc, accountId } = requireRuntime()
    const result = []
    for (const [chatId, record] of Object.entries(store.data.chats)) {
      const chatInfo = await dc.rpc.getBasicChatInfo(accountId, Number(chatId)).catch(() => undefined)
      if (chatInfo === undefined) continue
      result.push({ chatId: Number(chatId), name: chatInfo.name, type: chatInfo.chatType, sessionId: record.sessionId ?? null })
    }
    return result
  }

  /** The bot's invite link and QR code file. */
  async function invite() {
    const { dc, accountId } = requireRuntime()
    return writeInvite(dc, accountId, dataDir())
  }

  /** Secure-join someone's invite link (a contact or a group). */
  async function joinInvite(link) {
    const { dc, accountId } = requireRuntime()
    const checked = await dc.rpc.checkQr(accountId, link)
    if (!['askVerifyContact', 'askVerifyGroup', 'askJoinBroadcast'].includes(checked?.kind)) {
      throw finalError(`不是邀请链接（${checked?.kind ?? 'unknown'}）。`)
    }
    const fingerprint = normalizeFingerprint(checked.fingerprint)
    const allowed = allowedEntry(getAllowed(), fingerprint)
    if (allowed === undefined) {
      throw finalError(`该邀请属于密钥 ${fingerprint || 'unknown'}，它不在 allowedUsers 里。请先添加。`)
    }
    const chatId = await dc.rpc.secureJoin(accountId, link)
    info(`joining ${allowed.name || fingerprint} through their invite (chat ${chatId})`)
    return { chatId, name: allowed.name, fingerprint }
  }

  /**
   * Add someone to the allowlist. It goes through the Host's config editor,
   * which writes the profile's patch the same way the settings page does; when
   * that write is refused (an open HMR transaction rejects it with "HMR
   * transactions cannot be nested"), the fingerprint is stored in the bot's
   * own state instead, which the allowlist reads as well.
   * @param fingerprint - their key fingerprint.
   * @param label - how their messages are labelled.
   */
  async function allowUser(fingerprint, label) {
    const normalized = normalizeFingerprint(fingerprint)
    if (normalized === '') throw finalError('密钥指纹应为 40 个十六进制字符。')
    const name = String(label ?? '').trim()
    await storeReady
    const entry = ctx.fiber?.entry
    const editor = ctx.get('configEditor')
    if (entry !== undefined && editor !== undefined) {
      try {
        await editor.edit(entry, (current) => {
          const list = Array.isArray(current?.allowedUsers) ? current.allowedUsers.filter((item) => normalizeFingerprint(item?.fingerprint) !== normalized) : []
          return { ...current, allowedUsers: [...list, { fingerprint: normalized, name }] }
        })
        await getStore().clearPending([normalized])
        return { fingerprint: normalized, name }
      } catch {
        // Store it in the plugin's own allowlist below.
      }
    }
    await getStore().allow(normalized, name)
    await getStore().clearPending([normalized])
    return { fingerprint: normalized, name }
  }

  /** Runtime facts for `/status`, the command line and the settings page. */
  async function describe() {
    await storeReady
    const store = getStore()
    const runtime = getRuntime()
    const config = {
      accountMode: setting('accountMode', 'relay'),
      setupDone: setting('setupDone', false),
      deleteDeviceAfterDays: Number(setting('deleteDeviceAfterDays', 14)),
    }
    if (runtime === undefined) return { running: false, state: getStatus().state, detail: getStatus().detail ?? '', ...config }
    const { dc, accountId, startedAt } = runtime
    const transports = await dc.rpc.listTransports(accountId).catch(() => [])
    const connectivity = await dc.rpc.getConnectivity(accountId).catch(() => undefined)
    const selfAddr = primaryAddress(await dc.rpc.getChatSecurejoinQrCode(accountId, null).catch(() => '')) ?? transports[0]?.addr ?? null
    return {
      running: true,
      state: getStatus().state,
      detail: getStatus().detail ?? '',
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      primary: selfAddr,
      relays: transports.map((transport) => transport.addr),
      connectivity,
      allowedUsers: getAllowed().length,
      pending: Object.values(store.data.pending).map((entry) => ({ fingerprint: entry.fingerprint, displayName: entry.displayName, lastSeen: new Date(entry.lastSeen).toISOString(), count: entry.count })),
      chats: Object.keys(store.data.chats).length,
      ...config,
    }
  }

  return { sendToChat, listChats, invite, joinInvite, allowUser, describe }
}

/** Host runtime: the Delta Chat profile, incoming messages and the wiring of the parts. */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { parseCommand, runCommand } from './commands.js'
import { accountsDir, ACCOUNT_ADDRESS_REF, ACCOUNT_PASSWORD_REF, dataDir, name, POST_SOURCE_KIND, RELAYS_ROUTE, REQUEST_PREFIX, RESET_ROUTE, SERVICE_NAME, STATUS_ROUTE, STORAGE_ROUTE } from './constants.js'
import * as realCore from './core.js'
import { createHelpers } from './helpers.js'
import { FILE_APP_MAX_BYTES, goesTo, preferencesOf } from './delivery.js'
import { allowedEntry, normalizeFingerprint, shortFingerprint } from './identity.js'
import { composePrompt, composeUpload, composeUploadBatch } from './inbound.js'
import { createModelCatalog } from './models.js'
import { createOperations, primaryAddress } from './operations.js'
import { createOutbound } from './outbound.js'
import { createPrompts } from './prompts.js'
import { createReactions } from './reactions.js'
import { admitPrompt, createSession, hasRequest, listWorkspaces, recordMessage, resolveAgent, sessionTitle, unarchive, workspaceDirectory } from './sessions.js'
import { createSpool } from './spool.js'
import { openState } from './state.js'
import { listPrunableMessageIds, measureStorage, pruneStorage, removeAccountBackups } from './storage.js'
import { clip } from './text.js'
import { createTurns } from './turns.js'
import { createPeopleFile, showsPlaceholder, syncTitle } from './titles.js'
import { createWebxdc } from './webxdc.js'
import { createUploadBatchQueue } from './upload-batch.js'
import { createUploadChunkQueue } from './upload-chunks.js'

/**
 * Read a Config field that may be a plain value or a volatile reference.
 * @param value - Config field.
 * @param fallback - value used when the field is absent.
 */
export function readLive(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      const current = value.get()
      return current === undefined ? fallback : current
    } catch {
      return fallback
    }
  }
  return value === undefined || value === null ? fallback : value
}

/** @returns a short message for any thrown value. */
export function messageOf(error) {
  return error instanceof Error ? error.message : String(error?.message ?? error)
}

/** Delta Chat's id for the bot's own contact. */
const SELF_CONTACT = 1
/** Shortest and longest pause before the profile is started again after a failure. */
const RETRY_MIN_MS = 5_000
const RETRY_MAX_MS = 5 * 60_000
/**
 * Pauses before a cold boot reads the manual account's credentials again. This
 * row can apply before the credentials store has loaded its document, and that
 * empty read is not yet an answer: without the pauses the bot parks itself in
 * `needs-setup` until someone saves a setting.
 */
const CREDENTIAL_WAITS_MS = [200, 500, 1_200, 3_000]

/**
 * Mount the bot.
 * @param ctx - Host plugin context.
 * @param config - live plugin configuration.
 */
export function apply(ctx, config) {
  createBridge(ctx, config, realCore)
}

/**
 * The bot with its Delta Chat side passed in, so tests can drive it with a
 * fake core.
 * @param ctx - Host plugin context.
 * @param config - live plugin configuration.
 * @param core - `{ startServer, ensureAccount, createFingerprints, startWatchdog, writeInvite }`.
 */
export function createBridge(ctx, config, core) {
  const { createFingerprints, ensureAccount, startServer, startWatchdog, writeInvite } = core
  // The Host keeps no plugin logger output, so lines also go to the process's
  // own output, which is where an operator reads DSH's log.
  const logger = typeof ctx.logger === 'function' ? ctx.logger('deltachat') : ctx.logger
  const info = (message) => {
    logger?.info?.(message)
    if (process.env.NODE_ENV !== 'test') console.log(`[dsh-deltachat-bot] ${message}`)
  }
  const warn = (message) => {
    logger?.warn?.(message)
    if (process.env.NODE_ENV !== 'test') console.error(`[dsh-deltachat-bot] ${message}`)
  }
  const setting = (field, fallback) => readLive(config[field], fallback)
  const lifetime = new AbortController()

  /** Running profile: `{ dc, accountId, close, stopWatchdog, fingerprints, startedAt }`. */
  let runtime
  let starting
  let retryTimer
  let retryDelay = RETRY_MIN_MS
  let disposed = false
  /** Hourly timer that checks whether the daily automatic cleanup is due. */
  let autoCleanupTimer
  let store
  /** The mini-app bridge, created with the rest of the parts below. */
  let webxdc
  const storeReady = openState().then((opened) => { store = opened })
  /**
   * Entries the bot accepts: the configured `allowedUsers` plus fingerprints
   * added with the command, which land here when the profile's config editor
   * cannot persist them (for example when a HMR transaction is already open).
   */
  function allowedList() {
    const merged = new Map()
    const add = (entry) => {
      const fingerprint = normalizeFingerprint(entry?.fingerprint)
      if (fingerprint === '') return
      merged.set(fingerprint, typeof entry?.name === 'string' ? entry.name.trim() : '')
    }
    for (const entry of setting('allowedUsers', [])) add(entry)
    for (const entry of store?.allowedKeys() ?? []) add(entry)
    return [...merged].map(([fingerprint, name]) => ({ fingerprint, name }))
  }
  /** Live per-chat state by chat id. */
  const chats = new Map()
  /** Message ids being handled, so a message seen twice at start is handled once. */
  const handling = new Set()
  const modelCatalog = createModelCatalog(ctx)
  let status = { state: 'starting', updatedAt: new Date().toISOString() }

  async function publishStatus(patch) {
    status = { ...status, ...patch, updatedAt: new Date().toISOString() }
    try {
      await mkdir(dataDir(), { recursive: true, mode: 0o700 })
      // Atomic replace: a reader (the status route, a test) must never see a
      // half-written file.
      const path = join(dataDir(), 'status.json')
      const temporary = `${path}.${process.pid}.tmp`
      await writeFile(temporary, JSON.stringify(status, null, 2) + '\n', { mode: 0o600 })
      await rename(temporary, path)
    } catch {
      // Diagnostics never take the runtime down.
    }
  }

  function reportError(scope, error) {
    warn(`${scope}: ${messageOf(error)}`)
    void publishStatus({ lastError: { scope, detail: messageOf(error), at: new Date().toISOString() } })
  }

  function fireAndForget(scope, task) {
    Promise.resolve().then(task).catch((error) => reportError(scope, error))
  }

  /** @returns the live state of one chat. */
  function chatState(chatId) {
    let chat = chats.get(chatId)
    if (chat === undefined) {
      chat = { chatId, out: Promise.resolve(), lastInbound: undefined, admission: undefined, stopping: false }
      chats.set(chatId, chat)
    }
    return chat
  }

  function requireRuntime() {
    if (runtime === undefined) throw new Error('The Delta Chat bot is not running.')
    return runtime
  }

  const rawOutbound = createOutbound({ requireRuntime, chatState, reportError, messageOf })
  /** Every text that reaches a chat also schedules its mini-app state push. */
  const track = (chatId, result) => {
    Promise.resolve(result).catch(() => {}).finally(() => webxdc?.schedulePush(chatId))
    return result
  }
  const outbound = {
    ...rawOutbound,
    queueOut: (chatId, task) => track(chatId, rawOutbound.queueOut(chatId, task)),
    sendText: (chatId, ...rest) => track(chatId, rawOutbound.sendText(chatId, ...rest)),
    sendFiles: (chatId, ...rest) => track(chatId, rawOutbound.sendFiles(chatId, ...rest)),
    notice: (chatId, text, options) => deliverNotification(chatId, text, options),
  }
  const { notice, sendText } = outbound

  /** @returns the display preferences of one chat, with defaults applied. */
  function deliveryPrefs(chatId) {
    return preferencesOf(store, chatId)
  }

  /** Direct feedback (a command or action result) belongs to where it was asked. */
  function reply(chatId, text) {
    return track(chatId, rawOutbound.notice(chatId, text))
  }

  /** A direct reply for an action that was triggered in the mini-app. */
  function appReply(chatId, text) {
    if (webxdc === undefined) return reply(chatId, text)
    webxdc.note(chatId, text)
    webxdc.schedulePush(chatId)
    return Promise.resolve([])
  }

  /**
   * Send an asynchronous notice according to the chat's notification setting.
   * The app copy is persisted while the chat is on its current session.
   * @param chatId - target chat.
   * @param text - plain text notice.
   * @param options - `{ plain, quote }` for callers that send rich text.
   */
  function deliverNotification(chatId, text, options = {}) {
    const mode = deliveryPrefs(chatId).notify
    const hasApp = webxdc !== undefined
    const toApp = options.skipApp !== true && goesTo(mode, 'app') && hasApp
    const toChat = goesTo(mode, 'chat') || !hasApp
    if (toApp) {
      webxdc.note(chatId, text, true)
      webxdc.schedulePush(chatId)
    }
    if (!toChat) return Promise.resolve([])
    if (options.direct === true) {
      return track(chatId, rawOutbound.sendText(chatId, text, { plain: options.plain !== false }))
    }
    if (options && (options.quote !== undefined || options.plain === false)) {
      return track(chatId, rawOutbound.queueOut(chatId, () => rawOutbound.sendText(chatId, text, {
        plain: options.plain === true,
        ...(Number.isSafeInteger(options.quote) ? { quote: options.quote } : {}),
      })))
    }
    return track(chatId, rawOutbound.notice(chatId, text))
  }

  /** Turn-level fallbacks (error/complete) follow the answer display setting. */
  function deliverAnswerNotice(chatId, text) {
    const mode = deliveryPrefs(chatId).answer
    const hasApp = webxdc !== undefined
    const toApp = goesTo(mode, 'app') && hasApp
    const toChat = goesTo(mode, 'chat') || !hasApp
    if (toApp) {
      webxdc.note(chatId, text, true)
      webxdc.schedulePush(chatId)
    }
    if (!toChat) return Promise.resolve([])
    // Called from inside the chat's queueOut task; queueing again would wait
    // on the task that is awaiting this send.
    return track(chatId, rawOutbound.sendText(chatId, text, { plain: true }))
  }

  /**
   * Deliver a checked file to the chat and/or the mini-app. Files above the
   * app download limit always go to chat and also get a non-downloadable app
   * card so the user can see why.
   * @param chatId - target chat.
   * @param file - `{ path, name, size }` from outbound.checkFiles.
   * @param options - `{ source }` for the card's origin.
   * @returns the Delta Chat message ids (empty when only the app gets it).
   */
  async function deliverFile(chatId, file, { source = 'file' } = {}) {
    const pref = deliveryPrefs(chatId).file
    const tooLarge = file.size > FILE_APP_MAX_BYTES
    const toChat = goesTo(pref, 'chat') || (pref === 'app' && tooLarge)
    const toApp = goesTo(pref, 'app') || tooLarge
    const messageIds = toChat ? await outbound.sendFiles(chatId, [file]) : []
    if (toApp) {
      const record = {
        id: randomUUID(),
        chatId: Number(chatId),
        sessionId: store.chat(chatId)?.sessionId ?? null,
        name: clip(file.name, 160),
        size: file.size,
        path: file.path,
        source,
        at: Date.now(),
        appVisible: true,
        tooLarge,
        downloadable: !tooLarge,
      }
      await store.noteFile(record)
      webxdc?.schedulePush(chatId)
    }
    return messageIds
  }

  const reactions = createReactions({ ctx, getStore: () => store, getRuntime: () => runtime, reportError })
  const turns = createTurns({
    ctx,
    getStore: () => store,
    isRunning: () => runtime !== undefined,
    setting,
    outbound,
    deliverFiles: deliverFile,
    deliverAnswerNotice,
    reactions,
    chatState,
    publishStatus,
    fireAndForget,
    messageOf,
  })
  const { currentTurn } = turns
  const helpers = createHelpers({ ctx, getStore: () => store, getRuntime: () => runtime, outbound, currentTurn, reportError })
  const operations = createOperations({
    ctx,
    getStore: () => store,
    storeReady,
    requireRuntime,
    getRuntime: () => runtime,
    getStatus: () => status,
    setting,
    getAllowed: allowedList,
    outbound,
    deliverFiles: deliverFile,
    currentTurn,
    writeInvite,
    info,
    reportError,
    messageOf,
  })
  const { sendToChat, listChats, invite, joinInvite, allowUser, describe } = operations

  // ---------------------------------------------------------------- sessions

  /**
   * The live agent of a chat's session, creating the session when the chat
   * has none.
   * @param chatId - chat id.
   * @param options - `{ claim }`: end the blank state of a new session at once.
   */
  async function ensureAgent(chatId, { claim = false } = {}) {
    await storeReady
    const record = store.chat(chatId)
    if (typeof record?.sessionId === 'string') {
      try {
        const agent = await resolveAgent(ctx, record.sessionId)
        prompts.attach(agent)
        attachContextHook(agent)
        return agent
      } catch (error) {
        warn(`session ${record.sessionId} of chat ${chatId} could not be resumed, starting a new one: ${messageOf(error)}`)
        await store.release(chatId)
      }
    }
    const cwd = record?.cwd ?? setting('cwd', process.cwd())
    const preset = typeof record?.preset === 'string' && record.preset.length > 0
      ? record.preset
      : String(setting('agentPreset', '')).trim() || undefined
    const model = store.data.picks[String(chatId)]
    const agent = await createSession(ctx, { cwd, preset, model, chatId, claim, warn })
    const sessionId = agent.session?.id ?? agent.id
    await store.bind(chatId, { sessionId, cwd })
    await applyTitle(sessionId)
    prompts.attach(agent)
    attachContextHook(agent)
    info(`chat ${chatId} now uses session ${sessionId}`)
    return agent
  }

  // ------------------------------------------------------------------ titles

  const peopleFile = createPeopleFile()
  /** Sessions whose first conversation title is being generated. */
  const titleRequests = new Set()

  /**
   * Remember who a chat is with, for its session's title: a group's name, or
   * the person's name from `peopleFile`, the allowlist or their own profile.
   * A change moves the title of the chat's session.
   */
  async function noteChatIdentity(chatId, chatInfo, sender) {
    const group = chatInfo.chatType !== 'Single'
    const person = group
      ? chatInfo.name
      : peopleFile.nameOf(setting('peopleFile', ''), sender.fingerprint) || sender.name || sender.displayName || chatInfo.name
    if (await store.describeChat(chatId, { person, chatName: chatInfo.name })) {
      const sessionId = store.chat(chatId)?.sessionId
      if (typeof sessionId === 'string') await applyTitle(sessionId)
    }
  }

  /** Bring a bound session's title to `DeltaChat-<person>-<task>`. */
  async function applyTitle(sessionId) {
    const chatId = store?.chatOfSession(sessionId)
    const record = chatId === undefined ? undefined : store.chat(chatId)
    const session = ctx.get('agents')?.get(sessionId)?.session
    if (record === undefined || session === undefined) return
    try {
      const person = record.person ?? record.chatName ?? String(chatId)
      const placeholder = syncTitle({
        service: ctx.get('sessionTitle'),
        session,
        person,
        earlier: record.titlePersons ?? [],
        placeholder: record.chatName ?? String(chatId),
        previous: record.placeholderTitle,
        warn,
      })
      const titlePersons = [person, ...(record.titlePersons ?? []).filter((name) => name !== person)].slice(0, 5)
      await store.describeChat(chatId, { placeholderTitle: placeholder, titlePersons })
    } catch (error) {
      warn(`title of ${sessionId} not set: ${messageOf(error)}`)
    }
  }

  /**
   * Ask DSH for a session's first conversation title once it has a prompt and
   * a model route, while it still shows the bot's placeholder: the placeholder
   * is a user title, which stops automatic titling.
   */
  function startTitle(sessionId) {
    const chatId = store?.chatOfSession(sessionId)
    const service = ctx.get('sessionTitle')
    const session = ctx.get('agents')?.get(sessionId)?.session
    if (chatId === undefined || session === undefined || typeof service?.refresh !== 'function' || titleRequests.has(sessionId)) return
    if (!showsPlaceholder(service, session, store.chat(chatId)?.placeholderTitle)) return
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    if (!events.some((event) => event?.type === 'user/message' && event.data?.source?.kind === 'user')) return
    titleRequests.add(sessionId)
    Promise.resolve()
      .then(() => service.refresh(session))
      .catch((error) => warn(`title of ${sessionId} not generated: ${messageOf(error)}`))
      .finally(() => titleRequests.delete(sessionId))
  }

  const prompts = createPrompts({
    chatOfAgent: (agent) => {
      const sessionId = agent.session?.id ?? agent.id
      const chatIds = store?.chatsOfSession(sessionId) ?? []
      if (chatIds.length === 0) return undefined
      // Only turns started from Delta Chat ask there (in every chat bound to
      // the session; the first answer wins); others ask where they started.
      return currentTurn(sessionId)?.ours === true ? chatIds : undefined
    },
    send: (chatId, text) => notice(chatId, text),
    warn,
  })

  // ----------------------------------------------------------------- inbound

  /**
   * Handle one incoming message: check the sender, run a command or hand the
   * message to the chat's session, then mark it seen.
   * @param msgId - Delta Chat message id.
   */
  async function onIncoming(msgId) {
    if (handling.has(msgId)) return
    handling.add(msgId)
    try {
      await storeReady
      const { dc, accountId, fingerprints } = requireRuntime()
      let msg = await dc.rpc.getMessage(accountId, msgId)
      if (msg.isInfo || msg.fromId === SELF_CONTACT || msg.fromId <= 9) return
      if (msg.downloadState !== 'Done') {
        await dc.rpc.downloadFullMessage(accountId, msgId)
        for (let attempt = 0; attempt < 60 && msg.downloadState !== 'Done'; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          msg = await dc.rpc.getMessage(accountId, msgId)
        }
      }
      const chatId = msg.chatId
      const fingerprint = await fingerprints.get(msg.fromId)
      const allowed = allowedEntry(allowedList(), fingerprint)
      if (allowed === undefined) {
        await rejectSender(msg, fingerprint)
        return
      }
      const chatInfo = await dc.rpc.getBasicChatInfo(accountId, chatId)
      if (chatInfo.isContactRequest) await dc.rpc.acceptChat(accountId, chatId)
      const sender = { name: allowed.name, fingerprint, displayName: msg.sender?.displayName ?? '' }
      await noteChatIdentity(chatId, chatInfo, sender)
      await publishStatus({ lastMessageAt: Date.now(), lastChatId: chatId })
      const chat = chatState(chatId)
      chat.lastInbound = msgId
      if (msg.viewType === 'Webxdc') {
        await webxdc?.onInstance(msg)
        await dc.rpc.markseenMsgs(accountId, [msgId])
        return
      }
      const text = String(msg.text ?? '').trim()
      if (!msg.file && prompts.consumeReply(chatId, text, store.chat(chatId)?.sessionId)) {
        await dc.rpc.markseenMsgs(accountId, [msgId])
        return
      }
      const command = msg.file ? undefined : parseCommand(text)
      if (command !== undefined) {
        try {
          await runCommand(bridge, { chatId, chatInfo, sender, msgId }, command)
        } catch (error) {
          await reply(chatId, `❌ ${messageOf(error)}`)
        }
        await dc.rpc.markseenMsgs(accountId, [msgId])
        return
      }
      if (!text && !msg.file) return
      try {
        await dispatchPrompt(chatId, msg, sender)
      } catch (error) {
        // Left unseen, so the next start hands it over again.
        await reply(chatId, `❌ Your message did not reach the session: ${messageOf(error)}`)
        throw error
      }
      await dc.rpc.markseenMsgs(accountId, [msgId])
    } catch (error) {
      reportError(`message ${msgId}`, error)
    } finally {
      handling.delete(msgId)
    }
  }

  /**
   * Hand a message from the mini-app to the chat's session, the way an
   * inbound chat message is handed over, without attachments or quotes. The
   * request id embeds the app action id, so a resent action is admitted once.
   * @param chatId - chat id.
   * @param text - message text.
   * @param actionId - the app action id.
   * @returns whether the prompt was admitted.
   */
  async function dispatchAppText(chatId, text, actionId) {
    await storeReady
    const record = store.chat(chatId)
    const currentSession = record?.sessionId
    const reply = String(text ?? '').trim()
    // The mini-app's input answers a pending agent question exactly like the
    // same text in the chat, instead of becoming a new prompt.
    if (reply.length > 0 && !reply.startsWith('/') && prompts.consumeReply(chatId, reply, currentSession)) {
      webxdc?.schedulePush(chatId)
      return true
    }
    // Typed slash commands (/allow, /deny, /stop, ...) behave like the chat
    // too: the app's approval banner tells the user to reply /allow or /deny.
    const command = parseCommand(reply)
    if (command !== undefined) {
      const { dc, accountId } = requireRuntime()
      const chatInfo = await dc.rpc.getBasicChatInfo(accountId, chatId)
      const sender = { name: record?.person ?? '', fingerprint: '', displayName: '' }
      await runCommand(bridge, { chatId, chatInfo, sender }, command)
      return true
    }
    const requestId = `${REQUEST_PREFIX}${chatId}:xdc:${actionId}`
    const agent = await ensureAgent(chatId)
    const sessionId = agent.session?.id ?? agent.id
    if (await unarchive(ctx, sessionId)) info(`unarchived session ${sessionId} for a message from chat ${chatId}`)
    const running = agent.status !== undefined && agent.status !== 'idle'
    const steer = setting('busyMessages', 'steer') !== 'queue'
    const mode = running && steer ? 'steer' : 'queue'
    return admitPrompt(ctx, agent, { requestId, text, attachments: [], mode }, lifetime.signal)
  }

  const uploadBatches = createUploadBatchQueue({
    submit: submitUploadBatch,
    onTimeout: ({ chatId, received, total }) => {
      void Promise.resolve(notice(chatId, `❌ 附件没有到齐（${received}/${total}），整批未发送给智能体。请重新发送。`)).catch(() => {})
    },
  })
  const uploadChunks = createUploadChunkQueue({
    submit: ({ chatId, actionId, upload }) => dispatchAppUpload(chatId, upload, actionId),
    onTimeout: ({ chatId, received, total }) => {
      void Promise.resolve(notice(chatId, `❌ 文件没有传完整（${received}/${total}），整份文件未发送给智能体。请重新发送。`)).catch(() => {})
    },
  })

  function uploadPromptOptions() {
    return {
      attachments: ctx.get('attachments'),
      voice: {
        mode: setting('transcriber', 'dsh'),
        language: setting('transcribeLanguage', ''),
        command: setting('transcribeCommand', []),
        ffmpeg: setting('ffmpegPath', 'ffmpeg'),
        speech: ctx.get('speechToText') ?? ctx.get('speech'),
      },
      signal: lifetime.signal,
      warn,
    }
  }

  /**
   * Hand an image, voice recording or file uploaded from the mini-app to the
   * session, with the same voice settings the chat uses.
   * @param chatId - chat id.
   * @param upload - `{ kind, name, mime, data, seconds?, text? }`, optionally
   *   labeled as one part of a multi-attachment batch.
   * @param actionId - the app action id.
   * @returns whether the prompt was admitted.
   */
  async function dispatchAppUpload(chatId, upload, actionId) {
    await storeReady
    if (upload !== null && typeof upload === 'object'
      && upload.kind === 'file' && Number.isSafeInteger(upload.chunkTotal)) {
      return uploadChunks.add(chatId, upload, actionId)
    }
    if (upload !== null && typeof upload === 'object'
      && ('batchId' in upload || 'index' in upload || 'total' in upload)) {
      // Keep the batch pending until every part arrives, then submit once.
      return uploadBatches.add(chatId, upload, actionId)
    }
    const requestId = `${REQUEST_PREFIX}${chatId}:xdc:${actionId}`
    const agent = await ensureAgent(chatId)
    const sessionId = agent.session?.id ?? agent.id
    if (await unarchive(ctx, sessionId)) info(`unarchived session ${sessionId} for an upload from chat ${chatId}`)
    const running = agent.status !== undefined && agent.status !== 'idle'
    const steer = setting('busyMessages', 'steer') !== 'queue'
    const mode = running && steer ? 'steer' : 'queue'
    const prompt = await composeUpload(upload, uploadPromptOptions())
    return admitPrompt(ctx, agent, { requestId, text: prompt.text, attachments: prompt.attachments, mode }, lifetime.signal)
  }

  /**
   * Submit one complete multi-attachment batch as a single user prompt.
   * @param batch - `{ chatId, batchId, caption, uploads }` in app order.
   * @returns whether the prompt was admitted.
   */
  async function submitUploadBatch({ chatId, batchId, caption, uploads }) {
    await storeReady
    if (lifetime.signal.aborted) return false
    const agent = await ensureAgent(chatId)
    if (lifetime.signal.aborted) return false
    const sessionId = agent.session?.id ?? agent.id
    if (await unarchive(ctx, sessionId)) info(`unarchived session ${sessionId} for an upload batch from chat ${chatId}`)
    if (lifetime.signal.aborted) return false
    const running = agent.status !== undefined && agent.status !== 'idle'
    const steer = setting('busyMessages', 'steer') !== 'queue'
    const mode = running && steer ? 'steer' : 'queue'
    const prompt = await composeUploadBatch(uploads, uploadPromptOptions(), caption)
    if (lifetime.signal.aborted) return false
    const requestId = `${REQUEST_PREFIX}${chatId}:xdc:batch-${batchId}`
    return admitPrompt(ctx, agent, { requestId, text: prompt.text, attachments: prompt.attachments, mode }, lifetime.signal)
  }

  /**
   * Prepare a fresh session for a chat from the mini-app: check the workspace
   * and agent preset, release the chat's current session and remember the
   * choices for the session the next message will start.
   * @param chatId - chat id.
   * @param choice - `{ workspace, preset }`: a workspace path and an agent preset id.
   */
  async function startAppSession(chatId, choice) {
    await storeReady
    const workspace = listWorkspaces(ctx).find((entry) => workspaceDirectory(ctx, entry) === choice.workspace)
    if (workspace === undefined) throw new Error(`未知工作区 ${choice.workspace}`)
    const directory = workspaceDirectory(ctx, workspace)
    if (directory === undefined) throw new Error(`工作区 ${choice.workspace} 没有可用的目录`)
    let presetId
    if (typeof choice.preset === 'string' && choice.preset.length > 0) {
      const service = ctx.get('agentPresets')
      let rows = []
      try { rows = typeof service?.list === 'function' ? await service.list() : [] } catch { rows = [] }
      if (!Array.isArray(rows) || !rows.some((row) => row?.id === choice.preset)) throw new Error(`未知模式 ${choice.preset}`)
      presetId = choice.preset
    }
    await reactions.releaseChat(chatId)
    await store.release(chatId)
    const record = store.data.chats[String(chatId)] ?? {}
    store.data.chats[String(chatId)] = { ...record, cwd: directory, ...(presetId === undefined ? {} : { preset: presetId }) }
    await store.save()
    info(`chat ${chatId} prepared a new session in ${directory}${presetId === undefined ? '' : ` with preset ${presetId}`}`)
  }

  /**
   * Add an existing directory as a workspace from the mini-app.
   * @param chatId - chat that asked.
   * @param choice - `{ path }`: an absolute directory path on the host.
   */
  async function addAppWorkspace(chatId, choice) {
    await storeReady
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof registry.create !== 'function') throw new Error('当前 DSH 没有工作区服务')
    let path = typeof choice?.path === 'string' ? choice.path.trim() : ''
    path = path.replace(/^"(.*)"$/u, '$1').trim()
    if (path.length === 0) throw new Error('请输入工作区目录的路径')
    if (path.length > 4096) throw new Error('工作区路径太长（最多 4096 个字符）')
    if (!isAbsolute(path)) throw new Error('请输入工作区目录的绝对路径')
    let workspace
    try {
      workspace = await registry.create(path)
    } catch (error) {
      throw new Error(`无法添加工作区：${messageOf(error)}`)
    }
    info(`chat ${chatId} added workspace ${workspaceDirectory(ctx, workspace) ?? path}`)
    return workspace
  }

  // ------------------------------------------------------- session admin

  /**
   * Session-list management from the mini-app: pin/unpin, archive/unarchive,
   * rename and delete.
   * @param chatId - chat that asked.
   * @param action - `{ op, sessionId, title? }`.
   */
  async function adminSession(chatId, action) {
    await storeReady
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) throw new Error('当前 DSH 没有工作区服务')
    const sessionId = typeof action.sessionId === 'string' ? action.sessionId : ''
    if (sessionId.length === 0) throw new Error('缺少会话 id')
    if (store.data.deletedSessions?.[sessionId] !== undefined) throw new Error('这个会话已经删除')
    const op = String(action.op ?? '')
    if (op === 'pin') { await registry.pinSession(sessionId); return }
    if (op === 'unpin') { await registry.unpinSession(sessionId); return }
    if (op === 'unarchive') { await registry.unarchiveSession(sessionId); return }
    if (op === 'archive') {
      try {
        await registry.archiveSession(sessionId)
      } catch (error) {
        throw new Error(`无法归档该会话（如果它正在执行，请先停止）：${messageOf(error)}`)
      }
      for (const bound of store.chatsOfSession(sessionId)) await store.release(bound)
      return
    }
    if (op === 'rename') {
      const title = String(action.title ?? '').replace(/\s+/gu, ' ').trim()
      if (title.length === 0) throw new Error('标题不能为空')
      if (title.length > 120) throw new Error('标题太长（最多 120 字）')
      const controller = ctx.get('sessionController')
      if (typeof controller?.rename !== 'function') throw new Error('当前 DSH 不支持重命名会话')
      await controller.rename({ sessionId, title })
      return
    }
    if (op === 'delete') {
      const live = ctx.get('agents')?.get(sessionId)
      if (live !== undefined && live.status !== undefined && live.status !== 'idle') throw new Error('会话还在执行，请先停止后再删除')
      for (const bound of store.chatsOfSession(sessionId)) await store.release(bound)
      if (Array.isArray(registry.archivedSessionIds) && registry.archivedSessionIds.includes(sessionId)) await registry.unarchiveSession(sessionId)
      if (Array.isArray(registry.pinnedSessionIds) && registry.pinnedSessionIds.includes(sessionId)) await registry.unpinSession(sessionId)
      for (const workspace of registry.list()) {
        if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)) {
        try { await workspace.detachSession(sessionId) } catch (error) { warn(`session ${sessionId} not detached from ${workspaceDirectory(ctx, workspace) ?? workspace.id}: ${messageOf(error)}`) }
        }
      }
      if (store.data.contexts !== undefined) {
        delete store.data.contexts[sessionId]
        await store.save()
      }
      await removeSessionFiles(sessionId)
      if (store.data.deletedSessions === undefined) store.data.deletedSessions = {}
      store.data.deletedSessions[sessionId] = Date.now()
      await store.save()
      info(`session ${sessionId} deleted from the mini-app`)
      return
    }
    throw new Error(`未知的会话操作 ${op}`)
  }

  /**
   * Switch this chat to a session picked by its stable id in the mini-app.
   * The row may have come from a snapshot taken before the desktop archived
   * or removed that session, so validate against the live registry; never
   * turn an old list position into an index into the current list.
   * @param chatId - chat that asked.
   * @param action - `{ sessionId }`.
   */
  async function switchAppSession(chatId, action) {
    await storeReady
    const sessionId = typeof action?.sessionId === 'string' ? action.sessionId : ''
    if (sessionId.length === 0) throw new Error('缺少会话 id')
    if (store.data.deletedSessions?.[sessionId] !== undefined) throw new Error('这个会话已经被删除，没有切换。')
    const registry = ctx.get('workspaceRegistry')
    if (Array.isArray(registry?.archivedSessionIds) && registry.archivedSessionIds.includes(sessionId)) {
      throw new Error('这个会话已在电脑端归档，没有切换。请先在电脑端取消归档。')
    }
    if (store.chat(chatId)?.sessionId === sessionId) return
    const query = ctx.get('sessionQuery')
    if (query === undefined || typeof query.listSessions !== 'function') throw new Error('当前 DSH 无法读取会话列表')
    let records
    try {
      records = await query.listSessions(lifetime.signal)
    } catch (error) {
      throw new Error(`读取会话列表失败：${messageOf(error)}`)
    }
    const record = Array.isArray(records) ? records.find((entry) => entry?.header?.id === sessionId) : undefined
    if (record === undefined) throw new Error('这个会话已经不存在，没有切换。')
    if (record.header.origin === 'subagent') throw new Error('这个会话不能从这里切换')
    const workspace = listWorkspaces(ctx).find((entry) => Array.isArray(entry.sessionIds) && entry.sessionIds.includes(sessionId))
    const cwd = record.header.cwd ?? workspace?.path ?? store.chat(chatId)?.cwd ?? setting('cwd', process.cwd())
    const title = await sessionTitle(ctx, sessionId, record.header)
    const previousId = store.chat(chatId)?.sessionId
    const previousAgent = previousId === undefined ? undefined : ctx.get('agents')?.get(previousId)
    const wasRunning = previousAgent !== undefined && previousAgent.status !== undefined && previousAgent.status !== 'idle'
    await reactions.releaseChat(chatId)
    await store.bind(chatId, { sessionId, cwd })
    await ensureAgent(chatId)
    await appReply(chatId, `✅ 本聊天现在继续：${title}${wasRunning ? '\n上一个会话的轮次仍在运行（没有停止），回答会留在那个会话里。' : ''}`)
  }

  /**
   * Remove a deleted session's DSH files: its persistence directory under
   * `<dsh home>/sessions/<project>/<id>` and its projection-cache file.
   * @param sessionId - session id.
   */
  async function removeSessionFiles(sessionId) {
    const home = dirname(dataDir())
    const sessionsRoot = join(home, 'sessions')
    let removed = 0
    try {
      for (const project of await readdir(sessionsRoot, { withFileTypes: true })) {
        if (!project.isDirectory()) continue
        const target = join(sessionsRoot, project.name, sessionId)
        try {
          await stat(target)
          await rm(target, { recursive: true, force: true })
          removed += 1
        } catch { /* this project has no such session */ }
      }
    } catch (error) {
      warn(`cannot list ${sessionsRoot}: ${messageOf(error)}`)
    }
    try { await rm(join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), { force: true }) } catch { /* ignore */ }
    if (removed === 0) warn(`no session directory found for ${sessionId}`)
  }

  // --------------------------------------------------------- context switch

  /** Source kind of the synthetic messages that rewrite the model-visible surface. */
  const CONTEXT_SOURCE = 'dsh-context-control'
  /** Placeholder shown to the model while the context is off (not shown as a chat bubble). */
  const CONTEXT_OFF_TEXT = '[上下文已关闭：本会话的对话记录不会发送给模型。]'
  const contextHooked = new WeakSet()

  /** Text of one model message; images and files become placeholders. */
  function contextMessagePart(message) {
    const parts = []
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) parts.push(block.text)
      else if (block?.type === 'image') parts.push('[图片]')
      else if (block?.type === 'file') parts.push('[文件]')
    }
    return parts.join('\n').trim()
  }

  /** @returns `[{ role, text }]` of the conversation messages (placeholders optional). */
  function transcriptEntries(messages, skipPlaceholder) {
    const entries = []
    for (const message of messages ?? []) {
      const source = message?.source ?? {}
      if (message?.role === 'assistant') {
        if (source.kind !== 'model') continue
      } else if (message?.role === 'user') {
        if (source.kind !== 'user' && !(source.kind === CONTEXT_SOURCE && source.form === 'transcript')) continue
      } else continue
      if (skipPlaceholder && source.kind === CONTEXT_SOURCE && source.form === 'placeholder') continue
      const text = contextMessagePart(message)
      if (text.length === 0) continue
      entries.push({ role: message.role, text })
    }
    return entries
  }

  /** @returns the transcript as plain text. */
  function transcriptBody(entries) {
    return entries.map((entry) => (entry.role === 'user' ? '用户：' : '助手：') + entry.text).join('\n\n')
  }

  /**
   * The surface nodes that make up the model-visible conversation, in surface
   * order. System prompt nodes are left alone.
   * @returns `{ shadowed, startSeq, endSeq }`, or undefined when there is nothing to hide.
   */
  function contextShadowRange(session) {
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    const bySeq = new Map(events.map((event) => [event.seq, event]))
    const seqs = Array.isArray(session.surface?.nodes) ? session.surface.nodes : []
    const nodes = seqs.map((seq) => ({ seq, event: bySeq.get(seq) }))
    const isSystem = (node) => node.event?.type === 'system/message'
    const first = nodes.findIndex((node) => node.event !== undefined && !isSystem(node))
    if (first === -1) return undefined
    let last = nodes.length - 1
    while (last > first && (nodes[last].event === undefined || isSystem(nodes[last]))) last -= 1
    if (last < first) return undefined
    const shadowed = nodes.slice(first, last + 1)
    return { shadowed, startSeq: shadowed[0].seq, endSeq: shadowed[shadowed.length - 1].seq }
  }

  /** Append one user/message that replaces the given surface range. */
  function replaceContextSurface(session, range, text, form) {
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: CONTEXT_SOURCE, form },
    }
    session.append('user/message', message, {
      surfaceOp: { op: 'replace', startSeq: range.startSeq, endSeq: range.endSeq },
      sourceEventSeqs: range.shadowed.map((node) => node.seq),
    })
  }

  /** Apply a pending context-off/restore state before the next model step. */
  async function applyContextControl(agent) {
    const session = agent?.session
    if (session === undefined) return
    const sessionId = session.id ?? agent.id
    const ctl = store.data.contexts?.[sessionId]
    if (ctl === undefined) return
    if (ctl.off === true) {
      if (!Array.isArray(ctl.saved)) {
        ctl.saved = transcriptEntries(session.deriveMessages(), false)
        await store.save()
      }
      const range = contextShadowRange(session)
      if (range !== undefined) replaceContextSurface(session, range, CONTEXT_OFF_TEXT, 'placeholder')
      return
    }
    if (typeof ctl.restore === 'string') {
      const current = transcriptEntries(session.deriveMessages(), true)
      let chosen = []
      if (ctl.restore === 'all') chosen = current
      else if (ctl.restore === 'last') {
        let at = -1
        for (let index = current.length - 1; index >= 0; index -= 1) if (current[index].role === 'user') { at = index; break }
        chosen = at === -1 ? [] : current.slice(at)
      }
      const entries = [...(Array.isArray(ctl.saved) ? ctl.saved : []), ...chosen]
      const text = entries.length === 0
        ? '[上下文已恢复：此前的对话不会发送给模型。]'
        : '[上下文已恢复：以下是可供参考的对话记录]\n\n' + transcriptBody(entries) + '\n\n[对话记录结束]'
      const range = contextShadowRange(session)
      if (range !== undefined) replaceContextSurface(session, range, text, 'transcript')
      delete store.data.contexts[sessionId]
      await store.save()
    }
  }

  /** Install the per-agent pre-step hook that applies the context switch. */
  function attachContextHook(agent) {
    if (agent?.session === undefined || typeof agent?.ctx?.on !== 'function' || contextHooked.has(agent)) return
    contextHooked.add(agent)
    agent.ctx.on('agent/pre-step', async (payload, next) => {
      try { await applyContextControl(agent) } catch (error) { warn(`context control for ${agent.session?.id}: ${messageOf(error)}`) }
      return next()
    }, { prepend: true })
  }

  /**
   * Toggle the chat session's context from the mini-app: off means the model
   * sees no conversation history; turning it back on needs a restore choice.
   * @param chatId - chat id.
   * @param payload - `{ off: boolean, restore?: 'none'|'all'|'last' }`.
   */
  async function setContext(chatId, payload) {
    await storeReady
    const sessionId = store.chat(chatId)?.sessionId
    if (typeof sessionId !== 'string') throw new Error('当前没有会话')
    const contexts = store.data.contexts ?? (store.data.contexts = {})
    if (payload.off === true) {
      contexts[sessionId] = { off: true }
    } else {
      const restore = String(payload.restore ?? '')
      if (!['none', 'all', 'last'].includes(restore)) throw new Error(`未知的上下文恢复选项 ${restore}`)
      const current = contexts[sessionId]
      if (current === undefined) return
      contexts[sessionId] = { ...current, off: false, restore }
    }
    await store.save()
  }

  /** Ignore a sender who is not allowed, and remember them for the pending list. */
  async function rejectSender(msg, fingerprint) {
    const { dc, accountId } = requireRuntime()
    const entry = {
      fingerprint: fingerprint || `contact-${msg.fromId}`,
      displayName: msg.sender?.displayName ?? '',
      address: msg.sender?.address ?? '',
      chatId: msg.chatId,
    }
    const first = await store.notePending(entry)
    if (first) info(`ignored a message from ${entry.displayName || 'an unknown contact'} (${entry.fingerprint}); add the fingerprint to allowedUsers to let them in`)
    // Noticed, not seen: no read receipt goes back to a stranger.
    await dc.rpc.marknoticedChat(accountId, msg.chatId).catch(() => {})
  }

  /**
   * Hand a message to the chat's session: into the running turn (`steer`) or
   * after it (`queue`), with its sender line, quote and file. The message gets
   * the working reaction first, so the sender sees at once that it was taken.
   */
  async function dispatchPrompt(chatId, msg, sender) {
    const { dc, accountId } = requireRuntime()
    const chat = chatState(chatId)
    // Messages reach the session in the order they arrived.
    while (chat.admission !== undefined) await chat.admission
    let release
    chat.admission = new Promise((resolve) => { release = resolve })
    const requestId = `${REQUEST_PREFIX}${chatId}:${msg.id}`
    const steer = setting('busyMessages', 'steer') !== 'queue'
    let react = false
    try {
      const boundId = store.chat(chatId)?.sessionId
      const live = typeof boundId === 'string' ? ctx.get('agents')?.get(boundId) : undefined
      // A message handed over before (a restart before it was marked seen) gets no new sign.
      react = live === undefined || !hasRequest(live, requestId)
      if (react) await reactions.mark(chatId, msg.id, reactions.emojiFor(live?.status !== undefined && live.status !== 'idle', steer))
      let quotedOwn = false
      let sentRecord
      if (msg.quote?.kind === 'WithMessage') {
        const quoted = await dc.rpc.getMessage(accountId, msg.quote.messageId).catch(() => undefined)
        quotedOwn = quoted?.fromId === SELF_CONTACT
        if (quotedOwn) sentRecord = store.sentRecord(msg.quote.messageId)
      }
      const prompt = await composePrompt(msg, {
        sender,
        chatId,
        quotedOwn,
        sentRecord,
        attachments: ctx.get('attachments'),
        voice: {
          mode: setting('transcriber', 'dsh'),
          language: setting('transcribeLanguage', ''),
          command: setting('transcribeCommand', []),
          ffmpeg: setting('ffmpegPath', 'ffmpeg'),
          // This DSH names the registry `speechToText`; older builds used `speech`.
          speech: ctx.get('speechToText') ?? ctx.get('speech'),
        },
        signal: lifetime.signal,
        warn,
      })
      const agent = await ensureAgent(chatId)
      const sessionId = agent.session?.id ?? agent.id
      if (await unarchive(ctx, sessionId)) info(`unarchived session ${sessionId} for a message from chat ${chatId}`)
      const running = agent.status !== undefined && agent.status !== 'idle'
      const mode = running && steer ? 'steer' : 'queue'
      const admitted = await admitPrompt(ctx, agent, { requestId, text: prompt.text, attachments: prompt.attachments, mode }, lifetime.signal)
      if (!react) return
      if (admitted) reactions.admitted(msg.id)
      else await reactions.release([msg.id])
    } catch (error) {
      if (react) await reactions.release([msg.id]).catch(() => {})
      throw error
    } finally {
      chat.admission = undefined
      release()
    }
  }

  /** Record a reaction to one of the bot's messages in the chat's session. */
  async function onReaction(event) {
    await storeReady
    const { dc, accountId, fingerprints } = requireRuntime()
    const allowed = allowedEntry(allowedList(), await fingerprints.get(event.contactId))
    const sessionId = store.chat(event.chatId)?.sessionId
    if (allowed === undefined || typeof sessionId !== 'string') return
    const agent = ctx.get('agents')?.get(sessionId)
    if (agent === undefined) return
    const target = await dc.rpc.getMessage(accountId, event.msgId).catch(() => undefined)
    if (target === undefined) return
    const who = allowed.name || 'Someone'
    const what = event.reaction ? `reacted ${event.reaction}` : 'removed their reaction'
    const owner = target.fromId === SELF_CONTACT ? 'your message' : 'the message'
    const text = `[Delta Chat: ${who} ${what} to ${owner} ${target.id}:]\n${clip(target.text ?? target.fileName ?? '', 500)}`
    recordMessage(agent, {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: POST_SOURCE_KIND, form: 'notice', summary: clip(`${who} ${what}`, 120) },
    })
  }

  // ---------------------------------------------------------- send service

  const service = {
    send: (request = {}) => sendToChat(request),
    chats: () => listChats(),
    invite: () => invite(),
  }
  if (typeof ctx.provide === 'function') ctx.provide(SERVICE_NAME, service)

  // -------------------------------------------------------------- lifecycle

  /**
   * The address and password of a manually configured account, or undefined
   * while either credential is missing.
   * @returns `{ address, password }` or undefined.
   */
  async function readManualCredentials() {
    const credentials = ctx.get('credentials')
    if (credentials === undefined || typeof credentials.resolve !== 'function') return undefined
    const [address, password] = await Promise.all([
      Promise.resolve(credentials.resolve(ACCOUNT_ADDRESS_REF)).catch(() => undefined),
      Promise.resolve(credentials.resolve(ACCOUNT_PASSWORD_REF)).catch(() => undefined),
    ])
    const where = typeof address?.value === 'string' ? address.value.trim() : ''
    const secret = typeof password?.value === 'string' ? password.value : ''
    return where.length > 0 && secret.length > 0 ? { address: where, password: secret } : undefined
  }

  /** Look and server settings both account modes pass to `ensureAccount`. */
  function accountOptions() {
    const days = Number(setting('deleteDeviceAfterDays', 2))
    return {
      relays: setting('relays', []),
      displayName: setting('displayName', 'DSH'),
      avatar: setting('avatar', ''),
      imapServer: setting('imapServer', ''),
      imapPort: setting('imapPort', 0),
      imapSecurity: setting('imapSecurity', 'automatic'),
      smtpServer: setting('smtpServer', ''),
      smtpPort: setting('smtpPort', 0),
      smtpSecurity: setting('smtpSecurity', 'automatic'),
      deleteDeviceAfter: Number.isFinite(days) && days >= 0 ? Math.round(days * 86_400) : 0,
    }
  }

  async function startRuntime() {
    if (disposed || runtime !== undefined) return
    if (setting('enabled', true) === false) {
      await publishStatus({ state: 'disabled', detail: '' })
      return
    }
    const mode = setting('accountMode', 'relay')
    // A manual account with both credentials is already an explicit first-run
    // choice. Older profiles could have the mode without the setupDone flag.
    if (mode !== 'manual' && setting('setupDone', false) === false) {
      await publishStatus({ state: 'needs-setup', detail: '尚未完成初始设置：请在 设置 → Delta Chat 中选择中继或手动账号。' })
      return
    }
    let manual
    if (mode === 'manual') {
      manual = await readManualCredentials()
      if (manual === undefined) {
        // The credentials store may still be loading its document at cold boot.
        await publishStatus({ state: 'starting', detail: '' })
        for (const wait of CREDENTIAL_WAITS_MS) {
          if (disposed) return
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, wait)
            timer.unref?.()
          })
          manual = await readManualCredentials()
          if (manual !== undefined) break
        }
      }
      if (manual === undefined) {
        await publishStatus({ state: 'needs-setup', detail: '手动模式缺少账号凭据：请在 设置 → Delta Chat 中填写邮箱地址与密码。' })
        return
      }
    }
    await publishStatus({ state: 'starting', detail: '' })
    let server
    try {
      server = await startServer({ dir: accountsDir(), log: (line) => warn(line) })
      const { dc } = server
      // A server that quits during setup leaves its requests unanswered.
      const quit = server.exited.then((error) => { throw error })
      quit.catch(() => {})
      const setup = (task) => Promise.race([task, quit])
      dc.on('Error', (_account, event) => warn(`core error: ${event.msg ?? ''}`))
      dc.on('ErrorSelfNotInGroup', (_account, event) => warn(`core: ${event.msg ?? 'not in group'}`))
      const accountId = await setup(ensureAccount(dc, {
        mode,
        ...accountOptions(),
        ...(manual ?? {}),
        log: (line) => info(line),
      }))
      dc.on('IncomingMsg', (account, event) => {
        if (account === accountId) void onIncoming(event.msgId)
      })
      dc.on('IncomingReaction', (account, event) => {
        if (account === accountId) fireAndForget('reaction', () => onReaction(event))
      })
      dc.on('SecurejoinInviterProgress', (account, event) => {
        if (account === accountId && event.progress === 1000) fireAndForget('securejoin', () => noteJoined(event.contactId))
      })
      await setup(dc.rpc.startIo(accountId))
      if (disposed) {
        server.close()
        return
      }
      const current = { dc, accountId, close: server.close, startedAt: Date.now(), fingerprints: createFingerprints(dc, accountId), stopWatchdog: startWatchdog(dc, accountId, warn) }
      runtime = current
      webxdc?.start(dc, accountId)
      void server.exited.then((error) => {
        if (runtime !== current) return
        reportError('core', error)
        stopRuntime()
        scheduleRetry()
      })
      retryDelay = RETRY_MIN_MS
      const { link } = await setup(invite())
      const primary = primaryAddress(link) ?? ''
      info(`running as ${primary}; invite link written to ${join(dataDir(), 'invite.txt')}`)
      await publishStatus({ state: 'running', detail: '', primary, invite: link })
      // The profile opened and the account is live: copies of it left by an
      // earlier upgrade are no longer needed. A stray unrelated entry stays
      // for the manual cleanup.
      try {
        const removed = await removeAccountBackups(dataDir(), { accountCopiesOnly: true })
        if (removed.length > 0) info(`removed account backup after upgrade: ${removed.join(', ')}`)
      } catch (error) {
        warn(`account backup cleanup: ${messageOf(error)}`)
      }
      spool.start().catch((error) => reportError('spool', error))
      // Working reactions left by turns that ended while the bot was down,
      // cleared before unseen messages are handed over (and marked) again.
      await reactions.resume().catch((error) => reportError('reactions', error))
      // Messages that arrived while the bot was down.
      for (const msgId of (await setup(dc.rpc.getFreshMsgs(accountId))).sort((left, right) => left - right)) void onIncoming(msgId)
    } catch (error) {
      reportError('start', error)
      await publishStatus({ state: 'error', detail: messageOf(error) })
      if (runtime === undefined) server?.close()
      stopRuntime()
      scheduleRetry()
    }
  }

  /** Log contacts that complete the bot's invite, with their fingerprint. */
  async function noteJoined(contactId) {
    const { dc, accountId, fingerprints } = requireRuntime()
    const fingerprint = await fingerprints.get(contactId)
    const contact = await dc.rpc.getContact(accountId, contactId).catch(() => undefined)
    const allowed = allowedEntry(allowedList(), fingerprint)
    if (allowed !== undefined) {
      info(`${allowed.name || fingerprint} joined through the invite`)
      return
    }
    await store.notePending({ fingerprint, displayName: contact?.displayName ?? '', address: contact?.address ?? '', chatId: null })
    info(`${contact?.displayName || 'a contact'} (${shortFingerprint(fingerprint)}) joined through the invite but is not in allowedUsers`)
  }

  function stopRuntime() {
    const current = runtime
    runtime = undefined
    webxdc?.stop()
    spool.stop()
    if (current === undefined) return
    current.stopWatchdog?.()
    current.close()
    void publishStatus({ state: disposed ? 'stopped' : 'restarting' })
  }

  function scheduleRetry() {
    if (disposed || retryTimer !== undefined) return
    const delay = retryDelay
    retryDelay = Math.min(RETRY_MAX_MS, retryDelay * 2)
    info(`starting again in ${Math.round(delay / 1000)} s`)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      void start()
    }, delay)
    retryTimer.unref?.()
  }

  function start() {
    starting ??= startRuntime().finally(() => { starting = undefined })
    return starting
  }

  async function restart(reason) {
    info(`restart: ${reason}`)
    await starting
    stopRuntime()
    await start()
  }

  /** Apply a settings change: start or stop, and bring the profile up to date. */
  async function applySettings() {
    if (setting('enabled', true) === false) {
      stopRuntime()
      await publishStatus({ state: 'disabled' })
      return
    }
    if (runtime === undefined) {
      await start()
      return
    }
    const { dc } = runtime
    const mode = setting('accountMode', 'relay')
    const manual = mode === 'manual' ? await readManualCredentials() : undefined
    await ensureAccount(dc, {
      mode,
      ...accountOptions(),
      ...(manual ?? {}),
      log: (line) => info(line),
    })
    await store.clearPending(allowedList().map((entry) => entry.fingerprint))
  }

  /**
   * Delete the account on disk and start over: a fresh address, a fresh key
   * and a new invite; the old account's chat bindings go with it while the
   * allowlist stays. One operation, shared by the settings page (its HTTP
   * route) and the command line (the spool).
   * @param reason - what asked for the reset, for the log.
   * @returns the status facts after the restart.
   */
  let resetting
  function resetAccount(reason) {
    resetting ??= (async () => {
      info(`reset account (${reason})`)
      await starting
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer)
        retryTimer = undefined
      }
      const current = runtime
      stopRuntime()
      if (current !== undefined) await Promise.resolve(current.close()).catch(() => {})
      await removeAccounts()
      await storeReady
      await store.resetAfterAccount()
      await start()
      return describe()
    })().finally(() => { resetting = undefined })
    return resetting
  }

  /**
   * Delete the accounts directory, retrying while the stopped server's
   * process still holds its files open (Windows keeps them a moment longer).
   */
  async function removeAccounts() {
    const dir = accountsDir()
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      try {
        await rm(dir, { recursive: true, force: true })
        return
      } catch (error) {
        if (attempt === 10) throw error
        await new Promise((resolve) => { setTimeout(resolve, 300) })
      }
    }
  }

  /** Cleanups run one at a time; a second click waits for the first. */
  let cleaning
  /** Smallest data directory an automatic cleanup bothers with. */
  const AUTO_CLEANUP_MIN_BYTES = 5 * 1024 * 1024
  /** Automatic cleanups run at most once a day. */
  const AUTO_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000
  /** Where the time of the last cleanup is remembered. */
  const cleanupStampPath = () => join(dataDir(), 'cleanup.json')

  /** @returns the configured retention used by every cleanup. */
  function cleanupOptions() {
    const keepMessages = Number(setting('cleanupKeepMessages', 50))
    const keepUpdates = Number(setting('cleanupKeepUpdates', 3))
    return {
      keepMessages: Number.isFinite(keepMessages) && keepMessages >= 1 ? Math.round(keepMessages) : 50,
      keepUpdates: Number.isFinite(keepUpdates) && keepUpdates >= 1 ? Math.round(keepUpdates) : 3,
    }
  }

  /** Remember that a cleanup finished, so the automatic one waits a day. */
  async function noteCleanup(at = Date.now()) {
    try {
      await writeFile(cleanupStampPath(), JSON.stringify({ at }) + '\n', { mode: 0o600 })
    } catch (error) {
      warn(`cleanup marker not written: ${messageOf(error)}`)
    }
  }

  /** @returns when the last cleanup finished, or undefined. */
  async function lastCleanup() {
    try {
      const parsed = JSON.parse(await readFile(cleanupStampPath(), 'utf8'))
      return Number.isFinite(parsed?.at) ? parsed.at : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Delete what the bot no longer needs and compact its database: old visible
   * messages, hidden mini-app snapshots, old `.xdc` instances, the trash and
   * account backups. The core stops briefly because the database cannot be
   * vacuumed while it is open, then starts again.
   * @param reason - what asked for the cleanup, for the log.
   * @returns storage before/after and what was removed.
   */
  function cleanupStorage(reason) {
    cleaning ??= (async () => {
      info(`cleanup storage (${reason})`)
      await starting
      const options = cleanupOptions()
      const before = await measureStorage(dataDir())
      const current = runtime
      // Ask the core to drop old visible messages from the IMAP server too.
      // Hidden snapshot mails and the trash are removed offline by pruneStorage.
      let deletable = []
      try {
        deletable = await listPrunableMessageIds(dataDir(), { keepMessages: options.keepMessages })
      } catch (error) {
        warn(`cleanup: cannot list old messages: ${messageOf(error)}`)
      }
      if (current !== undefined && deletable.length > 0) {
        for (let index = 0; index < deletable.length; index += 200) {
          try {
            await current.dc.rpc.deleteMessages(current.accountId, deletable.slice(index, index + 200))
          } catch (error) {
            warn(`cleanup: server delete skipped: ${messageOf(error)}`)
            break
          }
        }
        // Give the core a moment to queue the IMAP deletions before stopping it.
        await new Promise((resolve) => { const timer = setTimeout(resolve, 500); timer.unref?.() })
      }
      stopRuntime()
      if (current !== undefined) await Promise.resolve(current.close()).catch(() => {})
      // Windows keeps the files locked for a moment after the process exits.
      await new Promise((resolve) => setTimeout(resolve, 300))
      let result
      try {
        const pruned = await pruneStorage(dataDir(), options)
        const backups = await removeAccountBackups(dataDir())
        result = { ...pruned, backupsRemoved: backups }
      } finally {
        await start()
      }
      const after = await measureStorage(dataDir())
      await noteCleanup()
      return { before, after, ...result }
    })().finally(() => { cleaning = undefined })
    return cleaning
  }

  /**
   * Run the cleanup automatically when it is enabled, a day has passed since
   * the last one and the data directory is above the small threshold.
   * @param reason - what triggered the check, for the log.
   * @returns whether a cleanup ran.
   */
  async function autoCleanupIfNeeded(reason) {
    if (setting('autoCleanup', true) !== true) return false
    const last = await lastCleanup()
    if (last !== undefined && Date.now() - last < AUTO_CLEANUP_INTERVAL_MS) return false
    const measured = await measureStorage(dataDir()).catch(() => undefined)
    if (measured === undefined || measured.totalBytes < AUTO_CLEANUP_MIN_BYTES) return false
    info(`auto cleanup (${reason}): ${(measured.totalBytes / 1048576).toFixed(1)} MB`)
    await cleanupStorage(`auto: ${reason}`)
    return true
  }

  // Requests from the `dsh-deltachat` command.
  const spool = createSpool({
    ready: () => runtime !== undefined,
    onError: (error) => reportError('spool', error),
    handle: async (request) => {
      if (request.op === 'send') return sendToChat(request)
      if (request.op === 'invite') return invite()
      if (request.op === 'join') return joinInvite(String(request.link ?? ''))
      if (request.op === 'status') return describe()
      if (request.op === 'chats') return listChats()
      if (request.op === 'allow') return allowUser(request.fingerprint, request.name)
      if (request.op === 'reset-account') return resetAccount('command line')
      if (request.op === 'webxdc-push') {
        const chatId = Number(request.chat)
        const msgId = Number(request.msg)
        if (!Number.isSafeInteger(chatId) || chatId <= 0 || !Number.isSafeInteger(msgId) || msgId <= 0) {
          throw new Error('webxdc-push 需要 --chat <聊天id> --msg <实例消息id>。')
        }
        // Register the instance (the bot's own .xdc never passes IncomingMsg)
        // and push a state snapshot into it right away.
        await webxdc?.onInstance({ chatId, id: msgId })
        return { chatId, msgId, registered: webxdc !== undefined }
      }
      throw new Error(`unknown request ${request.op}`)
    },
  })

  /** What commands may use. */
  const bridge = {
    ctx,
    setting,
    allowedList,
    store: () => store,
    runtime: requireRuntime,
    chatState,
    currentTurn,
    ensureAgent,
    reactions,
    helpers,
    notice: reply,
    sendText,
    modelCatalog,
    prompts,
    describe,
    invite,
    restart: (reason) => fireAndForget('restart', () => restart(reason)),
    applyTitle,
    info,
    warn,
    signal: lifetime.signal,
  }

  webxdc = createWebxdc({
    ctx,
    getStore: () => store,
    storeReady,
    requireRuntime,
    bridge,
    describe,
    getBusyMessages: () => setting('busyMessages', 'steer'),
    dispatchText: dispatchAppText,
    dispatchUpload: dispatchAppUpload,
    switchSession: switchAppSession,
    newSession: startAppSession,
    addWorkspace: addAppWorkspace,
    adminSession,
    setContext,
    info,
    warn,
    reportError,
    messageOf,
  })

  /** Push a fresh session picker to every chat showing the mini-app. */
  function scheduleSessionListRefresh() {
    for (const chatId of Object.keys(store?.data?.chats ?? {})) webxdc?.schedulePush(Number(chatId))
  }

  // The registry has no single "list changed" event. Archive/unarchive and
  // session visibility changes cover the desktop actions that move rows; a
  // title event can rename a session that is not bound to any chat. Opening
  // the drawer also sends a hello so the list is never trusted forever.
  ctx.on('workspace/session-archived', () => { scheduleSessionListRefresh() }, { global: true })
  ctx.on('workspace/session-unarchiving', () => { scheduleSessionListRefresh() }, { global: true })
  ctx.on('api-session/added', () => { scheduleSessionListRefresh() }, { global: true })
  ctx.on('api-session/removed', () => { scheduleSessionListRefresh() }, { global: true })

  ctx.on('session/event', (session, event) => {
    try {
      turns.onSessionEvent(session, event)
    } catch (error) {
      reportError('session-event', error)
    }
    try {
      webxdc?.onSessionEvent?.(session, event)
    } catch (error) {
      reportError('webxdc session-event', error)
    }
    // Titles change after the title service folded this event.
    if (event?.type === 'session/title') scheduleSessionListRefresh()
    const boundChats = store?.chatsOfSession(session?.id) ?? []
    if (boundChats.length === 0) return
    for (const chatId of boundChats) webxdc?.onBoundSessionEvent(chatId, event)
    if (event?.type === 'session/title' && event.data?.source?.kind !== 'user') fireAndForget('title', () => applyTitle(session.id))
    else if (event?.type === 'request/header') fireAndForget('title', () => startTitle(session.id))
  }, { global: true })

  ctx.on('subagent/start', (info) => fireAndForget('helpers', () => helpers.onStart(info)), { global: true })
  ctx.on('subagent/end', (info) => fireAndForget('helpers', () => helpers.onEnd(info)), { global: true })

  ctx.on('settings/document-updated', (namespace) => {
    if (namespace === name) fireAndForget('settings', () => applySettings())
  })

  // The manual account's credentials arrive after the mode was chosen; the
  // bot waits in `needs-setup` until they do.
  ctx.on('credentials/reference-updated', () => {
    if (status.state === 'needs-setup') fireAndForget('credentials', () => applySettings())
  })

  // --------------------------------------------------------------- HTTP API
  // The settings page reads status and posts an account reset over these
  // routes; the command line uses the spool instead. Only loopback clients
  // reach them, and the state change additionally requires the page's own
  // origin, so another site in the browser cannot reset the account.
  // `inject` defers registration until the webserver exists: at boot this row
  // can apply before the webserver row activates.
  ctx.inject(['webServer'], () => {
    const webServer = ctx.get('webServer')
    if (webServer === undefined) return
    ctx.effect(() => {
      const offStatus = webServer.register({ kind: 'exact', path: STATUS_ROUTE, resource: statusResource })
      const offReset = webServer.register({ kind: 'exact', path: RESET_ROUTE, handler: (req, res) => resetHandler(webServer, req, res) })
      const offRelays = webServer.register({ kind: 'exact', path: RELAYS_ROUTE, resource: (request) => relaysResource(webServer, request) })
      const offStorage = webServer.register({ kind: 'exact', path: STORAGE_ROUTE, resource: (request) => storageResource(webServer, request) })
      return () => {
        offStatus()
        offReset()
        offRelays()
        offStorage()
      }
    }, 'dsh-deltachat-bot: http')
  })

  /** @returns one JSON response. */
  function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })
  }

  /** @returns whether a Host header (or none, for an in-process read) names this machine. */
  function loopbackHost(host) {
    if (typeof host !== 'string' || host.length === 0) return true
    const label = host.replace(/:\d+$/u, '').replace(/^\[|\]$/gu, '').toLowerCase()
    return label === 'localhost' || label === '::1' || label.startsWith('127.')
  }

  /** Status for the settings page: bot facts, mode and invite link with QR. */
  async function statusResource(request) {
    if (!loopbackHost(request.headers.get('host'))) return jsonResponse({ error: 'forbidden' }, 403)
    try {
      const facts = await describe()
      const inviteInfo = facts.running ? await invite().catch(() => undefined) : undefined
      const qr = typeof inviteInfo?.svg === 'string' && inviteInfo.svg.includes('<svg') ? inviteInfo.svg : undefined
      return jsonResponse({
        ...facts,
        accountMode: setting('accountMode', 'relay'),
        setupDone: setting('setupDone', false),
        ...(typeof inviteInfo?.link === 'string' ? { invite: inviteInfo.link } : {}),
        ...(qr === undefined ? {} : { qr }),
      })
    } catch (error) {
      return jsonResponse({ error: messageOf(error) }, 500)
    }
  }

  /** Whether a writable settings request came from this origin on loopback. */
  function trustedSettingsRequest(webServer, headers) {
    const host = typeof headers?.get === 'function' ? headers.get('host') : headers?.host
    if (!loopbackHost(host)) return false
    try {
      const origin = typeof headers?.get === 'function' ? headers.get('origin') : headers?.origin
      const page = new URL(String(origin ?? ''))
      const own = new URL(webServer.getOrigin())
      return page.port === own.port && page.protocol === own.protocol && loopbackHost(page.hostname)
    } catch {
      return false
    }
  }

  /** @returns the domain part of a transport address. */
  function relayDomainOf(address) {
    const text = String(address ?? '').trim().toLowerCase()
    const at = text.lastIndexOf('@')
    return at >= 0 ? text.slice(at + 1) : text
  }

  /** @returns a normalized relay domain, or undefined when it is not a host name. */
  function relayDomainOfInput(value) {
    const domain = String(value ?? '').trim().toLowerCase()
    if (domain.length === 0 || domain.length > 253) return undefined
    return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(domain)
      ? domain
      : undefined
  }

  /**
   * The settings page's relay editor: add a chatmail transport to the running
   * profile or remove one. The core refuses to remove the last transport; the
   * explicit count check also returns a useful error before calling it.
   */
  async function relaysResource(webServer, request) {
    if (request.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405)
    if (!trustedSettingsRequest(webServer, request.headers)) return jsonResponse({ error: 'forbidden' }, 403)
    let body
    try {
      body = await request.json()
    } catch {
      return jsonResponse({ error: 'invalid JSON' }, 400)
    }
    if (body === null || typeof body !== 'object') return jsonResponse({ error: 'invalid relay request' }, 400)
    if (runtime === undefined) return jsonResponse({ error: '机器人未运行' }, 409)
    try {
      const { dc, accountId } = runtime
      const listed = await dc.rpc.listTransports(accountId)
      const addresses = (Array.isArray(listed) ? listed : [])
        .map((transport) => String(transport?.addr ?? ''))
        .filter((address) => address.length > 0)
      if (body.op === 'add') {
        const domain = relayDomainOfInput(body.relay)
        if (domain === undefined) {
          return jsonResponse({ error: '请输入中继域名，例如 cm.project26.cc。' }, 400)
        }
        if (!addresses.some((address) => relayDomainOf(address) === domain)) {
          await dc.rpc.addTransportFromQr(accountId, `dcaccount:${domain}`)
        }
      } else if (body.op === 'remove') {
        const address = String(body.addr ?? '').trim()
        if (addresses.length <= 1) return jsonResponse({ error: '最后一个中继不能删除。' }, 400)
        if (!addresses.includes(address)) return jsonResponse({ error: '没有这个中继。' }, 404)
        await dc.rpc.deleteTransport(accountId, address)
      } else {
        return jsonResponse({ error: '未知中继操作。' }, 400)
      }
      const after = await dc.rpc.listTransports(accountId)
      return jsonResponse({
        ok: true,
        relays: (Array.isArray(after) ? after : [])
          .map((transport) => String(transport?.addr ?? ''))
          .filter((address) => address.length > 0),
      })
    } catch (error) {
      return jsonResponse({ error: messageOf(error) }, 500)
    }
  }

  /** The settings page's account reset: same operation as the command line. */
  async function resetHandler(webServer, req, res) {
    if (!trustedSettingsRequest(webServer, req.headers)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'forbidden' }))
      return
    }
    try {
      const facts = await resetAccount('settings page')
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: true, ...facts }))
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: messageOf(error) }))
    }
  }

  /**
   * The settings page's storage card: GET measures the data directory, POST
   * runs the same cleanup as the manual procedure (old messages, snapshots,
   * trash, backups, VACUUM). A POST must come from the page's own origin.
   */
  async function storageResource(webServer, request) {
    if (!loopbackHost(request.headers.get('host'))) return jsonResponse({ error: 'forbidden' }, 403)
    if (request.method === 'GET') {
      try {
        return jsonResponse({ ok: true, ...(await measureStorage(dataDir())) })
      } catch (error) {
        return jsonResponse({ error: messageOf(error) }, 500)
      }
    }
    if (request.method !== 'POST') return jsonResponse({ error: 'method not allowed' }, 405)
    if (!trustedSettingsRequest(webServer, request.headers)) return jsonResponse({ error: 'forbidden' }, 403)
    try {
      return jsonResponse({ ok: true, ...(await cleanupStorage('settings page')) })
    } catch (error) {
      return jsonResponse({ ok: false, error: messageOf(error) }, 500)
    }
  }

  ctx.effect(() => {
    const runAutoCleanup = (reason) => autoCleanupIfNeeded(reason).catch((error) => {
      reportError('auto cleanup', error)
      return false
    })
    void storeReady.then(async () => {
      const cleaned = await runAutoCleanup('startup')
      if (!cleaned) await start()
      // Once an hour, check whether a day has passed and the data grew past
      // the threshold; only then does the automatic cleanup run.
      autoCleanupTimer = setInterval(() => {
        if (!disposed) void runAutoCleanup('daily')
      }, 60 * 60 * 1000)
      autoCleanupTimer.unref?.()
    }).catch((error) => reportError('start', error))
    return () => {
      disposed = true
      lifetime.abort()
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      if (autoCleanupTimer !== undefined) clearInterval(autoCleanupTimer)
      prompts.cancelAll()
      helpers.dispose()
      uploadBatches.dispose()
      uploadChunks.dispose()
      stopRuntime()
    }
  }, 'dsh-deltachat-bot: runtime')
}

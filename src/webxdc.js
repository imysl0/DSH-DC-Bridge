/**
 * The webxdc side: the mini-app in a chat talks to this bot over webxdc
 * status updates — end-to-end encrypted Delta Chat messages — so the phone
 * gets a graphical surface over the same sessions the text chat drives.
 *
 * Protocol (payloads are JSON values):
 *   app → bot: `{ v: 1, id, type: 'hello' | 'send' | 'command', text?, name?, args? }`
 *   bot → app: one full state snapshot per push, `{ v: 1, type: 'state', seq, ... }`
 *   with `messages`, `workspaces` (session picker), `notices` (command output),
 *   `acked` (processed action ids), `session` and `status`.
 *
 * The snapshot is deliberately whole: the app replaces its view with the
 * newest one it has seen (`seq` guards ordering), which keeps the bot free of
 * per-client deltas and makes a lost update harmless. Actions are deduplicated
 * by their `id`, so the app may resend until its id shows up in `acked`.
 */
import { runCommand, COMMANDS } from './commands.js'
import { applyControl, controlFacts } from './controls.js'
import { archivedSessionsInWorkspace, listWorkspaces, sessionsInWorkspace, sessionTitle, workspaceDirectory } from './sessions.js'
import { clip, localImagePaths, stripLocalImageMarkdown } from './text.js'
import { formatMoney, usageSummary } from './usage.js'
import { voicePromptInfo } from './voice.js'
import { createRealtimeBridge } from './realtime.js'
import { compactTimelineView, runTimelineAction, shrinkTaskTimelineForSnapshot } from './timeline.js'
import { MAX_UPLOAD_BATCH_PARTS } from './upload-batch.js'
import { FILE_APP_MAX_BYTES, preferencesOf } from './delivery.js'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { basename, extname } from 'node:path'

/** Actions remembered for deduplication; older ids fall out first. */
const SEEN_LIMIT = 200
/** Notices and acked ids kept in a snapshot. */
const NOTICE_LIMIT = 10
const ACK_LIMIT = Math.max(30, MAX_UPLOAD_BATCH_PARTS)
/** Mini-app instance switches kept per chat for the status sheet. */
const INSTANCE_LOG_LIMIT = 6
/** Most messages one snapshot carries, and the JSON size it may reach. */
const MESSAGE_LIMIT = 40
const SNAPSHOT_MAX_BYTES = 90_000
/** Raw bytes per download update (base64 adds one third, still under 90 KB). */
const FILE_CHUNK_RAW_BYTES = 64 * 1024
/** Coalescing of pushes: wait for quiet, but never storm the chat. */
const PUSH_QUIET_MS = 1_000
const PUSH_MIN_GAP_MS = 4_000
/** Durable fallback for progress events while no realtime peer is listening. */
const PUSH_PROGRESS_FALLBACK_MS = 20_000
/** Realtime progress snapshots coalesce bursts and never flood the lane. */
const REALTIME_SNAPSHOT_QUIET_MS = 450
const REALTIME_SNAPSHOT_MIN_GAP_MS = 1_500
/** Realtime frames are limited to 128000 bytes; leave room for the envelope. */
const REALTIME_SNAPSHOT_MAX_BYTES = 118_000
/**
 * Session events that change durable content and deserve a stored snapshot.
 * Everything else (assistant steps, tools, plans, todos, stats) is progress:
 * it goes out over realtime when a peer is connected, and is coalesced on the
 * stored lane otherwise, so a long turn no longer writes a snapshot each time.
 */
const KEY_SESSION_EVENTS = new Set([
  'turn/start', 'turn/end', 'user/message', 'session/title', 'deliverables/presented', 'system/message',
])
/** Status facts older than this are refetched. */
const STATUS_TTL_MS = 10_000
/** The bot's sender line at the start of a Delta Chat prompt, e.g. `[世林 的消息(10, 33)]`. */
const SENDER_LINE = /^\[[^\n]*的消息(?:\([\d, ]+\))?\]\n/u
/** Display names of DSH's shipped agent presets (the client locales' Chinese copy). */
const PRESET_NAMES = { standard: '标准模式', chat: '聊天模式', ptc: 'PTC 模式', minimal: '极简模式', cordis: '创造模式' }
/** Avatars travel inside every snapshot, so only modest originals are attached. */
const AVATAR_MAX_BYTES = 30_000
const AVATAR_CACHE_LIMIT = 20
/** file path → `{ mtimeMs, size, dataUrl }` for the Delta Chat profile picture. */
const avatarCache = new Map()
/** Tiny, on-demand thumbnails keep the whole-state snapshot inside its budget. */
const IMAGE_THUMB_MAX_CHARS = 30_000
const IMAGE_THUMB_COUNT = 4
const IMAGE_THUMB_TARGET = { width: 320, height: 320, maxImageBytes: 12_000, imageTargetBytes: 9_000 }
/** attachment id → `{ dataUrl, width, height, mime }`; capped by insertion order. */
const imageThumbCache = new Map()
/** attachment id → the durable ref used for an on-demand full-size image request. */
const imageRefs = new Map()
/** chat id → image ids present in that chat's latest snapshot. */
const chatImageIds = new Map()
/** path+mtime+size → the ImageAttachmentRef saved for a Markdown-local image. */
const localImageRefCache = new Map()
const LOCAL_IMAGE_CACHE_LIMIT = 80
const LOCAL_IMAGE_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

/**
 * Serialize one state update for the core's strict JSON parser. Text that
 * came from a sliced string or an upstream message can still contain a lone
 * UTF-16 surrogate; JSON.stringify would write it as `\ud83d`, which JS
 * accepts but the core rejects for the whole update.
 * @param snapshot - state snapshot payload.
 * @returns the `StatusUpdateItem` JSON string.
 */
export function snapshotJson(snapshot) {
  return JSON.stringify({ payload: snapshot }, (_key, value) =>
    typeof value === 'string' ? value.toWellFormed() : value)
}

/** @returns the image type of a few common avatar formats, or undefined. */
function avatarMime(data) {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png'
  if (data.length >= 6 && /^GIF8[79]a$/u.test(data.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return undefined
}

/**
 * Read a Delta Chat profile image as a data URL, keeping it small enough for
 * the snapshot budget. A missing, unreadable or oversized file is just no
 * avatar: the mini-app then shows the name's initial instead.
 * @param {string | null | undefined} image - the RPC profileImage path.
 * @returns {Promise<string | undefined>} a data:image/... URL or undefined.
 */
async function avatarDataUrl(image) {
  if (typeof image !== 'string' || image.length === 0) return undefined
  let path = image
  if (/^file:\/\//iu.test(path)) {
    try { path = fileURLToPath(path) } catch { return undefined }
  }
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size === 0 || info.size > AVATAR_MAX_BYTES) {
      avatarCache.delete(path)
      return undefined
    }
    const cached = avatarCache.get(path)
    if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.dataUrl
    const data = await readFile(path)
    const mime = avatarMime(data)
    if (mime === undefined) return undefined
    const dataUrl = `data:${mime};base64,${data.toString('base64')}`
    avatarCache.set(path, { mtimeMs: info.mtimeMs, size: info.size, dataUrl })
    if (avatarCache.size > AVATAR_CACHE_LIMIT) avatarCache.delete(avatarCache.keys().next().value)
    return dataUrl
  } catch {
    avatarCache.delete(path)
    return undefined
  }
}

/**
 * The person on the other side of the chat: name for a fallback initial and,
 * in a 1:1 chat, their Delta Chat profile picture. Group messages do not carry
 * a per-message sender in the snapshot yet, so groups keep the initial only.
 * @returns {Promise<{ name: string, avatar?: string } | undefined>}
 */
async function chatUser(requireRuntime, chatId, record) {
  let chatInfo
  try {
    const { dc, accountId } = requireRuntime()
    chatInfo = await dc.rpc.getBasicChatInfo(accountId, chatId)
  } catch {
    return undefined
  }
  if (chatInfo === null || typeof chatInfo !== 'object') return undefined
  const name = String(record?.person || chatInfo.name || '').trim()
  const user = { name }
  if (chatInfo.chatType === 'Single') {
    const avatar = await avatarDataUrl(chatInfo.profileImage)
    if (avatar !== undefined) user.avatar = avatar
  }
  return user
}

/** @returns `{ id, name }` for an agent preset id, using the DSH roster's name when it has one. */
function presetInfo(id, roster = []) {
  if (typeof id !== 'string' || id.length === 0) return undefined
  return { id, name: roster.find((row) => row.id === id)?.name ?? PRESET_NAMES[id] ?? id }
}

/** @returns the session's agent preset `{ id, name }`, or undefined. */
function presetOf(agent, roster) {
  return presetInfo(agent?.session?.header?.agentPreset, roster)
}

/** @returns the agent presets a new session can pick: `[{ id, name, description?, isDefault? }]`. */
async function presetRoster(ctx) {
  try {
    const service = ctx.get('agentPresets')
    if (service === undefined) return []
    const listed = typeof service.remoteExportList === 'function'
      ? await service.remoteExportList()
      : await service.list?.()
    const rows = Array.isArray(listed?.presets) ? listed.presets : Array.isArray(listed) ? listed : []
    return rows
      .filter((row) => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.broken === undefined)
      .map((row) => ({
        id: row.id,
        name: row.name ?? PRESET_NAMES[row.id] ?? row.id,
        ...(typeof row.description === 'string' ? { description: row.description } : {}),
        ...(row.isDefault === true ? { isDefault: true } : {}),
      }))
  } catch {
    return []
  }
}

/** @returns a relative age such as "3 分钟前". */
function age(timestamp) {
  if (typeof timestamp !== 'number' || timestamp <= 0) return ''
  const minutes = Math.round((Date.now() - timestamp) / 60_000)
  if (minutes < 60) return `${Math.max(0, minutes)} 分钟前`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

/** @returns the plain text of a message content array. */
function contentText(content) {
  if (!Array.isArray(content)) return ''
  return content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n').trim()
}

/** Image attachment references in one message content array. */
function contentImages(content) {
  if (!Array.isArray(content)) return []
  return content
    .filter((block) => block?.type === 'image' && block.attachment && typeof block.attachment.attachmentId === 'string')
    .map((block) => block.attachment)
}

/**
 * Remove the prompt-side `[Picture …]` labels from a displayed user bubble;
 * the picture itself is already shown from the message images.
 * @param text - prompt text.
 * @returns visible text without attachment labels.
 */
function stripPicturePrompts(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => !/^\[Picture(?: \d+\/\d+)? ".*"(?:, saved at .+| from the DSH mini-app)\]\s*$/u.test(line))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/** Read one small display thumbnail from DSH's attachment service. */
async function imageThumb(ctx, ref) {
  const id = String(ref?.attachmentId ?? '')
  if (id.length === 0) return undefined
  imageRefs.set(id, ref)
  if (imageRefs.size > 200) imageRefs.delete(imageRefs.keys().next().value)
  const cached = imageThumbCache.get(id)
  if (cached !== undefined) return cached
  try {
    const attachments = ctx.get('attachments')
    if (attachments === undefined || typeof attachments.readImageRequest !== 'function') return undefined
    const small = await attachments.readImageRequest(ref, IMAGE_THUMB_TARGET)
    const mediaType = small?.mediaType === 'image/webp' ? 'image/webp' : small?.mediaType === 'image/png' ? 'image/png' : 'image/jpeg'
    const dataUrl = `data:${mediaType};base64,${Buffer.from(small.data).toString('base64')}`
    const value = { dataUrl, width: small.width ?? ref.width, height: small.height ?? ref.height, mime: mediaType }
    imageThumbCache.set(id, value)
    while (imageThumbCache.size > 40) imageThumbCache.delete(imageThumbCache.keys().next().value)
    return value
  } catch {
    return undefined
  }
}

/**
 * Import a local image referenced by assistant Markdown into DSH's immutable
 * attachment store so the mini-app can show a thumbnail and fetch it at full
 * size later. The cache is keyed by path, mtime and size.
 * @param ctx - Host plugin context.
 * @param path - absolute local image path.
 * @returns ImageAttachmentRef or undefined.
 */
async function localImageRef(ctx, path) {
  const mediaType = LOCAL_IMAGE_TYPES.get(extname(path).toLowerCase())
  if (mediaType === undefined) return undefined
  let info
  try {
    info = await stat(path)
  } catch {
    return undefined
  }
  if (!info.isFile()) return undefined
  const key = `${path}\u0000${info.mtimeMs}\u0000${info.size}`
  if (localImageRefCache.has(key)) return localImageRefCache.get(key)
  try {
    const attachments = ctx.get('attachments')
    if (attachments === undefined || typeof attachments.saveImage !== 'function') return undefined
    const data = await readFile(path)
    const ref = await attachments.saveImage({ data, mediaType, name: basename(path) })
    localImageRefCache.set(key, ref)
    while (localImageRefCache.size > LOCAL_IMAGE_CACHE_LIMIT) {
      localImageRefCache.delete(localImageRefCache.keys().next().value)
    }
    return ref
  } catch {
    return undefined
  }
}

/** Copy a localized DSH label to plain text without dragging its shape to the app. */
function localizedText(value) {
  if (typeof value === 'string') return value
  if (value === null || typeof value !== 'object') return ''
  return value.zh ?? value['zh-CN'] ?? value.en ?? Object.values(value).find((entry) => typeof entry === 'string') ?? ''
}

/** Current plan/goal/todo/turn-outline/Timeline and usage facts, all optional when a service is absent. */
function liveSessionSignals(ctx, agent) {
  const result = { todos: [], timeline: [], taskTimeline: null, plan: null, goal: null, contextPressure: null, contextBreakdown: null, tokenUsage: null, tokenCost: null }
  if (agent === undefined) return result
  try {
    const planMode = ctx.get('planMode')
    const view = planMode?.get?.(agent)
    if (view !== undefined) result.plan = { active: view.active === true, ...(view.pending === true ? { pending: true } : {}) }
  } catch { /* a missing or failed service leaves the feature off */ }
  try {
    const goals = ctx.get('goals')
    const view = goals?.get?.(agent)
    if (view !== undefined && typeof view.objective === 'string') {
      const goal = { objective: clip(view.objective, 1_000) }
      for (const key of ['phase', 'activation']) if (typeof view[key] === 'string') goal[key] = view[key]
      for (const key of ['roundsStarted', 'maxGoalRounds']) if (typeof view[key] === 'number') goal[key] = view[key]
      result.goal = goal
    }
  } catch { /* same */ }
  try {
    const projections = ctx.get('sessionProjections')
    const snapshot = projections?.getProjections?.(agent.session, [
      'todos', 'turnOutline', 'timeline', 'sessionStats', 'plan', 'contextPressure', 'contextBreakdown', 'tokenUsage', 'tokenCost',
    ])
    const values = snapshot?.values ?? {}
    if (result.plan === null && values.plan !== null && typeof values.plan === 'object' && typeof values.plan.active === 'boolean') {
      result.plan = { active: values.plan.active, ...(values.plan.pending === true ? { pending: true } : {}) }
    }
    if (Array.isArray(values.todos)) {
      result.todos = values.todos
        .filter((item) => item !== null && typeof item === 'object' && typeof item.content === 'string')
        .slice(-80)
        .map((item) => ({
          content: clip(item.content, 400),
          status: ['pending', 'in_progress', 'completed'].includes(item.status) ? item.status : 'pending',
        }))
    }
    const outline = Array.isArray(values.turnOutline)
      ? values.turnOutline
      : Array.isArray(values.turnOutline?.turns) ? values.turnOutline.turns : []
    result.timeline = outline.slice(-30).map((entry) => ({
      turn: entry.turn,
      seq: entry.seq,
      prompt: clip(entry.prompt ?? '', 120),
      response: clip(entry.response ?? '', 260),
    }))
    if (values.timeline !== null && typeof values.timeline === 'object') {
      result.taskTimeline = compactTimelineView(values.timeline) ?? null
    }
    const numberField = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
    if (values.sessionStats !== null && typeof values.sessionStats === 'object') {
      const stats = {}
      for (const key of ['turns', 'steps', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens']) {
        const value = numberField(values.sessionStats[key])
        if (value !== undefined) stats[key] = value
      }
      if (Object.keys(stats).length > 0) result.stats = stats
    }
    if (values.contextPressure !== null && typeof values.contextPressure === 'object') {
      const pressure = {}
      for (const key of ['pressureTokens', 'projectedTokens', 'contextWindow']) {
        const value = numberField(values.contextPressure[key])
        if (value !== undefined) pressure[key] = value
      }
      if (Object.keys(pressure).length > 0) result.contextPressure = pressure
    }
    if (values.contextBreakdown !== null && typeof values.contextBreakdown === 'object') {
      const breakdown = {}
      for (const key of ['systemTokens', 'toolsTokens', 'messageTokens']) {
        const value = numberField(values.contextBreakdown[key])
        if (value !== undefined) breakdown[key] = value
      }
      if (Object.keys(breakdown).length > 0) result.contextBreakdown = breakdown
    }
    if (values.tokenUsage !== null && typeof values.tokenUsage === 'object') {
      const usage = {}
      for (const key of ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
        const value = numberField(values.tokenUsage[key])
        if (value !== undefined) usage[key] = value
      }
      if (Object.keys(usage).length > 0) result.tokenUsage = usage
    }
    if (values.tokenCost !== null && typeof values.tokenCost === 'object') {
      const amount = numberField(values.tokenCost.amount)
      if (amount !== undefined && amount > 0) {
        const currency = values.tokenCost.currency === 'USD' ? 'USD' : 'CNY'
        result.tokenCost = { amount, currency, text: formatMoney(amount, currency) }
      }
    }
  } catch { /* projections are optional */ }
  if (result.taskTimeline === null && ctx.get('timeline') !== undefined) {
    // The Timeline plugin can be enabled before its first task tree exists.
    result.taskTimeline = { active: true, trees: [], reports: [], annotations: [] }
  }
  return result
}

/** Plugin list shown on demand from the mini-app; omitted when the panel is closed. */
async function pluginBundleView(pluginManager) {
  const bundles = await pluginManager.listBundles()
  return (Array.isArray(bundles) ? bundles : []).map((bundle) => ({
    name: String(bundle.name ?? ''),
    title: localizedText(bundle.meta?.title) || String(bundle.name ?? ''),
    description: clip(localizedText(bundle.meta?.description), 180),
    version: typeof bundle.version === 'string' ? bundle.version : '',
    installed: bundle.installed === true,
    enabled: bundle.enabled === true,
    official: bundle.official === true,
    spec: typeof bundle.installTarget?.spec === 'string' ? bundle.installTarget.spec : null,
    removable: bundle.removable === true,
    protected: bundle.name === 'dsh-deltachat',
    ...(bundle.readOnlyReason === undefined ? {} : { readOnlyReason: bundle.readOnlyReason }),
  })).filter((bundle) => bundle.name.length > 0).slice(0, 120)
}

/**
 * Create the webxdc bridge.
 * @param deps - `{ ctx, getStore, storeReady, requireRuntime, bridge, describe,
 *   dispatchText, info, warn, reportError, messageOf, quietMs, minGapMs }`;
 *   `bridge` is the command bridge (its `notice` is wrapped so command output
 *   reaches the app as well), `dispatchText` hands an app message to the
 *   chat's session, `describe` supplies the status facts; `quietMs` and
 *   `minGapMs` tune the push coalescing (tests pass small values).
 * @returns `{ start, stop, onInstance, schedulePush, pushNow }`.
 */
export function createWebxdc({ ctx, getStore, storeReady, requireRuntime, bridge, describe, getBusyMessages = () => 'steer', dispatchText, dispatchUpload, switchSession, newSession, addWorkspace, adminSession, setContext, info, warn, reportError, messageOf, quietMs = PUSH_QUIET_MS, minGapMs = PUSH_MIN_GAP_MS, realtimeIntervalMs, progressFallbackMs = PUSH_PROGRESS_FALLBACK_MS, realtimeQuietMs = REALTIME_SNAPSHOT_QUIET_MS, realtimeMinGapMs = REALTIME_SNAPSHOT_MIN_GAP_MS }) {
  /** chat id → instance message id, restored from the store at start. */
  const instances = new Map()
  /** Action ids already executed, in arrival order. */
  const seen = new Set()
    /** chat id → pending push timer. */
    const timers = new Map()
    /** chat id → pending realtime progress timer. */
    const realtimeTimers = new Map()
    /** chat id → last realtime progress snapshot. */
    const lastRealtimePush = new Map()
    /** chat id → last durable fallback snapshot for progress events. */
    const lastProgressPush = new Map()
  /** chat id → timestamp of the last pushed state. */
  const lastPush = new Map()
  /** chat id → on-demand plugin panel (`{ busy?, error?, bundles }`). */
  const pluginViews = new Map()
  /** chat id → command output waiting for the next snapshot. */
  const notices = new Map()
  /** chat id → session id the last snapshot showed; a change drops the old notices. */
  const snapshotSession = new Map()
  /** chat id → action ids the app is waiting to see acked. */
  const acked = new Map()
  /** chat id → recent action failures, so local upload bubbles can become retryable. */
  const actionErrors = new Map()
  /** Monotonic snapshot counter per push. */
  let seq = 0
  /**
   * Identifies this bot instance: `seq` restarts at 1 after a plugin reload,
   * and the app must notice that instead of discarding the new snapshots as
   * older than what it has already seen.
   */
  const epoch = Date.now()
  let started = false
  let statusCache = { at: 0, facts: undefined }

  /** The command bridge with `notice` also recorded for the app. */
  const appBridge = {
    ...bridge,
    notice(chatId, text) {
      note(chatId, text)
      return Promise.resolve([])
    },
  }

  /** Remember command output of a chat for the next snapshot. */
  function note(chatId, text, persist = false) {
    const cliped = clip(String(text ?? ''), 2_000)
    if (cliped.length === 0) return
    const ring = notices.get(chatId) ?? []
    const entry = { text: cliped, at: Date.now() }
    ring.push(entry)
    while (ring.length > NOTICE_LIMIT) ring.shift()
    notices.set(chatId, ring)
    if (persist) {
      const store = getStore()
      const sessionId = store?.chat(chatId)?.sessionId ?? null
      if (typeof store?.noteWebxdcNotice === 'function') {
        void store.noteWebxdcNotice(chatId, sessionId, entry).catch((error) => reportError('notice persist', error))
      }
    }
  }

  /** Remember an action id as processed. */
  function acknowledge(chatId, id) {
    const ring = acked.get(chatId) ?? []
    const previous = ring.indexOf(id)
    if (previous !== -1) ring.splice(previous, 1)
    ring.push(id)
    while (ring.length > ACK_LIMIT) ring.shift()
    acked.set(chatId, ring)
  }

  /** Remember why one action did not produce a message. */
  function failAction(chatId, id, message) {
    if (typeof id !== 'string' || id.length === 0) return
    const ring = actionErrors.get(chatId) ?? []
    const previous = ring.findIndex((item) => item?.id === id)
    if (previous !== -1) ring.splice(previous, 1)
    ring.push({ id, message: clip(String(message ?? '发送失败'), 500) })
    while (ring.length > ACK_LIMIT) ring.shift()
    actionErrors.set(chatId, ring)
  }

  /** @returns the chat an instance message belongs to, or undefined. */
  function chatOfInstance(msgId) {
    for (const [chatId, id] of instances) if (id === msgId) return chatId
    return undefined
  }

  /**
   * @returns the chat of an instance, discovering and registering the
   *   bot-sent app from its first event; undefined when the message is not a
   *   webxdc instance.
   */
  async function discoverInstance(msgId) {
    const known = chatOfInstance(msgId)
    if (known !== undefined) return known
    try {
      const runtime = requireRuntime()
      const instance = await runtime.dc.rpc.getMessage(runtime.accountId, msgId)
      if (instance?.viewType !== 'Webxdc') return undefined
      const chatId = Number(instance.chatId)
      if (!Number.isSafeInteger(chatId)) return undefined
      // An update can come from an app instance the chat no longer points at
      // (an older .xdc message still open somewhere). Follow the speaker, and
      // keep a record so a starved app is visible in the status sheet.
      adoptInstance(chatId, instance.id, instances.get(chatId))
      await getStore().noteWebxdcInstance(chatId, instance.id)
      return chatId
    } catch (error) {
      reportError('webxdc discover', error)
      return undefined
    }
  }

  const realtime = createRealtimeBridge({
    ctx,
    requireRuntime,
    resolveInstance: discoverInstance,
    instanceForChat: (chatId) => instances.get(chatId),
    sessionIdForChat: (chatId) => getStore()?.chat(chatId)?.sessionId,
    chatsForSession: (sessionId) => getStore()?.chatsOfSession(sessionId) ?? [],
    isEligibleChat: async (chatId) => {
      const runtime = requireRuntime()
      const chat = await runtime.dc.rpc.getBasicChatInfo(runtime.accountId, chatId)
      // A webxdc realtime channel reaches every open peer in the chat. The
      // reasoning view is only for the owner's one-to-one chat.
      return chat?.chatType === 'Single'
    },
    reportError,
    warn,
    streamIntervalMs: realtimeIntervalMs,
  })

  // ----------------------------------------------------------------- snapshot

  /**
   * @returns the recent messages of a session, oldest first; assistant
   *   messages carry compact usage facts and image thumbnails for the app.
   * @param sessionId - session id.
   * @param hideAssistant - leave assistant messages out (delivery 'chat').
   */
  async function sessionMessages(sessionId, hideAssistant = false) {
    if (typeof sessionId !== 'string') return []
    const collected = []
    const session = ctx.get('agents')?.get(sessionId)?.session
    let events = []
    try {
      const surface = await ctx.get('sessionQuery')?.readSurface(sessionId)
      events = surface?.events ?? []
    } catch {
      events = []
    }
    if (events.length === 0) {
      const session = ctx.get('agents')?.get(sessionId)?.session
      events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
    }
    for (const event of events) {
      if (event?.type === 'user/message') {
        // Only a real person's prompt is conversation. DSH also records context
        // injections (time-context, skill-catalog, runtime-context, ptc-mode,
        // subagent-settled, goal, ...) as user/message events — and copies the
        // bot sent into the chat (deltachat-post). None of them belong in the app.
        const source = event.data?.source
        if (source?.kind !== 'user') continue
        const text = contentText(event.data?.content)
        const images = contentImages(event.data?.content)
        if (text.length > 0 || images.length > 0) {
          // A mini-app prompt keeps its action id here, so the app can match
          // its optimistic bubble to this snapshot entry.
          const rpcId = typeof source?.rpcId === 'string' ? source.rpcId : ''
          const aid = /:xdc:([^:]+)$/u.exec(rpcId)?.[1]
          // Where the prompt came from, so the app can colour it: the
          // mini-app (deltachat:<chat>:xdc:<action>), the Delta Chat text
          // chat (deltachat:<chat>:<msg id>) or the Web UI (a bare uuid).
          const origin = rpcId.startsWith('deltachat:') ? (aid !== undefined ? 'app' : 'chat') : 'web'
          // The snapshot is for display: strip the sender line the bot puts in
          // front of a Delta Chat prompt (the model still receives it).
          let shown = origin === 'chat' ? text.replace(SENDER_LINE, '') : text
          if (images.length > 0) shown = stripPicturePrompts(shown)
          const voice = voicePromptInfo(shown)
          if (voice === undefined) {
            collected.push({ id: event.seq, role: 'user', text: shown, at: event.time, ...(images.length === 0 ? {} : { _images: images }), ...(aid === undefined ? {} : { aid }), ...(origin === undefined ? {} : { origin }) })
            continue
          }
          // A voice message is shown as a voice bubble: the prompt header is
          // not conversation text, and the transcript is the bubble body.
          const voiceFacts = { name: voice.name }
          if (voice.duration !== undefined) voiceFacts.duration = voice.duration
          if (voice.by !== undefined) voiceFacts.by = voice.by
          if (voice.problem !== undefined) voiceFacts.problem = voice.problem
          if (voice.detail !== undefined) voiceFacts.detail = voice.detail
          collected.push({
            id: event.seq,
            role: 'user',
            text: typeof voice.transcript === 'string' ? voice.transcript : '',
            at: event.time,
            voice: voiceFacts,
            ...(images.length === 0 ? {} : { _images: images }),
            ...(aid === undefined ? {} : { aid }),
            ...(origin === undefined ? {} : { origin }),
          })
        }
      } else if (event?.type === 'assistant/message') {
        if (hideAssistant) continue
        const message = event.data?.message ?? event.data
        let text = contentText(message?.content)
        const images = contentImages(message?.content)
        const localImages = localImagePaths(text)
        if (localImages.length > 0) {
          const refs = []
          for (const path of localImages) {
            const ref = await localImageRef(ctx, path)
            if (ref !== undefined) refs.push(ref)
          }
          if (refs.length > 0) {
            images.push(...refs)
            text = stripLocalImageMarkdown(text)
          }
        }
        if (text.length > 0 || images.length > 0) {
          const usage = usageSummary(ctx, session, event.data?.turn)
          collected.push({
            id: event.seq,
            role: 'assistant',
            text,
            at: event.time,
            ...(usage === undefined ? {} : { usage: usage.label }),
            ...(images.length === 0 ? {} : { _images: images }),
          })
        }
      }
    }
    // Attach only the most recent thumbnails. Normal images are far larger than
    // the whole-state snapshot; old messages keep their text and imageCount.
    const recent = collected.slice(-MESSAGE_LIMIT)
    let budget = IMAGE_THUMB_MAX_CHARS
    let count = 0
    for (let index = recent.length - 1; index >= 0; index--) {
      const entry = recent[index]
      const refs = entry._images
      delete entry._images
      if (!Array.isArray(refs) || refs.length === 0) continue
      entry.imageCount = refs.length
      const images = []
      for (const ref of refs) {
        if (count >= IMAGE_THUMB_COUNT || budget <= 0) break
        const thumb = await imageThumb(ctx, ref)
        if (thumb === undefined || thumb.dataUrl.length + 2 > budget) continue
        budget -= thumb.dataUrl.length
        count++
        images.unshift({
          id: String(ref.attachmentId ?? ''),
          data: thumb.dataUrl,
          w: thumb.width,
          h: thumb.height,
          ...(typeof ref.name === 'string' && ref.name.length > 0 ? { name: clip(ref.name, 80) } : {}),
        })
      }
      if (images.length > 0) entry.images = images
    }
    return recent
  }

  /** @returns the session picker: workspaces with their recent sessions. */
  async function sessionPicker(chatId, cwd) {
    const store = getStore()
    const deleted = store.data.deletedSessions ?? {}
    const registry = ctx.get('workspaceRegistry')
    const pinnedIds = Array.isArray(registry?.pinnedSessionIds) ? registry.pinnedSessionIds : []
    const workspaces = []
    for (const [index, workspace] of listWorkspaces(ctx).slice(0, 15).entries()) {
      // DSH 0.4 moved the directory into the workspace's default environment.
      const directory = workspaceDirectory(ctx, workspace) ?? ''
      const entry = {
        index: index + 1,
        title: workspace.title || String(directory).split(/[\\/]/u).pop() || directory,
        path: directory,
        current: directory === cwd,
        sessions: [],
        archived: [],
      }
      try {
        const records = (await sessionsInWorkspace(ctx, workspace, 15)).filter((record) => deleted[record.header.id] === undefined)
        for (const [position, record] of records.entries()) {
          const id = record.header.id
          const bound = store.chatsOfSession(id)
          entry.sessions.push({
            index: position + 1,
            id,
            title: await sessionTitle(ctx, id, record.header),
            age: age(record.header.createdAt),
            ...(bound.includes(chatId) ? { bound: 'self' } : bound.length > 0 ? { bound: 'other' } : {}),
            ...(pinnedIds.includes(id) ? { pinned: true } : {}),
          })
        }
        entry.sessions.sort((left, right) => {
          const leftPinned = left.pinned === true ? pinnedIds.indexOf(left.id) : pinnedIds.length
          const rightPinned = right.pinned === true ? pinnedIds.indexOf(right.id) : pinnedIds.length
          return leftPinned - rightPinned
        })
        const archivedRecords = (await archivedSessionsInWorkspace(ctx, workspace, 15)).filter((record) => deleted[record.header.id] === undefined)
        for (const record of archivedRecords) {
          entry.archived.push({
            id: record.header.id,
            title: await sessionTitle(ctx, record.header.id, record.header),
            age: age(record.header.createdAt),
          })
        }
      } catch {
        // A workspace without a readable session list still shows.
      }
      workspaces.push(entry)
    }
    return workspaces
  }

  /** @returns the status facts, fetched at most every {@link STATUS_TTL_MS}. */
  async function statusFacts() {
    if (statusCache.facts !== undefined && Date.now() - statusCache.at < STATUS_TTL_MS) return statusCache.facts
    let facts
    try {
      facts = await describe()
    } catch {
      facts = undefined
    }
    statusCache = { at: Date.now(), facts }
    return facts
  }

  /**
   * Build the full state snapshot of a chat.
   * @param chatId - chat id.
   * @param options - `{ limit, measure }`: size budget and how to measure the
   *   JSON. The stored lane counts characters (the core's limit); the realtime
   *   lane counts UTF-8 bytes (its frames are capped at 128000 bytes).
   * @returns the payload; throws when the runtime is gone.
   */
  async function buildSnapshot(chatId, { limit = SNAPSHOT_MAX_BYTES, measure = (text) => text.length } = {}) {
    await storeReady
    const store = getStore()
    const record = store.chat(chatId)
    const sessionId = typeof record?.sessionId === 'string' ? record.sessionId : undefined
    // Command output is about the session it was produced for ("now
    // continuing …"). After a switch those notices are stale: drop them.
    if (snapshotSession.has(chatId) && snapshotSession.get(chatId) !== sessionId) {
      notices.delete(chatId)
      if (typeof store.forgetWebxdcNotices === 'function') {
        void store.forgetWebxdcNotices(chatId).catch((error) => reportError('notice clear', error))
      }
    }
    snapshotSession.set(chatId, sessionId)
    const agent = sessionId === undefined ? undefined : ctx.get('agents')?.get(sessionId)
    const roster = await presetRoster(ctx)
    const pendingPreset = presetInfo(record?.preset, roster)
    const facts = await statusFacts()
    const user = await chatUser(requireRuntime, chatId, record)
    const asked = bridge.prompts?.pending?.(chatId, sessionId) ?? {}
    // Where the bot's outputs are shown. Answer, notification and file
    // channels are independent; old saved preferences only have `delivery`.
    const prefs = preferencesOf(store, chatId)
    const delivery = prefs.answer
    const themePref = store.webxdcPref?.(chatId)?.theme
    const theme = ['light', 'beige', 'dark'].includes(themePref) ? themePref : undefined
    const languagePref = store.webxdcPref?.(chatId)?.language
    const language = ['auto', 'zh', 'en'].includes(languagePref) ? languagePref : undefined
    const busyMessages = getBusyMessages() === 'queue' ? 'queue' : 'steer'
    const signals = liveSessionSignals(ctx, agent)
    const capabilities = {
      plugins: ctx.get('pluginManager') !== undefined,
      plan: signals.plan !== null || ctx.get('planMode') !== undefined || ctx.get('commands') !== undefined,
      compact: ctx.get('commands') !== undefined,
    }
    const pluginView = pluginViews.get(chatId)
    let controls
    try {
      controls = await controlFacts(bridge, chatId)
    } catch (error) {
      controls = undefined
      warn(`controls unavailable: ${messageOf(error)}`)
    }
    const snapshotMessages = await sessionMessages(sessionId, delivery === 'chat')
    const visibleImageIds = new Set()
    for (const message of snapshotMessages) {
      for (const image of message.images ?? []) {
        if (typeof image.id === 'string' && image.id.length > 0) visibleImageIds.add(image.id)
      }
    }
    chatImageIds.set(Number(chatId), visibleImageIds)
    const snapshot = {
      v: 1,
      type: 'state',
      seq: ++seq,
      epoch,
      chatId,
      ...(user === undefined ? {} : { user }),
      generatedAt: Date.now(),
      session: sessionId === undefined
        ? null
        : {
          id: sessionId,
          title: await sessionTitle(ctx, sessionId),
          cwd: record?.cwd ?? '',
          busy: agent !== undefined && agent.status !== undefined && agent.status !== 'idle',
          ...(presetOf(agent, roster) === undefined ? {} : { preset: presetOf(agent, roster) }),
        },
      messages: snapshotMessages,
      files: typeof store.filesForChat === 'function'
        ? store.filesForChat(chatId, sessionId).slice(-20).map((file) => ({
          id: file.id,
          name: file.name,
          size: file.size,
          at: file.at,
          tooLarge: file.tooLarge === true,
          downloadable: file.downloadable === true,
        }))
        : [],
      workspaces: await sessionPicker(chatId, record?.cwd),
      ...(controls === undefined ? {} : { controls }),
      context: { off: sessionId !== undefined && getStore().data.contexts?.[sessionId]?.off === true },
      plan: signals.plan,
      goal: signals.goal,
      todos: signals.todos,
      timeline: signals.timeline,
      taskTimeline: signals.taskTimeline,
      ...(signals.stats === undefined ? {} : { stats: signals.stats }),
      ...(signals.contextPressure === null ? {} : { contextPressure: signals.contextPressure }),
      ...(signals.contextBreakdown === null ? {} : { contextBreakdown: signals.contextBreakdown }),
      ...(signals.tokenUsage === null ? {} : { tokenUsage: signals.tokenUsage }),
      ...(signals.tokenCost === null ? {} : { tokenCost: signals.tokenCost }),
      capabilities,
      ...(pluginView === undefined ? {} : { plugins: pluginView }),
      presets: roster,
      ...(pendingPreset === undefined ? {} : { pendingPreset }),
      notices: (notices.get(chatId) ?? []).map((entry) => entry.text),
      noticeTimes: (notices.get(chatId) ?? []).map((entry) => entry.at),
    acked: acked.get(chatId) ?? [],
    ...(actionErrors.get(chatId)?.length > 0 ? { actionErrors: actionErrors.get(chatId) } : {}),
    miniApp: {
      id: instances.get(chatId) ?? null,
      switches: instanceLog.get(chatId) ?? [],
    },
    settings: {
        delivery,
        notifyDelivery: prefs.notify,
        fileDelivery: prefs.file,
        showProgress: prefs.progress,
        busyMessages,
        ...(theme === undefined ? {} : { theme }),
        ...(language === undefined ? {} : { language }),
      },
      status: {
        running: facts?.running === true,
        state: facts?.state ?? 'starting',
        primary: facts?.primary ?? null,
        connectivity: facts?.connectivity ?? 0,
        pending: asked.approvals ?? 0,
        question: asked.question === true,
        ...(typeof facts?.uptimeSeconds === 'number' ? { uptimeSeconds: facts.uptimeSeconds } : {}),
        ...(Array.isArray(facts?.relays) ? { relays: facts.relays } : {}),
        ...(typeof facts?.allowedUsers === 'number' ? { allowedUsers: facts.allowedUsers } : {}),
        ...(typeof facts?.chats === 'number' ? { chats: facts.chats } : {}),
      },
      // Pending question/approval details so the mini-app can render clickable
      // options instead of asking the reader to type a number.
      ...(asked.questionDetail === undefined && asked.approvalDetails === undefined ? {} : {
        prompt: {
          ...(asked.questionDetail === undefined ? {} : { question: asked.questionDetail }),
          ...(asked.approvalDetails === undefined ? {} : { approvals: asked.approvalDetails }),
        },
      }),
    }
    // The core wants a `StatusUpdateItem`: the snapshot is its `payload`.
    let json = snapshotJson(snapshot)
    // Timeline detail is less important than the conversation: shrink it before
    // shedding any messages. The final fallback removes the optional Timeline.
    while (measure(json) > limit && snapshot.taskTimeline) {
      if (!shrinkTaskTimelineForSnapshot(snapshot.taskTimeline)) {
        snapshot.taskTimeline = null
        json = snapshotJson(snapshot)
        break
      }
      json = snapshotJson(snapshot)
    }
    // Stay under the core's status-update size limit by shedding oldest messages.
    while (measure(json) > limit && snapshot.messages.length > 0) {
      snapshot.messages.splice(0, Math.max(1, Math.ceil(snapshot.messages.length / 4)))
      json = snapshotJson(snapshot)
    }
    while (measure(json) > limit && Array.isArray(snapshot.files) && snapshot.files.length > 0) {
      snapshot.files.splice(0, Math.max(1, Math.ceil(snapshot.files.length / 2)))
      json = snapshotJson(snapshot)
    }
    while (measure(json) > limit && Array.isArray(snapshot.plugins?.bundles) && snapshot.plugins.bundles.length > 0) {
      snapshot.plugins.bundles.splice(Math.floor(snapshot.plugins.bundles.length / 2))
      json = snapshotJson(snapshot)
    }
    return json
  }

  // -------------------------------------------------------------------- push

  /** Send the current state of a chat into its instance, if it has one. */
  async function push(chatId) {
    if (!started) return
    const msgId = instances.get(chatId)
    if (msgId === undefined) return
    let runtime
    try {
      runtime = requireRuntime()
    } catch {
      return
    }
    const previous = lastPush.get(chatId) ?? 0
    const wait = minGapMs - (Date.now() - previous)
    if (wait > 0) {
      scheduleAt(chatId, wait)
      return
    }
    lastPush.set(chatId, Date.now())
    try {
      const json = await buildSnapshot(chatId)
      await runtime.dc.rpc.sendWebxdcStatusUpdate(runtime.accountId, msgId, json, null)
    } catch (error) {
      reportError('webxdc push', error)
    }
  }

  /** (Re)arm the quiet-period timer of a chat. */
  function scheduleAt(chatId, delay) {
    const existing = timers.get(chatId)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      timers.delete(chatId)
      void push(chatId)
    }, Math.max(delay, quietMs))
    timer.unref?.()
    timers.set(chatId, timer)
  }

  /**
   * Ask for a state push soon: after a quiet period, never more often than
   * {@link PUSH_MIN_GAP_MS} apart.
   * @param chatId - chat id.
   */
  function schedulePush(chatId) {
    if (!started || instances.has(chatId) === false) return
    scheduleAt(chatId, quietMs)
  }

  /** Push now (used for the app's `hello`). */
  function pushNow(chatId) {
    if (!started) return
    const existing = timers.get(chatId)
    if (existing !== undefined) {
      clearTimeout(existing)
      timers.delete(chatId)
    }
    void push(chatId)
  }

  /**
   * Build and send an ephemeral progress snapshot over the realtime lane.
   * Nothing is stored; when the peer is gone or the frame is too large the
   * stored lane is scheduled instead.
   * @param chatId - chat id.
   */
  async function pushRealtime(chatId) {
    if (!started || !instances.has(chatId) || !realtime.canReach(chatId)) return
    let json
    try {
      json = await buildSnapshot(chatId, {
        limit: REALTIME_SNAPSHOT_MAX_BYTES,
        measure: (text) => Buffer.byteLength(text),
      })
    } catch (error) {
      reportError('webxdc progress', error)
      return
    }
    let wrapper
    try {
      wrapper = JSON.parse(json)
    } catch {
      return
    }
    if (realtime.sendSnapshot(chatId, wrapper.payload)) {
      lastRealtimePush.set(chatId, Date.now())
    } else {
      schedulePush(chatId)
    }
  }

  /** Coalesce progress events and send one realtime snapshot after a short pause. */
  function scheduleRealtimeProgress(chatId) {
    if (realtimeTimers.has(chatId)) return
    const wait = Math.max(realtimeQuietMs, realtimeMinGapMs - (Date.now() - (lastRealtimePush.get(chatId) ?? 0)))
    const timer = setTimeout(() => {
      realtimeTimers.delete(chatId)
      void pushRealtime(chatId)
    }, Math.max(wait, 0))
    timer.unref?.()
    realtimeTimers.set(chatId, timer)
  }

  /**
   * Progress events keep a running turn alive without writing a stored
   * snapshot each time: they use the live lane when a peer is connected and
   * otherwise fall back to at most one stored snapshot per
   * {@link PUSH_PROGRESS_FALLBACK_MS}.
   * @param chatId - chat id.
   */
  function scheduleProgress(chatId) {
    if (!started || instances.has(chatId) === false) return
    if (realtime.canReach(chatId)) {
      scheduleRealtimeProgress(chatId)
      return
    }
    const previous = lastProgressPush.get(chatId) ?? 0
    if (Date.now() - previous < progressFallbackMs) return
    lastProgressPush.set(chatId, Date.now())
    schedulePush(chatId)
  }

  /**
   * A chat's bound session changed. Key events still write a stored snapshot
   * immediately; progress events are coalesced as above.
   * @param chatId - chat id.
   * @param event - the DSH session event.
   */
  function onBoundSessionEvent(chatId, event) {
    if (!started || instances.has(chatId) === false) return
    if (KEY_SESSION_EVENTS.has(event?.type)) schedulePush(chatId)
    else scheduleProgress(chatId)
  }

  /** Send one non-state update to the chat's current app instance. */
  async function sendFilePayload(chatId, payload) {
    const runtime = requireRuntime()
    const msgId = instances.get(chatId)
    if (msgId === undefined) throw new Error('小程序实例不存在')
    await runtime.dc.rpc.sendWebxdcStatusUpdate(runtime.accountId, msgId, snapshotJson(payload), null)
  }

  /**
   * Answer a `file-request` with base64 chunks. The client puts them together
   * and asks the host to save/forward the resulting Blob; only files already
   * registered for this chat and session can be requested.
   */
  async function sendFileChunks(chatId, payload) {
    const fileId = typeof payload?.fileId === 'string' ? payload.fileId : ''
    const transferId = typeof payload?.id === 'string' ? payload.id : ''
    const store = getStore()
    const record = store?.fileForChat?.(chatId, fileId)
    if (record === undefined) throw new Error('文件不存在')
    if ((record.sessionId ?? null) !== (store.chat(chatId)?.sessionId ?? null)) throw new Error('这个文件不属于当前会话')
    if (record.tooLarge) throw new Error('文件超过 5MB，请在聊天页查看')
    let bytes
    try {
      bytes = await readFile(record.path)
    } catch {
      throw new Error('文件已经不可用')
    }
    if (bytes.length > FILE_APP_MAX_BYTES) throw new Error('文件超过 5MB，请在聊天页查看')
    const total = Math.max(1, Math.ceil(bytes.length / FILE_CHUNK_RAW_BYTES))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    for (let index = 0; index < total; index += 1) {
      const part = bytes.subarray(index * FILE_CHUNK_RAW_BYTES, (index + 1) * FILE_CHUNK_RAW_BYTES)
      await sendFilePayload(chatId, {
        type: 'file-chunk',
        transferId,
        fileId,
        index,
        total,
        data: part.toString('base64'),
        size: bytes.length,
        sha256,
        name: record.name,
      })
    }
  }

  /**
   * Answer an `image-request` for an image that is in this chat's latest
   * snapshot. The bytes come straight from the durable image attachment, so
   * the viewer is not limited to the 320-pixel thumbnail in the snapshot.
   */
  async function sendImageChunks(chatId, payload) {
    const imageId = typeof payload?.imageId === 'string' ? payload.imageId : ''
    const transferId = typeof payload?.id === 'string' ? payload.id : ''
    const visible = chatImageIds.get(Number(chatId))
    if (imageId.length === 0 || visible === undefined || !visible.has(imageId)) throw new Error('图片不存在')
    const ref = imageRefs.get(imageId)
    if (ref === undefined) throw new Error('图片已经不可用')
    const attachments = ctx.get('attachments')
    if (attachments === undefined || typeof attachments.readImage !== 'function') throw new Error('当前 DSH 无法读取原图')
    let stored
    try {
      stored = await attachments.readImage(ref)
    } catch {
      throw new Error('图片已经不可用')
    }
    const bytes = stored?.data
    if (!(bytes instanceof Uint8Array)) throw new Error('图片已经不可用')
    const total = Math.max(1, Math.ceil(bytes.length / FILE_CHUNK_RAW_BYTES))
    if (total > 2048) throw new Error('图片太大')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const mime = stored.ref?.mediaType ?? ref.mediaType ?? stored.mediaType
    for (let index = 0; index < total; index += 1) {
      const part = bytes.subarray(index * FILE_CHUNK_RAW_BYTES, (index + 1) * FILE_CHUNK_RAW_BYTES)
      await sendFilePayload(chatId, {
        type: 'file-chunk',
        transferId,
        fileId: imageId,
        index,
        total,
        data: part.toString('base64'),
        size: bytes.length,
        sha256,
        ...(typeof ref.name === 'string' && ref.name.length > 0 ? { name: ref.name } : {}),
        ...(typeof mime === 'string' && mime.length > 0 ? { mime } : {}),
      })
    }
  }

  /** Tell the app that one download request failed before/without its chunks. */
  async function sendFileError(chatId, payload, message) {
    await sendFilePayload(chatId, {
      type: 'file-error',
      transferId: typeof payload?.id === 'string' ? payload.id : '',
      fileId: typeof payload?.fileId === 'string' ? payload.fileId : '',
      message: String(message ?? '下载失败'),
    })
  }

  // ----------------------------------------------------------------- actions

  /** Execute one action the app sent; throws to be reported as a notice. */
  async function execute(chatId, payload) {
    if (payload.type === 'hello') return
    if (payload.type === 'image-request') {
      try {
        await sendImageChunks(chatId, payload)
      } catch (error) {
        await sendFileError(chatId, { id: payload.id, fileId: payload.imageId }, messageOf(error)).catch(() => {})
        throw error
      }
      return
    }
    if (payload.type === 'file-request') {
      try {
        await sendFileChunks(chatId, payload)
      } catch (error) {
        await sendFileError(chatId, payload, messageOf(error)).catch(() => {})
        throw error
      }
      return
    }
    if (payload.type === 'send') {
      const text = String(payload.text ?? '').trim()
      if (text.length === 0) return
      await dispatchText(chatId, text, payload.id)
      return
    }
    if (payload.type === 'upload') {
      if (typeof dispatchUpload !== 'function') throw new Error('机器人还不支持上传（请更新 dsh-deltachat）')
      const accepted = await dispatchUpload(chatId, payload, payload.id)
      if (accepted === false) failAction(chatId, payload.id, '发送没有完成，请重试')
      return
    }
    if (payload.type === 'switch-session') {
      if (typeof switchSession !== 'function') throw new Error('机器人还不支持在小程序里切换会话（请更新 dsh-deltachat）')
      await switchSession(chatId, payload)
      return
    }
    if (payload.type === 'new-session') {
      if (typeof newSession !== 'function') throw new Error('机器人还不支持在小程序里新建会话（请更新 dsh-deltachat）')
      await newSession(chatId, payload)
      return
    }
    if (payload.type === 'workspace-create') {
      if (typeof addWorkspace !== 'function') throw new Error('机器人还不支持在小程序里添加工作区（请更新 dsh-deltachat）')
      await addWorkspace(chatId, payload)
      return
    }
    if (payload.type === 'session-admin') {
      if (typeof adminSession !== 'function') throw new Error('机器人还不支持会话管理（请更新 dsh-deltachat）')
      await adminSession(chatId, payload)
      return
    }
    if (payload.type === 'context') {
      if (typeof setContext !== 'function') throw new Error('机器人还不支持上下文开关（请更新 dsh-deltachat）')
      await setContext(chatId, payload)
      return
    }
    if (payload.type === 'setting') {
      const key = String(payload.key ?? '')
      const value = String(payload.value ?? '')
      if (key === 'delivery' || key === 'notifyDelivery' || key === 'fileDelivery') {
        if (!['both', 'app', 'chat'].includes(value)) throw new Error(`未知的消息显示方式 ${value}`)
        await getStore().setWebxdcPref(chatId, { [key]: value })
        return
      }
      if (key === 'showProgress') {
        if (value !== 'true' && value !== 'false') throw new Error(`未知的处理过程设置 ${value}`)
        await getStore().setWebxdcPref(chatId, { showProgress: value === 'true' })
        return
      }
      if (key === 'theme') {
        if (!['light', 'beige', 'dark'].includes(value)) throw new Error(`未知主题 ${value}`)
        await getStore().setWebxdcPref(chatId, { theme: value })
        return
      }
      if (key === 'language') {
        if (!['auto', 'zh', 'en'].includes(value)) throw new Error(`未知语言 ${value}`)
        await getStore().setWebxdcPref(chatId, { language: value })
        return
      }
      throw new Error(`未知设置 ${key}`)
    }
    if (payload.type === 'control') {
      await applyControl(bridge, chatId, payload)
      return
    }
    if (payload.type === 'command') {
      const name = String(payload.name ?? '').toLowerCase()
      if (!COMMANDS.some(([command]) => command === name)) throw new Error(`未知命令 ${name}`)
      const store = getStore()
      const record = store.chat(chatId)
      const { dc, accountId } = requireRuntime()
      const chatInfo = await dc.rpc.getBasicChatInfo(accountId, chatId)
      const from = { chatId, chatInfo, sender: { name: record?.person ?? '', fingerprint: '', displayName: '' } }
      await runCommand(appBridge, from, { name, args: String(payload.args ?? '').trim() })
      return
    }
    if (payload.type === 'plan') {
      const record = getStore().chat(chatId)
      const agent = record?.sessionId === undefined ? undefined : ctx.get('agents')?.get(record.sessionId)
      if (agent === undefined) throw new Error('还没有可切换的会话')
      const planMode = ctx.get('planMode')
      const active = payload.active === true
      if (planMode === undefined || typeof planMode.set !== 'function') {
        const commands = ctx.get('commands')
        if (commands === undefined || typeof commands.execute !== 'function') throw new Error('当前 DSH 不支持计划模式')
        const execution = await commands.execute(agent, active ? '/plan' : '/plan off', [], new AbortController().signal)
        if (execution === undefined) throw new Error('当前 DSH 没有 /plan 命令')
        if (execution.result?.kind === 'error') throw new Error(execution.result.text || '切换计划模式失败')
        note(chatId, execution.result?.text || (active ? '计划模式已开启。' : '计划模式已关闭。'))
        return
      }
      const outcome = planMode.set(agent, active)
      note(chatId, outcome === 'queued'
        ? `计划模式：${active ? '开启' : '关闭'}已排队，下一步生效。`
        : outcome === 'noop'
          ? `计划模式已经${active ? '开启' : '关闭'}。`
          : active ? '计划模式已开启：下一步会先提交计划。' : '计划模式已关闭。')
      return
    }
    if (payload.type === 'compact') {
      const record = getStore().chat(chatId)
      const agent = record?.sessionId === undefined ? undefined : ctx.get('agents')?.get(record.sessionId)
      if (agent === undefined) throw new Error('还没有可压缩的会话')
      if (typeof agent.status === 'string' && agent.status !== 'idle') throw new Error('正在运行，等这一轮结束后再压缩上下文。')
      const commands = ctx.get('commands')
      if (commands === undefined || typeof commands.execute !== 'function') throw new Error('当前 DSH 不支持 /compact')
      const execution = await commands.execute(agent, '/compact', [], new AbortController().signal)
      if (execution === undefined) throw new Error('当前 DSH 没有 /compact 命令')
      if (execution.result?.kind === 'error') throw new Error(execution.result.text || '压缩上下文失败')
      note(chatId, execution.result?.text || '上下文已压缩。')
      return
    }
    if (payload.type === 'retry') {
      const record = getStore().chat(chatId)
      const sessionId = typeof record?.sessionId === 'string' ? record.sessionId : undefined
      if (sessionId === undefined) throw new Error('还没有可重试的会话')
      const history = await sessionMessages(sessionId)
      let prompt = ''
      for (let index = history.length - 1; index >= 0; index--) {
        if (history[index]?.role === 'user' && typeof history[index].text === 'string' && history[index].text.trim().length > 0) {
          prompt = history[index].text
          break
        }
      }
      if (prompt.length === 0) throw new Error('还没有可重试的提问')
      await dispatchText(chatId, prompt, payload.id)
      return
    }
    if (payload.type === 'plugins') {
      const pluginManager = ctx.get('pluginManager')
      if (pluginManager === undefined) throw new Error('当前 DSH 没有插件管理服务')
      const operation = String(payload.op ?? 'list')
      if (operation === 'close') {
        pluginViews.delete(chatId)
        return
      }
      const previous = pluginViews.get(chatId) ?? { bundles: [] }
      try {
        if (operation === 'list' || operation === 'refresh') {
          pluginViews.set(chatId, { bundles: await pluginBundleView(pluginManager) })
          return
        }
        if (operation === 'set') {
          const name = String(payload.name ?? '')
          if (name.length === 0) throw new Error('缺少插件名')
          if (name === 'dsh-deltachat') throw new Error('不能在小程序里关闭 dsh-deltachat 自己')
          pluginViews.set(chatId, { ...previous, busy: `正在${payload.enabled === true ? '启用' : '停用'} ${name}…` })
          setTimeout(() => { void push(chatId) }, 0)
          const result = await pluginManager.setBundleEnabled(name, payload.enabled === true)
          note(chatId, result.application === 'failed'
            ? `插件切换失败：${result.error?.diagnostic ?? 'DSH 没有提供原因'}`
            : `插件 ${name} 已${payload.enabled === true ? '启用' : '停用'}（${result.application}）。`)
          pluginViews.set(chatId, { bundles: await pluginBundleView(pluginManager) })
          return
        }
        if (operation === 'install') {
          const spec = String(payload.spec ?? '')
          if (spec.length === 0) throw new Error('缺少安装 spec')
          const offered = await pluginManager.listBundles()
          const target = (Array.isArray(offered) ? offered : []).find((bundle) => bundle.installTarget?.spec === spec)
          if (target === undefined) throw new Error('只能安装官方目录里当前提供的插件')
          if (target.name === 'dsh-deltachat') throw new Error('请到 DSH 插件页处理 dsh-deltachat 自身')
          pluginViews.set(chatId, { ...previous, busy: `正在安装 ${target.name}…` })
          setTimeout(() => { void push(chatId) }, 0)
          const result = await pluginManager.installBundle(spec)
          note(chatId, result.application === 'failed'
            ? `安装失败：${result.error?.diagnostic ?? (result.pendingBuilds?.length ? '需要先批准构建脚本，请到 DSH 插件页处理。' : 'DSH 没有提供原因')}`
            : `插件 ${target.name} ${result.changed === false ? '没有变化' : '已安装'}（${result.application}）。`)
          pluginViews.set(chatId, { bundles: await pluginBundleView(pluginManager) })
          return
        }
        throw new Error(`未知插件操作 ${operation}`)
      } catch (error) {
        pluginViews.set(chatId, { ...previous, error: messageOf(error) })
        throw error
      }
    }
    if (payload.type === 'timeline') {
      const record = getStore().chat(chatId)
      const outcome = await runTimelineAction({ ctx, chatId, sessionId: record?.sessionId, payload, dispatchText })
      if (outcome?.notified === false) note(chatId, '时间线讨论已保存，但没能确认是否已发送给智能体。')
      return
    }
    throw new Error(`未知操作 ${payload.type}`)
  }

  /** One status update from the app. */
  async function onStatusUpdate(account, event) {
    let runtime
    try {
      runtime = requireRuntime()
    } catch {
      return
    }
    if (account !== runtime.accountId) return
    // The instance may never have arrived as an incoming message: the bot
    // sent the app itself, or it predates a restart. The first update carries
    // its message id, so register it from there.
    const chatId = await discoverInstance(event.msgId)
    if (chatId === undefined) return
    let payload
    try {
      const json = await runtime.dc.rpc.getWebxdcStatusUpdates(runtime.accountId, event.msgId, Math.max(0, event.statusUpdateSerial - 1))
      const items = JSON.parse(json)
      const item = Array.isArray(items) ? items.find((entry) => entry?.serial === event.statusUpdateSerial) ?? items[0] : undefined
      payload = item?.payload
    } catch (error) {
      reportError('webxdc read', error)
      return
    }
    if (payload === null || typeof payload !== 'object' || payload.v !== 1 || typeof payload.id !== 'string') return
    // The bot's own snapshots travel back as updates too; they are not actions.
    if (payload.type === 'state') return
    // Chunks of one file share its action id so the app can remove the staged
    // file only after the whole upload was received. Keep each chunk distinct
    // for deduplication until the chunk collector releases the shared ack.
    const actionKey = payload.type === 'upload' && Number.isSafeInteger(payload.chunkIndex)
      ? `chunk\u0000${payload.id}\u0000${payload.chunkIndex}`
      : payload.id
    if (seen.has(actionKey)) {
      acknowledge(chatId, payload.id)
      pushNow(chatId)
      return
    }
    seen.add(actionKey)
    while (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    try {
      await execute(chatId, payload)
    } catch (error) {
      const message = messageOf(error)
      failAction(chatId, payload.id, message)
      note(chatId, `❌ ${message}`)
      warn(`webxdc action ${payload.type}: ${message}`)
    }
    acknowledge(chatId, payload.id)
    pushNow(chatId)
  }

  // ---------------------------------------------------------------- lifecycle

  /** chat id → the last few instance switches, for the status sheet and logs. */
  const instanceLog = new Map()

  /**
   * Remember that a chat's mini-app instance changed.
   * @param chatId - chat id.
   * @param from - the message id it used before, or undefined.
   * @param to - the message id it uses now.
   * @param why - short reason: `new-message`, `older-instance`, `deleted`.
   */
  function noteInstanceSwitch(chatId, from, to, why) {
    const entry = { at: Date.now(), from: from ?? null, to: to ?? null, why }
    const log = instanceLog.get(chatId) ?? []
    log.push(entry)
    if (log.length > INSTANCE_LOG_LIMIT) log.splice(0, log.length - INSTANCE_LOG_LIMIT)
    instanceLog.set(chatId, log)
    info(`chat ${chatId} mini-app instance ${from ?? 'none'} -> ${to ?? 'none'} (${why})`)
  }

  /**
   * Remember a chat's app instance and push its first state.
   * @param msg - the incoming webxdc message (`{ chatId, id }`).
   */
  async function onInstance(msg) {
    await storeReady
    const chatId = Number(msg.chatId)
    if (!Number.isSafeInteger(chatId)) return
    const previous = instances.get(chatId)
    const changed = previous !== msg.id
    if (changed && previous !== undefined) realtime.forgetMessage(previous)
    instances.set(chatId, msg.id)
    if (changed) {
      try {
        await getStore().noteWebxdcInstance(chatId, msg.id)
      } catch (error) {
        warn(`webxdc instance not stored: ${messageOf(error)}`)
      }
      noteInstanceSwitch(chatId, previous, msg.id, 'new-message')
    }
    pushNow(chatId)
  }

  /**
   * Point a chat at the instance an update came from, recording the switch.
   * @param chatId - chat id.
   * @param msgId - the instance message id.
   * @param previous - the instance the chat pointed at before.
   */
  function adoptInstance(chatId, msgId, previous) {
    if (previous === msgId) return
    if (previous !== undefined) realtime.forgetMessage(previous)
    instances.set(chatId, msgId)
    noteInstanceSwitch(chatId, previous, msgId, 'older-instance')
  }

  /** Forget the instance a deleted message was. */
  function onInstanceDeleted(event) {
    const chatId = chatOfInstance(event.msgId)
    if (chatId === undefined) return
    realtime.forgetMessage(event.msgId)
    noteInstanceSwitch(chatId, event.msgId, null, 'deleted')
    instances.delete(chatId)
    getStore()?.forgetWebxdc?.(chatId)?.catch?.(() => {})
  }

  /**
   * Start listening: restore instances, subscribe to the core's events.
   * @param dc - the running client (its event emitter).
   * @param accountId - the account the events belong to.
   */
  function start(dc, accountId) {
    started = true
    statusCache = { at: 0, facts: undefined }
    void storeReady.then(() => {
      const store = getStore()
      const stored = store?.data?.webxdc ?? {}
      for (const [chatId, msgId] of Object.entries(stored)) {
        if (Number.isSafeInteger(Number(chatId)) && Number.isSafeInteger(Number(msgId))) instances.set(Number(chatId), Number(msgId))
      }
      const logs = store?.data?.webxdcNotices ?? {}
      for (const [chatId, log] of Object.entries(logs)) {
        if (!Number.isSafeInteger(Number(chatId)) || !Array.isArray(log?.items)) continue
        if ((log.sessionId ?? null) !== (store?.chat(Number(chatId))?.sessionId ?? null)) continue
        const items = log.items
          .filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.text === 'string')
          // Older versions copied a Web/Telegram prompt into a notice as well
          // as the real user bubble. Drop those stale duplicates on upgrade.
          .filter((entry) => !/^(?:🖥 来自 Web|✈️ 来自 Telegram)：/u.test(entry.text))
          .slice(-NOTICE_LIMIT)
          .map((entry) => ({ text: entry.text, at: Number.isFinite(entry.at) ? entry.at : 0 }))
        if (items.length > 0) {
          const combined = [...items, ...(notices.get(Number(chatId)) ?? [])]
            .sort((left, right) => (left.at ?? 0) - (right.at ?? 0))
            .slice(-NOTICE_LIMIT)
          notices.set(Number(chatId), combined)
        }
      }
    }).catch(() => {})
    dc.on('WebxdcStatusUpdate', (account, event) => {
      if (account === accountId) void onStatusUpdate(account, event).catch((error) => reportError('webxdc update', error))
    })
    dc.on('WebxdcInstanceDeleted', (account, event) => {
      if (account === accountId) onInstanceDeleted(event)
    })
    realtime.start(dc, accountId)
  }

  /** Stop listening and drop timers; instances stay in the store. */
  function stop() {
    started = false
    realtime.stop()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const timer of realtimeTimers.values()) clearTimeout(timer)
    realtimeTimers.clear()
    lastRealtimePush.clear()
    lastProgressPush.clear()
    instances.clear()
    notices.clear()
    snapshotSession.clear()
    acked.clear()
    actionErrors.clear()
    instanceLog.clear()
    chatImageIds.clear()
    imageRefs.clear()
    lastPush.clear()
    statusCache = { at: 0, facts: undefined }
  }

  return { start, stop, onInstance, onSessionEvent: realtime.onSessionEvent, onBoundSessionEvent, schedulePush, pushNow, note }
}

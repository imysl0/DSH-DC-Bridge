/**
 * Durable bot state: which DSH session each Delta Chat chat is bound to,
 * contacts that wrote without being allowed, and what was sent on behalf of
 * jobs and sessions (so a quoted reply can say where a message came from),
 * and messages that carry the bot's working reaction.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataDir } from './constants.js'

/** Sent-message records kept for quoted replies. */
const SENT_LIMIT = 500
/** Unknown contacts remembered for the pending list. */
const PENDING_LIMIT = 50

/** @returns an empty state document. */
function emptyState() {
  return { version: 1, chats: {}, pending: {}, sent: [], picks: {}, reactions: {}, allowed: {}, webxdc: {}, webxdcPrefs: {}, webxdcNotices: {}, files: {}, contexts: {}, deletedSessions: {} }
}

/**
 * Read a JSON object, or undefined when the file is missing or broken.
 * @param path - file path.
 */
async function readJson(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Open the state file.
 * @param path - defaults to `<data dir>/state.json`.
 * @returns the store.
 */
export async function openState(path = join(dataDir(), 'state.json')) {
  const loaded = await readJson(path)
  const state = { ...emptyState(), ...(loaded ?? {}) }
  for (const key of ['chats', 'pending', 'picks', 'reactions', 'allowed', 'webxdc', 'webxdcPrefs', 'webxdcNotices', 'files', 'contexts', 'deletedSessions']) {
    if (state[key] === null || typeof state[key] !== 'object' || Array.isArray(state[key])) state[key] = {}
  }
  if (!Array.isArray(state.sent)) state.sent = []
  let writing = Promise.resolve()

  const store = {
    path,
    /** The raw document; mutate through the methods below. */
    get data() {
      return state
    },
    /** Write the document atomically; writes are serialized. */
    save() {
      writing = writing.then(async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        const temporary = `${path}.${process.pid}.tmp`
        await writeFile(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
        await rename(temporary, path)
      })
      return writing
    },
    /** @returns the binding of a chat, or undefined. */
    chat(chatId) {
      return state.chats[String(chatId)]
    },
    /**
     * @returns every chat id bound to a session, earliest-bound first. Several
     * chats may share one session (a phone and a laptop, two groups, ...).
     */
    chatsOfSession(sessionId) {
      return Object.entries(state.chats)
        .filter(([, record]) => record?.sessionId === sessionId)
        .map(([chatId, record]) => ({ chatId: Number(chatId), since: record.boundAt ?? record.updatedAt ?? 0 }))
        .sort((left, right) => left.since - right.since || left.chatId - right.chatId)
        .map((entry) => entry.chatId)
    },
    /** @returns the primary (earliest-bound) chat of a session, or undefined. */
    chatOfSession(sessionId) {
      return store.chatsOfSession(sessionId)[0]
    },
    /**
     * Bind a chat to a session. Any number of chats may share a session; the
     * earliest binding stays the primary one (its name shapes the title).
     */
    async bind(chatId, record) {
      const previous = state.chats[String(chatId)] ?? {}
      state.chats[String(chatId)] = { ...previous, ...record, updatedAt: Date.now() }
      if (record.sessionId !== undefined && record.sessionId !== previous.sessionId) state.chats[String(chatId)].boundAt = Date.now()
      await store.save()
    },
    /**
     * Merge fields into a chat's record, saving only when something changed.
     * @returns true when the record changed.
     */
    async describeChat(chatId, fields) {
      const record = state.chats[String(chatId)] ?? {}
      if (Object.entries(fields).every(([key, value]) => record[key] === value)) return false
      state.chats[String(chatId)] = { ...record, ...fields }
      await store.save()
      return true
    },
    /** Forget a chat's session (the chat keeps its other settings). */
    async release(chatId) {
      const record = state.chats[String(chatId)]
      if (record === undefined) return undefined
      const previous = record.sessionId
      delete record.sessionId
      await store.save()
      return previous
    },
    /** Forget a chat entirely (it was deleted or left). */
    async forget(chatId) {
      delete state.chats[String(chatId)]
      await store.save()
    },
    /**
     * Forget everything the old account knew when it is deleted and
     * recreated: chat bindings, pending contacts, send records, remembered
     * picks and working reactions. The allowlist stays, because it lives in
     * configuration and `state.allowed` rather than in the account.
     */
    async resetAfterAccount() {
      state.chats = {}
      state.pending = {}
      state.sent = []
      state.picks = {}
      state.reactions = {}
      state.webxdc = {}
      state.webxdcPrefs = {}
      state.webxdcNotices = {}
      state.files = {}
      state.contexts = {}
      state.deletedSessions = {}
      await store.save()
    },
    /** Remember a contact that wrote without being allowed. */
    async notePending(entry) {
      const known = state.pending[entry.fingerprint]
      state.pending[entry.fingerprint] = { ...entry, firstSeen: known?.firstSeen ?? Date.now(), lastSeen: Date.now(), count: (known?.count ?? 0) + 1 }
      const keys = Object.keys(state.pending)
      if (keys.length > PENDING_LIMIT) {
        keys.sort((left, right) => state.pending[left].lastSeen - state.pending[right].lastSeen)
        for (const key of keys.slice(0, keys.length - PENDING_LIMIT)) delete state.pending[key]
      }
      await store.save()
      return known === undefined
    },
    /** Drop pending entries that are allowed now. */
    async clearPending(fingerprints) {
      let changed = false
      for (const fingerprint of fingerprints) {
        if (state.pending[fingerprint] === undefined) continue
        delete state.pending[fingerprint]
        changed = true
      }
      if (changed) await store.save()
    },
    /**
     * Add a fingerprint to the plugin-owned allowlist. Used when the profile's
     * config editor cannot persist it (for example when its write is refused
     * because an HMR transaction is already open).
     * @param fingerprint - normalized fingerprint.
     * @param name - label for the sender line.
     */
    async allow(fingerprint, name) {
      state.allowed[fingerprint] = { fingerprint, name: String(name ?? '').trim(), addedAt: Date.now() }
      await store.save()
      return state.allowed[fingerprint]
    },
    /** @returns every entry of the plugin-owned allowlist. */
    allowedKeys() {
      return Object.values(state.allowed)
    },
    /** @returns the mini-app instance message id of a chat, or undefined. */
    webxdcInstance(chatId) {
      const msgId = state.webxdc[String(chatId)]
      return Number.isSafeInteger(msgId) ? msgId : undefined
    },
    /** Remember a chat's mini-app instance message id. */
    async noteWebxdcInstance(chatId, msgId) {
      if (state.webxdc[String(chatId)] === msgId) return
      state.webxdc[String(chatId)] = msgId
      await store.save()
    },
    /** Forget a chat's mini-app instance (its message was deleted). */
    async forgetWebxdc(chatId) {
      if (state.webxdc[String(chatId)] === undefined) return
      delete state.webxdc[String(chatId)]
      await store.save()
    },
    /** @returns the mini-app preferences of a chat, or an empty object. */
    webxdcPref(chatId) {
      const pref = state.webxdcPrefs[String(chatId)]
      return pref !== null && typeof pref === 'object' ? pref : {}
    },
    /** Merge fields into a chat's mini-app preferences (`{ delivery }`). */
    async setWebxdcPref(chatId, patch) {
      const key = String(chatId)
      state.webxdcPrefs[key] = { ...(state.webxdcPrefs[key] ?? {}), ...patch }
      await store.save()
    },
    /** Remember an app-visible notification so it survives a plugin reload. */
    async noteWebxdcNotice(chatId, sessionId, entry) {
      const key = String(chatId)
      const previous = state.webxdcNotices[key]
      const sameSession = (previous?.sessionId ?? null) === (sessionId ?? null)
      const items = sameSession && Array.isArray(previous.items) ? previous.items.slice() : []
      items.push({ text: String(entry.text ?? ''), at: Number.isFinite(entry.at) ? entry.at : Date.now() })
      while (items.length > 10) items.shift()
      state.webxdcNotices[key] = { sessionId: sessionId ?? null, items }
      await store.save()
    },
    /** @returns the persisted notice log of a chat, or undefined. */
    webxdcNoticeLog(chatId) {
      const log = state.webxdcNotices[String(chatId)]
      return log !== null && typeof log === 'object' ? log : undefined
    },
    /** Forget persisted mini-app notifications after a session switch. */
    async forgetWebxdcNotices(chatId) {
      const key = String(chatId)
      if (state.webxdcNotices[key] === undefined) return
      delete state.webxdcNotices[key]
      await store.save()
    },
    /** Remember a file card and where its bytes live. */
    async noteFile(record) {
      state.files[record.id] = record
      const entries = Object.values(state.files)
      if (entries.length > 500) {
        entries.sort((left, right) => (left.at ?? 0) - (right.at ?? 0))
        for (const stale of entries.slice(0, entries.length - 500)) delete state.files[stale.id]
      }
      await store.save()
    },
    /** @returns a file card record, only when it belongs to this chat. */
    fileForChat(chatId, fileId) {
      const record = state.files[String(fileId)]
      if (record === undefined || Number(record.chatId) !== Number(chatId)) return undefined
      return record
    },
    /** @returns app-visible cards for the chat's current session, oldest first. */
    filesForChat(chatId, sessionId) {
      return Object.values(state.files)
        .filter((record) => Number(record.chatId) === Number(chatId)
          && record.appVisible === true
          && (record.sessionId ?? null) === (sessionId ?? null))
        .sort((left, right) => (left.at ?? 0) - (right.at ?? 0))
    },
    /** Record messages sent on someone's behalf. */
    async noteSent(record) {
      state.sent.push({ ...record, at: Date.now() })
      if (state.sent.length > SENT_LIMIT) state.sent.splice(0, state.sent.length - SENT_LIMIT)
      await store.save()
    },
    /** @returns message id → chat id of messages with the bot's working reaction. */
    reactions() {
      return { ...state.reactions }
    },
    /** Remember a message that got the working reaction. */
    async noteReaction(msgId, chatId) {
      state.reactions[String(msgId)] = chatId
      await store.save()
    },
    /** Forget messages whose working reaction was removed. */
    async dropReactions(msgIds) {
      for (const msgId of msgIds) delete state.reactions[String(msgId)]
      await store.save()
    },
    /** @returns the send record holding a Delta Chat message id, or undefined. */
    sentRecord(messageId) {
      for (let index = state.sent.length - 1; index >= 0; index -= 1) {
        if (state.sent[index].messageIds?.includes(messageId)) return state.sent[index]
      }
      return undefined
    },
  }
  return store
}

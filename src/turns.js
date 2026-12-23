/**
 * Turn delivery: follow every session bound to a chat, collect each turn's
 * answer, send it when the turn ends, then clear the working reactions of
 * its messages.
 */
import { basename } from 'node:path'
import { REQUEST_PREFIX } from './constants.js'
import { preferencesOf } from './delivery.js'
import { clip, localImagePaths, messageAnswer, stripSilent } from './text.js'
import { usageLine } from './usage.js'

/**
 * Create the turn tracker.
 * @param deps - `{ ctx, getStore, isRunning, setting, outbound, reactions, chatState, publishStatus, fireAndForget, messageOf }`.
 * @returns `{ onSessionEvent, currentTurn }`.
 */
export function createTurns({ ctx, getStore, isRunning, setting, outbound, deliverFiles, deliverAnswerNotice, reactions, chatState, publishStatus, fireAndForget, messageOf }) {
  const { queueOut, notice, sendText, sendFiles, checkFiles } = outbound
  const deliverCheckedFile = deliverFiles ?? ((chatId, file) => sendFiles(chatId, [file]))
  const answerNotice = deliverAnswerNotice ?? notice
  /**
   * Turns of bound sessions by session id: `{ current, turns: Map<turn, record>,
   * pendingOurs, pendingIds, lastOurs }`; `pendingIds` are Delta Chat messages
   * taken before their turn started, `lastOurs` whether the last turn that
   * ended was started from Delta Chat.
   */
  const sessionTurns = new Map()

  /** @returns the turn bookkeeping of a session. */
  function turnsOf(sessionId) {
    let entry = sessionTurns.get(sessionId)
    if (entry === undefined) {
      entry = { current: undefined, turns: new Map(), pendingOurs: undefined, pendingIds: [], lastOurs: false }
      sessionTurns.set(sessionId, entry)
    }
    return entry
  }

  /** @returns the key that ties a turn's messages to it. */
  function turnKey(sessionId, turn) {
    return `${sessionId}\u0000${turn}`
  }

  /** @returns the record of a session's running turn, or undefined. */
  function currentTurn(sessionId) {
    const entry = sessionTurns.get(sessionId)
    return entry?.current === undefined ? undefined : entry.turns.get(entry.current)
  }

  /**
   * Follow every session bound to at least one chat: collect each turn's
   * answer and send it to every bound chat when the turn ends. Turns started
   * from Delta Chat are always delivered; turns started elsewhere (Web UI,
   * schedules) when `mirrorTurns` is on.
   */
  function onSessionEvent(session, event) {
    const store = getStore()
    if (store === undefined || !isRunning()) return
    const sessionId = session?.id
    const chatIds = store.chatsOfSession(sessionId)
    // A session nobody is bound to is not ours — unless it was ours before
    // (its chat switched away while a turn ran): follow it to the turn's end
    // so a switch back still gets the answer and the working signs go.
    if (chatIds.length === 0 && !sessionTurns.has(sessionId)) return
    const entry = turnsOf(sessionId)
    const mirror = setting('mirrorTurns', true) === true
    if (event.type === 'turn/start') {
      const record = { texts: [], sentTexts: [], ours: entry.pendingOurs !== undefined, lastPrompt: entry.pendingOurs, goal: false, mirrored: mirror, sent: false, stopped: false }
      entry.pendingOurs = undefined
      entry.current = event.data?.turn
      entry.turns.set(event.data?.turn, record)
      for (const messageId of entry.pendingIds) reactions.attach(messageId, turnKey(sessionId, event.data?.turn))
      entry.pendingIds = []
      return
    }
    const record = entry.current === undefined ? undefined : entry.turns.get(entry.current)
    if (event.type === 'user/message') {
      const source = event.data?.source
      const rpcId = typeof source?.rpcId === 'string' ? source.rpcId : ''
      if (source?.kind === 'user' && rpcId.startsWith(REQUEST_PREFIX)) {
        const tail = rpcId.slice(rpcId.lastIndexOf(':') + 1)
        // Chat messages end in their message id; mini-app actions end in an
        // action id, which is not a message and carries no reaction.
        const messageId = /^\d+$/u.test(tail) ? Number(tail) : undefined
        if (record === undefined) {
          entry.pendingOurs = messageId ?? 'app-sent'
          if (messageId !== undefined) entry.pendingIds.push(messageId)
        } else {
          record.ours = true
          record.lastPrompt = messageId
          if (messageId !== undefined) reactions.attach(messageId, turnKey(sessionId, entry.current))
        }
        return
      }
      if (rpcId.startsWith('deltachat-claim:')) return
      // A helper's report wakes its parent: that turn answers the chat the delegating turn came from.
      if ((source?.kind === 'subagent-settled' || source?.kind === 'agent-message') && record !== undefined) {
        if (entry.lastOurs) record.ours = true
        return
      }
      if (source?.kind === 'goal' && record !== undefined) record.goal = true
      if (!mirror) return
      const label = source?.kind === 'schedule' ? '⏰ 定时任务' : source?.kind !== 'user' ? undefined : rpcId.startsWith('telegram') ? '✈️ 来自 Telegram' : '🖥 来自 Web'
      if (label === undefined) return
      const content = Array.isArray(event.data?.content) ? event.data.content : []
      const text = content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n').trim()
      const files = content.filter((block) => block?.type === 'image' || block?.type === 'file').length
      if (text.length === 0 && files === 0) return
      // A real user message from the Web UI/Telegram is already in the
      // snapshot. Keep the chat-side mirror, but do not post a second copy
      // into the mini-app.
      for (const chatId of chatIds) notice(chatId, `${label}：\n${clip(text, 3000)}${files === 0 ? '' : `\n📎 ${files}`}`, source?.kind === 'user' ? { skipApp: true } : undefined)
      return
    }
    if (event.type === 'assistant/message') {
      const turn = entry.turns.get(event.data?.turn) ?? record
      const answer = messageAnswer(event.data?.message ?? event.data)
      if (turn !== undefined && answer.length > 0) turn.texts.push(answer)
      return
    }
    if (event.type === 'deliverables/presented') {
      const turn = entry.turns.get(event.data?.turn) ?? record
      if (turn !== undefined && !(turn.ours || turn.goal || turn.mirrored)) return
      const paths = (Array.isArray(event.data?.files) ? event.data.files : []).map((file) => file?.path).filter((path) => typeof path === 'string')
      if (paths.length === 0) return
      if (turn !== undefined) turn.sent = true
      for (const chatId of chatIds) void queueOut(chatId, () => forwardFiles(chatId, paths, false, 'deliverable'))
      return
    }
    if (event.type === 'goal/change') {
      for (const chatId of chatIds) fireAndForget('goal-change', () => announceGoal(chatId, sessionId))
      return
    }
    if (event.type === 'turn/end') {
      const turn = event.data?.turn
      const finished = entry.turns.get(turn)
      if (finished !== undefined) entry.lastOurs = finished.ours
      entry.turns.delete(turn)
      if (entry.current === turn) entry.current = undefined
      // The answer goes to every chat bound to the session; the reactions go
      // once it is out, also when the turn failed or was stopped.
      for (const chatId of chatIds) {
        void queueOut(chatId, async () => {
          try {
            if (finished !== undefined) await deliverTurn(chatId, finished, event.data?.reason, { session, turn })
          } finally {
            await reactions.finishTurn(chatId, turnKey(sessionId, turn))
          }
        })
      }
      if (chatIds.length === 0) {
        // The chat switched away: the answer stays in the DSH session; only
        // the working signs of the old turn go.
        sessionTurns.delete(sessionId)
        fireAndForget('turn-cleanup', () => reactions.finishTurn(undefined, turnKey(sessionId, turn)))
      }
    }
  }

  /** Send files a session showed its user, with a note for those that cannot go. */
  async function forwardFiles(chatId, paths, quiet = false, source = 'file') {
    const failed = []
    for (const path of paths) {
      try {
        const [file] = await checkFiles([path])
        await deliverCheckedFile(chatId, file, { source })
      } catch (error) {
        if (!quiet) failed.push(`${basename(path)}: ${messageOf(error)}`)
      }
    }
    if (failed.length > 0) await notice(chatId, `⚠️ 无法发送：\n${failed.join('\n')}`, { direct: true })
  }

  /**
   * Send a finished turn's answer into its chat.
   * @param chatId - the chat bound to the session.
   * @param record - the turn's collected answer and flags.
   * @param reason - the `turn/end` reason.
   * @param run - `{ session, turn }` for the usage trailer, when the caller has them.
   */
  async function deliverTurn(chatId, record, reason, run) {
    if (!(record.ours || record.goal || record.mirrored)) return
    if (record.stopped || reason?.kind === 'aborted' || reason?.kind === 'blocked') return
    // The snapshot itself carries assistant text when the answer display
    // includes the app. Fallback notices (error/complete) must follow the
    // same setting instead of disappearing with the old early return.
    const answerMode = preferencesOf(getStore(), chatId).answer
    // Text the session already sent here with its files is not repeated.
    const sent = new Set(record.sentTexts.map(sameText))
    const { text, silent } = stripSilent(record.texts.filter((part) => !sent.has(sameText(part))).join('\n\n'))
    if (reason?.kind === 'error' && text.length === 0) {
      await answerNotice(chatId, `❌ ${reason.error?.message ?? '轮次失败。'}`)
      return
    }
    if (text.length > 0) {
      if (answerMode !== 'app') {
        const chat = chatState(chatId)
        // Quote the prompt when the chat moved on since it was sent.
        const quote = record.ours && Number.isSafeInteger(record.lastPrompt) && chat.lastInbound !== record.lastPrompt ? record.lastPrompt : undefined
        const trailer = run === undefined || setting('showCost', true) === false ? undefined : usageLine(ctx, run.session, run.turn)
        await sendText(chatId, trailer === undefined ? text : `${text}\n\n${trailer}`, { quote })
      }
      const images = localImagePaths(text)
      if (images.length > 0) await forwardFiles(chatId, images, true, 'image')
      await publishStatus({ lastReplyAt: Date.now() })
      return
    }
    if (record.ours && !silent && !record.sent && reason?.kind !== 'error') await answerNotice(chatId, '✅ 完成。')
  }

  /** @returns text reduced to its words, for comparing an answer with a send. */
  function sameText(text) {
    return String(text).replace(/\s+/gu, ' ').trim()
  }

  /** Tell the chat when its session's goal changes phase. */
  async function announceGoal(chatId, sessionId) {
    const goals = ctx.get('goals')
    const agent = ctx.get('agents')?.get(sessionId)
    if (goals === undefined || agent === undefined) return
    const view = goals.get(agent)
    const chat = chatState(chatId)
    const phase = view === undefined ? 'none' : view.phase
    if (chat.goalPhase === phase) return
    const previous = chat.goalPhase
    chat.goalPhase = phase
    if (previous === undefined) return
    if (phase === 'complete') await notice(chatId, `🎯 目标已完成：${clip(view.objective, 300)}`)
    else if (phase === 'blocked') await notice(chatId, `🎯 目标受阻：${clip(view.objective, 300)}`)
    else if (phase === 'paused') await notice(chatId, '🎯 目标已暂停。/goal resume 可继续。')
  }

  return { onSessionEvent, currentTurn }
}

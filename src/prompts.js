/**
 * Approval requests and agent questions for turns started from Delta Chat.
 * Delta Chat has no buttons, so a question lists its options as numbers and
 * the next message answers it; an approval waits for /allow or /deny.
 */
import { randomUUID } from 'node:crypto'

/** @returns `value` as a string, shortened to `max` characters with an ellipsis. */
function clipText(value, max) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * Parse a reply to a question with options.
 * @param text - the reply.
 * @param question - `{ options, multiSelect }`.
 * @returns `{ selected, custom }`: option labels picked by number or by
 *   typing an option's text, or the whole reply as a free answer.
 */
export function parseAnswer(text, question) {
  const options = Array.isArray(question?.options) ? question.options : []
  const trimmed = String(text ?? '').trim()
  if (options.length > 0 && /^\d+(?:[\s,]+\d+)*$/u.test(trimmed)) {
    const numbers = trimmed.split(/[\s,]+/u).map(Number)
    if (numbers.every((number) => number >= 1 && number <= options.length)) {
      const picked = [...new Set(numbers)].map((number) => options[number - 1].label)
      return { selected: question.multiSelect === true ? picked : picked.slice(0, 1), custom: undefined }
    }
  }
  if (trimmed.length > 0) {
    const wanted = trimmed.toLowerCase()
    const matches = options
      .filter((option) => typeof option?.label === 'string' && option.label.trim().toLowerCase() === wanted)
      .map((option) => option.label)
    if (matches.length > 0) {
      return { selected: question.multiSelect === true ? matches : matches.slice(0, 1), custom: undefined }
    }
  }
  return { selected: [], custom: trimmed }
}

/**
 * Text of one question.
 * @param question - user question.
 * @param index - its position.
 * @param total - questions in the batch.
 */
export function questionText(question, index, total) {
  const lines = []
  if (question.header) lines.push(question.header)
  lines.push(`❓ ${question.question}`)
  if (question.detail) lines.push('', String(question.detail).slice(0, 3000))
  const options = Array.isArray(question.options) ? question.options : []
  if (options.length > 0) {
    lines.push('')
    for (const [number, option] of options.entries()) {
      lines.push(`${number + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}`)
    }
    lines.push('', question.multiSelect === true
      ? '回复一个或多个数字（如 "1 3"），或自己输入答案。'
      : '回复一个数字，或自己输入答案。')
  } else {
    lines.push('', '直接回复你的答案。')
  }
  if (total > 1) lines.push(`（问题 ${index + 1}/${total}；/stop 可取消。）`)
  return lines.join('\n')
}

/**
 * Create the prompt broker.
 * @param options - `{ chatOfAgent, send, warn }`: `chatOfAgent(agent)` gives
 *   every chat bound to the turn's session. A prompt is asked in all of them
 *   and the first answer wins; undefined leaves it to DSH.
 * @returns `{ attach, consumeReply, settleApproval, cancelChat, cancelAll, pending }`.
 */
export function createPrompts({ chatOfAgent, send, warn }) {
  const attached = new WeakSet()
  /** Pending question batches by chat id (one shared batch per question set). */
  const questions = new Map()
  /** Pending approvals by chat id (a list, oldest first; one entry may be listed in several chats). */
  const approvals = new Map()

  function finishQuestion(batch, error) {
    let open = false
    for (const chatId of batch.chatIds) {
      if (questions.get(chatId) !== batch) continue
      questions.delete(chatId)
      open = true
    }
    if (!open) return
    batch.signal?.removeEventListener('abort', batch.onAbort)
    if (error === undefined) batch.resolve({ answers: batch.answers })
    else batch.reject(error)
  }

  async function askQuestions(chatIds, req, next, sessionId) {
    const list = Array.isArray(req.questions) ? req.questions : []
    if (list.length === 0 || chatIds.some((chatId) => questions.has(chatId))) return next()
    const signal = req.signal
    if (signal?.aborted) return next()
    return new Promise((resolve, reject) => {
      const batch = { id: randomUUID(), questions: list, index: 0, answers: [], chatIds: [...chatIds], sessionId, resolve, reject, signal, onAbort: undefined }
      batch.onAbort = () => {
        finishQuestion(batch, signal.reason ?? new Error('question cancelled'))
        for (const chatId of batch.chatIds) void send(chatId, '⏹ 问题已取消。')
      }
      signal?.addEventListener('abort', batch.onAbort, { once: true })
      for (const chatId of batch.chatIds) questions.set(chatId, batch)
      let failed = 0
      for (const chatId of batch.chatIds) {
        Promise.resolve(send(chatId, questionText(list[0], 0, list.length))).catch((error) => {
          warn(`question not sent: ${error?.message ?? error}`)
          failed += 1
          if (failed === batch.chatIds.length) finishQuestion(batch, error)
        })
      }
    })
  }

  async function askApproval(chatIds, req, sessionId) {
    if (req.signal?.aborted) return 'cancelled'
    const reason = req.displayReason?.en ?? req.reason ?? 'The tool asked for approval.'
    return new Promise((resolve) => {
      const entry = { resolve, toolName: req.toolName, reason: clipText(reason, 300), signal: req.signal, onAbort: undefined, chatIds: [...chatIds], sessionId }
      entry.onAbort = () => settle(entry, 'cancelled')
      req.signal?.addEventListener('abort', entry.onAbort, { once: true })
      for (const chatId of entry.chatIds) {
        const list = approvals.get(chatId) ?? []
        list.push(entry)
        approvals.set(chatId, list)
      }
      let failed = 0
      for (const chatId of entry.chatIds) {
        Promise.resolve(send(chatId, `🔐 需要批准 ${req.toolName}：\n${reason}\n\n请回复 /allow 或 /deny。`)).catch(() => {
          failed += 1
          if (failed === entry.chatIds.length) settle(entry, 'unavailable')
        })
      }
    })
  }

  /** Resolve an approval once, taking it off every chat it was asked in. */
  function settle(entry, outcome) {
    let removed = false
    for (const chatId of entry.chatIds) {
      const list = approvals.get(chatId) ?? []
      const index = list.indexOf(entry)
      if (index === -1) continue
      list.splice(index, 1)
      if (list.length === 0) approvals.delete(chatId)
      removed = true
    }
    if (!removed) return false
    entry.signal?.removeEventListener('abort', entry.onAbort)
    entry.resolve(outcome)
    return true
  }

  return {
    /** Answer approval and question requests of an agent while its turn belongs to a chat. */
    attach(agent) {
      if (attached.has(agent) || typeof agent?.ctx?.on !== 'function') return
      attached.add(agent)
      agent.ctx.on('approval/request', (req, next) => {
        const chatIds = chatOfAgent(agent)
        const sessionId = agent.session?.id ?? agent.id
        if (chatIds === undefined || chatIds.length === 0) return next()
        return askApproval(chatIds, req, sessionId)
      }, { prepend: true })
      agent.ctx.on('user-questions/request', (req, next) => {
        const chatIds = chatOfAgent(agent)
        const sessionId = agent.session?.id ?? agent.id
        if (chatIds === undefined || chatIds.length === 0) return next()
        return askQuestions(chatIds, req, next, sessionId)
      }, { prepend: true })
    },
    /**
     * Take a message as the answer to the chat's open question (shared by all
     * chats that received it).
     * @returns true when the message answered a question.
     */
    consumeReply(chatId, text, sessionId = undefined) {
      const batch = questions.get(chatId)
      if (batch === undefined || text.length === 0 || text.startsWith('/')) return false
      // A question belongs to the session the chat had when it was asked; after
      // switching sessions the chat must not answer for the old one.
      if (sessionId !== undefined && batch.sessionId !== undefined && batch.sessionId !== sessionId) return false
      const question = batch.questions[batch.index]
      const { selected, custom } = parseAnswer(text, question)
      batch.answers.push({ id: question.id, selected, ...(custom ? { custom } : {}) })
      batch.index += 1
      if (batch.index < batch.questions.length) {
        for (const id of batch.chatIds) void send(id, questionText(batch.questions[batch.index], batch.index, batch.questions.length))
      } else {
        finishQuestion(batch)
      }
      return true
    },
    /**
     * Resolve the oldest approval of a chat.
     * @returns the tool name, or undefined when none was waiting.
     */
    settleApproval(chatId, allowed, sessionId = undefined) {
      const entry = (approvals.get(chatId) ?? []).find((candidate) => sessionId === undefined || candidate.sessionId === undefined || candidate.sessionId === sessionId)
      if (entry === undefined) return undefined
      settle(entry, allowed ? 'allowed-once' : 'rejected')
      return entry.toolName
    },
    /** Cancel what a chat was asked in its current session (on /stop). */
    cancelChat(chatId, sessionId = undefined) {
      const batch = questions.get(chatId)
      if (batch !== undefined && (sessionId === undefined || batch.sessionId === undefined || batch.sessionId === sessionId)) finishQuestion(batch, new Error('Question cancelled by /stop'))
      for (const entry of [...(approvals.get(chatId) ?? [])]) {
        if (sessionId === undefined || entry.sessionId === undefined || entry.sessionId === sessionId) settle(entry, 'cancelled')
      }
    },
    cancelAll() {
      for (const chatId of [...questions.keys(), ...approvals.keys()]) this.cancelChat(chatId)
    },
    /** @returns what a chat is being asked: `{ question, approvals }` plus the current question's options and the waiting approvals. */
    pending(chatId, sessionId = undefined) {
      const batch = questions.get(chatId)
      const open = batch !== undefined && (sessionId === undefined || batch.sessionId === undefined || batch.sessionId === sessionId)
      const question = open ? batch.questions[batch.index] : undefined
      const waiting = (approvals.get(chatId) ?? []).filter((entry) => sessionId === undefined || entry.sessionId === undefined || entry.sessionId === sessionId)
      return {
        question: question !== undefined,
        approvals: waiting.length,
        ...(question === undefined ? {} : {
          questionDetail: {
            id: clipText(question.id ?? '', 120),
            ...(typeof question.header === 'string' && question.header.length > 0 ? { header: clipText(question.header, 200) } : {}),
            question: clipText(question.question ?? '', 500),
            ...(typeof question.detail === 'string' && question.detail.length > 0 ? { detail: clipText(question.detail, 500) } : {}),
            multiSelect: question.multiSelect === true,
            options: (Array.isArray(question.options) ? question.options : []).slice(0, 20).map((option) => ({
              label: clipText(option?.label ?? '', 200),
              ...(typeof option?.description === 'string' && option.description.length > 0 ? { description: clipText(option.description, 300) } : {}),
            })),
          },
        }),
        ...(waiting.length === 0 ? {} : {
          approvalDetails: waiting.slice(0, 10).map((entry) => ({
            toolName: clipText(entry.toolName ?? '', 100),
            ...(typeof entry.reason === 'string' && entry.reason.length > 0 ? { reason: clipText(entry.reason, 300) } : {}),
          })),
        }),
      }
    },
  }
}

/**
 * DSH's experimental Timeline integration for the mini-app.
 *
 * The Timeline plugin owns the task tree, reports and discussions. This module
 * only reads a compact copy of its `timeline` session projection and forwards
 * explicit user operations to the plugin's `timeline` service (`edit`). The
 * authoritative data stays in DSH; nothing from here is written to our store.
 */
import { randomUUID } from 'node:crypto'
import { clip } from './text.js'

const STATUSES = new Set(['pending', 'active', 'paused', 'blocked', 'done', 'retired'])
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3'])
const MAX_TASKS = 300
const MAX_REPORTS = 6
const MAX_ANNOTATIONS = 30
const TIMELINE_BUDGET_BYTES = 32_000

/** The exact wording the DSH Timeline client sends for its two task controls. */
const CONTROL_TEXT = {
  pause: '请在安全节点暂停此范围内进行中或待开始的任务，并记录原因。保留已保存的进度和现有阻塞状态。如果还有用户要求的其他工作，请继续处理，否则结束本轮。',
  resume: '继续所选范围内的任务，保留进度。先检查阻塞依赖，再将可执行叶任务设为进行中。',
}
const ANNOTATION_REQUEST = '请在安全节点处理用户留言，使用回复引用通过 timeline_reply 保存结果，然后继续当前工作。'
const CONTROL_REPLY_REQUEST = '记录任务状态的变化，再使用回复引用通过 timeline_reply 说明结果或阻碍。'

/** @returns a finite number clamped to [0, 1]. */
function fraction(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
}

/** @returns a timestamp or undefined for an invalid value. */
function timestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** @returns the task's leaf progress, matching DSH's TaskDone units. */
function leafProgress(task) {
  if (task.status === 'done') return 1
  const done = Array.isArray(task.done) ? task.done : []
  return done.length === 2 && typeof done[0] === 'number' && typeof done[1] === 'number' && done[1] > 0
    ? fraction(done[0] / done[1])
    : 0
}

/** The non-retired tree in parent-before-child order, rooted at the virtual root. */
function activeTasks(tasks) {
  const children = new Map()
  for (const task of tasks) {
    if (task === null || typeof task !== 'object' || task.status === 'retired' || typeof task.id !== 'string') continue
    const parent = typeof task.parent === 'string' ? task.parent : null
    const siblings = children.get(parent)
    if (siblings === undefined) children.set(parent, [task])
    else siblings.push(task)
  }
  const out = []
  const seen = new Set()
  const walk = (id) => {
    for (const task of children.get(id) ?? []) {
      if (seen.has(task.id)) continue
      seen.add(task.id)
      out.push(task)
      walk(task.id)
    }
  }
  walk(null)
  return out
}

/**
 * Measure each task and the virtual root with the same weighting as DSH's
 * Timeline client: sibling time shares are normalized by the largest sibling.
 * @param tasks - raw task records from the projection.
 * @returns a map of task id (and null for the root) to progress facts.
 */
export function measureTimelineTasks(tasks) {
  const children = new Map()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (task === null || typeof task !== 'object' || task.status === 'retired' || typeof task.id !== 'string') continue
    const parent = typeof task.parent === 'string' ? task.parent : null
    const siblings = children.get(parent)
    if (siblings === undefined) children.set(parent, [task])
    else siblings.push(task)
  }
  const result = new Map()
  const visit = (id, mode) => {
    const rows = children.get(id)
    if (rows === undefined) return undefined
    const values = rows.map((task) => {
      const value = visit(task.id, task.mode) ?? {
        progress: leafProgress(task),
        remaining: task.status === 'done' || typeof task.remaining !== 'number' ? (task.status === 'done' ? 0 : null) : task.remaining,
        status: task.status,
      }
      result.set(task.id, value)
      return { task, value }
    })
    const shares = rows.map((task) => typeof task.timeShare === 'number' && task.timeShare > 0 ? task.timeShare : 1)
    const largest = Math.max(...shares)
    const total = shares.reduce((sum, share) => sum + share / largest, 0)
    const states = values.map(({ value }) => value.status)
    const status = states.every((state) => state === 'done')
      ? 'done'
      : states.includes('active')
        ? 'active'
        : states.includes('blocked')
          ? 'blocked'
          : states.includes('paused')
            ? 'paused'
            : 'pending'
    const durations = values.map(({ value }) => value.remaining ?? 0)
    const progress = status === 'done'
      ? 1
      : total > 0
        ? Math.min(0.9999, values.reduce((sum, { task, value }) => {
          const share = typeof task.timeShare === 'number' && task.timeShare > 0 ? task.timeShare : 1
          return sum + (share / largest) * value.progress
        }, 0) / total)
        : 0
    const value = {
      progress,
      remaining: values.some(({ value: item }) => item.remaining === null)
        ? null
        : mode === 'parallel' ? Math.max(...durations) : durations.reduce((sum, duration) => sum + duration, 0),
      status,
    }
    result.set(id, value)
    return value
  }
  visit(null, 'serial')
  return result
}

function compactTarget(target) {
  if (target === null || typeof target !== 'object') return null
  if (target.kind === 'report' && typeof target.report === 'string') return { kind: 'report', report: target.report }
  if (target.kind === 'tree' && typeof target.tree === 'string') return { kind: 'tree', tree: target.tree }
  if (target.kind === 'task' && typeof target.tree === 'string' && typeof target.task === 'string') {
    return { kind: 'task', tree: target.tree, task: target.task }
  }
  return null
}

function compactSummary(summary) {
  return {
    progress: (Array.isArray(summary?.progress) ? summary.progress : []).slice(0, 4).map((line) => clip(line, 600)),
    uncertainties: (Array.isArray(summary?.uncertainties) ? summary.uncertainties : []).slice(0, 5).map((line) => clip(line, 600)),
    userActions: (Array.isArray(summary?.userActions) ? summary.userActions : []).slice(0, 5).map((line) => clip(line, 600)),
  }
}

function timelineBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/** Drop less essential detail until the normalized Timeline fits its budget. */
function fitTimeline(view) {
  if (timelineBytes(view) <= TIMELINE_BUDGET_BYTES) return view
  const tasks = () => view.trees.flatMap((tree) => tree.tasks)
  const shortened = () => { view.truncated = true }
  shortened()
  if (timelineBytes(view) <= TIMELINE_BUDGET_BYTES) return view

  for (const task of tasks()) if (task.details) task.details = ''
  if (timelineBytes(view) <= TIMELINE_BUDGET_BYTES) return view

  view.annotations = view.annotations.slice(-8)
  view.reports = view.reports.slice(0, 3)
  if (timelineBytes(view) <= TIMELINE_BUDGET_BYTES) return view

  for (const task of tasks()) {
    if (task.description) task.description = ''
    task.note = clip(task.note, 120)
    task.details = ''
  }
  if (timelineBytes(view) <= TIMELINE_BUDGET_BYTES) return view

  if (view.trees.length > 3) {
    const active = view.trees.find((tree) => tree.id === view.activeTreeId)
    const others = view.trees.filter((tree) => tree !== active).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    view.trees = [...(active === undefined ? [] : [active]), ...others].slice(0, 3)
  }
  for (const tree of view.trees) {
    if (tree.tasks.length > 80) tree.tasks = tree.tasks.slice(0, 80)
  }
  if (timelineBytes(view) <= TIMELINE_BUDGET_BYTES) return view

  view.annotations = []
  view.reports = []
  for (const task of tasks()) {
    delete task.description
    delete task.note
    delete task.details
    delete task.remaining
  }
  while (timelineBytes(view) > TIMELINE_BUDGET_BYTES && view.trees.some((tree) => tree.tasks.length > 20)) {
    for (const tree of view.trees) tree.tasks = tree.tasks.slice(0, Math.ceil(tree.tasks.length / 2))
  }
  if (view.trees.length > 1) {
    const active = view.trees.find((tree) => tree.id === view.activeTreeId)
    if (active !== undefined) view.trees = [active]
  }
  for (const tree of view.trees) {
    if (tree.tasks.length > MAX_TASKS) tree.tasks = tree.tasks.slice(0, MAX_TASKS)
  }
  return view
}

/**
 * Normalize the Timeline projection for the mini-app. All text is bounded and
 * retired tasks are left out of the live tree, matching DSH's task accounting.
 * @param view - the wire timeline view from `sessionProjections`.
 * @returns a compact read model, or undefined when the projection is absent.
 */
export function compactTimelineView(view) {
  if (view === null || typeof view !== 'object' || !Array.isArray(view.trees)) return undefined
  const activeTreeId = typeof view.activeTreeId === 'string' ? view.activeTreeId : null
  const trees = []
  for (const source of view.trees) {
    if (source === null || typeof source !== 'object' || typeof source.id !== 'string') continue
    const allTasks = Array.isArray(source.tasks) ? source.tasks.filter((task) => task !== null && typeof task === 'object') : []
    const measures = measureTimelineTasks(allTasks)
    const root = measures.get(null)
    const shown = activeTasks(allTasks).slice(0, MAX_TASKS)
    const tree = {
      id: source.id,
      title: clip(source.title, 120),
      description: clip(source.description, 320),
      createdAt: timestamp(source.createdAt),
      ...(timestamp(source.lastTaskUpdate) === undefined ? {} : { lastTaskUpdate: timestamp(source.lastTaskUpdate) }),
      status: STATUSES.has(root?.status) ? root.status : 'pending',
      progress: fraction(root?.progress ?? 0),
      remaining: typeof root?.remaining === 'number' ? root.remaining : null,
      taskCount: activeTasks(allTasks).length,
      tasks: shown.map((task) => {
        const measure = measures.get(task.id)
        return {
          id: task.id,
          parent: typeof task.parent === 'string' ? task.parent : null,
          title: clip(task.title, 120),
          description: clip(task.description, 320),
          status: STATUSES.has(task.status) ? task.status : 'pending',
          priority: PRIORITIES.has(task.priority) ? task.priority : null,
          progress: fraction(measure?.progress ?? 0),
          remaining: typeof measure?.remaining === 'number' ? measure.remaining : null,
          note: clip(task.note, 400),
          details: clip(task.details, 2_000),
          ...(timestamp(task.updatedAt) === undefined ? {} : { updatedAt: task.updatedAt }),
        }
      }),
      ...(activeTasks(allTasks).length > shown.length ? { truncatedTasks: true } : {}),
    }
    trees.push(tree)
  }

  const reports = (Array.isArray(view.reports) ? view.reports : [])
    .filter((report) => report !== null && typeof report === 'object' && typeof report.id === 'string')
    .slice()
    .sort((a, b) => (b.end ?? 0) - (a.end ?? 0))
    .slice(0, MAX_REPORTS)
    .map((report) => ({
      id: report.id,
      level: Number.isSafeInteger(report.level) ? report.level : 0,
      start: timestamp(report.start),
      end: timestamp(report.end),
      source: report.source === 'no-activity' ? 'no-activity' : 'model',
      summary: compactSummary(report.summary),
      ...(typeof report.toolCount === 'number' ? { toolCount: report.toolCount } : {}),
    }))

  const annotations = (Array.isArray(view.annotations) ? view.annotations : [])
    .filter((annotation) => annotation !== null && typeof annotation === 'object' && typeof annotation.id === 'string')
    .slice(-MAX_ANNOTATIONS)
    .map((annotation) => ({
      id: annotation.id,
      target: compactTarget(annotation.target),
      text: clip(annotation.text, 1_200),
      createdAt: timestamp(annotation.createdAt),
      reply: annotation.reply && typeof annotation.reply === 'object'
        ? { text: clip(annotation.reply.text, 1_200), createdAt: timestamp(annotation.reply.createdAt) }
        : null,
      ...(annotation.control && typeof annotation.control === 'object'
        ? {
          control: {
            action: annotation.control.action === 'pause' ? 'pause' : 'resume',
            delivery: ['sending', 'accepted', 'unknown'].includes(annotation.control.delivery) ? annotation.control.delivery : 'unknown',
            outcome: annotation.control.outcome && typeof annotation.control.outcome === 'object'
              ? { status: String(annotation.control.outcome.status ?? ''), at: timestamp(annotation.control.outcome.at) }
              : null,
          },
        }
        : {}),
    }))

  return fitTimeline({
    active: true,
    ...(activeTreeId === null ? {} : { activeTreeId }),
    trees,
    reports,
    annotations,
    ...(typeof view.error === 'string' && view.error.length > 0 ? { error: clip(view.error, 500) } : {}),
  })
}

/**
 * Make one size-reducing step on an already compact Timeline view. The snapshot
 * builder calls this before dropping chat messages, so a large task tree cannot
 * evict conversation history. Textual detail goes first, then discussions,
 * reports, secondary trees and finally task rows.
 * @param view - compact view produced by {@link compactTimelineView}.
 * @returns whether anything was reduced; false means the view is already minimal.
 */
export function shrinkTaskTimelineForSnapshot(view) {
  if (view === null || typeof view !== 'object') return false
  const trees = Array.isArray(view.trees) ? view.trees : []
  const tasks = trees.flatMap((tree) => Array.isArray(tree.tasks) ? tree.tasks : [])
  const reduce = () => { view.truncated = true; return true }

  for (const task of tasks) if (task.details) { task.details = ''; return reduce() }
  if (Array.isArray(view.annotations) && view.annotations.length > 0) {
    view.annotations = view.annotations.length === 1
      ? []
      : view.annotations.slice(-Math.ceil(view.annotations.length / 2))
    return reduce()
  }
  if (Array.isArray(view.reports) && view.reports.length > 0) {
    view.reports = view.reports.slice(0, Math.floor(view.reports.length / 2))
    return reduce()
  }
  for (const task of tasks) if (task.description) { task.description = ''; return reduce() }
  for (const task of tasks) if (task.note) { task.note = ''; return reduce() }
  for (const task of tasks) if ('remaining' in task) { delete task.remaining; return reduce() }
  if (trees.length > 1) {
    const active = trees.find((tree) => tree.id === view.activeTreeId) ?? trees[0]
    view.trees = [active]
    return reduce()
  }
  for (const tree of trees) if (Array.isArray(tree.tasks) && tree.tasks.length > 1) {
    tree.tasks = tree.tasks.slice(0, Math.ceil(tree.tasks.length / 2))
    return reduce()
  }
  for (const tree of trees) if (Array.isArray(tree.tasks) && tree.tasks.length > 0) {
    tree.tasks = []
    return reduce()
  }
  for (const tree of trees) if (tree.description) { tree.description = ''; return reduce() }
  if (trees.length > 0) {
    view.trees = []
    return reduce()
  }
  return false
}

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256
}

/** Copy the user-facing context block the DSH Timeline client sends before a request. */
function contextText(annotation, context) {
  const data = context !== null && typeof context === 'object' ? context : {}
  const target = annotation.target
  const lines = []
  if (target.kind === 'report') {
    lines.push(`报告: ${data.start ?? ''} – ${data.end ?? ''} (${target.report})`)
    const summary = data.summary
    if (summary !== null && typeof summary === 'object') {
      if (Array.isArray(summary.progress) && summary.progress.length > 0) lines.push(`进展: ${summary.progress.join(' ')}`)
      if (Array.isArray(summary.uncertainties) && summary.uncertainties.length > 0) lines.push(`待定事项: ${summary.uncertainties.join(' ')}`)
      if (Array.isArray(summary.userActions) && summary.userActions.length > 0) lines.push(`你可以做的事: ${summary.userActions.join(' ')}`)
    }
  } else {
    if (target.kind === 'task') {
      const title = data.taskTitle ? `${data.taskTitle} (${target.task})` : target.task
      lines.push(`任务: ${title}${data.status ? ` · ${data.status}` : ''}`)
    }
    lines.push(`计划: ${data.treeTitle ? `${data.treeTitle} (${target.tree})` : target.tree}`)
    const note = data.note || data.description
    if (note) lines.push(`${data.note ? '最近进展' : '详情'}: ${clip(note, 240)}`)
  }
  lines.push(`回复引用: ${annotation.id}`)
  return lines.join('\n')
}

function promptForAnnotation(annotation, context) {
  return [
    '时间线 · 讨论',
    contextText(annotation, context),
    ANNOTATION_REQUEST,
    `用户留言:\n${annotation.text}`,
  ].join('\n\n')
}

function promptForControl(annotation, context) {
  return [
    '时间线 · 工作控制',
    contextText(annotation, context),
    annotation.text,
    CONTROL_REPLY_REQUEST,
  ].join('\n\n')
}

function actionTarget(payload, allowReport) {
  if (allowReport && validId(payload.reportId)) return { kind: 'report', report: payload.reportId.trim() }
  if (!validId(payload.treeId)) throw new Error('时间线操作缺少任务树 id')
  const tree = payload.treeId.trim()
  if (validId(payload.taskId)) return { kind: 'task', tree, task: payload.taskId.trim() }
  return { kind: 'tree', tree }
}

/**
 * Execute one user Timeline edit through DSH's own TimelineStorage service.
 * Task pauses/resumes and annotations additionally submit the linked prompt to
 * the bound session, matching the official client's order: save first, then
 * admit the prompt, then record whether delivery was accepted.
 * @param deps - `{ ctx, chatId, sessionId, payload, dispatchText }`.
 * @returns the Timeline edit result.
 */
export async function runTimelineAction({ ctx, chatId, sessionId, payload, dispatchText }) {
  const timeline = ctx?.get?.('timeline')
  if (timeline === undefined || typeof timeline.edit !== 'function') throw new Error('当前会话没有启用 DSH 时间线')
  if (!validId(sessionId)) throw new Error('本聊天还没有会话')
  const op = String(payload?.op ?? '')
  const actionId = validId(payload?.id) ? payload.id : randomUUID()

  if (op === 'control') {
    const intent = payload.intent === 'pause' || payload.intent === 'resume' ? payload.intent : undefined
    if (intent === undefined) throw new Error('未知的时间线控制')
    const target = actionTarget(payload, false)
    const result = await timeline.edit({
      action: 'control', sessionId, target, id: randomUUID(), intent,
      text: CONTROL_TEXT[intent],
    })
    if (result?.dispatch === true && result.annotation !== undefined) {
      let delivery = 'unknown'
      try {
        await dispatchText(chatId, promptForControl(result.annotation, result.context), actionId)
        delivery = 'accepted'
      } catch { /* Keep the saved request; delivery will remain unknown. */ }
      await timeline.edit({ action: 'delivery', sessionId, id: result.annotation.id, delivery }).catch(() => {})
    }
    return result
  }

  if (op === 'annotate') {
    const text = String(payload.text ?? '').trim()
    if (text.length === 0) throw new Error('讨论内容不能为空')
    if (text.length > 4_000) throw new Error('讨论内容最多 4000 个字符')
    const target = actionTarget(payload, true)
    const result = await timeline.edit({ action: 'annotate', sessionId, target, id: randomUUID(), text })
    let notified = true
    if (result?.annotation !== undefined && result.annotation.reply === null) {
      try {
        await dispatchText(chatId, promptForAnnotation(result.annotation, result.context), actionId)
      } catch {
        // Saving and admission are separate outcomes; the saved annotation survives either one.
        notified = false
      }
    }
    return { ...result, notified }
  }

  if (op === 'priority') {
    if (!validId(payload.treeId) || !validId(payload.taskId)) throw new Error('优先级操作缺少任务 id')
    const value = payload.priority === null || payload.priority === undefined ? null : String(payload.priority)
    if (value !== null && !PRIORITIES.has(value)) throw new Error(`未知优先级 ${value}`)
    return timeline.edit({
      action: 'priority', sessionId, tree: payload.treeId.trim(), task: payload.taskId.trim(), priority: value,
    })
  }

  if (op === 'remove') {
    if (!validId(payload.treeId)) throw new Error('移除任务树缺少任务树 id')
    return timeline.edit({ action: 'remove', sessionId, tree: payload.treeId.trim() })
  }

  throw new Error(`未知的时间线操作 ${op}`)
}

/** Re-exported for tests of the pure read model. */
export const TIMELINE_CONTROL_TEXT = CONTROL_TEXT

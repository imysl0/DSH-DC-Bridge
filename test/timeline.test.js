import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compactTimelineView, measureTimelineTasks, runTimelineAction, shrinkTaskTimelineForSnapshot, TIMELINE_CONTROL_TEXT } from '../src/timeline.js'

const task = (overrides = {}) => ({
  id: 't1', parent: null, title: 'Task 1', description: 'description', status: 'active',
  done: [0, 2], timeShare: 1, remaining: 100, mode: 'serial', note: 'note', details: 'details',
  priority: null, createdAt: 1, updatedAt: 2, ...overrides,
})

test('compact Timeline view measures a weighted task tree and drops retired work', () => {
  const view = {
    activeTreeId: 'tree-1',
    trees: [{
      id: 'tree-1', title: 'Ship it', description: 'A plan', createdAt: 10, lastTaskUpdate: 20,
      tasks: [
        task({ id: 'root', title: 'Root', priority: 'P1' }),
        task({ id: 'done', parent: 'root', title: 'Done', status: 'done', done: [1, 1], remaining: 0 }),
        task({ id: 'half', parent: 'root', title: 'Half', status: 'active', done: [1, 2], remaining: 50 }),
        task({ id: 'old', parent: null, title: 'Removed', status: 'retired', done: [0, 1] }),
      ],
    }],
    reports: [{
      id: 'r1', level: 0, start: 1, end: 5, source: 'model', toolCount: 3,
      summary: { progress: ['a', 'b'], uncertainties: ['c'], userActions: ['d'] },
    }],
    annotations: [{
      id: 'n1', target: { kind: 'task', tree: 'tree-1', task: 'half' }, text: 'question', createdAt: 30,
      reply: null, control: { action: 'pause', delivery: 'accepted', outcome: null },
    }],
  }

  const compact = compactTimelineView(view)
  assert.equal(compact.active, true)
  assert.equal(compact.activeTreeId, 'tree-1')
  assert.deepEqual(compact.trees[0].tasks.map((entry) => entry.id), ['root', 'done', 'half'])
  assert.equal(compact.trees[0].status, 'active')
  assert.equal(compact.trees[0].progress, 0.75)
  const root = compact.trees[0].tasks.find((entry) => entry.id === 'root')
  const half = compact.trees[0].tasks.find((entry) => entry.id === 'half')
  assert.equal(root.progress, 0.75)
  assert.equal(root.priority, 'P1')
  assert.equal(half.progress, 0.5)
  assert.equal(half.remaining, 50)
  assert.equal(compact.reports[0].summary.progress[0], 'a')
  assert.equal(compact.annotations[0].text, 'question')
  assert.equal(compact.annotations[0].control.action, 'pause')
  assert.equal(compact.trees[0].taskCount, 3)
})

test('Timeline task measurement handles parallel remaining time and unknown estimates', () => {
  const measured = measureTimelineTasks([
    task({ id: 'root', status: 'active', done: [0, 1], timeShare: 1, remaining: null, mode: 'parallel' }),
    task({ id: 'a', parent: 'root', status: 'active', done: [1, 2], remaining: null, mode: 'serial' }),
    task({ id: 'b', parent: 'root', status: 'pending', done: [0, 1], remaining: 90, mode: 'serial' }),
  ])
  assert.equal(measured.get(null).status, 'active')
  assert.equal(measured.get(null).remaining, null)
  const parallel = measureTimelineTasks([
    task({ id: 'root', status: 'active', mode: 'parallel' }),
    task({ id: 'a', parent: 'root', status: 'active', remaining: 30 }),
    task({ id: 'b', parent: 'root', status: 'pending', remaining: 90 }),
  ])
  assert.equal(parallel.get(null).remaining, 90)
})

test('oversized Timeline views are trimmed to the snapshot budget', () => {
  const view = {
    activeTreeId: 'tree-1',
    trees: [{
      id: 'tree-1', title: 'Huge', description: 'd', createdAt: 1,
      tasks: Array.from({ length: 300 }, (_, i) => task({
        id: `task-${i}`, title: `Task ${i}`, details: 'very long details '.repeat(80), note: 'n'.repeat(240), description: 'd'.repeat(160),
      })),
    }],
    reports: [], annotations: [],
  }
  const compact = compactTimelineView(view)
  assert.ok(Buffer.byteLength(JSON.stringify(compact), 'utf8') <= 32_000)
  assert.equal(compact.truncated, true)
})

test('snapshot fitting shrinks optional Timeline detail before giving it up', () => {
  const view = {
    active: true,
    activeTreeId: 'tree-1',
    trees: [
      {
        id: 'tree-1', title: 'Ship it', description: 'tree detail', tasks: [
          task({ id: 'a', title: 'A', description: 'description', note: 'note', details: 'details', remaining: 1 }),
          task({ id: 'b', title: 'B', description: '', note: '', details: '', remaining: null }),
        ],
      },
      { id: 'tree-2', title: 'Other', tasks: [task({ id: 'c', title: 'C' })] },
    ],
    reports: [{ id: 'r', summary: { progress: ['p'], uncertainties: [], userActions: [] } }],
    annotations: [{ id: 'n', text: 'note' }, { id: 'm', text: 'other' }],
  }
  const before = Buffer.byteLength(JSON.stringify(view), 'utf8')
  let steps = 0
  while (shrinkTaskTimelineForSnapshot(view)) steps++
  assert.ok(steps > 0)
  assert.ok(Buffer.byteLength(JSON.stringify(view), 'utf8') < before)
  assert.equal(view.truncated, true)
  assert.deepEqual(view.trees, [])
  assert.deepEqual(view.annotations, [])
  assert.deepEqual(view.reports, [])
  assert.equal(shrinkTaskTimelineForSnapshot(view), false)
})

function fakeTimeline() {
  const calls = []
  const timeline = {
    async edit(input) {
      calls.push(input)
      if (input.action === 'control') {
        return {
          action: 'control',
          annotation: {
            id: 'note-1', target: input.target, text: input.text, reply: null, createdAt: 1,
            control: { action: input.intent, delivery: 'sending', outcome: null },
          },
          dispatch: true,
          context: { treeTitle: 'Ship it', taskTitle: 'Build it', target: input.target },
        }
      }
      if (input.action === 'annotate') {
        return {
          action: 'annotate',
          annotation: { id: 'note-2', target: input.target, text: input.text, reply: null, createdAt: 1 },
          context: { treeTitle: 'Ship it', taskTitle: 'Build it', target: input.target },
        }
      }
      return { action: input.action }
    },
  }
  return { timeline, calls }
}

test('Timeline control saves, prompts the bound session, then records delivery', async () => {
  const fake = fakeTimeline()
  const prompts = []
  const result = await runTimelineAction({
    ctx: { get: (name) => name === 'timeline' ? fake.timeline : undefined },
    chatId: 11, sessionId: 'session-1',
    payload: { id: 'action-1', op: 'control', treeId: 'tree-1', taskId: 'task-1', intent: 'pause' },
    dispatchText: async (chatId, text, actionId) => { prompts.push({ chatId, text, actionId }); return true },
  })
  assert.equal(result.action, 'control')
  assert.equal(fake.calls[0].action, 'control')
  assert.equal(fake.calls[0].target.kind, 'task')
  assert.equal(fake.calls[0].intent, 'pause')
  assert.equal(fake.calls[0].text, TIMELINE_CONTROL_TEXT.pause)
  assert.equal(fake.calls[1].action, 'delivery')
  assert.equal(fake.calls[1].delivery, 'accepted')
  assert.equal(fake.calls[1].id, 'note-1')
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].chatId, 11)
  assert.equal(prompts[0].actionId, 'action-1')
  assert.match(prompts[0].text, /时间线 · 工作控制/)
  assert.match(prompts[0].text, /回复引用: note-1/)
  assert.match(prompts[0].text, /Ship it/)
})

test('Timeline annotation and priority operations use the native service', async () => {
  const fake = fakeTimeline()
  const prompts = []
  await runTimelineAction({
    ctx: { get: (name) => name === 'timeline' ? fake.timeline : undefined },
    chatId: 11, sessionId: 'session-1',
    payload: { id: 'action-2', op: 'annotate', treeId: 'tree-1', taskId: 'task-1', text: 'Please check this' },
    dispatchText: async (_chatId, text) => { prompts.push(text); return true },
  })
  assert.equal(fake.calls[0].action, 'annotate')
  assert.equal(fake.calls[0].text, 'Please check this')
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /时间线 · 讨论/)
  assert.match(prompts[0], /用户留言:\nPlease check this/)

  await runTimelineAction({
    ctx: { get: (name) => name === 'timeline' ? fake.timeline : undefined },
    chatId: 11, sessionId: 'session-1',
    payload: { id: 'action-3', op: 'priority', treeId: 'tree-1', taskId: 'task-1', priority: 'P1' },
    dispatchText: async () => true,
  })
  assert.equal(fake.calls.at(-1).action, 'priority')
  assert.equal(fake.calls.at(-1).priority, 'P1')

  await runTimelineAction({
    ctx: { get: (name) => name === 'timeline' ? fake.timeline : undefined },
    chatId: 11, sessionId: 'session-1',
    payload: { id: 'action-removal', op: 'remove', treeId: 'tree-1' },
    dispatchText: async () => true,
  })
  assert.equal(fake.calls.at(-1).action, 'remove')
  assert.equal(fake.calls.at(-1).tree, 'tree-1')
})

test('Timeline actions fail clearly when the plugin is disabled or input is missing', async () => {
  await assert.rejects(
    runTimelineAction({ ctx: { get: () => undefined }, chatId: 11, sessionId: 's1', payload: { op: 'control' }, dispatchText: async () => true }),
    /没有启用 DSH 时间线/,
  )
  const fake = fakeTimeline()
  await assert.rejects(
    runTimelineAction({
      ctx: { get: (name) => name === 'timeline' ? fake.timeline : undefined },
      chatId: 11, sessionId: 's1', payload: { op: 'annotate', treeId: 'tree-1', text: '   ' }, dispatchText: async () => true,
    }),
    /讨论内容不能为空/,
  )
})

test('a saved Timeline annotation reports when admitting its follow-up failed', async () => {
  const fake = fakeTimeline()
  const result = await runTimelineAction({
    ctx: { get: (name) => name === 'timeline' ? fake.timeline : undefined },
    chatId: 11, sessionId: 'session-1',
    payload: { id: 'action-4', op: 'annotate', treeId: 'tree-1', text: 'Please check this' },
    dispatchText: async () => { throw new Error('session is closed') },
  })
  assert.equal(result.action, 'annotate')
  assert.equal(result.notified, false)
  assert.equal(fake.calls.length, 1, 'the annotation itself was saved')
})

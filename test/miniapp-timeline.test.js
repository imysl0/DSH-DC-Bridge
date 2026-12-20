import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const helperStart = html.indexOf('  /* ---------------- DSH Timeline / 待办自适应 ---------------- */')
const helperEnd = html.indexOf('  function renderComposerDock() {', helperStart)
const turnsStart = html.indexOf('  function timelineTurnsHtml() {')
const turnsEnd = html.indexOf('  function themeRowHtml(', turnsStart)
const escStart = html.indexOf('  function esc(s) {')
const escEnd = html.indexOf('  function ', escStart + 10)
assert.ok(helperStart > 0 && helperEnd > helperStart, 'the adaptive Timeline helpers exist')
assert.ok(turnsStart > 0 && turnsEnd > turnsStart, 'the turn-outline builder exists')
assert.ok(escStart > 0 && escEnd > escStart, 'the HTML escape helper exists')

function createPage(state) {
  const sandbox = {
    state,
    sheet: null,
    T: (text) => text,
    icon: () => '',
    todoSummary: () => '',
    rowOpt: (_icon, label, _sub, attrs, checked) => `<button${attrs} data-checked="${checked === true}">${label}</button>`,
  }
  vm.createContext(sandbox)
  vm.runInContext([
    'var timelineTreeId = "";',
    html.slice(escStart, escEnd),
    html.slice(helperStart, helperEnd),
    html.slice(turnsStart, turnsEnd),
    'this.api = { taskTimelineView, taskTimelineTree, taskTimelineMode, timelinePercent, timelineOrderedTasks, timelineTaskRowsHtml, timelineTaskDetailHtml, timelinePriorityHtml, timelineAnnotateHtml, timelineRemoveHtml, timelineHtml, timelineTaskTreeHtml, timelineControlText };',
  ].join('\n'), sandbox)
  Object.defineProperty(sandbox.api, 'state', {
    get: () => sandbox.state,
    set: (value) => { sandbox.state = value },
  })
  Object.defineProperty(sandbox.api, 'sheet', {
    get: () => sandbox.sheet,
    set: (value) => { sandbox.sheet = value },
  })
  return sandbox.api
}

const task = (overrides = {}) => ({
  id: 'task-1', parent: null, title: 'Write docs', description: 'The description', status: 'active',
  priority: 'P1', progress: 0.5, remaining: 30, note: 'In progress', details: 'Some details', ...overrides,
})

function timelineState(overrides = {}) {
  return {
    todos: [{ content: 'Legacy todo', status: 'in_progress' }],
    timeline: [{ turn: 1, seq: 10, prompt: 'Hello', response: 'World' }],
    stats: { turns: 1, steps: 3 },
    taskTimeline: {
      active: true,
      activeTreeId: 'tree-1',
      trees: [{
        id: 'tree-1', title: 'Ship it', description: 'A plan', createdAt: 1, lastTaskUpdate: 2,
        status: 'active', progress: 0.5, taskCount: 2,
        tasks: [task(), task({ id: 'task-2', parent: 'task-1', title: 'Review <draft>', status: 'paused', progress: 0.25 })],
      }],
      reports: [{
        id: 'report-1', level: 0, start: 1, end: 2, source: 'model',
        summary: { progress: ['Progress line'], uncertainties: ['Open question'], userActions: ['Your action'] },
      }],
      annotations: [{
        id: 'note-1', target: { kind: 'task', tree: 'tree-1', task: 'task-1' }, text: 'Look at <this>',
        createdAt: 3, reply: null,
      }],
    },
    ...overrides,
  }
}

test('the Timeline view automatically prefers an active DSH task tree and falls back to todos', () => {
  const page = createPage(timelineState())
  assert.equal(page.taskTimelineMode(), 'timeline')
  let rendered = page.timelineHtml()
  assert.match(rendered, /Ship it/)
  assert.match(rendered, /Write docs/)
  assert.match(rendered, /Review &lt;draft&gt;/)
  assert.doesNotMatch(rendered, /<draft>/)
  assert.match(rendered, /Progress line/)
  assert.match(rendered, /Open question/)
  assert.match(rendered, /Look at &lt;this&gt;/)
  assert.match(rendered, /tl-control-tree/)
  assert.match(rendered, /tl-remove-open/)
  assert.match(rendered, /对话轮次/)

  page.state = timelineState({ taskTimeline: null })
  assert.equal(page.taskTimelineMode(), 'todos')
  rendered = page.timelineHtml()
  assert.match(rendered, /Legacy todo/)
  assert.match(rendered, /Hello/)
  assert.doesNotMatch(rendered, /tl-control-tree/)

  page.state = timelineState({ taskTimeline: { active: true, trees: [], reports: [], annotations: [] } })
  assert.equal(page.taskTimelineMode(), 'todos')
  rendered = page.timelineHtml()
  assert.match(rendered, /DSH 时间线已启用，但还没有任务树/)
  assert.match(rendered, /Legacy todo/)
})

test('the task tree keeps parent-before-child order and reports progress', () => {
  const page = createPage(timelineState())
  const ordered = page.timelineOrderedTasks(page.state.taskTimeline.trees[0])
  assert.equal(JSON.stringify(ordered.map((row) => `${row.task.id}:${row.depth}`)), '["task-1:0","task-2:1"]')

  const rows = page.timelineTaskRowsHtml(page.state.taskTimeline.trees[0])
  assert.match(rows, /data-tree="tree-1"/)
  assert.match(rows, /data-id="task-2"/)
  assert.match(rows, /padding-left:24px/)
  assert.match(rows, /50%/)
  assert.equal(page.timelinePercent(0.756), 76)
  assert.equal(page.timelinePercent(undefined), 0)

  const paused = createPage(timelineState())
  paused.state.taskTimeline.trees[0].tasks[0] = task({ id: 'task-1', status: 'paused', progress: 0.5 })
  paused.sheet = { kind: 'timeline-task', treeId: 'tree-1', taskId: 'task-1' }
  const detail = paused.timelineTaskDetailHtml()
  assert.match(detail, /data-act="tl-control-task" data-intent="resume"/)
  assert.match(detail, /data-act="tl-priority-open"/)
  assert.match(detail, /data-act="tl-annotate-task"/)
  assert.match(detail, /In progress/)
  assert.match(detail, /Some details/)
  assert.match(detail, /Look at &lt;this&gt;/)

  const done = createPage(timelineState())
  done.state.taskTimeline.trees[0].tasks[0] = task({ status: 'done' })
  done.sheet = { kind: 'timeline-task', treeId: 'tree-1', taskId: 'task-1' }
  assert.doesNotMatch(done.timelineTaskDetailHtml(), /data-act="tl-control-task"/)

  const inherited = createPage(timelineState())
  inherited.state.taskTimeline.trees[0].tasks[1] = task({ id: 'task-2', parent: 'task-1', title: 'Child', priority: null })
  inherited.sheet = { kind: 'timeline-task', treeId: 'tree-1', taskId: 'task-2' }
  assert.match(inherited.timelineTaskDetailHtml(), /P1 · 高 · 继承/)
  assert.match(inherited.timelineTaskRowsHtml(inherited.state.taskTimeline.trees[0]), /tl-priority inherited[^>]*data-priority="P1"/)
  inherited.sheet = { kind: 'timeline-priority', treeId: 'tree-1', taskId: 'task-2' }
  assert.match(inherited.timelinePriorityHtml(), /data-id="" data-checked="true">继承: P1/)
})

test('reports, priorities, tree tabs and the annotation editor are represented in the UI', () => {
  const page = createPage(timelineState())
  page.state.taskTimeline.trees.push({
    id: 'tree-2', title: 'Other plan', description: '', createdAt: 2, status: 'pending', progress: 0, taskCount: 0, tasks: [],
  })
  const rendered = page.timelineHtml()
  assert.match(rendered, /data-act="tl-tree" data-id="tree-1"/)
  assert.match(rendered, /data-act="tl-tree" data-id="tree-2"/)
  assert.match(rendered, /data-act="tl-annotate-report" data-id="report-1"/)

  page.sheet = { kind: 'timeline-priority', treeId: 'tree-1', taskId: 'task-1' }
  const priority = page.timelinePriorityHtml()
  assert.match(priority, /data-id="P0"/)
  assert.match(priority, /data-id="P1"[^>]*data-checked="true"/)
  assert.match(priority, /data-id=""/)

  page.sheet = { kind: 'timeline-annotate', treeId: 'tree-1', taskId: 'task-1' }
  const form = page.timelineAnnotateHtml()
  assert.match(form, /id="timeline-annotation-text"/)
  assert.match(form, /data-act="tl-annotate-save"/)
  assert.match(form, /Write docs/)

  page.sheet = { kind: 'timeline-remove', treeId: 'tree-1' }
  const removal = page.timelineRemoveHtml()
  assert.match(removal, /Ship it/)
  assert.match(removal, /data-act="tl-remove-confirm"/)

  assert.equal(page.timelineControlText({ action: 'pause', delivery: 'accepted', outcome: { status: 'unavailable' } }), '暂停 · 任务已不在计划中')
  assert.equal(page.timelineControlText({ action: 'resume', delivery: 'accepted', outcome: { status: 'superseded' } }), '继续 · 已被新请求替代')
})

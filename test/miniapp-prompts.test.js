import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const dictionary = JSON.parse(html.match(/var I18N_EN = (\{[\s\S]*?\n  \});/)[1])

const start = html.indexOf('  function renderAlerts() {')
const end = html.indexOf('  function renderThinking() {', start)
assert.ok(start > 0 && end > start, 'the alert renderer exists')

/** Build a sandbox with the real alert renderer and click handler. */
function presenter() {
  const sent = []
  const sandbox = {
    state: { status: { question: true, pending: 0 }, prompt: null },
    el: { alerts: { innerHTML: '', hidden: true } },
    alertSelection: { id: '', selected: [] },
    esc: (value) => String(value),
    T: (text) => text,
    sendMessage: (text) => { sent.push(text) },
    Number,
    String,
    Array,
    Math,
    isFinite,
  }
  vm.createContext(sandbox)
  vm.runInContext(html.slice(start, end), sandbox)
  const click = (act, opt) => {
    const target = {
      getAttribute: (name) => name === 'data-alert-act' ? act : name === 'data-opt' ? (opt === undefined ? null : String(opt)) : null,
    }
    sandbox.onAlertsClick({ target: { closest: () => target } })
  }
  return { sandbox, sent, click }
}

test('the mini-app renders pending question options as clickable buttons', () => {
  const { sandbox, sent, click } = presenter()
  assert.match(html, /var VERSION = 'v2\.39';/)
  assert.match(html, /el\.alerts\.addEventListener\('click', onAlertsClick\)/)
  assert.match(html, /data-alert-act="' \+ \(q\.multiSelect \? 'toggle' : 'option'\) \+ '"/)
  sandbox.state.prompt = {
    question: { id: 'q1', question: 'Pick?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false },
  }
  sandbox.renderAlerts()
  const rendered = sandbox.el.alerts.innerHTML
  assert.match(rendered, /Pick\?/)
  assert.match(rendered, /data-alert-act="option" data-opt="0"[^>]*>A<\/button>/)
  assert.match(rendered, /data-alert-act="option" data-opt="1"[^>]*>B<\/button>/)
  assert.equal(sandbox.el.alerts.hidden, false)
  click('option', 1)
  assert.deepEqual(sent, ['B'], 'clicking an option sends its label, which the bot accepts as an answer')
})

test('a multi-select question toggles options and confirms the picked numbers', () => {
  const { sandbox, sent, click } = presenter()
  sandbox.state.prompt = {
    question: { id: 'q2', question: 'Pick many?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] },
  }
  sandbox.renderAlerts()
  assert.match(sandbox.el.alerts.innerHTML, /data-alert-act="toggle"/)
  assert.match(sandbox.el.alerts.innerHTML, /data-alert-act="confirm" disabled/)
  click('toggle', 0)
  click('toggle', 2)
  assert.match(sandbox.el.alerts.innerHTML, /class="alert-opt selected" data-alert-act="toggle" data-opt="0"/)
  assert.match(sandbox.el.alerts.innerHTML, /data-alert-act="confirm">/)
  click('confirm')
  assert.deepEqual(sent, ['1 3'])
  assert.equal(sandbox.alertSelection.id, '')
  assert.deepEqual(Array.from(sandbox.alertSelection.selected), [])
})

test('pending tool approvals get allow and deny buttons', () => {
  const { sandbox, sent, click } = presenter()
  sandbox.state.status = { question: false, pending: 1 }
  sandbox.state.prompt = { approvals: [{ toolName: 'bash', reason: 'ls' }] }
  sandbox.renderAlerts()
  const rendered = sandbox.el.alerts.innerHTML
  assert.match(rendered, /bash/)
  assert.match(rendered, /data-alert-act="allow">允许<\/button>/)
  assert.match(rendered, /data-alert-act="deny">拒绝<\/button>/)
  click('allow')
  click('deny')
  assert.deepEqual(sent, ['/allow', '/deny'])
})

test('new prompt labels have English translations', () => {
  for (const [key, expected] of [['确认选择', 'Confirm selection'], ['直接回复你的答案。', 'Or reply with your answer below.'], ['等待批准：', 'Awaiting approval: '], ['允许', 'Allow'], ['拒绝', 'Deny']]) {
    assert.equal(dictionary[key], expected)
    assert.ok(html.includes(`T('${key}')`), `the translated string is used: ${key}`)
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')

test('switching sessions shows an indeterminate progress bar and sends a stable id', () => {
  assert.match(html, /<div id="session-loading" hidden role="status" aria-live="polite">/)
  assert.match(html, /switchToSession\(row\.getAttribute\('data-id'\) \|\| ''\)/)
  assert.ok(!html.includes("sendCommand('sessions'"), 'the old list-index switch is gone')
  assert.match(html, /function openSessions\(\) \{[\s\S]{0,250}?sendHello\(\);/)
  assert.match(html, /settleSessionSwitch\(p\)/)
  assert.match(html, /function doSend\(\) \{\s*\n\s*if \(sessionSwitch\)/)
  assert.match(html, /el\.input\.disabled = active/)
  assert.match(html, /var locked = \!\!sessionSwitch/)
  assert.match(html, /el\.send\.disabled = locked \|\|/)
  for (const label of ['正在加载会话…', '正在切换会话，请稍候…', '切换会话超时，请重试']) {
    assert.ok(html.includes("T('" + label + "')"), label)
  }
})

const start = html.indexOf('  /* ---------------- 会话切换 ---------------- */')
const end = html.indexOf('  /* ---------------- 视图切换 ---------------- */', start)
assert.ok(start > 0 && end > start, 'the session switch helper block exists')
const helpers = html.slice(start, end)

function switchPage() {
  const posted = []
  const toasts = []
  const cleared = []
  const timers = []
  const attrs = {}
  const blurs = []
  const updateCalls = []
  const button = () => ({ disabled: false })
  const sandbox = {
    state: {
      session: { id: 'session-1' },
      workspaces: [{
        sessions: [
          { id: 'session-1', title: 'One' },
          { id: 'session-2', title: 'Two' },
        ],
      }],
    },
    sessionSwitch: null,
    T: (text) => text,
    uuid: () => `action-${posted.length + 1}`,
    post: (payload) => posted.push(payload),
    goChat: () => {},
    showToast: (text) => toasts.push(text),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: (id) => cleared.push(id),
    el: {
      sessionLoading: { hidden: true },
      sessionLoadingLabel: { textContent: '' },
      chatMain: { setAttribute: (name, value) => { attrs[name] = value } },
      input: { disabled: false, blur: () => blurs.push(true), value: '' },
      plus: button(),
      attach: button(),
      mic: button(),
      chipModel: button(),
      chipEffort: button(),
      chipMode: button(),
      chipCtxToggle: button(),
    },
    updateSendState: () => updateCalls.push(true),
  }
  vm.createContext(sandbox)
  vm.runInContext(helpers, sandbox)
  return { sandbox, posted, toasts, cleared, timers, attrs, blurs, updateCalls }
}

test('the loading bar and composer lock stay until the target session snapshot, its ack, or a timeout', () => {
  const { sandbox, posted, toasts, timers, attrs, blurs, updateCalls } = switchPage()
  assert.equal(sandbox.el.sessionLoading.hidden, true)

  sandbox.switchToSession('session-2')
  assert.equal(posted.length, 1)
  assert.equal(posted[0].v, 1)
  assert.equal(posted[0].id, 'action-1')
  assert.equal(posted[0].type, 'switch-session')
  assert.equal(posted[0].sessionId, 'session-2')
  assert.equal(sandbox.el.sessionLoading.hidden, false)
  assert.equal(sandbox.el.sessionLoadingLabel.textContent, '正在加载会话… · Two')
  assert.equal(attrs['aria-busy'], 'true')
  assert.equal(sandbox.el.input.disabled, true)
  assert.equal(sandbox.el.plus.disabled, true)
  assert.equal(sandbox.el.chipModel.disabled, true)
  assert.ok(blurs.length > 0)
  assert.ok(updateCalls.length > 0)
  assert.equal(timers[0].ms, 30_000)

  sandbox.switchToSession('session-1')
  assert.equal(posted.length, 1, 'a second click while switching is ignored')
  assert.deepEqual(Array.from(toasts), ['正在切换会话，请稍候…'])

  sandbox.settleSessionSwitch({ session: { id: 'session-1' }, acked: ['other'] })
  assert.equal(sandbox.el.sessionLoading.hidden, false, 'an unrelated snapshot keeps the bar')
  assert.equal(sandbox.el.input.disabled, true, 'the composer stays locked on an unrelated snapshot')

  sandbox.settleSessionSwitch({ session: { id: 'session-1' }, acked: ['action-1'] })
  assert.equal(sandbox.sessionSwitch, null, 'an ack for a refused switch clears the bar')
  assert.equal(sandbox.el.sessionLoading.hidden, true)
  assert.equal(attrs['aria-busy'], 'false')
  assert.equal(sandbox.el.input.disabled, false)
  assert.equal(sandbox.el.plus.disabled, false)

  sandbox.switchToSession('session-2')
  sandbox.settleSessionSwitch({ session: { id: 'session-2' }, acked: [] })
  assert.equal(sandbox.sessionSwitch, null, 'the requested session snapshot clears the bar')

  sandbox.switchToSession('session-2')
  timers.at(-1).fn()
  assert.equal(sandbox.sessionSwitch, null, 'a request without a reply times out')
  assert.equal(sandbox.el.input.disabled, false)
  assert.ok(toasts.includes('切换会话超时，请重试'))
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const start = html.indexOf("  var BOOT_STORAGE_KEY = 'dsh-xdc-boot';")
const end = html.indexOf('  /* ---------------- 状态快照 ---------------- */', start)
assert.ok(start > 0 && end > start, 'the boot progress helpers exist')
const helpers = html.slice(start, end)

/** Run the boot helpers with a controllable clock, storage and DOM. */
function page({ now = 1_000 } = {}) {
  const clock = { t: now }
  const store = new Map()
  const classes = new Set(['indeterminate'])
  const timeouts = []
  const intervals = []
  const el = {
    boot: {
      hidden: false,
      style: {},
      classList: {
        toggle(name, on) { if (on) classes.add(name); else classes.delete(name) },
        add(name) { classes.add(name) },
      },
    },
    bootTitle: { textContent: '' },
    bootPhase: { textContent: '' },
    bootBar: { style: {} },
    bootStats: { textContent: '' },
  }
  const sandbox = {
    T: (text) => text,
    el,
    helloTries: 0,
    Date: { now: () => clock.t },
    window: { localStorage: { getItem: (key) => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, value) } },
    TextEncoder,
    setInterval: (fn) => { intervals.push(fn); return intervals.length },
    clearInterval: () => {},
    setTimeout: (fn) => { timeouts.push(fn); return timeouts.length },
    isFinite,
    JSON,
    Number,
    Math,
  }
  vm.createContext(sandbox)
  vm.runInContext(
    helpers + '\nthis.boot = boot; this.paintBoot = paintBoot; this.startBoot = startBoot;' +
    ' this.bootApiReady = bootApiReady; this.bootHelloSent = bootHelloSent;' +
    ' this.bootSnapshot = bootSnapshot; this.finishBoot = finishBoot;' +
    ' this.bootByteSize = bootByteSize; this.bootSizeText = bootSizeText;' +
    ' this.bootSecondsText = bootSecondsText; this.readBootMeta = readBootMeta; this.TF = TF;',
    sandbox,
  )
  return { sandbox, el, classes, clock, store, timeouts, intervals, flushTimeouts: () => { for (const fn of timeouts.splice(0)) fn() } }
}

test('the boot screen is static HTML, so it paints while the script is still parsing', () => {
  const boot = html.indexOf('<div id="boot"')
  const script = html.indexOf('<script>')
  assert.ok(boot > 0 && script > boot, 'the overlay precedes the script')
  for (const id of ['boot-logo', 'boot-title', 'boot-phase', 'boot-track', 'boot-bar', 'boot-stats']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing #' + id)
  }
  assert.match(html, /<div id="boot" class="indeterminate" role="status" aria-live="polite">/)
  assert.match(html, /#boot \{\s*position: fixed;\s*inset: 0;\s*z-index: 90;/)
})

test('waiting phases, elapsed time and the byte/speed figures are shown', () => {
  const { sandbox, el, classes, clock } = page()
  sandbox.paintBoot()
  assert.equal(el.bootTitle.textContent, '紫鲸 DSH 插件')
  assert.equal(el.bootPhase.textContent, '正在等待 Delta Chat 接口…')
  assert.equal(el.bootStats.textContent, '已等待 0.0 s')
  assert.ok(classes.has('indeterminate'), 'no estimate yet, so the bar is indeterminate')

  clock.t = 1_400
  sandbox.bootApiReady()
  assert.equal(el.bootPhase.textContent, '正在连接机器人…')

  clock.t = 1_500
  sandbox.bootHelloSent()
  assert.equal(el.bootPhase.textContent, '正在请求会话状态…')

  clock.t = 4_000
  sandbox.bootSnapshot('x'.repeat(2_048))
  assert.equal(el.bootPhase.textContent, '已收到状态，正在渲染…')
  assert.equal(el.bootBar.style.width, '100%')
  assert.equal(classes.has('indeterminate'), false)
  assert.equal(el.bootStats.textContent, '已接收 2.0 KB · 683 B/s · 3.0 s')
})

test('a previous load duration gives an estimated percentage that never reaches 100 early', () => {
  const { sandbox, el, clock } = page()
  sandbox.boot.prev = { ms: 4_000, bytes: 86_016 }
  clock.t = 1_500
  sandbox.bootApiReady()
  sandbox.bootHelloSent()
  clock.t = 3_500
  sandbox.paintBoot()
  assert.equal(el.bootBar.style.width, '63%')
  assert.match(el.bootStats.textContent, /已等待 2\.5 s/)
  assert.match(el.bootStats.textContent, /上次状态 84 KB 用了 4\.0 s/)
  assert.match(el.bootStats.textContent, /预计 63%/)

  clock.t = 60_000
  sandbox.paintBoot()
  assert.equal(el.bootBar.style.width, '96%', 'the estimate stays below 100 until the snapshot lands')
})

test('the retry counter is visible while the bot has not answered yet', () => {
  const { sandbox, el } = page()
  sandbox.helloTries = 2
  sandbox.bootApiReady()
  sandbox.bootHelloSent()
  sandbox.paintBoot()
  assert.equal(el.bootPhase.textContent, '正在请求会话状态… · 第 2 次重试')
})

test('the measured first load becomes the baseline and the overlay is dismissed', () => {
  const { sandbox, el, classes, clock, store, flushTimeouts } = page()
  clock.t = 1_500
  sandbox.bootApiReady()
  sandbox.bootHelloSent()
  clock.t = 4_500
  sandbox.bootSnapshot('y'.repeat(4_096))
  sandbox.finishBoot(true)
  flushTimeouts()
  flushTimeouts()
  assert.ok(classes.has('hide'))
  assert.equal(el.boot.hidden, true)
  const saved = JSON.parse(store.get('dsh-xdc-boot'))
  assert.equal(saved.bytes, 4_096)
  assert.equal(saved.ms, 3_500)
  const meta = sandbox.readBootMeta()
  assert.equal(meta.ms, 3_500)
  assert.equal(meta.bytes, 4_096)
})

test('cached content dismisses the overlay at once and keeps the previous baseline', () => {
  const { sandbox, el, classes, store, flushTimeouts } = page()
  store.set('dsh-xdc-boot', JSON.stringify({ ms: 3_500, bytes: 4_096, at: 1 }))
  const meta = sandbox.readBootMeta()
  assert.equal(meta.ms, 3_500)
  assert.equal(meta.bytes, 4_096)
  sandbox.finishBoot(false)
  assert.ok(classes.has('hide'))
  flushTimeouts()
  flushTimeouts()
  assert.equal(el.boot.hidden, true)
  assert.equal(store.get('dsh-xdc-boot'), JSON.stringify({ ms: 3_500, bytes: 4_096, at: 1 }), 'a cached open does not overwrite the baseline')
})

test('a client that never injects the webxdc bridge still reaches the app', () => {
  const { sandbox, el, clock, flushTimeouts } = page()
  clock.t = 1_000 + 21_000
  sandbox.paintBoot()
  flushTimeouts()
  flushTimeouts()
  assert.equal(el.boot.hidden, true)
})

test('sizes, durations and placeholders are formatted for the stats line', () => {
  const { sandbox } = page()
  assert.equal(sandbox.bootSizeText(512), '512 B')
  assert.equal(sandbox.bootSizeText(2_048), '2.0 KB')
  assert.equal(sandbox.bootSizeText(86_016), '84 KB')
  assert.equal(sandbox.bootSizeText(2_097_152), '2.0 MB')
  assert.equal(sandbox.bootSizeText(0), '0 B')
  assert.equal(sandbox.bootSecondsText(0.42), '0.4 s')
  assert.equal(sandbox.bootSecondsText(12.6), '13 s')
  assert.equal(sandbox.TF('预计 {pct}%', { pct: 42 }), '预计 42%')
  assert.equal(sandbox.TF('预计 {pct}%', {}), '预计 {pct}%')
  assert.equal(sandbox.bootByteSize('中文'), 6, 'UTF-8 bytes, not characters')
})

test('the startup path either measures a fresh load or trusts the cache', () => {
  assert.match(html, /boot\.prev = readBootMeta\(\);/)
  assert.match(html, /if \(state\) finishBoot\(false\);\s*else startBoot\(\);/)
  assert.match(html, /bootHelloSent\(\);\s*post\(\{ v: 1, id: uuid\(\), type: 'hello' \}\);/)
  assert.match(html, /bootSnapshot\(typeof update\.payload === 'string' \? update\.payload : p\);\s*finishBoot\(true\);/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const realtime = await readFile(new URL('../webxdc/realtime.js', import.meta.url), 'utf8')
const dictionary = JSON.parse(html.match(/var I18N_EN = (\{[\s\S]*?\n  \});/)[1])

const helperStart = html.indexOf('  function liveThinkingForSession() {')
const helperEnd = html.indexOf('  function onUpdate(update, options) {', helperStart)
assert.ok(helperStart > 0 && helperEnd > helperStart, 'the live-thinking reducer exists')
const helperSource = html.slice(helperStart, helperEnd)

function reducer() {
  const sandbox = {
    state: { session: { id: 's1', busy: true }, generatedAt: 1000 },
    liveThinking: null,
    realtimeEnabled: true,
    Date,
    renderThinking() {},
  }
  vm.createContext(sandbox)
  vm.runInContext(helperSource, sandbox)
  return sandbox
}

test('live thinking assembles deltas, detects gaps, and recovers on a new attempt', () => {
  const h = reducer()
  h.onRealtimeThinking({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a1', seq: 0, turn: 1, step: 1, at: 1000 })
  assert.equal(h.liveThinking.text, '')
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 0, text: 'A', at: 1001 })
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 1, text: 'B', at: 1002 })
  assert.equal(h.liveThinking.text, 'AB')
  assert.equal(h.liveThinking.expectedSeq, 2)

  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 1, text: 'duplicate', at: 1003 })
  assert.equal(h.liveThinking.text, 'AB', 'a duplicate delta does not repeat text')
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 3, text: 'gap', at: 1004 })
  assert.equal(h.liveThinking.broken, true, 'a sequence gap stops the partial view')
  assert.equal(h.liveThinking.text, '')
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 3, text: 'still broken', at: 1005 })
  assert.equal(h.liveThinking.text, '')

  h.onRealtimeThinking({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a2', seq: 0, turn: 1, step: 2, at: 1006 })
  assert.equal(h.liveThinking.broken, false)
  assert.equal(h.liveThinking.attemptId, 'a2')
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a2', seq: 0, text: 'next', at: 1007 })
  assert.equal(h.liveThinking.text, 'next')

  // A first delta without its start frame can still be shown, but it is
  // marked as a trailing segment instead of pretending it is the full thought.
  h.liveThinking = null
  h.onRealtimeThinking({ rt: 'think', op: 'clear', sessionId: 's1', at: 1008 })
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a3', seq: 4, text: 'tail', at: 1009 })
  assert.equal(h.liveThinking.partial, true)
  assert.equal(h.liveThinking.text, 'tail')
  h.onRealtimeThinking({ rt: 'think', op: 'clear', sessionId: 's1', at: 1010 })
  assert.equal(h.liveThinking, null)
})

test('a new DSH step appends to the visible thinking text instead of blanking it', () => {
  const h = reducer()
  h.onRealtimeThinking({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a1', seq: 0, turn: 1, step: 1, at: 1000 })
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 0, text: 'first', at: 1001 })
  h.onRealtimeThinking({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a2', seq: 0, turn: 1, step: 2, at: 1002 })
  assert.equal(h.liveThinking.text, 'first', 'a new step does not clear the previous visible text')
  assert.equal(h.liveThinking.attemptId, 'a2')
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a2', seq: 0, text: 'second', at: 1003 })
  assert.equal(h.liveThinking.text, 'first\n\nsecond')

  // A failed attempt contributes only its own segment; abandoning it removes
  // that segment and leaves earlier steps intact.
  h.onRealtimeThinking({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a3', seq: 0, turn: 1, step: 3, at: 1004 })
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a3', seq: 0, text: 'retry me', at: 1005 })
  h.onRealtimeThinking({ rt: 'think', op: 'end', sessionId: 's1', attemptId: 'a3', outcome: 'abandoned', at: 1006 })
  assert.equal(h.liveThinking.text, 'first\n\nsecond')

  // A missing start frame must not replace the text either.
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a4', seq: 0, turn: 1, step: 4, text: 'third', at: 1007 })
  assert.equal(h.liveThinking.text, 'first\n\nsecond\n\nthird')
})

test('live thinking is dropped by turn-end snapshots and ignores other sessions', () => {
  const h = reducer()
  h.onRealtimeThinking({ rt: 'think', op: 'start', sessionId: 's1', attemptId: 'a1', seq: 0, at: 1005 })
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 's1', attemptId: 'a1', seq: 0, text: 'private', at: 1005 })
  assert.equal(h.liveThinking.text, 'private')

  h.prepareLiveThinking({ session: { id: 's1', busy: false }, generatedAt: 999 }, { session: { id: 's1', busy: true } })
  assert.ok(h.liveThinking, 'an older snapshot does not clear newer live text')
  h.prepareLiveThinking({ session: { id: 's1', busy: false }, generatedAt: 1005 }, { session: { id: 's1', busy: true } })
  assert.equal(h.liveThinking, null, 'a newer idle snapshot clears it')

  h.liveThinking = { sessionId: 's1', attemptId: 'x', text: 'kept', expectedSeq: 0, serverAt: 1, broken: false }
  h.onRealtimeThinking({ rt: 'think', op: 'delta', sessionId: 'other', attemptId: 'x', seq: 0, text: 'must not appear', at: 1100 })
  assert.equal(h.liveThinking.text, 'kept')
})

test('the mini-app keeps thinking opt-in while always connecting realtime for progress, and caches no Think content', () => {
  assert.match(html, /<script src="realtime\.js"><\/script>/)
  assert.match(html, /id="thinking-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="thinking-body"/)
  assert.match(html, /id="thinking-badge"[^>]*hidden>实时 · P2P<\/span>/)
  assert.match(html, /id="thinking-text"><\/pre>/)
  assert.match(html, /function realtimeStatusText\(\)/)
  assert.match(html, /data-act="realtime-toggle"/)
  assert.match(html, /if \(act === 'realtime-toggle'\) \{[\s\S]*?realtimeEnabled = !realtimeEnabled;[\s\S]*?saveRealtimePref\(\);[\s\S]*?if \(realtimeEnabled && realtime\) realtime\.retry\(\);/)
  assert.match(html, /if \(realtime\) realtime\.retry\(\)/)
  assert.match(html, /realtime = window\.DSHRealtime\.create\(\{ onChange: onRealtimePhase, onThinking: onRealtimeThinking, onSnapshot: onRealtimeSnapshot \}\)/)
  assert.match(html, /realtime\.setEnabled\(true\);/)
  assert.match(html, /function onRealtimeSnapshot\(payload\)/)
  assert.match(realtime, /frame\.rt === 'snap' && phase === 'connected' && frame\.payload/)
  assert.match(html, /window\.localStorage\.getItem\(RT_STORAGE_KEY\) === '1'/)
  assert.match(html, /window\.localStorage\.setItem\(RT_STORAGE_KEY, '1'\)/)
  assert.match(html, /function saveCache\(\) \{[\s\S]*?JSON\.stringify\(state\)/)
  assert.ok(!html.slice(html.indexOf('function saveCache()'), html.indexOf('function ackPending')).includes('liveThinking'), 'reasoning is never written to the snapshot cache')
  assert.match(realtime, /joinRealtimeChannel/)
  assert.match(realtime, /rt: 'hello', nonce: nonce/)
  assert.match(realtime, /rt: 'ping', nonce: nonce/)
  assert.match(realtime, /fallback\('heartbeat-timeout'\)/)
  assert.match(realtime, /connectTimeoutMs: 20000/)
  assert.match(realtime, /scope: SCOPE/)
  assert.match(realtime, /var SCOPE = 'dsh-dc-rt'/)
  assert.match(html, /if \(open && \(wasBodyHidden \|\| atBottom\)\) el\.thinkingBody\.scrollTop = el\.thinkingBody\.scrollHeight/)
})

test('new live-thinking labels have English copy', () => {
  for (const label of [
    '实时 · P2P', '仅显示实时连接后的片段，不保存。', '实时思考 · 实验性',
    '实时思考（P2P，实验性）', '正在尝试 P2P 实时连接…',
    'P2P 实时连接已建立；思考内容只留在本次页面。',
    'P2P 连接不可用，已回退到常规状态同步。',
    '当前客户端不支持 webxdc 实时通道。',
    '小程序切到后台时暂停实时连接；回到前台会重试。',
    '实时通道会在连接成功后自动用于不保存的进度更新；开启后显示思考内容。',
    '实时通道已连接（进度不保存）；开启后在此处显示思考内容。',
    '实时通道用于不保存的进度与思考内容；关键状态、命令和回答仍走 update 通道并保存。',
    '实时思考中断，等待下一段内容。',
  ]) {
    assert.equal(typeof dictionary[label], 'string', `missing English string for ${label}`)
    assert.ok(html.includes(`T('${label}')`), `the translated string is not used: ${label}`)
  }
})

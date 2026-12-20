import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const mapSource = html.match(/var I18N_EN = (\{[\s\S]*?\n  \});/)
assert.ok(mapSource, 'the mini-app English dictionary exists')
const dictionary = JSON.parse(mapSource[1])

const helperStart = html.indexOf('  function formatStatsDuration(ms) {')
const helperEnd = html.indexOf('  function contextShort(context) {', helperStart)
assert.ok(helperStart > 0 && helperEnd > helperStart, 'the stats formatting helpers exist')
const helperSource = html.slice(helperStart, helperEnd)

function helpers(language) {
  const sandbox = {
    T: language === 'en' ? (text) => dictionary[text] ?? text : (text) => text,
  }
  vm.createContext(sandbox)
  vm.runInContext(helperSource, sandbox)
  return sandbox
}

const sample = { turns: 141, steps: 2924, llmMs: 45_775_000, toolMs: 10_203_000, ttftMs: 6_300_000, ttftSteps: 1000, decodeMs: 27_452_039, decodeTokens: 2_417_739 }

test('session statistics use DSH duration and TPS formatting in both languages', () => {
  const zh = helpers('zh')
  assert.equal(zh.formatStatsDuration(sample.llmMs), '762分55秒')
  assert.equal(zh.formatStatsDuration(sample.toolMs), '170分3秒')
  assert.equal(zh.formatStatsDuration(sample.ttftMs / sample.ttftSteps), '6.3秒')
  assert.equal(zh.sessionSpeedText(sample), '88 tok/s')
  assert.equal(zh.sessionCountsText(sample), '141 轮 2924 步')

  const en = helpers('en')
  assert.equal(en.formatStatsDuration(sample.llmMs), '762m55s')
  assert.equal(en.formatStatsDuration(sample.toolMs), '170m3s')
  assert.equal(en.formatStatsDuration(sample.ttftMs / sample.ttftSteps), '6.3s')
  assert.equal(en.sessionSpeedText(sample), '88 tok/s')
  assert.equal(en.sessionCountsText(sample), '141 turns 2924 steps')
  assert.equal(en.sessionSpeedText({}), null)
})

test('the mini-app exposes the compact speed-only session stats button and its detail sheet', () => {
  assert.match(html, /id="dock-activity"[^>]*><span id="dock-activity-ico"><\/span><span id="dock-activity-text"><\/span><\/button>/)
  assert.ok(html.indexOf('id="dock-activity"') < html.indexOf('id="dock-usage"'), 'stats button sits before token usage')
  assert.match(html, /el\.dockActivityIco\.innerHTML = icon\('gauge-outline'\)/)
  assert.ok(html.includes('"gauge-outline":') && html.includes('M3.4041 13.096'), 'the DSH gauge icon artwork is embedded')
  assert.match(html, /el\.dockActivityText\.textContent = speedText;/)
  assert.match(html, /el\.dockActivity\.hidden = speedText === null;/)
  assert.match(html, /el\.dockActivity\.addEventListener\('click'[\s\S]*?kind: 'session-stats'/)
  assert.match(html, /function sessionStatsHtml\(\)/)
  assert.match(html, /sheet\.kind === 'session-stats'/)
  for (const label of ['模型用时', '工具调用用时', '首 token 平均（TTFT）', '输出速度（TPS）']) {
    assert.equal(typeof dictionary[label], 'string', `missing English label for ${label}`)
  }
})

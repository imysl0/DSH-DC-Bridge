import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')

test('mini-app composer has a plus button that opens the add/command sheet', () => {
  assert.match(html, /<button id="btn-plus"[^>]*aria-label="添加与指令"[^>]*><\/button>/)
  assert.match(html, /el\.plus\.addEventListener\('click', function \(\) \{ openSheet\(\{ kind: 'menu', from: 'plus' \}\); \}\);/)
  assert.match(html, /if \(sheet\.kind === 'menu'\) return sheet\.from === 'plus' \? T\('添加与指令'\) : T\('菜单'\);/, 'the sheet title goes through the language helper')
})

test('the add/command sheet exposes attach, voice and command actions', () => {
  for (const act of ['attach-image', 'attach-file', 'record-voice', 'ctxtoggle', 'help']) {
    assert.ok(html.includes('data-act="' + act + '"'), act + ' row missing')
  }
  assert.match(html, /if \(act === 'attach-image'\) \{ closeSheet\(\); pickImage\(\); return; \}/)
  assert.match(html, /if \(act === 'attach-file'\) \{ closeSheet\(\); pickFile\(\); return; \}/)
  assert.match(html, /if \(act === 'record-voice'\) \{ closeSheet\(\); toggleRecording\(\); return; \}/)
  assert.match(html, /if \(act === 'help'\) \{ closeSheet\(\); sendCommand\('help', ''\); return; \}/)
  assert.match(html, /'<div class="sheet-section">添加<\/div>'/)
  assert.match(html, /'<div class="sheet-section">指令<\/div>'/)
  assert.match(html, /<input id="file-any" type="file" multiple hidden \/>/)
})

test('v2.13 composer has one rounded card, a dock and the stop/send toggle', () => {
  assert.match(html, /<div id="composer-card">[\s\S]*?<textarea id="input"/)
  assert.match(html, /<div id="composer-dock">/)
  assert.match(html, /id="dock-context-pct"/)
  assert.match(html, /var locked = \!\!sessionSwitch;[\s\S]{0,120}var stop = !locked && busy && text\.length === 0 && !ready;/)
  assert.match(html, /el\.send\.classList\.toggle\('stop', stop\)/)
  assert.match(html, /function onSendClick\(\)[\s\S]*?sendCommand\('stop', ''\)/)
  const right = html.slice(html.indexOf('<div class="tool-group tool-right"'), html.indexOf('<input id="file-image"'))
  assert.ok(right.indexOf('id="btn-mic"') < right.indexOf('id="btn-send"'), 'microphone sits before the send button')
  assert.ok(html.indexOf('id="btn-plus"') < html.indexOf('id="btn-mic"'))
})

test('drawer, settings themes, goal/plan/compact, plugins, timeline and todos are wired', () => {
  assert.match(html, /<div id="drawer-mask" hidden>/)
  assert.match(html, /id="sessions-foot"[\s\S]*?id="drawer-plugins"[\s\S]*?id="drawer-settings"/)
  assert.match(html, /document\.getElementById\('btn-menu'\)\.addEventListener\('click', openSessions\)/)
  assert.match(html, /themeRowHtml\('beige', T\('护眼米色'\), T\('暖米色底、深色字，低刺激'\)\)/)
  assert.match(html, /data-act="goal"/)
  assert.match(html, /data-act="plan-toggle"/)
  assert.match(html, /data-act="compact-open"/)
  assert.match(html, /data-act="plugins-refresh"/)
  assert.match(html, /data-act="plugin-confirm-go"/)
  assert.match(html, /kind: 'plugin-confirm'/)
  assert.match(html, /function timelineHtml\(\)/)
  assert.match(html, /function renderTodos\(\)/)
  assert.match(html, /capabilities\.plugins !== true/)
})

test('reply copy/fullscreen actions and image lightbox hooks are present, with fullscreen in the old retry slot', () => {
  const actionStart = html.indexOf('actions = \'<div class="msg-actions">')
  const usageStart = html.indexOf('if (typeof m.usage === \'string\'', actionStart)
  assert.ok(actionStart > 0 && usageStart > actionStart)
  const actionBlock = html.slice(actionStart, usageStart)
  assert.ok(actionBlock.includes('data-msg-copy'))
  assert.ok(actionBlock.includes('data-msg-full'))
  assert.equal(actionBlock.includes('data-msg-retry'), false)
  assert.match(html, /data-msg-copy=/)
  assert.match(html, /data-msg-full=/)
  assert.match(html, /function copyToClipboard\(text\)/)
  assert.match(html, /function messageImagesHtml\(/)
  assert.match(html, /imageClass \|\| 'msg-image'/)
  assert.match(html, /function openImageView\(src, imageId\)/)
})

test('access modes use DSH\'s Chinese labels and permission glyphs', () => {
  for (const [value, label] of [
    ['read-only', '仅可查看'],
    ['workspace-write', '工作区内修改'],
    ['danger-full-access', '完全权限'],
    ['auto', '自动审查'],
  ]) assert.ok(html.includes("'" + value + "'") && html.includes("return T('" + label + "')"), value + ' label missing')
  assert.match(html, /rowOpt\(permissionKey\(entry\.value\), permissionName\(entry\.value, entry\.name\), ''/)
  assert.match(html, /entry\.value === 'auto' \? 'EXP' : ''/)
  assert.match(html, /permissionIcon\(c && c\.mode \? c\.mode\.value : null, true\)/)
  assert.match(html, /permissionName\(c\.mode\.value, c\.mode\.name\)/)
  assert.match(html, /\.so-badge \{/)
})

test('the bottom dock owns the clickable context meter and token usage', () => {
  assert.ok(!html.includes('id="chip-context"'), 'the duplicate composer context chip is gone')
  assert.match(html, /id="dock-usage"[\s\S]*?id="dock-cost"[\s\S]*?id="dock-context"/)
  assert.match(html, /id="dock-context"[^>]*><span id="dock-context-ico"><\/span><span id="dock-context-pct"><\/span><\/button>/)
  assert.ok(!/id="dock-context"[^>]*>.*上下文/.test(html.slice(html.indexOf('id="composer-dock"'), html.indexOf('id="file-image"'))), 'the dock button has no 上下文 label')
  assert.match(html, /el\.dockContext\.addEventListener\('click'[\s\S]*?kind: 'context-usage'/)
  assert.match(html, /el\.dockUsage\.addEventListener\('click'[\s\S]*?kind: 'token-usage'/)
  assert.match(html, /function contextUsageHtml\(\)/)
  assert.match(html, /function tokenUsageHtml\(\)/)
  assert.match(html, /state\.contextPressure/)
  assert.match(html, /state\.tokenCost/)
  assert.match(html, /\.metric-swatch\.system|\.metric-seg\.system/)
  assert.ok(html.includes("usageText += ' · ' + usage.cacheHitPercent + '%';"), 'the compact dock shows the cache-hit percentage only')
  assert.ok(!html.includes("' · 缓存命中 '"))
  assert.ok(html.includes("el.dockCost.textContent = cost.text.replace(/^≈\\s*/, '');"), 'the compact dock shows the plain money amount')
  assert.ok(!html.includes("el.dockCost.textContent = '累计消费 ' + cost.text"))
})

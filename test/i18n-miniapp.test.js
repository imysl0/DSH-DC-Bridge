import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')

const helperStart = html.indexOf('  function detectDeltaChatLanguage() {')
const helperEnd = html.indexOf('  /* DSH 图标的 SVG artwork', helperStart)
assert.ok(helperStart > 0 && helperEnd > helperStart, 'the language helper block exists')
const helperSource = html.slice(helperStart, helperEnd)

function resolved(navigatorLanguage, preference) {
  const sandbox = {
    APP_LANG: 'zh',
    I18N_EN: { '输入消息…': 'Type a message…' },
    state: preference === undefined ? null : { settings: { language: preference } },
    window: { navigator: { language: navigatorLanguage } },
    document: { documentElement: { lang: '' } },
  }
  vm.createContext(sandbox)
  vm.runInContext(helperSource, sandbox)
  return JSON.parse(JSON.stringify(vm.runInContext(
    'applyLanguageFromState(); ({ language: APP_LANG, htmlLang: document.documentElement.lang, placeholder: T("输入消息…") })',
    sandbox,
  )))
}

test('the mini-app follows Delta Chat language, falls back to Chinese, and allows an explicit override', () => {
  assert.deepEqual(resolved('en-US'), { language: 'en', htmlLang: 'en', placeholder: 'Type a message…' })
  assert.deepEqual(resolved('zh-CN'), { language: 'zh', htmlLang: 'zh-CN', placeholder: '输入消息…' })
  assert.deepEqual(resolved('fr-FR'), { language: 'zh', htmlLang: 'zh-CN', placeholder: '输入消息…' }, 'unsupported UI language falls back to Chinese')
  assert.deepEqual(resolved('en-US', 'zh'), { language: 'zh', htmlLang: 'zh-CN', placeholder: '输入消息…' })
  assert.deepEqual(resolved('zh-CN', 'en'), { language: 'en', htmlLang: 'en', placeholder: 'Type a message…' })
  assert.deepEqual(resolved('en-US', 'auto'), { language: 'en', htmlLang: 'en', placeholder: 'Type a message…' })
})

test('the mini-app settings expose language and persist the choice', () => {
  assert.match(html, /function languageRowHtml\(value, label, sub\)/)
  assert.match(html, /data-act="language" data-id="' \+ value \+ '"/)
  assert.match(html, /languageRowHtml\('auto', T\('跟随 Delta Chat 的语言'\)/)
  assert.match(html, /languageRowHtml\('zh', T\('简体中文'\)/)
  assert.match(html, /languageRowHtml\('en', T\('English'\)/)
  assert.match(html, /if \(act === 'language'\) \{[\s\S]*?key: 'language', value: id[\s\S]*?state\.settings\.language = id[\s\S]*?renderAll\(\)/)
})

test('both mini-app language labels and the new switch copy have English strings', () => {
  const mapStart = html.indexOf('  var I18N_EN = ')
  const mapEnd = html.indexOf('\n  };', mapStart) + 5
  const sandbox = {}
  vm.createContext(sandbox)
  vm.runInContext(html.slice(mapStart, mapEnd) + '\nthis.map = I18N_EN', sandbox)
  const map = sandbox.map
  for (const key of [
    '输入消息…', '<div class="sheet-section">语言</div>', '跟随 Delta Chat 的语言', '简体中文', 'English',
    '使用 Delta Chat 的界面语言；无法判断时使用中文', '始终使用简体中文', '始终使用英文',
    '发送文件', '一次可选择多个文件', '文件已发出，等待机器人接收…', '文件是空的',
    '文件已加入附件，点发送键发送', '已选择多个文件，点发送键发送', '部分文件已加入附件，点发送键发送',
    '文件发送失败：', 'KB），换一个小一点的文件再试', '" aria-label="移除文件">×</button></div>',
    '正在加载会话…', '正在切换会话，请稍候…', '切换会话超时，请重试', '找不到这个会话，请刷新列表',
  ]) assert.equal(typeof map[key], 'string', `missing English string for ${key}`)
  assert.equal(map['简体中文'], 'Simplified Chinese')
  assert.match(map['<div class="sheet-section">语言</div>'], />Language</)
})

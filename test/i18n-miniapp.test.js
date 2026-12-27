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
    '<div class="file-hint">文件超过 5MB，已发到聊天页，请在那里查看或转发。</div>',
    '下载失败：', '请重试', '下载中…', '<div class="file-progress">文件已准备好在本地。</div>',
    '下载', '转发…', '下载启动失败，请尝试转发。', '当前客户端不支持转发。',
    '转发失败：', '请选择目标聊天并发送。', '这个文件请在聊天页查看。', '当前客户端无法下载文件。',
    '下载超时，请重试', '文件没有到齐', '文件大小不匹配', '文件校验失败', '下载失败',
    '文件大小异常', '文件分片不一致',
    '<div class="sheet-section">回答显示</div>', '聊天页和小程序都显示助手回答（默认）',
    '聊天页不再出现回答文字', '小程序里不显示助手回答气泡',
    '<div class="sheet-section">通知显示</div>', '聊天页和小程序都收到系统通知',
    '聊天页不再收到系统通知', '小程序不再收到系统通知',
    '<div class="sheet-note">通知包括会话切换、目标、上传缺片、镜像消息、提问与审批等；命令回执只回到你操作的地方。</div>',
    '<div class="sheet-section">文件显示</div>',
    '聊天页收到附件，小程序显示可下载文件卡片',
    '聊天页不再收到附件，小程序显示可下载文件卡片',
    '附件只发到聊天页，小程序不显示文件卡片',
    '<div class="sheet-note">超过 5MB 的文件始终发到聊天页，并在小程序显示不可下载的提示。文件显示设置只影响之后的新文件。</div>',
    '<div class="sheet-section">处理过程</div>', '显示处理过程',
    '显示工作表情 ⏳/👀 和子助手进度', '不显示工作表情和子助手进度',
    '已发送', '发送超时，请重试', '">⚠ 发送失败 · 点击重试</span></div>',
    '全屏', '退出', '退出全屏', '正在加载高清图片…',
    '原图加载失败，显示缩略图', '原图加载超时，显示缩略图',
    '当前客户端无法加载原图', '这条消息没有可显示的内容。',
    '添加工作区', '添加工作区…', '电脑上的绝对路径', '请输入目录路径', '正在添加工作区…',
    '<div class="sheet-note">输入电脑上已有目录的绝对路径（例如 D:/code/my-project）。目录不会自动创建。</div>',
    '紫鲸 DSH 插件', '正在启动界面…', '正在等待 Delta Chat 接口…', '正在连接机器人…',
    '正在请求会话状态…', '已收到状态，正在渲染…', '已等待 {t}', '已接收 {size} · {speed}/s · {t}',
    '上次状态 {size} 用了 {t}', '预计 {pct}%', '第 {n} 次重试',
    '小程序没能完成加载', '小程序出错：', '未知错误', '重试',
    '小程序实例', '收到新消息', '旧实例仍在发更新', '消息已删除', '来自 ',
  ]) assert.equal(typeof map[key], 'string', `missing English string for ${key}`)
  assert.equal(map['简体中文'], 'Simplified Chinese')
  assert.match(map['<div class="sheet-section">语言</div>'], />Language</)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')

test('mini-app composer has a plus button that opens the add/command sheet', () => {
  assert.match(html, /<button id="btn-plus"[^>]*aria-label="添加与指令"[^>]*><\/button>/)
  assert.match(html, /el\.plus\.addEventListener\('click', function \(\) \{ openSheet\(\{ kind: 'menu', from: 'plus' \}\); \}\);/)
  assert.match(html, /if \(sheet\.kind === 'menu'\) return sheet\.from === 'plus' \? '添加与指令' : '菜单';/)
})

test('the add/command sheet exposes attach, voice and command actions', () => {
  for (const act of ['attach-image', 'record-voice', 'ctxtoggle', 'help']) {
    assert.ok(html.includes('data-act="' + act + '"'), act + ' row missing')
  }
  assert.match(html, /if \(act === 'attach-image'\) \{ closeSheet\(\); pickImage\(\); return; \}/)
  assert.match(html, /if \(act === 'record-voice'\) \{ closeSheet\(\); toggleRecording\(\); return; \}/)
  assert.match(html, /if \(act === 'help'\) \{ closeSheet\(\); sendCommand\('help', ''\); return; \}/)
  assert.match(html, /'<div class="sheet-section">添加<\/div>'/)
  assert.match(html, /'<div class="sheet-section">指令<\/div>'/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')

test('message display has independent answer, notification, file and progress controls', () => {
  assert.match(html, /deliveryChoices\('delivery', answer,/)
  assert.match(html, /deliveryChoices\('notifyDelivery', notify,/)
  assert.match(html, /deliveryChoices\('fileDelivery', file,/)
  assert.match(html, /data-act="pick-delivery" data-key="' \+ key \+ '" data-id="both"/)
  assert.match(html, /var deliveryKey = t\.getAttribute\('data-key'\) \|\| 'delivery'/)
  assert.match(html, /data-act="progress-toggle"/)
  assert.match(html, /key: 'showProgress', value: progressOn \? 'false' : 'true'/)
  assert.match(html, /超过 5MB 的文件始终发到聊天页/)
  assert.match(html, /if \(act === 'progress-toggle'\)/)
})

test('assistant bubbles share a width ceiling, while short replies stay content-sized', () => {
  assert.match(html, /\.msg\.assistant \.bubble \{ max-width: 87%; \}/)
  const rule = /\.msg\.assistant \.bubble \{([^}]*)\}/.exec(html)?.[1] ?? ''
  assert.ok(!/(?:^|;)\s*width\s*:/.test(rule), 'assistant bubbles must not be forced to a fixed width')
})

test('every answer action row shows compact usage and a fullscreen control, not just the latest', () => {
  assert.match(html, /typeof m\.usage === 'string'/)
  assert.match(html, /class="msg-usage"/)
  assert.equal(html.includes('m.usageTitle'), false)
  assert.equal(html.includes('lastAssistant'), false)
  assert.match(html, /if \(role === 'assistant' && m\.id !== undefined\)/)
  assert.match(html, /data-msg-full="' \+ esc\(m\.id\)/)
  assert.match(html, /function openMessageView\(id\)/)
  assert.match(html, /messageImagesHtml\(found, 'msg-view-images', 'msg-view-image'\)/)
})

test('fullscreen mode hides the mini-app chrome and floats its exit at bottom-right', () => {
  assert.match(html, /#msg-view \{ position: absolute; inset: 0; z-index: 65;/)
  assert.match(html, /#msg-view-exit \{[^}]*right: 16px; bottom: calc\(14px \+ env\(safe-area-inset-bottom\)\)/)
  assert.match(html, /<div id="msg-view" role="dialog" aria-modal="true" aria-label="消息全屏阅读" hidden>/)
  assert.match(html, /el\.msgViewExit\.addEventListener\('click', closeMessageView\)/)
})

test('image file cards auto-fetch and the full-size viewer re-requests the original image', () => {
  assert.match(html, /function autoFetchImageFiles\(\)/)
  assert.match(html, /autoFetchImageFiles\(\)\s*;/)
  assert.match(html, /requestFileDownload\(file\.id, 'inline'\)/)
  assert.match(html, /class="file-image-preview"/)
  assert.match(html, /type: 'image-request', imageId: imageId/)
  assert.match(html, /data-image-id="' \+ esc\(img\.id\) \+ '"/)
})

test('the new-session workspace picker can add an existing host directory', () => {
  assert.match(html, /data-act="ns-workspace-add"/)
  assert.match(html, /function newWorkspaceHtml\(\)/)
  assert.match(html, /id="workspace-path"/)
  assert.match(html, /if \(act === 'ws-add-save'\)/)
  assert.match(html, /type: 'workspace-create', path: wsPath/)
  assert.match(html, /sheet\.workspacePath = e\.target\.value/)
})

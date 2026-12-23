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

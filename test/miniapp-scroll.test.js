import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const html = await readFile(new URL('../webxdc/index.html', import.meta.url), 'utf8')
const start = html.indexOf('  function keepBottomAfterLayout()')
const end = html.indexOf('\n  }', start) + 4
assert.ok(start > 0 && end > start, 'the post-layout bottom keeper exists')
const helper = html.slice(start, end)

function follow(stickBottom) {
  const sandbox = { stickBottom, calls: 0, scrollToBottomInstant() { sandbox.calls += 1 } }
  vm.createContext(sandbox)
  vm.runInContext(helper + '\nthis.keepBottomAfterLayout = keepBottomAfterLayout', sandbox)
  sandbox.keepBottomAfterLayout()
  return sandbox.calls
}

test('image decode and composer resize keep following only while the reader is at the bottom', () => {
  assert.equal(follow(true), 1)
  assert.equal(follow(false), 0)
  assert.match(html, /el\.messages\.addEventListener\('load', keepBottomAfterLayout, true\)/)
  assert.match(html, /new ResizeObserver\(keepBottomAfterLayout\)/)
  assert.match(html, /followBottomObserver\.observe\(el\.messages\)/)
  assert.match(html, /followBottomObserver\.observe\(el\.chatMain\)/)
})

test('switching to another session opens it at the newest messages', () => {
  assert.match(html, /closeImageView\(\);\s*stickBottom = true;\s*newWhileUp = false;/)
})

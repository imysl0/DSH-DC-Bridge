import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReactions } from '../src/reactions.js'
import { createHelpers } from '../src/helpers.js'

test('showProgress=false suppresses new working reactions', async () => {
  const reactions = []
  const store = { webxdcPref: () => ({ showProgress: false }) }
  const tracker = createReactions({
    ctx: {},
    getStore: () => store,
    getRuntime: () => ({ accountId: 1, dc: { rpc: { sendReaction: async (...args) => { reactions.push(args) } } } }),
    reportError: () => {},
  })
  await tracker.mark(11, 501, '⏳')
  assert.deepEqual(reactions, [])
})

test('showProgress=false suppresses the helper status board', async () => {
  const sent = []
  const agents = new Map([
    ['parent', { session: { header: { parentSession: undefined } } }],
    ['child', { session: { header: { parentSession: 'parent' } } }],
  ])
  const store = {
    webxdcPref: () => ({ showProgress: false }),
    chatOfSession: (sessionId) => sessionId === 'parent' ? 11 : undefined,
  }
  const helpers = createHelpers({
    ctx: { get: (name) => name === 'agents' ? { get: (id) => agents.get(id) } : undefined },
    getStore: () => store,
    getRuntime: () => ({ dc: { rpc: { sendReaction: async () => {} } } }),
    outbound: {
      queueOut: async (_chatId, task) => task(),
      sendText: async (...args) => { sent.push(args) },
    },
    currentTurn: () => ({ ours: true }),
    reportError: () => {},
    now: () => 1_700_000_000_000,
  })
  await helpers.onStart({ id: 'child', runId: 'run-1' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(sent, [])
  helpers.dispose()
})

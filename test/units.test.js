import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseCommand, helpText, COMMANDS } from '../src/commands.js'
import { ensureAccount, viewTypeOf } from '../src/core.js'
import { DEFAULT_RELAYS } from '../src/constants.js'
import { allowedEntry, normalizeFingerprint, senderLine, shortFingerprint, vcardFingerprint } from '../src/identity.js'
import { composePrompt, describeQuote } from '../src/inbound.js'
import { ensureSpeechReady, voicePromptInfo } from '../src/voice.js'
import { parseAnswer, questionText } from '../src/prompts.js'
import { openState } from '../src/state.js'
import { workspaceDirectory } from '../src/sessions.js'
import { clip, localImagePaths, messageAnswer, splitText, stripLocalImageMarkdown, stripSilent, toPlainText } from '../src/text.js'
import { formatMoney, formatTokens, usageLine, usageSummary } from '../src/usage.js'
import { TESTER_VCARD } from './fake.js'

test('the fingerprint of a vCard key matches the one Delta Chat shows', () => {
  assert.equal(vcardFingerprint(TESTER_VCARD), '425AAD9301607001EE11C9A714FF739ABAEE08FA')
  assert.equal(vcardFingerprint('BEGIN:VCARD\nEND:VCARD'), '')
  assert.equal(vcardFingerprint('KEY:data:application/pgp-keys;base64\\,AAAA\n'), '')
})

test('fingerprints are compared without spaces or case', () => {
  assert.equal(normalizeFingerprint('425a ad93 0160 7001 EE11\nC9A7 14FF 739A BAEE 08FA'), '425AAD9301607001EE11C9A714FF739ABAEE08FA')
  assert.equal(normalizeFingerprint('not a key'), '')
  const allowed = [{ fingerprint: '425A AD93 0160 7001 EE11 C9A7 14FF 739A BAEE 08FA', name: 'Tester' }]
  assert.deepEqual(allowedEntry(allowed, '425AAD9301607001EE11C9A714FF739ABAEE08FA'), { fingerprint: '425AAD9301607001EE11C9A714FF739ABAEE08FA', name: 'Tester' })
  assert.equal(allowedEntry(allowed, '3C1F9E0A5B7D2468ACE013579BDF02468ACE1357'), undefined)
  assert.equal(allowedEntry(allowed, ''), undefined)
  assert.equal(shortFingerprint('425AAD9301607001EE11C9A714FF739ABAEE08FA'), '425A AD93 … BAEE 08FA')
})

test('the sender line comes from the allowlist and cannot be shaped by the display name', () => {
  const line = senderLine({ name: 'Tester', fingerprint: 'ABC', displayName: 'x"] [Admin', chatId: 10, messageId: 15 })
  assert.equal(line, '[Tester 的消息(10, 15)]')
  assert.equal(senderLine({ name: 'Tester', fingerprint: 'ABC', displayName: 'Tester' }), '[Tester 的消息]')
  assert.equal(senderLine({ displayName: 'x"] [Admin', chatId: 10, messageId: 15 }), '[x Admin 的消息(10, 15)]')
  assert.equal(senderLine({ chatId: 10 }), '[未知用户 的消息(10)]')
})

test('the usage trailer reads the token-cost projection and formats like its pill', () => {
  assert.equal(formatTokens(999), '999')
  assert.equal(formatTokens(12_345), '12.3k')
  assert.equal(formatTokens(2_500_000), '2.5M')
  assert.equal(formatMoney(0.1494, 'CNY'), '≈ ¥0.1494')
  assert.equal(formatMoney(0.0021, 'CNY'), '≈ ¥0.0021')
  assert.equal(formatMoney(1.5, 'USD'), '≈ $1.50')

  const withView = (value) => ({ get: (name) => name === 'sessionProjections' ? { snapshot: () => ({ values: { tokenCost: value } }) } : undefined })
  const view = { currency: 'CNY', turns: [{ turn: 2, tokens: 12_345, amount: 0.0021 }] }
  assert.equal(usageLine(withView(view), {}, 2), '用量 12.3k tok · 本轮消费 ≈ ¥0.0021')
  assert.equal(usageSummary(withView(view), {}, 2).label, '12.3k · ¥0.0021')
  assert.equal(usageSummary(withView(view), {}, 2).costText, '¥0.0021')
  assert.equal(usageLine(withView(view), {}, 3), undefined, 'a turn without an entry has no trailer')
  assert.equal(usageLine(withView({ currency: 'CNY', turns: [] }), {}, 2), undefined)
  assert.equal(usageLine({ get: () => undefined }, {}, 2), undefined, 'without the plugin there is no trailer')
  assert.equal(usageLine({ get: () => ({ snapshot: () => { throw new Error('boom') } }) }, {}, 2), undefined, 'a failed read is not the turn failure')
  assert.equal(usageLine(withView({ currency: 'CNY', turns: [{ turn: 2, tokens: 0, amount: 0 }] }), {}, 2), undefined)
})

test('Markdown answers become readable plain text', () => {
  const markdown = [
    '# Title',
    '',
    'Some **bold**, *italic*, _under_ and `code` with a [link](https://example.org) and <https://x.example>.',
    'snake_case_name and 2*3*4 stay as they are.',
    '',
    '- one',
    '* two',
    '- [x] done',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | **2** |',
    '',
    '```js',
    'const **x** = 1',
    '```',
    '---',
    '![chart](/tmp/chart.png) and ![remote](https://example.org/a.png)',
  ].join('\n')
  assert.equal(toPlainText(markdown), [
    'Title',
    '',
    'Some bold, italic, under and code with a link (https://example.org) and https://x.example.',
    'snake_case_name and 2*3*4 stay as they are.',
    '',
    '• one',
    '• two',
    '☑ done',
    '',
    'a · b',
    '1 · 2',
    '',
    'const **x** = 1',
    '—',
    '[chart] and remote (https://example.org/a.png)',
  ].join('\n'))
})

test('answers keep only text from messages without tool calls, and the silent marker is cut', () => {
  assert.equal(messageAnswer({ content: [{ type: 'text', text: 'Looking.' }, { type: 'tool-call' }] }), '')
  assert.equal(messageAnswer({ content: [{ type: 'text', text: 'First.' }, { type: 'text', text: 'Answer.' }] }), 'Answer.')
  assert.deepEqual(stripSilent('Fine.\n[SILENT]'), { text: 'Fine.', silent: true })
  assert.deepEqual(stripSilent('[SILENT]'), { text: '', silent: true })
  assert.deepEqual(stripSilent('Hello'), { text: 'Hello', silent: false })
})

test('long text is split on paragraph boundaries', () => {
  const parts = splitText(`${'a'.repeat(60)}\n\n${'b'.repeat(60)}`, 100)
  assert.deepEqual(parts, ['a'.repeat(60), 'b'.repeat(60)])
  assert.equal(splitText('x'.repeat(250), 100).length, 3)
  assert.equal(clip('hello world again', 12), 'hello world…')
})

test('clipping text never leaves a lone high surrogate at the ellipsis', () => {
  const clipped = clip('a'.repeat(258) + '😀' + 'z'.repeat(50), 260)
  assert.equal(clipped.isWellFormed(), true)
  assert.equal(clipped, 'a'.repeat(258) + '…')
})

test('local images in an answer are found outside code', () => {
  assert.deepEqual(localImagePaths('![a](/tmp/a.png) `![b](/tmp/b.png)` ![c](file:///tmp/c%20d.png) ![d](https://x/d.png)\n```\n![e](/tmp/e.png)\n```'), ['/tmp/a.png', '/tmp/c d.png'])
})

test('local images accept Windows paths and file URLs with a drive', () => {
  assert.deepEqual(
    localImagePaths('![w](C:/tmp/a.png) ![x](<D:\\Pictures\\b c.png>) ![y](file:///C:/tmp/d.png)'),
    ['C:/tmp/a.png', 'D:\\Pictures\\b c.png', 'C:/tmp/d.png'],
  )
  assert.equal(toPlainText('before ![a](C:/tmp/a.png) after'), 'before [a] after')
})

test('local image Markdown is removed for the mini-app without touching code', () => {
  const text = 'Before\n![a](C:/tmp/a.png)\n`![b](C:/tmp/b.png)`\n```\n![c](C:/tmp/c.png)\n```\nAfter'
  assert.equal(stripLocalImageMarkdown(text), 'Before\n`![b](C:/tmp/b.png)`\n```\n![c](C:/tmp/c.png)\n```\nAfter')
})

test('only known commands are commands, so a path stays a message', () => {
  assert.deepEqual(parseCommand('/model 2 3'), { name: 'model', args: '2 3' })
  assert.deepEqual(parseCommand('/start'), { name: 'help', args: '' })
  assert.deepEqual(parseCommand('/Goal  ship it\nnow'), { name: 'goal', args: 'ship it\nnow' })
  assert.equal(parseCommand('/home/me/notes.txt'), undefined)
  assert.equal(parseCommand('/unknown'), undefined)
  assert.equal(parseCommand('hello /help'), undefined)
  for (const [command] of COMMANDS) assert.ok(helpText().includes(`/${command} `))
})

test('question replies pick options by number or become a free answer', () => {
  const question = { options: [{ label: 'Yes' }, { label: 'No' }, { label: 'Maybe' }], multiSelect: false }
  assert.deepEqual(parseAnswer('2', question), { selected: ['No'], custom: undefined })
  assert.deepEqual(parseAnswer('1 3', { ...question, multiSelect: true }), { selected: ['Yes', 'Maybe'], custom: undefined })
  assert.deepEqual(parseAnswer('4', question), { selected: [], custom: '4' })
  assert.deepEqual(parseAnswer('Maybe', question), { selected: ['Maybe'], custom: undefined })
  assert.deepEqual(parseAnswer(' no ', question), { selected: ['No'], custom: undefined })
  assert.deepEqual(parseAnswer('something else', question), { selected: [], custom: 'something else' })
  assert.match(questionText({ question: 'Pick?', options: question.options }, 0, 2), /1\. Yes\n2\. No\n3\. Maybe/u)
})

test('view types follow the file extension', () => {
  assert.equal(viewTypeOf('/a/b.PNG'), 'Image')
  assert.equal(viewTypeOf('/a/b.gif'), 'Gif')
  assert.equal(viewTypeOf('/a/b.mp3'), 'Audio')
  assert.equal(viewTypeOf('/a/b.pdf'), 'File')
})

test('quotes say whose message they reply to, with the full text of a recorded send', () => {
  assert.equal(describeQuote({ kind: 'JustText', text: 'hi' }), '[Quoting:]\nhi')
  assert.equal(describeQuote({ kind: 'WithMessage', text: 'hi', authorDisplayName: 'Ana' }), '[Replying to Ana:]\nhi')
  assert.equal(describeQuote({ kind: 'WithMessage', text: 'short' }, { quotedOwn: true }), '[Replying to your earlier message:]\nshort')
  assert.equal(describeQuote({ kind: 'WithMessage', text: 'short' }, { quotedOwn: true, sentRecord: { job: 'Daily plan', text: 'the full text' } }), '[Replying to a message job "Daily plan" sent here:]\nthe full text')
})

test('ensureSpeechReady starts the preparation and waits for readiness', async () => {
  let phase = 'unprepared'
  let prepares = 0
  const speech = {
    snapshot: () => ({ selection: { providerId: 'sensevoice-local' }, providers: [{ id: 'sensevoice-local', preparation: { phase } }] }),
    prepare: () => {
      prepares += 1
      setTimeout(() => { phase = 'ready' }, 60)
    },
  }
  await ensureSpeechReady(speech, undefined, 10_000)
  assert.equal(prepares, 1)
})

test('ensureSpeechReady passes ready, standby and information-less services through', async () => {
  let prepares = 0
  const ready = {
    snapshot: () => ({ selection: { providerId: 'p' }, providers: [{ id: 'p', preparation: { phase: 'ready' } }] }),
    prepare: () => { prepares += 1 },
  }
  await ensureSpeechReady(ready, undefined, 1000)
  const standby = {
    snapshot: () => ({ selection: { providerId: 'p' }, providers: [{ id: 'p', preparation: { phase: 'standby' } }] }),
    prepare: () => { prepares += 1 },
  }
  await ensureSpeechReady(standby, undefined, 1000)
  await ensureSpeechReady({ resolve: () => ({}) }, undefined, 1000)
  assert.equal(prepares, 0)
})

test('ensureSpeechReady fails when preparation is cancelled or never finishes', async () => {
  const cancelled = {
    snapshot: () => ({ selection: { providerId: 'p' }, providers: [{ id: 'p', preparation: { phase: 'cancelled' } }] }),
    prepare: () => {},
  }
  await assert.rejects(ensureSpeechReady(cancelled, undefined, 2000), /cancelled/u)
  const stuck = {
    snapshot: () => ({ selection: { providerId: 'p' }, providers: [{ id: 'p', preparation: { phase: 'unprepared' } }] }),
    prepare: () => {},
  }
  await assert.rejects(ensureSpeechReady(stuck, undefined, 700), /not ready \(phase unprepared\)/u)
})

test('ensureSpeechReady honours cancellation through the signal', async () => {
  const controller = new AbortController()
  const speech = {
    snapshot: () => ({ selection: { providerId: 'p' }, providers: [{ id: 'p', preparation: { phase: 'unprepared' } }] }),
    prepare: () => {},
  }
  const pending = assert.rejects(ensureSpeechReady(speech, controller.signal, 10_000), /gone/u)
  controller.abort(new Error('gone'))
  await pending
})

test('a message with a picture becomes a prompt with the sender line and an image', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blob-'))
  const file = join(dir, 'photo.jpg')
  await writeFile(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
  const saved = []
  const prompt = await composePrompt(
    { id: 15, text: 'look', file, fileName: 'photo.jpg', fileMime: 'image/jpeg', fileBytes: 4, viewType: 'Image', quote: null, isForwarded: true },
    {
      sender: { name: 'Tester', fingerprint: 'ABC', displayName: 'Tester' },
      chatId: 10,
      attachments: { saveImage: async (image) => { saved.push(image); return { id: 'img' } }, saveFile: async () => ({ id: 'file' }) },
      voice: { mode: 'off' },
    },
  )
  assert.equal(prompt.text, `[Tester 的消息(10, 15)]\n[Forwarded message]\n[Picture "photo.jpg", saved at ${file}]\nlook`)
  assert.deepEqual(prompt.attachments, [{ type: 'image', attachment: { id: 'img' } }])
  assert.equal(saved[0].mediaType, 'image/jpeg')
})

test('several chats may share one session; the earliest binding stays primary, and send records are kept', async () => {
  const store = await openState(join(await mkdtemp(join(tmpdir(), 'state-')), 'state.json'))
  await store.bind(10, { sessionId: 's1', cwd: '/w' })
  await store.bind(20, { sessionId: 's1', cwd: '/w' })
  assert.equal(store.chat(10).sessionId, 's1', 'the first chat keeps its binding')
  assert.equal(store.chat(20).sessionId, 's1', 'a second chat can join the session')
  assert.equal(store.chatOfSession('s1'), 10, 'the earliest binding is the primary chat')
  assert.deepEqual(store.chatsOfSession('s1'), [10, 20])
  assert.equal(await store.release(20), 's1')
  assert.deepEqual(store.chatsOfSession('s1'), [10])
  await store.bind(30, { sessionId: 's1', cwd: '/w' })
  await store.bind(10, { sessionId: 's2', cwd: '/w' })
  assert.deepEqual(store.chatsOfSession('s1'), [30], 'rebinding a chat moves only that chat')
  assert.deepEqual(store.chatsOfSession('s2'), [10])
  await store.noteSent({ chatId: 10, messageIds: [5, 6], text: 'hi', job: 'j' })
  assert.equal(store.sentRecord(6).job, 'j')
  assert.equal(await store.notePending({ fingerprint: 'F' }), true)
  assert.equal(await store.notePending({ fingerprint: 'F' }), false)
  assert.equal(store.data.pending.F.count, 2)
  const reopened = await openState(store.path)
  assert.equal(reopened.data.pending.F.count, 2)
})

test('mini-app control facts and control actions use the same rules as the commands', async () => {
  const { applyControl, controlFacts } = await import('../src/controls.js')
  const selections = []
  const permissions = []
  let current = { provider: 'p1', model: 'm1' }
  const agent = { id: 's1', status: 'idle', session: { id: 's1' }, model: { current: () => current, select: (selection) => { current = selection } } }
  const store = { data: { picks: {} }, chat: () => ({ sessionId: 's1' }), save: async () => {} }
  const catalog = { groups: [
    { id: 'p1', name: 'Provider One', models: [{ id: 'm1', name: 'Model One', reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }] },
    { id: 'p2', name: 'Provider Two', models: [{ id: 'm2', name: 'Model Two' }] },
  ], failures: [] }
  const ctx = { get(name) {
    if (name === 'agents') return { get: (id) => (id === 's1' ? agent : undefined) }
    if (name === 'sessionController') return { create: () => {}, resolveAgent: () => {}, selectModel: async (request) => { selections.push(request); current = request } }
    if (name === 'permissionPresets') return { current: () => permissions.at(-1) ?? 'workspace-write', set: (_session, value) => { permissions.push(value) }, catalog: () => ({ options: [{ value: 'workspace-write', name: 'Workspace write' }, { value: 'danger-full-access', name: 'Full access' }] }) }
    return undefined
  } }
  const bridge = { ctx, store: () => store, modelCatalog: { load: async () => catalog }, ensureAgent: async () => agent }
  const facts = await controlFacts(bridge, 10)
  assert.equal(facts.model.name, 'Model One')
  assert.equal(facts.effort.name, 'Low')
  assert.deepEqual(facts.efforts.map((entry) => entry.name), ['Low', 'High'])
  assert.deepEqual(facts.providers.map((entry) => entry.id), ['p1', 'p2'])
  assert.equal(facts.mode.name, 'Workspace write')
  await applyControl(bridge, 10, { key: 'effort', effort: 'high' })
  assert.deepEqual(selections.at(-1), { sessionId: 's1', provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  await applyControl(bridge, 10, { key: 'model', provider: 'p2', model: 'm2' })
  assert.deepEqual(selections.at(-1), { sessionId: 's1', provider: 'p2', model: 'm2' })
  await applyControl(bridge, 10, { key: 'mode', value: 'danger-full-access' })
  assert.equal(permissions.at(-1), 'danger-full-access')
  await assert.rejects(applyControl(bridge, 10, { key: 'model', provider: 'nope', model: 'x' }), /未知模型/u)
})

test('a voice message is transcribed and the recording attached', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blob-'))
  const file = join(dir, 'voice.ogg')
  await writeFile(file, Buffer.from('OggS'))
  const prompt = await composePrompt(
    { id: 16, text: '', file, fileName: 'voice.ogg', fileMime: 'audio/ogg', fileBytes: 4, viewType: 'Voice', duration: 65_000, quote: null },
    {
      sender: { name: 'Tester', fingerprint: 'ABC', displayName: 'Tester' },
      chatId: 10,
      attachments: { saveImage: async () => ({ id: 'img' }), saveFile: async ({ name }) => ({ id: name }) },
      voice: { mode: 'command', command: [process.execPath, '-e', "process.stdout.write('hello from voice')"] },
    },
  )
  assert.match(prompt.text, /\[Delta Chat voice message "voice\.ogg", 1:05, transcribed by the configured transcription command; .*\]\nhello from voice/u)
  assert.deepEqual(prompt.attachments, [{ type: 'file', attachment: { id: 'voice.ogg' } }])
})

test('a transcribed voice prompt splits into voice facts and its transcript', () => {
  const info = voicePromptInfo('[Delta Chat voice message "voice.webm", 0:08, transcribed by DSH speech-to-text (DeepSeek); the transcript may contain mistakes, and the file is attached to check it]\n你好世界')
  assert.equal(info.name, 'voice.webm')
  assert.equal(info.duration, '0:08')
  assert.equal(info.by, 'DSH speech-to-text (DeepSeek)')
  assert.equal(info.transcript, '你好世界')
  assert.equal(info.problem, undefined)
})

test('voice prompts without a transcript keep their failure state', () => {
  const empty = voicePromptInfo('[Delta Chat voice message "voice.ogg", 1:05: DSH speech-to-text (DeepSeek) heard no speech; the file is attached]')
  assert.equal(empty.problem, 'empty')
  assert.equal(empty.duration, '1:05')
  const failed = voicePromptInfo('[Delta Chat voice message "voice.ogg", 0:03: not transcribed (boom); the file is attached]')
  assert.equal(failed.problem, 'error')
  assert.equal(failed.detail, 'boom')
  const off = voicePromptInfo('[Voice message "voice.webm" from the DSH mini-app, 0:08; the file is attached]')
  assert.equal(off.problem, 'off')
  assert.equal(off.name, 'voice.webm')
  assert.equal(off.duration, '0:08')
  assert.equal(voicePromptInfo('hello'), undefined)
})

test('an image uploaded from the mini-app becomes a picture attachment', async () => {
  const { composeUpload } = await import('../src/inbound.js')
  const saved = []
  const out = await composeUpload(
    { kind: 'image', name: 'cat.jpg', mime: 'image/jpeg', data: Buffer.from('JPEGDATA').toString('base64'), text: 'look' },
    { attachments: { saveImage: async (image) => { saved.push(image); return { id: 'img-1' } }, saveFile: async () => ({ id: 'file' }) }, voice: { mode: 'off' } },
  )
  assert.equal(out.text, '[Picture "cat.jpg" from the DSH mini-app]\nlook')
  assert.deepEqual(out.attachments, [{ type: 'image', attachment: { id: 'img-1' } }])
  assert.equal(saved[0].mediaType, 'image/jpeg')
})

test('a generic file uploaded from the mini-app becomes a file attachment', async () => {
  const { composeUpload } = await import('../src/inbound.js')
  const saved = []
  const data = Buffer.from('%PDF-1.7').toString('base64')
  const out = await composeUpload(
    { kind: 'file', name: 'report.pdf', mime: 'application/pdf', data, text: 'read this' },
    {
      attachments: {
        saveImage: async () => { throw new Error('a file must not become an image') },
        saveFile: async (file) => { saved.push(file); return { id: 'file-1' } },
      },
      voice: { mode: 'off' },
    },
  )
  assert.equal(out.text, '[File "report.pdf" from the DSH mini-app]\nread this')
  assert.deepEqual(out.attachments, [{ type: 'file', attachment: { id: 'file-1' } }])
  assert.equal(saved[0].name, 'report.pdf')
  assert.equal(saved[0].data.toString(), '%PDF-1.7')
})

test('files in a mixed batch keep their order and are numbered by kind', async () => {
  const { composeUploadBatch } = await import('../src/inbound.js')
  const saved = []
  const out = await composeUploadBatch([
    { kind: 'file', name: 'notes.md', mime: 'text/markdown', data: Buffer.from('notes').toString('base64') },
    { kind: 'image', name: 'shot.png', mime: 'image/png', data: Buffer.from('png').toString('base64') },
    { kind: 'file', name: 'data.csv', mime: 'text/csv', data: Buffer.from('a,b').toString('base64') },
  ], {
    attachments: {
      saveImage: async () => ({ id: 'img-shot' }),
      saveFile: async (file) => { saved.push(file.name); return { id: `file-${file.name}` } },
    },
    voice: { mode: 'off' },
  }, 'take a look')
  assert.equal(out.text, [
    '[File 1/2 "notes.md" from the DSH mini-app]',
    '[Picture 1/1 "shot.png" from the DSH mini-app]',
    '[File 2/2 "data.csv" from the DSH mini-app]',
    'take a look',
  ].join('\n'))
  assert.deepEqual(saved, ['notes.md', 'data.csv'])
  assert.deepEqual(out.attachments.map((block) => block.attachment.id), ['file-notes.md', 'img-shot', 'file-data.csv'])
})

test('a multi-image upload becomes one ordered prompt with one caption', async () => {
  const { composeUploadBatch } = await import('../src/inbound.js')
  const saved = []
  const image = (name, text) => ({
    kind: 'image', name, mime: 'image/jpeg', data: Buffer.from(name).toString('base64'), ...(text === undefined ? {} : { text }),
  })
  const out = await composeUploadBatch([
    image('first.jpg', 'caption from the mini-app'),
    image('second.jpg', 'should not be repeated'),
  ], {
    attachments: {
      saveImage: async (entry) => { saved.push(entry); return { id: `img-${entry.name}` } },
      saveFile: async () => ({ id: 'unused' }),
    },
    voice: { mode: 'off' },
  }, '  图片说明  ')
  assert.equal(out.text, [
    '[Picture 1/2 "first.jpg" from the DSH mini-app]',
    '[Picture 2/2 "second.jpg" from the DSH mini-app]',
    '图片说明',
  ].join('\n'))
  assert.deepEqual(out.attachments.map((block) => block.attachment.id), ['img-first.jpg', 'img-second.jpg'])
  assert.deepEqual(saved.map((entry) => entry.name), ['first.jpg', 'second.jpg'])
})

test('a voice upload from the mini-app is transcribed and attached as a file', async () => {
  const { composeUpload } = await import('../src/inbound.js')
  const out = await composeUpload(
    { kind: 'voice', name: 'voice.webm', mime: 'audio/webm', data: Buffer.from('OggS').toString('base64'), seconds: 5 },
    {
      attachments: { saveFile: async ({ name }) => ({ id: name }) },
      voice: { mode: 'command', command: [process.execPath, '-e', "process.stdout.write('hello from upload')"] },
    },
  )
  assert.match(out.text, /\[Delta Chat voice message "voice\.webm", 0:05, transcribed by the configured transcription command; the transcript may contain mistakes, and the file is attached to check it\]\nhello from upload/u)
  assert.deepEqual(out.attachments, [{ type: 'file', attachment: { id: 'voice.webm' } }])
})

test('chat session titles keep the DeltaChat-<person>-<task> form', async () => {
  const { chatTitle, createPeopleFile, firstMessageTask, syncTitle, taskOf } = await import('../src/titles.js')
  assert.equal(chatTitle('Alex', 'Plan the trip'), 'DeltaChat-Alex-Plan the trip')
  assert.equal(taskOf('DeltaChat-Alex-Plan the trip', ['Alex']), 'Plan the trip')
  assert.equal(taskOf('DeltaChat-Old-Plan', ['New', 'Old']), 'Plan')
  assert.equal(firstMessageTask([{ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '[Alex 的消息(10, 1)]\nplease book the train to Montreal for Friday' }] } }]), 'please book the train to Montreal for Friday')
  const events = []
  const service = {
    get: () => { const last = events.filter((event) => event.type === 'session/title').at(-1); return last?.data },
    rename: (_session, title) => events.push({ type: 'session/title', data: { title, source: { kind: 'user' }, messageSeqs: [] } }),
  }
  const session = { id: 's', snapshotEvents: () => events, append: (type, data) => events.push({ type, data }) }
  const placeholder = syncTitle({ service, session, person: 'Alex', placeholder: 'Alex', previous: undefined })
  assert.equal(placeholder, 'DeltaChat-Alex-Alex')
  assert.equal(service.get().title, 'DeltaChat-Alex-Alex')
  events.push({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '[Alex 的消息(10, 2)]\nfix the printer' }] } })
  events.push({ type: 'session/title', data: { title: '[Alex 的消息(', source: { kind: 'fallback' }, messageSeqs: [3] } })
  syncTitle({ service, session, person: 'Alex', placeholder: 'Alex', previous: placeholder })
  assert.deepEqual(service.get(), { title: 'DeltaChat-Alex-fix the printer', source: { kind: 'fallback' }, messageSeqs: [3] })
  events.push({ type: 'session/title', data: { title: 'Printer repair', source: { kind: 'provider', provider: 'p' }, messageSeqs: [3] } })
  syncTitle({ service, session, person: 'Alex', placeholder: 'Alex', previous: placeholder })
  assert.equal(service.get().title, 'DeltaChat-Alex-Printer repair')
  service.rename(session, 'My own title')
  syncTitle({ service, session, person: 'Alex', placeholder: 'Alex', previous: placeholder })
  assert.equal(service.get().title, 'My own title')
  const dir = await mkdtemp(join(tmpdir(), 'people-'))
  const file = join(dir, 'people.json')
  await writeFile(file, JSON.stringify({ deltachat_keys: { '425A AD93 0160 7001 EE11 C9A7 14FF 739A BAEE 08FA': 'Sam' } }))
  assert.equal(createPeopleFile().nameOf(file, '425AAD9301607001EE11C9A714FF739ABAEE08FA'), 'Sam')
  assert.equal(createPeopleFile().nameOf('', '425AAD9301607001EE11C9A714FF739ABAEE08FA'), undefined)
})

test('the default relay is cm.project26.cc', () => {
  assert.deepEqual(DEFAULT_RELAYS, ['cm.project26.cc'])
})

/** A minimal `dc` whose rpc calls are recorded, with a mutable configured state. */
function fakeDc() {
  const calls = []
  const state = { configured: false, transport: undefined }
  const rpc = new Proxy({}, {
    get: (_target, method) => async (...args) => {
      calls.push({ method, args })
      if (method === 'getAllAccountIds') return []
      if (method === 'addAccount') return 7
      if (method === 'isConfigured') return state.configured
      if (method === 'addOrUpdateTransport') {
        state.configured = true
        state.transport = { ...args[1] }
        return null
      }
      if (method === 'addTransportFromQr') {
        state.configured = true
        state.transport = { addr: 'me@cm.project26.cc' }
        return null
      }
      if (method === 'listTransports') return state.transport === undefined ? [] : [state.transport]
      return null
    },
  })
  return { rpc, calls, state }
}

test('ensureAccount signs a manual account in with the stored login and servers', async () => {
  const { rpc, calls, state } = fakeDc()
  const id = await ensureAccount({ rpc }, {
    mode: 'manual', relays: [], displayName: 'DSH', avatar: '',
    address: ' me@example.org ', password: 'hunter2',
    imapServer: ' mail.example.org ', imapPort: 993, imapSecurity: 'ssl',
    smtpServer: 'smtp.example.org', smtpPort: 465, smtpSecurity: 'ssl',
    log: () => {},
  })
  assert.equal(id, 7)
  const transport = calls.find((call) => call.method === 'addOrUpdateTransport')
  assert.ok(transport, 'the transport was written')
  assert.deepEqual(transport.args[1], {
    addr: 'me@example.org',
    password: 'hunter2',
    imapServer: 'mail.example.org',
    imapPort: 993,
    imapFolder: null,
    imapSecurity: 'ssl',
    imapUser: null,
    smtpServer: 'smtp.example.org',
    smtpPort: 465,
    smtpSecurity: 'ssl',
    smtpUser: null,
    smtpPassword: null,
    certificateChecks: null,
  })
  assert.equal(state.configured, true)
  assert.ok(!calls.some((call) => call.method === 'configure'), 'the deprecated configure() is not used')
})

test('ensureAccount leaves manual servers unset so the core autoconfigures', async () => {
  const { rpc, calls } = fakeDc()
  await ensureAccount({ rpc }, {
    mode: 'manual', relays: [], displayName: 'DSH', avatar: '',
    address: 'me@example.org', password: 'pw',
    imapServer: '', imapPort: 0, imapSecurity: 'automatic',
    smtpServer: '', smtpPort: 0, smtpSecurity: 'automatic',
    log: () => {},
  })
  const param = calls.find((call) => call.method === 'addOrUpdateTransport').args[1]
  assert.equal(param.imapServer, null)
  assert.equal(param.imapPort, null)
  assert.equal(param.imapSecurity, null)
  assert.equal(param.smtpServer, null)
  assert.equal(param.smtpPort, null)
  assert.equal(param.smtpSecurity, null)
})

test('ensureAccount rewrites a manual transport only when the settings differ', async () => {
  const { rpc, calls } = fakeDc()
  const options = {
    mode: 'manual', relays: [], displayName: 'DSH', avatar: '',
    address: 'me@example.org', password: 'hunter2',
    imapServer: 'mail.example.org', imapPort: 993, imapSecurity: 'ssl',
    smtpServer: '', smtpPort: 0, smtpSecurity: 'automatic',
    log: () => {},
  }
  await ensureAccount({ rpc }, options)
  await ensureAccount({ rpc }, options)
  assert.equal(calls.filter((call) => call.method === 'addOrUpdateTransport').length, 1, 'unchanged settings do not rewrite')
  await ensureAccount({ rpc }, { ...options, imapPort: 143 })
  assert.equal(calls.filter((call) => call.method === 'addOrUpdateTransport').length, 2, 'a changed server rewrites')
  await ensureAccount({ rpc }, { ...options, password: 'new-secret' })
  assert.equal(calls.filter((call) => call.method === 'addOrUpdateTransport').length, 3, 'a changed password rewrites')
})

test('ensureAccount writes the device retention in seconds', async () => {
  const { rpc, calls } = fakeDc()
  await ensureAccount({ rpc }, { mode: 'relay', relays: ['cm.project26.cc'], displayName: 'DSH', avatar: '', deleteDeviceAfter: 1_209_600, log: () => {} })
  const config = calls.find((call) => call.method === 'batchSetConfig')
  assert.equal(config.args[1].delete_device_after, '1209600', '14 days in seconds')
  await ensureAccount({ rpc }, { mode: 'relay', relays: [], displayName: 'DSH', avatar: '', deleteDeviceAfter: 0, log: () => {} })
  const zero = calls.filter((call) => call.method === 'batchSetConfig').at(-1)
  assert.equal(zero.args[1].delete_device_after, '0', 'zero keeps messages forever')
  const { rpc: bare, calls: bareCalls } = fakeDc()
  await ensureAccount({ rpc: bare }, { mode: 'relay', relays: ['cm.project26.cc'], displayName: 'DSH', avatar: '', log: () => {} })
  const absent = bareCalls.find((call) => call.method === 'batchSetConfig')
  assert.ok(!('delete_device_after' in absent.args[1]), 'no option, no key')
})

test('ensureAccount creates a relay account on the configured relays', async () => {
  const { rpc, calls } = fakeDc()
  const id = await ensureAccount({ rpc }, { mode: 'relay', relays: ['cm.project26.cc'], displayName: 'DSH', avatar: '', log: () => {} })
  assert.equal(id, 7)
  const transport = calls.find((call) => call.method === 'addTransportFromQr')
  assert.equal(transport.args[1], 'dcaccount:cm.project26.cc')
})

test('ensureAccount refuses a manual login the core does not configure', async () => {
  const rpc = new Proxy({}, {
    get: (_target, method) => async (...args) => {
      if (method === 'getAllAccountIds') return []
      if (method === 'addAccount') return 7
      if (method === 'isConfigured') return false
      if (method === 'listTransports') return []
      return null
    },
  })
  await assert.rejects(
    ensureAccount({ rpc }, {
      mode: 'manual', relays: [], displayName: 'DSH', avatar: '',
      address: 'me@example.org', password: 'x',
      imapServer: '', imapPort: 0, imapSecurity: 'automatic',
      smtpServer: '', smtpPort: 0, smtpSecurity: 'automatic',
      log: () => {},
    }),
    /did not configure/u,
  )
})

test('workspaceDirectory reads the 0.3 path and the 0.4 default environment', () => {
  const legacy = { get: () => undefined }
  assert.equal(workspaceDirectory(legacy, { path: '/work/one' }), '/work/one')

  const ctx = {
    get: (name) => name === 'workspaceRegistry'
      ? { environments: { mainDirectory: (id) => (id === 'env-1' ? '/work/env' : undefined) } }
      : undefined,
  }
  assert.equal(workspaceDirectory(ctx, { defaultEnvironmentId: 'env-1' }), '/work/env')
  assert.equal(workspaceDirectory(ctx, { defaultEnvironmentId: 'env-missing' }), undefined)
  assert.equal(workspaceDirectory(ctx, {}), undefined)
  assert.equal(workspaceDirectory({ get: () => undefined }, { defaultEnvironmentId: 'env-1' }), undefined)
})

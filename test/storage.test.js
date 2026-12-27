import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { listPrunableMessageIds, measureStorage, pruneStorage, removeAccountBackups } from '../src/storage.js'

const ACCOUNT = '9fddc4fe-527c-4921-a90a-4436928ffcba'

async function scratch() {
  return mkdtemp(join(tmpdir(), 'dsh-storage-'))
}

/** Write a file of `size` bytes, creating its directories. */
async function bytes(path, size) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.alloc(size, 7))
}

/**
 * Build a small account database with: old and new visible messages, an old
 * and a new .xdc instance, snapshot envelopes, snapshot rows, a trash chat and
 * a second chat.
 */
async function makeFixture(webxdc = { 11: 21 }) {
  const dir = await scratch()
  const accountDir = join(dir, 'accounts', ACCOUNT)
  await mkdir(join(accountDir, 'dc.db-blobs'), { recursive: true })
  const db = new DatabaseSync(join(accountDir, 'dc.db'))
  db.exec(`
    CREATE TABLE chats (id INTEGER PRIMARY KEY, type INTEGER, name TEXT);
    CREATE TABLE msgs (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, type INTEGER NOT NULL DEFAULT 10,
      hidden INTEGER NOT NULL DEFAULT 0, txt TEXT NOT NULL DEFAULT '', param TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE msgs_status_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, msg_id INTEGER, update_item TEXT DEFAULT '');
    CREATE TABLE reactions (msg_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, reaction TEXT DEFAULT '' NOT NULL, PRIMARY KEY(msg_id, contact_id));
    CREATE TABLE broadcasted_reactions (msg_id INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE reactions_need_broadcast (chat_id INTEGER NOT NULL DEFAULT 0, msg_id INTEGER NOT NULL DEFAULT 0);
  `)
  db.exec('INSERT INTO chats (id, type, name) VALUES (10,100,\'Person\'), (11,100,\'Other\'), (3,120,\'trash\')')
  const insert = db.prepare('INSERT INTO msgs (id, chat_id, type, hidden, txt, param) VALUES (?, ?, ?, ?, ?, ?)')
  for (let id = 1; id <= 10; id += 1) insert.run(id, 11, 10, 0, `message ${id}`, '')
  insert.run(11, 11, 80, 0, '', 'b=1\nc=1\nf=$BLOBDIR/old.xdc')
  for (let id = 12; id <= 20; id += 1) insert.run(id, 11, 10, 0, `message ${id}`, '')
  insert.run(21, 11, 80, 0, '', 'b=1\nc=1\nf=$BLOBDIR/new.xdc')
  for (let id = 22; id <= 26; id += 1) insert.run(id, 11, 10, 1, 'Webxdc Status Update', '0=1\nE={"updates":[]}')
  for (let id = 30; id <= 35; id += 1) insert.run(id, 10, 10, 0, `other ${id}`, '')
  for (let id = 40; id <= 42; id += 1) insert.run(id, 3, 0, 0, '', '')
  const addUpdate = db.prepare('INSERT INTO msgs_status_updates (msg_id, update_item) VALUES (?, ?)')
  for (let i = 1; i <= 4; i += 1) addUpdate.run(11, `old snapshot ${i}`)
  for (let i = 1; i <= 6; i += 1) addUpdate.run(21, `new snapshot ${i}`)
  db.prepare('INSERT INTO reactions (msg_id, contact_id, reaction) VALUES (?, 1, \'👍\')').run(2)
  db.prepare('INSERT INTO reactions (msg_id, contact_id, reaction) VALUES (?, 1, \'👍\')').run(21)
  db.prepare('INSERT INTO broadcasted_reactions (msg_id) VALUES (2)').run()
  db.prepare('INSERT INTO reactions_need_broadcast (chat_id, msg_id) VALUES (11, 2)').run()
  db.close()
  await writeFile(join(dir, 'state.json'), JSON.stringify({ webxdc }) + '\n')
  return dir
}

test('storage is measured per category, with account backups counted separately', async () => {
  const dir = await scratch()
  try {
    await bytes(join(dir, 'accounts', ACCOUNT, 'dc.db'), 1000)
    await bytes(join(dir, 'accounts', ACCOUNT, 'dc.db-wal'), 200)
    await bytes(join(dir, 'accounts', ACCOUNT, 'dc.db-blobs', 'a.xdc'), 50)
    await bytes(join(dir, 'accounts', `${ACCOUNT}.pre-2.74-20261227-131055`, 'dc.db'), 300)
    await bytes(join(dir, 'accounts', 'accounts.toml'), 12)
    await bytes(join(dir, 'state.json'), 10)
    await bytes(join(dir, 'status.json'), 5)
    await bytes(join(dir, 'invite.txt'), 3)
    await bytes(join(dir, 'spool', '1.json'), 20)
    await bytes(join(dir, 'other.txt'), 7)
    const measured = await measureStorage(dir)
    assert.equal(measured.categories.database, 1000)
    assert.equal(measured.categories.wal, 200)
    assert.equal(measured.categories.blobs, 50)
    assert.equal(measured.categories.backups, 300)
    assert.equal(measured.categories.state, 30)
    assert.equal(measured.categories.spool, 20)
    assert.equal(measured.categories.other, 7)
    assert.equal(measured.totalBytes, 1607)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cleanup keeps recent visible messages, the newest mini-app instance and its newest snapshots', async () => {
  const dir = await makeFixture()
  try {
    const ids = await listPrunableMessageIds(dir, { keepMessages: 3 })
    assert.equal(ids.length, 20)
    assert.ok(ids.includes(1) && ids.includes(11) && ids.includes(30), 'old text, the old .xdc and old chat text are listed')
    assert.ok(!ids.includes(18) && !ids.includes(21), 'recent text and the newest .xdc are not listed')
    assert.ok(!ids.includes(22), 'hidden snapshot mails are removed offline, not through the core')
    assert.ok(!ids.includes(40), 'a special chat (trash) is removed offline')

    const stats = await pruneStorage(dir, { keepMessages: 3, keepUpdates: 2 })
    assert.deepEqual(stats, { messagesRemoved: 28, updatesRemoved: 8 })

    const db = new DatabaseSync(join(dir, 'accounts', ACCOUNT, 'dc.db'), { readOnly: true })
    try {
      const kept = db.prepare('select id from msgs order by id').all().map((row) => row.id)
      assert.deepEqual(kept, [18, 19, 20, 21, 33, 34, 35])
      const updates = db.prepare('select msg_id, update_item from msgs_status_updates order by id').all()
        .map((row) => [row.msg_id, row.update_item])
      assert.deepEqual(updates, [[21, 'new snapshot 5'], [21, 'new snapshot 6']])
      assert.deepEqual(db.prepare('select msg_id from reactions').all().map((row) => row.msg_id), [21])
      assert.equal(db.prepare('select count(*) as n from broadcasted_reactions').get().n, 0)
      assert.equal(db.prepare('select count(*) as n from reactions_need_broadcast').get().n, 0)
      assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok')
    } finally {
      db.close()
    }
    assert.deepEqual(await listPrunableMessageIds(dir, { keepMessages: 3 }), [])
    assert.ok((await readFile(join(dir, 'state.json'), 'utf8')).includes('"webxdc"'), 'state.json is left alone')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an instance the state still points at survives even when a newer .xdc exists', async () => {
  const dir = await makeFixture({ 11: 11 })
  try {
    await pruneStorage(dir, { keepMessages: 3, keepUpdates: 1 })
    const db = new DatabaseSync(join(dir, 'accounts', ACCOUNT, 'dc.db'), { readOnly: true })
    try {
      assert.deepEqual(db.prepare('select id from msgs where type=80 order by id').all().map((row) => row.id), [11, 21])
      assert.deepEqual(db.prepare('select msg_id from msgs_status_updates order by msg_id').all().map((row) => row.msg_id), [11, 21])
    } finally {
      db.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('cleanup removes account backups under accounts/ and leaves live accounts alone', async () => {
  const dir = await scratch()
  try {
    await bytes(join(dir, 'accounts', ACCOUNT, 'dc.db'), 10)
    await bytes(join(dir, 'accounts', `${ACCOUNT}.pre-2.74-20261227-131055`, 'dc.db'), 10)
    await bytes(join(dir, 'accounts', 'stray-copy', 'dc.db'), 10)
    await writeFile(join(dir, 'accounts', 'accounts.toml'), 'selected_account = 1\n')
    await writeFile(join(dir, 'accounts', 'accounts.lock'), '')
    const removed = await removeAccountBackups(dir)
    assert.deepEqual(removed.sort(), ['stray-copy', `${ACCOUNT}.pre-2.74-20261227-131055`].sort())
    assert.equal((await readFile(join(dir, 'accounts', 'accounts.toml'), 'utf8')).startsWith('selected_account = 1'), true, 'accounts.toml is core state, not a backup')
    assert.deepEqual((await readdir(join(dir, 'accounts'))).sort(), ['accounts.lock', 'accounts.toml', ACCOUNT].sort())
    const db = new DatabaseSync(join(dir, 'accounts', ACCOUNT, 'dc.db'))
    db.close()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

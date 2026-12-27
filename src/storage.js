/**
 * Storage accounting and offline pruning of the plugin's Delta Chat data.
 *
 * The account database grows in two ways: history messages, and mini-app
 * snapshots. Every snapshot is a hidden "Webxdc Status Update" message in
 * `msgs` plus a row in `msgs_status_updates`; each one carries a full copy of
 * the state (60-90 KB) and older copies are never needed again. Stable space
 * therefore means keeping only the recent visible messages of every chat and
 * the newest few snapshots of each live mini-app instance.
 *
 * `pruneStorage` runs while the Delta Chat core is stopped. Deleting messages
 * through the core first is still worthwhile (it tells the IMAP server to drop
 * them too), but the snapshot mails and the trash are removed directly here.
 */
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Visible messages kept per chat by a cleanup. */
export const STORAGE_KEEP_MESSAGES = 50
/** Mini-app snapshots kept per live instance by a cleanup. */
export const STORAGE_KEEP_UPDATES = 3

/** An account directory is a UUID; anything else under `accounts/` is a backup. */
const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ACCOUNT_DIR = new RegExp(`^${UUID_PATTERN}$`, 'iu')
/** An account copy made before an upgrade, e.g. `<uuid>.pre-2.74-20261227-131055`. */
const ACCOUNT_COPY = new RegExp(`^${UUID_PATTERN}\\.`, 'iu')
/** Files at the data root that are state, not data. */
const STATE_FILE = /^(?:state\.json|status\.json|invite\.)/u
/** Text Delta Chat gives the hidden message that carries a webxdc status update. */
const SNAPSHOT_TEXT = 'Webxdc Status Update'

/** @returns total bytes under a file or directory; missing paths are 0. */
async function entryBytes(path) {
  const info = await stat(path).catch(() => undefined)
  if (info === undefined) return 0
  if (!info.isDirectory()) return info.size
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    total += await entryBytes(join(path, entry.name))
  }
  return total
}

/**
 * Measure the plugin data directory, split into the categories the settings
 * page shows.
 * @param dir - the plugin's data directory (`dataDir()`).
 * @returns `{ totalBytes, categories }` with byte counts for every category.
 */
export async function measureStorage(dir) {
  const categories = { database: 0, wal: 0, blobs: 0, backups: 0, state: 0, spool: 0, other: 0 }
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.name === 'spool') {
      categories.spool += await entryBytes(path)
      continue
    }
    if (entry.name === 'accounts' && entry.isDirectory()) {
      for (const account of await readdir(path, { withFileTypes: true }).catch(() => [])) {
        const accountPath = join(path, account.name)
        if (!account.isDirectory()) {
          // accounts.toml / accounts.lock: core's account index and lock.
          categories.state += await entryBytes(accountPath)
          continue
        }
        if (!ACCOUNT_DIR.test(account.name)) {
          categories.backups += await entryBytes(accountPath)
          continue
        }
        for (const item of await readdir(accountPath, { withFileTypes: true }).catch(() => [])) {
          const itemPath = join(accountPath, item.name)
          if (item.name === 'dc.db') categories.database += await entryBytes(itemPath)
          else if (item.name === 'dc.db-wal' || item.name === 'dc.db-shm') categories.wal += await entryBytes(itemPath)
          else if (item.name === 'dc.db-blobs') categories.blobs += await entryBytes(itemPath)
          else categories.other += await entryBytes(itemPath)
        }
      }
      continue
    }
    if (STATE_FILE.test(entry.name)) categories.state += await entryBytes(path)
    else categories.other += await entryBytes(path)
  }
  const totalBytes = Object.values(categories).reduce((sum, value) => sum + value, 0)
  return { totalBytes, categories }
}

/** @returns the `webxdc` map (chat id → instance message id) persisted in state.json. */
async function readWebxdcInstances(dir) {
  try {
    const parsed = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
    return parsed?.webxdc !== null && typeof parsed?.webxdc === 'object' ? parsed.webxdc : {}
  } catch {
    return {}
  }
}

/** @returns directories under `accounts/` that are live accounts (UUID names). */
async function liveAccountDirs(accountsPath) {
  const entries = await readdir(accountsPath, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => entry.isDirectory() && ACCOUNT_DIR.test(entry.name))
    .map((entry) => join(accountsPath, entry.name))
}

/** @returns whether a `msgs` row is the hidden mail that carries a webxdc status update. */
function isSnapshotMessage(row) {
  if (Number(row.hidden) !== 1 || Number(row.type) !== 10) return false
  return row.txt === SNAPSHOT_TEXT || String(row.param ?? '').includes('E={"updates"')
}

/**
 * Compute the message ids a cleanup keeps: the newest visible messages of
 * every real chat, the newest mini-app instance of every chat, the instances
 * the state table still points at, and hidden messages that are not snapshots.
 * @param db - open account database.
 * @param keepMessages - visible messages kept per chat.
 * @param webxdc - chat id → instance message id from state.json.
 * @returns a Set of message ids.
 */
function keepSet(db, keepMessages, webxdc) {
  const keep = new Set()
  for (const chat of db.prepare('select id from chats where id > 9').all()) {
    const rows = db.prepare('select id from msgs where chat_id = ? and hidden = 0 and type <> 80 order by id desc limit ?').all(chat.id, keepMessages)
    for (const row of rows) keep.add(Number(row.id))
    const latest = db.prepare('select max(id) as id from msgs where chat_id = ? and type = 80').get(chat.id)
    if (latest?.id !== null && latest?.id !== undefined) keep.add(Number(latest.id))
  }
  for (const value of Object.values(webxdc ?? {})) {
    const id = Number(value)
    if (Number.isSafeInteger(id) && id > 0) keep.add(id)
  }
  // Hidden messages that are not snapshots (read receipts, call info, ...) are
  // tiny; leave them alone rather than risk removing something core expects.
  for (const row of db.prepare('select id, hidden, type, txt, param from msgs where hidden = 1').all()) {
    if (!isSnapshotMessage(row)) keep.add(Number(row.id))
  }
  return keep
}

/**
 * The non-snapshot messages a cleanup would drop, for asking the core to
 * delete them from the IMAP server as well. Snapshot mails and the trash are
 * intentionally left out: core refuses messages that are already "gone", and
 * snapshot mails are only a local store here.
 * @param dir - the plugin's data directory.
 * @param options - `{ keepMessages, webxdc }` overrides, mostly for tests.
 * @returns message ids across live accounts.
 */
export async function listPrunableMessageIds(dir, { keepMessages = STORAGE_KEEP_MESSAGES, webxdc } = {}) {
  const { DatabaseSync } = await import('node:sqlite')
  const instances = webxdc ?? await readWebxdcInstances(dir)
  const ids = []
  for (const accountDir of await liveAccountDirs(join(dir, 'accounts'))) {
    const dbPath = join(accountDir, 'dc.db')
    if (!(await stat(dbPath).catch(() => undefined))?.isFile()) continue
    let db
    try {
      db = new DatabaseSync(dbPath, { readOnly: true })
    } catch {
      continue
    }
    try {
      const keep = keepSet(db, keepMessages, instances)
      for (const row of db.prepare('select id, chat_id, hidden, type, txt, param from msgs').all()) {
        // Special chats (trash, deaddrop, ...) are removed offline; the core
        // already treats their rows as gone.
        if (Number(row.chat_id) <= 9) continue
        if (isSnapshotMessage(row)) continue
        if (!keep.has(Number(row.id))) ids.push(Number(row.id))
      }
    } finally {
      db.close()
    }
  }
  return ids
}

/** @returns a writable connection, retrying briefly while Windows releases the dead core's lock. */
async function openForWrite(DatabaseSync, path) {
  let last
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      return new DatabaseSync(path)
    } catch (error) {
      last = error
      await new Promise((resolve) => { setTimeout(resolve, 200) })
    }
  }
  throw last
}

/**
 * Prune every live account database and compact it. The caller must have
 * stopped the core first (`stopRuntime` + wait for `close`).
 * @param dir - the plugin's data directory.
 * @param options - `{ keepMessages, keepUpdates, webxdc }` overrides.
 * @returns `{ messagesRemoved, updatesRemoved }`.
 */
export async function pruneStorage(dir, { keepMessages = STORAGE_KEEP_MESSAGES, keepUpdates = STORAGE_KEEP_UPDATES, webxdc } = {}) {
  const { DatabaseSync } = await import('node:sqlite')
  const instances = webxdc ?? await readWebxdcInstances(dir)
  const stats = { messagesRemoved: 0, updatesRemoved: 0 }
  for (const accountDir of await liveAccountDirs(join(dir, 'accounts'))) {
    const dbPath = join(accountDir, 'dc.db')
    if (!(await stat(dbPath).catch(() => undefined))?.isFile()) continue
    const db = await openForWrite(DatabaseSync, dbPath)
    try {
      db.exec('PRAGMA foreign_keys=ON')
      const count = (table) => Number(db.prepare(`select count(*) as n from ${table}`).get().n)
      const beforeMessages = count('msgs')
      const beforeUpdates = count('msgs_status_updates')
      const keep = keepSet(db, keepMessages, instances)
      db.exec('BEGIN')
      try {
        db.exec('CREATE TEMP TABLE IF NOT EXISTS keep_ids (id INTEGER PRIMARY KEY)')
        db.exec('DELETE FROM keep_ids')
        const addKeep = db.prepare('insert or ignore into keep_ids (id) values (?)')
        for (const id of keep) addKeep.run(id)
        db.exec('CREATE TEMP TABLE IF NOT EXISTS keep_updates (id INTEGER PRIMARY KEY)')
        db.exec('DELETE FROM keep_updates')
        const addUpdate = db.prepare('insert or ignore into keep_updates (id) values (?)')
        const instancesToKeep = db.prepare('select id from keep_ids where id in (select id from msgs where type = 80)').all()
        for (const instance of instancesToKeep) {
          for (const row of db.prepare('select id from msgs_status_updates where msg_id = ? order by id desc limit ?').all(instance.id, keepUpdates)) {
            addUpdate.run(row.id)
          }
        }
        db.exec('DELETE FROM msgs_status_updates WHERE id NOT IN (SELECT id FROM keep_updates)')
        db.exec('DELETE FROM reactions WHERE msg_id NOT IN (SELECT id FROM keep_ids)')
        db.exec('DELETE FROM broadcasted_reactions WHERE msg_id NOT IN (SELECT id FROM keep_ids)')
        db.exec('DELETE FROM reactions_need_broadcast WHERE msg_id NOT IN (SELECT id FROM keep_ids)')
        db.exec('DELETE FROM msgs WHERE id NOT IN (SELECT id FROM keep_ids)')
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      db.exec('DROP TABLE IF EXISTS temp.keep_ids')
      db.exec('DROP TABLE IF EXISTS temp.keep_updates')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.exec('VACUUM')
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      stats.messagesRemoved += beforeMessages - count('msgs')
      stats.updatesRemoved += beforeUpdates - count('msgs_status_updates')
    } finally {
      db.close()
    }
  }
  return stats
}

/**
 * Remove account backups under `accounts/` (pre-upgrade copies and any other
 * entry that is not a live UUID account directory). Live accounts stay.
 * @param dir - the plugin's data directory.
 * @param options - `{ accountCopiesOnly }`: restrict automatic removal to
 *   `<live-uuid>.*` copies, so a stray unrelated entry is left to the manual
 *   cleanup.
 * @returns names removed.
 */
export async function removeAccountBackups(dir, { accountCopiesOnly = false } = {}) {
  const accountsPath = join(dir, 'accounts')
  const removed = []
  for (const entry of await readdir(accountsPath, { withFileTypes: true }).catch(() => [])) {
    // Files at this level (accounts.toml, accounts.lock) belong to the core's
    // account manager and must never be treated as backups.
    if (!entry.isDirectory() || ACCOUNT_DIR.test(entry.name)) continue
    if (accountCopiesOnly && !ACCOUNT_COPY.test(entry.name)) continue
    await rm(join(accountsPath, entry.name), { recursive: true, force: true })
    removed.push(entry.name)
  }
  return removed
}

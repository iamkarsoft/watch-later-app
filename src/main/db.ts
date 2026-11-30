import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Tombs } from '../shared/library.ts'
import { KINDS, type Kind, type Kinds, type Library, type Op } from '../shared/types.ts'

const LIB: Record<Kind, keyof Library> = { video: 'videos', collection: 'collections', subscription: 'subscriptions' }

/** Everything lives in one SQLite file: items as JSON, deletions, and this Mac's settings. */
export class Db {
  private db: DatabaseSync
  private dir: string
  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
    this.db = new DatabaseSync(join(dir, 'watch-later.sqlite'))
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS docs (kind TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS tombs (kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;`)
  }
  load(): Library {
    const out: Library = { videos: [], collections: [], subscriptions: [] }
    for (const r of this.db.prepare('SELECT kind, json FROM docs').all() as { kind: Kind; json: string }[]) if (LIB[r.kind]) (out[LIB[r.kind]] as unknown[]).push(JSON.parse(r.json))
    out.videos.sort((a, b) => b.addedAt - a.addedAt)
    out.collections.sort((a, b) => b.createdAt - a.createdAt)
    out.subscriptions.sort((a, b) => b.createdAt - a.createdAt)
    return out
  }
  get<K extends Kind>(kind: K, id: string): Kinds[K] | null {
    const r = this.db.prepare('SELECT json FROM docs WHERE kind = ? AND id = ?').get(kind, id) as { json: string } | undefined
    return r ? JSON.parse(r.json) : null
  }
  all<K extends Kind>(kind: K): Kinds[K][] { return (this.db.prepare('SELECT json FROM docs WHERE kind = ?').all(kind) as { json: string }[]).map((r) => JSON.parse(r.json)) }
  private tx(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try { fn(); this.db.exec('COMMIT') } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }
  /** Deleting a video or collection leaves a tombstone so the deletion reaches other Macs. */
  apply(ops: Op[], now = Date.now()) {
    const put = this.db.prepare('INSERT INTO docs VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET json = excluded.json')
    const del = this.db.prepare('DELETE FROM docs WHERE kind = ? AND id = ?')
    const tomb = this.db.prepare('INSERT INTO tombs VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET at = excluded.at')
    const untomb = this.db.prepare('DELETE FROM tombs WHERE kind = ? AND id = ?')
    this.tx(() => {
      for (const op of ops) {
        if (!KINDS.includes(op.kind)) throw new Error(`Unknown kind ${op.kind}`)
        for (const d of op.put ?? []) { if (typeof d?.id !== 'string' || !d.id) throw new Error('Missing id'); put.run(op.kind, d.id, JSON.stringify(d)); untomb.run(op.kind, d.id) }
        for (const id of op.del ?? []) { if (del.run(op.kind, id).changes && op.kind !== 'subscription') tomb.run(op.kind, id, now) }
      }
    })
  }
  tombs(): Tombs {
    const rows = this.db.prepare('SELECT kind, id, at FROM tombs').all() as { kind: Kind; id: string; at: number }[]
    return { videos: rows.filter((r) => r.kind === 'video').map((r) => ({ id: r.id, deletedAt: r.at })), collections: rows.filter((r) => r.kind === 'collection').map((r) => ({ id: r.id, deletedAt: r.at })) }
  }
  /** Swaps in a merged library in one transaction. */
  replace(lib: Library, tombs: Tombs) {
    this.tx(() => {
      this.db.exec('DELETE FROM docs; DELETE FROM tombs')
      const put = this.db.prepare('INSERT INTO docs VALUES (?, ?, ?)'), tomb = this.db.prepare('INSERT OR REPLACE INTO tombs VALUES (?, ?, ?)')
      for (const k of KINDS) for (const d of lib[LIB[k]]) put.run(k, d.id, JSON.stringify(d))
      for (const t of tombs.videos) tomb.run('video', t.id, t.deletedAt)
      for (const t of tombs.collections) tomb.run('collection', t.id, t.deletedAt)
    })
  }
  kv(key: string): string | null { return (this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null }
  kvSet(key: string, value: string | null) { if (value === null) this.db.prepare('DELETE FROM kv WHERE key = ?').run(key); else this.db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value) }
  json<T>(key: string, fallback: T): T { const v = this.kv(key); try { return v ? { ...fallback, ...JSON.parse(v) } : fallback } catch { return fallback } }
  /** One copy a day, the last 14 kept. */
  backup(today: string) {
    const dir = join(this.dir, 'backups'), f = join(dir, `${today}.sqlite`)
    mkdirSync(dir, { recursive: true })
    if (existsSync(f)) return
    this.db.prepare('VACUUM INTO ?').run(f)
    for (const x of readdirSync(dir).filter((n) => /^\d{4}-\d\d-\d\d\.sqlite$/.test(n)).sort().slice(0, -14)) rmSync(join(dir, x))
  }
  close() { this.db.close() }
}

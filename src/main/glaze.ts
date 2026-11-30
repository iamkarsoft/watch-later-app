import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { cleanCollection, cleanSubscription, cleanVideo } from '../shared/library.ts'
import { AUTO_SYNC, SPEEDS, type Collection, type Prefs, type ShortcutKey, type Subscription, type Tombstone, type Video } from '../shared/types.ts'

/**
 * Reads what the Glaze version of Watch Later saved in its web storage on this Mac.
 * Only reads; the Glaze app keeps working as before.
 */
const ROOT = process.env.WL_GLAZE_WEBKIT || join(homedir(), 'Library/WebKit')
const SUPPORT = process.env.WL_GLAZE_SUPPORT || join(homedir(), 'Library/Application Support')

function find(dir: string, depth: number, out: string[]) {
  if (depth < 0) return
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  for (const n of names) {
    const p = join(dir, n)
    if (n === 'localstorage.sqlite3') out.push(p)
    else if (!n.includes('.') || n.startsWith('app.glaze')) { try { if (statSync(p).isDirectory()) find(p, depth - 1, out) } catch { /* unreadable */ } }
  }
}
const mtime = (p: string) => Math.max(...[p, p + '-wal'].map((f) => { try { return statSync(f).mtimeMs } catch { return 0 } }))

function read(file: string): Map<string, string> | null {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const rows = db.prepare("SELECT key, value FROM ItemTable WHERE key LIKE 'watch-later:%'").all() as { key: string; value: Uint8Array | string }[]
    // WebKit stores the values as UTF-16.
    const m = new Map(rows.map((r) => [r.key.slice('watch-later:'.length), typeof r.value === 'string' ? r.value : Buffer.from(r.value).toString('utf16le')]))
    return m.has('videos') ? m : null
  } catch { return null } finally { db?.close() }
}
/** The newest Glaze Watch Later storage, if there is one. */
export function locate(): { file: string; bundle: string } | null {
  let bundles: string[]
  try { bundles = readdirSync(ROOT).filter((n) => n.startsWith('app.glaze.macos.')) } catch { return null }
  const found: { file: string; bundle: string; at: number }[] = []
  for (const b of bundles) { const files: string[] = []; find(join(ROOT, b), 7, files); for (const f of files) if (read(f)) found.push({ file: f, bundle: b, at: mtime(f) }) }
  found.sort((a, b) => b.at - a.at)
  return found[0] ?? null
}

export interface GlazeData {
  videos: Video[]; collections: Collection[]; subscriptions: Subscription[]; tombs: { videos: Tombstone[]; collections: Tombstone[] }
  prefs: Partial<Prefs>; apiKey: string; clientId: string; clientSecret: string; syncFile: string
  gh: { owner: string; repo: string; sync: boolean }
  shortcuts: Partial<Record<ShortcutKey, string>>
}
export function readGlaze(): GlazeData | null {
  const at = locate()
  if (!at) return null
  const m = read(at.file)!
  const json = (k: string, fb: any) => { try { const v = m.get(k); return v ? JSON.parse(v) : fb } catch { return fb } }
  const s = (k: string) => m.get(k) ?? ''
  const arr = <T>(k: string, f: (x: any) => T | null) => (Array.isArray(json(k, [])) ? json(k, []) : []).map(f).filter((x: T | null): x is T => x !== null)
  const tombs = json('tombstones', {}), isT = (t: any) => t && typeof t.id === 'string' && typeof t.deletedAt === 'number'
  const prefs: Partial<Prefs> = {}
  if (m.has('preferredBrowser')) prefs.browser = s('preferredBrowser')
  if (m.has('openMode')) prefs.openMode = s('openMode') === 'player' ? 'player' : 'browser'
  if (SPEEDS.includes(Number(s('playbackSpeed')))) prefs.speed = Number(s('playbackSpeed'))
  if (m.has('autoplayNext')) prefs.autoplay = s('autoplayNext') === '1'
  if (m.has('showPlayerChrome')) prefs.showChrome = s('showPlayerChrome') === '1'
  if (m.has('playerAlwaysOnTop')) prefs.onTop = s('playerAlwaysOnTop') !== '0'
  if (AUTO_SYNC.includes(Number(s('autoSyncIntervalMinutes')))) prefs.autoSync = Number(s('autoSyncIntervalMinutes'))
  const shortcuts: GlazeData['shortcuts'] = {}
  try {
    const j = JSON.parse(readFileSync(join(SUPPORT, at.bundle, 'shortcut-settings.json'), 'utf8'))
    if (typeof j.clipboardPlayAccelerator === 'string') shortcuts.clipboard = j.clipboardPlayAccelerator
    if (typeof j.bringPlayerToFrontAccelerator === 'string') shortcuts.front = j.bringPlayerToFrontAccelerator
    if (typeof j.showChromeAccelerator === 'string') shortcuts.chrome = j.showChromeAccelerator
  } catch { /* defaults stay */ }
  return {
    videos: arr('videos', cleanVideo), collections: arr('collections', cleanCollection), subscriptions: arr('subscriptions', cleanSubscription),
    tombs: { videos: (tombs.videos ?? []).filter(isT), collections: (tombs.collections ?? []).filter(isT) },
    prefs, apiKey: s('youtubeApiKey'), clientId: s('youtubeClientId'), clientSecret: s('youtubeClientSecret'),
    syncFile: existsSync(s('syncFilePath')) ? s('syncFilePath') : '',
    gh: { owner: s('githubBackupOwner'), repo: s('githubBackupRepo'), sync: s('githubSyncEnabled') === '1' },
    shortcuts,
  }
}

import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, screen, shell, Tray, type MenuItemConstructorOptions } from 'electron'
import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { buildSnapshot, plural, extractVideoId, mergeLibrary, newCollection, newVideo, nextInQueue, normalizeUrl, parseLinkInput, parseSnapshot, sameSnapshot, videoKey, watchUrl, linkKey, playlistId, duplicateMessage, type Snapshot, type Tombs } from '../shared/library.ts'
import { AUTO_SYNC, DEFAULT_PREFS, SHORTCUT_DEFAULTS, SPEEDS, type AddResult, type Collection, type Library, type Op, type Prefs, type Push, type Ref, type Rpc, type ShortcutKey, type Status, type Subscription, type SubVideo, type Video } from '../shared/types.ts'
import { Db } from './db.ts'
import { GhError, GitHub, ghPath, ghToken } from './github.ts'
import { locate, readGlaze } from './glaze.ts'
import { fetchChannel, fetchChannelVideos, fetchMeta, fetchPlaylist, fetchPublishedDates, listBrowsers, openInBrowser } from './net.ts'
import { bringToFront, initPlayer, openPlayer, playerSignedIn, refreshAfterLike, setOnTop, setShowChrome, setSpeed, signInPlayer, signOutPlayer } from './player.ts'
import { AuthError, REDIRECT, YouTube } from './youtube.ts'

const TEST = !!process.env.WL_DATA
if (TEST) app.setPath('userData', process.env.WL_DATA!)
const SCHEME = 'watchlater'
let db: Db, yt: YouTube, win: BrowserWindow | null = null, panel: BrowserWindow | null = null, tray: Tray | null = null, quitting = false, ready = false
const early: string[] = []
const log = (m: string, x?: unknown) => console.log('[watch-later]', m, x ?? '')

// ── Settings kept on this Mac ─────────────────────────────────────────────
const prefs = (): Prefs => db.json('prefs', DEFAULT_PREFS)
interface FileCfg { path: string; lastAt: number; error: string }
interface GhCfg { auth: 'gh' | 'token'; login: string; owner: string; repo: string; sync: boolean; lastSyncAt: number; lastBackupAt: number; url: string; error: string }
const fileCfg = () => db.json<FileCfg>('file', { path: '', lastAt: 0, error: '' })
const ghCfg = () => db.json<GhCfg>('github', { auth: 'gh', login: '', owner: '', repo: '', sync: false, lastSyncAt: 0, lastBackupAt: 0, url: '', error: '' })
const setJson = (k: string, x: object) => { db.kvSet(k, JSON.stringify(x)); sendStatus() }
const saveFile = (x: Partial<FileCfg>) => setJson('file', { ...fileCfg(), ...x })
const saveGh = (x: Partial<GhCfg>) => setJson('github', { ...ghCfg(), ...x })
/** Secrets go through the keychain. Test runs keep them in their own folder instead, so no keychain prompt appears. */
function secret(k: string): string {
  const v = db.kv('secret.' + k)
  if (!v) return ''
  if (v.startsWith('plain:')) return v.slice(6)
  try { return safeStorage.decryptString(Buffer.from(v, 'base64')) } catch { return '' }
}
function setSecret(k: string, v: string | null) {
  if (!v) return db.kvSet('secret.' + k, null)
  if (TEST) return db.kvSet('secret.' + k, 'plain:' + v)
  if (!safeStorage.isEncryptionAvailable()) throw new Error('The keychain is unavailable, so this cannot be stored safely')
  db.kvSet('secret.' + k, safeStorage.encryptString(v).toString('base64'))
}
const apiKey = () => { const k = secret('apiKey'); if (!k) throw new Error('Add a YouTube Data API key in Settings first'); return k }

// ── Status shown in the window ────────────────────────────────────────────
let pending = false, syncing = 0, fileBytes = 0, ghBusy = false, ytChannel = '', glazeFound = false
const shortcutOk: Record<ShortcutKey, boolean> = { clipboard: false, front: false, chrome: false }
const shortcuts = () => db.json<Record<ShortcutKey, string>>('shortcuts', SHORTCUT_DEFAULTS)
function status(): Status {
  const f = fileCfg(), g = ghCfg(), s = shortcuts()
  return {
    file: { path: f.path, lastAt: f.lastAt, bytes: fileBytes, error: f.error },
    gh: { cli: !!ghPath(), auth: g.auth, login: g.login, owner: g.owner, repo: g.repo, sync: g.sync, lastSyncAt: g.lastSyncAt, lastBackupAt: g.lastBackupAt, url: g.url, error: g.error, busy: ghBusy },
    yt: { clientId: db.kv('yt.clientId') ?? '', hasSecret: !!secret('ytSecret'), connected: yt.connected(), channel: ytChannel, hasApiKey: !!secret('apiKey'), redirect: REDIRECT, playerSignedIn: playerSignedIn() },
    shortcuts: Object.fromEntries((Object.keys(SHORTCUT_DEFAULTS) as ShortcutKey[]).map((k) => [k, { accel: s[k], ok: shortcutOk[k] }])) as Status['shortcuts'],
    pending, syncing: syncing > 0, dir: app.getPath('userData'), glaze: glazeFound,
  }
}
function send(e: Push, except?: Electron.WebContents) { for (const w of [win, panel]) if (w && !w.isDestroyed() && w.webContents !== except) w.webContents.send('push', e) }
const sendStatus = () => send({ t: 'status', status: status() })
const toast = (text: string, bad = false) => send({ t: 'toast', text, bad })

/** Every change to the library goes through here. */
function commit(ops: Op[], from?: Electron.WebContents) {
  db.apply(ops)
  send({ t: 'ops', ops }, from)
  changed()
}
const put = (v: Video) => commit([{ kind: 'video', put: [v] }])
const touch = (v: Video, x: Partial<Video>): Video => ({ ...v, ...x, updatedAt: Date.now() })
function lib(): Library { return db.load() }

// ── Adding ────────────────────────────────────────────────────────────────
/** The saved video for a link, however the link is written (youtu.be, ?si=…, a timestamp). */
function findVideo(url: string): Video | null {
  const k = linkKey(url)
  return db.all('video').find((v) => v.url === url || linkKey(v.url) === k) ?? null
}
/** A collection by name, any case, or a new one (saved by the caller). */
function collectionNamed(name: string): Collection {
  // "~my-course" finds "My Course", since a word typed after a link cannot hold spaces.
  const norm = (x: string) => x.trim().toLowerCase().replace(/[\s_-]+/g, ' ')
  return db.all('collection').find((x) => !x.sourceUrl && norm(x.name) === norm(name)) ?? db.all('collection').find((x) => norm(x.name) === norm(name)) ?? newCollection(name)
}
async function add(text: string, into?: string): Promise<AddResult> {
  const p = parseLinkInput(text), url = normalizeUrl(p.url)
  if (!url) return { status: 'invalid' }
  const dup = findVideo(url)
  if (dup) return addAgain(dup, p, into)
  const m = await fetchMeta(url)
  // It may have been saved while the details were loading.
  const again = findVideo(url)
  if (again) return addAgain(again, p, into)
  const v = newVideo({ url, videoId: m.videoId, title: m.title ?? '', author: m.author, thumbnail: m.thumbnail, tags: p.tags, publishedAt: m.publishedAt })
  commit([{ kind: 'video', put: [v] }, { kind: 'collection', put: fileInto(v.id, into, p.collections) }])
  return { status: m.title ? 'added' : 'needs-title', video: v }
}
/** The collections (the one being viewed, plus any ~named) that don't hold the video yet, with it added. */
function fileInto(id: string, into: string | undefined, names: string[]): Collection[] {
  const target = into ? db.get('collection', into) : null, cols = new Map<string, Collection>()
  for (const c of [...(target ? [target] : []), ...names.map(collectionNamed)]) {
    const cur = cols.get(c.id) ?? c
    if (!cur.videoIds.includes(id)) cols.set(c.id, { ...cur, videoIds: [...cur.videoIds, id], updatedAt: Date.now() })
  }
  return [...cols.values()]
}
/** A link that is already saved is never saved twice; any new #tags and ~collections still apply to it. */
function addAgain(v: Video, p: { tags: string[]; collections: string[] }, into?: string): AddResult {
  const tags = p.tags.filter((t) => !v.tags.includes(t)), cols = fileInto(v.id, into, p.collections)
  const video = tags.length ? touch(v, { tags: [...v.tags, ...tags] }) : v
  if (tags.length || cols.length) commit([{ kind: 'video', put: tags.length ? [video] : [] }, { kind: 'collection', put: cols }])
  return { status: 'duplicate', video, filed: cols.map((c) => c.name), tagged: tags.length > 0 }
}
async function addFromLink(link: string) {
  let u: URL
  try { u = new URL(link) } catch { return }
  if (u.protocol !== SCHEME + ':' || (u.hostname || u.pathname.replace(/^\/+/, '').split('/')[0]) !== 'add') return
  const url = u.searchParams.get('url')?.trim()
  if (!url) return toast('That link had nothing to save', true)
  const list = (k: string) => (u.searchParams.get(k) ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  show()
  try {
    const r = await add([url, ...list('tags').map((t) => '#' + t.replace(/\s+/g, '-')), ...list('collections').map((c) => '~' + c.replace(/\s+/g, '-'))].join(' '))
    if (r.status === 'invalid') toast('That link is not a web address', true)
    else if (r.status === 'duplicate') toast(duplicateMessage(r))
    else if (r.status === 'added') toast(`Saved “${r.video.title}”`)
    else { toast('Saved. Add a title.'); send({ t: 'edit', id: r.video.id }) }
  } catch (e: any) { toast(e?.message ?? String(e), true) }
}

// ── Opening and autoplay ──────────────────────────────────────────────────
let queue: Ref[] = []
function owner(vid: string): Subscription | null { return db.all('subscription').find((s) => s.videos.some((v) => v.videoId === vid)) ?? null }
function urlOf(r: Ref) { if (r.k === 's') return watchUrl(r.vid); return db.get('video', r.id)?.url ?? null }
function markPlayed(sub: Subscription, vid: string, played = true) {
  commit([{ kind: 'subscription', put: [{ ...sub, updatedAt: Date.now(), videos: sub.videos.map((v) => (v.videoId === vid ? { ...v, played, playedAt: played ? Date.now() : null } : v)) }] }])
}
function like(videoId: string | null) {
  if (!videoId || !yt.connected()) return
  yt.like(videoId).then(() => refreshAfterLike(videoId), (e) => {
    log('Auto-like failed', String(e?.message ?? e))
    if (e instanceof AuthError) { toast('YouTube auto-like stopped working. Reconnect it in Settings.', true); sendStatus() }
  })
}
async function openRef(r: Ref, how: Parameters<Rpc['open']>[1], q: Ref[]) {
  const url = urlOf(r)
  if (!url) throw new Error('That video is no longer in your list')
  const p = prefs()
  if (how === 'player' || (how === 'default' && p.openMode === 'player')) {
    await openPlayer(url, { speed: p.speed, autoplay: p.autoplay, showChrome: p.showChrome, onTop: p.onTop })
    if (q.length) queue = q
  } else await openInBrowser(url, typeof how === 'object' ? how.browser : p.browser || null)
  if (r.k === 'v') {
    const v = db.get('video', r.id)!
    if (!v.watched) put(touch(v, { watched: true, watchedAt: Date.now(), inProgress: false }))
    like(v.videoId ?? extractVideoId(v.url))
  } else {
    // The channel that owns it now, which may not be the one it was opened from.
    const s = db.get('subscription', r.sub) ?? owner(r.vid)
    if (s && s.videos.find((v) => v.videoId === r.vid && !v.played)) markPlayed(s, r.vid)
    like(r.vid)
  }
}
function fresh(r: Ref) {
  if (r.k === 'v') { const v = db.get('video', r.id); return !!v && !v.watched }
  const s = db.get('subscription', r.sub), sv = s?.videos.find((v) => v.videoId === r.vid)
  if (!sv || sv.played) return false
  const saved = db.all('video').find((v) => v.videoId === r.vid)
  return !saved?.watched
}
function onEnded(url: string) {
  const k = videoKey(url), saved = db.all('video').find((v) => v.inProgress && videoKey(v.url) === k)
  if (saved) put(touch(saved, { inProgress: false }))
  if (!prefs().autoplay || !queue.length) return
  const i = queue.findIndex((r) => { const u = urlOf(r); return u && videoKey(u) === k })
  const next = nextInQueue(queue, i, fresh)
  if (next) openRef(next, 'player', queue).catch((e) => toast(e.message, true))
}
function onUnfinished(url: string) {
  const k = videoKey(url)
  let v = db.all('video').find((x) => videoKey(x.url) === k) ?? null
  if (v?.inProgress) return
  if (!v) {
    const id = extractVideoId(url), s = id ? owner(id) : null, sv = s?.videos.find((x) => x.videoId === id)
    if (!s || !sv) return
    v = fromChannel(s, sv)
  }
  put(touch(v, { inProgress: true }))
  toast(`Added to Now Playing: “${v.title || v.url}”`)
}
function fromChannel(s: Subscription, sv: SubVideo): Video {
  const v = newVideo({ url: watchUrl(sv.videoId), videoId: sv.videoId, title: sv.title, author: s.name, thumbnail: sv.thumbnail, tags: [], publishedAt: sv.publishedAt })
  return sv.played ? { ...v, watched: true, watchedAt: sv.playedAt ?? Date.now() } : v
}

// ── YouTube playlists and channels ────────────────────────────────────────
async function addPlaylist(url: string): Promise<{ collection: Collection; existed: boolean }> {
  const list = playlistId(url)
  if (!list) throw new Error('That doesn’t look like a YouTube playlist link (it needs a ?list=… id)')
  // The same playlist, however its link is written, is added once.
  const added = db.all('collection').find((c) => c.sourceUrl && playlistId(c.sourceUrl) === list)
  if (added) return { collection: added, existed: true }
  const key = apiKey(), d = await fetchPlaylist(key, url.trim()), now = Date.now(), byKey = new Map(db.all('video').map((v) => [linkKey(v.url), v]))
  const newOnes: Video[] = [], ids = d.videos.map((x) => {
    const u = watchUrl(x.videoId), have = byKey.get('yt:' + x.videoId) ?? newOnes.find((v) => v.url === u)
    if (have) return have.id
    const v = newVideo({ url: u, videoId: x.videoId, title: x.title, author: 'YouTube', thumbnail: x.thumbnail, tags: [], publishedAt: x.publishedAt }, now)
    newOnes.push(v)
    return v.id
  })
  const c: Collection = { ...newCollection(d.title, now), videoIds: [...new Set(ids)], sourceUrl: url.trim() }
  commit([{ kind: 'video', put: newOnes }, { kind: 'collection', put: [c] }])
  return { collection: c, existed: false }
}
function mergeVideos(old: SubVideo[], got: { videoId: string; title: string; thumbnail: string | null; publishedAt: number }[], append: boolean) {
  const prev = new Map(old.map((v) => [v.videoId, v]))
  let added = 0
  const fresh = got.filter((g, i) => got.findIndex((x) => x.videoId === g.videoId) === i).map((g) => { const p = prev.get(g.videoId); if (!p) added++; return { ...g, played: p?.played ?? false, playedAt: p?.playedAt ?? null } })
  const ids = new Set(fresh.map((v) => v.videoId))
  const videos = append ? [...old, ...fresh.filter((v) => !prev.has(v.videoId))] : [...fresh, ...old.filter((v) => !ids.has(v.videoId))].sort((a, b) => b.publishedAt - a.publishedAt)
  return { videos, added }
}
async function addChannel(url: string): Promise<Subscription> {
  const key = apiKey(), info = await fetchChannel(key, url)
  const have = db.all('subscription').find((s) => s.channelId === info.channelId)
  if (have) throw new Error(`You already follow ${have.name}`)
  const page = await fetchChannelVideos(key, info.uploadsPlaylistId), now = Date.now()
  const s: Subscription = { id: newCollection('').id, ...info, videos: mergeVideos([], page.videos, false).videos, nextPageToken: page.nextPageToken, lastFetchedAt: now, createdAt: now, updatedAt: now }
  commit([{ kind: 'subscription', put: [s] }])
  return s
}
async function refreshChannel(id: string, more = false): Promise<number> {
  const s = db.get('subscription', id)
  if (!s) throw new Error('That channel is no longer followed')
  if (more && !s.nextPageToken) return 0
  const page = await fetchChannelVideos(apiKey(), s.uploadsPlaylistId, more ? s.nextPageToken! : undefined)
  const now = db.get('subscription', id)
  if (!now) return 0
  const m = mergeVideos(now.videos, page.videos, more)
  // Refreshing reads the newest page again; older pages already loaded stay, and so does the place to continue from.
  const next = more ? page.nextPageToken : now.videos.length > page.videos.length && now.nextPageToken ? now.nextPageToken : page.nextPageToken
  commit([{ kind: 'subscription', put: [{ ...now, videos: m.videos, nextPageToken: next, lastFetchedAt: more ? now.lastFetchedAt : Date.now(), updatedAt: Date.now() }] }])
  return m.added
}
async function refreshStale() {
  if (!secret('apiKey')) return
  for (const s of db.all('subscription')) if (!s.lastFetchedAt || Date.now() - s.lastFetchedAt > 6 * 3600000) await refreshChannel(s.id).catch((e) => log('Channel refresh failed', e?.message))
}
async function backfillDates() {
  const todo = db.all('video').filter((v) => v.publishedAt === undefined).slice(0, 300)
  if (!todo.length) return
  const got = await fetchPublishedDates(todo.map((v) => v.url), secret('apiKey') || null).catch(() => ({} as Record<string, number | null>))
  // A looked-up date is not an edit, so it does not change updatedAt.
  const done = todo.map((v) => db.get('video', v.id)).filter((v): v is Video => !!v && v.publishedAt === undefined && v.url in got).map((v) => ({ ...v, publishedAt: got[v.url] }))
  if (done.length) { db.apply([{ kind: 'video', put: done }]); send({ t: 'ops', ops: [{ kind: 'video', put: done }] }) }
}

// ── Backup and sync ───────────────────────────────────────────────────────
const snapshot = () => { const p = prefs(); return buildSnapshot(lib(), db.tombs(), p) }
const toJson = (s: Snapshot) => JSON.stringify(s, null, 2)
/** Folds a backup into the library. Returns how much it added. */
function mergeIn(s: Snapshot) {
  const before = toJson({ ...snapshot(), exportedAt: 0 })
  const m = mergeLibrary(lib(), db.tombs(), s)
  if (s.preferredBrowser && !prefs().browser) db.kvSet('prefs', JSON.stringify({ ...prefs(), browser: s.preferredBrowser }))
  db.replace(m.lib, m.tombs)
  const changedNow = before !== toJson({ ...snapshot(), exportedAt: 0 })
  if (changedNow) { send({ t: 'lib', lib: m.lib }); send({ t: 'prefs', prefs: prefs() }) }
  return { videos: m.addedVideos, collections: m.addedCollections, changed: changedNow }
}
let fileTimer: ReturnType<typeof setTimeout> | null = null, lastWritten: Snapshot | null = null
function changed() {
  if (!fileCfg().path) return
  if (!pending) { pending = true; sendStatus() }
  if (fileTimer) clearTimeout(fileTimer)
  fileTimer = setTimeout(() => { fileTimer = null; syncFile(false).catch(() => {}) }, 1500)
}
function fileError(e: any) {
  const msg = e?.code === 'EPERM' || e?.code === 'EACCES' ? 'macOS blocked access to the sync file. Allow Watch Later in System Settings > Privacy & Security > Files and Folders.' : String(e?.message ?? e)
  saveFile({ error: msg })
  return new Error(msg)
}
/** Reads the linked file, merges it in, and writes the result back when it differs. */
async function syncFile(stamp = true): Promise<{ videos: number; collections: number }> {
  const path = fileCfg().path
  if (!path) return { videos: 0, collections: 0 }
  syncing++; sendStatus()
  try {
    let theirs: Snapshot | null = null, text: string | null = null
    try { text = await readFile(path, 'utf8') } catch (e: any) { if (e?.code !== 'ENOENT') throw fileError(e) }
    if (text !== null && text.trim()) { theirs = parseSnapshot(text); if (!theirs) throw fileError(new Error(`${basename(path)} is not a Watch Later file, so it was left alone`)) }
    const got = theirs ? mergeIn(theirs) : { videos: 0, collections: 0 }
    const mine = snapshot()
    if (!sameSnapshot(mine, theirs)) {
      const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`)
      try { await writeFile(tmp, toJson(mine)); await rename(tmp, path) } catch (e) { throw fileError(e) }
      lastWritten = mine
    }
    fileBytes = (await stat(path).catch(() => null))?.size ?? 0
    pending = false
    saveFile({ error: '', ...(stamp ? { lastAt: Date.now() } : {}) })
    return got
  } finally { syncing--; sendStatus() }
}
async function gh(): Promise<GitHub> {
  const c = ghCfg()
  if (c.auth === 'token') { const t = secret('ghToken'); if (!t) throw new GhError('Connect to GitHub first'); return new GitHub(t) }
  return new GitHub(await ghToken())
}
async function ghRun<T>(fn: (g: GitHub, c: GhCfg) => Promise<T>): Promise<T> {
  const c = ghCfg()
  if (!c.login) throw new Error('Connect to GitHub first')
  if (!c.owner || !c.repo) throw new Error('Choose a repository first')
  ghBusy = true; sendStatus()
  try { const r = await fn(await gh(), c); saveGh({ error: '' }); return r }
  catch (e: any) { saveGh({ error: String(e?.message ?? e) }); throw e }
  finally { ghBusy = false; sendStatus() }
}
const ghMessage = () => { const n = db.all('video').length; return `Watch Later backup: ${n} ${n === 1 ? 'video' : 'videos'}` }
const ghBackup = () => ghRun(async (g, c) => { const url = await g.write(c.owner, c.repo, toJson(snapshot()), ghMessage()); saveGh({ lastBackupAt: Date.now(), url }); return url })
/** Pulls the backup file in, merges it, and pushes back only when something differs. */
const ghSync = () => ghRun(async (g, c) => {
  const text = await g.read(c.owner, c.repo), theirs = text ? parseSnapshot(text) : null
  if (text && !theirs) throw new Error(`The file in ${c.owner}/${c.repo} is not a Watch Later backup`)
  const got = theirs ? mergeIn(theirs) : { videos: 0, collections: 0 }, mine = snapshot()
  if (!sameSnapshot(mine, theirs)) { const url = await g.write(c.owner, c.repo, toJson(mine), ghMessage()); saveGh({ url, lastBackupAt: Date.now() }) }
  saveGh({ lastSyncAt: Date.now() })
  return got
})
async function syncAll(quiet: boolean): Promise<string> {
  const jobs: Promise<{ videos: number; collections: number }>[] = []
  if (fileCfg().path) jobs.push(syncFile())
  const g = ghCfg()
  if (g.sync && g.login && g.owner && g.repo) jobs.push(ghSync())
  if (!jobs.length) throw new Error('Link a sync file or turn on GitHub sync in Settings first')
  const r = await Promise.allSettled(jobs), bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult | undefined
  const n = r.reduce((a, x) => a + (x.status === 'fulfilled' ? x.value.videos : 0), 0)
  if (bad) throw bad.reason
  const msg = n ? `Added ${n} ${n === 1 ? 'video' : 'videos'} from your other Mac` : 'Up to date'
  if (!quiet || n) toast(msg)
  return msg
}
let autoTimer: ReturnType<typeof setInterval> | null = null
function scheduleAutoSync() {
  if (autoTimer) clearInterval(autoTimer)
  const m = prefs().autoSync
  autoTimer = m ? setInterval(() => syncAll(true).catch((e) => log('Auto-sync failed', e?.message)), m * 60000) : null
}

async function importGlaze(): Promise<string> {
  const g = readGlaze()
  if (!g) throw new Error('No Glaze Watch Later data was found on this Mac')
  const m = mergeIn({ app: 'watch-later', version: 2, exportedAt: Date.now(), videos: g.videos, collections: g.collections, subscriptions: g.subscriptions, preferredBrowser: g.prefs.browser ?? '', openMode: g.prefs.openMode ?? 'browser', deletedVideos: g.tombs.videos, deletedCollections: g.tombs.collections })
  setPrefs(g.prefs)
  if (g.apiKey && !secret('apiKey')) setSecret('apiKey', g.apiKey)
  if (g.clientId && !db.kv('yt.clientId')) { db.kvSet('yt.clientId', g.clientId); if (g.clientSecret) setSecret('ytSecret', g.clientSecret) }
  if (g.syncFile && !fileCfg().path) saveFile({ path: g.syncFile, error: '' })
  const c = ghCfg()
  if (g.gh.owner && g.gh.repo && !c.repo) {
    saveGh({ owner: g.gh.owner, repo: g.gh.repo, sync: g.gh.sync })
    if (!c.login && ghPath()) await ghToken().then((t) => new GitHub(t).login()).then((login) => saveGh({ auth: 'gh', login }), () => {})
  }
  for (const [k, a] of Object.entries(g.shortcuts) as [ShortcutKey, string][]) if (a !== shortcuts()[k]) setShortcut(k, a)
  send({ t: 'lib', lib: lib() }); sendStatus()
  if (fileCfg().path) syncFile().catch(() => {})
  const subs = g.subscriptions.length
  return `Imported ${plural(g.videos.length, 'video')}, ${plural(g.collections.length, 'collection')} and playlists${subs ? `, ${plural(subs, 'channel')}` : ''}, and your settings${m.changed ? '' : '. Everything was already here'}.`
}

// ── Global shortcuts ──────────────────────────────────────────────────────
const actions: Record<ShortcutKey, () => void> = {
  clipboard: async () => {
    const text = (await clipboard.readText().catch(() => '')).trim(), url = /^https?:\/\//i.test(text) ? normalizeUrl(text) : null
    if (!url) { new Notification({ title: 'Watch Later', body: 'The clipboard doesn’t contain a link to play.' }).show(); return }
    const p = prefs()
    openPlayer(url, { speed: p.speed, showChrome: p.showChrome, onTop: p.onTop, autoplay: false }).catch((e) => log('Clipboard play failed', e?.message))
  },
  front: () => {
    setPrefs({ onTop: !prefs().onTop })
    if (!bringToFront()) new Notification({ title: 'Watch Later', body: `Nothing is playing. The player will ${prefs().onTop ? 'stay on top' : 'be able to go behind other windows'}.` }).show()
  },
  chrome: () => setPrefs({ showChrome: !prefs().showChrome }),
}
function registerShortcuts() {
  const s = shortcuts()
  for (const k of Object.keys(actions) as ShortcutKey[]) { try { shortcutOk[k] = globalShortcut.register(s[k], actions[k]) } catch { shortcutOk[k] = false } }
}
/** Keeps the old shortcut when the new one is taken or not valid. */
function setShortcut(k: ShortcutKey, accel: string): boolean {
  const s = shortcuts(), old = s[k]
  if (accel === old && shortcutOk[k]) return true
  if (Object.entries(s).some(([x, a]) => x !== k && a === accel)) return false
  try { if (shortcutOk[k]) globalShortcut.unregister(old) } catch { /* was not registered */ }
  let ok = false
  try { ok = globalShortcut.register(accel, actions[k]) } catch { ok = false }
  if (ok) { shortcutOk[k] = true; db.kvSet('shortcuts', JSON.stringify({ ...s, [k]: accel })) }
  else { try { shortcutOk[k] = globalShortcut.register(old, actions[k]) } catch { shortcutOk[k] = false } }
  sendStatus()
  return ok
}

function setPrefs(x: Partial<Prefs>) {
  const was = prefs(), p: Prefs = { ...was, ...x }
  if (!SPEEDS.includes(p.speed)) p.speed = was.speed
  if (!AUTO_SYNC.includes(p.autoSync)) p.autoSync = was.autoSync
  if (!['system', 'light', 'dark'].includes(p.theme)) p.theme = was.theme
  db.kvSet('prefs', JSON.stringify(p))
  if (p.theme !== was.theme) nativeTheme.themeSource = p.theme
  if (p.speed !== was.speed) setSpeed(p.speed)
  if (p.onTop !== was.onTop) setOnTop(p.onTop)
  if (p.showChrome !== was.showChrome) setShowChrome(p.showChrome)
  if (p.autoSync !== was.autoSync) scheduleAutoSync()
  if (p.menuBar !== was.menuBar) setTray(p.menuBar)
  // These two travel in the sync file.
  if (p.browser !== was.browser || p.openMode !== was.openMode) changed()
  send({ t: 'prefs', prefs: p })
}

// ── Windows and menus ─────────────────────────────────────────────────────
function show() {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return }
  win = new BrowserWindow({ width: 1080, height: 740, minWidth: 640, minHeight: 460, show: false, title: 'Watch Later', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 }, vibrancy: 'sidebar', visualEffectState: 'followWindow', backgroundColor: '#00000000', webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.once('ready-to-show', () => win?.show())
  // Closing keeps the app running, so shortcuts and links still work.
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win?.hide() } })
  win.on('closed', () => { win = null })
  win.on('focus', () => { if (fileCfg().path && !syncing) syncFile(false).catch(() => {}) })
  win.loadFile(join(__dirname, 'index.html'))
}
const menu = (a: string) => { show(); win?.webContents.send('push', { t: 'menu', a } satisfies Push) }

// ── Menu bar: a small panel for saving links, like the Raycast command ────────
const PW = 380, PH = 344
let panelHidden = 0
const prefsWeb = { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
function createPanel() {
  // A panel-type window takes the keyboard without bringing the main window forward.
  panel = new BrowserWindow({ width: PW, height: PH, show: false, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, type: 'panel', transparent: true, vibrancy: 'popover', visualEffectState: 'active', roundedCorners: true, webPreferences: prefsWeb })
  panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  panel.webContents.on('will-navigate', (e) => e.preventDefault())
  panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Timed here rather than on 'hide', which macOS reports late.
  panel.on('blur', () => { if (panel?.isVisible() && !TEST) { panelHidden = Date.now(); panel.hide() } })
  panel.on('close', (e) => { if (!quitting) { e.preventDefault(); panel?.hide() } })
  panel.loadFile(join(__dirname, 'index.html'), { hash: 'panel' })
}
function togglePanel() {
  if (!panel || !tray) return
  if (panel.isVisible()) { panel.hide(); return }
  // Clicking the icon blurs the panel first; without this it would close and open again.
  if (Date.now() - panelHidden < 250) return
  const b = tray.getBounds(), area = (b.width ? screen.getDisplayMatching(b) : screen.getPrimaryDisplay()).workArea
  const x = b.width ? b.x + b.width / 2 - PW / 2 : area.x + area.width - PW - 8
  panel.setBounds({ x: Math.round(Math.max(area.x + 6, Math.min(x, area.x + area.width - PW - 6))), y: Math.round(area.y + 5), width: PW, height: PH })
  panel.show(); panel.focus()
  panel.webContents.send('push', { t: 'panel' } satisfies Push)
}
/** A play button in a rounded frame, drawn here so there is no image file; macOS tints it. */
function trayIcon() {
  const S = 36, b = Buffer.alloc(S * S * 4)
  const clamp = (x: number) => Math.max(0, Math.min(1, x))
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const qx = Math.abs(x + 0.5 - 18) - 12, qy = Math.abs(y + 0.5 - 18) - 9, box = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 4
    // Triangle pointing right, centred.
    const px = x + 0.5, py = y + 0.5, tri = Math.max(14 - px, (px - 14) * 0.53 + Math.abs(py - 18) * 0.85 - 5.2)
    b[(y * S + x) * 4 + 3] = Math.round(255 * Math.max(clamp(1.6 - Math.abs(box)), clamp(0.5 - tri)))
  }
  const i = nativeImage.createFromBitmap(b, { width: S, height: S, scaleFactor: 2 })
  i.setTemplateImage(true)
  return i
}
function setTray(on: boolean) {
  if (!on) { tray?.destroy(); tray = null; panel?.hide(); return }
  if (tray) return
  if (!panel) createPanel()
  tray = new Tray(trayIcon())
  tray.setToolTip('Watch Later')
  if (TEST) (globalThis as any).wlTray = tray // lets the tests click it
  const items = () => Menu.buildFromTemplate([
    { label: 'Save a Link…', click: togglePanel },
    { label: 'Play Copied Link', accelerator: shortcutOk.clipboard ? shortcuts().clipboard : undefined, click: () => actions.clipboard() },
    { type: 'separator' }, { label: 'Open Watch Later', click: show }, { label: 'Settings…', click: () => menu('settings') },
    { type: 'separator' }, { label: 'Hide Menu Bar Icon', click: () => setPrefs({ menuBar: false }) }, { label: 'Quit Watch Later', click: () => app.quit() },
  ])
  tray.setIgnoreDoubleClickEvents(true)
  tray.on('click', (e) => (e.ctrlKey ? tray!.popUpContextMenu(items()) : togglePanel()))
  tray.on('right-click', () => tray!.popUpContextMenu(items()))
}
function buildMenu() {
  const go = (label: string, accelerator: string, a: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => menu(a) })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Watch Later', submenu: [{ role: 'about' }, { type: 'separator' }, go('Settings…', 'CmdOrCtrl+,', 'settings'), { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'File', submenu: [go('Add Link', 'CmdOrCtrl+N', 'add'), go('New Collection', 'CmdOrCtrl+Shift+N', 'new-collection'), go('Add Playlist…', '', 'add-playlist'), go('Follow Channel…', '', 'add-channel'), { type: 'separator' }, go('Sync Now', 'CmdOrCtrl+Shift+S', 'sync'), { type: 'separator' }, go('Import Backup…', '', 'import'), go('Export Backup…', '', 'export'), { type: 'separator' }, { role: 'close' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, go('Find', 'CmdOrCtrl+F', 'find')] },
    { label: 'View', submenu: [...['All Videos', 'Unwatched', 'Watched', 'To Keep', 'Now Playing'].map((l, i) => go(l, `CmdOrCtrl+${i + 1}`, `go:${['all', 'unwatched', 'watched', 'toKeep', 'nowPlaying'][i]}`)), { type: 'separator' }, go('Refresh Channel', 'CmdOrCtrl+R', 'refresh'), { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as MenuItemConstructorOptions])] },
    { role: 'windowMenu' },
  ]))
}

type Handlers = { [K in keyof Rpc]: (e: Electron.IpcMainInvokeEvent, ...a: Parameters<Rpc[K]>) => ReturnType<Rpc[K]> | Promise<ReturnType<Rpc[K]>> }
const str = (x: unknown, what = 'value') => { if (typeof x !== 'string') throw new Error(`Missing ${what}`); return x }
const handlers: Handlers = {
  load: () => ({ lib: lib(), prefs: prefs(), status: status() }),
  apply: (e, ops) => commit(ops, e.sender),
  'prefs.set': (_, p) => setPrefs(p ?? {}),
  add: (_, text, into) => add(str(text, 'link'), typeof into === 'string' ? into : undefined),
  open: (_, r, how, q) => openRef(r, how, Array.isArray(q) ? q.slice(0, 5000) : []),
  browsers: () => listBrowsers(),
  copy: (_, t) => clipboard.writeText(str(t)),
  'url.open': (_, u) => openInBrowser(str(u), prefs().browser || null),
  'playlist.add': (_, u) => addPlaylist(str(u, 'link')),
  'channel.add': (_, u) => addChannel(str(u, 'link')),
  'channel.refresh': (_, id) => refreshChannel(str(id)),
  'channel.more': (_, id) => refreshChannel(str(id), true),
  'channel.save': (_, sub, vid) => {
    const have = db.all('video').find((v) => v.videoId === vid || videoKey(v.url) === 'yt:' + vid)
    if (have) return have
    const s = db.get('subscription', str(sub)), sv = s?.videos.find((v) => v.videoId === vid)
    if (!s || !sv) throw new Error('That video is no longer in the channel list')
    const v = fromChannel(s, sv)
    put(v)
    return v
  },
  export: async () => {
    const name = `watch-later-${new Date().toISOString().slice(0, 10)}.json`
    const path = process.env.WL_EXPORT_DIR ? join(process.env.WL_EXPORT_DIR, name) : (await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('downloads'), name), filters: [{ name: 'JSON', extensions: ['json'] }] })).filePath
    if (!path) return null
    await writeFile(path, toJson(snapshot()))
    return path
  },
  import: async () => {
    const path = process.env.WL_IMPORT_FILE ?? (await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Watch Later backup', extensions: ['json'] }] })).filePaths[0]
    if (!path) return null
    const s = parseSnapshot(await readFile(path, 'utf8'))
    if (!s) throw new Error(`${basename(path)} is not a Watch Later backup`)
    const choice = process.env.WL_IMPORT_FILE ? 0 : (await dialog.showMessageBox(win!, { type: 'question', message: `Import ${basename(path)}?`, detail: `It has ${s.videos.length} videos and ${s.collections.length} collections.\n\nMerge adds them to your library, keeping the newest version of anything in both. Replace makes your library exactly the backup.`, buttons: ['Merge', 'Replace', 'Cancel'], defaultId: 0, cancelId: 2 })).response
    if (choice === 2) return null
    if (choice === 1) {
      db.replace({ videos: s.videos, collections: s.collections, subscriptions: s.subscriptions ?? lib().subscriptions }, { videos: s.deletedVideos, collections: s.deletedCollections })
      send({ t: 'lib', lib: lib() }); changed()
      return `Replaced your library with ${s.videos.length} videos`
    }
    const r = mergeIn(s); changed()
    return r.videos || r.collections ? `Added ${plural(r.videos, 'video')} and ${plural(r.collections, 'collection')}` : 'Nothing new in that backup'
  },
  'glaze.import': () => importGlaze(),
  'file.link': async (_, mode) => {
    const path = process.env.WL_SYNC_FILE ?? (mode === 'new'
      ? (await dialog.showSaveDialog(win!, { title: 'New sync file', message: 'Put it in iCloud Drive or Dropbox so your other Mac can use it too.', defaultPath: join(app.getPath('home'), 'Library/Mobile Documents/com~apple~CloudDocs/watch-later-sync.json'), filters: [{ name: 'JSON', extensions: ['json'] }] })).filePath
      : (await dialog.showOpenDialog(win!, { title: 'Use an existing sync file', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })).filePaths[0])
    if (!path) return
    if (mode === 'existing') { const s = parseSnapshot(await readFile(path, 'utf8').catch(() => '')); if (!s) throw new Error(`${basename(path)} is not a Watch Later file`) }
    const was = fileCfg().path
    saveFile({ path, error: '', lastAt: 0 })
    try { await syncFile() } catch (e) { saveFile({ path: was }); throw e }
  },
  'file.unlink': () => { saveFile({ path: '', lastAt: 0, error: '' }); fileBytes = 0; pending = false; sendStatus() },
  'sync.now': () => syncAll(true),
  'gh.connect': async (_, auth, token) => {
    const t = auth === 'gh' ? await ghToken() : String(token ?? '').trim()
    if (!t || /\s/.test(t)) throw new Error('Paste a token first')
    const login = await new GitHub(t).login()
    if (auth === 'token') setSecret('ghToken', t); else setSecret('ghToken', null)
    const c = ghCfg()
    saveGh({ auth, login, error: '', ...(c.login && c.login !== login ? { owner: '', repo: '', sync: false } : {}), ...(!c.owner ? { owner: login } : {}) })
  },
  'gh.disconnect': () => { setSecret('ghToken', null); setJson('github', { ...ghCfg(), login: '', sync: false, error: '' }) },
  'gh.owners': async () => (await gh()).owners(),
  'gh.repos': async (_, owner) => (await gh()).repos(str(owner)),
  'gh.set': async (_, x) => {
    const c = ghCfg(), next = { ...(x.owner !== undefined ? { owner: x.owner.trim() } : {}), ...(x.repo !== undefined ? { repo: x.repo.trim() } : {}), ...(x.sync !== undefined ? { sync: !!x.sync } : {}) }
    if ((next.owner !== undefined && next.owner !== c.owner) || (next.repo !== undefined && next.repo !== c.repo)) Object.assign(next, { lastSyncAt: 0, lastBackupAt: 0, url: '', error: '' })
    saveGh(next)
    if (x.sync && !c.sync) { try { const r = await ghSync(); if (r.videos) toast(`Added ${plural(r.videos, 'video')} from GitHub`) } catch (e) { saveGh({ sync: false }); throw e } }
  },
  'gh.backup': () => ghBackup(),
  'gh.sync': async () => { const r = await ghSync(); return r.videos ? `Added ${r.videos} ${r.videos === 1 ? 'video' : 'videos'}` : 'Up to date' },
  'yt.set': (_, x) => {
    if (x.clientId !== undefined) { const id = x.clientId.trim(); if (id !== (db.kv('yt.clientId') ?? '')) { yt.disconnect(); ytChannel = '' } db.kvSet('yt.clientId', id || null) }
    if (x.clientSecret !== undefined) { if (x.clientSecret.trim() !== secret('ytSecret')) { yt.disconnect(); ytChannel = '' } setSecret('ytSecret', x.clientSecret.trim() || null) }
    if (x.apiKey !== undefined) setSecret('apiKey', x.apiKey.trim() || null)
    sendStatus()
  },
  'yt.connect': async () => { await yt.connect(); ytChannel = (await yt.check()).channel; sendStatus() },
  'yt.disconnect': () => { yt.disconnect(); ytChannel = ''; sendStatus() },
  'player.signin': () => { signInPlayer() },
  'player.signout': async () => { await signOutPlayer(); sendStatus() },
  'shortcut.set': (_, k, accel) => { if (!(k in actions)) throw new Error('Unknown shortcut'); return setShortcut(k, str(accel)) },
  // The extension stays in the project folder the app was built from.
  'raycast.reveal': () => shell.showItemInFolder(join(process.env.WL_SOURCE || app.getAppPath(), 'raycast-extension', 'package.json')),
  'app.reveal': () => shell.openPath(app.getPath('userData')).then(() => {}),
  'panel.close': () => { panel?.hide() },
  'panel.clip': async () => { const t = (await clipboard.readText().catch(() => '')).trim(); return /^https?:\/\/\S+$/i.test(t) || /^https?:\/\/\S+(\s+[#~]\S+)*$/i.test(t) ? t : '' },
  'app.show': (_, id) => { panel?.hide(); show(); if (typeof id === 'string') win?.webContents.send('push', { t: 'edit', id } satisfies Push) },
}
ipcMain.handle('rpc', async (e, m: keyof Rpc, args: unknown[]) => {
  const ours = [win, panel].some((w) => w && !w.isDestroyed() && e.senderFrame === w.webContents.mainFrame)
  if (!ours || !Object.hasOwn(handlers, m)) return { ok: false, error: 'Not allowed' }
  try { return { ok: true, value: await (handlers[m] as any)(e, ...(Array.isArray(args) ? args : [])) } } catch (err: any) { return { ok: false, error: String(err?.message ?? err) } }
})

// ── Start ─────────────────────────────────────────────────────────────────
app.on('will-finish-launching', () => app.on('open-url', (e, url) => { e.preventDefault(); if (ready) addFromLink(url); else early.push(url) }))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_e, argv) => { const l = argv.find((a) => a.startsWith(SCHEME + '://')); if (l) addFromLink(l); else show() })
  app.on('activate', show)
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => {})
  app.on('will-quit', () => { globalShortcut.unregisterAll(); if (db) { if (fileTimer && fileCfg().path) { clearTimeout(fileTimer) } db.close() } })
  app.whenReady().then(() => {
    try { db = new Db(app.getPath('userData')); db.load() }
    catch (e: any) { dialog.showErrorBox('Watch Later could not open its data', `${e.message}\n\nNothing was changed. Daily copies are in:\n${join(app.getPath('userData'), 'backups')}`); app.exit(1); return }
    yt = new YouTube({
      client: () => { const id = db.kv('yt.clientId'), s = secret('ytSecret'); return id && s ? { id, secret: s } : null },
      refresh: () => secret('ytRefresh') || null,
      setRefresh: (t) => setSecret('ytRefresh', t),
    })
    initPlayer({ ended: onEnded, unfinished: onUnfinished, log, signedIn: (v) => { if (ready) { sendStatus(); if (v) toast('Signed in to YouTube in the floating window') } } })
    nativeTheme.themeSource = prefs().theme
    if (!TEST && !app.isDefaultProtocolClient(SCHEME)) app.setAsDefaultProtocolClient(SCHEME)
    buildMenu(); registerShortcuts(); show(); setTray(prefs().menuBar)
    ready = true
    for (const l of early.splice(0)) addFromLink(l)
    glazeFound = !TEST || !!process.env.WL_GLAZE_WEBKIT ? !!locate() : false
    scheduleAutoSync()
    const day = () => { try { db.backup(new Date().toISOString().slice(0, 10)) } catch (e) { log('Backup failed', e) } }
    day(); setInterval(day, 3600000)
    if (!TEST) {
      setTimeout(() => {
        yt.check().then((r) => { ytChannel = r.channel; sendStatus() })
        if (fileCfg().path) syncFile(false).catch(() => {})
        const g = ghCfg(); if (g.sync && g.login && g.owner && g.repo) ghSync().catch(() => {})
        backfillDates().catch(() => {}); refreshStale().catch(() => {})
      }, 1500)
    }
    sendStatus()
  })
}

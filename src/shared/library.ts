import type { Collection, Library, OpenMode, Subscription, Tombstone, Video } from './types.ts'

export const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** Adds https:// to casual input; null unless it is a web address. */
export function normalizeUrl(raw: string): string | null {
  const t = raw.trim()
  if (!t || /\s/.test(t)) return null
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`)
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname.includes('.') && u.hostname !== 'localhost') return null
    return u.toString()
  } catch { return null }
}

/** "url #tag ~collection" → the first other word as the url, plus tags and collections. */
export function parseLinkInput(raw: string) {
  const tags: string[] = [], collections: string[] = []
  let url = ''
  for (const w of raw.trim().split(/\s+/)) {
    if (w.length > 1 && w[0] === '#') { if (!tags.includes(w.slice(1))) tags.push(w.slice(1)) }
    else if (w.length > 1 && w[0] === '~') { if (!collections.includes(w.slice(1))) collections.push(w.slice(1)) }
    else if (w && !url) url = w
  }
  return { url, tags, collections }
}

const YT = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'])
const host = (u: URL) => u.hostname.replace(/^www\./, '')
export function isYouTube(raw: string) { try { return YT.has(host(new URL(raw))) } catch { return false } }
export function extractVideoId(raw: string): string | null {
  let u: URL
  try { u = new URL(raw) } catch { return null }
  const h = host(u)
  if (h === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null
  if (!YT.has(h)) return null
  if (u.pathname === '/watch') return u.searchParams.get('v')
  const p = u.pathname.split('/').filter(Boolean)
  return p.length >= 2 && ['shorts', 'embed', 'v', 'live'].includes(p[0]) ? p[1] : null
}
export const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`
/** The same video across URL shapes: the YouTube id, else origin + path. */
export function videoKey(raw: string) {
  const id = extractVideoId(raw)
  if (id) return 'yt:' + id
  try { const u = new URL(raw); return u.origin + u.pathname.replace(/\/$/, '') } catch { return raw }
}

const TRACKING = /^(utm_.+|si|fbclid|gclid|igshid|mc_cid|mc_eid|ref_src|feature|pp)$/i
/**
 * What makes two saved links the same thing: the YouTube video, else the address
 * without tracking parameters, the #fragment, "www." or a trailing slash.
 * Unlike videoKey it keeps the other query parameters, so ?id=1 and ?id=2 stay apart.
 */
export function linkKey(raw: string) {
  const id = extractVideoId(raw)
  if (id) return 'yt:' + id
  try {
    const u = new URL(raw)
    const q = [...u.searchParams].filter(([k]) => !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b))
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${q.length ? '?' + new URLSearchParams(q) : ''}`
  } catch { return raw }
}
/** The ?list= id of a YouTube playlist link. */
export function playlistId(raw: string): string | null {
  try { return isYouTube(raw.trim()) ? new URL(raw.trim()).searchParams.get('list') : null } catch { return null }
}

export function newVideo(x: Pick<Video, 'url' | 'videoId' | 'title' | 'author' | 'thumbnail' | 'tags'> & { publishedAt?: number | null }, now = Date.now()): Video {
  return { id: uid(), addedAt: now, updatedAt: now, watched: false, watchedAt: null, toKeep: false, inProgress: false, ...x }
}
export function newCollection(name: string, now = Date.now()): Collection { return { id: uid(), name: name.trim(), createdAt: now, updatedAt: now, videoIds: [] } }

export function relativeDate(ts: number, now = Date.now()) {
  const d = now - ts, day = 86400000
  if (d < 60000) return 'just now'
  if (d < 3600000) return `${Math.floor(d / 60000)}m ago`
  if (d < day) return `${Math.floor(d / 3600000)}h ago`
  if (d < 7 * day) return `${Math.floor(d / day)}d ago`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
export const formatDateTime = (ts: number) => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
/** Just the time today, the day otherwise; fits a narrow sidebar. */
export function shortDateTime(ts: number, now = new Date()) {
  const d = new Date(ts)
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}
export const formatDate = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
export function formatBytes(n: number) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB` }

/** "Today", "This week", or the month. */
export function dateLabel(ts: number, now = new Date()) {
  const d = new Date(ts), start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 86400000)
  if (diff <= 0) return 'Today'
  if (diff < 7) return 'This week'
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
}
/** Runs of neighbours with the same label; the input must already be sorted. */
export function groupRuns<T>(items: T[], label: (x: T) => string) {
  const out: { label: string; items: T[] }[] = []
  for (const x of items) { const l = label(x), last = out.at(-1); if (last && last.label === l) last.items.push(x); else out.push({ label: l, items: [x] }) }
  return out
}
export function sortVideos(list: Video[], mode: 'newest' | 'oldest' | 'title', dateOf: (v: Video) => number = (v) => v.addedAt) {
  const s = [...list]
  if (mode === 'title') s.sort((a, b) => (a.title || a.url).localeCompare(b.title || b.url))
  else s.sort((a, b) => (mode === 'newest' ? dateOf(b) - dateOf(a) : dateOf(a) - dateOf(b)))
  return s
}
/** Unwatched first, keeping the order within each group. */
export const sinkWatched = <T extends { watched?: boolean; played?: boolean }>(l: T[]) => [...l].sort((a, b) => Number(a.watched ?? a.played) - Number(b.watched ?? b.played))
export function allTags(videos: Video[]) {
  const m = new Map<string, number>()
  for (const v of videos) for (const t of v.tags) m.set(t, (m.get(t) ?? 0) + 1)
  return [...m].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag))
}
export const cleanTag = (t: string) => t.trim().replace(/^#+/, '').replace(/\s+/g, '-')

/** The next item after `current` that is still unwatched, wrapping round to the start. */
export function nextInQueue<T>(queue: T[], current: number, fresh: (x: T) => boolean): T | null {
  for (const x of [...queue.slice(current + 1), ...queue.slice(0, Math.max(current, 0))]) if (fresh(x)) return x
  return null
}

// ── Backup / sync file. The same shape the Glaze version of the app writes, so both can share a file. ──
export interface Snapshot {
  app: 'watch-later'; version: number; exportedAt: number
  videos: Video[]; collections: Collection[]
  preferredBrowser: string; openMode: OpenMode
  deletedVideos: Tombstone[]; deletedCollections: Tombstone[]
  /** Only written by this app; files without it leave subscriptions alone. */
  subscriptions?: Subscription[]
}
export interface Tombs { videos: Tombstone[]; collections: Tombstone[] }

export function buildSnapshot(lib: Library, tombs: Tombs, prefs: { browser: string; openMode: OpenMode }, now = Date.now()): Snapshot {
  return { app: 'watch-later', version: 2, exportedAt: now, videos: lib.videos, collections: lib.collections, preferredBrowser: prefs.browser, openMode: prefs.openMode, deletedVideos: tombs.videos, deletedCollections: tombs.collections, subscriptions: lib.subscriptions }
}
const obj = (x: unknown): x is Record<string, any> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isTomb = (t: unknown): t is Tombstone => obj(t) && typeof t.id === 'string' && typeof t.deletedAt === 'number'
const str = (x: unknown) => (typeof x === 'string' ? x : null)
export function cleanVideo(v: any): Video | null {
  if (!obj(v) || typeof v.id !== 'string' || typeof v.url !== 'string') return null
  const addedAt = typeof v.addedAt === 'number' ? v.addedAt : Date.now()
  return {
    ...v, id: v.id, url: v.url, videoId: str(v.videoId), title: str(v.title) ?? '', author: str(v.author), thumbnail: str(v.thumbnail),
    tags: Array.isArray(v.tags) ? v.tags.filter((t: unknown) => typeof t === 'string') : [], addedAt, updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : addedAt,
    watched: !!v.watched, watchedAt: typeof v.watchedAt === 'number' ? v.watchedAt : null, toKeep: !!v.toKeep, inProgress: !!v.inProgress,
  }
}
export function cleanCollection(c: any): Collection | null {
  if (!obj(c) || typeof c.id !== 'string' || !Array.isArray(c.videoIds)) return null
  const createdAt = typeof c.createdAt === 'number' ? c.createdAt : Date.now()
  return { ...c, id: c.id, name: str(c.name) ?? 'Untitled', createdAt, updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : createdAt, videoIds: c.videoIds.filter((x: unknown) => typeof x === 'string') }
}
export function cleanSubscription(s: any): Subscription | null {
  if (!obj(s) || typeof s.id !== 'string' || typeof s.channelId !== 'string') return null
  const createdAt = typeof s.createdAt === 'number' ? s.createdAt : Date.now()
  return {
    ...s, id: s.id, channelId: s.channelId, name: str(s.name) ?? 'Channel', thumbnail: str(s.thumbnail), uploadsPlaylistId: str(s.uploadsPlaylistId) ?? '', nextPageToken: str(s.nextPageToken),
    lastFetchedAt: typeof s.lastFetchedAt === 'number' ? s.lastFetchedAt : null, createdAt, updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : createdAt,
    videos: (Array.isArray(s.videos) ? s.videos : []).filter((v: any) => obj(v) && typeof v.videoId === 'string').map((v: any) => ({ ...v, title: str(v.title) ?? '', thumbnail: str(v.thumbnail), publishedAt: typeof v.publishedAt === 'number' ? v.publishedAt : 0, played: !!v.played, playedAt: typeof v.playedAt === 'number' ? v.playedAt : null })),
  }
}
const keep = <T>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null)

/** Null unless the text is a Watch Later backup. */
export function parseSnapshot(text: string): Snapshot | null {
  let j: any
  try { j = JSON.parse(text) } catch { return null }
  if (!obj(j) || j.app !== 'watch-later' || !Array.isArray(j.videos) || !Array.isArray(j.collections)) return null
  return {
    app: 'watch-later', version: typeof j.version === 'number' ? j.version : 2, exportedAt: typeof j.exportedAt === 'number' ? j.exportedAt : Date.now(),
    videos: keep(j.videos.map(cleanVideo)), collections: keep(j.collections.map(cleanCollection)),
    preferredBrowser: str(j.preferredBrowser) ?? '', openMode: j.openMode === 'player' ? 'player' : 'browser',
    deletedVideos: Array.isArray(j.deletedVideos) ? j.deletedVideos.filter(isTomb) : [], deletedCollections: Array.isArray(j.deletedCollections) ? j.deletedCollections.filter(isTomb) : [],
    ...(Array.isArray(j.subscriptions) ? { subscriptions: keep(j.subscriptions.map(cleanSubscription)) } : {}),
  }
}
/** Same content, ignoring when it was written. */
export function sameSnapshot(a: Snapshot | null, b: Snapshot | null) {
  if (!a || !b) return false
  return JSON.stringify({ ...a, exportedAt: 0 }) === JSON.stringify({ ...b, exportedAt: 0 })
}

function tombMap(a: Tombstone[], b: Tombstone[] = []) {
  const m = new Map<string, number>()
  for (const t of [...a, ...b]) m.set(t.id, Math.max(m.get(t.id) ?? 0, t.deletedAt))
  return m
}
/**
 * Folds another copy of the library into this one so two Macs converge:
 * each item keeps its newest edit, a deletion at least as new as an item removes it,
 * the same link saved twice becomes one, and collections lose members that are gone.
 */
export function mergeLibrary(lib: Library, tombs: Tombs, inc: { videos: Video[]; collections: Collection[]; subscriptions?: Subscription[]; deletedVideos?: Tombstone[]; deletedCollections?: Tombstone[] }) {
  const vt = tombMap(tombs.videos, inc.deletedVideos), ct = tombMap(tombs.collections, inc.deletedCollections)
  const before = new Set(lib.videos.map((v) => v.id)), byId = new Map(lib.videos.map((v) => [v.id, v]))
  for (const v of inc.videos) {
    const cur = byId.get(v.id)
    // A posted date looked up here survives an older copy that lacks it.
    if (!cur || v.updatedAt > cur.updatedAt) byId.set(v.id, v.publishedAt === undefined && cur?.publishedAt !== undefined ? { ...v, publishedAt: cur.publishedAt } : v)
  }
  for (const [id, at] of vt) { const c = byId.get(id); if (c && at >= c.updatedAt) byId.delete(id) }
  // Two Macs can save the same link under different ids; the newest edit wins and the other id points at it.
  const byUrl = new Map<string, Video>(), alias = new Map<string, string>()
  for (const v of byId.values()) {
    const k = linkKey(v.url), c = byUrl.get(k)
    if (!c) byUrl.set(k, v)
    else if (v.updatedAt > c.updatedAt) { byUrl.set(k, v); alias.set(c.id, v.id) }
    else alias.set(v.id, c.id)
  }
  const videos = [...byUrl.values()].sort((a, b) => b.addedAt - a.addedAt), ids = new Set(videos.map((v) => v.id))
  const colsBefore = new Set(lib.collections.map((c) => c.id)), cols = new Map(lib.collections.map((c) => [c.id, c]))
  for (const c of inc.collections) { const cur = cols.get(c.id); if (!cur || c.updatedAt > cur.updatedAt) cols.set(c.id, c) }
  for (const [id, at] of ct) { const c = cols.get(id); if (c && at >= c.updatedAt) cols.delete(id) }
  const collections = [...cols.values()].sort((a, b) => b.createdAt - a.createdAt).map((c) => {
    const members = [...new Set(c.videoIds.map((id) => alias.get(id) ?? id))].filter((id) => ids.has(id))
    return members.length === c.videoIds.length && members.every((x, i) => x === c.videoIds[i]) ? c : { ...c, videoIds: members }
  })
  const colIds = new Set(collections.map((c) => c.id))
  let subscriptions = lib.subscriptions
  if (inc.subscriptions) {
    const subs = new Map(lib.subscriptions.map((s) => [s.channelId, s]))
    for (const s of inc.subscriptions) { const cur = subs.get(s.channelId); if (!cur || s.updatedAt > cur.updatedAt) subs.set(s.channelId, cur ? { ...s, id: cur.id } : s) }
    subscriptions = [...subs.values()].sort((a, b) => b.createdAt - a.createdAt)
  }
  return {
    lib: { videos, collections, subscriptions },
    tombs: { videos: [...vt].filter(([id]) => !ids.has(id)).map(([id, deletedAt]) => ({ id, deletedAt })), collections: [...ct].filter(([id]) => !colIds.has(id)).map(([id, deletedAt]) => ({ id, deletedAt })) },
    addedVideos: videos.filter((v) => !before.has(v.id)).length, addedCollections: collections.filter((c) => !colsBefore.has(c.id)).length,
  }
}

/** The #tag or ~collection word under the cursor, for suggestions. */
export function tokenAt(text: string, cursor: number): { kind: '#' | '~'; start: number; end: number; query: string } | null {
  let s = cursor
  while (s > 0 && !/\s/.test(text[s - 1])) s--
  let e = cursor
  while (e < text.length && !/\s/.test(text[e])) e++
  const w = text.slice(s, e)
  if (w[0] !== '#' && w[0] !== '~') return null
  return { kind: w[0] as '#' | '~', start: s, end: e, query: w.slice(1, cursor - s).toLowerCase() }
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

/** What to say when a link that is already saved is added again. */
export function duplicateMessage(r: { video: Video; filed: string[]; tagged: boolean }) {
  const also = [...(r.filed.length ? [`Added to ${r.filed.join(', ')}`] : []), ...(r.tagged ? ['New tags added'] : [])]
  return `Video already added: “${r.video.title || r.video.url}”${also.length ? `. ${also.join('. ')}.` : ''}`
}

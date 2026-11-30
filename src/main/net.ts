import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { extractVideoId, isYouTube } from '../shared/library.ts'
import type { Browser, Meta } from '../shared/types.ts'

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
// The override exists for tests.
const YT_API = process.env.WL_YT_API || 'https://www.googleapis.com/youtube/v3'

async function get(url: string, headers: Record<string, string> = {}, ms = 8000) {
  return fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(ms), headers: { 'User-Agent': UA, ...headers } })
}
function decode(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0*39;|&#x0*27;|&apos;/gi, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#0*160;|&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).trim()
}
const attr = (tag: string, name: string) => tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] ?? tag.match(new RegExp(`${name}\\s*=\\s*'([^']*)'`, 'i'))?.[1] ?? null
function parseDate(raw: string | null | undefined) { if (!raw) return null; const t = Date.parse(raw.trim()); return Number.isFinite(t) && t <= Date.now() + 86400000 ? t : null }

/** Open Graph, Twitter card and <title> tags, plus a posted date. */
export function parseHtml(html: string) {
  const m = new Map<string, string>()
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const k = (attr(tag, 'property') ?? attr(tag, 'name') ?? attr(tag, 'itemprop'))?.toLowerCase(), c = attr(tag, 'content')
    if (k && c && !m.has(k)) m.set(k, c)
  }
  const title = m.get('og:title') ?? m.get('twitter:title') ?? html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? null
  const image = m.get('og:image') ?? m.get('og:image:url') ?? m.get('og:image:secure_url') ?? m.get('twitter:image') ?? m.get('twitter:image:src') ?? null
  let publishedAt: number | null = null
  for (const k of ['article:published_time', 'og:video:release_date', 'video:release_date', 'og:published_time', 'datepublished', 'uploaddate', 'date']) if ((publishedAt = parseDate(m.get(k))) !== null) break
  publishedAt ??= parseDate(html.match(/"(?:uploadDate|publishDate|datePublished)"\s*:\s*"([^"]+)"/)?.[1])
  return { title: title ? decode(title) || null : null, // Some sites encode the image link twice.
    image: image ? decode(decode(image)) : null, siteName: m.get('og:site_name') ? decode(m.get('og:site_name')!) : null, publishedAt }
}
async function html(url: string, headers: Record<string, string> = {}) {
  try {
    const r = await get(url, { Accept: 'text/html,application/xhtml+xml', ...headers })
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('html')) return null
    return (await r.text()).slice(0, 2_000_000)
  } catch { return null }
}
/** `undefined` means the page could not be read, so it is worth trying again later. */
async function ytPublished(videoId: string): Promise<number | null | undefined> {
  // The cookie skips the EU consent page.
  const h = await html(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, { Cookie: 'SOCS=CAI', 'Accept-Language': 'en-US,en;q=0.9' })
  if (!h) return undefined
  const t = parseHtml(h).publishedAt
  return t ?? (h.includes('ytInitialPlayerResponse') ? null : undefined)
}
function siteLabel(u: URL) { const h = u.hostname.replace(/^www\./, ''), l = h.split('.')[0] || h; return l[0].toUpperCase() + l.slice(1) }

/** Title, source and thumbnail for any link. Never throws. */
export async function fetchMeta(raw: string): Promise<Meta> {
  let u: URL
  try { u = new URL(raw) } catch { return { title: null, author: null, videoId: null, thumbnail: null, publishedAt: null } }
  if (isYouTube(raw)) {
    const videoId = extractVideoId(raw)
    const base: Meta = { title: null, author: 'YouTube', videoId, thumbnail: videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : null, publishedAt: null }
    const [o, publishedAt] = await Promise.all([
      get(`https://www.youtube.com/oembed?url=${encodeURIComponent(raw)}&format=json`, { Accept: 'application/json' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      videoId ? ytPublished(videoId) : null,
    ])
    return { ...base, title: typeof o?.title === 'string' ? o.title : null, author: typeof o?.author_name === 'string' ? o.author_name : base.author, thumbnail: base.thumbnail ?? (typeof o?.thumbnail_url === 'string' ? o.thumbnail_url : null), publishedAt: publishedAt ?? null }
  }
  const h = await html(raw), base: Meta = { title: null, author: siteLabel(u), videoId: null, thumbnail: null, publishedAt: null }
  if (!h) return base
  const p = parseHtml(h)
  let thumbnail: string | null = null
  try { thumbnail = p.image ? new URL(p.image, u).toString() : null } catch { /* a broken image link is no image */ }
  return { title: p.title, author: p.siteName ?? base.author, videoId: null, thumbnail, publishedAt: p.publishedAt }
}

export async function yt<T = any>(endpoint: string, params: Record<string, string>, key: string): Promise<T> {
  const u = new URL(`${YT_API}/${endpoint}`)
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  u.searchParams.set('key', key)
  let r: Response
  try { r = await fetch(u, { signal: AbortSignal.timeout(20000) }) } catch { throw new Error('Couldn’t reach the YouTube API') }
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body?.error?.message ? `YouTube: ${String(body.error.message).replace(/<[^>]+>/g, '')}` : `YouTube API error (${r.status})`)
  return body
}
const thumb = (t: any) => t?.medium?.url ?? t?.high?.url ?? t?.default?.url ?? null
const PLACEHOLDER = new Set(['Private video', 'Deleted video'])

export async function fetchPlaylist(key: string, raw: string) {
  let id: string | null = null
  try { id = new URL(raw).searchParams.get('list') } catch { /* handled below */ }
  if (!id) throw new Error('That doesn’t look like a YouTube playlist link (it needs a ?list=… id)')
  const title: string = (await yt('playlists', { part: 'snippet', id }, key)).items?.[0]?.snippet?.title ?? 'Imported playlist'
  const videos: { videoId: string; title: string; thumbnail: string | null; publishedAt: number | null }[] = []
  let pageToken: string | undefined
  do {
    const r = await yt('playlistItems', { part: 'snippet,contentDetails', maxResults: '50', playlistId: id, ...(pageToken ? { pageToken } : {}) }, key)
    for (const it of r.items ?? []) {
      const videoId = it.snippet?.resourceId?.videoId, t = it.snippet?.title ?? ''
      if (!videoId || PLACEHOLDER.has(t)) continue
      const p = Date.parse(it.contentDetails?.videoPublishedAt ?? '')
      videos.push({ videoId, title: t, thumbnail: thumb(it.snippet?.thumbnails), publishedAt: Number.isFinite(p) ? p : null })
    }
    pageToken = r.nextPageToken
  } while (pageToken)
  if (!videos.length) throw new Error('That playlist appears to be empty or private')
  return { title, videos }
}

/** /channel/UC…, /@handle, /c/name and /user/name. */
export function channelParams(raw: string): Record<string, string> | null {
  let u: URL
  try { u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`) } catch { return null }
  if (!['youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(u.hostname.replace(/^www\./, ''))) return null
  const p = u.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  if (!p.length) return null
  if (p[0] === 'channel' && p[1]) return { id: p[1] }
  if (p[0].startsWith('@')) return { forHandle: p[0] }
  if (p[0] === 'user' && p[1]) return { forUsername: p[1] }
  if (p[0] === 'c' && p[1]) return { forHandle: p[1] }
  return ['watch', 'playlist', 'shorts', 'results', 'feed'].includes(p[0]) ? null : { forHandle: p[0] }
}
export async function fetchChannel(key: string, raw: string) {
  const params = channelParams(raw)
  if (!params) throw new Error('That doesn’t look like a YouTube channel link')
  const it = (await yt('channels', { part: 'snippet,contentDetails', ...params }, key)).items?.[0]
  if (!it) throw new Error('Couldn’t find that channel. Check the link.')
  const uploads = it.contentDetails?.relatedPlaylists?.uploads
  if (!uploads) throw new Error('That channel has no uploads')
  return { channelId: String(it.id ?? params.id ?? ''), name: String(it.snippet?.title ?? 'Channel'), thumbnail: thumb(it.snippet?.thumbnails), uploadsPlaylistId: String(uploads) }
}
export async function fetchChannelVideos(key: string, uploads: string, pageToken?: string) {
  const r = await yt('playlistItems', { part: 'snippet', maxResults: '50', playlistId: uploads, ...(pageToken ? { pageToken } : {}) }, key)
  const videos: { videoId: string; title: string; thumbnail: string | null; publishedAt: number }[] = []
  for (const it of r.items ?? []) {
    const videoId = it.snippet?.resourceId?.videoId, t = it.snippet?.title ?? ''
    if (!videoId || PLACEHOLDER.has(t)) continue
    const p = Date.parse(it.snippet?.publishedAt ?? '')
    videos.push({ videoId, title: t, thumbnail: thumb(it.snippet?.thumbnails), publishedAt: Number.isFinite(p) ? p : Date.now() })
  }
  return { videos, nextPageToken: (r.nextPageToken as string | undefined) ?? null }
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]) }))
}
/** Posted dates for saved links. Links that could not be read are left out, so they are tried again next launch. */
export async function fetchPublishedDates(urls: string[], key: string | null): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {}, ytv: { url: string; id: string }[] = [], pages: string[] = []
  for (const u of urls) { const id = extractVideoId(u); if (id) ytv.push({ url: u, id }); else if (/^https?:/i.test(u)) pages.push(u) }
  let scrape = ytv
  if (key && ytv.length) {
    scrape = []
    for (let i = 0; i < ytv.length; i += 50) {
      const batch = ytv.slice(i, i + 50)
      try {
        const r = await yt('videos', { part: 'snippet', id: batch.map((b) => b.id).join(',') }, key)
        const m = new Map<string, number | null>((r.items ?? []).map((x: any) => [x.id, parseDate(x.snippet?.publishedAt)]))
        // Missing from the answer means private or deleted.
        for (const b of batch) out[b.url] = m.get(b.id) ?? null
      } catch { scrape.push(...batch) }
    }
  }
  await pool(scrape, 4, async ({ url, id }) => { const t = await ytPublished(id); if (t !== undefined) out[url] = t })
  await pool(pages, 4, async (url) => { const h = await html(url); if (h !== null) out[url] = parseHtml(h).publishedAt })
  return out
}

const BROWSERS = ['Safari', 'Google Chrome', 'Google Chrome Canary', 'Chromium', 'Firefox', 'Firefox Developer Edition', 'Microsoft Edge', 'Brave Browser', 'Arc', 'Opera', 'Vivaldi', 'Zen Browser', 'Zen', 'Orion', 'Helium', 'Dia']
export function listBrowsers(): Browser[] {
  const dirs = ['/Applications', '/System/Applications', '/System/Volumes/Preboot/Cryptexes/App/System/Applications', join(homedir(), 'Applications')], out: Browser[] = []
  for (const name of BROWSERS) { const p = dirs.map((d) => join(d, `${name}.app`)).find(existsSync); if (p && !out.some((b) => b.name === name)) out.push({ name, path: p }) }
  if (!out.some((b) => b.name === 'Safari')) out.unshift({ name: 'Safari', path: '/Applications/Safari.app' })
  return out
}
export function openInBrowser(url: string, app: string | null) {
  const u = new URL(url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(new Error('Only web links can be opened'))
  return new Promise<void>((res, rej) => execFile('open', app ? ['-a', app, u.toString()] : [u.toString()], (e) => (e ? rej(new Error(`Could not open the link${app ? ` in ${basename(app, '.app')}` : ''}`)) : res())))
}

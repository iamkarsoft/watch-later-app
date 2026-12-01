import { BrowserWindow, session, shell } from 'electron'

/**
 * The floating player: a normal window that loads the real page, so the site's own controls,
 * sign-in and Premium all work. YouTube's page around the video is hidden unless comments are on.
 * Its cookies live in their own persistent session, apart from the app.
 */
type Events = { ended(url: string): void; unfinished(url: string, position: number): void; log(msg: string, x?: unknown): void; signedIn(v: boolean): void }
let win: BrowserWindow | null = null, ev: Events
let speed = 1, autoplay = false, showChrome = false, onTop = true
let chromeKey: string | null = null, staleLike: string | null = null
let poll: ReturnType<typeof setInterval> | null = null, endedSeen = 0
let progress: { key: string; url: string; position: number; duration: number; ended: boolean } | null = null

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
// Google turns away sign-in from embedded browsers it recognises; this one it lets through.
const SIGNIN_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0'
let sessionReady = false
function playerSession() {
  const s = session.fromPartition('persist:player')
  if (!sessionReady) {
    sessionReady = true
    s.setUserAgent(CHROME_UA)
    // Firefox sends no client hints; Chromium's would give the real browser away.
    s.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*'] }, (d, cb) => {
      const h: Record<string, string> = {}
      for (const [k, v] of Object.entries(d.requestHeaders)) if (!/^sec-ch-ua/i.test(k)) h[k] = v
      cb({ requestHeaders: { ...h, 'User-Agent': SIGNIN_UA } })
    })
    s.cookies.on('changed', (_e, c) => { if (c.name === 'SID' && /(^|\.)youtube\.com$/.test(c.domain ?? '')) void checkSignedIn() })
    s.setPermissionRequestHandler((_w, p, cb) => cb(p === 'fullscreen' || p === 'media'))
  }
  return s
}

export function initPlayer(e: Events) { ev = e; void checkSignedIn() }

let signedIn = false
async function checkSignedIn() {
  const now = (await playerSession().cookies.get({ url: 'https://www.youtube.com', name: 'SID' }).catch(() => [])).length > 0
  if (now !== signedIn) { signedIn = now; ev.signedIn(now) }
  return now
}
export const playerSignedIn = () => signedIn

const SIGNIN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=' + encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=%2F')
/**
 * Signs in to YouTube inside the floating player. This is a web sign-in, apart from the app's
 * auto-like connection, and it stays until signed out. The window closes once YouTube has the account.
 */
export function signInPlayer() {
  if (win && !win.isDestroyed()) win.destroy()
  const w = new BrowserWindow({ width: 520, height: 720, title: 'Sign in to YouTube', webPreferences: { session: playerSession(), contextIsolation: true, sandbox: true } })
  // The page's own JavaScript must report the same browser as the headers.
  w.webContents.setUserAgent(SIGNIN_UA)
  w.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) void w.loadURL(u); return { action: 'deny' } })
  w.webContents.on('did-navigate', async (_e, u) => {
    if (isYT(u) && !u.includes('/signin') && await checkSignedIn() && !w.isDestroyed()) w.destroy()
  })
  void w.loadURL(SIGNIN_URL).catch((e) => { if (!String(e?.message).includes('ERR_ABORTED')) ev.log('Sign-in page could not load', String(e?.message ?? e)) })
}
export async function signOutPlayer() {
  if (win && !win.isDestroyed()) win.destroy()
  await playerSession().clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] })
  await checkSignedIn()
}
const isYT = (raw: string) => { try { return ['youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(new URL(raw).hostname.replace(/^www\./, '')) } catch { return false } }
function key(raw: string) { try { const u = new URL(raw), v = u.pathname === '/watch' ? u.searchParams.get('v') : null; return v ?? u.origin + u.pathname } catch { return raw } }
function currentVideoId(w: BrowserWindow) { try { const u = new URL(w.webContents.getURL()); return u.pathname === '/watch' ? u.searchParams.get('v') : null } catch { return null } }
function toPlayerUrl(raw: string) {
  try { const u = new URL(raw); if (u.hostname.replace(/^www\./, '') === 'youtu.be' && u.pathname.length > 1) return `https://www.youtube.com/watch?v=${u.pathname.slice(1).split('/')[0]}${u.searchParams.get('t') ? `&t=${u.searchParams.get('t')}` : ''}` } catch { /* used as is */ }
  return raw
}
const run = (w: BrowserWindow, js: string) => w.webContents.executeJavaScript(js, true).catch(() => null)

/**
 * Sets the speed, then keeps setting it for a few seconds after each new start (first load, an ad ending,
 * YouTube moving to another video), because YouTube resets it then. After that it stops, so a speed
 * picked in YouTube's own menu sticks.
 */
function applySpeed(w: BrowserWindow, rate: number) {
  run(w, `(() => {
    const rate = ${Number(rate) || 1}
    if (window.__wlSpeedOff) { try { window.__wlSpeedOff() } catch {} window.__wlSpeedOff = null }
    const set = (v) => { if (v.playbackRate !== rate) v.playbackRate = rate; if (v.defaultPlaybackRate !== rate) v.defaultPlaybackRate = rate }
    const api = (el) => { const p = el && typeof el.getPlayer === 'function' ? el.getPlayer() : el; if (p && typeof p.setPlaybackRate === 'function') { try { p.setPlaybackRate(rate) } catch {} } }
    const label = rate === 1 ? 'Normal' : String(rate)
    // YouTube's settings menu only updates its own label for clicks inside it.
    const sync = () => { try {
      document.querySelectorAll('.ytp-menuitem-label').forEach((l) => { if (!/playback speed/i.test(l.textContent || '')) return; const c = l.closest('.ytp-menuitem')?.querySelector('.ytp-menuitem-content'); if (c) c.textContent = label })
      document.querySelectorAll('.ytp-panel-menu [role="menuitemradio"]').forEach((i) => { const t = (i.textContent || '').trim(); i.setAttribute('aria-checked', t === label || t === label + 'x' ? 'true' : 'false') })
    } catch {} }
    const apply = () => { api(document.getElementById('movie_player')); document.querySelectorAll('video').forEach(set); sync() }
    apply()
    if (rate === 1) return
    let timers = []
    const burst = () => { timers.forEach(clearTimeout); timers = [0, 250, 500, 1000, 2000, 4000].map((ms) => setTimeout(apply, ms)) }
    burst()
    const obs = new MutationObserver((ms) => { if (ms.some((m) => [...m.addedNodes].some((n) => n.tagName === 'VIDEO' || n.querySelector?.('video')))) burst() })
    obs.observe(document.documentElement, { childList: true, subtree: true })
    const menu = (e) => { if (e.target?.closest?.('.ytp-settings-button, .ytp-menuitem')) { setTimeout(sync, 0); setTimeout(sync, 100) } }
    document.addEventListener('loadedmetadata', burst, true); document.addEventListener('yt-navigate-finish', burst, true); document.addEventListener('click', menu, true)
    window.__wlSpeedOff = () => { timers.forEach(clearTimeout); obs.disconnect(); document.removeEventListener('loadedmetadata', burst, true); document.removeEventListener('yt-navigate-finish', burst, true); document.removeEventListener('click', menu, true) }
  })()`)
}

const HIDE_CSS = `
  ytd-masthead:has(#avatar-btn), #guide, tp-yt-app-drawer, ytd-mini-guide-renderer, #secondary, #secondary-inner, #comments, ytd-comments,
  ytd-watch-metadata, #below, #chips-wrapper, ytd-merch-shelf-renderer { display: none !important; }
  html, body { overflow: hidden !important; margin: 0 !important; padding: 0 !important; background: #000 !important; }
  #movie_player { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; max-width: 100vw !important; max-height: 100vh !important; z-index: 2147483647 !important; }`
function hideChrome(w: BrowserWindow) { if (chromeKey) return; w.webContents.insertCSS(HIDE_CSS).then((k) => { chromeKey = k }, () => {}) }
function showChromeNow(w: BrowserWindow) { if (!chromeKey) return; const k = chromeKey; chromeKey = null; w.webContents.removeInsertedCSS(k).catch(() => {}) }

/** Counts "ended" events in the page and, when the app's autoplay is on, turns YouTube's own autoplay off so it cannot jump ahead. */
function watchEnded(w: BrowserWindow) {
  run(w, `(() => {
    window.__wlEnded = 0
    const seen = new WeakSet(), watch = (v) => { if (!v || seen.has(v)) return; seen.add(v); v.addEventListener('ended', () => { window.__wlEnded++ }) }
    document.querySelectorAll('video').forEach(watch)
    const quiet = () => { try { const t = document.querySelector('[class*="autonav"][aria-checked]') || document.querySelector('.ytp-autonav-toggle-button'); if (!t) return false; if (t.getAttribute('aria-checked') === 'true') t.click(); return true } catch { return false } }
    new MutationObserver((ms) => { ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.tagName === 'VIDEO') watch(n); else n.querySelectorAll?.('video').forEach(watch) })); if (${autoplay}) quiet() }).observe(document.documentElement, { childList: true, subtree: true })
    if (${autoplay}) { let found = quiet(); const retry = () => { if (!found) found = quiet() }; [0, 250, 500, 1000, 2000, 4000, 8000].forEach((ms) => setTimeout(retry, ms)); document.addEventListener('loadedmetadata', retry, true); document.addEventListener('yt-navigate-finish', () => { found = false; retry() }, true) }
  })()`)
}
/** Reports a video that was started and then left: at least 10 s in and not within 10 s of the end. */
function flushUnfinished(nextUrl?: string) {
  const p = progress
  if (!p || (nextUrl && key(nextUrl) === p.key)) return
  progress = null
  if (p.ended || p.position < 10 || (Number.isFinite(p.duration) && p.duration > 0 && p.position >= p.duration - 10)) return
  ev.unfinished(p.url, Math.floor(p.position))
}
function stopPoll() { if (poll) clearInterval(poll); poll = null }
function startPoll(w: BrowserWindow) {
  stopPoll(); endedSeen = 0
  poll = setInterval(async () => {
    if (w.isDestroyed()) return stopPoll()
    const r = await run(w, "(() => { const v = document.querySelector('video'); return { n: window.__wlEnded || 0, t: v ? v.currentTime : null, d: v ? v.duration : null } })()") as { n: number; t: number | null; d: number | null } | null
    if (!r || w.isDestroyed()) return
    const url = w.webContents.getURL(), k = key(url)
    // Clicked through to another video inside the page.
    if (progress && progress.key !== k) flushUnfinished()
    if (typeof r.t === 'number') progress = { key: k, url, position: r.t, duration: typeof r.d === 'number' ? r.d : NaN, ended: progress?.key === k ? progress.ended : false }
    if (r.n > endedSeen) { endedSeen = r.n; if (progress?.key === k) progress.ended = true; ev.ended(url) }
  }, 1000)
}
async function load(w: BrowserWindow, url: string) {
  try { await w.loadURL(url) } catch (e: any) { if (!String(e?.message).includes('ERR_ABORTED')) ev.log('Player could not load', { url, e: String(e?.message ?? e) }) }
}

export async function openPlayer(rawUrl: string, o: { speed?: number; autoplay?: boolean; showChrome?: boolean; onTop?: boolean } = {}) {
  const url = toPlayerUrl(rawUrl)
  flushUnfinished(url)
  if (o.speed !== undefined) speed = o.speed
  if (o.autoplay !== undefined) autoplay = o.autoplay
  if (o.showChrome !== undefined) showChrome = o.showChrome
  if (o.onTop !== undefined) onTop = o.onTop
  staleLike = null
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(onTop, 'floating'); if (win.isMinimized()) win.restore(); win.show(); win.focus()
    await load(win, url); return
  }
  const w = win = new BrowserWindow({ width: 960, height: 540, minWidth: 320, minHeight: 180, title: 'Player', alwaysOnTop: onTop, backgroundColor: '#000', fullscreenable: true, webPreferences: { session: playerSession(), autoplayPolicy: 'no-user-gesture-required', contextIsolation: true, sandbox: true } })
  if (onTop) w.setAlwaysOnTop(true, 'floating')
  w.on('closed', () => { if (win === w) win = null; chromeKey = null; stopPoll(); flushUnfinished() })
  // Pages like YouTube ask to stay open; the close button should still close.
  w.webContents.on('will-prevent-unload', (e) => e.preventDefault())
  w.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && (i.key === 'Escape' && !w.isFullScreen() || (i.meta && i.key.toLowerCase() === 'w'))) { e.preventDefault(); w.destroy() } })
  w.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) shell.openExternal(u); return { action: 'deny' } })
  w.webContents.on('page-title-updated', (_e, t) => w.setTitle(t.replace(/ - YouTube$/, '') || 'Player'))
  w.webContents.on('did-finish-load', () => {
    if (w.isDestroyed()) return
    chromeKey = null
    applySpeed(w, speed); watchEnded(w); startPoll(w)
    if (!showChrome && isYT(w.webContents.getURL())) hideChrome(w)
  })
  await load(w, url)
  if (!w.isDestroyed()) { w.moveTop(); w.focus() }
}
export const playerOpen = () => !!win && !win.isDestroyed()
export function setSpeed(s: number) { speed = s; if (win && !win.isDestroyed()) applySpeed(win, s) }
export function setOnTop(v: boolean) { onTop = v; if (win && !win.isDestroyed()) win.setAlwaysOnTop(v, 'floating') }
export function setShowChrome(v: boolean) {
  showChrome = v
  if (!win || win.isDestroyed() || !isYT(win.webContents.getURL())) return
  if (!v) return hideChrome(win)
  // A like that landed while the like button was hidden only shows after a reload.
  const id = staleLike
  staleLike = null
  if (id && currentVideoId(win) === id) void reloadAtPosition(win)
  else showChromeNow(win)
}
/** Shortcut action. Returns false when nothing is playing. */
export function bringToFront() {
  if (!win || win.isDestroyed()) return false
  if (win.isMinimized()) win.restore()
  win.show(); win.moveTop(); win.focus()
  return true
}
async function reloadAtPosition(w: BrowserWindow) {
  const t = await run(w, "(document.querySelector('video') || {}).currentTime || 0")
  const u = new URL(w.webContents.getURL())
  u.searchParams.delete('t')
  if (typeof t === 'number' && t >= 1) u.searchParams.set('t', `${Math.floor(t)}s`)
  await load(w, u.toString())
}
/** YouTube draws the like button when the page loads, so after an auto-like the page is reloaded where it was. */
export async function refreshAfterLike(videoId: string) {
  if (!win || win.isDestroyed() || currentVideoId(win) !== videoId) return
  if (!showChrome) { staleLike = videoId; return }
  await reloadAtPosition(win)
}

// Drives the real app on its own data, with fake YouTube and GitHub servers: E2E_DIR=/some/empty/dir node test/e2e.mjs
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const dir = process.env.E2E_DIR, bin = process.env.WL_BIN
if (!dir) throw new Error('Set E2E_DIR to an empty folder')
mkdirSync(dir, { recursive: true })

// ── Fake web: pages, YouTube Data API, GitHub ──
const gh = { files: {}, repos: new Set(['tester/existing']), sha: 0 }
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
const srv = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname, body = await new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)) })
  if (p.startsWith('/page/')) {
    const n = p.slice(6)
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end(n.startsWith('untitled') ? '<html><body><video></video></body></html>' : `<html><head><meta property="og:title" content="Video ${n}"><meta property="og:site_name" content="Fake Site"><meta property="article:published_time" content="2025-02-03T10:00:00Z"></head><body><video muted></video></body></html>`)
  }
  if (p.startsWith('/yt/')) {
    const e = p.slice(4), q = u.searchParams
    if (q.get('key') !== 'test-key') return json(res, 400, { error: { message: 'API key not valid.' } })
    if (e === 'playlists') return json(res, 200, { items: [{ snippet: { title: 'Laravel Course' } }] })
    if (e === 'channels') return q.get('forHandle') === '@chan' ? json(res, 200, { items: [{ id: 'UCchan', snippet: { title: 'Chan Channel', thumbnails: {} }, contentDetails: { relatedPlaylists: { uploads: 'UUchan' } } }] }) : json(res, 200, { items: [] })
    if (e === 'playlistItems' && q.get('playlistId') === 'PL1') return json(res, 200, { items: ['p3', 'p1', 'p2', 'gone'].map((id, i) => ({ snippet: { title: id === 'gone' ? 'Deleted video' : `Lesson ${i + 1}`, resourceId: { videoId: id }, thumbnails: {} }, contentDetails: { videoPublishedAt: '2024-01-0' + (i + 1) + 'T00:00:00Z' } })) })
    if (e === 'playlistItems' && q.get('playlistId') === 'UUchan') {
      const page = q.get('pageToken') === 'P2' ? [['s4', 4], ['s5', 5]] : [['s1', 1], ['s2', 2], ['s3', 3]]
      return json(res, 200, { items: page.map(([id, d]) => ({ snippet: { title: `Upload ${id}`, resourceId: { videoId: id }, publishedAt: new Date(Date.now() - d * 86400000).toISOString(), thumbnails: {} } })), ...(q.get('pageToken') ? {} : { nextPageToken: 'P2' }) })
    }
    return json(res, 404, { error: { message: 'unknown' } })
  }
  if (p.startsWith('/gh/')) {
    const g = p.slice(3), m = req.method
    if (req.headers.authorization !== 'Bearer gh-test-token') return json(res, 401, { message: 'Bad credentials' })
    if (g === '/user') return json(res, 200, { login: 'tester' })
    if (g === '/user/orgs') return json(res, 200, [{ login: 'acme' }])
    if (g === '/user/repos' && m === 'GET') return json(res, 200, [...gh.repos].filter((r) => r.startsWith('tester/')).map((r) => ({ name: r.split('/')[1], permissions: { push: true } })))
    if (g === '/user/repos' && m === 'POST') { const n = JSON.parse(body).name; gh.repos.add('tester/' + n); return json(res, 201, { name: n, private: true }) }
    const r = g.match(/^\/repos\/([^/]+)\/([^/]+)(\/contents\/(.+))?$/)
    if (r) {
      const full = `${r[1]}/${r[2]}`
      if (!gh.repos.has(full)) return json(res, 404, { message: 'Not Found' })
      if (!r[3]) return json(res, 200, { private: true, permissions: { push: true } })
      const f = gh.files[full]
      if (m === 'GET') return !f ? json(res, 404, { message: 'Not Found' }) : req.headers.accept?.includes('raw') ? (res.writeHead(200), res.end(f.text)) : json(res, 200, { sha: f.sha })
      if (m === 'PUT') { const b = JSON.parse(body); if (f && b.sha !== f.sha) return json(res, 409, { message: 'sha mismatch' }); gh.files[full] = { text: Buffer.from(b.content, 'base64').toString(), sha: 's' + ++gh.sha }; return json(res, 200, { content: { html_url: `https://github.com/${full}/blob/main/watch-later-backup.json` } }) }
    }
    return json(res, 404, { message: 'Not Found' })
  }
  res.writeHead(404); res.end()
})
await new Promise((r) => srv.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${srv.address().port}`, page = (n) => `${base}/page/${n}`

// A fake gh CLI that prints the fake token.
writeFileSync(dir + '/gh', '#!/bin/sh\necho gh-test-token\n'); chmodSync(dir + '/gh', 0o755)
// A fake Glaze storage with one video and a channel, stored as WebKit does (UTF-16).
const wk = `${dir}/webkit/app.glaze.macos.test-local/WebsiteData/Default/aa/aa/LocalStorage`; mkdirSync(wk, { recursive: true }); mkdirSync(`${dir}/support/app.glaze.macos.test-local`, { recursive: true })
{
  const x = new DatabaseSync(wk + '/localstorage.sqlite3'); x.exec('CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL)')
  const put = (k, v) => x.prepare('INSERT INTO ItemTable VALUES (?, ?)').run('watch-later:' + k, Buffer.from(typeof v === 'string' ? v : JSON.stringify(v), 'utf16le'))
  put('videos', [{ id: 'g1', url: page('glaze'), videoId: null, title: 'From Glaze', author: 'Glaze', thumbnail: null, tags: ['old'], addedAt: 1000, updatedAt: 1000, watched: false, watchedAt: null, toKeep: true, inProgress: false }])
  put('collections', []); put('subscriptions', [{ id: 'gs', channelId: 'UCglaze', name: 'Glaze Channel', thumbnail: null, uploadsPlaylistId: 'UUglaze', videos: [{ videoId: 'gv', title: 'Glaze upload', thumbnail: null, publishedAt: 5000, played: false, playedAt: null }], nextPageToken: null, lastFetchedAt: 1, createdAt: 1, updatedAt: 1 }])
  put('playbackSpeed', '1.25'); put('youtubeApiKey', 'test-key'); x.close()
  writeFileSync(`${dir}/support/app.glaze.macos.test-local/shortcut-settings.json`, JSON.stringify({ clipboardPlayAccelerator: 'CommandOrControl+Alt+Shift+F9' }))
}
const syncFile = dir + '/sync.json', importFile = dir + '/import.json'
const launch = () => _electron.launch({ ...(bin ? { executablePath: bin, args: [] } : { args: ['.'] }), env: { ...process.env, WL_DATA: dir + '/ud', WL_YT_API: base + '/yt', WL_GITHUB_API: base + '/gh', WL_GH: dir + '/gh', WL_GLAZE_WEBKIT: dir + '/webkit', WL_GLAZE_SUPPORT: dir + '/support', WL_SYNC_FILE: syncFile, WL_EXPORT_DIR: dir, WL_IMPORT_FILE: importFile } })
const mainWin = async (a) => { for (let i = 0; i < 80; i++) { const x = a.windows().find((y) => y.url().endsWith('index.html')); if (x) return x; await new Promise((r) => setTimeout(r, 100)) } throw new Error('no main window') }
let app = await launch(), w = await mainWin(app)
// The test uses the clipboard; whatever was on it goes back afterwards.
const savedClip = await app.evaluate(async ({ clipboard }) => clipboard.readText())
const errs = [], watch = () => { w.on('pageerror', (e) => errs.push(String(e))); w.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()) }); w.setDefaultTimeout(8000) }
watch()
const exact = (t) => new RegExp('^' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '›?$')
const step = (s) => console.log('•', s), shot = (n) => w.screenshot({ path: `${dir}/${n}.png` })
const rpc = async (m, ...a) => { const r = await w.evaluate(([m, a]) => window.wl.call(m, a), [m, a]); if (!r.ok) throw new Error(r.error); return r.value }
const lib = async () => (await rpc('load')).lib, byTitle = async (t) => (await lib()).videos.find((v) => v.title === t)
const menu = (a) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html')).webContents.send('push', { t: 'menu', a }), a)
const row = (t) => w.locator('.row', { hasText: t }), nav = (n) => w.locator('.side .scroll .nav').filter({ has: w.locator(':scope > span', { hasText: exact(n) }) }), toastSays = (t) => w.locator('.toast', { hasText: t }).waitFor()
const add = async (t) => { await w.getByLabel('Add a link').fill(t); await w.getByLabel('Add a link').press('Enter'); await w.getByLabel('Add a link').and(w.locator(':not([disabled])')).waitFor(); await w.waitForTimeout(80) }
const rowMenu = async (t, ...path) => { await row(t).hover(); await row(t).getByLabel('More').click(); for (const p of path.slice(0, -1)) await w.locator('.menu').last().locator('button', { hasText: exact(p) }).hover(); await w.locator('.menu').last().locator('button', { hasText: exact(path.at(-1)) }).click() }
try {
  await w.emulateMedia({ colorScheme: 'light' })
  await w.getByText('Nothing saved yet').waitFor(); await w.getByText('Import from the Glaze Watch Later app').waitFor(); await shot('0-empty')

  step('add with #tag and ~collection, suggestions')
  await add(`${page('one')} #movie ~Weekend-Course`); await row('Video one').waitFor(); await toastSays('Saved “Video one”')
  let v = await byTitle('Video one'); assert.deepEqual([v.author, v.tags, v.publishedAt], ['Fake Site', ['movie'], Date.parse('2025-02-03T10:00:00Z')])
  await nav('Weekend-Course').waitFor(); assert.deepEqual((await lib()).collections[0].videoIds, [v.id])
  await w.getByLabel('Add a link').fill(`${page('two')} #mo`); await w.locator('.suggest button', { hasText: 'movie' }).waitFor(); await w.getByLabel('Add a link').press('Tab'); assert.equal(await w.getByLabel('Add a link').inputValue(), `${page('two')} #movie `)
  await w.getByLabel('Add a link').type('~wee'); await w.locator('.suggest button', { hasText: 'Weekend-Course' }).click(); await w.getByLabel('Add a link').press('Enter'); await row('Video two').waitFor()
  assert.deepEqual((await lib()).collections[0].videoIds.length, 2, '~weekend-course joins the existing collection')
  await add(page('three')); await add(page('four'))
  let count = (await lib()).videos.length
  await add(page('one')); await toastSays('Video already added: “Video one”'); await w.locator('.toast').waitFor({ state: 'detached' })
  await add(`${page('one')}/?utm_source=mail#top #later`); await toastSays('Video already added: “Video one”. New tags added.')
  assert.equal((await lib()).videos.length, count, 'the same link, written differently, is not saved twice'); assert.deepEqual((await byTitle('Video one')).tags, ['movie', 'later'])
  await add('not a link'); await toastSays('doesn’t look like a link'); await w.getByLabel('Add a link').fill('')

  step('no title: edit dialog')
  await add(page('untitled-1')); await w.getByRole('dialog', { name: 'Edit Video' }).waitFor()
  await w.getByRole('dialog').getByLabel('Title').fill('Named by hand'); await w.getByLabel('Add tag').fill('docs'); await w.getByLabel('Add tag').press('Enter'); await w.getByRole('button', { name: 'Save' }).click(); await row('Named by hand').waitFor()
  assert.deepEqual((await byTitle('Named by hand')).tags, ['docs'])

  step('watched, To Keep, Now Playing, counts')
  await row('Video two').hover(); await row('Video two').getByLabel('Mark as watched').click(); await w.waitForTimeout(100)
  assert.equal((await byTitle('Video two')).watched, true)
  assert.match(await w.locator('.list .row .title').last().innerText(), /Video two/, 'watched sinks to the bottom'); await w.locator('.ghead', { hasText: /^Watched$/ }).waitFor()
  await row('Video three').locator('.info').dblclick(); await toastSays('Moved to To Keep'); assert.equal((await byTitle('Video three')).toKeep, true)
  await rowMenu('Video four', 'Move to Now Playing'); await nav('Now Playing').click(); await row('Video four').waitFor(); assert.equal(await w.locator('.list .row').count(), 1)
  await nav('Watched').click(); await row('Video two').waitFor(); await nav('Unwatched').click(); await w.getByText('Video two').waitFor({ state: 'detached' })
  await nav('All Videos').click()

  step('collections: menu, new from submenu, reorder by dragging')
  await rowMenu('Video three', 'Add to Collection', 'New Collection…'); await w.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Later Tonight'); await w.getByRole('button', { name: 'Create' }).click(); await nav('Later Tonight').waitFor()
  await rowMenu('Video four', 'Add to Collection', 'Later Tonight'); await rowMenu('Named by hand', 'Add to Collection', 'Later Tonight')
  await nav('Later Tonight').click(); await row('Video four').waitFor()
  const order = async () => (await w.locator('.list .row .title').allInnerTexts()).join('|')
  assert.equal(await order(), 'Video three|Video four|Named by hand')
  await row('Named by hand').locator('.grip').dragTo(row('Video three'), { targetPosition: { x: 200, y: 4 } }); await w.waitForTimeout(150)
  assert.equal(await order(), 'Named by hand|Video three|Video four'); await shot('1-collection')
  await rowMenu('Video four', 'Remove from Later Tonight'); await w.getByText('Video four').waitFor({ state: 'detached' })
  await nav('Later Tonight').click({ button: 'right' }); await w.getByRole('menuitem', { name: 'Rename…' }).click(); await w.getByRole('dialog').getByLabel('Name', { exact: true }).fill('Tonight'); await w.getByRole('button', { name: 'Rename' }).click(); await nav('Tonight').waitFor()
  await add(page('five')); await row('Video five').waitFor(); assert.ok((await lib()).collections.find((c) => c.name === 'Tonight').videoIds.includes((await byTitle('Video five')).id), 'added inside a collection joins it')

  step('search, tags')
  await nav('All Videos').click(); await menu('find'); await w.keyboard.type('three'); assert.equal(await w.locator('.list .row').count(), 1); await w.getByLabel('Clear search').click()
  await nav('movie').click(); assert.equal(await w.locator('.list .row').count(), 2)

  step('playlist and channel need an API key')
  await menu('settings'); await w.getByRole('tab', { name: 'YouTube' }).click(); await w.getByLabel(/API key/).fill('test-key'); await w.getByRole('button', { name: 'Save' }).first().click(); await toastSays('API key saved'); await w.getByRole('button', { name: 'Done' }).click()
  await w.getByLabel('Add playlist').click(); await w.getByLabel('Playlist link').fill('https://www.youtube.com/playlist?list=PL1'); await w.getByRole('dialog').getByRole('button', { name: 'Add Playlist' }).click(); await toastSays('Added “Laravel Course” with 3 videos')
  assert.equal(await order(), 'Lesson 1|Lesson 2|Lesson 3'); assert.equal(await w.locator('.grip').count(), 0, 'playlists keep their order')
  count = (await lib()).videos.length
  await nav('All Videos').click(); await w.getByLabel('Add playlist').click(); await w.getByLabel('Playlist link').fill('https://youtu.be/p1?list=PL1&si=abc'); await w.getByRole('dialog').getByRole('button', { name: 'Add Playlist' }).click(); await toastSays('Playlist already added: “Laravel Course”')
  assert.equal((await lib()).collections.filter((c) => c.sourceUrl).length, 1, 'a playlist is added once'); assert.equal((await lib()).videos.length, count); await row('Lesson 1').waitFor()
  await nav('All Videos').click(); await w.getByText('Lesson 1').waitFor({ state: 'detached' })
  await w.getByLabel('Follow channel').click(); await w.getByLabel('Channel link').fill('youtube.com/@chan'); await w.getByRole('dialog').getByRole('button', { name: 'Follow', exact: true }).click(); await toastSays('Following Chan Channel')
  assert.equal(await order(), 'Upload s1|Upload s2|Upload s3'); await w.getByRole('button', { name: 'Load More' }).click(); await row('Upload s5').waitFor(); await w.getByRole('button', { name: 'Load More' }).waitFor({ state: 'detached' })
  await rowMenu('Upload s2', 'Mark All Below as Played'); await w.waitForTimeout(100)
  let ch = (await lib()).subscriptions[0]; assert.deepEqual(ch.videos.map((x) => x.played), [false, false, true, true, true])
  await rowMenu('Upload s1', 'Move to To Keep'); await w.waitForTimeout(150); v = (await lib()).videos.find((x) => x.videoId === 's1'); assert.ok(v?.toKeep && v.author === 'Chan Channel')
  await nav('All Videos').click(); await w.getByText('Upload s1').waitFor({ state: 'detached' }); await nav('To Keep').click(); await row('Upload s1').waitFor(); await shot('2-to-keep')
  await nav('Chan Channel').click(); await menu('refresh'); await toastSays('No new videos')

  step('floating player: speed and autoplay')
  await rpc('prefs.set', { openMode: 'player', speed: 1.5, autoplay: true }); await nav('Tonight').click()
  await row('Named by hand').click()
  const player = async (n) => { for (let i = 0; i < 80; i++) { const x = app.windows().find((y) => y.url().includes('/page/' + n)); if (x) return x; await new Promise((r) => setTimeout(r, 100)) } throw new Error('no player for ' + n) }
  let pw = await player('untitled-1'); await pw.waitForFunction(() => document.querySelector('video')?.playbackRate === 1.5)
  assert.equal((await byTitle('Named by hand')).watched, true)
  await rpc('prefs.set', { speed: 2 }); await pw.waitForFunction(() => document.querySelector('video')?.playbackRate === 2)
  await pw.evaluate(() => { window.__wlEnded = 1 }); pw = await player('three'); assert.equal((await byTitle('Video three')).watched, true, 'autoplay moved on to the next unwatched video')
  await pw.evaluate(() => { window.__wlEnded = 1 }); pw = await player('five')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/page/')).destroy())
  await rpc('prefs.set', { openMode: 'browser' })

  step('watchlater:// links')
  await app.evaluate(({ app }, u) => app.emit('open-url', { preventDefault() {} }, `watchlater://add?url=${encodeURIComponent(u)}&tags=from%20raycast&collections=Tonight`), page('six'))
  await toastSays('Saved “Video six”'); v = await byTitle('Video six'); assert.deepEqual(v.tags, ['from-raycast']); assert.ok((await lib()).collections.find((c) => c.name === 'Tonight').videoIds.includes(v.id))
  count = (await lib()).videos.length
  await app.evaluate(({ app }, u) => app.emit('open-url', { preventDefault() {} }, `watchlater://add?url=${encodeURIComponent(u)}`), page('six') + '/')
  await toastSays('Video already added: “Video six”'); assert.equal((await lib()).videos.length, count)

  step('menu bar panel: copied link, #tag ~collection, closes after saving')
  const panelVisible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('#panel')).isVisible())
  assert.equal(await panelVisible(), false)
  await app.evaluate(({ clipboard }, u) => clipboard.writeText(u), page('ten'))
  await app.evaluate(() => globalThis.wlTray.emit('click', {})); await w.waitForTimeout(300); assert.equal(await panelVisible(), true)
  const pw2 = app.windows().find((x) => x.url().endsWith('#panel')); pw2.setDefaultTimeout(8000); pw2.on('pageerror', (e) => errs.push('panel ' + e)); pw2.on('console', (m) => { if (m.type() === 'error') errs.push('panel ' + m.text()) })
  await pw2.waitForFunction((u) => document.querySelector('input[aria-label="Add a link"]')?.value === u, page('ten'))
  await pw2.getByLabel('Add a link').press('End'); await pw2.keyboard.type(' #tv ~Ton'); await pw2.locator('.suggest button', { hasText: 'Tonight' }).click(); await pw2.getByLabel('Add a link').press('Enter')
  await pw2.locator('.toast', { hasText: 'Saved “Video ten”' }).waitFor(); await pw2.locator('.precent button', { hasText: 'Video ten' }).waitFor(); await pw2.screenshot({ path: dir + '/5-panel.png' })
  v = await byTitle('Video ten'); assert.deepEqual(v.tags, ['tv']); assert.ok((await lib()).collections.find((c) => c.name === 'Tonight').videoIds.includes(v.id)); await row('Video ten').waitFor()
  await w.waitForTimeout(1700); assert.equal(await panelVisible(), false, 'panel closes after saving')
  await app.evaluate(() => globalThis.wlTray.emit('click', {})); await w.waitForTimeout(300); await pw2.getByLabel('Add a link').fill(page('untitled-2')); await pw2.getByLabel('Add a link').press('Enter')
  await w.getByRole('dialog', { name: 'Edit Video' }).waitFor(); assert.equal(await panelVisible(), false, 'no title: the main window opens the editor'); await w.getByRole('button', { name: 'Cancel' }).click()

  step('file sync: write, read changes from another Mac, deletions')
  await menu('settings'); await w.getByRole('tab', { name: 'Sync' }).click(); await w.getByRole('button', { name: 'New File…' }).click(); await toastSays('Sync file created'); await w.getByRole('button', { name: 'Done' }).click()
  let f = JSON.parse(readFileSync(syncFile, 'utf8')); assert.equal(f.app, 'watch-later'); assert.equal(f.videos.length, (await lib()).videos.length)
  f.videos.push({ id: 'other-mac', url: page('seven'), videoId: null, title: 'From the other Mac', author: null, thumbnail: null, tags: [], addedAt: Date.now(), updatedAt: Date.now(), watched: false, watchedAt: null, toKeep: false, inProgress: false })
  writeFileSync(syncFile, JSON.stringify(f)); await nav('All Videos').click(); await w.locator('.side').getByRole('button', { name: /Sync Now/ }).click(); await toastSays('Added 1 video'); await row('From the other Mac').waitFor()
  const one = (await byTitle('Video one')).id
  await rowMenu('Video one', 'Delete'); await toastSays('Deleted'); await w.waitForTimeout(2000)
  f = JSON.parse(readFileSync(syncFile, 'utf8')); assert.ok(f.deletedVideos.some((t) => t.id === one) && !f.videos.some((x) => x.id === one), 'deletion written with a tombstone')

  step('GitHub backup and two-way sync')
  await menu('settings'); await w.getByRole('tab', { name: 'Sync' }).click(); await w.getByRole('button', { name: 'Connect with the GitHub CLI' }).click(); await w.getByText('Connected as tester').waitFor()
  await w.getByLabel('Repository').selectOption({ label: 'New private repository…' }); await w.getByLabel('New repository name').fill('wl-backup'); await w.getByRole('button', { name: 'Create and Back Up' }).click(); await toastSays('Created tester/wl-backup')
  assert.ok(gh.repos.has('tester/wl-backup')); let remote = JSON.parse(gh.files['tester/wl-backup'].text); assert.equal(remote.videos.length, (await lib()).videos.length)
  remote.videos.push({ ...remote.videos[0], id: 'gh-1', url: page('eight'), title: 'From GitHub', updatedAt: Date.now() }); gh.files['tester/wl-backup'] = { text: JSON.stringify(remote), sha: 's' + ++gh.sha }
  await w.getByLabel(/Two-way sync/).check(); await toastSays('Added 1 video from GitHub'); await shot('3-settings-sync'); await w.getByRole('button', { name: 'Done' }).click(); await row('From GitHub').waitFor()
  await w.locator('.side').getByRole('button', { name: /Sync to GitHub/ }).click(); await toastSays('GitHub: Up to date')

  step('export, import, Glaze import')
  await menu('export'); await toastSays('Saved watch-later-'); const exp = readdirSync(dir).find((x) => x.startsWith('watch-later-2'))
  const ex = JSON.parse(readFileSync(`${dir}/${exp}`, 'utf8')); assert.equal(ex.subscriptions.length, 1)
  ex.videos = [{ ...ex.videos[0], id: 'imp', url: page('nine'), title: 'Imported one', updatedAt: Date.now() }]; ex.collections = []; ex.deletedVideos = []; writeFileSync(importFile, JSON.stringify(ex))
  await menu('import'); await toastSays('Added 1 video and 0 collections'); await row('Imported one').waitFor()
  await menu('settings'); await w.getByRole('tab', { name: 'Library' }).click(); await w.getByRole('button', { name: 'Import from Glaze…' }).click(); await toastSays('Imported 1 video'); await w.getByRole('button', { name: 'Done' }).click()
  await nav('Glaze Channel').waitFor(); assert.equal((await rpc('load')).prefs.speed, 1.25); assert.equal((await rpc('load')).status.shortcuts.clipboard.accel, 'CommandOrControl+Alt+Shift+F9')
  await nav('To Keep').click(); await row('From Glaze').waitFor()

  step('shortcut recorder')
  await menu('settings'); await w.getByRole('tab', { name: 'Shortcuts' }).click(); await w.getByLabel('Toggle comment view shortcut').click(); await w.keyboard.press('Control+Alt+Shift+F8')
  await w.getByLabel('Toggle comment view shortcut').filter({ hasText: '⌃⌥⇧F8' }).waitFor(); assert.equal((await rpc('load')).status.shortcuts.chrome.accel, 'Control+Alt+Shift+F8')
  await w.getByRole('button', { name: 'Reset' }).nth(2).click(); await w.getByLabel('Toggle comment view shortcut').filter({ hasText: '⇧⌘C' }).waitFor(); await w.getByRole('button', { name: 'Done' }).click()

  step('delete watched, undo')
  const before = (await lib()).videos.length, gone = (await lib()).videos.filter((x) => x.watched && !x.toKeep).length; assert.ok(gone > 0)
  await w.locator('.side').getByRole('button', { name: /Delete Watched/ }).click(); await w.getByRole('button', { name: 'Delete', exact: true }).click(); await w.waitForTimeout(150)
  assert.equal((await lib()).videos.length, before - gone); await w.locator('.toast').getByText('Undo').click(); await w.waitForTimeout(150); assert.equal((await lib()).videos.length, before)

  step('dark mode, restart keeps everything')
  await nav('All Videos').click(); await w.emulateMedia({ colorScheme: 'dark' }); await w.waitForTimeout(4200); await shot('4-dark')
  const snap = JSON.stringify(await lib())
  await app.evaluate(({ app }) => app.quit()).catch(() => {}); await new Promise((r) => setTimeout(r, 1500))
  app = await launch(); w = await mainWin(app); watch(); await w.locator('.side').waitFor(); await w.waitForTimeout(300)
  assert.equal(JSON.stringify(await lib()), snap); assert.ok(existsSync(dir + '/ud/backups'))
  assert.deepEqual(errs, []); console.log('E2E OK')
} catch (e) { await shot('fail').catch(() => {}); console.log('FAILED', e.message.slice(0, 1200), '\n', e.stack?.split('\n').find((l) => l.includes('e2e.mjs')), errs.slice(0, 5)); process.exitCode = 1 }
finally { await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), savedClip).catch(() => {}); await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); srv.close() }

import { useEffect, useState } from 'react'
import { formatBytes, formatDateTime } from '../shared/library.ts'
import { AUTO_SYNC, SHORTCUT_DEFAULTS, SPEEDS, type Browser, type ShortcutKey } from '../shared/types.ts'
import { getBrowsers } from './List.tsx'
import { call, deleteWatched, fail, setPrefs, toast, useStore } from './store.ts'
import { acceleratorFrom, formatAccelerator } from '../shared/keys.ts'
import { Icon, Modal } from './ui.tsx'

const TABS = ['General', 'Shortcuts', 'Sync', 'YouTube', 'Library'] as const
type Tab = (typeof TABS)[number]

export function Settings() {
  const [tab, setTab] = useState<Tab>('General'), close = () => useStore.setState({ settings: false })
  return <Modal title="Settings" onClose={close} wide>
    <div className="tabs" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
    <div className="form settings">{tab === 'General' ? <General /> : tab === 'Shortcuts' ? <Shortcuts /> : tab === 'Sync' ? <Sync /> : tab === 'YouTube' ? <YouTubeTab /> : <LibraryTab />}</div>
    <div className="actions"><button className="primary" onClick={close}>Done</button></div>
  </Modal>
}
const run = (p: Promise<unknown>, ok?: string) => p.then((r) => toast(ok ?? (typeof r === 'string' ? r : 'Done')), fail)

function General() {
  const p = useStore((s) => s.prefs), [browsers, setB] = useState<Browser[]>([])
  useEffect(() => { getBrowsers().then(setB) }, [])
  return <>
    <label className="inline"><input type="checkbox" checked={p.menuBar} onChange={(e) => setPrefs({ menuBar: e.target.checked })} /> Show Watch Later in the menu bar, for saving links from anywhere</label>
    <label>Appearance<select value={p.theme} onChange={(e) => setPrefs({ theme: e.target.value as 'system' })}><option value="system">Match the system</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
    <label>Open links in<select value={p.browser} onChange={(e) => setPrefs({ browser: e.target.value })}><option value="">System default browser</option>{browsers.map((b) => <option key={b.path} value={b.path}>{b.name}</option>)}{p.browser && !browsers.some((b) => b.path === p.browser) && <option value={p.browser}>{p.browser.split('/').pop()?.replace(/\.app$/, '')}</option>}</select></label>
    <label>Clicking a video opens it in<select value={p.openMode} onChange={(e) => setPrefs({ openMode: e.target.value as 'browser' })}><option value="browser">The browser above</option><option value="player">The floating window</option></select></label>
    <label>Playback speed in the floating window<select value={p.speed} onChange={(e) => setPrefs({ speed: Number(e.target.value) })}>{SPEEDS.map((s) => <option key={s} value={s}>{s === 1 ? 'Normal' : `${s}×`}</option>)}</select><small className="muted">A starting point for each video; changing speed in YouTube’s own menu still works. Browsers keep their own speed.</small></label>
    <label className="inline"><input type="checkbox" checked={p.autoplay} onChange={(e) => setPrefs({ autoplay: e.target.checked })} /> Play the next unwatched video when one ends in the floating window</label>
    <label className="inline"><input type="checkbox" checked={p.showChrome} onChange={(e) => setPrefs({ showChrome: e.target.checked })} /> Show YouTube comments, likes and related videos in the floating window</label>
    <label className="inline"><input type="checkbox" checked={p.onTop} onChange={(e) => setPrefs({ onTop: e.target.checked })} /> Keep the floating window above other windows</label>
  </>
}

const SHORTCUTS: [ShortcutKey, string, string][] = [
  ['clipboard', 'Play from clipboard', 'Plays the link you copied in the floating window, without saving it.'],
  ['front', 'Bring player to front', 'Brings the floating window forward and switches whether it stays on top.'],
  ['chrome', 'Toggle comment view', 'Shows or hides YouTube’s comments and likes in the floating window.'],
]
function Recorder({ k, label, hint }: { k: ShortcutKey; label: string; hint: string }) {
  const s = useStore((x) => x.status?.shortcuts[k]), [rec, setRec] = useState(false)
  if (!s) return null
  const set = (a: string) => call('shortcut.set', k, a).then((ok) => { if (!ok) toast(`${formatAccelerator(a)} is taken by another app or shortcut. The old one stays.`, { bad: true }) }, fail)
  return <div className="shortcut">
    <span><b>{label}</b><small className="muted">{hint}{!s.ok && <span className="warn"> Another app has this shortcut, so it is off.</span>}</small></span>
    <button className={`keys ${rec ? 'rec' : ''}`} aria-label={`${label} shortcut`} onClick={(e) => { setRec(true); e.currentTarget.focus() }} onBlur={() => setRec(false)}
      onKeyDown={(e) => {
        if (!rec) return
        e.preventDefault(); e.stopPropagation()
        if (e.key === 'Escape') { setRec(false); return }
        const a = acceleratorFrom(e.nativeEvent)
        if (!a) { if (!['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) toast('Include ⌘, ⌃ or ⌥ in the shortcut', { bad: true }); return }
        setRec(false); set(a)
      }}>{rec ? 'Press keys…' : formatAccelerator(s.accel)}</button>
    <button disabled={s.accel === SHORTCUT_DEFAULTS[k]} onClick={() => set(SHORTCUT_DEFAULTS[k])}>Reset</button>
  </div>
}
function Shortcuts() {
  return <><p className="muted">These work from any app, even with Watch Later in the background. Click one and press new keys to change it.</p>{SHORTCUTS.map(([k, l, h]) => <Recorder key={k} k={k} label={l} hint={h} />)}</>
}

function Sync() {
  const st = useStore((s) => s.status), autoSync = useStore((s) => s.prefs.autoSync)
  if (!st) return null
  const f = st.file
  return <>
    <section>
      <h3>Sync file</h3>
      <p className="muted">Link a file in iCloud Drive or Dropbox. Watch Later writes your changes to it and reads it on launch and whenever you come back to the window, so two Macs sharing it stay the same. The Glaze version of Watch Later can share the same file.</p>
      {f.path ? <div className="box"><span><b>{f.path.split('/').pop()}</b><small className="muted" title={f.path}>{f.path.replace(/^\/Users\/[^/]+/, '~')}</small><small className={f.error ? 'warn' : 'muted'}>{f.error || (f.lastAt ? `Last synced ${formatDateTime(f.lastAt)}${f.bytes ? ` · ${formatBytes(f.bytes)}` : ''}` : 'Not synced yet')}</small></span>
        <button onClick={() => run(call('sync.now'))} disabled={st.syncing}>Sync Now</button><button onClick={() => call('file.unlink').catch(fail)}>Turn Off</button></div>
        : <div className="row2"><button onClick={() => run(call('file.link', 'new'), 'Sync file created')}>New File…</button><button onClick={() => run(call('file.link', 'existing'), 'Synced with that file')}>Use Existing File…</button></div>}
    </section>
    <label>Sync automatically<select value={autoSync} onChange={(e) => setPrefs({ autoSync: Number(e.target.value) })}>{AUTO_SYNC.map((m) => <option key={m} value={m}>{m ? `Every ${m === 60 ? 'hour' : `${m} minutes`}` : 'Only when I click Sync Now'}</option>)}</select><small className="muted">Runs the file and GitHub syncs together, like Sync Now in the sidebar.</small></label>
    <GitHubSection />
  </>
}

function GitHubSection() {
  const g = useStore((s) => s.status?.gh)!, [token, setToken] = useState(''), [useToken, setUseToken] = useState(false)
  const [owners, setOwners] = useState<string[]>([]), [repos, setRepos] = useState<string[] | null>(null), [newRepo, setNewRepo] = useState(''), [making, setMaking] = useState(false)
  useEffect(() => { if (g.login) call('gh.owners').then(setOwners, fail) }, [g.login])
  useEffect(() => { setRepos(null); if (g.login && g.owner) call('gh.repos', g.owner).then(setRepos, () => setRepos([])) }, [g.login, g.owner])
  if (!g.login) return <section>
    <h3>GitHub backup</h3>
    <p className="muted">Keep a copy of your library in a private GitHub repository, as <code>watch-later-backup.json</code>. Two-way sync merges it with your other Macs.</p>
    {g.error && <p className="warn">{g.error}</p>}
    {useToken || !g.cli ? <div className="inrow"><label>Fine-grained token with Contents: read and write (and Administration to create the repository)<input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" /></label><button className="primary" disabled={!token.trim()} onClick={() => call('gh.connect', 'token', token).then(() => setToken(''), fail)}>Connect</button></div>
      : <div className="row2"><button className="primary" onClick={() => call('gh.connect', 'gh').catch(fail)}><Icon n="github" />Connect with the GitHub CLI</button><button className="link" onClick={() => setUseToken(true)}>Use a token instead</button></div>}
  </section>
  const repoValue = making ? '\u0000new' : g.repo
  return <section>
    <h3>GitHub backup</h3>
    <div className="box"><span><b>Connected as {g.login}</b><small className="muted">{g.auth === 'gh' ? 'Through the GitHub CLI' : 'With a token in your keychain'}</small></span><button onClick={() => call('gh.disconnect').catch(fail)}>Disconnect</button></div>
    <div className="two">
      <label>Account<select value={g.owner} onChange={(e) => { setMaking(false); call('gh.set', { owner: e.target.value, repo: '' }).catch(fail) }}>{!g.owner && <option value="">Choose…</option>}{[...new Set([...owners, g.owner].filter(Boolean))].map((o) => <option key={o} value={o}>{o}</option>)}</select></label>
      <label>Repository<select value={repoValue} disabled={!g.owner} onChange={(e) => { if (e.target.value === '\u0000new') { setMaking(true); setNewRepo('watch-later-backup') } else { setMaking(false); call('gh.set', { repo: e.target.value }).catch(fail) } }}>
        {!g.repo && !making && <option value="">{repos ? 'Choose…' : 'Loading…'}</option>}{[...new Set([...(repos ?? []), g.repo].filter(Boolean))].map((r) => <option key={r} value={r}>{r}</option>)}<option value={'\u0000new'}>New private repository…</option></select></label>
    </div>
    {making && <div className="inrow"><label>New repository name<input value={newRepo} onChange={(e) => setNewRepo(e.target.value)} /></label><button className="primary" disabled={!/^[\w.-]+$/.test(newRepo)} onClick={() => call('gh.set', { repo: newRepo }).then(() => { setMaking(false); return run(call('gh.backup'), `Created ${g.owner}/${newRepo} and backed up`) }, fail)}>Create and Back Up</button></div>}
    {g.owner && g.repo && !making && <>
      <div className="box"><span><b>{g.owner}/{g.repo}</b><small className={g.error ? 'warn' : 'muted'}>{g.error || [g.lastBackupAt && `Backed up ${formatDateTime(g.lastBackupAt)}`, g.sync && g.lastSyncAt && `Synced ${formatDateTime(g.lastSyncAt)}`].filter(Boolean).join(' · ') || 'Not backed up yet'}</small></span>
        <button disabled={g.busy} onClick={() => run(call('gh.backup'), 'Backed up to GitHub')}>{g.busy ? 'Working…' : 'Back Up Now'}</button>{g.url && <button onClick={() => call('url.open', g.url).catch(fail)}>View</button>}</div>
      <label className="inline"><input type="checkbox" checked={g.sync} onChange={(e) => call('gh.set', { sync: e.target.checked }).catch(fail)} /> Two-way sync: merge the backup with this Mac on launch, on Sync Now and on the automatic schedule</label>
    </>}
  </section>
}

function YouTubeTab() {
  const y = useStore((s) => s.status?.yt)!, [id, setId] = useState(y.clientId), [secret, setSecret] = useState(''), [key, setKey] = useState(''), [busy, setBusy] = useState(false)
  return <>
    <section>
      <h3>Data API key</h3>
      <p className="muted">Needed for playlists, followed channels and posted dates. Make a free key in Google Cloud Console with the YouTube Data API v3 turned on.</p>
      <div className="inrow"><label>{y.hasApiKey ? 'A key is saved in your keychain' : 'API key'}<input type="password" value={key} placeholder={y.hasApiKey ? '••••••••••' : 'AIza…'} onChange={(e) => setKey(e.target.value)} /></label>
        <button disabled={!key.trim()} onClick={() => call('yt.set', { apiKey: key }).then(() => { setKey(''); toast('API key saved') }, fail)}>Save</button>{y.hasApiKey && <button onClick={() => call('yt.set', { apiKey: '' }).catch(fail)}>Remove</button>}</div>
    </section>
    <section>
      <h3>Auto-like</h3>
      <p className="muted">Likes each YouTube video you open, on your account. Use your own OAuth client from Google Cloud Console. A “Desktop app” client works as is; for a “Web application” client, add this redirect URI: <code className="copy" title="Click to copy" onClick={() => call('copy', y.redirect).then(() => toast('Copied'), fail)}>{y.redirect}</code></p>
      <div className="two"><label>Client ID<input value={id} onChange={(e) => setId(e.target.value)} onBlur={() => { if (id.trim() !== y.clientId) call('yt.set', { clientId: id }).catch(fail) }} placeholder="….apps.googleusercontent.com" /></label>
        <label>Client secret<input type="password" value={secret} placeholder={y.hasSecret ? '••••••••••' : 'GOCSPX-…'} onChange={(e) => setSecret(e.target.value)} onBlur={() => { if (secret.trim()) call('yt.set', { clientSecret: secret }).then(() => setSecret(''), fail) }} /></label></div>
      <div className="box"><span><b>{y.connected ? `Connected${y.channel ? ` as ${y.channel}` : ''}` : 'Not connected'}</b><small className="muted">{y.connected ? 'Videos you open are liked on YouTube.' : 'Connect to turn auto-like on.'}</small></span>
        {y.connected ? <button onClick={() => call('yt.disconnect').catch(fail)}>Disconnect</button> : <button className="primary" disabled={busy || !(y.clientId || id.trim()) || !(y.hasSecret || secret.trim())} onClick={async () => {
          setBusy(true)
          try { await call('yt.set', { clientId: id, ...(secret.trim() ? { clientSecret: secret } : {}) }); setSecret(''); toast('Finish signing in in your browser'); await call('yt.connect'); toast('YouTube connected') } catch (e) { fail(e) } finally { setBusy(false) }
        }}>{busy ? 'Waiting for Google…' : 'Connect…'}</button>}</div>
    </section>
    <section>
      <h3>Floating window</h3>
      <p className="muted">The floating window is its own small browser, so it needs its own YouTube sign-in for Premium, your history and likes on the page. Connecting auto-like above does not sign it in.</p>
      <div className="box"><span><b>{y.playerSignedIn ? 'Signed in to YouTube' : 'Not signed in'}</b><small className="muted">{y.playerSignedIn ? 'Videos in the floating window play on your account.' : 'Videos play as a guest.'}</small></span>
        {y.playerSignedIn ? <button onClick={() => call('player.signout').catch(fail)}>Sign Out</button> : <button className="primary" onClick={() => call('player.signin').catch(fail)}>Sign In…</button>}</div>
    </section>
  </>
}

function LibraryTab() {
  const st = useStore((s) => s.status), n = useStore((s) => Object.values(s.videos).filter((v) => v.watched && !v.toKeep).length)
  return <>
    <section><h3>Backup file</h3><p className="muted">A JSON file with every video, collection and followed channel. Import asks whether to merge or replace. The Glaze version reads these files too.</p>
      <div className="row2"><button onClick={() => call('export').then((p) => { if (p) toast(`Saved ${p.split('/').pop()}`) }, fail)}>Export…</button><button onClick={() => call('import').then((m) => { if (m) toast(m) }, fail)}>Import…</button></div></section>
    {st?.glaze && <section><h3>Glaze app</h3><p className="muted">Copies your library, channels, API keys, sync file, GitHub repository and shortcuts from the Glaze version of Watch Later. Nothing there is changed, and running it again only adds what is new. YouTube auto-like needs connecting again here.</p>
      <div className="row2"><button onClick={() => run(call('glaze.import'))}>Import from Glaze…</button></div></section>}
    <section><h3>Clean up</h3><p className="muted">{n ? `${n} watched ${n === 1 ? 'video is' : 'videos are'} not in To Keep.` : 'No watched videos to delete.'}</p><div className="row2"><button className="danger" disabled={!n} onClick={deleteWatched}>Delete Watched…</button></div></section>
    <section><h3>Raycast</h3><p className="muted">The “Add Link to Watch Later” command takes a link with #tags and ~collections. In the folder, run <code>npm install</code>, then <code>npx ray develop</code> once (or use Raycast’s Import Extension).</p><div className="row2"><button onClick={() => call('raycast.reveal').catch(fail)}>Reveal in Finder</button></div></section>
    <section><h3>Data</h3><p className="muted">Your library and 14 daily copies are kept on this Mac{st ? ` in ${st.dir.replace(/^\/Users\/[^/]+/, '~')}` : ''}.</p><div className="row2"><button onClick={() => call('app.reveal').catch(fail)}>Show in Finder</button></div></section>
  </>
}

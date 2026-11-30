import { useEffect, useMemo } from 'react'
import { allTags, shortDateTime } from '../shared/library.ts'
import type { Collection, Subscription } from '../shared/types.ts'
import { EditDialog, NameDialog, UrlDialog } from './Add.tsx'
import { libraryVideos, Main, STATUS } from './List.tsx'
import { Settings } from './Settings.tsx'
import { boot, call, deleteCollection, deleteWatched, fail, go, menuHandlers, refreshChannel, toast, unfollow, useStore, type View } from './store.ts'
import { Ask, Icon, Toast, useMenu, type Item } from './ui.tsx'

export function App() {
  const { ready, view, dialog, settings } = useStore()
  const collections = useStore((s) => s.collections), subs = useStore((s) => s.subs)
  useEffect(() => {
    Object.assign(menuHandlers, {
      settings: () => useStore.setState({ settings: true }),
      find: () => { const s = document.getElementById('search') as HTMLInputElement | null; s?.focus(); s?.select() },
      add: () => {
        const focus = () => document.querySelector<HTMLInputElement>('.add input')?.focus()
        if (document.querySelector('.add input')) focus(); else { go({ t: 'status', s: 'all' }); setTimeout(focus, 50) }
      },
      'new-collection': () => useStore.setState({ dialog: { t: 'name' } }),
      'add-playlist': () => useStore.setState({ dialog: { t: 'playlist' } }),
      'add-channel': () => useStore.setState({ dialog: { t: 'channel' } }),
      sync: () => call('sync.now').then((m) => toast(m), fail),
      import: () => call('import').then((m) => { if (m) toast(m) }, fail),
      export: () => call('export').then((p) => { if (p) toast(`Saved ${p.split('/').pop()}`) }, fail),
      refresh: () => { const v = useStore.getState().view; if (v.t === 'channel') refreshChannel(v.id) },
    })
    boot()
  }, [])
  if (!ready) return null
  // A collection or channel deleted on another Mac falls back to All Videos.
  const v: View = (view.t === 'collection' && !collections[view.id]) || (view.t === 'channel' && !subs[view.id]) ? { t: 'status', s: 'all' } : view
  return <div className="app"><Sidebar v={v} /><main><Main v={v} /></main>
    {dialog?.t === 'edit' && <EditDialog key={dialog.id} id={dialog.id} />}
    {dialog?.t === 'name' && <NameDialog id={dialog.id} then={dialog.then} />}
    {(dialog?.t === 'playlist' || dialog?.t === 'channel') && <UrlDialog kind={dialog.t} />}
    {settings && <Settings />}<Ask /><Toast /></div>
}

function Nav({ on, icon, img, label, count, onClick, onMenu, dim }: { on: boolean; icon?: string; img?: string | null; label: string; count?: number; onClick(): void; onMenu?: (e: React.MouseEvent) => void; dim?: boolean }) {
  return <button className={`nav ${on ? 'on' : ''} ${dim ? 'dim' : ''}`} onClick={onClick} aria-current={on ? 'page' : undefined} onContextMenu={onMenu && ((e) => { e.preventDefault(); onMenu(e) })}>
    {img ? <img className="avatar" src={img} alt="" referrerPolicy="no-referrer" /> : <Icon n={icon ?? 'folder'} />}<span>{label}</span>{!!count && <small>{count}</small>}</button>
}
function Group({ title, add, children }: { title: string; add?: [string, () => void]; children: React.ReactNode }) {
  return <><h4>{title}{add && <button className="tool small" aria-label={add[0]} title={add[0]} onClick={add[1]}><Icon n="plus" s={13} /></button>}</h4>{children}</>
}

function Sidebar({ v }: { v: View }) {
  const { videos, collections, subs, status } = useStore(), m = useMenu()
  const all = useMemo(() => Object.values(videos), [videos]), cols = useMemo(() => Object.values(collections).sort((a, b) => a.name.localeCompare(b.name)), [collections])
  const subList = useMemo(() => Object.values(subs).sort((a, b) => a.name.localeCompare(b.name)), [subs])
  const lib = useMemo(() => libraryVideos(all, cols, subList), [all, cols, subList])
  const counts: Record<string, number> = { all: lib.filter((x) => !x.watched).length, unwatched: lib.filter((x) => !x.watched).length, watched: 0, toKeep: all.filter((x) => x.toKeep).length, nowPlaying: all.filter((x) => x.inProgress).length }
  const tags = useMemo(() => allTags(all), [all]), unwatchedIn = (c: Collection) => c.videoIds.filter((id) => videos[id] && !videos[id].watched).length
  const colMenu = (c: Collection) => (e: React.MouseEvent) => m.open({ x: e.clientX, y: e.clientY }, [{ label: 'Rename…', run: () => useStore.setState({ dialog: { t: 'name', id: c.id } }) }, ...(c.sourceUrl ? [{ label: 'Open Playlist on YouTube', run: () => call('url.open', c.sourceUrl!).catch(fail) }] : []), '-', { label: c.sourceUrl ? 'Delete Playlist…' : 'Delete Collection…', danger: true, run: () => deleteCollection(c) }])
  const subMenu = (s: Subscription) => (e: React.MouseEvent) => m.open({ x: e.clientX, y: e.clientY }, [{ label: 'Refresh', run: () => refreshChannel(s.id) }, { label: 'Open on YouTube', run: () => call('url.open', `https://www.youtube.com/channel/${encodeURIComponent(s.channelId)}`).catch(fail) }, '-', { label: 'Unfollow…', danger: true, run: () => unfollow(s) }] as Item[])
  const g = status?.gh, fileOn = !!status?.file.path, ghOn = !!(g?.login && g.owner && g.repo), syncOn = fileOn || !!(ghOn && g?.sync)
  const lastSync = Math.max(status?.file.lastAt ?? 0, g?.sync ? g.lastSyncAt : 0), deletable = all.filter((x) => x.watched && !x.toKeep).length
  const playlists = cols.filter((c) => c.sourceUrl), plain = cols.filter((c) => !c.sourceUrl)
  return <nav className="side"><div className="drag" />
    <div className="scroll">
      <Group title="Library">{STATUS.map(([s, l, i]) => <Nav key={s} on={v.t === 'status' && v.s === s} icon={i} label={l} count={s === 'watched' ? undefined : counts[s]} onClick={() => go({ t: 'status', s })} />)}</Group>
      <Group title="Collections" add={['New collection', () => useStore.setState({ dialog: { t: 'name' } })]}>{plain.map((c) => <Nav key={c.id} on={v.t === 'collection' && v.id === c.id} icon="folder" label={c.name} count={unwatchedIn(c)} onClick={() => go({ t: 'collection', id: c.id })} onMenu={colMenu(c)} />)}{!plain.length && <p className="hint">Group videos into a course or topic.</p>}</Group>
      <Group title="Playlists" add={['Add playlist', () => useStore.setState({ dialog: { t: 'playlist' } })]}>{playlists.map((c) => <Nav key={c.id} on={v.t === 'collection' && v.id === c.id} icon="playlist" label={c.name} count={unwatchedIn(c)} onClick={() => go({ t: 'collection', id: c.id })} onMenu={colMenu(c)} />)}</Group>
      {tags.length > 0 && <Group title="Tags">{tags.map(({ tag, count }) => <Nav key={tag} on={v.t === 'tag' && v.tag === tag} icon="tag" label={tag} count={count} onClick={() => go({ t: 'tag', tag })} />)}</Group>}
      <Group title="Subscriptions" add={['Follow channel', () => useStore.setState({ dialog: { t: 'channel' } })]}>{subList.map((s) => { const n = s.videos.filter((x) => !x.played).length; return <Nav key={s.id} on={v.t === 'channel' && v.id === s.id} img={s.thumbnail} icon="channel" label={s.name} count={n} dim={!n} onClick={() => go({ t: 'channel', id: s.id })} onMenu={subMenu(s)} /> })}</Group>
    </div>
    <div className="foot">
      {syncOn && <button className="nav" disabled={status?.syncing} onClick={() => call('sync.now').then((x) => toast(x), fail)}><span className={`ic ${status?.syncing ? 'spin' : ''}`}><Icon n="sync" /></span><span className="two-line"><span>Sync Now</span><small className={status?.file.error ? 'warn' : ''}>{status?.file.error ? 'Sync file problem' : lastSync ? `Synced ${shortDateTime(lastSync)}` : 'Not synced yet'}</small></span>{status?.pending && <i className="dot" title="Changes not synced yet" />}</button>}
      {ghOn && <button className="nav" disabled={g!.busy} onClick={() => call('gh.sync').then((x) => toast(`GitHub: ${x}`), fail)}><span className={`ic ${g!.busy ? 'spin' : ''}`}><Icon n="github" /></span><span className="two-line"><span>Sync to GitHub</span><small className={g!.error ? 'warn' : ''}>{g!.error ? 'GitHub problem' : g!.lastSyncAt ? `Synced ${shortDateTime(g!.lastSyncAt)}` : 'Never synced'}</small></span></button>}
      <button className="nav" disabled={!deletable} onClick={deleteWatched}><Icon n="trash" /><span>Delete Watched</span>{!!deletable && <small>{deletable}</small>}</button>
    </div>
    {m.node}
  </nav>
}

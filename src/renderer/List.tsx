import { useEffect, useMemo, useRef, useState } from 'react'
import { dateLabel, formatDate, groupRuns, relativeDate, sinkWatched, sortVideos, watchUrl } from '../shared/library.ts'
import type { Browser, Collection, CollectionSort, OpenHow, Ref, SortMode, Subscription, SubVideo, Video } from '../shared/types.ts'
import { AddBar } from './Add.tsx'
import { call, deleteVideos, fail, go, refreshChannel, reorder, setInCollection, setNowPlaying, setPlayed, setPrefs, setToKeep, setWatched, toast, useStore, type StatusView, type View } from './store.ts'
import { Icon, MenuButton, useMenu, type Item } from './ui.tsx'

export const STATUS: [StatusView, string, string][] = [['all', 'All Videos', 'all'], ['unwatched', 'Unwatched', 'unwatched'], ['watched', 'Watched', 'watched'], ['toKeep', 'To Keep', 'keep'], ['nowPlaying', 'Now Playing', 'playing']]

/** The main lists leave out playlist videos and videos from followed channels; they have their own places. */
export function libraryVideos(videos: Video[], collections: Collection[], subs: Subscription[]) {
  const inPlaylist = new Set(collections.filter((c) => c.sourceUrl).flatMap((c) => c.videoIds)), fromChannel = new Set(subs.flatMap((s) => s.videos.map((v) => v.videoId)))
  return videos.filter((v) => !inPlaylist.has(v.id) && !(v.videoId && fromChannel.has(v.videoId)))
}
const matches = (q: string, ...s: (string | null | undefined)[]) => !q || s.some((x) => x?.toLowerCase().includes(q))
export function sortCollection(list: Video[], mode: CollectionSort) { return mode === 'manual' ? list : sortVideos(list, mode) }
function sortSubVideos(list: SubVideo[], mode: SortMode) {
  const s = [...list]
  if (mode === 'title') s.sort((a, b) => a.title.localeCompare(b.title)); else s.sort((a, b) => (mode === 'newest' ? b.publishedAt - a.publishedAt : a.publishedAt - b.publishedAt))
  return s
}

export function useViewData(v: View) {
  const { videos, collections, subs, search, collSort, subSort } = useStore()
  const sort = useStore((s) => s.prefs.sort)
  return useMemo(() => {
    const q = search.trim().toLowerCase(), all = Object.values(videos).sort((a, b) => b.addedAt - a.addedAt)
    if (v.t === 'channel') {
      const sub = subs[v.id]
      if (!sub) return null
      // Autoplay follows the list without played videos sunk, so finishing one does not reshuffle what comes next.
      const order = sortSubVideos(sub.videos.filter((x) => matches(q, x.title)), subSort)
      const shown = sinkWatched(order) as SubVideo[]
      return { kind: 'channel' as const, sub, title: sub.name, count: sub.videos.filter((x) => !x.played).length, shown, groups: [...groupRuns(order.filter((x) => !x.played), (x) => (subSort === 'title' ? 'A–Z' : dateLabel(x.publishedAt))), ...(order.some((x) => x.played) ? [{ label: 'Played', items: order.filter((x) => x.played) }] : [])], queue: order.map((x): Ref => ({ k: 's', sub: sub.id, vid: x.videoId })) }
    }
    let list: Video[], title: string, collection: Collection | null = null, dateOf = (x: Video) => x.addedAt, sink = true
    if (v.t === 'collection') {
      collection = collections[v.id]
      if (!collection) return null
      list = sortCollection(collection.videoIds.map((id) => videos[id]).filter(Boolean), collSort); title = collection.name
    } else if (v.t === 'tag') { list = all.filter((x) => x.tags.includes(v.tag)); title = '#' + v.tag }
    else {
      const lib = libraryVideos(all, Object.values(collections), Object.values(subs))
      title = STATUS.find((s) => s[0] === v.s)![1]
      if (v.s === 'toKeep') list = all.filter((x) => x.toKeep)
      else if (v.s === 'nowPlaying') list = all.filter((x) => x.inProgress)
      else if (v.s === 'unwatched') list = lib.filter((x) => !x.watched)
      else if (v.s === 'watched') { list = lib.filter((x) => x.watched); dateOf = (x) => x.watchedAt ?? x.addedAt; sink = false }
      else list = lib
    }
    if (q) list = list.filter((x) => matches(q, x.title, x.author, x.url, ...x.tags.map((t) => '#' + t)))
    const order = collection ? list : sortVideos(list, sort, dateOf)
    const shown = sink ? sinkWatched(order) : order
    const chrono = collection ? collSort === 'newest' || collSort === 'oldest' : sort !== 'title'
    return {
      kind: 'videos' as const, title, collection, shown, queue: order.map((x): Ref => ({ k: 'v', id: x.id })), count: list.length, watchedView: v.t === 'status' && v.s === 'watched',
      // Watched videos sit together under one heading rather than repeating the dates.
      groups: [...(chrono ? groupRuns(shown.filter((x) => !sink || !x.watched), (x) => dateLabel(dateOf(x))) : [{ label: '', items: shown.filter((x) => !sink || !x.watched) }]), ...(sink && shown.some((x) => x.watched) ? [{ label: 'Watched', items: shown.filter((x) => x.watched) }] : [])].filter((g) => g.items.length),
      canDrag: !!collection && !collection.sourceUrl && collSort === 'manual' && !q,
    }
  }, [v, videos, collections, subs, search, collSort, subSort, sort])
}

let browsers: Promise<Browser[]> | null = null
export const getBrowsers = () => (browsers ??= call('browsers').catch(() => []))
function useBrowsers() { const [b, set] = useState<Browser[]>([]); useEffect(() => { getBrowsers().then(set) }, []); return b }
export const openItem = (r: Ref, how: OpenHow, queue: Ref[]) => call('open', r, how, queue).catch(fail)

function openInItems(b: Browser[], open: (how: OpenHow) => void): Item[] {
  return [{ label: 'Floating Window', run: () => open('player') }, '-', { label: 'System Default', run: () => open({ browser: null }) }, ...b.map((x) => ({ label: x.name, run: () => open({ browser: x.path }) }))]
}
function collectionItems(videoId: string, label = 'Add to Collection'): Item {
  const cols = Object.values(useStore.getState().collections).filter((c) => !c.sourceUrl).sort((a, b) => a.name.localeCompare(b.name))
  return { label, sub: [...cols.map((c) => ({ label: c.name, on: c.videoIds.includes(videoId), run: () => setInCollection(c, videoId, !c.videoIds.includes(videoId)) })), ...(cols.length ? ['-' as const] : []), { label: 'New Collection…', run: () => useStore.setState({ dialog: { t: 'name', then: (c) => setInCollection(c, videoId, true) } }) }] }
}
export function videoMenu(v: Video, b: Browser[], open: (how: OpenHow) => void, inCollection: Collection | null): Item[] {
  return [
    { label: 'Edit…', run: () => useStore.setState({ dialog: { t: 'edit', id: v.id } }) },
    { label: v.watched ? 'Mark as Unwatched' : 'Mark as Watched', run: () => setWatched(v, !v.watched) },
    { label: v.toKeep ? 'Remove from To Keep' : 'Move to To Keep', run: () => setToKeep(v, !v.toKeep) },
    { label: v.inProgress ? 'Remove from Now Playing' : 'Move to Now Playing', run: () => setNowPlaying(v, !v.inProgress) }, '-',
    { label: 'Open In', sub: openInItems(b, open) },
    collectionItems(v.id),
    ...(inCollection && !inCollection.sourceUrl ? [{ label: `Remove from ${inCollection.name}`, run: () => setInCollection(inCollection, v.id, false) }] : []), '-',
    { label: 'Copy Link', run: () => call('copy', v.url).then(() => toast('Link copied'), fail) },
    { label: 'Delete', danger: true, run: () => deleteVideos([v], 'Deleted') },
  ]
}

function Thumb({ src, done }: { src: string | null; done: boolean }) {
  const [bad, setBad] = useState(false)
  return <div className="thumb">{src && !bad ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} /> : <Icon n="all" s={22} />}{done && <span className="seen"><Icon n="check" s={12} /></span>}</div>
}

/** One click opens, after a short wait so a double-click can move it to To Keep instead. */
function useClicks(single: () => void, double?: () => void) {
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(t.current), [])
  return () => {
    if (!double) return single()
    if (t.current) { clearTimeout(t.current); t.current = undefined; double(); return }
    t.current = setTimeout(() => { t.current = undefined; single() }, 250)
  }
}
const drag = { id: null as string | null }

function VideoRow({ v, queue, collection, canDrag, watchedView }: { v: Video; queue: Ref[]; collection: Collection | null; canDrag: boolean; watchedView: boolean }) {
  const b = useBrowsers(), m = useMenu(), [over, setOver] = useState<'above' | 'below' | null>(null)
  const open = (how: OpenHow) => openItem({ k: 'v', id: v.id }, how, queue)
  const click = useClicks(() => open('default'), () => setToKeep(v, !v.toKeep))
  const items = () => videoMenu(v, b, open, collection)
  const date = watchedView && v.watchedAt ? v.watchedAt : v.addedAt
  const dropProps = canDrag && collection ? {
    onDragOver: (e: React.DragEvent) => { if (!drag.id || drag.id === v.id) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setOver(e.clientY < r.top + r.height / 2 ? 'above' : 'below') },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); const id = drag.id, where = over; setOver(null); drag.id = null
      if (!id || id === v.id) return
      const ids = collection.videoIds.filter((x) => x !== id), i = ids.indexOf(v.id)
      ids.splice(where === 'below' ? i + 1 : i, 0, id)
      reorder(collection, ids)
    },
  } : {}
  return <div className={`row ${v.watched ? 'done' : ''} ${over ?? ''}`} data-id={v.id} tabIndex={0} role="button" aria-label={v.title || v.url}
    onClick={click} onKeyDown={(e) => { if (e.key === 'Enter') open('default') }} onContextMenu={(e) => { e.preventDefault(); m.open({ x: e.clientX, y: e.clientY }, items()) }} {...dropProps}>
    {canDrag && <span className="grip" draggable title="Drag to reorder" onClick={(e) => e.stopPropagation()} onDragStart={(e) => { drag.id = v.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', v.id); e.dataTransfer.setDragImage(e.currentTarget.parentElement!, 20, 20) }} onDragEnd={() => { drag.id = null }}><Icon n="grip" /></span>}
    <Thumb src={v.thumbnail} done={v.watched} />
    <div className="info">
      <b className="title">{v.title || <span className="muted">{v.url}</span>}</b>
      <span className="sub">{v.author && <span>{v.author}</span>}<span title={`${watchedView ? 'Watched' : 'Added'} ${new Date(date).toLocaleString()}`}>{watchedView ? 'Watched ' : ''}{relativeDate(date)}</span>{v.publishedAt ? <span title="Posted">Posted {formatDate(v.publishedAt)}</span> : null}</span>
      {(v.tags.length > 0 || v.toKeep || v.inProgress) && <span className="badges">{v.inProgress && <i className="badge play">Now Playing</i>}{v.toKeep && <i className="badge keep">To Keep</i>}{v.tags.map((t) => <i key={t} className="badge" onClick={(e) => { e.stopPropagation(); go({ t: 'tag', tag: t }) }}>#{t}</i>)}</span>}
    </div>
    <div className="hov" onClick={(e) => e.stopPropagation()}>
      <button className="tool" aria-label={v.watched ? 'Mark as unwatched' : 'Mark as watched'} title={v.watched ? 'Mark as unwatched' : 'Mark as watched'} onClick={() => setWatched(v, !v.watched)}><Icon n={v.watched ? 'unwatched' : 'watched'} /></button>
      <button className="tool" aria-label="More" title="More" onClick={(e) => m.below(e.currentTarget, items())}><Icon n="more" /></button>
    </div>
    {m.node}
  </div>
}

/** Channel videos are not in the library until you do something that needs them there. */
const save = (s: Subscription, x: SubVideo) => call('channel.save', s.id, x.videoId)
function subMenu(s: Subscription, x: SubVideo, below: SubVideo[], b: Browser[], open: (how: OpenHow) => void): Item[] {
  const saved = Object.values(useStore.getState().videos).find((v) => v.videoId === x.videoId)
  const via = (f: (v: Video) => void) => () => save(s, x).then(f, fail)
  return [
    ...(below.length ? [{ label: 'Mark All Below as Played', run: () => setPlayed(s, below.filter((y) => !y.played).map((y) => y.videoId), true) }, '-' as const] : []),
    { label: x.played ? 'Mark as Unplayed' : 'Mark as Played', run: () => setPlayed(s, [x.videoId], !x.played) },
    { label: saved?.toKeep ? 'Remove from To Keep' : 'Move to To Keep', run: via((v) => setToKeep(v, !v.toKeep)) },
    { label: saved?.inProgress ? 'Remove from Now Playing' : 'Move to Now Playing', run: via((v) => setNowPlaying(v, !v.inProgress)) }, '-',
    { label: 'Open In', sub: openInItems(b, open) },
    { label: 'Add to Collection', sub: [...Object.values(useStore.getState().collections).filter((c) => !c.sourceUrl).sort((a, c) => a.name.localeCompare(c.name)).map((c) => ({ label: c.name, on: !!saved && c.videoIds.includes(saved.id), run: via((v) => setInCollection(c, v.id, !c.videoIds.includes(v.id))) })), '-', { label: 'New Collection…', run: via((v) => useStore.setState({ dialog: { t: 'name', then: (c) => setInCollection(c, v.id, true) } })) }] }, '-',
    { label: 'Copy Link', run: () => call('copy', watchUrl(x.videoId)).then(() => toast('Link copied'), fail) },
  ]
}
function SubRow({ s, x, below, queue }: { s: Subscription; x: SubVideo; below: SubVideo[]; queue: Ref[] }) {
  const b = useBrowsers(), m = useMenu()
  const open = (how: OpenHow) => openItem({ k: 's', sub: s.id, vid: x.videoId }, how, queue)
  const items = () => subMenu(s, x, below, b, open)
  return <div className={`row ${x.played ? 'done' : ''}`} tabIndex={0} role="button" aria-label={x.title} onClick={() => open('default')} onKeyDown={(e) => { if (e.key === 'Enter') open('default') }} onContextMenu={(e) => { e.preventDefault(); m.open({ x: e.clientX, y: e.clientY }, items()) }}>
    <Thumb src={x.thumbnail} done={x.played} />
    <div className="info"><b className="title">{x.title}</b><span className="sub"><span title={new Date(x.publishedAt).toLocaleString()}>{relativeDate(x.publishedAt)}</span></span></div>
    <div className="hov" onClick={(e) => e.stopPropagation()}>
      <button className="tool" aria-label={x.played ? 'Mark as unplayed' : 'Mark as played'} title={x.played ? 'Mark as unplayed' : 'Mark as played'} onClick={() => setPlayed(s, [x.videoId], !x.played)}><Icon n={x.played ? 'unwatched' : 'watched'} /></button>
      <button className="tool" aria-label="More" title="More" onClick={(e) => m.below(e.currentTarget, items())}><Icon n="more" /></button>
    </div>
    {m.node}
  </div>
}

const SORTS: [SortMode, string][] = [['newest', 'Newest First'], ['oldest', 'Oldest First'], ['title', 'Title (A–Z)']]
function Toolbar({ d, v }: { d: NonNullable<ReturnType<typeof useViewData>>; v: View }) {
  const { prefs, search, collSort, subSort } = useStore(), [busy, setBusy] = useState(false)
  const sortItems = (): Item[] => d.kind === 'channel' ? SORTS.map(([k, l]) => ({ label: l, on: subSort === k, run: () => useStore.setState({ subSort: k }) }))
    : d.collection ? [{ label: d.collection.sourceUrl ? 'Playlist Order' : 'Manual Order', on: collSort === 'manual', run: () => useStore.setState({ collSort: 'manual' }) }, ...SORTS.map(([k, l]) => ({ label: l, on: collSort === k, run: () => useStore.setState({ collSort: k }) }))]
    : SORTS.map(([k, l]) => ({ label: l, on: prefs.sort === k, run: () => setPrefs({ sort: k }) }))
  const tog = (on: boolean, label: string, icon: string, run: () => void, hint: string) => <button className="tool" aria-pressed={on} aria-label={label} title={hint} onClick={run}><Icon n={icon} /></button>
  return <header className="bar">
    <div className="titles"><h1>{d.title}</h1><small>{d.kind === 'channel' ? `${d.count} unplayed` : `${d.count} ${d.count === 1 ? 'video' : 'videos'}`}</small></div>
    <span className="grow" />
    <label className="search"><Icon n="search" s={14} /><input id="search" placeholder="Search" value={search} aria-label="Search" onChange={(e) => useStore.setState({ search: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') { useStore.setState({ search: '' }); e.currentTarget.blur() } }} />{search && <button className="clear" aria-label="Clear search" onClick={() => useStore.setState({ search: '' })}><Icon n="x" s={11} /></button>}</label>
    <MenuButton label="Sort" items={sortItems}><Icon n="sort" /></MenuButton>
    {d.kind === 'channel' && <>
      <button className="tool" aria-label="Open channel on YouTube" title="Open channel on YouTube" onClick={() => call('url.open', `https://www.youtube.com/channel/${encodeURIComponent(d.sub.channelId)}`).catch(fail)}><Icon n="external" /></button>
      <button className="tool" aria-label="Refresh channel" title="Refresh channel (⌘R)" disabled={busy} onClick={() => { setBusy(true); refreshChannel(d.sub.id).finally(() => setBusy(false)) }}><span className={busy ? 'spin' : ''}><Icon n="refresh" /></span></button>
    </>}
    <span className="sep" />
    <div className="seg" role="group" aria-label="Open videos in">
      <button aria-pressed={prefs.openMode === 'browser'} aria-label="Open in browser" title="Open videos in your browser" onClick={() => setPrefs({ openMode: 'browser' })}><Icon n="globe" /></button>
      <button aria-pressed={prefs.openMode === 'player'} aria-label="Open in floating window" title="Open videos in the floating window" onClick={() => setPrefs({ openMode: 'player' })}><Icon n="pip" /></button>
    </div>
    {tog(prefs.autoplay, 'Autoplay next', 'next', () => setPrefs({ autoplay: !prefs.autoplay }), `Autoplay next video in the floating window: ${prefs.autoplay ? 'on' : 'off'}`)}
    {tog(prefs.showChrome, 'Comments and likes', 'comment', () => setPrefs({ showChrome: !prefs.showChrome }), `Show YouTube comments and likes in the floating window: ${prefs.showChrome ? 'on' : 'off'}`)}
    {tog(prefs.onTop, 'Keep player on top', 'pin', () => setPrefs({ onTop: !prefs.onTop }), prefs.onTop ? 'The floating window stays on top' : 'The floating window can go behind other windows')}
    <button className="tool" aria-label="Settings" title="Settings (⌘,)" onClick={() => useStore.setState({ settings: true })}><Icon n="gear" /></button>
  </header>
}

export function Main({ v }: { v: View }) {
  const d = useViewData(v), status = useStore((s) => s.status), search = useStore((s) => s.search), total = useStore((s) => Object.keys(s.videos).length)
  const [more, setMore] = useState(false), scroller = useRef<HTMLDivElement>(null)
  useEffect(() => { scroller.current?.scrollTo(0, 0) }, [JSON.stringify(v)])
  if (!d) return <div className="page" />
  const add = d.kind === 'videos' && !d.collection?.sourceUrl && !(v.t === 'status' && ['watched', 'toKeep', 'nowPlaying'].includes(v.s))
  let empty: React.ReactNode = null
  if (!d.shown.length) {
    if (search) empty = <div className="empty"><h3>No matches</h3><p>Nothing here matches “{search}”.</p></div>
    else if (d.kind === 'channel') empty = <div className="empty"><h3>No videos yet</h3><p>Refresh the channel to load its latest uploads.</p></div>
    else if (!total) empty = <div className="empty"><h3>Nothing saved yet</h3><p>Paste a link above to save it. Add #tags and ~collections as you go.</p>{status?.glaze && <button className="primary" onClick={() => call('glaze.import').then((m) => toast(m), fail)}>Import from the Glaze Watch Later app</button>}</div>
    else empty = <div className="empty"><h3>Nothing here</h3><p>{v.t === 'status' && v.s === 'toKeep' ? 'Double-click a video, or use its ⋯ menu, to keep it.' : v.t === 'status' && v.s === 'nowPlaying' ? 'Videos you leave partway through in the floating window show up here.' : v.t === 'collection' ? 'Add videos with their ⋯ menu, or type ~name after a link.' : 'All caught up.'}</p></div>
  }
  return <div className="page">
    <Toolbar d={d} v={v} />
    {add && <AddBar into={d.kind === 'videos' && d.collection ? d.collection.id : undefined} tag={v.t === 'tag' ? v.tag : undefined} />}
    <div className="scroll list" ref={scroller}>
      {empty}
      {d.kind === 'videos' ? d.groups.map((g, i) => <section key={g.label + i}>{g.label && <h4 className="ghead">{g.label}</h4>}{g.items.map((x) => <VideoRow key={x.id} v={x} queue={d.queue} collection={d.collection} canDrag={d.canDrag} watchedView={d.watchedView} />)}</section>)
        : d.groups.map((g, i) => <section key={g.label + i}><h4 className="ghead">{g.label}</h4>{g.items.map((x) => { const at = d.shown.indexOf(x); return <SubRow key={x.videoId} s={d.sub} x={x} below={at < d.shown.length - 1 ? d.shown.slice(at + 1) : []} queue={d.queue} /> })}</section>)}
      {d.kind === 'channel' && d.sub.nextPageToken && !search && <div className="more"><button disabled={more} onClick={() => { setMore(true); call('channel.more', d.sub.id).then((n) => { if (!n) toast('No older videos') }, fail).finally(() => setMore(false)) }}>{more ? 'Loading…' : 'Load More'}</button></div>}
    </div>
  </div>
}

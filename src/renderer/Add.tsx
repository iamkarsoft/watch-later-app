import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { allTags, cleanTag, duplicateMessage, tokenAt } from '../shared/library.ts'
import type { Collection } from '../shared/types.ts'
import { call, createCollection, fail, patchVideo, renameCollection, setInCollection, toast, useStore } from './store.ts'
import { Icon, Modal, Suggest } from './ui.tsx'

/** Suggestions for the #tag or ~collection word being typed. */
function useSuggest(value: string, cursor: number, exclude: string[] = []) {
  const videos = useStore((s) => s.videos), collections = useStore((s) => s.collections)
  const tok = tokenAt(value, cursor)
  if (!tok) return { tok, items: [] as string[] }
  const pool = tok.kind === '#' ? allTags(Object.values(videos)).map((t) => t.tag) : Object.values(collections).filter((c) => !c.sourceUrl).map((c) => c.name.replace(/\s+/g, '-'))
  return { tok, items: pool.filter((x) => x.toLowerCase().startsWith(tok.query) && !exclude.includes(x) && x.toLowerCase() !== tok.query).slice(0, 6) }
}

/** `panel` is the menu bar version: it takes a copied link when it opens and closes after saving. */
export function AddBar({ into, tag, panel }: { into?: string; tag?: string; panel?: boolean }) {
  const [text, setText] = useState(''), [cursor, setCursor] = useState(0), [busy, setBusy] = useState(false), [hi, setHi] = useState(0), [hide, setHide] = useState(false)
  const ref = useRef<HTMLInputElement>(null), caret = useRef<number | null>(null), filled = useRef(''), s = useSuggest(text, cursor), shown = hide ? [] : s.items
  // Puts the caret after a picked suggestion as soon as the new text is in place.
  useEffect(() => {
    if (!panel) return
    // A link filled in earlier and left as it was gives way to the newly copied one.
    const fill = (e: Event) => {
      const t = (e as CustomEvent<string>).detail, now = ref.current?.value ?? ''
      if (t && (!now || now === filled.current)) { filled.current = t; caret.current = t.length; setText(t); setCursor(t.length) }
      ref.current?.focus()
    }
    addEventListener('wl-prefill', fill)
    return () => removeEventListener('wl-prefill', fill)
  }, [panel])
  useLayoutEffect(() => { if (caret.current !== null) { ref.current?.setSelectionRange(caret.current, caret.current); caret.current = null } }, [text])
  const pick = (x: string) => {
    if (!s.tok) return
    const next = text.slice(0, s.tok.start) + s.tok.kind + x + ' ' + text.slice(s.tok.end).replace(/^\s+/, ''), c = s.tok.start + x.length + 2
    caret.current = c; setText(next); setCursor(c); setHi(0)
  }
  async function submit() {
    if (!text.trim() || busy) return
    setBusy(true)
    try {
      const r = await call('add', tag ? `${text} #${tag}` : text, into)
      if (r.status === 'invalid') return toast('That doesn’t look like a link', { bad: true })
      setText('')
      if (r.status === 'duplicate') toast(duplicateMessage(r))
      else if (r.status === 'added') toast(`Saved “${r.video.title}”`)
      else if (panel) { call('app.show', r.video.id).catch(fail); return }
      else { toast('Saved. Add a title.'); useStore.setState({ dialog: { t: 'edit', id: r.video.id } }) }
      if (panel) setTimeout(() => { if (!ref.current?.value) call('panel.close').catch(() => {}) }, 1400)
    } catch (e) { fail(e) } finally { setBusy(false) }
  }
  return <form className="add" onSubmit={(e) => { e.preventDefault(); submit() }}>
    <div className="addrow"><Icon n="link" s={15} />
      <input ref={ref} aria-label="Add a link" autoFocus={panel} placeholder={panel ? 'Link  #tag  ~collection' : `Paste a link to save it${into ? ' here' : ''}   #tag  ~collection`} value={text} disabled={busy} spellCheck={false}
        onChange={(e) => { setText(e.target.value); setCursor(e.target.selectionStart ?? 0); setHi(0); setHide(false) }}
        onSelect={(e) => setCursor(e.currentTarget.selectionStart ?? 0)}
        onKeyDown={(e) => {
          if (shown.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length) }
          else if (shown.length && (e.key === 'Tab' || e.key === 'Enter')) { e.preventDefault(); pick(shown[hi]) }
          else if (e.key === 'Escape') { e.stopPropagation(); if (shown.length) setHide(true); else if (panel) call('panel.close').catch(() => {}); else { setText(''); e.currentTarget.blur() } }
        }} />
      {busy ? <span className="spin"><Icon n="refresh" s={14} /></span> : <button type="submit" className="primary" disabled={!text.trim()}><Icon n="plus" s={13} />Add</button>}
    </div>
    <Suggest items={shown} active={hi} onPick={pick} />
  </form>
}

function TagInput({ tags, onChange }: { tags: string[]; onChange(t: string[]): void }) {
  const [text, setText] = useState(''), [hi, setHi] = useState(0)
  const s = useSuggest('#' + text, text.length + 1, tags), items = text ? s.items : []
  const addTag = (t: string) => { const c = cleanTag(t); if (c && !tags.includes(c)) onChange([...tags, c]); setText(''); setHi(0) }
  return <div className="tagbox">
    <div className="tags">{tags.map((t) => <span key={t} className="chip">#{t}<button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}><Icon n="x" s={10} /></button></span>)}
      <input aria-label="Add tag" placeholder={tags.length ? '' : 'Add tags'} value={text} onChange={(e) => { setText(e.target.value.replace(/^#/, '')); setHi(0) }}
        onKeyDown={(e) => {
          if (items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length) }
          else if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && text)) { e.preventDefault(); addTag(items.length ? items[hi] : text) }
          else if (e.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1))
        }} onBlur={() => { if (text.trim()) addTag(text) }} />
    </div>
    <Suggest items={items} active={hi} onPick={addTag} />
  </div>
}

export function EditDialog({ id }: { id: string }) {
  const v = useStore((s) => s.videos[id]), collections = useStore((s) => s.collections)
  const [title, setTitle] = useState(v?.title ?? ''), [tags, setTags] = useState(v?.tags ?? [])
  const close = () => useStore.setState({ dialog: null })
  if (!v) return null
  const save = () => { if (title.trim() !== v.title || tags.join() !== v.tags.join()) patchVideo(v, { title: title.trim(), tags }); close() }
  const cols = Object.values(collections).filter((c) => !c.sourceUrl).sort((a, b) => a.name.localeCompare(b.name))
  return <Modal title="Edit Video" onClose={close}><form className="form" onSubmit={(e) => { e.preventDefault(); save() }}>
    <label>Title<input autoFocus value={title} placeholder="Give it a title" onChange={(e) => setTitle(e.target.value)} /></label>
    <label>Link<input value={v.url} readOnly className="muted" onFocus={(e) => e.target.select()} /></label>
    <div className="field"><span>Tags</span><TagInput tags={tags} onChange={setTags} /></div>
    <div className="field"><span>Collections</span><div className="checks">{cols.map((c) => <label key={c.id} className="inline"><input type="checkbox" checked={c.videoIds.includes(v.id)} onChange={(e) => setInCollection(c, v.id, e.target.checked)} />{c.name}</label>)}
      <button type="button" className="link" onClick={() => useStore.setState({ dialog: { t: 'name', then: (c) => { setInCollection(c, v.id, true); useStore.setState({ dialog: { t: 'edit', id: v.id } }) } } })}>New collection…</button></div></div>
    <div className="actions"><button type="button" onClick={close}>Cancel</button><button type="submit" className="primary">Save</button></div>
  </form></Modal>
}

export function NameDialog({ id, then }: { id?: string; then?: (c: Collection) => void }) {
  const c = useStore((s) => (id ? s.collections[id] : undefined)), [name, setName] = useState(c?.name ?? '')
  const close = () => useStore.setState({ dialog: null })
  const save = () => {
    const n = name.trim()
    if (!n) return
    close()
    if (c) renameCollection(c, n)
    else { const made = createCollection(n); then?.(made); if (!then) useStore.setState({ view: { t: 'collection', id: made.id } }) }
  }
  return <Modal title={c ? (c.sourceUrl ? 'Rename Playlist' : 'Rename Collection') : 'New Collection'} onClose={close}><form className="form" onSubmit={(e) => { e.preventDefault(); save() }}>
    <label>Name<input autoFocus value={name} placeholder="A course, a topic, a mood…" onChange={(e) => setName(e.target.value)} /></label>
    <div className="actions"><button type="button" onClick={close}>Cancel</button><button type="submit" className="primary" disabled={!name.trim()}>{c ? 'Rename' : 'Create'}</button></div>
  </form></Modal>
}

/** Add a YouTube playlist or follow a channel; both need a YouTube Data API key. */
export function UrlDialog({ kind }: { kind: 'playlist' | 'channel' }) {
  const hasKey = useStore((s) => s.status?.yt.hasApiKey), [url, setUrl] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const close = () => useStore.setState({ dialog: null })
  async function save() {
    setBusy(true); setError('')
    try {
      if (kind === 'playlist') { const { collection: c, existed } = await call('playlist.add', url); close(); useStore.setState({ view: { t: 'collection', id: c.id }, collSort: 'manual' }); toast(existed ? `Playlist already added: “${c.name}”` : `Added “${c.name}” with ${c.videoIds.length} videos`) }
      else { const s = await call('channel.add', url); close(); useStore.setState({ view: { t: 'channel', id: s.id } }); toast(`Following ${s.name}`) }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const p = kind === 'playlist'
  return <Modal title={p ? 'Add Playlist' : 'Follow Channel'} onClose={close}><form className="form" onSubmit={(e) => { e.preventDefault(); if (url.trim()) save() }}>
    <p className="muted">{p ? 'Paste a YouTube playlist link. Its videos are saved in order, as a playlist in the sidebar.' : 'Paste a YouTube channel link, like youtube.com/@name. Its latest uploads show in the sidebar; they join your library only when you save one.'}</p>
    {!hasKey && <p className="warn">This needs a YouTube Data API key. <button type="button" className="link" onClick={() => useStore.setState({ dialog: null, settings: true })}>Add one in Settings</button></p>}
    <label>{p ? 'Playlist link' : 'Channel link'}<input autoFocus value={url} disabled={!hasKey || busy} placeholder={p ? 'https://www.youtube.com/playlist?list=…' : 'https://www.youtube.com/@channel'} onChange={(e) => setUrl(e.target.value)} /></label>
    {error && <p className="warn">{error}</p>}
    <div className="actions"><button type="button" onClick={close}>Cancel</button><button type="submit" className="primary" disabled={!hasKey || busy || !url.trim()}>{busy ? 'Loading…' : p ? 'Add Playlist' : 'Follow'}</button></div>
  </form></Modal>
}

import { useEffect, useMemo } from 'react'
import { relativeDate } from '../shared/library.ts'
import { AddBar } from './Add.tsx'
import { openItem } from './List.tsx'
import { boot, call, fail, menuHandlers, useStore } from './store.ts'
import { Icon, Toast } from './ui.tsx'

/** The menu bar panel: save a link the way the Raycast command does, and see what was saved last. */
export function Panel() {
  const ready = useStore((s) => s.ready), videos = useStore((s) => s.videos)
  useEffect(() => {
    document.documentElement.classList.add('panelwin')
    // Each time it opens: take a copied link if the field is empty.
    menuHandlers.panel = () => call('panel.clip').then((t) => dispatchEvent(new CustomEvent('wl-prefill', { detail: t })), () => dispatchEvent(new CustomEvent('wl-prefill', { detail: '' })))
    boot()
  }, [])
  const recent = useMemo(() => Object.values(videos).sort((a, b) => b.addedAt - a.addedAt).slice(0, 4), [videos])
  if (!ready) return null
  return <div className="panel" onKeyDown={(e) => { if (e.key === 'Escape') call('panel.close').catch(() => {}) }}>
    <header><b>Save to Watch Later</b><span className="grow" /><button className="tool" aria-label="Open Watch Later" title="Open Watch Later" onClick={() => call('app.show').catch(fail)}><Icon n="external" /></button></header>
    <AddBar panel />
    <p className="phint">#tag adds a tag. ~name files it into a collection, made if new.</p>
    {recent.length > 0 && <><h4>Recently saved</h4><div className="precent">{recent.map((v) => <button key={v.id} className={v.watched ? 'done' : ''} title={v.url} onClick={() => { openItem({ k: 'v', id: v.id }, 'default', []); call('panel.close').catch(() => {}) }}>
      {v.thumbnail ? <img src={v.thumbnail} alt="" referrerPolicy="no-referrer" /> : <span className="noimg"><Icon n="all" s={14} /></span>}<span>{v.title || v.url}</span><small>{relativeDate(v.addedAt)}</small></button>)}</div></>}
    <Toast />
  </div>
}

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { undo, useStore } from './store.ts'

const P: Record<string, string> = {
  all: 'M2.5 4.5h11v8h-11zM6.8 6.6l3 1.9-3 1.9z', unwatched: 'M8 13.5A5.5 5.5 0 108 2.5a5.5 5.5 0 000 11z', watched: 'M8 13.5A5.5 5.5 0 108 2.5a5.5 5.5 0 000 11zM5.6 8.1l1.7 1.7 3.2-3.5',
  keep: 'M4.5 2.5h7v11L8 10.8l-3.5 2.7z', playing: 'M3 10.5v-5M6 12.5v-9M9 11V5M12 9.5v-3', folder: 'M2.5 4.5h4l1.2 1.4h5.8v6.6h-11z', playlist: 'M2.5 4h8M2.5 7.5h8M2.5 11h4.5M10 9.5l3.5 2-3.5 2z',
  tag: 'M2.8 2.8h5l5.4 5.4-5 5-5.4-5.4zM5.5 5.5h.01', channel: 'M2.5 4.5h11v7h-11zM6 13.5h4M7 7l2.5 1.5L7 10z', plus: 'M8 3v10M3 8h10', search: 'M7 11.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9zM10.4 10.4l3.1 3.1',
  sort: 'M4.5 3v10M2.5 11l2 2 2-2M11.5 13V3M9.5 5l2-2 2 2', refresh: 'M13 8a5 5 0 11-1.5-3.6M13 2.5v2.8h-2.8', more: 'M4 8h.01M8 8h.01M12 8h.01', gear: 'M8 10.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4zM8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6L5 5M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4',
  globe: 'M8 13.5A5.5 5.5 0 108 2.5a5.5 5.5 0 000 11zM2.5 8h11M8 2.5c1.6 1.6 2.3 3.4 2.3 5.5S9.6 11.9 8 13.5C6.4 11.9 5.7 10.1 5.7 8S6.4 4.1 8 2.5', pip: 'M2.5 3.5h11v9h-11zM8.5 8h3.5v3h-3.5z', next: 'M3.5 3.5l6 4.5-6 4.5zM12 3.5v9',
  comment: 'M3 3.5h10v7H7l-3 2.5v-2.5H3z', pin: 'M6 2.5h4l-.5 4 2 2.3H4.5l2-2.3zM8 8.8v4.7', sync: 'M13 6.5A5 5 0 004 4.3M3 9.5a5 5 0 009 2.2M13 2.8v3.7H9.3M3 13.2V9.5h3.7', trash: 'M3 4.5h10M6.3 4.5V2.8h3.4v1.7M4.3 4.5l.6 8.7h6.2l.6-8.7',
  link: 'M7 9a3 3 0 004.2 0l1.8-1.8a3 3 0 00-4.2-4.2L8 3.8M9 7a3 3 0 00-4.2 0L3 8.8A3 3 0 007.2 13l.8-.8', x: 'M4 4l8 8M12 4l-8 8', grip: 'M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01', check: 'M3 8.3l3.2 3.2L13 4.5',
  external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4', github: 'M6 13c-3 .9-3-1.6-4.2-1.9M10 14.5v-2.4c0-.7-.1-1.2-.5-1.6 1.9-.2 3.8-.9 3.8-4.1 0-.9-.3-1.7-.9-2.3.1-.3.4-1.2-.1-2.3 0 0-.7-.2-2.3.9a8 8 0 00-4.2 0C4.2 1.6 3.5 1.8 3.5 1.8c-.5 1.1-.2 2-.1 2.3-.6.6-.9 1.4-.9 2.3 0 3.2 1.9 3.9 3.8 4.1-.4.4-.5.9-.5 1.6v2.4',
  edit: 'M10.5 2.8l2.7 2.7L6 12.7l-3.3.6.6-3.3z', copy: 'M5.5 5.5h7.5v8H5.5zM3 10.5v-8h7.5', play: 'M5 3.2l7.5 4.8L5 12.8z', down: 'M4 6l4 4 4-4',
}
export const Icon = ({ n, s = 16 }: { n: string; s?: number }) => <svg className="icon" width={s} height={s} viewBox="0 0 16 16" fill={n === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={['more', 'grip'].includes(n) ? 2.2 : 1.35} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={P[n]} /></svg>

export type Item = { label: string; run?(): void; danger?: boolean; on?: boolean; sub?: Item[]; disabled?: boolean } | '-'
export function Menu({ at, items, onClose, level = 0 }: { at: { x: number; y: number; left?: number }; items: Item[]; onClose(): void; level?: number }) {
  const ref = useRef<HTMLDivElement>(null), [pos, setPos] = useState({ x: at.x, y: at.y }), [open, setOpen] = useState<{ i: number; at: { x: number; y: number; left: number } } | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect()
    // Submenus that would run off the right edge open to the left of their parent instead.
    const x = at.x + r.width > innerWidth - 8 && at.left !== undefined ? at.left - r.width : at.x
    setPos({ x: Math.max(6, Math.min(x, innerWidth - r.width - 8)), y: Math.max(6, Math.min(at.y, innerHeight - r.height - 8)) })
    if (!level) ref.current!.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [])
  useEffect(() => {
    if (level) return
    const f = (e: Event) => { if (!(e.target as Element).closest?.('.menu')) close.current() }
    addEventListener('mousedown', f, true); addEventListener('blur', close.current)
    return () => { removeEventListener('mousedown', f, true); removeEventListener('blur', close.current) }
  }, [])
  const openSub = (i: number, el: HTMLElement, focus = false) => {
    const r = el.getBoundingClientRect()
    setOpen({ i, at: { x: r.right + 2, y: r.top - 5, left: r.left - 2 } })
    if (focus) setTimeout(() => document.querySelector<HTMLButtonElement>(`.menu[data-level="${level + 1}"] button:not(:disabled)`)?.focus(), 20)
  }
  // Menus sit inside rows in React's tree, so their clicks must not reach the row and open the video.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  return <div ref={ref} className="menu" role="menu" data-level={level} style={{ left: pos.x, top: pos.y }} onClick={stop} onDoubleClick={stop} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }} onMouseDown={stop} onDragOver={stop} onDrop={stop} onKeyDown={(e) => {
    e.stopPropagation()
    const b = [...ref.current!.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)')], i = b.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape') { e.preventDefault(); onClose() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); b[(i + 1) % b.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); b[(i - 1 + b.length) % b.length]?.focus() }
    else if (e.key === 'ArrowRight' && i >= 0 && b[i].dataset.sub) { e.preventDefault(); openSub(Number(b[i].dataset.sub), b[i], true) }
    else if (e.key === 'ArrowLeft' && level) { e.preventDefault(); onClose() }
  }}>{items.map((x, i) => x === '-' ? <hr key={i} /> : x.sub
    ? <button role="menuitem" aria-haspopup="menu" key={i} data-sub={i} disabled={x.disabled || !x.sub.length} className={open?.i === i ? 'open' : ''} onMouseEnter={(e) => openSub(i, e.currentTarget)} onClick={(e) => openSub(i, e.currentTarget, true)}><span>{x.label}</span><span className="chev">›</span></button>
    : <button role={x.on === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={x.on} key={i} disabled={x.disabled} className={x.danger ? 'bad' : ''} onMouseEnter={() => setOpen(null)} onClick={() => { close.current(); x.run?.() }}><span className="tick">{x.on && <Icon n="check" s={12} />}</span><span>{x.label}</span></button>)}
    {open && items[open.i] !== '-' && <Menu at={open.at} level={level + 1} items={(items[open.i] as { sub: Item[] }).sub.map((s) => (s === '-' ? s : { ...s, run: s.run && (() => { close.current(); s.run!() }) }))} onClose={() => { setOpen(null); ref.current?.querySelector<HTMLButtonElement>(`button[data-sub="${open.i}"]`)?.focus() }} />}
  </div>
}
export function useMenu() {
  const [m, setM] = useState<{ at: { x: number; y: number }; items: Item[] } | null>(null)
  return {
    open: (at: { x: number; y: number }, items: Item[]) => setM({ at, items }),
    below: (el: Element, items: Item[]) => { const r = el.getBoundingClientRect(); setM({ at: { x: r.left, y: r.bottom + 4 }, items }) },
    node: m && <Menu at={m.at} items={m.items} onClose={() => setM(null)} />,
  }
}
export function MenuButton({ items, children, label, className = 'tool', pressed }: { items: () => Item[]; children: ReactNode; label: string; className?: string; pressed?: boolean }) {
  const m = useMenu()
  return <><button className={className} aria-label={label} title={label} aria-pressed={pressed} aria-haspopup="menu" onClick={(e) => m.below(e.currentTarget, items())}>{children}</button>{m.node}</>
}

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose(): void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null), close = useRef(onClose)
  close.current = onClose
  useEffect(() => { const p = document.activeElement as HTMLElement | null; if (!ref.current?.contains(document.activeElement)) (ref.current?.querySelector<HTMLElement>('[autofocus], input, textarea') ?? ref.current)?.focus(); return () => p?.focus?.() }, [])
  useEffect(() => {
    // When the focused control has just gone away, focus falls to the body and the dialog never sees Escape.
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && document.activeElement === document.body && [...document.querySelectorAll('.modal')].at(-1) === ref.current) { e.stopPropagation(); close.current() } }
    addEventListener('keydown', k, true)
    return () => removeEventListener('keydown', k, true)
  }, [])
  return <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}><div className={`modal ${wide ? 'wide' : ''}`} ref={ref} tabIndex={-1} role="dialog" aria-modal aria-label={title} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape' && !document.querySelector('.menu')) onClose() }}><h2>{title}</h2>{children}</div></div>
}
export function Ask() {
  const a = useStore((s) => s.ask)
  return a && <Modal title={a.title} onClose={() => a.done(false)}><p className="muted">{a.body}</p><div className="actions"><button autoFocus onClick={() => a.done(false)}>Cancel</button><button className={a.danger ? 'danger' : 'primary'} onClick={() => a.done(true)}>{a.confirm}</button></div></Modal>
}
export function Toast() {
  const t = useStore((s) => s.toast)
  useEffect(() => { if (!t) return; const h = setTimeout(() => useStore.setState({ toast: null }), t.bad ? 8000 : 4000); return () => clearTimeout(h) }, [t])
  return t && <div className={`toast ${t.bad ? 'bad' : ''}`} role="status"><span>{t.text}</span>{t.undo && <button onClick={undo}>Undo</button>}</div>
}

/** Suggestions shown under a text field; the field keeps focus while one is picked. */
export function Suggest({ items, active, onPick }: { items: string[]; active: number; onPick(s: string): void }) {
  if (!items.length) return null
  return <div className="suggest" role="listbox">{items.map((s, i) => <button key={s} role="option" aria-selected={i === active} className={i === active ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); onPick(s) }}>{s}</button>)}</div>
}


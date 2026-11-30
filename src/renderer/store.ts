import { create } from 'zustand'
import { newCollection } from '../shared/library.ts'
import { DEFAULT_PREFS, type Collection, type CollectionSort, type Library, type Op, type Prefs, type Push, type Rpc, type SortMode, type Status, type Subscription, type Video } from '../shared/types.ts'

declare global { interface Window { wl: { call(m: string, a: unknown[]): Promise<{ ok: true; value: any } | { ok: false; error: string }>; onPush(fn: (e: Push) => void): () => void } } }
export async function call<K extends keyof Rpc>(m: K, ...a: Parameters<Rpc[K]>): Promise<Awaited<ReturnType<Rpc[K]>>> {
  const r = await window.wl.call(m, a)
  if (!r.ok) throw new Error(r.error)
  return r.value
}

export type StatusView = 'all' | 'unwatched' | 'watched' | 'toKeep' | 'nowPlaying'
export type View = { t: 'status'; s: StatusView } | { t: 'collection'; id: string } | { t: 'tag'; tag: string } | { t: 'channel'; id: string }
export type Dialog = { t: 'edit'; id: string } | { t: 'name'; id?: string; then?: (c: Collection) => void } | { t: 'playlist' } | { t: 'channel' }
interface State {
  ready: boolean
  videos: Record<string, Video>; collections: Record<string, Collection>; subs: Record<string, Subscription>
  prefs: Prefs; status: Status | null
  view: View; search: string; collSort: CollectionSort; subSort: SortMode
  dialog: Dialog | null; settings: boolean
  toast: { text: string; n: number; bad?: boolean; undo?: boolean } | null
  ask: { title: string; body: string; confirm: string; danger: boolean; done(ok: boolean): void } | null
}
export const useStore = create<State>(() => ({ ready: false, videos: {}, collections: {}, subs: {}, prefs: DEFAULT_PREFS, status: null, view: { t: 'status', s: 'all' }, search: '', collSort: 'manual', subSort: 'newest', dialog: null, settings: false, toast: null, ask: null }))
const { setState: set, getState: get } = useStore

let tn = 0
export const toast = (text: string, o: { bad?: boolean; undo?: boolean } = {}) => set({ toast: { text, n: ++tn, ...o } })
export const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e), { bad: true })
export const ask = (title: string, body: string, confirm: string, danger = true) => new Promise<boolean>((res) => set({ ask: { title, body, confirm, danger, done: (ok) => { set({ ask: null }); res(ok) } } }))

const KEY = { video: 'videos', collection: 'collections', subscription: 'subs' } as const
const index = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]))
function setLib(lib: Library) { set({ videos: index(lib.videos), collections: index(lib.collections), subs: index(lib.subscriptions) }) }
function local(ops: Op[]) {
  set((s) => {
    const next: Partial<State> = {}
    for (const op of ops) {
      const k = KEY[op.kind], m: Record<string, any> = { ...((next as any)[k] ?? s[k]) }
      for (const d of op.put ?? []) m[d.id] = d
      for (const id of op.del ?? []) delete m[id]
      ;(next as any)[k] = m
    }
    return next
  })
}
/** Ops that put back what these ops touch. Restored items count as edited now, so a sync does not delete them again. */
function inverse(ops: Op[]): Op[] {
  const s = get() as any, now = Date.now(), seen = new Set<string>()
  return ops.map((op) => {
    const put: any[] = [], del: string[] = []
    for (const id of [...(op.put ?? []).map((x) => x.id), ...(op.del ?? [])]) {
      if (seen.has(op.kind + id)) continue
      seen.add(op.kind + id)
      const was = s[KEY[op.kind]][id]
      if (was) put.push(op.kind === 'subscription' ? was : { ...was, updatedAt: now }); else del.push(id)
    }
    return { kind: op.kind, put, del } as Op
  })
}
let undoOps: { label: string; ops: Op[] } | null = null
async function send(ops: Op[]) { try { await call('apply', ops) } catch (e) { fail(e); await reload() } }
export function mutate(label: string, ops: Op[], o: { toast?: boolean } = {}) {
  ops = ops.filter((op) => op.put?.length || op.del?.length)
  if (!ops.length) return
  undoOps = { label, ops: inverse(ops) }
  local(ops)
  if (o.toast) toast(label, { undo: true })
  return send(ops)
}
export function undo() { const u = undoOps; undoOps = null; if (!u) return; local(u.ops); send(u.ops); toast(`Undid: ${u.label}`) }
export async function reload() { const r = await call('load'); setLib(r.lib); set({ prefs: r.prefs, status: r.status, ready: true }) }
export const menuHandlers: Record<string, () => void> = {}
export const editHandlers: { open?: (id: string) => void } = {}
export function boot() {
  window.wl.onPush((e) => {
    if (e.t === 'ops') local(e.ops)
    else if (e.t === 'lib') setLib(e.lib)
    else if (e.t === 'prefs') set({ prefs: e.prefs })
    else if (e.t === 'status') set({ status: e.status })
    else if (e.t === 'toast') toast(e.text, { bad: e.bad })
    else if (e.t === 'edit') set({ dialog: { t: 'edit', id: e.id } })
    else if (e.t === 'panel') menuHandlers.panel?.()
    else if (e.t === 'menu') { if (e.a.startsWith('go:')) go({ t: 'status', s: e.a.slice(3) as StatusView }); else menuHandlers[e.a]?.() }
  })
  return reload().catch(fail)
}
export const go = (view: View) => set({ view, search: '', collSort: view.t === 'collection' ? 'manual' : get().collSort })
export const setPrefs = (p: Partial<Prefs>) => { set((s) => ({ prefs: { ...s.prefs, ...p } })); call('prefs.set', p).catch(fail) }

// ── Edits ─────────────────────────────────────────────────────────────────
const now = () => Date.now()
const cur = (v: Video) => get().videos[v.id] ?? v
export const patchVideo = (v: Video, x: Partial<Video>, label = 'Edit video', o: { toast?: boolean } = {}) => mutate(label, [{ kind: 'video', put: [{ ...cur(v), ...x, updatedAt: now() }] }], o)
export const setWatched = (v: Video, watched: boolean) => patchVideo(v, { watched, watchedAt: watched ? now() : null, ...(watched ? { inProgress: false } : {}) }, watched ? 'Marked as watched' : 'Marked as unwatched')
export const setToKeep = (v: Video, toKeep: boolean) => patchVideo(v, { toKeep }, toKeep ? 'Moved to To Keep' : 'Removed from To Keep', { toast: true })
export const setNowPlaying = (v: Video, inProgress: boolean) => patchVideo(v, { inProgress }, inProgress ? 'Moved to Now Playing' : 'Removed from Now Playing', { toast: true })
function dropFromCollections(ids: Set<string>): Op {
  return { kind: 'collection', put: Object.values(get().collections).filter((c) => c.videoIds.some((id) => ids.has(id))).map((c) => ({ ...c, videoIds: c.videoIds.filter((id) => !ids.has(id)), updatedAt: now() })) }
}
export function deleteVideos(vs: Video[], label: string) {
  const ids = new Set(vs.map((v) => v.id))
  return mutate(label, [{ kind: 'video', del: [...ids] }, dropFromCollections(ids)], { toast: true })
}
export async function deleteWatched() {
  const vs = Object.values(get().videos).filter((v) => v.watched && !v.toKeep)
  if (!vs.length) return
  if (await ask(`Delete ${vs.length} watched ${vs.length === 1 ? 'video' : 'videos'}?`, 'Videos in To Keep stay. You can undo this.', 'Delete')) deleteVideos(vs, `Deleted ${vs.length} watched ${vs.length === 1 ? 'video' : 'videos'}`)
}
export function setInCollection(c: Collection, videoId: string, on: boolean) {
  const x = get().collections[c.id] ?? c
  if (x.videoIds.includes(videoId) === on) return
  mutate(on ? `Added to ${x.name}` : `Removed from ${x.name}`, [{ kind: 'collection', put: [{ ...x, updatedAt: now(), videoIds: on ? [...x.videoIds, videoId] : x.videoIds.filter((id) => id !== videoId) }] }], { toast: !on })
}
export function createCollection(name: string, first?: string): Collection {
  const c = { ...newCollection(name), videoIds: first ? [first] : [] }
  mutate('New collection', [{ kind: 'collection', put: [c] }])
  return c
}
export const renameCollection = (c: Collection, name: string) => mutate('Rename', [{ kind: 'collection', put: [{ ...(get().collections[c.id] ?? c), name: name.trim(), updatedAt: now() }] }])
export const reorder = (c: Collection, videoIds: string[]) => mutate('Reorder', [{ kind: 'collection', put: [{ ...(get().collections[c.id] ?? c), videoIds, updatedAt: now() }] }])
export async function deleteCollection(c: Collection) {
  const kind = c.sourceUrl ? 'playlist' : 'collection'
  if (!(await ask(`Delete “${c.name}”?`, `The ${kind} goes; its videos stay in your library. You can undo this.`, `Delete ${kind[0].toUpperCase() + kind.slice(1)}`))) return
  const v = get().view
  if (v.t === 'collection' && v.id === c.id) go({ t: 'status', s: 'all' })
  mutate(`Deleted ${c.name}`, [{ kind: 'collection', del: [c.id] }], { toast: true })
}
export async function unfollow(s: Subscription) {
  if (!(await ask(`Unfollow ${s.name}?`, 'Its videos leave the sidebar. Videos you saved from it stay in your library.', 'Unfollow'))) return
  const v = get().view
  if (v.t === 'channel' && v.id === s.id) go({ t: 'status', s: 'all' })
  mutate(`Unfollowed ${s.name}`, [{ kind: 'subscription', del: [s.id] }], { toast: true })
}
export function setPlayed(s: Subscription, ids: string[], played: boolean) {
  const x = get().subs[s.id] ?? s, set = new Set(ids), t = now()
  mutate(played ? 'Marked as played' : 'Marked as unplayed', [{ kind: 'subscription', put: [{ ...x, updatedAt: t, videos: x.videos.map((v) => (set.has(v.videoId) && v.played !== played ? { ...v, played, playedAt: played ? t : null } : v)) }] }], { toast: ids.length > 1 })
}
export const refreshChannel = (id: string) => call('channel.refresh', id).then((n) => toast(n ? `${n} new ${n === 1 ? 'video' : 'videos'}` : 'No new videos'), fail)

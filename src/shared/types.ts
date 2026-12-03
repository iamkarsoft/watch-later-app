export interface Video {
  id: string; url: string
  /** YouTube video id when the link is a YouTube video. */
  videoId: string | null
  title: string; author: string | null; thumbnail: string | null
  tags: string[]
  addedAt: number
  /** Last edit. Drives last-edit-wins when two Macs merge. */
  updatedAt: number
  watched: boolean; watchedAt: number | null
  /** Kept after Delete Watched. */
  toKeep: boolean
  /** Started but not finished: shows under Now Playing. */
  inProgress: boolean
  /** When it was posted. `undefined` means not looked up yet, `null` means the source has no date. */
  publishedAt?: number | null
}
export interface Collection {
  id: string; name: string; createdAt: number; updatedAt: number
  /** Members in watch order. */
  videoIds: string[]
  /** Set when imported from a YouTube playlist. */
  sourceUrl?: string
}
export interface SubVideo { videoId: string; title: string; thumbnail: string | null; publishedAt: number; played: boolean; playedAt: number | null }
export interface Subscription {
  id: string; channelId: string; name: string; thumbnail: string | null; uploadsPlaylistId: string
  /** Cached uploads, newest first. */
  videos: SubVideo[]
  nextPageToken: string | null; lastFetchedAt: number | null; createdAt: number; updatedAt: number
}
export interface Tombstone { id: string; deletedAt: number }
export interface Library { videos: Video[]; collections: Collection[]; subscriptions: Subscription[] }

export interface Kinds { video: Video; collection: Collection; subscription: Subscription }
export type Kind = keyof Kinds
export const KINDS: Kind[] = ['video', 'collection', 'subscription']
export type Op = { [K in Kind]: { kind: K; put?: Kinds[K][]; del?: string[] } }[Kind]

export type SortMode = 'newest' | 'oldest' | 'title'
export type CollectionSort = 'manual' | SortMode
export type OpenMode = 'browser' | 'player'
export interface Prefs {
  theme: 'system' | 'light' | 'dark'
  /** Show the Watch Later icon in the menu bar. */
  menuBar: boolean
  /** App bundle path, or '' for the system default. */
  browser: string
  openMode: OpenMode
  speed: number
  autoplay: boolean
  /** Show YouTube's comments, likes and related videos in the floating player. */
  showChrome: boolean
  onTop: boolean
  /** Minutes between automatic syncs; 0 is off. */
  autoSync: number
  sort: SortMode
}
export const DEFAULT_PREFS: Prefs = { theme: 'system', menuBar: true, browser: '', openMode: 'browser', speed: 1, autoplay: false, showChrome: false, onTop: true, autoSync: 0, sort: 'newest' }
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
export const AUTO_SYNC = [0, 5, 15, 30, 60]

export type ShortcutKey = 'clipboard' | 'front' | 'chrome'
export const SHORTCUT_DEFAULTS: Record<ShortcutKey, string> = { clipboard: 'CommandOrControl+Y', front: 'CommandOrControl+Shift+P', chrome: 'CommandOrControl+Shift+C' }

export interface Status {
  file: { path: string; lastAt: number; bytes: number; error: string }
  gh: { cli: boolean; auth: 'gh' | 'token'; login: string; owner: string; repo: string; sync: boolean; lastSyncAt: number; lastBackupAt: number; url: string; error: string; busy: boolean }
  yt: { clientId: string; hasSecret: boolean; connected: boolean; channel: string; hasApiKey: boolean; redirect: string; playerSignedIn: boolean }
  shortcuts: Record<ShortcutKey, { accel: string; ok: boolean }>
  /** Local changes not yet written to the sync file. */
  pending: boolean
  syncing: boolean
  dir: string
  glaze: boolean
}

export interface Meta { title: string | null; author: string | null; videoId: string | null; thumbnail: string | null; publishedAt: number | null }
export type AddResult = { status: 'invalid' } | { status: 'duplicate'; video: Video; /** Collections it was just filed into, and whether new #tags were added. */ filed: string[]; tagged: boolean } | { status: 'added' | 'needs-title'; video: Video }
/** Something that can be opened: a saved video, or a video in a followed channel. */
export type Ref = { k: 'v'; id: string } | { k: 's'; sub: string; vid: string }
export type OpenHow = 'default' | 'player' | { browser: string | null }
export interface Browser { name: string; path: string }

export interface Rpc {
  load: () => { lib: Library; prefs: Prefs; status: Status }
  apply: (ops: Op[]) => void
  'prefs.set': (p: Partial<Prefs>) => void
  /** `into` is a collection the new video also joins. */
  add: (text: string, into?: string) => AddResult
  /** Opens one item; `queue` is the list it was opened from, for autoplay. */
  open: (ref: Ref, how: OpenHow, queue: Ref[]) => void
  browsers: () => Browser[]
  copy: (text: string) => void
  /** Opens a web page in the chosen browser. */
  'url.open': (url: string) => void
  /** `existed` when that playlist was already added; it is returned as it is. */
  'playlist.add': (url: string) => { collection: Collection; existed: boolean }
  'channel.add': (url: string) => Subscription
  'channel.refresh': (id: string) => number
  'channel.more': (id: string) => number
  /** Saves a channel video into the library (or finds it there) and returns it. */
  'channel.save': (sub: string, vid: string) => Video
  export: () => string | null
  import: () => string | null
  'glaze.import': () => string
  'file.link': (mode: 'new' | 'existing') => void
  'file.unlink': () => void
  'sync.now': () => string
  'gh.connect': (auth: 'gh' | 'token', token?: string) => void
  'gh.disconnect': () => void
  'gh.owners': () => string[]
  'gh.repos': (owner: string) => string[]
  'gh.set': (x: { owner?: string; repo?: string; sync?: boolean }) => void
  'gh.backup': () => string
  'gh.sync': () => string
  'yt.set': (x: { clientId?: string; clientSecret?: string; apiKey?: string }) => void
  'yt.connect': () => void
  'yt.disconnect': () => void
  /** Opens Google sign-in for the floating player's own web session. */
  'player.signin': () => void
  'player.signout': () => void
  'shortcut.set': (k: ShortcutKey, accel: string) => boolean
  'raycast.reveal': () => void
  'app.reveal': () => void
  'panel.close': () => void
  /** The copied text, when it is a web link. */
  'panel.clip': () => string
  /** Shows the main window, editing a video when given one. */
  'app.show': (editId?: string) => void
}
export type Push =
  | { t: 'ops'; ops: Op[] }
  | { t: 'lib'; lib: Library }
  | { t: 'prefs'; prefs: Prefs }
  | { t: 'status'; status: Status }
  | { t: 'toast'; text: string; bad?: boolean }
  | { t: 'edit'; id: string }
  | { t: 'menu'; a: string }
  | { t: 'panel' }

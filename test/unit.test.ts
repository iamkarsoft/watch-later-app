import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSnapshot, dateLabel, extractVideoId, groupRuns, mergeLibrary, newVideo, nextInQueue, normalizeUrl, parseLinkInput, parseSnapshot, sameSnapshot, sinkWatched, sortVideos, tokenAt, videoKey, linkKey, playlistId, duplicateMessage } from '../src/shared/library.ts'
import { acceleratorFrom, formatAccelerator } from '../src/shared/keys.ts'
import { channelParams, parseHtml } from '../src/main/net.ts'
import type { Collection, Library, Subscription, Video } from '../src/shared/types.ts'

const vid = (id: string, x: Partial<Video> = {}): Video => ({ ...newVideo({ url: `https://example.com/${id}`, videoId: null, title: id, author: null, thumbnail: null, tags: [] }, 1000), id, ...x })
const col = (id: string, videoIds: string[], x: Partial<Collection> = {}): Collection => ({ id, name: id, createdAt: 1000, updatedAt: 1000, videoIds, ...x })
const lib = (videos: Video[], collections: Collection[] = [], subscriptions: Subscription[] = []): Library => ({ videos, collections, subscriptions })
const none = { videos: [], collections: [] }

test('links typed casually', () => {
  assert.equal(normalizeUrl('youtube.com/watch?v=abc'), 'https://youtube.com/watch?v=abc')
  assert.equal(normalizeUrl('  https://vimeo.com/1 '), 'https://vimeo.com/1')
  for (const bad of ['', 'hello', 'ftp://x.com/a', 'javascript:alert(1)', 'two words.com']) assert.equal(normalizeUrl(bad), null, bad)
  assert.deepEqual(parseLinkInput('https://a.com/x #movie ~my-course words #movie ~b'), { url: 'https://a.com/x', tags: ['movie'], collections: ['my-course', 'b'] })
  assert.deepEqual(parseLinkInput('#a b.com'), { url: 'b.com', tags: ['a'], collections: [] })
})
test('YouTube ids from every link shape', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1', 'https://youtu.be/dQw4w9WgXcQ?si=x', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/live/dQw4w9WgXcQ']) assert.equal(extractVideoId(u), 'dQw4w9WgXcQ', u)
  assert.equal(extractVideoId('https://vimeo.com/123'), null)
  assert.equal(videoKey('https://youtu.be/abc'), videoKey('https://www.youtube.com/watch?v=abc&list=x'))
  assert.equal(videoKey('https://vimeo.com/1/'), videoKey('https://vimeo.com/1?x=2'))
})
test('channel links', () => {
  assert.deepEqual(channelParams('https://www.youtube.com/@Fireship'), { forHandle: '@Fireship' })
  assert.deepEqual(channelParams('youtube.com/channel/UC123/videos'), { id: 'UC123' })
  assert.deepEqual(channelParams('https://youtube.com/user/old'), { forUsername: 'old' })
  assert.deepEqual(channelParams('https://youtube.com/c/Custom'), { forHandle: 'Custom' })
  assert.equal(channelParams('https://youtube.com/watch?v=x'), null); assert.equal(channelParams('https://vimeo.com/x'), null)
})
test('page details', () => {
  const p = parseHtml(`<html><head><title>Fallback</title><meta property="og:title" content="Tom &amp; Jerry&#39;s &#x2764;"><meta content='/img.png' property='og:image'><meta property="og:site_name" content="Vimeo"><meta itemprop="uploadDate" content="2024-03-01T10:00:00Z"></head>`)
  assert.deepEqual(p, { title: 'Tom & Jerry\'s ❤', image: '/img.png', siteName: 'Vimeo', publishedAt: Date.parse('2024-03-01T10:00:00Z') })
  assert.equal(parseHtml('<title> Just a title </title><script>{"datePublished":"2023-01-02"}</script>').publishedAt, Date.parse('2023-01-02'))
  assert.equal(parseHtml('<meta name="date" content="2999-01-01">').publishedAt, null)
})

test('merge keeps the newest edit of each item', () => {
  const mine = lib([vid('a', { title: 'mine', updatedAt: 5 }), vid('b', { updatedAt: 9 })]), theirs = { videos: [vid('a', { title: 'theirs', updatedAt: 7 }), vid('b', { title: 'old', updatedAt: 3 }), vid('c', { updatedAt: 2 })], collections: [] }
  const m = mergeLibrary(mine, none, theirs)
  assert.deepEqual(m.lib.videos.map((v) => [v.id, v.title]).sort(), [['a', 'theirs'], ['b', 'b'], ['c', 'c']])
  assert.equal(m.addedVideos, 1)
})
test('deletions travel, but a later edit brings an item back', () => {
  const mine = lib([vid('a', { updatedAt: 5 }), vid('b', { updatedAt: 50 })], [col('k', ['a', 'b'])])
  const m = mergeLibrary(mine, none, { videos: [], collections: [], deletedVideos: [{ id: 'a', deletedAt: 10 }, { id: 'b', deletedAt: 10 }] })
  assert.deepEqual(m.lib.videos.map((v) => v.id), ['b'])
  assert.deepEqual(m.lib.collections[0].videoIds, ['b'])
  // Tombstones survive for items still gone, and drop for the one that came back.
  assert.deepEqual(m.tombs.videos, [{ id: 'a', deletedAt: 10 }])
  const again = mergeLibrary(m.lib, m.tombs, { videos: [vid('a', { updatedAt: 6 })], collections: [] })
  assert.equal(again.lib.videos.length, 1, 'an older copy from a third Mac stays deleted')
})
test('the same link saved on two Macs becomes one, and collections follow it', () => {
  const mine = lib([vid('a', { url: 'https://x.com/1', updatedAt: 5 })], [col('k', ['a'], { updatedAt: 1 })])
  const m = mergeLibrary(mine, none, { videos: [vid('b', { url: 'https://x.com/1', updatedAt: 9 })], collections: [col('j', ['b', 'a'], { updatedAt: 2 })] })
  assert.deepEqual(m.lib.videos.map((v) => v.id), ['b'])
  assert.deepEqual(Object.fromEntries(m.lib.collections.map((c) => [c.id, c.videoIds])), { k: ['b'], j: ['b'] })
})
test('a looked-up posted date survives an older copy without one', () => {
  const m = mergeLibrary(lib([vid('a', { updatedAt: 1, publishedAt: 123 })]), none, { videos: [vid('a', { updatedAt: 2 })], collections: [] })
  assert.equal(m.lib.videos[0].publishedAt, 123)
})
test('subscriptions merge by channel and stay when a file has none', () => {
  const s = (id: string, ch: string, updatedAt: number, name = ch): Subscription => ({ id, channelId: ch, name, thumbnail: null, uploadsPlaylistId: 'UU', videos: [], nextPageToken: null, lastFetchedAt: null, createdAt: 1, updatedAt })
  const mine = lib([], [], [s('1', 'UCa', 5)])
  assert.equal(mergeLibrary(mine, none, { videos: [], collections: [] }).lib.subscriptions.length, 1)
  const m = mergeLibrary(mine, none, { videos: [], collections: [], subscriptions: [s('9', 'UCa', 8, 'renamed'), s('2', 'UCb', 1)] })
  assert.deepEqual(m.lib.subscriptions.map((x) => [x.id, x.name]).sort(), [['1', 'renamed'], ['2', 'UCb']])
})

test('backup files from the Glaze version read cleanly', () => {
  const glaze = JSON.stringify({ app: 'watch-later', version: 2, exportedAt: 77, videos: [{ id: 'v1', url: 'https://youtu.be/x', videoId: 'x', title: 'T', author: 'A', thumbnail: null, tags: ['t'], addedAt: 5, watched: true, watchedAt: 6 }, { nope: 1 }], collections: [{ id: 'c1', name: 'C', createdAt: 3, videoIds: ['v1', 4] }], preferredBrowser: '/Applications/Arc.app', openMode: 'player', deletedVideos: [{ id: 'z', deletedAt: 1 }, { id: 2 }] })
  const s = parseSnapshot(glaze)!
  assert.deepEqual([s.videos.length, s.videos[0].updatedAt, s.videos[0].toKeep, s.videos[0].inProgress, s.collections[0].videoIds, s.collections[0].updatedAt, s.openMode, s.deletedVideos.length, s.deletedCollections.length, s.subscriptions], [1, 5, false, false, ['v1'], 3, 'player', 1, 0, undefined])
  assert.equal(parseSnapshot('{"app":"daybook"}'), null); assert.equal(parseSnapshot('nope'), null)
  const a = buildSnapshot(lib([vid('a')]), none, { browser: '', openMode: 'browser' }, 1), b = { ...a, exportedAt: 2 }
  assert.ok(sameSnapshot(a, b)); assert.ok(!sameSnapshot(a, { ...b, openMode: 'player' })); assert.ok(!sameSnapshot(a, null))
  assert.ok(sameSnapshot(parseSnapshot(JSON.stringify(a)), a), 'round trip')
})

test('autoplay picks the next unwatched video and wraps round', () => {
  const q = ['a', 'b', 'c', 'd'], watched = new Set(['b', 'c'])
  assert.equal(nextInQueue(q, 0, (x) => !watched.has(x)), 'd')
  assert.equal(nextInQueue(q, 3, (x) => !watched.has(x)), 'a')
  assert.equal(nextInQueue(['a', 'b'], 1, (x) => x === 'b'), null, 'never the one that just ended')
  assert.equal(nextInQueue(q, -1, (x) => x === 'c'), 'c')
})
test('lists: sorting, grouping, watched last', () => {
  const vs = [vid('b', { addedAt: 2, watched: true }), vid('a', { addedAt: 3 }), vid('c', { addedAt: 1 })]
  assert.deepEqual(sortVideos(vs, 'newest').map((v) => v.id), ['a', 'b', 'c']); assert.deepEqual(sortVideos(vs, 'title').map((v) => v.id), ['a', 'b', 'c'])
  assert.deepEqual(sinkWatched(sortVideos(vs, 'newest')).map((v) => v.id), ['a', 'c', 'b'])
  const now = new Date(2026, 10, 30, 12)
  assert.equal(dateLabel(new Date(2026, 10, 30, 1).getTime(), now), 'Today'); assert.equal(dateLabel(new Date(2026, 10, 25).getTime(), now), 'This week'); assert.match(dateLabel(new Date(2026, 8, 3).getTime(), now), /Sep.*2026/)
  assert.deepEqual(groupRuns([1, 1, 2, 1], String).map((g) => [g.label, g.items.length]), [['1', 2], ['2', 1], ['1', 1]])
})
test('tag and collection words under the cursor', () => {
  assert.deepEqual(tokenAt('https://x.com #mo', 17), { kind: '#', start: 14, end: 17, query: 'mo' })
  assert.deepEqual(tokenAt('a ~Cou b', 5), { kind: '~', start: 2, end: 6, query: 'co' })
  assert.equal(tokenAt('https://x.com', 5), null)
})
test('shortcuts', () => {
  const k = (code: string, key: string, m: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>>) => acceleratorFrom({ code, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m })
  assert.equal(k('KeyY', '¥', { metaKey: true, altKey: true }), 'CommandOrControl+Alt+Y')
  assert.equal(k('KeyP', 'P', { metaKey: true, shiftKey: true }), 'CommandOrControl+Shift+P')
  assert.equal(k('KeyP', 'p', {}), null); assert.equal(k('MetaLeft', 'Meta', { metaKey: true }), null); assert.equal(k('Space', ' ', { ctrlKey: true }), 'Control+Space')
  assert.equal(formatAccelerator('CommandOrControl+Shift+P'), '⇧⌘P')
  assert.equal(formatAccelerator('CommandOrControl+Control+Alt+Shift+Y'), '⌃⌥⇧⌘Y')
  assert.equal(formatAccelerator('Control+Space'), '⌃Space')
})

test('the same link written differently is one link', () => {
  const same = (a: string, b: string) => assert.equal(linkKey(a), linkKey(b), `${a} = ${b}`)
  same('https://youtu.be/abc?si=x', 'https://www.youtube.com/watch?v=abc&t=30')
  same('https://www.youtube.com/shorts/abc', 'https://m.youtube.com/watch?v=abc&list=PL1')
  same('https://www.example.com/post/', 'https://example.com/post?utm_source=mail&fbclid=1#top')
  same('https://example.com/a?b=2&a=1', 'https://example.com/a?a=1&b=2')
  assert.notEqual(linkKey('https://example.com/item?id=1'), linkKey('https://example.com/item?id=2'))
  assert.equal(playlistId('https://youtu.be/p1?list=PL1&si=a'), 'PL1')
  assert.equal(playlistId('https://example.com/?list=PL1'), null)
  const v = vid('x', { title: 'Talk' })
  assert.equal(duplicateMessage({ video: v, filed: [], tagged: false }), 'Video already added: “Talk”')
  assert.equal(duplicateMessage({ video: v, filed: ['Course'], tagged: true }), 'Video already added: “Talk”. Added to Course. New tags added.')
})

test('sync folds the same link saved differently on two Macs into one', () => {
  const a = vid('a', { url: 'https://youtu.be/abc?si=1', updatedAt: 2000 }), b = vid('b', { url: 'https://www.youtube.com/watch?v=abc', updatedAt: 3000 })
  const m = mergeLibrary(lib([a], [col('c', ['a'])]), none, { videos: [b], collections: [] })
  assert.deepEqual(m.lib.videos.map((v) => v.id), ['b'])
  assert.deepEqual(m.lib.collections[0].videoIds, ['b'], 'the collection follows the kept copy')
})

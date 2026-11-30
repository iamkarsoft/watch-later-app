# Watch Later

Save videos and links to watch later, on your Mac. An Electron and React rebuild of the Glaze Watch Later app, with the same features. Everything is stored locally; sync is optional.

    npm start              # build and run
    npm run package        # dist/Watch Later-darwin-*/Watch Later.app
    npm run install-app    # package, then install or update it in /Applications
    npm test               # unit tests
    E2E_DIR=/some/empty/dir node test/e2e.mjs    # drives the app with fake YouTube and GitHub servers; set WL_BIN to test a packaged build

## Moving over from the Glaze app

Settings > Library > Import from Glaze (or the button on the empty library) copies your videos, collections, playlists, followed channels, YouTube API key and OAuth client, sync file, GitHub repository and shortcuts. The Glaze app is only read, and running it again only adds what is new.

- Both apps write the same backup format, so they can share the sync file and the GitHub repository while you switch.
- Quit the Glaze app before relying on the global shortcuts: while it runs it holds them, and Settings > Shortcuts shows them as taken.
- YouTube auto-like needs connecting again (see below). Glaze's own sign-in cannot be reused.
- Watch Later registers `watchlater://` when it launches, so links go to it from then on.

## Adding

Paste a link into the bar at the top. `https://… #tag ~collection` tags it and files it into a collection, creating the collection if needed (`~my-course` finds "My Course"). Typing `#` or `~` suggests existing ones. Added inside a collection, a link also joins that collection.

Also: `watchlater://add?url=…&tags=a,b&collections=c` from anywhere, and the Raycast command in `raycast-extension/` (run `npm install` there, then `npx ray develop` once).

## Menu bar

Click the play icon in the menu bar to save a link from anywhere, the same way as the Raycast command: `link #tag ~collection`, with suggestions as you type. A link you have copied is filled in when the panel opens, so it is often just a click and Return. The panel closes itself once the link is saved. Links with no title open in the main window so you can name them. It also lists the last few links you saved; click one to watch it.

Right-click the icon for Play Copied Link, Open Watch Later, Settings and Quit. Settings > General turns the icon off.

## Watching

Click a video to open it in your browser or in the floating window (toolbar switch). Opening marks it watched. Double-click a video to keep it in To Keep. In the floating window:

- Playback speed (Settings) applies at the start of each video; YouTube's own speed menu still works after that.
- Autoplay plays the next unwatched video from the list it was opened from.
- The comment button shows YouTube's comments and likes; otherwise only the video shows.
- The pin keeps the window above others.
- A video left after 10 seconds or more, before the end, goes to Now Playing; finishing it takes it out.
- Sign in to YouTube inside the window once and later videos play signed in.

## Shortcuts

From any app: play the copied link (⌘Y), bring the player to front and switch whether it stays on top (⇧⌘P), and show or hide comments (⇧⌘C). Change them in Settings > Shortcuts.

In the app: ⌘N add link · ⌘F search · ⌘1 to ⌘5 library views · ⌘R refresh channel · ⇧⌘S sync now · ⌘, settings.

## YouTube

Settings > YouTube.

- **Data API key**: for playlists, followed channels and posted dates. A free key from Google Cloud Console with YouTube Data API v3 enabled.
- **Auto-like**: your own OAuth client. A "Desktop app" client works as is. A "Web application" client needs `http://127.0.0.1:47823/callback` added as a redirect URI.

Channels refresh on launch when last checked over 6 hours ago. Their videos join your library only when you save one (To Keep, Now Playing, a collection, or by watching part of it in the floating window).

## Sync and backup

- **Sync file**: link a JSON file in iCloud Drive or Dropbox. Changes are written about 1.5 seconds after you make them; the file is read on launch and when you come back to the window. Each item keeps its newest edit, and deletions carry over.
- **GitHub**: connect through the `gh` CLI or a fine-grained token (kept in the keychain). Back Up Now writes `watch-later-backup.json` to a private repository, created if needed; public repositories are refused. Two-way sync merges it on launch, on Sync Now and on the automatic schedule.
- **Export and import**: a JSON file; import asks whether to merge or replace.
- Data lives in `~/Library/Application Support/Watch Later/watch-later.sqlite`, with 14 daily copies in `backups/`.

Not carried over from Glaze: the Supabase "Sync with your account" option.

## Layout

`src/main` Electron main process: storage, floating player, sync, YouTube and GitHub · `src/renderer` React UI · `src/shared` types, merging and parsing shared by both

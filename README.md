# Watch Later

A Mac app for the videos and links you mean to get to. Save something from anywhere, tag it, file it into a collection, and watch it in a small floating window that stays out of your way.

Your library lives on your Mac. Nothing is sent anywhere unless you turn on sync, and then only to a file or a private GitHub repository you choose.

Built with Electron and React. It started as a rebuild of a Glaze app and still reads its data and shares its sync format.

## Features

- **Save from anywhere.** Use the bar in the app, the menu bar icon, a `watchlater://` link, or the included Raycast command. Type `https://… #tag ~collection` to tag a link and file it in one go.
- **Floating player.** Videos play in a small window with nothing but the video. It can stay on top of other windows, starts at your preferred speed, and plays the next unwatched video when one ends.
- **Organise.** Use tags, collections you can reorder, and YouTube playlists imported as collections. Library views cover All, Unwatched, Watched, To Keep and Now Playing.
- **Follow YouTube channels.** New uploads show up in the sidebar without adding to your library. A video joins your library only when you save it or start watching it.
- **Now Playing.** A video you leave partway through is kept there, so you can pick it up later.
- **Global shortcuts.** From any app you can play the link on your clipboard, bring the player to the front, or show and hide YouTube's comments.
- **Sync and backup.** Choose a JSON file in iCloud Drive or Dropbox, a private GitHub repository, or plain export and import. Daily local backups are kept too.
- **Auto-like (optional).** It can like a YouTube video for you when you finish watching it.

## Requirements

- macOS (Apple silicon or Intel)
- Node.js 22.6 or newer, to build

## Install

There are no prebuilt downloads yet, so you build it yourself:

```sh
git clone <this repository>
cd watch-later-app
npm install
npm run install-app      # builds the app and puts it in /Applications
```

To try it without installing, run `npm start`.

## Using it

### Adding links

Paste a link into the bar at the top of the window. You can add tags and a collection after it:

```
https://youtu.be/abc123 #design #talks ~Weekend
```

- A new collection is created if needed, and `~my-course` matches "My Course".
- Typing `#` or `~` suggests tags and collections you already have.
- A link added while you're viewing a collection also goes into that collection.

Other ways to add:

- **Menu bar.** Click the play icon. A link you've copied is filled in for you, so it's usually a click and then Return. Right-click the icon for Play Copied Link, Open, Settings and Quit. You can turn the icon off in Settings > General.
- **URL scheme.** Open `watchlater://add?url=…&tags=a,b&collections=c` from anywhere.
- **Raycast.** Run `npm install` in `raycast-extension/`, then `npx ray develop` once.

### Watching

Click a video to open it in your browser or in the floating window; a toolbar switch picks which. Opening a video marks it watched. Double-click a video to move it to To Keep.

In the floating window:

- **Speed.** It starts at the speed set in Settings. YouTube's own speed menu still works after that.
- **Autoplay.** When a video ends, the next unwatched video from the same list plays.
- **Comments button.** Shows or hides YouTube's comments and likes.
- **Pin button.** Keeps the window on top of other windows.
- **Now Playing.** Leave a video after at least 10 seconds and before the end, and it goes to Now Playing. Finishing it takes it out.
- **Signing in.** Sign in to YouTube once inside the window, and later videos play signed in.

### Shortcuts

| From any app | |
| --- | --- |
| ⌘Y | Play the copied link |
| ⇧⌘P | Bring the player to the front and switch whether it stays on top |
| ⇧⌘C | Show or hide comments |

You can change these in Settings > Shortcuts.

Inside the app: ⌘N add a link · ⌘F search · ⌘1–⌘5 library views · ⌘R refresh a channel · ⇧⌘S sync now · ⌘, settings.

## YouTube setup (optional)

Basic saving and watching need no setup. Two features need you to bring your own Google credentials, which you enter in Settings > YouTube:

- **Data API key.** Used for importing playlists, following channels, and showing when videos were posted. Create a free key in [Google Cloud Console](https://console.cloud.google.com/) with *YouTube Data API v3* enabled.
- **OAuth client.** Used for auto-like:
  - A "Desktop app" client works as it is.
  - A "Web application" client needs `http://127.0.0.1:47823/callback` added as a redirect URI.

Followed channels refresh on launch if they were last checked more than 6 hours ago.

## Sync and backup

- **Sync file.** Link a JSON file in iCloud Drive or Dropbox, and two Macs sharing that file stay in step.
  - Changes are written about 1.5 seconds after you make them.
  - The file is read when the app launches and when you come back to the window.
  - When the same item changed in two places, the newest edit wins, and deletions carry over.
- **GitHub.** Connect through the [`gh` CLI](https://cli.github.com/) or with a fine-grained token.
  - Back Up Now writes `watch-later-backup.json` to a private repository, creating it if needed.
  - Public repositories are refused.
  - Two-way sync merges the backup on launch, on Sync Now, and on a schedule you choose.
- **Export and import.** Save your library as a JSON file. Importing asks whether to merge with your library or replace it.

## Privacy

- **Your library.** Everything is in `~/Library/Application Support/Watch Later/`:
  - The library itself is `watch-later.sqlite`.
  - 14 daily copies are kept in `backups/`.
- **Keys and tokens.** Your API key, OAuth secret and GitHub token are encrypted with the macOS keychain. They are never written in plain text.
- **What it fetches from the web.**
  - The pages you save, to get their title and thumbnail.
  - YouTube's API, if you set it up.
  - Your sync file or GitHub repository, if you turn sync on.

## Coming from the Glaze app

Choose Settings > Library > Import from Glaze; the empty library has the same button. It copies:

- your videos, collections, playlists and followed channels
- your YouTube API key and OAuth client
- your sync file and GitHub repository settings
- your shortcuts

The Glaze app's data is only read, never changed. Running the import again only adds what's new.

- **Sharing sync while you switch.** Both apps write the same backup format, so they can share the sync file and the GitHub repository in the meantime.
- **Shortcuts.** Quit the Glaze app before relying on the global shortcuts. While it runs it holds them, and Settings > Shortcuts shows them as taken.
- **Auto-like.** You need to connect again, because Glaze's sign-in can't be reused.
- **Not carried over.** The Supabase "Sync with your account" option.

## Development

```sh
npm start              # build and run
npm run typecheck      # TypeScript
npm test               # unit tests
npm run package        # build the app into dist/
npm run install-app    # package, then install or update /Applications/Watch Later.app
```

The end-to-end test runs the real app against fake YouTube, GitHub and Glaze data, so it never touches your library:

```sh
E2E_DIR=$(mktemp -d) node test/e2e.mjs
# To test a packaged build, also set WL_BIN to the app's binary.
```

### Layout

| Folder | What's in it |
| --- | --- |
| `src/main` | The Electron main process: storage (`node:sqlite`), the floating player, the menu bar, sync, YouTube and GitHub |
| `src/renderer` | The React interface (state in zustand) |
| `src/shared` | Types, link parsing, and the sync merge, used by both sides |
| `raycast-extension` | The Raycast "Add Link" command |
| `test` | Unit tests and the end-to-end test |

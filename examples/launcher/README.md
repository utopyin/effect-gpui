# Launcher

A macOS application picker with a blurred panel, native app icons and fuzzy
search. Press **Option+Space** to toggle it. Type a name, use **↑** and **↓**
to select an app, then press **Return** or click a row to open it. **Esc**
dismisses the panel. Recently opened apps appear first during the session.

```sh
bun run host       # build the native host, including inline PNG support
bun run launcher   # show the panel and watch for edits
```

Development opens the panel immediately. Packaged launches start hidden.
The launcher dismisses on focus loss or when you click or scroll in another app.
Floating panels that open without a focus change can stay visible alongside the launcher.
The app has no Dock icon.

## Platform services

[build.ts](build.ts) selects the Bun platform. [applications.ts](applications.ts)
captures `FileSystem` once per scanner. Each execution reads the Applications
folders in the home directory, /Applications and /System, including Utilities.
The initial props and the component’s live subscription both use this pattern.

```ts
const scan = yield * makeScanApplications;
const paths = yield * scan;
```

[main.ts](main.ts) subscribes to directory changes and rescans every 30 seconds
in case a folder was missing or a watch failed. A second subscription loads
icons for every installed app in batches of 16, starting with the first page.
Search and navigation reuse the icons in memory. The launcher stores them in
`~/Library/Caches/local.effect-gpui.launcher/icons-v1.json` across launches.
On startup and when the app list changes, it checks bundle modification times,
refreshes changed icons and drops removed apps. The open command uses
`ChildProcessSpawner` to pass the selected path to `/usr/bin/open`.

For a headless render, run `bun run launcher:check`. It reads
the local app list without showing a window or launching a selection.

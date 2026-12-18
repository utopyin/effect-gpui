# Orbit · Local issue board

![Orbit issue board with Backlog, In Progress and Done columns](board.png)

Start Docker, then run these commands from the repository root. The first
`bun run host` builds effect-gpui-host with rustup and Rust 1.100.1.

```sh
bun install
bun run host
bun run board
```

## Local development

The [Alchemy stack](alchemy.run.ts) connects three private Bun workspaces.
Each exports its own Alchemy resource and checks `ALCHEMY_DEV` internally.

- [Database](database/resource.ts) starts Postgres 18 in Docker with a persistent
  volume. It generates missing [Drizzle migrations](database/migrations) and
  applies them before handing the connection URL to the API. The first migration
  adds eight sample issues.
- [Server](server/resource.ts) starts the Effect RPC API and waits for it to listen.
- [Client](client/resource.ts) starts the native window in effect-gpui-host with hot reload.

The demo uses `alchemy dev --stage local`. Keep the `local` stage for dev.
Non-dev branches are intentionally empty, so deploying to that same stage can
schedule the local resources for removal. No cloud account, environment file
or separate database setup is required.

Save a client edit to reload the running window. The board keeps its layout,
filters, selection and unsaved draft, and returns focus to the title field when
editing. It cancels any active drag and fetches the latest issues from the API.
A build error leaves the previous version running until you fix it. Restart the
stack for server changes. Closing the app discards unsaved drafts.

Orbit opens maximized in the desktop work area. Press **F11** to enter or
leave full screen. Drag the top bar to move the window. Choose **Board** or **List** in the
sidebar. Both layouts share the same selection, label filters and priority
sort. Use the pills above the issues to show all, open or completed work.
The star beside Orbit toggles its sidebar favorite for the current session.

Click the compose icon or a column’s **+** to create an issue. The title field
accepts typing immediately. New issues inherit the selected label. Click a
card to edit its title, status, priority or label.

Changes appear immediately in both layouts. While **Saving…** is visible, you
can keep editing other issues, moving cards or changing views. Writes run in
order. A new card displays **Creating…** until Postgres assigns its issue number,
at which point you can edit or drag it.

If a write fails, the board rolls it back and keeps later edits. An unsaved
draft reopens for correction. If you're already editing something else, use
**Review draft** when you're ready. A hot reload during a save fetches the latest
issues and lets you review interrupted changes before retrying them.

In **Board**, drag a card to another column to change its status. Drop above
or below a card to set its position, or on empty column space to append it.
The insertion line shows where the issue will land. Press **Esc** to cancel.
Postgres saves the order. When priority sorting is active, dragging changes
status and priority determines the order. Press **P** to resume manual ordering.

The app uses the system UI font on macOS. The screenshot comes from macOS at 2× display scale. Icons are
[Nucleo](https://nucleoapp.com) UI glyphs.

## Keyboard shortcuts

| Key                        | Action                                                     |
| -------------------------- | ---------------------------------------------------------- |
| `C` or `Cmd/Ctrl N`        | Create an issue in the current view                        |
| `F11`                      | Enter or leave full screen                                 |
| Tab / Shift Tab            | Focus the next or previous control                         |
| Arrow keys or `J` / `K`    | Select an issue                                            |
| `Enter` or `E`             | Edit the selected issue (Enter activates a focused button) |
| `Enter` in the title field | Save changes                                               |
| `1` / `2` / `3`            | Move the selection to Backlog, In Progress or Done         |
| `Delete` or `Backspace`    | Request deletion, then press Enter to confirm              |
| `Esc`                      | Close a picker, cancel or clear selection                  |
| `V`                        | Switch board and list views                                |
| `[`                        | Toggle the sidebar                                         |
| `P`                        | Toggle priority sorting                                    |
| `R`                        | Refresh from Postgres                                      |
| `?`                        | Show or hide the shortcut guide                            |

The title field handles text editing shortcuts. Choosing a status, priority
or label returns focus to the title without replacing its text. Press Escape
to close a picker, then Escape again to return to the board.

## Package the app

On Linux and Windows, run `bun run build` in `client/` and distribute the whole
`dist/bundle/Orbit/` folder, including its `app/` directory.

### macOS

Run `bun run build` in `client/`. It runs the `bundle` task from
`effect-gpui/build`: it builds the app into `dist/app`, copies it with
effect-gpui-host and [the icon](client/icon.png) into `dist/bundle/Orbit.app`,
signs that ad hoc, then packs it into `dist/Orbit.dmg` with an Applications
shortcut. Ad hoc signing is enough on the Mac that built it. Sign and notarize
the app before you share it. The packaged app still talks to the API at
`127.0.0.1:4615`, so start the stack first.

The app is described once in [client/build.ts](client/build.ts). Run
`bun --conditions=effect-gpui-source build.ts --help` in `client/` for the other tasks.

## Test without opening the desktop app

Run `bun run board:check` for a smoke test. effect-gpui-host runs the startup
view and a second [fixture](client/fixture.ts) with sample issues and no server,
each without a window, and prints their node trees. It fails if either throws
or renders nothing. It does not check pixels, layout, focus or input events.

To try native input by hand, run the fixture in a window:

```sh
cd examples/board/client
bun --conditions=effect-gpui-source build.ts build --target fixture
../../../crates/host/target/release/effect-gpui-host run ../dist/fixture
```

The fixture logs what you should observe: dialogs opening and closing, drafts,
which element got the keyboard, and each card move with the column's new
order.

For the full data path, run `bun run board:headless` in one terminal. This
selects the Alchemy API and its database dependencies, leaving the desktop
process out. Once the API is ready, run `bun run board:test` in a second
terminal. The [test](test/headless.ts) mounts Effect UI in memory, sends draft
changes, dispatches button clicks and checks the rendered tree. A second atom
registry verifies the saved task, column order and deletion via the live RPC endpoint.
Each run creates a uniquely named task and removes it.

## Where state lives

[TaskBoard](client/view.ts) owns the selection, filters, sort order, layout and
shortcut guide. It passes props to child components and handles their typed
events. [Keyboard shortcuts](client/keyboard.ts) produce the same actions as
clicks and drops.

- [IssueEditor](client/editor.ts) handles validation, field changes and delete
  confirmation. The open picker is local to the component. The title is a
  controlled `h.input`. A serializable atom keeps the draft across hot reloads.
- [Kanban](client/kanban.ts) renders cards and list rows and decides whether a
  drop moves an issue. A window-local Effect UI provider shares the active
  gesture with the workspace so the preview can follow the pointer outside
  the columns.
- [Sidebar](client/sidebar.ts) emits navigation events and shares the favorite
  with the toolbar. Hiding the sidebar preserves the favorite.
- [The write queue](client/optimistic.ts) applies edits immediately, sends one
  mutation at a time and reapplies queued edits to refreshed rows. Each window
  has its own queue. The board reads the visible tasks, save status and first
  failure. It can reopen a newly rejected draft when the editor is free.
  Hot reload offers interrupted edits for review without resending them.

## Local services and data

- [The client](client/atoms.ts) uses an Effect `AtomRpc` query and mutation with
  a shared reactivity key. Successful writes refresh the list. The queue
  keeps optimistic changes visible until that refresh settles.
- [The RPC contract](rpc.ts) validates payloads on both sides. The client
  posts to `http://127.0.0.1:4615/rpc` with the host's `fetch`.
- [The server](server/main.ts) runs Effect RPC with Node HTTP. The
  [database layer](database/database.ts) provides Drizzle and Effect's `SqlClient`
  from the same `@effect/sql-pg` pool. Moving a card locks the affected rows and
  updates their order in one transaction. The stack's fixed development credentials
  are for the local container on `127.0.0.1:55432` only.
- After changing [the schema](database/schema.ts), restart the stack to generate
  and apply migrations. To review the SQL first, run
  `bun run --cwd examples/board generate` before restarting. Commit each migration
  directory with its SQL and snapshot. Existing boards keep their Drizzle history.

Stop development with Ctrl+C. The Postgres container and its volume persist.
To **delete the local board and all its data**, stop development and run
`bun run --cwd examples/board destroy`. The next start creates a fresh board.

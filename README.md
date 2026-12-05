# Rust Kanban

A small Trello-style board app: a Rust backend (Axum + SQLite) with a plain HTML/JS frontend.

## Features

- Multiple boards. Each new board starts with three lists: Cần làm, Đang làm, Hoàn thành (To Do, Doing, Done).
- The interface is in Vietnamese.
- Add, rename and delete lists. Drag a list by its header to reorder it.
- Add cards. Drag them within a list or between lists. Click a card to edit its title and description or delete it.
- Rename anything by clicking its title.
- Rust server: data is stored in a single SQLite file (`kanban.db`). GitHub Pages: a shared Google Sheets file (see below).

## Run it

You need Rust (https://rustup.rs).

```bash
cargo run
# open http://127.0.0.1:3000
```

Or download a prebuilt binary: open the latest **CI** run on GitHub (Actions tab), download the
`rust-kanban-<your OS>` artifact, unzip it, and run the binary from inside that folder.

The first build downloads crates and compiles SQLite, so it takes a minute or two.

Optional environment variables:

| Variable        | Default          |
|-----------------|------------------|
| `DATABASE_PATH` | `kanban.db`      |
| `BIND_ADDR`     | `127.0.0.1:3000` |
| `STATIC_DIR`    | `./static` if present, else the source tree's `static/` |

## Live site (GitHub Pages)

https://novaillusion.github.io/Coop/

The Pages build has no server. It runs in one of two modes, chosen when the site is built:

- **Google Sheets mode** (multi-user), when `deploy/google.json` holds Google Cloud IDs.
  Everyone signs in with Google. All boards live in one spreadsheet the team shares through
  normal Google Drive sharing, so Google decides who can read and edit. Cards can have
  attachments picked from Google Drive or pasted links. An open board checks for teammates'
  changes every 15 seconds.
- **Browser-only demo**, when `deploy/google.json` is empty. Boards are saved in the visitor's
  browser (localStorage) and aren't shared.

### Google Sheets mode

`static/sheets-store.js` implements the same API as the Rust server on top of the Sheets API.
Tabs `boards`, `lists`, `cards` and `attachments` each have a header row. Rows are only ever
appended: deleting sets `deleted` to 1. So a row number stays valid while several people edit.
Edits write single cells, and card and list order uses fractional `position` values, so moving
a card rewrites one cell.

Sign-in uses Google Identity Services with the `drive.file` scope. The app can open only
spreadsheets it created or that a person picked in the Google Picker, not the rest of their
Drive. Because of that scope, each teammate opens the shared file once with the invite link
(**Mời người khác**), which opens the Picker on that file.

Setup (one time):

1. In Google Cloud, create a project and enable the Google Sheets API, Google Picker API and Google Drive API.
2. Set up the OAuth consent screen with the `.../auth/drive.file` scope. For External, publish the app.
3. Create an OAuth client of type Web application. Set the authorized JavaScript origin to `https://novaillusion.github.io`.
4. Create an API key restricted to the website `https://novaillusion.github.io/*` and to the Google Picker API.
5. Put the Client ID, the API key and the project number (`appId`) in `deploy/google.json`, then push.

Limits to know:

- Sheets API quotas allow roughly 20 people working at the same time.
- Google sign-in lasts one hour, after which the app asks you to click to sign in again.
- If two people edit the same field at the same moment, the last save wins.

Tests: `node tests/sheets-store.test.js` runs the store against an in-memory mock of the Sheets
API, including two users editing the same file. CI runs it on every push.

## Deploy the real server

The included `Dockerfile` works on any Docker host (Render, Railway, Fly.io, a VPS):

- The app listens on `$PORT` (default 8080 in the image).
- The database lives at `/data/kanban.db`. Attach a **persistent volume at `/data`**, otherwise boards are lost on every redeploy.
- There is no login yet, so anyone with the URL can edit or delete boards.

## Project layout

```
src/
  main.rs      routes and server startup
  db.rs        SQLite connection and schema
  models.rs    JSON request/response types
  handlers.rs  API handlers
  error.rs     error -> HTTP response mapping
static/
  index.html, app.js, style.css   the frontend (served by the Rust server)
```

## REST API

| Method | Path                     | Body                                | Notes                                      |
|--------|--------------------------|-------------------------------------|--------------------------------------------|
| GET    | `/api/boards`            |                                     | list boards                                |
| POST   | `/api/boards`            | `{ "title" }`                       | creates the board and three default lists  |
| GET    | `/api/boards/:id`        |                                     | board with nested lists and cards          |
| PATCH  | `/api/boards/:id`        | `{ "title" }`                       | rename                                     |
| DELETE | `/api/boards/:id`        |                                     | cascades to lists and cards                |
| POST   | `/api/boards/:id/lists`  | `{ "title" }`                       | appended at the end                        |
| PATCH  | `/api/lists/:id`         | `{ "title" }`                       | rename                                     |
| POST   | `/api/lists/:id/move`    | `{ "position" }`                    | 0-based index on the board                 |
| DELETE | `/api/lists/:id`         |                                     |                                            |
| POST   | `/api/lists/:id/cards`   | `{ "title", "description"? }`       | appended at the bottom                     |
| PATCH  | `/api/cards/:id`         | `{ "title"?, "description"? }`      |                                            |
| POST   | `/api/cards/:id/move`    | `{ "list_id", "position" }`         | 0-based index in the target list           |
| DELETE | `/api/cards/:id`         |                                     |                                            |

Example:

```bash
curl -X POST localhost:3000/api/boards -H 'content-type: application/json' -d '{"title":"Launch"}'
```

## Ideas for next steps

- **User accounts:** add a `users` table, password hashing with `argon2`, and sessions with `tower-sessions`. Then scope boards to their owner.
- **Real-time sync:** broadcast changes over a WebSocket (`axum::extract::ws`) so everyone viewing a board sees updates live.
- **Async database:** switch to `sqlx` (SQLite or Postgres) when you need more concurrency.
- **Full-stack Rust frontend:** replace `static/` with a Leptos or Yew app compiled to WebAssembly.
- **More card features:** labels, due dates, checklists, comments and attachments.

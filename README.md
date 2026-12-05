# Rust Kanban

A small Trello-style board app: a Rust backend (Axum + SQLite) with a plain HTML/JS frontend.

## Features

- Multiple boards. Each new board starts with three lists: Cần làm, Đang làm, Hoàn thành (To Do, Doing, Done).
- The interface is in Vietnamese.
- Add, rename and delete lists. Drag a list by its header to reorder it.
- Add cards. Drag them within a list or between lists. Click a card to edit its title and description or delete it.
- Rename anything by clicking its title.
- Data is stored in a single SQLite file (`kanban.db`).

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

## Live demo (GitHub Pages)

https://novaillusion.github.io/Coop/

The Pages build has no server: `static/local-store.js` stands in for the API and saves boards in your
browser (localStorage), so they aren't shared between people or devices.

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

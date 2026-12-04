use rusqlite::Connection;
use std::sync::{Arc, Mutex};

/// Shared database handle. SQLite calls are fast and local, so a single
/// mutex-guarded connection is plenty for a starter app.
pub type Db = Arc<Mutex<Connection>>;

pub fn open(path: &str) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS boards (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            title      TEXT    NOT NULL,
            created_at TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS lists (
            id       INTEGER PRIMARY KEY AUTOINCREMENT,
            board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
            title    TEXT    NOT NULL,
            position INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cards (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            list_id     INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
            title       TEXT    NOT NULL,
            description TEXT    NOT NULL DEFAULT '',
            position    INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_lists_board ON lists(board_id, position);
        CREATE INDEX IF NOT EXISTS idx_cards_list  ON cards(list_id, position);
        ",
    )?;
    Ok(conn)
}

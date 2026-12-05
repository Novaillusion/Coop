use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::*;

const MAX_TITLE: usize = 200;
const MAX_DESCRIPTION: usize = 10_000;

// ---------- helpers ----------

fn clean_title(raw: &str) -> AppResult<String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err(AppError::BadRequest("Tiêu đề không được để trống".into()));
    }
    if t.chars().count() > MAX_TITLE {
        return Err(AppError::BadRequest(format!(
            "Tiêu đề tối đa {MAX_TITLE} ký tự"
        )));
    }
    Ok(t.to_string())
}

fn check_description(d: &str) -> AppResult<()> {
    if d.chars().count() > MAX_DESCRIPTION {
        return Err(AppError::BadRequest(format!(
            "Mô tả tối đa {MAX_DESCRIPTION} ký tự"
        )));
    }
    Ok(())
}

fn board_from_row(r: &Row) -> rusqlite::Result<Board> {
    Ok(Board {
        id: r.get(0)?,
        title: r.get(1)?,
        created_at: r.get(2)?,
    })
}

fn list_from_row(r: &Row) -> rusqlite::Result<List> {
    Ok(List {
        id: r.get(0)?,
        board_id: r.get(1)?,
        title: r.get(2)?,
        position: r.get(3)?,
    })
}

fn card_from_row(r: &Row) -> rusqlite::Result<Card> {
    Ok(Card {
        id: r.get(0)?,
        list_id: r.get(1)?,
        title: r.get(2)?,
        description: r.get(3)?,
        position: r.get(4)?,
    })
}

fn fetch_board(conn: &Connection, id: i64) -> AppResult<Board> {
    conn.query_row(
        "SELECT id, title, created_at FROM boards WHERE id = ?1",
        [id],
        board_from_row,
    )
    .optional()?
    .ok_or(AppError::NotFound)
}

fn fetch_list(conn: &Connection, id: i64) -> AppResult<List> {
    conn.query_row(
        "SELECT id, board_id, title, position FROM lists WHERE id = ?1",
        [id],
        list_from_row,
    )
    .optional()?
    .ok_or(AppError::NotFound)
}

fn fetch_card(conn: &Connection, id: i64) -> AppResult<Card> {
    conn.query_row(
        "SELECT id, list_id, title, description, position FROM cards WHERE id = ?1",
        [id],
        card_from_row,
    )
    .optional()?
    .ok_or(AppError::NotFound)
}

/// Returns the ids produced by a `SELECT id ... WHERE parent = ?1 ORDER BY ...` query.
fn ordered_ids(conn: &Connection, sql: &str, parent: i64) -> rusqlite::Result<Vec<i64>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([parent], |r| r.get(0))?;
    rows.collect()
}

// ---------- boards ----------

pub async fn list_boards(State(db): State<Db>) -> AppResult<Json<Vec<Board>>> {
    let conn = db.lock().unwrap();
    let mut stmt = conn.prepare("SELECT id, title, created_at FROM boards ORDER BY id")?;
    let boards = stmt
        .query_map([], board_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Json(boards))
}

pub async fn create_board(
    State(db): State<Db>,
    Json(body): Json<NewTitle>,
) -> AppResult<(StatusCode, Json<Board>)> {
    let title = clean_title(&body.title)?;
    let mut conn = db.lock().unwrap();
    let tx = conn.transaction()?;
    tx.execute("INSERT INTO boards (title) VALUES (?1)", [&title])?;
    let id = tx.last_insert_rowid();
    // Every board starts with three columns: To Do, Doing, Done.
    for (pos, name) in ["Cần làm", "Đang làm", "Hoàn thành"].iter().enumerate() {
        tx.execute(
            "INSERT INTO lists (board_id, title, position) VALUES (?1, ?2, ?3)",
            params![id, name, pos as i64],
        )?;
    }
    let board = fetch_board(&tx, id)?;
    tx.commit()?;
    Ok((StatusCode::CREATED, Json(board)))
}

pub async fn get_board(State(db): State<Db>, Path(id): Path<i64>) -> AppResult<Json<BoardDetail>> {
    let conn = db.lock().unwrap();
    let board = fetch_board(&conn, id)?;

    let mut list_stmt = conn.prepare(
        "SELECT id, board_id, title, position FROM lists
         WHERE board_id = ?1 ORDER BY position, id",
    )?;
    let lists = list_stmt
        .query_map([id], list_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut card_stmt = conn.prepare(
        "SELECT c.id, c.list_id, c.title, c.description, c.position
         FROM cards c JOIN lists l ON l.id = c.list_id
         WHERE l.board_id = ?1 ORDER BY c.position, c.id",
    )?;
    let cards = card_stmt
        .query_map([id], card_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut by_list: HashMap<i64, Vec<Card>> = HashMap::new();
    for card in cards {
        by_list.entry(card.list_id).or_default().push(card);
    }
    let lists = lists
        .into_iter()
        .map(|list| {
            let cards = by_list.remove(&list.id).unwrap_or_default();
            ListWithCards { list, cards }
        })
        .collect();

    Ok(Json(BoardDetail { board, lists }))
}

pub async fn update_board(
    State(db): State<Db>,
    Path(id): Path<i64>,
    Json(body): Json<NewTitle>,
) -> AppResult<Json<Board>> {
    let title = clean_title(&body.title)?;
    let conn = db.lock().unwrap();
    let n = conn.execute(
        "UPDATE boards SET title = ?1 WHERE id = ?2",
        params![title, id],
    )?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(fetch_board(&conn, id)?))
}

pub async fn delete_board(State(db): State<Db>, Path(id): Path<i64>) -> AppResult<StatusCode> {
    let conn = db.lock().unwrap();
    let n = conn.execute("DELETE FROM boards WHERE id = ?1", [id])?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------- lists ----------

pub async fn create_list(
    State(db): State<Db>,
    Path(board_id): Path<i64>,
    Json(body): Json<NewTitle>,
) -> AppResult<(StatusCode, Json<List>)> {
    let title = clean_title(&body.title)?;
    let conn = db.lock().unwrap();
    fetch_board(&conn, board_id)?;
    let pos: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position) + 1, 0) FROM lists WHERE board_id = ?1",
        [board_id],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO lists (board_id, title, position) VALUES (?1, ?2, ?3)",
        params![board_id, title, pos],
    )?;
    let list = fetch_list(&conn, conn.last_insert_rowid())?;
    Ok((StatusCode::CREATED, Json(list)))
}

pub async fn update_list(
    State(db): State<Db>,
    Path(id): Path<i64>,
    Json(body): Json<NewTitle>,
) -> AppResult<Json<List>> {
    let title = clean_title(&body.title)?;
    let conn = db.lock().unwrap();
    let n = conn.execute(
        "UPDATE lists SET title = ?1 WHERE id = ?2",
        params![title, id],
    )?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(fetch_list(&conn, id)?))
}

pub async fn move_list(
    State(db): State<Db>,
    Path(id): Path<i64>,
    Json(body): Json<MoveList>,
) -> AppResult<Json<List>> {
    let mut conn = db.lock().unwrap();
    let tx = conn.transaction()?;
    let list = fetch_list(&tx, id)?;

    let mut ids = ordered_ids(
        &tx,
        "SELECT id FROM lists WHERE board_id = ?1 ORDER BY position, id",
        list.board_id,
    )?;
    ids.retain(|&x| x != id);
    let pos = body.position.clamp(0, ids.len() as i64) as usize;
    ids.insert(pos, id);

    for (i, list_id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE lists SET position = ?1 WHERE id = ?2",
            params![i as i64, list_id],
        )?;
    }
    let list = fetch_list(&tx, id)?;
    tx.commit()?;
    Ok(Json(list))
}

pub async fn delete_list(State(db): State<Db>, Path(id): Path<i64>) -> AppResult<StatusCode> {
    let conn = db.lock().unwrap();
    let n = conn.execute("DELETE FROM lists WHERE id = ?1", [id])?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

// ---------- cards ----------

pub async fn create_card(
    State(db): State<Db>,
    Path(list_id): Path<i64>,
    Json(body): Json<NewCard>,
) -> AppResult<(StatusCode, Json<Card>)> {
    let title = clean_title(&body.title)?;
    check_description(&body.description)?;
    let conn = db.lock().unwrap();
    fetch_list(&conn, list_id)?;
    let pos: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position) + 1, 0) FROM cards WHERE list_id = ?1",
        [list_id],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO cards (list_id, title, description, position) VALUES (?1, ?2, ?3, ?4)",
        params![list_id, title, body.description, pos],
    )?;
    let card = fetch_card(&conn, conn.last_insert_rowid())?;
    Ok((StatusCode::CREATED, Json(card)))
}

pub async fn update_card(
    State(db): State<Db>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateCard>,
) -> AppResult<Json<Card>> {
    let title = body.title.as_deref().map(clean_title).transpose()?;
    if let Some(d) = &body.description {
        check_description(d)?;
    }
    let conn = db.lock().unwrap();
    fetch_card(&conn, id)?;
    if let Some(t) = title {
        conn.execute("UPDATE cards SET title = ?1 WHERE id = ?2", params![t, id])?;
    }
    if let Some(d) = body.description {
        conn.execute(
            "UPDATE cards SET description = ?1 WHERE id = ?2",
            params![d, id],
        )?;
    }
    Ok(Json(fetch_card(&conn, id)?))
}

/// Moves a card to `list_id` at index `position` (0 = top), within the same board.
pub async fn move_card(
    State(db): State<Db>,
    Path(id): Path<i64>,
    Json(body): Json<MoveCard>,
) -> AppResult<Json<Card>> {
    let mut conn = db.lock().unwrap();
    let tx = conn.transaction()?;

    let card = fetch_card(&tx, id)?;
    let src_list = fetch_list(&tx, card.list_id)?;
    let dst_list = fetch_list(&tx, body.list_id)?;
    if src_list.board_id != dst_list.board_id {
        return Err(AppError::BadRequest(
            "Chỉ có thể chuyển thẻ giữa các danh sách trong cùng một bảng".into(),
        ));
    }

    const CARD_IDS: &str = "SELECT id FROM cards WHERE list_id = ?1 ORDER BY position, id";
    let mut src_ids = ordered_ids(&tx, CARD_IDS, src_list.id)?;
    src_ids.retain(|&c| c != id);

    let same_list = src_list.id == dst_list.id;
    let mut dst_ids = if same_list {
        src_ids.clone()
    } else {
        ordered_ids(&tx, CARD_IDS, dst_list.id)?
    };
    let pos = body.position.clamp(0, dst_ids.len() as i64) as usize;
    dst_ids.insert(pos, id);

    let renumber = |ids: &[i64], list_id: i64| -> rusqlite::Result<()> {
        for (i, card_id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE cards SET list_id = ?1, position = ?2 WHERE id = ?3",
                params![list_id, i as i64, card_id],
            )?;
        }
        Ok(())
    };
    if !same_list {
        renumber(&src_ids, src_list.id)?;
    }
    renumber(&dst_ids, dst_list.id)?;

    let card = fetch_card(&tx, id)?;
    tx.commit()?;
    Ok(Json(card))
}

pub async fn delete_card(State(db): State<Db>, Path(id): Path<i64>) -> AppResult<StatusCode> {
    let conn = db.lock().unwrap();
    let n = conn.execute("DELETE FROM cards WHERE id = ?1", [id])?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

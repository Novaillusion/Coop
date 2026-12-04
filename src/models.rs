use serde::{Deserialize, Serialize};

// ---------- Rows returned to the client ----------

#[derive(Debug, Serialize)]
pub struct Board {
    pub id: i64,
    pub title: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct List {
    pub id: i64,
    pub board_id: i64,
    pub title: String,
    pub position: i64,
}

#[derive(Debug, Serialize)]
pub struct Card {
    pub id: i64,
    pub list_id: i64,
    pub title: String,
    pub description: String,
    pub position: i64,
}

#[derive(Debug, Serialize)]
pub struct ListWithCards {
    #[serde(flatten)]
    pub list: List,
    pub cards: Vec<Card>,
}

#[derive(Debug, Serialize)]
pub struct BoardDetail {
    #[serde(flatten)]
    pub board: Board,
    pub lists: Vec<ListWithCards>,
}

// ---------- Request bodies ----------

#[derive(Debug, Deserialize)]
pub struct NewTitle {
    pub title: String,
}

#[derive(Debug, Deserialize)]
pub struct NewCard {
    pub title: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCard {
    pub title: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct MoveList {
    pub position: i64,
}

#[derive(Debug, Deserialize)]
pub struct MoveCard {
    pub list_id: i64,
    pub position: i64,
}

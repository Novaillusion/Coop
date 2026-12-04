mod db;
mod error;
mod handlers;
mod models;

use axum::{
    routing::{get, patch, post},
    Router,
};
use std::sync::{Arc, Mutex};
use tower_http::services::ServeDir;

use crate::handlers as h;

#[tokio::main]
async fn main() {
    let db_path = std::env::var("DATABASE_PATH").unwrap_or_else(|_| "kanban.db".to_string());
    // BIND_ADDR wins; hosting platforms (Render, Railway, Fly…) set PORT and need 0.0.0.0.
    let addr = std::env::var("BIND_ADDR").unwrap_or_else(|_| match std::env::var("PORT") {
        Ok(port) => format!("0.0.0.0:{port}"),
        Err(_) => "127.0.0.1:3000".to_string(),
    });

    let conn = db::open(&db_path).expect("failed to open database");
    let state: db::Db = Arc::new(Mutex::new(conn));

    let api = Router::new()
        .route("/boards", get(h::list_boards).post(h::create_board))
        .route(
            "/boards/:id",
            get(h::get_board)
                .patch(h::update_board)
                .delete(h::delete_board),
        )
        .route("/boards/:id/lists", post(h::create_list))
        .route("/lists/:id", patch(h::update_list).delete(h::delete_list))
        .route("/lists/:id/move", post(h::move_list))
        .route("/lists/:id/cards", post(h::create_card))
        .route("/cards/:id", patch(h::update_card).delete(h::delete_card))
        .route("/cards/:id/move", post(h::move_card));

    // STATIC_DIR wins; otherwise use ./static (release bundles), falling back to the source tree.
    let static_dir = std::env::var("STATIC_DIR").unwrap_or_else(|_| {
        if std::path::Path::new("static/index.html").exists() {
            "static".to_string()
        } else {
            concat!(env!("CARGO_MANIFEST_DIR"), "/static").to_string()
        }
    });

    let app = Router::new()
        .nest("/api", api)
        .fallback_service(ServeDir::new(static_dir))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("failed to bind address");
    println!("Kanban running at http://{addr}  (database: {db_path})");
    axum::serve(listener, app).await.expect("server error");
}

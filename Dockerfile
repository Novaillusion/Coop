# ---- build ----
FROM rust:1-bookworm AS build
WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
RUN cargo build --release

# ---- run ----
FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /app/target/release/rust-kanban /app/rust-kanban
COPY static /app/static

# Mount a persistent volume at /data so boards survive redeploys.
RUN mkdir -p /data
ENV DATABASE_PATH=/data/kanban.db \
    STATIC_DIR=/app/static \
    PORT=8080
EXPOSE 8080
CMD ["/app/rust-kanban"]

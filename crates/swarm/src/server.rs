//! Local dashboard server: WebSocket event stream, state snapshot, static UI.

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::{Html, IntoResponse};
use axum::routing::get;
use axum::{Json, Router};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use swarm_core::events::EventBus;
use tokio::sync::broadcast::error::RecvError;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

const PLACEHOLDER: &str = r#"<!doctype html><meta charset=utf-8><title>swarm-odds</title>
<body style="background:#05060a;color:#9fe;font:14px ui-monospace,monospace;padding:40px">
<h1>swarm-odds</h1><p>The dashboard isn't built yet: <code>cd dashboard &amp;&amp; pnpm i &amp;&amp; pnpm build</code>.</p>
<p>Live events: <code>ws://HOST/events</code> · snapshot: <a style="color:#9fe" href="/api/state">/api/state</a></p>
<pre id=log></pre><script>const l=document.getElementById('log');const ws=new WebSocket(`ws://${location.host}/events`);
ws.onmessage=e=>{l.textContent=(e.data.slice(0,180)+'\n'+l.textContent).slice(0,8000)}</script>"#;

/// Finds `dashboard/dist` next to the working directory or the binary.
pub fn find_dashboard(explicit: Option<PathBuf>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = explicit.into_iter().collect();
    candidates.push(PathBuf::from("dashboard/dist"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(root) = exe
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
        {
            candidates.push(root.join("dashboard/dist"));
        }
    }
    candidates
        .into_iter()
        .find(|p| p.join("index.html").is_file())
}

pub async fn serve(
    bus: Arc<EventBus>,
    port: u16,
    dashboard: Option<PathBuf>,
) -> anyhow::Result<()> {
    let mut app = Router::new()
        .route("/events", get(ws_handler))
        .route(
            "/api/state",
            get(|State(bus): State<Arc<EventBus>>| async move { Json(bus.snapshot()) }),
        )
        .with_state(bus)
        .layer(CorsLayer::permissive());
    app = match &dashboard {
        Some(dir) => app
            .fallback_service(ServeDir::new(dir).fallback(ServeFile::new(dir.join("index.html")))),
        None => app.fallback(|| async { Html(PLACEHOLDER) }),
    };
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(
        "dashboard on http://{addr}  (ui: {})",
        dashboard
            .as_ref()
            .map(|d| d.display().to_string())
            .unwrap_or_else(|| "placeholder".into())
    );
    axum::serve(listener, app).await?;
    Ok(())
}

/// Starts the server in the background; a busy port is logged, not fatal.
pub fn spawn(bus: Arc<EventBus>, port: u16, dashboard: Option<PathBuf>) {
    tokio::spawn(async move {
        if let Err(e) = serve(bus, port, dashboard).await {
            tracing::warn!(error = %e, port, "dashboard server not started");
        }
    });
}

async fn ws_handler(ws: WebSocketUpgrade, State(bus): State<Arc<EventBus>>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| pump(socket, bus))
}

async fn pump(mut socket: WebSocket, bus: Arc<EventBus>) {
    let mut rx = bus.subscribe();
    loop {
        tokio::select! {
            ev = rx.recv() => match ev {
                Ok(line) => {
                    if socket.send(Message::Text(line.as_ref().into())).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Lagged(n)) => tracing::debug!(n, "dashboard client lagged"),
                Err(RecvError::Closed) => break,
            },
            msg = socket.recv() => match msg {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
        }
    }
}

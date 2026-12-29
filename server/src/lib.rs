pub mod library;
pub mod models;
pub mod prompts;

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use include_dir::{include_dir, Dir};
use library::{now, read_json, write, write_json, Library};
use models::{data_url, Ev, Models, Msg, Request as Ask};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{io::AsyncReadExt, sync::broadcast};
use tokio_util::sync::CancellationToken;

static PUBLIC: Dir = include_dir!("$CARGO_MANIFEST_DIR/../public");

const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";

struct Job {
    id: String,
    live: Mutex<(String, String)>,
    tx: broadcast::Sender<Value>,
    cancel: CancellationToken,
}

impl Job {
    fn status(&self, s: &str) {
        let mut live = self.live.lock().unwrap();
        if live.0.is_empty() && live.1 != s {
            live.1 = s.into();
            let _ = self.tx.send(json!({ "status": s }));
        }
    }
    fn delta(&self, t: String) {
        let mut live = self.live.lock().unwrap();
        live.0 += &t;
        live.1.clear();
        let _ = self.tx.send(json!({ "delta": t }));
    }
}

struct App {
    port: u16,
    lib: Arc<Library>,
    models: Models,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    settings: tokio::sync::Mutex<()>,
}

struct Fail(StatusCode, String);
impl From<String> for Fail {
    fn from(e: String) -> Self {
        Fail(StatusCode::UNPROCESSABLE_ENTITY, e)
    }
}
impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        reply(self.0, "application/json", json!({ "error": self.1 }).to_string())
    }
}
type Out = Result<Response, Fail>;

fn missing() -> Fail {
    Fail(StatusCode::NOT_FOUND, "Not found".into())
}

fn reply(status: StatusCode, kind: &str, body: impl Into<Body>) -> Response {
    let mut r = Response::new(body.into());
    *r.status_mut() = status;
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(kind).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
    r
}
fn ok(v: Value) -> Out {
    Ok(reply(StatusCode::OK, "application/json", v.to_string()))
}
fn forever(mut r: Response) -> Out {
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("max-age=31536000, immutable"));
    Ok(r)
}

fn allowed(app: &App, h: &HeaderMap) -> bool {
    let get = |k: &str| h.get(k).and_then(|v| v.to_str().ok());
    let ours = |s: &str| s == format!("127.0.0.1:{}", app.port) || s == format!("localhost:{}", app.port);
    get("host").is_some_and(ours) && get("origin").is_none_or(|o| o.strip_prefix("http://").is_some_and(ours)) && get("sec-fetch-site") != Some("cross-site")
}

async fn handle(State(app): State<Arc<App>>, Query(q): Query<HashMap<String, String>>, req: Request) -> Response {
    if !allowed(&app, req.headers()) {
        return Fail(StatusCode::FORBIDDEN, "Forbidden".into()).into_response();
    }
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let result = match path.strip_prefix("/api/") {
        Some(p) => match to_bytes(req.into_body(), 1 << 30).await {
            Ok(body) => api(app, method, p, q, body).await,
            Err(_) => Err(Fail(StatusCode::PAYLOAD_TOO_LARGE, "That file is too large.".into())),
        },
        None => page(&path),
    };
    result.unwrap_or_else(IntoResponse::into_response)
}

fn page(path: &str) -> Out {
    let name = if path == "/" { "shell.html" } else { path.trim_start_matches('/') };
    let file = PUBLIC.get_file(name).ok_or_else(missing)?;
    let kind = match name.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript",
        Some("css") => "text/css",
        Some("wasm") => "application/wasm",
        Some("woff2") => "font/woff2",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json",
        _ => "application/octet-stream",
    };
    let mut r = reply(StatusCode::OK, kind, file.contents());
    r.headers_mut().insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    Ok(r)
}

fn parse(body: &Bytes) -> Result<Value, Fail> {
    serde_json::from_slice(body).map_err(|_| Fail(StatusCode::BAD_REQUEST, "The request was not valid.".into()))
}

fn snip_file(dir: &Path, sid: &str) -> Option<PathBuf> {
    let ok = !sid.is_empty() && sid.len() <= 40 && sid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    ok.then(|| dir.join("snips").join(sid))
}

async fn api(app: Arc<App>, m: Method, path: &str, q: HashMap<String, String>, body: Bytes) -> Out {
    let parts: Vec<&str> = path.split('/').collect();
    let part = |i: usize| parts.get(i).copied().unwrap_or("");
    let settings = app.lib.root.join("settings.json");
    match (part(0), part(1)) {
        ("ping", _) => return ok(json!({ "app": "sidenote" })),
        ("models", _) => return ok(app.models.list().await),
        ("settings", _) => {
            let _one = app.settings.lock().await;
            let mut cur = read_json(&settings);
            if !cur.is_object() {
                cur = json!({});
            }
            if m == Method::PUT {
                let next = parse(&body)?;
                app.models.set_urls(&next["urls"]).await;
                for (k, v) in next.as_object().into_iter().flatten() {
                    cur[k] = v.clone();
                }
                write_json(&settings, &cur)?;
            }
            cur["urls"] = app.models.urls_json().await;
            return ok(cur);
        }
        ("services", id) => {
            if m == Method::PUT {
                app.models.add_service(&parse(&body)?).await?;
            } else if m == Method::DELETE {
                app.models.remove_service(id).await?;
            }
            return ok(app.models.services_json().await);
        }
        ("docs", "") => {
            if m == Method::POST {
                let name = q.get("name").and_then(|n| n.rsplit(['/', '\\']).next()).filter(|n| !n.is_empty()).unwrap_or("Untitled");
                if body.is_empty() {
                    return Err(Fail(StatusCode::BAD_REQUEST, format!("{name} is empty.")));
                }
                return ok(app.lib.add(name, q.get("path").map(String::as_str), &body).await?);
            }
            let mut all = app.lib.all();
            for d in &mut all {
                let chat = app.lib.dir(d["id"].as_str().unwrap_or("")).map(|p| read_json(&p.join("chat.json")));
                d["messages"] = json!(chat.and_then(|c| c.as_array().map(Vec::len)).unwrap_or(0));
            }
            return ok(json!(all));
        }
        ("docs", _) => {}
        _ => return Err(missing()),
    }

    let id = part(1).to_string();
    let dir = app.lib.dir(&id).ok_or(Fail(StatusCode::NOT_FOUND, "This file is no longer in your library.".into()))?;
    let running = || app.jobs.lock().unwrap().get(&id).cloned();
    let list = |f: &str| match read_json(&dir.join(f)) {
        Value::Null => json!([]),
        v => v,
    };
    match (m.as_str(), part(2)) {
        ("DELETE", "") => {
            if let Some(j) = running() {
                j.cancel.cancel();
            }
            std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
            ok(json!({}))
        }
        ("GET", "") => {
            let mut meta = read_json(&dir.join("meta.json"));
            meta["opened"] = json!(now());
            write_json(&dir.join("meta.json"), &meta)?;
            meta["chat"] = list("chat.json");
            meta["marks"] = list("marks.json");
            meta["view"] = match read_json(&dir.join("view.json")) {
                Value::Null => json!({}),
                v => v,
            };
            meta["running"] = json!(running().is_some());
            ok(meta)
        }
        ("GET", "file" | "converted") => {
            let (file, kind) = if part(2) == "file" { (dir.join("file"), "application/octet-stream".to_string()) } else { app.lib.convert(&dir).await? };
            let mut r = reply(StatusCode::OK, &kind, std::fs::read(file).map_err(|e| e.to_string())?);
            r.headers_mut().insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox"));
            r.headers_mut().insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
            Ok(r)
        }
        ("PUT", "thumb") => {
            if !body.starts_with(&[0xff, 0xd8]) {
                return Err(Fail(StatusCode::BAD_REQUEST, "Expected a JPEG.".into()));
            }
            write(&dir.join("thumb.jpg"), &body)?;
            let mut meta = read_json(&dir.join("meta.json"));
            meta["thumb"] = meta["hash"].clone();
            write_json(&dir.join("meta.json"), &meta)?;
            ok(json!({}))
        }
        ("GET", "thumb") => forever(reply(StatusCode::OK, "image/jpeg", std::fs::read(dir.join("thumb.jpg")).map_err(|_| missing())?)),
        ("PUT", "marks" | "view") => {
            write_json(&dir.join(format!("{}.json", part(2))), &parse(&body)?)?;
            ok(json!({}))
        }
        ("DELETE", "chat") => {
            if running().is_some() {
                return Err(Fail(StatusCode::CONFLICT, "Stop the current answer first.".into()));
            }
            let _ = std::fs::remove_file(dir.join("chat.json"));
            let _ = std::fs::remove_dir_all(dir.join("snips"));
            std::fs::create_dir_all(dir.join("snips")).map_err(|e| e.to_string())?;
            ok(json!({}))
        }
        ("POST", "ask") => ask(app.clone(), id.clone(), dir.clone(), parse(&body)?),
        ("POST", "stop") => {
            if let Some(j) = running() {
                j.cancel.cancel();
            }
            ok(json!({}))
        }
        ("GET", "stream") => Ok(stream(running())),
        ("GET", "snips") => {
            let data = snip_file(&dir, part(3)).and_then(|f| std::fs::read(f).ok()).ok_or_else(missing)?;
            let kind = if data.first() == Some(&0x89) { "image/png" } else { "image/jpeg" };
            forever(reply(StatusCode::OK, kind, data))
        }
        _ => Err(missing()),
    }
}

fn recent(dir: &Path, chat: &[Value]) -> Vec<Msg> {
    let failed = |m: Option<&Value>| m.is_some_and(|m| m["error"].is_string() && m["text"].as_str().unwrap_or("").is_empty());
    let mut out: Vec<(Msg, &Value)> = vec![];
    let mut chars = 0;
    for (i, m) in chat.iter().enumerate().rev() {
        if failed(Some(m)) || failed(chat.get(i + 1)) {
            continue;
        }
        let user = m["role"] == "user";
        let text = m["prompt"].as_str().filter(|_| user).or(m["text"].as_str()).unwrap_or("");
        if text.is_empty() {
            continue;
        }
        chars += text.len();
        if !out.is_empty() && (out.len() >= 14 || chars > 24000) {
            break;
        }
        out.push((Msg { user, text: text.into(), images: vec![] }, &m["snips"]));
    }
    let mut left = 2;
    for (msg, snips) in &mut out {
        let Some(list) = snips.as_array().filter(|s| !s.is_empty()) else { continue };
        if left == 0 {
            break;
        }
        left -= 1;
        for s in list {
            if let (Some(kind), Some(f)) = (s["image"].as_str(), snip_file(dir, s["id"].as_str().unwrap_or(""))) {
                if let Ok(data) = std::fs::read(f) {
                    msg.images.push(format!("data:{kind};base64,{}", B64.encode(data)));
                }
            }
        }
    }
    out.reverse();
    let skip = out.iter().position(|m| m.0.user).unwrap_or(0);
    out.into_iter().skip(skip).map(|m| m.0).collect()
}

fn ask(app: Arc<App>, id: String, dir: PathBuf, input: Value) -> Out {
    if input["model"].as_str().unwrap_or("").is_empty() {
        return Err(Fail(StatusCode::BAD_REQUEST, "Pick a model first.".into()));
    }
    let job = Arc::new(Job { id: uuid::Uuid::new_v4().to_string(), live: Mutex::new((String::new(), "Starting".into())), tx: broadcast::channel(4096).0, cancel: CancellationToken::new() });
    {
        let mut jobs = app.jobs.lock().unwrap();
        if jobs.contains_key(&id) {
            return Err(Fail(StatusCode::CONFLICT, "An answer is still being written for this file.".into()));
        }
        jobs.insert(id.clone(), job.clone());
    }
    let start = || -> Result<(Vec<Value>, Value), String> {
        let mut snips = vec![];
        for s in input["snips"].as_array().into_iter().flatten() {
            let sid = uuid::Uuid::new_v4().to_string();
            let image = s["image"].as_str().and_then(data_url).filter(|(k, _)| ["image/png", "image/jpeg"].contains(k));
            if let Some((_, body)) = image {
                let data = B64.decode(body).map_err(|e| e.to_string())?;
                std::fs::write(dir.join("snips").join(&sid), data).map_err(|e| e.to_string())?;
            }
            let text: String = s["text"].as_str().unwrap_or("").chars().take(20000).collect();
            snips.push(json!({ "id": sid, "n": s["n"], "rect": s["rect"], "label": s["label"], "text": text, "image": image.map(|i| i.0) }));
        }
        let text = input["text"].as_str().unwrap_or("");
        let scan = input["kind"] == "scan";
        let prompt = if scan { prompts::scan() } else { prompts::ask(text, &snips, &input["here"]) };
        let user = json!({ "id": uuid::Uuid::new_v4().to_string(), "role": "user", "text": text, "kind": if scan { "scan" } else { "ask" }, "snips": snips, "at": now(), "prompt": prompt });
        let mut chat = read_json(&dir.join("chat.json")).as_array().cloned().unwrap_or_default();
        chat.push(user.clone());
        write_json(&dir.join("chat.json"), &json!(chat))?;
        Ok((chat, user))
    };
    let (chat, user) = start().inspect_err(|_| {
        app.jobs.lock().unwrap().remove(&id);
    })?;
    let out = json!({ "user": user, "job": job.id });
    tokio::spawn(work(app, id, dir, job, input, chat));
    ok(out)
}

async fn work(app: Arc<App>, id: String, dir: PathBuf, job: Arc<Job>, mut input: Value, mut chat: Vec<Value>) {
    let model = input["model"].as_str().unwrap_or("").to_string();
    let name = read_json(&dir.join("meta.json"))["name"].as_str().unwrap_or("").to_string();
    let live = |e: Ev| match e {
        Ev::Delta(t) => job.delta(t),
        Ev::Status(s) => job.status(&s),
    };
    let context = input["context"].take();
    let chunks: Vec<String> = input["chunks"].as_array().into_iter().flatten().filter_map(|c| c.as_str().map(String::from)).collect();
    let run = async {
        if chunks.len() > 1 {
            let mut notes = vec![];
            for (i, part) in chunks.iter().enumerate() {
                if job.cancel.is_cancelled() {
                    return Ok(());
                }
                job.status(&format!("Reading part {} of {}", i + 1, chunks.len()));
                let note = Mutex::new(String::new());
                let keep = |e: Ev| {
                    if let Ev::Delta(t) = e {
                        note.lock().unwrap().push_str(&t);
                    }
                };
                let msgs = [Msg { user: true, text: part.clone(), images: vec![] }];
                app.models.run(&model, Ask { model: "", system: &prompts::chunk(&name), messages: &msgs, cancel: &job.cancel, emit: &keep }).await?;
                notes.push(note.into_inner().unwrap());
            }
            if job.cancel.is_cancelled() {
                return Ok(());
            }
            job.status("Putting it together");
            let msgs = [Msg { user: true, text: prompts::merge(&notes), images: vec![] }];
            return app.models.run(&model, Ask { model: "", system: &prompts::system(&name, "", "notes"), messages: &msgs, cancel: &job.cancel, emit: &live }).await;
        }
        let mut msgs = if input["kind"] == "scan" { vec![Msg { user: true, text: prompts::scan(), images: vec![] }] } else { recent(&dir, &chat) };
        if let Some(last) = msgs.last_mut() {
            last.images.extend(input["pageImages"].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(String::from)));
        }
        let system = prompts::system(&name, context.as_str().unwrap_or(""), input["scope"].as_str().unwrap_or(""));
        app.models.run(&model, Ask { model: "", system: &system, messages: &msgs, cancel: &job.cancel, emit: &live }).await
    };
    let result = run.await;
    let text = job.live.lock().unwrap().0.clone();
    let mut answer = json!({ "id": job.id, "role": "assistant", "model": model, "modelName": input["modelName"], "at": now(), "text": text });
    if job.cancel.is_cancelled() {
        answer["stopped"] = json!(true);
    } else if let Err(e) = result {
        answer["error"] = json!(e);
    } else if text.is_empty() {
        answer["error"] = json!("The model sent back an empty answer.");
    }
    if dir.is_dir() && (!text.is_empty() || answer["error"].is_string()) {
        chat.push(answer.clone());
        if let Err(e) = write_json(&dir.join("chat.json"), &json!(chat)) {
            answer["error"] = json!(e);
        }
    }
    app.jobs.lock().unwrap().remove(&id);
    let _live = job.live.lock().unwrap();
    let _ = job.tx.send(json!({ "done": answer }));
}

fn stream(job: Option<Arc<Job>>) -> Response {
    let line = |v: &Value| Ok::<_, std::convert::Infallible>(format!("data: {v}\n\n"));
    let body = async_stream::stream! {
        let Some(job) = job else {
            yield line(&json!({ "done": null }));
            return;
        };
        let state = |j: &Job| { let l = j.live.lock().unwrap(); (json!({ "text": l.0, "status": l.1 }), j.tx.subscribe()) };
        let (first, mut rx) = state(&job);
        yield line(&first);
        loop {
            match rx.recv().await {
                Ok(v) => {
                    let done = v.get("done").is_some();
                    yield line(&v);
                    if done { return; }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let (again, next) = state(&job);
                    rx = next;
                    yield line(&again);
                }
                Err(_) => { yield line(&json!({ "done": null })); return; }
            }
        }
    };
    reply(StatusCode::OK, "text/event-stream", Body::from_stream(body))
}

pub async fn start_embedded() -> Result<(u16, Arc<Library>), String> {
    let lib = Arc::new(Library::open()?);
    let models = Models::new(&lib.root);
    models.set_urls(&read_json(&lib.root.join("settings.json"))["urls"]).await;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let app = Arc::new(App { port, lib: lib.clone(), models, jobs: Default::default(), settings: Default::default() });
    let router = Router::new().fallback(handle).with_state(app);
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Ok((port, lib))
}

pub async fn run_cli() {
    let port: u16 = std::env::var("SIDENOTE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4317);
    let lib = Arc::new(Library::open().unwrap_or_else(|e| {
        eprintln!("The library folder could not be opened: {e}");
        std::process::exit(1)
    }));
    let models = Models::new(&lib.root);
    models.set_urls(&read_json(&lib.root.join("settings.json"))["urls"]).await;
    let app = Arc::new(App { port, lib, models, jobs: Default::default(), settings: Default::default() });
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap_or_else(|e| {
        eprintln!("Port {port} is not available: {e}");
        std::process::exit(1)
    });
    if std::env::var_os("SIDENOTE_CHILD").is_some() {
        let app = app.clone();
        tokio::spawn(async move {
            let mut b = [0u8; 64];
            let mut stdin = tokio::io::stdin();
            while matches!(stdin.read(&mut b).await, Ok(n) if n > 0) {}
            let jobs: Vec<_> = app.jobs.lock().unwrap().values().cloned().collect();
            jobs.iter().for_each(|j| j.cancel.cancel());
            if !jobs.is_empty() {
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
            std::process::exit(0);
        });
    }
    println!("Listening on http://127.0.0.1:{port}/");
    let router = Router::new().fallback(handle).with_state(app);
    axum::serve(listener, router).await.expect("server");
}

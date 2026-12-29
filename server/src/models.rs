use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::StreamExt;
use regex_lite::Regex;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::LazyLock,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{Mutex, OnceCell, RwLock},
};
use tokio_util::sync::CancellationToken;

pub type Res<T> = Result<T, String>;

pub enum Ev {
    Delta(String),
    Status(String),
}
pub type Emit<'a> = &'a (dyn Fn(Ev) + Send + Sync);

#[derive(Clone)]
pub struct Msg {
    pub user: bool,
    pub text: String,
    pub images: Vec<String>,
}

pub struct Request<'a> {
    pub model: &'a str,
    pub system: &'a str,
    pub messages: &'a [Msg],
    pub cancel: &'a CancellationToken,
    pub emit: Emit<'a>,
}

pub struct Models {
    http: reqwest::Client,
    known: RwLock<HashMap<String, Value>>,
    agy: Mutex<Option<Vec<Value>>>,
    codex: Mutex<Option<Vec<Value>>>,
    web: reqwest::Client,
    services: RwLock<Services>,
    keys: PathBuf,
    pub urls: RwLock<[String; 2]>,
}

#[derive(Default)]
struct Services {
    list: serde_json::Map<String, Value>,
    cache: HashMap<String, (std::time::Instant, Vec<Value>)>,
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn command(bin: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(bin);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

static SEARCH: OnceCell<String> = OnceCell::const_new();

#[cfg(unix)]
async fn search_path() -> &'static str {
    SEARCH
        .get_or_init(|| async {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
            let ask = Command::new(shell).args(["-ilc", "printf '@@%s@@' \"$PATH\""]).stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).output();
            let found = match tokio::time::timeout(Duration::from_secs(4), ask).await {
                Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).split("@@").nth(1).unwrap_or("").to_string(),
                _ => String::new(),
            };
            let home = home();
            let mut dirs: Vec<PathBuf> = std::env::split_paths(&found).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())).collect();
            for d in [".local/bin", ".homebrew/bin", "bin", ".npm-global/bin", ".claude/local", ".gemini/bin", ".antigravity/bin", ".bun/bin", ".volta/bin"] {
                dirs.push(home.join(d));
            }
            if let Ok(list) = std::fs::read_dir(home.join(".nvm/versions/node")) {
                dirs.extend(list.flatten().map(|e| e.path().join("bin")));
            }
            dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/Applications/LibreOffice.app/Contents/MacOS"].map(PathBuf::from));
            let mut seen = std::collections::HashSet::new();
            dirs.retain(|d| !d.as_os_str().is_empty() && seen.insert(d.clone()));
            std::env::join_paths(dirs).unwrap_or_default().to_string_lossy().into_owned()
        })
        .await
}

#[cfg(windows)]
async fn search_path() -> &'static str {
    SEARCH
        .get_or_init(|| async {
            let mut dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
            let home = home();
            for d in [".local\\bin", ".cargo\\bin", "bin", ".claude\\local", ".gemini\\bin", ".antigravity\\bin", ".bun\\bin", ".volta\\bin", "scoop\\shims"] {
                dirs.push(home.join(d));
            }
            if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
                dirs.push(appdata.join("npm"));
            }
            if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
                for d in ["Programs\\Antigravity\\bin", "Programs\\claude", "Microsoft\\WinGet\\Links", "Programs\\Ollama"] {
                    dirs.push(local.join(d));
                }
            }
            for env_key in ["ProgramFiles", "ProgramFiles(x86)"] {
                if let Some(pf) = std::env::var_os(env_key).map(PathBuf::from) {
                    dirs.push(pf.join("nodejs"));
                    dirs.push(pf.join("LibreOffice\\program"));
                }
            }
            let mut seen = std::collections::HashSet::new();
            dirs.retain(|d| !d.as_os_str().is_empty() && seen.insert(d.clone()));
            std::env::join_paths(dirs).unwrap_or_default().to_string_lossy().into_owned()
        })
        .await
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| "/".into())
}

pub async fn which(name: &str) -> Option<PathBuf> {
    #[cfg(unix)]
    {
        std::env::split_paths(search_path().await).map(|d| d.join(name)).find(|p| p.is_file())
    }
    #[cfg(windows)]
    {
        let candidates = [format!("{name}.exe"), format!("{name}.cmd"), format!("{name}.bat"), name.to_string()];
        for d in std::env::split_paths(search_path().await) {
            for c in &candidates {
                let p = d.join(c);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }
}

pub async fn exec(bin: &Path, args: &[&str], seconds: u64) -> Res<String> {
    let mut cmd = command(bin);
    let run = cmd.args(args).env("PATH", search_path().await).stdin(Stdio::null()).kill_on_drop(true).output();
    let out = tokio::time::timeout(Duration::from_secs(seconds), run).await.map_err(|_| "It took too long.".to_string())?.map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(tail(&String::from_utf8_lossy(&out.stderr), 600))
    }
}

fn tail(s: &str, n: usize) -> String {
    let t = s.trim();
    t.chars().skip(t.chars().count().saturating_sub(n)).collect()
}

pub struct Temp(pub PathBuf);
impl Temp {
    pub fn new() -> Res<Temp> {
        let dir = std::env::temp_dir().join(format!("sidenote-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
        Ok(Temp(dir))
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Cli<'a> {
    bin: &'a Path,
    env: Vec<(&'static str, String)>,
    input: String,
    dir: &'a Path,
    cancel: &'a CancellationToken,
}

impl Cli<'_> {
    async fn once(&self, args: &[String], on: &mut (dyn FnMut(&Value) -> Res<()> + Send)) -> Res<()> {
        let mut cmd = command(self.bin);
        cmd.args(args)
            .current_dir(self.dir)
            .env("PATH", search_path().await)
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .envs(self.env.iter().map(|(k, v)| (*k, v.as_str())))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        let pid = child.id();
        let mut stdin = child.stdin.take().unwrap();
        let input = self.input.clone();
        tokio::spawn(async move {
            let _ = stdin.write_all(input.as_bytes()).await;
        });
        let mut err = child.stderr.take().unwrap();
        let errors = tokio::spawn(async move {
            let mut b = vec![];
            let _ = err.read_to_end(&mut b).await;
            String::from_utf8_lossy(&b).into_owned()
        });
        let mut lines = BufReader::new(child.stdout.take().unwrap()).split(b'\n');
        let mut failure = None;
        loop {
            tokio::select! {
                _ = self.cancel.cancelled() => {
                    #[cfg(unix)]
                    {
                        if let Some(g) = pid.map(|p| p as i32) { unsafe { libc::kill(-g, libc::SIGTERM); } }
                        if tokio::time::timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                            if let Some(g) = pid.map(|p| p as i32) { unsafe { libc::kill(-g, libc::SIGKILL); } }
                        }
                    }
                    #[cfg(windows)]
                    {
                        if let Some(p) = pid {
                            let mut tk = command(Path::new("taskkill"));
                            let _ = tk.args(["/F", "/T", "/PID", &p.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().await;
                        }
                        let _ = child.kill().await;
                    }
                    return Ok(());
                }
                line = lines.next_segment() => match line {
                    Ok(Some(l)) => if let Ok(v) = serde_json::from_slice::<Value>(&l) {
                        if let Err(e) = on(&v) { failure.get_or_insert(e); }
                    },
                    _ => break,
                }
            }
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if let Some(e) = failure {
            return Err(e);
        }
        if !status.success() {
            let text = tail(&errors.await.unwrap_or_default(), 800);
            return Err(if text.is_empty() { format!("{} stopped unexpectedly ({status}).", self.bin.file_name().unwrap_or_default().to_string_lossy()) } else { text });
        }
        Ok(())
    }

    async fn run(&self, mut args: Vec<String>, on: &mut (dyn FnMut(&Value) -> Res<()> + Send)) -> Res<()> {
        static UNKNOWN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?i)(?:unknown (?:option|argument|flag)s?|unexpected argument|flag provided but not defined)[:\s]*['"]?-+([\w-]+)"#).unwrap());
        for _ in 0..6 {
            let Err(e) = self.once(&args, on).await else { return Ok(()) };
            let Some(at) = UNKNOWN.captures(&e).and_then(|c| args.iter().position(|a| *a == format!("--{}", &c[1]))) else { return Err(e) };
            let has_value = args.get(at + 1).is_some_and(|a| !a.starts_with("--"));
            args.drain(at..at + 1 + has_value as usize);
        }
        Err("This version of the command line tool is too old. Update it and try again.".into())
    }
}

fn transcript(m: &[Msg]) -> String {
    let (last, past) = m.split_last().expect("a question");
    if past.is_empty() {
        return last.text.clone();
    }
    let lines: Vec<String> = past.iter().map(|m| format!("{}: {}", if m.user { "Reader" } else { "Tutor" }, m.text)).collect();
    format!("Conversation so far:\n\n{}\n\n---\n\nThe reader now says:\n\n{}", lines.join("\n\n"), last.text)
}

pub fn data_url(u: &str) -> Option<(&str, &str)> {
    let (kind, body) = u.strip_prefix("data:")?.split_once(";base64,")?;
    kind.starts_with("image/").then_some((kind, body))
}

fn images(m: &[Msg]) -> Vec<(&str, &str)> {
    m.iter().flat_map(|m| &m.images).filter_map(|u| data_url(u)).collect()
}

fn save_images(dir: &Path, list: &[(&str, &str)]) -> Res<Vec<String>> {
    list.iter()
        .enumerate()
        .map(|(i, (kind, body))| {
            let name = format!("image-{}.{}", i + 1, if *kind == "image/jpeg" { "jpg" } else { "png" });
            std::fs::write(dir.join(&name), B64.decode(body).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            Ok(name)
        })
        .collect()
}

fn strings(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

fn model(id: &str, name: &str) -> Value {
    json!({ "id": id, "name": name, "vision": true, "budget": 400000 })
}

fn host(url: &str) -> &str {
    url.split("://").nth(1).unwrap_or(url)
}

fn budget(ctx: u64, keep: u64) -> u64 {
    ((ctx.saturating_sub(keep) as f64 * 2.5) as u64).max(4000)
}

impl Models {
    pub fn new(root: &Path) -> Self {
        let keys = root.join("services.json");
        let list = std::fs::read(&keys).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Models {
            codex: Default::default(),
            web: reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).build().expect("http client"),
            services: RwLock::new(Services { list, cache: HashMap::new() }),
            keys,
            http: reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(3)).build().expect("http client"),
            known: Default::default(),
            agy: Default::default(),
            urls: RwLock::new(["http://127.0.0.1:11434".into(), "http://127.0.0.1:1234".into()]),
        }
    }

    pub async fn set_urls(&self, v: &Value) {
        let mut urls = self.urls.write().await;
        for (i, k) in ["ollama", "lmstudio"].iter().enumerate() {
            if let Some(u) = v[*k].as_str().filter(|u| u.starts_with("http://") || u.starts_with("https://")) {
                urls[i] = u.trim_end_matches('/').to_string();
            }
        }
    }

    pub async fn urls_json(&self) -> Value {
        let u = self.urls.read().await;
        json!({ "ollama": u[0], "lmstudio": u[1] })
    }

    pub async fn list(&self) -> Value {
        let (claude, codex, gemini, agy, ollama, lm, api) = tokio::join!(self.list_claude(), self.list_codex(), self.list_gemini(), self.list_agy(), self.list_ollama(), self.list_lmstudio(), self.list_api());
        let groups = [("claude", "Claude CLI", claude), ("codex", "Codex CLI", codex), ("antigravity", "Antigravity CLI", agy), ("gemini", "Gemini CLI", gemini), ("ollama", "Ollama", ollama), ("lmstudio", "LM Studio", lm), ("api", "API", api)];
        let mut known = HashMap::new();
        let out: Vec<Value> = groups
            .into_iter()
            .map(|(id, name, r)| match r {
                Ok(models) => {
                    for m in &models {
                        known.insert(format!("{id}:{}", m["id"].as_str().unwrap_or("")), m.clone());
                    }
                    json!({ "id": id, "name": name, "models": models })
                }
                Err(note) => json!({ "id": id, "name": name, "models": [], "note": note }),
            })
            .collect();
        *self.known.write().await = known;
        json!(out)
    }

    async fn list_claude(&self) -> Res<Vec<Value>> {
        which("claude").await.ok_or("The claude command was not found.")?;
        Ok(vec![model("sonnet", "Claude Sonnet"), model("opus", "Claude Opus"), model("haiku", "Claude Haiku"), model("fable", "Claude Fable")])
    }

    async fn list_codex(&self) -> Res<Vec<Value>> {
        let bin = which("codex").await.ok_or("The codex command was not found.")?;
        let mut cache = self.codex.lock().await;
        if cache.is_none() {
            let out = exec(&bin, &["debug", "models"], 15).await.unwrap_or_default();
            let all: Value = serde_json::from_str(&out).unwrap_or(Value::Null);
            let mut list = vec![];
            for m in all["models"].as_array().into_iter().flatten().filter(|m| m["visibility"] == "list") {
                let (Some(slug), name) = (m["slug"].as_str(), m["display_name"].as_str()) else { continue };
                let sees = m["input_modalities"].as_array().is_none_or(|a| a.iter().any(|k| k == "image"));
                let efforts: Vec<&str> = m["supported_reasoning_levels"].as_array().into_iter().flatten().filter_map(|l| l["effort"].as_str()).filter(|e| ["low", "medium", "high", "xhigh", "max"].contains(e)).collect();
                let name = name.unwrap_or(slug);
                let about = m["description"].as_str().unwrap_or("").trim_end_matches('.');
                if efforts.is_empty() {
                    let mut v = model(slug, name);
                    v["vision"] = json!(sees);
                    v["about"] = json!(about);
                    list.push(v);
                }
                for e in efforts {
                    let mut v = model(&format!("{slug}@{e}"), name);
                    v["vision"] = json!(sees);
                    v["about"] = json!(about);
                    v["effort"] = json!(e);
                    v["base"] = json!(name);
                    list.push(v);
                }
            }
            if !list.is_empty() {
                *cache = Some(list);
            }
        }
        Ok(cache.clone().unwrap_or_else(|| vec![model("default", "GPT (default)")]))
    }

    async fn list_gemini(&self) -> Res<Vec<Value>> {
        which("gemini").await.ok_or("The gemini command was not found.")?;
        Ok(vec![model("auto", "Gemini (auto)"), model("pro", "Gemini Pro"), model("flash", "Gemini Flash"), model("flash-lite", "Gemini Flash Lite")])
    }

    async fn list_agy(&self) -> Res<Vec<Value>> {
        let bin = which("agy").await.ok_or("The agy command was not found.")?;
        let mut cache = self.agy.lock().await;
        if cache.is_none() {
            static COLOR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*m").unwrap());
            static KIND: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)gemini|claude|gpt|gemma").unwrap());
            static GAP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s{2,}|\t").unwrap());
            static EFFORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"-(low|medium|high|xhigh)$").unwrap());
            static TAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\s*\((?:low|medium|high|xhigh)\)$").unwrap());
            if let Ok(out) = exec(&bin, &["models"], 15).await {
                let list: Vec<Value> = COLOR
                    .replace_all(&out, "")
                    .lines()
                    .map(|l| l.trim_start_matches(|c: char| c.is_whitespace() || "*-•>".contains(c)).trim().to_string())
                    .filter(|l| !l.ends_with(':') && KIND.is_match(l))
                    .map(|l| {
                        let mut parts = GAP.splitn(&l, 2);
                        let id = parts.next().unwrap_or("").to_string();
                        let name = parts.next().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&id).to_string();
                        let mut m = model(&id, &name);
                        if let Some(c) = EFFORT.captures(&id) {
                            m["effort"] = json!(&c[1]);
                            m["base"] = json!(EFFORT.replace(&TAIL.replace(&name, ""), ""));
                        }
                        m
                    })
                    .collect();
                if !list.is_empty() {
                    *cache = Some(list);
                }
            }
        }
        Ok(cache.clone().unwrap_or_else(|| vec![model("default", "Antigravity (default)")]))
    }

    async fn get(&self, url: String) -> Res<Value> {
        let r = self.http.get(url).timeout(Duration::from_millis(1500)).send().await.map_err(|e| e.to_string())?;
        r.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())
    }

    async fn list_ollama(&self) -> Res<Vec<Value>> {
        let url = self.urls.read().await[0].clone();
        let tags = self.get(format!("{url}/api/tags")).await.map_err(|_| format!("Not running at {}.", host(&url)))?;
        let shows = tags["models"].as_array().cloned().unwrap_or_default().into_iter().filter_map(|m| m["name"].as_str().map(String::from)).map(|name| {
            let ask = self.http.post(format!("{url}/api/show")).json(&json!({ "model": name })).timeout(Duration::from_secs(4)).send();
            async move {
                let info: Value = match ask.await {
                    Ok(r) => r.json().await.unwrap_or(Value::Null),
                    Err(_) => Value::Null,
                };
                let caps: Vec<&str> = info["capabilities"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                if !caps.is_empty() && !caps.contains(&"completion") {
                    return None;
                }
                let ctx = info["model_info"].as_object().and_then(|o| o.iter().find(|(k, _)| k.ends_with(".context_length"))).and_then(|(_, v)| v.as_u64()).unwrap_or(8192);
                Some(json!({ "id": name, "name": name, "vision": caps.contains(&"vision"), "ctx": ctx, "budget": budget(ctx.min(16384), 4500) }))
            }
        });
        Ok(futures_util::future::join_all(shows).await.into_iter().flatten().collect())
    }

    async fn list_lmstudio(&self) -> Res<Vec<Value>> {
        let url = self.urls.read().await[1].clone();
        let list = match self.get(format!("{url}/api/v0/models")).await {
            Ok(v) if v["data"].is_array() => v,
            _ => self.get(format!("{url}/v1/models")).await.map_err(|_| format!("Not running at {}.", host(&url)))?,
        };
        Ok(list["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["type"] != "embeddings" && !m["id"].as_str().unwrap_or("embed").to_lowercase().contains("embed"))
            .map(|m| {
                let ctx = m["loaded_context_length"].as_u64().unwrap_or_else(|| m["max_context_length"].as_u64().unwrap_or(8192).min(8192));
                json!({ "id": m["id"], "name": m["id"], "vision": m["type"] == "vlm", "ctx": ctx, "budget": budget(ctx, 3000) })
            })
            .collect())
    }

    pub async fn services_json(&self) -> Value {
        json!(self.services.read().await.list.iter().map(|(id, s)| json!({ "id": id, "name": s["name"], "url": s["url"] })).collect::<Vec<_>>())
    }

    pub async fn add_service(&self, v: &Value) -> Res<()> {
        let id = v["id"].as_str().unwrap_or("");
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
            return Err("Give the service a name.".into());
        }
        let url = v["url"].as_str().unwrap_or("").trim().trim_end_matches('/').to_string();
        let name = host(&url).split(['/', ':']).next().unwrap_or("");
        let near = name == "localhost" || ["127.", "10.", "192.168."].iter().any(|p| name.starts_with(p));
        if name.is_empty() || !(url.starts_with("https://") || url.starts_with("http://") && near) {
            return Err("The address has to start with https://".into());
        }
        let entry = json!({ "name": v["name"], "url": url, "key": v["key"].as_str().unwrap_or("").trim() });
        let found = self.fetch_service(id, &entry).await?;
        if found.is_empty() {
            return Err("The service answered, but lists no chat models.".into());
        }
        let mut s = self.services.write().await;
        s.list.insert(id.into(), entry);
        s.cache.insert(id.into(), (std::time::Instant::now(), found));
        self.save_services(&s)
    }

    pub async fn remove_service(&self, id: &str) -> Res<()> {
        let mut s = self.services.write().await;
        s.list.remove(id);
        s.cache.remove(id);
        self.save_services(&s)
    }

    fn save_services(&self, s: &Services) -> Res<()> {
        use std::io::Write;
        let tmp = self.keys.with_extension("tmp");
        let _ = std::fs::remove_file(&tmp);
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(json!(s.list).to_string().as_bytes()).and_then(|_| std::fs::rename(&tmp, &self.keys)).map_err(|e| e.to_string())
    }

    async fn fetch_service(&self, id: &str, s: &Value) -> Res<Vec<Value>> {
        static SKIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)embed|whisper|tts|audio|realtime|transcri|moderation|dall-e|image|sora|rerank|davinci|babbage|instruct-0914|guard").unwrap());
        let url = s["url"].as_str().unwrap_or("");
        let r = self.web.get(format!("{url}/models")).bearer_auth(s["key"].as_str().unwrap_or("")).timeout(Duration::from_secs(12)).send().await.map_err(|_| format!("Nothing answered at {}.", host(url)))?;
        match r.status().as_u16() {
            200..=299 => {}
            401 | 403 => return Err(format!("{} did not accept this key.", host(url))),
            n => return Err(format!("{} answered with error {n}.", host(url))),
        }
        let v: Value = r.json().await.map_err(|_| format!("{} did not send a list of models. Check the address.", host(url)))?;
        let mut out: Vec<Value> = v["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| {
                let name = m["id"].as_str().filter(|n| !SKIP.is_match(n))?;
                let sees = m["architecture"]["input_modalities"].as_array().map(|a| a.iter().any(|k| k == "image")).or(m["capabilities"]["vision"].as_bool()).unwrap_or(!name.contains("deepseek"));
                let ctx = m["context_length"].as_u64().or(m["max_context_length"].as_u64()).unwrap_or(128_000);
                let shown = m["name"].as_str().unwrap_or(name);
                Some(json!({ "id": format!("{id}/{name}"), "name": shown, "about": s["name"], "vision": sees, "budget": budget(ctx, 4000).min(400_000) }))
            })
            .collect();
        out.sort_by_key(|m| m["name"].as_str().unwrap_or("").to_lowercase());
        Ok(out)
    }

    async fn list_api(&self) -> Res<Vec<Value>> {
        let list = self.services.read().await.list.clone();
        if list.is_empty() {
            return Err("No service added yet.".into());
        }
        let each = list.iter().map(|(id, s)| async move {
            if let Some((at, m)) = self.services.read().await.cache.get(id) {
                if at.elapsed() < Duration::from_secs(600) {
                    return Ok(m.clone());
                }
            }
            let m = self.fetch_service(id, s).await?;
            self.services.write().await.cache.insert(id.clone(), (std::time::Instant::now(), m.clone()));
            Ok::<_, String>(m)
        });
        let (good, bad): (Vec<_>, Vec<_>) = futures_util::future::join_all(each).await.into_iter().partition(Result::is_ok);
        let models: Vec<Value> = good.into_iter().flatten().flatten().collect();
        match bad.into_iter().next() {
            Some(Err(e)) if models.is_empty() => Err(e),
            _ => Ok(models),
        }
    }

    pub async fn run(&self, reference: &str, mut r: Request<'_>) -> Res<()> {
        let (provider, id) = reference.split_once(':').ok_or("Pick a model first.")?;
        r.model = id;
        match provider {
            "claude" => claude(r).await,
            "codex" => codex(r).await,
            "gemini" => gemini(r).await,
            "antigravity" => antigravity(r).await,
            "ollama" | "lmstudio" | "api" => {
                if !self.known.read().await.contains_key(reference) {
                    self.list().await;
                }
                let info = self.known.read().await.get(reference).cloned().unwrap_or(Value::Null);
                let cancel = r.cancel.clone();
                tokio::select! {
                    _ = cancel.cancelled() => Ok(()),
                    out = async { match provider {
                        "ollama" => self.ollama(r, info).await,
                        "lmstudio" => {
                            let url = format!("{}/v1", self.urls.read().await[1]);
                            self.completions(&self.http, &url, None, r, info).await
                        }
                        _ => {
                            let (service, name) = r.model.split_once('/').ok_or("Pick a model first.")?;
                            let s = self.services.read().await.list.get(service).cloned().ok_or("This service was removed. Pick another model.")?;
                            r.model = name;
                            self.completions(&self.web, s["url"].as_str().unwrap_or(""), s["key"].as_str().filter(|k| !k.is_empty()), r, info).await
                        }
                    } } => out,
                }
            }
            _ => Err("Pick a model first.".into()),
        }
    }

    async fn post(&self, http: &reqwest::Client, url: &str, path: &str, key: Option<&str>, body: Value) -> Res<reqwest::Response> {
        let mut q = http.post(format!("{url}{path}")).json(&body);
        if let Some(k) = key {
            q = q.bearer_auth(k);
        }
        let hint = if key.is_some() { "Check your connection" } else { "Start the model server" };
        let r = q.send().await.map_err(|_| format!("Nothing answered at {}. {hint} and try again.", host(url).trim_end_matches("/v1")))?;
        if r.status().is_success() {
            return Ok(r);
        }
        let text = r.text().await.unwrap_or_default();
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        Err(v["error"]["message"].as_str().or(v["error"].as_str()).unwrap_or(&text).chars().take(500).collect())
    }

    async fn ollama(&self, r: Request<'_>, info: Value) -> Res<()> {
        let vision = info["vision"] == true;
        let chars = r.system.len() + r.messages.iter().map(|m| m.text.len() + m.images.len() * 2500).sum::<usize>();
        let mut ctx = 8192u64;
        while (ctx as f64) < chars as f64 / 2.5 + 2048.0 && ctx < 65536 {
            ctx *= 2;
        }
        ctx = ctx.min(info["ctx"].as_u64().unwrap_or(ctx));
        let mut messages = vec![json!({ "role": "system", "content": r.system })];
        for m in r.messages {
            let mut v = json!({ "role": role(m), "content": m.text });
            if vision && !m.images.is_empty() {
                v["images"] = json!(m.images.iter().filter_map(|u| data_url(u)).map(|i| i.1).collect::<Vec<_>>());
            }
            messages.push(v);
        }
        let url = self.urls.read().await[0].clone();
        let res = self.post(&self.http, &url, "/api/chat", None, json!({ "model": r.model, "stream": true, "options": { "num_ctx": ctx }, "messages": messages })).await?;
        each_line(res, |l| {
            let v: Value = serde_json::from_str(l).map_err(|e| e.to_string())?;
            if let Some(e) = v["error"].as_str() {
                return Err(e.into());
            }
            if v["message"]["thinking"].as_str().is_some_and(|t| !t.is_empty()) {
                (r.emit)(Ev::Status("Thinking".into()));
            }
            text(&v["message"]["content"], r.emit);
            Ok(())
        })
        .await
    }

    async fn completions(&self, http: &reqwest::Client, url: &str, key: Option<&str>, r: Request<'_>, info: Value) -> Res<()> {
        let vision = info["vision"] == true;
        let mut messages = vec![json!({ "role": "system", "content": r.system })];
        for m in r.messages {
            let content = if vision && !m.images.is_empty() {
                let mut parts = vec![json!({ "type": "text", "text": m.text })];
                parts.extend(m.images.iter().map(|u| json!({ "type": "image_url", "image_url": { "url": u } })));
                json!(parts)
            } else {
                json!(m.text)
            };
            messages.push(json!({ "role": role(m), "content": content }));
        }
        let res = self.post(http, url, "/chat/completions", key, json!({ "model": r.model, "stream": true, "messages": messages })).await?;
        each_line(res, |l| {
            let Some(body) = l.strip_prefix("data:").map(str::trim).filter(|b| *b != "[DONE]") else { return Ok(()) };
            let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
            if !v["error"].is_null() {
                return Err(v["error"]["message"].as_str().or(v["error"].as_str()).unwrap_or("The model server returned an error.").into());
            }
            let d = &v["choices"][0]["delta"];
            if d["reasoning_content"].as_str().is_some_and(|t| !t.is_empty()) {
                (r.emit)(Ev::Status("Thinking".into()));
            }
            text(&d["content"], r.emit);
            Ok(())
        })
        .await
    }
}

fn role(m: &Msg) -> &'static str {
    if m.user { "user" } else { "assistant" }
}

fn text(v: &Value, emit: Emit) -> bool {
    match v.as_str() {
        Some(t) if !t.is_empty() => {
            emit(Ev::Delta(t.into()));
            true
        }
        _ => false,
    }
}

async fn each_line(res: reqwest::Response, mut on: impl FnMut(&str) -> Res<()>) -> Res<()> {
    let mut stream = res.bytes_stream();
    let mut buf: Vec<u8> = vec![];
    while let Some(part) = stream.next().await {
        buf.extend_from_slice(&part.map_err(|_| "The model server closed the connection.".to_string())?);
        while let Some(i) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=i).collect();
            let line = String::from_utf8_lossy(&line);
            if !line.trim().is_empty() {
                on(line.trim())?;
            }
        }
    }
    let rest = String::from_utf8_lossy(&buf).trim().to_string();
    if rest.is_empty() { Ok(()) } else { on(&rest) }
}

async fn claude(r: Request<'_>) -> Res<()> {
    let bin = which("claude").await.ok_or("The claude command was not found.")?;
    let tmp = Temp::new()?;
    let sys = tmp.0.join("system.txt");
    std::fs::write(&sys, r.system).map_err(|e| e.to_string())?;
    let mut content: Vec<Value> = images(r.messages).iter().map(|(k, b)| json!({ "type": "image", "source": { "type": "base64", "media_type": k, "data": b } })).collect();
    content.push(json!({ "type": "text", "text": transcript(r.messages) }));
    let mut args = strings(&["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--model", r.model, "--system-prompt-file"]);
    args.push(sys.to_string_lossy().into());
    args.extend(strings(&["--tools", "", "--strict-mcp-config", "--safe-mode", "--disable-slash-commands", "--no-session-persistence"]));
    let mut got = false;
    let cli = Cli { bin: &bin, env: vec![], input: json!({ "type": "user", "message": { "role": "user", "content": content } }).to_string() + "\n", dir: &tmp.0, cancel: r.cancel };
    cli.run(args, &mut |v| {
        match v["type"].as_str() {
            Some("stream_event") => {
                let d = &v["event"]["delta"];
                match d["type"].as_str() {
                    Some("text_delta") => got |= text(&d["text"], r.emit),
                    Some("thinking_delta") => (r.emit)(Ev::Status("Thinking".into())),
                    _ => {}
                }
            }
            Some("result") => {
                if v["is_error"] == true {
                    return Err(v["result"].as_str().unwrap_or("Claude CLI returned an error. Run \"claude\" in a terminal to check that you are signed in.").into());
                }
                if !got {
                    text(&v["result"], r.emit);
                }
            }
            _ => {}
        }
        Ok(())
    })
    .await
}

async fn codex(r: Request<'_>) -> Res<()> {
    let bin = which("codex").await.ok_or("The codex command was not found.")?;
    let tmp = Temp::new()?;
    let mut args = strings(&["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only", "--disable", "shell_tool", "--web-search", "disabled"]);
    let (name, effort) = r.model.split_once('@').unwrap_or((r.model, ""));
    if name != "default" {
        args.extend(strings(&["--model", name]));
    }
    if !effort.is_empty() {
        args.extend(strings(&["--effort", effort]));
    }
    for i in save_images(&tmp.0, &images(r.messages))? {
        args.extend(strings(&["--image", &tmp.0.join(i).to_string_lossy()]));
    }
    args.extend(strings(&["--", "-"]));
    let input = format!("{}\n\n=====\n\n{}\n\nAnswer in your reply only. Do not run commands or create files.", r.system, transcript(r.messages));
    let cli = Cli { bin: &bin, env: vec![], input, dir: &tmp.0, cancel: r.cancel };
    let mut got = false;
    (r.emit)(Ev::Status("Thinking".into()));
    cli.run(args, &mut |v| {
        match v["type"].as_str() {
            Some("item.completed") if v["item"]["type"] == "agent_message" => {
                if got {
                    (r.emit)(Ev::Delta("\n\n".into()));
                }
                got |= text(&v["item"]["text"], r.emit);
            }
            Some("turn.failed") => return Err(v["error"]["message"].as_str().unwrap_or("Codex CLI returned an error.").into()),
            _ => {}
        }
        Ok(())
    })
    .await
    .map_err(|e| if e.contains("Not logged in") || e.contains("codex login") { "Codex CLI is not signed in. Run \"codex login\" in a terminal and sign in with your ChatGPT account.".into() } else { e })
}

async fn gemini(r: Request<'_>) -> Res<()> {
    let bin = which("gemini").await.ok_or("The gemini command was not found.")?;
    let tmp = Temp::new()?;
    let work = tmp.0.join("work");
    std::fs::create_dir(&work).map_err(|e| e.to_string())?;
    let sys = tmp.0.join("system.md");
    std::fs::write(&sys, r.system).map_err(|e| e.to_string())?;
    let names = save_images(&work, &images(r.messages))?;
    let prompt = if names.is_empty() {
        "Answer the reader's latest message.".to_string()
    } else {
        format!("The images from the document: @{}. Answer the reader's latest message.", names.join(" @"))
    };
    let mut args = strings(&["-p", &prompt, "--output-format", "stream-json", "--skip-trust", "--approval-mode", "default"]);
    if r.model != "auto" {
        args.extend(strings(&["--model", r.model]));
    }
    let env = vec![("GEMINI_SYSTEM_MD", sys.to_string_lossy().into_owned()), ("GEMINI_CLI_TRUST_WORKSPACE", "true".into())];
    let cli = Cli { bin: &bin, env, input: transcript(r.messages), dir: &work, cancel: r.cancel };
    cli.run(args, &mut |v| {
        match v["type"].as_str() {
            Some("message") if v["role"] == "assistant" => {
                text(&v["content"], r.emit);
            }
            Some("tool_use") => (r.emit)(Ev::Status("Reading".into())),
            Some("result") if v["status"] == "error" => return Err(v["error"]["message"].as_str().unwrap_or("Gemini CLI returned an error.").into()),
            _ => {}
        }
        Ok(())
    })
    .await
    .map_err(|e| {
        if ["set an Auth method", "no longer supported", "IneligibleTier"].iter().any(|k| e.contains(k)) {
            "Gemini CLI is not signed in. Personal Google accounts now use Antigravity CLI, which is in the model list. To keep using Gemini CLI, set GEMINI_API_KEY in your shell profile.".into()
        } else {
            e
        }
    })
}

async fn antigravity(r: Request<'_>) -> Res<()> {
    let bin = which("agy").await.ok_or("The agy command was not found.")?;
    let tmp = Temp::new()?;
    let names = save_images(&tmp.0, &images(r.messages))?;
    let mut prompt = format!("{}\n\n=====\n\n{}", r.system, transcript(r.messages));
    if !names.is_empty() {
        prompt += &format!("\n\nThe images are saved in the current folder as {}. Look at them before you answer.", names.join(", "));
    }
    prompt += "\n\nAnswer in your reply only. Do not run commands or create files.";
    let mut args = strings(&["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands"]);
    if r.model != "default" {
        args.extend(strings(&["--model", r.model]));
    }
    let cli = Cli { bin: &bin, env: vec![], input: json!({ "event": "user", "message": { "content": prompt } }).to_string() + "\n", dir: &tmp.0, cancel: r.cancel };
    let deny = json!(["command(*)", "write_file(*)"]);
    let locks = [
        strings(&["--settings", &json!({ "toolPermission": "request-review", "permissions": { "deny": deny } }).to_string()]),
        strings(&["--settings", &json!({ "permissions": { "deny": deny } }).to_string()]),
        strings(&["--mode", "plan"]),
    ];
    let mut got = false;
    let mut last = String::new();
    for lock in locks {
        let all = lock.into_iter().chain(args.iter().cloned()).collect();
        let out = cli
            .run(all, &mut |v| {
                let kind = v["event"].as_str().unwrap_or("");
                let body = if v[kind].is_object() { &v[kind] } else { v };
                if kind == "step_update" {
                    match body["step_type"].as_str() {
                        Some("agent_response") => got |= text(&body["text_delta"], r.emit),
                        Some("tool") => (r.emit)(Ev::Status("Reading".into())),
                        _ => {}
                    }
                } else if kind == "result" {
                    let status = body["status"].as_str().unwrap_or("SUCCESS");
                    if status != "SUCCESS" {
                        return Err(body["error"]["message"].as_str().or(body["error"].as_str()).map(String::from).unwrap_or(format!("Antigravity CLI ended with {status}.")));
                    }
                    if !got {
                        got |= text(&body["response"], r.emit);
                    }
                }
                Ok(())
            })
            .await;
        match out {
            Err(e) if !got && (e.contains("--settings") || e.contains("setting \"") || e.contains("invalid value")) => last = e,
            other => return other,
        }
    }
    Err(last)
}

//! Files on disk: each document has a folder with its copy, chat, marks and pictures.
use crate::models::{exec, home, which, Res, Temp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub struct Library {
    pub root: PathBuf,
    adding: tokio::sync::Mutex<()>,
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn read_json(p: &Path) -> Value {
    std::fs::read(p).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// Written beside the target and renamed, so a crash never leaves half a file.
pub fn write(p: &Path, data: &[u8]) -> Res<()> {
    let tmp = p.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, data).and_then(|_| std::fs::rename(&tmp, p)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Could not save: {e}")
    })
}

pub fn write_json(p: &Path, v: &Value) -> Res<()> {
    write(p, v.to_string().as_bytes())
}

impl Library {
    pub fn open() -> Res<Library> {
        let root = std::env::var_os("SIDENOTE_DATA").map(PathBuf::from).unwrap_or_else(|| home().join(".sidenote"));
        std::fs::create_dir_all(root.join("docs")).map_err(|e| e.to_string())?;
        Ok(Library { root, adding: Default::default() })
    }

    pub fn dir(&self, id: &str) -> Option<PathBuf> {
        let ok = id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        ok.then(|| self.root.join("docs").join(id)).filter(|d| d.is_dir())
    }

    pub fn all(&self) -> Vec<Value> {
        let mut out: Vec<Value> = std::fs::read_dir(self.root.join("docs")).into_iter().flatten().flatten().map(|e| read_json(&e.path().join("meta.json"))).filter(|m| m["id"].is_string()).collect();
        out.sort_by_key(|m| std::cmp::Reverse(m["opened"].as_u64().unwrap_or(0)));
        out
    }

    pub async fn add(&self, name: &str, from: Option<&str>, data: &[u8]) -> Res<Value> {
        let _one = self.adding.lock().await;
        let hash = format!("{:x}", Sha256::digest(data));
        let list = self.all();
        // Same content, or the same place on disk with new content: either way the chat carries on.
        let old = list.iter().find(|m| m["hash"] == hash).or_else(|| from.and_then(|f| list.iter().find(|m| m["path"] == f)));
        let (dir, mut meta) = match old {
            Some(m) => (self.root.join("docs").join(m["id"].as_str().unwrap()), m.clone()),
            None => {
                let mut id = hash[..16].to_string();
                if self.root.join("docs").join(&id).exists() {
                    id = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
                }
                let dir = self.root.join("docs").join(&id);
                std::fs::create_dir_all(dir.join("snips")).map_err(|e| e.to_string())?;
                (dir, json!({ "id": id, "added": now(), "path": null }))
            }
        };
        if meta["hash"] != hash {
            write(&dir.join("file"), data)?;
            let _ = std::fs::remove_file(dir.join("converted"));
        }
        meta["hash"] = json!(hash);
        meta["name"] = json!(name);
        meta["size"] = json!(data.len());
        meta["opened"] = json!(now());
        if let Some(f) = from {
            meta["path"] = json!(f);
        }
        write_json(&dir.join("meta.json"), &meta)?;
        Ok(meta)
    }

    /// Old Office formats and phone photos are converted with whatever the machine already has.
    pub async fn convert(&self, dir: &Path) -> Res<(PathBuf, String)> {
        let (out, kind) = (dir.join("converted"), dir.join("converted.kind"));
        if out.exists() {
            if let Ok(k) = std::fs::read_to_string(&kind) {
                return Ok((out, k));
            }
        }
        let name = read_json(&dir.join("meta.json"))["name"].as_str().unwrap_or("").to_string();
        let ext = Path::new(&name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let tmp = Temp::new()?;
        let src = tmp.0.join(format!("in.{ext}"));
        std::fs::copy(dir.join("file"), &src).map_err(|e| e.to_string())?;
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let photo = ["heic", "heif", "tif", "tiff"].contains(&ext.as_str());
        let mut made = None;
        if photo {
            if let Some(sips) = which("sips").await {
                let png = tmp.0.join("out.png");
                exec(&sips, &["-s", "format", "png", &s(&src), "--out", &s(&png)], 120).await?;
                made = Some((png, "image/png"));
            }
        } else if let Some(office) = match which("soffice").await { Some(p) => Some(p), None => which("libreoffice").await } {
            let profile = format!("-env:UserInstallation=file://{}/profile", s(&tmp.0));
            exec(&office, &["--headless", &profile, "--convert-to", "pdf", "--outdir", &s(&tmp.0), &s(&src)], 180).await?;
            made = Some((tmp.0.join("in.pdf"), "application/pdf"));
        } else if ["doc", "docx", "rtf", "odt", "webarchive"].contains(&ext.as_str()) {
            if let Some(tool) = which("textutil").await {
                let html = tmp.0.join("out.html");
                exec(&tool, &["-convert", "html", "-output", &s(&html), &s(&src)], 120).await?;
                made = Some((html, "text/html"));
            }
        }
        match made {
            Some((file, k)) if file.exists() => {
                write(&out, &std::fs::read(file).map_err(|e| e.to_string())?)?;
                write(&kind, k.as_bytes())?;
                Ok((out, k.into()))
            }
            _ => Err(format!("Install LibreOffice to open .{ext} files, or export this one as PDF.")),
        }
    }
}

#![windows_subsystem = "windows"]

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use muda::{
    accelerator::{Accelerator, Code, Modifiers},
    Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
};
use rfd::{FileDialog, MessageButtons, MessageDialog, MessageLevel};
use serde_json::{json, Value};
use sidenote_server::library::{read_json, write_json, Library};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Fullscreen, Icon, Theme, Window, WindowBuilder, WindowId},
};
use wry::{http::Request, DragDropEvent, NewWindowResponse, WebContext, WebView, WebViewBuilder};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use tao::platform::windows::WindowExtWindows;

static ICON_RGBA: &[u8] = include_bytes!("../icon.rgba");

const DOC_EXTS: &[&str] = &[
    "pdf", "docx", "doc", "pptx", "ppt", "pps", "ppsx", "xlsx", "xls", "xlsm", "xlsb", "ods",
    "odt", "odp", "rtf", "csv", "tsv", "epub", "md", "markdown", "ipynb", "html", "htm", "tex",
    "txt", "png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "tif", "tiff", "py", "js", "ts",
    "rs", "cpp", "c", "h", "java", "go", "cs", "json", "yaml", "yml", "toml", "sql",
];

enum AppEvent {
    Menu(MenuEvent),
    Ipc(WindowId, String),
    DropFiles(WindowId, Vec<PathBuf>),
    DragState(WindowId, bool),
    Reply(WindowId, u64, Value, Option<String>),
    OpenInReader(Vec<Value>),
    RefreshRecents,
}

struct WinSlot {
    window: Window,
    webview: WebView,
    is_library: bool,
    menu: Option<Menu>,
}

fn app_icon() -> Option<Icon> {
    Icon::from_rgba(ICON_RGBA.to_vec(), 64, 64).ok()
}

fn open_external(url: &str) {
    if !["http://", "https://", "mailto:"].iter().any(|p| url.starts_with(p)) {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(0x08000000)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
}

fn reveal_in_explorer(path: &str) {
    let p = Path::new(path);
    if !p.exists() {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", p.display()))
            .spawn();
    }
}

fn record_recents(root: &Path, paths: &[PathBuf]) {
    if paths.is_empty() {
        return;
    }
    let file = root.join("recents.json");
    let mut list: Vec<String> = read_json(&file)
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();
    for p in paths {
        let s = p.to_string_lossy().into_owned();
        list.retain(|x| x != &s);
        list.insert(0, s);
    }
    list.truncate(12);
    let _ = write_json(&file, &json!(list));
}

fn load_recents(root: &Path) -> Vec<String> {
    read_json(&root.join("recents.json"))
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .filter(|p| Path::new(p).is_file())
        .collect()
}

fn populate_recent_menu(sub: &Submenu, root: &Path) {
    while sub.remove_at(0).is_some() {}
    let recents = load_recents(root);
    for p in &recents {
        let name = Path::new(p)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| p.clone());
        let item = MenuItem::with_id(format!("recent:{p}"), name, true, None);
        let _ = sub.append(&item);
    }
    if !recents.is_empty() {
        let _ = sub.append(&PredefinedMenuItem::separator());
    }
    let clear = MenuItem::with_id("clear_recent", "Clear Menu", !recents.is_empty(), None);
    let _ = sub.append(&clear);
}

fn ingest_paths(rt: &tokio::runtime::Handle, lib: &Arc<Library>, paths: &[PathBuf]) -> Result<Vec<Value>, String> {
    let mut added = Vec::new();
    let mut valid_paths = Vec::new();
    for p in paths {
        if p.is_dir() {
            return Err("Sidenote opens files, not folders.".into());
        }
        let bytes = std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()))?;
        if bytes.is_empty() {
            continue;
        }
        let name = p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Untitled".into());
        let path_str = p.to_string_lossy().into_owned();
        let meta = rt.block_on(lib.add(&name, Some(&path_str), &bytes))?;
        valid_paths.push(p.clone());
        added.push(meta);
    }
    record_recents(&lib.root, &valid_paths);
    Ok(added)
}

fn open_stored_or_disk(rt: &tokio::runtime::Handle, lib: &Arc<Library>, id: &str) -> Result<Value, String> {
    let dir = lib.dir(id).ok_or_else(|| "This file is no longer in your library.".to_string())?;
    let meta = read_json(&dir.join("meta.json"));
    if let Some(p) = meta["path"].as_str().map(Path::new).filter(|p| p.is_file()) {
        if let Ok(bytes) = std::fs::read(p) {
            if !bytes.is_empty() {
                let name = p
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| meta["name"].as_str().unwrap_or("Untitled").to_string());
                let ps = p.to_string_lossy().into_owned();
                let updated = rt.block_on(lib.add(&name, Some(&ps), &bytes))?;
                record_recents(&lib.root, &[p.to_path_buf()]);
                return Ok(updated);
            }
        }
    }
    Ok(meta)
}

fn build_menu(root: &Path) -> (Menu, Submenu) {
    let bar = Menu::new();
    let acc = |m: Modifiers, c: Code| Some(Accelerator::new(m, c));
    let item = |id: &str, title: &str, a: Option<Accelerator>| MenuItem::with_id(id, title, true, a);
    let ctrl = Modifiers::CONTROL;
    let cs = Modifiers::CONTROL | Modifiers::SHIFT;
    let ca = Modifiers::CONTROL | Modifiers::ALT;

    let recent_sub = Submenu::new("Open Recent", true);
    populate_recent_menu(&recent_sub, root);

    let file_menu = Submenu::with_items(
        "File",
        true,
        &[
            &item("open", "Open…", acc(ctrl, Code::KeyO)),
            &recent_sub,
            &item("library", "Library", acc(cs, Code::KeyL)),
            &PredefinedMenuItem::separator(),
            &item("close", "Close", acc(ctrl, Code::KeyW)),
            &PredefinedMenuItem::separator(),
            &item("export_annotated", "Export Annotated PDF…", acc(cs, Code::KeyE)),
            &item("extract_pages", "Copy Pages to New PDF…", None),
            &item("merge_files", "Merge with Other PDFs…", None),
            &item("export_chat", "Export Chat as Markdown…", None),
            &PredefinedMenuItem::separator(),
            &item("print", "Print…", acc(ctrl, Code::KeyP)),
            &PredefinedMenuItem::separator(),
            &item("quit", "Quit Sidenote", acc(ctrl, Code::KeyQ)),
        ],
    )
    .unwrap();

    let edit_menu = Submenu::with_items(
        "Edit",
        true,
        &[
            &item("undo", "Undo", acc(ctrl, Code::KeyZ)),
            &item("redo", "Redo", acc(cs, Code::KeyZ)),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::cut(None),
            &PredefinedMenuItem::copy(None),
            &PredefinedMenuItem::paste(None),
            &PredefinedMenuItem::select_all(None),
            &PredefinedMenuItem::separator(),
            &item("ask_selection", "Ask About Selection", acc(cs, Code::KeyA)),
            &item("explain_selection", "Explain Selection", acc(cs, Code::KeyX)),
            &PredefinedMenuItem::separator(),
            &item("find", "Find…", acc(ctrl, Code::KeyF)),
            &item("find_next", "Find Next", acc(ctrl, Code::KeyG)),
            &item("find_prev", "Find Previous", acc(cs, Code::KeyG)),
        ],
    )
    .unwrap();

    let view_menu = Submenu::with_items(
        "View",
        true,
        &[
            &item("hide_sidebar", "Hide Sidebar", acc(ca, Code::Digit1)),
            &item("show_thumbnails", "Thumbnails", acc(ca, Code::Digit2)),
            &item("show_contents", "Table of Contents", acc(ca, Code::Digit3)),
            &PredefinedMenuItem::separator(),
            &item("toggle_chat", "Show or Hide Chat", acc(ca, Code::KeyC)),
            &PredefinedMenuItem::separator(),
            &item("actual_size", "Actual Size", acc(ctrl, Code::Digit0)),
            &item("zoom_fit", "Zoom to Fit", acc(ctrl, Code::Digit9)),
            &item("zoom_in", "Zoom In", acc(ctrl, Code::Equal)),
            &item("zoom_out", "Zoom Out", acc(ctrl, Code::Minus)),
            &PredefinedMenuItem::separator(),
            &item("toggle_markup", "Show Markup Toolbar", acc(ca, Code::KeyA)),
            &item("fullscreen", "Enter Full Screen", acc(Modifiers::empty(), Code::F11)),
        ],
    )
    .unwrap();

    let go_menu = Submenu::with_items(
        "Go",
        true,
        &[&item("go_to_page", "Go to Page…", acc(ca, Code::KeyG))],
    )
    .unwrap();

    let tools_menu = Submenu::with_items(
        "Tools",
        true,
        &[
            &item("snip", "Snip and Ask", acc(ctrl, Code::KeyK)),
            &item("summarize", "Summarize This File", None),
            &PredefinedMenuItem::separator(),
            &item("tool_select", "Select Text", None),
            &item("tool_highlight", "Highlight", acc(ca, Code::KeyH)),
            &item("tool_underline", "Underline", acc(ca, Code::KeyU)),
            &item("tool_pen", "Draw", acc(ca, Code::KeyD)),
            &item("tool_note", "Note", acc(ca, Code::KeyN)),
            &item("tool_erase", "Erase", acc(ca, Code::KeyE)),
            &PredefinedMenuItem::separator(),
            &item("rotate_left", "Rotate Left", acc(ctrl, Code::KeyL)),
            &item("rotate_right", "Rotate Right", acc(ctrl, Code::KeyR)),
            &PredefinedMenuItem::separator(),
            &item("clear_chat", "Clear Chat…", None),
        ],
    )
    .unwrap();

    let win_menu = Submenu::with_items(
        "Window",
        true,
        &[
            &item("minimize", "Minimize", acc(ctrl, Code::KeyM)),
            &item("zoom_win", "Zoom", None),
            &PredefinedMenuItem::separator(),
            &item("next_tab", "Show Next Tab", acc(ctrl, Code::Tab)),
            &item("prev_tab", "Show Previous Tab", acc(cs, Code::Tab)),
        ],
    )
    .unwrap();

    let help_menu = Submenu::with_items(
        "Help",
        true,
        &[&item("about", "About Sidenote", None)],
    )
    .unwrap();

    for s in [&file_menu, &edit_menu, &view_menu, &go_menu, &tools_menu, &win_menu, &help_menu] {
        let _ = bar.append(s);
    }
    (bar, recent_sub)
}

fn create_window(
    target: &EventLoopWindowTarget<AppEvent>,
    proxy: EventLoopProxy<AppEvent>,
    web_context: &mut WebContext,
    port: u16,
    root: &Path,
    is_library: bool,
) -> Result<(WinSlot, Option<Submenu>), String> {
    let saved = read_json(&root.join("window.json"));
    let (w, h) = if is_library {
        (900.0, 620.0)
    } else {
        (
            saved["w"].as_f64().unwrap_or(1320.0).max(760.0),
            saved["h"].as_f64().unwrap_or(860.0).max(420.0),
        )
    };
    let mut wb = WindowBuilder::new()
        .with_title(if is_library { "Library" } else { "Sidenote" })
        .with_inner_size(LogicalSize::new(w, h))
        .with_min_inner_size(LogicalSize::new(if is_library { 520.0 } else { 760.0 }, if is_library { 380.0 } else { 420.0 }))
        .with_window_icon(app_icon());
    if !is_library && saved["maximized"] == true {
        wb = wb.with_maximized(true);
    }
    let window = wb.build(target).map_err(|e| e.to_string())?;

    let mut recent_out = None;
    let menu_opt = if !is_library {
        let (menu, recent_sub) = build_menu(root);
        #[cfg(target_os = "windows")]
        unsafe {
            let _ = menu.init_for_hwnd(window.hwnd());
        }
        recent_out = Some(recent_sub);
        Some(menu)
    } else {
        None
    };

    let wid = window.id();
    let url = if is_library {
        format!("http://127.0.0.1:{port}/win.html?library=1")
    } else {
        format!("http://127.0.0.1:{port}/win.html")
    };
    let allowed_prefix = format!("http://127.0.0.1:{port}");
    let p_ipc = proxy.clone();
    let p_drop = proxy.clone();

    let webview = WebViewBuilder::new_with_web_context(web_context)
        .with_url(&url)
        .with_clipboard(true)
        .with_devtools(false)
        .with_hotkeys_zoom(false)
        .with_ipc_handler(move |req: Request<String>| {
            let _ = p_ipc.send_event(AppEvent::Ipc(wid, req.body().clone()));
        })
        .with_drag_drop_handler(move |ev| {
            match ev {
                DragDropEvent::Enter { .. } => {
                    let _ = p_drop.send_event(AppEvent::DragState(wid, true));
                }
                DragDropEvent::Leave => {
                    let _ = p_drop.send_event(AppEvent::DragState(wid, false));
                }
                DragDropEvent::Drop { paths, .. } => {
                    let _ = p_drop.send_event(AppEvent::DragState(wid, false));
                    if !paths.is_empty() {
                        let _ = p_drop.send_event(AppEvent::DropFiles(wid, paths));
                    }
                }
                _ => {}
            }
            true
        })
        .with_navigation_handler(move |nav_url| {
            if nav_url.starts_with(&allowed_prefix)
                || nav_url.starts_with("blob:")
                || nav_url.starts_with("data:")
                || nav_url.starts_with("about:")
            {
                true
            } else {
                open_external(&nav_url);
                false
            }
        })
        .with_new_window_req_handler(|new_url, _| {
            open_external(&new_url);
            NewWindowResponse::Deny
        })
        .build(&window)
        .map_err(|e| e.to_string())?;

    Ok((
        WinSlot {
            window,
            webview,
            is_library,
            menu: menu_opt,
        },
        recent_out,
    ))
}

fn save_window_frame(window: &Window, root: &Path) {
    let scale = window.scale_factor();
    let size = window.inner_size().to_logical::<f64>(scale);
    let _ = write_json(
        &root.join("window.json"),
        &json!({
            "w": size.width.round(),
            "h": size.height.round(),
            "maximized": window.is_maximized(),
        }),
    );
}

fn pick_open_dialog() -> Option<Vec<PathBuf>> {
    FileDialog::new()
        .set_title("Open")
        .add_filter("Readable Documents", DOC_EXTS)
        .add_filter("All Files", &["*"])
        .pick_files()
}

fn main() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");
    let (port, lib) = match rt.block_on(sidenote_server::start_embedded()) {
        Ok(v) => v,
        Err(e) => {
            MessageDialog::new()
                .set_level(MessageLevel::Error)
                .set_title("Sidenote")
                .set_description(e)
                .set_buttons(MessageButtons::Ok)
                .show();
            return;
        }
    };

    let cli_paths: Vec<PathBuf> = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .collect();
    let boot_docs: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(
        if cli_paths.is_empty() {
            Vec::new()
        } else {
            ingest_paths(rt.handle(), &lib, &cli_paths).unwrap_or_default()
        },
    ));

    let event_loop = EventLoopBuilder::<AppEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |ev| {
        let _ = menu_proxy.send_event(AppEvent::Menu(ev));
    })));

    let mut web_context = WebContext::new(Some(lib.root.join("webview")));
    let mut windows: HashMap<WindowId, WinSlot> = HashMap::new();
    let mut reader_id: Option<WindowId> = None;
    let mut library_id: Option<WindowId> = None;
    let mut recent_sub: Option<Submenu> = None;

    match create_window(&event_loop, proxy.clone(), &mut web_context, port, &lib.root, false) {
        Ok((slot, rec)) => {
            let id = slot.window.id();
            reader_id = Some(id);
            recent_sub = rec;
            windows.insert(id, slot);
        }
        Err(e) => {
            MessageDialog::new()
                .set_level(MessageLevel::Error)
                .set_title("Sidenote")
                .set_description(format!("WebView2 could not start: {e}"))
                .set_buttons(MessageButtons::Ok)
                .show();
            return;
        }
    }

    let rt_handle = rt.handle().clone();

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;

        let ensure_reader = |windows: &mut HashMap<WindowId, WinSlot>,
                             reader_id: &mut Option<WindowId>,
                             recent_sub: &mut Option<Submenu>,
                             web_context: &mut WebContext|
         -> Option<WindowId> {
            if let Some(id) = *reader_id {
                if let Some(slot) = windows.get(&id) {
                    slot.window.set_minimized(false);
                    slot.window.set_focus();
                    return Some(id);
                }
            }
            if let Ok((slot, rec)) = create_window(target, proxy.clone(), web_context, port, &lib.root, false) {
                let id = slot.window.id();
                *reader_id = Some(id);
                *recent_sub = rec;
                windows.insert(id, slot);
                return Some(id);
            }
            None
        };

        match event {
            Event::WindowEvent { window_id, event, .. } => match event {
                WindowEvent::CloseRequested => {
                    if let Some(slot) = windows.remove(&window_id) {
                        let _ = &slot.menu;
                        if !slot.is_library {
                            save_window_frame(&slot.window, &lib.root);
                        }
                    }
                    if reader_id == Some(window_id) {
                        reader_id = None;
                    }
                    if library_id == Some(window_id) {
                        library_id = None;
                    }
                    if windows.is_empty() {
                        *control_flow = ControlFlow::Exit;
                    }
                }
                _ => {}
            },

            Event::UserEvent(AppEvent::RefreshRecents) => {
                if let Some(sub) = &recent_sub {
                    populate_recent_menu(sub, &lib.root);
                }
                if let Some(lid) = library_id {
                    if let Some(slot) = windows.get(&lid) {
                        let _ = slot.webview.evaluate_script("void window.winApp?.refreshLibrary?.()");
                    }
                }
            }

            Event::UserEvent(AppEvent::DragState(wid, on)) => {
                if let Some(slot) = windows.get(&wid) {
                    let _ = slot.webview.evaluate_script(&format!("void window.winApp?.setDrop?.({on})"));
                }
            }

            Event::UserEvent(AppEvent::DropFiles(wid, paths)) => {
                let is_lib = windows.get(&wid).is_some_and(|s| s.is_library);
                if is_lib {
                    let _ = ensure_reader(&mut windows, &mut reader_id, &mut recent_sub, &mut web_context);
                }
                let rt_c = rt_handle.clone();
                let lib_c = lib.clone();
                let proxy_c = proxy.clone();
                std::thread::spawn(move || {
                    if let Ok(docs) = ingest_paths(&rt_c, &lib_c, &paths) {
                        let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                        let _ = proxy_c.send_event(AppEvent::OpenInReader(docs));
                    }
                });
            }

            Event::UserEvent(AppEvent::OpenInReader(docs)) => {
                if docs.is_empty() {
                    return;
                }
                let already_open = reader_id.is_some_and(|id| windows.contains_key(&id));
                if already_open {
                    if let Some(rid) = ensure_reader(&mut windows, &mut reader_id, &mut recent_sub, &mut web_context) {
                        if let Some(slot) = windows.get(&rid) {
                            let arg = serde_json::to_string(&docs).unwrap_or_else(|_| "[]".into());
                            let _ = slot.webview.evaluate_script(&format!("void window.winApp?.openDocs?.({arg})"));
                        }
                    }
                } else {
                    boot_docs.lock().unwrap().extend(docs);
                    let _ = ensure_reader(&mut windows, &mut reader_id, &mut recent_sub, &mut web_context);
                }
            }

            Event::UserEvent(AppEvent::Reply(wid, req_id, val, err)) => {
                if let Some(slot) = windows.get(&wid) {
                    let v_js = serde_json::to_string(&val).unwrap_or_else(|_| "null".into());
                    let e_js = match err {
                        Some(e) => serde_json::to_string(&e).unwrap_or_else(|_| "\"Error\"".into()),
                        None => "null".into(),
                    };
                    let _ = slot.webview.evaluate_script(&format!("void window.__ipcReply?.({req_id},{v_js},{e_js})"));
                }
            }

            Event::UserEvent(AppEvent::Menu(ev)) => {
                let id_str = ev.id.as_ref();
                if id_str == "quit" {
                    if let Some(rid) = reader_id {
                        if let Some(slot) = windows.get(&rid) {
                            save_window_frame(&slot.window, &lib.root);
                        }
                    }
                    *control_flow = ControlFlow::Exit;
                    return;
                }
                if id_str == "about" {
                    MessageDialog::new()
                        .set_level(MessageLevel::Info)
                        .set_title("About Sidenote")
                        .set_description("Sidenote 1.0\n\nDesktop document reader with an integrated AI chat panel.")
                        .set_buttons(MessageButtons::Ok)
                        .show();
                    return;
                }
                if id_str == "library" {
                    if let Some(lid) = library_id {
                        if let Some(slot) = windows.get(&lid) {
                            slot.window.set_minimized(false);
                            slot.window.set_focus();
                            let _ = slot.webview.evaluate_script("void window.winApp?.refreshLibrary?.()");
                            return;
                        }
                    }
                    if let Ok((slot, _)) = create_window(target, proxy.clone(), &mut web_context, port, &lib.root, true) {
                        let lid = slot.window.id();
                        library_id = Some(lid);
                        windows.insert(lid, slot);
                    }
                    return;
                }
                if id_str == "clear_recent" {
                    let _ = write_json(&lib.root.join("recents.json"), &json!([]));
                    if let Some(sub) = &recent_sub {
                        populate_recent_menu(sub, &lib.root);
                    }
                    return;
                }
                if let Some(path) = id_str.strip_prefix("recent:") {
                    let p = PathBuf::from(path);
                    let rt_c = rt_handle.clone();
                    let lib_c = lib.clone();
                    let proxy_c = proxy.clone();
                    std::thread::spawn(move || {
                        if let Ok(docs) = ingest_paths(&rt_c, &lib_c, &[p]) {
                            let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                            let _ = proxy_c.send_event(AppEvent::OpenInReader(docs));
                        }
                    });
                    return;
                }
                if id_str == "open" {
                    let rt_c = rt_handle.clone();
                    let lib_c = lib.clone();
                    let proxy_c = proxy.clone();
                    std::thread::spawn(move || {
                        if let Some(paths) = pick_open_dialog() {
                            if let Ok(docs) = ingest_paths(&rt_c, &lib_c, &paths) {
                                let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                                let _ = proxy_c.send_event(AppEvent::OpenInReader(docs));
                            }
                        }
                    });
                    return;
                }

                let Some(rid) = reader_id else { return };
                let Some(slot) = windows.get(&rid) else { return };
                match id_str {
                    "minimize" => slot.window.set_minimized(true),
                    "zoom_win" => slot.window.set_maximized(!slot.window.is_maximized()),
                    "fullscreen" => {
                        let next = if slot.window.fullscreen().is_some() {
                            None
                        } else {
                            Some(Fullscreen::Borderless(None))
                        };
                        slot.window.set_fullscreen(next);
                    }
                    _ => {
                        let js = match id_str {
                            "close" => "window.winApp?.closeTab?.()",
                            "export_annotated" => "window.winApp?.exportAnnotated?.()",
                            "extract_pages" => "window.winApp?.extractPages?.()",
                            "merge_files" => "window.winApp?.mergeFiles?.()",
                            "export_chat" => "window.winApp?.exportChat?.()",
                            "print" => "window.winApp?.print?.()",
                            "undo" => "window.winApp?.undo?.()",
                            "redo" => "window.winApp?.redo?.()",
                            "ask_selection" => "window.winApp?.askSelection?.()",
                            "explain_selection" => "window.winApp?.explainSelection?.()",
                            "find" => "window.winApp?.find?.()",
                            "find_next" => "window.winApp?.findNext?.()",
                            "find_prev" => "window.winApp?.findPrev?.()",
                            "hide_sidebar" => "window.winApp?.hideSidebar?.()",
                            "show_thumbnails" => "window.winApp?.showThumbnails?.()",
                            "show_contents" => "window.winApp?.showContents?.()",
                            "toggle_chat" => "window.winApp?.toggleChat?.()",
                            "actual_size" => "window.winApp?.actualSize?.()",
                            "zoom_fit" => "window.winApp?.zoomToFit?.()",
                            "zoom_in" => "window.winApp?.zoomIn?.()",
                            "zoom_out" => "window.winApp?.zoomOut?.()",
                            "toggle_markup" => "window.winApp?.toggleMarkup?.()",
                            "go_to_page" => "window.winApp?.goToPage?.()",
                            "snip" => "window.winApp?.snip?.()",
                            "summarize" => "window.winApp?.summarize?.()",
                            "tool_select" => "window.winApp?.tool?.('select')",
                            "tool_highlight" => "window.winApp?.tool?.('highlight')",
                            "tool_underline" => "window.winApp?.tool?.('underline')",
                            "tool_pen" => "window.winApp?.tool?.('pen')",
                            "tool_note" => "window.winApp?.tool?.('note')",
                            "tool_erase" => "window.winApp?.tool?.('erase')",
                            "rotate_left" => "window.winApp?.rotateLeft?.()",
                            "rotate_right" => "window.winApp?.rotateRight?.()",
                            "clear_chat" => "window.winApp?.clearChat?.()",
                            "next_tab" => "window.winApp?.nextTab?.()",
                            "prev_tab" => "window.winApp?.prevTab?.()",
                            _ => "",
                        };
                        if !js.is_empty() {
                            let _ = slot.webview.evaluate_script(&format!("void {js}"));
                        }
                    }
                }
            }

            Event::UserEvent(AppEvent::Ipc(wid, raw)) => {
                let Ok(msg) = serde_json::from_str::<Value>(&raw) else { return };
                let req_id = msg["id"].as_u64().unwrap_or(0);
                let kind = msg["type"].as_str().unwrap_or("");
                let reply_now = |windows: &HashMap<WindowId, WinSlot>, val: Value, err: Option<String>| {
                    if let Some(slot) = windows.get(&wid) {
                        let v_js = serde_json::to_string(&val).unwrap_or_else(|_| "null".into());
                        let e_js = match err {
                            Some(e) => serde_json::to_string(&e).unwrap_or_else(|_| "\"Error\"".into()),
                            None => "null".into(),
                        };
                        let _ = slot.webview.evaluate_script(&format!("void window.__ipcReply?.({req_id},{v_js},{e_js})"));
                    }
                };

                match kind {
                    "ready" => {
                        let docs = if msg["library"] == true {
                            Vec::new()
                        } else {
                            std::mem::take(&mut *boot_docs.lock().unwrap())
                        };
                        reply_now(&windows, json!(docs), None);
                    }
                    "setTitle" => {
                        if let (Some(slot), Some(t)) = (windows.get(&wid), msg["title"].as_str()) {
                            slot.window.set_title(t);
                        }
                        reply_now(&windows, Value::Null, None);
                    }
                    "theme" => {
                        if let Some(slot) = windows.get(&wid) {
                            let dark = msg["dark"] == true;
                            slot.window.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
                        }
                        reply_now(&windows, Value::Null, None);
                    }
                    "print" => {
                        if let Some(slot) = windows.get(&wid) {
                            let _ = slot.webview.print();
                        }
                        reply_now(&windows, Value::Null, None);
                    }
                    "fullscreen" => {
                        if let Some(slot) = windows.get(&wid) {
                            let next = if slot.window.fullscreen().is_some() {
                                None
                            } else {
                                Some(Fullscreen::Borderless(None))
                            };
                            slot.window.set_fullscreen(next);
                        }
                        reply_now(&windows, Value::Null, None);
                    }
                    "closeWindow" => {
                        if let Some(slot) = windows.remove(&wid) {
                            if !slot.is_library {
                                save_window_frame(&slot.window, &lib.root);
                            }
                        }
                        if reader_id == Some(wid) {
                            reader_id = None;
                        }
                        if library_id == Some(wid) {
                            library_id = None;
                        }
                        if windows.is_empty() {
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                    "quit" => {
                        if let Some(rid) = reader_id {
                            if let Some(slot) = windows.get(&rid) {
                                save_window_frame(&slot.window, &lib.root);
                            }
                        }
                        *control_flow = ControlFlow::Exit;
                    }
                    "revealInExplorer" => {
                        if let Some(p) = msg["path"].as_str() {
                            reveal_in_explorer(p);
                        }
                        reply_now(&windows, Value::Null, None);
                    }
                    "openLibrary" => {
                        if let Some(lid) = library_id {
                            if let Some(slot) = windows.get(&lid) {
                                slot.window.set_minimized(false);
                                slot.window.set_focus();
                                let _ = slot.webview.evaluate_script("void window.winApp?.refreshLibrary?.()");
                                reply_now(&windows, Value::Null, None);
                                return;
                            }
                        }
                        match create_window(target, proxy.clone(), &mut web_context, port, &lib.root, true) {
                            Ok((slot, _)) => {
                                let lid = slot.window.id();
                                library_id = Some(lid);
                                windows.insert(lid, slot);
                                reply_now(&windows, Value::Null, None);
                            }
                            Err(e) => reply_now(&windows, Value::Null, Some(e)),
                        }
                    }
                    "openPanel" => {
                        let rt_c = rt_handle.clone();
                        let lib_c = lib.clone();
                        let proxy_c = proxy.clone();
                        std::thread::spawn(move || {
                            match pick_open_dialog() {
                                Some(paths) => match ingest_paths(&rt_c, &lib_c, &paths) {
                                    Ok(docs) => {
                                        let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                                        let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, json!(docs), None));
                                    }
                                    Err(e) => {
                                        let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(e)));
                                    }
                                },
                                None => {
                                    let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, json!([]), None));
                                }
                            }
                        });
                    }
                    "openPanelInReader" => {
                        let rt_c = rt_handle.clone();
                        let lib_c = lib.clone();
                        let proxy_c = proxy.clone();
                        std::thread::spawn(move || {
                            if let Some(paths) = pick_open_dialog() {
                                if let Ok(docs) = ingest_paths(&rt_c, &lib_c, &paths) {
                                    let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                                    let _ = proxy_c.send_event(AppEvent::OpenInReader(docs));
                                }
                            }
                            let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, None));
                        });
                    }
                    "openStoredOrDisk" => {
                        let doc_id = msg["id"].as_str().unwrap_or("").to_string();
                        let rt_c = rt_handle.clone();
                        let lib_c = lib.clone();
                        let proxy_c = proxy.clone();
                        std::thread::spawn(move || match open_stored_or_disk(&rt_c, &lib_c, &doc_id) {
                            Ok(meta) => {
                                let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                                let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, meta, None));
                            }
                            Err(e) => {
                                let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(e)));
                            }
                        });
                    }
                    "openDocInReader" => {
                        let doc_id = msg["id"].as_str().unwrap_or("").to_string();
                        let rt_c = rt_handle.clone();
                        let lib_c = lib.clone();
                        let proxy_c = proxy.clone();
                        std::thread::spawn(move || {
                            match open_stored_or_disk(&rt_c, &lib_c, &doc_id) {
                                Ok(meta) => {
                                    let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                                    let _ = proxy_c.send_event(AppEvent::OpenInReader(vec![meta]));
                                    let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, None));
                                }
                                Err(e) => {
                                    let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(e)));
                                }
                            }
                        });
                    }
                    "pickMergePdfs" => {
                        let proxy_c = proxy.clone();
                        std::thread::spawn(move || {
                            let picked = FileDialog::new()
                                .set_title("Choose PDFs to add after this one")
                                .add_filter("PDF", &["pdf"])
                                .pick_files();
                            let Some(paths) = picked else {
                                let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, json!([]), None));
                                return;
                            };
                            let mut out = Vec::new();
                            for p in paths {
                                match std::fs::read(&p) {
                                    Ok(b) => out.push(B64.encode(b)),
                                    Err(e) => {
                                        let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(format!("{}: {e}", p.display()))));
                                        return;
                                    }
                                }
                            }
                            let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, json!(out), None));
                        });
                    }
                    "saveFile" => {
                        let name = msg["name"].as_str().unwrap_or("output").to_string();
                        let ext = msg["ext"].as_str().unwrap_or("pdf").to_string();
                        let b64 = msg["data"].as_str().unwrap_or("").to_string();
                        let open_after = msg["openAfter"] == true;
                        let rt_c = rt_handle.clone();
                        let lib_c = lib.clone();
                        let proxy_c = proxy.clone();
                        std::thread::spawn(move || {
                            let bytes = match B64.decode(b64) {
                                Ok(b) => b,
                                Err(e) => {
                                    let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(e.to_string())));
                                    return;
                                }
                            };
                            let label = if ext == "pdf" { "PDF Document" } else { "Markdown" };
                            let target_path = FileDialog::new()
                                .set_file_name(&name)
                                .add_filter(label, &[ext.as_str()])
                                .save_file();
                            let Some(dest) = target_path else {
                                let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, None));
                                return;
                            };
                            if let Err(e) = std::fs::write(&dest, &bytes) {
                                let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(format!("Could not save: {e}"))));
                                return;
                            }
                            if open_after {
                                match ingest_paths(&rt_c, &lib_c, &[dest]) {
                                    Ok(mut list) => {
                                        let _ = proxy_c.send_event(AppEvent::RefreshRecents);
                                        let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, list.pop().unwrap_or(Value::Null), None));
                                    }
                                    Err(e) => {
                                        let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, Some(e)));
                                    }
                                }
                            } else {
                                let _ = proxy_c.send_event(AppEvent::Reply(wid, req_id, Value::Null, None));
                            }
                        });
                    }
                    _ => reply_now(&windows, Value::Null, None),
                }
            }
            _ => {}
        }
    });
}

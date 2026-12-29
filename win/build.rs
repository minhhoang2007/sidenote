fn main() {
    println!("cargo:rerun-if-changed=icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default() == "windows" {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("icon.ico");
        res.set("ProductName", "Sidenote");
        res.set("FileDescription", "Sidenote");
        res.set("OriginalFilename", "Sidenote.exe");
        res.compile().expect("failed to compile Windows resources");
    }
}

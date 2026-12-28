import AppKit
import WebKit

/// A file the reader has opened. The original is only ever read.
@objc(SideDocument)
final class SideDocument: NSDocument {
    nonisolated(unsafe) var source: URL?
    nonisolated(unsafe) var stored: Meta?

    override class var autosavesInPlace: Bool { false }
    override var displayName: String! {
        get { stored?.name ?? super.displayName }
        set { super.displayName = newValue }
    }
    override func read(from url: URL, ofType typeName: String) throws {
        var folder: ObjCBool = false
        FileManager.default.fileExists(atPath: url.path, isDirectory: &folder)
        if folder.boolValue { throw Message("Sidenote opens files, not folders. For Pages, Numbers or Keynote, export a PDF first.") }
        source = url
    }
    override func makeWindowControllers() {
        MainActor.assumeIsolated { addWindowController(ReaderController(self)) }
    }

    /// Adds the file to the library, or finds it there, and returns its bytes.
    @MainActor
    func enter() async throws -> (Meta, Data) {
        let bytes: Data
        var meta: Meta
        if let source {
            bytes = try await Task.detached { try Data(contentsOf: source, options: .mappedIfSafe) }.value
            let made = try await Server.shared.call("docs", method: "POST", query: ["name": source.lastPathComponent, "path": source.path], body: bytes)
            meta = try JSONDecoder().decode(Meta.self, from: made.data)
        } else if let stored {
            meta = stored
            bytes = try await Server.shared.call("docs/\(meta.id)/file").data
        } else { throw Message("There is no file to open.") }
        let full = try await Server.shared.call("docs/\(meta.id)")
        meta = try JSONDecoder().decode(Meta.self, from: full.data)
        return (meta, bytes)
    }
}

/// All files with a chat, shown as covers.
@MainActor
final class LibraryController: NSWindowController, NSToolbarDelegate, NSSearchFieldDelegate {
    private let web = WebPane()

    init() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 620), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init(window: w)
        w.title = "Library"
        w.isReleasedWhenClosed = false
        w.isRestorable = false
        w.tabbingMode = .disallowed
        w.toolbarStyle = .unified
        w.contentView = web.view
        w.setContentSize(NSSize(width: 900, height: 620))
        w.center()
        let t = NSToolbar(identifier: "Library")
        t.delegate = self
        t.displayMode = .iconOnly
        w.toolbar = t
        web.onMessage = { type, body in
            if type == "openPanel" { NSDocumentController.shared.openDocument(nil) }
            if type == "openDoc", let id = body["id"] as? String { await (NSApp.delegate as? AppDelegate)?.open(id) }
            return nil
        }
        Task {
            do { try await Server.shared.ready(); web.open(["home": "1"]) } catch { NSAlert(error: error).runModal() }
        }
    }
    required init?(coder: NSCoder) { fatalError() }

    func toolbarAllowedItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(t) }
    func toolbarDefaultItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { [.flexibleSpace, .search] }
    func toolbar(_ t: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar f: Bool) -> NSToolbarItem? {
        let i = NSSearchToolbarItem(itemIdentifier: id)
        i.searchField.delegate = self
        return i
    }
    func controlTextDidChange(_ n: Notification) { if let f = n.object as? NSSearchField { web.run("filter", f.stringValue) } }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var library: LibraryController?

    func applicationWillFinishLaunching(_ n: Notification) { NSApp.mainMenu = makeMenu() }

    func applicationDidFinishLaunching(_ n: Notification) {
        NSApp.activate(ignoringOtherApps: true)
        Task {
            do { try await Server.shared.ready() } catch {
                NSAlert(error: error).runModal()
                NSApp.terminate(nil)
                return
            }
            if NSDocumentController.shared.documents.isEmpty { NSDocumentController.shared.openDocument(nil) }
        }
    }
    func applicationShouldOpenUntitledFile(_ s: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows v: Bool) -> Bool {
        if !v { NSDocumentController.shared.openDocument(nil) }
        return false
    }
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ n: Notification) { Server.shared.stop() }

    @objc func showLibrary(_ s: Any?) {
        if library == nil { library = LibraryController() }
        library?.showWindow(nil)
        library?.window?.makeKeyAndOrderFront(nil)
    }

    /// Opens a library entry: the original if it is still there, otherwise the stored copy.
    func open(_ id: String) async {
        do {
            let meta = try JSONDecoder().decode(Meta.self, from: try await Server.shared.call("docs/\(id)").data)
            let docs = NSDocumentController.shared
            if let path = meta.path, FileManager.default.isReadableFile(atPath: path) {
                docs.openDocument(withContentsOf: URL(fileURLWithPath: path), display: true) { _, _, e in if let e { NSAlert(error: e).runModal() } }
                return
            }
            if let open = docs.documents.first(where: { ($0 as? SideDocument)?.stored?.id == id }) { open.showWindows(); return }
            let d = SideDocument()
            d.stored = meta
            docs.addDocument(d)
            d.makeWindowControllers()
            d.showWindows()
        } catch { NSAlert(error: error).runModal() }
    }

    private func makeMenu() -> NSMenu {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let m = NSMenu(title: title)
            items.forEach(m.addItem)
            let holder = NSMenuItem()
            holder.submenu = m
            bar.addItem(holder)
            return m
        }
        func item(_ t: String, _ a: Selector?, _ k: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
            i.keyEquivalentModifierMask = mods
            return i
        }
        func line() -> NSMenuItem { .separator() }
        typealias R = ReaderController

        _ = menu("Sidenote", [
            item("About Sidenote", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), line(),
            item("Hide Sidenote", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))), line(),
            item("Quit Sidenote", #selector(NSApplication.terminate(_:)), "q"),
        ])
        let recent = item("Open Recent", nil)
        recent.submenu = NSMenu(title: "Open Recent")
        recent.submenu?.addItem(item("Clear Menu", #selector(NSDocumentController.clearRecentDocuments(_:))))
        _ = menu("File", [
            item("Open…", #selector(NSDocumentController.openDocument(_:)), "o"), recent,
            item("Library", #selector(showLibrary(_:)), "l", [.command, .shift]), line(),
            item("Close", #selector(NSWindow.performClose(_:)), "w"), line(),
            item("Export Annotated PDF…", #selector(R.exportAnnotated(_:)), "e", [.command, .shift]),
            item("Copy Pages to New PDF…", #selector(R.extractPages(_:))),
            item("Merge with Other PDFs…", #selector(R.mergeFiles(_:))),
            item("Export Chat as Markdown…", #selector(R.exportChat(_:))), line(),
            item("Print…", #selector(R.printDocument(_:)), "p"),
        ])
        _ = menu("Edit", [
            item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), line(),
            item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"), item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a"), line(),
            item("Ask About Selection", #selector(R.askSelection(_:)), "a", [.command, .shift]),
            item("Explain Selection", #selector(R.explainSelection(_:)), "x", [.command, .shift]), line(),
            item("Find…", #selector(R.find(_:)), "f"), item("Find Next", #selector(R.findNext(_:)), "g"), item("Find Previous", #selector(R.findPrevious(_:)), "g", [.command, .shift]),
        ])
        _ = menu("View", [
            item("Hide Sidebar", #selector(R.hideSidebar(_:)), "1", [.command, .option]), item("Thumbnails", #selector(R.showThumbnails(_:)), "2", [.command, .option]),
            item("Table of Contents", #selector(R.showContents(_:)), "3", [.command, .option]), line(),
            item("Show or Hide Chat", #selector(R.toggleChat(_:)), "c", [.command, .option]), line(),
            item("Actual Size", #selector(R.actualSize(_:)), "0"), item("Zoom to Fit", #selector(R.zoomToFit(_:)), "9"),
            item("Zoom In", #selector(R.zoomIn(_:)), "+"), item("Zoom Out", #selector(R.zoomOut(_:)), "-"), line(),
            item("Show Markup Toolbar", #selector(R.toggleMarkup(_:)), "a", [.command, .control]),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        _ = menu("Go", [item("Go to Page…", #selector(R.goToPage(_:)), "g", [.command, .option])])
        _ = menu("Tools", [
            item("Snip and Ask", #selector(R.snip(_:)), "k"), item("Summarize This File", #selector(R.summarize(_:))), line(),
            item("Select Text", #selector(R.selectTool(_:)), "1", [.command, .control]), item("Highlight", #selector(R.highlightTool(_:)), "h", [.command, .control]),
            item("Underline", #selector(R.underlineTool(_:)), "u", [.command, .control]), item("Draw", #selector(R.penTool(_:)), "d", [.command, .control]),
            item("Note", #selector(R.noteTool(_:)), "n", [.command, .control]), item("Erase", #selector(R.eraseTool(_:)), "e", [.command, .control]), line(),
            item("Rotate Left", #selector(R.rotateLeft(_:)), "l"), item("Rotate Right", #selector(R.rotateRight(_:)), "r"), line(),
            item("Clear Chat…", #selector(R.clearChat(_:))),
        ])
        NSApp.windowsMenu = menu("Window", [item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:))), line(),
            item("Show Next Tab", #selector(NSWindow.selectNextTab(_:)), "\t", .control), item("Show Previous Tab", #selector(NSWindow.selectPreviousTab(_:)), "\t", [.control, .shift])])
        return bar
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}

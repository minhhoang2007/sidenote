import AppKit
import PDFKit
import UniformTypeIdentifiers
import WebKit

extension NSToolbarItem.Identifier {
    static let side = Self("side"), zoom = Self("zoom"), highlight = Self("highlight"), snip = Self("snip"), rotate = Self("rotate")
    static let markup = Self("markup"), info = Self("info"), share = Self("share"), chat = Self("chat"), search = Self("search")
}

/// One document window: sidebar, pages and chat under a standard toolbar.
@MainActor
final class ReaderController: NSWindowController, NSWindowDelegate, NSToolbarDelegate, NSSearchFieldDelegate, NSMenuItemValidation, NSSharingServicePickerToolbarItemDelegate {
    private let doc: SideDocument
    let undo = UndoManager()
    private let split = NSSplitViewController()
    private let sideItem: NSSplitViewItem
    private let mainItem: NSSplitViewItem
    private let chatItem: NSSplitViewItem
    private let sideView = Backdrop()
    private let mainView = NSView()
    private let thumbs = ThumbList()
    private let contents = ContentsList()
    private let web = WebPane()
    private var pdf: PDFPane?
    private var meta: Meta?
    private var sideMode = UserDefaults.standard.string(forKey: "sideMode") ?? "pages"
    private var place = (n: 1, total: 0)
    private var closing = false

    private let markupBar = NSTitlebarAccessoryViewController()
    private let findBar = NSTitlebarAccessoryViewController()
    private let findLabel = NSTextField(labelWithString: "")
    private var toolButtons: [Tool: NSButton] = [:]
    private let inkButton = NSPopUpButton(frame: .zero, pullsDown: true)
    private var searchItem: NSSearchToolbarItem?
    private var highlightItem: NSMenuToolbarItem?
    private var hits: [PDFSelection] = []
    private var hit = 0
    private var searchTimer: Timer?
    private var viewTimer: Timer?
    private var snipLayer: SnipLayer?

    init(_ doc: SideDocument) {
        self.doc = doc
        func pane(_ v: NSView) -> NSViewController { let c = NSViewController(); c.view = v; return c }
        let chatHolder = NSView(frame: NSRect(x: 0, y: 0, width: 380, height: 800))
        sideView.frame = NSRect(x: 0, y: 0, width: 180, height: 800)
        mainView.frame = NSRect(x: 0, y: 0, width: 760, height: 800)
        sideItem = NSSplitViewItem(viewController: pane(sideView))
        mainItem = NSSplitViewItem(viewController: pane(mainView))
        chatItem = NSSplitViewItem(viewController: pane(chatHolder))
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init(window: w)

        sideItem.canCollapse = true
        sideItem.minimumThickness = 140
        sideItem.maximumThickness = 320
        sideItem.holdingPriority = .init(260)
        sideItem.isCollapsed = true
        mainItem.minimumThickness = 360
        chatItem.canCollapse = true
        chatItem.minimumThickness = 290
        chatItem.maximumThickness = 760
        chatItem.holdingPriority = .init(260)
        chatItem.isCollapsed = true
        [sideItem, mainItem, chatItem].forEach(split.addSplitViewItem)
        split.splitView.dividerStyle = .thin
        sideView.wantsLayer = true

        w.contentViewController = split
        w.setContentSize(NSSize(width: 1320, height: 860))
        w.center()
        w.setFrameAutosaveName("Reader")
        w.delegate = self
        w.isRestorable = false
        w.tabbingMode = .preferred
        w.tabbingIdentifier = "reader"
        w.toolbarStyle = .unified
        w.minSize = NSSize(width: 760, height: 420)
        let bar = NSToolbar(identifier: "Reader")
        bar.delegate = self
        bar.displayMode = .iconOnly
        bar.allowsUserCustomization = true
        w.toolbar = bar
        buildBars()

        web.onMessage = { [weak self] type, body in await self?.message(type, body) }
        NotificationCenter.default.addObserver(self, selector: #selector(pageChanged), name: .PDFViewPageChanged, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(pageChanged), name: .PDFViewVisiblePagesChanged, object: nil)
        Task { await self.begin() }
    }
    required init?(coder: NSCoder) { fatalError() }

    // MARK: opening

    private func show(_ v: NSView, in host: NSView) {
        host.subviews.forEach { $0.removeFromSuperview() }
        v.frame = host.bounds
        v.autoresizingMask = [.width, .height]
        host.addSubview(v)
    }

    private func notice(_ text: String) {
        let label = NSTextField(wrappingLabelWithString: text)
        label.alignment = .center
        label.textColor = .secondaryLabelColor
        label.font = .systemFont(ofSize: 14)
        label.translatesAutoresizingMaskIntoConstraints = false
        mainView.subviews.forEach { $0.removeFromSuperview() }
        mainView.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: mainView.centerXAnchor), label.centerYAnchor.constraint(equalTo: mainView.centerYAnchor),
            label.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
        ])
    }

    private func begin() async {
        window?.title = doc.displayName
        do {
            let (meta, bytes) = try await doc.enter()
            guard !closing else { return }
            self.meta = meta
            window?.title = doc.displayName
            if let pages = try await pdfData(meta, bytes) { try await openPDF(meta, pages) } else { openWeb(meta) }
        } catch { notice(error.localizedDescription) }
    }

    /// PDFs as they are, plus Office files when LibreOffice can turn them into PDFs.
    private func pdfData(_ meta: Meta, _ bytes: Data) async throws -> Data? {
        if bytes.prefix(1024).range(of: Data("%PDF-".utf8)) != nil { return bytes }
        let ext = (meta.name as NSString).pathExtension.lowercased()
        guard ["pptx", "ppt", "pps", "ppsx", "pptm", "odp", "odt", "doc"].contains(ext) else { return nil }
        notice("Converting \(meta.name)")
        guard let made = try? await Server.shared.call("docs/\(meta.id)/converted"), made.type.contains("pdf") else { return nil }
        return made.data
    }

    private func openPDF(_ meta: Meta, _ data: Data) async throws {
        guard let pane = PDFPane(data: data, owner: self) else { throw Message("This PDF is damaged and could not be opened.") }
        while pane.document.isLocked {
            guard let word = askPassword() else { window?.close(); return }
            if pane.document.unlock(withPassword: word) { pane.password = word }
        }
        guard pane.document.pageCount > 0 else { throw Message("This PDF has no pages.") }
        pdf = pane
        show(pane, in: mainView)
        pane.load(meta.marks ?? [])

        thumbs.show(pane.document)
        thumbs.go = { [weak pane] n in pane?.go(n) }
        contents.items = headings(pane.document.outlineRoot, 0)
        place.total = pane.document.pageCount

        let host = chatItem.viewController.view
        show(web.view, in: host)
        web.open(["doc": meta.id, "pdf": "1"])
        chatItem.isCollapsed = UserDefaults.standard.bool(forKey: "hideChat")
        showSide(UserDefaults.standard.bool(forKey: "hideSide") ? nil : sideMode)
        window?.layoutIfNeeded()
        if !sideItem.isCollapsed { split.splitView.setPosition(180, ofDividerAt: 0) }
        if !chatItem.isCollapsed { split.splitView.setPosition(split.splitView.bounds.width - 390, ofDividerAt: 1) }
        pane.view.autoScales = true
        DispatchQueue.main.async {
            if let v = meta.view, v.n != nil { pane.restore(v) } else { pane.go(1) }
            self.pageChanged()
        }
        window?.makeFirstResponder(pane.view)
        if meta.thumb != meta.hash, let url = pane.picture(1, MarkRect(x: 0, y: 0, w: 1, h: 1), longSide: 560, jpeg: true) { saveCover(url) }
        refreshTools()
    }

    private func openWeb(_ meta: Meta) {
        show(web.view, in: mainView)
        web.open(["doc": meta.id])
        window?.makeFirstResponder(web.view)
        refreshTools()
    }

    private func askPassword() -> String? {
        let a = NSAlert()
        a.messageText = "“\(doc.displayName ?? "This PDF")” is locked"
        a.informativeText = "Enter the password to open it."
        let f = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
        a.accessoryView = f
        a.addButton(withTitle: "Open")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = f
        return a.runModal() == .alertFirstButtonReturn ? f.stringValue : nil
    }

    private func headings(_ root: PDFOutline?, _ depth: Int) -> [Heading] {
        guard let root else { return [] }
        return (0..<root.numberOfChildren).flatMap { i -> [Heading] in
            guard let c = root.child(at: i) else { return [] }
            let go: () -> Void = { [weak self] in
                if let d = c.destination { self?.pdf?.view.go(to: d) } else if let a = c.action { self?.pdf?.view.perform(a) }
            }
            return [Heading(title: c.label ?? "", depth: depth, go: go)] + (depth < 4 ? headings(c, depth + 1) : [])
        }
    }

    private func saveCover(_ url: String) {
        guard let id = meta?.id, let comma = url.firstIndex(of: ","), let raw = Data(base64Encoded: String(url[url.index(after: comma)...])), let image = NSImage(data: raw) else { return }
        let w = min(440, image.size.width)
        let size = NSSize(width: w, height: w * image.size.height / max(1, image.size.width))
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: max(1, Int(size.height)), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(origin: .zero, size: size))
        NSGraphicsContext.restoreGraphicsState()
        guard let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85]) else { return }
        Task { try? await Server.shared.call("docs/\(id)/thumb", method: "PUT", body: jpeg) }
    }

    // MARK: messages from the page

    private func message(_ type: String, _ b: [String: Any]) async -> Any? {
        switch type {
        case "pages":
            guard let pdf else { return nil }
            let data = pdf.data, word = pdf.password
            let texts = await Task.detached(priority: .userInitiated) { () -> [String] in
                guard let d = PDFDocument(data: data) else { return [] }
                if d.isLocked, let word { d.unlock(withPassword: word) }
                return (0..<d.pageCount).map { d.page(at: $0)?.string ?? "" }
            }.value
            let sum = texts.reduce(0) { $0 + $1.trimmingCharacters(in: .whitespacesAndNewlines).count }
            return ["pages": texts, "current": pdf.current, "scanned": sum < texts.count * 25] as [String: Any]
        case "goto":
            if let n = b["n"] as? Int { pdf?.go(n, rect: rect(b["rect"])) }
        case "snips":
            let list = (b["list"] as? [[String: Any]] ?? []).compactMap { s -> (n: Int, rect: MarkRect, message: String)? in
                guard let n = s["n"] as? Int, let r = rect(s["rect"]), let m = s["message"] as? String else { return nil }
                return (n, r, m)
            }
            pdf?.setSnips(list)
        case "pageImage":
            if let n = b["n"] as? Int { return pdf?.picture(n, MarkRect(x: 0, y: 0, w: 1, h: 1), longSide: 1200, jpeg: true) }
        case "place":
            place = (b["n"] as? Int ?? 1, b["total"] as? Int ?? 1)
            window?.subtitle = place.total > 1 ? "Part \(place.n) of \(place.total)" : ""
        case "outline":
            contents.items = (b["items"] as? [[String: Any]] ?? []).map { o in
                let n = o["n"] as? Int ?? 1
                return Heading(title: o["title"] as? String ?? "", depth: o["depth"] as? Int ?? 0) { [weak self] in self?.web.run("goto", n) }
            }
            if !contents.items.isEmpty, !UserDefaults.standard.bool(forKey: "hideSide") {
                showSide("contents", remember: false)
                split.splitView.setPosition(180, ofDividerAt: 0)
            }
        case "found": findLabel.stringValue = found(b["at"] as? Int ?? 0, b["count"] as? Int ?? 0)
        case "cover": if let url = b["url"] as? String { saveCover(url) }
        case "save": if let name = b["name"] as? String, let text = b["text"] as? String { save(name, UTType(filenameExtension: "md")) { try Data(text.utf8).write(to: $0) } }
        default: break
        }
        return nil
    }

    private func rect(_ v: Any?) -> MarkRect? {
        guard let r = v as? [String: Any], let x = r["x"] as? Double, let y = r["y"] as? Double, let w = r["w"] as? Double, let h = r["h"] as? Double else { return nil }
        return MarkRect(x: x, y: y, w: w, h: h)
    }

    func reveal(_ message: String) {
        setChat(true)
        web.run("reveal", message)
    }

    func saveMarks(_ list: [Mark]) {
        if let id = meta?.id { Server.shared.put("docs/\(id)/marks", list) }
        thumbs.refresh(place.n)
        refreshTools()
    }

    @objc private func pageChanged() {
        guard let pdf, !closing else { return }
        place.n = pdf.current
        window?.subtitle = "Page \(place.n) of \(place.total)"
        web.run("page", place.n)
        thumbs.mark(place.n)
        viewTimer?.invalidate()
        viewTimer = .scheduledTimer(withTimeInterval: 0.8, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.saveView() } }
    }
    private func saveView() { if let id = meta?.id, let pdf { Server.shared.put("docs/\(id)/view", pdf.state) } }

    // MARK: toolbar

    func toolbarAllowedItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] { toolbarDefaultItemIdentifiers(t) + [.flexibleSpace, .space] }
    func toolbarDefaultItemIdentifiers(_ t: NSToolbar) -> [NSToolbarItem.Identifier] {
        [.side, .flexibleSpace, .zoom, .highlight, .snip, .rotate, .markup, .info, .share, .chat, .search]
    }

    private func symbol(_ name: String, _ label: String) -> NSImage { NSImage(systemSymbolName: name, accessibilityDescription: label) ?? NSImage() }

    func toolbar(_ t: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier, willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        func button(_ icon: String, _ label: String, _ tip: String, _ action: Selector) -> NSToolbarItem {
            let i = NSToolbarItem(itemIdentifier: id)
            i.image = symbol(icon, label)
            i.label = label
            i.toolTip = tip
            i.target = self
            i.action = action
            i.isBordered = true
            return i
        }
        switch id {
        case .side:
            let i = NSMenuToolbarItem(itemIdentifier: id)
            i.image = symbol("sidebar.left", "View")
            i.label = "View"
            i.toolTip = "Sidebar"
            i.menu = sideMenu()
            i.isNavigational = true
            return i
        case .zoom:
            let g = NSToolbarItemGroup(itemIdentifier: id, images: [symbol("minus.magnifyingglass", "Zoom Out"), symbol("1.magnifyingglass", "Actual Size"), symbol("plus.magnifyingglass", "Zoom In")],
                                       selectionMode: .momentary, labels: ["Zoom Out", "Actual Size", "Zoom In"], target: self, action: #selector(zoomGroup(_:)))
            g.label = "Zoom"
            return g
        case .highlight:
            let i = NSMenuToolbarItem(itemIdentifier: id)
            i.image = symbol("highlighter", "Highlight")
            i.label = "Highlight"
            i.toolTip = "Highlight"
            i.target = self
            i.action = #selector(toggleHighlight(_:))
            i.menu = inkMenu(underline: true)
            i.isBordered = true
            i.autovalidates = false
            i.isEnabled = pdf != nil
            highlightItem = i
            return i
        case .snip: return button("viewfinder", "Snip", "Snip an area to ask about", #selector(snip(_:)))
        case .rotate: return button("rotate.left", "Rotate", "Rotate this page", #selector(rotateLeft(_:)))
        case .markup: return button("pencil.tip.crop.circle", "Markup", "Show or hide drawing tools", #selector(toggleMarkup(_:)))
        case .info: return button("info.circle", "Info", "About this file", #selector(showInfo(_:)))
        case .share:
            let i = NSSharingServicePickerToolbarItem(itemIdentifier: id)
            i.delegate = self
            return i
        case .chat: return button("bubble.left.and.text.bubble.right", "Chat", "Show or hide the chat", #selector(toggleChat(_:)))
        case .search:
            let i = NSSearchToolbarItem(itemIdentifier: id)
            i.searchField.delegate = self
            i.preferredWidthForSearchField = 220
            searchItem = i
            return i
        default: return nil
        }
    }

    func items(for item: NSSharingServicePickerToolbarItem) -> [Any] { doc.source.map { [$0] } ?? [] }

    private func sideMenu() -> NSMenu {
        let m = NSMenu()
        m.addItem(withTitle: "Hide Sidebar", action: #selector(hideSidebar(_:)), keyEquivalent: "")
        m.addItem(withTitle: "Thumbnails", action: #selector(showThumbnails(_:)), keyEquivalent: "")
        m.addItem(withTitle: "Table of Contents", action: #selector(showContents(_:)), keyEquivalent: "")
        m.items.forEach { $0.target = self }
        m.addItem(.separator())
        m.addItem(withTitle: "Library", action: #selector(AppDelegate.showLibrary(_:)), keyEquivalent: "")
        return m
    }

    private func inkMenu(underline: Bool) -> NSMenu {
        let m = NSMenu()
        for (i, k) in Ink.all.enumerated() {
            let item = NSMenuItem(title: k.title, action: underline ? #selector(highlightWith(_:)) : #selector(pickInk(_:)), keyEquivalent: "")
            item.tag = i
            item.target = self
            item.image = NSImage(size: NSSize(width: 14, height: 14), flipped: false) { r in
                k.soft.setFill()
                NSBezierPath(ovalIn: r.insetBy(dx: 1, dy: 1)).fill()
                return true
            }
            m.addItem(item)
        }
        if underline {
            m.addItem(.separator())
            let u = NSMenuItem(title: "Underline", action: #selector(underlineTool(_:)), keyEquivalent: "")
            u.target = self
            u.image = symbol("underline", "Underline")
            m.addItem(u)
        }
        return m
    }

    private func buildBars() {
        func toolButton(_ icon: String, _ tip: String, _ action: Selector) -> NSButton {
            let b = NSButton(image: symbol(icon, tip), target: self, action: action)
            b.bezelStyle = .accessoryBarAction
            b.isBordered = true
            b.showsBorderOnlyWhileMouseInside = true
            b.toolTip = tip
            b.setButtonType(.pushOnPushOff)
            return b
        }
        let list: [(Tool, String, String)] = [(.select, "character.cursor.ibeam", "Select Text"), (.pen, "scribble.variable", "Draw"), (.underline, "underline", "Underline"), (.note, "note.text", "Note"), (.erase, "eraser", "Erase")]
        let row = NSStackView()
        row.spacing = 6
        row.edgeInsets = NSEdgeInsets(top: 3, left: 12, bottom: 5, right: 12)
        for (i, (tool, icon, tip)) in list.enumerated() {
            let b = toolButton(icon, tip, #selector(pickTool(_:)))
            b.tag = i
            b.identifier = .init(tool.rawValue)
            toolButtons[tool] = b
            row.addView(b, in: .center)
        }
        inkButton.bezelStyle = .accessoryBarAction
        inkButton.showsBorderOnlyWhileMouseInside = true
        let colors = inkMenu(underline: false)
        colors.insertItem(NSMenuItem(title: "", action: nil, keyEquivalent: ""), at: 0)
        inkButton.menu = colors
        inkButton.toolTip = "Color"
        row.addView(inkButton, in: .center)
        accessory(markupBar, row, height: 34)

        let bar = NSStackView()
        bar.spacing = 8
        bar.edgeInsets = NSEdgeInsets(top: 3, left: 12, bottom: 5, right: 12)
        findLabel.textColor = .secondaryLabelColor
        findLabel.font = .systemFont(ofSize: 12)
        let steps = NSSegmentedControl(images: [symbol("chevron.left", "Previous"), symbol("chevron.right", "Next")], trackingMode: .momentary, target: self, action: #selector(findStep(_:)))
        let done = NSButton(title: "Done", target: self, action: #selector(endFind(_:)))
        done.bezelStyle = .accessoryBarAction
        bar.addView(findLabel, in: .trailing)
        bar.addView(steps, in: .trailing)
        bar.addView(done, in: .trailing)
        accessory(findBar, bar, height: 34)
    }

    private func accessory(_ c: NSTitlebarAccessoryViewController, _ v: NSView, height: CGFloat) {
        v.frame = NSRect(x: 0, y: 0, width: 800, height: height)
        c.view = v
        c.layoutAttribute = .bottom
        window?.addTitlebarAccessoryViewController(c)
        c.isHidden = true
    }

    private func refreshTools() {
        let tool = pdf?.tool ?? .select
        for (t, b) in toolButtons { b.state = t == tool ? .on : .off }
        let ink = Ink.named(pdf?.ink ?? "yellow")
        inkButton.menu?.items.first?.image = NSImage(size: NSSize(width: 14, height: 14), flipped: false) { r in
            ink.soft.setFill()
            NSBezierPath(ovalIn: r.insetBy(dx: 1, dy: 1)).fill()
            return true
        }
        let base = symbol("highlighter", "Highlight")
        highlightItem?.image = tool == .highlight ? base.withSymbolConfiguration(.init(paletteColors: [ink.strong])) : base
        highlightItem?.isEnabled = pdf != nil
        window?.toolbar?.validateVisibleItems()
    }

    // MARK: sidebar and chat

    private func showSide(_ mode: String?, remember: Bool = true) {
        if remember {
            UserDefaults.standard.set(mode == nil, forKey: "hideSide")
            if let mode { UserDefaults.standard.set(mode, forKey: "sideMode") }
        }
        guard var mode else { sideItem.isCollapsed = true; return }
        if pdf == nil { mode = "contents" } else if contents.items.isEmpty { mode = "pages" }
        guard pdf != nil || !contents.items.isEmpty else { sideItem.isCollapsed = true; return }
        sideMode = mode
        show(mode == "pages" ? thumbs : contents, in: sideView)
        sideItem.isCollapsed = false
    }
    @objc func hideSidebar(_ s: Any?) { showSide(nil) }
    @objc func showThumbnails(_ s: Any?) { showSide("pages") }
    @objc func showContents(_ s: Any?) { showSide("contents") }

    private func setChat(_ on: Bool) {
        guard pdf != nil else { if !on { web.run("toggleChat") }; return }
        UserDefaults.standard.set(!on, forKey: "hideChat")
        chatItem.animator().isCollapsed = !on
    }
    @objc func toggleChat(_ s: Any?) { if pdf == nil { web.run("toggleChat") } else { setChat(chatItem.isCollapsed) } }

    // MARK: actions

    @objc private func zoomGroup(_ g: NSToolbarItemGroup) { [zoomOut, actualSize, zoomIn][max(0, g.selectedIndex)](nil) }
    @objc func zoomIn(_ s: Any?) { if let pdf { pdf.view.zoomIn(nil) } else { web.run("zoom", "in") } }
    @objc func zoomOut(_ s: Any?) { if let pdf { pdf.view.zoomOut(nil) } else { web.run("zoom", "out") } }
    @objc func actualSize(_ s: Any?) { if let pdf { pdf.view.scaleFactor = 1 } else { web.run("zoom", "fit") } }
    @objc func zoomToFit(_ s: Any?) { if let pdf { pdf.view.autoScales = true } else { web.run("zoom", "fit") } }
    @objc func rotateLeft(_ s: Any?) { turn(-90) }
    @objc func rotateRight(_ s: Any?) { turn(90) }
    private func turn(_ d: Int) {
        guard let pdf, let page = pdf.view.currentPage else { return }
        page.rotation = (page.rotation + d + 360) % 360
        pdf.view.layoutDocumentView()
        thumbs.refresh(place.n, resized: true)
        saveView()
    }

    @objc private func toggleHighlight(_ s: Any?) { use(pdf?.tool == .highlight ? .select : .highlight) }
    @objc private func highlightWith(_ i: NSMenuItem) { pdf?.ink = Ink.all[i.tag].name; use(.highlight) }
    @objc private func pickInk(_ i: NSMenuItem) { pdf?.ink = Ink.all[i.tag].name; refreshTools() }
    @objc private func pickTool(_ b: NSButton) { if let t = b.identifier.flatMap({ Tool(rawValue: $0.rawValue) }) { use(t) } }
    @objc func selectTool(_ s: Any?) { use(.select) }
    @objc func highlightTool(_ s: Any?) { use(.highlight) }
    @objc func underlineTool(_ s: Any?) { use(.underline) }
    @objc func penTool(_ s: Any?) { use(.pen) }
    @objc func noteTool(_ s: Any?) { use(.note) }
    @objc func eraseTool(_ s: Any?) { use(.erase) }
    private func use(_ t: Tool) {
        pdf?.choose(t)
        if [.pen, .note, .erase].contains(t) { markupBar.isHidden = false }
        refreshTools()
    }
    @objc func toggleMarkup(_ s: Any?) {
        markupBar.isHidden.toggle()
        if markupBar.isHidden { use(.select) }
    }

    @objc func highlightSelection(_ s: Any?) { pdf?.markSelection("highlight") }
    @objc func askSelection(_ s: Any?) { selection("attach", false) }
    @objc func explainSelection(_ s: Any?) { selection("explain", true) }
    private func selection(_ name: String, _ explain: Bool) {
        guard let pdf else { web.run("askSelection", explain); return }
        guard let s = pdf.selection() else { NSSound.beep(); return }
        setChat(true)
        web.run(name, s)
        if !explain { focusChat() }
    }
    private func focusChat() {
        window?.makeFirstResponder(web.view)
        web.run("focusChat")
    }

    @objc func snip(_ s: Any?) {
        guard snipLayer == nil, meta != nil else { return }
        // With text already selected, the button asks about that.
        if let pdf, pdf.view.currentSelection?.string?.isEmpty == false { askSelection(nil); return }
        let layer = SnipLayer(frame: mainView.bounds)
        layer.autoresizingMask = [.width, .height]
        layer.nextDocument = pdf?.view ?? web.view
        layer.done = { [weak self] area in self?.finishSnip(area) }
        mainView.addSubview(layer)
        snipLayer = layer
        window?.makeFirstResponder(layer)
    }
    private func finishSnip(_ area: NSRect?) {
        guard let layer = snipLayer else { return }
        snipLayer = nil
        layer.removeFromSuperview()
        window?.makeFirstResponder(pdf?.view ?? web.view)
        guard let area else { return }
        if let pdf {
            guard let s = pdf.snip(pdf.view.convert(area, from: mainView)) else { NSSound.beep(); return }
            setChat(true)
            web.run("attach", s)
        } else {
            let r = web.view.convert(area, from: mainView)
            let y = web.view.isFlipped ? r.minY : web.view.bounds.height - r.maxY
            web.run("snip", Double(r.minX), Double(y), Double(r.width), Double(r.height))
        }
        focusChat()
    }

    @objc func summarize(_ s: Any?) { setChat(true); web.run("summarize") }
    @objc func clearChat(_ s: Any?) { setChat(true); web.run("clear") }
    @objc func exportChat(_ s: Any?) { web.run("exportChat") }

    @objc func showInfo(_ s: Any?) {
        guard meta != nil, let window else { return }
        var rows: [(String, String)] = [("Name", doc.displayName!)]
        if let u = doc.source { rows.append(("Where", u.deletingLastPathComponent().path(percentEncoded: false))) }
        if let pdf {
            rows.append(("Pages", String(pdf.document.pageCount)))
            let a = pdf.document.documentAttributes ?? [:]
            for (k, key) in [("Title", PDFDocumentAttribute.titleAttribute), ("Author", .authorAttribute), ("Created with", .creatorAttribute)] {
                if let v = a[key] as? String, !v.isEmpty { rows.append((k, v)) }
            }
            if let b = pdf.view.currentPage?.box { rows.append(("Page size", String(format: "%.0f × %.0f mm", b.width * 0.352778, b.height * 0.352778))) }
        }
        let grid = NSGridView(views: rows.map { r -> [NSView] in
            let k = NSTextField(labelWithString: r.0)
            k.textColor = .secondaryLabelColor
            let v = NSTextField(wrappingLabelWithString: r.1)
            v.preferredMaxLayoutWidth = 260
            return [k, v]
        })
        grid.column(at: 0).xPlacement = .trailing
        grid.rowSpacing = 7
        grid.columnSpacing = 10
        let c = NSViewController()
        let host = NSView()
        grid.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(grid)
        NSLayoutConstraint.activate([
            grid.topAnchor.constraint(equalTo: host.topAnchor, constant: 16), grid.bottomAnchor.constraint(equalTo: host.bottomAnchor, constant: -16),
            grid.leadingAnchor.constraint(equalTo: host.leadingAnchor, constant: 16), grid.trailingAnchor.constraint(equalTo: host.trailingAnchor, constant: -16),
        ])
        c.view = host
        let pop = NSPopover()
        pop.behavior = .transient
        pop.contentViewController = c
        if let item = window.toolbar?.items.first(where: { $0.itemIdentifier == .info }) { pop.show(relativeTo: item) } else { pop.show(relativeTo: mainView.bounds, of: mainView, preferredEdge: .maxY) }
    }

    // MARK: search

    @objc func find(_ s: Any?) { searchItem?.beginSearchInteraction() }
    func controlTextDidChange(_ n: Notification) {
        searchTimer?.invalidate()
        searchTimer = .scheduledTimer(withTimeInterval: 0.25, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.search() } }
    }
    func control(_ c: NSControl, textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        if sel == #selector(NSResponder.insertNewline(_:)) { step(NSEvent.modifierFlags.contains(.shift) ? -1 : 1); return true }
        if sel == #selector(NSResponder.cancelOperation(_:)) { endFind(nil); return true }
        return false
    }
    private func found(_ at: Int, _ count: Int) -> String { count == 0 ? "Not found" : "\(at) of \(count)" }
    private func search() {
        let q = searchItem?.searchField.stringValue.trimmingCharacters(in: .whitespaces) ?? ""
        findBar.isHidden = q.isEmpty
        guard let pdf else { web.run("find", q); return }
        hits = q.isEmpty ? [] : pdf.document.findString(q, withOptions: [.caseInsensitive, .diacriticInsensitive])
        for h in hits { h.color = NSColor.systemYellow.withAlphaComponent(0.5) }
        pdf.view.highlightedSelections = hits.isEmpty ? nil : hits
        let now = pdf.current
        hit = hits.firstIndex { $0.pages.first.map(pdf.number) ?? 0 >= now } ?? 0
        reach()
    }
    private func reach() {
        findLabel.stringValue = found(hit + 1, hits.count)
        guard let pdf, hits.indices.contains(hit) else { return }
        pdf.view.go(to: hits[hit])
        pdf.view.setCurrentSelection(hits[hit], animate: true)
    }
    private func step(_ d: Int) {
        guard pdf != nil else { web.run("findStep", d); return }
        guard !hits.isEmpty else { return }
        hit = (hit + d + hits.count) % hits.count
        reach()
    }
    @objc func findNext(_ s: Any?) { step(1) }
    @objc func findPrevious(_ s: Any?) { step(-1) }
    @objc private func findStep(_ s: NSSegmentedControl) { step(s.selectedSegment == 0 ? -1 : 1) }
    @objc private func endFind(_ s: Any?) {
        searchTimer?.invalidate()
        searchItem?.searchField.stringValue = ""
        search()
        pdf?.view.clearSelection()
        searchItem?.endSearchInteraction()
        window?.makeFirstResponder(pdf?.view ?? web.view)
    }

    @objc func goToPage(_ s: Any?) {
        guard let window else { return }
        let a = NSAlert()
        a.messageText = "Go to \(pdf == nil ? "part" : "page"):"
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 120, height: 24))
        f.placeholderString = "1 to \(place.total)"
        a.accessoryView = f
        a.addButton(withTitle: "Go")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = f
        a.beginSheetModal(for: window) { [weak self] r in
            guard r == .alertFirstButtonReturn, let n = Int(f.stringValue), let self else { return }
            if let pdf = self.pdf { pdf.go(n) } else { self.web.run("goto", n) }
        }
    }

    // MARK: files

    private func save(_ name: String, _ type: UTType?, _ write: @escaping (URL) throws -> Void) {
        guard let window else { return }
        let p = NSSavePanel()
        p.nameFieldStringValue = name
        if let type { p.allowedContentTypes = [type] }
        p.beginSheetModal(for: window) { r in
            guard r == .OK, let url = p.url else { return }
            do { try write(url) } catch { NSAlert(error: error).runModal() }
        }
    }
    private var stem: String { (doc.displayName! as NSString).deletingPathExtension }

    @objc func exportAnnotated(_ s: Any?) {
        guard let out = pdf?.annotated() else { return }
        save("\(stem) annotated.pdf", .pdf) { if !out.write(to: $0) { throw Message("The PDF could not be saved there.") } }
    }
    @objc func printDocument(_ s: Any?) {
        guard let window else { return }
        let info = NSPrintInfo.shared
        if let out = pdf?.annotated() {
            out.printOperation(for: info, scalingMode: .pageScaleDownToFit, autoRotate: true)?.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        } else {
            let op = web.view.printOperation(with: info)
            op.view?.frame = web.view.bounds
            op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        }
    }
    @objc func extractPages(_ s: Any?) {
        guard let window, let src = pdf?.annotated() else { return }
        let a = NSAlert()
        a.messageText = "Copy pages to a new PDF"
        a.informativeText = "This file has \(src.pageCount) pages. Separate ranges with commas, such as 1-3, 8."
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 220, height: 24))
        f.stringValue = String(place.n)
        a.accessoryView = f
        a.addButton(withTitle: "Create PDF")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = f
        a.beginSheetModal(for: window) { [weak self] r in
            guard r == .alertFirstButtonReturn, let self else { return }
            do {
                let out = PDFDocument()
                for n in try Self.pages(f.stringValue, src.pageCount) { if let p = src.page(at: n - 1)?.copy() as? PDFPage { out.insert(p, at: out.pageCount) } }
                self.saveAndOpen(out, "\(self.stem) pages.pdf")
            } catch { DispatchQueue.main.async { NSAlert(error: error).runModal() } }
        }
    }
    static func pages(_ text: String, _ max: Int) throws -> [Int] {
        var out: [Int] = []
        for part in text.split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces) }) where !part.isEmpty {
            let ends = part.split(whereSeparator: { "-–".contains($0) }).map { Int($0.trimmingCharacters(in: .whitespaces)) }
            guard (1...2).contains(ends.count), let a = ends[0], let b = ends.last ?? nil, a >= 1, b <= max, a <= b else { throw Message("“\(part)” is not a page or range in this file.") }
            out += Array(a...b)
        }
        if out.isEmpty { throw Message("Type at least one page number.") }
        return out
    }
    @objc func mergeFiles(_ s: Any?) {
        guard let window, let out = pdf?.annotated() else { return }
        let p = NSOpenPanel()
        p.allowedContentTypes = [.pdf]
        p.allowsMultipleSelection = true
        p.message = "Choose PDFs to add after this one."
        p.beginSheetModal(for: window) { [weak self] r in
            guard r == .OK, let self else { return }
            for u in p.urls {
                guard let d = PDFDocument(url: u), !d.isLocked else { NSAlert(error: Message("\(u.lastPathComponent) could not be added.")).runModal(); return }
                for i in 0..<d.pageCount { if let page = d.page(at: i)?.copy() as? PDFPage { out.insert(page, at: out.pageCount) } }
            }
            DispatchQueue.main.async { self.saveAndOpen(out, "\(self.stem) merged.pdf") }
        }
    }
    private func saveAndOpen(_ out: PDFDocument, _ name: String) {
        DispatchQueue.main.async {
            self.save(name, .pdf) { url in
                if !out.write(to: url) { throw Message("The PDF could not be saved there.") }
                NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, _ in }
            }
        }
    }

    // MARK: window

    func validateMenuItem(_ i: NSMenuItem) -> Bool {
        let needsPDF: [Selector] = [#selector(rotateLeft(_:)), #selector(rotateRight(_:)), #selector(toggleMarkup(_:)), #selector(highlightTool(_:)), #selector(underlineTool(_:)), #selector(penTool(_:)), #selector(noteTool(_:)), #selector(eraseTool(_:)), #selector(selectTool(_:)), #selector(exportAnnotated(_:)), #selector(extractPages(_:)), #selector(mergeFiles(_:)), #selector(showThumbnails(_:)), #selector(highlightWith(_:)), #selector(highlightSelection(_:))]
        guard let a = i.action else { return true }
        let shown = !sideItem.isCollapsed
        if a == #selector(hideSidebar(_:)) { i.state = shown ? .off : .on }
        if a == #selector(showThumbnails(_:)) { i.state = shown && sideMode == "pages" ? .on : .off }
        if a == #selector(showContents(_:)) { i.state = shown && sideMode == "contents" ? .on : .off; return !contents.items.isEmpty }
        if a == #selector(highlightWith(_:)) || a == #selector(pickInk(_:)) { i.state = Ink.all[i.tag].name == pdf?.ink ? .on : .off }
        return pdf != nil || !needsPDF.contains(a)
    }

    func windowWillReturnUndoManager(_ w: NSWindow) -> UndoManager? { undo }
    override func newWindowForTab(_ sender: Any?) { NSDocumentController.shared.openDocument(sender) }
    func windowWillClose(_ n: Notification) {
        saveView()
        closing = true
        viewTimer?.invalidate()
        NotificationCenter.default.removeObserver(self)
    }
}

extension ReaderController: NSToolbarItemValidation {
    func validateToolbarItem(_ i: NSToolbarItem) -> Bool {
        if [.highlight, .rotate, .markup].contains(i.itemIdentifier) { return pdf != nil }
        return meta != nil
    }
}

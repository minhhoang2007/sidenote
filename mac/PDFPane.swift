import AppKit
import PDFKit

enum Tool: String { case select, highlight, underline, pen, note, erase }

/// Draws the dimmed layer while an area is being picked.
final class SnipLayer: NSView {
    var done: ((NSRect?) -> Void)?
    private var from: NSPoint?
    private var area = NSRect.zero

    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(0.28).setFill()
        let shade = NSBezierPath(rect: bounds)
        if area.width > 0 { shade.append(NSBezierPath(roundedRect: area, xRadius: 3, yRadius: 3)) }
        shade.windingRule = .evenOdd
        shade.fill()
        guard area.width > 0 else { return }
        NSColor.white.setStroke()
        let edge = NSBezierPath(roundedRect: area, xRadius: 3, yRadius: 3)
        edge.lineWidth = 1.5
        edge.stroke()
    }

    override func mouseDown(with e: NSEvent) { from = convert(e.locationInWindow, from: nil) }
    override func mouseDragged(with e: NSEvent) {
        guard let from else { return }
        let p = convert(e.locationInWindow, from: nil)
        area = NSRect(x: min(from.x, p.x), y: min(from.y, p.y), width: abs(p.x - from.x), height: abs(p.y - from.y)).intersection(bounds)
        needsDisplay = true
    }
    override func mouseUp(with e: NSEvent) {
        if area.width > 8, area.height > 8 { done?(area) } else { from = nil; area = .zero; needsDisplay = true }
    }
    override func cancelOperation(_ sender: Any?) { done?(nil) }
    override func keyDown(with e: NSEvent) { if e.keyCode == 53 { done?(nil) } else { super.keyDown(with: e) } }
    // Let two-finger scrolling through to the document below.
    override func scrollWheel(with e: NSEvent) { nextDocument?.scrollWheel(with: e) }
    weak var nextDocument: NSView?
}

final class ReaderPDFView: PDFView {
    weak var pane: PDFPane?

    override func mouseDown(with e: NSEvent) {
        guard let pane else { return super.mouseDown(with: e) }
        let p = convert(e.locationInWindow, from: nil)
        if let page = page(for: p, nearest: false) {
            let at = convert(p, to: page)
            if [.pen, .erase, .note].contains(pane.tool) { pane.press(at, page, e); return }
            if let bar = page.annotations.compactMap({ $0 as? SnipBar }).first(where: { $0.bounds.insetBy(dx: -5, dy: -3).contains(at) }) {
                pane.owner?.reveal(bar.message)
                return
            }
            if let i = pane.marks.firstIndex(where: { $0.type == "note" && $0.n == pane.number(page) && $0.hit(at, on: page) }) {
                pane.editNote(i)
                return
            }
        }
        super.mouseDown(with: e)
        pane.settle()
    }
    override func mouseDragged(with e: NSEvent) { if pane?.drag(e) != true { super.mouseDragged(with: e) } }
    override func mouseUp(with e: NSEvent) {
        if pane?.release() == true { return }
        super.mouseUp(with: e)
        pane?.settle()
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        guard currentSelection?.string?.isEmpty == false else { return menu }
        let items = [
            NSMenuItem(title: "Ask About Selection", action: #selector(ReaderController.askSelection(_:)), keyEquivalent: ""),
            NSMenuItem(title: "Explain Selection", action: #selector(ReaderController.explainSelection(_:)), keyEquivalent: ""),
            NSMenuItem(title: "Highlight Selection", action: #selector(ReaderController.highlightSelection(_:)), keyEquivalent: ""),
            NSMenuItem.separator(),
        ]
        for (i, item) in items.enumerated() { menu.insertItem(item, at: i) }
        return menu
    }
}

/// The page area for PDFs: reading, annotating and snipping.
@MainActor
final class PDFPane: NSView {
    let view = ReaderPDFView()
    weak var owner: ReaderController?
    private(set) var tool = Tool.select
    var ink = "yellow"
    private(set) var marks: [Mark] = []
    private var placed: [UUID: [PDFAnnotation]] = [:]
    private var stroke: (page: PDFPage, points: [NSPoint], shape: CAShapeLayer)?
    private var erasing: [Mark]?
    /// A second copy without annotations, used for pictures and exported files.
    private var plain: PDFDocument?
    let data: Data

    init?(data: Data, owner: ReaderController) {
        guard let doc = PDFDocument(data: data) else { return nil }
        self.data = data
        super.init(frame: NSRect(x: 0, y: 0, width: 800, height: 800))
        self.owner = owner
        view.pane = self
        view.frame = bounds
        view.autoresizingMask = [.width, .height]
        view.displayMode = .singlePageContinuous
        view.displaysPageBreaks = true
        view.autoScales = true
        view.document = doc
        addSubview(view)
    }
    required init?(coder: NSCoder) { fatalError() }

    var document: PDFDocument { view.document! }
    func number(_ page: PDFPage) -> Int { document.index(for: page) + 1 }
    var current: Int { view.currentPage.map(number) ?? 1 }

    func clean() -> PDFDocument? {
        if plain == nil {
            plain = PDFDocument(data: data)
            if plain?.isLocked == true, let password { plain?.unlock(withPassword: password) }
        }
        return plain
    }
    var password: String?

    // MARK: annotations

    func load(_ list: [Mark]) {
        marks = list
        for m in marks { place(m) }
    }

    private func place(_ m: Mark) {
        guard let page = document.page(at: m.n - 1) else { return }
        let list = m.annotations(on: page)
        for a in list { page.addAnnotation(a) }
        placed[m.id] = list
    }

    private func set(_ next: [Mark], undo: Bool = true) {
        let old = marks
        let keep = Set(next.map(\.id))
        for m in old where !keep.contains(m.id) {
            for a in placed.removeValue(forKey: m.id) ?? [] { a.page?.removeAnnotation(a) }
        }
        let had = Set(old.map(\.id))
        marks = next
        for m in next where !had.contains(m.id) { place(m) }
        guard undo else { return }
        owner?.undo.registerUndo(withTarget: self) { pane in MainActor.assumeIsolated { pane.set(old) } }
        owner?.saveMarks(marks)
    }

    func choose(_ t: Tool) {
        if t == .highlight || t == .underline, markSelection(t.rawValue) { return }
        tool = t
        window?.invalidateCursorRects(for: self)
    }

    /// Called when a text selection has just ended.
    func settle() {
        if tool == .highlight || tool == .underline { markSelection(tool.rawValue) }
    }

    @discardableResult
    func markSelection(_ type: String) -> Bool {
        guard let sel = view.currentSelection, sel.string?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false else { return false }
        var byPage: [(PDFPage, [MarkRect])] = []
        for line in sel.selectionsByLine() {
            for page in line.pages {
                let b = line.bounds(for: page)
                guard b.width > 1, b.height > 1 else { continue }
                if let i = byPage.firstIndex(where: { $0.0 === page }) { byPage[i].1.append(page.fraction(b)) } else { byPage.append((page, [page.fraction(b)])) }
            }
        }
        guard !byPage.isEmpty else { return false }
        set(marks + byPage.map { Mark(type: type, n: number($0.0), color: ink, rects: $0.1) })
        view.clearSelection()
        return true
    }

    func press(_ p: NSPoint, _ page: PDFPage, _ e: NSEvent) {
        switch tool {
        case .pen:
            let shape = CAShapeLayer()
            shape.strokeColor = Ink.named(ink).strong.cgColor
            shape.fillColor = nil
            shape.lineWidth = 2 * view.scaleFactor
            shape.lineCap = .round
            shape.lineJoin = .round
            wantsLayer = true
            layer?.addSublayer(shape)
            stroke = (page, [p], shape)
        case .erase:
            erasing = marks
            erase(p, page)
        case .note:
            let f = page.fraction(p)
            ask("New Note", text: "") { [weak self] text in
                guard let self, !text.isEmpty else { return }
                self.set(self.marks + [Mark(type: "note", n: self.number(page), color: self.ink, x: f[0], y: f[1], text: text)])
            }
        default: break
        }
    }

    func drag(_ e: NSEvent) -> Bool {
        let at = view.convert(e.locationInWindow, from: nil)
        if var s = stroke {
            s.points.append(view.convert(at, to: s.page))
            let path = CGMutablePath()
            let pts = s.points.map { self.convert(view.convert($0, from: s.page), from: view) }
            path.addLines(between: pts)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            s.shape.path = path
            CATransaction.commit()
            stroke = s
            return true
        }
        if erasing != nil {
            if let page = view.page(for: at, nearest: false) { erase(view.convert(at, to: page), page) }
            return true
        }
        return tool == .note
    }

    func release() -> Bool {
        if let s = stroke {
            stroke = nil
            s.shape.removeFromSuperlayer()
            var pts = s.points
            if pts.count == 1 { pts.append(NSPoint(x: pts[0].x + 0.5, y: pts[0].y)) }
            set(marks + [Mark(type: "pen", n: number(s.page), color: ink, points: pts.map(s.page.fraction))])
            return true
        }
        if let before = erasing {
            erasing = nil
            let now = marks
            if now.count != before.count {
                owner?.undo.registerUndo(withTarget: self) { pane in MainActor.assumeIsolated { pane.set(before) } }
                owner?.saveMarks(now)
            }
            return true
        }
        return tool == .note
    }

    private func erase(_ p: NSPoint, _ page: PDFPage) {
        let n = number(page)
        let next = marks.filter { !($0.n == n && $0.hit(p, on: page)) }
        if next.count != marks.count { set(next, undo: false) }
    }

    func editNote(_ i: Int) {
        let m = marks[i]
        ask("Note", text: m.text ?? "", removable: true) { [weak self] text in
            guard let self else { return }
            var list = self.marks.filter { $0.id != m.id }
            if !text.isEmpty { list.append(Mark(type: "note", n: m.n, color: m.color, x: m.x, y: m.y, text: text)) }
            self.set(list)
        }
    }

    private func ask(_ title: String, text: String, removable: Bool = false, _ then: @escaping (String) -> Void) {
        guard let window else { return }
        let alert = NSAlert()
        alert.messageText = title
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 260, height: 90))
        let field = NSTextView(frame: scroll.bounds)
        field.string = text
        field.font = .systemFont(ofSize: 13)
        field.isRichText = false
        field.autoresizingMask = [.width]
        scroll.documentView = field
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        alert.accessoryView = scroll
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        if removable { alert.addButton(withTitle: "Delete") }
        alert.window.initialFirstResponder = field
        alert.beginSheetModal(for: window) { r in
            if r == .alertFirstButtonReturn { then(field.string.trimmingCharacters(in: .whitespacesAndNewlines)) }
            if r == .alertThirdButtonReturn { then("") }
        }
    }

    func setSnips(_ list: [(n: Int, rect: MarkRect, message: String)]) {
        for i in 0..<document.pageCount {
            guard let page = document.page(at: i) else { continue }
            let old = page.annotations.compactMap { $0 as? SnipBar }
            let new = list.filter { $0.n == i + 1 }
            if old.map(\.message) == new.map(\.message) { continue }
            old.forEach(page.removeAnnotation)
            for s in new { page.addAnnotation(SnipBar(area: page.rect(s.rect), message: s.message)) }
        }
    }

    // MARK: moving around

    func go(_ n: Int, rect: MarkRect? = nil) {
        guard let page = document.page(at: min(max(n, 1), document.pageCount) - 1) else { return }
        let top = rect.map { min(page.box.maxY, page.rect($0).maxY + 90 / view.scaleFactor) } ?? page.box.maxY
        view.go(to: PDFDestination(page: page, at: NSPoint(x: page.box.minX, y: top)))
    }

    var state: ViewState {
        var s = ViewState(n: current)
        if let d = view.currentDestination, let page = d.page, page === view.currentPage, abs(d.point.y) < 1e6 { s.y = (page.box.maxY - d.point.y) / page.box.height }
        var rot: [String: Int] = [:]
        for i in 0..<document.pageCount {
            let now = document.page(at: i)?.rotation ?? 0
            let was = clean()?.page(at: i)?.rotation ?? 0
            if now != was { rot[String(i + 1)] = now }
        }
        if !rot.isEmpty { s.rot = rot }
        return s
    }

    func restore(_ s: ViewState) {
        for (n, r) in s.rot ?? [:] { if let i = Int(n) { document.page(at: i - 1)?.rotation = r } }
        guard let n = s.n, let page = document.page(at: n - 1) else { return }
        view.go(to: PDFDestination(page: page, at: NSPoint(x: page.box.minX, y: page.box.maxY - min(max(s.y ?? 0, 0), 1) * page.box.height)))
    }

    // MARK: snips and pictures

    func snip(_ area: NSRect) -> [String: Any]? {
        guard let page = view.page(for: NSPoint(x: area.midX, y: area.midY), nearest: true) else { return nil }
        let r = view.convert(area, to: page).intersection(page.box)
        guard r.width > 2, r.height > 2 else { return nil }
        return describe(page, r, text: page.selection(for: r)?.string ?? "", picture: true)
    }

    func selection() -> [String: Any]? {
        guard let sel = view.currentSelection, let text = sel.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, let page = sel.pages.first else { return nil }
        return describe(page, sel.bounds(for: page).intersection(page.box), text: text, picture: false)
    }

    private func describe(_ page: PDFPage, _ r: NSRect, text: String, picture: Bool) -> [String: Any] {
        let n = number(page)
        let f = page.fraction(r)
        let image = picture ? self.picture(n, f, longSide: 1500, jpeg: false) : nil
        return ["n": n, "label": "p. \(n)", "text": text, "rect": ["x": f.x, "y": f.y, "w": f.w, "h": f.h], "image": image as Any? ?? NSNull()]
    }

    /// Draws part of a page as the reader sees it, without annotations.
    func picture(_ n: Int, _ f: MarkRect, longSide: CGFloat, jpeg: Bool) -> String? {
        guard let page = clean()?.page(at: n - 1), let shown = document.page(at: n - 1) else { return nil }
        let was = page.rotation
        page.rotation = shown.rotation
        defer { page.rotation = was }
        let turn = ((shown.rotation % 360) + 360) % 360
        func turned(_ x: Double, _ y: Double) -> (Double, Double) {
            switch turn { case 90: return (1 - y, x); case 180: return (1 - x, 1 - y); case 270: return (y, 1 - x); default: return (x, y) }
        }
        let a = turned(f.x, f.y), b = turned(f.x + f.w, f.y + f.h)
        let cut = NSRect(x: min(a.0, b.0), y: min(a.1, b.1), width: abs(a.0 - b.0), height: abs(a.1 - b.1))
        let box = page.box
        let full = turn % 180 == 0 ? box.size : NSSize(width: box.height, height: box.width)
        let scale = min(longSide / max(cut.width * full.width, cut.height * full.height), 4500 / max(full.width, full.height), 6)
        let size = NSSize(width: (full.width * scale).rounded(), height: (full.height * scale).rounded())
        guard let whole = page.thumbnail(of: size, for: .cropBox).cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        let w = CGFloat(whole.width), h = CGFloat(whole.height)
        guard let part = whole.cropping(to: CGRect(x: cut.minX * w, y: cut.minY * h, width: max(1, cut.width * w), height: max(1, cut.height * h))) else { return nil }
        return dataURL(part, jpeg: jpeg)
    }

    // MARK: files

    func annotated() -> PDFDocument? {
        guard let copy = PDFDocument(data: data) else { return nil }
        if copy.isLocked, let password { copy.unlock(withPassword: password) }
        for i in 0..<copy.pageCount { copy.page(at: i)?.rotation = document.page(at: i)?.rotation ?? 0 }
        for m in marks { if let page = copy.page(at: m.n - 1) { m.annotations(on: page).forEach(page.addAnnotation) } }
        return copy
    }
}

func dataURL(_ image: CGImage, jpeg: Bool) -> String? {
    var picture = image
    if jpeg, image.alphaInfo != .none, let c = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
        c.setFillColor(.white)
        c.fill(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        c.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        picture = c.makeImage() ?? image
    }
    let rep = NSBitmapImageRep(cgImage: picture)
    guard let data = rep.representation(using: jpeg ? .jpeg : .png, properties: jpeg ? [.compressionFactor: 0.82] : [:]) else { return nil }
    return "data:image/\(jpeg ? "jpeg" : "png");base64,\(data.base64EncodedString())"
}

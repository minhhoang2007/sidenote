import AppKit
import PDFKit

/// Page thumbnails for the sidebar, with the current page marked.
final class ThumbList: NSScrollView, NSTableViewDataSource, NSTableViewDelegate {
    private final class Row: NSTableRowView {
        override var isEmphasized: Bool { get { true } set {} }
        override func drawSelection(in dirtyRect: NSRect) {
            NSColor.controlAccentColor.withAlphaComponent(0.42).setFill()
            NSBezierPath(roundedRect: ThumbList.frame(in: bounds), xRadius: 7, yRadius: 7).fill()
        }
        override var interiorBackgroundStyle: NSView.BackgroundStyle { .normal }
    }
    private final class Cell: NSTableCellView {
        let picture = NSImageView()
        let label = NSTextField(labelWithString: "")
        override init(frame: NSRect) {
            super.init(frame: frame)
            picture.imageScaling = .scaleProportionallyUpOrDown
            picture.wantsLayer = true
            picture.layer?.cornerRadius = 3
            picture.layer?.masksToBounds = true
            picture.layer?.backgroundColor = .white
            label.alignment = .center
            label.font = .systemFont(ofSize: 12)
            addSubview(picture)
            addSubview(label)
        }
        required init?(coder: NSCoder) { fatalError() }
        override func layout() {
            super.layout()
            let box = ThumbList.frame(in: bounds)
            label.frame = NSRect(x: box.minX, y: box.minY + 3, width: box.width, height: 16)
            let room = NSRect(x: box.minX + 6, y: box.minY + 22, width: box.width - 12, height: box.height - 28)
            let size = picture.image?.size ?? room.size
            let k = min(room.width / max(1, size.width), room.height / max(1, size.height))
            picture.frame = NSRect(x: room.midX - size.width * k / 2, y: room.maxY - size.height * k, width: size.width * k, height: size.height * k)
        }
    }

    static func frame(in b: NSRect) -> NSRect {
        let w = min(b.width - 12, 220)
        return NSRect(x: b.midX - w / 2, y: b.minY + 5, width: w, height: b.height - 10)
    }

    private let table = NSTableView()
    private var document: PDFDocument?
    private var quiet = false
    var go: ((Int) -> Void)?

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 180, height: 400))
        let column = NSTableColumn(identifier: .init("page"))
        column.resizingMask = .autoresizingMask
        table.addTableColumn(column)
        table.headerView = nil
        table.style = .plain
        table.backgroundColor = .clear
        table.intercellSpacing = .zero
        table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        table.selectionHighlightStyle = .regular
        table.dataSource = self
        table.delegate = self
        documentView = table
        hasVerticalScroller = true
        drawsBackground = false
    }
    required init?(coder: NSCoder) { fatalError() }

    func show(_ d: PDFDocument) { document = d; table.reloadData() }

    func mark(_ n: Int) {
        guard let document, (1...max(1, document.pageCount)).contains(n), table.selectedRow != n - 1 else { return }
        quiet = true
        table.selectRowIndexes([n - 1], byExtendingSelection: false)
        table.scrollRowToVisible(n - 1)
        quiet = false
    }

    func refresh(_ n: Int, resized: Bool = false) {
        guard n > 0, n <= table.numberOfRows else { return }
        table.reloadData(forRowIndexes: [n - 1], columnIndexes: [0])
        if resized { table.noteHeightOfRows(withIndexesChanged: [n - 1]) }
    }

    private var laidOut: CGFloat = 0
    override func layout() {
        super.layout()
        if abs(laidOut - contentView.bounds.width) > 1, table.numberOfRows > 0 {
            laidOut = contentView.bounds.width
            table.sizeLastColumnToFit()
            table.noteHeightOfRows(withIndexesChanged: IndexSet(0..<table.numberOfRows))
        }
    }

    private func shape(_ i: Int) -> NSSize {
        guard let p = document?.page(at: i) else { return NSSize(width: 1, height: 1.4) }
        return p.rotation % 180 == 0 ? p.box.size : NSSize(width: p.box.height, height: p.box.width)
    }
    func numberOfRows(in t: NSTableView) -> Int { document?.pageCount ?? 0 }
    func tableView(_ t: NSTableView, heightOfRow row: Int) -> CGFloat {
        let s = shape(row), w = min(contentView.bounds.width - 12, 220) - 12
        return max(60, min(w * s.height / max(1, s.width), 320) + 38)
    }
    func tableView(_ t: NSTableView, rowViewForRow row: Int) -> NSTableRowView? { Row() }
    func tableView(_ t: NSTableView, viewFor c: NSTableColumn?, row: Int) -> NSView? {
        let id = NSUserInterfaceItemIdentifier("cell")
        let cell = t.makeView(withIdentifier: id, owner: nil) as? Cell ?? Cell(frame: .zero)
        cell.identifier = id
        let s = shape(row)
        cell.picture.image = document?.page(at: row)?.thumbnail(of: NSSize(width: 400, height: 400 * s.height / max(1, s.width)), for: .cropBox)
        cell.label.stringValue = String(row + 1)
        cell.needsLayout = true
        return cell
    }
    func tableViewSelectionDidChange(_ n: Notification) { if !quiet, table.selectedRow >= 0 { go?(table.selectedRow + 1) } }
}

/// A plain fill that follows light and dark mode.
final class Backdrop: NSView {
    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() {
        let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        layer?.backgroundColor = CGColor(gray: dark ? 0.065 : 0.925, alpha: 1)
    }
}

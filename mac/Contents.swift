import AppKit

struct Heading { let title: String; let depth: Int; let go: () -> Void }

/// Table of contents for the sidebar.
final class ContentsList: NSScrollView, NSTableViewDataSource, NSTableViewDelegate {
    private let table = NSTableView()
    var items: [Heading] = [] { didSet { table.reloadData() } }

    init() {
        super.init(frame: NSRect(x: 0, y: 0, width: 180, height: 400))
        let column = NSTableColumn(identifier: .init("title"))
        column.resizingMask = .autoresizingMask
        table.addTableColumn(column)
        table.headerView = nil
        table.style = .sourceList
        table.backgroundColor = .clear
        table.usesAutomaticRowHeights = true
        table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        table.dataSource = self
        table.delegate = self
        table.target = self
        table.action = #selector(pick)
        documentView = table
        hasVerticalScroller = true
        drawsBackground = false
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        table.sizeLastColumnToFit()
    }

    @objc private func pick() { if items.indices.contains(table.clickedRow) { items[table.clickedRow].go() } }
    func numberOfRows(in tableView: NSTableView) -> Int { items.count }
    func tableView(_ t: NSTableView, viewFor c: NSTableColumn?, row: Int) -> NSView? {
        let label = NSTextField(wrappingLabelWithString: items[row].title)
        label.font = .systemFont(ofSize: 12)
        label.isSelectable = false
        label.maximumNumberOfLines = 3
        label.translatesAutoresizingMaskIntoConstraints = false
        let cell = NSTableCellView()
        cell.addSubview(label)
        cell.textField = label
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: CGFloat(items[row].depth) * 12),
            label.trailingAnchor.constraint(equalTo: cell.trailingAnchor),
            label.topAnchor.constraint(equalTo: cell.topAnchor, constant: 3),
            label.bottomAnchor.constraint(equalTo: cell.bottomAnchor, constant: -3),
        ])
        return cell
    }
}

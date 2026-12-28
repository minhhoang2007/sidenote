import AppKit
import PDFKit

struct MarkRect: Codable { var x, y, w, h: Double }

/// One annotation. Positions are fractions of the unrotated page, measured from its top left corner.
struct Mark: Codable {
    var id = UUID()
    var type: String
    var n: Int
    var color: String
    var rects: [MarkRect]?
    var points: [[Double]]?
    var x: Double?
    var y: Double?
    var text: String?
    enum CodingKeys: String, CodingKey { case type, n, color, rects, points, x, y, text }
}

struct Ink {
    let name: String
    let title: String
    let soft: NSColor
    let strong: NSColor
    static let all = [
        Ink(name: "yellow", title: "Yellow", soft: NSColor(srgbRed: 1, green: 0.85, blue: 0.3, alpha: 1), strong: NSColor(srgbRed: 0.85, green: 0.6, blue: 0, alpha: 1)),
        Ink(name: "green", title: "Green", soft: NSColor(srgbRed: 0.49, green: 0.87, blue: 0.6, alpha: 1), strong: NSColor(srgbRed: 0.11, green: 0.54, blue: 0.29, alpha: 1)),
        Ink(name: "blue", title: "Blue", soft: NSColor(srgbRed: 0.49, green: 0.77, blue: 1, alpha: 1), strong: NSColor(srgbRed: 0.12, green: 0.44, blue: 0.82, alpha: 1)),
        Ink(name: "pink", title: "Pink", soft: NSColor(srgbRed: 1, green: 0.6, blue: 0.76, alpha: 1), strong: NSColor(srgbRed: 0.84, green: 0.2, blue: 0.42, alpha: 1)),
    ]
    static func named(_ n: String) -> Ink { all.first { $0.name == n } ?? all[0] }
}

extension PDFPage {
    var box: NSRect { bounds(for: .cropBox) }
    func point(_ x: Double, _ y: Double) -> NSPoint { NSPoint(x: box.minX + x * box.width, y: box.maxY - y * box.height) }
    func rect(_ r: MarkRect) -> NSRect { NSRect(x: box.minX + r.x * box.width, y: box.maxY - (r.y + r.h) * box.height, width: r.w * box.width, height: r.h * box.height) }
    func fraction(_ p: NSPoint) -> [Double] { [(p.x - box.minX) / box.width, (box.maxY - p.y) / box.height] }
    func fraction(_ r: NSRect) -> MarkRect { MarkRect(x: (r.minX - box.minX) / box.width, y: (box.maxY - r.maxY) / box.height, w: r.width / box.width, h: r.height / box.height) }
}

/// The yellow bar beside a snipped area. It is never written into a file.
final class SnipBar: PDFAnnotation {
    var message = ""
    var snipped = NSRect.zero

    init(area: NSRect, message: String) {
        super.init(bounds: NSRect(x: area.minX - 8, y: area.minY, width: 4, height: area.height), forType: .square, withProperties: nil)
        self.message = message
        snipped = area
        shouldPrint = false
        color = .clear
    }
    required init?(coder: NSCoder) { super.init(coder: coder) }

    override func draw(with box: PDFDisplayBox, in context: CGContext) {
        context.saveGState()
        context.setFillColor(CGColor(srgbRed: 1, green: 0.82, blue: 0.12, alpha: 1))
        context.addPath(CGPath(roundedRect: bounds, cornerWidth: 2, cornerHeight: min(2, bounds.height / 2), transform: nil))
        context.fillPath()
        context.restoreGState()
    }
}

extension Mark {
    func annotations(on page: PDFPage) -> [PDFAnnotation] {
        let ink = Ink.named(color)
        switch type {
        case "highlight", "underline":
            return (rects ?? []).map { r in
                let a = PDFAnnotation(bounds: page.rect(r), forType: type == "highlight" ? .highlight : .underline, withProperties: nil)
                a.color = type == "highlight" ? ink.soft : ink.strong
                return a
            }
        case "pen":
            let pts = (points ?? []).filter { $0.count == 2 }.map { page.point($0[0], $0[1]) }
            guard let first = pts.first else { return [] }
            let xs = pts.map(\.x), ys = pts.map(\.y)
            let area = NSRect(x: xs.min()! - 3, y: ys.min()! - 3, width: xs.max()! - xs.min()! + 6, height: ys.max()! - ys.min()! + 6)
            let path = NSBezierPath()
            path.move(to: NSPoint(x: first.x - area.minX, y: first.y - area.minY))
            for p in pts.dropFirst() { path.line(to: NSPoint(x: p.x - area.minX, y: p.y - area.minY)) }
            let a = PDFAnnotation(bounds: area, forType: .ink, withProperties: nil)
            let border = PDFBorder()
            border.lineWidth = 2
            a.border = border
            a.color = ink.strong
            a.add(path)
            return [a]
        case "note":
            let p = page.point(x ?? 0, y ?? 0)
            let a = PDFAnnotation(bounds: NSRect(x: p.x - 10, y: p.y - 10, width: 20, height: 20), forType: .text, withProperties: nil)
            a.color = ink.soft
            a.contents = text
            a.iconType = .note
            return [a]
        default: return []
        }
    }

    func hit(_ p: NSPoint, on page: PDFPage) -> Bool {
        switch type {
        case "note":
            let c = page.point(x ?? 0, y ?? 0)
            return hypot(c.x - p.x, c.y - p.y) < 13
        case "pen":
            let pts = (points ?? []).filter { $0.count == 2 }.map { page.point($0[0], $0[1]) }
            return zip(pts, pts.dropFirst()).contains { a, b in
                let len = max(pow(b.x - a.x, 2) + pow(b.y - a.y, 2), 0.0001)
                let t = min(1, max(0, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / len))
                return hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y)) < 6
            }
        default:
            return (rects ?? []).contains { page.rect($0).insetBy(dx: -2, dy: -3).contains(p) }
        }
    }
}

import AppKit
import WebKit

/// The chat, and documents that are not PDFs, are drawn by a page from the bundled server.
@MainActor
final class WebPane: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    let view: WKWebView
    private var ready = false
    private var queue: [String] = []
    /// Receives messages from the page. The answer goes back to the caller there.
    var onMessage: ((String, [String: Any]) async -> Any?)?

    override init() {
        let config = WKWebViewConfiguration()
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 400, height: 600), configuration: config)
        super.init()
        config.userContentController.addScriptMessageHandler(Relay(self), contentWorld: .page, name: "native")
        view.navigationDelegate = self
        view.uiDelegate = self
        view.underPageBackgroundColor = .windowBackgroundColor
        view.setValue(false, forKey: "drawsBackground")
    }

    func open(_ query: [String: String]) {
        var c = URLComponents(url: Server.shared.base.appendingPathComponent("shell.html"), resolvingAgainstBaseURL: false)!
        c.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
        view.load(URLRequest(url: c.url!))
    }

    func run(_ name: String, _ args: Any...) {
        let list = args.map { arg -> String in
            let data = (try? JSONSerialization.data(withJSONObject: arg, options: [.fragmentsAllowed])) ?? Data("null".utf8)
            return String(decoding: data, as: UTF8.self)
        }
        let js = "void window.shell?.\(name)?.(\(list.joined(separator: ",")))"
        if ready { view.evaluateJavaScript(js) } else { queue.append(js) }
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) async -> (Any?, String?) {
        guard let body = m.body as? [String: Any], let type = body["type"] as? String else { return (nil, "bad message") }
        if type == "ready" {
            ready = true
            queue.forEach { view.evaluateJavaScript($0) }
            queue = []
        }
        if type == "snapshot" { return (await snapshot(body), nil) }
        return (await onMessage?(type, body) ?? NSNull(), nil)
    }

    private func snapshot(_ b: [String: Any]) async -> Any {
        func num(_ k: String) -> CGFloat { CGFloat((b[k] as? NSNumber)?.doubleValue ?? 0) }
        let rect = NSRect(x: num("x"), y: num("y"), width: num("w"), height: num("h")).intersection(view.bounds)
        guard rect.width > 1, rect.height > 1 else { return NSNull() }
        let config = WKSnapshotConfiguration()
        config.rect = rect
        guard let image = try? await view.takeSnapshot(configuration: config), let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return NSNull() }
        return dataURL(cg, jpeg: false) ?? NSNull()
    }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = a.request.url else { return .cancel }
        if url.host == Server.shared.base.host, url.port == Server.shared.base.port { return .allow }
        if url.scheme == "blob" || url.scheme == "about" || url.scheme == "data" { return .allow }
        openOutside(url)
        return .cancel
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let url = a.request.url { openOutside(url) }
        return nil
    }
    private func openOutside(_ url: URL) {
        if ["http", "https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
    }
}

/// Breaks the retain cycle between the web view and its owner.
private final class Relay: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: WebPane?
    init(_ t: WebPane) { target = t }
    @MainActor
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) async -> (Any?, String?) {
        guard let target else { return (nil, "closed") }
        return await target.userContentController(c, didReceive: m)
    }
}

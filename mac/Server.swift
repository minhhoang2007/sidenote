import Foundation

struct Message: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

struct Meta: Codable {
    var id: String
    var name: String
    var hash: String
    var path: String?
    var thumb: String?
    var marks: [Mark]?
    var view: ViewState?
}

struct ViewState: Codable {
    var n: Int?
    var y: Double?
    var rot: [String: Int]?
}

/// Runs the bundled server and talks to it. The server owns the library, the chats and the models.
@MainActor
final class Server {
    static let shared = Server()

    private var process: Process?
    private var lifeline: Pipe?
    private var starting: Task<Void, Error>?
    private(set) var base = URL(string: "http://127.0.0.1:4317")!

    func ready() async throws {
        if process?.isRunning == true, starting == nil { return }
        if let starting { return try await starting.value }
        let task = Task { try await self.launch() }
        starting = task
        defer { starting = nil }
        try await task.value
    }

    func stop() {
        process?.terminate()
        process = nil
    }

    private func launch() async throws {
        guard let tool = Bundle.main.url(forAuxiliaryExecutable: "sidenote-server") else { throw Message("The app is incomplete. Download it again.") }
        let port = try Server.freePort()
        base = URL(string: "http://127.0.0.1:\(port)")!

        let p = Process()
        p.executableURL = tool
        var env = ProcessInfo.processInfo.environment
        env["SIDENOTE_PORT"] = String(port)
        env["SIDENOTE_CHILD"] = "1"
        p.environment = env
        let pipe = Pipe()
        p.standardInput = pipe
        let log = FileManager.default.temporaryDirectory.appendingPathComponent("sidenote.log")
        FileManager.default.createFile(atPath: log.path, contents: nil)
        if let handle = try? FileHandle(forWritingTo: log) {
            p.standardOutput = handle
            p.standardError = handle
        }
        try p.run()
        process = p
        lifeline = pipe

        for _ in 0..<200 {
            try await Task.sleep(nanoseconds: 25_000_000)
            if !p.isRunning { break }
            if let (_, r) = try? await URLSession.shared.data(from: base.appendingPathComponent("api/ping")), (r as? HTTPURLResponse)?.statusCode == 200 { return }
        }
        let text = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
        throw Message("Sidenote's background process did not start. \(text.suffix(400))")
    }

    private static func freePort() throws -> Int {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Message("No network port is available.") }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafeMutablePointer(to: &addr) { p in
            p.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) == 0 && getsockname(fd, $0, &size) == 0 }
        }
        guard bound else { throw Message("No network port is available.") }
        return Int(UInt16(bigEndian: addr.sin_port))
    }

    // MARK: requests

    @discardableResult
    func call(_ path: String, method: String = "GET", query: [String: String] = [:], body: Data? = nil) async throws -> (data: Data, type: String) {
        try await ready()
        var parts = URLComponents(url: base.appendingPathComponent("api/" + path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            parts.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) }
            // A plus sign in a file name would otherwise be read as a space.
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var req = URLRequest(url: parts.url!)
        req.httpMethod = method
        req.httpBody = body
        req.timeoutInterval = 180
        let (data, res) = try await URLSession.shared.data(for: req)
        let http = res as? HTTPURLResponse
        guard let http, http.statusCode < 400 else {
            let text = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? String
            throw Message(text ?? "Something went wrong (\(http?.statusCode ?? 0)).")
        }
        return (data, http.value(forHTTPHeaderField: "Content-Type") ?? "")
    }

    func put<T: Encodable>(_ path: String, _ value: T) {
        guard let body = try? JSONEncoder().encode(value) else { return }
        Task { try? await self.call(path, method: "PUT", body: body) }
    }
}

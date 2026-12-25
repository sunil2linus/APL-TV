import Foundation
import Darwin
import CryptoKit

/// Embedded HTTP/1.1 helper server on 0.0.0.0:8765 (fallback 8766..8769).
/// Serves bundled WebAssets (/app/*) at a stable Secure Context origin for WKWebView,
/// plus every Helper.java endpoint (/ping, /, /submit, /edit, /diag, /fetch, /sget,
/// /epg, /epg/match, /imdb, /subs/hash, /subs/get, /ts/*, /yt, /session, /pending, /log).
final class HelperServer {
    static let shared = HelperServer()

    private static let ports: [UInt16] = [8765, 8766, 8767, 8768, 8769]
    private static let ua = "Aura TV (iOS)"
    private static let vlcUa = "VLC/3.0.21 LibVLC/3.0.21"
    private static let sessionMs: Int64 = 20 * 60 * 1000
    private static let editMs: Int64 = 30 * 60 * 1000
    private static let diagMs: Int64 = 15 * 60 * 1000
    private static let epgKeepMs: Int64 = 10 * 60 * 1000
    private static let imdbDayMs: Int64 = 24 * 3600 * 1000
    private static let osChunk = 65536
    private static let tsSegMs: Int64 = 4000
    private static let tsMaxMs: Int64 = 60 * 60 * 1000
    private static let tsMaxBytes: Int64 = 800 * 1024 * 1024

    private(set) var boundPort: UInt16 = 8765
    private var listenFd: Int32 = -1
    private var running = false
    private let stateLock = NSLock()
    private let workerQueue = DispatchQueue(label: "com.sunil2linus.auratv.helper.workers", attributes: .concurrent)

    // Session / edit / diag state
    private var sessionToken: String?
    private var pairingKey: SymmetricKey?
    private var acceptedNonces = Set<Data>()
    private var sessionAt: Int64 = 0
    private var sessionWrong = 0
    private var pendingItems: [[String: Any]] = []

    private var editToken: String?
    private var editData: String?
    private var editSaved: String?
    private var editAt: Int64 = 0
    private var editWrong = 0

    private var diagToken: String?
    private var diagName = "AuraTV-diag.txt"
    private var diagData: Data?
    private var diagAt: Int64 = 0
    private var diagWrong = 0

    private var logs: [String] = []
    private var devLog = false

    // EPG cache
    private struct Prog { let st: Int64; let sp: Int64; let title: String; let desc: String }
    private final class EpgData {
        var at: Int64 = 0
        var used: Int64 = 0
        var count = 0
        var chans: [String: [Prog]] = [:]
        var names: [String: String] = [:]
    }
    private var epgCache: [String: EpgData] = [:]
    private var epgUa: [String: String] = [:]

    // IMDb ratings table
    private struct ImdbTable { let at: Int64; let ids: [Int32]; let ratings: [UInt8] }
    private var imdbTable: ImdbTable?
    private let imdbLock = NSLock()
    private let imdbLoads = DispatchQueue(label: "com.sunil2linus.auratv.ratings")
    private var imdbGeneration: UInt64 = 0

    // Timeshift recorder
    private final class TsSeg { let n: Int; let t: Int64; var bytes: Int64 = 0; let url: URL; var done = false
        init(n: Int, t: Int64, url: URL) { self.n = n; self.t = t; self.url = url } }
    private final class TsRec {
        let id: String; let streamUrl: String; var err = ""; var segs: [TsSeg] = []; var next = 0
        var retries = 0; var total: Int64 = 0; var maxBytes: Int64; let started: Int64
        var stopped = false; var live = false; var sessionClosed = false; var task: URLSessionDataTask?; var session: URLSession?
        init(id: String, streamUrl: String, maxBytes: Int64) {
            self.id = id; self.streamUrl = streamUrl; self.maxBytes = maxBytes
            self.started = Int64(Date().timeIntervalSince1970 * 1000)
        }
    }
    private let tsLock = NSLock()
    private var tsRec: TsRec?

    // All outbound HTTPS requests use the platform trust evaluation.
    private let secureSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 240
        cfg.httpShouldSetCookies = false
        return URLSession(configuration: cfg)
    }()
    private init() {
        signal(SIGPIPE, SIG_IGN)
    }

    var appBaseURL: URL {
        URL(string: "http://127.0.0.1:\(boundPort)/app/index.html")!
    }

    func ensureRunning() {
        stateLock.lock()
        if running && listenFd >= 0 {
            stateLock.unlock()
            return
        }
        stateLock.unlock()
        start()
    }

    @discardableResult
    func start() -> UInt16 {
        stateLock.lock()
        if running && listenFd >= 0 {
            let p = boundPort
            stateLock.unlock()
            return p
        }
        var fd: Int32 = -1
        var chosen: UInt16 = 8765
        for p in Self.ports {
            let s = socket(AF_INET, SOCK_STREAM, 0)
            if s < 0 { continue }
            var yes: Int32 = 1
            setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(s, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = p.bigEndian
            addr.sin_addr = in_addr(s_addr: INADDR_ANY)
            let ok = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    bind(s, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if ok == 0 && listen(s, 32) == 0 {
                fd = s; chosen = p; break
            }
            close(s)
        }
        guard fd >= 0 else {
            stateLock.unlock()
            VodTrace.log("HELPER", "failed to bind ports 8765-8769")
            return 0
        }
        listenFd = fd
        boundPort = chosen
        running = true
        stateLock.unlock()
        log("listening on \(chosen)")

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.acceptLoop(fd: fd)
        }
        return chosen
    }

    func stop() {
        tsStop()
        stateLock.lock()
        running = false
        let fd = listenFd
        listenFd = -1
        stateLock.unlock()
        if fd >= 0 { close(fd) }
    }

    func trim(_ why: String) {
        stateLock.lock()
        let now = nowMs()
        let before = epgCache.count
        epgCache = epgCache.filter { now - max($0.value.used, $0.value.at) < Self.epgKeepMs }
        let dropped = before - epgCache.count
        stateLock.unlock()
        imdbLock.lock()
        imdbGeneration &+= 1
        imdbTable = nil
        imdbLock.unlock()
        log("memory: \(why), \(dropped) guide(s) let go")
    }

    func publishDiagLog(data: Data, filename: String) -> [String: Any] {
        let token = newToken()
        let urls = lanAddresses().map { "http://\($0):\(boundPort)/diag?k=\(token)" }
        stateLock.lock()
        diagToken = token
        diagAt = nowMs()
        diagWrong = 0
        diagData = data
        diagName = filename.isEmpty ? "AuraTV-diag.txt" : filename
        stateLock.unlock()
        return ["token": token, "urls": urls]
    }

    private func acceptLoop(fd: Int32) {
        while true {
            var clientAddr = sockaddr()
            var len = socklen_t(MemoryLayout<sockaddr>.size)
            let client = accept(fd, &clientAddr, &len)
            if client < 0 {
                stateLock.lock()
                let still = running && listenFd == fd
                stateLock.unlock()
                if !still { break }
                continue
            }
            var yes: Int32 = 1
            setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
            var tv = timeval(tv_sec: 30, tv_usec: 0)
            setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
            setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
            var remote = ""
            if clientAddr.sa_family == sa_family_t(AF_INET) {
                var sin = sockaddr_in()
                memcpy(&sin, &clientAddr, MemoryLayout<sockaddr_in>.size)
                var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                if inet_ntop(AF_INET, &sin.sin_addr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil {
                    remote = String(cString: buf)
                }
            }
            workerQueue.async { [weak self] in
                self?.serve(client: client, remote: remote)
            }
        }
    }

    // MARK: - HTTP Parsing

    private struct Req {
        var method = "GET"
        var path = "/"
        var query: [String: String] = [:]
        var origin: String?
        var lang = ""
        var remote = ""
        var body = Data()
    }

    private func serve(client: Int32, remote: String) {
        defer { close(client) }
        guard var headerBytes = readUntilHeadersEnd(client) else { return }
        guard let headerEnd = headerBytes.range(of: Data("\r\n\r\n".utf8)) else { return }
        let headData = headerBytes[..<headerEnd.lowerBound]
        let leftover = headerBytes[headerEnd.upperBound...]
        guard let headText = String(data: headData, encoding: .utf8) else { return }
        let lines = headText.components(separatedBy: "\r\n")
        guard let first = lines.first else { return }
        let parts = first.split(separator: " ")
        guard parts.count >= 2 else { return }

        var req = Req()
        req.method = String(parts[0])
        req.remote = remote
        let target = String(parts[1])
        if let qIdx = target.firstIndex(of: "?") {
            req.path = String(target[..<qIdx])
            let qs = String(target[target.index(after: qIdx)...])
            for kv in qs.split(separator: "&") {
                let s = String(kv)
                if let eq = s.firstIndex(of: "=") {
                    let k = decodeQuery(String(s[..<eq]))
                    let v = decodeQuery(String(s[s.index(after: eq)...]))
                    req.query[k] = v
                } else if !s.isEmpty {
                    req.query[decodeQuery(s)] = ""
                }
            }
        } else {
            req.path = target
        }

        var contentLength = 0
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if k == "content-length" { contentLength = Int(v) ?? 0 }
            else if k == "origin" { req.origin = v }
            else if k == "accept-language" { req.lang = v }
        }

        if contentLength > 0 && contentLength <= 5_000_000 {
            var body = Data(leftover)
            var buf = [UInt8](repeating: 0, count: 16384)
            while body.count < contentLength {
                let want = min(buf.count, contentLength - body.count)
                let n = recv(client, &buf, want, 0)
                if n <= 0 { break }
                body.append(contentsOf: buf[0..<n])
            }
            req.body = body.prefix(contentLength)
        }
        handle(req, fd: client)
        headerBytes.removeAll(keepingCapacity: false)
    }

    private func readUntilHeadersEnd(_ fd: Int32) -> Data? {
        var acc = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        let sep = Data("\r\n\r\n".utf8)
        while acc.count < 65536 {
            let n = recv(fd, &buf, buf.count, 0)
            if n <= 0 { return nil }
            acc.append(contentsOf: buf[0..<n])
            if acc.range(of: sep) != nil { return acc }
        }
        return nil
    }

    // MARK: - Response Helpers

    private func writeAll(_ fd: Int32, _ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return true }
            var sent = 0
            while sent < data.count {
                let n = send(fd, base.advanced(by: sent), data.count - sent, 0)
                if n <= 0 { return false }
                sent += n
            }
            return true
        }
    }

    private func sendResp(_ fd: Int32, _ req: Req, status: Int, type: String, body: Data,
                          extraHeaders: [String: String] = [:]) {
        let reason = status == 200 ? "OK" : (status == 204 ? "No Content" : "Status")
        var hd = "HTTP/1.1 \(status) \(reason)\r\n"
        if let o = req.origin, !o.isEmpty {
            hd += "Access-Control-Allow-Origin: \(o)\r\nVary: Origin\r\n"
        }
        hd += "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        hd += "Access-Control-Allow-Headers: Content-Type\r\n"
        hd += "Access-Control-Expose-Headers: Retry-After\r\n"
        for (k, v) in extraHeaders { hd += "\(k): \(v)\r\n" }
        hd += "Content-Type: \(type)\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: \(body.count)\r\n\r\n"
        _ = writeAll(fd, Data(hd.utf8))
        if !body.isEmpty { _ = writeAll(fd, body) }
    }

    private func sendJson(_ fd: Int32, _ req: Req, status: Int, _ json: String) {
        sendResp(fd, req, status: status, type: "application/json; charset=utf-8", body: Data(json.utf8))
    }

    private func errJson(_ m: String) -> String {
        VodTrace.jsonString(["error": m])
    }

    // MARK: - Router

    private func originOk(_ req: Req) -> Bool {
        guard let o = req.origin, !o.isEmpty else { return true }
        guard let u = URL(string: o), u.scheme == "http", let host = u.host?.lowercased() else { return false }
        let port = u.port ?? 80
        return port == Int(boundPort) && (host == "127.0.0.1" || host == "localhost" || lanAddresses().contains(host))
    }

    private func isLocal(_ req: Req) -> Bool {
        let a = req.remote.replacingOccurrences(of: "::ffff:", with: "")
        return a == "127.0.0.1" || a == "::1"
    }

    private func handle(_ req: Req, fd: Int32) {
        if !originOk(req) {
            sendResp(fd, req, status: 403, type: "text/plain", body: Data())
            return
        }
        if req.method == "OPTIONS" {
            sendResp(fd, req, status: 204, type: "text/plain", body: Data())
            return
        }
        let post = req.method == "POST"
        let p = req.path

        // Bundled WebAssets static server (serves http://127.0.0.1:<port>/app/...)
        if p.hasPrefix("/app/") || p == "/app" {
            serveBundledAsset(req, fd: fd, relPath: String(p.dropFirst(4)))
            return
        }
        if p == "/ping" {
            stateLock.lock()
            let hasSession = sessionToken != nil
            stateLock.unlock()
            sendJson(fd, req, status: 200, "{\"ok\":1,\"v\":\"ios\",\"session\":\(hasSession)}")
            return
        }
        if p == "/dev/log" && devLog {
            stateLock.lock()
            let text = logs.map { redact($0) }.joined(separator: "\n")
            stateLock.unlock()
            sendResp(fd, req, status: 200, type: "text/plain; charset=utf-8", body: Data(text.utf8))
            return
        }
        if p == "/" || p == "/s" {
            let k = req.query["k"]
            let good = sessionOk(k)
            if k != nil && !good { wrongSessionCode() }
            let html = helperPage(prefix: good ? "phone" : "expired", lang: req.lang, token: good ? k : nil)
            sendResp(fd, req, status: 200, type: "text/html; charset=utf-8", body: Data(html.utf8))
            return
        }
        if p == "/submit" && post {
            handleSubmit(req, fd: fd); return
        }
        if p == "/yt" {
            if let data = readWebAsset("helper/yt.html") {
                sendResp(fd, req, status: 200, type: "text/html; charset=utf-8", body: data)
            } else {
                sendResp(fd, req, status: 404, type: "text/html; charset=utf-8", body: Data())
            }
            return
        }
        if p == "/edit" {
            let k = req.query["k"]
            let good = editOk(k)
            if k != nil && !good { wrongEditCode() }
            let html = helperPage(prefix: good ? "edit" : "edit-expired", lang: req.lang, token: good ? k : nil)
            sendResp(fd, req, status: 200, type: "text/html; charset=utf-8", body: Data(html.utf8))
            return
        }
        if p == "/edit/data" {
            guard editOk(req.query["k"]) else { wrongEditCode(); sendJson(fd, req, status: 403, errJson("expired")); return }
            stateLock.lock(); let d = editData ?? "{}"; stateLock.unlock()
            sendResp(fd, req, status: 200, type: "application/json; charset=utf-8", body: Data(d.utf8))
            return
        }
        if p == "/edit/save" && post {
            guard let b = parseJSON(req.body), editOk(b["k"] as? String), let dataObj = b["data"] as? [String: Any] else {
                wrongEditCode(); sendJson(fd, req, status: 403, "{\"ok\":0}"); return
            }
            stateLock.lock(); editSaved = VodTrace.jsonString(dataObj); stateLock.unlock()
            log("phone sent playlist changes")
            sendJson(fd, req, status: 200, "{\"ok\":1}")
            return
        }
        if p == "/diag" {
            let k = req.query["k"] ?? ""
            guard diagOk(k) else {
                wrongDiagCode()
                let exp = "<!doctype html><html><meta charset='utf-8'><body style='background:#0d1017;color:#e6edf3;font-family:sans-serif;padding:24px'><h2>Link expired</h2><p>Open <b>Settings &rsaquo; About &rsaquo; Playback Diagnostic Log</b> on Aura TV to generate a fresh link.</p></body></html>"
                sendResp(fd, req, status: 403, type: "text/html; charset=utf-8", body: Data(exp.utf8))
                return
            }
            stateLock.lock(); let d = diagData ?? Data(); let fn = diagName; stateLock.unlock()
            sendResp(fd, req, status: 200, type: "text/html; charset=utf-8", body: Data(diagPage(token: k, filename: fn, data: d).utf8))
            return
        }
        if p == "/diag/log" {
            let k = req.query["k"] ?? ""
            guard diagOk(k) else { wrongDiagCode(); sendResp(fd, req, status: 403, type: "text/plain; charset=utf-8", body: Data("expired".utf8)); return }
            stateLock.lock(); let d = diagData ?? Data(); let fn = diagName; stateLock.unlock()
            if req.query["dl"] == "1" {
                let safe = fn.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
                sendResp(fd, req, status: 200, type: "text/plain; charset=utf-8", body: d,
                         extraHeaders: ["Content-Disposition": "attachment; filename=\"\(safe)\""])
            } else {
                sendResp(fd, req, status: 200, type: "text/plain; charset=utf-8", body: d)
            }
            return
        }

        // Everything below is local-only (this device's WKWebView)
        guard isLocal(req) else { sendJson(fd, req, status: 403, errJson("local only")); return }

        if p == "/edit/start" && post {
            guard !req.body.isEmpty else { sendJson(fd, req, status: 400, errJson("empty")); return }
            let token = newToken()
            let urls = lanAddresses().map { "http://\($0):\(boundPort)/edit?k=\(token)" }
            stateLock.lock()
            editToken = token; editAt = nowMs(); editData = String(decoding: req.body, as: UTF8.self)
            editSaved = nil; editWrong = 0
            stateLock.unlock()
            sendJson(fd, req, status: 200, VodTrace.jsonString(["token": token, "urls": urls]))
            return
        }
        if p == "/edit/pending" {
            guard editOk(req.query["k"]) else { sendJson(fd, req, status: 200, "{\"data\":null,\"expired\":true}"); return }
            stateLock.lock()
            let sv = editSaved; editSaved = nil; editAt = nowMs()
            stateLock.unlock()
            sendJson(fd, req, status: 200, "{\"data\":\(sv ?? "null")}")
            return
        }
        if p == "/edit/close" {
            stateLock.lock(); editToken = nil; editData = nil; editSaved = nil; stateLock.unlock()
            sendJson(fd, req, status: 200, "{\"ok\":1}")
            return
        }
        if p == "/session" && post {
            let key = SymmetricKey(size: .bits256)
            let fragment = key.withUnsafeBytes { Data($0).base64EncodedString() }
            let token = newToken()
            let urls = lanAddresses().map { "http://\($0):\(boundPort)/?k=\(token)" }
            stateLock.lock()
            pairingKey = key
            acceptedNonces.removeAll()
            sessionToken = token; sessionAt = nowMs(); sessionWrong = 0; pendingItems.removeAll()
            stateLock.unlock()
            sendJson(fd, req, status: 200, VodTrace.jsonString(["token": token, "urls": urls, "pairingKey": fragment]))
            return
        }
        if p == "/session/close" {
            let k = req.query["k"]
            stateLock.lock()
            if k == nil || k == sessionToken { sessionToken = nil; pairingKey = nil; pendingItems.removeAll() }
            stateLock.unlock()
            sendJson(fd, req, status: 200, "{\"ok\":1}")
            return
        }
        if p == "/pending" {
            guard sessionOk(req.query["k"]) else { sendJson(fd, req, status: 200, "{\"items\":[],\"expired\":true}"); return }
            stateLock.lock()
            let items = pendingItems; pendingItems.removeAll()
            stateLock.unlock()
            sendJson(fd, req, status: 200, VodTrace.jsonString(["items": items]))
            return
        }
        if p == "/log" && post {
            if let b = parseJSON(req.body) {
                devLog = (b["dev"] as? Bool) ?? false
                if let lines = b["lines"] as? [String] {
                    stateLock.lock()
                    logs.append(contentsOf: lines)
                    if logs.count > 500 { logs.removeFirst(logs.count - 500) }
                    stateLock.unlock()
                }
            }
            sendJson(fd, req, status: 200, "{\"ok\":1}")
            return
        }
        if p == "/dev/keys" { sendJson(fd, req, status: 200, "{\"keys\":[]}"); return }

        if p == "/sget" && post {
            guard let b = parseJSON(req.body), let u = b["url"] as? String, u.lowercased().hasPrefix("http") else {
                sendJson(fd, req, status: 400, errJson("bad request")); return
            }
            var hd: [String: String] = [:]
            if let hObj = b["headers"] as? [String: Any] {
                let allowed = ["cookie", "user-agent", "x-user-agent", "authorization", "referer", "accept-language"]
                for (k, v) in hObj where allowed.contains(k.lowercased()) {
                    let s = String(describing: v)
                    hd[k] = String(s.prefix(2000))
                }
            }
            let tMs = (b["t"] as? Int) ?? 60000
            relayFetch(req, fd: fd, urlStr: u, timeoutSec: max(5, Double(tMs) / 1000.0), headers: hd, jsonHint: false)
            return
        }
        if p == "/fetch" {
            guard let u = req.query["u"], u.lowercased().hasPrefix("http") else {
                sendJson(fd, req, status: 400, errJson("bad url")); return
            }
            let tMs = Int(req.query["t"] ?? "") ?? 120000
            relayFetch(req, fd: fd, urlStr: u, timeoutSec: max(5, Double(tMs) / 1000.0), headers: [:], jsonHint: true)
            return
        }
        if p == "/epg" && post {
            handleEpg(req, fd: fd); return
        }
        if p == "/epg/match" && post {
            handleEpgMatch(req, fd: fd); return
        }
        if p == "/imdb" && post {
            handleImdb(req, fd: fd); return
        }
        if p == "/subs/hash" {
            guard let u = req.query["u"], u.lowercased().hasPrefix("http") else {
                sendJson(fd, req, status: 400, errJson("bad url")); return
            }
            let t0 = nowMs()
            do {
                let res = try osHash(urlStr: u, ua: req.query["ua"])
                sendJson(fd, req, status: 200, VodTrace.jsonString(["hash": res.hash, "size": String(res.size), "ms": nowMs() - t0]))
            } catch {
                sendJson(fd, req, status: 502, errJson(error.localizedDescription))
            }
            return
        }
        if p == "/subs/get" {
            guard let u = req.query["u"], u.lowercased().hasPrefix("http") else {
                sendJson(fd, req, status: 400, errJson("bad url")); return
            }
            do {
                let txt = try fetchSubText(urlStr: u, ep: req.query["ep"], apiKey: req.query["key"])
                sendResp(fd, req, status: 200, type: "text/plain; charset=utf-8", body: Data(txt.utf8))
            } catch {
                sendJson(fd, req, status: 502, errJson(error.localizedDescription))
            }
            return
        }
        if p == "/ts/start" && post {
            guard let b = parseJSON(req.body), let u = b["url"] as? String, u.lowercased().hasPrefix("http") else {
                sendJson(fd, req, status: 400, errJson("no url")); return
            }
            if let err = tsStart(urlStr: u) {
                sendJson(fd, req, status: 502, errJson(err))
            } else {
                sendJson(fd, req, status: 200, tsInfoJson())
            }
            return
        }
        if p == "/ts/info" {
            tsLock.lock()
            let cur = tsRec
            tsLock.unlock()
            guard let t = cur, (req.query["id"] == nil || req.query["id"] == t.id) else {
                sendJson(fd, req, status: 404, errJson("none")); return
            }
            sendJson(fd, req, status: 200, tsInfoJson())
            return
        }
        if p == "/ts/stream.ts" {
            tsLock.lock()
            let cur = tsRec
            tsLock.unlock()
            guard let t = cur, (req.query["id"] == nil || req.query["id"] == t.id) else {
                sendJson(fd, req, status: 404, errJson("none")); return
            }
            let at = Int64(req.query["t"] ?? "") ?? nowMs()
            tsStream(rec: t, fd: fd, at: at)
            return
        }
        if p == "/ts/stop" {
            tsStop()
            sendJson(fd, req, status: 200, "{\"ok\":1}")
            return
        }

        sendJson(fd, req, status: 404, errJson("not found"))
    }

    // MARK: - Static WebAssets Server

    private func serveBundledAsset(_ req: Req, fd: Int32, relPath: String) {
        var clean = relPath
        if clean.hasPrefix("/") { clean.removeFirst() }
        if clean.isEmpty { clean = "index.html" }
        // Prevent path traversal
        if clean.contains("..") || clean.contains("\\") {
            sendResp(fd, req, status: 403, type: "text/plain", body: Data())
            return
        }
        guard let data = readWebAsset("app/\(clean)") else {
            sendResp(fd, req, status: 404, type: "text/plain", body: Data("not found".utf8))
            return
        }
        sendResp(fd, req, status: 200, type: mimeType(for: clean), body: data)
    }

    private func readWebAsset(_ relative: String) -> Data? {
        guard let resRoot = Bundle.main.resourceURL else { return nil }
        let fileURL = resRoot.appendingPathComponent("WebAssets").appendingPathComponent(relative)
        return try? Data(contentsOf: fileURL)
    }

    private func mimeType(for path: String) -> String {
        let ext = (path as NSString).pathExtension.lowercased()
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        case "wav": return "audio/wav"
        case "txt", "md": return "text/plain; charset=utf-8"
        default: return "application/octet-stream"
        }
    }

    // MARK: - Outgoing Fetch

    private struct FetchResult {
        let status: Int
        let contentType: String
        let retryAfter: String
        let data: Data
    }

    private func syncFetch(_ urlStr: String, timeoutSec: TimeInterval, headers: [String: String] = [:]) throws -> FetchResult {
        guard let url = URL(string: urlStr) else {
            throw NSError(domain: "Helper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
        }
        var req = URLRequest(url: url, timeoutInterval: min(timeoutSec, 180))
        req.setValue(Self.ua, forHTTPHeaderField: "User-Agent")
        req.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
        req.setValue("*/*", forHTTPHeaderField: "Accept")
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }

        let session = secureSession
        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: URLResponse?
        var outErr: Error?
        let task = session.dataTask(with: req) { d, r, e in
            outData = d; outResp = r; outErr = e
            sem.signal()
        }
        task.resume()
        if sem.wait(timeout: .now() + min(timeoutSec, 185)) == .timedOut {
            task.cancel()
            throw NSError(domain: "Helper", code: -2, userInfo: [NSLocalizedDescriptionKey: "timeout"])
        }
        if let err = outErr { throw err }
        let http = outResp as? HTTPURLResponse
        var body = outData ?? Data()
        if let gunz = ZlibHelper.gunzip(body) { body = gunz }
        return FetchResult(
            status: http?.statusCode ?? 0,
            contentType: http?.value(forHTTPHeaderField: "Content-Type") ?? "",
            retryAfter: (http?.value(forHTTPHeaderField: "Retry-After") ?? "").trimmingCharacters(in: .whitespaces),
            data: body
        )
    }

    private func relayFetch(_ req: Req, fd: Int32, urlStr: String, timeoutSec: TimeInterval,
                            headers: [String: String], jsonHint: Bool) {
        do {
            let res = try syncFetch(urlStr, timeoutSec: timeoutSec, headers: headers)
            var extra: [String: String] = [:]
            if !res.retryAfter.isEmpty { extra["Retry-After"] = res.retryAfter }
            let ct = (jsonHint && res.contentType.lowercased().contains("json"))
                ? "application/json; charset=utf-8" : "text/plain; charset=utf-8"
            sendResp(fd, req, status: res.status > 0 ? res.status : 502, type: ct, body: res.data, extraHeaders: extra)
        } catch {
            log("fetch failed: \(error.localizedDescription)")
            sendJson(fd, req, status: 502, errJson(error.localizedDescription))
        }
    }

    // MARK: - Phone Setup / Submit

    private func handleSubmit(_ req: Req, fd: Int32) {
        stateLock.lock()
        let key = pairingKey
        stateLock.unlock()
        guard let key, let encoded = parseJSON(req.body)?["sealed"] as? String,
              let bytes = Data(base64Encoded: encoded),
              let box = try? ChaChaPoly.SealedBox(combined: bytes),
              let plain = try? ChaChaPoly.open(box, using: key),
              let b = parseJSON(plain), let token = b["k"] as? String, sessionOk(token) else {
            wrongSessionCode(); sendJson(fd, req, status: 403, "{\"ok\":0}"); return
        }
        var item: [String: Any] = [:]
        let ty = (b["type"] as? String) ?? ""
        let m3u = ty == "m3u", stalker = ty == "stalker"
        item["type"] = m3u ? "m3u" : stalker ? "stalker" : (["jellyfin", "plex", "key"].contains(ty) ? ty : "xtream")
        for key in ["tmdb", "rdKey", "tbKey", "subdlKey", "ssKey"] {
            let v = ((b[key] as? String) ?? "").replacingOccurrences(of: "\\s+", with: "", options: .regularExpression)
            if !v.isEmpty { item[key] = String(v.prefix(400)) }
        }
        item["name"] = String(((b["name"] as? String) ?? "").prefix(80))
        item["epg"] = String(((b["epg"] as? String) ?? "").prefix(2000))
        if m3u {
            item["url"] = String(((b["url"] as? String) ?? "").prefix(4000))
        } else if stalker {
            item["portal"] = String(((b["portal"] as? String) ?? "").prefix(400))
            item["mac"] = String(((b["mac"] as? String) ?? "").prefix(40))
            for k in ["sn", "id1", "id2"] {
                if let v = b[k] as? String, !v.isEmpty { item[k] = String(v.prefix(200)) }
            }
        } else {
            item["server"] = String(((b["server"] as? String) ?? "").prefix(400))
            item["user"] = String(((b["user"] as? String) ?? "").prefix(200))
            item["pass"] = String(((b["pass"] as? String) ?? "").prefix(200))
        }
        stateLock.lock()
        // Allow corrections from the same form, but only accept each submission once.
        guard token == sessionToken, pairingKey == key, acceptedNonces.count < 100,
              acceptedNonces.insert(Data(bytes.prefix(12))).inserted else {
            stateLock.unlock()
            sendJson(fd, req, status: 403, errJson("expired"))
            return
        }
        pendingItems.append(item)
        if pendingItems.count > 5 { pendingItems.removeFirst() }
        stateLock.unlock()
        log("phone sent a \(ty) source")
        sendJson(fd, req, status: 200, "{\"ok\":1}")
    }

    // MARK: - Subtitles (OpenSubtitles hash + ZIP/gzip/encoding decode)

    private func osHash(urlStr: String, ua: String?) throws -> (hash: String, size: Int64) {
        let head = try rangeRead(urlStr: urlStr, from: 0, to: Int64(Self.osChunk - 1), ua: ua)
        let size = head.total
        guard size >= Int64(Self.osChunk * 2) else {
            throw NSError(domain: "Subs", code: -1, userInfo: [NSLocalizedDescriptionKey: "no size"])
        }
        let tail = try rangeRead(urlStr: urlStr, from: size - Int64(Self.osChunk), to: size - 1, ua: ua)
        var h = UInt64(bitPattern: size)
        for chunk in [head.data, tail.data] {
            chunk.withUnsafeBytes { raw in
                let bytes = raw.bindMemory(to: UInt8.self)
                var i = 0
                while i + 8 <= Self.osChunk && i + 8 <= bytes.count {
                    var v: UInt64 = 0
                    for k in stride(from: 7, through: 0, by: -1) {
                        v = (v << 8) | UInt64(bytes[i + k])
                    }
                    h = h &+ v
                    i += 8
                }
            }
        }
        return (String(format: "%016llx", h), size)
    }

    private func rangeRead(urlStr: String, from: Int64, to: Int64, ua: String?) throws -> (data: Data, total: Int64) {
        guard let url = URL(string: urlStr) else {
            throw NSError(domain: "Subs", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
        }
        var req = URLRequest(url: url, timeoutInterval: 10)
        req.setValue((ua?.isEmpty == false) ? ua : Self.ua, forHTTPHeaderField: "User-Agent")
        req.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        req.setValue("bytes=\(from)-\(to)", forHTTPHeaderField: "Range")
        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: URLResponse?
        var outErr: Error?
        let task = secureSession.dataTask(with: req) { d, r, e in
            outData = d; outResp = r; outErr = e; sem.signal()
        }
        task.resume()
        if sem.wait(timeout: .now() + 12) == .timedOut {
            task.cancel()
            throw NSError(domain: "Subs", code: -2, userInfo: [NSLocalizedDescriptionKey: "range timeout"])
        }
        if let e = outErr { throw e }
        let http = outResp as? HTTPURLResponse
        let st = http?.statusCode ?? 0
        var total: Int64 = -1
        if st == 206, let cr = http?.value(forHTTPHeaderField: "Content-Range"), let slash = cr.lastIndex(of: "/") {
            total = Int64(cr[cr.index(after: slash)...].trimmingCharacters(in: .whitespaces)) ?? -1
        } else if st == 200 && from == 0 {
            total = http?.expectedContentLength ?? -1
        } else {
            throw NSError(domain: "Subs", code: st, userInfo: [NSLocalizedDescriptionKey: "no range (HTTP \(st))"])
        }
        let want = Int(to - from + 1)
        guard let d = outData, d.count >= want else {
            throw NSError(domain: "Subs", code: -3, userInfo: [NSLocalizedDescriptionKey: "short read"])
        }
        return (d.prefix(want), total)
    }

    private func fetchSubText(urlStr: String, ep: String?, apiKey: String?) throws -> String {
        var hd: [String: String] = [:]
        if let k = apiKey, !k.isEmpty, k.count < 400 { hd["X-API-Key"] = k }
        let res = try syncFetch(urlStr, timeoutSec: 20, headers: hd)
        guard res.status >= 200 && res.status < 400 else {
            throw NSError(domain: "Subs", code: res.status, userInfo: [NSLocalizedDescriptionKey: "HTTP \(res.status)"])
        }
        var raw = res.data
        if raw.count > 20_000_000 { throw NSError(domain: "Subs", code: -1, userInfo: [NSLocalizedDescriptionKey: "too big"]) }
        if raw.count > 4 && raw[0] == 0x50 && raw[1] == 0x4b && raw[2] == 0x03 && raw[3] == 0x04 {
            guard let extracted = ZlibHelper.extractSubtitleFromZip(raw, episode: ep) else {
                throw NSError(domain: "Subs", code: -1, userInfo: [NSLocalizedDescriptionKey: "no subtitle in the zip"])
            }
            raw = extracted
        }
        return ZlibHelper.decodeSubtitleText(raw)
    }

    // MARK: - XMLTV EPG Parser

    private func handleEpg(_ req: Req, fd: Int32) {
        guard let b = parseJSON(req.body), let u = b["url"] as? String, u.lowercased().hasPrefix("http") else {
            sendJson(fd, req, status: 400, errJson("bad request")); return
        }
        if let ua = b["ua"] as? String, !ua.isEmpty, ua.count < 200 {
            stateLock.lock(); epgUa[u] = ua; stateLock.unlock()
        }
        do {
            let epg = try loadXmltv(u)
            let now = nowMs()
            let from = (b["from"] as? NSNumber)?.int64Value ?? (now - 3 * 3600 * 1000)
            let to = (b["to"] as? NSNumber)?.int64Value ?? (now + 24 * 3600 * 1000)
            let wantIds = (b["ids"] as? [String]) ?? Array(epg.chans.keys)
            var chansOut: [String: [[Any]]] = [:]
            for id in wantIds {
                guard let list = epg.chans[id] else { continue }
                chansOut[id] = list.compactMap { p in
                    (p.sp <= from || p.st >= to) ? nil : [p.st, p.sp, p.title, p.desc]
                }
            }
            let includeNames = (b["names"] as? Bool) ?? false
            let out: [String: Any] = ["chans": chansOut, "names": includeNames ? epg.names : [:], "total": epg.count]
            sendJson(fd, req, status: 200, VodTrace.jsonString(out))
        } catch {
            sendJson(fd, req, status: 502, errJson(error.localizedDescription))
        }
    }

    private func handleEpgMatch(_ req: Req, fd: Int32) {
        guard let b = parseJSON(req.body), let u = b["url"] as? String, u.lowercased().hasPrefix("http"),
              let names = b["names"] as? [String] else {
            sendJson(fd, req, status: 400, errJson("bad request")); return
        }
        if let ua = b["ua"] as? String, !ua.isEmpty, ua.count < 200 {
            stateLock.lock(); epgUa[u] = ua; stateLock.unlock()
        }
        do {
            let epg = try loadXmltv(u)
            let now = nowMs()
            let from = (b["from"] as? NSNumber)?.int64Value ?? (now - 4 * 3600 * 1000)
            let to = (b["to"] as? NSNumber)?.int64Value ?? (now + 26 * 3600 * 1000)
            var want = Set(names)
            var out: [String: [[Any]]] = [:]
            for (id, disp) in epg.names {
                let byId = "#id:\(id.lowercased())"
                var keys: [String] = []
                if want.contains(byId) { want.remove(byId); keys.append(byId) }
                let comp = Self.compact(disp)
                if !comp.isEmpty && want.contains(comp) { want.remove(comp); keys.append(comp) }
                guard !keys.isEmpty, let list = epg.chans[id] else { continue }
                let rows: [[Any]] = list.compactMap { p in (p.sp <= from || p.st >= to) ? nil : [p.st, p.sp, p.title, p.desc] }
                for k in keys { out[k] = rows }
            }
            sendJson(fd, req, status: 200, VodTrace.jsonString(["chans": out]))
        } catch {
            sendJson(fd, req, status: 502, errJson(error.localizedDescription))
        }
    }

    private func loadXmltv(_ urlStr: String) throws -> EpgData {
        stateLock.lock()
        if let cached = epgCache[urlStr], nowMs() - cached.at < 3 * 3600 * 1000 {
            cached.used = nowMs()
            stateLock.unlock()
            return cached
        }
        let knownUa = epgUa[urlStr]
        stateLock.unlock()

        var res = try syncFetch(urlStr, timeoutSec: 120, headers: knownUa.map { ["User-Agent": $0] } ?? [:])
        if (res.status == 403 || res.status == 401) && knownUa == nil {
            res = try syncFetch(urlStr, timeoutSec: 120, headers: ["User-Agent": Self.vlcUa])
            if res.status == 200 { stateLock.lock(); epgUa[urlStr] = Self.vlcUa; stateLock.unlock() }
        }
        guard res.status == 200 else {
            throw NSError(domain: "EPG", code: res.status, userInfo: [NSLocalizedDescriptionKey: "HTTP \(res.status)"])
        }
        let text = String(decoding: res.data, as: UTF8.self)
        let epg = EpgData()
        let now = nowMs()
        let from = now - 6 * 3600 * 1000
        let to = now + 3 * 86400 * 1000

        Self.scanXmltv(text) { isProg, attrs, inner in
            if !isProg {
                if let id = Self.grabAttr("id=\"", attrs) {
                    let decId = Self.decodeXml(id)
                    let name = Self.decodeXml(Self.grabTag("display-name", inner) ?? "")
                    epg.names[decId] = name
                }
                return
            }
            let st = Self.xmltvTime(Self.grabAttr("start=\"", attrs) ?? "")
            let sp = Self.xmltvTime(Self.grabAttr("stop=\"", attrs) ?? "")
            if st == 0 || sp < from || st > to { return }
            let ch = Self.decodeXml(Self.grabAttr("channel=\"", attrs) ?? "")
            if ch.isEmpty { return }
            let title = Self.decodeXml(Self.grabTag("title", inner) ?? "")
            let rawDesc = Self.decodeXml(Self.grabTag("desc", inner) ?? "")
            let desc = rawDesc.count > 320 ? String(rawDesc.prefix(320)) : rawDesc
            epg.chans[ch, default: []].append(Prog(st: st, sp: sp, title: title, desc: desc))
            epg.count += 1
        }
        for k in epg.chans.keys { epg.chans[k]?.sort { $0.st < $1.st } }
        epg.at = now; epg.used = now
        stateLock.lock(); epgCache[urlStr] = epg; stateLock.unlock()
        return epg
    }

    private static func scanXmltv(_ s: String, each: (Bool, String, String) -> Void) {
        let ns = s as NSString
        var idx = 0
        let len = ns.length
        while idx < len {
            let lt = ns.range(of: "<", range: NSRange(location: idx, length: len - idx))
            if lt.location == NSNotFound { break }
            let afterLt = lt.location + 1
            let isProg: Bool
            let tagLen: Int
            if ns.length - afterLt >= 9 && ns.substring(with: NSRange(location: afterLt, length: 9)) == "programme" {
                isProg = true; tagLen = 9
            } else if ns.length - afterLt >= 7 && ns.substring(with: NSRange(location: afterLt, length: 7)) == "channel" {
                isProg = false; tagLen = 7
            } else { idx = afterLt; continue }
            let afterTag = afterLt + tagLen
            if afterTag >= len { break }
            let gt = ns.range(of: ">", range: NSRange(location: afterTag, length: len - afterTag))
            if gt.location == NSNotFound { break }
            let closeTag = isProg ? "</programme>" : "</channel>"
            let end = ns.range(of: closeTag, range: NSRange(location: gt.location + 1, length: len - gt.location - 1))
            if end.location == NSNotFound { idx = afterLt; continue }
            let attrs = ns.substring(with: NSRange(location: afterTag, length: gt.location - afterTag))
            let inner = ns.substring(with: NSRange(location: gt.location + 1, length: end.location - gt.location - 1))
            each(isProg, attrs, inner)
            idx = end.location + end.length
        }
    }

    private static func grabAttr(_ key: String, _ s: String) -> String? {
        guard let r = s.range(of: key) else { return nil }
        let rest = s[r.upperBound...]
        guard let end = rest.firstIndex(of: "\"") else { return nil }
        return String(rest[..<end])
    }

    private static func grabTag(_ tag: String, _ s: String) -> String? {
        guard let startR = s.range(of: "<\(tag)") else { return nil }
        guard let gt = s[startR.upperBound...].firstIndex(of: ">") else { return nil }
        let after = s.index(after: gt)
        guard let closeR = s[after...].range(of: "</\(tag)>") else { return nil }
        return String(s[after..<closeR.lowerBound])
    }

    private static func decodeXml(_ raw: String) -> String {
        var s = raw
        if s.contains("<![CDATA[") {
            s = s.replacingOccurrences(of: "<![CDATA[", with: "").replacingOccurrences(of: "]]>", with: "")
        }
        if s.contains("&") {
            s = s.replacingOccurrences(of: "&amp;", with: "&")
                .replacingOccurrences(of: "&lt;", with: "<")
                .replacingOccurrences(of: "&gt;", with: ">")
                .replacingOccurrences(of: "&quot;", with: "\"")
                .replacingOccurrences(of: "&apos;", with: "'")
                .replacingOccurrences(of: "&#39;", with: "'")
        }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func xmltvTime(_ s: String) -> Int64 {
        let trimmed = s.trimmingCharacters(in: .whitespaces)
        let bytes = Array(trimmed.utf8)
        guard bytes.count >= 12 else { return 0 }
        func num(_ start: Int, _ len: Int) -> Int? {
            var v = 0
            for i in start..<(start + len) {
                guard i < bytes.count, bytes[i] >= 48 && bytes[i] <= 57 else { return nil }
                v = v * 10 + Int(bytes[i] - 48)
            }
            return v
        }
        guard var y = num(0, 4), var mo = num(4, 2), let d = num(6, 2),
              let h = num(8, 2), let mi = num(10, 2) else { return 0 }
        var p = 12
        var sec = 0
        if bytes.count >= 14, let sVal = num(12, 2) { sec = sVal; p = 14 }
        y += (mo - 1) / 12; mo = (mo - 1) % 12 + 1
        let yy = mo <= 2 ? y - 1 : y
        let era = (yy >= 0 ? yy : yy - 399) / 400
        let yoe = yy - era * 400
        let doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        var t = Int64(era * 146097 + doe - 719468) * 86_400_000 + Int64((h * 60 + mi) * 60 + sec) * 1000
        while p < bytes.count && bytes[p] == 32 { p += 1 }
        if p + 5 <= bytes.count && (bytes[p] == 43 || bytes[p] == 45),
           let oh = num(p + 1, 2), let om = num(p + 3, 2) {
            let sign: Int64 = bytes[p] == 45 ? -1 : 1
            t -= sign * Int64(oh * 60 + om) * 60_000
        }
        return t
    }

    static func compact(_ s: String) -> String {
        let folded = s.lowercased().folding(options: .diacriticInsensitive, locale: Locale(identifier: "en_US_POSIX"))
        let noPrefix = folded.replacingOccurrences(of: "^\\s*[a-z]{2,3}\\s*[-|:]\\s+", with: "", options: .regularExpression)
        let cleaned = noPrefix.replacingOccurrences(of: "\\b(uhd|fhd|hd|sd|4k|hevc|h265|raw|backup|\\d{3,4}p)\\b", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "+", with: "plus")
            .replacingOccurrences(of: "[^a-z0-9]+", with: "", options: .regularExpression)
        return cleaned
    }

    // MARK: - IMDb Daily Ratings Table

    private func handleImdb(_ req: Req, fd: Int32) {
        guard let b = parseJSON(req.body), let ids = b["ids"] as? [String], !ids.isEmpty else {
            sendJson(fd, req, status: 400, errJson("bad request")); return
        }
        do {
            let tab = try loadImdb()
            var ratings: [String: Double] = [:]
            for id in ids.prefix(2000) {
                let raw = id.hasPrefix("tt") ? String(id.dropFirst(2)) : id
                guard let key = Int32(raw) else { continue }
                if let r = binarySearch(tab.ids, target: key), tab.ratings[r] > 0 {
                    ratings[id] = Double(tab.ratings[r]) / 10.0
                }
            }
            sendJson(fd, req, status: 200, VodTrace.jsonString(["ratings": ratings, "at": tab.at]))
        } catch {
            sendJson(fd, req, status: 502, errJson(error.localizedDescription))
        }
    }

    private func loadImdb() throws -> ImdbTable {
        // Serialize refreshes on helper workers. A memory warning only takes the short state lock.
        try imdbLoads.sync {
            imdbLock.lock()
            let generation = imdbGeneration
            let cached = imdbTable
            imdbLock.unlock()
            if let cached, nowMs() - cached.at < Self.imdbDayMs { return cached }
            let fresh = try readImdb()
            imdbLock.lock()
            if generation == imdbGeneration { imdbTable = fresh }
            imdbLock.unlock()
            return fresh
        }
    }

    private func readImdb() throws -> ImdbTable {
        let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
        let binURL = cacheDir.appendingPathComponent("imdb.bin")
        if let cached = try? Data(contentsOf: binURL), cached.count > 12 {
            let at = cached.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 0, as: Int64.self) }
            let count = Int(cached.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 8, as: Int32.self) })
            if nowMs() - at < Self.imdbDayMs && count > 0 && cached.count == 12 + count * 5 {
                var ids = [Int32](repeating: 0, count: count)
                var rs = [UInt8](repeating: 0, count: count)
                cached.withUnsafeBytes { raw in
                    for i in 0..<count { ids[i] = raw.loadUnaligned(fromByteOffset: 12 + i * 4, as: Int32.self) }
                    for i in 0..<count { rs[i] = raw[12 + count * 4 + i] }
                }
                let t = ImdbTable(at: at, ids: ids, ratings: rs)
                return t
            }
        }

        let res = try syncFetch("https://datasets.imdbws.com/title.ratings.tsv.gz", timeoutSec: 120)
        guard res.status == 200 else {
            throw NSError(domain: "IMDb", code: res.status, userInfo: [NSLocalizedDescriptionKey: "HTTP \(res.status)"])
        }
        var pairs: [(Int32, UInt8)] = []
        pairs.reserveCapacity(1_000_000)
        let text = String(decoding: res.data, as: UTF8.self)
        text.split(separator: "\n").forEach { lineSub in
            if !lineSub.hasPrefix("tt") { return }
            let cols = lineSub.split(separator: "\t")
            guard cols.count >= 3, let votes = Int(cols[2]), votes >= 5,
                  let id = Int32(cols[0].dropFirst(2)), id > 0,
                  let rating = Double(cols[1]), rating > 0 else { return }
            let scaled = UInt8(min(100, max(1, Int((rating * 10.0).rounded()))))
            pairs.append((id, scaled))
        }
        guard pairs.count >= 1000 else {
            throw NSError(domain: "IMDb", code: -1, userInfo: [NSLocalizedDescriptionKey: "too few ratings"])
        }
        pairs.sort { $0.0 < $1.0 }
        let ids = pairs.map(\.0)
        let rs = pairs.map(\.1)
        let now = nowMs()
        var bin = Data(capacity: 12 + ids.count * 5)
        var atCopy = now; var cntCopy = Int32(ids.count)
        bin.append(Data(bytes: &atCopy, count: 8))
        bin.append(Data(bytes: &cntCopy, count: 4))
        ids.withUnsafeBytes { bin.append(contentsOf: $0) }
        bin.append(contentsOf: rs)
        try? bin.write(to: binURL, options: .atomic)
        let t = ImdbTable(at: now, ids: ids, ratings: rs)
        return t
    }

    private func binarySearch(_ arr: [Int32], target: Int32) -> Int? {
        var lo = 0, hi = arr.count - 1
        while lo <= hi {
            let mid = (lo + hi) >> 1
            let v = arr[mid]
            if v == target { return mid }
            if v < target { lo = mid + 1 } else { hi = mid - 1 }
        }
        return nil
    }

    // MARK: - Live TV Timeshift Recorder

    private func tsDir() -> URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!.appendingPathComponent("timeshift")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func finishSession(of rec: TsRec, cancel: Bool) {
        tsLock.lock()
        let session: URLSession?
        if !rec.sessionClosed {
            rec.sessionClosed = true
            session = rec.session
            rec.session = nil
        } else {
            session = nil
        }
        tsLock.unlock()
        guard let session = session else { return }
        if cancel {
            session.invalidateAndCancel()
        } else {
            session.finishTasksAndInvalidate()
        }
    }

    private func tsStop(only target: TsRec? = nil) {
        tsLock.lock()
        let rec: TsRec?
        if let target = target {
            if tsRec === target {
                tsRec = nil
            }
            rec = target
        } else {
            rec = tsRec
            tsRec = nil
        }
        var task: URLSessionDataTask?
        if let rec = rec {
            rec.stopped = true
            task = rec.task
            rec.task = nil
            for seg in rec.segs { try? FileManager.default.removeItem(at: seg.url) }
            rec.segs.removeAll()
        }
        tsLock.unlock()
        task?.cancel()
        if let rec = rec {
            finishSession(of: rec, cancel: true)
        }
    }

    private func tsInfoJson() -> String {
        tsLock.lock()
        defer { tsLock.unlock() }
        guard let t = tsRec else { return errJson("none") }
        let out: [String: Any] = [
            "id": t.id, "live": t.live, "err": t.err,
            "from": t.segs.first?.t ?? 0, "to": nowMs(), "bytes": t.total,
            "segs": t.segs.map(\.t)
        ]
        return VodTrace.jsonString(out)
    }

    private func tsStart(urlStr: String) -> String? {
        let trimmed = urlStr.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              url.host != nil else {
            tsStop()
            return "Invalid URL"
        }
        tsStop()
        let dir = tsDir()
        if let old = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil) {
            for f in old { try? FileManager.default.removeItem(at: f) }
        }
        let rec = TsRec(id: newToken(), streamUrl: trimmed, maxBytes: Self.tsMaxBytes)
        tsLock.lock(); tsRec = rec; tsLock.unlock()

        let firstSem = DispatchSemaphore(value: 0)
        var firstErr: String?
        let delegate = TsStreamDelegate(server: self, rec: rec) { err in
            firstErr = err
            firstSem.signal()
        }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 20
        let session = URLSession(configuration: cfg, delegate: delegate, delegateQueue: nil)
        var req = URLRequest(url: url)
        req.setValue(Self.ua, forHTTPHeaderField: "User-Agent")
        let task = session.dataTask(with: req)
        tsLock.lock()
        rec.session = session
        rec.task = task
        tsLock.unlock()
        task.resume()

        if firstSem.wait(timeout: .now() + 20) == .timedOut {
            tsStop(only: rec); return "timeout"
        }
        if let e = firstErr {
            tsStop(only: rec); return e
        }
        return nil
    }

    private final class TsStreamDelegate: NSObject, URLSessionDataDelegate {
        weak var server: HelperServer?
        let rec: TsRec
        var onFirst: ((String?) -> Void)?
        var rest = Data()
        var synced = false

        init(server: HelperServer, rec: TsRec, onFirst: @escaping (String?) -> Void) {
            self.server = server; self.rec = rec; self.onFirst = onFirst
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            if rec.stopped || code != 200 {
                let cb = onFirst; onFirst = nil
                cb?(rec.stopped ? "stopped" : "HTTP \(code)")
                completionHandler(.cancel)
                server?.finishSession(of: rec, cancel: true)
                return
            }
            rec.live = true
            let cb = onFirst; onFirst = nil
            cb?(nil)
            completionHandler(.allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            guard !rec.stopped else { dataTask.cancel(); return }
            rest.append(data)
            let bytes = [UInt8](rest)
            var off = 0
            if !synced {
                while off + 376 < bytes.count && !(bytes[off] == 0x47 && bytes[off + 188] == 0x47 && bytes[off + 376] == 0x47) {
                    off += 1
                }
                if off + 376 >= bytes.count { return }
                synced = true
            }
            let avail = bytes.count - off
            let whole = avail - (avail % 188)
            if whole > 0 {
                server?.tsWrite(rec: rec, chunk: Data(bytes[off..<(off + whole)]))
            }
            rest = Data(bytes[(off + whole)...])
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            rec.live = false
            if let cb = onFirst { onFirst = nil; cb(error?.localizedDescription ?? "stream closed") }
            if !rec.stopped { rec.err = error?.localizedDescription ?? "channel stopped" }
            server?.finishSession(of: rec, cancel: false)
        }
    }

    private func tsWrite(rec: TsRec, chunk: Data) {
        let now = nowMs()
        tsLock.lock()
        guard !rec.stopped else { tsLock.unlock(); return }
        var seg = rec.segs.last
        if seg == nil || seg!.done || now - seg!.t >= Self.tsSegMs {
            seg?.done = true
            let nextN = rec.next; rec.next += 1
            let newSeg = TsSeg(n: nextN, t: now, url: tsDir().appendingPathComponent("s\(nextN).ts"))
            rec.segs.append(newSeg)
            seg = newSeg
        }
        let targetSeg = seg!
        tsLock.unlock()

        if FileManager.default.fileExists(atPath: targetSeg.url.path),
           let fh = try? FileHandle(forWritingTo: targetSeg.url) {
            fh.seekToEndOfFile(); fh.write(chunk); try? fh.close()
        } else {
            try? chunk.write(to: targetSeg.url)
        }

        tsLock.lock()
        guard !rec.stopped else { tsLock.unlock(); return }
        targetSeg.bytes += Int64(chunk.count)
        rec.total += Int64(chunk.count)
        while rec.segs.count > 2 && (rec.total > rec.maxBytes || now - rec.segs[0].t > Self.tsMaxMs) {
            let old = rec.segs.removeFirst()
            rec.total -= old.bytes
            try? FileManager.default.removeItem(at: old.url)
        }
        tsLock.unlock()
    }

    private func tsStream(rec: TsRec, fd: Int32, at: Int64) {
        tsLock.lock()
        var i = 0
        while i + 1 < rec.segs.count && rec.segs[i + 1].t <= at { i += 1 }
        var n = rec.segs.isEmpty ? 0 : rec.segs[i].n
        tsLock.unlock()

        let hd = "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        guard writeAll(fd, Data(hd.utf8)) else { return }
        var pos: UInt64 = 0

        while !rec.stopped {
            tsLock.lock()
            let cur = rec.segs.first(where: { $0.n == n })
            if cur == nil {
                if let first = rec.segs.first, first.n > n { n = first.n; pos = 0; tsLock.unlock(); continue }
                let failed = !rec.err.isEmpty
                tsLock.unlock()
                if failed { return }
                usleep(250_000)
                continue
            }
            let seg = cur!
            let done = seg.done
            let size = UInt64(max(0, seg.bytes))
            tsLock.unlock()

            if let fh = try? FileHandle(forReadingFrom: seg.url) {
                fh.seek(toFileOffset: pos)
                let data = fh.readData(ofLength: 65536)
                try? fh.close()
                if !data.isEmpty {
                    if !writeAll(fd, data) { return }
                    pos += UInt64(data.count)
                    continue
                }
            }
            if done && pos >= size { n += 1; pos = 0; continue }
            if !rec.err.isEmpty { return }
            usleep(200_000)
        }
    }

    // MARK: - Helper Pages & Tokens

    private func helperPage(prefix: String, lang: String, token: String?) -> String {
        let l = lang.lowercased()
        let code = l.hasPrefix("fr") ? "fr" : (l.hasPrefix("pl") ? "pl" : (l.hasPrefix("it") ? "it" : "en"))
        guard let data = readWebAsset("helper/\(prefix)-\(code).html") else {
            return "<!doctype html><meta charset=utf-8><p>Aura TV</p>"
        }
        let html = String(decoding: data, as: UTF8.self)
        guard let token = token else { return html }
        let quoted = VodTrace.jsonString([token])
        let inner = String(quoted.dropFirst().dropLast())
        return html.replacingOccurrences(of: "\"__APLTV_TOKEN__\"", with: inner)
    }

    private func diagPage(token: String, filename: String, data: Data) -> String {
        let text = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let kb = String(format: "%.1f KB", Double(data.count) / 1024.0)
        return """
        <!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>
        <title>Aura TV Diagnostic Log</title>
        <style>body{margin:0;padding:20px;background:#0d1017;color:#e6edf3;font-family:-apple-system,sans-serif}
        .top{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:16px}
        h1{margin:0;font-size:20px;flex:1 1 240px}.meta{color:#8b949e;font-size:13px}
        .btn{display:inline-block;padding:10px 16px;border-radius:8px;border:0;font-size:14px;font-weight:600;text-decoration:none;background:#3b82f6;color:#fff}
        pre{background:#161b22;border:1px solid #30363d;border-radius:10px;padding:14px;overflow:auto;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-word;max-height:76vh}
        </style></head><body><div class='top'><div><h1>Aura TV Diagnostic Log (iOS)</h1>
        <div class='meta'>\(filename) &middot; \(kb) &middot; URLs &amp; keys redacted</div></div>
        <a class='btn' href='/diag/log?k=\(token)&dl=1'>Download .txt</a></div><pre>\(text)</pre></body></html>
        """
    }

    private func sessionOk(_ k: String?) -> Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return sessionToken != nil && k != nil && k == sessionToken && (nowMs() - sessionAt) < Self.sessionMs
    }
    private func wrongSessionCode() {
        stateLock.lock(); if sessionToken != nil { sessionWrong += 1; if sessionWrong >= 20 { sessionToken = nil; pairingKey = nil; pendingItems.removeAll() } }; stateLock.unlock()
    }
    private func editOk(_ k: String?) -> Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return editToken != nil && k != nil && k == editToken && (nowMs() - editAt) < Self.editMs
    }
    private func wrongEditCode() {
        stateLock.lock(); if editToken != nil { editWrong += 1; if editWrong >= 20 { editToken = nil; editData = nil; editSaved = nil } }; stateLock.unlock()
    }
    private func diagOk(_ k: String) -> Bool {
        stateLock.lock(); defer { stateLock.unlock() }
        return diagToken != nil && diagData != nil && k == diagToken && (nowMs() - diagAt) < Self.diagMs
    }
    private func wrongDiagCode() {
        stateLock.lock(); if diagToken != nil { diagWrong += 1; if diagWrong >= 10 { diagToken = nil; diagData = nil } }; stateLock.unlock()
    }

    private func lanAddresses() -> [String] {
        var out: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return out }
        defer { freeifaddrs(ifaddr) }
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = ptr {
            let flags = Int32(cur.pointee.ifa_flags)
            if (flags & IFF_UP) != 0 && (flags & IFF_LOOPBACK) == 0, let sa = cur.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET) {
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(sa, socklen_t(sa.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                    out.append(String(cString: host))
                }
            }
            ptr = cur.pointee.ifa_next
        }
        return out
    }

    private func newToken() -> String {
        let chars = Array("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")
        return String((0..<8).map { _ in chars[Int.random(in: 0..<chars.count)] })
    }

    private func log(_ msg: String) {
        let fmt = DateFormatter()
        fmt.dateFormat = "HH:mm:ss"
        stateLock.lock()
        logs.append("\(fmt.string(from: Date())) [svc] \(msg)")
        if logs.count > 500 { logs.removeFirst() }
        stateLock.unlock()
    }

    private func redact(_ s: String) -> String { VodTrace.sanitize(s) }
    private func parseJSON(_ data: Data) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] }
    private func decodeQuery(_ s: String) -> String { s.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? s }
    private func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000.0) }
}

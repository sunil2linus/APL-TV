import Foundation
import Security

/// Debrid preferences, key validation, TorBox instant-cache checks, and on-demand
/// magnet/infoHash resolution for Real-Debrid and TorBox.
/// Swift port of android/app/src/main/java/com/knikt/apltv/Debrid.java.
enum DebridClient {
    private static let suiteName = "aura_debrid"
    private static let keyRD = "rd_key"
    private static let keyTB = "tb_key"
    private static let keyScrapers = "scrapers_enabled"

    private static let ua = "Aura TV (iOS)"
    private static let rdBase = "https://api.real-debrid.com/rest/1.0"
    private static let tbBase = "https://api.torbox.app/v1/api"
    private static let videoExts = [".mkv", ".mp4", ".m4v", ".avi", ".ts", ".m2ts", ".webm"]
    private static let hashRe = try! NSRegularExpression(pattern: "^[0-9a-fA-F]{40}$")
    private static let seasonTagRe = try! NSRegularExpression(pattern: "(?i)(?:^|[^a-z0-9])s0*(\\d+)")

    private static let lock = NSLock()
    private static var trafficMap: [String: ProviderTraffic] = [:]
    private static var trafficOrder: [String] = []

    struct FileItem {
        let id: Int
        let name: String
        let size: Int64
    }

    struct DebridError: LocalizedError {
        let message: String
        let retryAt: Int64?
        init(_ message: String, retryAt: Int64? = nil) {
            self.message = message
            self.retryAt = retryAt
        }
        var errorDescription: String? { message }
    }

    private struct HttpResponse {
        let code: Int
        let body: String
    }

    private static var prefs: UserDefaults {
        UserDefaults(suiteName: suiteName) ?? .standard
    }

    private static func policy(tb: Bool, key: String) -> ProviderTraffic {
        let id = (tb ? "tb:" : "rd:") + key
        lock.lock()
        defer { lock.unlock() }
        if let existing = trafficMap[id] { return existing }
        let p = ProviderTraffic(name: tb ? "TorBox" : "Real-Debrid")
        trafficMap[id] = p
        trafficOrder.append(id)
        while trafficOrder.count > 4 {
            let old = trafficOrder.removeFirst()
            trafficMap.removeValue(forKey: old)
        }
        return p
    }

    static func tbRetryAt(background: Bool) -> Int64 {
        let k = tbKey()
        guard !k.isEmpty else { return 0 }
        return policy(tb: true, key: k).retryAt(background: background)
    }

    static func trafficStats() -> String {
        var out = ""
        if hasTb() { out += policy(tb: true, key: tbKey()).stats() + "\n" }
        if hasRd() { out += policy(tb: false, key: rdKey()).stats() + "\n" }
        return out
    }

    // MARK: - Preferences

    // Never overwrite or discard a legacy key while the Keychain is locked.
    private static let credentials = DispatchQueue(label: "com.sunil2linus.auratv.credentials")

    private static func query(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.sunil2linus.auratv.debrid",
         kSecAttrAccount as String: name]
    }

    private static func lookup(_ name: String) -> (OSStatus, String) {
        var q = query(name)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        guard status == errSecSuccess, let bytes = result as? Data else { return (status, "") }
        return (status, String(decoding: bytes, as: UTF8.self))
    }

    private static func store(_ name: String, _ raw: String) -> Bool {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        var q = query(name)
        if value.isEmpty {
            let status = SecItemDelete(q as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { return false }
        } else {
            let attrs: [String: Any] = [
                kSecValueData as String: Data(value.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            ]
            var status = SecItemUpdate(q as CFDictionary, attrs as CFDictionary)
            if status == errSecItemNotFound {
                q.merge(attrs) { _, new in new }
                status = SecItemAdd(q as CFDictionary, nil)
            }
            guard status == errSecSuccess, lookup(name).1 == value else { return false }
        }
        prefs.removeObject(forKey: name)
        return true
    }

    private static func credential(_ name: String) -> String {
        credentials.sync {
            let (status, value) = lookup(name)
            if status == errSecSuccess {
                if prefs.string(forKey: name) == value { prefs.removeObject(forKey: name) }
                return value
            }
            guard status == errSecItemNotFound, let legacy = prefs.string(forKey: name),
                  store(name, legacy) else { return "" }
            return legacy.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    static func setKeys(rd: String?, tb: String?) -> Bool {
        let oldTb = tbKey()
        let oldRd = rdKey()
        let saved = credentials.sync {
            let rdOK = rd.map { store(keyRD, $0) } ?? true
            let tbOK = tb.map { store(keyTB, $0) } ?? true
            return rdOK && tbOK
        }
        let newTb = tbKey()
        let newRd = rdKey()
        if oldTb != newTb || oldRd != newRd {
            lock.lock()
            if oldTb != newTb { trafficMap.removeValue(forKey: "tb:" + oldTb) }
            if oldRd != newRd { trafficMap.removeValue(forKey: "rd:" + oldRd) }
            lock.unlock()
            TorrentScraper.credentialsChanged()
        }
        return saved
    }

    static func setScrapersEnabled(_ on: Bool) {
        prefs.set(on, forKey: keyScrapers)
    }

    static func scrapersEnabled() -> Bool {
        if prefs.object(forKey: keyScrapers) == nil { return true }
        return prefs.bool(forKey: keyScrapers)
    }

    static func rdKey() -> String { credential(keyRD) }
    static func tbKey() -> String { credential(keyTB) }
    static func hasRd() -> Bool { !rdKey().isEmpty }
    static func hasTb() -> Bool { !tbKey().isEmpty }
    static func hasAny() -> Bool { hasRd() || hasTb() }

    static func statusJson() -> String {
        let dict: [String: Any] = ["rd": hasRd(), "tb": hasTb(), "scrapers": scrapersEnabled()]
        return VodTrace.jsonString(dict)
    }

    // MARK: - Key Validation

    static func testRd(_ key: String) async -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            let res = try await request(method: "GET", urlStr: "\(rdBase)/user", bearer: trimmed, timeout: 8.0)
            guard res.code == 200, let obj = parseJSONObject(res.body) else { return false }
            return obj["id"] != nil && !(obj["id"] is NSNull)
        } catch {
            return false
        }
    }

    static func testTb(_ key: String) async -> Bool {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            let res = try await request(method: "GET", urlStr: "\(tbBase)/user/me", bearer: trimmed, timeout: 8.0)
            guard res.code == 200, let obj = parseJSONObject(res.body) else { return false }
            return (obj["success"] as? Bool) ?? false
        } catch {
            return false
        }
    }

    // MARK: - TorBox Instant Cache Check

    static func checkTorBoxCached(hashes: [String], background: Bool) async throws -> Set<String> {
        let key = tbKey()
        guard !key.isEmpty, !hashes.isEmpty else { return [] }
        var seen = Set<String>()
        var unique: [String] = []
        for h in hashes {
            let norm = h.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if !norm.isEmpty && seen.insert(norm).inserted {
                unique.append(norm)
            }
        }
        guard !unique.isEmpty else { return [] }

        return try await policy(tb: true, key: key).cached(unique: unique, background: background) { batch in
            let qs = batch.map { "hash=\(urlEncode($0))" }.joined(separator: "&")
            let url = "\(tbBase)/torrents/checkcached?\(qs)&format=object&list_files=false"
            let res = try await request(method: "GET", urlStr: url, bearer: key, timeout: 2.5)
            let root = try parseTbResponse(res)
            guard let data = root["data"] as? [String: Any] else {
                throw DebridError("Invalid TorBox availability response")
            }
            var hits = Set<String>()
            for (h, val) in data where !(val is NSNull) {
                if let b = val as? Bool, !b { continue }
                hits.insert(h.lowercased())
            }
            return hits
        }
    }

    // MARK: - On-Demand Resolution

    static func resolve(_ debridUri: String) async throws -> String {
        let trimmed = debridUri.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let comps = URLComponents(string: trimmed),
              comps.scheme?.lowercased() == "debrid" else {
            throw DebridError("Invalid debrid URI")
        }
        let service = (comps.host ?? "").lowercased()
        let rawHash = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).trimmingCharacters(in: .whitespacesAndNewlines)
        guard hashRe.firstMatch(in: rawHash, range: NSRange(location: 0, length: rawHash.utf16.count)) != nil else {
            throw DebridError("Invalid infoHash in debrid URI")
        }
        let infoHash = rawHash.lowercased()
        let season = parsePositiveInt(comps.queryItems?.first(where: { $0.name == "s" })?.value)
        let episode = parsePositiveInt(comps.queryItems?.first(where: { $0.name == "e" })?.value)

        if service == "rd" {
            return try await resolveRd(hash: infoHash, season: season, episode: episode)
        }
        if service == "tb" {
            return try await resolveTb(hash: infoHash, season: season, episode: episode)
        }
        throw DebridError("Unsupported debrid service: \(service)")
    }

    private static func findExistingRdTorrent(key: String, hash: String) async throws -> [String: Any]? {
        let body = try await policy(tb: false, key: key).library {
            let res = try await request(method: "GET", urlStr: "\(rdBase)/torrents?limit=50", bearer: key, timeout: 8.0)
            if res.code == 204 { return "[]" }
            guard res.code == 200, res.body.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[") else {
                throw DebridError("Real-Debrid library unavailable")
            }
            return res.body
        }
        guard let data = body.data(using: .utf8),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
            throw DebridError("Invalid Real-Debrid library")
        }
        for obj in arr {
            guard optStr(obj, "hash").lowercased() == hash.lowercased() else { continue }
            if optStr(obj, "status") == "downloaded", let links = obj["links"] as? [Any], !links.isEmpty, !(links[0] is NSNull) {
                return obj
            }
        }
        return nil
    }

    private static func resolveRd(hash: String, season: Int, episode: Int) async throws -> String {
        let key = rdKey()
        guard !key.isEmpty else { throw DebridError("Real-Debrid API key not configured") }

        if let existing = try await findExistingRdTorrent(key: key, hash: hash) {
            do {
                var reuseLink = ""
                if season <= 0 && episode <= 0 {
                    if let links = existing["links"] as? [String], let first = links.first, !first.isEmpty {
                        reuseLink = first.trimmingCharacters(in: .whitespacesAndNewlines)
                    }
                } else {
                    let existId = optStr(existing, "id")
                    if !existId.isEmpty {
                        let info = try await rdGetJson("\(rdBase)/torrents/info/\(urlEncode(existId))", key: key)
                        if let rawFiles = info["files"] as? [[String: Any]], let links = info["links"] as? [Any], !links.isEmpty {
                            var selected: [FileItem] = []
                            for f in rawFiles where (f["selected"] as? Int ?? 0) == 1 {
                                let fid = f["id"] as? Int ?? -1
                                var fname = optStr(f, "path")
                                if fname.isEmpty { fname = optStr(f, "name") }
                                let fsize = (f["bytes"] as? NSNumber)?.int64Value ?? 0
                                if fid >= 0 { selected.append(FileItem(id: fid, name: fname, size: fsize)) }
                            }
                            if let hit = pickVideoFile(selected, season: season, episode: episode, strictEpisode: true) {
                                if let idx = selected.firstIndex(where: { $0.id == hit.id }), idx < links.count, let s = links[idx] as? String {
                                    reuseLink = s.trimmingCharacters(in: .whitespacesAndNewlines)
                                } else if links.count == 1, let s = links[0] as? String {
                                    reuseLink = s.trimmingCharacters(in: .whitespacesAndNewlines)
                                }
                            }
                        }
                    }
                }
                if !reuseLink.isEmpty {
                    let unres = try await rdPostForm("\(rdBase)/unrestrict/link", key: key, formBody: "link=\(urlEncode(reuseLink))")
                    let dl = optStr(unres, "download")
                    if !dl.isEmpty { return dl }
                    throw DebridError("Real-Debrid returned an invalid download URL")
                }
            } catch {
                policy(tb: false, key: key).invalidateLibrary()
                throw error
            }
        }

        let magnet = "magnet:?xt=urn:btih:\(hash)"
        let added = try await rdPostForm("\(rdBase)/torrents/addMagnet", key: key, formBody: "magnet=\(urlEncode(magnet))")
        let torrentId = optStr(added, "id")
        guard !torrentId.isEmpty else { throw DebridError("Real-Debrid did not return a torrent ID") }

        var keep = false
        defer {
            if !keep { deleteRdQuietly(key: key, torrentId: torrentId) }
        }

        var files: [FileItem] = []
        for attempt in 0..<2 {
            if attempt > 0 { try await Task.sleep(nanoseconds: 150_000_000) }
            let info = try await rdGetJson("\(rdBase)/torrents/info/\(urlEncode(torrentId))", key: key)
            files = parseRdFiles(info["files"] as? [[String: Any]])
            if !files.isEmpty { break }
            if optStr(info, "status") != "magnet_conversion" { break }
        }

        guard let chosen = pickVideoFile(files, season: season, episode: episode) else {
            throw DebridError("No playable video file found in Real-Debrid torrent")
        }

        _ = try await rdPostForm("\(rdBase)/torrents/selectFiles/\(urlEncode(torrentId))", key: key, formBody: "files=\(chosen.id)")

        var link: String? = nil
        var lastStatus = ""
        for attempt in 0..<2 {
            if attempt > 0 { try await Task.sleep(nanoseconds: 200_000_000) }
            let polled = try await rdGetJson("\(rdBase)/torrents/info/\(urlEncode(torrentId))", key: key)
            lastStatus = optStr(polled, "status")
            if ["magnet_error", "error", "virus", "dead"].contains(lastStatus) {
                throw DebridError("Real-Debrid torrent failed (\(lastStatus))")
            }
            if let links = polled["links"] as? [Any], let first = links.first as? String {
                let t = first.trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.isEmpty { link = t; break }
            }
            if ["downloading", "queued", "compressing", "uploading"].contains(lastStatus) { break }
        }

        guard let finalLink = link else {
            if ["downloading", "queued", "compressing", "uploading", "magnet_conversion", "waiting_files_selection"].contains(lastStatus) {
                throw DebridError("Not cached on Real-Debrid yet")
            }
            throw DebridError("Real-Debrid returned no playable links" + (lastStatus.isEmpty ? "" : " (\(lastStatus))"))
        }

        let unres = try await rdPostForm("\(rdBase)/unrestrict/link", key: key, formBody: "link=\(urlEncode(finalLink))")
        let dl = optStr(unres, "download")
        guard !dl.isEmpty else { throw DebridError("Real-Debrid unrestrict returned no download URL") }
        keep = true
        return dl
    }

    private static func deleteRdQuietly(key: String, torrentId: String) {
        Task.detached(priority: .background) {
            _ = try? await request(method: "DELETE", urlStr: "\(rdBase)/torrents/delete/\(urlEncode(torrentId))", bearer: key, timeout: 4.0)
        }
    }

    private static func findExistingTbTorrent(key: String, hash: String) async throws -> [String: Any]? {
        let body = try await policy(tb: true, key: key).library {
            let obj = try await tbGetJson("\(tbBase)/torrents/mylist?bypass_cache=false", key: key)
            return VodTrace.jsonString(obj)
        }
        guard let root = parseJSONObject(body), let arr = root["data"] as? [[String: Any]] else {
            throw DebridError("Invalid TorBox library")
        }
        for obj in arr {
            guard optStr(obj, "hash").lowercased() == hash.lowercased() else { continue }
            if let files = obj["files"] as? [[String: Any]], !files.isEmpty { return obj }
        }
        return nil
    }

    private static func resolveTb(hash: String, season: Int, episode: Int) async throws -> String {
        let key = tbKey()
        guard !key.isEmpty else { throw DebridError("TorBox API key not configured") }

        if let existing = try await findExistingTbTorrent(key: key, hash: hash) {
            let existingId = (existing["id"] as? NSNumber)?.int64Value ?? -1
            if existingId >= 0, let chosen = pickVideoFile(parseTbFiles(existing["files"] as? [[String: Any]]), season: season, episode: episode) {
                do {
                    let dlUrl = "\(tbBase)/torrents/requestdl?token=\(urlEncode(key))&torrent_id=\(existingId)&file_id=\(chosen.id)&zip_link=false"
                    let dlRoot = try await tbGetJson(dlUrl, key: key)
                    let download = optStr(dlRoot, "data")
                    if download.hasPrefix("http") { return download }
                    throw DebridError("TorBox returned an invalid download URL")
                } catch {
                    policy(tb: true, key: key).invalidateLibrary()
                    throw error
                }
            }
        }

        let magnet = "magnet:?xt=urn:btih:\(hash)"
        let fields: [(String, String)] = [
            ("magnet", magnet),
            ("allow_zip", "false"),
            ("add_only_if_cached", "true"),
            ("details", "true")
        ]
        let created = try await tbPostMultipart("\(tbBase)/torrents/createtorrent", key: key, fields: fields)
        let createdData = created["data"] as? [String: Any]
        var torrentId: Int64 = (createdData?["torrent_id"] as? NSNumber)?.int64Value ?? -1
        if torrentId < 0 { torrentId = (createdData?["id"] as? NSNumber)?.int64Value ?? -1 }
        guard torrentId >= 0 else { throw DebridError("TorBox did not return a torrent ID") }

        var keep = false
        defer {
            if !keep { deleteTbQuietly(key: key, torrentId: torrentId) }
        }

        var torrentObj = createdData?["details"] as? [String: Any]
        let hasFiles = (torrentObj?["files"] as? [[String: Any]])?.isEmpty == false
        if torrentObj == nil || ((torrentObj?["id"] as? NSNumber)?.int64Value ?? -1) != torrentId || !hasFiles {
            let root = try await tbGetJson("\(tbBase)/torrents/mylist?id=\(torrentId)&bypass_cache=true", key: key)
            if let d = root["data"] as? [String: Any] {
                torrentObj = d
            } else if let arr = root["data"] as? [[String: Any]] {
                torrentObj = arr.first
            }
        }
        guard let tObj = torrentObj else { throw DebridError("TorBox torrent details unavailable") }

        let files = parseTbFiles(tObj["files"] as? [[String: Any]])
        guard let chosen = pickVideoFile(files, season: season, episode: episode) else {
            let state = optStr(tObj, "download_state").lowercased()
            if state == "downloading" || state == "metadl" {
                throw DebridError("Not cached on TorBox yet")
            }
            throw DebridError("No playable video file found in TorBox torrent")
        }

        let dlUrl = "\(tbBase)/torrents/requestdl?token=\(urlEncode(key))&torrent_id=\(torrentId)&file_id=\(chosen.id)&zip_link=false"
        let dlRoot = try await tbGetJson(dlUrl, key: key)
        let download = optStr(dlRoot, "data")
        guard download.hasPrefix("http") else { throw DebridError("TorBox returned an invalid download URL") }
        keep = true
        return download
    }

    private static func deleteTbQuietly(key: String, torrentId: Int64) {
        Task.detached(priority: .background) {
            let payload: [String: Any] = ["torrent_id": torrentId, "operation": "delete"]
            let body = try? JSONSerialization.data(withJSONObject: payload)
            _ = try? await request(method: "POST", urlStr: "\(tbBase)/torrents/controltorrent", bearer: key,
                                   contentType: "application/json; charset=UTF-8", body: body, timeout: 4.0)
        }
    }

    // MARK: - File Selection

    static func pickVideoFile(_ files: [FileItem], season: Int, episode: Int, strictEpisode: Bool = false) -> FileItem? {
        let candidates = files.filter { item in
            let lower = item.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !lower.isEmpty && !lower.contains("sample") && videoExts.contains(where: { lower.hasSuffix($0) })
        }
        guard !candidates.isEmpty else { return nil }

        if season > 0 && episode > 0 {
            let sxe = try? NSRegularExpression(pattern: "(?i)(?:^|[^a-z0-9])s0*\(season)[ ._-]*e0*\(episode)(?:[^0-9]|$)")
            let xPat = try? NSRegularExpression(pattern: "(?i)(?:^|[^0-9])0*\(season)x0*\(episode)(?:[^0-9]|$)")
            let ePat = try? NSRegularExpression(pattern: "(?i)(?:^|[^a-z0-9])e(?:p)?0*\(episode)(?:[^0-9]|$)")
            var bestStrict: FileItem?
            var bestEpOnly: FileItem?
            for item in candidates {
                let r = NSRange(location: 0, length: item.name.utf16.count)
                if sxe?.firstMatch(in: item.name, range: r) != nil || xPat?.firstMatch(in: item.name, range: r) != nil {
                    if bestStrict == nil || item.size > bestStrict!.size { bestStrict = item }
                } else if ePat?.firstMatch(in: item.name, range: r) != nil && !hasDifferentSeason(item.name, targetSeason: season) {
                    if bestEpOnly == nil || item.size > bestEpOnly!.size { bestEpOnly = item }
                }
            }
            if let hit = bestStrict { return hit }
            if let hit = bestEpOnly { return hit }
            if strictEpisode || candidates.count > 1 { return nil }
        }
        return candidates.max(by: { $0.size < $1.size })
    }

    private static func hasDifferentSeason(_ name: String, targetSeason: Int) -> Bool {
        let matches = seasonTagRe.matches(in: name, range: NSRange(location: 0, length: name.utf16.count))
        for m in matches {
            if let r = Range(m.range(at: 1), in: name), let s = Int(name[r]), s != targetSeason {
                return true
            }
        }
        return false
    }

    private static func parseRdFiles(_ arr: [[String: Any]]?) -> [FileItem] {
        guard let arr = arr else { return [] }
        return arr.compactMap { obj in
            guard let id = obj["id"] as? Int, id >= 0 else { return nil }
            var name = optStr(obj, "path")
            if name.isEmpty { name = optStr(obj, "name") }
            let size = (obj["bytes"] as? NSNumber)?.int64Value ?? (obj["size"] as? NSNumber)?.int64Value ?? 0
            return FileItem(id: id, name: name, size: size)
        }
    }

    private static func parseTbFiles(_ arr: [[String: Any]]?) -> [FileItem] {
        guard let arr = arr else { return [] }
        return arr.compactMap { obj in
            guard let id = obj["id"] as? Int, id >= 0 else { return nil }
            var name = optStr(obj, "name")
            if name.isEmpty { name = optStr(obj, "short_name") }
            let size = (obj["size"] as? NSNumber)?.int64Value ?? 0
            return FileItem(id: id, name: name, size: size)
        }
    }

    // MARK: - HTTP & JSON Helpers

    private static func rdGetJson(_ url: String, key: String) async throws -> [String: Any] {
        let res = try await request(method: "GET", urlStr: url, bearer: key, timeout: 8.0)
        return try parseRdResponse(res)
    }

    private static func rdPostForm(_ url: String, key: String, formBody: String) async throws -> [String: Any] {
        let res = try await request(method: "POST", urlStr: url, bearer: key,
                                    contentType: "application/x-www-form-urlencoded; charset=UTF-8",
                                    body: Data(formBody.utf8), timeout: 8.0)
        return try parseRdResponse(res)
    }

    private static func parseRdResponse(_ res: HttpResponse) throws -> [String: Any] {
        if res.code < 200 || res.code >= 300 {
            let apiErr = optStr(parseJSONObject(res.body) ?? [:], "error")
            throw DebridError(apiErr.isEmpty ? "Real-Debrid HTTP \(res.code)" : "Real-Debrid error (\(res.code)): \(apiErr)")
        }
        if res.body.isEmpty { return [:] }
        guard let obj = parseJSONObject(res.body) else { throw DebridError("Invalid JSON from Real-Debrid") }
        return obj
    }

    private static func tbGetJson(_ url: String, key: String) async throws -> [String: Any] {
        let res = try await request(method: "GET", urlStr: url, bearer: key, timeout: 8.0)
        return try parseTbResponse(res)
    }

    private static func tbPostMultipart(_ url: String, key: String, fields: [(String, String)]) async throws -> [String: Any] {
        let boundary = "----AuraDebrid\(Int64(Date().timeIntervalSince1970 * 1000))"
        var body = Data()
        for (k, v) in fields {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(k)\"\r\n\r\n\(v)\r\n".utf8))
        }
        body.append(Data("--\(boundary)--\r\n".utf8))
        let res = try await request(method: "POST", urlStr: url, bearer: key,
                                    contentType: "multipart/form-data; boundary=\(boundary)",
                                    body: body, timeout: 8.0)
        return try parseTbResponse(res)
    }

    private static func parseTbResponse(_ res: HttpResponse) throws -> [String: Any] {
        let obj = parseJSONObject(res.body)
        if res.code < 200 || res.code >= 300 {
            let detail = extractTbError(obj)
            throw DebridError(detail.isEmpty ? "TorBox HTTP \(res.code)" : "TorBox error (\(res.code)): \(detail)")
        }
        guard let root = obj else { throw DebridError("Empty response from TorBox") }
        if let success = root["success"] as? Bool, !success {
            let detail = extractTbError(root)
            throw DebridError(detail.isEmpty ? "TorBox request failed" : detail)
        }
        return root
    }

    private static func extractTbError(_ obj: [String: Any]?) -> String {
        guard let obj = obj else { return "" }
        let d = optStr(obj, "detail")
        return d.isEmpty ? optStr(obj, "error") : d
    }

    private static func request(method: String, urlStr: String, bearer: String,
                                contentType: String? = nil, body: Data? = nil, timeout: TimeInterval) async throws -> HttpResponse {
        let isTb = urlStr.hasPrefix(tbBase + "/")
        let guardPolicy = policy(tb: isTb, key: bearer)
        do {
            try guardPolicy.start()
        } catch let b as ProviderTraffic.BlockedError {
            throw DebridError(b.reason, retryAt: b.until)
        }
        guard let url = URL(string: urlStr) else { throw DebridError("Invalid URL") }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !bearer.isEmpty {
            req.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        }
        if let body = body {
            req.httpBody = body
            if let ct = contentType { req.setValue(ct, forHTTPHeaderField: "Content-Type") }
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        let http = response as? HTTPURLResponse
        let code = http?.statusCode ?? 0
        let retryAfter = http?.value(forHTTPHeaderField: "Retry-After")
        if code == 401 || code == 429 || code == 503 {
            do {
                try guardPolicy.response(code: code, retryAfter: retryAfter, denied: false)
            } catch let b as ProviderTraffic.BlockedError {
                throw DebridError(b.reason, retryAt: b.until)
            }
        }
        if (200..<300).contains(code) && method != "GET" && urlStr.contains("/torrents/") {
            guardPolicy.invalidateLibrary()
        }
        let respBody = String(data: data, encoding: .utf8) ?? ""
        if isTb && code == 403 && respBody.lowercased().contains("api feature not available on your plan") {
            do {
                try guardPolicy.response(code: code, retryAfter: retryAfter, denied: true)
            } catch let b as ProviderTraffic.BlockedError {
                throw DebridError(b.reason, retryAt: b.until)
            }
        }
        return HttpResponse(code: code, body: respBody)
    }

    private static func parseJSONObject(_ s: String) -> [String: Any]? {
        guard !s.isEmpty, let d = s.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }

    private static func optStr(_ obj: [String: Any], _ key: String) -> String {
        guard let v = obj[key], !(v is NSNull) else { return "" }
        return String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func urlEncode(_ s: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=/?#@:")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    private static func parsePositiveInt(_ raw: String?) -> Int {
        guard let raw = raw, let v = Int(raw.trimmingCharacters(in: .whitespacesAndNewlines)) else { return 0 }
        return max(0, v)
    }
}

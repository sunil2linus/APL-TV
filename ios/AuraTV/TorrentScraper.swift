import Foundation

/// Parallel public torrent scraper emitting Stremio-compatible stream JSON for Real-Debrid and TorBox.
/// Swift port of android/app/src/main/java/com/knikt/apltv/Scraper.java.
enum TorrentScraper {
    private static let deadlineMs: Int64 = 2600
    private static let fastExitMinMs: Int64 = 600
    private static let cacheTtlMs: Int64 = 10 * 60 * 1000
    private static let emptyCacheTtlMs: Int64 = 2 * 60 * 1000
    private static let cacheMax = 64
    private static let maxHits = 15
    private static let gb: Int64 = 1024 * 1024 * 1024
    private static let tierMin: [Int64] = [60 * gb, 30 * gb, 15 * gb, 7 * gb, 3 * gb, 0]
    private static let tierCheck = 15
    private static let tierKeep = 5
    private static let tierKeepRd = 3
    private static let minMovieBytes: Int64 = 50 * 1024 * 1024
    private static let zeroHash = "0000000000000000000000000000000000000000"
    private static let ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"

    private static let holdSuite = "aura_scraper_holds"
    private static let indexSuite = "aura_scraper_indexes"
    private static let mfSecret = "{mf}"

    private static let defaultIndexes: [(name: String, url: String, bg: Bool)] = [
        ("Torrentio", "https://torrentio.strem.fun", true),
        ("TorrentsDB", "https://torrentsdb.com", false),
    ]

    private static let imdbRe = try! NSRegularExpression(pattern: "^tt\\d+$")
    private static let hex40Re = try! NSRegularExpression(pattern: "^[0-9a-f]{40}$")
    private static let res2160Re = try! NSRegularExpression(pattern: "(?i)(?<![A-Za-z0-9])(?:2160p|4k|uhd)(?![A-Za-z0-9])")
    private static let res1080Re = try! NSRegularExpression(pattern: "(?i)(?<![A-Za-z0-9])1080p(?![A-Za-z0-9])")
    private static let res720Re = try! NSRegularExpression(pattern: "(?i)(?<![A-Za-z0-9])720p(?![A-Za-z0-9])")
    private static let camRe = try! NSRegularExpression(pattern: "(?i)(?:^|[^a-z])((?:hd|hq|new|clean|pro)?[-_.]?cam(?:[-_.]?(?:rip|hd|v\\d))?|(?:hd|hq)?[-_.]?(?:ts|tc)(?:[-_.]?rip)?|hdts\\w*|hdtc\\w*|hqts\\w*|hqtc\\w*|telesync|tele(?:sync|cine|scr(?:een)?)|pre[-_.]?(?:dvd|hd)(?:rip)?|pdvd|hq[-_.]?(?:hdrip|dvdscr|s[-_.]?print|print|line)|s[-_.]?print|hall[-_.]?print|theat(?:er|re)[-_. ]?print|(?:dvd|hd|web|bd)?scr(?:eener)?|workprint|1x[-_.]?bet|melbet|linebet|mic[-_.]?dub(?:bed)?)(?:$|[^a-z])")
    private static let tsExtRe = try! NSRegularExpression(pattern: "(?i)\\.(m2)?ts(?=\\s|$)")
    private static let seRe = try! NSRegularExpression(pattern: "(?i)(?<![A-Za-z0-9])(?:S(\\d{1,2})E(\\d{1,3})(?:-?E(\\d{1,3}))?|(\\d{1,2})x(\\d{1,3}))(?![A-Za-z0-9])")
    private static let seasonOnlyRe = try! NSRegularExpression(pattern: "(?i)(?<![A-Za-z0-9])(?:S(\\d{1,2})(?!E?\\d)|Season[ ._-]*(\\d{1,2}))(?![A-Za-z0-9])")
    private static let yearRe = try! NSRegularExpression(pattern: "(?:^|[^0-9])(19\\d{2}|20\\d{2})(?:$|[^0-9])")
    private static let idxSeedsRe = try! NSRegularExpression(pattern: "(?:\u{1F464}|\u{1F465})\\s*(\\d+)")
    private static let idxSizeRe = try! NSRegularExpression(pattern: "(?i)(?:\u{1F4BE}|\u{1F4E6})\\s*([0-9]+(?:[.,][0-9]+)?)\\s*([KMGT])i?B")
    private static let idxSourceRe = try! NSRegularExpression(pattern: "(?:\u{2699}\u{FE0F}?|\u{1F517})\\s*([^\\n]+)")
    private static let idxResRe = try! NSRegularExpression(pattern: "(?i)(?<![A-Za-z0-9])(2160p|4k|uhd|1080p|720p)(?![A-Za-z0-9])")

    struct Hit: Sendable {
        let hash: String
        let title: String
        let sizeBytes: Int64
        let seeders: Int
        let source: String
    }

    struct ScrapeResult: @unchecked Sendable {
        let streams: [[String: Any]]
        let incomplete: Bool
        let retryAt: Int64
        let holdHost: String

        func statusJson() -> String {
            VodTrace.jsonString([
                "streams": streams,
                "incomplete": incomplete,
                "retryAt": retryAt,
                "holdHost": holdHost
            ])
        }

        func streamsJson() -> String {
            VodTrace.jsonString(streams)
        }
    }

    private final class ScrapeProgress: @unchecked Sendable {
        private let lock = NSLock()
        private var incomplete = false
        private var hostErr = false
        private var hard = false
        private var succeeded = 0
        private var retryAt: Int64 = 0
        private var holdHost = ""

        func ok() {
            lock.lock(); succeeded += 1; lock.unlock()
        }

        func fail(until: Int64, host: String = "") {
            lock.lock()
            incomplete = true
            if until <= 0 { hostErr = true }
            if until > 0 && (retryAt == 0 || until < retryAt) {
                retryAt = until
                if !host.isEmpty { holdHost = host }
            }
            lock.unlock()
        }

        func hardFail() {
            lock.lock()
            incomplete = true
            hard = true
            lock.unlock()
        }

        func result(_ streams: [[String: Any]]) -> ScrapeResult {
            lock.lock()
            defer { lock.unlock() }
            let effIncomplete = hard || (incomplete && succeeded == 0)
            let onlyHolds = effIncomplete && !hard && !hostErr && retryAt > 0
            return ScrapeResult(streams: streams, incomplete: effIncomplete,
                                retryAt: onlyHolds ? retryAt : 0,
                                holdHost: onlyHolds ? holdHost : "")
        }
    }

    private struct CacheEntry {
        let result: ScrapeResult
        let at: Int64
        let ttl: Int64
    }

    private static let stateLock = NSLock()
    private static var credentialGeneration: Int64 = 0
    private static var scrapeCache: [String: CacheEntry] = [:]
    private static var cacheOrder: [String] = []
    private static var indexCache: [(name: String, url: String, bg: Bool)]?
    private static var hostHolds: [String: Int64] = [:]
    private static var hostFailCycles: [String: Int] = [:]
    private static var holdsLoaded = false
    private static var mfFailedAt: Int64 = 0
    private actor ScrapeGate {
        private var available: Int
        private var waiters: [CheckedContinuation<Void, Never>] = []

        init(limit: Int) {
            self.available = limit
        }

        func acquire() async {
            if available > 0 {
                available -= 1
                return
            }
            await withCheckedContinuation { continuation in
                waiters.append(continuation)
            }
        }

        func release() {
            if !waiters.isEmpty {
                let next = waiters.removeFirst()
                next.resume()
            } else {
                available += 1
            }
        }
    }

    private static let scrapeGate = ScrapeGate(limit: 4)

    private static func withStateLock<T>(_ body: () throws -> T) rethrows -> T {
        stateLock.lock()
        defer { stateLock.unlock() }
        return try body()
    }

    static func credentialsChanged() {
        stateLock.lock()
        credentialGeneration += 1
        scrapeCache.removeAll()
        cacheOrder.removeAll()
        stateLock.unlock()
    }

    static func setIndexes(json: String) {
        guard let parsed = parseIndexes(json) else { return }
        stateLock.lock()
        indexCache = parsed
        scrapeCache.removeAll()
        cacheOrder.removeAll()
        stateLock.unlock()
        (UserDefaults(suiteName: indexSuite) ?? .standard).set(json, forKey: "list")
    }

    private static func indexes() -> [(name: String, url: String, bg: Bool)] {
        stateLock.lock()
        if let cached = indexCache {
            stateLock.unlock()
            return cached
        }
        stateLock.unlock()
        let saved = (UserDefaults(suiteName: indexSuite) ?? .standard).string(forKey: "list")
        let list = saved.flatMap { parseIndexes($0) } ?? defaultIndexes
        stateLock.lock()
        indexCache = list
        stateLock.unlock()
        return list
    }

    private static func parseIndexes(_ json: String) -> [(name: String, url: String, bg: Bool)]? {
        guard let d = json.data(using: .utf8),
              let arr = (try? JSONSerialization.jsonObject(with: d)) as? [[String: Any]] else { return nil }
        var out: [(String, String, Bool)] = []
        for o in arr {
            if out.count >= 6 { break }
            let name = ((o["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            var url = ((o["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            url = url.replacingOccurrences(of: "/manifest.json$", with: "", options: .regularExpression)
            url = url.replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
            guard !name.isEmpty, url.hasPrefix("https://") else { continue }
            let bg = (o["bg"] as? Bool) ?? true
            out.append((name, url, bg))
        }
        return out
    }

    // MARK: - Main Entry Point

    static func scrape(type: String, imdb: String, title: String, year: Int,
                       season: Int, episode: Int, background: Bool) async -> ScrapeResult {
        let progress = ScrapeProgress()
        guard DebridClient.scrapersEnabled(), DebridClient.hasAny() else {
            return progress.result([])
        }

        let cleanImdb = imdb.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        let isSeries = type.lowercased() == "series" || type.lowercased() == "tv" || (season > 0 && episode > 0)
        let validImdb = matches(imdbRe, cleanImdb)
        let hasTb = DebridClient.hasTb()
        let hasRd = DebridClient.hasRd()

        let (cacheKey, cachedResult): (String, ScrapeResult?) = withStateLock {
            let gen = credentialGeneration
            let key = "\(gen)|\(isSeries ? "s" : "m")|\(cleanImdb)|\(cleanTitle.lowercased())|\(year)|\(season)|\(episode)|\(hasTb ? 1 : 0)\(hasRd ? 1 : 0)"
            if let cached = scrapeCache[key], (nowMs() - cached.at) < cached.ttl {
                return (key, cached.result)
            }
            return (key, nil)
        }
        if let cachedResult = cachedResult {
            return cachedResult
        }

        if background && !hasRd {
            let retry = DebridClient.tbRetryAt(background: true)
            if retry > 0 {
                return ScrapeResult(streams: [], incomplete: true, retryAt: retry, holdHost: "api.torbox.app")
            }
        }

        let primaryQuery: String
        let seasonPackQuery: String
        if isSeries {
            if cleanTitle.isEmpty {
                primaryQuery = ""; seasonPackQuery = ""
            } else if season > 0 && episode > 0 {
                primaryQuery = "\(cleanTitle) S\(pad2(season))E\(pad2(episode))"
                seasonPackQuery = "\(cleanTitle) S\(pad2(season))"
            } else if season > 0 {
                primaryQuery = "\(cleanTitle) S\(pad2(season))"
                seasonPackQuery = ""
            } else {
                primaryQuery = cleanTitle
                seasonPackQuery = ""
            }
        } else {
            primaryQuery = cleanTitle.isEmpty ? "" : (cleanTitle + (year > 0 ? " \(year)" : ""))
            seasonPackQuery = ""
        }

        let startedAt = nowMs()
        let deadlineAt = startedAt + deadlineMs

        var jobs: [@Sendable () async -> [Hit]] = []
        if !primaryQuery.isEmpty {
            jobs.append {
                await scrapeKnaben(query: primaryQuery, seasonPackQuery: seasonPackQuery,
                                   cleanTitle: cleanTitle, year: year, isSeries: isSeries,
                                   season: season, episode: episode, deadlineAt: deadlineAt, progress: progress)
            }
            if !background {
                jobs.append {
                    await scrapeTpb(query: primaryQuery, seasonPackQuery: seasonPackQuery,
                                    cleanTitle: cleanTitle, year: year, isSeries: isSeries,
                                    season: season, episode: episode, deadlineAt: deadlineAt, progress: progress)
                }
            }
        }
        if isSeries && validImdb {
            jobs.append {
                await scrapeEztv(imdb: cleanImdb, season: season, episode: episode, progress: progress)
            }
        }
        if validImdb && (!isSeries || (season > 0 && episode > 0)) {
            for idx in indexes() {
                if background && !idx.bg { continue }
                let idxName = idx.name
                let idxUrl = idx.url
                jobs.append {
                    await scrapeIndex(name: idxName, base: idxUrl, imdb: cleanImdb,
                                      isSeries: isSeries, season: season, episode: episode, progress: progress)
                }
            }
        }
        guard !jobs.isEmpty else { return progress.result([]) }

        await scrapeGate.acquire()
        let result = await runScrapeJobs(
            jobs: jobs,
            cacheKey: cacheKey,
            cleanImdb: cleanImdb,
            isSeries: isSeries,
            season: season,
            episode: episode,
            hasTb: hasTb,
            hasRd: hasRd,
            background: background,
            startedAt: startedAt,
            progress: progress
        )
        await scrapeGate.release()
        return result
    }

    private static func runScrapeJobs(
        jobs: [@Sendable () async -> [Hit]],
        cacheKey: String,
        cleanImdb: String,
        isSeries: Bool,
        season: Int,
        episode: Int,
        hasTb: Bool,
        hasRd: Bool,
        background: Bool,
        startedAt: Int64,
        progress: ScrapeProgress
    ) async -> ScrapeResult {
        var deduped: [String: Hit] = [:]
        var tbChecked = Set<String>()
        var tbCachedSoFar = Set<String>()
        var earlyHit = false
        var tbFailed = false
        var completed = 0
        let total = jobs.count

        await withTaskGroup(of: [Hit]?.self) { group in
            for job in jobs {
                group.addTask { await job() }
            }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(deadlineMs) * 1_000_000)
                return nil
            }
            var finishedWorkers = 0
            while let part = await group.next() {
                if let hits = part {
                    finishedWorkers += 1
                    completed = finishedWorkers
                    mergeHits(&deduped, incoming: hits, isSeries: isSeries)
                    if background && !tbFailed {
                        do {
                            if try await hasQualifyingHit(deduped: deduped, isSeries: isSeries,
                                                          hasTb: hasTb, hasRd: hasRd,
                                                          tbChecked: &tbChecked, tbCachedSoFar: &tbCachedSoFar) {
                                earlyHit = true
                                group.cancelAll()
                                break
                            }
                        } catch let partial as ProviderTraffic.PartialError {
                            tbCachedSoFar.formUnion(partial.hits)
                            tbFailed = true
                            progress.hardFail()
                            if !hasRd { group.cancelAll(); break }
                        } catch {
                            tbFailed = true
                            progress.hardFail()
                            if !hasRd { group.cancelAll(); break }
                        }
                    }
                    let elapsed = nowMs() - startedAt
                    if finishedWorkers >= total {
                        group.cancelAll()
                        break
                    }
                    if !background && hasRd && !hasTb && elapsed >= fastExitMinMs && enoughForEarlyExit(deduped) {
                        group.cancelAll()
                        break
                    }
                } else {
                    // Deadline hit
                    group.cancelAll()
                    break
                }
            }
        }

        if completed < total && !earlyHit {
            if background { progress.fail(until: 0) } else { progress.hardFail() }
            VodTrace.log("SCRAPE", "partial imdb=\(cleanImdb) completed=\(completed)/\(total) uhd=\(countUhd(deduped.values)) ms=\(nowMs() - startedAt)")
        }

        if deduped.isEmpty && !earlyHit {
            let result = progress.result([])
            if !background && !result.incomplete {
                putCache(cacheKey, CacheEntry(result: result, at: nowMs(), ttl: emptyCacheTtlMs))
            }
            return result
        }

        let preferKnownTb = background && earlyHit && hasTb && !tbCachedSoFar.isEmpty
        var sorted = Array(deduped.values).sorted { a, b in
            let camA = isCam(a.title), camB = isCam(b.title)
            if camA != camB { return !camA }
            if preferKnownTb {
                let tbA = tbCachedSoFar.contains(a.hash), tbB = tbCachedSoFar.contains(b.hash)
                if tbA != tbB { return tbA }
            }
            let rA = resolutionRank(a.title), rB = resolutionRank(b.title)
            if rA != rB { return rA > rB }
            if a.seeders != b.seeders { return a.seeders > b.seeders }
            return a.sizeBytes > b.sizeBytes
        }

        var tiers = Array(repeating: [Hit](), count: tierMin.count)
        for h in sorted {
            let t = tierOf(h.sizeBytes)
            if tiers[t].count < tierCheck { tiers[t].append(h) }
        }
        sorted = tiers.flatMap { $0 }

        var tbCached = tbCachedSoFar
        if hasTb && !tbFailed && !(background && earlyHit) {
            let hashes = sorted.map(\.hash).filter { !tbChecked.contains($0) }
            if !hashes.isEmpty {
                do {
                    let res = try await DebridClient.checkTorBoxCached(hashes: hashes, background: background)
                    tbCached.formUnion(res)
                } catch let partial as ProviderTraffic.PartialError {
                    tbCached.formUnion(partial.hits)
                    tbFailed = true
                    if !earlyHit { progress.hardFail() }
                } catch {
                    tbFailed = true
                    if !earlyHit { progress.hardFail() }
                    VodTrace.log("SCRAPE", "tb check failed imdb=\(cleanImdb)")
                }
            }
        }

        var out: [[String: Any]] = []
        if hasTb && !tbCached.isEmpty {
            var kept = Array(repeating: 0, count: tierMin.count)
            for h in sorted {
                let t = tierOf(h.sizeBytes)
                if kept[t] >= tierKeep || !tbCached.contains(h.hash) { continue }
                out.append(buildStream(h, prefix: "[TB ⚡] ", provider: "tb", season: season, episode: episode))
                kept[t] += 1
            }
        }
        if hasRd {
            var kept = Array(repeating: 0, count: tierMin.count)
            for h in sorted {
                let t = tierOf(h.sizeBytes)
                if kept[t] >= tierKeepRd { continue }
                out.append(buildStream(h, prefix: "[RD] ", provider: "rd", season: season, episode: episode))
                kept[t] += 1
            }
        }

        if earlyHit {
            VodTrace.log("SCRAPE", "done imdb=\(cleanImdb) bg=\(background) early=true hits=\(deduped.count) out=\(out.count) ms=\(nowMs() - startedAt)")
            return ScrapeResult(streams: out, incomplete: false, retryAt: 0, holdHost: "")
        }
        if background && tbFailed && !hasRd {
            let retry = DebridClient.tbRetryAt(background: true)
            if retry > 0 {
                return ScrapeResult(streams: out, incomplete: true, retryAt: retry, holdHost: "api.torbox.app")
            }
        }
        let result = progress.result(out)
        VodTrace.log("SCRAPE", "done imdb=\(cleanImdb) bg=\(background) early=false hits=\(deduped.count) out=\(out.count) incomplete=\(result.incomplete) ms=\(nowMs() - startedAt)")
        if !background && (!out.isEmpty || !result.incomplete) {
            let ttl = result.incomplete ? 60_000 : (!out.isEmpty ? cacheTtlMs : emptyCacheTtlMs)
            putCache(cacheKey, CacheEntry(result: result, at: nowMs(), ttl: ttl))
        }
        return result
    }

    private static func putCache(_ key: String, _ entry: CacheEntry) {
        stateLock.lock()
        if scrapeCache[key] == nil { cacheOrder.append(key) }
        scrapeCache[key] = entry
        while cacheOrder.count > cacheMax {
            let old = cacheOrder.removeFirst()
            scrapeCache.removeValue(forKey: old)
        }
        stateLock.unlock()
    }

    // MARK: - Sources

    private static func scrapeKnaben(query: String, seasonPackQuery: String, cleanTitle: String, year: Int,
                                     isSeries: Bool, season: Int, episode: Int, deadlineAt: Int64,
                                     progress: ScrapeProgress) async -> [Hit] {
        var hits: [Hit] = []
        await queryKnabenOnce(query: query, cleanTitle: cleanTitle, year: year, isSeries: isSeries,
                              season: season, episode: episode, out: &hits, progress: progress)
        if !seasonPackQuery.isEmpty && nowMs() < deadlineAt - 2000 && !Task.isCancelled {
            await queryKnabenOnce(query: seasonPackQuery, cleanTitle: cleanTitle, year: year, isSeries: true,
                                  season: season, episode: episode, out: &hits, progress: progress)
        }
        return hits
    }

    private static func queryKnabenOnce(query: String, cleanTitle: String, year: Int, isSeries: Bool,
                                        season: Int, episode: Int, out: inout [Hit], progress: ScrapeProgress) async {
        let reqBody: [String: Any] = [
            "search_type": "100%", "search_field": "title", "query": query,
            "order_by": "seeders", "order_direction": "desc", "from": 0, "size": 40,
            "hide_unsafe": true, "hide_xxx": true
        ]
        guard let payload = try? JSONSerialization.data(withJSONObject: reqBody),
              let body = await httpPostJson("https://api.knaben.org/v1", body: payload, progress: progress),
              let data = body.data(using: .utf8),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let arr = root["hits"] as? [[String: Any]] else { return }
        for obj in arr {
            let hash = (obj["hash"] as? String) ?? ""
            let name = (obj["title"] as? String) ?? ""
            if isSeries ? !isAcceptableSeriesHit(name, season: season, episode: episode)
                        : !isAcceptableMovieHit(name, expectedTitle: cleanTitle, expectedYear: year) {
                continue
            }
            let size = parseInt64(obj["bytes"])
            let seeders = parseInt(obj["seeders"])
            let tracker = ((obj["tracker"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            out.append(Hit(hash: hash, title: name, sizeBytes: size, seeders: seeders, source: tracker.isEmpty ? "Knaben" : tracker))
        }
    }

    private static func scrapeTpb(query: String, seasonPackQuery: String, cleanTitle: String, year: Int,
                                  isSeries: Bool, season: Int, episode: Int, deadlineAt: Int64,
                                  progress: ScrapeProgress) async -> [Hit] {
        var hits: [Hit] = []
        await queryTpbOnce(query: query, cleanTitle: cleanTitle, year: year, isSeries: isSeries,
                           season: season, episode: episode, out: &hits, progress: progress)
        if !seasonPackQuery.isEmpty && nowMs() < deadlineAt - 2000 && !Task.isCancelled {
            await queryTpbOnce(query: seasonPackQuery, cleanTitle: cleanTitle, year: year, isSeries: true,
                               season: season, episode: episode, out: &hits, progress: progress)
        }
        return hits
    }

    private static func queryTpbOnce(query: String, cleanTitle: String, year: Int, isSeries: Bool,
                                     season: Int, episode: Int, out: inout [Hit], progress: ScrapeProgress) async {
        let url = "https://apibay.org/q.php?q=\(urlEncode(query))&cat=200"
        guard let body = await httpGet(url, progress: progress),
              let data = body.data(using: .utf8),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return }
        for obj in arr {
            let hash = ((obj["info_hash"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if hash == zeroHash { continue }
            let name = (obj["name"] as? String) ?? ""
            if isSeries ? !isAcceptableSeriesHit(name, season: season, episode: episode)
                        : !isAcceptableMovieHit(name, expectedTitle: cleanTitle, expectedYear: year) {
                continue
            }
            out.append(Hit(hash: hash, title: name, sizeBytes: parseInt64(obj["size"]), seeders: parseInt(obj["seeders"]), source: "TPB"))
        }
    }

    private static func scrapeEztv(imdb: String, season: Int, episode: Int, progress: ScrapeProgress) async -> [Hit] {
        var numeric = String(imdb.dropFirst(2)).replacingOccurrences(of: "^0+", with: "", options: .regularExpression)
        if numeric.isEmpty { numeric = "0" }
        let url = "https://eztvx.to/api/get-torrents?imdb_id=\(urlEncode(numeric))&limit=60"
        guard let body = await httpGet(url, progress: progress),
              let data = body.data(using: .utf8),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let arr = root["torrents"] as? [[String: Any]] else { return [] }
        var hits: [Hit] = []
        for obj in arr {
            let hash = (obj["hash"] as? String) ?? ""
            var name = (obj["filename"] as? String) ?? ""
            if name.isEmpty { name = (obj["title"] as? String) ?? "" }
            let s = parseInt(obj["season"])
            let e = parseInt(obj["episode"])
            if season > 0 {
                if s > 0 && s != season { continue }
                if episode > 0 {
                    if e > 0 && e != episode { continue }
                    if (s <= 0 || e <= 0) && !isAcceptableSeriesHit(name, season: season, episode: episode) { continue }
                } else if s <= 0 && !isAcceptableSeriesHit(name, season: season, episode: 0) {
                    continue
                }
            }
            hits.append(Hit(hash: hash, title: name, sizeBytes: parseInt64(obj["size_bytes"]), seeders: parseInt(obj["seeds"]), source: "EZTV"))
        }
        return hits
    }

    private static func mediaFusionSecret(_ base: String) async -> String {
        guard let range = base.range(of: mfSecret) else { return "" }
        let origin = String(base[..<range.lowerBound]).replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        let key = "mf|\(origin)"
        let store = UserDefaults(suiteName: indexSuite) ?? .standard
        if let saved = store.string(forKey: key), !saved.isEmpty { return saved }
        let tooSoon = withStateLock { (nowMs() - mfFailedAt) < 30 * 60 * 1000 }
        if tooSoon { return "" }
        guard let body = await httpPostJson("\(origin)/encrypt-user-data", body: Data("{}".utf8), progress: ScrapeProgress()),
              let d = body.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let secret = (obj["encrypted_str"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !secret.isEmpty else {
            withStateLock { mfFailedAt = nowMs() }
            return ""
        }
        store.set(secret, forKey: key)
        return secret
    }

    private static func scrapeIndex(name: String, base: String, imdb: String,
                                    isSeries: Bool, season: Int, episode: Int,
                                    progress: ScrapeProgress) async -> [Hit] {
        var resolvedBase = base
        if resolvedBase.contains(mfSecret) {
            let secret = await mediaFusionSecret(resolvedBase)
            guard !secret.isEmpty else { return [] }
            resolvedBase = resolvedBase.replacingOccurrences(of: mfSecret, with: secret)
        }
        let id = isSeries ? "\(imdb):\(season):\(episode)" : imdb
        let url = "\(resolvedBase)/stream/\(isSeries ? "series" : "movie")/\(id).json"
        guard let body = await httpGet(url, progress: progress),
              let data = body.data(using: .utf8),
              let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let arr = root["streams"] as? [[String: Any]] else { return [] }
        var hits: [Hit] = []
        for st in arr {
            let hash = ((st["infoHash"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard matches(hex40Re, hash) else { continue }
            var text = (st["title"] as? String) ?? ""
            if text.isEmpty { text = (st["description"] as? String) ?? "" }
            let label = (st["name"] as? String) ?? ""
            let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
            let hints = st["behaviorHints"] as? [String: Any]
            let file = ((hints?["filename"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            var torrent = indexTorrentName(lines)
            if torrent.isEmpty { torrent = file }
            if torrent.isEmpty { continue }
            if resolutionRank(torrent) == 0, let rm = firstGroup(idxResRe, in: "\(file) \(label)", group: 1) {
                torrent += " \(rm)"
            }
            let seeders = firstGroup(idxSeedsRe, in: text, group: 1).flatMap { Int($0) } ?? 0
            let size = parseIndexSize(text)
            let tracker = firstGroup(idxSourceRe, in: text, group: 1)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            hits.append(Hit(hash: hash, title: torrent, sizeBytes: size, seeders: seeders,
                            source: tracker.isEmpty ? name : "\(name)/\(tracker)"))
        }
        return hits
    }

    private static func indexTorrentName(_ lines: [String]) -> String {
        for raw in lines {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.hasPrefix("\u{1F4C2}") || line.hasPrefix("\u{1F4C1}") {
                var name = String(line.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
                if let r = name.range(of: "\u{2508}\u{27A4}") {
                    name = String(name[r.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if !name.isEmpty { return name }
            }
        }
        guard let first = lines.first?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty,
              let ch = first.unicodeScalars.first else { return "" }
        if ch.value >= 0x2600 && ch.value <= 0x27BF || ch.value >= 0x1F000 { return "" }
        return first
    }

    private static func parseIndexSize(_ text: String) -> Int64 {
        guard let m = idxSizeRe.firstMatch(in: text, range: NSRange(location: 0, length: text.utf16.count)),
              let r1 = Range(m.range(at: 1), in: text),
              let r2 = Range(m.range(at: 2), in: text),
              let val = Double(text[r1].replacingOccurrences(of: ",", with: ".")) else { return 0 }
        let unit = text[r2].uppercased()
        let mul: Double = unit == "T" ? 1099511627776.0 : unit == "G" ? 1073741824.0 : unit == "M" ? 1048576.0 : 1024.0
        return Int64(val * mul)
    }

    // MARK: - Helpers

    private static func mergeHits(_ deduped: inout [String: Hit], incoming: [Hit], isSeries: Bool) {
        for h in incoming {
            let normHash = h.hash.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !normHash.isEmpty, normHash != zeroHash, matches(hex40Re, normHash) else { continue }
            let normTitle = h.title.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !normTitle.isEmpty else { continue }
            if !isSeries && h.sizeBytes > 0 && h.sizeBytes < minMovieBytes { continue }
            let size = max(0, h.sizeBytes)
            let seeders = max(0, h.seeders)
            let src = h.source.trimmingCharacters(in: .whitespacesAndNewlines)
            let source = src.isEmpty ? "Torrent" : src
            if let existing = deduped[normHash] {
                let bestSize = max(existing.sizeBytes, size)
                let bestSeeders = max(existing.seeders, seeders)
                let q = resolutionRank(normTitle) - resolutionRank(existing.title)
                let preferNew = q > 0 || (q == 0 && (seeders > existing.seeders || (seeders == existing.seeders && size > existing.sizeBytes)))
                deduped[normHash] = Hit(hash: normHash,
                                        title: preferNew ? normTitle : existing.title,
                                        sizeBytes: bestSize,
                                        seeders: bestSeeders,
                                        source: preferNew ? source : existing.source)
            } else {
                deduped[normHash] = Hit(hash: normHash, title: normTitle, sizeBytes: size, seeders: seeders, source: source)
            }
        }
    }

    private static func hasQualifyingHit(deduped: [String: Hit], isSeries: Bool, hasTb: Bool, hasRd: Bool,
                                         tbChecked: inout Set<String>, tbCachedSoFar: inout Set<String>) async throws -> Bool {
        var fresh: [String] = []
        var any = false
        for h in deduped.values {
            guard !isCam(h.title) && resolutionRank(h.title) >= (isSeries ? 1 : 2) else { continue }
            any = true
            if tbCachedSoFar.contains(h.hash) { return true }
            if !tbChecked.contains(h.hash) && fresh.count < maxHits { fresh.append(h.hash) }
        }
        if !any { return false }
        if hasRd { return true }
        if !hasTb || fresh.isEmpty { return false }
        let res = try await DebridClient.checkTorBoxCached(hashes: fresh, background: true)
        tbChecked.formUnion(fresh)
        tbCachedSoFar.formUnion(res)
        return !res.isEmpty
    }

    private static func buildStream(_ hit: Hit, prefix: String, provider: String, season: Int, episode: Int) -> [String: Any] {
        var titleText = "\(hit.title)\n\u{1F4BE} \(formatSize(hit.sizeBytes))"
        if hit.seeders > 0 { titleText += " · \u{1F464} \(hit.seeders)" }
        return [
            "name": prefix + hit.source,
            "title": titleText,
            "url": "debrid://\(provider)/\(hit.hash)?s=\(season)&e=\(episode)",
            "behaviorHints": ["filename": hit.title]
        ]
    }

    private static func enoughForEarlyExit(_ hits: [String: Hit]) -> Bool {
        hits.count >= 2 && countUhd(hits.values) > 0
    }

    private static func countUhd<C: Collection>(_ hits: C) -> Int where C.Element == Hit {
        hits.filter { resolutionRank($0.title) >= 3 && !isCam($0.title) }.count
    }

    private static func tierOf(_ sizeBytes: Int64) -> Int {
        for (i, minB) in tierMin.enumerated() where sizeBytes >= minB { return i }
        return tierMin.count - 1
    }

    private static func isCam(_ title: String) -> Bool {
        let stripped = tsExtRe.stringByReplacingMatches(in: title, range: NSRange(location: 0, length: title.utf16.count), withTemplate: " ")
        return matches(camRe, stripped)
    }

    private static func resolutionRank(_ title: String) -> Int {
        if matches(res2160Re, title) { return 3 }
        if matches(res1080Re, title) { return 2 }
        if matches(res720Re, title) { return 1 }
        return 0
    }

    private static func isAcceptableMovieHit(_ name: String, expectedTitle: String, expectedYear: Int) -> Bool {
        guard !name.isEmpty, !matches(seRe, name), !matches(seasonOnlyRe, name) else { return false }
        if expectedYear > 0 {
            let ym = yearRe.matches(in: name, range: NSRange(location: 0, length: name.utf16.count))
            var saw = false, matched = false
            for m in ym {
                if let r = Range(m.range(at: 1), in: name), let y = Int(name[r]), y >= 1920 && y <= 2035 {
                    saw = true
                    if abs(y - expectedYear) <= 1 { matched = true; break }
                }
            }
            if saw && !matched { return false }
        }
        guard !expectedTitle.isEmpty else { return true }
        let normName = " " + name.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces) + " "
        let rawTokens = expectedTitle.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: " ", options: .regularExpression).split(separator: " ").map(String.init)
        var tokens = rawTokens.filter { $0.count >= 3 }
        if tokens.isEmpty { tokens = rawTokens.filter { !$0.isEmpty } }
        guard !tokens.isEmpty else { return true }
        let hits = tokens.filter { normName.contains(" \($0) ") }.count
        let needed = tokens.count <= 2 ? tokens.count : Int(ceil(Double(tokens.count) * 0.75))
        return hits >= needed
    }

    private static func isAcceptableSeriesHit(_ title: String, season: Int, episode: Int) -> Bool {
        guard season > 0, !title.isEmpty else { return true }
        let seMatches = seRe.matches(in: title, range: NSRange(location: 0, length: title.utf16.count))
        if !seMatches.isEmpty {
            for m in seMatches {
                let s: Int, eStart: Int, eEnd: Int
                if let r1 = Range(m.range(at: 1), in: title), let r2 = Range(m.range(at: 2), in: title) {
                    s = Int(title[r1]) ?? 0
                    eStart = Int(title[r2]) ?? 0
                    eEnd = Range(m.range(at: 3), in: title).flatMap { Int(title[$0]) } ?? eStart
                } else if let r4 = Range(m.range(at: 4), in: title), let r5 = Range(m.range(at: 5), in: title) {
                    s = Int(title[r4]) ?? 0
                    eStart = Int(title[r5]) ?? 0
                    eEnd = eStart
                } else { continue }
                if s == season && (episode <= 0 || (episode >= eStart && episode <= max(eStart, eEnd))) { return true }
            }
            return false
        }
        let sMatches = seasonOnlyRe.matches(in: title, range: NSRange(location: 0, length: title.utf16.count))
        if !sMatches.isEmpty {
            for m in sMatches {
                let g = Range(m.range(at: 1), in: title).map { String(title[$0]) }
                    ?? Range(m.range(at: 2), in: title).map { String(title[$0]) } ?? ""
                if (Int(g) ?? 0) == season { return true }
            }
            return false
        }
        return true
    }

    // MARK: - Host Cooldowns & HTTP

    private static func ensureHoldsLoadedLocked() {
        if holdsLoaded { return }
        holdsLoaded = true
        let now = nowMs()
        let dict = (UserDefaults(suiteName: holdSuite) ?? .standard).dictionaryRepresentation()
        for (k, v) in dict {
            if let num = v as? NSNumber, num.int64Value > now, k.contains(".") {
                hostHolds[k] = num.int64Value
            }
        }
    }

    private static func hostHeldUntil(_ urlStr: String) -> Int64 {
        guard let h = URL(string: urlStr)?.host?.lowercased(), !h.isEmpty else { return 0 }
        stateLock.lock()
        defer { stateLock.unlock() }
        ensureHoldsLoadedLocked()
        guard let until = hostHolds[h] else { return 0 }
        if until <= nowMs() { hostHolds.removeValue(forKey: h); return 0 }
        return until
    }

    private static func noteHostOk(_ urlStr: String) {
        guard let h = URL(string: urlStr)?.host?.lowercased(), !h.isEmpty else { return }
        stateLock.lock(); hostFailCycles.removeValue(forKey: h); stateLock.unlock()
    }

    private static func noteHostCooldown(_ urlStr: String, code: Int, retryAfter: String?) -> Int64 {
        guard let h = URL(string: urlStr)?.host?.lowercased(), !h.isEmpty else { return 0 }
        let now = nowMs()
        var until: Int64 = 0
        let ra = (retryAfter ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !ra.isEmpty {
            if let secs = Int64(ra), ra.allSatisfy({ $0.isNumber }) {
                until = now + secs * 1000
            } else {
                let fmt = DateFormatter()
                fmt.locale = Locale(identifier: "en_US_POSIX")
                fmt.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
                if let d = fmt.date(from: ra) { until = Int64(d.timeIntervalSince1970 * 1000) }
            }
        }
        stateLock.lock()
        ensureHoldsLoadedLocked()
        let cyc = (hostFailCycles[h] ?? 0) + 1
        hostFailCycles[h] = cyc
        let backoffMs: Int64 = cyc <= 1 ? 180_000 : (cyc == 2 ? 900_000 : 3_600_000)
        let minMs: Int64 = until > now ? 30_000 : (code == 503 ? 60_000 : backoffMs)
        var target = until > now ? max(until, now + minMs) : (now + minMs)
        if let prev = hostHolds[h], prev > target { target = prev }
        hostHolds[h] = target
        stateLock.unlock()
        (UserDefaults(suiteName: holdSuite) ?? .standard).set(target, forKey: h)
        return target
    }

    private static func httpGet(_ urlStr: String, progress: ScrapeProgress) async -> String? {
        let held = hostHeldUntil(urlStr)
        if held > 0 {
            progress.fail(until: held, host: URL(string: urlStr)?.host?.lowercased() ?? "")
            return nil
        }
        guard let url = URL(string: urlStr) else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 2.5)
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            return acceptResponse(urlStr, resp: resp as? HTTPURLResponse, data: data, progress: progress)
        } catch {
            if !Task.isCancelled { progress.fail(until: 0) }
            return nil
        }
    }

    private static func httpPostJson(_ urlStr: String, body: Data, progress: ScrapeProgress) async -> String? {
        let held = hostHeldUntil(urlStr)
        if held > 0 {
            progress.fail(until: held, host: URL(string: urlStr)?.host?.lowercased() ?? "")
            return nil
        }
        guard let url = URL(string: urlStr) else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 2.5)
        req.httpMethod = "POST"
        req.httpBody = body
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            return acceptResponse(urlStr, resp: resp as? HTTPURLResponse, data: data, progress: progress)
        } catch {
            if !Task.isCancelled { progress.fail(until: 0) }
            return nil
        }
    }

    private static func acceptResponse(_ urlStr: String, resp: HTTPURLResponse?, data: Data, progress: ScrapeProgress) -> String? {
        let code = resp?.statusCode ?? 0
        if code == 429 || code == 503 {
            let until = noteHostCooldown(urlStr, code: code, retryAfter: resp?.value(forHTTPHeaderField: "Retry-After"))
            progress.fail(until: until, host: URL(string: urlStr)?.host?.lowercased() ?? "")
            return nil
        }
        if code == 401 || code == 403 || code == 408 || code >= 500 {
            progress.fail(until: 0)
            return nil
        }
        guard (200..<300).contains(code) else { return nil }
        noteHostOk(urlStr)
        progress.ok()
        if data.count > 8 * 1024 * 1024 { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(location: 0, length: s.utf16.count)) != nil
    }

    private static func firstGroup(_ re: NSRegularExpression, in s: String, group: Int) -> String? {
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: s.utf16.count)),
              let r = Range(m.range(at: group), in: s) else { return nil }
        return String(s[r])
    }

    private static func parseInt64(_ v: Any?) -> Int64 {
        if let n = v as? NSNumber { return n.int64Value }
        if let s = v as? String { return Int64(s.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0 }
        return 0
    }

    private static func parseInt(_ v: Any?) -> Int {
        if let n = v as? NSNumber { return n.intValue }
        if let s = v as? String { return Int(s.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0 }
        return 0
    }

    private static func pad2(_ n: Int) -> String { n >= 0 && n < 10 ? "0\(n)" : "\(n)" }
    private static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000.0) }

    private static func urlEncode(_ s: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=/?#@:")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    private static func formatSize(_ bytes: Int64) -> String {
        guard bytes > 0 else { return "0 B" }
        let units = ["B", "KB", "MB", "GB", "TB"]
        var val = Double(bytes)
        var idx = 0
        while val >= 1024.0 && idx < units.count - 1 { val /= 1024.0; idx += 1 }
        return idx == 0 ? "\(bytes) B" : (idx <= 2 ? String(format: "%.1f %@", val, units[idx]) : String(format: "%.2f %@", val, units[idx]))
    }
}

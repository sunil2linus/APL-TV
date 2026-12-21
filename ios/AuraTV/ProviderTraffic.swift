import Foundation

/// Per-provider/account traffic pacing, cooldowns, answer caching, and in-flight deduplication.
/// Swift port of android/app/src/main/java/com/knikt/apltv/ProviderTraffic.java.
final class ProviderTraffic: @unchecked Sendable {
    static let batchSize = 45
    private static let backgroundPerMinute = 72
    private static let maxAnswers = 4096
    private static let hitTtlMs: Int64 = 180_000
    private static let missTtlMs: Int64 = 30_000
    private static let libraryTtlMs: Int64 = 5_000

    struct BlockedError: LocalizedError {
        let reason: String
        let until: Int64
        var errorDescription: String? { reason }
    }

    struct PartialError: LocalizedError {
        let hits: Set<String>
        let cause: Error
        var errorDescription: String? { "Incomplete availability check" }
    }

    private struct Answer {
        let hit: Bool
        let until: Int64
    }

    private let provider: String
    private let clock: () -> Int64
    private let lock = NSLock()
    private var starts: [Int64] = []
    private var answers: [String: Answer] = [:]
    private var answerOrder: [String] = []
    private var checking: [String: Task<Set<String>, Error>] = [:]
    private var readingTask: Task<String, Error>?
    private var libraryUntil: Int64 = 0
    private var libraryValue: String?
    private var hold: Int64 = 0
    private var holdReason: String = ""

    private var requests = 0
    private var savedHashes = 0
    private var joined = 0
    private var skipped = 0
    private var limited = 0
    private var libraryHits = 0

    init(name: String, clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000.0) }) {
        self.provider = name
        self.clock = clock
    }

    func retryAt(background: Bool) -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        return retryAtLocked(background: background)
    }

    private func retryAtLocked(background: Bool) -> Int64 {
        let now = clock()
        while let first = starts.first, first <= now - 60_000 {
            starts.removeFirst()
        }
        let budget: Int64 = (background && starts.count >= Self.backgroundPerMinute)
            ? ((starts.first ?? now) + 60_000) : 0
        return max(hold > now ? hold : 0, budget)
    }

    private func allowLocked(background: Bool) throws {
        let until = retryAtLocked(background: background)
        if until > 0 {
            skipped += 1
            let now = clock()
            throw BlockedError(reason: hold > now ? holdReason : "\(provider) background checks paused", until: until)
        }
        if background { starts.append(clock()) }
    }

    func start() throws {
        lock.lock()
        defer { lock.unlock() }
        try allowLocked(background: false)
        requests += 1
    }

    func response(code: Int, retryAfter: String?, denied: Bool) throws {
        if code != 401 && code != 429 && code != 503 && !denied { return }
        lock.lock()
        defer { lock.unlock() }
        let now = clock()
        var until: Int64 = 0
        let delay = (retryAfter ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !delay.isEmpty {
            if let secs = Int64(delay), delay.allSatisfy({ $0.isNumber }) {
                until = now + secs * 1000
            } else {
                let fmt = DateFormatter()
                fmt.locale = Locale(identifier: "en_US_POSIX")
                fmt.timeZone = TimeZone(secondsFromGMT: 0)
                fmt.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
                if let d = fmt.date(from: delay) {
                    until = Int64(d.timeIntervalSince1970 * 1000.0)
                }
            }
        }
        if until <= now { until = now + 60_000 }
        if until >= hold {
            hold = until
            holdReason = denied ? "TorBox API access denied by plan" : "\(provider) API cooling down"
        }
        limited += 1
        throw BlockedError(reason: holdReason, until: hold)
    }

    func invalidateLibrary() {
        lock.lock()
        defer { lock.unlock() }
        libraryValue = nil
        libraryUntil = 0
        readingTask = nil
    }

    private func withLock<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    func library(_ read: @escaping () async throws -> String) async throws -> String {
        let existingResult: String?
        let task: Task<String, Error>
        switch withLock({ () -> (String?, Task<String, Error>?) in
            if let cached = libraryValue, clock() < libraryUntil {
                libraryHits += 1
                return (cached, nil)
            }
            if let existing = readingTask {
                joined += 1
                return (nil, existing)
            }
            let newTask = Task<String, Error> {
                do {
                    let val = try await read()
                    self.withLock {
                        if val.count <= 524_288 {
                            self.libraryValue = val
                            self.libraryUntil = self.clock() + Self.libraryTtlMs
                        }
                        self.readingTask = nil
                    }
                    return val
                } catch {
                    self.withLock {
                        self.readingTask = nil
                    }
                    throw error
                }
            }
            readingTask = newTask
            return (nil, newTask)
        }) {
        case (let cached?, _):
            existingResult = cached
            return existingResult!
        case (_, let t?):
            task = t
        default:
            fatalError("Unreachable library state")
        }
        return try await task.value
    }

    func cached(unique: [String], background: Bool, check: @escaping ([String]) async throws -> Set<String>) async throws -> Set<String> {
        var out = Set<String>()
        var waiting: [(Task<Set<String>, Error>, [String])] = []
        var i = 0

        do {
            while i < unique.count {
                let nextStep: ([String], Task<Set<String>, Error>)? = try withLock {
                    var batch: [String] = []
                    let now = clock()
                    while i < unique.count && batch.count < Self.batchSize {
                        let h = unique[i]
                        i += 1
                        if let ans = answers[h], ans.until > now, (ans.hit || background) {
                            savedHashes += 1
                            if ans.hit { out.insert(h) }
                        } else if let inflight = checking[h] {
                            joined += 1
                            if let idx = waiting.firstIndex(where: { $0.0 == inflight }) {
                                waiting[idx].1.append(h)
                            } else {
                                waiting.append((inflight, [h]))
                            }
                        } else {
                            batch.append(h)
                        }
                    }
                    if batch.isEmpty { return nil }
                    try allowLocked(background: background)
                    let batchCopy = batch
                    let task = Task<Set<String>, Error> {
                        defer {
                            self.withLock {
                                for h in batchCopy { self.checking.removeValue(forKey: h) }
                            }
                        }
                        let hits = try await check(batchCopy)
                        self.withLock {
                            let ts = self.clock()
                            for h in batchCopy {
                                let isHit = hits.contains(h)
                                self.putAnswerLocked(h, Answer(hit: isHit, until: ts + (isHit ? Self.hitTtlMs : Self.missTtlMs)))
                            }
                        }
                        return hits
                    }
                    for h in batchCopy { checking[h] = task }
                    return (batchCopy, task)
                }
                guard let (batchCopy, task) = nextStep else { continue }
                let hits = try await task.value
                for h in batchCopy where hits.contains(h) {
                    out.insert(h)
                }
            }

            for (task, wanted) in waiting {
                let hits = try await task.value
                for h in wanted where hits.contains(h) {
                    out.insert(h)
                }
            }
            return out
        } catch {
            if !out.isEmpty {
                throw PartialError(hits: out, cause: error)
            }
            throw error
        }
    }

    private func putAnswerLocked(_ hash: String, _ ans: Answer) {
        if answers[hash] == nil {
            answerOrder.append(hash)
        }
        answers[hash] = ans
        while answerOrder.count > Self.maxAnswers {
            let old = answerOrder.removeFirst()
            answers.removeValue(forKey: old)
        }
    }

    func stats() -> String {
        lock.lock()
        defer { lock.unlock() }
        let holdMs = max(0, hold - clock())
        return "\(provider) attempts=\(requests) reusedHashes=\(savedHashes) shared=\(joined) libraryHits=\(libraryHits) limited=\(limited) skipped=\(skipped) holdMs=\(holdMs)"
    }
}

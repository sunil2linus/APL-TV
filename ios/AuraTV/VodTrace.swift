import Foundation
import AVFoundation
import UIKit

/// Persistent ring-buffered diagnostic logger (Documents/vod-trace.log, 512 KB cap -> 300 KB kept).
/// Mirrors android/app/src/main/java/com/knikt/apltv/VodTrace.java with full URL/token redaction.
enum VodTrace {
    private static let fileName = "vod-trace.log"
    private static let maxBytes = 512 * 1024
    private static let keepBytes = 300 * 1024
    private static let queue = DispatchQueue(label: "com.sunil2linus.auratv.vodtrace", qos: .utility)

    private static let tsFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        return f
    }()

    private static let urlRe = try? NSRegularExpression(pattern: "(?i)(https?|rtsp|rtmp|mms|magnet)://\\S+")
    private static let magnetRe = try? NSRegularExpression(pattern: "(?i)magnet:\\?\\S+")
    private static let secretRe = try? NSRegularExpression(pattern: "(?i)(token|apikey|api_key|authkey|pass|password|auth|key|username|user)=[^&\\s\"']+")
    private static let pathRe = try? NSRegularExpression(pattern: "(?i)/(live|movie|series|timeshift)/[^/\\s\"']+/[^/\\s\"']+/")

    private static func logURL() -> URL? {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?.appendingPathComponent(fileName)
    }

    static func sanitize(_ s: String?) -> String {
        guard let s = s, !s.isEmpty else { return "" }
        var out = s.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ").trimmingCharacters(in: .whitespaces)
        let r = { (t: String) in NSRange(location: 0, length: t.utf16.count) }
        if let re = urlRe { out = re.stringByReplacingMatches(in: out, range: r(out), withTemplate: "<url>") }
        if let re = magnetRe { out = re.stringByReplacingMatches(in: out, range: r(out), withTemplate: "<magnet>") }
        if let re = secretRe { out = re.stringByReplacingMatches(in: out, range: r(out), withTemplate: "$1=<redacted>") }
        if let re = pathRe { out = re.stringByReplacingMatches(in: out, range: r(out), withTemplate: "/$1/<redacted>/<redacted>/") }
        return out
    }

    private static func sanitizeMultiline(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { sanitize(String($0)) }
            .joined(separator: "\n")
    }

    static func log(_ tag: String, _ msg: String) {
        let cleanTag = tag.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        let cleanMsg = sanitize(msg)
        let line = "\(tsFmt.string(from: Date())) | \(cleanTag.isEmpty ? "LOG" : cleanTag) | \(cleanMsg)\n"
        queue.async {
            guard let url = logURL(), let data = line.data(using: .utf8) else { return }
            let fm = FileManager.default
            if fm.fileExists(atPath: url.path),
               let attrs = try? fm.attributesOfItem(atPath: url.path),
               let size = attrs[.size] as? Int, size > maxBytes {
                trim(url)
            }
            if fm.fileExists(atPath: url.path), let fh = try? FileHandle(forWritingTo: url) {
                defer { try? fh.close() }
                fh.seekToEndOfFile()
                fh.write(data)
            } else {
                try? data.write(to: url, options: .atomic)
            }
        }
    }

    static func clear() {
        queue.async {
            if let url = logURL() {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    private static func trim(_ url: URL) {
        guard let all = try? Data(contentsOf: url), all.count > keepBytes else { return }
        var start = all.count - keepBytes
        while start < all.count && all[start] != 0x0a { start += 1 }
        if start < all.count { start += 1 }
        try? all.subdata(in: start..<all.count).write(to: url, options: .atomic)
    }

    static func hardwareModel() -> String {
        var sysinfo = utsname()
        uname(&sysinfo)
        let mirror = Mirror(reflecting: sysinfo.machine)
        let id = mirror.children.reduce("") { acc, el in
            guard let v = el.value as? Int8, v != 0 else { return acc }
            return acc + String(UnicodeScalar(UInt8(v)))
        }
        return id.isEmpty ? UIDevice.current.model : id
    }

    static func fullAppVersion() -> String {
        if let v = Bundle.main.object(forInfoDictionaryKey: "AuraFullVersion") as? String, !v.isEmpty {
            return v
        }
        let s = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.5.0"
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        return "\(s).\(b)"
    }

    static func buildSystemSnapshot() -> String {
        var sb = ""
        let bundleId = Bundle.main.bundleIdentifier ?? "com.sunil2linus.auratv"
        sb += "App: \(bundleId) v\(fullAppVersion())\n"
        sb += "Device: Apple \(hardwareModel()) (\(UIDevice.current.model))\n"
        sb += "iOS: \(UIDevice.current.systemVersion) (arm64)\n"
        sb += DebridClient.trafficStats()
        let memMB = ProcessInfo.processInfo.physicalMemory >> 20
        sb += "Memory: total=\(memMB) MB\n"

        let screen = UIScreen.main
        let native = screen.nativeBounds
        let maxFps = screen.maximumFramesPerSecond
        if #available(iOS 16.0, *) {
            sb += "Display: \(Int(native.width))x\(Int(native.height)) @ \(maxFps) Hz potentialEDR=\(String(format: "%.2f", screen.potentialEDRHeadroom))\n"
        } else {
            sb += "Display: \(Int(native.width))x\(Int(native.height)) @ \(maxFps) Hz\n"
        }

        let session = AVAudioSession.sharedInstance()
        let outs = session.currentRoute.outputs.map { "\($0.portType.rawValue)(\($0.portName))" }.joined(separator: ", ")
        sb += "Audio Route: [\(outs)] maxCh=\(session.maximumOutputNumberOfChannels) sr=\(Int(session.sampleRate))Hz\n"
        sb += "Player Engine: KSPlayer (KSMEPlayer / FFmpeg + VideoToolbox)\n"
        return sb
    }

    static func buildDiagReport(metaJson: String?) -> Data {
        queue.sync {}
        let iso = ISO8601DateFormatter()
        let localFmt = DateFormatter()
        localFmt.dateFormat = "yyyy-MM-dd HH:mm:ss Z"
        var sb = "Aura TV Playback Diagnostic Report (iOS)\n"
        sb += "Generated: \(localFmt.string(from: Date())) (UTC \(iso.string(from: Date())))\n\n"
        sb += "=== DEVICE, DISPLAY, AUDIO & ENGINE ===\n"
        sb += buildSystemSnapshot() + "\n"

        var metaObj: [String: Any]? = nil
        if let metaJson = metaJson, let d = metaJson.data(using: .utf8) {
            metaObj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
        }

        sb += "=== AURA TV SETTINGS ===\n"
        if let settings = metaObj?["settings"] as? [String: Any], !settings.isEmpty {
            for k in settings.keys.sorted() {
                let v = settings[k].map { String(describing: $0) } ?? "null"
                sb += "  \(k) = \(sanitize(v))\n"
            }
        } else {
            sb += "  (none provided)\n"
        }
        sb += "\n=== RECENT JS LOG ===\n"
        if let jsLogs = metaObj?["jsLogs"] as? [String], !jsLogs.isEmpty {
            for line in jsLogs { sb += sanitize(line) + "\n" }
        } else {
            sb += "  (empty)\n"
        }
        sb += "\n=== NATIVE PLAYBACK & VOD TRACE ===\n"
        if let url = logURL(), let raw = try? Data(contentsOf: url), !raw.isEmpty {
            let maxTrace = 240 * 1024
            var slice = raw
            if raw.count > maxTrace {
                var off = raw.count - maxTrace
                while off < raw.count && raw[off] != 0x0a { off += 1 }
                if off < raw.count { off += 1 }
                sb += "  ...(older lines truncated)...\n"
                slice = raw.subdata(in: off..<raw.count)
            }
            sb += sanitizeMultiline(String(decoding: slice, as: UTF8.self))
        } else {
            sb += "  (empty - play a video first, then export)\n"
        }
        return Data(sb.utf8)
    }

    static func saveReport(_ data: Data, prefix: String) -> (ok: Bool, filename: String, path: String, url: URL?) {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.dateFormat = "yyyyMMdd-HHmmss"
        let fname = "\(prefix)-\(fmt.string(from: Date())).txt"
        guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return (false, fname, "", nil)
        }
        let out = dir.appendingPathComponent(fname)
        do {
            try data.write(to: out, options: .atomic)
            return (true, fname, "Files/Aura TV/\(fname)", out)
        } catch {
            return (false, fname, "", nil)
        }
    }

    static func shareFile(_ fileURL: URL, presenter: UIViewController?, failed: (() -> Void)? = nil) {
        DispatchQueue.main.async {
            guard let vc = presenter, vc.viewIfLoaded?.window != nil, vc.presentedViewController == nil,
                  !vc.isBeingDismissed else { failed?(); return }
            let ac = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            if let pop = ac.popoverPresentationController {
                pop.sourceView = vc.view
                pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.midY, width: 1, height: 1)
            }
            ac.completionWithItemsHandler = { _, _, _, error in
                if error != nil { DispatchQueue.main.async { failed?() } }
            }
            vc.present(ac, animated: true)
            if ac.presentingViewController == nil { failed?() }
        }
    }

    static func exportVodLog(share: Bool, presenter: UIViewController?) -> String {
        queue.sync {}
        guard let url = logURL(), let data = try? Data(contentsOf: url), !data.isEmpty else {
            return "{\"ok\":false,\"error\":\"No discovery log entries yet\"}"
        }
        let saved = saveReport(data, prefix: "AuraTV-vod-log")
        guard saved.ok else {
            return "{\"ok\":false,\"error\":\"Could not save log\"}"
        }
        if share, let fileURL = saved.url {
            shareFile(fileURL, presenter: presenter)
        }
        return jsonString(["ok": true, "path": saved.path, "bytes": data.count])
    }

    static func jsonString(_ obj: Any) -> String {
        guard let d = try? JSONSerialization.data(withJSONObject: obj),
              let s = String(data: d, encoding: .utf8) else { return "{}" }
        return s
    }
}

import Foundation
import WebKit
import UIKit

/// WKWebView <-> Swift bridge injecting window.APLAndroid at document start.
/// Deliberately omits `typeText` (so iOS uses native visible <input> keyboard/paste)
/// and `installApkUpdate` (so iOS native package updates route through the .ipa release page).
final class WebBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "aura"
    static let syncPrefix = "__auraSync:"

    weak var controller: MainViewController?
    weak var webView: WKWebView?
    weak var player: KSPlayerEngine?

    private static let allowedLinks = [
        "https://www.youtube.com/watch?v=",
        "https://github.com/sunil2linus/APL-TV/releases/",
        "https://github.com/sunil2linus/Aura-TV/releases/",
        "https://real-debrid.com",
        "https://torbox.app",
        "https://www.themoviedb.org/signup"
    ]

    static func buildBootstrapScript(initialState: [String: Any]) -> WKUserScript {
        let stateJson = VodTrace.jsonString(initialState)
        let js = """
        (function (global) {
            "use strict";
            var S = \(stateJson);
            global.__aplState = S;
            global.__aplSync = function (patch) {
                if (!patch) return;
                for (var k in patch) {
                    if (Object.prototype.hasOwnProperty.call(patch, k)) S[k] = patch[k];
                }
            };
            function post(op, args) {
                try {
                    global.webkit.messageHandlers.aura.postMessage({ op: op, args: args || [] });
                } catch (e) {}
            }
            function syncCall(op, args) {
                try {
                    var r = global.prompt("\(syncPrefix)" + JSON.stringify({ op: op, args: args || [] }));
                    return r === null || r === undefined ? "" : String(r);
                } catch (e) {
                    return "";
                }
            }
            function setDebridLocal(rdKey, tbKey) {
                try {
                    var st = JSON.parse(S.debridStatus || '{"rd":false,"tb":false,"scrapers":true}');
                    if (rdKey !== null && rdKey !== undefined) st.rd = String(rdKey).trim().length > 0;
                    if (tbKey !== null && tbKey !== undefined) st.tb = String(tbKey).trim().length > 0;
                    S.debridStatus = JSON.stringify(st);
                } catch (e) {}
            }
            function setScrapersLocal(on) {
                try {
                    var st = JSON.parse(S.debridStatus || '{"rd":false,"tb":false,"scrapers":true}');
                    st.scrapers = !!on;
                    S.debridStatus = JSON.stringify(st);
                } catch (e) {}
            }

            global.APLAndroid = {
                platform: function () { return "ios"; },
                model: function () { return S.model || "Apple iPhone"; },
                version: function () { return S.version || ""; },
                canUhd: function () { return !!S.canUhd; },
                isTv: function () { return false; },
                isMobile: function () { return !!S.isMobile; },
                viewportInfo: function () { return S.viewportInfo || '{"w":390,"h":844,"mobile":true,"tv":false}'; },
                setDisplayMode: function (mode) {
                    var m = (mode === "tv" || mode === "mobile") ? mode : "auto";
                    S.isMobile = (m !== "tv");
                    post("setDisplayMode", [m]);
                },
                setFullscreen: function (on) { post("setFullscreen", [!!on]); },
                setOrientation: function (mode) { post("setOrientation", [String(mode || "auto")]); },
                isWifi: function () { return S.isWifi !== false; },
                memory: function () { return S.memory || '{"total":4096,"free":1024,"small":false,"heap":0}'; },
                light: function (on) { post("light", [!!on]); },
                exit: function () { post("exit", []); },
                background: function () { post("background", []); },
                startHelper: function () { post("startHelper", []); },
                openLink: function (url) { post("openLink", [String(url || "")]); return true; },
                openExternal: function (url, title, subUrl) {
                    post("openExternal", [String(url || ""), String(title || ""), String(subUrl || "")]);
                    return true;
                },
                request: function () { return syncCall("request", []); },
                shelf: function (json) { post("shelf", [String(json || "")]); },
                editing: function (on) { post("editing", [!!on]); },
                catalogScan: function () {},
                isCatalogScanRunning: function () { return false; },
                canInstallApks: function () { return false; },
                openUnknownSources: function () {},

                // Player (KSPlayer)
                toneSession: function () { return 0; },
                adjustTone: function () { return false; },
                supportsExoSdr: function () { return false; },
                open: function (url) { post("open", [String(url || "")]); },
                prepare: function () { post("prepare", []); },
                play: function () { post("play", []); },
                pause: function () { post("pause", []); },
                stop: function () { post("stop", []); },
                close: function () { post("close", []); },
                seek: function (ms, id) { post("seek", [Number(ms) || 0, Number(id) || 0]); },
                duration: function () { return Number(S.duration) || 0; },
                position: function () { return Number(S.position) || 0; },
                rect: function (x, y, w, h) { post("rect", [Number(x) || 0, Number(y) || 0, Number(w) || 0, Number(h) || 0]); },
                method: function (m) { post("method", [String(m || "")]); },
                tracks: function () { return S.tracks || "[]"; },
                current: function () { return S.current || "[]"; },
                select: function (type, index) { post("select", [String(type || ""), Number(index) | 0]); },
                subtitles: function (on) { post("subtitles", [!!on]); },
                property: function (k, v) { post("property", [String(k || ""), String(v || "")]); },
                stats: function () { return S.stats || "{}"; },
                audioVad: function () { return "{}"; },
                videoTracks: function () { return S.videoTracks || "{}"; },
                selectVideo: function (index) { post("selectVideo", [Number(index) | 0]); },
                audioDelay: function (ms) { post("audioDelay", [Number(ms) | 0]); },
                suspend: function () { post("suspend", []); },
                restore: function () { post("restore", []); },

                // Gestures (brightness & volume)
                getBrightness: function () { return typeof S.brightness === "number" ? S.brightness : 0.7; },
                setBrightness: function (level) { S.brightness = Math.max(0.01, Math.min(1, Number(level) || 0.7)); post("setBrightness", [S.brightness]); },
                resetBrightness: function () { post("resetBrightness", []); },
                getVolume: function () { return typeof S.volume === "number" ? S.volume : 0.6; },
                setVolume: function (level) { S.volume = Math.max(0, Math.min(1, Number(level) || 0)); post("setVolume", [S.volume]); },

                // Debrid & On-Device Scrapers
                debridStatus: function () { return S.debridStatus || '{"rd":false,"tb":false,"scrapers":true}'; },
                setDebridKeys: function (rdKey, tbKey) {
                    setDebridLocal(rdKey, tbKey);
                    post("setDebridKeys", [rdKey === null || rdKey === undefined ? null : String(rdKey), tbKey === null || tbKey === undefined ? null : String(tbKey)]);
                },
                setScrapersEnabled: function (on) {
                    setScrapersLocal(on);
                    post("setScrapersEnabled", [!!on]);
                },
                setScraperIndexes: function (json) { post("setScraperIndexes", [String(json || "")]); },
                testDebridAsync: function (reqId, service, key) { post("testDebridAsync", [reqId | 0, String(service || ""), String(key || "")]); },
                scrapeAsync: function (reqId, type, imdb, title, year, season, ep) {
                    post("scrapeAsync", [reqId | 0, String(type || ""), String(imdb || ""), String(title || ""), year | 0, season | 0, ep | 0]);
                },
                scrapeWithStatusAsync: function (reqId, type, imdb, title, year, season, ep, background) {
                    post("scrapeWithStatusAsync", [reqId | 0, String(type || ""), String(imdb || ""), String(title || ""), year | 0, season | 0, ep | 0, !!background]);
                },
                resolveDebridAsync: function (reqId, debridUri) {
                    post("resolveDebridAsync", [reqId | 0, String(debridUri || "")]);
                },

                // Diagnostics & Crash Reports
                vodLog: function (tag, msg) { post("vodLog", [String(tag || ""), String(msg || "")]); },
                exportVodLog: function (share) { return syncCall("exportVodLog", [!!share]); },
                exportDiagLog: function (metaJson) { return syncCall("exportDiagLog", [String(metaJson || "")]); },
                clearVodLog: function () { post("clearVodLog", []); },
                crashReport: function () { return syncCall("crashReport", []); },
                crashDone: function () { post("crashDone", []); }
            };
        })(window);
        """
        return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    // MARK: - Async Message Handler

    static func trusted(_ frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        let base = HelperServer.shared.appBaseURL
        return frame.isMainFrame && origin.protocol == "http" && origin.host == base.host
            && origin.port == base.port
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === webView, Self.trusted(message.frameInfo), message.name == Self.handlerName,
              let body = message.body as? [String: Any],
              let op = body["op"] as? String else { return }
        let args = (body["args"] as? [Any]) ?? []
        handleOp(op, args: args)
    }

    private func handleOp(_ op: String, args: [Any]) {
        switch op {
        // Player
        case "open":
            if let u = args.first as? String { player?.setPendingURL(u) }
        case "prepare": player?.prepare()
        case "play": player?.play()
        case "pause": player?.pause()
        case "stop": player?.stop()
        case "close": player?.close()
        case "seek":
            let ms = (args.first as? NSNumber)?.doubleValue ?? 0
            let id = args.count > 1 ? ((args[1] as? NSNumber)?.intValue ?? 0) : 0
            player?.seek(ms: ms, id: id)
        case "rect":
            if args.count >= 4 {
                player?.setRect(
                    x: (args[0] as? NSNumber)?.doubleValue ?? 0,
                    y: (args[1] as? NSNumber)?.doubleValue ?? 0,
                    w: (args[2] as? NSNumber)?.doubleValue ?? 1920,
                    h: (args[3] as? NSNumber)?.doubleValue ?? 1080
                )
            }
        case "method":
            if let m = args.first as? String { player?.setDisplayMethod(m) }
        case "select":
            if args.count >= 2, let t = args[0] as? String {
                player?.selectTrack(type: t, index: (args[1] as? NSNumber)?.intValue ?? 0)
            }
        case "subtitles":
            player?.setSubtitles(on: (args.first as? Bool) ?? true)
        case "property":
            if args.count >= 2, let k = args[0] as? String, let v = args[1] as? String {
                player?.setProperty(key: k, value: v)
            }
        case "selectVideo":
            player?.selectVideo(index: (args.first as? NSNumber)?.intValue ?? -1)
        case "audioDelay":
            player?.setAudioDelay(ms: (args.first as? NSNumber)?.intValue ?? 0)
        case "suspend": player?.suspend()
        case "restore": player?.restore()

        // UI / Device
        case "setDisplayMode":
            controller?.setDisplayMode((args.first as? String) ?? "auto")
        case "setFullscreen":
            controller?.setFullscreen((args.first as? Bool) ?? false)
        case "setOrientation":
            controller?.setOrientation((args.first as? String) ?? "auto")
        case "setBrightness":
            if let b = (args.first as? NSNumber)?.floatValue { controller?.setBrightness(CGFloat(b)) }
        case "resetBrightness":
            controller?.resetBrightness()
        case "setVolume":
            if let v = (args.first as? NSNumber)?.floatValue { controller?.setVolume(v) }
        case "startHelper":
            HelperServer.shared.ensureRunning()
        case "openLink":
            if let u = args.first as? String { openAllowedLink(u) }
        case "openExternal":
            let url = (args.first as? String) ?? ""
            let title = args.count > 1 ? ((args[1] as? String) ?? "") : ""
            let subUrl = args.count > 2 ? ((args[2] as? String) ?? "") : ""
            controller?.openExternalPlayer(urlStr: url, title: title, subUrl: subUrl)
        case "vodLog":
            let tag = (args.first as? String) ?? "VOD"
            let msg = args.count > 1 ? ((args[1] as? String) ?? "") : ""
            VodTrace.log(tag, msg)
        case "clearVodLog":
            VodTrace.clear()
        case "background", "exit", "light", "shelf", "editing", "crashDone":
            break

        // Debrid & Scrapers
        case "setDebridKeys":
            let rd = args.count > 0 ? (args[0] as? String) : nil
            let tb = args.count > 1 ? (args[1] as? String) : nil
            if !DebridClient.setKeys(rd: rd, tb: tb) {
                eval("window.TV && TV.toast('Could not update the Keychain. Unlock the device and try again.', true)")
            }
            pushSync(["debridStatus": DebridClient.statusJson()])
        case "setScrapersEnabled":
            DebridClient.setScrapersEnabled((args.first as? Bool) ?? true)
            pushSync(["debridStatus": DebridClient.statusJson()])
        case "setScraperIndexes":
            TorrentScraper.setIndexes(json: (args.first as? String) ?? "")
        case "testDebridAsync":
            guard args.count >= 3, let reqId = (args[0] as? NSNumber)?.intValue,
                  let service = args[1] as? String, let key = args[2] as? String else { return }
            Task.detached { [weak self] in
                let ok: Bool
                if service.lowercased() == "rd" { ok = await DebridClient.testRd(key) }
                else if service.lowercased() == "tb" { ok = await DebridClient.testTb(key) }
                else { ok = false }
                self?.replyAuraCb(reqId: reqId, payload: "{\"ok\":\(ok)}")
            }
        case "scrapeAsync", "scrapeWithStatusAsync":
            guard args.count >= 7, let reqId = (args[0] as? NSNumber)?.intValue else { return }
            let type = (args[1] as? String) ?? ""
            let imdb = (args[2] as? String) ?? ""
            let title = (args[3] as? String) ?? ""
            let year = (args[4] as? NSNumber)?.intValue ?? 0
            let season = (args[5] as? NSNumber)?.intValue ?? 0
            let ep = (args[6] as? NSNumber)?.intValue ?? 0
            let includeStatus = (op == "scrapeWithStatusAsync")
            let bg = args.count > 7 ? ((args[7] as? Bool) ?? false) : false
            Task.detached { [weak self] in
                let res = await TorrentScraper.scrape(type: type, imdb: imdb, title: title, year: year,
                                                      season: season, episode: ep, background: bg)
                self?.replyAuraCb(reqId: reqId, payload: includeStatus ? res.statusJson() : res.streamsJson())
            }
        case "resolveDebridAsync":
            guard args.count >= 2, let reqId = (args[0] as? NSNumber)?.intValue,
                  let uri = args[1] as? String else { return }
            Task.detached { [weak self] in
                do {
                    let dlUrl = try await DebridClient.resolve(uri)
                    self?.replyAuraCb(reqId: reqId, payload: VodTrace.jsonString(["url": dlUrl, "error": ""]))
                } catch let err as DebridClient.DebridError {
                    var payload: [String: Any] = ["url": "", "error": err.message]
                    if let retryAt = err.retryAt { payload["retryAt"] = retryAt }
                    self?.replyAuraCb(reqId: reqId, payload: VodTrace.jsonString(payload))
                } catch {
                    self?.replyAuraCb(reqId: reqId, payload: VodTrace.jsonString(["url": "", "error": error.localizedDescription]))
                }
            }
        default:
            break
        }
    }

    // MARK: - Rare Synchronous Calls (via WKUIDelegate prompt)

    func handleSyncPrompt(_ payload: String) -> String {
        guard let d = payload.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let op = obj["op"] as? String else { return "" }
        let args = (obj["args"] as? [Any]) ?? []
        switch op {
        case "exportVodLog":
            let share = (args.first as? Bool) ?? false
            return VodTrace.exportVodLog(share: share, presenter: controller)
        case "exportDiagLog":
            let metaJson = args.first as? String
            var share = false
            var viewOnly = false
            if let metaJson = metaJson,
               let d = metaJson.data(using: .utf8),
               let meta = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
                share = (meta["share"] as? Bool) ?? false
                viewOnly = (meta["viewOnly"] as? Bool) ?? false
            }
            let report = VodTrace.buildDiagReport(metaJson: metaJson)
            let full = String(decoding: report, as: UTF8.self)
            let maxTail = 4500
            let tail = full.count > maxTail
                ? "...(earlier lines omitted)...\n" + String(full.suffix(maxTail))
                : full
            if viewOnly {
                let out: [String: Any] = [
                    "ok": true,
                    "saved": false,
                    "shared": false,
                    "path": "",
                    "filename": "",
                    "bytes": report.count,
                    "token": "",
                    "urls": [],
                    "tail": tail
                ]
                return VodTrace.jsonString(out)
            }
            let saved = VodTrace.saveReport(report, prefix: "AuraTV-diag")
            var pending = false
            if share, saved.ok, let fileURL = saved.url {
                VodTrace.shareFile(fileURL, presenter: controller) { [weak self] in
                    self?.eval("window.__auraShareFailed && window.__auraShareFailed()")
                }
                pending = true
            }
            var pub: [String: Any] = [:]
            if !share {
                HelperServer.shared.ensureRunning()
                pub = HelperServer.shared.publishDiagLog(data: report, filename: saved.filename)
            }
            let out: [String: Any] = [
                "ok": true,
                "saved": saved.ok,
                "shared": false,
                "sharePending": pending,
                "path": saved.path,
                "filename": saved.filename,
                "bytes": report.count,
                "token": (pub["token"] as? String) ?? "",
                "urls": (pub["urls"] as? [String]) ?? [],
                "tail": tail
            ]
            return VodTrace.jsonString(out)
        case "request", "crashReport":
            return "{}"
        default:
            return ""
        }
    }

    // MARK: - Outbound JS Calls

    func emitEvent(name: String, arg: String?) {
        let js = "window.__aplEvent&&__aplEvent(\(VodTrace.jsonString([name]).dropFirst().dropLast())\(arg != nil ? "," + arg! : ""))"
        eval(js)
    }

    func pushSync(_ patch: [String: Any]) {
        let json = VodTrace.jsonString(patch)
        eval("window.__aplSync&&__aplSync(\(json))")
    }

    private func replyAuraCb(reqId: Int, payload: String) {
        let quotedArr = VodTrace.jsonString([payload])
        let quoted = String(quotedArr.dropFirst().dropLast())
        eval("window.__auraCb&&__auraCb(\(reqId),\(quoted))")
    }

    private func eval(_ js: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func openAllowedLink(_ urlStr: String) {
        guard !urlStr.contains("\\"), !urlStr.contains("@") else { return }
        var ok = false
        for p in Self.allowedLinks {
            guard urlStr.hasPrefix(p) else { continue }
            if p.hasSuffix("/") || p.hasSuffix("=") { ok = true; break }
            let rest = urlStr.dropFirst(p.count)
            if rest.isEmpty || rest.hasPrefix("/") { ok = true; break }
        }
        guard ok, let url = URL(string: urlStr) else { return }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
    }
}

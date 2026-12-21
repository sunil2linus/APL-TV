import UIKit
import AVFoundation
import MediaPlayer
import KSPlayer

/// Native video engine wrapping KSPlayer (FFmpeg / KSMEPlayer + VideoToolbox hardware decoding)
/// behind Aura TV's AVPlay-compatible JS event contract (__aplEvent / __aplSync).
final class KSPlayerEngine: NSObject, KSPlayerLayerDelegate {
    private let container: UIView
    private let eventHandler: (String, String?) -> Void
    private let statePusher: ([String: Any]) -> Void

    private var playerLayer: KSPlayerLayer?
    private var currentURL: URL?
    private var pendingURL: String?
    private var pendingUserAgent: String?
    private var pendingStartMs: Int64 = 0
    private var wantPlay = false
    private var prepared = false
    private var suspended = false
    private var wasPlaying = false
    private var isFullScreenRect = true
    private var lastRect: (x: Double, y: Double, w: Double, h: Double) = (0, 0, 1920, 1080)
    private var fillMode = false
    private var audioDelayMs = 0
    private var subtitlesEnabled = false
    private let captions = SubtitleModel()
    private let captionImage = UIImageView()
    private var terminal = false
    private var throughputSample: (time: TimeInterval, bytes: Int64)?

    private var durationMs: Double = 0
    private var positionMs: Double = 0
    private var lastSummary = ""
    private var currentTitle = "Aura TV"

    private var audioTracks: [MediaPlayerTrack] = []
    private var textTracks: [MediaPlayerTrack] = []
    private var videoTracks: [MediaPlayerTrack] = []
    private var videoOverride = -1

    private var tracksJson = "[]"
    private var currentJson = "[]"
    private var videoJson = "{}"
    private var statsJson = "{}"

    private var statsTimer: Timer?

    init(container: UIView,
         onEvent: @escaping (String, String?) -> Void,
         onSyncState: @escaping ([String: Any]) -> Void) {
        self.container = container
        self.eventHandler = onEvent
        self.statePusher = onSyncState
        super.init()
        configureAudioSession()
        setupRemoteCommands()
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .moviePlayback, options: [.allowAirPlay, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            VodTrace.log("AUDIO", "session setup err: \(error.localizedDescription)")
        }
    }

    // MARK: - AVPlay Bridge Commands

    func setPendingURL(_ urlStr: String) {
        // Stop callbacks from the previous item before the next prepare request.
        playerLayer?.delegate = nil
        pendingURL = urlStr
        pendingUserAgent = nil
        pendingStartMs = 0
    }

    func prepare() {
        guard let urlStr = pendingURL, let url = URL(string: urlStr) else {
            emit("error", "\"INVALID_URL\"")
            return
        }
        pendingURL = nil
        openInternal(url: url, startMs: pendingStartMs, userAgent: pendingUserAgent)
    }

    private func openInternal(url: URL, startMs: Int64, userAgent: String?) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.teardownLayer()
            self.configureAudioSession()

            self.terminal = false
            self.currentURL = url
            self.prepared = false
            self.wantPlay = true
            self.durationMs = 0
            self.positionMs = 0
            self.lastSummary = ""
            self.videoOverride = -1
            self.audioTracks = []
            self.textTracks = []
            self.videoTracks = []
            self.tracksJson = "[]"
            self.currentJson = "[]"
            self.videoJson = "{}"
            self.statsJson = "{}"
            self.pushMirror()

            KSOptions.firstPlayerType = KSMEPlayer.self
            KSOptions.secondPlayerType = KSAVPlayer.self
            KSOptions.isAutoPlay = false
            KSOptions.canStartPictureInPictureAutomaticallyFromInline = false

            let options = KSOptions()
            options.hardwareDecode = true
            options.registerRemoteControll = false
            options.videoDelay = -Double(self.audioDelayMs) / 1000.0
            options.startPlayTime = startMs > 0 ? Double(startMs) / 1000.0 : 0
            options.userAgent = userAgent ?? "Aura TV (iOS)"
            options.display = .plane
            if let ua = userAgent, !ua.isEmpty {
                options.appendHeader(["User-Agent": ua])
            }

            VodTrace.log("KSP", "open startMs=\(startMs)")
            let layer = KSPlayerLayer(url: url, isAutoPlay: false, options: options, delegate: self)
            self.playerLayer = layer
            layer.player.contentMode = self.fillMode ? .scaleAspectFill : .scaleAspectFit
            self.container.isHidden = false
            if let pView = layer.player.view {
                pView.frame = self.container.bounds
                pView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                pView.contentMode = self.fillMode ? .scaleAspectFill : .scaleAspectFit
                self.container.addSubview(pView)
            }
            self.captionImage.contentMode = .scaleAspectFit
            self.captionImage.isUserInteractionEnabled = false
            self.container.addSubview(self.captionImage)
            self.applyLayout(viewportW: self.container.superview?.bounds.width ?? 1920,
                             viewportH: self.container.superview?.bounds.height ?? 1080)
            self.setupRemoteCommands()
            layer.prepareToPlay()
            self.setIdleDisabled(true)
            self.startStatsTimer()
            self.updateNowPlaying()
        }
    }

    func play() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.wantPlay = true
            if !self.suspended { self.playerLayer?.play() }
            self.setIdleDisabled(true)
            self.updateNowPlaying()
        }
    }

    func pause() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.wantPlay = false
            self.playerLayer?.pause()
            self.setIdleDisabled(false)
            self.updateNowPlaying()
        }
    }

    func stop() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.wantPlay = false
            self.playerLayer?.pause()
            self.setIdleDisabled(false)
            self.updateNowPlaying()
        }
    }

    func close() {
        pendingURL = nil
        playerLayer?.delegate = nil
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.wantPlay = false
            self.prepared = false
            self.currentURL = nil
            self.teardownLayer()
            self.container.isHidden = true
            self.durationMs = 0
            self.positionMs = 0
            self.tracksJson = "[]"
            self.currentJson = "[]"
            self.videoJson = "{}"
            self.statsJson = "{}"
            self.pushMirror()
            self.setIdleDisabled(false)
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        }
    }

    func seek(ms: Double, id: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let layer = self.playerLayer else { return }
            let clampedSec = max(0, ms / 1000.0)
            let selected = self.captions.selectedSubtitleInfo
            self.clearCues()
            self.captions.selectedSubtitleInfo = selected
            self.positionMs = clampedSec * 1000.0
            self.pushMirror()
            layer.seek(time: clampedSec, autoPlay: self.wantPlay && !self.suspended) { [weak self, weak layer] _ in
                DispatchQueue.main.async {
                    guard let self, let layer, layer === self.playerLayer, !self.terminal else { return }
                    if id != 0 { self.emit("seeked", String(id)) }
                    self.updateNowPlaying()
                }
            }
        }
    }

    func setRect(x: Double, y: Double, w: Double, h: Double) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.lastRect = (x, y, w, h)
            self.isFullScreenRect = (x <= 1 && y <= 1 && w >= 1919 && h >= 1079)
            let parentBounds = self.container.superview?.bounds ?? .zero
            self.applyLayout(viewportW: parentBounds.width, viewportH: parentBounds.height)
        }
    }

    func applyLayout(viewportW: CGFloat, viewportH: CGFloat) {
        guard viewportW > 0 && viewportH > 0 else { return }
        if isFullScreenRect {
            container.frame = CGRect(x: 0, y: 0, width: viewportW, height: viewportH)
        } else {
            let sx = viewportW / 1920.0
            let sy = viewportH / 1080.0
            container.frame = CGRect(
                x: CGFloat(lastRect.x) * sx,
                y: CGFloat(lastRect.y) * sy,
                width: CGFloat(lastRect.w) * sx,
                height: CGFloat(lastRect.h) * sy
            )
        }
        playerLayer?.player.view?.frame = container.bounds
        let bounds = container.bounds
        captionImage.frame = CGRect(x: bounds.width * 0.05, y: bounds.height * 0.68,
                                    width: bounds.width * 0.9, height: bounds.height * 0.24)
    }

    func setDisplayMethod(_ method: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.fillMode = method.contains("FULL_SCREEN")
            self.playerLayer?.player.contentMode = self.fillMode ? .scaleAspectFill : .scaleAspectFit
            self.playerLayer?.player.view?.contentMode = self.fillMode ? .scaleAspectFill : .scaleAspectFit
        }
    }

    func setProperty(key: String, value: String) {
        switch key {
        case "AURA_START_MS":
            pendingStartMs = max(0, Int64(value.trimmingCharacters(in: .whitespaces)) ?? 0)
        case "USER_AGENT":
            pendingUserAgent = value.isEmpty ? nil : value
        default:
            break
        }
    }

    func selectTrack(type: String, index: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let player = self.playerLayer?.player else { return }
            if type == "AUDIO", index >= 0 && index < self.audioTracks.count {
                let track = self.audioTracks[index]
                track.selectOn(player)
            } else if type == "TEXT", index >= 0 && index < self.textTracks.count {
                self.subtitlesEnabled = true
                let track = self.textTracks[index]
                self.clearCues()
                track.selectOn(player)
                self.captions.selectedSubtitleInfo = track as? (any SubtitleInfo)
                self.renderCues(at: player.currentPlaybackTime)
            }
            self.refreshTracks()
        }
    }

    func selectVideo(index: Int) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let player = self.playerLayer?.player else { return }
            if index >= 0 && index < self.videoTracks.count {
                self.videoOverride = index
                let track = self.videoTracks[index]
                track.selectOn(player)
            } else {
                self.videoOverride = -1
            }
            self.refreshTracks()
        }
    }

    private func clearCues() {
        captions.selectedSubtitleInfo = nil
        _ = captions.subtitle(currentTime: 0)
        captionImage.image = nil
        emit("subtitle", "\"\"")
    }

    private func renderCues(at time: TimeInterval) {
        guard subtitlesEnabled, time.isFinite, captions.subtitle(currentTime: time) else { return }
        captionImage.image = captions.parts.compactMap { $0.image }.first
        let text = captions.parts.compactMap { $0.text?.string }.joined(separator: "\n")
        let json = VodTrace.jsonString([text])
        emit("subtitle", String(json.dropFirst().dropLast()))
    }

    func setSubtitles(on: Bool) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.subtitlesEnabled = on
            if !on {
                self.clearCues()
                for track in self.textTracks where track.isEnabled { track.isEnabled = false }
                self.refreshTracks()
            }
        }
    }

    func setAudioDelay(ms: Int) {
        let clamped = max(-2000, min(2000, ms))
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.audioDelayMs = clamped
            self.playerLayer?.options.videoDelay = -Double(clamped) / 1000.0
        }
    }

    func suspend() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let layer = self.playerLayer, !self.suspended else { return }
            self.suspended = true
            self.wasPlaying = self.wantPlay
            layer.pause()
        }
    }

    func restore() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let layer = self.playerLayer, self.suspended else { return }
            self.suspended = false
            if self.wasPlaying { layer.play() }
        }
    }

    func release() {
        if Thread.isMainThread {
            teardownLayer()
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.teardownLayer()
            }
        }
        setIdleDisabled(false)
    }

    // MARK: - KSPlayerLayerDelegate

    @MainActor
    func player(layer: KSPlayerLayer, state: KSPlayerState) {
        guard layer === self.playerLayer else { return }
        guard !terminal else { return }
        switch state {
        case .initialized:
            // KSPlayer 2.3.4 only auto-prepares a replacement when autoplay is on.
            // Its delegate runs in willSet, so inspect the final state on the next turn.
            DispatchQueue.main.async { [weak self, weak layer] in
                guard let self, let layer, layer === self.playerLayer, !self.terminal,
                      layer.player is KSAVPlayer, layer.state == .initialized else { return }
                layer.prepareToPlay()
            }
        case .buffering:
            self.emit("buffering", "true")
        case .readyToPlay:
            let dur = layer.player.duration
            self.durationMs = (dur.isFinite && dur > 0) ? dur * 1000.0 : 0
            self.refreshTracks()
            if !self.prepared {
                self.prepared = true
                VodTrace.log("KSP", "ready durMs=\(Int(self.durationMs))")
                self.pushMirror()
                self.emit("prepared", nil)
            }
            self.emit("buffering", "false")
            self.updateNowPlaying()
        case .bufferFinished:
            self.emit("buffering", "false")
        case .paused:
            self.updateNowPlaying()
        case .playedToTheEnd, .error:
            // The finish delegate below is the single terminal event source.
            break
        default:
            break
        }
    }

    @MainActor
    func player(layer: KSPlayerLayer, currentTime: TimeInterval, totalTime: TimeInterval) {
        guard layer === self.playerLayer else { return }
        guard !terminal else { return }
        if totalTime.isFinite && totalTime > 0 {
            self.durationMs = totalTime * 1000.0
        }
        if currentTime.isFinite && currentTime >= 0 {
            self.renderCues(at: currentTime)
            self.positionMs = currentTime * 1000.0
            self.pushMirror()
            self.emit("time", String(Int64(self.positionMs)))
        }
    }

    @MainActor
    func player(layer: KSPlayerLayer, finish error: Error?) {
        guard layer === self.playerLayer, !terminal else { return }
        terminal = true
        wantPlay = false
        clearCues()
        statsTimer?.invalidate()
        updateNowPlaying()
        if let error = error {
            VodTrace.log("KSP", "finish error: \(error.localizedDescription)")
            let quoted = VodTrace.jsonString([error.localizedDescription])
            let inner = String(quoted.dropFirst().dropLast())
            self.emit("error", inner)
        } else {
            self.emit("ended", nil)
        }
        self.setIdleDisabled(false)
    }

    @MainActor
    func player(layer: KSPlayerLayer, bufferedCount: Int, consumeTime: TimeInterval) {
        // Required KSPlayerLayerDelegate conformance (no-op)
    }

    // MARK: - Track & Stats Serialization (AVPlay Schema)

    private func refreshTracks() {
        guard let player = playerLayer?.player else { return }
        audioTracks = player.tracks(mediaType: .audio)
        textTracks = player.tracks(mediaType: .subtitle)
        videoTracks = player.tracks(mediaType: .video)

        var all: [[String: Any]] = []
        var cur: [[String: Any]] = []
        var vids: [[String: Any]] = []
        var summaryParts: [String] = []

        for (i, t) in videoTracks.enumerated() {
            let sz = t.naturalSize
            vids.append([
                "index": i,
                "w": Int(sz.width),
                "h": Int(sz.height),
                "bitrate": Int(t.bitRate)
            ])
            summaryParts.append("video \(Int(sz.width))x\(Int(sz.height)) \(t.name)")
            if t.isEnabled {
                let extra: [String: Any] = [
                    "Width": Int(sz.width),
                    "Height": Int(sz.height),
                    "FrameRate": t.nominalFrameRate > 0 ? String(Int(t.nominalFrameRate.rounded())) : "",
                    "Bit_rate": t.bitRate > 0 ? String(Int(t.bitRate)) : "",
                    "fourCC": t.name
                ]
                cur.append(["index": 0, "type": "VIDEO", "extra_info": VodTrace.jsonString(extra)])
            }
        }

        for (i, t) in audioTracks.enumerated() {
            let lang = t.languageCode ?? t.language ?? ""
            let ch = t.audioStreamBasicDescription.map { $0.mChannelsPerFrame > 0 ? String(Int($0.mChannelsPerFrame)) : "" } ?? ""
            let extra: [String: Any] = [
                "language": lang,
                "fourCC": t.name,
                "label": t.name,
                "channels": ch
            ]
            let entry: [String: Any] = ["index": i, "type": "AUDIO", "extra_info": VodTrace.jsonString(extra)]
            all.append(entry)
            if t.isEnabled { cur.append(entry) }
            summaryParts.append("audio \(lang) \(t.name)")
        }

        for (i, t) in textTracks.enumerated() {
            let lang = t.languageCode ?? t.language ?? ""
            let extra: [String: Any] = [
                "language": lang,
                "label": t.name,
                "fourCC": "sub"
            ]
            let entry: [String: Any] = ["index": i, "type": "TEXT", "extra_info": VodTrace.jsonString(extra)]
            all.append(entry)
            if t.isEnabled { cur.append(entry) }
            summaryParts.append("text \(lang) \(t.name)")
        }

        tracksJson = VodTrace.jsonString(all)
        currentJson = VodTrace.jsonString(cur)
        videoJson = VodTrace.jsonString(["override": videoOverride, "list": vids])
        pushMirror()

        let sum = summaryParts.joined(separator: ", ")
        if !sum.isEmpty && sum != lastSummary {
            lastSummary = sum
            let infoPayload = VodTrace.jsonString(["tracks": String(sum.prefix(600)), "noAudio": ""])
            emit("info", infoPayload)
        }
    }

    private func refreshStats() {
        guard let layer = playerLayer else { return }
        let player = layer.player
        var s: [String: Any] = [:]
        if let v = videoTracks.first(where: { $0.isEnabled }) ?? videoTracks.first {
            s["w"] = Int(v.naturalSize.width)
            s["h"] = Int(v.naturalSize.height)
            if v.nominalFrameRate > 0 { s["fps"] = Double(v.nominalFrameRate) }
            s["vcodec"] = v.name
            if v.bitRate > 0 { s["vbitrate"] = Int(v.bitRate) }
            if let dovi = v.dovi {
                s["hdr"] = "Dolby Vision P\(dovi.dv_profile)"
            } else if let dr = v.dynamicRange {
                switch dr {
                case .dolbyVision: s["hdr"] = "Dolby Vision"
                case .hdr10: s["hdr"] = "HDR10"
                case .hlg: s["hdr"] = "HLG"
                default: break
                }
            }
        }
        if let a = audioTracks.first(where: { $0.isEnabled }) ?? audioTracks.first {
            s["acodec"] = a.name
            if a.bitRate > 0 { s["abitrate"] = Int(a.bitRate) }
            if let asbd = a.audioStreamBasicDescription {
                if asbd.mChannelsPerFrame > 0 { s["channels"] = Int(asbd.mChannelsPerFrame) }
                if asbd.mSampleRate > 0 { s["sampleRate"] = Int(asbd.mSampleRate.rounded()) }
            }
        }
        let bufSec = max(0, player.playableTime - player.currentPlaybackTime)
        s["buffered"] = bufSec
        if let dyn = player.dynamicInfo {
            let now = ProcessInfo.processInfo.systemUptime
            let bytes = dyn.bytesRead
            if let last = throughputSample, now > last.time, bytes > last.bytes {
                s["bandwidth"] = Double(bytes - last.bytes) * 8.0 / (now - last.time)
            }
            throughputSample = (now, bytes)
            if dyn.droppedVideoFrameCount > 0 { s["dropped"] = Int(dyn.droppedVideoFrameCount) }
        }
        statsJson = VodTrace.jsonString(s)
        pushMirror()
    }

    private func startStatsTimer() {
        statsTimer?.invalidate()
        statsTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            self?.refreshStats()
        }
    }

    private func teardownLayer() {
        statsTimer?.invalidate()
        statsTimer = nil
        suspended = false
        wasPlaying = false
        throughputSample = nil
        subtitlesEnabled = false
        clearCues()
        captionImage.removeFromSuperview()
        if let layer = playerLayer {
            layer.delegate = nil
            layer.pause()
            layer.player.view?.removeFromSuperview()
            layer.stop()
            playerLayer = nil
        }
    }

    // MARK: - Lock Screen / Control Center (MPNowPlayingInfoCenter)

    private func setupRemoteCommands() {
        let cc = MPRemoteCommandCenter.shared()
        cc.playCommand.removeTarget(nil)
        cc.pauseCommand.removeTarget(nil)
        cc.togglePlayPauseCommand.removeTarget(nil)
        cc.skipForwardCommand.removeTarget(nil)
        cc.skipBackwardCommand.removeTarget(nil)
        cc.changePlaybackPositionCommand.removeTarget(nil)
        cc.playCommand.addTarget { [weak self] _ in self?.play(); return .success }
        cc.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success }
        cc.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            if self.wantPlay { self.pause() } else { self.play() }
            return .success
        }
        cc.skipForwardCommand.preferredIntervals = [10]
        cc.skipForwardCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            self.seek(ms: self.positionMs + 10_000, id: 0)
            return .success
        }
        cc.skipBackwardCommand.preferredIntervals = [10]
        cc.skipBackwardCommand.addTarget { [weak self] _ in
            guard let self = self else { return .commandFailed }
            self.seek(ms: max(0, self.positionMs - 10_000), id: 0)
            return .success
        }
        cc.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let self = self, let posEv = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self.seek(ms: posEv.positionTime * 1000.0, id: 0)
            return .success
        }
    }

    private func updateNowPlaying() {
        guard currentURL != nil else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: currentTitle,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: positionMs / 1000.0,
            MPNowPlayingInfoPropertyPlaybackRate: wantPlay ? 1.0 : 0.0
        ]
        if durationMs > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = durationMs / 1000.0
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func setIdleDisabled(_ on: Bool) {
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
        }
    }

    private func pushMirror() {
        statePusher([
            "duration": durationMs,
            "position": positionMs,
            "tracks": tracksJson,
            "current": currentJson,
            "videoTracks": videoJson,
            "stats": statsJson
        ])
    }

    private func emit(_ name: String, _ arg: String?) {
        eventHandler(name, arg)
    }
}

private extension MediaPlayerTrack {
    @MainActor
    func selectOn(_ player: MediaPlayerProtocol) {
        if let me = player as? KSMEPlayer {
            me.select(track: self)
        } else if let av = player as? KSAVPlayer {
            av.select(track: self)
        }
    }
}

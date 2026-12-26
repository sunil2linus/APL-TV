import UIKit
import WebKit
import AVFoundation
import MediaPlayer
import Network

final class MainViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let stageView = UIView()
    private let playerContainer = UIView()
    private var webView: WKWebView!
    private var bridge: WebBridge!
    private var playerEngine: KSPlayerEngine!

    private var displayMode = "auto"
    private var videoFullscreen = false
    private var wantLandscape = false
    private var savedBrightness: CGFloat?
    private var isWifi = true
    private var pathMonitor: NWPathMonitor?
    private var volumeObs: NSKeyValueObservation?
    private lazy var volumeView: MPVolumeView = {
        let v = MPVolumeView(frame: CGRect(x: -1000, y: -1000, width: 1, height: 1))
        v.alpha = 0.001
        return v
    }()

    private var lastViewportKey = ""
    private var webRestarts = 0
    private var webRestartAt: TimeInterval = 0

    override var prefersStatusBarHidden: Bool { videoFullscreen || !isMobileMode() }
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersHomeIndicatorAutoHidden: Bool { videoFullscreen }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        if !isMobileMode() || wantLandscape {
            return .landscape
        }
        return UIDevice.current.userInterfaceIdiom == .pad ? .all : .allButUpsideDown
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        displayMode = UserDefaults.standard.string(forKey: "aura_display_mode") ?? "auto"
        view.backgroundColor = UIColor(red: 6.0 / 255.0, green: 7.0 / 255.0, blue: 11.0 / 255.0, alpha: 1.0)

        stageView.backgroundColor = .black
        stageView.frame = view.bounds
        stageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(stageView)

        playerContainer.backgroundColor = .black
        playerContainer.frame = stageView.bounds
        playerContainer.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        playerContainer.isHidden = true
        stageView.addSubview(playerContainer)

        // Hidden MPVolumeView enables programmatic volume slider control for player right-edge swipe.
        view.addSubview(volumeView)
        startNetworkMonitor()
        observeVolume()

        guard HelperServer.shared.start() != 0 else {
            let error = UILabel(frame: view.bounds)
            error.text = "Aura TV could not start its local service. Close other streaming apps and reopen Aura TV."
            error.numberOfLines = 0
            error.textColor = .white
            error.textAlignment = .center
            view.addSubview(error)
            return
        }
        setupWebStack()
    }

    private func setupWebStack() {
        let br = WebBridge()
        br.controller = self
        self.bridge = br

        let pe = KSPlayerEngine(
            container: playerContainer,
            onEvent: { [weak br] name, arg in br?.emitEvent(name: name, arg: arg) },
            onSyncState: { [weak br] patch in br?.pushSync(patch) }
        )
        self.playerEngine = pe
        br.player = pe

        makeWebView()
    }

    private func makeWebView() {
        let contentCtrl = WKUserContentController()
        contentCtrl.addUserScript(WebBridge.buildBootstrapScript(initialState: initialBridgeState()))
        contentCtrl.add(bridge, name: WebBridge.handlerName)

        let cfg = WKWebViewConfiguration()
        cfg.userContentController = contentCtrl
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = false

        let wv = WKWebView(frame: stageView.bounds, configuration: cfg)
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.customUserAgent = (wv.value(forKey: "userAgent") as? String ?? "Mozilla/5.0") + " APLTV-Android AuraTV-iOS"
        if #available(iOS 16.4, *) {
            #if DEBUG
            wv.isInspectable = true
            #endif
        }

        stageView.addSubview(wv)
        self.webView = wv
        bridge.webView = wv
        wv.load(URLRequest(url: HelperServer.shared.appBaseURL))
    }

    private func initialBridgeState() -> [String: Any] {
        let memMB = Int(ProcessInfo.processInfo.physicalMemory >> 20)
        let size = view.bounds.size
        let insets = view.safeAreaInsets
        let mob = isMobileMode()
        let vp: [String: Any] = [
            "w": Int(max(1, size.width)),
            "h": Int(max(1, size.height)),
            "mobile": mob,
            "tv": false,
            "insets": ["t": Int(insets.top), "b": Int(insets.bottom), "l": Int(insets.left), "r": Int(insets.right)]
        ]
        return [
            "model": "Apple \(VodTrace.hardwareModel())",
            "version": VodTrace.fullAppVersion(),
            "canUhd": true,
            "isMobile": mob,
            "isWifi": isWifi,
            "memory": VodTrace.jsonString(["total": memMB, "free": max(512, memMB / 3), "small": false, "heap": 0]),
            "viewportInfo": VodTrace.jsonString(vp),
            "brightness": Double(UIScreen.main.brightness),
            "volume": Double(AVAudioSession.sharedInstance().outputVolume),
            "debridStatus": DebridClient.statusJson(),
            "duration": 0,
            "position": 0,
            "tracks": "[]",
            "current": "[]",
            "videoTracks": "{}",
            "stats": "{}"
        ]
    }

    // MARK: - Layout & Safe Areas

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        pushViewportIfNeeded()
        playerEngine?.applyLayout(viewportW: stageView.bounds.width, viewportH: stageView.bounds.height)
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        pushViewportIfNeeded(force: true)
    }

    private func pushViewportIfNeeded(force: Bool = false) {
        let w = Int(stageView.bounds.width)
        let h = Int(stageView.bounds.height)
        guard w > 0 && h > 0 else { return }
        let ins = view.safeAreaInsets
        let it = Int(ins.top.rounded())
        let ib = Int(ins.bottom.rounded())
        let il = Int(ins.left.rounded())
        let ir = Int(ins.right.rounded())
        let mob = isMobileMode()
        let key = "\(w)x\(h)|\(mob)|\(it),\(ib),\(il),\(ir)"
        if !force && key == lastViewportKey { return }
        lastViewportKey = key

        let vp: [String: Any] = [
            "w": w, "h": h, "logicalWidth": w, "mobile": mob, "tv": false,
            "insets": ["t": it, "b": ib, "l": il, "r": ir]
        ]
        let insJson = "{\"t\":\(it),\"b\":\(ib),\"l\":\(il),\"r\":\(ir)}"
        bridge?.pushSync(["isMobile": mob, "viewportInfo": VodTrace.jsonString(vp)])
        webView?.evaluateJavaScript("window.__aplViewport&&__aplViewport(\(w),\(h),\(mob),\(insJson),\(w))", completionHandler: nil)
    }

    // MARK: - WKNavigationDelegate & WKUIDelegate

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let frame = action.targetFrame else { decisionHandler(.cancel); return }
        // The trailer player lives in a subframe and has no native bridge privileges.
        if !frame.isMainFrame { decisionHandler(.allow); return }
        decisionHandler(action.request.url == HelperServer.shared.appBaseURL ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushViewportIfNeeded(force: true)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        VodTrace.log("LIFECYCLE", "WKWebView content process terminated")
        let now = Date().timeIntervalSince1970
        webRestarts = (now - webRestartAt < 120) ? webRestarts + 1 : 1
        webRestartAt = now
        playerEngine?.close()
        guard webRestarts <= 3 else { return }
        webView.configuration.userContentController.removeScriptMessageHandler(forName: WebBridge.handlerName)
        webView.removeFromSuperview()
        self.webView = nil
        makeWebView()
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        if webView === self.webView, WebBridge.trusted(frame), prompt.hasPrefix(WebBridge.syncPrefix) {
            let payload = String(prompt.dropFirst(WebBridge.syncPrefix.count))
            completionHandler(bridge.handleSyncPrompt(payload))
            return
        }
        completionHandler(nil)
    }

    // MARK: - Display, Orientation, Brightness, Volume, Network

    private func isMobileMode() -> Bool {
        displayMode != "tv"
    }

    func setDisplayMode(_ mode: String) {
        let norm = (mode == "tv" || mode == "mobile") ? mode : "auto"
        displayMode = norm
        UserDefaults.standard.set(norm, forKey: "aura_display_mode")
        DispatchQueue.main.async { [weak self] in
            self?.refreshOrientation()
            self?.setNeedsStatusBarAppearanceUpdate()
            self?.pushViewportIfNeeded(force: true)
        }
    }

    func setFullscreen(_ on: Bool) {
        videoFullscreen = on
        DispatchQueue.main.async { [weak self] in
            self?.setNeedsStatusBarAppearanceUpdate()
            self?.setNeedsUpdateOfHomeIndicatorAutoHidden()
            self?.pushViewportIfNeeded(force: true)
        }
    }

    func setOrientation(_ mode: String) {
        wantLandscape = (mode == "landscape")
        DispatchQueue.main.async { [weak self] in
            self?.refreshOrientation()
        }
    }

    private func refreshOrientation() {
        if #available(iOS 16.0, *) {
            setNeedsUpdateOfSupportedInterfaceOrientations()
            guard let scene = view.window?.windowScene else { return }
            let mask: UIInterfaceOrientationMask
            if !isMobileMode() || wantLandscape {
                mask = .landscape
            } else {
                mask = UIDevice.current.userInterfaceIdiom == .pad ? .all : .portrait
            }
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
        } else {
            let target: UIInterfaceOrientation = (!isMobileMode() || wantLandscape) ? .landscapeRight : .portrait
            UIDevice.current.setValue(target.rawValue, forKey: "orientation")
            UIViewController.attemptRotationToDeviceOrientation()
        }
    }

    func setBrightness(_ level: CGFloat) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.savedBrightness == nil { self.savedBrightness = UIScreen.main.brightness }
            UIScreen.main.brightness = max(0.01, min(1.0, level))
        }
    }

    func resetBrightness() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let orig = self.savedBrightness else { return }
            UIScreen.main.brightness = orig
            self.savedBrightness = nil
            self.bridge?.pushSync(["brightness": Double(orig)])
        }
    }

    func setVolume(_ level: Float) {
        let clamped = max(0, min(1, level))
        DispatchQueue.main.async { [weak self] in
            guard let self = self,
                  let slider = self.volumeView.subviews.first(where: { $0 is UISlider }) as? UISlider else { return }
            slider.value = clamped
        }
    }

    private func observeVolume() {
        volumeObs = AVAudioSession.sharedInstance().observe(\.outputVolume, options: [.new]) { [weak self] session, _ in
            self?.bridge?.pushSync(["volume": Double(session.outputVolume)])
        }
    }

    private func startNetworkMonitor() {
        let mon = NWPathMonitor()
        mon.pathUpdateHandler = { [weak self] path in
            let wifi = path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) || !path.isExpensive
            self?.isWifi = wifi
            self?.bridge?.pushSync(["isWifi": wifi])
        }
        mon.start(queue: DispatchQueue(label: "com.sunil2linus.auratv.net"))
        pathMonitor = mon
    }

    // MARK: - External Players (Infuse / VLC / Outplayer / VidHub)

    func openExternalPlayer(urlStr: String, title: String, subUrl: String) {
        guard let mediaURL = URL(string: urlStr), ["https", "http"].contains(mediaURL.scheme?.lowercased() ?? "") else { return }
        let unreserved = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let enc = { (s: String) in s.addingPercentEncoding(withAllowedCharacters: unreserved) ?? "" }
        var subtitle = ""
        if let sub = URL(string: subUrl), ["https", "http"].contains(sub.scheme?.lowercased() ?? "") {
            subtitle = "&sub=" + enc(subUrl)
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            var candidates: [(String, URL)] = []
            if let u = URL(string: "infuse://x-callback-url/play?url=\(enc(urlStr))\(subtitle)") { candidates.append(("Infuse", u)) }
            if let u = URL(string: "vlc-x-callback://x-callback-url/stream?url=\(enc(urlStr))") { candidates.append(("VLC", u)) }
            if let u = URL(string: "outplayer://\(urlStr)") { candidates.append(("Outplayer", u)) }
            if let u = URL(string: "vidhub://x-callback-url/play?url=\(enc(urlStr))") { candidates.append(("VidHub", u)) }

            let available = candidates.filter { UIApplication.shared.canOpenURL($0.1) }
            if available.count == 1 {
                UIApplication.shared.open(available[0].1, options: [:], completionHandler: nil)
                return
            }
            let ac = UIAlertController(title: title.isEmpty ? "Open in External Player" : title, message: nil, preferredStyle: .actionSheet)
            for (name, deepLink) in available {
                ac.addAction(UIAlertAction(title: name, style: .default) { _ in
                    UIApplication.shared.open(deepLink, options: [:], completionHandler: nil)
                })
            }
            ac.addAction(UIAlertAction(title: "Share Stream Link", style: .default) { _ in
                let share = UIActivityViewController(activityItems: [mediaURL], applicationActivities: nil)
                if let pop = share.popoverPresentationController {
                    pop.sourceView = self.view
                    pop.sourceRect = CGRect(x: self.view.bounds.midX, y: self.view.bounds.midY, width: 1, height: 1)
                }
                self.present(share, animated: true)
            })
            ac.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            if let pop = ac.popoverPresentationController {
                pop.sourceView = self.view
                pop.sourceRect = CGRect(x: self.view.bounds.midX, y: self.view.bounds.midY, width: 1, height: 1)
            }
            self.present(ac, animated: true)
        }
    }

    // MARK: - iPad Hardware Keyboard Forwarding

    private func samsungKeyCode(for key: UIKey) -> Int? {
        switch key.keyCode {
        case .keyboardUpArrow: return 38
        case .keyboardDownArrow: return 40
        case .keyboardLeftArrow: return 37
        case .keyboardRightArrow: return 39
        case .keyboardReturnOrEnter: return 13
        case .keyboardEscape: return 10009
        case .keyboardSpacebar: return 10252
        default: return nil
        }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var handled = false
        for p in presses {
            if let key = p.key, let code = samsungKeyCode(for: key) {
                webView?.evaluateJavaScript("window.__aplKey&&__aplKey('keydown',\(code),false)", completionHandler: nil)
                handled = true
            }
        }
        if !handled { super.pressesBegan(presses, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var handled = false
        for p in presses {
            if let key = p.key, let code = samsungKeyCode(for: key) {
                webView?.evaluateJavaScript("window.__aplKey&&__aplKey('keyup',\(code),false)", completionHandler: nil)
                handled = true
            }
        }
        if !handled { super.pressesEnded(presses, with: event) }
    }

    // MARK: - Scene Lifecycle Hooks

    func handleWillEnterForeground() {
        HelperServer.shared.ensureRunning()
        playerEngine?.restore()
    }

    func handleDidEnterBackground() {
        webView?.evaluateJavaScript("window.TV&&TV.shelfNow&&TV.shelfNow()", completionHandler: nil)
        resetBrightness()
        playerEngine?.suspend()
    }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        HelperServer.shared.trim("iOS memory warning")
    }

    deinit {
        pathMonitor?.cancel()
        volumeObs?.invalidate()
        if let engine = playerEngine {
            Task { @MainActor in
                engine.release()
            }
        }
        HelperServer.shared.stop()
    }
}

import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private weak var rootController: MainViewController?

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let win = UIWindow(windowScene: windowScene)
        let vc = MainViewController()
        win.rootViewController = vc
        win.makeKeyAndVisible()
        self.window = win
        self.rootController = vc
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        rootController?.handleWillEnterForeground()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        rootController?.handleDidEnterBackground()
    }
}

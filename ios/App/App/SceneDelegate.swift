import UIKit
import Capacitor

/// Ciclo de vida por escenas (UIScene). Desde iOS 27, una app compilada con el
/// SDK 27 que no lo adopta se cierra al abrirse. La ventana y el controlador
/// (MainViewController) salen de Main.storyboard vía Info.plist; aquí solo se
/// reenvían enlaces (deep links, Universal Links, Siri/Atajos) a Capacitor,
/// que antes llegaban por el AppDelegate.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        // Arranque en frío abierto por un enlace o una actividad.
        for ctx in connectionOptions.urlContexts {
            openURL(ctx)
        }
        for activity in connectionOptions.userActivities {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: activity) { _ in }
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for ctx in URLContexts {
            openURL(ctx)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity) { _ in }
    }

    private func openURL(_ ctx: UIOpenURLContext) {
        var options: [UIApplication.OpenURLOptionsKey: Any] = [:]
        if let source = ctx.options.sourceApplication { options[.sourceApplication] = source }
        options[.openInPlace] = ctx.options.openInPlace
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: ctx.url, options: options)
    }
}

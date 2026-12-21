import UIKit
import Capacitor

final class WallieBridgeViewController: CAPBridgeViewController {
    // The web app's canvas: the `themeColor` values in src/app/layout.tsx.
    static let canvas = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x11 / 255, green: 0x11 / 255, blue: 0x10 / 255, alpha: 1)
            : UIColor(red: 0xF5 / 255, green: 0xF5 / 255, blue: 0xF2 / 255, alpha: 1)
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()

        // `ios.contentInset: "always"` keeps the page clear of the status bar and home
        // indicator. Paint those strips in the canvas colour so they read as part of the
        // page in light and dark mode.
        webView?.backgroundColor = Self.canvas
        webView?.scrollView.backgroundColor = Self.canvas

        bridge?.registerPluginInstance(SameSiteWindowPlugin())
    }
}

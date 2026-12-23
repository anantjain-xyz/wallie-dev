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

        // Shown while a page loads; WallieShellViewController paints the same colour around
        // the web view, so the status bar and home indicator strips read as part of the page.
        webView?.backgroundColor = Self.canvas
        webView?.scrollView.backgroundColor = Self.canvas

        // The app has no browser toolbar, so swiping from the screen edge is the way back.
        webView?.allowsBackForwardNavigationGestures = true

        bridge?.registerPluginInstance(SameSiteWindowPlugin())
        bridge?.registerPluginInstance(FileDownloadPlugin())
    }
}

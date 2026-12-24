import UIKit
import Capacitor

final class WallieBridgeViewController: CAPBridgeViewController {
    // The web app's canvas: `--surface-canvas` in src/app/globals.css.
    static let canvas = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x11 / 255, green: 0x11 / 255, blue: 0x10 / 255, alpha: 1)
            : UIColor(red: 0xF5 / 255, green: 0xF5 / 255, blue: 0xF2 / 255, alpha: 1)
    }

    // The colour field at the top of a page: the `themeColor` values in src/app/layout.tsx.
    static let pageTop = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x22 / 255, green: 0x1C / 255, blue: 0x29 / 255, alpha: 1)
            : UIColor(red: 0xEB / 255, green: 0xE6 / 255, blue: 0xEC / 255, alpha: 1)
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()

        // Shown while a page loads; WallieShellViewController paints matching colours around
        // the web view, so the status bar and home indicator strips read as part of the page.
        webView?.backgroundColor = Self.canvas
        webView?.scrollView.backgroundColor = Self.canvas

        // The app has no browser toolbar, so swiping from the screen edge is the way back.
        webView?.allowsBackForwardNavigationGestures = true

        bridge?.registerPluginInstance(SameSiteWindowPlugin())
        bridge?.registerPluginInstance(FileDownloadPlugin())
    }
}

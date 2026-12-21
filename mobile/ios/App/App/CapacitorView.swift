import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        WallieBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Paints the area the web page does not cover (behind the status bar and home indicator,
/// which `ios.contentInset: "always"` keeps clear) in the web app's canvas colour, so it
/// reads as part of the page in light and dark mode.
final class WallieBridgeViewController: CAPBridgeViewController {
    // The web app's canvas: the `themeColor` values in src/app/layout.tsx.
    private static let canvas = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0x11 / 255, green: 0x11 / 255, blue: 0x10 / 255, alpha: 1)
            : UIColor(red: 0xF5 / 255, green: 0xF5 / 255, blue: 0xF2 / 255, alpha: 1)
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        webView?.backgroundColor = Self.canvas
        webView?.scrollView.backgroundColor = Self.canvas
    }
}

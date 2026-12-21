import UIKit
import WebKit
import Capacitor

/// Opens a link that asks for a new window (`target="_blank"`, `window.open`) in a sheet
/// inside the app when it points at Wallie's own site. Capacitor hands every new-window
/// link to Safari, which does not share the app's sign-in, so a session attachment or a
/// docs page would open signed out. Links to other sites still go to Safari.
final class SameSiteWindowPlugin: CAPPlugin, CAPBridgedPlugin {
    let jsName = "SameSiteWindow"
    let pluginMethods: [CAPPluginMethod] = []
    var identifier: String { jsName }

    override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard navigationAction.targetFrame == nil,
              let bridge,
              let url = navigationAction.request.url,
              url.scheme?.lowercased() == "https",
              let host = url.host,
              host == bridge.config.serverURL.host || bridge.config.shouldAllowNavigation(to: host),
              var presenter = bridge.viewController
        else {
            // Not a same-site new window: leave the decision to Capacitor.
            return nil
        }

        while let presented = presenter.presentedViewController {
            presenter = presented
        }

        let window = SameSiteWindowController(
            request: navigationAction.request,
            userAgentSuffix: bridge.config.appendedUserAgentString
        )
        presenter.present(UINavigationController(rootViewController: window), animated: true)
        return true
    }
}

/// A second web view on the default data store, so it shares the main web view's cookies.
private final class SameSiteWindowController: UIViewController, WKUIDelegate {
    private let request: URLRequest
    private let userAgentSuffix: String?

    init(request: URLRequest, userAgentSuffix: String?) {
        self.request = request
        self.userAgentSuffix = userAgentSuffix
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        if let userAgentSuffix {
            configuration.applicationNameForUserAgent = [configuration.applicationNameForUserAgent, userAgentSuffix]
                .compactMap { $0 }
                .joined(separator: " ")
        }

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.backgroundColor = WallieBridgeViewController.canvas
        webView.scrollView.backgroundColor = WallieBridgeViewController.canvas
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .done,
            primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) }
        )
        (view as? WKWebView)?.load(request)
    }

    // A new-window link inside the sheet loads in place.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        webView.load(navigationAction.request)
        return nil
    }

    // Without these two, `alert()` does nothing and `confirm()` always answers no.
    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }
}

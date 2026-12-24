import UIKit
import WebKit
import Capacitor

/// Hosts the Capacitor web view inside the safe area and covers it until the first page loads.
///
/// Capacitor makes the web view its controller's root view, and `ios.contentInset` can only
/// pad the page away from the status bar: WebKit never counts the bottom safe area as
/// covered, so the page ran under the home indicator and the screen's rounded corners, and
/// could be dragged up by that much. Here the web view is a child pinned to the safe area on
/// every edge. The strip above it shows the top of the page's colour field, the others the
/// canvas colour.
final class WallieShellViewController: UIViewController {
    private let bridgeController = WallieBridgeViewController()
    private let launchCover = UIImageView(image: UIImage(named: "Splash"))
    private var loadingObservation: NSKeyValueObservation?
    private var launchCoverIsUp = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = WallieBridgeViewController.canvas

        addChild(bridgeController)
        let statusBarStrip = UIView()
        statusBarStrip.backgroundColor = WallieBridgeViewController.pageTop
        statusBarStrip.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusBarStrip)
        let webView: UIView = bridgeController.view
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        let safeArea = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            statusBarStrip.topAnchor.constraint(equalTo: view.topAnchor),
            statusBarStrip.bottomAnchor.constraint(equalTo: safeArea.topAnchor),
            statusBarStrip.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            statusBarStrip.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: safeArea.topAnchor),
            webView.bottomAnchor.constraint(equalTo: safeArea.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor),
        ])
        bridgeController.didMove(toParent: self)

        showLaunchCover()
    }

    // MARK: - Launch cover

    /// Keeps the launch image on screen until the first page has loaded, so the app opens on
    /// the page instead of an empty canvas. It is laid out like LaunchScreen.storyboard, so
    /// the handover from the system's launch screen is not visible.
    private func showLaunchCover() {
        launchCover.contentMode = .scaleAspectFill
        launchCover.clipsToBounds = true
        launchCover.backgroundColor = WallieBridgeViewController.canvas
        launchCover.frame = view.bounds
        launchCover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(launchCover)
        launchCoverIsUp = true

        loadingObservation = bridgeController.webView?.observe(\.isLoading, options: [.new]) { [weak self] _, change in
            guard change.newValue == false else { return }
            DispatchQueue.main.async { self?.hideLaunchCover() }
        }
        // A slow or stalled load must not leave the app looking frozen on its launch image.
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.launchCoverLimit) { [weak self] in
            self?.hideLaunchCover()
        }
    }

    private static let launchCoverLimit: TimeInterval = 10

    private func hideLaunchCover() {
        guard launchCoverIsUp else { return }
        launchCoverIsUp = false
        loadingObservation = nil
        UIView.animate(withDuration: 0.2) {
            self.launchCover.alpha = 0
        } completion: { _ in
            self.launchCover.removeFromSuperview()
        }
    }

    // MARK: - Layout report

    #if DEBUG
    private var lastLayoutReport = ""

    /// Debug builds write where the web view sits to standard error. The simulator launch
    /// check in .github/workflows/ios.yml reads the last line and fails if the web view is
    /// not exactly the safe area.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        func whole(_ value: CGFloat) -> Int { Int(value.rounded()) }
        let web = bridgeController.view.frame
        let report = [
            "WallieLayout",
            "width=\(whole(view.bounds.width))",
            "height=\(whole(view.bounds.height))",
            "safeTop=\(whole(view.safeAreaInsets.top))",
            "safeBottom=\(whole(view.safeAreaInsets.bottom))",
            "safeLeft=\(whole(view.safeAreaInsets.left))",
            "safeRight=\(whole(view.safeAreaInsets.right))",
            "webTop=\(whole(web.minY))",
            "webBottom=\(whole(web.maxY))",
            "webLeft=\(whole(web.minX))",
            "webRight=\(whole(web.maxX))",
        ].joined(separator: " ")
        guard report != lastLayoutReport else { return }
        lastLayoutReport = report
        fputs(report + "\n", stderr)
    }
    #endif
}

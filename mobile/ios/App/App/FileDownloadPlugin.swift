import UIKit
import WebKit
import Capacitor

/// Saves a file the web app hands over as a download.
///
/// The web app saves a file by clicking a link that has a `download` attribute and points
/// at data it holds in memory (a `blob:` URL). Capacitor's navigation delegate cannot open
/// such a link and cancels it, so nothing happened. A script in the page catches those
/// clicks and posts the file's bytes here, and the share sheet takes it from there (Save to
/// Files, AirDrop, Mail and so on).
final class FileDownloadPlugin: CAPPlugin, CAPBridgedPlugin, WKScriptMessageHandler {
    let jsName = "FileDownload"
    let pluginMethods: [CAPPluginMethod] = []
    var identifier: String { jsName }

    private static let messageName = "wallieDownload"

    // Each file gets its own folder in here, so it keeps the name the web app gave it.
    private static let folder = FileManager.default.temporaryDirectory
        .appendingPathComponent("downloads", isDirectory: true)

    /// Files not yet shown: a second download can arrive while the first one's sheet is up.
    private var waiting: [URL] = []
    private weak var sheet: UIActivityViewController?

    // Runs in the page's own JavaScript world: it has to replace the `click` the web app calls.
    private static let pageScript = """
    (() => {
      const native = window.webkit?.messageHandlers?.\(messageName);
      if (!native || window.__wallieDownloads) return;
      window.__wallieDownloads = true;

      const isDownload = (anchor) =>
        anchor instanceof HTMLAnchorElement &&
        anchor.hasAttribute("download") &&
        /^(blob|data):/i.test(anchor.href);

      async function save(anchor) {
        const name = anchor.download;
        try {
          // Started before the first await: the web app revokes the URL a second later.
          const blob = await (await fetch(anchor.href)).blob();
          const dataURL = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
          native.postMessage({ name, base64: dataURL.slice(dataURL.indexOf(",") + 1) });
        } catch (error) {
          native.postMessage({ name, error: String(error) });
        }
      }

      // A tap, or click() on an anchor that is in the page, reaches this listener.
      window.addEventListener(
        "click",
        (event) => {
          const anchor = event.target instanceof Element ? event.target.closest("a[download]") : null;
          if (!isDownload(anchor)) return;
          event.preventDefault();
          void save(anchor);
        },
        true,
      );

      // click() on an anchor that was never added to the page fires no event the window sees.
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (!this.isConnected && isDownload(this)) {
          void save(this);
          return;
        }
        return click.call(this);
      };
    })();
    """

    override func load() {
        // Files stay until the next launch: the sheet can outlive its completion handler.
        try? FileManager.default.removeItem(at: Self.folder)

        guard let controller = bridge?.webView?.configuration.userContentController else { return }
        controller.add(self, name: Self.messageName)
        controller.addUserScript(
            WKUserScript(source: Self.pageScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains(Self.selfTestArgument) {
            controller.addUserScript(
                WKUserScript(source: Self.selfTestScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            )
        }
        #endif
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              isAppHost(message.frameInfo.securityOrigin.host),
              let body = message.body as? [String: Any]
        else {
            return
        }

        guard let encoded = body["base64"] as? String, let data = Data(base64Encoded: encoded) else {
            let reason = body["error"] as? String ?? "no data"
            CAPLog.print("⚡️  A download could not be read: \(reason)")
            report("failed")
            presentFailure()
            return
        }

        let name = Self.fileName(from: body["name"] as? String)
        let folder = Self.folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = folder.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
        } catch {
            CAPLog.print("⚡️  A download could not be written: \(error.localizedDescription)")
            report("failed")
            presentFailure()
            return
        }
        report("received name=\(name) bytes=\(data.count)")

        waiting.append(file)
        shareNext()
    }

    /// Shows the share sheet for the oldest waiting file, unless a sheet is still up.
    private func shareNext() {
        if let sheet, sheet.presentingViewController != nil {
            if sheet.isBeingDismissed {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.shareNext() }
            }
            return
        }
        guard !waiting.isEmpty, let presenter = topPresenter() else { return }
        let file = waiting.removeFirst()

        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // Called when the sheet closes, and also when an action inside it is cancelled and
        // the sheet stays; shareNext() tells the two apart.
        sheet.completionWithItemsHandler = { [weak self] _, _, _, _ in
            DispatchQueue.main.async { self?.shareNext() }
        }
        if let popover = sheet.popoverPresentationController, let anchor = presenter.view {
            // An iPad shows the sheet as a popover, which must be anchored somewhere.
            popover.sourceView = anchor
            popover.sourceRect = CGRect(x: anchor.bounds.midX, y: anchor.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        self.sheet = sheet
        presenter.present(sheet, animated: true) { [weak self] in
            self?.report("presented name=\(file.lastPathComponent)")
        }
    }

    /// The site, its other allowed hosts, and the bundled pages. Nothing else in the web view
    /// may hand the app a file.
    private func isAppHost(_ host: String) -> Bool {
        guard let config = bridge?.config else { return false }
        return host == config.serverURL.host || host == config.localURL.host || config.shouldAllowNavigation(to: host)
    }

    /// The last path component of the name the page asked for, so a name cannot leave its
    /// folder.
    private static func fileName(from requested: String?) -> String {
        let last = ((requested ?? "") as NSString).lastPathComponent
        let cleaned = last
            .components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters))
            .joined(separator: "-")
            .trimmingCharacters(in: CharacterSet(charactersIn: ". ").union(.whitespacesAndNewlines))
        return cleaned.isEmpty ? "download" : String(cleaned.prefix(200))
    }

    private func topPresenter() -> UIViewController? {
        var presenter = bridge?.viewController
        while let presented = presenter?.presentedViewController {
            presenter = presented
        }
        return presenter
    }

    private func presentFailure() {
        let alert = UIAlertController(title: "Couldn’t save this file", message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        topPresenter()?.present(alert, animated: true)
    }

    // MARK: - Self-test

    /// Debug builds write each download to standard error for the check in
    /// .github/workflows/ios.yml.
    private func report(_ event: String) {
        #if DEBUG
        fputs("WallieDownload \(event)\n", stderr)
        #endif
    }

    #if DEBUG
    /// Launch a debug build with this argument and it downloads two small files on its own,
    /// one each way the web app does it. CI cannot sign in, so it cannot reach a real
    /// download button. Nothing closes the first file's sheet, so the second file waits.
    private static let selfTestArgument = "-WallieDownloadSelfTest"

    private static let selfTestScript = """
    (() => {
      const link = (name) => {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob(["a,b\\n1,2\\n"], { type: "text/csv" }));
        anchor.download = name;
        return anchor;
      };
      setTimeout(() => link("self-test-detached.csv").click(), 1000);
      setTimeout(() => {
        const anchor = link("self-test-attached.csv");
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      }, 3000);
    })();
    """
    #endif
}

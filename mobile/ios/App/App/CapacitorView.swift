import SwiftUI

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> UIViewController {
        WallieShellViewController()
    }

    public func updateUIViewController(_ vc: UIViewController, context: Context) {}
}

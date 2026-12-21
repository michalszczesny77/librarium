import SwiftUI
import WebKit

/// WKWebView embedded in the MenuBarExtra panel. The web view is created and
/// retained by AppModel so the session, history, and loaded page survive
/// closing and reopening the panel.
struct WebView: NSViewRepresentable {
    @ObservedObject var model: AppModel

    func makeNSView(context: Context) -> WKWebView {
        model.webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

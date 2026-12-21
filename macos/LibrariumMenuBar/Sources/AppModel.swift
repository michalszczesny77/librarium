import AppKit
import Foundation
import SwiftUI
import WebKit

@MainActor
final class AppModel: NSObject, ObservableObject {
    static let defaultBaseURLString = "http://localhost:3001"
    private static let defaultsKey = "serverBaseURL"

    @Published var baseURLString: String
    @Published var isLoading = false
    @Published var isShowingFallback = false
    @Published var currentURL: URL?
    @Published var serverEditorVisible = false
    @Published var serverDraft = ""
    @Published var serverError: String?

    let webView: WKWebView
    private let messageProxy = ScriptMessageProxy()
    private var windowObserver: NSObjectProtocol?

    var baseURL: URL {
        URL(string: baseURLString) ?? URL(string: Self.defaultBaseURLString)!
    }

    var displayHost: String {
        guard let url = URL(string: baseURLString) else { return baseURLString }
        let host = url.host ?? baseURLString
        if let port = url.port {
            return "\(host):\(port)"
        }
        return host
    }

    var isDefaultServerSelected: Bool {
        baseURLString == Self.defaultBaseURLString
    }

    override init() {
        let environment = ProcessInfo.processInfo.environment["LIBRARIUM_URL"]
        let stored = UserDefaults.standard.string(forKey: Self.defaultsKey)
        baseURLString = Self.normalize(environment) ?? Self.normalize(stored) ?? Self.defaultBaseURLString

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        // Safari-like token: Google rejects the default WKWebView user agent ("disallowed_useragent") during OAuth sign-in.
        configuration.applicationNameForUserAgent = "Version/18.0 Safari/605.1.15"

        let controller = WKUserContentController()
        configuration.userContentController = controller
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsMagnification = false
        self.webView = webView

        super.init()

        messageProxy.owner = self
        controller.add(messageProxy, name: "librarium")
        webView.navigationDelegate = self
        webView.uiDelegate = self

        // When the panel reopens while the offline fallback is visible, retry the connection.
        windowObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didBecomeKeyNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            MainActor.assumeIsolated {
                guard let self,
                      let window = notification.object as? NSWindow,
                      window === self.webView.window,
                      self.isShowingFallback else { return }
                self.loadBase()
            }
        }

        loadBase()
    }

    // MARK: - Navigation

    func loadBase() {
        isShowingFallback = false
        isLoading = true
        serverError = nil
        let request = URLRequest(url: baseURL, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 15)
        webView.load(request)
    }

    func reload() {
        if isShowingFallback || webView.url == nil {
            loadBase()
            return
        }
        guard let scheme = webView.url?.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            loadBase()
            return
        }
        webView.reload()
    }

    func openInBrowser() {
        NSWorkspace.shared.open(browserTargetURL)
    }

    private var browserTargetURL: URL {
        guard !isShowingFallback,
              let url = webView.url,
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let base = URL(string: baseURLString),
              url.host == base.host,
              (url.port ?? defaultPort(url.scheme)) == (base.port ?? defaultPort(base.scheme)) else {
            return baseURL
        }
        return url
    }

    // MARK: - Server

    func openServerEditor() {
        serverDraft = baseURLString
        serverError = nil
        serverEditorVisible = true
    }

    func cancelServerEditor() {
        serverEditorVisible = false
        serverError = nil
    }

    func applyServer(_ raw: String) {
        guard let normalized = Self.normalize(raw) else {
            serverError = "Enter a valid address, for example http://localhost:3001"
            return
        }
        serverError = nil
        serverEditorVisible = false
        serverDraft = normalized
        baseURLString = normalized
        UserDefaults.standard.set(normalized, forKey: Self.defaultsKey)
        loadBase()
    }

    static func normalize(_ raw: String?) -> String? {
        guard var text = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            return nil
        }
        if !text.contains("://") {
            text = "http://" + text
        }
        guard var components = URLComponents(string: text),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host, !host.isEmpty else {
            return nil
        }
        components.scheme = scheme
        components.fragment = nil
        if components.path == "/" {
            components.path = ""
        }
        guard let url = components.url else { return nil }
        let result = url.absoluteString
        return result.hasSuffix("/") ? String(result.dropLast()) : result
    }

    // MARK: - Fallback (server unavailable)

    private func showFallback(failedURL: URL, reason: String) {
        isLoading = false
        currentURL = nil
        isShowingFallback = true
        let isLocalServer = sameOrigin(failedURL, baseURL)
        let html = FallbackPage.html(
            attemptedURL: failedURL.absoluteString,
            reason: reason,
            isLocalServer: isLocalServer
        )
        webView.loadHTMLString(html, baseURL: nil)
    }

    private func handleNavigationFailure(_ error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 { return }

        let failingURL = (nsError.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? webView.url ?? baseURL
        if failingURL.scheme == "about" { return }

        showFallback(failedURL: failingURL, reason: Self.failureReason(for: nsError))
    }

    private func sameOrigin(_ lhs: URL, _ rhs: URL) -> Bool {
        lhs.scheme?.lowercased() == rhs.scheme?.lowercased()
            && lhs.host?.lowercased() == rhs.host?.lowercased()
            && (lhs.port ?? defaultPort(lhs.scheme)) == (rhs.port ?? defaultPort(rhs.scheme))
    }

    private func defaultPort(_ scheme: String?) -> Int? {
        switch scheme?.lowercased() {
        case "http": return 80
        case "https": return 443
        default: return nil
        }
    }

    private static func failureReason(for error: NSError) -> String {
        switch (error.domain, error.code) {
        case (NSURLErrorDomain, NSURLErrorCannotConnectToHost):
            return "The server is not responding."
        case (NSURLErrorDomain, NSURLErrorCannotFindHost):
            return "Host not found."
        case (NSURLErrorDomain, NSURLErrorTimedOut):
            return "The server timed out."
        case (NSURLErrorDomain, NSURLErrorNotConnectedToInternet):
            return "No internet connection."
        case (NSURLErrorDomain, NSURLErrorNetworkConnectionLost):
            return "The connection to the server was interrupted."
        case (NSURLErrorDomain, NSURLErrorAppTransportSecurityRequiresSecureConnection):
            return "The HTTP connection was blocked by the system."
        default:
            return "Could not load the page."
        }
    }

    // MARK: - External links (target=_blank, window.open)

    func openExternally(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else { return }
        NSWorkspace.shared.open(url)
    }

    func handleScriptMessage(_ body: Any) {
        guard let command = body as? String else { return }
        switch command {
        case "retry":
            loadBase()
        case "open-browser":
            openInBrowser()
        default:
            break
        }
    }

    // MARK: - JavaScript dialogs

    private func presentJavaScriptAlert(message: String, completion: @escaping () -> Void) {
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Librarium"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        present(alert) { _ in completion() }
    }

    private func presentJavaScriptConfirm(message: String, completion: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Librarium"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        present(alert) { response in completion(response == .alertFirstButtonReturn) }
    }

    private func present(_ alert: NSAlert, completion: @escaping (NSApplication.ModalResponse) -> Void) {
        NSApp.activate(ignoringOtherApps: true)
        if let window = webView.window {
            alert.beginSheetModal(for: window, completionHandler: completion)
        } else {
            completion(alert.runModal())
        }
    }
}

// MARK: - WKNavigationDelegate

extension AppModel: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if !isShowingFallback {
            isLoading = true
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if !isShowingFallback {
            currentURL = webView.url
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoading = false
        currentURL = isShowingFallback ? nil : webView.url
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        isLoading = false
        if isShowingFallback {
            showFallback(failedURL: baseURL, reason: "The page process was terminated.")
        } else {
            webView.reload()
        }
    }
}

// MARK: - WKUIDelegate

extension AppModel: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // Open window.open and target=_blank links (for example PDF note attachments) in the system browser.
        if let url = navigationAction.request.url {
            openExternally(url)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        presentJavaScriptAlert(message: message, completion: completionHandler)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        presentJavaScriptConfirm(message: message, completion: completionHandler)
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.title = "Choose a file"
        panel.prompt = "Choose"
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        // The web layer validates the file type (JPG, PNG, WebP, GIF, and PDF).
        NSApp.activate(ignoringOtherApps: true)
        if let window = webView.window {
            panel.beginSheetModal(for: window) { response in
                completionHandler(response == .OK ? panel.urls : nil)
            }
        } else {
            let response = panel.runModal()
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }
}

// MARK: - WKScriptMessageHandler

final class ScriptMessageProxy: NSObject, WKScriptMessageHandler {
    weak var owner: AppModel?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let command = message.body as? String else { return }
        Task { @MainActor [weak owner] in
            owner?.handleScriptMessage(command)
        }
    }
}

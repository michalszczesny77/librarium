import SwiftUI
import Capacitor
import WebKit

final class LibrariumBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        configureWebView()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        configureWebView()
    }

    private func configureWebView() {
        guard let webView = webView else { return }
        // Przezroczyste tlo WebView: w dark mode nie przebija jasny kolor z konfiguracji,
        // a tresc (CSS) sama maluje tlo pod paskiem statusu.
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        // Przywracamy natywny rubber-band na gorze i na dole strony (Capacitor domyslnie wylacza).
        webView.scrollView.bounces = true
        webView.scrollView.alwaysBounceVertical = true
        if #available(iOS 26.0, *) {
            // iOS 26+ rysuje "scroll edge effect" (jasna poswiata/pas przy krawedzi) nad trescia.
            webView.scrollView.topEdgeEffect.isHidden = true
            webView.scrollView.bottomEdgeEffect.isHidden = true
            webView.scrollView.leftEdgeEffect.isHidden = true
            webView.scrollView.rightEdgeEffect.isHidden = true
        }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        LibrariumBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

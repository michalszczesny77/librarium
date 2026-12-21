import Foundation

/// Local HTML page shown in the WKWebView when the Librarium server is unavailable.
enum FallbackPage {
    static func html(attemptedURL: String, reason: String, isLocalServer: Bool) -> String {
        let headline = isLocalServer ? "Librarium server is offline" : "Could not load the page"
        let message = isLocalServer
            ? "Start the Librarium server on your Mac (npm start) and try again."
            : "Check your network connection and try again."
        let url = escape(attemptedURL)
        let detail = escape(reason)
        return """
        <!doctype html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Librarium</title>
        <style>
        :root {
          color-scheme: light dark;
          --bg: #FAFAF8;
          --surface: #FFFFFF;
          --text: #1B1B19;
          --muted: #6C6B66;
          --border: rgba(27, 27, 25, 0.10);
          --accent: #0B67D0;
          --accent-text: #FFFFFF;
          --shadow: 0 12px 32px rgba(20, 20, 18, 0.08);
        }
        @media (prefers-color-scheme: dark) {
          :root {
            --bg: #10100F;
            --surface: #1C1C1A;
            --text: #F4F3EF;
            --muted: #A09E97;
            --border: rgba(244, 243, 239, 0.12);
            --accent: #62AEFF;
            --accent-text: #0A0A09;
            --shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
          }
        }
        * { box-sizing: border-box; }
        html, body { height: 100%; margin: 0; }
        body {
          background: var(--bg);
          color: var(--text);
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
          -webkit-font-smoothing: antialiased;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 28px;
        }
        .card {
          width: 100%;
          max-width: 320px;
          background: var(--surface);
          border: 1px solid var(--border);
          border-radius: 20px;
          box-shadow: var(--shadow);
          padding: 28px 24px 24px;
          text-align: center;
        }
        .mark {
          width: 64px;
          height: 64px;
          margin: 0 auto 18px;
          border-radius: 15px;
          background: linear-gradient(180deg, #3E97FF 0%, #0B67D0 100%);
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 6px 16px rgba(11, 103, 208, 0.28);
        }
        h1 {
          margin: 0 0 8px;
          font-size: 20px;
          line-height: 1.25;
          font-weight: 700;
          letter-spacing: -0.02em;
        }
        p.lead {
          margin: 0 0 18px;
          font-size: 14px;
          line-height: 1.5;
          color: var(--muted);
        }
        .actions {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        button {
          font: inherit;
          font-size: 13px;
          font-weight: 600;
          border-radius: 10px;
          padding: 10px 14px;
          cursor: pointer;
          border: 1px solid transparent;
          transition: opacity 0.15s ease, background 0.15s ease;
        }
        button.primary {
          background: var(--accent);
          color: var(--accent-text);
        }
        button.primary:hover { opacity: 0.9; }
        button.primary:disabled { opacity: 0.6; cursor: default; }
        button.secondary {
          background: transparent;
          color: var(--text);
          border-color: var(--border);
        }
        button.secondary:hover { background: rgba(127, 127, 127, 0.08); }
        .detail {
          margin: 18px 0 0;
          padding-top: 14px;
          border-top: 1px solid var(--border);
          font-family: "SF Mono", ui-monospace, Menlo, monospace;
          font-size: 10.5px;
          line-height: 1.5;
          color: var(--muted);
          word-break: break-word;
          text-align: left;
        }
        .detail span { display: block; }
        </style>
        </head>
        <body>
        <main class="card">
          <div class="mark" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 6.5C10.4 5.2 8.2 4.5 5.5 4.5H3.5v12.5H6c2.4 0 4.4.6 6 1.7 1.6-1.1 3.6-1.7 6-1.7h2.5V4.5H18.5c-2.7 0-4.9.7-6.5 2z"/>
              <path d="M12 6.5v12.2"/>
            </svg>
          </div>
          <h1>\(escape(headline))</h1>
          <p class="lead">\(escape(message))</p>
          <div class="actions">
            <button class="primary" type="button" onclick="retry(this)">Try again</button>
            <button class="secondary" type="button" onclick="send('open-browser')">Open in browser</button>
          </div>
          <div class="detail">
            <span>Address: \(url)</span>
            <span>Reason: \(detail)</span>
          </div>
        </main>
        <script>
        function send(action) {
          try { window.webkit.messageHandlers.librarium.postMessage(action); } catch (e) {}
        }
        function retry(button) {
          button.disabled = true;
          button.textContent = 'Connecting...';
          send('retry');
        }
        </script>
        </body>
        </html>
        """
    }

    private static func escape(_ text: String) -> String {
        text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }
}

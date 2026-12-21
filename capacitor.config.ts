import type { CapacitorConfig } from '@capacitor/cli'

// iOS app (Capacitor, SPM) loads the static build from dist-mobile.
// No server.url: the WebView serves local files offline (capacitor://localhost).
const config: CapacitorConfig = {
  appId: 'app.librarium.mobile',
  appName: 'Librarium',
  webDir: 'dist-mobile',
  backgroundColor: '#fafaf8',
  server: {
    androidScheme: 'https',
  },
  ios: {
    // Safe area is handled by CSS (env(safe-area-inset-*)), so no extra UIKit inset.
    contentInset: 'never',
    backgroundColor: '#fafaf8',
  },
}

export default config

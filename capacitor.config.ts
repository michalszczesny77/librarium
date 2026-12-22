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
  plugins: {
    // Manual OTA flow: the app checks GitHub Releases and asks before applying.
    CapacitorUpdater: {
      autoUpdate: false,
      statsUrl: '',
      appReadyTimeout: 15000,
      resetWhenUpdate: true,
    },
  },
}

export default config

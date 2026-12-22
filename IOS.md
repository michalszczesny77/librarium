# Librarium on iPhone (Capacitor and Xcode)

This guide builds and runs the native iOS app for Librarium. The app uses Capacitor 9 with Swift Package Manager (no CocoaPods), the bundle identifier `app.librarium.mobile`, and the display name `Librarium`.

You do not need Xcode to use Librarium on iPhone: the web build works as a PWA. See the PWA section at the end of this document.

## Requirements

- A Mac with Xcode installed and its license accepted.
- An Apple ID added to Xcode. A free Apple account is enough for local development; the signature expires after 7 days and you rebuild from Xcode to reinstall.
- Node.js 20 or newer (22 or newer recommended) and npm.
- An iPhone with a cable, or the same Apple ID on the iPhone and the Mac.
- Optional: a simulator runtime in Xcode.

## 1. Build the mobile bundle

From the repository root:

```bash
npm install
npm run build:mobile
```

What `npm run build:mobile` does (`scripts/build-mobile.ts`):

1. Runs a Vite build into `dist-mobile/` (includes covers, icons, manifest, and service worker).
2. Creates `dist-mobile/mobile-snapshot.json` from `data/library.json` and `data/notes/`, including `shelves`, `shelfOrder`, and `archive`.
3. Copies attachments from `data/note-attachments/` into `dist-mobile/note-attachments/`.
4. Runs `cap sync ios`, which copies the bundle and Capacitor plugins into `ios/App/App/public/`.

Run `npm install` before opening Xcode. The Swift Package Manager project in `ios/App/CapApp-SPM` links to packages in `node_modules`.

When `data/library.json` does not exist yet, start the app once on your computer (`npm run dev` or `npm start`) so the demo seed is created.

The mobile build reads `.env.local` if it exists, so your Supabase settings are included in the bundle when configured.

## 2. Open the Xcode project

```bash
open ios/App/App.xcodeproj
```

Wait for Xcode to resolve Swift packages (Capacitor, App, Browser, LocalNotifications, Preferences, and related packages). Open `App.xcodeproj`, not `Package.swift`.

## 3. Signing and team

1. In Xcode, select the **App** project and the **App** target.
2. Open **Signing & Capabilities**.
3. Enable **Automatically manage signing**.
4. Choose your **Personal Team** under **Team**. If the list is empty, open Xcode -> Settings -> Accounts, add your Apple ID, then return to the Team menu.
5. The project uses the bundle identifier `app.librarium.mobile`. If that identifier is already taken by another Apple account, change it to a unique identifier of your own. If you change it, also update the URL scheme in `ios/App/App/Info.plist` and the callback URLs in `capacitor.config.ts`, `src/lib/supabase.ts`, `src/lib/cloud.ts`, and Supabase Authentication -> URL Configuration.

## 4. Run on an iPhone or simulator

1. Connect your iPhone, unlock it, and trust the computer.
2. If Xcode asks, enable **Developer Mode** on the iPhone under Settings -> Privacy & Security -> Developer Mode, then restart the phone.
3. Select your device (or a simulator) in the Xcode toolbar.
4. Press **Run** (Cmd+R). Xcode builds and installs the app.
5. On the first launch on a physical device, trust the developer certificate under Settings -> General -> VPN & Device Management, then open Librarium from the home screen.

## How the app works

- The web interface is loaded from the bundled `dist-mobile/` files through Capacitor.
- On first launch without a signed-in session, the login screen offers **Sign in with Google** when Supabase is configured, plus **Browse offline copy** to view the bundled snapshot in read-only mode.
- The offline copy is read-only. Mutations are blocked with an offline message.
- Local profile and notification preferences are stored on the device with `@capacitor/preferences` or `localStorage`.
- Native notifications remind you when the development signature is about to expire.

## Google sign-in on iOS

Google OAuth opens in the system browser through `@capacitor/browser` and returns through the custom URL scheme `app.librarium.mobile://auth-callback` using `@capacitor/app`.

Configure Supabase Authentication -> URL Configuration with:

```text
capacitor://localhost/**
app.librarium.mobile://auth-callback
```

If sign-in does not return to the app, check those entries, rebuild with `npm run build:mobile`, and try again. You can always use **Browse offline copy** or sign in through the web build.

## Native appearance fix

`ios/App/App/CapacitorView.swift` defines `LibrariumBridgeViewController`, mounted from `App.swift`. It makes the WebView and scroll view backgrounds transparent, enables vertical bounce, and hides the iOS 26+ scroll edge effects so the dark theme has no light glow at the top of the screen.

## Over-the-air updates

The iOS app checks for new web bundles on launch and when it returns to the foreground. When a newer bundle is available, it shows an **Update available** dialog; **Update now** downloads the bundle and reloads the app.

- The `Publish iOS OTA bundle` workflow (`.github/workflows/ota.yml`) runs on every push to `main`. It runs the API smoke test, builds `dist-mobile` with `npm run build:mobile`, zips it as `librarium-mobile-bundle.zip`, publishes a GitHub Release tagged `ota-<version>` (version `1.0.<run_number>`), and updates `latest.json` on the `ota-manifest` branch.
- The workflow needs repository Actions variables `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (the public project URL and publishable key) so cloud mode stays enabled in OTA builds. Without local `data/`, the workflow creates the neutral demo seed for the offline snapshot.
- The app reads `latest.json` from the `ota-manifest` branch through `raw.githubusercontent.com` (version, bundle URL, SHA-256 checksum) and applies the bundle with `@capgo/capacitor-updater` in manual mode (`autoUpdate: false`). `VITE_BUILD_VERSION` is embedded in the JS bundle to detect whether the running build is already current, and the SHA-256 checksum is verified before the bundle is extracted.
- The plugin calls `notifyAppReady()` after the bundle loads. If a downloaded bundle does not become ready within `appReadyTimeout`, the plugin rolls back to the previous working bundle.
- OTA updates cover the web layer only (JS, CSS, HTML, images, snapshot). Changes to Swift code, `Info.plist`, Capacitor plugins, or the app icon still require a new Xcode build and reinstall.
- A free Apple ID development signature still expires after 7 days; OTA cannot bypass that. Use a paid developer account for longer-lived installs.

## Troubleshooting

- **Xcode says packages are missing**: run `npm install` in the repository root, then reopen `App.xcodeproj` and let Xcode resolve packages again.
- **Bundle identifier is unavailable**: change it in Xcode Signing & Capabilities and update the URL scheme and OAuth redirect URLs as described above.
- **App expires after 7 days**: this is normal for a free Apple ID. Rebuild and run from Xcode to reinstall. A paid Apple Developer account avoids the 7-day limit.
- **Sign-in does not return to the app**: verify Redirect URLs in Supabase and rebuild `npm run build:mobile`.
- **The app shows an old library**: run `npm run build:mobile` again after changing books or notes in the web app.
- **The simulator opens slowly after install**: wait 10 to 12 seconds on a cold start.

## PWA instead of Xcode

The PWA needs no signing or Apple Developer account:

1. Run `npm run build && npm start` on your Mac.
2. Find your Mac IP address, for example with `ipconfig getifaddr en0`.
3. On the iPhone in Safari, open `http://<your-mac-ip>:3001` on the same Wi-Fi network.
4. Tap **Share -> Add to Home Screen**.

For optional cloud sync, add `http://<your-mac-ip>:3001/**` to Supabase Redirect URLs as described in `SUPABASE_SETUP.md`.

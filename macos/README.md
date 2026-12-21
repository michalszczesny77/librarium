# Librarium for macOS (menu bar app)

A small native SwiftUI app for macOS 14 and newer. It lives in the menu bar as a books icon and opens a 420 x 720 panel with a `WKWebView` running the same Librarium web app as the browser, including optional Google sign-in and Supabase sync.

- Bundle ID: `app.librarium.menubar`
- App name: `Librarium`
- `LSUIElement = true`: no Dock icon and no Cmd+Tab entry; the app lives in the menu bar.
- Panel: `MenuBarExtra` with `.menuBarExtraStyle(.window)`.
- Signing: ad-hoc with `codesign --force --deep --sign -`, no Apple certificate or notarization required.

## Structure

```text
macos/
  README.md
  build.sh                          # xcodegen + xcodebuild + ad-hoc signing + copy
  LibrariumMenuBar/
    project.yml                     # xcodegen project (macOS 14+)
    Info.plist                      # LSUIElement, ATS, local network usage description
    Resources/AppIcon.icns          # app icon
    Sources/
      LibrariumApp.swift            # MenuBarExtra + window
      PanelView.swift               # 420 x 720 panel, toolbar, server address editor
      WebView.swift                 # NSViewRepresentable with WKWebView
      AppModel.swift                # navigation, server address, fallback, WKWebView delegate
      FallbackPage.swift            # local HTML when the server is unavailable
```

## Requirements

- macOS 14 or newer.
- Full Xcode installed (for example `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`).
- `xcodegen`, for example installed with `brew install xcodegen` (default lookup path is `/opt/homebrew/bin/xcodegen`; override with `XCODEGEN`).
- A running Librarium server on port 3001: from the repository root run `npm start` after `npm run build`. The default address is `http://localhost:3001`.

## Build

Simplest:

```bash
./macos/build.sh
```

The script generates the project from `project.yml`, builds in Release with `xcodebuild`, signs ad-hoc, and copies `Librarium.app` to `macos/Librarium.app` and `~/Applications/Librarium.app`.

Manual build:

```bash
cd macos/LibrariumMenuBar
/opt/homebrew/bin/xcodegen generate --spec project.yml
cd ../..
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild \
  -project macos/LibrariumMenuBar/LibrariumMenuBar.xcodeproj \
  -scheme LibrariumMenuBar \
  -configuration Release \
  -derivedDataPath "$TMPDIR/librarium-macos-derived" \
  build
cp -R "$TMPDIR/librarium-macos-derived/Build/Products/Release/Librarium.app" macos/Librarium.app
codesign --force --deep --sign - macos/Librarium.app
```

`macos/Librarium.app` is a local build artifact and is ignored by git.

## Run

```bash
open ~/Applications/Librarium.app
```

A books icon appears in the menu bar. If the menu bar is crowded, the icon may be hidden; drag it with Cmd or use a menu bar manager.

- Click the icon to open the 420 x 720 panel.
- Click outside the panel to close it; the app stays in the menu bar.
- Toolbar buttons: **Refresh**, **Open in Browser**, and **Quit Librarium**.
- The server menu lets you switch between `localhost:3001 (default)` and **Custom address...**. Custom addresses accept `http` and `https`; a missing scheme is completed to `http://`. The choice is saved in `UserDefaults` under `app.librarium.menubar` with key `serverBaseURL`.
- For testing, override the address with the `LIBRARIUM_URL` environment variable:

```bash
LIBRARIUM_URL=http://localhost:59999 ./macos/Librarium.app/Contents/MacOS/Librarium
```

The override is not saved to `UserDefaults`.

## Google sign-in and cloud sync

The panel loads the same web app as the browser (a build from `dist/` with Supabase configuration). The session is stored in the default WKWebView website data store, so it survives closing and reopening the panel. It is a separate session from Safari and from the iPhone app; sign in once in each app.

For the default address, add this entry to Supabase Authentication -> URL Configuration -> Redirect URLs:

```text
http://localhost:3001/**
```

Without this, Supabase returns to the Site URL after sign-in instead of the panel. If you use a custom URL, add its origin to the Redirect URLs as well.

## Offline fallback

When the server is not running, the panel shows a local fallback page with:

- A **Librarium server is offline** headline for a local server failure, or **Could not load the page** for another failure.
- **Try again** and **Open in browser** buttons.
- The attempted address and the reason for the failure.

## Info.plist notes

- `NSAppTransportSecurity` allows HTTP for local and custom servers. Keep this in mind if you point the app at a public server; HTTPS is recommended.
- `NSLocalNetworkUsageDescription` explains why the app may ask for local network permission. `localhost` does not require permission.
- Do not expose this app or port 3001 publicly without additional protection.

## Troubleshooting

- **Cannot connect**: make sure `npm start` is running and serving on port 3001, and that you built the web app with `npm run build`.
- **Sign-in does not return to the panel**: add `http://localhost:3001/**` to Supabase Redirect URLs.
- **Server address changed**: open the server menu and choose **Custom address...**.
- **`xcodegen` not found**: install it with `brew install xcodegen` or set `XCODEGEN` to its path. The script falls back to the existing Xcode project if `xcodegen` is missing.

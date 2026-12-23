# Jamming Android App (WebView Wrapper)

Lightweight native Android WebView wrapper for [Jamming](https://jamming-lsy7.onrender.com) (`com.onrender.jamming.app`) with built-in cross-site video syncing (including nested cross-origin iframes like `hdplay4u.tv` and `playdrive.vip`), popup/ad-tab blocking, fullscreen video rotation, and zero extensions needed.

## Build the APK in Android Studio

1. Open **Android Studio**.
2. Click **Open** and select this `android/` folder.
3. Wait for Gradle Sync to finish (Android Studio downloads Gradle `8.10.2` and the Android SDK dependencies automatically if needed). Make sure **Android SDK Platform 35** and **JDK 17** are selected in **File → Settings → Build, Execution, Deployment → Build Tools → Gradle**.
4. Build the APK:
   - **Build → Build Bundle(s) / APK(s) → Build APK(s)**
5. When finished, click **locate** in the notification, or find the APK at:
   - `android/app/build/outputs/apk/debug/app-debug.apk`
6. Install on any Android phone or tablet (Android 7.0 / API 24+).

> Tip: To produce a signed installable release APK, use **Build → Generate Signed Bundle / APK... → APK**.

## Testing Against a Local Backend (Emulator)

Open `app/src/main/java/com/onrender/jamming/app/MainActivity.kt` and change the constant at the top of `MainActivity`:

```kotlin
const val JAMMING_URL = "http://10.0.2.2:3000"
```

Cleartext HTTP is already allowed only for `10.0.2.2`, `localhost`, and `127.0.0.1` in `app/src/main/res/xml/network_security_config.xml`. Production traffic remains HTTPS-only.

## How Video Sync Works

- `app/src/main/assets/video-hook.js` is copied from `../Extension/video-hook.js` (and the Gradle `syncVideoHook` task keeps it updated automatically on every build when `../Extension/video-hook.js` is present).
- On modern Android System WebView (AndroidX WebKit `DOCUMENT_START_SCRIPT` + `WEB_MESSAGE_LISTENER`), `MainActivity` injects `video-hook.js` into **all frames** (including nested cross-origin iframes) and exposes the exact `window.JammingNativeBridge` contract expected by `frontend/js/main.js` **only** in the Jamming main frame.
- Older WebViews without those features fall back automatically to `@JavascriptInterface` (`JammingAndroidHost`) plus `onPageFinished` `evaluateJavascript(...)` injection.
- Deploy the optional `if (window.JammingNativeBridge)` block in `frontend/js/main.js` to `https://jamming-lsy7.onrender.com` (or test via `http://10.0.2.2:3000`) for two-way room sync to connect.

## Notes

- **Popup & redirect blocking:** `setSupportMultipleWindows(false)`, `javaScriptCanOpenWindowsAutomatically = false`, `onCreateWindow` returning `false`, and `shouldOverrideUrlLoading` block ad tabs, external main-frame redirects, and `intent://`/`market://` app redirects.
- **Debugging:** `WebView.setWebContentsDebuggingEnabled(true)` is enabled for development testing (inspect via `chrome://inspect`). Consider guarding it with `BuildConfig.DEBUG` before publishing externally.
- **Framing headers:** Unlike Chrome's `declarativeNetRequest` (`Extension/rules.json`) and Electron's `onHeadersReceived`, Android's `WebViewClient.shouldInterceptRequest` cannot strip `X-Frame-Options` / `CSP frame-ancestors` headers without re-fetching every stream response manually, so third-party embeds must allow framing to render inside the WebView.

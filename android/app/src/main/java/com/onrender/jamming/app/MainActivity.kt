package com.onrender.jamming.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    companion object {
        // Switch to "http://10.0.2.2:3000" for Android emulator local backend testing
        const val JAMMING_URL = "https://cliko.cc"
        private val ALLOWED_JAMMING_HOSTS = setOf(
            "cliko.cc",
            "www.cliko.cc",
            "jamming-lsy7.onrender.com"
        )
        private val ALLOWED_JAMMING_ORIGINS = setOf(
            "https://cliko.cc",
            "https://www.cliko.cc",
            "https://jamming-lsy7.onrender.com"
        )

        private const val INTERNAL_BUS_NAME = "__JammingInternalBus"
        private const val LEGACY_HOST_NAME = "JammingAndroidHost"
        private const val PING_TIMEOUT_MS = 250L
        private const val SYNC_FALLBACK_TIMEOUT_MS = 250L
        private const val MAX_TRACKED_FRAMES = 64

        private val VALID_INCOMING_ACTIONS = setOf(
            "ext-ready", "ready", "play", "pause", "seek", "timeupdate"
        )
        private val VALID_SYNC_COMMANDS = setOf("play", "pause", "seek")
    }

    private data class SubframeEntry(
        val frameId: String,
        val replyProxy: JavaScriptReplyProxy
    )

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var fullscreenContainer: FrameLayout

    private val mainHandler = Handler(Looper.getMainLooper())
    private val jammingOrigin: String by lazy { normalizeOrigin(Uri.parse(JAMMING_URL)) }
    private val jammingHost: String by lazy { Uri.parse(JAMMING_URL).host?.lowercase().orEmpty() }
    private val videoHookCode: String by lazy { loadVideoHookFromAssets() }

    private var useModernWebMessageBridge = false
    private var mainFrameReplyProxy: JavaScriptReplyProxy? = null
    private val subframes = LinkedHashMap<String, SubframeEntry>()
    private var activeFrameId: String? = null
    private var isolationEnabled = true

    private var pingSeq = 0L
    private var pendingPingRunnable: Runnable? = null
    private var pendingPingTargetId: String? = null
    private var pendingSwitchCandidateId: String? = null
    private var pendingSwitchEvent: JSONObject? = null

    private var syncSeq = 0L
    private var pendingSyncFallbackRunnable: Runnable? = null

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var pendingPermissionRequest: PermissionRequest? = null

    private val mediaPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { permissions ->
        val request = pendingPermissionRequest
        pendingPermissionRequest = null
        if (request == null) return@registerForActivityResult

        val allowedResources = filterAllowedMediaResources(request.resources)
        val allGranted = permissions.isNotEmpty() &&
            permissions.values.all { it } &&
            allowedResources.isNotEmpty() &&
            getMissingMediaPermissions(allowedResources).isEmpty()

        runOnUiThread {
            if (allGranted) {
                request.grant(allowedResources)
            } else {
                request.deny()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        setContentView(R.layout.activity_main)
        rootContainer = findViewById(R.id.root_container)
        webView = findViewById(R.id.jamming_webview)
        fullscreenContainer = findViewById(R.id.fullscreen_container)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            if (customView != null) {
                view.setPadding(0, 0, 0, 0)
            } else {
                val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
                view.setPadding(systemBars.left, systemBars.top, systemBars.right, systemBars.bottom)
            }
            insets
        }

        val isDebuggable = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(isDebuggable)
        AdBlocker.init(this)

        configureWebView()
        installNativeSyncBridge()
        setupBackNavigation()

        val callbackUrl = resolveLaunchUrl(intent)
        when {
            callbackUrl != null -> webView.loadUrl(callbackUrl)
            savedInstanceState == null -> webView.loadUrl(JAMMING_URL)
            else -> webView.restoreState(savedInstanceState)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val callbackUrl = resolveLaunchUrl(intent) ?: return
        webView.loadUrl(callbackUrl)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.setBackgroundColor(Color.parseColor("#10162F"))
        // Clear stale cached ad scripts without touching cookies or localStorage
        webView.clearCache(true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            loadWithOverviewMode = true
            useWideViewPort = true
        }

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url
                if (uri != null) {
                    val host = uri.host?.lowercase().orEmpty()
                    if (host.isNotEmpty() && host != jammingHost && host !in ALLOWED_JAMMING_HOSTS) {
                        Log.d("JammingNet", "HOST: $host | URL: $uri")
                    }
                    if (AdBlocker.shouldBlock(uri, jammingHost)) {
                        return AdBlocker.emptyResponse()
                    }
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url ?: return true
                val scheme = uri.scheme?.lowercase() ?: return true

                if (request.isForMainFrame) {
                    if (isGoogleOAuthUri(uri)) {
                        try {
                            CustomTabsIntent.Builder()
                                .build()
                                .launchUrl(this@MainActivity, prepareGoogleOAuthUri(uri))
                        } catch (_: ActivityNotFoundException) {
                            // No browser available to handle Custom Tabs
                        }
                        return true
                    }

                    if (AdBlocker.shouldBlock(uri, jammingHost)) {
                        return true
                    }

                    // Keep the user inside Jamming/Cliko; block external ad redirects
                    return !isAllowedJammingOrigin(uri)
                }

                // Allow normal web iframe navigations (e.g. hdplay4u.tv, playdrive.vip)
                // Block known ad/popunder hosts and custom app-redirect schemes
                if (AdBlocker.shouldBlock(uri, jammingHost)) {
                    return true
                }
                return scheme != "http" && scheme != "https" && scheme != "about" && scheme != "blob" && scheme != "data"
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (url != null && isAllowedJammingOrigin(Uri.parse(url))) {
                    CookieManager.getInstance().flush()
                } else if (url != null) {
                    view.evaluateJavascript(buildSubframeAdBlockScript(), null)
                }
                if (!useModernWebMessageBridge && url != null) {
                    // Fallback injection for older WebViews lacking DOCUMENT_START_SCRIPT
                    val script = buildLegacyInjectionScript(jammingOrigin, videoHookCode)
                    view.evaluateJavascript(script, null)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                // Block popup ads and redirect tabs
                return false
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) {
                    callback?.onCustomViewHidden()
                    return
                }
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }

                customView = view
                customViewCallback = callback
                webView.visibility = View.GONE
                fullscreenContainer.visibility = View.VISIBLE
                fullscreenContainer.addView(
                    view,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )

                requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR
                rootContainer.setPadding(0, 0, 0, 0)
                setSystemBarsVisible(false)
            }

            override fun onHideCustomView() {
                exitFullscreenVideo()
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                if (!isTrustedMediaOrigin(request.origin)) {
                    runOnUiThread { request.deny() }
                    return
                }

                val allowedResources = filterAllowedMediaResources(request.resources)
                if (allowedResources.isEmpty()) {
                    runOnUiThread { request.deny() }
                    return
                }

                val missingPermissions = getMissingMediaPermissions(allowedResources)
                if (missingPermissions.isEmpty()) {
                    runOnUiThread { request.grant(allowedResources) }
                } else {
                    pendingPermissionRequest?.let { stale ->
                        runOnUiThread { stale.deny() }
                    }
                    pendingPermissionRequest = request
                    mediaPermissionLauncher.launch(missingPermissions.toTypedArray())
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                if (request != null && pendingPermissionRequest === request) {
                    pendingPermissionRequest = null
                }
            }
        }
    }

    private fun installNativeSyncBridge() {
        val supportsModern =
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

        useModernWebMessageBridge = supportsModern

        if (supportsModern) {
            WebViewCompat.addWebMessageListener(
                webView,
                INTERNAL_BUS_NAME,
                setOf("*")
            ) { _, message, sourceOrigin, isMainFrame, replyProxy ->
                val raw = message.data ?: return@addWebMessageListener
                handleBusMessage(raw, sourceOrigin, isMainFrame, replyProxy)
            }

            val startScript = buildDocumentStartScript(jammingOrigin, videoHookCode)
            WebViewCompat.addDocumentStartJavaScript(webView, startScript, setOf("*"))
        } else {
            webView.addJavascriptInterface(LegacyJavascriptBridge(), LEGACY_HOST_NAME)
        }
    }

    private fun handleBusMessage(
        rawJson: String,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy
    ) {
        val msg = try {
            JSONObject(rawJson)
        } catch (_: Throwable) {
            return
        }
        val kind = msg.optString("kind", "")
        val originMatchesJamming = isMainFrame && isAllowedJammingOrigin(sourceOrigin)

        when (kind) {
            "register-main" -> {
                if (!originMatchesJamming) return
                clearFrameState()
                mainFrameReplyProxy = replyProxy
            }

            "register-frame" -> {
                if (isMainFrame) return
                val frameId = msg.optString("frameId", "").take(64)
                if (frameId.isEmpty()) return
                trackSubframe(frameId, replyProxy)
                if (!isolationEnabled) {
                    val isolateMsg = JSONObject().apply {
                        put("type", "JAMMING_SET_ISOLATION")
                        put("isolated", false)
                    }.toString()
                    safePostToProxy(replyProxy, isolateMsg)
                }
            }

            "reset-target" -> {
                if (!originMatchesJamming) return
                cancelPendingPing()
                cancelPendingSyncFallback()
                activeFrameId = null
            }

            "set-isolation" -> {
                if (!originMatchesJamming) return
                val isolated = msg.optBoolean("isolated", true)
                isolationEnabled = isolated
                broadcastIsolationState(isolated)
            }

            "sync-command" -> {
                if (!originMatchesJamming) return
                handleSyncCommand(msg.optJSONObject("payload") ?: return)
            }

            "frame-event" -> {
                if (isMainFrame) return
                val frameId = msg.optString("frameId", "").take(64)
                if (frameId.isEmpty()) return
                val payload = msg.optJSONObject("payload") ?: return
                trackSubframe(frameId, replyProxy)
                handleFrameEvent(frameId, payload)
            }

            "ping-reply" -> {
                if (isMainFrame) return
                val frameId = msg.optString("frameId", "").take(64)
                val seq = msg.optLong("seq", -1L)
                if (seq != pingSeq || frameId != pendingPingTargetId) return

                val hasVideo = msg.optBoolean("hasVideo", false)
                val candidateId = pendingSwitchCandidateId
                val candidateEvent = pendingSwitchEvent
                cancelPendingPing()

                if (!hasVideo && candidateId != null && candidateEvent != null) {
                    activeFrameId = candidateId
                    dispatchVideoEventToMainFrame(candidateEvent)
                }
            }

            "command-reply" -> {
                if (isMainFrame) return
                val frameId = msg.optString("frameId", "").take(64)
                val seq = msg.optLong("seq", -1L)
                val handled = msg.optBoolean("handled", false)
                if (seq != syncSeq) return

                if (handled) {
                    cancelPendingSyncFallback()
                    activeFrameId = frameId
                } else if (frameId == activeFrameId && pendingSyncFallbackRunnable != null) {
                    val command = msg.optJSONObject("command")
                    cancelPendingSyncFallback()
                    if (command != null) {
                        broadcastCommandToOtherFrames(seq, command, excludeFrameId = frameId)
                    }
                }
            }
        }
    }

    private fun handleFrameEvent(frameId: String, rawPayload: JSONObject) {
        val sanitized = sanitizeVideoEvent(rawPayload) ?: return
        val userInitiated = sanitized.optBoolean("userInitiated", false)
        val action = sanitized.optString("action", "")

        when {
            userInitiated -> {
                cancelPendingPing()
                activeFrameId = frameId
            }

            activeFrameId == null -> {
                activeFrameId = frameId
            }

            frameId != activeFrameId -> {
                if (action == "ext-ready" || action == "play") {
                    val currentActiveId = activeFrameId ?: return
                    val currentEntry = subframes[currentActiveId]
                    if (currentEntry == null) {
                        activeFrameId = frameId
                    } else {
                        pingActiveFrameBeforeSwitch(currentEntry, frameId, sanitized)
                        return
                    }
                } else {
                    return
                }
            }
        }

        dispatchVideoEventToMainFrame(sanitized)
    }

    private fun pingActiveFrameBeforeSwitch(
        currentEntry: SubframeEntry,
        candidateFrameId: String,
        candidateEvent: JSONObject
    ) {
        cancelPendingPing()
        val seq = ++pingSeq
        pendingPingTargetId = currentEntry.frameId
        pendingSwitchCandidateId = candidateFrameId
        pendingSwitchEvent = candidateEvent

        val timeoutRunnable = Runnable {
            if (seq != pingSeq) return@Runnable
            cancelPendingPing()
            activeFrameId = candidateFrameId
            dispatchVideoEventToMainFrame(candidateEvent)
        }
        pendingPingRunnable = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, PING_TIMEOUT_MS)

        val pingMsg = JSONObject().apply {
            put("type", "JAMMING_PING_FRAME")
            put("seq", seq)
        }
        val sent = safePostToProxy(currentEntry.replyProxy, pingMsg.toString())
        if (!sent) {
            subframes.remove(currentEntry.frameId)
            cancelPendingPing()
            activeFrameId = candidateFrameId
            dispatchVideoEventToMainFrame(candidateEvent)
        }
    }

    private fun handleSyncCommand(rawCmd: JSONObject) {
        val action = rawCmd.optString("action", "").trim().lowercase()
        if (action !in VALID_SYNC_COMMANDS) return

        val command = JSONObject().apply {
            put("type", "JAMMING_REMOTE_COMMAND")
            put("action", action)
            val rawTime = rawCmd.optDouble("currentTime", Double.NaN)
            if (rawTime.isFinite() && rawTime >= 0.0) {
                put("currentTime", rawTime)
            }
        }

        cancelPendingSyncFallback()
        val seq = ++syncSeq
        val message = JSONObject().apply {
            put("type", "JAMMING_REMOTE_COMMAND")
            put("seq", seq)
            put("action", command.getString("action"))
            if (command.has("currentTime")) {
                put("currentTime", command.getDouble("currentTime"))
            }
        }

        val currentActiveId = activeFrameId
        val activeEntry = if (currentActiveId != null) subframes[currentActiveId] else null

        if (activeEntry != null) {
            val fallback = Runnable {
                if (seq != syncSeq) return@Runnable
                pendingSyncFallbackRunnable = null
                broadcastCommandToOtherFrames(seq, command, excludeFrameId = currentActiveId)
            }
            pendingSyncFallbackRunnable = fallback
            mainHandler.postDelayed(fallback, SYNC_FALLBACK_TIMEOUT_MS)

            val sent = safePostToProxy(activeEntry.replyProxy, message.toString())
            if (!sent) {
                subframes.remove(currentActiveId)
                activeFrameId = null
                cancelPendingSyncFallback()
                broadcastCommandToOtherFrames(seq, command, excludeFrameId = currentActiveId)
            }
        } else {
            broadcastCommandToOtherFrames(seq, command, excludeFrameId = null)
        }
    }

    private fun broadcastCommandToOtherFrames(
        seq: Long,
        command: JSONObject,
        excludeFrameId: String?
    ) {
        val message = JSONObject().apply {
            put("type", "JAMMING_REMOTE_COMMAND")
            put("seq", seq)
            put("action", command.getString("action"))
            if (command.has("currentTime")) {
                put("currentTime", command.getDouble("currentTime"))
            }
        }
        val payload = message.toString()
        val deadIds = mutableListOf<String>()

        for ((id, entry) in subframes) {
            if (id == excludeFrameId) continue
            if (!safePostToProxy(entry.replyProxy, payload)) {
                deadIds.add(id)
            }
        }
        for (dead in deadIds) {
            subframes.remove(dead)
            if (activeFrameId == dead) activeFrameId = null
        }
    }

    private fun broadcastIsolationState(isolated: Boolean) {
        val payload = JSONObject().apply {
            put("type", "JAMMING_SET_ISOLATION")
            put("isolated", isolated)
        }.toString()
        val deadIds = mutableListOf<String>()
        for ((id, entry) in subframes) {
            if (!safePostToProxy(entry.replyProxy, payload)) {
                deadIds.add(id)
            }
        }
        for (dead in deadIds) {
            subframes.remove(dead)
            if (activeFrameId == dead) activeFrameId = null
        }
    }

    private fun dispatchVideoEventToMainFrame(sanitized: JSONObject) {
        val envelope = JSONObject().apply {
            put("type", "VIDEO_EVENT")
            put("payload", sanitized)
        }.toString()

        val proxy = mainFrameReplyProxy
        if (proxy != null && safePostToProxy(proxy, envelope)) {
            return
        }

        // Fallback delivery for older WebViews
        val quoted = JSONObject.quote(sanitized.toString())
        mainHandler.post {
            if (!isDestroyed) {
                webView.evaluateJavascript(
                    "if (window.__jammingDispatchVideoEvent) { window.__jammingDispatchVideoEvent($quoted); }",
                    null
                )
            }
        }
    }

    private fun sanitizeVideoEvent(rawPayload: JSONObject): JSONObject? {
        if (rawPayload.optString("type", "") != "EXT_VIDEO_EVENT") return null
        val action = rawPayload.optString("action", "").trim().lowercase()
        if (action !in VALID_INCOMING_ACTIONS) return null

        val rawTime = rawPayload.optDouble("currentTime", 0.0)
        val currentTime = if (rawTime.isFinite() && rawTime >= 0.0) rawTime else 0.0
        val rawDur = rawPayload.optDouble("duration", 0.0)
        val duration = if (rawDur.isFinite() && rawDur >= 0.0) rawDur else 0.0
        val pageUrl = rawPayload.optString("pageUrl", "").take(2048)

        return JSONObject().apply {
            put("action", action)
            put("currentTime", currentTime)
            put("duration", duration)
            put("paused", rawPayload.optBoolean("paused", false))
            put("pageUrl", pageUrl)
            put("inPageIframe", true)
            if (rawPayload.optBoolean("userInitiated", false)) {
                put("userInitiated", true)
            }
        }
    }

    private fun trackSubframe(frameId: String, replyProxy: JavaScriptReplyProxy) {
        subframes.remove(frameId)
        subframes[frameId] = SubframeEntry(frameId, replyProxy)
        while (subframes.size > MAX_TRACKED_FRAMES) {
            val oldestKey = subframes.entries.firstOrNull()?.key ?: break
            subframes.remove(oldestKey)
            if (activeFrameId == oldestKey) activeFrameId = null
        }
    }

    private fun safePostToProxy(proxy: JavaScriptReplyProxy, data: String): Boolean {
        return try {
            proxy.postMessage(data)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun cancelPendingPing() {
        pendingPingRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingPingRunnable = null
        pendingPingTargetId = null
        pendingSwitchCandidateId = null
        pendingSwitchEvent = null
    }

    private fun cancelPendingSyncFallback() {
        pendingSyncFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSyncFallbackRunnable = null
    }

    private fun clearFrameState() {
        cancelPendingPing()
        cancelPendingSyncFallback()
        subframes.clear()
        activeFrameId = null
        mainFrameReplyProxy = null
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    customView != null -> exitFullscreenVideo()
                    webView.canGoBack() -> webView.goBack()
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })
    }

    private fun exitFullscreenVideo() {
        val view = customView ?: return
        fullscreenContainer.removeView(view)
        fullscreenContainer.visibility = View.GONE
        customView = null
        webView.visibility = View.VISIBLE

        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        setSystemBarsVisible(true)
        ViewCompat.requestApplyInsets(rootContainer)

        customViewCallback?.onCustomViewHidden()
        customViewCallback = null
    }

    private fun setSystemBarsVisible(visible: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (visible) {
            controller.show(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    private fun loadVideoHookFromAssets(): String {
        return try {
            assets.open("video-hook.js").bufferedReader().use { it.readText() }
        } catch (_: Throwable) {
            ""
        }
    }

    private fun resolveLaunchUrl(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val data = intent.data ?: return null
        if (data.scheme?.lowercase() == "jamming" && data.host?.lowercase() == "auth") {
            val token = data.getQueryParameter("token")?.trim().orEmpty()
            if (token.isNotEmpty()) {
                return Uri.parse("$JAMMING_URL/auth/mobile-login")
                    .buildUpon()
                    .appendQueryParameter("token", token)
                    .build()
                    .toString()
            }
            return null
        }
        if (isJammingCallbackUri(data)) {
            return data.toString()
        }
        return null
    }

    private fun isGoogleOAuthStartPath(path: String): Boolean {
        val normalized = path.lowercase()
        return normalized == "/api/auth/google" ||
            normalized == "/auth/google" ||
            (normalized.startsWith("/api/auth/google/") && !normalized.startsWith("/api/auth/google/callback")) ||
            (normalized.startsWith("/auth/google/") && !normalized.startsWith("/auth/google/callback"))
    }

    private fun prepareGoogleOAuthUri(uri: Uri): Uri {
        if (!isAllowedJammingOrigin(uri)) return uri
        if (!isGoogleOAuthStartPath(uri.path ?: "")) return uri
        if (uri.getQueryParameter("platform") != null) return uri
        return uri.buildUpon()
            .appendQueryParameter("platform", "android")
            .build()
    }

    private fun isGoogleOAuthUri(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "http" && scheme != "https") return false
        val host = uri.host?.lowercase() ?: return false
        if (host == "accounts.google.com" || host.endsWith(".accounts.google.com")) {
            return true
        }
        return isAllowedJammingOrigin(uri) &&
            isGoogleOAuthStartPath(uri.path ?: "")
    }

    private fun isJammingCallbackUri(uri: Uri): Boolean {
        return isAllowedJammingOrigin(uri)
    }

    private fun isAllowedJammingOrigin(uri: Uri?): Boolean {
        val origin = normalizeOrigin(uri)
        return origin.isNotEmpty() && (origin == jammingOrigin || origin in ALLOWED_JAMMING_ORIGINS)
    }

    private fun isTrustedMediaOrigin(origin: Uri?): Boolean {
        val scheme = origin?.scheme?.lowercase() ?: return false
        val host = origin.host?.lowercase() ?: return false
        return (scheme == "https" && host in ALLOWED_JAMMING_HOSTS) ||
            ((scheme == "http" || scheme == "https") && host == "localhost")
    }

    private fun filterAllowedMediaResources(resources: Array<String>?): Array<String> {
        if (resources.isNullOrEmpty()) return emptyArray()
        return resources.filter { resource ->
            resource == PermissionRequest.RESOURCE_VIDEO_CAPTURE ||
                resource == PermissionRequest.RESOURCE_AUDIO_CAPTURE
        }.toTypedArray()
    }

    private fun getMissingMediaPermissions(resources: Array<String>): List<String> {
        val required = linkedSetOf<String>()
        for (resource in resources) {
            when (resource) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> required.add(Manifest.permission.CAMERA)
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> required.add(Manifest.permission.RECORD_AUDIO)
            }
        }
        return required.filter { permission ->
            ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED
        }
    }

    private fun normalizeOrigin(uri: Uri?): String {
        if (uri == null) return ""
        val scheme = uri.scheme?.lowercase() ?: return ""
        val host = uri.host?.lowercase() ?: return ""
        val port = uri.port
        val defaultPort = (scheme == "http" && port == 80) || (scheme == "https" && port == 443)
        return if (port == -1 || defaultPort) {
            "$scheme://$host"
        } else {
            "$scheme://$host:$port"
        }
    }

    private fun buildDocumentStartScript(targetOrigin: String, hookCode: String): String {
        val allowedOriginsJson = org.json.JSONArray(
            (ALLOWED_JAMMING_ORIGINS + targetOrigin).toList()
        ).toString()
        val busRef = INTERNAL_BUS_NAME
        return """
(() => {
  const __allowedOrigins = new Set($allowedOriginsJson);
  const __bus = typeof window.$busRef !== "undefined" ? window.$busRef : null;
  if (!__bus) return;

  if (window.self === window.top && __allowedOrigins.has(window.location.origin)) {
    if (Object.prototype.hasOwnProperty.call(window, "__jammingAndroidBridgeInstalled")) return;
    try {
      Object.defineProperty(window, "__jammingAndroidBridgeInstalled", {
        value: true,
        enumerable: false
      });
    } catch (_) {
      return;
    }

    const __videoListeners = new Set();
    __bus.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg && msg.type === "VIDEO_EVENT" && msg.payload) {
          __videoListeners.forEach((cb) => {
            try { cb(msg.payload); } catch (_) {}
          });
        }
      } catch (_) {}
    });

    window.JammingNativeBridge = {
      isAndroidApp: true,
      sendSyncCommand: (command) => {
        if (!command || typeof command !== "object") return;
        try {
          __bus.postMessage(JSON.stringify({
            kind: "sync-command",
            payload: {
              action: command.action,
              currentTime: command.currentTime
            }
          }));
        } catch (_) {}
      },
      resetSyncTarget: () => {
        try {
          __bus.postMessage(JSON.stringify({ kind: "reset-target" }));
        } catch (_) {}
      },
      setIsolation: (isolated) => {
        try {
          __bus.postMessage(JSON.stringify({
            kind: "set-isolation",
            isolated: Boolean(isolated)
          }));
        } catch (_) {}
      },
      onVideoEvent: (callback) => {
        if (typeof callback !== "function") return () => {};
        __videoListeners.add(callback);
        return () => { __videoListeners.delete(callback); };
      }
    };

    try {
      __bus.postMessage(JSON.stringify({ kind: "register-main" }));
    } catch (_) {}
    return;
  }

  if (window.self === window.top) return;
  if (Object.prototype.hasOwnProperty.call(window, "__jammingAndroidHookInstalled")) return;
  try {
    Object.defineProperty(window, "__jammingAndroidHookInstalled", {
      value: true,
      enumerable: false
    });
  } catch (_) {
    return;
  }

  const __frameId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const __listeners = [];

  __bus.addEventListener("message", (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch (_) { return; }
    if (!msg || typeof msg !== "object") return;

    let reply = null;
    for (const fn of __listeners) {
      try {
        fn(msg, {}, (resp) => { reply = resp; });
      } catch (_) {}
    }

    if (msg.type === "JAMMING_PING_FRAME") {
      try {
        __bus.postMessage(JSON.stringify({
          kind: "ping-reply",
          frameId: __frameId,
          seq: msg.seq,
          hasVideo: Boolean(reply && reply.hasVideo)
        }));
      } catch (_) {}
    } else if (msg.type === "JAMMING_REMOTE_COMMAND") {
      try {
        __bus.postMessage(JSON.stringify({
          kind: "command-reply",
          frameId: __frameId,
          seq: msg.seq,
          handled: Boolean(reply && reply.handled),
          command: {
            action: msg.action,
            ...(typeof msg.currentTime === "number" ? { currentTime: msg.currentTime } : {})
          }
        }));
      } catch (_) {}
    }
  });

  try {
    __bus.postMessage(JSON.stringify({ kind: "register-frame", frameId: __frameId }));
  } catch (_) {}

  const __installHook = () => {
    const chrome = {
      runtime: {
        sendMessage: (msg) => {
          try {
            __bus.postMessage(JSON.stringify({
              kind: "frame-event",
              frameId: __frameId,
              payload: msg
            }));
          } catch (_) {}
          return Promise.resolve();
        },
        onMessage: {
          addListener: (fn) => {
            if (typeof fn === "function") __listeners.push(fn);
          },
          removeListener: (fn) => {
            const idx = __listeners.indexOf(fn);
            if (idx >= 0) __listeners.splice(idx, 1);
          }
        }
      }
    };
    ${buildSubframeAdBlockScript()}
    $hookCode
  };

  if (document.documentElement && document.readyState !== "loading") {
    __installHook();
  } else {
    document.addEventListener("DOMContentLoaded", __installHook, { once: true });
  }
})();
        """.trimIndent()
    }

    private fun buildLegacyInjectionScript(targetOrigin: String, hookCode: String): String {
        val allowedOriginsJson = org.json.JSONArray(
            (ALLOWED_JAMMING_ORIGINS + targetOrigin).toList()
        ).toString()
        val hostRef = LEGACY_HOST_NAME
        return """
(() => {
  const __allowedOrigins = new Set($allowedOriginsJson);
  const __host = typeof window.$hostRef !== "undefined" ? window.$hostRef : null;
  if (!__host) return;

  if (window.self === window.top && __allowedOrigins.has(window.location.origin)) {
    if (!window.JammingNativeBridge) {
      const __videoListeners = new Set();
      window.__jammingDispatchVideoEvent = (rawJson) => {
        try {
          const payload = JSON.parse(rawJson);
          __videoListeners.forEach((cb) => {
            try { cb(payload); } catch (_) {}
          });
        } catch (_) {}
      };
      window.JammingNativeBridge = {
        isAndroidApp: true,
        sendSyncCommand: (command) => {
          if (!command || typeof command !== "object") return;
          try {
            __host.postMessage(JSON.stringify({
              kind: "sync-command",
              payload: {
                action: command.action,
                currentTime: command.currentTime
              }
            }));
          } catch (_) {}
        },
        resetSyncTarget: () => {
          try {
            __host.postMessage(JSON.stringify({ kind: "reset-target" }));
          } catch (_) {}
        },
        setIsolation: (isolated) => {
          try {
            __host.postMessage(JSON.stringify({
              kind: "set-isolation",
              isolated: Boolean(isolated)
            }));
          } catch (_) {}
        },
        onVideoEvent: (callback) => {
          if (typeof callback !== "function") return () => {};
          __videoListeners.add(callback);
          return () => { __videoListeners.delete(callback); };
        }
      };
    }
    return;
  }

  if (Object.prototype.hasOwnProperty.call(window, "__jammingAndroidLegacyHook")) return;
  window.__jammingAndroidLegacyHook = true;
  const __listeners = [];
  window.__jammingReceiveLegacyCommand = (rawJson) => {
    try {
      const msg = JSON.parse(rawJson);
      for (const fn of __listeners) {
        try { fn(msg, {}, () => {}); } catch (_) {}
      }
    } catch (_) {}
  };
  const chrome = {
    runtime: {
      sendMessage: (msg) => {
        try {
          __host.postMessage(JSON.stringify({
            kind: "frame-event",
            payload: msg
          }));
        } catch (_) {}
        return Promise.resolve();
      },
      onMessage: {
        addListener: (fn) => {
          if (typeof fn === "function") __listeners.push(fn);
        },
        removeListener: (fn) => {
          const idx = __listeners.indexOf(fn);
          if (idx >= 0) __listeners.splice(idx, 1);
        }
      }
    }
  };
  ${buildSubframeAdBlockScript()}
  $hookCode
})();
        """.trimIndent()
    }

    private fun buildSubframeAdBlockScript(): String {
        return """
(() => {
  const __skipHosts = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|vimeo\.com|soundcloud\.com|spotify\.com)$/i;
  try {
    if (__skipHosts.test(window.location.hostname || "")) return;
  } catch (_) {}

  if (window.__jammingAdCleanupInstalled) return;
  window.__jammingAdCleanupInstalled = true;

  try {
    Object.defineProperty(window, "open", {
      value: () => null,
      configurable: true,
      writable: true
    });
  } catch (_) {
    try { window.open = () => null; } catch (__) {}
  }

  try {
    Object.defineProperty(window, "Notification", {
      value: undefined,
      configurable: true,
      writable: true
    });
  } catch (_) {
    try { window.Notification = undefined; } catch (__) {}
  }

  const AD_STYLE_ID = "jamming-ad-cleanup-style";
  const PLAYER_PROTECT_RE = /(?:jw-|vjs-|plyr|dplayer|artplayer|shaka|control|subtitle|caption|quality|timeline|seek|volume)/i;
  const PUSH_TEXT_RE = /(?:today'?s\s+highlights|learn\s+more|breaking\s+news|allow\s+notifications|tap\s+allow|watch\s+now|open\s+now|claim\s+now)/i;

  const injectAdStyle = () => {
    if (document.getElementById(AD_STYLE_ID)) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    const style = document.createElement("style");
    style.id = AD_STYLE_ID;
    style.textContent = `
      [id*="ad-"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])):not([class*="jw-"]):not([class*="vjs-"]):not([class*="plyr"]):not([class*="dplayer"]):not([class*="artplayer"]):not([class*="shaka"]),
      [id^="ad_"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])),
      [class*="banner-ad"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])),
      [class*="ad-banner"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])),
      [class*="ad-overlay"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])),
      [class*="popunder"]:not([data-jamming-isolated="true"]):not(:has(video)),
      [class*="inpage"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])),
      [class*="push-notification"]:not([data-jamming-isolated="true"]):not(:has(video)),
      [class*="popup"]:not([data-jamming-isolated="true"]):not(:has(video)):not(:has(iframe[allowfullscreen])):not([class*="jw-"]):not([class*="vjs-"]):not([class*="plyr"]):not([class*="dplayer"]):not([class*="artplayer"]):not([class*="shaka"]):not([class*="control"]):not([class*="subtitle"]):not([class*="caption"]):not([class*="quality"]):not([role="menu"]) {
        display: none !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
    `;
    root.appendChild(style);
  };

  const isExternalLink = (el) => {
    const anchors = el.tagName === "A" ? [el] : Array.from(el.querySelectorAll ? el.querySelectorAll("a[href]") : []);
    const pageHost = (window.location.hostname || "").toLowerCase();
    for (const a of anchors) {
      const rawHref = (a.getAttribute("href") || "").trim();
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) continue;
      try {
        const parsed = new URL(rawHref, window.location.href);
        if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.toLowerCase() !== pageHost) {
          return true;
        }
      } catch (_) {}
    }
    return false;
  };

  const isProtectedPlayerNode = (el) => {
    if (!el) return true;
    if (el.getAttribute("data-jamming-isolated") === "true") return true;
    if (el.getAttribute("role") === "menu") return true;
    const meta = (el.id || "") + " " + (typeof el.className === "string" ? el.className : "");
    if (PLAYER_PROTECT_RE.test(meta)) return true;
    if (el.querySelector && el.querySelector("video, iframe[allowfullscreen]")) return true;
    return false;
  };

  const removeInPagePushOverlays = () => {
    try {
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      if (vw < 150 || vh < 100) return;
      document.querySelectorAll("div, a, section, aside").forEach((el) => {
        if (!el.isConnected || isProtectedPlayerNode(el)) return;
        const st = window.getComputedStyle(el);
        const pos = st.position;
        if (pos !== "fixed" && pos !== "sticky" && pos !== "absolute") return;
        const z = parseInt(st.zIndex, 10);
        if (!Number.isFinite(z) || z < 9999) return;

        // 1. Transparent full-viewport click-hijack overlays
        const rect = el.getBoundingClientRect();
        const text = (el.textContent || "").trim();
        if (
          !el.querySelector("video, iframe, button, input") &&
          rect.width >= vw * 0.75 &&
          rect.height >= vh * 0.75
        ) {
          const bg = st.backgroundColor || "";
          const isTransparent = st.opacity === "0" || bg === "transparent" || bg === "rgba(0, 0, 0, 0)";
          if (isTransparent && !text) {
            el.remove();
            return;
          }
        }

        // 2. Fixed/sticky high-z-index In-Page Push cards with external links or push CTA buttons
        if ((pos === "fixed" || pos === "sticky") && !el.querySelector("video, iframe")) {
          const hasExt = isExternalLink(el);
          const hasPushBtn = Boolean(el.querySelector("button, [role='button']")) && PUSH_TEXT_RE.test(text);
          const hasPushText = hasExt && PUSH_TEXT_RE.test(text);
          if (hasExt || hasPushBtn || hasPushText) {
            el.remove();
          }
        }
      });
    } catch (_) {}
  };

  injectAdStyle();
  removeInPagePushOverlays();

  let timer = null;
  if (document.documentElement) {
    try {
      new MutationObserver(() => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          injectAdStyle();
          removeInPagePushOverlays();
        }, 250);
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (_) {}
  }
})();
        """.trimIndent()
    }

    private inner class LegacyJavascriptBridge {
        @JavascriptInterface
        fun postMessage(rawJson: String) {
            mainHandler.post {
                val msg = try {
                    JSONObject(rawJson)
                } catch (_: Throwable) {
                    return@post
                }
                val currentOrigin = try {
                    Uri.parse(webView.url ?: "")
                } catch (_: Throwable) {
                    null
                }
                when (msg.optString("kind", "")) {
                    "frame-event" -> {
                        val payload = msg.optJSONObject("payload") ?: return@post
                        val sanitized = sanitizeVideoEvent(payload) ?: return@post
                        dispatchVideoEventToMainFrame(sanitized)
                    }

                    "reset-target" -> {
                        if (isAllowedJammingOrigin(currentOrigin)) {
                            activeFrameId = null
                        }
                    }

                    "set-isolation" -> {
                        if (!isAllowedJammingOrigin(currentOrigin)) return@post
                        val isolated = msg.optBoolean("isolated", true)
                        isolationEnabled = isolated
                        val cmd = JSONObject().apply {
                            put("type", "JAMMING_SET_ISOLATION")
                            put("isolated", isolated)
                        }
                        val quoted = JSONObject.quote(cmd.toString())
                        webView.evaluateJavascript(
                            "if (window.__jammingReceiveLegacyCommand) { window.__jammingReceiveLegacyCommand($quoted); }",
                            null
                        )
                    }

                    "sync-command" -> {
                        if (!isAllowedJammingOrigin(currentOrigin)) return@post
                        val payload = msg.optJSONObject("payload") ?: return@post
                        val action = payload.optString("action", "").trim().lowercase()
                        if (action !in VALID_SYNC_COMMANDS) return@post
                        val cmd = JSONObject().apply {
                            put("type", "JAMMING_REMOTE_COMMAND")
                            put("action", action)
                            val rawTime = payload.optDouble("currentTime", Double.NaN)
                            if (rawTime.isFinite() && rawTime >= 0.0) {
                                put("currentTime", rawTime)
                            }
                        }
                        val quoted = JSONObject.quote(cmd.toString())
                        webView.evaluateJavascript(
                            "if (window.__jammingReceiveLegacyCommand) { window.__jammingReceiveLegacyCommand($quoted); }",
                            null
                        )
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onStop() {
        CookieManager.getInstance().flush()
        super.onStop()
    }

    override fun onDestroy() {
        pendingPermissionRequest?.deny()
        pendingPermissionRequest = null
        clearFrameState()
        customViewCallback?.onCustomViewHidden()
        customView = null
        customViewCallback = null
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
        super.onDestroy()
    }
}

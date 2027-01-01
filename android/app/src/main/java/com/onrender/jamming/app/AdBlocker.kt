package com.onrender.jamming.app

import android.content.Context
import android.net.Uri
import android.util.Log
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean

object AdBlocker {

    private const val TAG = "AdBlocker"
    private const val HOSTS_ASSET_NAME = "adblock_hosts.txt"

    private val DEFAULT_AD_DOMAINS: HashSet<String> = hashSetOf(
        "doubleclick.net",
        "googlesyndication.com",
        "googleadservices.com",
        "adservice.google.com",
        "popads.net",
        "popcash.net",
        "propellerads.com",
        "adsterra.com",
        "highperformanceformat.com",
        "effectivegatecpm.com",
        "exoclick.com",
        "juicyads.com",
        "trafficjunky.net",
        "mgid.com",
        "taboola.com",
        "outbrain.com",
        "histats.com",
        "acscdn.com",
        "onclickalgo.com",
        "whos.amung.us",
        "clickadu.com",
        "adsco.re",
        "monetag.com",
        "hilltopads.net",
        "admaven.com",
        "profitablecpmrate.com",
        "highrevenuegate.com",
        "onclckmn.com",
        "clickaine.com",
        "galaksion.com",
        "bidvertiser.com",
        "realsrv.com",
        "pemsrv.com",
        "magsrv.com",
        "adnxs.com",
        "rubiconproject.com",
        "pubmatic.com",
        "openx.net",
        "criteo.com",
        "amazon-adsystem.com",
        "scorecardresearch.com",
        "tsyndicate.com",
        "adspyglass.com",
        "adcash.com",
        "richads.com",
        "evadav.com",
        "pushground.com",
        "rollerads.com",
        "inpagepush.com",
        "inpage-push.com",
        "alwingulla.com",
        "nap5k.com",
        "propu.sh",
        "megapu.sh",
        "runative-syndicate.com",
        "topcreativeformat.com",
        "exosrv.com",
        "exdynsrv.com",
        "wpadmngr.com",
    )

    private val SAFE_HOST_SUFFIXES = listOf(
        "cliko.cc",
        "www.cliko.cc",
        "jamming-lsy7.onrender.com",
        "accounts.google.com",
        "gstatic.com",
        "fonts.googleapis.com",
        "googleapis.com",
    )

    private val CORE_MEDIA_EXTENSIONS = listOf(
        ".m3u8",
        ".ts",
        ".mp4",
        ".m4s",
        ".webm",
        ".mkv",
        ".mpd",
        ".vtt",
        ".srt",
        ".key",
        ".aac",
        ".mp3",
        ".ogg",
        ".flac",
        ".wav",
    )

    private val AD_URL_PATTERNS = listOf(
        "/inpage",
        "/push/",
        "popunder",
        "onclick",
        "vast",
        "prebid",
        "/ads/",
        "adclick",
        "bnr",
        "syndication",
        "/adserver",
        "/adview",
        "/adscript",
        "/popads",
        "/clickunder",
        "banner-ad",
        "banner_ad",
        "ad-banner",
        "ad_banner",
        "/banner/",
        "/banners/",
    )

    @Volatile
    private var blockedDomains: HashSet<String> = DEFAULT_AD_DOMAINS
    private val loadStarted = AtomicBoolean(false)

    fun init(context: Context) {
        if (!loadStarted.compareAndSet(false, true)) return
        val appContext = context.applicationContext
        Thread(
            {
                val merged = HashSet<String>(DEFAULT_AD_DOMAINS)
                try {
                    appContext.assets.open(HOSTS_ASSET_NAME).bufferedReader().useLines { lines ->
                        for (rawLine in lines) {
                            val domain = parseHostLine(rawLine) ?: continue
                            merged.add(domain)
                        }
                    }
                    blockedDomains = merged
                    Log.d(TAG, "Loaded ${merged.size} blocked ad domains")
                } catch (err: Throwable) {
                    Log.w(TAG, "Using built-in ad blocklist (${DEFAULT_AD_DOMAINS.size} domains): ${err.message}")
                }
            },
            "JammingAdBlockLoader",
        ).apply {
            isDaemon = true
            start()
        }
    }

    private fun parseHostLine(rawLine: String): String? {
        val noComment = rawLine.substringBefore('#').trim()
        if (noComment.isEmpty()) return null
        val tokens = noComment.split(Regex("\\s+"))
        val candidate = when {
            tokens.size >= 2 && (tokens[0] == "0.0.0.0" || tokens[0] == "127.0.0.1" || tokens[0] == "::1") -> tokens[1]
            else -> tokens[0]
        }.lowercase().trim().trimEnd('.')
        if (candidate.isEmpty() || candidate == "localhost" || candidate.contains('/')) return null
        if (!candidate.contains('.')) return null
        return candidate
    }

    fun shouldBlock(uri: Uri?, jammingHost: String = ""): Boolean {
        if (uri == null) return false
        val scheme = uri.scheme?.lowercase() ?: return false
        if (scheme != "http" && scheme != "https") return false

        val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
        if (isSafeHost(host, jammingHost)) return false

        val path = uri.path?.lowercase().orEmpty()
        if (isCoreMediaPath(path)) return false

        if (matchesBlockedHost(host)) return true

        val fullUrl = uri.toString().lowercase()
        return AD_URL_PATTERNS.any { pattern -> fullUrl.contains(pattern) }
    }

    fun emptyResponse(): WebResourceResponse {
        return WebResourceResponse(
            "text/plain",
            "utf-8",
            ByteArrayInputStream(ByteArray(0)),
        )
    }

    private fun isSafeHost(host: String, jammingHost: String): Boolean {
        if (jammingHost.isNotEmpty() && host == jammingHost) return true
        return SAFE_HOST_SUFFIXES.any { safe ->
            host == safe || host.endsWith(".$safe")
        }
    }

    private fun isCoreMediaPath(path: String): Boolean {
        return CORE_MEDIA_EXTENSIONS.any { ext -> path.endsWith(ext) }
    }

    private fun matchesBlockedHost(host: String): Boolean {
        val table = blockedDomains
        var current = host
        while (current.isNotEmpty()) {
            if (table.contains(current)) return true
            val dotIndex = current.indexOf('.')
            if (dotIndex < 0) break
            current = current.substring(dotIndex + 1)
        }
        return false
    }
}

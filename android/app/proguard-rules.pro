# Keep JavaScript interface methods callable from WebView
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

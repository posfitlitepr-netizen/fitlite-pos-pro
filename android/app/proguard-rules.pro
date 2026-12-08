# Keep FitLiteNative @JavascriptInterface methods intact
-keepclassmembers class com.fitlite.pos.MainActivity$FitLiteNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}

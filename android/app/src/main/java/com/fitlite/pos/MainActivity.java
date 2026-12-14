package com.fitlite.pos;

import android.Manifest;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.drawable.AnimatedImageDrawable;
import android.graphics.drawable.Drawable;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends AppCompatActivity {

    private static final String APP_BASE_URL = "https://pos.getfood.store";
    private static final String APP_START_URL = APP_BASE_URL + "/?app=android&v=" + BuildConfig.VERSION_CODE;

    private WebView webView;
    private WebView activePrintWebView;
    private View splashOverlay;
    private View offlineOverlay;
    private ValueCallback<Uri[]> fileUploadCallback;
    private ActivityResultLauncher<Intent> filePickerLauncher;
    private ActivityResultLauncher<String> cameraPermissionLauncher;
    private PermissionRequest pendingWebPermissionRequest;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private long splashStartedAt = 0L;
    private boolean splashDismissed = false;
    private boolean mainFrameError = false;
    private boolean jsReadyCalled = false;
    private File pendingInstallApkFile = null;
    private int splashDotIdx = 0;
    private View splashDot1;
    private View splashDot2;
    private View splashDot3;

    private final Runnable splashDotRunnable = new Runnable() {
        @Override
        public void run() {
            if (splashDismissed || splashOverlay == null || splashOverlay.getVisibility() != View.VISIBLE) return;
            splashDotIdx = (splashDotIdx + 1) % 3;
            if (splashDot1 != null) splashDot1.setBackgroundResource(splashDotIdx == 0 ? R.drawable.dot_splash_active : R.drawable.dot_splash_inactive);
            if (splashDot2 != null) splashDot2.setBackgroundResource(splashDotIdx == 1 ? R.drawable.dot_splash_active : R.drawable.dot_splash_inactive);
            if (splashDot3 != null) splashDot3.setBackgroundResource(splashDotIdx == 2 ? R.drawable.dot_splash_active : R.drawable.dot_splash_inactive);
            mainHandler.postDelayed(this, 360L);
        }
    };

    private final Runnable loadTimeoutRunnable = () -> {
        if (!splashDismissed && !jsReadyCalled) {
            verifyDomPaintedOrShowOffline();
        }
    };

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        splashStartedAt = System.currentTimeMillis();
        webView = findViewById(R.id.webview);
        splashOverlay = findViewById(R.id.splash_overlay);
        offlineOverlay = findViewById(R.id.offline_overlay);
        Button btnRetry = findViewById(R.id.btn_offline_retry);
        splashDot1 = findViewById(R.id.splash_dot_1);
        splashDot2 = findViewById(R.id.splash_dot_2);
        splashDot3 = findViewById(R.id.splash_dot_3);
        bindAnimatedGif(findViewById(R.id.img_splash_chef), R.drawable.chef_splash);
        bindAnimatedGif(findViewById(R.id.img_offline_chef), R.drawable.chef_offline);

        try {
            android.content.SharedPreferences sp = getSharedPreferences("fitlite_prefs", Context.MODE_PRIVATE);
            if (sp.getInt("last_apk_vc", 0) != BuildConfig.VERSION_CODE) {
                webView.clearCache(true);
                sp.edit().putInt("last_apk_vc", BuildConfig.VERSION_CODE).apply();
            }
        } catch (Exception ignored) {
        }

        filePickerLauncher = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    if (fileUploadCallback == null) return;
                    Uri[] results = null;
                    if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                        Uri dataUri = result.getData().getData();
                        if (dataUri != null) {
                            results = new Uri[]{dataUri};
                        }
                    }
                    fileUploadCallback.onReceiveValue(results);
                    fileUploadCallback = null;
                }
        );

        cameraPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                granted -> {
                    mainHandler.post(() -> {
                        if (pendingWebPermissionRequest != null) {
                            try {
                                if (Boolean.TRUE.equals(granted)) {
                                    pendingWebPermissionRequest.grant(pendingWebPermissionRequest.getResources());
                                } else {
                                    pendingWebPermissionRequest.deny();
                                }
                            } catch (Exception ignored) {
                            }
                            pendingWebPermissionRequest = null;
                        }
                        emitJsEvent("__onFitLiteCameraPerm", Boolean.TRUE.equals(granted) ? 1 : 0, Boolean.TRUE.equals(granted) ? "granted" : "denied");
                    });
                }
        );

        configureWebView();

        btnRetry.setOnClickListener(v -> startFreshLoad());

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                webView.evaluateJavascript(
                        "(function(){ try { return typeof window.__fitliteAndroidBack === 'function' && window.__fitliteAndroidBack() ? 'HANDLED' : 'NONE'; } catch(e){ return 'NONE'; } })()",
                        value -> {
                            if ("\"HANDLED\"".equals(value)) return;
                            if (webView.canGoBack()) {
                                String curUrl = webView.getUrl();
                                if (curUrl != null && !curUrl.endsWith("/?app=android")) {
                                    webView.goBack();
                                    return;
                                }
                            }
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        }
                );
            }
        });

        startFreshLoad();
    }

    private void startFreshLoad() {
        mainHandler.removeCallbacks(loadTimeoutRunnable);
        offlineOverlay.setVisibility(View.GONE);
        splashOverlay.setAlpha(1f);
        splashOverlay.setVisibility(View.VISIBLE);
        splashDismissed = false;
        mainFrameError = false;
        jsReadyCalled = false;
        splashStartedAt = System.currentTimeMillis();
        webView.setBackgroundColor(Color.parseColor("#063C23"));
        mainHandler.removeCallbacks(splashDotRunnable);
        mainHandler.postDelayed(splashDotRunnable, 360L);
        webView.loadUrl(APP_START_URL);
        mainHandler.postDelayed(loadTimeoutRunnable, 16000);
    }

    private void showOfflineScreen() {
        mainFrameError = true;
        mainHandler.removeCallbacks(loadTimeoutRunnable);
        splashOverlay.setVisibility(View.GONE);
        offlineOverlay.setVisibility(View.VISIBLE);
    }

    private void bindAnimatedGif(ImageView iv, int resId) {
        if (iv == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                ImageDecoder.Source src = ImageDecoder.createSource(getResources(), resId);
                Drawable dr = ImageDecoder.decodeDrawable(src);
                iv.setImageDrawable(dr);
                if (dr instanceof AnimatedImageDrawable) {
                    ((AnimatedImageDrawable) dr).start();
                    return;
                }
            }
        } catch (Exception ignored) {
        }
        try {
            ObjectAnimator anim = ObjectAnimator.ofFloat(iv, "translationY", 0f, -12f, 0f);
            anim.setDuration(1400L);
            anim.setRepeatCount(ValueAnimator.INFINITE);
            anim.start();
        } catch (Exception ignored) {
        }
    }

    private void verifyDomPaintedOrShowOffline() {
        if (mainFrameError || isFinishing() || isDestroyed()) return;
        webView.evaluateJavascript(
                "(function(){ try { var ao=document.getElementById('android-onboarding'); var ag=document.getElementById('auth-gate'); var pw=document.getElementById('public-website'); var bs=document.getElementById('fitlite-boot-splash'); if(pw && getComputedStyle(pw).display!=='none') return 'WAIT_CSS'; if(bs && getComputedStyle(bs).display!=='none') return 'WAIT_BS'; var aoV=ao && getComputedStyle(ao).display!=='none'; var agV=ag && getComputedStyle(ag).display!=='none'; var appV=document.documentElement.classList.contains('app-logged-in'); return (aoV || agV || appV) ? 'READY' : 'EMPTY'; } catch(e){ return 'ERR'; } })()",
                res -> {
                    if ("\"READY\"".equals(res)) {
                        hideSplashSafely();
                    } else if (System.currentTimeMillis() - splashStartedAt >= 15000L) {
                        showOfflineScreen();
                    } else {
                        mainHandler.postDelayed(this::verifyDomPaintedOrShowOffline, 350);
                    }
                }
        );
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void configureWebView() {
        webView.setBackgroundColor(Color.parseColor("#063C23"));
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(true);
        ws.setLoadsImagesAutomatically(true);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setSupportZoom(false);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setUserAgentString(ws.getUserAgentString() + " FitLiteAndroidApp/" + BuildConfig.VERSION_NAME);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new FitLiteNativeBridge(), "FitLiteNative");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null) return;
                mainHandler.post(() -> {
                    String[] resources = request.getResources();
                    boolean needsCamera = false;
                    if (resources != null) {
                        for (String r : resources) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                                needsCamera = true;
                                break;
                            }
                        }
                    }
                    if (!needsCamera) {
                        request.grant(resources);
                        return;
                    }
                    if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(resources);
                    } else {
                        if (pendingWebPermissionRequest != null) {
                            try { pendingWebPermissionRequest.deny(); } catch (Exception ignored) {}
                        }
                        pendingWebPermissionRequest = request;
                        cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileUploadCallback != null) {
                    fileUploadCallback.onReceiveValue(null);
                }
                fileUploadCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    filePickerLauncher.launch(intent);
                    return true;
                } catch (Exception e) {
                    fileUploadCallback = null;
                    return false;
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                mainFrameError = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!mainFrameError) {
                    mainHandler.postDelayed(() -> verifyDomPaintedOrShowOffline(), 200);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showOfflineScreen();
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 500) {
                    showOfflineScreen();
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                startFreshLoad();
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request != null && request.getUrl() != null ? request.getUrl().toString() : "";
                if (url.isEmpty()) return false;
                if (url.startsWith("upi:") || url.startsWith("tel:") || url.startsWith("mailto:")
                        || url.startsWith("whatsapp:") || url.startsWith("intent:")
                        || url.contains("wa.me/") || url.contains("api.whatsapp.com/")
                        || url.contains("maps.google.") || url.contains("goo.gl/maps")) {
                    openExternalIntent(url);
                    return true;
                }
                Uri uri = Uri.parse(url);
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
                if (host.endsWith("getfood.store") || host.endsWith("up.railway.app") || host.endsWith("cashfree.com")) {
                    if (url.toLowerCase().endsWith(".apk")) {
                        new FitLiteNativeBridge().downloadAndInstallUpdate(url, "");
                        return true;
                    }
                    return false;
                }
                openExternalIntent(url);
                return true;
            }
        });
    }

    private void hideSplashSafely() {
        if (splashDismissed) return;
        mainHandler.removeCallbacks(loadTimeoutRunnable);
        long elapsed = System.currentTimeMillis() - splashStartedAt;
        long waitMs = Math.max(0L, 1400L - elapsed);
        mainHandler.postDelayed(() -> {
            if (splashDismissed || mainFrameError) return;
            splashDismissed = true;
            mainHandler.removeCallbacks(splashDotRunnable);
            offlineOverlay.setVisibility(View.GONE);
            webView.setBackgroundColor(Color.parseColor("#FCF9EE"));
            splashOverlay.animate().alpha(0f).setDuration(260).withEndAction(() -> splashOverlay.setVisibility(View.GONE)).start();
        }, waitMs);
    }

    private void openExternalIntent(String url) {
        try {
            Intent intent = url.startsWith("intent:")
                    ? Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
                    : new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onPause() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (pendingInstallApkFile != null && pendingInstallApkFile.exists()) {
            boolean allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls();
            if (allowed) {
                File apk = pendingInstallApkFile;
                pendingInstallApkFile = null;
                launchApkInstaller(apk);
            }
        }
        emitJsEvent("__onFitLiteAppResume", 100, "resumed");
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacks(loadTimeoutRunnable);
        executor.shutdownNow();
        super.onDestroy();
    }

    private void emitJsEvent(String fnName, int percent, String message) {
        mainHandler.post(() -> {
            try {
                String safeMsg = JSONObject.quote(message == null ? "" : message);
                webView.evaluateJavascript(
                        "if(typeof window." + fnName + "==='function'){window." + fnName + "(" + percent + "," + safeMsg + ");}",
                        null
                );
            } catch (Exception ignored) {
            }
        });
    }

    private void launchApkInstaller(File apkFile) {
        try {
            Uri contentUri = FileProvider.getUriForFile(
                    this,
                    getPackageName() + ".fileprovider",
                    apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(installIntent);
            emitJsEvent("__onFitLiteApkProgress", 100, "installer_opened");
        } catch (Exception e) {
            emitJsEvent("__onFitLiteApkProgress", -1, "Installer launch failed: " + e.getMessage());
        }
    }

    public class FitLiteNativeBridge {

        @JavascriptInterface
        public String getVersionName() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public int getVersionCode() {
            return BuildConfig.VERSION_CODE;
        }

        @JavascriptInterface
        public void onAppReady() {
            jsReadyCalled = true;
            mainHandler.post(MainActivity.this::hideSplashSafely);
        }

        @JavascriptInterface
        public boolean canInstallPackages() {
            return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls();
        }

        @JavascriptInterface
        public boolean hasCameraPermission() {
            return ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestCameraPermission() {
            mainHandler.post(() -> {
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    emitJsEvent("__onFitLiteCameraPerm", 1, "granted");
                } else if (cameraPermissionLauncher != null) {
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
                }
            });
        }

        @JavascriptInterface
        public void openInstallPermissionSettings() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            }
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            if (url != null && !url.trim().isEmpty()) {
                mainHandler.post(() -> openExternalIntent(url.trim()));
            }
        }

        @JavascriptInterface
        public void printReceipt(String jobTitle) {
            mainHandler.post(() -> {
                try {
                    PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                    if (pm != null) {
                        String title = (jobTitle != null && !jobTitle.trim().isEmpty()) ? jobTitle : "FitLite Bill Receipt";
                        PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter(title);
                        pm.print(title, adapter, new PrintAttributes.Builder().build());
                    }
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void printHtmlDocument(String htmlContent, String jobTitle) {
            final String safeHtml = htmlContent == null ? "" : htmlContent;
            final String title = (jobTitle != null && !jobTitle.trim().isEmpty()) ? jobTitle.trim() : "FitLite Print";
            if (safeHtml.isEmpty()) return;
            mainHandler.post(() -> {
                try {
                    if (isFinishing() || isDestroyed()) return;
                    WebView pwv = new WebView(MainActivity.this);
                    WebSettings pws = pwv.getSettings();
                    pws.setJavaScriptEnabled(false);
                    pws.setDefaultTextEncodingName("UTF-8");
                    pws.setLoadsImagesAutomatically(true);
                    pwv.setBackgroundColor(Color.WHITE);
                    final boolean[] printed = new boolean[]{false};
                    pwv.setWebViewClient(new WebViewClient() {
                        @Override
                        public void onPageFinished(WebView view, String url) {
                            if (printed[0] || isFinishing() || isDestroyed()) return;
                            printed[0] = true;
                            mainHandler.postDelayed(() -> {
                                if (isFinishing() || isDestroyed()) return;
                                try {
                                    PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                                    if (pm != null) {
                                        PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(title);
                                        pm.print(title, adapter, new PrintAttributes.Builder()
                                                .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                                                .build());
                                    }
                                } catch (Exception ignored) {
                                }
                            }, 120L);
                        }
                    });
                    activePrintWebView = pwv;
                    pwv.loadDataWithBaseURL(APP_BASE_URL, safeHtml, "text/html", "UTF-8", null);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Print unavailable on this device.", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void saveImageToGallery(String dataUrl, String rawFileName) {
            if (dataUrl == null || dataUrl.trim().isEmpty()) {
                emitJsEvent("__onFitLiteImageSaved", -1, "Empty image data");
                return;
            }
            executor.execute(() -> {
                try {
                    String b64 = dataUrl.trim();
                    int commaIdx = b64.indexOf(',');
                    if (commaIdx >= 0) b64 = b64.substring(commaIdx + 1);
                    byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                    if (bytes == null || bytes.length == 0) {
                        emitJsEvent("__onFitLiteImageSaved", -1, "Invalid image data");
                        return;
                    }
                    String baseName = (rawFileName == null || rawFileName.trim().isEmpty())
                            ? ("FitLite-QR-" + System.currentTimeMillis() + ".png")
                            : rawFileName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
                    if (!baseName.toLowerCase().endsWith(".png")) baseName += ".png";

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentResolver resolver = getContentResolver();
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Images.Media.DISPLAY_NAME, baseName);
                        values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/FitLite.Pro");
                        values.put(MediaStore.Images.Media.IS_PENDING, 1);
                        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                        if (uri == null) throw new Exception("MediaStore insert failed");
                        try (OutputStream out = resolver.openOutputStream(uri)) {
                            if (out == null) throw new Exception("Unable to open gallery stream");
                            out.write(bytes);
                            out.flush();
                        }
                        values.clear();
                        values.put(MediaStore.Images.Media.IS_PENDING, 0);
                        resolver.update(uri, values, null, null);
                    } else {
                        File picDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "FitLite.Pro");
                        if (!picDir.exists() && !picDir.mkdirs()) {
                            picDir = new File(getExternalFilesDir(Environment.DIRECTORY_PICTURES), "FitLite.Pro");
                            if (!picDir.exists()) picDir.mkdirs();
                        }
                        File outFile = new File(picDir, baseName);
                        try (FileOutputStream fos = new FileOutputStream(outFile)) {
                            fos.write(bytes);
                            fos.flush();
                        }
                        MediaScannerConnection.scanFile(MainActivity.this, new String[]{outFile.getAbsolutePath()}, new String[]{"image/png"}, null);
                    }
                    final String savedName = baseName;
                    mainHandler.post(() -> Toast.makeText(MainActivity.this, "Saved to Gallery: Pictures/FitLite.Pro/" + savedName, Toast.LENGTH_LONG).show());
                    emitJsEvent("__onFitLiteImageSaved", 1, savedName);
                } catch (Exception e) {
                    emitJsEvent("__onFitLiteImageSaved", -1, e.getMessage() != null ? e.getMessage() : "Save failed");
                }
            });
        }

        @JavascriptInterface
        public void downloadAndInstallUpdate(String rawUrl, String targetVersion) {
            String cleanUrl = rawUrl == null ? "" : rawUrl.trim();
            if (cleanUrl.isEmpty()) cleanUrl = APP_BASE_URL + "/downloads/fitlite-pos.apk";
            else if (cleanUrl.startsWith("/")) cleanUrl = APP_BASE_URL + cleanUrl;
            final String finalUrl = cleanUrl;

            executor.execute(() -> {
                HttpURLConnection conn = null;
                try {
                    emitJsEvent("__onFitLiteApkProgress", 2, "Connecting to update server...");
                    File updatesDir = new File(getCacheDir(), "updates");
                    if (!updatesDir.exists()) updatesDir.mkdirs();
                    File apkFile = new File(updatesDir, "fitlite-pos-update.apk");
                    if (apkFile.exists()) apkFile.delete();

                    URL url = new URL(finalUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    conn.setInstanceFollowRedirects(true);
                    conn.connect();

                    int code = conn.getResponseCode();
                    if (code < 200 || code >= 300) {
                        emitJsEvent("__onFitLiteApkProgress", -1, "Update download failed (HTTP " + code + ")");
                        return;
                    }

                    long total = conn.getContentLengthLong();
                    long downloaded = 0L;
                    int lastPct = 2;
                    byte[] buf = new byte[16384];
                    try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(apkFile)) {
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            downloaded += n;
                            long effectiveTotal = total > 0 ? total : 2600000L;
                            int capPct = total > 0 ? 98 : 94;
                            int pct = (int) Math.min(capPct, Math.max(5, (downloaded * 96L) / effectiveTotal));
                            if (pct >= lastPct + 2) {
                                lastPct = pct;
                                emitJsEvent("__onFitLiteApkProgress", pct, "Downloading update (" + pct + "%)...");
                            }
                        }
                    }

                    emitJsEvent("__onFitLiteApkProgress", 99, "Preparing Android installer...");
                    mainHandler.post(() -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                            pendingInstallApkFile = apkFile;
                            emitJsEvent("__onFitLiteApkProgress", 99, "permission_required");
                            openInstallPermissionSettings();
                        } else {
                            launchApkInstaller(apkFile);
                        }
                    });
                } catch (Exception e) {
                    emitJsEvent("__onFitLiteApkProgress", -1, "Download error: " + e.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                }
            });
        }
    }
}

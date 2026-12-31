package app.timelog.lite;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;

/** The full app: the same page as in the browser, stored in the app itself. */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";   // reserved by Android for files inside an app
    static volatile boolean visible;
    private static WeakReference<MainActivity> current = new WeakReference<>(null);
    private WebView web;
    private ValueCallback<Uri[]> picking;
    private String saving;

    /** Let the page pick up what the widget or a notification logged. */
    static void drain() { MainActivity a = current.get(); if (a != null) a.js("window.nativeDrain && nativeDrain()"); }
    void js(String code) { runOnUiThread(() -> { if (web != null) web.evaluateJavascript(code, null); }); }

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.bg));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setAllowFileAccess(false); s.setAllowContentAccess(false);
        if (BuildConfig.DEBUG) s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);   // the test server has no certificate
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                if (!HOST.equals(r.getUrl().getHost())) return null;
                String f = r.getUrl().getPath().substring(1); if (f.isEmpty()) f = "index.html";
                try { return new WebResourceResponse(f.endsWith(".js") ? "text/javascript" : f.endsWith(".png") ? "image/png" : f.endsWith("manifest") ? "application/json" : "text/html", "utf-8", getAssets().open(f)); }
                catch (IOException e) { return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, null); }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return !HOST.equals(r.getUrl().getHost()); }
            @Override public void onPageFinished(WebView v, String url) { handle(getIntent()); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), 1);
                return true;
            }
        });
        setContentView(web);
        current = new WeakReference<>(this);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    private void handle(Intent i) { if (i != null && i.getBooleanExtra("ask", false)) { i.removeExtra("ask"); js("window.showAsk && showAsk()"); } }
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); handle(i); }
    @Override protected void onResume() { super.onResume(); visible = true; web.onResume(); drain(); }
    @Override protected void onPause() { visible = false; web.onPause(); super.onPause(); }
    @Override protected void onDestroy() { if (current.get() == this) current.clear(); web.destroy(); web = null; super.onDestroy(); }
    @Override public void onBackPressed() {
        web.evaluateJavascript("document.body.classList.contains('open') && (document.getElementById('menuBtn').click(), true)", r -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (code == 1 && picking != null) { picking.onReceiveValue(uri == null ? null : new Uri[]{ uri }); picking = null; }
        if (code == 2 && uri != null && saving != null) try (OutputStream o = getContentResolver().openOutputStream(uri)) { o.write(saving.getBytes(StandardCharsets.UTF_8)); } catch (IOException e) { js("alert('Could not save the file.')"); }
        if (code == 2) saving = null;
    }
    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) { turnOn(r.length > 0 && r[0] == PackageManager.PERMISSION_GRANTED); }

    private void turnOn(boolean ok) {
        Core.prefs(this).edit().putBoolean("on", ok).commit();
        js("nativeCheckins(" + ok + ")");
        Core.BG.execute(() -> { Core.pull(this); Core.schedule(this); });
    }

    /** Called by the page (only our own files are ever loaded in it). */
    private class Bridge {
        private final MainActivity c = MainActivity.this;
        @JavascriptInterface public String getCfg() { return Core.prefs(c).getString("cfg", ""); }
        @JavascriptInterface public void setCfg(String v) { Core.prefs(c).edit().putString("cfg", v).commit(); if (!v.isEmpty()) Core.BG.execute(() -> Core.sendOrRetry(c)); }
        @JavascriptInterface public void refresh(String refused, String call) {
            new Thread(() -> {
                String err = ""; int status = 0;
                try { Core.session(c, refused); } catch (Core.Http e) { status = e.status; err = "HTTP " + e.status; } catch (IOException | JSONException e) { err = "No connection"; }
                js("nativeRefreshed(" + JSONObject.quote(call) + "," + status + "," + JSONObject.quote(err) + ")");
            }).start();
        }
        @JavascriptInterface public String inbox() { return Core.prefs(c).getString("inbox", "[]"); }
        @JavascriptInterface public void inboxDone(String rows) throws JSONException { Core.remove(c, "inbox", new JSONArray(rows)); }
        @JavascriptInterface public void state(String rows) throws JSONException { Core.learn(c, new JSONArray(rows)); Core.BG.execute(() -> { LogWidget.updateAll(c); Core.schedule(c); }); }
        @JavascriptInterface public void quick(String list) { Core.prefs(c).edit().putString("quick", list).commit(); LogWidget.updateAll(c); }
        @JavascriptInterface public void clearQuestion() { Core.cancelQuestion(c); }
        @JavascriptInterface public boolean checkinsOn() { return Core.on(c); }
        @JavascriptInterface public void checkins(boolean on) {
            runOnUiThread(() -> {
                if (on && Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{ Manifest.permission.POST_NOTIFICATIONS }, 1);
                else { if (!on) Core.cancelQuestion(c); turnOn(on); }
            });
        }
        @JavascriptInterface public void test() { Core.BG.execute(() -> { Core.State s = Core.state(c); if (s.newest != null) Core.notify(c, "checkin", s, s.newest, null); }); }
        @JavascriptInterface public void addWidget() {   // in the background: a slow home screen must not freeze the page
            new Thread(() -> {
                AppWidgetManager m = getSystemService(AppWidgetManager.class);
                if (!m.isRequestPinAppWidgetSupported() || !m.requestPinAppWidget(new ComponentName(c, LogWidget.class), null, null)) js("noAddWidget()");
            }).start();
        }
        @JavascriptInterface public void saveFile(String name, String type, String text) {
            saving = text;
            startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name), 2);
        }
    }
}

package com.rizacantire.aygecisi;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.hardware.GeomagneticField;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.SizeF;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Arayüzü APK içinden açar. Veri istekleri /vekil üzerinden doğrudan telefondan çıkar, ayrı sunucu yoktur. */
public class AnaEkran extends Activity {
    private static final String SITE = "appassets.androidplatform.net"; // Android'in uygulama içi sayfalar için ayırdığı ad
    private static final Set<String> KAYNAKLAR = Set.of("opendata.adsb.fi", "api.adsb.lol", "api.open-meteo.com",
            "geographiclib.sourceforge.io", "api.adsbdb.com", "nominatim.openstreetmap.org");
    private static final int AZAMI = 8 << 20, KAMERA = 1, KONUM = 2;

    private static long sonYenileme = -60000;

    private WebView web;
    private PermissionRequest kameraIstegi;
    private GeolocationPermissions.Callback konumIstegi;
    private String konumKaynagi;

    @Override
    protected void onCreate(Bundle durum) {
        super.onCreate(durum);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // geri sayım sırasında ekran kapanmasın
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.zemin));
        FrameLayout kok = new FrameLayout(this);
        kok.addView(web);
        if (Build.VERSION.SDK_INT >= 30) kok.setOnApplyWindowInsetsListener((v, i) -> {
            Insets b = i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(b.left, b.top, b.right, b.bottom);
            return WindowInsets.CONSUMED;
        });
        setContentView(kok);

        WebSettings a = web.getSettings();
        a.setJavaScriptEnabled(true);
        a.setDomStorageEnabled(true);
        a.setGeolocationEnabled(true);
        a.setMediaPlaybackRequiresUserGesture(false);
        a.setAllowFileAccess(false);
        a.setAllowContentAccess(false);
        a.setTextZoom(100);
        a.setUserAgentString(a.getUserAgentString() + " AyGecisi/" + surum());
        web.setWebViewClient(new Istemci());
        web.setWebChromeClient(new Izinler());
        web.loadUrl("https://" + SITE + "/index.html");
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::geri);
    }

    private String surum() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return "0";
        }
    }

    private void geri() { // kamera açıksa önce onu kapat
        web.evaluateJavascript("(()=>{const c=document.querySelector('#cam');if(!c||c.hidden)return false;document.querySelector('#closeCam').click();return true})()",
                s -> { if (!"true".equals(s)) moveTaskToBack(true); });
    }

    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation") // 33 ve üstünde onCreate içindeki geri çağrısı çalışır
    public void onBackPressed() { geri(); }

    @Override
    protected void onPause() { web.onPause(); super.onPause(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onDestroy() { web.destroy(); super.onDestroy(); }

    private boolean izinli(String izin) { return checkSelfPermission(izin) == PackageManager.PERMISSION_GRANTED; }

    @Override
    public void onRequestPermissionsResult(int kod, String[] izinler, int[] sonuc) {
        if (kod == KAMERA && kameraIstegi != null) {
            if (izinli(Manifest.permission.CAMERA)) kameraIstegi.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else kameraIstegi.deny();
            kameraIstegi = null;
        } else if (kod == KONUM && konumIstegi != null) {
            konumIstegi.invoke(konumKaynagi, izinli(Manifest.permission.ACCESS_COARSE_LOCATION), false);
            konumIstegi = null;
        }
    }

    private class Izinler extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest r) {
            boolean kamera = SITE.equals(r.getOrigin().getHost());
            for (String k : r.getResources()) kamera &= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(k);
            if (!kamera) { r.deny(); return; }
            if (izinli(Manifest.permission.CAMERA)) { r.grant(r.getResources()); return; }
            kameraIstegi = r;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, KAMERA);
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String kaynak, GeolocationPermissions.Callback c) {
            if (!SITE.equals(Uri.parse(kaynak).getHost())) { c.invoke(kaynak, false, false); return; }
            if (izinli(Manifest.permission.ACCESS_FINE_LOCATION)) { c.invoke(kaynak, true, false); return; }
            konumIstegi = c;
            konumKaynagi = kaynak;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, KONUM);
        }
    }

    private class Istemci extends WebViewClient {
        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { // sayfa süreci bellek yüzünden kapatılırsa uygulama çökmesin, ekran yenilensin
            ((ViewGroup) v.getParent()).removeView(v);
            long simdi = SystemClock.elapsedRealtime();
            if (simdi - sonYenileme < 60000) finish(); else recreate(); // art arda çöküyorsa döngüye girme
            sonYenileme = simdi;
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { // yol tarifi gibi dış bağlantılar kendi uygulamasında
            if (SITE.equals(r.getUrl().getHost())) return false;
            if ("https".equals(r.getUrl().getScheme())) try {
                startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl()));
            } catch (ActivityNotFoundException ignored) { }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { // arka plan iş parçacığında çağrılır
            Uri u = r.getUrl();
            if (!SITE.equals(u.getHost())) return null;
            String yol = u.getPath() == null ? "/" : u.getPath();
            if (yol.equals("/vekil")) return vekil(u.getQueryParameter("u"));
            if (yol.equals("/cihaz")) return cihaz(u.getQueryParameter("lat"), u.getQueryParameter("lon"));
            if (yol.equals("/github")) return github(u.getQueryParameter("yol"));
            try {
                String ad = yol.equals("/") ? "index.html" : yol.substring(1);
                return new WebResourceResponse(tur(ad), ad.endsWith(".png") ? null : "utf-8", getAssets().open(ad));
            } catch (IOException e) {
                return yanit(404, "yok");
            }
        }
    }

    private static String tur(String ad) {
        return ad.endsWith(".html") ? "text/html" : ad.endsWith(".js") ? "text/javascript" : ad.endsWith(".css") ? "text/css"
                : ad.endsWith(".png") ? "image/png" : "text/plain";
    }

    private static WebResourceResponse yanit(int kod, String metin) {
        return new WebResourceResponse("text/plain", "utf-8", kod, kod == 200 ? "OK" : "Hata", Map.of("Cache-Control", "no-store"),
                new ByteArrayInputStream(metin.getBytes(StandardCharsets.UTF_8)));
    }

    /** decl: pusula kuzeyi ile gerçek kuzey arasındaki açı (derece, doğu artı). fov: arka kameranın uzun kenar görüş açısı, bilinmiyorsa 0. */
    private WebResourceResponse cihaz(String enlem, String boylam) {
        try {
            float decl = new GeomagneticField(Float.parseFloat(enlem), Float.parseFloat(boylam), 0, System.currentTimeMillis()).getDeclination();
            return yanit(200, String.format(Locale.ROOT, "{\"decl\":%.2f,\"fov\":%.1f}", decl, gorusAcisi()));
        } catch (RuntimeException e) {
            return yanit(400, "geçersiz konum");
        }
    }

    private double gorusAcisi() {
        try {
            CameraManager m = getSystemService(CameraManager.class);
            for (String id : m.getCameraIdList()) { // ilk arka kamera: sayfanın da açtığı ana kamera
                CameraCharacteristics k = m.getCameraCharacteristics(id);
                Integer yon = k.get(CameraCharacteristics.LENS_FACING);
                SizeF alan = k.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
                float[] odak = k.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
                if (yon == null || yon != CameraCharacteristics.LENS_FACING_BACK || alan == null || odak == null || odak.length == 0) continue;
                return Math.toDegrees(2 * Math.atan(Math.max(alan.getWidth(), alan.getHeight()) / (2 * odak[0])));
            }
        } catch (CameraAccessException | RuntimeException ignored) { }
        return 0;
    }

    private static final String DEPO = "https://api.github.com/repos/rizacantire/ay-gecisi/", DOSYA = "https://github.com/rizacantire/ay-gecisi/releases/download/";

    /** Arşiv günlerini herkese açık depodan okur. */
    private WebResourceResponse github(String yol) {
        if (yol == null || !yol.matches("releases/(tags/veri[\\w.-]*|\\d+/assets\\?per_page=100&page=\\d)|dosya/veri[\\w.-]*/[\\w.-]+")) return yanit(403, "izinsiz yol");
        boolean dosya = yol.startsWith("dosya/"); // dosyalar API dışından iner, saatlik istek sınırına sayılmaz
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(dosya ? DOSYA + yol.substring(6) : DEPO + yol).openConnection();
            c.setRequestProperty("Accept", dosya ? "application/octet-stream" : "application/vnd.github+json");
            c.setRequestProperty("User-Agent", "moon-transit-planner/1.0");
            c.setConnectTimeout(8000);
            c.setReadTimeout(20000);
            c.setInstanceFollowRedirects(false);
            int kod = c.getResponseCode();
            if (kod == 302) {
                URL hedef = new URL(c.getHeaderField("Location"));
                c.disconnect();
                if (!"https".equals(hedef.getProtocol()) || !hedef.getHost().endsWith(".githubusercontent.com")) return yanit(502, "beklenmeyen adres");
                c = (HttpURLConnection) hedef.openConnection();
                c.setConnectTimeout(8000);
                c.setReadTimeout(20000);
                kod = c.getResponseCode();
            }
            if (kod != 200) return yanit(kod >= 400 && kod < 600 ? kod : 502, "GitHub hatası");
            return new WebResourceResponse("application/octet-stream", null, 200, "OK", Map.of("Cache-Control", "no-store"),
                    new ByteArrayInputStream(oku(c)));
        } catch (IOException | RuntimeException e) {
            return yanit(502, "GitHub'a ulaşılamadı");
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static byte[] oku(HttpURLConnection c) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        try (InputStream i = c.getInputStream()) {
            byte[] t = new byte[16384];
            for (int n; (n = i.read(t)) > 0; ) {
                b.write(t, 0, n);
                if (b.size() > AZAMI) throw new IOException("yanıt çok büyük");
            }
        }
        return b.toByteArray();
    }

    /** Uçak ve yükseklik servisleri tarayıcıdan doğrudan okunmaya izin vermediği için isteği uygulama yapar. */
    private WebResourceResponse vekil(String adres) {
        HttpURLConnection c = null;
        try {
            URL u = new URL(adres);
            if (!"https".equals(u.getProtocol()) || !KAYNAKLAR.contains(u.getHost())) return yanit(403, "izinsiz kaynak");
            c = (HttpURLConnection) u.openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", "moon-transit-planner/1.0");
            c.setRequestProperty("Accept", "application/json");
            int kod = c.getResponseCode();
            if (kod != 200) return yanit(kod >= 400 && kod < 600 ? kod : 502, "kaynak hatası");
            return yanit(200, new String(oku(c), StandardCharsets.UTF_8));
        } catch (IOException | RuntimeException e) {
            return yanit(502, "kaynağa ulaşılamadı");
        } finally {
            if (c != null) c.disconnect();
        }
    }
}

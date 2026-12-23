# Ay Geçişi

Uçakların Ay'ın önünden geçişini nereden ve ne zaman çekebileceğini gösterir. Python 3 dışında kurulum gerekmez.

- `python3 server.py`: bu bilgisayarda, http://localhost:8080
- `python3 server.py --lan`: aynı Wi-Fi'daki telefonda. Ekrana yazılan https adresini aç; sertifika kendinden imzalı olduğu için tarayıcı uyarır.
- `python3 server.py --public`: barındırma hizmetinde (`PORT`, `DB_PATH`, `APP_KEY` ortam değişkenleri). `DB_PATH` kalıcı diskte olmalı. `render.yaml` Render için hazır ayardır; erişim anahtarı orada otomatik üretilir.

Trafik kaydı yalnızca sunucu çalışırken birikir (`trafik.db`, 21 gün, son kullanılan 3 bölge). Planla ve Geçmiş rotalar bu kayda dayanır.

Uçak servislerine konum ~10 km'ye yuvarlanıp gönderilir. Yer aramasında yazdığın metin OpenStreetMap Nominatim'e gider. Yükseklik servisi noktayı ~100 m hassasiyetle, harita sunucusu görüntülenen bölgeyi görür.

## Android

`android/` klasörü, ayrı sunucu olmadan telefonda çalışan sürümdür. Arayüz dosyaları kökten derleme sırasında kopyalanır; `server.py`'nin işini `android/app/src/main/assets/yerel.js` yapar.

- Derleme: `cd android && ./gradlew assembleRelease` (JDK 17+, Android SDK 36). APK: `android/app/build/outputs/apk/release/app-release.apk`
- Güncellemenin eski sürümün üstüne kurulabilmesi için hep aynı imza gerekir: `AY_IMZA=/yol/imza.properties` (içinde `dosya`, `ad`, `parola`). İmza dosyası depoya konmaz. `AY_IMZA` verilmezse deneme imzası kullanılır.
- Trafik kaydı yalnızca uygulama açıkken birikir (IndexedDB, 21 gün).
- Geçmiş uçuşlar: uygulama bu deponun herkese açık **veri** sürümünden eksik günleri indirir (60 gün saklar). İlk kurulum dolu gelsin diye `AY_ARSIV=/gün/dosyaları/klasörü` ile APK'ya günler konabilir.

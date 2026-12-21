# Ay Geçişi

Uçakların Ay'ın önünden geçişini nereden ve ne zaman çekebileceğini gösterir. Python 3 dışında kurulum gerekmez.

- `python3 server.py`: bu bilgisayarda, http://localhost:8080
- `python3 server.py --lan`: aynı Wi-Fi'daki telefonda. Ekrana yazılan https adresini aç; sertifika kendinden imzalı olduğu için tarayıcı uyarır.
- `python3 server.py --public`: barındırma hizmetinde (`PORT`, `DB_PATH`, `APP_KEY` ortam değişkenleri). `DB_PATH` kalıcı diskte olmalı. `render.yaml` Render için hazır ayardır; erişim anahtarı orada otomatik üretilir.

Trafik kaydı yalnızca sunucu çalışırken birikir (`trafik.db`, 21 gün, son kullanılan 3 bölge). Planla ve Geçmiş rotalar bu kayda dayanır.

Uçak servislerine konum ~10 km'ye yuvarlanıp gönderilir. Yükseklik servisi noktayı ~100 m hassasiyetle, harita sunucusu görüntülenen bölgeyi görür.

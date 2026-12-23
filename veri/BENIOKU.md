# Geçmiş uçak izleri

`.github/workflows/gunluk-veri.yml` iki saatte bir adsb.lol arşivine bakar, yeni günü bir kez indirir ve `bolgeler.json` içindeki her bölgenin (150 km) izlerini ayıklar. Eksik günleri (son 30) kendisi tamamlar, 90 günden eskileri siler.

- **Bölgeler:** 51 merkez bütün Türkiye'yi örter; karadaki her nokta bir merkeze en çok 95 km uzaktadır. Her bölgenin kendi sürümü vardır (`tag`), İzmir'inki `veri`.
- **Uygulamadan okumak:** `veri` sürümündeki `bolgeler.json` listesinden en yakın merkez seçilir. Gün dosyası: `releases/download/TAG/iz_ENLEM_BOYLAM_GÜN.json.gz`. `tracks`, `/api/forecast` izleriyle aynı biçimdedir: `pts` = `[UTC saniye, enlem, boylam, GPS yüksekliği m]`.
- **Kapsama** bölgeden bölgeye değişir. İzmir'de yaklaşık 14.000 ft altı arşivde yok, inen ve kalkan uçaklar görünmez.
- Veri: [adsb.lol](https://www.adsb.lol/docs/open-data/historical/), ODbL 1.0.

# Geçmiş uçak izleri

`.github/workflows/gunluk-veri.yml` her gün adsb.lol arşivinden seçili bölgenin (150 km) izlerini ayıklar ve bu deponun **veri** sürümüne `iz_ENLEM_BOYLAM_GÜN.json.gz` dosyası olarak ekler. Eksik günleri kendisi tamamlar, 365 günden eskileri siler.

- **Bölgeyi değiştirmek:** Actions > Günlük uçak verisi > Run workflow, enlem ve boylam. Eski bölgenin dosyaları silinir, son 30 gün yeni bölge için doldurulur. Seçili bölge sürümün açıklamasında durur.
- **Uygulamadan okumak:** `GET /repos/rizacantire/ay-gecisi/releases/tags/veri` bölgeyi verir, dosyalar `/releases/{id}/assets` ile listelenir. `tracks`, `/api/forecast` izleriyle aynı biçimdedir: `pts` = `[UTC saniye, enlem, boylam, GPS yüksekliği m]`.
- **Kapsama:** İzmir'de yaklaşık 14.000 ft altı arşivde yok, inen ve kalkan uçaklar görünmez.
- Veri: [adsb.lol](https://www.adsb.lol/docs/open-data/historical/), ODbL 1.0.

// server.py'nin telefondaki karşılığı: aynı /api yanıtlarını cihazda üretir. Veri istekleri /vekil ile uygulamadan çıkar.
(() => {
  const FT = 0.3048, KT = 0.514444, ARALIK = 30, GUN = 86400, SAKLA = 21, AYNI_BOLGE = 60, dk = () => Date.now()/1000;
  const vekil = async u => { const r = await fetch('/vekil?u=' + encodeURIComponent(u)); if (!r.ok) throw Object.assign(Error('veri kaynağına ulaşılamadı'), { kod: r.status }); return r; };
  const ortanca = a => { a.sort((x, y) => x - y); const i = a.length >> 1; return a.length % 2 ? a[i] : (a[i-1] + a[i])/2; };
  const sayi = Number.isFinite;

  function duzenle(ham, kaynak) {
    let n = ham.now || dk(); if (n > 1e11) n /= 1000;
    const acs = (ham.ac || []).filter(a => sayi(a.alt_baro) && sayi(a.lat) && sayi(a.lon));
    // GPS irtifası olmayanlara, çevredekilerin basınç/GPS farkı oranı uygulanır.
    const o = acs.filter(a => sayi(a.alt_geom) && a.alt_baro > 8000).map(a => a.alt_geom/a.alt_baro), oran = o.length ? ortanca(o) : 1;
    return { now: n, fetched: dk(), source: kaynak, ac: acs.filter(a => (a.seen_pos || 0) <= 45).map(a => {
      const geo = sayi(a.alt_geom);
      return { hex: String(a.hex || ''), cs: String(a.flight || '').trim(), reg: a.r || '', type: a.t || '', lat: a.lat, lon: a.lon,
        alt: (geo ? a.alt_geom : a.alt_baro*oran)*FT, geo, gs: sayi(a.gs) ? a.gs*KT : null, track: a.track ?? a.calc_track ?? null,
        vs: (a.geom_rate ?? a.baro_rate ?? 0)*FT/60, turn: a.track_rate || 0,
        target: a.nav_altitude_mcp ? a.nav_altitude_mcp*FT*oran : null, t: n - (a.seen_pos || 0) }; }) };
  }

  // Uçaklar: konum dışarıya 0,1 dereceye (~10 km) yuvarlanarak gider. Ay alçaktayken çekim olmadığı için daha seyrek sorulur;
  // yedek kaynak adsb.lol günde 500 sorguyla sınırlı olduğundan o devredeyken de aralık uzar.
  let son = null, suren = null, fiKapali = 0;
  const aralik = (lat, lon) => moonAt(dk(), lat, lon, 0).alt < 8 ? 60 : son && son.source === 'adsb.lol' ? 30 : 8;
  async function ucaklar(lat, lon) {
    lat = +lat.toFixed(1); lon = +lon.toFixed(1); const k = lat + ',' + lon;
    if (son && son.k === k && dk() - son.fetched < aralik(lat, lon)) return son;
    if (suren && suren.k === k) return suren.p;
    const p = (async () => {
      let d;
      try {
        if (dk() < fiKapali) throw 0;
        d = duzenle(await (await vekil(`https://opendata.adsb.fi/api/v3/lat/${lat}/lon/${lon}/dist/100`)).json(), 'adsb.fi');
      } catch {
        if (dk() >= fiKapali) fiKapali = dk() + 120;
        d = duzenle(await (await vekil(`https://api.adsb.lol/v2/point/${lat}/${lon}/100`)).json(), 'adsb.lol');
      }
      son = { ...d, k }; kaydet(lat, lon, d).catch(e => console.warn('kayıt atlandı', e)); return son;
    })();
    suren = { k, p }; try { return await p; } finally { if (suren && suren.p === p) suren = null; }
  }

  // Trafik kaydı: uygulama açıkken 30 saniyede bir, IndexedDB'de. Her satır bir andaki bütün uçaklar.
  let vt = null, sonKayit = 0, sonSilme = 0;
  const bekle = r => new Promise((ok, ret) => { r.onsuccess = () => ok(r.result); r.onerror = () => ret(r.error); });
  const bitti = x => new Promise((ok, ret) => { x.oncomplete = () => ok(); x.onerror = x.onabort = () => ret(x.error); });
  function ac() {
    return vt ??= new Promise((ok, ret) => { const r = indexedDB.open('trafik', 2);
      r.onupgradeneeded = e => { const v = r.result; if (e.oldVersion < 1) v.createObjectStore('an', { keyPath: 't' }); v.createObjectStore('iz'); v.createObjectStore('gunler', { keyPath: 'ad' }); }; r.onsuccess = () => ok(r.result); r.onerror = () => { vt = null; ret(r.error); }; });
  }
  async function kaydet(lat, lon, d) {
    if (d.now - sonKayit < ARALIK - 2) return; sonKayit = d.now;
    const x = (await ac()).transaction('an', 'readwrite'), s = x.objectStore('an');
    s.put({ t: Math.round(d.now), lat, lon, u: d.ac.filter(a => a.alt > 600).map(a => [Math.round(a.t), a.hex, a.cs, a.type, a.lat, a.lon, Math.round(a.alt)]) });
    if (d.now - sonSilme > 3600) { sonSilme = d.now; s.delete(IDBKeyRange.upperBound(d.now - SAKLA*GUN)); }
    await bitti(x);
  }
  const km = (a, b, c, d) => Math.hypot((a-c)*111.2, (b-d)*111.3*Math.cos(a*Math.PI/180));

  // Geçmiş uçuş arşivi: günlük dosyalar (depoda veri/BENIOKU.md) saat saat bölünüp saklanır ki bir saat aralığı bütün günü açmadan okunsun.
  const ARSIV_GUN = 60, ARSIV_UZAK = 100, OTOMATIK = 30e6, SEYREK = 15, HESAP_NOKTA = 1.2e6, HESAP_SATIR = 1e5, DOSYA = /^iz_(-?[\d.]+)_(-?[\d.]+)_(\d{4}-\d\d-\d\d)\.json\.gz$/;
  const gunBasi = g => Date.parse(g + 'T00:00:00Z')/1000;
  const gunler = async () => (await bekle((await ac()).transaction('gunler').objectStore('gunler').getAll()));
  async function gunEkle(ad, yanit) {
    const d = await new Response(yanit.body.pipeThrough(new DecompressionStream('gzip'))).json(), t0 = gunBasi(d.day), saat = {};
    if (!sayi(t0) || !Array.isArray(d.tracks)) throw Error('arşiv dosyası bozuk');
    let nokta = 0;
    for (const i of d.tracks) { let son = -Infinity;
      i.pts.forEach((p, j) => { // yoğun bölgelerde telefon yorulmasın: noktalar en az 15 sn arayla, izin sonu korunarak
        if (p[0] - son < SEYREK && j < i.pts.length - 1) return; son = p[0]; nokta++;
        (saat[Math.max(0, Math.min(23, Math.floor((p[0]-t0)/3600)))] ??= []).push([p[0], i.hex, i.cs || '', i.type || '', p[1], p[2], p[3]]); }); }
    const x = (await ac()).transaction(['iz', 'gunler'], 'readwrite'), s = x.objectStore('iz');
    for (const h in saat) s.put(saat[h], [ad, +h]);
    x.objectStore('gunler').put({ ad, gun: d.day, lat: d.lat, lon: d.lon, n: d.tracks.length, nokta }); await bitti(x);
  }
  async function eskileriSil() {
    const sinir = dk() - ARSIV_GUN*GUN, eski = (await gunler()).filter(g => gunBasi(g.gun) < sinir); if (!eski.length) return;
    const x = (await ac()).transaction(['iz', 'gunler'], 'readwrite');
    for (const g of eski) { x.objectStore('iz').delete(IDBKeyRange.bound([g.ad, 0], [g.ad, 23])); x.objectStore('gunler').delete(g.ad); } await bitti(x);
  }
  const taze = ad => { const m = DOSYA.exec(ad); return m && gunBasi(m[3]) > dk() - ARSIV_GUN*GUN; };
  async function paketi() { // APK ile gelen günler
    const r = await fetch('/arsiv/liste.json'); if (!r.ok) return 0;
    const var_ = new Set((await gunler()).map(g => g.ad)); let n = 0;
    for (const ad of await r.json()) if (taze(ad) && !var_.has(ad)) { await gunEkle(ad, await fetch('/arsiv/' + ad.replace(/\.gz$/, '.bin'))); n++; }
    return n;
  }
  const hazir = paketi().catch(e => { console.warn('paket arşivi okunamadı', e); return 0; });
  async function github(yol) {
    const r = await fetch('/github?yol=' + encodeURIComponent(yol));
    if (r.ok) return r;
    throw Error(r.status === 404 ? 'Geçmiş uçuş deposu herkese açık değil, yeni günler alınamadı.' : r.status === 403 || r.status === 429 ? 'GitHub saatlik sınırına ulaşıldı, sonra yeniden denenecek.' : 'GitHub\'a ulaşılamadı.');
  }
  // Seçili yere en yakın arşiv bölgesi. Bölge listesi yoksa ya da yer hepsine uzaksa null.
  let bolgeler = null, bolgeZamani = 0;
  async function bolge() {
    if (!bolgeler || dk() - bolgeZamani > 6*3600) {
      try { bolgeler = await (await github('dosya/veri/bolgeler.json')).json(); bolgeZamani = dk(); localStorage.setItem('bolgeler', JSON.stringify(bolgeler)); }
      catch { bolgeler = JSON.parse(localStorage.getItem('bolgeler') || 'null') || [{ lat: 38.4, lon: 27.1, km: 150, tag: 'veri' }]; }
    }
    return enYakin(bolgeler, S.spot.lat, S.spot.lon);
  }
  const enYakin = (l, lat, lon) => l.map(b => ({ b, d: km(b.lat, b.lon, lat, lon) })).filter(x => x.d < ARSIV_UZAK).sort((a, b) => a.d - b.d)[0]?.b ?? null;
  // Seçili yere en yakın bölgenin günleri; komşu bölgeler aynı uçakları içerdiği için yalnızca biri kullanılır.
  const bolgeGunleri = (g, lat, lon) => { const b = enYakin(g, lat, lon); return b ? g.filter(x => x.lat === b.lat && x.lon === b.lon) : []; };
  // Hesaba girecek günler: içinde iz olanlar, yeniden eskiye.
  const doluGunler = (g, lat, lon) => bolgeGunleri(g, lat, lon).filter(x => x.n > 0).sort((a, b) => a.gun < b.gun ? 1 : -1);
  let kalan = null; // yoğun bölgede kendiliğinden indirilmeyen eski günler: { n, mb }
  const mb = b => (b/1e6).toLocaleString('tr-TR', { maximumFractionDigits: b < 1e7 ? 1 : 0 }) + ' MB';
  let esitlenen = '', esitleniyor = false, sonDeneme = 0, durum = '';
  async function esitle(elle) {
    if (esitleniyor) return; esitleniyor = true; let n = 0, degisti = false;
    try {
      await hazir; const b = await bolge(), et = b ? b.tag : '';
      if (!elle && et === esitlenen && dk() - sonDeneme < 3*3600) { esitleniyor = false; return; }
      sonDeneme = dk(); esitlenen = et; kalan = null;
      if (!b) { durum = 'Bu yer için geçmiş uçuş arşivi yok. Şimdi bölümü burada da çalışır.'; esitleniyor = false; goster(); return; }
      durum = 'Yeni günler aranıyor…'; goster();
      const s = await (await github('releases/tags/' + et)).json(), var_ = new Set((await gunler()).map(g => g.ad)), hepsi = [], eksik = [];
      for (let p = 1; p < 9; p++) { const l = await (await github(`releases/${s.id}/assets?per_page=100&page=${p}`)).json(); hepsi.push(...l.filter(a => a.state === 'uploaded' && taze(a.name))); if (l.length < 100) break; }
      let toplam = 0, bekleyen = 0, bekleyenB = 0; // en yeni gün önce; 30 MB'tan sonrası yalnızca kullanıcı isterse iner
      for (const a of hepsi.sort((a, b) => a.name < b.name ? 1 : -1)) { toplam += a.size; if (var_.has(a.name)) continue; if (elle || toplam <= OTOMATIK) eksik.push(a); else { bekleyen++; bekleyenB += a.size; } }
      if (bekleyen) kalan = { n: bekleyen, b: bekleyenB };
      const boyut = eksik.reduce((t, a) => t + a.size, 0);
      for (const a of eksik) {
        const y = await bolge(); if ((y ? y.tag : '') !== et) { degisti = true; break; } // bu arada başka bölgede bir yer seçildi
        durum = `İndiriliyor: ${n + 1}/${eksik.length} gün, toplam ${mb(boyut)}`; goster(); await gunEkle(a.name, await github(`dosya/${et}/${a.name}`)); n++; }
      await eskileriSil(); durum = degisti ? '' : n ? `${n} yeni gün eklendi.` : 'Hepsi güncel.';
    } catch (e) { durum = /[.]$/.test(e.message) ? e.message : 'Yeni günler alınamadı.'; console.warn(e); }
    esitleniyor = false; goster(); if (n) yenile(); if (degisti) esitle();
  }
  const yenile = () => { S.fc = null; tipKey = null; if (S.tab !== 'now') loadForecast(); if (S.tab === 'plan') loadTips(); };

  // Hedef saat aralığının önceki günlerdeki karşılığında uçulmuş izler: arşiv ve telefonun kendi kaydı birlikte. Yeterli geçmiş yoksa son 24 saatin tüm izleri.
  async function tahmin(lat, lon, t0, t1) {
    await hazir;
    const n = Math.floor(dk()), sure = t1 - t0, x = (await ac()).transaction(['an', 'iz', 'gunler']);
    const anlar = (await bekle(x.objectStore('an').getAll())).filter(p => km(p.lat, p.lon, lat, lon) < AYNI_BOLGE);
    const arsiv = doluGunler(await bekle(x.objectStore('gunler').getAll()), lat, lon), izS = x.objectStore('iz');
    // Ay ne kadar alçaksa uçak o kadar uzakta olabilir; daha uzaktakiler bu noktanın çevresine düşmez.
    const yuk = Math.max(8, Math.min(...[t0, (t0+t1)/2, t1].map(t => moonAt(t, lat, lon, 0).alt))), menzil = Math.min(170, 60 + 13/Math.tan(yuk*Math.PI/180));
    const kutuda = u => km(u[4], u[5], lat, lon) <= menzil;
    let kapsam = 0, mod = 'clock', satir = []; const kullanilan = new Set();
    async function topla(k, a, b) {
      let ars = 0; const hexler = new Set();
      for (const g of arsiv) {
        const g0 = gunBasi(g.gun), p = Math.max(a, g0), q = Math.min(b, g0 + GUN); if (p >= q) continue;
        ars += q - p; kullanilan.add(g.gun);
        const parca = await bekle(izS.getAll(IDBKeyRange.bound([g.ad, Math.floor((p-g0)/3600)], [g.ad, Math.min(23, Math.floor((q-g0)/3600))])));
        for (const s of parca) for (const u of s) if (u[0] >= a && u[0] <= b && kutuda(u)) { satir.push([k, ...u]); hexler.add(u[1]); }
      }
      const y = anlar.filter(p => p.t >= a && p.t <= b); for (const p of y) for (const u of p.u) if (!hexler.has(u[1]) && kutuda(u)) satir.push([k, ...u]);
      return Math.max(Math.min(1, ars/sure), k < 0 ? 0 : y.length*ARALIK/sure);
    }
    for (let k = Math.max(0, Math.floor((t0 - n)/GUN)); k < Math.floor((t1 - n)/GUN) + ARSIV_GUN + 2; k++) {
      if (t0 - k*GUN > n) continue; if (satir.length > HESAP_SATIR) break; // yoğun bölgede en yeni günler yeter
      kapsam += Math.min(1, await topla(k, t0 - k*GUN, t1 - k*GUN));
    }
    if (kapsam < 0.4) { mod = 'corridor'; satir = []; kullanilan.clear(); kapsam = await topla(0, n - GUN, n); }
    const izler = [], acik = new Map();
    satir.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [k, t, hex, cs, type, la, lo, al] of satir) {
      const an = k + hex; let i = acik.get(an); const u = i && i.pts[i.pts.length-1];
      if (u && u[0] === t) continue; // aynı konum raporu iki kez kaydedilmiş
      if (!u || t - u[0] > 240) { i = { k, hex, cs, type, pts: [] }; acik.set(an, i); izler.push(i); }
      i.cs ||= cs; i.pts.push([t, la, lo, al]);
    }
    // Çevredeki en alçak kayıt: arşivin alıcıları alçak uçuşları her yerde duymuyor.
    const yakin = satir.filter(s => km(s[5], s[6], lat, lon) < 50).map(s => s[7]).sort((a, b) => a - b), alcak = yakin.length >= 100 ? yakin[Math.floor(yakin.length*0.01)] : null;
    return { low: alcak, mode: mod, cover: kapsam, hours: arsiv.length*24 + anlar.length*ARALIK/3600, archive: kullanilan.size, tracks: izler.filter(i => i.pts.length > 1) };
  }

  // Günlük izler, en iyi zamanlar hesabı için: her gün, uçak başına zamana göre sıralı noktalar.
  async function gecmis(lat, lon) {
    await hazir;
    const x = (await ac()).transaction(['iz', 'gunler']), out = [];
    let nokta = 0;
    for (const g of doluGunler(await bekle(x.objectStore('gunler').getAll()), lat, lon)) {
      nokta += g.nokta ?? g.n*25; if (nokta > HESAP_NOKTA) break;
      const by = new Map();
      for (const s of await bekle(x.objectStore('iz').getAll(IDBKeyRange.bound([g.ad, 0], [g.ad, 23])))) for (const u of s) { let i = by.get(u[1]); if (!i) by.set(u[1], i = { pts: [] }); i.pts.push([u[0], u[4], u[5], u[6]]); }
      for (const i of by.values()) i.pts.sort((a, b) => a[0] - b[0]);
      out.push({ day: g.gun, tracks: [...by.values()] });
    }
    return out;
  }

  // Arşiv durumu (yalnızca Android)
  const kutu = document.createElement('details'); kutu.id = 'arsiv';
  kutu.innerHTML = `<summary></summary><p class="empty" id="arsivDurum"></p><button id="arsivAl" type="button">Şimdi güncelle</button>`;
  document.querySelector('footer').before(kutu);
  const oge = s => kutu.querySelector(s);
  async function goster() {
    const hep = bolgeGunleri(await gunler(), S.spot.lat, S.spot.lon), l = hep.filter(g => g.n > 0).map(g => g.gun).sort(), son = l.length && new Date(gunBasi(l[l.length-1])*1000).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    oge('summary').textContent = l.length ? `Buranın geçmiş uçuşları: ${l.length} gün, son gün ${son}` : 'Buranın geçmiş uçuşları: yok';
    const bos = !l.length && hep.length > 0; window.arsivBos = bos;
    oge('#arsivDurum').textContent = bos && !esitleniyor ? 'Bu bölgede arşivin alıcısı yok, geçmiş uçuş kaydedilmemiş. Şimdi bölümü burada da çalışabilir.'
      : (durum || 'Yeni günler kendiliğinden iner.') + (kalan && !esitleniyor ? ` Burası yoğun bir bölge: ${kalan.n} eski gün daha var (${mb(kalan.b)}), istersen Wi-Fi'dayken indir.` : '');
    oge('#arsivAl').textContent = kalan ? `${kalan.n} günü indir (${mb(kalan.b)})` : 'Şimdi güncelle';
    oge('#arsivAl').disabled = esitleniyor;
  }
  oge('#arsivAl').onclick = () => esitle(true);
  addEventListener('load', async () => { goster(); const n = await hazir; await eskileriSil().catch(() => {}); goster(); if (n) yenile(); esitle(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) esitle(); });
  let yerT; window.arsivYeri = () => { clearTimeout(yerT); yerT = setTimeout(() => { if (!esitleniyor) durum = ''; goster(); esitle(); }, 500); };
  window.arsivIniyor = () => esitleniyor;

  async function sakli(k, yap) {
    const v = localStorage.getItem('c:' + k); if (v !== null) return JSON.parse(v);
    const y = await yap(); try { localStorage.setItem('c:' + k, JSON.stringify(y)); } catch {} return y;
  }
  // Elipsoit üstü zemin yüksekliği = deniz seviyesinden yükseklik + jeoit (GPS irtifasıyla aynı referans).
  async function zemin(lat, lon) {
    lat = +lat.toFixed(3); lon = +lon.toFixed(3); const gl = Math.round(lat*2)/2, go = Math.round(lon*2)/2;
    const msl = await sakli(`e${lat},${lon}`, async () => { const e = (await (await vekil(`https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`)).json()).elevation[0]; if (!sayi(e)) throw Error('yükseklik'); return e; });
    const geoid = await sakli(`g${gl},${go}`, async () => { const m = /EGM2008<\/a>\s*=\s*<font color="blue">(-?[\d.]+)/.exec(await (await vekil(`https://geographiclib.sourceforge.io/cgi-bin/GeoidEval?input=${gl}+${go}`)).text()); if (!m) throw Error('jeoit'); return +m[1]; }).catch(() => null);
    return { h: msl + (geoid || 0), msl, geoid };
  }
  // Yer arama: yalnızca kullanıcı aramayı başlatınca, OpenStreetMap Nominatim.
  const ara = async q => (await (await vekil('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&accept-language=tr&q=' + encodeURIComponent(q))).json())
    .map(p => { const [ad, ...kalan] = p.display_name.split(', '); return { name: ad, sub: kalan.join(', '), lat: +p.lat, lon: +p.lon }; });
  // Çok noktanın deniz seviyesinden yüksekliği, tek istekte 100 nokta. Sonuçlar ~100 m'lik kareyle saklanır.
  let kot = null;
  async function kotlar(l) {
    kot ??= new Map(JSON.parse(localStorage.getItem('kot') || '[]'));
    const ad = l.map(([a, b]) => a.toFixed(3) + ',' + b.toFixed(3)), yok = [...new Set(ad.filter(k => !kot.has(k)))];
    for (let i = 0; i < yok.length; i += 100) {
      const p = yok.slice(i, i + 100).map(k => k.split(',')), e = (await (await vekil(`https://api.open-meteo.com/v1/elevation?latitude=${p.map(q => q[0])}&longitude=${p.map(q => q[1])}`)).json()).elevation;
      if (!Array.isArray(e) || e.length !== p.length) throw Error('yükseklik'); p.forEach((q, j) => kot.set(q.join(), e[j]));
    }
    if (yok.length) try { localStorage.setItem('kot', JSON.stringify([...kot].slice(-8000))); } catch {}
    return ad.map(k => kot.get(k));
  }
  const sefer = cs => sakli('r' + cs, async () => {
    try {
      const f = (await (await vekil('https://api.adsbdb.com/v0/callsign/' + cs)).json()).response.flightroute, p = a => ({ iata: a.iata_code, city: a.municipality, lat: a.latitude, lon: a.longitude });
      return { from: p(f.origin), to: p(f.destination) };
    } catch (e) { if (e.kod === 404) return null; throw e; }
  });

  window.yerelApi = async yol => {
    const u = new URL(yol, location.origin), q = k => +u.searchParams.get(k), lat = q('lat'), lon = q('lon');
    if (u.pathname === '/api/aircraft') { const d = await ucaklar(lat, lon); return { ...d, now: d.now + dk() - d.fetched }; }
    if (u.pathname === '/api/ground') return zemin(lat, lon);
    if (u.pathname === '/api/forecast') return tahmin(lat, lon, q('from'), q('to'));
    if (u.pathname === '/api/device') return (await fetch(`/cihaz?lat=${lat}&lon=${lon}`)).json();
    if (u.pathname === '/api/search') return ara(u.searchParams.get('q').slice(0, 100));
    if (u.pathname === '/api/history') return gecmis(lat, lon);
    if (u.pathname === '/api/heights') return kotlar(u.searchParams.get('p').split(';').map(q => q.split(',').map(Number)));
    if (u.pathname === '/api/route') return sefer(u.searchParams.get('cs'));
    throw Error('bilinmeyen istek');
  };
})();

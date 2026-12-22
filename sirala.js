// Önümüzdeki günleri tarar: geçmiş günlerin izlerini o günün Ay'ıyla birleştirip en olası bölge ve saatleri sıralar.
// astro.js'ten sonra yüklenir. gecmis: [{ day: 'YYYY-AA-GG', tracks: [{ pts: [[t, enlem, boylam, yükseklik m], …] }] }]
const SIRA = { HUCRE: 1000, YARICAP: 1000, ADIM: 5, DILIM: 1800, ALT: 15, ARALIK: 240 };

// Ay yönü, nokta çevresindeki düzlemde; dakikada bir hesaplanıp ara değer alınır.
function ayYonu(t0, t1, lat, lon) {
  const b = enu(lat, lon), o = toEcef(lat, lon, 0), v = [], g = [];
  for (let t = t0; t <= t1 + 60; t += 60) {
    const m = moonState(t), d = sub(m.p, o), L = norm(d);
    v.push([dot(d, b.e)/L, dot(d, b.n)/L, dot(d, b.u)/L]); g.push(Math.asin(dot(m.sun, b.u)/norm(m.sun))/RAD);
  }
  return { v, gunes: t => g[Math.round((t - t0)/60)], ay: t => { const d = v[Math.round((t - t0)/60)]; return { az: (Math.atan2(d[0], d[1])/RAD + 360) % 360, alt: Math.asin(d[2])/RAD }; } };
}
// İzleri bir kez düzleme çevirir: her parça [saniye (gün içi), x, y, z, …], dünya eğriliği dahil.
function duzlem(gecmis, lat, lon) {
  return gecmis.map(g => { const t0 = Date.parse(g.day + 'T00:00:00Z')/1000;
    return g.tracks.map(tr => { const a = new Float64Array(tr.pts.length*4);
      tr.pts.forEach((p, i) => { const [x, y] = local(p[1], p[2], lat, lon); a.set([p[0] - t0, x, y, p[3] - (x*x + y*y)/(2*WGS_A)], i*4); }); return a; }); });
}
// Bir gün (UTC gece yarısı t0) için sayım: dilim x geçmiş gün x hücre. Hücre: merkezine YARICAP içinde geçiş çizgisi düşen uçak sayısı.
function say(t0, izler, lat, lon, reach) {
  const { HUCRE: H, YARICAP: R, ADIM, DILIM, ALT } = SIRA, N = Math.ceil(reach/H), W = 2*N, C = W*W, yon = ayYonu(t0, t0 + DAY_S, lat, lon);
  const sinAlt = Math.sin(ALT*RAD), S = DAY_S/DILIM, D = izler.length, say = Array(S).fill(null), damga = new Int32Array(C); let no = 0;
  const kenar = reach + R, k = Math.ceil(R/H);
  izler.forEach((gun, d) => gun.forEach(a => {
    let dilim = -1;
    for (let i = 4; i < a.length; i += 4) {
      const dt = a[i] - a[i-4]; if (dt <= 0 || dt > SIRA.ARALIK) continue;
      const n = Math.max(1, Math.round(dt/ADIM));
      for (let j = 0; j < n; j++) {
        const u = j/n, t = a[i-4] + u*dt; if (t < 0 || t >= DAY_S) continue;
        const m = t/60 | 0, f = t/60 - m, p = yon.v[m], q = yon.v[m+1], up = p[2] + f*(q[2]-p[2]); if (up < sinAlt) continue;
        const X = a[i-3] + u*(a[i+1]-a[i-3]), Y = a[i-2] + u*(a[i+2]-a[i-2]), Z = a[i-1] + u*(a[i+3]-a[i-1]);
        const e = (p[0] + f*(q[0]-p[0]))/up, w = (p[1] + f*(q[1]-p[1]))/up;
        let x = X - e*Z, y = Y - w*Z; const z = Z + (x*x + y*y)/(2*WGS_A); x = X - e*z; y = Y - w*z;
        if (x*x + y*y > kenar*kenar) continue;
        const s = t/DILIM | 0; if (s !== dilim) { dilim = s; no++; }
        const cx = Math.floor(x/H) + N, cy = Math.floor(y/H) + N;
        for (let gx = Math.max(0, cx-k); gx <= Math.min(W-1, cx+k); gx++) for (let gy = Math.max(0, cy-k); gy <= Math.min(W-1, cy+k); gy++) {
          const h = gy*W + gx; if (damga[h] === no) continue;
          const ex = (gx-N+.5)*H - x, ey = (gy-N+.5)*H - y; if (ex*ex + ey*ey > R*R*1.2) continue; // 1.2: adımlar arası boşluk
          damga[h] = no; const b = say[s] ??= new Uint8Array(D*C), c = d*C + h; if (b[c] < 255) b[c]++;
        }
      }
    }
  }));
  return { say, N, W, C, D, S, yon };
}
const DAY_S = 86400;
// Bir saatlik pencereleri (yarım saatte bir başlar) sıralar. Dönen: { t0, t1, lat, lon, gun: geçiş görülen gün, D, ort: günlük ortalama uçak, az, alt, karanlik }
function pencereler(t0, r, lat, lon, reach, secim) {
  const { say, N, W, C, D, S, yon } = r, H = SIRA.HUCRE, out = [];
  for (let s = 0; s < S; s++) {
    const a = say[s], b = say[s+1], bas = t0 + s*SIRA.DILIM, orta = bas + SIRA.DILIM; if (!a && !b || bas < secim.simdi) continue;
    const ay = yon.ay(orta), karanlik = yon.gunes(orta) < -4; if (secim.karanlik && !karanlik || ay.alt < SIRA.ALT) continue;
    for (let h = 0; h < C; h++) {
      const x = (h % W - N + .5)*H, y = ((h/W | 0) - N + .5)*H; if (x*x + y*y > reach*reach) continue;
      let gun = 0, top = 0; for (let d = 0; d < D; d++) { const n = (a ? a[d*C+h] : 0) + (b ? b[d*C+h] : 0); if (n) { gun++; top += n; } }
      if (gun > 1) out.push({ t0: bas, t1: bas + 2*SIRA.DILIM, x, y, gun, D, ort: top/D, az: ay.az, alt: ay.alt, karanlik });
    }
  }
  return out.sort((p, q) => q.gun - p.gun || q.ort - p.ort || Math.hypot(p.x, p.y) - Math.hypot(q.x, q.y));
}
// Tek günün (UTC gece yarısı t0) en iyi saatleri: aralarında en az 2 saat olan en çok adet öneri, her biri en iyi yeriyle.
// yukseklik([[enlem, boylam], …]) (en çok 100 nokta) deniz seviyesinden metreleri döndürür; 0 ve altı deniz sayılıp atlanır. Verilmezse deniz ayıklanmaz.
async function gunEnIyileri(izler, t0, { lat, lon, reach = 15000, simdi = 0, adet = 3, karanlik = true, yukseklik }, bilinen = new Map()) {
  const sec = [], hepsi = pencereler(t0, say(t0, izler, lat, lon, reach), lat, lon, reach, { simdi, karanlik }), ad = p => p.x + ',' + p.y;
  for (let i = 0; i < hepsi.length && sec.length < adet; i++) {
    const p = hepsi[i], yakin = q => Math.abs(q.t0 - p.t0) < 7200;
    if (sec.some(yakin)) continue;
    if (yukseklik && !bilinen.has(ad(p))) {
      const sor = new Map(); for (let j = i; j < hepsi.length && sor.size < 100; j++) if (!bilinen.has(ad(hepsi[j])) && !sec.some(q => Math.abs(q.t0 - hepsi[j].t0) < 7200)) sor.set(ad(hepsi[j]), hepsi[j]);
      const m = await yukseklik([...sor.values()].map(q => Object.values(fromLocal(q.x, q.y, lat, lon)))); [...sor.keys()].forEach((k, j) => bilinen.set(k, m[j]));
    }
    if (yukseklik && bilinen.get(ad(p)) <= 0) continue;
    sec.push({ ...p, ...fromLocal(p.x, p.y, lat, lon) });
  }
  return sec;
}
// Ana giriş: bugünden başlayarak gunler kadar UTC günü. Günler arasında ekrana nefes aldırır; iptal() true dönerse null verir.
async function enIyiler(gecmis, secim, iptal = () => false) {
  const izler = duzlem(gecmis, secim.lat, secim.lon), g0 = Math.floor(secim.simdi/DAY_S)*DAY_S, out = [], bilinen = new Map();
  for (let i = 0; i < (secim.gunler ?? 8); i++) {
    await new Promise(r => setTimeout(r)); if (iptal()) return null;
    out.push(...await gunEnIyileri(izler, g0 + i*DAY_S, secim, bilinen));
  }
  return out.sort((p, q) => q.gun/q.D - p.gun/p.D || q.ort - p.ort);
}

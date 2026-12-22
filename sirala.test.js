// node sirala.test.js — yapay bir uçak her gün aynı saatte geçer; önerilen yer, tam hesapla (shadow) bulunan geçiş çizgisinde olmalı.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
vm.runInThisContext(['astro.js', 'sirala.js'].map(f => fs.readFileSync(`${__dirname}/${f}`, 'utf8')).join('\n') + '\nglobalThis.T = { enIyiler, shadow, moonState, local, sub, dot, norm };');
const lat = 38.42, lon = 27.14, saat = 18.25*3600, gun = d => Date.parse(`2026-12-${d}T00:00:00Z`)/1000;
const iz = t0 => ({ pts: [...Array(41)].map((_, i) => [t0 + saat + (i-20)*15, 38.45, 27.6 + (i-20)*0.03, 11000]) });
const gecmis = [12, 13, 14, 15, 16].map(d => ({ day: `2026-12-${d}`, tracks: d === 14 ? [] : [iz(gun(d))] }));
(async () => {
  const secim = { lat, lon, reach: 40000, simdi: gun(20), gunler: 1 };
  const [p, ...kalan] = await T.enIyiler(gecmis, secim);
  assert.equal(kalan.length, 0); assert.equal(p.gun, 4); assert.equal(p.D, 5); assert(p.karanlik);
  assert(p.t0 <= gun(20) + saat && p.t1 >= gun(20) + saat);
  const d = Math.min(...iz(gun(20)).pts.flatMap((q, i, a) => i ? [...Array(30)].map((_, j) => { const u = j/30, r = a[i-1], v = [0, 1, 2, 3].map(k => r[k] + u*(q[k]-r[k]));
    const s = T.shadow(T.moonState(v[0]).p, { lat: v[1], lon: v[2], h: v[3] }, 0); return s ? Math.hypot(...T.local(s.lat, s.lon, p.lat, p.lon)) : Infinity; }) : []));
  assert(d < 1200, `çizgiye uzaklık ${d}`);
  assert.deepEqual(await T.enIyiler(gecmis, { ...secim, simdi: gun(20) + saat + 3600 }), []);   // geçmiş saat önerilmez
  assert.equal(await T.enIyiler(gecmis, secim, () => true), null);
  const yukseklik = async l => l.map(([la, lo]) => Math.hypot(...T.local(la, lo, p.lat, p.lon)) < 3000 ? 0 : 50);   // ilk öneri denizde
  const [q] = await T.enIyiler(gecmis, { ...secim, yukseklik });
  assert.equal(q.gun, 4); assert(Math.hypot(...T.local(q.lat, q.lon, p.lat, p.lon)) >= 3000);
  console.log('tamam');
})();

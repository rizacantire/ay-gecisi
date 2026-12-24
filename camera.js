// Kamera görünümü: Ay'ı ve uçakların gökyüzündeki yolunu canlı görüntünün üstüne çizer.
const C = { on: false, stream: null, rot: null, yaw: 0, pitch: 0, raf: 0, fov: 70, decl: 0, mode: null, n: 0, seen: [] };

const PLANE = new Path2D('M12 1l2 7 9 6v2l-9-3-1 6 3 2v2l-4-1-4 1v-2l3-2-1-6-9 3v-2l9-6z');

// Cihaz -> dünya (doğu, kuzey, yukarı) dönüşümü, W3C DeviceOrientation sırası Z-X'-Y''
function rotation(alpha, beta, gamma) {
  const [a, b, g] = [alpha*RAD, beta*RAD, gamma*RAD], ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  return [[ca*cg - sa*sb*sg, -sa*cb, ca*sg + sa*sb*cg], [sa*cg + ca*sb*sg, ca*cb, sa*sg - ca*sb*cg], [-cb*sg, sb, cb*cg]];
}
const camAz = R => { const x = -R[0][2], y = -R[1][2]; return { az: (Math.atan2(x, y)/RAD + 360) % 360, alt: Math.asin(Math.max(-1, Math.min(1, -R[2][2])))/RAD }; };
const wrap = d => ((d + 540) % 360) - 180;
// Yön iki algılayıcıdan gelir. Göreli olan (jiroskop) titremez ama kuzeyi bilmez; mutlak olan (pusula) kuzeyi bilir ama
// metal, mıknatıs ve şarj yüzünden saniyeler içinde 10-15° oynayabilir. Görüntü jiroskopu izler; pusula yalnızca
// aradaki farkı (yaw) yavaşça öğretir. Ay'a hizalandıktan sonra pusula hiç kullanılmaz.
const YAW_S = 45;
const blend = (o, R) => o ? o.map((r, i) => r.map((v, j) => v + 0.5*(R[i][j] - v))) : R;
function learnYaw(want, at) { // want: göreli azimutu gerçek azimuta çeviren fark
  C.seen.push([at, want]); while (at - C.seen[0][0] > 5000) C.seen.shift();
  if (C.aligned) return;
  if (!C.n) C.yaw = want;
  const dt = Math.min(0.2, (at - (C.yawAt ?? at))/1000); C.yawAt = at; C.n++;
  C.yaw = wrap(C.yaw + Math.max(1/C.n, dt/YAW_S)*wrap(want - C.yaw));
}
function compassSpread() { // son 5 saniyede pusulanın oynadığı açı
  if (C.seen.length < 20) return 0; const o = C.seen[0][1], d = C.seen.map(s => wrap(s[1] - o)).sort((a, b) => a - b);
  return d[Math.floor(d.length*0.95)] - d[Math.floor(d.length*0.05)];
}
function onOrient(e) {
  if (e.alpha == null || e.beta == null) return;
  const at = performance.now(), R = rotation(e.alpha, e.beta, e.gamma), abs = e.type === 'deviceorientationabsolute' || e.absolute === true;
  if (!abs) {
    if (C.mode !== 'rel') { C.mode = 'rel'; C.rot = null; C.n = 0; C.seen = []; if (C.aligned) unalign(); }
    C.raw = R; C.rawAt = at; C.rot = blend(C.rot, R);
    if (e.webkitCompassHeading != null) learnYaw(wrap(e.webkitCompassHeading - (360 - e.alpha) + C.decl), at); // iOS
  } else if (C.raw && at - C.rawAt < 500) { // iki algılayıcı arasındaki düşey eksen dönmesi
    if (at - C.rawAt > 60) return; const Q = C.raw, m = (i, j) => R[i][0]*Q[j][0] + R[i][1]*Q[j][1] + R[i][2]*Q[j][2];
    learnYaw(wrap(C.decl - Math.atan2(m(1, 0) - m(0, 1), m(0, 0) + m(1, 1))/RAD), at);
  } else if (C.mode !== 'rel' && at - C.openAt > 700) { // jiroskop yok: pusulayla yetin
    C.mode = 'abs'; C.rot = blend(C.rot, R); if (!C.aligned) C.yaw = C.decl;
  }
}
function unalign() { C.aligned = false; C.pitch = 0; $('#align').textContent = 'Ay\'a hizala'; }
function compassWarn() {
  return C.aligned ? (performance.now() - C.alignedAt > 180000 ? 'Hizalama 3 dakikayı geçti, geçişten önce tazele.' : '')
    : C.mode === 'rel' && !C.n && performance.now() - C.openAt > 3000 ? 'Pusula okunamıyor. Doğru yön için Ay\'a hizala.'
    : compassSpread() > 5 ? 'Pusula kararsız, Ay\'ın yönü birkaç derece yanlış olabilir. Metal ve şarj aletinden uzaklaş, Ay görününce hizala.' : '';
}
// az/alt -> ekran noktası; arkada kalıyorsa behind
function project(az, alt, w, h, f, angle) {
  const A = (az - C.yaw)*RAD, E = (alt - C.pitch)*RAD, v = [Math.cos(E)*Math.sin(A), Math.cos(E)*Math.cos(A), Math.sin(E)];
  const R = C.rot, d = [0, 1, 2].map(j => R[0][j]*v[0] + R[1][j]*v[1] + R[2][j]*v[2]), c = Math.cos(angle*RAD), s = Math.sin(angle*RAD);
  const x = d[0]*c - d[1]*s, y = d[0]*s + d[1]*c, z = -d[2];
  return z > 0.05 ? { x: w/2 + f*x/z, y: h/2 - f*y/z } : { behind: true, x, y };
}
function frameCam() {
  if (!C.on) return; C.raf = requestAnimationFrame(frameCam);
  const cv = $('#sky'), dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight, vid = $('#video');
  if (cv.width !== Math.round(w*dpr) || cv.height !== Math.round(h*dpr)) { cv.width = Math.round(w*dpr); cv.height = Math.round(h*dpr); }
  const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
  const s = S.spot, hg = groundH(s.lat, s.lon), t = now(), m = moonAt(t, s.lat, s.lon, hg), T = S.target;
  C.moon = m;
  const best = S.preds.map(p => { if (!p.near || p.near.d > 60000) return null; if (!p.sk || t - p.sk.at > 5) p.sk = { at: t, ...closest(p.ac, p.near.t, 40, s.lat, s.lon, hg) }; return { p, ...p.sk }; }).filter(b => b && b.t > t).sort((a, b) => a.sep - b.sep)[0];
  const R = moonRadiusDeg(m.range);
  $('#camInfo').textContent = !C.rot ? 'Yön algılayıcısı bekleniyor. Bu görünüm telefonda çalışır.' : m.alt < 0 ? 'Ay şu an ufkun altında.' :
    !best ? 'Önümüzdeki 15 dakikada Ay\'a yaklaşan uçak yok.' : `${best.p.ac.cs || best.p.ac.hex}: ${mmss(best.t - t)} sonra ` + (best.sep < R ? 'Ay\'ın önünden geçecek' : `Ay'ın ${nf(best.sep, 1)}° yanından geçecek (${nf(best.sep/(2*R), best.sep < 5 ? 1 : 0)} Ay çapı)`);
  const warn = compassWarn(); if ($('#camWarn').textContent !== warn) $('#camWarn').textContent = warn;
  if (!C.rot) return;
  const long = vid.videoWidth ? Math.max(vid.videoWidth, vid.videoHeight)*Math.max(w/vid.videoWidth, h/vid.videoHeight) : Math.max(w, h);
  const f = long/2/Math.tan(C.fov/2*RAD), angle = screen.orientation?.angle ?? window.orientation ?? 0, P = (az, alt) => project(az, alt, w, h, f, angle);
  x.lineWidth = 2; x.font = '600 14px system-ui'; x.textAlign = 'center'; x.lineJoin = 'round';
  const text = (s, px, py, col) => { x.strokeStyle = '#000a'; x.lineWidth = 4; x.strokeText(s, px, py); x.fillStyle = col; x.fillText(s, px, py); };
  for (const p of S.preds) {
    const hot = best && best.p === p, col = hot ? '#ff8f6b' : '#7db4dc', pts = [], end = hot ? Math.max(120, best.t - t + 30) : 120;
    for (let i = 0; i <= end; i += end/40) { const q = planeAt(p.ac, t + i), a = azAlt(toEcef(q.lat, q.lon, q.h), s.lat, s.lon, hg); if (a.alt < 3) { if (!i) break; continue; } pts.push({ i, ...P(a.az, a.alt) }); }
    if (!pts.length || pts[0].i) { if (!hot) continue; }
    x.strokeStyle = col; x.lineWidth = hot ? 3 : 1.5; x.setLineDash(hot ? [] : [4, 6]); x.beginPath(); let pen = false;
    for (const q of pts) { if (q.behind) { pen = false; continue; } pen ? x.lineTo(q.x, q.y) : x.moveTo(q.x, q.y); pen = true; }
    x.stroke(); x.setLineDash([]);
    const vis = pts.filter(q => !q.behind), at = i => { const q = planeAt(p.ac, t + i), a = azAlt(toEcef(q.lat, q.lon, q.h), s.lat, s.lon, hg); return a.alt < 3 ? null : { ...P(a.az, a.alt), km: a.range/1000 }; };
    if (vis.length > 1) { // çizginin ucunda gidiş yönü oku
      const e = vis[vis.length-1], b = vis[vis.length-2]; x.save(); x.translate(e.x, e.y); x.rotate(Math.atan2(e.y - b.y, e.x - b.x)); x.fillStyle = col; x.beginPath(); x.moveTo(9, 0); x.lineTo(-5, -6); x.lineTo(-5, 6); x.fill(); x.restore();
    }
    let prev = at(0);
    for (let i = 60; i <= end; i += 60) { // dakika işaretleri; sıkışıksa atla
      const k = at(i); if (!k || k.behind) continue; if (prev && !prev.behind && Math.hypot(k.x - prev.x, k.y - prev.y) < 44) continue;
      x.fillStyle = col; x.beginPath(); x.arc(k.x, k.y, 3, 0, 7); x.fill(); x.font = '500 12px system-ui'; text(`${i/60} dk`, k.x, k.y + 18, col); x.font = '600 14px system-ui'; prev = k;
    }
    const q = at(0);
    if (q && !q.behind) { // uçağın şu anki yeri, gidiş yönüne dönük
      const n = at(3), k = n && !n.behind ? Math.atan2(n.y - q.y, n.x - q.x) + Math.PI/2 : 0, z = hot ? 1.5 : 1.15;
      x.save(); x.translate(q.x, q.y); x.rotate(k); x.scale(z, z); x.translate(-12, -12); x.lineWidth = 3; x.strokeStyle = '#000a'; x.stroke(PLANE); x.fillStyle = col; x.fill(PLANE); x.restore();
      text(`${p.ac.cs || p.ac.hex}, ${nf(q.km)} km`, q.x, q.y - 22, col);
    }
  }
  if (m.alt < 0) return;
  const q = P(m.az, m.alt), real = f*Math.tan(R*RAD), r = Math.max(real, 16);
  const disc = (c, col) => { x.fillStyle = col; x.beginPath(); x.arc(c.x, c.y, real, 0, 7); x.fill(); }; // gerçek Ay boyu; halka yalnızca bulmayı kolaylaştırır
  if (best && best.t - t > 20) { // geçiş anında Ay'ın olacağı yer
    const m2 = moonAt(best.t, s.lat, s.lon, hg), g = P(m2.az, m2.alt);
    if (!g.behind && !q.behind) {
      const L = Math.hypot(g.x - q.x, g.y - q.y), ux = (g.x - q.x)/(L || 1), uy = (g.y - q.y)/(L || 1);
      x.strokeStyle = '#ff8f6b'; x.lineWidth = 2; x.setLineDash([4, 4]); x.beginPath(); x.arc(g.x, g.y, r, 0, 7); x.stroke();
      if (L > 2*r) { x.beginPath(); x.moveTo(q.x + ux*r, q.y + uy*r); x.lineTo(g.x - ux*r, g.y - uy*r); x.stroke(); }
      x.setLineDash([]); disc(g, '#ff8f6b'); text(`Ay, ${mmss(best.t - t)} sonra`, g.x, g.y - r - 8, '#ff8f6b');
    }
  }
  if (!q.behind && q.x > 0 && q.x < w && q.y > 60 && q.y < h - 130) { x.strokeStyle = '#f2e3b3'; x.lineWidth = 2; x.beginPath(); x.arc(q.x, q.y, r, 0, 7); x.stroke(); disc(q, '#f2e3b3'); text(`Ay şimdi, %${nf(m.illum*100)}`, q.x, q.y + r + 18, '#f2e3b3'); }
  else { // ekran dışındaki Ay'a ok
    const dx = q.behind ? q.x : q.x - w/2, dy = q.behind ? -q.y : q.y - h/2, k = Math.atan2(dy, dx), ox = w/2 + Math.cos(k)*Math.min(w, h)*.36, oy = h/2 + Math.sin(k)*Math.min(w, h)*.36;
    x.save(); x.translate(ox, oy); x.rotate(k); x.fillStyle = '#f2e3b3'; x.beginPath(); x.moveTo(18, 0); x.lineTo(-10, -12); x.lineTo(-10, 12); x.fill(); x.restore(); text('Ay bu yönde', ox, oy + 32, '#f2e3b3');
  }
  if (C.aiming) { x.strokeStyle = '#fff'; x.lineWidth = 1; x.beginPath(); x.moveTo(w/2 - 24, h/2); x.lineTo(w/2 + 24, h/2); x.moveTo(w/2, h/2 - 24); x.lineTo(w/2, h/2 + 24); x.stroke(); }
}
function align() { // ekranın ortasındaki gerçek Ay'ı hesaplanan konuma eşitle
  if (!C.rot || !C.moon || C.moon.alt < 0) return;
  if (!C.aiming) { C.aiming = true; $('#align').textContent = 'Ay ortada, hizala'; return; }
  const a = camAz(C.rot); C.yaw = wrap(C.moon.az - a.az); C.pitch = C.moon.alt - a.alt; C.aligned = true; C.alignedAt = performance.now(); C.aiming = false; $('#align').textContent = 'Yeniden hizala';
}
async function openCam() {
  const ask = window.DeviceOrientationEvent?.requestPermission; // iOS izni dokunuşla aynı anda istenmeli
  const orient = ask ? DeviceOrientationEvent.requestPermission().catch(() => 'denied') : Promise.resolve('granted');
  Object.assign(C, { on: true, rot: null, raw: null, mode: null, n: 0, seen: [], yawAt: null, yaw: 0, pitch: 0, openAt: performance.now(), aligned: false, aiming: false });
  if (window.yerelApi) api(`/api/device?lat=${S.spot.lat.toFixed(1)}&lon=${S.spot.lon.toFixed(1)}`).then(d => { if (d.fov > 50 && d.fov < 95) C.fov = d.fov; C.yaw += C.aligned ? 0 : d.decl - C.decl; C.decl = d.decl; C.seen = []; }).catch(() => {});
  $('#cam').hidden = false; $('#align').textContent = 'Ay\'a hizala'; $('#camNote').textContent = S.gps ? '' : 'Yol, haritada seçili noktaya göre çiziliyor. Bulunduğun yer için önce Konumum\'a dokun.';
  addEventListener('deviceorientationabsolute', onOrient); addEventListener('deviceorientation', onOrient); frameCam();
  try {
    if (!navigator.mediaDevices) throw 0;
    const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } }, audio: false });
    if (!C.on) return st.getTracks().forEach(t => t.stop());
    C.stream = st; $('#video').srcObject = st; await $('#video').play();
  } catch { if (C.on) $('#camNote').textContent = isSecureContext ? 'Kamera açılamadı; izinleri kontrol et. Yön çizgileri yine de çalışır.' : 'Kamera yalnızca https adresinde çalışır.'; }
  await orient; await new Promise(r => setTimeout(r, 1500)); // iznin yanıtına değil, algılayıcının gerçekten çalışıp çalışmadığına bak
  if (C.on && !C.rot) $('#camNote').textContent = 'Telefonun yön bilgisi alınamıyor, bu yüzden uçakların yeri çizilemiyor.';
}
function closeCam() {
  C.on = false; cancelAnimationFrame(C.raf); removeEventListener('deviceorientationabsolute', onOrient); removeEventListener('deviceorientation', onOrient);
  C.stream?.getTracks().forEach(t => t.stop()); C.stream = null; $('#video').srcObject = null; $('#cam').hidden = true; $('#openCam').focus();
}
$('#openCam').onclick = openCam; $('#closeCam').onclick = closeCam; $('#align').onclick = align;
addEventListener('keydown', e => { if (e.key === 'Escape' && C.on) closeCam(); });

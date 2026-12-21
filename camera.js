// Kamera görünümü: Ay'ı ve uçakların gökyüzündeki yolunu canlı görüntünün üstüne çizer.
const C = { on: false, stream: null, rot: null, yaw: 0, pitch: 0, abs: null, raf: 0, fov: 65 };

// Cihaz -> dünya (doğu, kuzey, yukarı) dönüşümü, W3C DeviceOrientation sırası Z-X'-Y''
function rotation(alpha, beta, gamma) {
  const [a, b, g] = [alpha*RAD, beta*RAD, gamma*RAD], ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  return [[ca*cg - sa*sb*sg, -sa*cb, ca*sg + sa*sb*cg], [sa*cg + ca*sb*sg, ca*cb, sa*sg - ca*sb*cg], [-cb*sg, sb, cb*cg]];
}
const camAz = R => { const x = -R[0][2], y = -R[1][2]; return { az: (Math.atan2(x, y)/RAD + 360) % 360, alt: Math.asin(Math.max(-1, Math.min(1, -R[2][2])))/RAD }; };
const wrap = d => ((d + 540) % 360) - 180;
function onOrient(e) {
  if (e.alpha == null || e.beta == null) return;
  if (e.type === 'deviceorientation' && C.abs === 'event') return;
  if (e.type === 'deviceorientationabsolute') C.abs = 'event';
  const R = rotation(e.alpha, e.beta, e.gamma);
  if (e.webkitCompassHeading != null && !C.aligned && C.abs !== 'event') { // iOS: alpha göreli, pusulayla kabaca kuzeye çevir
    const want = wrap(e.webkitCompassHeading - (360 - e.alpha)); C.yaw = C.abs ? C.yaw + 0.05*wrap(want - C.yaw) : want; C.abs = 'ios';
  }
  C.rot = C.rot ? C.rot.map((r, i) => r.map((v, j) => v + 0.35*(R[i][j] - v))) : R;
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
    const q = pts[0]; if (q && !q.i && !q.behind) { x.fillStyle = col; x.beginPath(); x.arc(q.x, q.y, hot ? 6 : 4, 0, 7); x.fill(); text(p.ac.cs || p.ac.hex, q.x, q.y - 12, col); }
  }
  if (m.alt < 0) return;
  const q = P(m.az, m.alt), r = Math.max(f*Math.tan(R*RAD), 16);
  if (!q.behind && q.x > 0 && q.x < w && q.y > 60 && q.y < h - 130) { x.strokeStyle = '#f2e3b3'; x.lineWidth = 2; x.beginPath(); x.arc(q.x, q.y, r, 0, 7); x.stroke(); text('Ay', q.x, q.y + r + 18, '#f2e3b3'); }
  else { // ekran dışındaki Ay'a ok
    const dx = q.behind ? q.x : q.x - w/2, dy = q.behind ? -q.y : q.y - h/2, k = Math.atan2(dy, dx), ox = w/2 + Math.cos(k)*Math.min(w, h)*.36, oy = h/2 + Math.sin(k)*Math.min(w, h)*.36;
    x.save(); x.translate(ox, oy); x.rotate(k); x.fillStyle = '#f2e3b3'; x.beginPath(); x.moveTo(18, 0); x.lineTo(-10, -12); x.lineTo(-10, 12); x.fill(); x.restore(); text('Ay bu yönde', ox, oy + 32, '#f2e3b3');
  }
  if (C.aiming) { x.strokeStyle = '#fff'; x.lineWidth = 1; x.beginPath(); x.moveTo(w/2 - 24, h/2); x.lineTo(w/2 + 24, h/2); x.moveTo(w/2, h/2 - 24); x.lineTo(w/2, h/2 + 24); x.stroke(); }
}
function align() { // ekranın ortasındaki gerçek Ay'ı hesaplanan konuma eşitle
  if (!C.rot || !C.moon || C.moon.alt < 0) return;
  if (!C.aiming) { C.aiming = true; $('#align').textContent = 'Ay ortada, hizala'; return; }
  const a = camAz(C.rot); C.yaw = wrap(C.moon.az - a.az); C.pitch = C.moon.alt - a.alt; C.aligned = true; C.aiming = false; $('#align').textContent = 'Yeniden hizala';
}
async function openCam() {
  const ask = window.DeviceOrientationEvent?.requestPermission; // iOS izni dokunuşla aynı anda istenmeli
  const orient = ask ? DeviceOrientationEvent.requestPermission().catch(() => 'denied') : Promise.resolve('granted');
  Object.assign(C, { on: true, rot: null, abs: null, yaw: 0, pitch: 0, aligned: false, aiming: false });
  $('#cam').hidden = false; $('#align').textContent = 'Ay\'a hizala'; $('#camNote').textContent = S.gps ? '' : 'Yol, haritada seçili noktaya göre çiziliyor. Bulunduğun yer için önce Konumum\'a dokun.';
  addEventListener('deviceorientationabsolute', onOrient); addEventListener('deviceorientation', onOrient); frameCam();
  try {
    if (!navigator.mediaDevices) throw 0;
    const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 } }, audio: false });
    if (!C.on) return st.getTracks().forEach(t => t.stop());
    C.stream = st; $('#video').srcObject = st; await $('#video').play();
  } catch { if (C.on) $('#camNote').textContent = isSecureContext ? 'Kamera açılamadı; izinleri kontrol et. Yön çizgileri yine de çalışır.' : 'Kamera yalnızca https adresinde çalışır.'; }
  if (await orient !== 'granted' && C.on) $('#camNote').textContent = 'Hareket ve yön izni verilmedi, bu yüzden uçakların yeri çizilemiyor.';
}
function closeCam() {
  C.on = false; cancelAnimationFrame(C.raf); removeEventListener('deviceorientationabsolute', onOrient); removeEventListener('deviceorientation', onOrient);
  C.stream?.getTracks().forEach(t => t.stop()); C.stream = null; $('#video').srcObject = null; $('#cam').hidden = true; $('#openCam').focus();
}
$('#openCam').onclick = openCam; $('#closeCam').onclick = closeCam; $('#align').onclick = align;
addEventListener('keydown', e => { if (e.key === 'Escape' && C.on) closeCam(); });

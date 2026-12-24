const $ = s => document.querySelector(s), esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const DAY = 86400, HORIZON = 900, STEP = 5, MIN_ALT = 8;
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const saved = store.get('spot', null);
const S = { spot: saved || { lat: 38.42, lon: 27.14 }, gps: false, tab: 'now', offset: 0, acs: [], preds: [], lock: null, target: null, beep: false,
  speed: store.get('speed', 8), span: store.get('span', 1), reach: store.get('reach', 15), day: 0, hour: 40, fc: null, sel: null };
const now = () => Date.now()/1000 + S.offset;
const nf = (x, d = 0) => x.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
const distTxt = m => m < 1000 ? `${nf(Math.round(m/10)*10)} m` : `${nf(m/1000, 1)} km`;
const clock = t => new Date(t*1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
const mmss = s => s < 0 ? '0:00' : `${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2, '0')}`;
const DIR = ['kuzey', 'kuzeydoğu', 'doğu', 'güneydoğu', 'güney', 'güneybatı', 'batı', 'kuzeybatı'];
const DIR_TO = ['kuzeye', 'kuzeydoğuya', 'doğuya', 'güneydoğuya', 'güneye', 'güneybatıya', 'batıya', 'kuzeybatıya'];
const dirI = az => Math.round(az/45) % 8;
const LEN = { A319: 33.8, A320: 37.6, A20N: 37.6, A321: 44.5, A21N: 44.5, A332: 58.8, A333: 63.7, A339: 63.7, A343: 63.7, A346: 75.4, A359: 66.8, A35K: 73.8, A388: 72.7, B737: 33.6, B738: 39.5, B739: 42.1, B38M: 39.5, B39M: 42.2, B744: 70.7, B748: 76.3, B752: 47.3, B763: 54.9, B772: 63.7, B77L: 63.7, B77W: 73.9, B788: 56.7, B789: 62.8, B78X: 68.3, E190: 36.2, E195: 38.7, E290: 36.2, E295: 41.5, AT76: 27.2, AT72: 27.2, BCS3: 38.7 };
const api = async p => { if (window.yerelApi) return yerelApi(p); /* Android: android/app/src/main/assets/yerel.js */ const r = await fetch(p); if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || r.status); return r.json(); };
const problem = {}; // kaynak -> ileti
function note(k, m) { problem[k] = m; const t = Object.values(problem).filter(Boolean).join(' '); $('#note').hidden = !t; $('#note').textContent = t; }

// Harita
const map = L.map('map', { zoomControl: false }).setView([S.spot.lat, S.spot.lon], 11);
L.control.zoom({ position: 'topright' }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap' }).addTo(map);
const canvas = L.canvas({ padding: 0.3 }), layers = { now: L.layerGroup().addTo(map), plan: L.layerGroup(), past: L.layerGroup() };
const me = L.circleMarker([S.spot.lat, S.spot.lon], { radius: 8, color: '#11161d', weight: 2, fillColor: '#f2e3b3', fillOpacity: 1 }).addTo(map).bindTooltip('Gözlem noktan');
map.on('click', e => { if (!$('#placeList').hidden) return closePlaces(); choosePlace({ lat: e.latlng.lat, lon: e.latlng.wrap().lng, name: 'Haritada seçilen yer' }, false); });
new ResizeObserver(() => map.invalidateSize()).observe($('#map'));

const groundCache = {};
function groundH(lat, lon) { // gelene kadar noktanınkini, o da yoksa 0'ı kullanır
  const k = lat.toFixed(3) + ',' + lon.toFixed(3), c = groundCache[k];
  if (c === undefined) {
    groundCache[k] = null;
    api(`/api/ground?lat=${k.replace(',', '&lon=')}`).then(r => { groundCache[k] = r.h; note('ground', ''); if (S.tab === 'now') compute(); })
      .catch(() => { setTimeout(() => delete groundCache[k], 20000); note('ground', 'Arazi yüksekliği alınamadı; geçiş noktası birkaç yüz metre kayabilir.'); });
  }
  return c ?? groundCache[S.spot.lat.toFixed(3) + ',' + S.spot.lon.toFixed(3)] ?? 0;
}
function setSpot(lat, lon, gps, name = '') {
  const moved = Math.hypot(...local(lat, lon, S.spot.lat, S.spot.lon));
  S.spot = { lat, lon, name }; S.gps = gps; store.set('spot', S.spot); me.setLatLng([lat, lon]);
  $('#gps').textContent = gps ? 'Konumdasın' : 'Konumum'; drawPlace();
  if (moved > 20000) { S.acs = []; S.got = 0; }
  if (moved > 30 || !S.preds.length) { S.lock = null; compute(); }
  if (moved > 20000) poll();
  if (moved > 300) { S.fc = null; S.tip = null; window.arsivYeri?.(); if (S.tab !== 'now') loadForecast(); if (S.tab === 'plan') loadTips(); }
}
let watch = null;
const stopGps = () => { if (watch !== null) navigator.geolocation.clearWatch(watch); watch = null; };

// Yer seçimi: arama, kayıtlı yerler ya da haritaya dokunma. Şimdi ve Planla seçili yere göre hesaplanır.
const places = () => store.get('places', []), samePlace = (a, b) => Math.hypot(...local(a.lat, a.lon, b.lat, b.lon)) < 100;
function choosePlace(p, move = true) {
  stopGps(); note('gps', ''); closePlaces(); setSpot(p.lat, p.lon, false, p.name);
  if (move) { map.setView([p.lat, p.lon], 12); if (S.tab !== 'now') frame(); }
}
function drawPlace() {
  const n = S.gps ? 'Bulunduğun yer' : S.spot.name || (saved ? 'Seçili yer' : 'İzmir'), kept = places().some(p => samePlace(p, S.spot));
  $('#placeQ').placeholder = n; $('#placeSave').textContent = kept ? '★' : '☆'; $('#placeSave').setAttribute('aria-label', kept ? 'Kayıtlı yerlerden çıkar' : 'Bu yeri kaydet');
  $('#fr24 a').href = `https://www.flightradar24.com/${S.spot.lat.toFixed(2)},${S.spot.lon.toFixed(2)}/10`; // yalnızca bağlantı: oradan veri çekilmez
  $('#where').textContent = S.gps ? 'Bulunduğun yere göre hesaplanıyor.' : `${n} için hesaplanıyor; orada olduğun varsayılıyor.`;
}
let placeReq = 0;
function closePlaces() { placeReq++; $('#placeList').hidden = true; $('#placeQ').value = ''; $('#placeQ').blur(); }
function showPlaces(list, msg, stored) {
  const el = $('#placeList'); el.hidden = false;
  el.innerHTML = (stored ? '<div><button type="button" class="go" data-gps>Bulunduğum yer<small>GPS ile</small></button></div>' : '') + (msg ? `<p>${esc(msg)}</p>` : '')
    + list.map((p, i) => `<div><button type="button" class="go" data-i="${i}">${esc(p.name)}${p.sub ? `<small>${esc(p.sub)}</small>` : ''}</button>${stored ? `<button type="button" class="del" data-del="${i}" aria-label="${esc(p.name)} yerini sil">✕</button>` : ''}</div>`).join('')
    + (stored ? '' : '<p>Arama: © OpenStreetMap</p>');
  el.onclick = e => { const b = e.target.closest('button'); if (!b) return;
    if ('gps' in b.dataset) { closePlaces(); $('#gps').click(); }
    else if (b.dataset.del) { store.set('places', list.filter((_, i) => i !== +b.dataset.del)); drawPlace(); stockPlaces(); }
    else choosePlace(list[+b.dataset.i]); };
}
const stockPlaces = () => showPlaces(places(), places().length ? '' : 'Yer adı yazıp ara ya da haritaya dokun. ☆ ile kaydettiğin yerler burada durur.', true);
$('#placeQ').onfocus = () => { if ($('#placeList').hidden) stockPlaces(); };
$('#placeQ').oninput = e => { if (!e.target.value) { placeReq++; stockPlaces(); } };
$('#place').onsubmit = async e => {
  e.preventDefault(); const q = $('#placeQ').value.trim(); if (q.length < 2) return; const id = ++placeReq;
  const c = /^(-?\d{1,2}(?:\.\d+)?)[,\s]+(-?\d{1,3}(?:\.\d+)?)$/.exec(q); // "38.32, 26.30" gibi koordinat
  if (c && Math.abs(c[1]) <= 85 && Math.abs(c[2]) <= 180) return choosePlace({ lat: +c[1], lon: +c[2], name: q });
  showPlaces([], 'Aranıyor…');
  try { const l = await api('/api/search?q=' + encodeURIComponent(q)); if (id === placeReq) showPlaces(l, l.length ? '' : 'Bulunamadı. İl ya da ilçe adını ekleyip yeniden dene.'); }
  catch { if (id === placeReq) showPlaces([], 'Arama yapılamadı. Bağlantını kontrol et ya da haritaya dokunarak seç.'); }
};
$('#placeSave').onclick = () => {
  const l = places(), i = l.findIndex(p => samePlace(p, S.spot));
  if (i >= 0) l.splice(i, 1); else l.unshift({ lat: S.spot.lat, lon: S.spot.lon, name: S.spot.name && S.spot.name !== 'Haritada seçilen yer' ? S.spot.name : `${nf(S.spot.lat, 3)}° ${nf(S.spot.lon, 3)}°` });
  store.set('places', l.slice(0, 30)); drawPlace(); if (!$('#placeList').hidden) stockPlaces();
};
$('#gps').onclick = () => {
  if (!navigator.geolocation || !isSecureContext) return note('gps', 'Konum izni yalnızca https adresinde çalışır. Yerini haritaya dokunarak seçebilirsin.');
  stopGps();
  $('#gps').textContent = 'Aranıyor…'; let first = true;
  watch = navigator.geolocation.watchPosition(p => {
    note('gps', '');
    setSpot(p.coords.latitude, p.coords.longitude, true);
    if (first) map.setView([S.spot.lat, S.spot.lon], 12); first = false;
  }, () => { $('#gps').textContent = 'Konumum'; note('gps', 'Konum alınamadı. Yerini haritaya dokunarak seçebilirsin.'); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
};

// Ay
const moonHere = t => moonAt(t, S.spot.lat, S.spot.lon, 0);
function drawPhase(m) {
  const k = 18*Math.cos(m.elong*RAD), wax = m.elong < 180, r = wax ? 1 : 0;
  // k>0: hilal, k<0: şişkin ay
  const d = `M0-18A18 18 0 0 ${r} 0 18A${Math.abs(k)} 18 0 0 ${(k > 0) === wax ? 0 : 1} 0-18Z`;
  $('#phase').innerHTML = `<circle r="18" fill="#2a333f"/><path d="${d}" fill="#f2e3b3"/>`;
}
function phaseName(m) {
  const e = m.elong; return e < 7 || e > 353 ? 'yeni ay' : e < 83 ? 'hilal' : e < 97 ? 'ilk dördün' : e < 173 ? 'şişkin ay' : e < 187 ? 'dolunay' : e < 263 ? 'küçülen ay' : e < 277 ? 'son dördün' : 'küçülen hilal';
}
function crossing(t, alt, up) { // sonraki yükseklik geçişi
  let a = moonHere(t).alt;
  for (let i = 1; i <= 180; i++) { const b = moonHere(t + i*600).alt; if (up ? a < alt && b >= alt : a >= alt && b < alt) return t + (i - (b-alt)/(b-a))*600; a = b; }
  return null;
}
const whenTxt = t => { const d = new Date(t*1000), n = new Date(now()*1000); return (d.toDateString() === n.toDateString() ? 'bugün ' : 'yarın ') + clock(t); };
function drawMoon() {
  const m = moonHere(now()); drawPhase(m);
  $('#moon b').textContent = `Ay %${nf(m.illum*100)} aydınlık`;
  const t = crossing(now(), 0, m.alt <= 0);
  $('#moon span').textContent = `${phaseName(m).replace(/^./, c => c.toLocaleUpperCase('tr'))}, ${m.alt > 0 ? `${DIR[dirI(m.az)]} yönünde ${nf(m.alt)}° yukarıda` : 'şu an ufkun altında'}` + (t ? `. ${m.alt > 0 ? 'Batış' : 'Doğuş'} ${whenTxt(t)}` : '');
}

// Canlı
let polling = false;
const moved20 = s => Math.hypot(...local(s.lat, s.lon, S.spot.lat, S.spot.lon)) > 20000;
async function poll() {
  if (polling || document.hidden) return; polling = true;
  const s = S.spot;
  try {
    const a = Date.now()/1000, d = await api(`/api/aircraft?lat=${s.lat.toFixed(2)}&lon=${s.lon.toFixed(2)}`), b = Date.now()/1000;
    if (s !== S.spot && moved20(s)) { polling = false; return poll(); } // istek sürerken uzak bir yer seçildi
    S.offset = d.now - b + Math.min((b-a)/2, 1); S.acs = d.ac.filter(x => x.gs > 30 && x.track != null && x.alt > 600); S.got = Date.now(); note('live', ''); compute();
  } catch { if (s !== S.spot && moved20(s)) { polling = false; return poll(); } note('live', S.got ? `Uçak verisi ${Math.round((Date.now()-S.got)/1000)} saniyedir yenilenemiyor.` : 'Uçak verisi alınamadı, yeniden deneniyor.'); }
  polling = false;
}
// Ölçülen yana sapma (sn, m): İzmir, 21 Aralık 2026, 14 dakikalık canlı kayıt; tahminlerin %75'i bunun altında kaldı.
const DRIFT = [[0, 25], [60, 42], [120, 122], [180, 297], [300, 894], [480, 3717], [600, 5742], [900, 9000]];
function drift(s) { const i = Math.max(1, DRIFT.findIndex(d => d[0] >= s)), [a, x] = DRIFT[i-1], [b, y] = DRIFT[i]; return x + (y-x)*Math.max(0, Math.min(1, (s-a)/(b-a))); }
function confidence(ac, lead, half) {
  const err = drift(Math.min(lead, 900)) + (ac.geo ? 0 : 150);
  const turning = Math.abs(ac.turn) > 0.15;
  return { err, label: turning ? 'düşük (uçak dönüyor)' : err < half*1.3 ? 'yüksek' : err < half*5 ? 'orta' : 'düşük' };
}
function nearest(path, x, y, ok = () => true) {
  let best = null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i-1], b = path[i]; if (b.t - a.t > STEP*1.5) continue;
    const dx = b.x-a.x, dy = b.y-a.y, f = Math.max(0, Math.min(1, ((x-a.x)*dx + (y-a.y)*dy)/(dx*dx + dy*dy || 1)));
    const p = { x: a.x+f*dx, y: a.y+f*dy, t: a.t+f*(b.t-a.t), slant: a.slant }; p.d = Math.hypot(p.x-x, p.y-y);
    if ((!best || p.d < best.d) && ok(p)) best = p;
  }
  return best;
}
const canReach = p => p.d <= Math.max(60, S.speed*(p.t - now() - 45));
function compute() {
  const t0 = now(), s = S.spot, h = groundH(s.lat, s.lon), moon = moonHere(t0); S.preds = []; S.moonUp = moon.alt >= MIN_ALT;
  const moons = []; for (let t = t0; t <= t0 + HORIZON; t += STEP) moons.push([t, moonState(t).p]);
  for (const ac of S.acs) {
    if (t0 - ac.t > 60) continue;
    const pr = { ac, path: [] };
    if (S.moonUp) for (const [t, m] of moons) {
      const g = shadow(m, planeAt(ac, t), h); if (!g) continue;
      const [x, y] = local(g.lat, g.lon, s.lat, s.lon); pr.path.push({ t, x, y, slant: g.slant, lat: g.lat, lon: g.lon });
    }
    pr.near = nearest(pr.path, 0, 0); pr.go = nearest(pr.path, 0, 0, canReach); S.preds.push(pr);
  }
  choose(h, moon); drawLive(); drawList(); tick();
}
function hits(c, h, R) { // c noktasından görülecek geçişler
  const g = fromLocal(c.x, c.y, S.spot.lat, S.spot.lon);
  return S.preds.filter(p => p.path.length).map(p => { const n = nearest(p.path, c.x, c.y);
    if (!n || n.d > 400 || n.t < c.arrive) return null; const k = closest(p.ac, n.t, 8, g.lat, g.lon, h); return k.sep < R ? { p, t: k.t } : null; }).filter(Boolean);
}
function choose(h, moon) {
  const R = moonRadiusDeg(moon.range), able = S.preds.filter(p => p.go).sort((a, b) => a.go.d - b.go.d).slice(0, 14), cand = [];
  const arrive = d => d < 60 ? now() : now() + 45 + d/S.speed;
  for (const p of able) cand.push({ ...p.go, main: p });
  for (let i = 0; i < able.length; i++) for (let j = i+1; j < able.length; j++) { const c = cross(able[i].path, able[j].path); if (c) { c.d = Math.hypot(c.x, c.y); c.main = able[i]; cand.push(c); } }
  let list = S.lock ? cand.filter(c => c.main.ac.hex === S.lock) : cand;
  if (S.lock && !list.length) { S.lock = null; list = cand; }
  let best = null;
  for (const c of list) {
    c.arrive = arrive(c.d); c.hits = hits(c, h, R); if (!c.hits.length) continue;
    // aynı hedefte kalmayı hafifçe yeğle ki öneri her yenilemede zıplamasın
    const keep = S.target && S.target.hex === c.main.ac.hex ? 0.6 : 1; c.score = c.hits.length*1e6 - c.d*keep;
    if (!best || c.score > best.score) best = c;
  }
  S.target = null; if (!best) return;
  let g = fromLocal(best.x, best.y, S.spot.lat, S.spot.lon);
  const first = best.hits.sort((a, b) => a.t - b.t)[0], hg = groundH(g.lat, g.lon);
  if (best.hits.length === 1) { // hedefin kendi arazi yüksekliğiyle düzelt
    const f = shadow(moonState(first.t).p, planeAt(first.p.ac, first.t), hg); if (f) g = f;
  }
  const [x, y] = local(g.lat, g.lon, S.spot.lat, S.spot.lon), ac = first.p.ac, half = R*RAD*(best.slant || 14000);
  const rate = separation(ac, first.t + 3, g.lat, g.lon, hg)/3;
  S.target = { lat: g.lat, lon: g.lon, d: Math.hypot(x, y), az: (Math.atan2(x, y)/RAD + 360) % 360, t: first.t, hex: best.main.ac.hex, ac, hits: best.hits, half,
    dur: 2*R/rate, conf: confidence(ac, first.t - now(), half), size: LEN[ac.type] ? LEN[ac.type]/(2*half) : null };
  S.target.here = S.target.d < half*0.5;
}
function cross(a, b) {
  for (let i = 6; i < a.length; i += 6) for (let j = 6; j < b.length; j += 6) {
    const p = a[i-6], q = a[i], r = b[j-6], s = b[j], d = (q.x-p.x)*(s.y-r.y) - (q.y-p.y)*(s.x-r.x); if (!d) continue;
    const u = ((r.x-p.x)*(s.y-r.y) - (r.y-p.y)*(s.x-r.x))/d, v = ((r.x-p.x)*(q.y-p.y) - (r.y-p.y)*(q.x-p.x))/d;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return { x: p.x+u*(q.x-p.x), y: p.y+u*(q.y-p.y), t: Math.min(p.t+u*(q.t-p.t), r.t+v*(s.t-r.t)), slant: p.slant };
  }
  return null;
}
const planeIcon = (trk, hit) => L.divIcon({ className: 'plane' + (hit ? ' hit' : ''), iconSize: [20, 20], html: `<svg viewBox="0 0 24 24" style="transform:rotate(${+trk || 0}deg)"><path fill="currentColor" d="M12 1l2 7 9 6v2l-9-3-1 6 3 2v2l-4-1-4 1v-2l3-2-1-6-9 3v-2l9-6z"/></svg>` });
function drawLive() {
  const g = layers.now; g.clearLayers();
  for (const p of S.preds) {
    const hit = S.target && S.target.hits.some(h => h.p === p), on = hit || S.lock === p.ac.hex, q = planeAt(p.ac, now());
    const ahead = []; for (let t = 0; t <= HORIZON; t += 60) { const k = planeAt(p.ac, now() + t); ahead.push([k.lat, k.lon]); }
    L.polyline(ahead, { renderer: canvas, color: '#7db4dc', weight: on ? 2 : 1, opacity: on ? .9 : .35, dashArray: '4 6', interactive: false }).addTo(g);
    if (p.path.length > 1) L.polyline(p.path.map(x => [x.lat, x.lon]), { renderer: canvas, color: on ? '#ff8f6b' : '#f2e3b3', weight: on ? 4 : 2, opacity: on ? 1 : .55, interactive: false }).addTo(g);
    L.marker([q.lat, q.lon], { icon: planeIcon(p.ac.track, on), keyboard: false }).addTo(g).bindTooltip(esc(p.ac.cs || p.ac.reg || p.ac.hex)).on('click', () => pick(p.ac.hex));
  }
  if (S.target) L.circle([S.target.lat, S.target.lon], { radius: Math.max(S.target.half, 25), color: '#ff8f6b', weight: 3, fillOpacity: .25, interactive: false }).addTo(g);
}
const routes = {};
function routeTxt(cs, el) {
  if (!cs || !/^[A-Z0-9]{3,8}$/.test(cs)) return '';
  if (routes[cs] === undefined) { routes[cs] = ''; api('/api/route?cs=' + cs).then(r => { routes[cs] = r ? `${r.from.city} → ${r.to.city}` : ''; document.querySelectorAll(`[data-cs="${cs}"]`).forEach(e => e.textContent = routes[cs]); }).catch(() => {}); }
  return routes[cs];
}
function pick(hex) { S.lock = S.lock === hex ? null : hex; compute(); }
const maps = p => `https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
function drawList() {
  const b = $('#best'), T = S.target;
  if (!S.moonUp) {
    const t = crossing(now(), MIN_ALT, true);
    b.innerHTML = `<div class="card"><h3>Ay çekim için çok alçakta</h3><p>${t ? `Ay ${whenTxt(t)} gibi yeterince yükselecek.` : 'Önümüzdeki 30 saatte yeterince yükselmiyor.'} O saatin olasılıklarına Planla bölümünden bakabilirsin.</p></div>`;
  } else if (!T) b.innerHTML = `<div class="card"><h3>${S.got ? 'Yetişebileceğin bir geçiş yok' : 'Uçaklar yükleniyor'}</h3><p>${S.got ? `Çevrede izlenen uçak: ${S.preds.length}. Önündeki 15 dakika sürekli taranıyor.` : ''}</p></div>`;
  else {
    const n = T.hits.length, a = T.ac;
    b.innerHTML = `<div class="card"><h3>${T.here ? 'Burada kal' : `${distTxt(T.d)} ${DIR_TO[dirI(T.az)]} git`}${n > 1 ? `, ${n} uçak geçecek` : ''}</h3>
      <div class="count"><span id="cd"></span> <small>sonra, saat ${new Date(T.t*1000).toLocaleTimeString('tr-TR')}</small></div>
      <p><b>${esc(a.cs || a.reg || a.hex)}</b> ${esc(a.type)} <span data-cs="${esc(a.cs)}">${esc(routeTxt(a.cs))}</span></p>
      <p>Ay %${nf(moonHere(T.t).illum*100)} aydınlık. Geçiş yaklaşık ${nf(T.dur, 1)} saniye sürer.${T.size ? ` Uçak boyu / Ay çapı: %${nf(T.size*100)}.` : ''} İsabet şeridi ±${nf(T.half)} m, güven ${T.conf.label}, olası sapma ±${distTxt(T.conf.err)}.${T.conf.err > T.half*1.3 ? ' Yer değişebilir, son 2 dakikaya kadar takip et.' : ''}</p>
      <div class="acts">${T.here ? '' : `<a href="${maps(T)}" target="_blank" rel="noopener">Yol tarifi</a>`}<button id="beep" type="button" class="${S.beep ? 'on' : ''}" aria-pressed="${S.beep}">Sesli geri sayım</button></div></div>`;
    $('#beep').onclick = () => { S.beep = !S.beep; if (S.beep) { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); tone(660, .08); } drawList(); tick(); };
  }
  const L2 = S.preds.filter(p => p.near && p.near.d < 40000).sort((x, y) => x.near.d - y.near.d).slice(0, 12);
  $('#list').innerHTML = L2.length ? L2.map(p => `<button class="item ${S.target && S.target.hex === p.ac.hex ? 'on' : ''}" data-hex="${esc(p.ac.hex)}"><b>${esc(p.ac.cs || p.ac.reg || p.ac.hex)} ${esc(p.ac.type)}</b><b class="r">${distTxt(p.near.d)}</b><span data-cs="${esc(p.ac.cs)}">${esc(routes[p.ac.cs] || '')}</span><span class="r">${clock(p.near.t)}${p.go ? '' : ', yetişmez'}</span></button>`).join('')
    : `<p class="empty">${S.moonUp ? 'Şu an 40 km yakınına düşen geçiş yok.' : 'Ay yükselince burada listelenecek.'}</p>`;
  document.querySelectorAll('#list .item').forEach(e => e.onclick = () => pick(e.dataset.hex));
}
let audio = null, lastBeep = null;
function tone(f, d) { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = f; g.gain.value = .3; o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + d); }
function tick() {
  if (!S.target) return; const s = S.target.t - now(), e = $('#cd'); if (e) e.textContent = mmss(s);
  const k = Math.ceil(s); if (S.beep && audio && k >= 0 && k <= 10 && k !== lastBeep) { lastBeep = k; tone(k <= 1 ? 1320 : 880, k <= 1 ? .5 : .1); }
}

// Planla ve Geçmiş
const midnight = d => { const x = new Date(now()*1000); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + d); return x.getTime()/1000; };
const center = () => midnight(S.day) + S.hour*1800;
function drawWhen() {
  $('#days').innerHTML = [...Array(8)].map((_, i) => `<button type="button" data-d="${i}" class="${i === S.day ? 'on' : ''}">${i === 0 ? 'Bugün' : i === 1 ? 'Yarın' : new Date(midnight(i)*1000).toLocaleDateString('tr-TR', { weekday: 'short', day: 'numeric', month: 'short' })}</button>`).join('');
  document.querySelectorAll('#days button').forEach(b => b.onclick = () => { S.day = +b.dataset.d; bestHour(); whenChanged(); });
  const m0 = midnight(S.day), X = i => i*10, Y = a => 78 - Math.max(-8, a)*0.85, pts = [...Array(49)].map((_, i) => `${X(i)},${Y(moonHere(m0 + i*1800).alt).toFixed(1)}`);
  const w = S.span*20, c = center(), m = moonHere(c);
  $('#curve').innerHTML = `<rect x="${S.hour*10 - w/2}" width="${w}" height="80" fill="#f2e3b3" opacity=".16"/><line x1="0" x2="480" y1="78" y2="78" stroke="#2d3745"/><polyline points="${pts.join(' ')}" fill="none" stroke="#f2e3b3" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  $('#hour').value = S.hour; $('#hour').setAttribute('aria-valuetext', clock(c));
  $('#whenText').textContent = `${clock(c - S.span*1800)} ile ${clock(c + S.span*1800)} arası`;
  $('#whenMoon').textContent = m.alt > 0 ? `Saat ${clock(c)}: Ay ${DIR[dirI(m.az)]} yönünde, ${nf(m.alt)}° yukarıda, %${nf(m.illum*100)} aydınlık.` : `Saat ${clock(c)}: Ay ufkun altında.`;
}
function bestHour() { // karanlıkta, uygun yükseklikte, mümkünse gece yarısından önce
  const m0 = midnight(S.day); let best = -99;
  for (let i = 0; i < 48; i++) { const t = m0 + i*1800; if (t < now()) continue; const m = moonHere(t), sun = azAlt(m.sun.map(x => x*1.496e11), S.spot.lat, S.spot.lon, 0).alt, hr = new Date(t*1000).getHours(), v = Math.min(m.alt, 45) - (sun > -4 ? 60 : 0) - (hr < 7 ? 30 : 0); if (v > best) { best = v; S.hour = i; } }
}
// En iyi zamanlar: önümüzdeki 8 gün, geçmiş rotalar o günlerin Ay'ıyla birleştirilerek taranır (sirala.js). Geçmiş arşivi yalnızca Android sürümünde var.
let tipKey = null, tips = null;
const heights = l => window.yerelApi ? api('/api/heights?p=' + l.map(p => p.map(v => v.toFixed(5)).join()).join(';')) : Promise.reject(Error('yok'));
async function loadTips() {
  if (!window.yerelApi) return;
  const s = S.spot, key = [s.lat.toFixed(2), s.lon.toFixed(2), S.reach, Math.floor(now()/3600)].join(); if (key === tipKey) return;
  tipKey = key; tips = null; drawTips(); let deniz = false; const lat = +s.lat.toFixed(2), lon = +s.lon.toFixed(2); // yuvarlak nokta: yürürken liste ve saklanan yükseklikler değişmesin
  try {
    const g = await api(`/api/history?lat=${s.lat}&lon=${s.lon}`); if (key !== tipKey) return;
    const r = g.length < 3 ? [] : await enIyiler(g, { lat, lon, reach: S.reach*1000, simdi: now(), gunler: 8, adet: 4, karanlik: true, yukseklik: l => heights(l).catch(() => { deniz = true; return []; }) }, () => key !== tipKey);
    if (key !== tipKey || !r) return; const u = r.filter(p => p.t0 + 1800 < midnight(8)), aksam = p => new Date(p.t0*1000).getHours() >= 12;
    tips = [...u.filter(aksam).slice(0, 4), ...u.filter(p => !aksam(p)).slice(0, 2)]; tips.gun = g.length; tips.deniz = deniz; // sabaha karşı olanlar akşamları listeden itmesin
  } catch (e) { if (key !== tipKey) return; console.warn(e); tips = []; tips.hata = true; tipKey = null; }
  drawTips();
}
const tipDay = t => { const i = Math.round((new Date(t*1000).setHours(0, 0, 0, 0)/1000 - midnight(0))/DAY); return i === 0 ? 'Bugün' : i === 1 ? 'Yarın' : new Date(t*1000).toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' }); };
const tipWhere = p => { const [x, y] = local(p.lat, p.lon, S.spot.lat, S.spot.lon), d = Math.hypot(x, y); return d < 800 ? (S.gps ? 'bulunduğun yer' : 'seçili yer') : `${distTxt(d)} ${DIR[dirI((Math.atan2(x, y)/RAD + 360) % 360)]}`; };
function drawTips() {
  const el = $('#tips'); if (!window.yerelApi || S.tab !== 'plan') { el.hidden = true; return; } el.hidden = false;
  el.innerHTML = `<h2>En iyi zamanlar, ${esc(S.gps ? 'bulunduğun yerin' : (S.spot.name || 'seçili yer') + ' için')} ${S.reach} km çevresi</h2>` + (!tips ? '<p class="empty">Önümüzdeki 8 gün taranıyor…</p>' : tips.hata ? '<p class="empty">Hesaplanamadı. Planla\'yı yeniden açınca tekrar denenir.</p>'
    : !tips.length ? `<p class="empty">${tips.gun < 3 ? (window.arsivIniyor?.() ? 'Buranın geçmiş uçuşları indiriliyor…' : window.arsivBos ? 'Bu bölgede geçmiş uçuş kaydı tutulmamış, bu yüzden en iyi zamanlar hesaplanamıyor. Aşağıda Ay\'ın o günkü yerini görebilirsin.' : 'Buranın geçmiş uçuş kaydı henüz yok, bu yüzden en iyi zamanlar hesaplanamıyor. Aşağıda Ay\'ın o günkü yerini görebilirsin.') : 'Önümüzdeki 8 günde karanlıkta tekrarlanan bir geçiş bulunamadı. Daha uzak bir mesafe seçebilirsin.'}</p>`
    : tips.map((p, i) => `<button class="item ${S.tip === p ? 'on' : ''}" data-i="${i}"><b>${tipDay(p.t0)}, ${clock(p.t0)}-${clock(p.t1)}</b><b class="r">${p.gun}/${p.D} gün</b><span>${tipWhere(p)}, Ay ${nf(p.alt)}° yukarıda, %${nf(moonHere(p.t0 + 1800).illum*100)} aydınlık</span><span class="r">ort. ${nf(p.ort, 1)} uçak</span></button>`).join('')
      + `<p class="empty">Örneğin ${tips[0].gun}/${tips[0].D}: aynı rotalar o saatteki Ay'a göre, geçmiş ${tips[0].D} günün ${tips[0].gun} gününde bu yerin 1 km yakınından geçiş verirdi. Gerçekte biraz daha seyrek tutabilir.${tips.deniz ? ' Arazi yüksekliği alınamadı; önerilen yer denize düşebilir, haritadan kontrol et.' : ''}</p>`);
  el.querySelectorAll('.item').forEach(b => b.onclick = () => { const p = tips[+b.dataset.i], c = p.t0 + 1800;
    S.day = Math.round((new Date(c*1000).setHours(0, 0, 0, 0)/1000 - midnight(0))/DAY); S.hour = Math.round((c - midnight(S.day))/1800); S.span = 1; paintSpan(); whenChanged(p); $('#planOut').scrollIntoView({ block: 'nearest' }); });
}
let fcTimer, fcReq = 0;
function whenChanged(tip = null) { S.tip = tip; drawTips(); drawWhen(); clearTimeout(fcTimer); fcTimer = setTimeout(loadForecast, 350); }
async function loadForecast() {
  const id = ++fcReq, c = center(), a = c - S.span*1800, b = c + S.span*1800; S.fc = null; S.sel = null; layers.plan.clearLayers(); layers.past.clearLayers();
  if (moonHere(c).alt < MIN_ALT) { const m = '<div class="card"><h3>Bu saatte Ay çok alçakta</h3><p>Eğride Ay\'ın yüksek olduğu bir saat seç.</p></div>'; $('#planOut').innerHTML = $('#pastOut').innerHTML = m; return; }
  $('#planOut').innerHTML = $('#pastOut').innerHTML = '<p class="empty">Kayıtlar taranıyor…</p>';
  try { const d = await api(`/api/forecast?lat=${S.spot.lat.toFixed(3)}&lon=${S.spot.lon.toFixed(3)}&from=${Math.round(a)}&to=${Math.round(b)}`); if (id !== fcReq) return; S.fc = { ...d, c, a, b }; analyse(); frame(); note('fc', ''); }
  catch { if (id === fcReq) { $('#planOut').innerHTML = $('#pastOut').innerHTML = ''; note('fc', 'Kayıtlar okunamadı. Saati değiştirerek yeniden deneyebilirsin.'); } }
}
function analyse() { // kayıtlı izleri hedef saatteki Ay'a göre yere düşür
  const f = S.fc, s = S.spot, h = groundH(s.lat, s.lon), cache = {}, moonP = t => cache[Math.round(t/20)] ??= moonState(Math.round(t/20)*20).p;
  for (const tr of f.tracks) {
    tr.path = [];
    for (let i = 1; i < tr.pts.length; i++) { const p = tr.pts[i-1], q = tr.pts[i], n = Math.max(1, Math.round((q[0]-p[0])/4));
      for (let j = 0; j < n; j++) { const u = j/n, t = p[0] + u*(q[0]-p[0]), T = f.mode === 'clock' ? t + tr.k*DAY : f.c;
        const g = shadow(moonP(T), { lat: p[1]+u*(q[1]-p[1]), lon: p[2]+u*(q[2]-p[2]), h: p[3]+u*(q[3]-p[3]) }, h); if (!g) continue;
        const [x, y] = local(g.lat, g.lon, s.lat, s.lon); tr.path.push({ t, T, x, y, lat: g.lat, lon: g.lon }); } }
    tr.near = tr.path.reduce((b, p) => { const d = Math.hypot(p.x, p.y); return !b || d < b.d ? { ...p, d } : b; }, null);
  }
  f.tracks = f.tracks.filter(t => t.near); drawPlan(); drawPast();
}
const lowTxt = f => f.archive && f.low > 1500 ? ` Çevrende yaklaşık ${nf(Math.round(f.low/100)*100)} metreden alçak uçuşlar geçmiş kayıtta yok; inen ve kalkan uçaklar eksik kalıyor, onları Şimdi bölümünde izle.` : '';
const recTxt = f => f.hours < 1 ? `${nf(f.hours*60)} dakikalık kayıt` : f.hours < 48 ? `${nf(f.hours)} saatlik kayıt` : `${nf(f.hours/24)} günlük kayıt`;
function frame() { map.fitBounds(L.latLng(S.spot.lat, S.spot.lon).toBounds(S.reach*2000), { padding: [8, 8] }); }
let planReq = 0;
async function drawPlan() {
  const f = S.fc, id = ++planReq; if (!f) return; const g = layers.plan; g.clearLayers();
  const cells = new Map(), R = S.reach*1000;
  f.tracks.forEach((tr, i) => {
    const seen = new Set(); for (const p of tr.path) if (Math.hypot(p.x, p.y) <= R) seen.add(Math.floor(p.x/1000) + ',' + Math.floor(p.y/1000));
    seen.forEach(k => cells.set(k, (cells.get(k) || 0) + 1));
    L.polyline(tr.path.filter((_, j) => j % 4 === 0).map(p => [p.lat, p.lon]), { renderer: canvas, color: '#f2e3b3', weight: 3, opacity: .22, interactive: false }).addTo(g);
  });
  L.circle([S.spot.lat, S.spot.lon], { radius: R, color: '#7db4dc', weight: 1, fill: false, interactive: false }).addTo(g);
  let best = null;
  const tip = S.tip; // öneriye dokunulduysa haritada ve kartta o yer gösterilir
  if (!tip && cells.size) { // en çok geçişi olan, denize düşmeyen kare
    const l = [...cells].map(([k, n]) => { const [cx, cy] = k.split(',').map(Number), x = cx*1000+500, y = cy*1000+500; return { n, x, y, d: Math.hypot(x, y) }; }).sort((a, b) => b.n - a.n || a.d - b.d).slice(0, 100);
    const z = await heights(l.map(p => Object.values(fromLocal(p.x, p.y, S.spot.lat, S.spot.lon)))).catch(() => []);
    if (id !== planReq || S.fc !== f) return; best = l.find((_, i) => !(z[i] <= 0)) ?? null;
  }
  const thin = f.mode === 'corridor', basis = thin ? `Bu saat için henüz yeterli geçmiş yok. ${recTxt(f)}, günün başka saatlerinden de yararlanılarak kullanıldı; kabaca bir koridor tahmini.` : `Aynı saatin ${nf(f.cover, f.cover < 3 ? 1 : 0)} günlük kaydına dayanıyor.${lowTxt(f)}`;
  if (f.mode === 'corridor' && f.hours < 1) { $('#planOut').innerHTML = `<div class="card"><h3>Buranın geçmiş uçuş kaydı henüz yok</h3><p>Bu yüzden bölge ve sayı verilemiyor. Uygulama burası seçiliyken geçen uçakları kaydeder; en az bir saatlik kayıttan sonra kaba bir tahmin çıkar. O saatte Şimdi bölümü burada da çalışır.</p></div>`; return; }
  if (tip) {
    L.circle([tip.lat, tip.lon], { radius: 1000, color: '#ff8f6b', weight: 3, fillOpacity: .3, interactive: false }).addTo(g);
    $('#planOut').innerHTML = `<div class="card"><h3>Önerilen bölge: ${tipWhere(tip)}</h3>
      <div class="count">${tip.gun}/${tip.D} <small>geçmiş günde, haritadaki 1 km'lik daireden geçiş var</small></div>
      <p>${tipDay(tip.t0)} ${clock(tip.t0)}-${clock(tip.t1)} arası, günde ortalama ${nf(tip.ort, 1)} uçak. Ay %${nf(moonHere(tip.t0 + 1800).illum*100)} aydınlık.${lowTxt(f)} Tam duracağın yer uçaktan ancak 2-3 dakika önce netleşir; bölgeye erken varıp Şimdi bölümünü aç.</p><div class="acts"><a href="${maps(tip)}" target="_blank" rel="noopener">Yol tarifi</a></div></div>`;
    return;
  }
  if (!best || f.cover <= 0) { $('#planOut').innerHTML = `<div class="card"><h3>Bu bölgede henüz geçiş kaydı yok</h3><p>${recTxt(f)} var. Kayıt sürdükçe tahmin oluşur.</p></div>`; return; }
  const p = fromLocal(best.x, best.y, S.spot.lat, S.spot.lon), rate = best.n/f.cover, az = (Math.atan2(best.x, best.y)/RAD + 360) % 360;
  L.rectangle([Object.values(fromLocal(best.x-500, best.y-500, S.spot.lat, S.spot.lon)), Object.values(fromLocal(best.x+500, best.y+500, S.spot.lat, S.spot.lon))], { color: '#ff8f6b', weight: 3, fillOpacity: .3, interactive: false }).addTo(g);
  $('#planOut').innerHTML = `<div class="card"><h3>En iyi bölge ${best.d < 800 ? (S.gps ? 'bulunduğun yer' : 'seçili yer') : `${distTxt(best.d)} ${DIR[dirI(az)]} yönünde`}</h3>
    <div class="count">${nf(rate, rate < 10 ? 1 : 0)} <small>uçak, bu zaman aralığında 1 km'lik alandan</small></div>
    <p>${basis} Tam duracağın yer uçaktan ancak 2-3 dakika önce netleşir; bölgeye erken varıp Şimdi bölümünü aç.</p><div class="acts"><a href="${maps(p)}" target="_blank" rel="noopener">Yol tarifi</a></div></div>`;
}
function drawPast() {
  const f = S.fc; if (!f) return; const by = {};
  for (const t of f.tracks) { const k = t.cs || t.hex; (by[k] ??= { k, cs: t.cs, type: t.type, tr: [] }).tr.push(t); }
  const rows = Object.values(by).map(r => { r.days = new Set(r.tr.map(t => t.k)).size; r.best = r.tr.reduce((a, b) => a.near.d < b.near.d ? a : b); return r; })
    .filter(r => r.best.near.d < 60000).sort((a, b) => b.days - a.days || a.best.near.d - b.best.near.d).slice(0, 40);
  const days = Math.max(1, Math.round(f.cover));
  $('#pastOut').innerHTML = `<p class="empty">${f.mode === 'clock' ? `Bu saatlerde daha önce geçen uçaklar, ${days} günlük kayıttan.` : `Bu saatin kaydı henüz yetersiz. Son 24 saatte geçenler gösteriliyor (${recTxt(f)}).`} Uzaklık, seçtiğin gündeki Ay'a göre geçiş çizgisinin sana en yakın yeri.${lowTxt(f)}</p>` +
    (rows.length ? rows.map((r, i) => `<button class="item" data-i="${i}"><b>${esc(r.k)} ${esc(r.type)}</b><b class="r">${distTxt(r.best.near.d)}</b><span data-cs="${esc(r.cs)}">${esc(i < 12 ? routeTxt(r.cs) : routes[r.cs] || '')}</span><span class="r">saat ${clock(r.best.near.t)}${f.mode === 'clock' ? `, ${r.days}/${Math.max(days, r.days)} gün` : ''}</span></button>`).join('') : '<p class="empty">Bu aralıkta kayıtlı uçak yok.</p>');
  const show = i => { const g = layers.past; g.clearLayers();
    rows.forEach((r, j) => r.tr.forEach(t => { const on = i === j; if (i >= 0 && !on) return;
      L.polyline(t.pts.map(p => [p[1], p[2]]), { renderer: canvas, color: '#7db4dc', weight: 2, opacity: on ? .9 : .3, dashArray: '4 6', interactive: false }).addTo(g);
      L.polyline(t.path.map(p => [p.lat, p.lon]), { renderer: canvas, color: on ? '#ff8f6b' : '#f2e3b3', weight: on ? 4 : 2, opacity: on ? 1 : .4, interactive: false }).addTo(g); })); };
  show(-1);
  document.querySelectorAll('#pastOut .item').forEach(e => e.onclick = () => { const i = +e.dataset.i; S.sel = S.sel === i ? null : i; document.querySelectorAll('#pastOut .item').forEach(x => x.classList.toggle('on', +x.dataset.i === S.sel)); show(S.sel ?? -1); if (S.sel !== null) map.fitBounds(L.latLngBounds(rows[i].tr.flatMap(t => t.path.map(p => [p.lat, p.lon]))).extend([S.spot.lat, S.spot.lon]), { padding: [16, 16], maxZoom: 12 }); });
}

// Denetimler
function seg(id, key, fn) { const el = $(id), paint = () => el.querySelectorAll('button').forEach(b => { const on = +b.dataset.v === S[key]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  el.onclick = e => { const v = e.target.dataset.v; if (!v) return; S[key] = +v; store.set(key, S[key]); paint(); fn(); }; paint(); return paint; }
seg('#speed', 'speed', () => compute()); const paintSpan = seg('#span', 'span', () => whenChanged()); seg('#reach', 'reach', () => { S.tip = null; loadTips(); drawPlan(); frame(); });
$('#hour').oninput = e => { S.hour = +e.target.value; whenChanged(); };
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  S.tab = b.dataset.tab; document.querySelectorAll('nav button').forEach(x => x.setAttribute('aria-selected', x === b));
  for (const t of ['now', 'plan', 'past']) { $('#' + t).hidden = t !== S.tab; layers[t][t === S.tab ? 'addTo' : 'remove'](map); }
  $('#when').hidden = S.tab === 'now'; $('main').scrollTop = 0;
  if (S.tab === 'now') map.setView([S.spot.lat, S.spot.lon], 11); else if (S.fc) frame();
  if (S.tab === 'now') compute(); else { drawWhen(); if (!S.fc) loadForecast(); }
  drawTips(); if (S.tab === 'plan') loadTips();
});
drawPlace(); bestHour(); drawMoon(); compute(); poll();
setInterval(poll, 10000); setInterval(tick, 200); setInterval(drawMoon, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { drawMoon(); poll(); } });

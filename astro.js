// Ay konumu (Meeus, Astronomical Algorithms 47) ve uçak gölgesi geometrisi. Birimler: metre, saniye, radyan.
const RAD = Math.PI / 180, WGS_A = 6378137, WGS_F = 1 / 298.257223563, WGS_B = WGS_A * (1 - WGS_F);
const E2 = WGS_F * (2 - WGS_F), MOON_R = 1737400, DELTA_T = 69.2;
// D, M, M', F, boylam (1e-6°), uzaklık (1e-3 km)
const LR = [[0,0,1,0,6288774,-20905355],[2,0,-1,0,1274027,-3699111],[2,0,0,0,658314,-2955968],[0,0,2,0,213618,-569925],
[0,1,0,0,-185116,48888],[0,0,0,2,-114332,-3149],[2,0,-2,0,58793,246158],[2,-1,-1,0,57066,-152138],[2,0,1,0,53322,-170733],
[2,-1,0,0,45758,-204586],[0,1,-1,0,-40923,-129620],[1,0,0,0,-34720,108743],[0,1,1,0,-30383,104755],[2,0,0,-2,15327,10321],
[0,0,1,2,-12528,0],[0,0,1,-2,10980,79661],[4,0,-1,0,10675,-34782],[0,0,3,0,10034,-23210],[4,0,-2,0,8548,-21636],
[2,1,-1,0,-7888,24208],[2,1,0,0,-6766,30824],[1,0,-1,0,-5163,-8379],[1,1,0,0,4987,-16675],[2,-1,1,0,4036,-12831],
[2,0,2,0,3994,-10445],[4,0,0,0,3861,-11650],[2,0,-3,0,3665,14403],[0,1,-2,0,-2689,-7003],[2,0,-1,2,-2602,0],
[2,-1,-2,0,2390,10056],[1,0,1,0,-2348,6322],[2,-2,0,0,2236,-9884],[0,1,2,0,-2120,5751],[0,2,0,0,-2069,0],
[2,-2,-1,0,2048,-4950],[2,0,1,-2,-1773,4130],[2,0,0,2,-1595,0],[4,-1,-1,0,1215,-3958],[0,0,2,2,-1110,0],
[3,0,-1,0,-892,3258],[2,1,1,0,-810,2616],[4,-1,-2,0,759,-1897],[0,2,-1,0,-713,-2117],[2,2,-1,0,-700,2354],
[2,1,-2,0,691,0],[2,-1,0,-2,596,0],[4,0,1,0,549,-1423],[0,0,4,0,537,-1117],[4,-1,0,0,520,-1571],[1,0,-2,0,-487,-1739],
[2,1,0,-2,-399,0],[0,0,2,-2,-381,-4421],[1,1,1,0,351,0],[3,0,-2,0,-340,0],[4,0,-3,0,330,0],[2,-1,2,0,327,0],
[0,2,1,0,-323,1165],[1,1,-1,0,299,0],[2,0,3,0,294,0],[2,0,-1,-2,0,8752]];
const BT = [[0,0,0,1,5128122],[0,0,1,1,280602],[0,0,1,-1,277693],[2,0,0,-1,173237],[2,0,-1,1,55413],[2,0,-1,-1,46271],
[2,0,0,1,32573],[0,0,2,1,17198],[2,0,1,-1,9266],[0,0,2,-1,8822],[2,-1,0,-1,8216],[2,0,-2,-1,4324],[2,0,1,1,4200],
[2,1,0,-1,-3359],[2,-1,-1,1,2463],[2,-1,0,1,2211],[2,-1,-1,-1,2065],[0,1,-1,-1,-1870],[4,0,-1,-1,1828],[0,1,0,1,-1794],
[0,0,0,3,-1749],[0,1,-1,1,-1565],[1,0,0,1,-1491],[0,1,1,1,-1475],[0,1,1,-1,-1410],[0,1,0,-1,-1344],[1,0,0,-1,-1335],
[0,0,3,1,1107],[4,0,0,-1,1021],[4,0,-1,1,833]];

const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const norm = a => Math.sqrt(dot(a, a));
const sepRad = (a, b) => { // küçük açılarda kararlı
  const c = [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
  return Math.atan2(norm(c), dot(a, b));
};

function toEcef(lat, lon, h) {
  const s = Math.sin(lat*RAD), c = Math.cos(lat*RAD), N = WGS_A / Math.sqrt(1 - E2*s*s);
  return [(N+h)*c*Math.cos(lon*RAD), (N+h)*c*Math.sin(lon*RAD), (N*(1-E2)+h)*s];
}
function toGeo(p) { // Bowring + bir düzeltme turu
  const r = Math.hypot(p[0], p[1]);
  let lat = Math.atan2(p[2], r*(1-E2)), N, h = 0;
  for (let i = 0; i < 5; i++) {
    const s = Math.sin(lat); N = WGS_A / Math.sqrt(1 - E2*s*s);
    h = r/Math.cos(lat) - N; lat = Math.atan2(p[2], r*(1 - E2*N/(N+h)));
  }
  return { lat: lat/RAD, lon: Math.atan2(p[1], p[0])/RAD, h };
}
function enu(lat, lon) {
  const sl = Math.sin(lat*RAD), cl = Math.cos(lat*RAD), so = Math.sin(lon*RAD), co = Math.cos(lon*RAD);
  return { e: [-so, co, 0], n: [-sl*co, -sl*so, cl], u: [cl*co, cl*so, sl] };
}

function moonState(t) { // t: unix saniye -> dünya-sabit konum + güneşle açı
  const jd = t/86400 + 2440587.5, T = (jd + DELTA_T/86400 - 2451545)/36525;
  const Lp = 218.3164477 + 481267.88123421*T - 0.0015786*T*T, D = 297.8501921 + 445267.1114034*T - 0.0018819*T*T;
  const M = 357.5291092 + 35999.0502909*T, Mp = 134.9633964 + 477198.8675055*T + 0.0087414*T*T;
  const F = 93.272095 + 483202.0175233*T - 0.0036539*T*T, E = 1 - 0.002516*T;
  const A1 = 119.75 + 131.849*T, A2 = 53.09 + 479264.29*T, A3 = 313.45 + 481266.484*T, S = x => Math.sin(x*RAD);
  let l = 0, r = 0, b = 0;
  for (const [d, m, mp, f, cl, cr] of LR) {
    const a = (d*D + m*M + mp*Mp + f*F)*RAD, e = E ** Math.abs(m); l += cl*e*Math.sin(a); r += cr*e*Math.cos(a);
  }
  for (const [d, m, mp, f, cb] of BT) b += cb * E ** Math.abs(m) * Math.sin((d*D + m*M + mp*Mp + f*F)*RAD);
  l += 3958*S(A1) + 1962*S(Lp-F) + 318*S(A2);
  b += -2235*S(Lp) + 382*S(A3) + 175*S(A1-F) + 175*S(A1+F) + 127*S(Lp-Mp) - 115*S(Lp+Mp);
  const Om = 125.04452 - 1934.136261*T, Ls = 280.4665 + 36000.7698*T;
  const dpsi = (-17.2*S(Om) - 1.32*S(2*Ls) - 0.23*S(2*Lp) + 0.21*S(2*Om))/3600;
  const deps = (9.2*Math.cos(Om*RAD) + 0.57*Math.cos(2*Ls*RAD) + 0.1*Math.cos(2*Lp*RAD))/3600;
  const eps = (23.4392911 - 0.0130042*T + deps)*RAD, dist = (385000.56 + r/1000)*1000;
  const eq = (lon, lat, R) => {
    const x = Math.cos(lat)*Math.cos(lon), y = Math.cos(lat)*Math.sin(lon), z = Math.sin(lat);
    return [R*x, R*(y*Math.cos(eps) - z*Math.sin(eps)), R*(y*Math.sin(eps) + z*Math.cos(eps))];
  };
  const m = eq((Lp + l/1e6 + dpsi)*RAD, b/1e6*RAD, dist);
  const sunLon = Ls + 1.9146*S(M) + 0.02*S(2*M) - 0.00569 + dpsi, s = eq(sunLon*RAD, 0, 1);
  const Tu = (jd - 2451545)/36525;
  const th = (280.46061837 + 360.98564736629*(jd - 2451545) + 0.000387933*Tu*Tu + dpsi*Math.cos(eps))*RAD;
  const rot = v => [v[0]*Math.cos(th) + v[1]*Math.sin(th), -v[0]*Math.sin(th) + v[1]*Math.cos(th), v[2]];
  const elong = ((Lp + l/1e6 - sunLon) % 360 + 360) % 360;
  return { p: rot(m), sun: rot(s), dist, elong, illum: (1 - Math.cos(elong*RAD))/2 };
}
function azAlt(target, lat, lon, h) {
  const v = sub(target, toEcef(lat, lon, h)), b = enu(lat, lon);
  return { az: (Math.atan2(dot(v, b.e), dot(v, b.n))/RAD + 360) % 360, alt: Math.asin(dot(v, b.u)/norm(v))/RAD, range: norm(v) };
}
function moonAt(t, lat, lon, h) { const m = moonState(t); return { ...m, ...azAlt(m.p, lat, lon, h) }; }

// Uçağın t anındaki tahmini yeri: son rapordan düz uçuş, dikey hız en çok 5 dakika sürdürülür.
function planeAt(ac, t) {
  const dt = t - ac.t, d = ac.gs*dt, b = enu(ac.lat, ac.lon), p = toEcef(ac.lat, ac.lon, ac.alt), k = ac.track*RAD;
  const g = toGeo([0, 1, 2].map(i => p[i] + d*(Math.sin(k)*b.e[i] + Math.cos(k)*b.n[i])));
  let alt = ac.alt + ac.vs*Math.max(-60, Math.min(dt, 300));
  if (ac.vs > 0) alt = Math.min(alt, Math.max(ac.alt, ac.target || 11900));
  g.h = Math.max(alt, 300);
  return g;
}
// Ay merkezi -> uçak doğrusunun h yükseklikteki yer noktası; oradan bakan uçağı Ay'ın ortasında görür.
function shadow(moonP, plane, h) {
  const q = toEcef(plane.lat, plane.lon, plane.h), d = sub(q, moonP), L = norm(d);
  const u = [d[0]/L, d[1]/L, d[2]/L], s = [WGS_A+h, WGS_A+h, WGS_B+h];
  const o = q.map((x, i) => x/s[i]), w = u.map((x, i) => x/s[i]);
  const a = dot(w, w), b = dot(o, w), c = dot(o, o) - 1, disc = b*b - a*c;
  if (disc < 0 || c < 0) return null;
  const k = (-b - Math.sqrt(disc))/a;
  if (k < 0 || k > 120000) return null;
  const g = toGeo(q.map((x, i) => x + k*u[i]));
  return { lat: g.lat, lon: g.lon, slant: k };
}
// Gözlemciden bakınca uçakla Ay merkezi arasındaki açı (derece)
function separation(ac, t, lat, lon, h) {
  const o = toEcef(lat, lon, h), p = planeAt(ac, t), m = moonState(t);
  return sepRad(sub(toEcef(p.lat, p.lon, p.h), o), sub(m.p, o))/RAD;
}
function closest(ac, t0, half, lat, lon, h) { // t0 çevresinde en küçük açı
  let a = t0 - half, b = t0 + half; const g = 0.618034;
  while (b - a > 0.05) { const x = b - g*(b-a), y = a + g*(b-a);
    if (separation(ac, x, lat, lon, h) < separation(ac, y, lat, lon, h)) b = y; else a = x; }
  const t = (a+b)/2; return { t, sep: separation(ac, t, lat, lon, h) };
}
const moonRadiusDeg = range => Math.asin(MOON_R/range)/RAD;
function local(lat, lon, lat0, lon0) { // yakın mesafe düzlemi (m)
  const s = Math.sin(lat0*RAD), w = Math.sqrt(1 - E2*s*s);
  return [(lon-lon0)*RAD*WGS_A/w*Math.cos(lat0*RAD), (lat-lat0)*RAD*WGS_A*(1-E2)/(w*w*w)];
}
function fromLocal(x, y, lat0, lon0) {
  const s = Math.sin(lat0*RAD), w = Math.sqrt(1 - E2*s*s);
  return { lat: lat0 + y*w*w*w/(WGS_A*(1-E2))/RAD, lon: lon0 + x*w/(WGS_A*Math.cos(lat0*RAD))/RAD };
}

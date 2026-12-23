"""Ay Geçişi sunucusu: sayfayı sunar, uçak verisini aktarır, bölge trafiğini kaydeder. Ek paket gerekmez.
  python3 server.py          yalnızca bu bilgisayar (http://localhost:8080)
  python3 server.py --lan    aynı Wi-Fi'daki telefon (https, konum izni için gerekli)
  python3 server.py --public barındırma hizmeti (PORT, DB_PATH ve zorunlu APP_KEY ortam değişkenleri; https'i hizmet sağlar)"""
import hmac, json, math, os, re, socket, sqlite3, ssl, statistics, subprocess, sys, threading, time, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie
from urllib.parse import parse_qs, urlencode, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
DB = os.environ.get("DB_PATH", os.path.join(ROOT, "trafik.db"))
FILES = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
         "/astro.js": ("astro.js", "text/javascript"), "/sirala.js": ("sirala.js", "text/javascript"), "/camera.js": ("camera.js", "text/javascript"), "/style.css": ("style.css", "text/css")}
POLL, KEEP_DAYS, MAX_AREAS, COVER_KM = 30, 21, 3, 60
FT, KT = 0.3048, 0.514444
KEY = os.environ.get("APP_KEY", "")
MAX_MB = int(os.environ.get("MAX_DB_MB", 700))
LOGIN = """<!DOCTYPE html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ay Geçişi</title><body style="background:#11161d;color:#e9edf2;font:17px system-ui;padding:24px"><h1 style="font-size:22px">Ay Geçişi</h1>
<form method="post" action="/giris"><label>Erişim anahtarı<br><input name="k" type="password" autocomplete="current-password" style="font:inherit;width:100%;max-width:360px;padding:10px;margin:8px 0"></label><br>
<button style="font:inherit;padding:10px 20px">Aç</button></form>""".encode()
live, live_lock, last_call = {}, threading.Lock(), [0.0]


def db():
    c = sqlite3.connect(DB, timeout=20)
    c.execute("PRAGMA journal_mode=WAL")
    return c


with db() as c:
    c.executescript("""
    CREATE TABLE IF NOT EXISTS pos(t INT, hex TEXT, cs TEXT, type TEXT, lat REAL, lon REAL, alt REAL, PRIMARY KEY(t,hex)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS polls(area INT, t INT, PRIMARY KEY(area,t)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS areas(id INTEGER PRIMARY KEY, lat REAL, lon REAL, used INT);
    CREATE TABLE IF NOT EXISTS cache(k TEXT PRIMARY KEY, v TEXT);""")


# python.org kurulumunda sertifika listesi boş olabilir; o zaman sistemin listesi eklenir.
TLS = ssl.create_default_context()
if not TLS.get_ca_certs() and os.path.exists("/etc/ssl/cert.pem"):
    TLS.load_verify_locations("/etc/ssl/cert.pem")


def get(url, timeout=12):
    req = urllib.request.Request(url, headers={"User-Agent": "moon-transit-planner/1.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout, context=TLS) as r:
        return r.read().decode("utf-8", "replace")


def cached(key, make):
    with db() as c:
        row = c.execute("SELECT v FROM cache WHERE k=?", (key,)).fetchone()
    if row:
        return json.loads(row[0])
    v = make()
    with db() as c:
        c.execute("INSERT OR REPLACE INTO cache VALUES(?,?)", (key, json.dumps(v)))
    return v


def aircraft(lat, lon):
    """100 deniz mili içindeki uçaklar. Konum dışarıya 0,1 dereceye (~10 km) yuvarlanarak gider."""
    lat, lon = round(lat, 1), round(lon, 1)
    with live_lock:
        hit = live.get((lat, lon))
        if hit and time.time() - hit["fetched"] < 6:
            return hit
        time.sleep(max(0, 1.2 - (time.time() - last_call[0])))
        try:
            raw, src = json.loads(get(f"https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/100")), "adsb.fi"
        except Exception:
            raw, src = json.loads(get(f"https://api.adsb.lol/v2/point/{lat}/{lon}/100")), "adsb.lol"
        finally:
            last_call[0] = time.time()
        out = normalise(raw, src)
        live.clear() if len(live) > 50 else None
        live[(lat, lon)] = out
        return out


def normalise(raw, src):
    now = raw.get("now") or time.time()
    now = now / 1000 if now > 1e11 else now
    acs = [a for a in raw.get("ac") or [] if isinstance(a.get("alt_baro"), (int, float)) and "lat" in a and "lon" in a]
    # GPS irtifası olmayanlara, çevredekilerin basınç/GPS farkı oranı uygulanır.
    ratio = statistics.median([a["alt_geom"] / a["alt_baro"] for a in acs if "alt_geom" in a and a["alt_baro"] > 8000] or [1.0])
    out = []
    for a in acs:
        age = a.get("seen_pos", 0)
        track = a.get("track", a.get("calc_track"))
        if age > 45:
            continue
        geo = "alt_geom" in a
        out.append({
            "hex": str(a.get("hex", "")), "cs": str(a.get("flight", "")).strip(), "reg": a.get("r", ""), "type": a.get("t", ""),
            "lat": a["lat"], "lon": a["lon"], "alt": (a["alt_geom"] if geo else a["alt_baro"] * ratio) * FT, "geo": geo,
            "gs": a["gs"] * KT if "gs" in a else None, "track": track,
            "vs": a.get("geom_rate", a.get("baro_rate", 0)) * FT / 60, "turn": a.get("track_rate", 0) or 0,
            "target": a["nav_altitude_mcp"] * FT * ratio if a.get("nav_altitude_mcp") else None, "t": now - age})
    return {"now": now, "fetched": time.time(), "source": src, "ac": out}


def km(a, b, c, d):
    return math.hypot((a - c) * 111.2, (b - d) * 111.3 * math.cos(math.radians(a)))


def area_for(lat, lon, create=True):
    with db() as c:
        for i, la, lo in c.execute("SELECT id,lat,lon FROM areas").fetchall():
            if km(la, lo, lat, lon) < COVER_KM:
                c.execute("UPDATE areas SET used=? WHERE id=?", (int(time.time()), i))
                return i
        if not create:
            return None
        i = c.execute("INSERT INTO areas(lat,lon,used) VALUES(?,?,?)", (round(lat, 1), round(lon, 1), int(time.time()))).lastrowid
        c.execute("DELETE FROM areas WHERE id NOT IN (SELECT id FROM areas ORDER BY used DESC, id DESC LIMIT ?)", (MAX_AREAS,))
        return i


def recorder():
    pruned = 0
    while True:
        start = time.time()
        try:
            with db() as c:
                areas = c.execute("SELECT id,lat,lon FROM areas").fetchall()
            for i, la, lo in areas:
                try:
                    d = aircraft(la, lo)
                except Exception as e:
                    print("kayıt atlandı:", e, flush=True)
                    continue
                with db() as c:
                    c.executemany("INSERT OR IGNORE INTO pos VALUES(?,?,?,?,?,?,?)",
                                  [(int(a["t"]), a["hex"], a["cs"], a["type"], a["lat"], a["lon"], round(a["alt"])) for a in d["ac"] if a["alt"] > 600])
                    c.execute("INSERT OR IGNORE INTO polls VALUES(?,?)", (i, int(d["now"])))
            if start - pruned > 3600:
                pruned, old = start, int(start - KEEP_DAYS * 86400)
                with db() as c:
                    c.execute("DELETE FROM pos WHERE t<?", (old,))
                    c.execute("DELETE FROM polls WHERE t<?", (old,))
                trim()
        except Exception as e:
            print("kayıt hatası:", e, flush=True)
        time.sleep(max(1, POLL - (time.time() - start)))


def trim():
    """Disk dolmasın: sınır aşılırsa en eski günden başlayarak sil."""
    for _ in range(KEEP_DAYS):
        with db() as c:
            used = (c.execute("PRAGMA page_count").fetchone()[0] - c.execute("PRAGMA freelist_count").fetchone()[0]) * c.execute("PRAGMA page_size").fetchone()[0]
            first = c.execute("SELECT min(t) FROM pos").fetchone()[0]
            if used < MAX_MB * 1e6 or first is None:
                return
            c.execute("DELETE FROM pos WHERE t<?", (first + 86400,))
            c.execute("DELETE FROM polls WHERE t<?", (first + 86400,))


def forecast(lat, lon, t0, t1):
    """Hedef saat aralığının önceki günlerdeki karşılığında kaydedilen izler. Yeterli kayıt yoksa son 24 saatin tüm izleri."""
    area, now, span = area_for(lat, lon), int(time.time()), t1 - t0
    box = (lat - 1.6, lat + 1.6, lon - 2.1, lon + 2.1)
    q = "SELECT t,hex,cs,type,lat,lon,alt FROM pos WHERE t BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?"
    with db() as c:
        first, total = c.execute("SELECT min(t),count(*) FROM polls WHERE area=?", (area,)).fetchone()
        rows, cover = [], 0.0
        for k in range(max(0, (t0 - now) // 86400), (t1 - now) // 86400 + KEEP_DAYS + 2):
            a, b = t0 - k * 86400, t1 - k * 86400
            if a > now:
                continue
            n = c.execute("SELECT count(*) FROM polls WHERE area=? AND t BETWEEN ? AND ?", (area, a, b)).fetchone()[0]
            if n:
                cover += min(1, n * POLL / span)
                rows += [(k, *r) for r in c.execute(q, (a, b, *box))]
        mode = "clock"
        if cover < 0.4:
            mode, a = "corridor", now - 86400
            n = c.execute("SELECT count(*) FROM polls WHERE area=? AND t>=?", (area, a)).fetchone()[0]
            cover, rows = n * POLL / span, [(0, *r) for r in c.execute(q, (a, now, *box))]
    tracks, last = [], {}
    for k, t, hx, cs, ty, la, lo, al in sorted(rows, key=lambda r: (r[0], r[2], r[1])):
        tr = last.get((k, hx))
        if not tr or t - tr["pts"][-1][0] > 240:
            tr = last[(k, hx)] = {"k": k, "hex": hx, "cs": cs, "type": ty, "pts": []}
            tracks.append(tr)
        tr["cs"] = tr["cs"] or cs
        tr["pts"].append([t, la, lo, al])
    return {"mode": mode, "cover": cover, "hours": total * POLL / 3600, "since": first,
            "tracks": [x for x in tracks if len(x["pts"]) > 1]}


def ground(lat, lon):
    """Elipsoit üstü zemin yüksekliği = deniz seviyesinden yükseklik + jeoit (GPS irtifasıyla aynı referans)."""
    lat, lon = round(lat, 3), round(lon, 3)
    msl = cached(f"e{lat},{lon}", lambda: json.loads(get(f"https://api.open-meteo.com/v1/elevation?latitude={lat}&longitude={lon}"))["elevation"][0])
    gl, go = round(lat * 2) / 2, round(lon * 2) / 2

    def geoid():
        h = get(f"https://geographiclib.sourceforge.io/cgi-bin/GeoidEval?input={gl}+{go}")
        return float(re.search(r'EGM2008</a>\s*=\s*<font color="blue">(-?[\d.]+)', h).group(1))
    try:
        g = cached(f"g{gl},{go}", geoid)
    except Exception:
        g = None
    return {"h": msl + (g or 0), "msl": msl, "geoid": g}


def search(q):
    r = json.loads(get("https://nominatim.openstreetmap.org/search?" + urlencode({"q": q, "format": "jsonv2", "limit": 8, "accept-language": "tr"})))
    out = []
    for p in r:
        name, _, rest = p["display_name"].partition(", ")
        out.append({"name": name, "sub": rest, "lat": float(p["lat"]), "lon": float(p["lon"])})
    return out


def route(cs):
    def look():
        try:
            f = json.loads(get(f"https://api.adsbdb.com/v0/callsign/{cs}"))["response"]["flightroute"]
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise
        p = lambda a: {"iata": a["iata_code"], "city": a["municipality"], "lat": a["latitude"], "lon": a["longitude"]}
        return {"from": p(f["origin"]), "to": p(f["destination"])}
    return cached("r" + cs, look)


class H(BaseHTTPRequestHandler):
    timeout = 30

    def log_message(self, *a):
        pass

    def send(self, code, body, kind="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        if not KEY:
            return True
        c = SimpleCookie(self.headers.get("Cookie", "")).get("k")
        return bool(c) and hmac.compare_digest(c.value.encode(), KEY.encode())

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        k = parse_qs(self.rfile.read(min(n, 2000)).decode("utf-8", "replace")).get("k", [""])[0].strip()
        ok = urlparse(self.path).path == "/giris" and KEY and hmac.compare_digest(k.encode(), KEY.encode())
        if not ok:
            time.sleep(1)
            return self.send(401, LOGIN, "text/html")
        self.send_response(303)
        self.send_header("Location", "/")
        self.send_header("Set-Cookie", f"k={KEY}; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/healthz":
            return self.send(200, {"ok": True})
        if not self.allowed():
            return self.send(401, {"error": "anahtar gerekli"}) if u.path.startswith("/api/") else self.send(401, LOGIN, "text/html")
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path in FILES:
                name, kind = FILES[u.path]
                with open(os.path.join(ROOT, name), "rb") as f:
                    return self.send(200, f.read(), kind)
            if u.path == "/api/route":
                cs = q.get("cs", "").upper()
                return self.send(200, route(cs)) if re.fullmatch(r"[A-Z0-9]{3,8}", cs) else self.send(400, {"error": "cs"})
            if u.path == "/api/search":
                s = q.get("q", "").strip()[:100]
                return self.send(200, search(s)) if len(s) > 1 else self.send(400, {"error": "q"})
            if not u.path.startswith("/api/"):
                return self.send(404, {"error": "yok"})
            lat, lon = float(q["lat"]), float(q["lon"])
            if not (-85 <= lat <= 85 and -180 <= lon <= 180):
                raise ValueError("konum")
            if u.path == "/api/aircraft":
                area_for(lat, lon)
                d = aircraft(lat, lon)
                return self.send(200, {**d, "now": d["now"] + time.time() - d["fetched"]})
            if u.path == "/api/ground":
                return self.send(200, ground(lat, lon))
            if u.path == "/api/forecast":
                t0, t1 = int(float(q["from"])), int(float(q["to"]))
                if not (600 <= t1 - t0 <= 6 * 3600 and abs(t0 - time.time()) < 40 * 86400):
                    raise ValueError("aralık")
                return self.send(200, forecast(lat, lon, t0, t1))
            self.send(404, {"error": "yok"})
        except (KeyError, ValueError) as e:
            self.send(400, {"error": f"geçersiz istek: {e}"})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            print(u.path, repr(e), flush=True)
            self.send(502, {"error": "veri kaynağına ulaşılamadı"})


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))
        return s.getsockname()[0]
    finally:
        s.close()


if __name__ == "__main__":
    if "--public" in sys.argv and not re.fullmatch(r"[A-Za-z0-9+/=_-]{16,}", KEY):
        sys.exit("APP_KEY gerekli: en az 16 karakter, harf ve rakam")
    lan, port = "--lan" in sys.argv, int(os.environ.get("PORT", 8443 if "--lan" in sys.argv else 8080))
    srv = ThreadingHTTPServer(("0.0.0.0" if lan or "--public" in sys.argv else "127.0.0.1", port), H)
    if lan:
        ip, crt, key = lan_ip(), os.path.join(ROOT, "yerel.crt"), os.path.join(ROOT, "yerel.key")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-subj", "/CN=Ay Gecisi",
                        "-addext", f"subjectAltName=IP:{ip}", "-keyout", key, "-out", crt], check=True, capture_output=True)
        os.chmod(key, 0o600)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True, do_handshake_on_connect=False)
        print(f"Telefonda aç: https://{ip}:{port}", flush=True)
    else:
        print(f"http://localhost:{port}", flush=True)
    threading.Thread(target=recorder, daemon=True).start()
    srv.serve_forever()

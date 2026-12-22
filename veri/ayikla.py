"""Seçilen bölgenin geçmiş uçak izlerini adsb.lol günlük arşivinden ayıklar.
  python3 veri/ayikla.py --yerel KLASÖR --gun 2026-12-21 --lat 38.4 --lon 27.1   tek günü klasöre yazar
  python3 veri/ayikla.py                                                         GitHub görevi: eksik günleri "veri" sürümüne yükler
Bölge "veri" sürümünün açıklamasında JSON olarak durur. LAT/LON ortam değişkenleri verilirse bölge değişir ve
eski bölgenin dosyaları silinir. Arşiv verisi: adsb.lol, ODbL 1.0."""
import argparse, datetime as dt, gzip, json, math, os, statistics, sys, tarfile, tempfile, time, urllib.error, urllib.parse, urllib.request, zlib
from multiprocessing import Pool

try:
    from orjson import loads
except ImportError:
    loads = json.loads

ARCHIVE = "https://github.com/adsblol/globe_history_{y}/releases/download/{tag}/{tag}.tar"
INSTANCES = ("prod-0", "staging-0")
DEFAULT = {"lat": 38.4, "lon": 27.1}
RADIUS_KM, KEEP_DAYS, GAP_S, MIN_ALT_M, FT = 150, 365, 240, 600, 0.3048
TAG = "veri"
UA = {"User-Agent": "moon-transit-planner/1.0"}


# --- arşiv indirme ---------------------------------------------------------
def size_of(url):
    """Dosya boyutu; dosya yoksa None."""
    for n in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA, method="HEAD"), timeout=60) as r:
                return int(r.headers["Content-Length"])
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            err = e
        except OSError as e:
            err = e
        time.sleep(5 * (n + 1))
    raise err


def download(url, path, size):
    """Kopan indirmeyi kaldığı yerden sürdürür."""
    stuck = 0
    while (have := os.path.getsize(path) if os.path.exists(path) else 0) < size:
        try:
            req = urllib.request.Request(url, headers={**UA, "Range": f"bytes={have}-"})
            with urllib.request.urlopen(req, timeout=60) as r, open(path, "ab") as f:
                if have and r.status != 206:
                    f.truncate(0)
                while chunk := r.read(1 << 20):
                    f.write(chunk)
        except OSError as e:
            print("  indirme koptu, sürdürülüyor:", e, flush=True)
        stuck = 0 if os.path.exists(path) and os.path.getsize(path) > have else stuck + 1
        if stuck > 8:
            raise RuntimeError(f"indirilemedi: {url}")
        time.sleep(2 * stuck)
    if os.path.getsize(path) != size:
        raise RuntimeError(f"boyut tutmuyor: {url}")


def fetch_day(day, folder):
    """Günün arşiv parçalarını indirir. Gün yayımlanmamışsa boş liste döner."""
    for inst in INSTANCES:
        tag = f"v{day:%Y.%m.%d}-planes-readsb-{inst}"
        url, parts = ARCHIVE.format(y=day.year, tag=tag), []
        names = [f".a{c}" for c in "abcdefgh"]
        if size_of(url + names[0]) is None:
            names = [""]
        for s in names:
            size = size_of(url + s)
            if size is None:
                break
            path = os.path.join(folder, inst + (s or ".tar"))
            download(url + s, path, size)
            parts.append(path)
        if parts:
            return parts
    return []


class Joined:
    """Parçaları tek dosya gibi okutur; okunan parçayı silerek disk açar."""
    def __init__(self, paths):
        self.paths, self.f = list(paths), None

    def read(self, n):
        out = b""
        while len(out) < n:
            if self.f is None:
                if not self.paths:
                    break
                self.f = open(self.paths[0], "rb")
            b = self.f.read(n - len(out))
            if b:
                out += b
            else:
                self.f.close()
                os.remove(self.paths.pop(0))
                self.f = None
        return out


# --- ayıklama --------------------------------------------------------------
def near(args):
    """Bir uçağın günlük izinden bölge içindeki noktalar: (hex, tip, [[t, lat, lon, baro_ft, geom_ft, uçuş kodu]])"""
    raw, lat, lon = args
    d = loads(zlib.decompress(raw, 31) if raw[:2] == b"\x1f\x8b" else raw)
    kx, pts, cs = 111.3 * math.cos(math.radians(lat)), [], ""
    for p in d.get("trace") or []:
        extra = p[8] if len(p) > 8 else None
        if extra and extra.get("flight"):
            cs = extra["flight"].strip()
        dx = ((p[2] - lon + 180) % 360 - 180) * kx
        if isinstance(p[3], (int, float)) and math.hypot(dx, (p[1] - lat) * 111.2) <= RADIUS_KM:
            pts.append([d["timestamp"] + p[0], p[1], p[2], p[3], p[10] if len(p) > 10 else None, cs])
    return (d.get("icao", ""), d.get("t") or "", pts) if pts else None


def tracks_of(found):
    """Uygulamadaki /api/forecast izleriyle aynı biçim; yükseklik metre ve GPS'e göre."""
    ratio = statistics.median([p[4] / p[3] for _, _, pts in found for p in pts if p[4] is not None and p[3] > 8000] or [1.0])
    out = []
    for hx, ty, pts in found:
        tr = None
        for t, la, lo, baro, geom, cs in pts:
            alt = (geom if geom is not None else baro * ratio) * FT
            if alt <= MIN_ALT_M:
                continue
            if tr is None or t - tr["pts"][-1][0] > GAP_S or (cs and tr["cs"] and cs != tr["cs"]):
                tr = {"hex": hx, "cs": cs, "type": ty, "pts": []}
                out.append(tr)
            tr["cs"] = tr["cs"] or cs
            tr["pts"].append([round(t), round(la, 5), round(lo, 5), round(alt)])
    return sorted((x for x in out if len(x["pts"]) > 1), key=lambda x: x["pts"][0][0])


def extract(stream, lat, lon):
    def files():
        with tarfile.open(fileobj=stream, mode="r|") as tf:
            for m in tf:
                if m.isfile() and "/trace_full_" in m.name:
                    yield tf.extractfile(m).read(), lat, lon
    n = 0
    found = []
    with Pool() as pool:
        for r in pool.imap_unordered(near, files(), chunksize=16):
            n += 1
            if r:
                found.append(r)
    if not n:
        raise RuntimeError("arşivde iz dosyası yok")
    return tracks_of(found)


def make_day(day, region, out_dir):
    """Günün dosyasını yazar, yolunu döner. Arşivde gün yoksa None."""
    with tempfile.TemporaryDirectory() as tmp:
        parts = fetch_day(day, tmp)
        if not parts:
            return None
        tracks = extract(Joined(parts), region["lat"], region["lon"])
    path = os.path.join(out_dir, asset_name(region, day))
    body = {"v": 1, "day": str(day), "lat": region["lat"], "lon": region["lon"], "km": RADIUS_KM, "source": "adsb.lol, ODbL 1.0", "tracks": tracks}
    with gzip.open(path, "wt", encoding="utf-8") as f:
        json.dump(body, f, separators=(",", ":"))
    print(f"{day}: {len(tracks)} iz, {os.path.getsize(path) / 1e6:.2f} MB", flush=True)
    return path


# --- bölge ve GitHub sürümü ------------------------------------------------
def region_of(lat, lon):
    lat, lon = round(float(lat), 1), round(float(lon), 1)
    if not (-85 <= lat <= 85 and -180 <= lon <= 180):
        raise ValueError("konum aralık dışında")
    return {"lat": lat, "lon": lon}


def asset_name(region, day):
    return f"iz_{region['lat']}_{region['lon']}_{day}.json.gz"


def plan(names, region, today, days):
    """(silinecek dosyalar, eksik günler). Yeni gün önce gelir."""
    keep = {asset_name(region, today - dt.timedelta(n)) for n in range(1, KEEP_DAYS + 1)}
    drop = [n for n in names if n.startswith("iz_") and n not in keep]
    want = [today - dt.timedelta(n) for n in range(1, days + 1)]
    return drop, [d for d in want if asset_name(region, d) not in names]


def api(method, url, data=None, kind="application/json"):
    if not url.startswith("https://"):
        url = f"https://api.github.com/repos/{os.environ['GITHUB_REPOSITORY']}/{url}"
    body = data if isinstance(data, bytes) or data is None else json.dumps(data).encode()
    req = urllib.request.Request(url, body, {**UA, "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"], "Accept": "application/vnd.github+json", "Content-Type": kind}, method=method)
    with urllib.request.urlopen(req, timeout=120) as r:
        b = r.read()
        return json.loads(b) if b else None


def release():
    try:
        return api("GET", f"releases/tags/{TAG}")
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
    return api("POST", "releases", {"tag_name": TAG, "target_commitish": os.environ["GITHUB_SHA"], "name": "Geçmiş uçak izleri",
                                    "body": json.dumps(DEFAULT), "make_latest": "false"})


def assets(rel):
    out, page = [], 1
    while got := api("GET", f"releases/{rel['id']}/assets?per_page=100&page={page}"):
        out, page = out + got, page + 1
    return out


def upload(rel, name, data):
    """Yarım kalan yükleme aynı adla kayıt bırakır; yeniden denemeden önce o kayıt silinir."""
    for n in range(4):
        try:
            return api("POST", f"{rel['upload_url'].split('{')[0]}?name={urllib.parse.quote(name)}", data, "application/gzip")
        except OSError as e:
            print(f"  yükleme hatası: {e!r}", flush=True)
            err = e
        time.sleep(10 * (n + 1))
        for a in assets(rel):
            if a["name"] == name:
                if a["state"] == "uploaded":
                    return a
                api("DELETE", f"releases/assets/{a['id']}")
    raise err


def job(days):
    rel = release()
    current = region_of(**{k: json.loads(rel["body"] or "{}").get(k, v) for k, v in DEFAULT.items()})
    lat, lon = os.environ.get("LAT", "").strip(), os.environ.get("LON", "").strip()
    if bool(lat) != bool(lon):
        sys.exit("LAT ve LON birlikte verilmeli")
    region = region_of(lat, lon) if lat else current
    if region != current:
        api("PATCH", f"releases/{rel['id']}", {"body": json.dumps(region)})
    have = {}
    for a in assets(rel):
        if a["state"] == "uploaded":
            have[a["name"]] = a["id"]
        else:  # önceki çalışmadan yarım kalan yükleme
            api("DELETE", f"releases/assets/{a['id']}")
    drop, missing = plan(have, region, dt.datetime.now(dt.timezone.utc).date(), days)
    print(f"bölge {region}, {len(missing)} eksik gün, {len(drop)} dosya silinecek", flush=True)
    for n in drop:
        api("DELETE", f"releases/assets/{have[n]}")
    failed = 0
    with tempfile.TemporaryDirectory() as out:
        for day in missing:
            try:
                path = make_day(day, region, out)
                if path is None:
                    print(f"{day}: arşivde yok, sonra yeniden denenecek", flush=True)
                    continue
                with open(path, "rb") as f:
                    upload(rel, os.path.basename(path), f.read())
            except Exception as e:  # bir gün bozuksa ötekiler yine işlensin
                failed += 1
                print(f"{day}: HATA {e!r}", flush=True)
    if failed:
        sys.exit(f"{failed} gün işlenemedi")


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--yerel"), a.add_argument("--gun", type=dt.date.fromisoformat)
    a.add_argument("--lat", default=DEFAULT["lat"]), a.add_argument("--lon", default=DEFAULT["lon"])
    a = a.parse_args()
    if a.yerel:
        os.makedirs(a.yerel, exist_ok=True)
        if make_day(a.gun, region_of(a.lat, a.lon), a.yerel) is None:
            sys.exit("arşivde bu gün yok")
    else:
        job(max(1, min(60, int(os.environ.get("GUN") or 30))))

"""adsb.lol günlük arşivinden bölgelerin geçmiş uçak izlerini ayıklar. Bölgeler: veri/bolgeler.json (bütün Türkiye).
  python3 veri/ayikla.py --yerel KLASÖR --gun 2026-12-21   tek günün bütün bölgelerini klasöre yazar
  python3 veri/ayikla.py                                   GitHub görevi: eksik günleri her bölgenin kendi sürümüne yükler
Arşiv verisi: adsb.lol, ODbL 1.0."""
import argparse, datetime as dt, gzip, json, math, os, statistics, sys, tarfile, tempfile, time, urllib.error, urllib.parse, urllib.request, zlib
from multiprocessing import Pool

try:
    from orjson import loads
except ImportError:
    loads = json.loads

ARCHIVE = "https://github.com/adsblol/globe_history_{y}/releases/download/{tag}/{tag}.tar"
INSTANCES = ("prod-0", "staging-0")
HERE = os.path.dirname(os.path.abspath(__file__))
KEEP_DAYS, GAP_S, MIN_ALT_M, FT = 90, 240, 600, 0.3048
UPLOADS_PER_HOUR = 450  # GitHub saatte yaklaşık 500 içerik yüklemesine izin veriyor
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
    """Bir uçağın günlük izinden bölgelere düşen noktalar: {bölge no: (hex, tip, [[t, lat, lon, baro_ft, geom_ft, uçuş kodu]])}"""
    raw, regions, (south, north, west, east) = args
    d = loads(zlib.decompress(raw, 31) if raw[:2] == b"\x1f\x8b" else raw)
    out, cs = {}, ""
    for p in d.get("trace") or []:
        extra = p[8] if len(p) > 8 else None
        if extra and extra.get("flight"):
            cs = extra["flight"].strip()
        la, lo = p[1], p[2]
        if not (south <= la <= north and west <= lo <= east) or not isinstance(p[3], (int, float)):
            continue
        q = None
        for i, (rla, rlo, kx, km) in enumerate(regions):
            dy, dx = (la - rla) * 111.2, (lo - rlo) * kx
            if abs(dy) <= km and abs(dx) <= km and math.hypot(dx, dy) <= km:
                q = q or [d["timestamp"] + p[0], la, lo, p[3], p[10] if len(p) > 10 else None, cs]
                out.setdefault(i, []).append(q)
    return {i: (d.get("icao", ""), d.get("t") or "", pts) for i, pts in out.items()}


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


def extract(stream, regions):
    """Bölge sırasıyla iz listeleri."""
    flat = [(r["lat"], r["lon"], 111.3 * math.cos(math.radians(r["lat"])), r["km"]) for r in regions]
    box = (min(la - km / 111 for la, _, _, km in flat), max(la + km / 111 for la, _, _, km in flat),
           min(lo - km / kx for _, lo, kx, km in flat), max(lo + km / kx for _, lo, kx, km in flat))

    def files():
        with tarfile.open(fileobj=stream, mode="r|") as tf:
            for m in tf:
                if m.isfile() and "/trace_full_" in m.name:
                    yield tf.extractfile(m).read(), flat, box
    n, found = 0, [[] for _ in regions]
    with Pool() as pool:
        for r in pool.imap_unordered(near, files(), chunksize=16):
            n += 1
            for i, plane in r.items():
                found[i].append(plane)
    if not n:
        raise RuntimeError("arşivde iz dosyası yok")
    return [tracks_of(f) for f in found]


def make_day(day, regions, out_dir):
    """Her bölgenin gün dosyasını yazar, yollarını bölge sırasıyla döner. Arşivde gün yoksa None."""
    with tempfile.TemporaryDirectory() as tmp:
        parts = fetch_day(day, tmp)
        if not parts:
            return None
        found = extract(Joined(parts), regions)
    paths = []
    for r, tracks in zip(regions, found):
        paths.append(os.path.join(out_dir, asset_name(r, day)))
        body = {"v": 1, "day": str(day), "lat": r["lat"], "lon": r["lon"], "km": r["km"], "source": "adsb.lol, ODbL 1.0", "tracks": tracks}
        with gzip.open(paths[-1], "wt", encoding="utf-8") as f:
            json.dump(body, f, separators=(",", ":"))
    print(f"{day}: {len(regions)} bölge, {sum(map(len, found))} iz, {sum(map(os.path.getsize, paths)) / 1e6:.1f} MB", flush=True)
    return paths


# --- bölge ve GitHub sürümü ------------------------------------------------
def load_regions():
    with open(os.path.join(HERE, "bolgeler.json"), encoding="utf-8") as f:
        return json.load(f)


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
    for n in range(6):
        req = urllib.request.Request(url, body, {**UA, "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"], "Accept": "application/vnd.github+json", "Content-Type": kind}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                b = r.read()
                return json.loads(b) if b else None
        except urllib.error.HTTPError as e:
            if e.code not in (403, 429) or n == 5:
                raise
            left = e.headers.get("X-RateLimit-Remaining") == "0" and float(e.headers.get("X-RateLimit-Reset", 0)) - time.time()
            wait = min(3600, max(60 * (n + 1), float(e.headers.get("Retry-After") or 0), left or 0))
            print(f"  GitHub sınırı ({e.code}), {wait:.0f} sn bekleniyor", flush=True)
            time.sleep(wait)


def release(region):
    try:
        return api("GET", f"releases/tags/{region['tag']}")
    except urllib.error.HTTPError as e:
        if e.code != 404:
            raise
    return api("POST", "releases", {"tag_name": region["tag"], "target_commitish": os.environ["GITHUB_SHA"], "name": f"Geçmiş uçak izleri {region['lat']}, {region['lon']}",
                                    "body": json.dumps({"lat": region["lat"], "lon": region["lon"]}), "make_latest": "false"})


def assets(rel):
    out, page = [], 1
    while got := api("GET", f"releases/{rel['id']}/assets?per_page=100&page={page}"):
        out, page = out + got, page + 1
    return out


def upload(rel, name, data, kind="application/gzip"):
    """Yarım kalan yükleme aynı adla kayıt bırakır; yeniden denemeden önce o kayıt silinir."""
    for n in range(4):
        try:
            return api("POST", f"{rel['upload_url'].split('{')[0]}?name={urllib.parse.quote(name)}", data, kind)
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


def publish_regions(rel, have):
    """Uygulamanın okuduğu bölge listesi, ilk bölgenin sürümünde."""
    name = "bolgeler.json"
    with open(os.path.join(HERE, name), "rb") as f:
        data = f.read()
    if name in have and have[name]["size"] == len(data):
        return
    if name in have:
        api("DELETE", f"releases/assets/{have[name]['id']}")
    upload(rel, name, data, "application/json")


def job(days):
    regions = load_regions()
    today, rels, todo, lists, dropped = dt.datetime.now(dt.timezone.utc).date(), [], {}, [], 0
    for i, r in enumerate(regions):
        rel, have = release(r), {}
        for a in assets(rel):
            if a["state"] == "uploaded":
                have[a["name"]] = a
            else:  # önceki çalışmadan yarım kalan yükleme
                api("DELETE", f"releases/assets/{a['id']}")
        drop, missing = plan(have, r, today, days)
        for n in drop:
            api("DELETE", f"releases/assets/{have[n]['id']}")
        rels.append(rel), lists.append(have)
        dropped += len(drop)
        for d in missing:
            todo.setdefault(d, []).append(i)
    print(f"{len(regions)} bölge, {len(todo)} eksik gün, {dropped} eski dosya silindi", flush=True)
    failed, sent = 0, []
    for day in sorted(todo, reverse=True):
        try:
            with tempfile.TemporaryDirectory() as out:
                paths = make_day(day, [regions[i] for i in todo[day]], out)
                if paths is None:
                    print(f"{day}: arşivde yok, sonra yeniden denenecek", flush=True)
                    continue
                for i, path in zip(todo[day], paths):
                    sent = [t for t in sent if t > time.time() - 3600]
                    if len(sent) >= UPLOADS_PER_HOUR:
                        time.sleep(max(0, sent[0] + 3600 - time.time()))
                    with open(path, "rb") as f:
                        upload(rels[i], os.path.basename(path), f.read())
                    sent.append(time.time())
            publish_regions(rels[0], lists[0])
            lists[0]["bolgeler.json"] = {"size": os.path.getsize(os.path.join(HERE, "bolgeler.json"))}
        except Exception as e:  # bir gün bozuksa ötekiler yine işlensin
            failed += 1
            print(f"{day}: HATA {e!r}", flush=True)
    if failed:
        sys.exit(f"{failed} gün işlenemedi")


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--yerel"), a.add_argument("--gun", type=dt.date.fromisoformat)
    a = a.parse_args()
    if a.yerel:
        os.makedirs(a.yerel, exist_ok=True)
        if make_day(a.gun, load_regions(), a.yerel) is None:
            sys.exit("arşivde bu gün yok")
    else:
        job(max(1, min(60, int(os.environ.get("GUN") or 30))))

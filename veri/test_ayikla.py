import datetime as dt, gzip, io, json, os, sys, tarfile, tempfile, unittest
from unittest import mock
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ayikla as a


def archive(*planes):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for hx, pts in planes:
            b = gzip.compress(json.dumps({"icao": hx, "t": "A320", "timestamp": 1000.0, "trace": pts}).encode())
            i = tarfile.TarInfo(f"./traces/{hx[-2:]}/trace_full_{hx}.json")
            i.size = len(b)
            tf.addfile(i, io.BytesIO(b))
    return buf.getvalue()


def pt(t, lat, lon, alt, geom=None, cs=None):
    return [t, lat, lon, alt, 400, 90, 0, 0, {"flight": cs} if cs else None, "adsb_icao", geom]


class T(unittest.TestCase):
    def run_on(self, data, cut):
        """Arşivi iki parçaya bölüp ayıklar."""
        with tempfile.TemporaryDirectory() as d:
            paths = []
            for i, b in enumerate((data[:cut], data[cut:])):
                paths.append(os.path.join(d, str(i)))
                with open(paths[-1], "wb") as f:
                    f.write(b)
            out = a.extract(a.Joined(paths), 38.4, 27.1)
            self.assertFalse(os.path.exists(paths[0]))                  # okunan parça silinir
            return out

    def test_extract(self):
        data = archive(
            ("aaaa01", [pt(0, 38.4, 27.0, 30000, 31000, "THY1 "), pt(20, 38.4, 27.1, 30000), pt(400, 38.4, 27.2, 30000, 31000), pt(420, 38.4, 27.3, 30000, 31000)]),
            ("bbbb02", [pt(0, 50.0, 10.0, 30000), pt(9, 50.0, 10.1, 30000)]),
            ("cccc03", [pt(0, 38.3, 27.1, "ground"), pt(9, 38.3, 27.1, 500), pt(15, 38.3, 27.1, None)]))
        tr = self.run_on(data, 700)
        self.assertEqual([x["cs"] for x in tr], ["THY1", "THY1"])       # 380 sn boşluk izi böler
        self.assertEqual(tr[0]["pts"][0], [1000, 38.4, 27.0, 9449])      # GPS irtifası, metre
        self.assertEqual(tr[0]["pts"][1][3], 9449)                       # eksik GPS irtifası oranla tamamlanır

    def test_plan(self):
        r, today = a.region_of("38.42", 27.14), dt.date(2026, 12, 22)
        self.assertEqual(r, {"lat": 38.4, "lon": 27.1})
        names = [a.asset_name(r, dt.date(2026, 12, 21)), "iz_41.0_29.0_2026-12-21.json.gz", a.asset_name(r, dt.date(2025, 1, 1)), "not.txt"]
        drop, miss = a.plan(names, r, today, 3)
        self.assertEqual(drop, names[1:3])
        self.assertEqual(miss, [dt.date(2026, 12, 20), dt.date(2026, 12, 19)])
        with self.assertRaises(ValueError):
            a.region_of("nan", 27)

    def test_upload_retry(self):
        """İlk yükleme yarım kalırsa yarım kayıt silinip yeniden yüklenir."""
        calls, left = [], [{"id": 7, "name": "x", "state": "starter"}]

        def api(method, url, *rest):
            calls.append((method, url))
            if method == "POST" and len(calls) == 1:
                raise OSError("koptu")
            return "tamam"
        with mock.patch.multiple(a, api=api, assets=lambda rel: left), mock.patch.object(a.time, "sleep"):
            self.assertEqual(a.upload({"upload_url": "https://u/a{?name}"}, "x", b""), "tamam")
        self.assertEqual(calls, [("POST", "https://u/a?name=x"), ("DELETE", "releases/assets/7"), ("POST", "https://u/a?name=x")])


if __name__ == "__main__":
    unittest.main()

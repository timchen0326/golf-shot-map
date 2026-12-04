"""Offline tests for normalize.py, using made-up data in Garmin's JSON shape.

Run: cd fetch && python -m unittest -q
Write demo data for previewing the site locally: python test_normalize.py demo <outdir>
"""
import json
import math
import sys
import unittest
from pathlib import Path

import normalize as N

PARS = "443545434" + "534443544"
BASE = (49.1650, -123.0800)


def _offset(lat, lon, north_m, east_m):
    return (lat + north_m / 111_320, lon + east_m / (111_320 * math.cos(math.radians(lat))))


def fake_garmin(sid=111, holes=18, semicircles=False):
    """(summary, detail, shots, clubs) shaped like Garmin's responses."""
    clubs = {"clubs": [
        {"id": 1, "clubTypeId": 1, "name": "Driver"},
        {"id": 2, "clubTypeId": 7, "name": "7 Iron"},
        {"id": 3, "clubTypeId": 20, "name": "Sand Wedge"},
        {"id": 4, "clubTypeId": 23},  # no name -> falls back to type
    ]}
    types = [{"value": 23, "name": "Putter"}]
    card_holes, hole_shots = [], []
    for num in range(1, holes + 1):
        par = int(PARS[num - 1])
        tee = _offset(*BASE, (num // 3) * 120, (num % 3) * 180)
        length = {3: 160, 4: 360, 5: 500}[par]
        pin = _offset(*tee, length, 25 * ((num % 3) - 1))
        plan = {3: [(2, 150), (3, 15), (4, 4)], 4: [(1, 230), (2, 120), (4, 6), (4, 1)],
                5: [(1, 240), (2, 150), (3, 95), (4, 5)]}[par]
        shots, cur, walked = [], tee, 0
        for i, (club, dist) in enumerate(plan, 1):
            walked = min(walked + dist, length + 3)
            frac = walked / length
            end = (tee[0] + (pin[0] - tee[0]) * frac + 0.00006 * ((i % 2) * 2 - 1),
                   tee[1] + (pin[1] - tee[1]) * frac)
            lie_end = "Green" if club == 4 or i == len(plan) else ("Fairway" if i % 2 else "Rough")
            conv = (lambda v: int(v / N.SEMICIRCLE)) if semicircles else (lambda v: v)
            shots.append({
                "id": num * 100 + i, "scorecardId": sid, "clubId": club, "shotOrder": i,
                "shotType": "TEE" if i == 1 else ("PUTT" if club == 4 else "APPROACH"),
                "meters": dist / N.YARDS_PER_METER,
                "startLoc": {"lat": conv(cur[0]), "lon": conv(cur[1]), "lie": "TeeBox" if i == 1 else "Fairway"},
                "endLoc": {"lat": conv(end[0]), "lon": conv(end[1]), "lie": lie_end},
            })
            cur = end
        card_holes.append({"number": num, "strokes": len(plan), "putts": sum(c == 4 for c, _ in plan),
                           "penalties": 0, "fairwayShotOutcome": "HIT" if par > 3 else None})
        hole_shots.append({"holeNumber": num, "pinPosition": {"lat": pin[0], "lon": pin[1]}, "shots": shots})
    summary = {"id": sid, "courseName": "Demo Golf Club", "startTime": "2026-06-01T15:04:00.000Z", "strokes": 0}
    detail = {
        "scorecardDetails": [{"scorecard": {"id": sid, "courseGlobalId": 9, "startTime": "2026-06-01T15:04:00.000Z",
                                            "formattedStartTime": "2026-06-01T08:04:00", "holesCompleted": holes,
                                            "strokes": sum(h["strokes"] for h in card_holes), "holes": card_holes},
                              "scorecardStats": {"round": {"putts": sum(h["putts"] for h in card_holes)}}}],
        "courseSnapshots": [{"courseGlobalId": 9, "name": "Demo Golf Club", "holePars": PARS}],
    }
    return summary, detail, {"holeShots": hole_shots}, clubs, types


class NormalizeTest(unittest.TestCase):
    def test_round(self):
        s, d, sh, clubs, types = fake_garmin()
        r = N.build_round(s, d, sh, N.club_names(clubs, types))
        self.assertEqual(r["course"], "Demo Golf Club")
        self.assertEqual(r["date"], "2026-06-01")
        self.assertEqual(len(r["holes"]), 18)
        self.assertEqual(r["par"], 72)
        self.assertEqual(r["toPar"], r["strokes"] - 72)
        h1 = r["holes"][0]
        self.assertEqual(h1["par"], 4)
        self.assertEqual(h1["shots"][0]["club"], "Driver")
        self.assertEqual(h1["shots"][0]["yards"], 230)
        self.assertEqual(h1["shots"][-1]["club"], "Putter")
        self.assertIn("lat", h1["pin"])

    def test_semicircles(self):
        s, d, sh, clubs, types = fake_garmin(semicircles=True)
        r = N.build_round(s, d, sh, {})
        lat = r["holes"][0]["shots"][0]["start"]["lat"]
        self.assertAlmostEqual(lat, BASE[0], places=3)

    def test_nine_holes_and_missing_fields(self):
        s, d, sh, clubs, types = fake_garmin(holes=9)
        r = N.build_round(s, d, {"holeShots": []}, {})
        self.assertEqual(len(r["holes"]), 9)
        self.assertEqual(r["holes"][0]["shots"], [])
        self.assertEqual(N.build_round({"id": 5}, {}, {}, {})["holes"], [])

    def test_bad_points_dropped(self):
        self.assertIsNone(N.point({"lat": 0, "lon": 0}))
        self.assertIsNone(N.point({"lat": None, "lon": 3}))
        self.assertIsNone(N.point("x"))

    def test_index(self):
        s, d, sh, clubs, types = fake_garmin()
        e = N.index_entry(N.build_round(s, d, sh, {}))
        self.assertEqual(e["shots"], sum(len(h["shots"]) for h in N.build_round(s, d, sh, {})["holes"]))


def write_demo(out: Path) -> None:
    (out / "rounds").mkdir(parents=True, exist_ok=True)
    index = []
    for sid, holes in ((111, 18), (112, 9)):
        s, d, sh, clubs, types = fake_garmin(sid, holes)
        r = N.build_round(s, d, sh, N.club_names(clubs, types))
        if sid == 112:
            r["date"], r["startTime"] = "2026-05-20", "2026-05-20T18:00:00Z"
        (out / "rounds" / f"{sid}.json").write_text(json.dumps(r))
        index.append(N.index_entry(r))
    (out / "rounds.json").write_text(json.dumps(index, indent=1))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "demo":
        write_demo(Path(sys.argv[2]))
    else:
        unittest.main()

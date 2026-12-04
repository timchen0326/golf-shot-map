"""Turn Garmin's golf JSON into the small, stable shape the website reads.

Garmin's golf endpoints are undocumented, so every lookup here is defensive:
a missing field becomes None instead of crashing the whole run.

Round file shape (data/rounds/<id>.json):
{
  "id": 123, "startTime": "2026-06-01T15:04:00Z", "date": "2026-06-01",
  "course": "Mayfair Lakes", "strokes": 88, "par": 72, "toPar": 16,
  "holesCompleted": 18, "putts": 33,
  "holes": [
    {"number": 1, "par": 4, "strokes": 5, "putts": 2, "penalties": 0,
     "fairway": "LEFT", "pin": {"lat": 49.1, "lon": -123.1},
     "shots": [
       {"n": 1, "club": "Driver", "type": "TEE", "yards": 231,
        "start": {"lat": .., "lon": .., "lie": "TeeBox"},
        "end":   {"lat": .., "lon": .., "lie": "Fairway"}}
     ]}
  ]
}
"""
from __future__ import annotations

import datetime as dt
from typing import Any

YARDS_PER_METER = 1.0936133
SEMICIRCLE = 180.0 / 2**31


def parse_time(value: Any) -> dt.datetime | None:
    if not value:
        return None
    if isinstance(value, (int, float)):  # epoch millis
        return dt.datetime.fromtimestamp(value / 1000, dt.timezone.utc)
    s = str(value).replace("Z", "+00:00")
    try:
        t = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def _iso(value: Any) -> str | None:
    t = parse_time(value)
    return t.strftime("%Y-%m-%dT%H:%M:%SZ") if t else None


def _coord(v: Any) -> float | None:
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if abs(f) > 360:  # FIT-style semicircles
        f *= SEMICIRCLE
    return round(f, 7)


def point(loc: Any) -> dict | None:
    if not isinstance(loc, dict):
        return None
    lat, lon = _coord(loc.get("lat")), _coord(loc.get("lon", loc.get("lng")))
    if lat is None or lon is None or (lat == 0 and lon == 0):
        return None
    out = {"lat": lat, "lon": lon}
    if loc.get("lie"):
        out["lie"] = loc["lie"]
    return out


def summary_list(resp: Any) -> list[dict]:
    if isinstance(resp, list):
        return resp
    if isinstance(resp, dict):
        return resp.get("scorecardSummaries") or []
    return []


def _list(obj: Any, *keys: str) -> list:
    if isinstance(obj, list):
        return obj
    if isinstance(obj, dict):
        for k in keys:
            if isinstance(obj.get(k), list):
                return obj[k]
    return []


def club_names(clubs: Any, types: Any = None) -> dict:
    """{clubId: display name}. Prefers the club's own name, then its type name."""
    type_names = {}
    for t in _list(types, "clubTypes", "types"):
        if isinstance(t, dict):
            tid = t.get("value", t.get("id", t.get("clubTypeId")))
            name = t.get("name") or t.get("displayName") or t.get("shortName")
            if tid is not None and name:
                type_names[tid] = name
    out = {}
    for c in _list(clubs, "clubs"):
        if not isinstance(c, dict) or c.get("id") is None:
            continue
        name = c.get("name") or type_names.get(c.get("clubTypeId"))
        if not name and c.get("clubTypeId") is not None:
            name = f"Club type {c['clubTypeId']}"
        if name:
            out[str(c["id"])] = name
    return out


def _scorecard(detail: Any, sid: Any) -> tuple[dict, dict, dict]:
    """(scorecard, round stats, course snapshot) for scorecard sid."""
    card, stats = {}, {}
    for d in _list(detail, "scorecardDetails"):
        sc = (d or {}).get("scorecard") or {}
        if not card or str(sc.get("id")) == str(sid):
            card, stats = sc, ((d or {}).get("scorecardStats") or {}).get("round") or {}
    course = {}
    snaps = _list(detail, "courseSnapshots")
    for snap in snaps:
        if snap and card and snap.get("courseGlobalId") == card.get("courseGlobalId"):
            course = snap
            break
    if not course and snaps:
        course = snaps[0] or {}
    return card, stats, course


def _par_for(course: dict, number: int, hole: dict) -> int | None:
    if hole.get("par"):
        return hole["par"]
    pars = course.get("holePars")
    if isinstance(pars, str) and len(pars) >= number and pars[number - 1].isdigit():
        return int(pars[number - 1])
    if isinstance(pars, list) and len(pars) >= number:
        return pars[number - 1]
    return None


def build_shot(s: dict, clubs: dict, i: int) -> dict:
    club_id = s.get("clubId")
    meters = s.get("meters")
    shot = {
        "n": s.get("shotOrder") or i,
        "club": clubs.get(str(club_id)) if club_id is not None else None,
        "clubId": club_id,
        "type": s.get("shotType"),
        "yards": round(meters * YARDS_PER_METER) if isinstance(meters, (int, float)) else None,
        "start": point(s.get("startLoc")),
        "end": point(s.get("endLoc")),
    }
    return {k: v for k, v in shot.items() if v is not None}


def build_round(summary: dict, detail: Any, shot_data: Any, clubs: dict) -> dict:
    sid = summary.get("id")
    card, stats, course = _scorecard(detail, sid)

    shots_by_hole: dict[int, dict] = {}
    for h in _list(shot_data, "holeShots", "shotDetails"):
        if isinstance(h, dict) and h.get("holeNumber"):
            shots_by_hole[int(h["holeNumber"])] = h

    card_holes = {int(h["number"]): h for h in card.get("holes") or [] if h.get("number")}
    last = max([*card_holes, *shots_by_hole, 0])
    n_holes = 0 if last == 0 else 9 if last <= 9 else max(18, last)

    holes = []
    for num in range(1, n_holes + 1):
        ch = card_holes.get(num, {})
        sh = shots_by_hole.get(num, {})
        raw_shots = sorted(sh.get("shots") or [], key=lambda s: s.get("shotOrder") or 0)
        holes.append({
            "number": num,
            "par": _par_for(course, num, ch),
            "strokes": ch.get("strokes"),
            "putts": ch.get("putts"),
            "penalties": ch.get("penalties"),
            "fairway": ch.get("fairwayShotOutcome"),
            "pin": point(sh.get("pinPosition")),
            "shots": [build_shot(s, clubs, i + 1) for i, s in enumerate(raw_shots)],
        })

    played = [h for h in holes if h["strokes"]]
    strokes = card.get("strokes") or summary.get("strokes") or sum(h["strokes"] for h in played) or None
    par = sum(h["par"] for h in played if h["par"]) or None
    start = card.get("startTime") or summary.get("startTime")
    local = card.get("formattedStartTime") or summary.get("formattedStartTime") or ""

    return {
        "id": sid,
        "startTime": _iso(start),
        "date": (local or _iso(start) or "")[:10] or None,
        "course": course.get("name") or summary.get("courseName") or "Unknown course",
        "strokes": strokes,
        "par": par,
        "toPar": (strokes - par) if strokes and par else None,
        "holesCompleted": card.get("holesCompleted") or summary.get("holesCompleted") or len(played),
        "putts": stats.get("putts") or (sum(h["putts"] or 0 for h in played) or None),
        "holes": holes,
    }


def index_entry(rnd: dict) -> dict:
    keys = ("id", "startTime", "date", "course", "strokes", "par", "toPar", "holesCompleted", "putts")
    entry = {k: rnd.get(k) for k in keys}
    entry["shots"] = sum(len(h.get("shots") or []) for h in rnd.get("holes") or [])
    return entry

#!/usr/bin/env python3
"""Pull golf rounds and shot-by-shot GPS data from Garmin Connect into data/.

Writes, relative to the repo root:
  data/rounds.json          list of every round (newest first), for the round list
  data/rounds/<id>.json     one file per round: 18 holes, pin, every shot

Only rounds that aren't in data/rounds/ yet are downloaded, so reruns are cheap.
Set REFETCH_DAYS to also re-download rounds from the last N days (default 3),
which picks up shots you tagged or edited in the Garmin Golf app after the round.

Garmin auth uses saved tokens, never a password:
  1. GARMIN_TOKENS env var  - contents of garmin_tokens.json (GitHub Actions)
  2. ~/.garminconnect       - tokens saved by an interactive login (local)

Options (env vars):
  REFETCH_DAYS (3)   re-download rounds this recent
  FULL=1             re-download everything
  SAVE_RAW=1         also save Garmin's raw JSON to raw/ (gitignored), for debugging
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import time
from pathlib import Path

import normalize as N

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ROUNDS_DIR = DATA / "rounds"
RAW_DIR = ROOT / "raw"

REFETCH_DAYS = int(os.environ.get("REFETCH_DAYS") or "3")
FULL = os.environ.get("FULL", "").lower() in ("1", "true", "yes")
SAVE_RAW = os.environ.get("SAVE_RAW", "").lower() in ("1", "true", "yes")


def log(msg: str) -> None:
    print(msg, flush=True)


def garmin_login():
    from garminconnect import Garmin

    client = Garmin()
    tokens = os.environ.get("GARMIN_TOKENS")
    # login() accepts either a token-store path or the token JSON itself.
    client.login(tokens if tokens else "~/.garminconnect")
    return client


def save_raw(name: str, payload) -> None:
    if SAVE_RAW:
        RAW_DIR.mkdir(exist_ok=True)
        (RAW_DIR / name).write_text(json.dumps(payload, indent=2))


def all_summaries(client) -> list[dict]:
    out, start, page = [], 0, 100
    while True:
        resp = client.get_golf_summary(start=start, limit=page)
        batch = N.summary_list(resp)
        out.extend(batch)
        if len(batch) < page:
            return out
        start += page


def club_names(client) -> dict:
    """{clubId: "7 Iron"} from the player's bag. Empty if Garmin says no."""
    types = None
    try:
        types = client.connectapi(f"{client.garmin_golf}/club/types")
        save_raw("club_types.json", types)
    except Exception as e:  # endpoint is undocumented; names fall back to the bag
        log(f"note: club types unavailable ({e})")
    try:
        clubs = client.get_golf_club_stats()
        save_raw("clubs.json", clubs)
    except Exception as e:
        log(f"note: club list unavailable ({e}); shots will show club ids")
        return {}
    return N.club_names(clubs, types)


def needs_fetch(summary: dict, existing: set[str]) -> bool:
    sid = str(summary.get("id"))
    if FULL or sid not in existing:
        return True
    start = N.parse_time(summary.get("startTime"))
    if start is None:
        return False
    return start > dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=REFETCH_DAYS)


def main() -> int:
    ROUNDS_DIR.mkdir(parents=True, exist_ok=True)
    client = garmin_login()

    summaries = all_summaries(client)
    log(f"{len(summaries)} scorecards on Garmin")
    save_raw("summary.json", summaries)

    clubs = club_names(client)
    existing = {p.stem for p in ROUNDS_DIR.glob("*.json")}
    todo = [s for s in summaries if needs_fetch(s, existing)]
    log(f"{len(todo)} to download")

    failures = 0
    for s in todo:
        sid = s.get("id")
        try:
            detail = client.get_golf_scorecard(sid)
            shots = client.get_golf_shot_data(sid)
        except Exception as e:
            failures += 1
            log(f"  {sid}: FAILED ({e})")
            continue
        save_raw(f"{sid}_detail.json", detail)
        save_raw(f"{sid}_shots.json", shots)
        rnd = N.build_round(s, detail, shots, clubs)
        (ROUNDS_DIR / f"{sid}.json").write_text(json.dumps(rnd, separators=(",", ":")))
        n_shots = sum(len(h["shots"]) for h in rnd["holes"])
        log(f"  {sid}: {rnd['date']} {rnd['course']} - {rnd['strokes']} strokes, {n_shots} shots")
        time.sleep(0.5)  # be polite

    # Rebuild the index from every round file on disk.
    index = []
    for p in ROUNDS_DIR.glob("*.json"):
        index.append(N.index_entry(json.loads(p.read_text())))
    index.sort(key=lambda r: r.get("startTime") or "", reverse=True)
    (DATA / "rounds.json").write_text(json.dumps(index, indent=1))
    log(f"index: {len(index)} rounds")

    if failures and failures == len(todo):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

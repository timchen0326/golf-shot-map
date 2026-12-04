# ⛳ Golf Shot Map

Every golf round I play on my Garmin, hole by hole, with every shot drawn on a satellite map.

**Live site:** https://timchen0326.github.io/golf-shot-map/

- **Rounds list:** date, course, score, putts. Filter by course or date.
- **Round view:** an 18-hole scorecard (birdies in red, bogeys in blue). Pick a hole to see each shot
  as a numbered line from where you hit it to where it landed, colored by club, with the pin.
  Hover or click a shot in the list to highlight it. Use ← → to change holes.
  **All holes** shows the whole round at once.

## How it works

```
Garmin Connect ──(GitHub Action, daily)──> fetch/fetch_rounds.py ──> data/*.json ──> GitHub Pages
```

`fetch/fetch_rounds.py` logs in with saved Garmin tokens through the
[`garminconnect`](https://github.com/cyberjunky/python-garminconnect) library and calls Garmin
Connect's golf endpoints (scorecard summary, scorecard detail, shots per hole, club list).
`fetch/normalize.py` turns that into one small JSON file per round. The site is plain
HTML, JS and [Leaflet](https://leafletjs.com) on Esri satellite imagery, with no build step.

Only new rounds are downloaded, plus anything from the last 3 days (so shot edits you make in
the Garmin Golf app after a round get picked up).

> These golf endpoints are the ones the Garmin Connect website uses. They aren't an official
> public API, so Garmin can change them without notice. If shots stop appearing, run the fetch
> locally with `SAVE_RAW=1` and compare `raw/*.json` with `fetch/normalize.py`.

## Setup

### 1. Garmin tokens secret

The fetch logs in with saved tokens, never with your password. If you already have tokens in
`~/.garminconnect` (from the garmin-apps BasketballFix setup), reuse them:

```bash
gh secret set GARMIN_TOKENS -R timchen0326/golf-shot-map < ~/.garminconnect/garmin_tokens.json
```

No tokens yet, or they've expired? Log in once locally. This asks for an MFA code only if your
account has one:

```bash
pip install garminconnect curl_cffi
python -c 'import getpass; from garminconnect import Garmin; Garmin(input("Email: "), getpass.getpass(), prompt_mfa=lambda: input("MFA code: ")).login("~/.garminconnect")'
```

Then run the `gh secret set` line again.

### 2. Turn on Pages

Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.

### 3. First run

**Actions → Fetch rounds and deploy → Run workflow.** After that it runs daily on its own.
To re-download every round (for example after changing `normalize.py`), tick
**Re-download every round**.

## Run locally

```bash
cd fetch
pip install -r requirements.txt
python fetch_rounds.py           # uses ~/.garminconnect tokens; writes ../data
cd .. && python -m http.server   # open http://localhost:8000
```

Want to see the site without Garmin data? Generate demo rounds:
`cd fetch && python test_normalize.py demo ../data`. Don't commit them.

| Env var | Default | |
|---|---|---|
| `REFETCH_DAYS` | `3` | Re-download rounds this recent (can also be a repo **variable**) |
| `FULL` | unset | `1` re-downloads everything |
| `SAVE_RAW` | unset | `1` also writes Garmin's raw JSON to `raw/` (gitignored) |

## Notes

- Shots only have GPS if your watch tracked them, or you added or moved them in the Garmin Golf app.
  Holes without GPS still show their score.
- Club names come from your Garmin bag. Untagged shots appear gray as "Club not tagged".
- The repo is public, so the round data is too: courses, dates, scores and shot positions.

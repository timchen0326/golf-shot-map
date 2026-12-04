# ⛳ Golf Shot Map

Every golf round I play on my Garmin, hole by hole, with every shot drawn on a satellite map.

**Live site:** https://timchen0326.github.io/golf-shot-map/

- **Rounds list:** each card shows a spinning 3D model of that course's signature hole: real
  elevation ([AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), exaggerated on flat
  courses) with Esri satellite imagery on top, plus your shots from that round as glowing arcs.
  Stats along the top. Filter by course or date.
- **Clubs:** a bag-gapping chart (median, middle half and typical range per club, with notes on
  overlapping clubs and big gaps), then a page per club: distance histogram, misses relative to
  the pin with greens-hit % and average proximity, fairway left/hit/right for tee clubs, where the
  ball finished, distance trend by round, and a table of every shot linking back to the map.
  Distance stats use full swings only (no chips, recoveries, bunker shots or partials under 40% of
  the club's median).
- **Round view:** an 18-hole scorecard (birdies in red, bogeys in blue). Pick a hole to see each shot
  as a numbered line from where you hit it to where it landed, colored by club, with the pin.
  Hover or click a shot in the list to highlight it. Use ← → to change holes.
  **All holes** shows the whole round at once.

## How it works

```
watch ─> Garmin Connect ─> Strava ──webhook──> relay (Cloudflare Worker, garmin-apps/BasketballFix/relay)
                                                  │ repository_dispatch
                                                  ▼
                          GitHub Action: fetch/fetch_rounds.py ─> data/*.json ─> GitHub Pages
```

The site updates only when you finish a round. Every new Strava activity pings this repo, and
the Action checks Garmin for a new scorecard. If there isn't one (say it was a run), it stops
without committing or deploying.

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

**Quick way:** run the one-time setup script in Terminal. It does the Garmin login, sets the
secret, updates and redeploys the Strava relay, and starts the first import:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/timchen0326/golf-shot-map/main/setup/setup.sh)
```

Then give the relay's fine-grained GitHub token access to this repo too: GitHub → Settings →
Developer settings → Fine-grained tokens → (the relay token) → Repository access → add
`golf-shot-map`, with Contents: read and write.

The manual steps below do the same thing.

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

### 3. Strava relay

The relay in `garmin-apps/BasketballFix/relay` sends each new Strava activity to GitHub. Apply
`setup/relay-forward-golf.patch` to it, then set
`GITHUB_REPOS=timchen0326/garmin-apps,timchen0326/golf-shot-map` with
`npx wrangler secret put GITHUB_REPOS` and run `npx wrangler deploy`. The relay's GitHub token
needs Contents: read and write on this repo.

### 4. First run

**Actions → Fetch rounds and deploy → Run workflow.** After that it runs whenever a new activity reaches Strava.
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

## Signature holes

Set the hole each course's 3D preview uses in `data/signature-holes.json`. Use the course name as
Garmin spells it (a unique part of it is enough). Courses not listed fall back to their longest hole,
and the card's label says which it is ("Signature" or "Longest").

```json
{ "Furry Creek": 14, "Redwoods": 10, "Mayfair Lakes": 18 }
```

## Notes

- Shots only have GPS if your watch tracked them, or you added or moved them in the Garmin Golf app.
  Holes without GPS still show their score.
- Club names come from your Garmin bag. Untagged shots appear gray as "Club not tagged".
- The repo is public, so the round data is too: courses, dates, scores and shot positions.

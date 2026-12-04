#!/usr/bin/env bash
# One-time setup so the shot map updates by itself after every round.
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/timchen0326/golf-shot-map/main/setup/setup.sh)
#
# 1. Logs in to Garmin once (you type your password; it only goes to Garmin)
#    and saves fresh tokens to ~/.garminconnect.
# 2. Stores those tokens as the GARMIN_TOKENS secret of golf-shot-map.
# 3. Updates the Strava webhook relay (garmin-apps/BasketballFix/relay) so every
#    new Strava activity also pings golf-shot-map, and redeploys it.
# 4. Runs the golf-shot-map workflow once to import every round.
#
# Needs: gh (logged in), node/npx (wrangler logged in to Cloudflare). Installs uv if missing.
set -euo pipefail

GOLF_REPO="timchen0326/golf-shot-map"
APPS_REPO="timchen0326/garmin-apps"
PATCH_URL="https://raw.githubusercontent.com/$GOLF_REPO/main/setup/relay-forward-golf.patch"

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mxx %s\033[0m\n' "$*"; exit 1; }

command -v gh >/dev/null || die "gh not found: brew install gh && gh auth login"
command -v npx >/dev/null || die "npx not found: install Node.js (brew install node)"
gh auth status >/dev/null 2>&1 || die "gh isn't logged in: run gh auth login"

say "1/4 Garmin login"
# garminconnect needs Python 3.12+, newer than macOS's built-in python3, so run
# the login with uv in its own throwaway Python (nothing system-wide changes).
if ! command -v uv >/dev/null; then
  if command -v brew >/dev/null; then
    echo "Installing uv (Python runner) with Homebrew..."
    brew install -q uv
  else
    echo "Installing uv (Python runner) from astral.sh..."
    curl -LsSf https://astral.sh/uv/install.sh | sh
    export PATH="$HOME/.local/bin:$PATH"
  fi
fi
LOGIN_PY="$(mktemp -t garmin_login).py"
cat > "$LOGIN_PY" <<'PY'
import getpass
from garminconnect import Garmin
Garmin(input("Garmin email: "), getpass.getpass("Garmin password: "),
       prompt_mfa=lambda: input("MFA code: ")).login("~/.garminconnect")
print("Saved tokens to ~/.garminconnect")
PY
# </dev/tty so the prompts read your keyboard even when this script is piped in.
uv run -q --python 3.12 --with "garminconnect>=0.3.21" --with curl_cffi python "$LOGIN_PY" < /dev/tty
rm -f "$LOGIN_PY"
TOKENS="$HOME/.garminconnect/garmin_tokens.json"
[ -s "$TOKENS" ] || die "Login finished but $TOKENS is missing"

say "2/4 GARMIN_TOKENS secret on $GOLF_REPO"
gh secret set GARMIN_TOKENS -R "$GOLF_REPO" < "$TOKENS"

say "3/4 Strava relay: also notify $GOLF_REPO"
WORK="$(mktemp -d)"
gh repo clone "$APPS_REPO" "$WORK/garmin-apps" -- --depth 1 -q
cd "$WORK/garmin-apps"
if grep -q GITHUB_REPOS BasketballFix/relay/worker.js; then
  echo "Relay already supports several repos."
else
  curl -fsSL "$PATCH_URL" | git apply
  git add BasketballFix/relay
  git commit -qm "Relay: forward Strava events to several repos (adds golf-shot-map)"
  git push -q
  echo "Committed the relay change to $APPS_REPO."
fi
cd BasketballFix/relay
printf '%s' "$APPS_REPO,$GOLF_REPO" | npx --yes wrangler secret put GITHUB_REPOS
npx --yes wrangler deploy

say "4/4 First import"
gh workflow run update.yml -R "$GOLF_REPO"
rm -rf "$WORK"

cat <<EOF

Done. One thing left, in the browser:
  GitHub > Settings > Developer settings > Fine-grained tokens > the token the
  relay uses (Contents: read and write on garmin-apps) > Repository access >
  add golf-shot-map > Update.  https://github.com/settings/personal-access-tokens

Watch the import: https://github.com/$GOLF_REPO/actions
Site:             https://timchen0326.github.io/golf-shot-map/
EOF

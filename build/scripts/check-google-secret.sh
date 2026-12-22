#!/usr/bin/env bash
# Asks Google whether $SECRET belongs to the client id in main/offsite.ts, by
# trading in a made-up code: "invalid_grant" means only the code was wrong.
set -euo pipefail

if [ -z "${SECRET:-}" ]; then
  echo "::warning::LEDRA_GOOGLE_CLIENT_SECRET is not set: this build has no Google Drive button"
  exit 0
fi

id=$(grep -oE '[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com' main/offsite.ts | head -1)
answer=$(printf '%s' "$SECRET" | curl -sS --retry 3 https://oauth2.googleapis.com/token \
  -d grant_type=authorization_code -d code=check \
  -d redirect_uri=http://127.0.0.1 -d "client_id=$id" \
  --data-urlencode client_secret@-)

case "$answer" in
  *invalid_grant*) echo "Google accepts the secret" ;;
  *)
    echo "::error::Google refused LEDRA_GOOGLE_CLIENT_SECRET: $(jq -r '.error // "no answer"' <<<"$answer")"
    exit 1
    ;;
esac

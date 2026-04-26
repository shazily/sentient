#!/bin/sh
# One-time RSS workflow import + activate before n8n serves traffic (marker in N8N_USER_FOLDER).
MARKER="${N8N_USER_FOLDER:-/home/node/.n8n}/.sentient_rss_bootstrapped"
WF_JSON="/files/workflows/rss-ingest.json"

if [ -f "$MARKER" ]; then
  exec /docker-entrypoint.sh "$@"
fi

if [ ! -f "$WF_JSON" ]; then
  echo "[sentient-n8n] No workflow file at $WF_JSON — skipping import."
  touch "$MARKER" 2>/dev/null || true
  exec /docker-entrypoint.sh "$@"
fi

_have_wf() {
  n8n list:workflow 2>/dev/null | grep -qiF "SENTIENT MVP"
}

if _have_wf; then
  echo "[sentient-n8n] RSS workflow already in DB."
else
  echo "[sentient-n8n] Importing bundled RSS workflow..."
  n8n import:workflow --input="$WF_JSON" || echo "[sentient-n8n] import:workflow failed — will retry next boot."
fi

LINE=$(n8n list:workflow 2>/dev/null | grep -FiF "SENTIENT MVP" | head -1 || true)
if [ -n "$LINE" ]; then
  ID=$(printf '%s' "$LINE" | awk -F'|' '{gsub(/^[ \t]+|[ \t]+$/,"",$1); print $1}')
  if [ -n "$ID" ]; then
    echo "[sentient-n8n] Activating workflow id=$ID"
    n8n update:workflow --id="$ID" --active=true || true
  fi
  touch "$MARKER" || true
else
  echo "[sentient-n8n] Workflow not found after import (check list:workflow output / permissions)."
fi

exec /docker-entrypoint.sh "$@"

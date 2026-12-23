#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -x "$SCRIPT_DIR/bin/stacks-desktop" && -x "$SCRIPT_DIR/bin/book-reader" ]]; then
  # Installed layout created by desktop/install.sh.
  DESKTOP_BIN="${STACKS_DESKTOP_BIN:-$SCRIPT_DIR/bin/stacks-desktop}"
  BACKEND_BIN="${STACKS_BACKEND_BIN:-$SCRIPT_DIR/bin/book-reader}"
  FRONTEND_DIST="${BOOK_READER_FRONTEND_DIST:-$SCRIPT_DIR/frontend/dist}"
  SCREENSHOTS_DIR="${BOOK_READER_SCREENSHOTS_DIR:-$SCRIPT_DIR/screenshots}"
else
  ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
  DESKTOP_BIN="${STACKS_DESKTOP_BIN:-$ROOT/desktop/target/release/stacks-desktop}"
  BACKEND_BIN="${STACKS_BACKEND_BIN:-$ROOT/backend/target/release/book-reader}"
  FRONTEND_DIST="${BOOK_READER_FRONTEND_DIST:-$ROOT/frontend/dist}"
  SCREENSHOTS_DIR="${BOOK_READER_SCREENSHOTS_DIR:-$ROOT/screenshots}"
fi

BASE_URL="${BOOK_READER_URL:-http://127.0.0.1:${BOOK_READER_PORT:-7766}/}"
ORIGIN="$(printf '%s' "$BASE_URL" | sed -E 's#^(https?://[^/]+).*#\1#')"
HEALTH_URL="$ORIGIN/api/health"

health_ok() {
  curl -fsS --max-time 1 "$HEALTH_URL" >/dev/null 2>&1
}

if health_ok; then
  exec "$DESKTOP_BIN"
fi

if [[ "$ORIGIN" =~ ^http://(127\.0\.0\.1|localhost)(:([0-9]+))?$ ]]; then
  DAEMON_PORT="${BASH_REMATCH[3]:-80}"
  HEALTH_URL="http://127.0.0.1:${DAEMON_PORT}/api/health"
else
  echo "Stacks desktop: backend at $ORIGIN is not reachable." >&2
  echo "Start the daemon manually or use a loopback URL like http://127.0.0.1:7766/ so desktop-run can start it." >&2
  exit 1
fi

if [[ ! -x "$BACKEND_BIN" ]]; then
  echo "Stacks desktop: backend not found at $BACKEND_BIN; run 'just backend-release' or reinstall." >&2
  exit 1
fi

LOG_FILE="${TMPDIR:-/tmp}/stacks-backend-${DAEMON_PORT}.log"
BOOK_READER_PORT="$DAEMON_PORT" \
  BOOK_READER_FRONTEND_DIST="$FRONTEND_DIST" \
  BOOK_READER_SCREENSHOTS_DIR="$SCREENSHOTS_DIR" \
  "$BACKEND_BIN" >"$LOG_FILE" 2>&1 &
BACKEND_PID=$!

cleanup() {
  if kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill "$BACKEND_PID" 2>/dev/null || true
    wait "$BACKEND_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 60); do
  if health_ok; then
    break
  fi
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "Stacks desktop: backend exited while starting. Log:" >&2
    tail -n 20 "$LOG_FILE" >&2 || true
    exit 1
  fi
  sleep 0.15
done

if ! health_ok; then
  echo "Stacks desktop: backend did not become ready at $HEALTH_URL. Log:" >&2
  tail -n 20 "$LOG_FILE" >&2 || true
  exit 1
fi

echo "Stacks desktop: started backend for $ORIGIN (log: $LOG_FILE)" >&2
"$DESKTOP_BIN"

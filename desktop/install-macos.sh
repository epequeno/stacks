#!/usr/bin/env bash
# Install Stacks as a macOS app bundle (Dock icon, app menu, windowed shell).
# Usage: desktop/install-macos.sh [--uninstall]
# Requires built artifacts: backend/target/release/book-reader,
# desktop/target/release/stacks-desktop and frontend/dist.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -n "${STACKS_APP_BUNDLE:-}" ]]; then
  APP="$STACKS_APP_BUNDLE"
elif [[ -w /Applications ]]; then
  APP="/Applications/Stacks.app"
else
  APP="$HOME/Applications/Stacks.app"
fi
APP_ID="local.stacks.book-reader"
VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT/desktop/tauri.conf.json" | head -n 1)"
BACKEND_BIN="$ROOT/backend/target/release/book-reader"
DESKTOP_BIN="$ROOT/desktop/target/release/stacks-desktop"
FRONTEND_DIST="$ROOT/frontend/dist"

HOOKS_DIR="$(git -C "$ROOT" rev-parse --path-format=absolute --git-path hooks 2>/dev/null || true)"
HOOK_NAMES=(post-merge post-rewrite)

install_hooks() {
  if [[ -z "$HOOKS_DIR" || ! -d "$HOOKS_DIR" ]]; then
    return 0
  fi
  local name
  for name in "${HOOK_NAMES[@]}"; do
    if [[ -e "$HOOKS_DIR/$name" && ! -L "$HOOKS_DIR/$name" ]]; then
      echo "install-macos.sh: keeping existing $HOOKS_DIR/$name (not a Stacks hook)" >&2
      continue
    fi
    ln -sfn "../../desktop/git-hooks/$name" "$HOOKS_DIR/$name"
  done
}

remove_hooks() {
  if [[ -z "$HOOKS_DIR" || ! -d "$HOOKS_DIR" ]]; then
    return 0
  fi
  local name
  for name in "${HOOK_NAMES[@]}"; do
    if [[ -L "$HOOKS_DIR/$name" && "$(readlink "$HOOKS_DIR/$name")" == "../../desktop/git-hooks/$name" ]]; then
      rm -f "$HOOKS_DIR/$name"
    fi
  done
}

if [[ "${1:-}" == "--install-hooks" ]]; then
  install_hooks
  echo "Installed git hooks ($HOOKS_DIR): post-merge, post-rewrite rebuild the app when pulls touch app sources"
  exit 0
fi

if [[ "${1:-}" == "--uninstall" ]]; then
  remove_hooks
  if [[ -n "$APP" && "$APP" != "/" ]]; then
    rm -rf "$APP"
  fi
  echo "Removed $APP and its git hooks (library data under ~/.local/share/book-reader and ~/.cache/book-reader kept)"
  exit 0
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "install-macos.sh: macOS only; use desktop/install.sh on Linux" >&2
  exit 1
fi
for required in "$BACKEND_BIN" "$DESKTOP_BIN" "$FRONTEND_DIST/index.html"; do
  if [[ ! -e "$required" ]]; then
    echo "install-macos.sh: missing $required; run 'just backend-release' and 'just desktop-build' first" >&2
    exit 1
  fi
done
if [[ -z "$VERSION" ]]; then
  echo "install-macos.sh: could not read version from desktop/tauri.conf.json" >&2
  exit 1
fi

find_chrome() {
  if [[ -n "${CHROME_BIN:-}" && -x "${CHROME_BIN}" ]]; then
    printf '%s\n' "$CHROME_BIN"
    return 0
  fi
  local candidate
  for candidate in \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  for candidate in google-chrome chromium chromium-browser; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    fi
  done
  return 1
}

# Render the app icon (1024px master) and pack an .icns with the built-in tooling.
build_icns() {
  local out="$1"
  local tmp
  tmp="$(mktemp -d)"
  local master="$tmp/master.png"
  local chrome
  if chrome="$(find_chrome)"; then
    "$chrome" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
      --force-device-scale-factor=1 --window-size=1024,1024 \
      --screenshot="$master" "file://$ROOT/desktop/icons/stacks.svg" >/dev/null 2>&1 || true
  fi
  if [[ ! -s "$master" ]]; then
    # Fall back to the checked-in 512px PNG upscaled.
    sips -z 1024 1024 "$ROOT/desktop/icons/icon.png" --out "$master" >/dev/null
  fi
  local iconset="$tmp/Stacks.iconset"
  mkdir -p "$iconset"
  local spec size name
  for spec in "16 icon_16x16.png" "32 icon_16x16@2x.png" "32 icon_32x32.png" \
    "64 icon_32x32@2x.png" "128 icon_128x128.png" "256 icon_128x128@2x.png" \
    "256 icon_256x256.png" "512 icon_256x256@2x.png" "512 icon_512x512.png" \
    "1024 icon_512x512@2x.png"; do
    size="${spec%% *}"
    name="${spec#* }"
    sips -z "$size" "$size" "$master" --out "$iconset/$name" >/dev/null
  done
  iconutil -c icns "$iconset" -o "$out"
  rm -rf "$tmp"
}

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
BUNDLE="$STAGE/Stacks.app"
mkdir -p "$BUNDLE/Contents/MacOS" "$BUNDLE/Contents/Resources/frontend"

cp "$DESKTOP_BIN" "$BUNDLE/Contents/MacOS/stacks-desktop"
cp "$BACKEND_BIN" "$BUNDLE/Contents/MacOS/book-reader"
cp -R "$FRONTEND_DIST" "$BUNDLE/Contents/Resources/frontend/dist"
build_icns "$BUNDLE/Contents/Resources/Stacks.icns"

cat > "$BUNDLE/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Stacks</string>
  <key>CFBundleExecutable</key>
  <string>Stacks</string>
  <key>CFBundleIconFile</key>
  <string>Stacks.icns</string>
  <key>CFBundleIdentifier</key>
  <string>$APP_ID</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Stacks</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>$VERSION</string>
  <key>CFBundleVersion</key>
  <string>$VERSION</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
</dict>
</plist>
PLIST

# Launcher: sources ~/.config/stacks/env, starts the daemon when needed, runs the
# Tauri window in the foreground and stops a daemon it started on exit.
cat > "$BUNDLE/Contents/MacOS/Stacks" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail
# Finder-launched apps get a minimal PATH; add Homebrew so poppler is found.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
CONTENTS="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP_BIN="$CONTENTS/MacOS/stacks-desktop"
BACKEND_BIN="$CONTENTS/MacOS/book-reader"
FRONTEND_DIST="$CONTENTS/Resources/frontend/dist"
ENV_FILE="${STACKS_ENV_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/stacks/env}"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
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

if [[ ! "$ORIGIN" =~ ^http://(127\.0\.0\.1|localhost)(:([0-9]+))?$ ]]; then
  echo "Stacks: backend at $ORIGIN is not reachable." >&2
  exit 1
fi
DAEMON_PORT="${BASH_REMATCH[3]:-80}"
LOG_FILE="${TMPDIR:-/tmp}/stacks-backend-${DAEMON_PORT}.log"
BOOK_READER_PORT="$DAEMON_PORT" \
  BOOK_READER_FRONTEND_DIST="$FRONTEND_DIST" \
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
    echo "Stacks: backend exited while starting. Log:" >&2
    tail -n 20 "$LOG_FILE" >&2 || true
    exit 1
  fi
  sleep 0.15
done
if ! health_ok; then
  echo "Stacks: backend did not become ready at $HEALTH_URL. Log:" >&2
  tail -n 20 "$LOG_FILE" >&2 || true
  exit 1
fi
echo "Stacks: started backend for $ORIGIN (log: $LOG_FILE)" >&2
"$DESKTOP_BIN"
LAUNCHER
chmod +x "$BUNDLE/Contents/MacOS/Stacks"

# Ad-hoc sign so Gatekeeper allows the locally built bundle to launch.
codesign --force --deep --sign - "$BUNDLE" >/dev/null

# Stop a running copy so the replaced bundle is what opens next, then reopen it.
WAS_RUNNING=0
if pgrep -f "$APP/Contents/MacOS/stacks-desktop" >/dev/null 2>&1; then
  WAS_RUNNING=1
  osascript -e 'tell application "Stacks" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 50); do
    pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1 || break
    sleep 0.1
  done
  if pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1; then
    pkill -f "$APP/Contents/MacOS/" 2>/dev/null || true
    sleep 0.5
  fi
fi

mkdir -p "$(dirname "$APP")"
rm -rf "$APP"
cp -R "$BUNDLE" "$APP"
install_hooks
echo "Installed $APP"
if [[ "$WAS_RUNNING" == 1 ]]; then
  open "$APP"
  echo "Reopened the running Stacks app with the new build."
fi
echo "Launch it from /Applications (or Spotlight); data stays in ~/.local/share/book-reader."
echo "Git hooks installed: pulls that change app sources rebuild and reinstall automatically."

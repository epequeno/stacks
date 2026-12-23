#!/usr/bin/env bash
# Render desktop/icons/stacks.svg into hicolor app icons using headless Chrome.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SVG="$DIR/stacks.svg"
APP_ID="local.stacks.book-reader"
SIZES=(16 24 32 48 64 128 256 512)

CHROME_BIN="${CHROME_BIN:-}"
if [[ -z "$CHROME_BIN" ]]; then
  for candidate in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "$candidate" >/dev/null 2>&1; then
      CHROME_BIN="$(command -v "$candidate")"
      break
    fi
  done
fi
if [[ -z "$CHROME_BIN" ]]; then
  echo "render.sh: no Chrome/Chromium found; set CHROME_BIN" >&2
  exit 1
fi

if ! python3 -c "import PIL" >/dev/null 2>&1; then
  echo "render.sh: Python Pillow is required to write RGBA PNGs" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

for size in "${SIZES[@]}"; do
  out_dir="$DIR/hicolor/${size}x${size}/apps"
  mkdir -p "$out_dir"
  png="$tmp/$size.png"
  "$CHROME_BIN" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=1 --window-size="$size,$size" \
    --screenshot="$png" "file://$SVG" >/dev/null 2>&1
  # Tauri and some icon consumers require an alpha channel.
  python3 - "$png" <<'PY'
import sys
from PIL import Image
path = sys.argv[1]
Image.open(path).convert("RGBA").save(path)
PY
  mv "$png" "$out_dir/$APP_ID.png"
done

cp "$DIR/hicolor/512x512/apps/$APP_ID.png" "$DIR/icon.png"
echo "Rendered ${#SIZES[@]} icon sizes into $DIR/hicolor"

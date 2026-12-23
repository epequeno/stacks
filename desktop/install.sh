#!/usr/bin/env bash
# Install Stacks for the current user: binaries, launcher, desktop entry and icons.
# Usage: desktop/install.sh [--uninstall]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
PREFIX="${STACKS_INSTALL_DIR:-$DATA_HOME/stacks}"
APPS_DIR="$DATA_HOME/applications"
ICON_ROOT="$DATA_HOME/icons/hicolor"
APP_ID="local.stacks.book-reader"
DESKTOP_FILE="$APPS_DIR/$APP_ID.desktop"
ICON_SIZES=(16 24 32 48 64 128 256 512)

refresh_caches() {
  if [[ -d "$APPS_DIR" ]] && command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
  fi
  if [[ -d "$ICON_ROOT" ]] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache --force --ignore-theme-index "$ICON_ROOT" >/dev/null 2>&1 || true
  fi
}

remove_icons() {
  local size dir
  for size in "${ICON_SIZES[@]}"; do
    dir="$ICON_ROOT/${size}x${size}/apps"
    rm -f "$dir/$APP_ID.png"
    rmdir --ignore-fail-on-non-empty "$dir" 2>/dev/null || true
  done
  rm -f "$ICON_ROOT/scalable/apps/$APP_ID.svg"
}

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$DESKTOP_FILE"
  remove_icons
  if [[ -n "$PREFIX" && "$PREFIX" != "/" ]]; then
    rm -rf "$PREFIX"
  fi
  refresh_caches
  echo "Removed Stacks desktop install from $PREFIX"
  echo "Library data and cache are untouched (~/.local/share/book-reader, ~/.cache/book-reader)."
  exit 0
fi

if [[ $# -gt 0 ]]; then
  echo "usage: desktop/install.sh [--uninstall]" >&2
  exit 2
fi

BACKEND_BIN="$ROOT/backend/target/release/book-reader"
DESKTOP_BIN="$ROOT/desktop/target/release/stacks-desktop"
FRONTEND_DIST="$ROOT/frontend/dist"
for path in "$BACKEND_BIN" "$DESKTOP_BIN" "$FRONTEND_DIST/index.html"; do
  if [[ ! -e "$path" ]]; then
    echo "install.sh: missing $path; run 'just install-desktop'" >&2
    exit 1
  fi
done

install -d "$PREFIX/bin" "$PREFIX/frontend" "$APPS_DIR"
install -m 0755 "$BACKEND_BIN" "$PREFIX/bin/book-reader"
install -m 0755 "$DESKTOP_BIN" "$PREFIX/bin/stacks-desktop"
install -m 0755 "$ROOT/desktop/run.sh" "$PREFIX/run.sh"
rm -rf "$PREFIX/frontend/dist"
cp -R "$FRONTEND_DIST" "$PREFIX/frontend/dist"

install -d "$ICON_ROOT/scalable/apps"
install -m 0644 "$ROOT/desktop/icons/stacks.svg" \
  "$ICON_ROOT/scalable/apps/$APP_ID.svg"
for size in "${ICON_SIZES[@]}"; do
  src="$ROOT/desktop/icons/hicolor/${size}x${size}/apps/$APP_ID.png"
  dst_dir="$ICON_ROOT/${size}x${size}/apps"
  if [[ ! -f "$src" ]]; then
    echo "install.sh: missing $src; run 'just desktop-icons'" >&2
    exit 1
  fi
  install -d "$dst_dir"
  install -m 0644 "$src" "$dst_dir/$APP_ID.png"
done

template="$(cat "$ROOT/desktop/local.stacks.book-reader.desktop.in")"
desktop_entry="${template//@RUN_SH@/$PREFIX/run.sh}"
printf '%s\n' "$desktop_entry" >"$DESKTOP_FILE"
chmod 0644 "$DESKTOP_FILE"

refresh_caches
echo "Installed Stacks to $PREFIX"
echo "Desktop entry: $DESKTOP_FILE"

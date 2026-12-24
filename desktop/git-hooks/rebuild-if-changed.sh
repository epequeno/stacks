#!/usr/bin/env bash
# Rebuild and reinstall the macOS app bundle when a pull changed app sources.
# Invoked from the post-merge / post-rewrite hooks installed by
# desktop/install-macos.sh.
set -euo pipefail
[[ "$(uname -s)" == "Darwin" ]] || exit 0
root="$(git rev-parse --show-toplevel)"
cd "$root"
prev="$(git rev-parse -q --verify ORIG_HEAD 2>/dev/null || true)"
[[ -n "$prev" ]] || exit 0
if git diff --quiet "$prev" HEAD -- backend frontend desktop justfile 2>/dev/null; then
  exit 0
fi
echo "Stacks: app sources changed; rebuilding and reinstalling ~/Applications/Stacks.app" >&2
if ! command -v just >/dev/null 2>&1; then
  echo "Stacks: 'just' not found; run 'just install-desktop-macos' manually" >&2
  exit 0
fi
just install-desktop-macos

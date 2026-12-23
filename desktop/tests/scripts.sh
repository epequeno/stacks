#!/usr/bin/env bash
# Isolated tests for desktop/run.sh and desktop/install.sh.
# Never touches real user directories or the real books folder.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP"
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_eq() {
  local expected="$1" actual="$2" msg="$3"
  if [[ "$expected" != "$actual" ]]; then
    fail "$msg (expected '$expected', got '$actual')"
  fi
}

assert_file() {
  local path="$1" msg="$2"
  [[ -e "$path" ]] || fail "$msg (missing $path)"
}

assert_not_file() {
  local path="$1" msg="$2"
  [[ ! -e "$path" ]] || fail "$msg (unexpected $path)"
}

# --- Test 1: run.sh sources env file, starts loopback backend, runs desktop, cleans up ---
test_run_sh_env_and_lifecycle() {
  local cfg="$TMP/config"
  local bin_dir="$TMP/fake-bin"
  local backend_env_log="$TMP/backend.env"
  local desktop_ran="$TMP/desktop.ran"
  local backend_pid_file="$TMP/backend.pid"
  mkdir -p "$cfg/stacks" "$bin_dir" "$TMP/dist"

  # Pick an ephemeral free localhost port.
  local port
  port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')"

  cat >"$cfg/stacks/env" <<'EOF'
BOOK_READER_OPENROUTER_API_KEY="sk-test-env-key"
BOOK_READER_BOOKS_DIR="/tmp/stacks-custom-books"
EOF

  cat >"$bin_dir/fake-backend" <<EOF
#!/usr/bin/env python3
import http.server, os, signal, sys

with open("$backend_pid_file", "w") as f:
    f.write(str(os.getpid()))
with open("$backend_env_log", "w") as f:
    for k in ("BOOK_READER_OPENROUTER_API_KEY", "BOOK_READER_BOOKS_DIR", "BOOK_READER_PORT", "BOOK_READER_FRONTEND_DIST"):
        f.write(f"{k}={os.environ.get(k, '')}\n")

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/api/health":
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"ok":true}')
        else:
            self.send_response(404)
            self.end_headers()
    def log_message(self, *args):
        pass

server = http.server.HTTPServer(("127.0.0.1", int(os.environ["BOOK_READER_PORT"])), Handler)
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
server.serve_forever()
EOF
  chmod +x "$bin_dir/fake-backend"

  cat >"$bin_dir/fake-desktop" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\${BOOK_READER_OPENROUTER_API_KEY:-}" >"$desktop_ran"
exit 0
EOF
  chmod +x "$bin_dir/fake-desktop"

  XDG_CONFIG_HOME="$cfg" \
  BOOK_READER_PORT="$port" \
  BOOK_READER_FRONTEND_DIST="$TMP/dist" \
  STACKS_BACKEND_BIN="$bin_dir/fake-backend" \
  STACKS_DESKTOP_BIN="$bin_dir/fake-desktop" \
    bash "$ROOT/desktop/run.sh" >/dev/null 2>&1

  assert_file "$backend_env_log" "fake backend should have started"
  assert_file "$desktop_ran" "fake desktop should have run"
  grep -q '^BOOK_READER_OPENROUTER_API_KEY=sk-test-env-key$' "$backend_env_log" \
    || fail "backend did not receive OpenRouter key from env file"
  grep -q '^BOOK_READER_BOOKS_DIR=/tmp/stacks-custom-books$' "$backend_env_log" \
    || fail "backend did not receive books dir from env file"
  grep -q "^BOOK_READER_PORT=$port\$" "$backend_env_log" \
    || fail "backend did not receive port"

  # Backend must be stopped by run.sh EXIT trap once desktop exits.
  local bpid
  bpid="$(cat "$backend_pid_file")"
  if kill -0 "$bpid" 2>/dev/null; then
    kill "$bpid" 2>/dev/null || true
    fail "run.sh left backend process $bpid running after desktop exited"
  fi

  # Non-loopback unreachable URL must exit non-zero cleanly.
  if XDG_CONFIG_HOME="$TMP/empty-cfg" \
    BOOK_READER_URL="http://192.0.2.1:9999/" \
    STACKS_BACKEND_BIN="$bin_dir/fake-backend" \
    STACKS_DESKTOP_BIN="$bin_dir/fake-desktop" \
    bash "$ROOT/desktop/run.sh" >/dev/null 2>&1; then
    fail "run.sh should fail for unreachable non-loopback URL"
  fi

  echo "PASS: desktop/run.sh env loading, lifecycle cleanup, and non-loopback guard"
}

# --- Test 2: install.sh installs into isolated XDG_DATA_HOME and uninstall preserves user data ---
test_install_sh_isolated() {
  local fake_root="$TMP/repo"
  local data_home="$TMP/xdg-data"
  local user_data="$data_home/book-reader"
  mkdir -p \
    "$fake_root/backend/target/release" \
    "$fake_root/desktop/target/release" \
    "$fake_root/frontend/dist" \
    "$fake_root/desktop/icons" \
    "$user_data"

  printf '#!/usr/bin/env bash\nexit 0\n' >"$fake_root/backend/target/release/book-reader"
  printf '#!/usr/bin/env bash\nexit 0\n' >"$fake_root/desktop/target/release/stacks-desktop"
  chmod +x "$fake_root/backend/target/release/book-reader" "$fake_root/desktop/target/release/stacks-desktop"
  printf '<html></html>\n' >"$fake_root/frontend/dist/index.html"
  cp "$ROOT/desktop/install.sh" "$fake_root/desktop/install.sh"
  cp "$ROOT/desktop/run.sh" "$fake_root/desktop/run.sh"
  cp "$ROOT/desktop/local.stacks.book-reader.desktop.in" "$fake_root/desktop/local.stacks.book-reader.desktop.in"
  cp -R "$ROOT/desktop/icons/." "$fake_root/desktop/icons/"

  # Seed simulated user library DB that must survive uninstall.
  printf 'keep-my-library' >"$user_data/library.db"

  XDG_DATA_HOME="$data_home" bash "$fake_root/desktop/install.sh" >/dev/null

  assert_file "$data_home/stacks/bin/book-reader" "installed backend binary"
  assert_file "$data_home/stacks/bin/stacks-desktop" "installed desktop binary"
  assert_file "$data_home/stacks/run.sh" "installed launcher"
  assert_file "$data_home/stacks/frontend/dist/index.html" "installed frontend dist"
  assert_file "$data_home/applications/local.stacks.book-reader.desktop" "desktop entry"
  assert_file "$data_home/icons/hicolor/scalable/apps/local.stacks.book-reader.svg" "scalable icon"
  assert_file "$data_home/icons/hicolor/256x256/apps/local.stacks.book-reader.png" "256px icon"
  grep -q "Exec=\"$data_home/stacks/run.sh\"" "$data_home/applications/local.stacks.book-reader.desktop" \
    || fail "desktop entry Exec does not point to installed run.sh"

  # Bad argument returns exit code 2.
  local rc=0
  XDG_DATA_HOME="$data_home" bash "$fake_root/desktop/install.sh" --bogus >/dev/null 2>&1 || rc=$?
  assert_eq "2" "$rc" "install.sh unknown flag exit code"

  XDG_DATA_HOME="$data_home" bash "$fake_root/desktop/install.sh" --uninstall >/dev/null
  assert_not_file "$data_home/stacks" "install prefix removed on uninstall"
  assert_not_file "$data_home/applications/local.stacks.book-reader.desktop" "desktop entry removed on uninstall"
  assert_not_file "$data_home/icons/hicolor/256x256/apps/local.stacks.book-reader.png" "icon removed on uninstall"
  assert_file "$user_data/library.db" "user library data preserved on uninstall"
  assert_eq "keep-my-library" "$(cat "$user_data/library.db")" "user library data unchanged"

  echo "PASS: desktop/install.sh isolated install and uninstall"
}

test_run_sh_env_and_lifecycle
test_install_sh_isolated

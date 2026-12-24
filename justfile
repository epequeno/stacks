set shell := ["bash", "-euo", "pipefail", "-c"]

default: list

# List available recipes
list:
    @just --list

# Run backend unit tests
backend-test:
    cd backend && cargo test

# Build backend
backend-build:
  cd backend && cargo build

# Build release backend
backend-release:
  cd backend && cargo build --release

# Run backend daemon
backend-run:
  cd backend && cargo run

# Install frontend dependencies
frontend-install:
    cd frontend && if [ ! -d node_modules ]; then npm ci; fi

# Build frontend SPA into frontend/dist
frontend-build: frontend-install
    cd frontend && npm run build

# Run frontend unit tests
frontend-test: frontend-install
    cd frontend && npm test

# Run browser E2E smoke suite against an isolated temp fixture daemon
e2e-test: backend-build frontend-build
    cd frontend && npm run test:e2e

# Run Vite dev server (proxies /api to 127.0.0.1:7766)
frontend-dev: frontend-install
  cd frontend && npm run dev

# Run desktop shell unit tests and isolated launcher/installer script tests
desktop-test:
  cd desktop && cargo test
  bash desktop/tests/scripts.sh

# Build Tauri desktop shell (Linux WebKitGTK)
desktop-build: frontend-build
  cd desktop && cargo build --release

# Run Tauri desktop shell; starts the loopback daemon when needed
desktop-run: backend-release desktop-build
  bash desktop/run.sh

# Verify PDF.js canvas/worker in WebKitGTK (set BOOK_READER_URL to a reader URL)
desktop-smoke: frontend-build
  cd desktop && cargo run --example webkit_smoke

# Regenerate desktop icon PNGs from desktop/icons/stacks.svg
desktop-icons:
  bash desktop/icons/render.sh

# Install Stacks (desktop shell, daemon, icons, launcher) into ~/.local/share/stacks
install-desktop: backend-release desktop-build
  bash desktop/install.sh

# Remove the user install created by install-desktop
uninstall-desktop:
  bash desktop/install.sh --uninstall

# Install Stacks as a macOS app bundle in ~/Applications (Dock icon, app menu)
install-desktop-macos: backend-release desktop-build
  bash desktop/install-macos.sh

# Remove the macOS app bundle created by install-desktop-macos
uninstall-desktop-macos:
  bash desktop/install-macos.sh --uninstall

# Pull, rebuild and reinstall the macOS app bundle (reopens it if it was running)
update-macos:
  git pull --ff-only
  just install-desktop-macos

# Install git hooks that rebuild the macOS app bundle after pulls touching app sources
install-git-hooks:
  bash desktop/install-macos.sh --install-hooks

# Build backend and frontend
build: backend-build frontend-build

# Run all unit/integration/script tests
test: backend-test frontend-test desktop-test

# Format and lint desktop shell and scripts
check-desktop:
  cd desktop && cargo fmt --check && cargo clippy --all-targets -- -D warnings
  bash -n desktop/run.sh desktop/install.sh desktop/install-macos.sh desktop/tests/scripts.sh desktop/git-hooks/post-merge desktop/git-hooks/post-rewrite desktop/git-hooks/rebuild-if-changed.sh

# Run backend against the configured books folder using the built frontend
run: build
    cd backend && cargo run --release

# Format and lint backend
check-backend:
    cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings

# Typecheck and lint frontend
check-frontend: frontend-install
    cd frontend && npx tsc --noEmit && npm run lint

# Audit Rust (cargo-deny) and npm dependencies
audit: frontend-install
    cargo deny --manifest-path backend/Cargo.toml check
    cargo deny --manifest-path desktop/Cargo.toml check
    cd frontend && npm audit --audit-level=high

# Run all static checks and unit/integration tests
check: check-backend check-frontend check-desktop test

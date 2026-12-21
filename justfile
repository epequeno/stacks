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

# Run backend daemon
backend-run:
    cd backend && cargo run

# Install frontend dependencies
frontend-install:
    cd frontend && npm install

# Build frontend SPA into frontend/dist
frontend-build: frontend-install
    cd frontend && npm run build

# Run frontend unit tests
frontend-test: frontend-install
    cd frontend && npm test

# Run Vite dev server (proxies /api to 127.0.0.1:7766)
frontend-dev: frontend-install
    cd frontend && npm run dev

# Build backend and frontend
build: backend-build frontend-build

# Run all tests
test: backend-test frontend-test

# Run backend against the configured books folder using the built frontend
run: build
    cd backend && cargo run --release

# Format and lint backend
check-backend:
    cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings

# Typecheck frontend
check-frontend: frontend-install
    cd frontend && npx tsc --noEmit

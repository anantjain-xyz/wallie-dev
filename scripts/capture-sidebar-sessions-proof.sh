#!/usr/bin/env bash
# Full-page light and dark screenshots of the sidebar fixture (/dev/bots/sidebar),
# which renders the real desktop sidebar with its session list (Pinned, Recents,
# a row with its hover actions, collapsed, loading and empty states). Writes
# desktop.png and desktop-dark.png into $WALLIE_EVIDENCE_DIR (or the first argument).
set -euo pipefail

out="${1:-${WALLIE_EVIDENCE_DIR:?Set WALLIE_EVIDENCE_DIR or pass an output directory}}"
raw="$(mktemp -d)"
trap 'rm -rf "$raw"' EXIT

# Prefer a globally installed Playwright with its own Chromium (see the ui-proof skill).
global_modules="$(npm root -g 2>/dev/null || true)"
export NODE_PATH="${NODE_PATH:+$NODE_PATH:}${global_modules}"

capture=".claude/skills/ui-proof/capture.mjs"
node "$capture" --label light --viewport 1280x1000 --out "$raw" /dev/bots/sidebar
node "$capture" --label dark --dark --viewport 1280x1000 --out "$raw" /dev/bots/sidebar

mkdir -p "$out"
cp "$raw/light-dev-bots-sidebar.png" "$out/desktop.png"
cp "$raw/dark-dev-bots-sidebar-dark.png" "$out/desktop-dark.png"

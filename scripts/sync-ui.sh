#!/bin/sh
# Builds the dashboard and copies it into crates/swarm/ui, where the binary embeds it.
# Run before `cargo build --release`, `cargo install --path crates/swarm` or `cargo publish`.
set -eu
cd "$(dirname "$0")/.."
if [ "${1:-}" != "--no-build" ]; then
  (cd dashboard && pnpm install --frozen-lockfile && pnpm build)
fi
rm -rf crates/swarm/ui
cp -R dashboard/dist crates/swarm/ui
echo "dashboard copied to crates/swarm/ui ($(find crates/swarm/ui -type f | wc -l | tr -d ' ') files)"

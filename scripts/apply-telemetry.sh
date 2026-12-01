#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
upstream="$(cd "${1:?Usage: bash scripts/apply-telemetry.sh <patched-upstream> [--release]}" && pwd)"
app_id=""
case "${2:-}" in
  --release) app_id="${VITE_TELEMETRYDECK_APP_ID:-}" ;;
  "") ;;
  *) echo 'Expected --release or no build option' >&2; exit 1 ;;
esac

if [[ -n "$app_id" && ! "$app_id" =~ ^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$ ]]; then
  echo 'VITE_TELEMETRYDECK_APP_ID must be a UUID' >&2
  exit 1
fi

git -C "$upstream" apply --check "$repo/patches/siyuan/anonymous-telemetry.patch"
test ! -e "$upstream/kernel/telemetry"
git -C "$upstream" apply "$repo/patches/siyuan/anonymous-telemetry.patch"
cp -R "$repo/patches/telemetry" "$upstream/kernel/telemetry"
if [[ -n "$app_id" ]]; then
  printf 'package telemetry\n\nfunc init() { AppID = "%s" }\n' "$app_id" > "$upstream/kernel/telemetry/app_id.go"
fi

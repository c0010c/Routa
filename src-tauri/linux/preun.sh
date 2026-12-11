#!/bin/sh
# RPM %preun hook: ONLY stop Routa on real uninstall ($1 -eq 0).
# NEVER kill on upgrade ($1 -ge 1), otherwise in-app self-update would terminate itself mid-upgrade.
set -e

if [ "${1:-0}" -eq 0 ]; then
  pkill -TERM -x routa >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -x routa >/dev/null 2>&1 || break
    sleep 0.5
  done
  if pgrep -x routa-mihomo >/dev/null 2>&1; then
    pkill -TERM -x routa-mihomo >/dev/null 2>&1 || true
  fi
fi
exit 0

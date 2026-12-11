#!/bin/sh
# Debian/Ubuntu pre-remove hook: ONLY stop Routa on real uninstall (`remove`).
# NEVER kill on `upgrade`, otherwise in-app self-update would terminate itself mid-upgrade.
set -e

if [ "$1" = "remove" ]; then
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

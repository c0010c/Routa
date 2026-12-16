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
  for svc_bin in /usr/local/libexec/routa-procsvc/routa-procsvc /usr/bin/routa-procsvc /usr/lib/routa/routa-procsvc; do
    if [ -x "$svc_bin" ]; then
      "$svc_bin" --uninstall >/dev/null 2>&1 || true
      break
    fi
  done
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now routa-procsvc.service >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/routa-procsvc.service /etc/polkit-1/rules.d/60-routa-procsvc.rules
    systemctl daemon-reload >/dev/null 2>&1 || true
  fi
  if pgrep -x routa-mihomo >/dev/null 2>&1; then
    pkill -TERM -x routa-mihomo >/dev/null 2>&1 || true
  fi
  rm -rf /usr/local/libexec/routa-procsvc /var/lib/routa-procsvc /run/routa-procsvc
fi
exit 0

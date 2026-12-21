#!/usr/bin/env bash
# Removes Ubuntu Desktop View: stops and deletes the phonebox-vnc and phonebox-desk user services.
# Leaves x11vnc, your VNC password (~/.vnc/passwd), Tailscale and PhoneBox installed.
set -euo pipefail
UNITS="$HOME/.config/systemd/user"
systemctl --user disable --now phonebox-desk.service phonebox-vnc.service 2>/dev/null || true
rm -f "$UNITS/phonebox-desk.service" "$UNITS/phonebox-vnc.service"
systemctl --user daemon-reload
echo "Desktop View services removed. Ports 5900 and 6080 are closed."
echo "If you added a ufw rule:  sudo ufw delete allow in on tailscale0 to any port 6080 proto tcp"

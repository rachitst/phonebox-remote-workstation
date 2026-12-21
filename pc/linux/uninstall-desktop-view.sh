#!/usr/bin/env bash
# Removes Ubuntu Desktop View: stops and deletes the phonebox-desk, phonebox-guacd (Wayland route) and phonebox-vnc
# (Xorg route) user services, so ports 6080, 4822 and 5900 close.
# Leaves installed: guacd in /usr/local, GNOME Remote Desktop's settings, x11vnc, your VNC password, Tailscale and
# PhoneBox. How to remove those is printed at the end.
set -euo pipefail
UNITS="$HOME/.config/systemd/user"
systemctl --user disable --now phonebox-desk.service phonebox-guacd.service phonebox-vnc.service 2>/dev/null || true
rm -f "$UNITS/phonebox-desk.service" "$UNITS/phonebox-guacd.service" "$UNITS/phonebox-vnc.service"
systemctl --user daemon-reload
echo "Desktop View services removed. Ports 6080, 4822 and 5900 are closed."
echo
echo "Optional, to remove the rest:"
echo "  GNOME's RDP server (Wayland route):  grdctl rdp disable   (or turn off Desktop Sharing in Settings)"
echo "  guacd (built from source):           sudo make uninstall   in the guacamole-server-1.6.0 build folder"
echo "  a ufw rule you added:                sudo ufw delete allow in on tailscale0 to any port 6080 proto tcp"

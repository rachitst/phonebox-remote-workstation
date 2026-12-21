#!/usr/bin/env bash
# Desktop View for Ubuntu: your screen inside PhoneBox, over Tailscale only.
#
#   x11vnc         serves this screen on 127.0.0.1:5900 only (never on the network), with your VNC password
#   desk_server.py serves noVNC + the touch viewer on <Tailscale IPv4>:6080 and answers only Tailscale (100.64.0.0/10)
#                  and loopback clients
#
# Both run as systemd *user* services (no root): phonebox-vnc and phonebox-desk. They start when you log in and
# restart by themselves. Run as yourself, not with sudo. Undo: pc/linux/uninstall-desktop-view.sh
#
# Needs: an X11 session ("Ubuntu on Xorg" at the login screen), x11vnc, python3, Tailscale signed in, and a VNC
# password set with `x11vnc -storepasswd` (kept in ~/.vnc/passwd, readable only by you).
set -euo pipefail

PC_DIR=$(cd "$(dirname "$0")/.." && pwd)
UNITS="$HOME/.config/systemd/user"

[ "$(id -u)" -ne 0 ] || { echo "Run this as yourself, not with sudo."; exit 1; }

missing=()
command -v x11vnc  >/dev/null || missing+=(x11vnc)
command -v python3 >/dev/null || missing+=(python3)
if [ ${#missing[@]} -gt 0 ]; then echo "Install first:  sudo apt install ${missing[*]}"; exit 1; fi
command -v tailscale >/dev/null || { echo "Tailscale is not installed (see UBUNTU-PHONEBOX-SETUP.md, Part 2)."; exit 1; }
TS_IP=$(tailscale ip -4 2>/dev/null | head -1 || true)
[ -n "$TS_IP" ] || { echo "Tailscale has no address. Run 'sudo tailscale up' and sign in, then run this again."; exit 1; }

if [ "${XDG_SESSION_TYPE:-}" != "x11" ]; then
  echo "This session is '${XDG_SESSION_TYPE:-unknown}'. x11vnc needs X11: log out, click the gear at the bottom right"
  echo "of the login screen, choose 'Ubuntu on Xorg', log in and run this again."
  exit 1
fi
[ -s "$HOME/.vnc/passwd" ] || { echo "Set a VNC password first (8 characters at most):  x11vnc -storepasswd"; exit 1; }
chmod 600 "$HOME/.vnc/passwd"

DISP=${DISPLAY:-:0}
mkdir -p "$UNITS"

cat > "$UNITS/phonebox-vnc.service" <<UNIT
[Unit]
Description=PhoneBox Desktop View: x11vnc on 127.0.0.1:5900 (this PC only)

[Service]
ExecStart=/usr/bin/env x11vnc -localhost -rfbport 5900 -usepw -forever -shared -display $DISP -auth guess -noxdamage -quiet
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

cat > "$UNITS/phonebox-desk.service" <<UNIT
[Unit]
Description=PhoneBox Desktop View: viewer and WebSocket bridge on the Tailscale address, port 6080
After=phonebox-vnc.service

[Service]
WorkingDirectory=$PC_DIR
Environment=PYTHONPATH=$PC_DIR/websockify-src
# the Tailscale address is read at each start, so a restart picks up a new one
# (\$\$ is a literal \$ for systemd, which would otherwise expand \$ip itself)
ExecStart=/bin/sh -c 'ip=\$\$(tailscale ip -4 | head -1); [ -n "\$\$ip" ] || exit 1; exec python3 desk_server.py "\$\$ip" 6080 noVNC 127.0.0.1:5900'
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now phonebox-vnc.service phonebox-desk.service
sleep 4

ok=1
if ss -ltn | grep -q '127.0.0.1:5900 '; then echo "OK   x11vnc listens on 127.0.0.1:5900 only"; else echo "FAIL x11vnc is not listening: journalctl --user -u phonebox-vnc -n 30"; ok=0; fi
if ss -ltn | grep -q '0.0.0.0:5900 \|\[::\]:5900 \|\*:5900 '; then echo "FAIL port 5900 is open beyond this PC; stop it: systemctl --user stop phonebox-vnc"; ok=0; fi
if curl -fsS -o /dev/null "http://$TS_IP:6080/desk.html"; then echo "OK   Desktop View answers at http://$TS_IP:6080/desk.html"; else echo "FAIL desk server: journalctl --user -u phonebox-desk -n 30"; ok=0; fi

echo
echo "If ufw is active ('sudo ufw status'), allow 6080 from Tailscale only:"
echo "  sudo ufw allow in on tailscale0 to any port 6080 proto tcp"
[ "$ok" = 1 ] && echo "Done. Next: python3 phonebox/apply_layout.py --dry, then without --dry." || exit 1

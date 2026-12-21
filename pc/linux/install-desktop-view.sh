#!/usr/bin/env bash
# Desktop View for Ubuntu: your screen inside PhoneBox, over Tailscale only. Two routes, picked by the session type:
#
# Wayland (Ubuntu 25.10 and later have no Xorg session):
#   GNOME Remote Desktop (RDP, Desktop Sharing) on 3389, reached only from this PC (keep it out of your firewall's
#                  allow rules), with the login you set in Settings > System > Remote Desktop
#   guacd          (Apache Guacamole's proxy, built from source into /usr/local) on 127.0.0.1:4822 only
#   desk_rdp_server.py  serves the touch viewer (pc/linux/web) and a WebSocket tunnel to guacd on <Tailscale IPv4>:6080,
#                  and answers only Tailscale (100.64.0.0/10) and loopback clients
#   services: phonebox-guacd, phonebox-desk
#
# Xorg ("Ubuntu on Xorg" at the login screen, where it still exists):
#   x11vnc         serves this screen on 127.0.0.1:5900 only (never on the network), with your VNC password
#   desk_server.py serves noVNC + the touch viewer on <Tailscale IPv4>:6080 and answers only Tailscale and loopback
#   services: phonebox-vnc, phonebox-desk
#
# All of them are systemd *user* services (no root): they start when you log in and restart by themselves.
# Run as yourself, not with sudo. Undo: pc/linux/uninstall-desktop-view.sh
set -euo pipefail

PC_DIR=$(cd "$(dirname "$0")/.." && pwd)
UNITS="$HOME/.config/systemd/user"
GUACD=${GUACD:-/usr/local/sbin/guacd}

[ "$(id -u)" -ne 0 ] || { echo "Run this as yourself, not with sudo."; exit 1; }

command -v python3 >/dev/null || { echo "Install first:  sudo apt install python3"; exit 1; }
command -v tailscale >/dev/null || { echo "Tailscale is not installed (see UBUNTU-PHONEBOX-SETUP.md, Part 2)."; exit 1; }
TS_IP=$(tailscale ip -4 2>/dev/null | head -1 || true)
[ -n "$TS_IP" ] || { echo "Tailscale has no address. Run 'sudo tailscale up' and sign in, then run this again."; exit 1; }

SESSION=${XDG_SESSION_TYPE:-unknown}
mkdir -p "$UNITS"

listening() { ss -ltn | awk -v a="$1" '$4 == a {f=1} END {exit !f}'; }
open_beyond() { ss -ltn | awk -v p=":$1" '($4 == "0.0.0.0" p || $4 == "[::]" p || $4 == "*" p) {f=1} END {exit !f}'; }

write_desk_unit() { # write_desk_unit <description> <after-unit> <server command after the address>
  cat > "$UNITS/phonebox-desk.service" <<UNIT
[Unit]
Description=$1
After=$2
Wants=$2

[Service]
WorkingDirectory=$PC_DIR
Environment=PYTHONPATH=$PC_DIR/websockify-src
# the Tailscale address is read at each start, so a restart picks up a new one
# (\$\$ is a literal \$ for systemd, which would otherwise expand \$ip itself)
ExecStart=/bin/sh -c 'ip=\$\$(tailscale ip -4 | head -1); [ -n "\$\$ip" ] || exit 1; exec python3 $3'
Restart=always
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT
}

if [ "$SESSION" = "wayland" ]; then
  # ---------------------------------------------------------------- RDP route
  [ -x "$GUACD" ] || { echo "guacd is not installed at $GUACD. Build guacamole-server (RDP only) into /usr/local first; see README, Ubuntu."; exit 1; }
  rdp_lib=$(ldconfig -p 2>/dev/null | grep -c 'libguac-client-rdp.so' || true)
  [ "$rdp_lib" -gt 0 ] || [ -e /usr/local/lib/libguac-client-rdp.so ] || { echo "guacd has no RDP support (libguac-client-rdp is missing)."; exit 1; }
  command -v grdctl >/dev/null || { echo "GNOME Remote Desktop is missing:  sudo apt install gnome-remote-desktop"; exit 1; }

  status=$(grdctl status 2>/dev/null || true)
  field() { printf '%s\n' "$status" | awk -F': ' -v k="$1" '$1 ~ "^[[:space:]]*"k"$" {sub(/^[[:space:]]+/, "", $2); print $2; exit}'; }
  problems=()
  [ "$(field 'Status')" = "enabled" ] || problems+=("RDP is off:                  grdctl rdp enable")
  [ -n "$(field 'TLS certificate')" ] || problems+=("no TLS certificate:          see README, Ubuntu (grdctl rdp set-tls-cert / set-tls-key)")
  [ "$(field 'View-only')" = "no" ] || problems+=("view-only (no control):      grdctl rdp disable-view-only")
  u=$(field 'Username'); p=$(field 'Password')
  { [ -n "$u" ] && [ "$u" != "(empty)" ] && [ -n "$p" ] && [ "$p" != "(empty)" ]; } \
    || problems+=("no login set:                Settings > System > Remote Desktop > Desktop Sharing > Login Details")
  unset u p status
  if [ ${#problems[@]} -gt 0 ]; then
    echo "GNOME Remote Desktop is not ready:"
    printf '  - %s\n' "${problems[@]}"
    exit 1
  fi
  systemctl --user enable --now gnome-remote-desktop.service >/dev/null 2>&1 || true

  # switching from the Xorg route: its VNC service is not needed here
  if [ -f "$UNITS/phonebox-vnc.service" ]; then
    systemctl --user disable --now phonebox-vnc.service 2>/dev/null || true
    rm -f "$UNITS/phonebox-vnc.service"
  fi

  cat > "$UNITS/phonebox-guacd.service" <<UNIT
[Unit]
Description=PhoneBox Desktop View: guacd (Guacamole proxy) on 127.0.0.1:4822 (this PC only)

[Service]
ExecStart=$GUACD -b 127.0.0.1 -l 4822 -f -L info
Restart=always
RestartSec=5
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT

  write_desk_unit "PhoneBox Desktop View: viewer and Guacamole tunnel on the Tailscale address, port 6080" \
    phonebox-guacd.service \
    'linux/desk_rdp_server.py "$$ip" 6080 linux/web 127.0.0.1:4822 127.0.0.1:3389'

  systemctl --user daemon-reload
  systemctl --user enable phonebox-guacd.service phonebox-desk.service >/dev/null 2>&1
  systemctl --user restart phonebox-guacd.service phonebox-desk.service
  sleep 4

  ok=1
  if listening 127.0.0.1:4822; then echo "OK   guacd listens on 127.0.0.1:4822 only"; else echo "FAIL guacd is not listening: journalctl --user -u phonebox-guacd -n 30"; ok=0; fi
  if open_beyond 4822; then echo "FAIL port 4822 is open beyond this PC; stop it: systemctl --user stop phonebox-guacd"; ok=0; fi
  if ss -ltn | grep -q ':3389 '; then echo "OK   GNOME Remote Desktop (RDP) listens on 3389 (keep it blocked in the firewall; guacd reaches it locally)"; else echo "FAIL RDP is not listening: grdctl status; journalctl --user -u gnome-remote-desktop -n 30"; ok=0; fi
  if listening "$TS_IP:6080"; then echo "OK   the desk server listens on $TS_IP:6080 only"; else echo "FAIL desk server is not listening: journalctl --user -u phonebox-desk -n 30"; ok=0; fi
  if open_beyond 6080; then echo "FAIL port 6080 is open beyond the Tailscale address"; ok=0; fi
  if curl -fsS -o /dev/null "http://$TS_IP:6080/desk.html"; then echo "OK   Desktop View answers at http://$TS_IP:6080/desk.html"; else echo "FAIL desk server: journalctl --user -u phonebox-desk -n 30"; ok=0; fi

  echo
  echo "Firewall: RDP (3389) and guacd (4822) need no allow rule at all. If ufw is active, allow only the viewer,"
  echo "and only from Tailscale:"
  echo "  sudo ufw allow in on tailscale0 to any port 6080 proto tcp"

elif [ "$SESSION" = "x11" ]; then
  # ---------------------------------------------------------------- VNC route (Xorg)
  command -v x11vnc >/dev/null || { echo "Install first:  sudo apt install x11vnc"; exit 1; }
  [ -s "$HOME/.vnc/passwd" ] || { echo "Set a VNC password first (8 characters at most):  x11vnc -storepasswd"; exit 1; }
  chmod 600 "$HOME/.vnc/passwd"

  # switching from the Wayland route: guacd is not needed here
  if [ -f "$UNITS/phonebox-guacd.service" ]; then
    systemctl --user disable --now phonebox-guacd.service 2>/dev/null || true
    rm -f "$UNITS/phonebox-guacd.service"
  fi

  DISP=${DISPLAY:-:0}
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

  write_desk_unit "PhoneBox Desktop View: viewer and WebSocket bridge on the Tailscale address, port 6080" \
    phonebox-vnc.service \
    'desk_server.py "$$ip" 6080 noVNC 127.0.0.1:5900'

  systemctl --user daemon-reload
  systemctl --user enable phonebox-vnc.service phonebox-desk.service >/dev/null 2>&1
  systemctl --user restart phonebox-vnc.service phonebox-desk.service
  sleep 4

  ok=1
  if listening 127.0.0.1:5900; then echo "OK   x11vnc listens on 127.0.0.1:5900 only"; else echo "FAIL x11vnc is not listening: journalctl --user -u phonebox-vnc -n 30"; ok=0; fi
  if open_beyond 5900; then echo "FAIL port 5900 is open beyond this PC; stop it: systemctl --user stop phonebox-vnc"; ok=0; fi
  if curl -fsS -o /dev/null "http://$TS_IP:6080/desk.html"; then echo "OK   Desktop View answers at http://$TS_IP:6080/desk.html"; else echo "FAIL desk server: journalctl --user -u phonebox-desk -n 30"; ok=0; fi

  echo
  echo "If ufw is active ('sudo ufw status'), allow 6080 from Tailscale only:"
  echo "  sudo ufw allow in on tailscale0 to any port 6080 proto tcp"

else
  echo "Unknown session type '$SESSION' (expected wayland or x11). Run this from your desktop session's terminal."
  exit 1
fi

[ "$ok" = 1 ] && echo "Done. Next: python3 phonebox/apply_layout.py --dry, then without --dry." || exit 1

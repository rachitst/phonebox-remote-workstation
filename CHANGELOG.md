# Changelog

## 1.3.0 (2026-12-21)

* **Desktop View on Ubuntu with Wayland** (Ubuntu 25.10 and later have no Xorg session): GNOME Remote Desktop (RDP)
  → guacd on `127.0.0.1:4822` → `pc/linux/desk_rdp_server.py` (viewer + WebSocket tunnel on the Tailscale address
  only, port 6080) → a touch viewer built on guacamole-common-js 1.6.0 (`pc/linux/web/`).
  * Same controls as the Windows viewer: touch or joystick (Click, Right, Double, Hold, scroll; Slow / Normal / Fast),
    key bar with one-tap Ctrl/Alt/Shift/Super, drawer with GNOME shortcuts, picture presets, Fit or 1:1, clipboard,
    page buttons. Pauses off screen and reconnects by itself.
  * Asks for the Desktop Sharing login when it connects and keeps it in page memory only; a wrong login brings the
    sign-in card back at once. GNOME allows one viewer at a time; a viewer that another device took over waits for
    Retry instead of taking the desktop back by itself.
  * GNOME ends Desktop Sharing while the PC is locked: the viewer asks the server (`GET /pb/locked`), says *The PC is
    locked* and reconnects by itself after the unlock, instead of showing a blank page.
  * **Unlock PC** from the phone: with the Desktop Sharing login, checked by GNOME (NLA) before the server unlocks
    the session with `loginctl unlock-session`. Wrong logins leave the PC locked and are rate-limited. The server allows only Tailscale and loopback clients, the same origin and the
    `guacamole` subprotocol, at most 2 tunnels, and forwards only input/clipboard instructions to guacd.
  * `install-desktop-view.sh` picks the route by session type (Wayland: RDP + guacd; Xorg: x11vnc as before) and checks
    GNOME's RDP settings without showing the login. `uninstall-desktop-view.sh` also removes `phonebox-guacd`.
  * `pc/linux/guacd-1.6.0-freerdp3-postconnect.patch`: guacamole-server 1.6.0 crashed with FreeRDP 3.33 (GDI set up
    before FreeRDP 3 creates its caches); the patch moves that setup to PostConnect.
* **Ubuntu buttons fixed** (`layout-linux.json`): Terminal opens Ptyxis (Ubuntu 26.04's terminal), Monitor opens
  Resources, Mic mute uses `wpctl`, Claude Code opens in a new Ptyxis window.

## 1.2.0 (2026-12-21)

* **Ubuntu support.** `apply_layout.py` installs the same 7 pages on Linux, with Ubuntu (GNOME) programs and keys on the
  buttons (`phonebox/layout-linux.json`) and Linux commands on the Network page. `--os windows|linux` picks by hand.
* **Desktop View on Ubuntu:** `pc/linux/install-desktop-view.sh` runs x11vnc on 127.0.0.1 only and the viewer on the
  Tailscale address only, as systemd user services; `uninstall-desktop-view.sh` removes them. Needs an Xorg session.
* Tested PhoneBox versions: 0.11.7 and 0.11.8.

## 1.1.0 (2026-12-19)

* **Desktop View fills the whole page.** The 12 window keys moved into a drawer on the left edge (the › tab), with
  Reconnect, Reload page, Clipboard, Hide keys and previous / next page.
* **Joystick mode:** a stick moves the PC's pointer, slow near the middle and fast only at the rim, with Click, Right,
  Double, Hold (drag or select) and scroll buttons. Speed: Slow / Normal / Fast. Touch mode works as before.
* **Reload Desktop** button on the PC page: PhoneBox loads a web page once and never retries, so a page that failed
  while Tailscale was off stayed on *Web page not available*. The button makes the phone load it again.
* **Remote page** button on the PC page shows or hides the Remote page from the phone; it is hidden at first.
* **Tab bar hides itself:** touch the dots at the bottom to open it for 5 s (PhoneBox's "Page bar when you touch the dots").
* `desk_server.py` answers `POST /pb/page/next|prev` (with header `X-PhoneBox-Desk: 1`) by asking the PhoneBox agent on
  the same PC to turn the phone's page; nothing else reaches the agent.

## 1.0.1 (2026-12-19)

* **Stopping the bridge task now always closes port 6080.** The desk server runs in a Windows job object that ends it
  together with the bridge (task stopped, crash or sign-out). Before, it could keep running after the task stopped.
* The uninstaller also ends a desk server left running by an older version.
* README: says outright that anyone on the tailnet with the (at most 8-character) VNC password can see and control the
  desktop, and how to stop Desktop View.

## 1.0.0 (2026-12-19)

First release.

* **Desktop View:** your PC's screen inside PhoneBox over Tailscale (noVNC + websockify + TightVNC).
  * Touch key bar with one-tap Ctrl/Alt/Shift/Win.
  * Picture presets (Low data / Balanced / Sharp), Fit or 1:1, and Big picture mode.
  * Pauses off screen and reconnects by itself. The password is kept in memory only.
  * Every message can be closed, and errors have Close and Reload.
* **Threaded single-process bridge** (`desk_server.py`), limited to Tailscale and loopback clients, with no directory listings.
* **7-page layout:** Claude, Desktop, Remote, Media, Focus, PC, Network.
  * Each button lives on one page, and a tab bar switches pages.
  * Every page has its own upright layout.
* **Install scripts:** `install-desktop-view.ps1` (signature-checked TightVNC, Tailscale-only firewall rule, sign-in task) and `uninstall-desktop-view.ps1`.
* **Layout tools:** `apply_layout.py` (backup first, `--dry` mode, refuses untested PhoneBox versions unless `--force`) and `restore_config.py`.
* **README:** what it installs and changes, what it reads, stores and sends, versions tested, full removal steps, and the tailnet/VNC password warning.

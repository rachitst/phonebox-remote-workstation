# Changelog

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

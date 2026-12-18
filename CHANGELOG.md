# Changelog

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

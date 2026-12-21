# Third-party notices

This project bundles, builds on, or installs the following software. Each keeps its own license.

## Bundled in this repository

| Component | Version | Where | License | Notes |
|---|---|---|---|---|
| [noVNC](https://github.com/novnc/noVNC) | 1.7.0 | `pc/noVNC/` | MPL-2.0 (core); some vendored files under their own permissive licenses, see `pc/noVNC/LICENSE.txt` | Unmodified, except `pc/noVNC/desk.html`, which is derived from `vnc.html` (MPL-2.0; its source is the file itself) |
| [websockify](https://github.com/novnc/websockify) | 0.13.0 | `pc/websockify-src/` | LGPL-3.0, see `pc/websockify-src/COPYING` | Unmodified. `pc/desk_server.py` uses it as a library |
| [Apache Guacamole](https://guacamole.apache.org) guacamole-common-js | 1.6.0 | `pc/linux/web/guacamole-common.js` | Apache-2.0 | Unmodified modules from the official `guacamole-client-1.6.0.tar.gz` (sha256 `81f9fd5a7b4377fb0ee295d0d4fec92e9667f2aafaa3d0ed8937f535deabdee4`, signature checked), joined in the same order as the release build, with its license header |

`pc/linux/guacd-1.6.0-freerdp3-postconnect.patch` changes Apache Guacamole's guacamole-server 1.6.0 source
(`src/protocols/rdp/rdp.c`) and is under the Apache License 2.0, like the file it changes.

`pc/noVNC/desk.js` and every other file not listed above were written for this project and are under the MIT
License in [LICENSE](LICENSE).

**MPL-2.0 (noVNC):** if you change a noVNC file and distribute it, that file's source must stay available under MPL-2.0.
Your own files that sit next to it (like `desk.js`) can use any license.

**LGPL-3.0 (websockify):** you can use it from your own code under any license. If you distribute a modified
websockify, its source must be available under the LGPL, and users must be able to replace it.

## Installed separately (not included here)

| Component | License | How it is used |
|---|---|---|
| [PhoneBox](https://github.com/ersinkoc/phonebox) by Ersin Koç | MIT | The phone app and PC agent this project configures. Installed from its own releases |
| [TightVNC Server](https://www.tightvnc.com) by GlavSoft | GPL-2.0 (a commercial license is also sold by GlavSoft) | Screen capture on the PC. The user downloads the MSI; `install-desktop-view.ps1` installs it |
| [Tailscale](https://tailscale.com) | Client: BSD-3-Clause; the service has its own terms | The private network between phone and PC |
| [Python](https://www.python.org) | PSF License | Runs the bridge |
| [Apache Guacamole](https://guacamole.apache.org) guacamole-server (guacd) 1.6.0 | Apache-2.0 | Ubuntu (Wayland) only: RDP proxy, built by the user from the official release with the patch above |
| [FreeRDP](https://www.freerdp.com) 3 | Apache-2.0 | Ubuntu only: the RDP library guacd uses (Ubuntu package) |
| [GNOME Remote Desktop](https://gitlab.gnome.org/GNOME/gnome-remote-desktop) | GPL-2.0-or-later | Ubuntu (Wayland) only: the RDP server that shares the screen |
| [x11vnc](https://github.com/LibVNC/x11vnc) | GPL-2.0 | Ubuntu (Xorg) only: screen capture |

## Trademarks

PhoneBox, Claude, Claude Code, Tailscale, TightVNC, Apache Guacamole, Apache, GNOME, Ubuntu, Windows and Android are
names or trademarks of their owners.
They are used only to describe compatibility. This project is not affiliated with or endorsed by any of them.

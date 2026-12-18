# Third-party notices

This project bundles, builds on, or installs the following software. Each keeps its own license.

## Bundled in this repository

| Component | Version | Where | License | Notes |
|---|---|---|---|---|
| [noVNC](https://github.com/novnc/noVNC) | 1.7.0 | `pc/noVNC/` | MPL-2.0 (core); some vendored files under their own permissive licenses, see `pc/noVNC/LICENSE.txt` | Unmodified, except `pc/noVNC/desk.html`, which is derived from `vnc.html` (MPL-2.0; its source is the file itself) |
| [websockify](https://github.com/novnc/websockify) | 0.13.0 | `pc/websockify-src/` | LGPL-3.0, see `pc/websockify-src/COPYING` | Unmodified. `pc/desk_server.py` uses it as a library |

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

## Trademarks

PhoneBox, Claude, Claude Code, Tailscale, TightVNC, Windows and Android are names or trademarks of their owners.
They are used only to describe compatibility. This project is not affiliated with or endorsed by any of them.

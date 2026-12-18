# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub:
**Security → Report a vulnerability** on this repository. If that isn't available, contact the maintainer through their GitHub profile.

Include what is affected, how to reproduce it, and the impact you expect. You should get a reply within a week.

## Scope

In scope: the files in this repository. That means the Desktop View server (`pc/desk_server.py`, `pc/bridge.py`),
the viewer (`pc/noVNC/desk.js`, `desk.html`), the install scripts, and the layout tools.

Out of scope (report upstream instead):

* PhoneBox: <https://github.com/ersinkoc/phonebox/security>
* noVNC / websockify: <https://github.com/novnc>
* TightVNC: GlavSoft
* Tailscale: <https://tailscale.com/security>

## Design assumptions

* Desktop View is reachable **only** through Tailscale (100.64.0.0/10). A report that needs the attacker inside your
  tailnet is still welcome, but it is lower severity.
* TightVNC listens on 127.0.0.1 only and requires its VNC password.
* No password or token is stored by this project.

<div align="center">

# PhoneBox Remote Workstation

**Turn an Android phone into a remote workstation for your Windows PC:**
**a live remote desktop, a trackpad and keyboard, Claude Code approvals and a PC dashboard, all in one app, over Tailscale.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows 10/11](https://img.shields.io/badge/PC-Windows%2010%20%7C%2011-0078d4)
![Phone: Android](https://img.shields.io/badge/phone-Android-3ddc84)
![Network: Tailscale](https://img.shields.io/badge/network-Tailscale%20only-242424)

<img src="docs/screenshots/2-desktop.jpg" alt="Desktop page: the live PC screen with window keys beside it" width="760">

</div>

This project is an add-on for [PhoneBox](https://github.com/ersinkoc/phonebox), the open-source (MIT) app that turns
an Android phone into a dashboard for your computer. It adds:

* **Desktop View:** your PC's live screen inside PhoneBox, with touch controls, one-tap Ctrl/Alt/Shift/Win and
  adaptive picture quality. Reachable **only through your private Tailscale network**, never the public internet.
* **A 7-page layout** where every button lives on exactly one page: Claude, Desktop, Remote, Media, Focus, PC and
  Network, with a tab bar to jump between them.
* **Setup scripts** that install all of it safely and can be undone.

> [!WARNING]
> **Anyone on your tailnet who knows the VNC password can see and control your desktop.** VNC passwords are capped
> at **8 characters**, so the password alone is weak protection: your private Tailscale network is the real boundary.
> Keep your tailnet to your own devices. See [Security](#security).

> Not affiliated with PhoneBox, Anthropic, Tailscale or GlavSoft. "Claude" and "Claude Code" are Anthropic's
> trademarks and are used here only to describe what the pages work with.

---

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [How it works](#how-it-works)
- [What you need](#what-you-need)
- [What it installs and changes](#what-it-installs-and-changes)
- [Setup](#setup) (about 30 minutes)
- [Using it](#using-it)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall) (removes all of it)
- [Project layout](#project-layout)
- [Contributing](#contributing) · [License](#license)

## Screenshots

Taken on a phone-sized screen (851 × 392, landscape). Every page also has its own upright layout.

| Claude | Desktop | Remote |
|---|---|---|
| ![Claude page](docs/screenshots/1-claude.jpg) | ![Desktop page](docs/screenshots/2-desktop.jpg) | ![Remote page](docs/screenshots/3-remote.jpg) |
| **Media** | **Focus** | **PC** |
| ![Media page](docs/screenshots/4-media.jpg) | ![Focus page](docs/screenshots/5-focus.jpg) | ![PC page](docs/screenshots/6-pc.jpg) |
| **Network** | | |
| ![Network page](docs/screenshots/7-network.jpg) | | |

## Features

| Page | What it does |
|---|---|
| 🤖 **Claude** (home) | Claude Code sessions (tap one to read its recent steps and chat), 5-hour and weekly quota rings, open Claude / VS Code / Terminal, Esc, and one-tap prompts: Continue, Review diff, Fix tests, Explain error |
| 🖥️ **Desktop** | Live PC screen across the whole page. **Touch** (tap, drag, scroll, zoom on the picture) or **Joystick** mode (a stick moves the pointer, with Click, Right, Double, Hold to drag or select, and scroll buttons; Slow / Normal / Fast). Key bar with the phone keyboard, one-tap modifiers, Esc, Tab, arrows, Enter, Backspace, Delete. **More:** picture quality (Low data / Balanced / Sharp), Fit or 1:1, Big picture, clipboard, connect/disconnect. **Drawer** (the › tab on the left edge): Switch, Task view, Show desktop, Maximize, Snap ◀ ▶, virtual desktop ◀ ▶, Copy, Paste, Undo, Clip history, Reconnect, Reload page, previous / next page |
| 🕹️ **Remote** (hidden at first) | Trackpad, keyboard and clipboard history, for when you are in the same room as the PC. The **Remote page** button on the PC page shows or hides it |
| 🎵 **Media** | Now playing, volume, microphone, Mute, Windows voice typing |
| 🍅 **Focus** | Pomodoro timer, clock, daily checklist, calendar, notes, focus minutes for the last 7 days |
| 📊 **PC** | CPU, GPU, RAM, disk, app time today, busiest programs, and Task Manager / Files / Settings / Snip / GitHub / Calculator / Screen off / Lock / **Reload Desktop** / **Remote page** |
| 🌐 **Network** | Download/upload speed, ping, Wi-Fi and IP addresses, battery and power plan |

Also from PhoneBox itself, kept working:

* **Claude Code on the phone:** permission prompts (Allow / Deny) and multiple-choice questions show up as cards on the
  phone, and your answer goes back to Claude Code.
* Rules, notifications, night clock, volume-key page turning, and everything else PhoneBox does.

**Desktop View details:**

* Connects only while the page is on screen. It pauses 4 s after you leave and resumes with no password prompt.
* Reconnects by itself after a network drop.
* The VNC password is typed once per app start and kept **only in memory**, never saved.

## How it works

```mermaid
flowchart LR
    subgraph Phone["Android phone"]
        PB["PhoneBox app<br/>(7 pages)"]
        DV["Desktop page<br/>(noVNC viewer)"]
    end
    subgraph PC["Windows PC"]
        AG["PhoneBox agent<br/>127.0.0.1:8765"]
        BR["desk_server.py<br/>Tailscale IP :6080"]
        VNC["TightVNC<br/>127.0.0.1:5900 only"]
        CC["Claude Code<br/>(hooks)"]
    end
    PB <-- "paired, encrypted<br/>(Wi-Fi or Tailscale)" --> AG
    DV -- "WebSocket over Tailscale" --> BR
    BR -- loopback --> VNC
    CC -- "hooks" --> AG
```

* **PhoneBox agent** (from the PhoneBox project) serves the panel, data and buttons to the paired phone.
* **TightVNC** captures the screen, and listens **only on 127.0.0.1**.
* **desk_server.py** (this repo) is a small WebSocket bridge, built on websockify. It serves the noVNC viewer and
  forwards to TightVNC. It listens only on the PC's Tailscale address and answers only Tailscale (100.64.0.0/10)
  clients.
* **bridge.py** keeps it running: it starts at sign-in, waits for Tailscale and restarts if the address changes.
* **layout.json** is the 7-page layout. **apply_layout.py** installs it through PhoneBox's local settings API.

## What you need

| | |
|---|---|
| **PC** | Windows 10 or 11, an account with administrator rights for the one-time install |
| **Phone** | Android 6 or newer |
| **Software on the PC** | [PhoneBox](https://github.com/ersinkoc/phonebox) agent, [Tailscale](https://tailscale.com/download), [Python 3](https://www.python.org/downloads/) (tested with 3.14; tick *Add to PATH*), [TightVNC 2.8.91 64-bit](https://www.tightvnc.com/download.php) MSI (download only, the script installs it) |
| **Software on the phone** | PhoneBox APK ([releases](https://github.com/ersinkoc/phonebox/releases/latest)), Tailscale ([Play Store](https://play.google.com/store/apps/details?id=com.tailscale.ipn)) |
| **Optional** | [Claude Code](https://docs.claude.com/en/docs/claude-code) for the Claude page |

## What it installs and changes

Read this before you install. Every item is undone by [Uninstall](#uninstall).

| What | Where | Done by | Removed by |
|---|---|---|---|
| **TightVNC Server** 2.8.91, as a Windows service that starts with Windows. Listens on `127.0.0.1:5900` only. File transfers and its web viewer are off. Desktop wallpaper is hidden while someone is connected | Program Files, Services | `install-desktop-view.ps1` (it checks GlavSoft's signature first) | Settings → Apps → TightVNC |
| **One firewall rule**, "PhoneBox Desktop View via Tailscale only (TCP 6080)" (group *PhoneBox Desktop View*): inbound TCP 6080, Tailscale adapter only, from 100.64.0.0/10 only | Windows Defender Firewall | `install-desktop-view.ps1` | `uninstall-desktop-view.ps1` |
| **One scheduled task**, "PhoneBox Desktop View bridge": runs `pc\bridge.py` at sign-in, as you, not elevated. It serves the viewer and the WebSocket bridge on `<Tailscale IP>:6080` | Task Scheduler | `install-desktop-view.ps1` | `uninstall-desktop-view.ps1` |
| **Log files** | `pc\logs\` in this folder | the bridge | delete the folder |
| **Optional: the 7-page layout.** It **replaces your enabled PhoneBox pages** with these 7, switches your other pages off (they are kept, not deleted), and adds or updates 30 shortcuts and a few display settings (theme, tab bar). A backup of your whole PhoneBox config is saved first | PhoneBox settings, `phonebox\backups\` | `apply_layout.py` (try `--dry` first) | `restore_config.py <backup>` |

**Tested with** PhoneBox 0.11.7 on Windows 10 Pro 22H2 (build 19045), an Android phone (Xiaomi) paired over Wi-Fi,
Tailscale, Python 3.14 and TightVNC 2.8.91 64-bit. `apply_layout.py` checks PhoneBox's version (`/api/info`) and
refuses versions it was not tested with unless you pass `--force`. Desktop View itself does not depend on the
PhoneBox version: it only needs a Custom HTML widget.

### What it reads, stores and sends

| | |
|---|---|
| **Reads** | Your screen, keyboard and mouse input (TightVNC, on this PC). This PC's Tailscale address (`tailscale ip -4`). Your PhoneBox settings and version, through the agent's local API on `127.0.0.1:8765`, only when you run `apply_layout.py` or `restore_config.py` |
| **Stores** | `pc\logs\`: start/stop times and connection times, with the Tailscale addresses of the devices that connected. `phonebox\backups\`: a copy of your PhoneBox config from before the layout (PhoneBox leaves keys and tokens out of what its API returns). **The VNC password is not stored** by this project; TightVNC keeps its own setting |
| **Sends** | The screen, to your own devices over your Tailscale network; nothing else. No telemetry, no accounts, no other servers. To stop it, run the uninstaller, or end the "PhoneBox Desktop View bridge" task (`Stop-ScheduledTask "PhoneBox Desktop View bridge"`): the desk server ends with the task, and port 6080 closes |

Nothing else changes: Remote Desktop (RDP), your router, antivirus, other firewall rules, PhoneBox pairing, rules and
hooks are left as they are.

## Setup

### 1. Install PhoneBox and pair the phone

Follow PhoneBox's own [Quick start](https://github.com/ersinkoc/phonebox#quick-start). In short:

1. On the PC, in a normal PowerShell window (read the script first if you like):
   ```powershell
   irm https://raw.githubusercontent.com/ersinkoc/phonebox/main/setup.ps1 | iex
   ```
2. On the phone, install the APK from PhoneBox's [latest release](https://github.com/ersinkoc/phonebox/releases/latest).
3. Open the PhoneBox settings on the PC at <http://127.0.0.1:8765>.
4. Turn on **General → Wi-Fi & Tailscale → Let the phone connect without the USB cable**. Click **Save**, then **Restart to apply**.
5. Choose **Pair a phone over Wi-Fi** and scan the QR code with the phone.

### 2. Put the PC and the phone on Tailscale

1. Install Tailscale on both devices and sign in to **the same account** on both.
2. On the PC, check its address:
   ```powershell
   tailscale ip -4
   ```
   It starts with `100.`

### 3. Get this repository

```powershell
git clone https://github.com/<you>/phonebox-remote-workstation.git
cd phonebox-remote-workstation
```

Keep the folder somewhere permanent, for example `C:\Users\<you>\phonebox-remote-workstation`: the sign-in task
runs `pc\bridge.py` from it.

### 4. Install Desktop View (once, as administrator)

1. Download **TightVNC 2.8.91 64-bit (MSI)** from <https://www.tightvnc.com/download.php>.
2. Open **PowerShell as administrator** and run:
   ```powershell
   cd C:\path\to\phonebox-remote-workstation\pc
   powershell -ExecutionPolicy Bypass -File .\install-desktop-view.ps1 -Msi "$env:USERPROFILE\Downloads\tightvnc-2.8.91-gpl-setup-64bit.msi"
   ```

The script:

* checks the MSI's GlavSoft signature and hash;
* installs TightVNC loopback-only, without file transfers and without its own firewall rule;
* adds one firewall rule: TCP 6080, only on the Tailscale adapter, only from Tailscale addresses;
* registers the sign-in task "PhoneBox Desktop View bridge" (it runs as you, not as administrator).

Other options:

* If you run the script from an administrator account that isn't the one you sign in with, add `-User "PC\yourname"`.
* If `pythonw.exe` isn't found, add `-Python C:\path\to\pythonw.exe`.

### 5. Set the VNC password

Open **TightVNC Service Configuration** (Start menu), go to the **Server** tab and set a **Primary password**, then
**Apply**. VNC passwords use at most **8 characters**, so anyone on your tailnet who knows yours can see and control the desktop
(see [Security](#security)). Until you set one, TightVNC refuses every connection.

### 6. Check the bridge

```powershell
Get-NetTCPConnection -State Listen -LocalPort 6080,5900 | Select LocalAddress,LocalPort
```

You should see `127.0.0.1:5900` (TightVNC) and `<your Tailscale IP>:6080` (the bridge). Nothing should show
`0.0.0.0`. The bridge logs to `pc\logs\bridge.log`.

### 7. Install the layout

With the PhoneBox agent running:

```powershell
cd C:\path\to\phonebox-remote-workstation\phonebox
python apply_layout.py --dry
python apply_layout.py
```

* `--dry` shows the 7 pages and the Desktop View address it found, without changing anything.
* Running it without `--dry` saves a backup of your current PhoneBox config in `phonebox\backups\`, then installs the layout.
* Your other pages are kept, switched off. Rules, hooks, pairing and all other settings are not touched.
* **To undo:**
  ```powershell
  python restore_config.py backups\config-YYYYMMDD-HHMMSS.json
  ```

### 8. Connect Claude Code (optional)

In PhoneBox settings (<http://127.0.0.1:8765>), go to **Claude Code**:

* install the Claude Code hook;
* keep **Ask on the phone** on;
* turn on **Answer Claude Code's questions on the phone** if you want multiple-choice questions on the phone;
* turn on **Show the conversation on the phone** if you want to read a session's chat by tapping it. It's read-only, and only your paired phone sees it.

The quota rings read the Claude Code command-line sign-in. If they say *No data* or *Token expired*, run `claude` once
in a terminal.

### 9. Try it

1. On the phone, open PhoneBox and tap **Desktop**.
2. Enter the VNC password. Your PC screen appears.
3. To test: swipe to another page and back. It pauses and comes back without asking again.

## Ubuntu (second PC)

The same 7 pages also install on Ubuntu (GNOME). The phone then switches between the Windows and Ubuntu PCs from the
page overview's computer row. Each PC has its own PhoneBox, so each gets the layout once.

1. Install Tailscale and PhoneBox (`setup.sh`, as yourself; no adb), turn on Wi-Fi in PhoneBox's settings and pair
   each phone with its pairing QR code.
2. Desktop View (optional). Ubuntu 25.10 and later run GNOME on Wayland only, so it uses GNOME's own RDP server:
   * **Turn on Desktop Sharing** in Settings → System → Remote Desktop, with **Remote Control** on, and set its
     **Login Details** (username and password). The phone asks for these when Desktop View connects and keeps them in
     the page's memory only; nothing stores them on disk.
   * **Build guacd** (Apache Guacamole's RDP proxy; Ubuntu does not package it). Download `guacamole-server-1.6.0.tar.gz`
     from [guacamole.apache.org](https://guacamole.apache.org/releases/1.6.0/) and check its `.sha256` and `.asc`
     signature, then, in the unpacked folder:
     ```sh
     sudo apt install build-essential freerdp3-dev libcairo2-dev libjpeg-turbo8-dev libpng-dev uuid-dev \
                      libssl-dev libwebp-dev
     patch -p1 < ~/phonebox-remote-workstation/pc/linux/guacd-1.6.0-freerdp3-postconnect.patch
     ./configure CFLAGS="-O2 -Wno-error -Wno-deprecated-declarations" --prefix=/usr/local --with-rdp \
         --without-vnc --without-ssh --without-telnet --disable-kubernetes --disable-guacenc --without-terminal \
         --without-pango --without-pulse --without-vorbis --with-freerdp-plugin-dir=/usr/local/lib/freerdp3
     make && sudo make install && sudo ldconfig
     ```
     `./configure` must list **RDP** as enabled. The patch is needed with FreeRDP 3 (without it guacd's RDP process
     crashes before connecting); the two `-W` flags are for glibc 2.43 and FreeRDP 3.33's deprecation warnings.
   * **Give RDP a certificate** (GNOME needs one; it never leaves this PC):
     ```sh
     d=~/.local/share/gnome-remote-desktop; mkdir -p "$d"
     openssl req -new -newkey rsa:3072 -days 3650 -nodes -x509 -subj "/CN=$(hostname) GNOME Remote Desktop" \
         -keyout "$d/rdp-tls.key" -out "$d/rdp-tls.crt" && chmod 600 "$d/rdp-tls.key"
     grdctl rdp set-tls-cert "$d/rdp-tls.crt"; grdctl rdp set-tls-key "$d/rdp-tls.key"; grdctl rdp disable-view-only
     ```
   * **Install it:** `./pc/linux/install-desktop-view.sh` (as yourself). It checks all of the above, then runs guacd on
     `127.0.0.1:4822` and the viewer on the Tailscale address only, port 6080, as systemd user services
     (`phonebox-guacd`, `phonebox-desk`). With ufw on, allow only the viewer, only from Tailscale:
     `sudo ufw allow in on tailscale0 to any port 6080 proto tcp`. Never allow 3389 or 4822: guacd reaches GNOME's
     RDP server on `127.0.0.1:3389`, where it skips the certificate check (self-signed, this PC only).
   * The viewer has the same controls as on Windows: touch or joystick, the key bar with one-tap Ctrl/Alt/Shift/Super,
     the drawer (GNOME shortcuts: Switch, Overview, Show desktop, Maximize, Snap, virtual desktops, Copy/Paste/Undo,
     Screenshot), Low data / Balanced / Sharp, Fit or 1:1, clipboard, and page buttons. It pauses off screen and
     reconnects by itself. GNOME takes one viewer at a time: opening Desktop View on a second phone takes it over, and
     the first one says so and waits (Retry takes it back) instead of taking it back by itself.
   * **Locked PC:** GNOME ends Desktop Sharing when the PC locks and refuses it until the unlock, so the phone cannot
     show the lock screen. The viewer says *The PC is locked*, offers **Unlock PC**, and reconnects by itself once the
     PC is unlocked (from the phone or at the PC). Unlock PC sends your Desktop Sharing login through the tunnel; the
     server connects with NLA required, so GNOME checks the login, and it unlocks the session
     (`loginctl unlock-session`) only after GNOME has accepted it. A wrong login leaves the PC locked; one try every
     3 s, and 3 wrong logins block unlocking for 5 minutes. Anyone with the Desktop Sharing login can therefore
     unlock this PC over Tailscale, just as they can already see and control it. Keep sleep off (Settings → Power)
     so the PC stays reachable.
   * On an **Xorg** session the installer uses the older route instead: `sudo apt install x11vnc`,
     `x11vnc -storepasswd`, then the same script (x11vnc on `127.0.0.1:5900` + noVNC, services `phonebox-vnc`,
     `phonebox-desk`).
   * `pc/linux/uninstall-desktop-view.sh` removes the services (either route).
3. The layout: `python3 phonebox/apply_layout.py --dry`, then without `--dry`. On Linux it uses
   `phonebox/layout-linux.json`: Ptyxis (Ubuntu's terminal), Files, Resources (system monitor), Settings, Screenshot,
   Overview, virtual desktops with Ctrl+Alt+arrows, mic mute with `wpctl`, Claude Code in a new Ptyxis window, and Linux
   commands on the Network page.
4. Claude Code questions: in PhoneBox's settings turn on **Claude Code permission prompts** (Install hook) and **Answer
   Claude Code's questions on the phone**, then start a new `claude` session.

## Using it

| Do this | How |
|---|---|
| Change page | Touch the dots at the bottom: the tab bar opens for 5 s, tap a name. Or swipe, or press the phone's volume keys |
| Desktop stuck on *Web page not available* | Press **Reload Desktop** on the PC page (the page loads once and never retries by itself) |
| Use a joystick instead of touch | Desktop: open the drawer (› on the left edge) → **Control → Joystick**. Pick the speed under **Joystick speed** |
| Window shortcuts | Desktop drawer: Switch, Task view, Show desktop, snaps, virtual desktops, Copy / Paste / Undo, Clip history |
| Show or hide the Remote page | **Remote page** on the PC page |
| Click / right-click / scroll on the PC | Tap / two-finger tap / two-finger drag on the Desktop picture |
| Ctrl + A (or any shortcut) | Tap **Ctrl** once (it lights up), then press **A**. It releases itself. Tap twice to lock it on, and a third tap releases it |
| Type | ⌨ opens the phone keyboard |
| Save mobile data | **More → Picture → Low data** |
| Bigger picture | **More → Big picture** hides the key bar. The round **✕** in the corner brings it back |
| Close a message | Tap the message bar (✕ on the right). An error card has **Close** and **Reload** |

## Security

> [!WARNING]
> **Anyone on your tailnet who knows the VNC password can see and control your desktop.** VNC passwords are capped at
> 8 characters (a limit of the VNC protocol), so they are far weaker than a normal login and can be guessed by a
> device that can reach port 6080. Tailscale is what keeps everyone else out. Use all 8 characters, don't reuse the
> password, and keep your tailnet to your own devices. If you share your tailnet
> with other people, or a device on it is lost, change the VNC password (TightVNC Service Configuration → Server) or
> use [Tailscale ACLs](https://tailscale.com/kb/1018/acls) to allow only your phone to reach port 6080.

* **Tailscale is the only way in.** The bridge binds to the Tailscale address only, checks that every client is in
  100.64.0.0/10, and the firewall rule allows only the Tailscale adapter. No router port forwarding, no public ports.
* **VNC never faces the network:** TightVNC listens on 127.0.0.1 only and has no firewall rule.
* **The VNC password is never stored** by this project. It stays in the viewer's memory until the app restarts.
* **Traffic is encrypted** by Tailscale (WireGuard). The viewer uses plain `http://` inside that tunnel.
* **The PhoneBox settings page stays on 127.0.0.1.**
* **Claude Code safeguards are unchanged:** approvals still need your tap, and nothing is auto-approved.
* **No secrets in this repo.** `layout.json` has a `{DESK_URL}` placeholder that `apply_layout.py` fills in.

Found a security problem? See [SECURITY.md](SECURITY.md).

## Troubleshooting

| Problem | Fix |
|---|---|
| Desktop shows *Web page not available* | The phone's Tailscale was off (or the PC asleep) when the page loaded. Turn Tailscale on, then press **Reload Desktop** on the PC page |
| Desktop shows *Failed to connect* | Is Tailscale on for both devices? Is the bridge task running (`Get-ScheduledTask "PhoneBox Desktop View bridge"`)? Check `pc\logs\bridge.log` |
| Password rejected | Re-set the Primary password in TightVNC Service Configuration (8 characters at most) |
| Picture is slow on mobile data | **More → Picture → Low data** |
| `apply_layout.py` can't read the Tailscale address | Start Tailscale and sign in, or pass `--desk-url http://<tailscale-ip>:6080/desk.html` |
| Quota rings say *No data* | Run `claude` once in a terminal, so the command-line sign-in refreshes |
| A Terminal button does nothing | It opens `powershell.exe`. Change the shortcut in PhoneBox settings if you prefer Windows Terminal (`wt.exe`) |

## Uninstall

These steps remove everything listed in [What it installs and changes](#what-it-installs-and-changes).

1. Undo the layout (only if you installed it). This puts back the PhoneBox config saved before the layout:
   ```powershell
   python phonebox\restore_config.py phonebox\backups\<file>.json
   ```
2. Remove the sign-in task and the firewall rule. As administrator:
   ```powershell
   powershell -ExecutionPolicy Bypass -File pc\uninstall-desktop-view.ps1
   ```
3. Uninstall **TightVNC** from **Settings → Apps**. This also removes its service.
4. Delete this folder, including `pc\logs\` and `phonebox\backups\`.

To check that nothing is left listening, run this. Neither 5900 nor 6080 should appear:

```powershell
Get-NetTCPConnection -State Listen -LocalPort 5900,6080 -ErrorAction SilentlyContinue
```

On **Ubuntu**: `pc/linux/uninstall-desktop-view.sh` removes the Desktop View services (it prints how to remove guacd
and turn off GNOME's RDP server too), `python3 phonebox/restore_config.py phonebox/backups/<file>.json` undoes the
layout, and `ss -ltn | grep -E ':(4822|5900|6080)\b'` should then print nothing.

## Project layout

```
phonebox-remote-workstation/
├── pc/
│   ├── bridge.py                  # keeps the Desktop View server running (sign-in task)
│   ├── desk_server.py             # Tailscale-only WebSocket bridge + viewer web server (+ page buttons)
│   ├── reload_desk.py             # "Reload Desktop" button: makes the phone load Desktop View again
│   ├── toggle_page.py             # "Remote page" button: shows or hides a page from the phone
│   ├── install-desktop-view.ps1   # one-time admin setup (TightVNC, firewall rule, sign-in task)
│   ├── uninstall-desktop-view.ps1
│   ├── linux/                     # Ubuntu Desktop View (systemd user services)
│   │   ├── install-desktop-view.sh / uninstall-desktop-view.sh
│   │   ├── desk_rdp_server.py     # Wayland: Tailscale-only viewer + WebSocket tunnel to guacd (GNOME RDP)
│   │   ├── guacd-1.6.0-freerdp3-postconnect.patch  # makes guacd 1.6.0 work with FreeRDP 3
│   │   └── web/                   # desk.html / desk-rdp.js / desk-rdp.css + guacamole-common.js 1.6.0 (Apache-2.0)
│   ├── noVNC/                     # noVNC 1.7.0 (MPL-2.0) + desk.html / desk.js (the touch viewer)
│   └── websockify-src/            # websockify 0.13.0 (LGPL-3.0)
├── phonebox/
│   ├── layout.json                # the 7 pages (Remote hidden at first) and their 32 buttons
│   ├── layout-linux.json          # Ubuntu versions of the buttons and Network widgets
│   ├── apply_layout.py            # installs the layout (with a backup); Windows or Linux
│   └── restore_config.py          # puts a backup back
└── docs/screenshots/
```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

* The code in this repository is released under the **MIT License**. See [LICENSE](LICENSE).
* Bundled third-party code keeps its own licenses: **noVNC** (MPL-2.0) and **websockify** (LGPL-3.0).
* Separately installed software has its own terms: **TightVNC** (GPL-2.0, installed separately) and **PhoneBox** (MIT, separate project).
* Details are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Acknowledgements

[PhoneBox](https://github.com/ersinkoc/phonebox) by Ersin Koç · [noVNC](https://github.com/novnc/noVNC) ·
[websockify](https://github.com/novnc/websockify) · [TightVNC](https://www.tightvnc.com) by GlavSoft ·
[Tailscale](https://tailscale.com)

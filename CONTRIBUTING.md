# Contributing

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with the **Bug report** template. Please include:

* Windows version, Android version, PhoneBox version, Python version;
* what you did, what you expected, and what happened;
* the last lines of `pc/logs/bridge.log` and `pc/logs/websockify.log`, if Desktop View is involved.

**Never paste passwords, tokens, your PhoneBox config or your Tailscale IP** into an issue.

## Making a change

1. Fork the repo and create a branch: `git checkout -b fix/short-description`.
2. Keep changes small and focused. One pull request = one topic.
3. Test what you touched:
   * **Layout:** `python phonebox/apply_layout.py --dry` must pass its checks (no overlaps, every button known).
   * **Desktop View:** connect from a phone (or a browser on the tailnet). Check that it still pauses off screen and
     reconnects, and that the key bar fits at 851 × 392 and 392 × 851.
   * **PowerShell:** parse-check with
     `[System.Management.Automation.Language.Parser]::ParseFile('pc\install-desktop-view.ps1',[ref]$null,[ref]$e); $e`.
4. Describe in the pull request what changed, why, and how you tested it.

## Ground rules for changes

These keep the project safe for everyone:

* **No public exposure.** Nothing may listen on `0.0.0.0` or outside Tailscale. No port forwarding, no UPnP.
* **No stored secrets.** Never write the VNC password or any token to disk, logs or `layout.json`.
* **Don't weaken safeguards:** no automatic approvals, no disabled firewall or antivirus, no auto-elevation.
* **Each button lives on one page.** `apply_layout.py` and the layout checks rely on that.
* **Keep the look flat:** no glow or heavy shadows. Touch targets are at least 44 px.

## Code style

* Python: standard library only for our own files, 4-space indents, short docstrings that say *why*.
* JavaScript (`desk.js`): plain ES modules, no build step. Keep noVNC's own files unmodified when possible.
* Commit messages: imperative mood, e.g. `Fix key bar overflow on narrow phones`.

By contributing, you agree that your contribution is licensed under the MIT License of this project.

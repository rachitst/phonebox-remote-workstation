"""Reload the Desktop View on the phone.

PhoneBox's web widget loads its page once and never retries, so a page that failed to load (the phone's Tailscale
was off, or the PC was asleep) stays on "Web page not available". Changing the widget's address makes the phone
rebuild its pages, which loads the Desktop View again. This only changes the `r=` number at the end of that address.

Run by the "Reload Desktop" button (PhoneBox shortcut k-reloaddesk), or by hand:  pythonw -I reload_desk.py
Talks only to the PhoneBox agent on this PC (127.0.0.1). The VNC password is asked again after a reload.
"""
import json
import os
import re
import time
import urllib.request

API = "http://127.0.0.1:8765/api/settings"
WIDGET = "dv-screen"
LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reload_desk.log")


def log(msg):
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")
    except OSError:
        pass


def main():
    for attempt in range(3):  # a settings save at the same moment changes the version: read again and retry
        with urllib.request.urlopen(API, timeout=10) as r:
            cfg, ver = json.loads(r.read().decode("utf-8")), r.headers["X-Config-Version"]
        widget = next((w for p in cfg.get("pages", []) for w in p.get("widgets", []) if w.get("id") == WIDGET), None)
        if widget is None:
            log(f"no widget {WIDGET}: nothing to reload")
            return
        url = widget["options"]["url"]
        stamp = str(int(time.time()))
        url = re.sub(r"([?&])r=\d+", r"\g<1>r=" + stamp, url) if re.search(r"[?&]r=\d+", url) \
            else url + ("&" if "?" in url else "?") + "r=" + stamp
        widget["options"]["url"] = url
        body = json.dumps(cfg, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(API, data=body, method="PUT", headers={
            "Content-Type": "application/json", "X-Config-Version": ver})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                log(f"reloaded ({r.status}): {url}")
                return
        except urllib.error.HTTPError as e:
            if e.code != 409:
                raise
    log("gave up: settings kept changing")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # pythonw has no console: keep a note of what went wrong
        log(f"failed: {e!r}")

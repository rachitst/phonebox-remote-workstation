"""Show or hide one PhoneBox page from the phone (the same switch as Settings > Pages > "Shown" on the PC).

Run by the "Remote page" button on the PC page (PhoneBox shortcut k-remotepage):  pythonw -I toggle_page.py remote
Talks only to the PhoneBox agent on this PC (127.0.0.1). Widgets and their settings stay as they are either way.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "http://127.0.0.1:8765/api/settings"
LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "toggle_page.log")


def log(msg):
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")
    except OSError:
        pass


def main(page_id):
    for _ in range(3):  # a settings save at the same moment changes the version: read again and retry
        with urllib.request.urlopen(API, timeout=10) as r:
            cfg, ver = json.loads(r.read().decode("utf-8")), r.headers["X-Config-Version"]
        page = next((p for p in cfg.get("pages", []) if p.get("id") == page_id), None)
        if page is None:
            log(f"no page {page_id!r}")
            return
        page["enabled"] = not page.get("enabled", True)
        body = json.dumps(cfg, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(API, data=body, method="PUT", headers={
            "Content-Type": "application/json", "X-Config-Version": ver})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                log(f"{page_id}: {'shown' if page['enabled'] else 'hidden'} ({r.status})")
                return
        except urllib.error.HTTPError as e:
            if e.code != 409:
                raise
    log("gave up: settings kept changing")


if __name__ == "__main__":
    try:
        main(sys.argv[1] if len(sys.argv) > 1 else "remote")
    except Exception as e:  # pythonw has no console: keep a note of what went wrong
        log(f"failed: {e!r}")

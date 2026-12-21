"""Install the Remote Workstation layout (layout.json) into PhoneBox on this PC.

    python apply_layout.py --dry          show what would change, change nothing
    python apply_layout.py                apply (a backup of your current config is saved first)
    python apply_layout.py --desk-url URL use this Desktop View address instead of the detected one
    python apply_layout.py --force        also on a PhoneBox version this layout was not tested with

What it changes, through PhoneBox's local settings API (http://127.0.0.1:8765, this PC only):
  * pages: the 7 pages from layout.json become your enabled pages. Your other pages are kept, switched off.
  * shortcuts: the 30 buttons the pages use are added (same id = replaced). Your other shortcuts stay.
  * display: theme, accent, page bar and font from layout.json.
Nothing else is touched: Claude Code hooks, rules, pairing, approvals and every other setting stay as they are.

The Desktop page shows http://<this PC's Tailscale IPv4>:6080/desk.html, served by pc/bridge.py on Windows and by
pc/linux/install-desktop-view.sh's services on Ubuntu.

On Linux it also reads layout-linux.json: the same pages, with Ubuntu (GNOME) programs and keys on the buttons and
Linux commands in the Network page's two text widgets. Pass --os windows or --os linux to choose by hand.
"""
import argparse
import copy
import json
import os
import subprocess
import sys
import time
import urllib.request

API = "http://127.0.0.1:8765/api/settings"
INFO = "http://127.0.0.1:8765/api/info"
# /api/settings follows the panel and can change between PhoneBox versions, so only these are applied without --force.
TESTED_VERSIONS = {"0.11.7", "0.11.8"}
HERE = os.path.dirname(os.path.abspath(__file__))
TAILSCALE = r"C:\Program Files\Tailscale\tailscale.exe"


def get():
    with urllib.request.urlopen(API, timeout=10) as r:
        return json.loads(r.read().decode("utf-8")), r.headers["X-Config-Version"]


def put(cfg, ver):
    body = json.dumps(cfg, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(API, data=body, method="PUT",
                                 headers={"Content-Type": "application/json", "X-Config-Version": ver})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status


def phonebox_version():
    with urllib.request.urlopen(INFO, timeout=10) as r:
        return json.load(r).get("version", "")


def tailscale_ip():
    exe = TAILSCALE if os.path.exists(TAILSCALE) else "tailscale"
    try:
        out = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, timeout=15).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return next((l.strip() for l in out.splitlines() if l.strip().startswith("100.")), None)


def pythonw():
    """pythonw.exe next to the Python running this script (no console window for the PC-side buttons); on Linux python3."""
    if os.name != "nt":
        return sys.executable or "python3"
    w = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    return w if os.path.exists(w) else "pythonw.exe"


def for_linux(layout, over):
    """layout.json with the Ubuntu buttons and widget options from layout-linux.json put over it (same ids)."""
    layout = copy.deepcopy(layout)
    by_id = {s["id"]: s for s in layout["shortcuts"]}
    for sid, fields in over.get("shortcuts", {}).items():
        assert sid in by_id, f"layout-linux.json changes a button layout.json does not have: {sid}"
        by_id[sid].update(fields)
        if "cmd" in fields and not fields["cmd"].startswith("builtin:") and "args" not in fields:
            by_id[sid].pop("args", None)  # a program that replaced a key combo takes no key arguments
    widgets = {f"{p['id']}/{w['id']}": w for p in layout["pages"] for w in p["widgets"]}
    for key, opts in over.get("widgets", {}).items():
        assert key in widgets, f"layout-linux.json changes a widget layout.json does not have: {key}"
        widgets[key].setdefault("options", {}).update(opts)
    return layout


def build(cfg, layout, desk_url):
    new = copy.deepcopy(cfg)
    pc_dir = os.path.normpath(os.path.join(HERE, "..", "pc"))
    pages = copy.deepcopy(layout["pages"])
    for p in pages:
        for w in p["widgets"]:
            o = w.get("options", {})
            if o.get("url") == "{DESK_URL}":
                o["url"] = desk_url
    ours = {p["id"] for p in pages}
    rest = [p for p in cfg.get("pages", []) if p.get("id") not in ours]
    for p in rest:
        p["enabled"] = False
    new["pages"] = pages + rest

    by_id = {s["id"]: copy.deepcopy(s) for s in layout["shortcuts"]}
    for s in by_id.values():  # the Reload Desktop and Remote page buttons run scripts in this repository's pc folder
        for k in ("cmd", "args"):
            if isinstance(s.get(k), str):
                s[k] = s[k].replace("{PYTHONW}", pythonw()).replace("{PC_DIR}", pc_dir)
    kept = [s for s in cfg.get("shortcuts", []) if s.get("id") not in by_id]
    new["shortcuts"] = kept + list(by_id.values())

    new.setdefault("display", {}).update(copy.deepcopy(layout.get("display", {})))
    return new


def check(layout):
    known = {s["id"] for s in layout["shortcuts"]}
    for p in layout["pages"]:
        cells = set()
        for w in p["widgets"]:
            c = {(x, y) for x in range(w["x"], w["x"] + w["w"]) for y in range(w["y"], w["y"] + w["h"])}
            assert all(x < 12 and y < 6 for x, y in c), f"{p['id']}/{w['id']} is outside the 12x6 grid"
            assert not c & cells, f"{p['id']}/{w['id']} overlaps another widget"
            cells |= c
            o = w.get("options", {})
            for i in o.get("ids", []) + ([o["id"]] if w["type"] == "button" else []):
                assert i in known, f"button {i} on {p['id']} has no shortcut"


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dry", action="store_true", help="show the plan, change nothing")
    ap.add_argument("--desk-url", help="Desktop View address (default: http://<Tailscale IPv4>:6080/desk.html)")
    ap.add_argument("--force", action="store_true", help="apply even on an untested PhoneBox version")
    ap.add_argument("--os", choices=["windows", "linux"], help="which computer's buttons to install (default: this one's)")
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    with open(os.path.join(HERE, "layout.json"), encoding="utf-8") as f:
        layout = json.load(f)
    target = args.os or ("windows" if os.name == "nt" else "linux")
    if target == "linux":
        with open(os.path.join(HERE, "layout-linux.json"), encoding="utf-8") as f:
            layout = for_linux(layout, json.load(f))
    check(layout)
    print("Buttons for:", "Ubuntu / Linux" if target == "linux" else "Windows")

    desk_url = args.desk_url
    if not desk_url:
        ip = tailscale_ip()
        if not ip:
            sys.exit("Could not read this PC's Tailscale address. Is Tailscale running and signed in? "
                     "Or pass --desk-url http://<address>:6080/desk.html")
        desk_url = f"http://{ip}:6080/desk.html"

    try:
        version = phonebox_version()
    except OSError as e:
        sys.exit(f"PhoneBox's agent did not answer at {INFO} ({e}). Is the PhoneBox agent running?")
    if version not in TESTED_VERSIONS:
        note = (f"PhoneBox {version or '(unknown version)'} is not a version this layout was tested with "
                f"({', '.join(sorted(TESTED_VERSIONS))}).")
        if not (args.force or args.dry):
            sys.exit(note + " Try --dry first, then --force to apply anyway (a backup is still saved).")
        print("Note:", note)
    print("PhoneBox", version)

    try:
        cfg, ver = get()
    except OSError as e:
        sys.exit(f"PhoneBox's settings API did not answer at {API} ({e}). Is the PhoneBox agent running?")

    new = build(cfg, layout, desk_url)
    for p in new["pages"]:
        if p.get("enabled", True):
            print(f"{p.get('icon', '')} {p['title']}: " + ", ".join(w["type"] for w in p["widgets"]))
    print("Desktop View address:", desk_url)
    if args.dry:
        print("Dry run: nothing changed.")
        return

    os.makedirs(os.path.join(HERE, "backups"), exist_ok=True)
    path = os.path.join(HERE, "backups", time.strftime("config-%Y%m%d-%H%M%S.json"))
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=1)
    print("Backup of your previous config:", path)
    print("Saved, HTTP", put(new, ver))
    print("To undo: python restore_config.py", json.dumps(path))


if __name__ == "__main__":
    main()

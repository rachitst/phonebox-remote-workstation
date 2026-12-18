"""Put a saved PhoneBox config back (for example a backup made by apply_layout.py).

    python restore_config.py backups/config-20261219-021500.json
"""
import json
import sys
import urllib.request

API = "http://127.0.0.1:8765/api/settings"


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    with open(sys.argv[1], encoding="utf-8") as f:
        body = f.read()
    json.loads(body)  # refuse a broken file before sending it
    with urllib.request.urlopen(API, timeout=10) as r:
        ver = r.headers["X-Config-Version"]
    req = urllib.request.Request(API, data=body.encode("utf-8"), method="PUT",
                                 headers={"Content-Type": "application/json", "X-Config-Version": ver})
    with urllib.request.urlopen(req, timeout=15) as r:
        print("Restored, HTTP", r.status)


if __name__ == "__main__":
    main()

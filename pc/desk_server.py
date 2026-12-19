"""PhoneBox Desktop View server: noVNC web files + WebSocket -> VNC proxy, in ONE process (threads).

Why not plain `python -m websockify`: on Windows websockify starts a new Python process for every connection
(multiprocessing), and idle browser keep-alive connections keep those processes alive for a long time, and they
outlive the listener when it restarts. This uses websockify's own threaded server (LibProxyServer) instead, and:
  - fills in `unix_listen`, which websockify 0.13.0's LibProxyServer forgets (its WebSocket proxy crashes without it);
  - closes idle HTTP keep-alive connections after 20 s (a WebSocket session has no idle limit);
  - serves files only (no directory listings);
  - answers only Tailscale (100.64.0.0/10) and loopback clients, in addition to the Windows Firewall rule;
  - sends no WebSocket heartbeat (websockify's ping can break a busy session; see HEARTBEAT_SECONDS);
  - POST /pb/page/next and /pb/page/prev (the Desktop View's page buttons) ask the PhoneBox agent on this PC
    (127.0.0.1:8765/api/goto/next|prev) to turn the phone's page. Nothing else reaches the agent. The request must
    carry X-PhoneBox-Desk: 1, which another web page cannot send here without a CORS preflight this server never answers.

Usage: desk_server.py <listen-ip> <port> <web-dir> <vnc-host:port>
"""
import ipaddress
import logging
import os
import sys
import urllib.request

from websockify.websocketproxy import LibProxyServer, ProxyRequestHandler

ALLOWED = [ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("127.0.0.0/8")]
IDLE_HTTP_SECONDS = 20
# No WebSocket heartbeat: websockify 0.13.0's ping() shares its "unsent message" slot with screen data, so a ping that
# fires while a large update is still flushing raises ValueError and ends the session (read from its code; a precaution).
# Tailscale keeps its own tunnel alive, and noVNC traffic is never idle for long while the view is open.
HEARTBEAT_SECONDS = 0
AGENT = "http://127.0.0.1:8765"
PAGE_STEPS = {"/pb/page/next": "/api/goto/next", "/pb/page/prev": "/api/goto/prev"}


class DeskHandler(ProxyRequestHandler):
    timeout = IDLE_HTTP_SECONDS  # socket timeout while speaking plain HTTP (idle keep-alive ends here)

    def handle_upgrade(self):
        self.connection.settimeout(None)  # a desktop session may sit idle for any time
        super().handle_upgrade()

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-cache")  # revalidate (cheap 304s) so viewer updates reach the phone
        super().end_headers()

    def do_POST(self):
        target = PAGE_STEPS.get(self.path.split("?", 1)[0])
        if not target or self.headers.get("X-PhoneBox-Desk") != "1":
            self.send_error(404)
            return
        ok = False
        try:
            with urllib.request.urlopen(urllib.request.Request(AGENT + target, data=b"", method="POST"), timeout=3) as r:
                ok = r.status < 300
        except Exception as e:
            logging.getLogger("desk").warning("page step %s failed: %s", target, e)
        self.send_response(204 if ok else 502)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_error(self, format, *args):
        if args and isinstance(args[0], TimeoutError):
            return  # an idle keep-alive connection closed on schedule: not an error
        super().log_error(format, *args)

    def handle(self):
        try:
            super().handle()
        except (TimeoutError, ConnectionError, OSError):
            pass  # idle keep-alive closed, or the phone went away


class DeskServer(LibProxyServer):
    daemon_threads = True
    allow_reuse_address = False  # never share the port with another listener

    def __init__(self, **kw):
        super().__init__(**kw)
        self.unix_listen = None
        self.file_only = True

    def verify_request(self, request, client_address):
        try:
            ip = ipaddress.ip_address(client_address[0])
        except ValueError:
            return False
        return any(ip in net for net in ALLOWED)

    def handle_error(self, request, client_address):
        logging.getLogger("desk").warning("connection error from %s: %s", client_address[0], sys.exc_info()[1])


def main():
    listen_ip, port, web, target = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
    target_host, target_port = target.rsplit(":", 1)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stdout)
    logging.getLogger("desk").info("desk server on %s:%d (web %s) -> %s, threaded", listen_ip, port, web, target)
    server = DeskServer(RequestHandlerClass=DeskHandler, listen_host=listen_ip, listen_port=port, web=os.path.abspath(web),
                        target_host=target_host, target_port=int(target_port), heartbeat=HEARTBEAT_SECONDS or None)
    server.serve_forever()


if __name__ == "__main__":
    main()

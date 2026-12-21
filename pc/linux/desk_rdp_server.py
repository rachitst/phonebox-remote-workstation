"""PhoneBox Desktop View for Ubuntu on Wayland: the touch viewer + a Guacamole WebSocket tunnel, in ONE process.

On Wayland there is no X11 screen for x11vnc, so this route uses GNOME's own RDP server (Desktop Sharing):

    phone (Tailscale) --WebSocket--> this server <ip>:6080 --TCP--> guacd 127.0.0.1:4822 --RDP--> 127.0.0.1:3389

  - serves pc/linux/web (desk.html, desk-rdp.js, Apache's guacamole-common.js): files only, no directory listings;
  - answers only Tailscale (100.64.0.0/10) and loopback clients, and is meant to be bound to the Tailscale address;
  - GET /tunnel is a Guacamole WebSocket tunnel (sub-protocol "guacamole"). The page sends the RDP username and
    password INSIDE the tunnel, after it opens (never in the URL), as the internal instruction "pb-connect". They are
    passed to guacd's "connect" and dropped; they are never logged or written anywhere;
  - only the instructions a viewer needs are passed on to guacd (keys, mouse, touch, size, clipboard, sync ...);
    drive, printer, audio, recording and Wake-on-LAN stay off in every connection;
  - POST /pb/page/next and /pb/page/prev (the viewer's page buttons) ask the PhoneBox agent on this PC
    (127.0.0.1:8765/api/goto/next|prev) to turn the phone's page, like pc/desk_server.py on Windows. The request must
    carry X-PhoneBox-Desk: 1, which another web page cannot send here without a CORS preflight this server never answers.
  - GET /pb/locked (same header) answers {"locked": true|false}: GNOME ends Desktop Sharing while the screen is locked
    and refuses it until it is unlocked, so the viewer asks this to say so and to reconnect after the unlock.
  - "pb-unlock" (sent inside the tunnel like pb-connect, with the same login) unlocks the locked screen, but only after
    GNOME has accepted that login: the server connects through guacd with NLA required, and GNOME checks the
    username and password before it refuses a locked session. Only that refusal counts as a correct login; a wrong
    login, no answer or any other result leaves the PC locked. At most one try every 3 s, and 3 wrong logins block
    unlocking for 5 minutes.

The RDP hop runs on this PC only (127.0.0.1:3389) and skips the certificate check (GNOME's self-signed certificate);
the phone's hop runs inside Tailscale's encrypted tunnel.

Usage: desk_rdp_server.py <listen-ip> <port> <web-dir> <guacd-host:port> <rdp-host:port>
"""
import base64
import codecs
import hashlib
import ipaddress
import logging
import os
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ALLOWED = [ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("127.0.0.0/8")]
IDLE_HTTP_SECONDS = 20
WS_IDLE_SECONDS = 30          # the page pings the tunnel every half second; silence this long means it is gone
FIRST_FRAME_SECONDS = 12      # guacd must send picture data within this time (its join "sync" comes before any)
PICTURE = {"img", "png", "jpeg", "blob"}
MAX_TUNNELS = 2               # one per phone
MAX_MESSAGE = 4 * 1024 * 1024 # a WebSocket message from the page (clipboard text is the largest)
AGENT = "http://127.0.0.1:8765"
PAGE_STEPS = {"/pb/page/next": "/api/goto/next", "/pb/page/prev": "/api/goto/prev"}
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

# Guacamole status codes (guacamole-common-js Guacamole.Status.Code), sent as the WebSocket close reason
SUCCESS, SERVER_BUSY, UPSTREAM_TIMEOUT, UPSTREAM_ERROR = 0x0000, 0x0201, 0x0202, 0x0203
UPSTREAM_NOT_FOUND, CLIENT_BAD_REQUEST, CLIENT_TIMEOUT = 0x0207, 0x0300, 0x0308
CLIENT_UNAUTHORIZED, CLIENT_FORBIDDEN, CLIENT_TOO_MANY = 0x0301, 0x0303, 0x031D
SESSION_CONFLICT, SESSION_CLOSED = 0x0209, 0x020B   # GNOME refusing or ending a session (one viewer; locked screen)

UNLOCK_CHECK_SECONDS = 12     # how long GNOME may take to accept the login and refuse the locked session
UNLOCK_MIN_GAP = 3            # seconds between unlock tries
UNLOCK_MAX_FAILS, UNLOCK_BLOCK_SECONDS = 3, 300

# what the page may send to guacd; everything else is dropped
PASS_TO_GUACD = {"key", "mouse", "touch", "size", "sync", "nop", "clipboard", "blob", "end", "ack", "disconnect"}

log = logging.getLogger("desk")
tunnels = threading.BoundedSemaphore(MAX_TUNNELS)


class UnlockLimit:
    """Rate limit for unlock tries (wrong logins block unlocking for a while)."""

    def __init__(self):
        self.lock = threading.Lock()
        self.last = 0.0
        self.fails = 0
        self.blocked_until = 0.0

    def try_start(self):
        with self.lock:
            now = time.monotonic()
            if now < self.blocked_until or now - self.last < UNLOCK_MIN_GAP:
                return False
            self.last = now
            return True

    def failed(self):
        with self.lock:
            self.fails += 1
            if self.fails >= UNLOCK_MAX_FAILS:
                self.fails = 0
                self.blocked_until = time.monotonic() + UNLOCK_BLOCK_SECONDS
                log.warning("%d wrong logins: unlocking blocked for %d s", UNLOCK_MAX_FAILS, UNLOCK_BLOCK_SECONDS)

    def succeeded(self):
        with self.lock:
            self.fails = 0


unlock_limit = UnlockLimit()


# ---------------------------------------------------------------- Guacamole protocol
def instruction(*elements):
    """One Guacamole instruction: LENGTH.VALUE,...; (lengths count Unicode code points, as Python's len does)."""
    return ",".join(f"{len(e)}.{e}" for e in map(str, elements)) + ";"


class Splitter:
    """Cuts a stream of Guacamole instructions at instruction boundaries."""

    def __init__(self):
        self.buf = ""

    def feed(self, text):
        """Adds text; returns the complete instructions so far, as (raw text, [elements]) pairs."""
        self.buf += text
        out, start = [], 0
        while True:
            pos, elements = start, []
            while True:
                dot = self.buf.find(".", pos)
                if dot < 0:
                    break
                digits = self.buf[pos:dot]
                if not digits.isdigit() or len(digits) > 9:
                    raise ValueError("malformed instruction")
                end = dot + 1 + int(digits)
                if end >= len(self.buf):
                    dot = -1
                    break
                elements.append(self.buf[dot + 1:end])
                term = self.buf[end]
                pos = end + 1
                if term == ";":
                    break
                if term != ",":
                    raise ValueError("malformed instruction")
            if dot < 0:
                break
            out.append((self.buf[start:pos], elements))
            start = pos
        self.buf = self.buf[start:]
        if len(self.buf) > MAX_MESSAGE:
            raise ValueError("instruction too long")
        return out


def read_instruction(sock, splitter, pending, decoder):
    """The next instruction from guacd during the handshake (blocking, with the socket's timeout)."""
    while not pending:
        data = sock.recv(65536)
        if not data:
            raise ConnectionError("guacd closed the connection")
        pending.extend(splitter.feed(decoder.decode(data)))
    return pending.pop(0)


# ---------------------------------------------------------------- WebSocket (RFC 6455, server side, text frames)
class WebSocket:
    def __init__(self, sock):
        self.sock = sock
        self.lock = threading.Lock()
        self.closed = False

    def _read(self, n):
        data = b""
        while len(data) < n:
            chunk = self.sock.recv(n - len(data))
            if not chunk:
                raise ConnectionError("closed")
            data += chunk
        return data

    def _frame(self):
        b1, b2 = self._read(2)
        fin, opcode, masked, length = b1 & 0x80, b1 & 0x0F, b2 & 0x80, b2 & 0x7F
        if not masked:
            raise ValueError("unmasked frame from the page")
        if length == 126:
            length = struct.unpack(">H", self._read(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._read(8))[0]
        if length > MAX_MESSAGE:
            raise ValueError("message too large")
        mask = self._read(4)
        payload = bytearray(self._read(length))
        for i in range(length):
            payload[i] ^= mask[i % 4]
        return bool(fin), opcode, bytes(payload)

    def receive(self):
        """The next text message, or None when the page closed the socket."""
        parts, kind = [], None
        while True:
            fin, opcode, payload = self._frame()
            if opcode == 0x8:
                self.close()
                return None
            if opcode == 0x9:
                self._send(0xA, payload)
                continue
            if opcode == 0xA:
                continue
            if opcode in (0x1, 0x2):
                kind, parts = opcode, [payload]
            elif opcode == 0x0 and kind is not None:
                parts.append(payload)
            else:
                raise ValueError("unexpected frame")
            if sum(map(len, parts)) > MAX_MESSAGE:
                raise ValueError("message too large")
            if fin:
                return b"".join(parts).decode("utf-8")

    def _send(self, opcode, payload):
        header = bytes([0x80 | opcode])
        n = len(payload)
        if n < 126:
            header += bytes([n])
        elif n < 65536:
            header += bytes([126]) + struct.pack(">H", n)
        else:
            header += bytes([127]) + struct.pack(">Q", n)
        with self.lock:
            if self.closed and opcode != 0x8:
                raise ConnectionError("closed")
            self.sock.sendall(header + payload)

    def send_text(self, text):
        self._send(0x1, text.encode("utf-8"))

    def close(self, status=None):
        """Closes the socket; a Guacamole status code goes in the close reason, where the page reads it."""
        if self.closed:
            return
        try:
            body = struct.pack(">H", 1000) + (str(status).encode() if status is not None else b"")
            self._send(0x8, body)
        except OSError:
            pass
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


# ---------------------------------------------------------------- one Desktop View session
class Tunnel:
    def __init__(self, ws, guacd, rdp, peer):
        self.ws, self.guacd_addr, self.rdp_addr, self.peer = ws, guacd, rdp, peer
        self.guacd = None
        self.synced = False

    def run(self):
        self.ws.sock.settimeout(WS_IDLE_SECONDS)
        # the first instruction opens the tunnel in the page (Guacamole.WebSocketTunnel waits for its UUID)
        self.ws.send_text(instruction("", str(uuid.uuid4())))
        kind, request = self.wait_for_request()
        if request is None:
            return
        if kind == "pb-unlock":
            try:
                self.unlock(request)
            finally:
                request.clear()
            return
        try:
            self.guacd, leftover = self.handshake(request)
        except (OSError, ConnectionError) as e:
            log.warning("guacd not reachable at %s:%d: %s", *self.guacd_addr, e)
            self.ws.close(UPSTREAM_NOT_FOUND)
            return
        except Exception as e:  # noqa: BLE001 - any handshake failure ends this session only
            log.warning("guacd handshake failed: %s", e)
            self.ws.close(UPSTREAM_ERROR)
            return
        finally:
            request.clear()  # the password is not kept past the handshake
        log.info("desktop session started for %s", self.peer)
        threading.Thread(target=self.pump_from_guacd, args=(leftover,), daemon=True).start()
        watchdog = threading.Timer(FIRST_FRAME_SECONDS, self.no_first_frame)
        watchdog.daemon = True
        watchdog.start()
        try:
            self.pump_from_page()
        finally:
            watchdog.cancel()

    def no_first_frame(self):
        """guacd accepted the connection but never sent a picture (its RDP process failed): tell the page."""
        if not self.synced and not self.ws.closed:
            log.warning("no picture from guacd within %d s; closing the session", FIRST_FRAME_SECONDS)
            self.ws.close(UPSTREAM_TIMEOUT)
            self.close_guacd()

    def wait_for_request(self):
        """Answers the page's pings until it sends pb-connect or pb-unlock (username, password, width, height, dpi,
        depth); returns (kind, request), or (None, None) if the page left or sent something invalid."""
        splitter = Splitter()
        deadline = time.monotonic() + WS_IDLE_SECONDS
        while time.monotonic() < deadline:
            text = self.ws.receive()
            if text is None:
                return None
            for raw, el in splitter.feed(text):
                if el[:2] == ["", "ping"]:
                    self.ws.send_text(raw)
                elif el[:2] in (["", "pb-connect"], ["", "pb-unlock"]):
                    try:
                        width, height, dpi, depth = (int(v) for v in el[4:8])
                        valid = (len(el) == 8 and 320 <= width <= 8192 and 240 <= height <= 8192 and 48 <= dpi <= 480
                                 and depth in (16, 24, 32) and 0 < len(el[2]) <= 256 and 0 < len(el[3]) <= 256)
                    except ValueError:
                        valid = False
                    if not valid:
                        self.ws.close(CLIENT_BAD_REQUEST)
                        return None, None
                    return el[1], {"username": el[2], "password": el[3], "width": str(width), "height": str(height),
                                   "dpi": str(dpi), "color-depth": str(depth)}
        self.ws.close(CLIENT_TIMEOUT)
        return None, None

    def unlock(self, request):
        """Unlocks the locked screen once GNOME has accepted the login (see the module notes). Closes the tunnel with
        SUCCESS when the screen is unlocked; otherwise with the reason, and the screen stays locked."""
        if not unlock_limit.try_start():
            self.ws.close(CLIENT_TOO_MANY)
            return
        if screen_locked() is not True:
            self.ws.close(SUCCESS)  # nothing to unlock
            return
        request["security"] = "nla"  # the login must be checked by GNOME (NLA), never skipped
        try:
            self.guacd, leftover = self.handshake(request)
        except Exception as e:  # noqa: BLE001
            log.warning("unlock: guacd handshake failed: %s", e)
            self.ws.close(UPSTREAM_ERROR)
            return
        verdict = None
        try:
            self.guacd.settimeout(1)
            splitter, decoder = Splitter(), leftover[1]
            pending = splitter.feed(leftover[0])
            deadline = time.monotonic() + UNLOCK_CHECK_SECONDS
            while verdict is None and time.monotonic() < deadline:
                for _, el in pending:
                    if el and el[0] == "error":
                        code = int(el[2]) if len(el) > 2 and el[2].isdigit() else UPSTREAM_ERROR
                        verdict = "accepted" if code in (SESSION_CLOSED, SESSION_CONFLICT) else code
                        break
                    if el and el[0] in PICTURE:
                        verdict = "already-unlocked"  # a picture means GNOME is sharing: the screen is not locked
                        break
                pending = []
                if verdict is None:
                    try:
                        data = self.guacd.recv(65536)
                    except socket.timeout:
                        continue
                    if not data:
                        verdict = UPSTREAM_ERROR
                        break
                    pending = splitter.feed(decoder.decode(data))
        except (OSError, ValueError) as e:
            log.warning("unlock: reading guacd failed: %s", e)
            verdict = UPSTREAM_ERROR
        finally:
            self.close_guacd()
        if verdict is None:
            log.warning("unlock from %s: GNOME did not answer within %d s; still locked", self.peer, UNLOCK_CHECK_SECONDS)
            self.ws.close(UPSTREAM_TIMEOUT)
        elif verdict == "already-unlocked":
            self.ws.close(SUCCESS)
        elif verdict == "accepted":
            unlock_limit.succeeded()
            ok = unlock_session()
            log.warning("unlock from %s: login accepted by GNOME; screen %s", self.peer, "unlocked" if ok else "NOT unlocked")
            self.ws.close(SUCCESS if ok else UPSTREAM_ERROR)
        else:
            if verdict in (CLIENT_UNAUTHORIZED, CLIENT_FORBIDDEN):
                unlock_limit.failed()
                log.warning("unlock from %s refused: wrong login", self.peer)
            else:
                log.warning("unlock from %s: GNOME answered %#06x; still locked", self.peer, verdict)
            self.ws.close(verdict)

    def handshake(self, request):
        sock = socket.create_connection(self.guacd_addr, timeout=10)
        try:
            splitter, pending, decoder = Splitter(), [], codecs.getincrementaldecoder("utf-8")()
            sock.sendall(instruction("select", "rdp").encode())
            raw, args = read_instruction(sock, splitter, pending, decoder)
            if not args or args[0] != "args":
                raise ValueError(f"expected args from guacd, got {args[0] if args else 'nothing'}")
            names = args[1:]
            values = {
                "hostname": self.rdp_addr[0], "port": str(self.rdp_addr[1]),
                "security": "any", "ignore-cert": "true",       # 127.0.0.1 only; GNOME's self-signed certificate
                "disable-audio": "true", "enable-audio-input": "", "enable-printing": "", "enable-drive": "",
                "create-drive-path": "", "disable-download": "true", "disable-upload": "true",
                "recording-path": "", "create-recording-path": "", "wol-send-packet": "",
                "resize-method": "", "client-name": "PhoneBox", "read-only": "",
                **request,
            }
            # the first value answers guacd's protocol version; the rest follow its parameter list
            connect = [names[0] if names and names[0].startswith("VERSION_") else ""]
            connect += [values.get(n, "") for n in names[1:]] if connect[0] else [values.get(n, "") for n in names]
            for line in (instruction("size", request["width"], request["height"], request["dpi"]),
                         instruction("audio"), instruction("video"),
                         instruction("image", "image/png", "image/jpeg", "image/webp"),
                         instruction("timezone", time.tzname[0] if time.tzname else "UTC"),
                         instruction("connect", *connect)):
                sock.sendall(line.encode())
            connect.clear()
            values.clear()
            raw, el = read_instruction(sock, splitter, pending, decoder)
            if el[0] == "error":
                self.ws.send_text(raw)  # the page shows guacd's message and code
                raise ValueError(f"guacd refused the connection: {el[2] if len(el) > 2 else ''}")
            if el[0] != "ready":
                raise ValueError(f"expected ready from guacd, got {el[0]}")
            sock.settimeout(None)
            return sock, ("".join(r for r, _ in pending) + splitter.buf, decoder)
        except BaseException:
            sock.close()
            raise

    def pump_from_guacd(self, leftover):
        """guacd -> page, whole instructions per WebSocket message."""
        leftover, decoder = leftover
        splitter = Splitter()
        status = None
        try:
            done = splitter.feed(leftover)
            if done:
                self.ws.send_text("".join(r for r, _ in done))
            while True:
                data = self.guacd.recv(65536)
                if not data:
                    break
                done = splitter.feed(decoder.decode(data))
                if done:
                    if not self.synced and any(el and el[0] in PICTURE for _, el in done):
                        self.synced = True
                    self.ws.send_text("".join(r for r, _ in done))
                    # guacd reported a failure (e.g. wrong login): end the tunnel now, with its status code
                    err = next((el for _, el in done if el and el[0] == "error"), None)
                    if err is not None:
                        status = int(err[2]) if len(err) > 2 and err[2].isdigit() else UPSTREAM_ERROR
                        break
        except (OSError, ValueError, ConnectionError):
            status = UPSTREAM_ERROR
        self.ws.close(status)
        self.close_guacd()

    def pump_from_page(self):
        """page -> guacd; answers the page's pings itself."""
        splitter = Splitter()
        try:
            while True:
                text = self.ws.receive()
                if text is None:
                    break
                out = []
                for raw, el in splitter.feed(text):
                    if el[:2] == ["", "ping"]:
                        self.ws.send_text(raw)
                    elif el and el[0] in PASS_TO_GUACD:
                        out.append(raw)
                if out:
                    self.guacd.sendall("".join(out).encode("utf-8"))
        except socket.timeout:
            self.ws.close(CLIENT_TIMEOUT)
        except (OSError, ValueError, ConnectionError):
            self.ws.close(UPSTREAM_ERROR)
        self.close_guacd()
        self.ws.close()

    def close_guacd(self):
        if self.guacd is not None:
            try:
                self.guacd.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.guacd.close()


# ---------------------------------------------------------------- HTTP
def screen_locked():
    """True while GNOME's lock screen is up, False if not, None if it can't be told (asks GNOME on the session bus)."""
    try:
        out = subprocess.run(["gdbus", "call", "--session", "--dest", "org.gnome.ScreenSaver",
                              "--object-path", "/org/gnome/ScreenSaver", "--method", "org.gnome.ScreenSaver.GetActive"],
                             capture_output=True, text=True, timeout=3).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return None
    return True if out == "(true,)" else False if out == "(false,)" else None


def unlock_session():
    """Unlocks this user's graphical session (logind asks GNOME to drop its lock screen); True once unlocked."""
    try:
        sid = subprocess.run(["loginctl", "show-user", str(os.getuid()), "-p", "Display", "--value"],
                             capture_output=True, text=True, timeout=5).stdout.strip()
        if not sid or not sid.replace("-", "").isalnum():
            return False
        if subprocess.run(["loginctl", "unlock-session", sid], capture_output=True, timeout=5).returncode != 0:
            return False
    except (OSError, subprocess.TimeoutExpired):
        return False
    for _ in range(10):
        if screen_locked() is False:
            return True
        time.sleep(0.3)
    return False


class DeskHandler(SimpleHTTPRequestHandler):
    timeout = IDLE_HTTP_SECONDS
    server_version = "PhoneBoxDesk"
    sys_version = ""

    def __init__(self, request, client_address, server):
        super().__init__(request, client_address, server, directory=server.web)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-cache")  # revalidate (cheap 304s) so viewer updates reach the phone
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def log_message(self, format, *args):
        pass  # requests are not logged (a URL never carries a secret here, but there is no need to keep them)

    def log_error(self, format, *args):
        pass

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/desk.html")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/tunnel":
            self.tunnel()
            return
        if path == "/pb/locked":
            if self.headers.get("X-PhoneBox-Desk") != "1":
                self.send_error(404)
                return
            locked = screen_locked()
            body = ("null" if locked is None else ('{"locked": %s}' % ("true" if locked else "false"))).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_HEAD(self):
        if self.path.split("?", 1)[0] == "/tunnel":
            self.send_error(400)
            return
        super().do_HEAD()

    def do_POST(self):
        target = PAGE_STEPS.get(self.path.split("?", 1)[0])
        if not target or self.headers.get("X-PhoneBox-Desk") != "1":
            self.send_error(404)
            return
        ok = False
        try:
            with urllib.request.urlopen(urllib.request.Request(AGENT + target, data=b"", method="POST"), timeout=3) as r:
                ok = r.status < 300
        except Exception as e:  # noqa: BLE001
            log.warning("page step %s failed: %s", target, e)
        self.send_response(204 if ok else 502)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def same_origin(self):
        # a tunnel only for this page: another web site open on the phone cannot connect here
        origin, host = self.headers.get("Origin", ""), self.headers.get("Host", "")
        return bool(host) and host == f"{self.server.public_host}:{self.server.server_port}" and origin == f"http://{host}"

    def tunnel(self):
        h = self.headers
        protocols = [p.strip() for p in h.get("Sec-WebSocket-Protocol", "").split(",")]
        if (h.get("Upgrade", "").lower() != "websocket" or h.get("Sec-WebSocket-Version") != "13"
                or not h.get("Sec-WebSocket-Key") or "guacamole" not in protocols or not self.same_origin()):
            self.send_error(400)
            return
        if not tunnels.acquire(blocking=False):
            self.send_error(503, "Desktop View is busy")
            return
        try:
            accept = base64.b64encode(hashlib.sha1((h["Sec-WebSocket-Key"].strip() + WS_GUID).encode()).digest()).decode()
            self.send_response(101, "Switching Protocols")
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept)
            self.send_header("Sec-WebSocket-Protocol", "guacamole")
            super(SimpleHTTPRequestHandler, self).end_headers()  # no caching headers on a 101
            self.close_connection = True
            ws = WebSocket(self.connection)
            log.info("tunnel opened from %s", self.client_address[0])
            try:
                Tunnel(ws, self.server.guacd, self.server.rdp, self.client_address[0]).run()
            except (OSError, ValueError, ConnectionError) as e:
                log.info("tunnel from %s ended: %s", self.client_address[0], type(e).__name__)
                ws.close(UPSTREAM_ERROR)
            log.info("tunnel closed from %s", self.client_address[0])
        finally:
            tunnels.release()


class DeskServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True   # Linux: only skips TIME_WAIT on restart; a second listener still fails

    def verify_request(self, request, client_address):
        try:
            ip = ipaddress.ip_address(client_address[0])
        except ValueError:
            return False
        return any(ip in net for net in ALLOWED)

    def handle_error(self, request, client_address):
        log.warning("connection error from %s: %s", client_address[0], type(sys.exc_info()[1]).__name__)


def host_port(text):
    host, port = text.rsplit(":", 1)
    return host, int(port)


def main():
    if len(sys.argv) != 6:
        sys.exit(__doc__.strip().splitlines()[-1])
    listen_ip, port, web = sys.argv[1], int(sys.argv[2]), os.path.abspath(sys.argv[3])
    guacd, rdp = host_port(sys.argv[4]), host_port(sys.argv[5])
    for name, (host, _) in (("guacd", guacd), ("RDP", rdp)):
        if not ipaddress.ip_address(host).is_loopback:
            sys.exit(f"{name} must be on this PC (127.0.0.1), not {host}")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stdout)
    server = DeskServer((listen_ip, port), DeskHandler)
    server.web, server.guacd, server.rdp, server.public_host = web, guacd, rdp, listen_ip
    log.info("desk server on %s:%d (web %s) -> guacd %s:%d -> RDP %s:%d", listen_ip, port, web, *guacd, *rdp)
    server.serve_forever()


if __name__ == "__main__":
    main()

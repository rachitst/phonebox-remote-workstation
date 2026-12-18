"""PhoneBox Desktop View bridge.

Runs websockify (noVNC's WebSocket <-> VNC bridge) so the phone's PhoneBox panel can show the desktop:
  phone (Tailscale) --http/ws--> <Tailscale IPv4>:6080 (websockify, serves noVNC) --> 127.0.0.1:5900 (TightVNC, loopback only)

- Binds ONLY to this PC's Tailscale address, never 0.0.0.0. Waits for Tailscale, and restarts the bridge when the
  Tailscale address changes or websockify exits.
- One instance at a time (a loopback lock port).
- The desk server runs in a Windows job object that ends it when this bridge ends, so stopping the task (or the
  bridge crashing) always closes port 6080; no server is left behind.
- Started at sign-in by the scheduled task "PhoneBox Desktop View bridge" (pythonw, no window).
"""
import ctypes
import ctypes.wintypes as wt
import os
import socket
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "noVNC")
SERVER = os.path.join(HERE, "desk_server.py")
LIBS = os.path.join(HERE, "websockify-src")
LOGDIR = os.path.join(HERE, "logs")
LOG = os.path.join(LOGDIR, "bridge.log")
WSLOG = os.path.join(LOGDIR, "websockify.log")
TAILSCALE = r"C:\Program Files\Tailscale\tailscale.exe"
PORT = 6080
VNC = "127.0.0.1:5900"
LOCK_PORT = 6089
NO_WINDOW = 0x08000000  # CREATE_NO_WINDOW


class _ExtendedLimits(ctypes.Structure):
    # JOBOBJECT_EXTENDED_LIMIT_INFORMATION, only the field we set matters; the layout must still be exact
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", wt.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wt.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", wt.DWORD), ("SchedulingClass", wt.DWORD),
                ("ReadOperationCount", ctypes.c_uint64), ("WriteOperationCount", ctypes.c_uint64),
                ("OtherOperationCount", ctypes.c_uint64), ("ReadTransferCount", ctypes.c_uint64),
                ("WriteTransferCount", ctypes.c_uint64), ("OtherTransferCount", ctypes.c_uint64),
                ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]


def kill_on_exit_job():
    """A job object whose processes Windows ends when its last handle closes, i.e. when this bridge exits for any
    reason (task stopped, crash, sign-out). Returns None if it can't be made; the bridge still works, as before."""
    try:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateJobObjectW.restype = wt.HANDLE
        k32.SetInformationJobObject.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.c_void_p, wt.DWORD]
        k32.AssignProcessToJobObject.argtypes = [wt.HANDLE, wt.HANDLE]
        job = k32.CreateJobObjectW(None, None)
        if not job:
            return None
        info = _ExtendedLimits()
        info.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not k32.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info)):  # ExtendedLimitInformation
            return None
        return (k32, job)
    except (OSError, AttributeError):
        return None


def bind_to_job(job, proc):
    if not job:
        return False
    k32, handle = job
    return bool(k32.AssignProcessToJobObject(handle, wt.HANDLE(int(proc._handle))))


def log(msg):
    os.makedirs(LOGDIR, exist_ok=True)
    try:
        if os.path.getsize(LOG) > 512 * 1024:
            os.replace(LOG, LOG + ".1")
    except OSError:
        pass
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + msg + "\n")


def tailscale_ip():
    try:
        out = subprocess.run([TAILSCALE, "ip", "-4"], capture_output=True, text=True, timeout=15,
                             creationflags=NO_WINDOW).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out.splitlines():
        line = line.strip()
        if line.startswith("100."):
            return line
    return None


def main():
    lock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        lock.bind(("127.0.0.1", LOCK_PORT))
    except OSError:
        log("another bridge is already running; exiting")
        return
    lock.listen(1)

    log("bridge starting (python %s)" % sys.version.split()[0])
    job = kill_on_exit_job()
    env = dict(os.environ, PYTHONPATH=LIBS)
    while True:
        ip = tailscale_ip()
        if not ip:
            log("waiting for Tailscale")
            time.sleep(15)
            continue
        try:
            if os.path.getsize(WSLOG) > 1024 * 1024:
                os.replace(WSLOG, WSLOG + ".1")
        except OSError:
            pass
        # desk_server.py = websockify's threaded server (one process; see that file for why)
        cmd = [sys.executable, SERVER, ip, str(PORT), WEB, VNC]
        log("starting desk server on %s:%d -> %s" % (ip, PORT, VNC))
        with open(WSLOG, "a", encoding="utf-8") as out:
            proc = subprocess.Popen(cmd, cwd=HERE, env=env, stdout=out, stderr=subprocess.STDOUT,
                                    creationflags=NO_WINDOW)
            if not bind_to_job(job, proc):
                log("could not tie the desk server to the bridge; stopping the task may leave it running")
            while True:
                try:
                    proc.wait(30)  # returns at once if the server exits
                    break
                except subprocess.TimeoutExpired:
                    pass
                now = tailscale_ip()
                if now and now != ip:
                    log("Tailscale address changed (%s -> %s); restarting" % (ip, now))
                    proc.terminate()
                    try:
                        proc.wait(10)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                    break
        log("desk server ended (code %s); restarting in 3 s" % proc.returncode)
        time.sleep(3)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # keep a trace for the log, then let the task scheduler restart us
        log("bridge crashed: %r" % (exc,))
        raise

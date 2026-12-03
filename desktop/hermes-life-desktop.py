#!/usr/bin/env python3
"""Hermes Life desktop shell — pywebview window + owned-or-attached backend.

Modes:
  attach   — a backend already listens on 127.0.0.1:8766 (the systemd unit):
             the window just points at it and NEVER touches that process.
  own      — no backend on 8766 (laptop / off-NUC use): the shell spawns
             `start.sh` as a subprocess, health-checks it, and shuts it down
             when the window closes. No systemd required.

Run:  python3 desktop/hermes-life-desktop.py
Smoke (no window, CI-safe):  python3 desktop/hermes-life-desktop.py --smoke
"""
import argparse
import atexit
import os
import signal
import subprocess
import sys
import time
import urllib.request

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
START_SH = os.path.join(APP_DIR, "start.sh")
FRONTEND_DIR = os.path.join(APP_DIR, "frontend")
API_URL = "http://127.0.0.1:8766"      # backend (attach detection + health)
FRONTEND_URL = "http://127.0.0.1:5173"  # the UI (proxies /api to the backend)
BASE_URL = FRONTEND_URL
LOG_FILE = os.path.expanduser("~/.local/state/hermes-life-desktop.log")
LOCK_FILE = os.path.expanduser("~/.local/state/hermes-life-desktop.lock")

log_fh = None


def log(msg: str) -> None:
    global log_fh
    if log_fh is None:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        log_fh = open(LOG_FILE, "a", buffering=1)
    log_fh.write(f"{time.strftime('%H:%M:%S')} {msg}\n")


def backend_alive(timeout: float = 2.0) -> bool:
    try:
        with urllib.request.urlopen(f"{API_URL}/api/entrance/status", timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def frontend_alive(timeout: float = 2.0) -> bool:
    """The UI server answers 200 on / (vite dev or preview)."""
    try:
        with urllib.request.urlopen(FRONTEND_URL + "/", timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def start_frontend() -> subprocess.Popen:
    """Own-mode UI server: vite preview serves the built dist/ and proxies /api.
    Strict port 5173 matches the desktop URL; dev server stays available
    separately for local HMR work."""
    log("own mode: spawning vite preview (frontend)")
    return subprocess.Popen(
        ["npm", "run", "preview", "--", "--port", "5173", "--strictPort"],
        cwd=FRONTEND_DIR,
        env={"HOME": os.path.expanduser("~"), "PATH": "/usr/local/bin:/usr/bin:/bin"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


def acquire_single_instance() -> bool:
    """ flock-based lock; stale locks die with their holder. """
    import fcntl
    global _lock_fd
    os.makedirs(os.path.dirname(LOCK_FILE), exist_ok=True)
    _lock_fd = open(LOCK_FILE, "w")
    try:
        fcntl.flock(_lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


_lock_fd = None
backend_proc: subprocess.Popen | None = None
frontend_proc: subprocess.Popen | None = None


def stop_frontend() -> None:
    global frontend_proc
    if frontend_proc is None or frontend_proc.poll() is not None:
        return
    log("stopping owned frontend")
    try:
        os.killpg(os.getpgid(frontend_proc.pid), signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        frontend_proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(frontend_proc.pid), signal.SIGKILL)
        except ProcessLookupError:
            pass
    frontend_proc = None


def start_backend() -> bool:
    """Spawn start.sh (same env-loading path as the systemd unit) and wait for health."""
    global backend_proc
    env = {
        "HOME": os.path.expanduser("~"),
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "TERM": "dumb",
    }
    log("own mode: spawning start.sh")
    backend_proc = subprocess.Popen(
        ["bash", START_SH],
        cwd=APP_DIR,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,  # detach from our process group; we SIGTERM the group on exit
    )
    for _ in range(120):  # up to 60s: venv check + sqlite + gate can be slow cold
        if backend_proc.poll() is not None:
            log(f"start.sh exited early rc={backend_proc.returncode}")
            return False
        if backend_alive():
            log("backend healthy")
            return True
        time.sleep(0.5)
    log("backend did not become healthy in 60s")
    return False


def stop_backend() -> None:
    global backend_proc
    if backend_proc is None or backend_proc.poll() is not None:
        return
    log("stopping owned backend")
    try:
        os.killpg(os.getpgid(backend_proc.pid), signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        backend_proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(backend_proc.pid), signal.SIGKILL)
        except ProcessLookupError:
            pass
    backend_proc = None


def main() -> int:
    global backend_proc
    ap = argparse.ArgumentParser()
    ap.add_argument("--smoke", action="store_true", help="boot the stack, prove health, exit — no window")
    ap.add_argument("--debug", action="store_true", help="enable the WebKit inspector (right-click → Inspect) — shows JS console errors")
    args = ap.parse_args()

    if not acquire_single_instance():
        print("another hermes-life desktop instance is already running")
        return 0

    owned = not backend_alive()
    frontend_owned = False
    if owned:
        if not start_backend():
            print("backend failed to start — see " + LOG_FILE, file=sys.stderr)
            stop_backend()
            return 1
    else:
        log("attach mode: existing backend on 8766 left untouched")
    # The UI server: reuse whatever already serves :5173 (the systemd frontend
    # unit on the NUC); own it only when nothing is there (laptop mode).
    if not frontend_alive():
        frontend_proc = start_frontend()
        atexit.register(stop_frontend)
        frontend_owned = True
        for _ in range(60):
            if frontend_alive():
                break
            time.sleep(0.5)
        else:
            print("frontend did not start — see " + LOG_FILE, file=sys.stderr)
            return 1
        log("frontend healthy")
    else:
        log("frontend already served on 5173 — attached")
    atexit.register(stop_backend)

    if args.smoke:
        print(f"SMOKE OK mode={'own' if owned else 'attach'} frontend_owned={frontend_owned} url={BASE_URL}")
        return 0

    import webview  # system python3-gi + gir1.2-webkit2-4.1 provide the GTK backend

    webview.create_window(
        "Hermes Life",
        BASE_URL,
        width=1500,
        height=950,
        min_size=(900, 600),
    )
    try:
        # private_mode=False: pywebview's default private mode disables
        # localStorage/sessionStorage entirely, and hermes-chat.ts reads
        # localStorage at module import — one ReferenceError killed the whole
        # app. A persistent data store also keeps gate sessions and prefs.
        webview.start(debug=args.debug, private_mode=False,
                      storage_path=os.path.expanduser('~/.local/state/hermes-life-webview'))
    finally:
        if owned:
            stop_backend()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

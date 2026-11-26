"""Disposable POSIX PTY runner for scripts/smoke-pi.mjs."""
import fcntl
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

root, source, cut, run = sys.argv[1:]
workspace = Path(root) / "workspace"
args = ["pi", "--offline", "--no-tools", "--session-dir", str(Path(root) / "sessions"), "--session", source]
if run == "model":
    args += ["--provider", "wash-local", "--model", "wash-fixture"]
pid, fd = pty.fork()
if not pid:
    os.chdir(workspace)
    os.execvpe(args[0], args, os.environ)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 42, 200, 0, 0))
log = bytearray()
start = 0
ansi = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")


def until(*needles):
    global start
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        text = ansi.sub(b"", log[start:]).decode("utf-8", "replace")
        if all(re.search(n, text) for n in needles):
            start = len(log)
            return text
        if select.select([fd], [], [], 0.05)[0]:
            log.extend(os.read(fd, 65536))
    raise RuntimeError(f"not seen: {needles}")


def choose(index):
    global start
    for _ in range(index):
        os.write(fd, b"\x1b[B")
        time.sleep(0.03)
    while select.select([fd], [], [], 0.06)[0]:
        log.extend(os.read(fd, 65536))
    start = len(log)
    os.write(fd, b"\r")


def resume():
    until("RETAINED_ASSISTANT", "Please re-evaluate from this point")
    display = ansi.sub(b"", log)
    assert b"REMOVED_ASSISTANT" not in display and b"ABANDONED_BRANCH" not in display


def wash():
    until("REMOVED_ASSISTANT")
    command = "/wash" if run == "model" else f"/wash --entry {cut}"
    os.write(fd, command.encode() + b"\r")
    if run == "model":
        until("configured Pi model", "Run Pi analyzer")
        choose(1)
        until("Wash analyzer: pi-model", "choose the last retained Pi entry", "default:")
        choose(1)
    for _ in range(12):
        text = until("Keep claim|Continue preview|Approve exact plan", "navigate.*select")
        if "Keep claim" in text:
            choose(1)
        elif "Continue preview" in text:
            choose(1)
        elif "Approve exact plan" in text:
            assert len(list((Path(root) / "sessions").glob("*.jsonl"))) == 2
            if run == "cancel":
                os.write(fd, b"\x1b")
            else:
                choose(1)
            break
        else:
            raise RuntimeError("unexpected review state")
    else:
        raise RuntimeError("no approval page")
    if run == "audit-failure":
        until("Wash audit failed; the clone was not published")
        assert b"Resume: pi --session" not in ansi.sub(b"", log)
    elif run != "cancel":
        success = until(r"Resume: pi --session [0-9A-Za-z._-]+")
        match = re.search(r"Resume: pi --session ([0-9A-Za-z._-]+)", success)
        (Path(root) / "published-id").write_text(match[1])
    if run in ("cancel", "audit-failure"):
        deadline = time.monotonic() + 5
        while list(Path(root).glob(".wash-pi-*")) and time.monotonic() < deadline:
            if select.select([fd], [], [], 0.05)[0]:
                log.extend(os.read(fd, 65536))
        assert not list(Path(root).glob(".wash-pi-*"))
    display = ansi.sub(b"", log).decode("utf-8", "replace")
    assert source in display and cut in display
    assert "Last retained Pi entry" in display and "Revision:" in display
    assert "I want to continue from the current valid project/session context" in display
    assert "Please re-evaluate from this point" in display


try:
    resume() if run == "resume" else wash()
finally:
    (Path(root) / f"{run}.tty").write_bytes(log)
    os.kill(pid, signal.SIGTERM)
    os.close(fd)
    os.waitpid(pid, 0)

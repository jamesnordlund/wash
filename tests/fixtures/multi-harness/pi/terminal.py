"""Drive the installed Pi TUI through a disposable operator PTY; no UI hooks."""
import base64
import errno
import fcntl
import hashlib
import json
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
import unicodedata

root, cli, node, source, cut, source_file, correction, run = sys.argv[1:]
root = Path(root)
workspace = root / "workspace"
sessions = root / "custom sessions ' test"
flags = ["--no-tools", "--no-extensions", "--no-mcp", "--no-approve", "--no-context-files",
         "--no-skills", "--no-prompt-templates", "--no-themes", "--offline"]
args = [node, cli, *flags, "-e", str(root / "bundle" / "extension.ts"),
        "--session-dir", str(sessions), "--session", source]

pid, fd = pty.fork()
if not pid:
    os.chdir(workspace)
    os.execvpe(args[0], args, os.environ)


def resize(rows=42, columns=200):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


if run == "tiny":
    resize(14, 55)
elif run == "manual-narrow":
    resize(22, 64)
elif run.startswith("manual-"):
    resize(24, 80)
else:
    resize()
log = bytearray()
start = 0
# Pi can emit OSC hyperlink resets even when hyperlinks are disabled.
ansi = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
manual_action = "Show correction for manual copy"
forbidden_handoff = (
    "Approve exact plan and publish",
    "Verified clone and audit committed",
    "Resume:",
)


def display(offset=0):
    return ansi.sub(b"", log[offset:]).decode("utf-8", "replace")


def assert_status_private():
    assert os.environ.get("PI_PROGRAM_STATUS") == "1"
    frames = re.findall(rb"\x1b\]7501;([^\x07\x1b]+)(?:\x07|\x1b\\)", log)
    records = [dict(pair.split(b"=", 1) for pair in frame.split(b":"))
               for frame in frames if frame.startswith(b"state=")]
    assert len([record for record in records if record[b"state"] == b"blocked"]) >= 3, records
    for record in records:
        message = base64.b64decode(record.get(b"msg", b""), validate=True).decode("utf-8")
        for private in ("REMOVED_SUFFIX", "RETAINED_ASSISTANT", "STALE_COPY_TOKEN", correction,
                        *[line.strip() for line in correction.splitlines() if line.strip()]):
            assert private not in message, "Wash content was sent in OSC 7501 metadata"
        if record[b"state"] == b"blocked":
            assert message == "Wash review", "Wash must use a static blocked message"


def drain(wait):
    if select.select([fd], [], [], wait)[0]:
        try:
            data = os.read(fd, 65536)
        except OSError as error:
            if error.errno == errno.EIO:
                raise RuntimeError("Pi closed the PTY") from error
            raise
        if not data:
            raise RuntimeError("Pi closed the PTY")
        log.extend(data)
        return True
    return False


def until(*needles):
    global start
    deadline = time.monotonic() + 9
    while time.monotonic() < deadline:
        seen = display(start)
        if all(re.search(needle, seen) for needle in needles):
            start = len(log)
            return seen
        drain(0.05)
    raise RuntimeError(f"not seen in {run}: {needles}")


def send(data):
    global start
    while drain(0.06):
        pass
    start = len(log)
    os.write(fd, data)


def choose(index):
    for _ in range(index):
        send(b"\x1b[B")
    send(b"\r")


def screen():
    # Pi 1.6.0's fullscreen renderer replaces complete addressed rows in each
    # synchronized frame. Keep unchanged rows when a page only updates part of it.
    rows = {}
    row_start = rb"\x1b\[(\d+);1H\x1b\[2K"
    for frame in re.findall(rb"\x1b\[\?2026h(.*?)\x1b\[\?2026l", log, re.S):
        if b"\x1b[2J" in frame:
            rows.clear()
        parts = re.split(row_start, frame)
        for index in range(1, len(parts), 2):
            rows[int(parts[index])] = ansi.sub(b"", parts[index + 1]).decode("utf-8")
    return [rows.get(index, "") for index in range(1, max(rows, default=0) + 1)]


def screen_until(predicate):
    deadline = time.monotonic() + 9
    while time.monotonic() < deadline:
        rows = screen()
        if predicate(rows):
            return rows
        drain(0.05)
    raise RuntimeError(f"screen condition not met in {run}: {screen()}")


def paste(text):
    send(b"\x1b[200~" + text.encode("utf-8") + b"\x1b[201~")


def manual_editor():
    until("Wash legal cut", "Use this cut")
    choose(1)
    until("Wash workspace review", "Edit full correction")
    choose(1)
    until("write the full corrective user message", "newline")


def manual_plan(message):
    rows = screen_until(lambda rows: any(re.fullmatch(r"Wash plan 1/[0-9]+", row) for row in rows))
    first = next(row for row in rows if row.startswith("Wash plan 1/"))
    total = int(first.split("/")[-1])
    collected = []
    page_wrap = False
    for page in range(1, total + 1):
        title = f"Wash plan {page}/{total}"
        rows = screen_until(lambda rows: title in rows and "  Continue preview" in rows)
        assert not any(manual_action in row for row in rows)
        end = rows.index("> Cancel Wash")
        assert rows[end - 1] == ""
        page_rows = rows[rows.index(title) + 1:end - 1]
        collected.extend(page_rows)
        page_wrap |= page_rows[-1].endswith(" ↩")
        choose(1)
    screen_until(lambda rows: "  " + manual_action in rows)
    start = next(index for index, row in enumerate(collected) if row.startswith("User-authored correction"))
    # The instruction itself can wrap in the narrow viewport.
    while collected[start].endswith(" ↩"):
        start += 1
    quoted = ""
    logical = []
    for row in collected[start + 1:collected.index("End of correction.")]:
        assert not unicodedata.category(row[0]).startswith("M"), "split a grapheme"
        if row.endswith(" ↩"):
            quoted += row[:-2]
        else:
            logical.append(json.loads(quoted + row))
            quoted = ""
    assert quoted == ""
    assert "\n".join(logical) == message, "reviewed representation changed the correction"
    return page_wrap


def manual_view(message):
    choose(1)
    expected_start = 1
    collected = []
    while True:
        prefix = f"Rows {expected_start}–"
        rows = screen_until(lambda rows: "Wash manual copy" in rows and
                            any(row.startswith(prefix) for row in rows))
        header = rows.index("Wash manual copy")
        assert "Copy the correction below yourself into a fresh conversation." in rows
        assert "Wash carries over no prefix and creates no session." in rows
        assert "Check the text after pasting, including whitespace and wraps." in rows
        control = rows[header + 4]
        bounds = re.match(r"Rows (\d+)–(\d+)/(\d+) ·", control)
        assert bounds and rows[header + 5] == "", (control, rows)
        first, last, total = map(int, bounds.groups())
        region = rows[header + 6:header + 6 + last - first + 1]
        if first <= len(collected):
            assert collected[first - 1:] == region[:len(collected) - first + 1]
        collected[first - 1:] = region
        if last == total:
            break
        send(b"\x1b[6~")  # Page Down
        expected_start = min(last + 1, total - (last - first))
    remaining = message
    for index, row in enumerate(collected):
        assert remaining.startswith(row), "manual-copy region changed the correction"
        remaining = remaining[len(row):]
        if index + 1 < len(collected) and remaining.startswith("\n"):
            remaining = remaining[1:]
    assert not remaining and collected[-1] == message.split("\n")[-1]
    send(b"\x07")  # Ctrl+G in the local copy view must have no effect.
    send(b"\x03")  # The local copy view does not bind Ctrl+C.
    assert "Wash manual copy" in screen()
    send(b"\x1b")
    screen_until(lambda rows: "Wash manual copy" not in rows)


def stale_manual_view():
    choose(1)
    draft_marker = "WASH_DRAFT_8DE17"
    screen_until(lambda rows: "Wash manual copy" in rows and
                 any(draft_marker in row for row in rows))
    file = sessions / source_file
    original = file.read_bytes()
    # Change a sibling's saved text without changing the file length or active leaf.
    changed = original.replace(b"ABANDONED_BRANCH", b"STALE_COPY_TOKEN", 1)
    assert changed != original and len(changed) == len(original)
    try:
        file.write_bytes(changed)
        until(r"Wash source changed\. Run /wash to review again\.")
        screen_until(lambda rows: "Wash manual copy" not in rows and
                     all(draft_marker not in row for row in rows))
        assert "STALE_COPY_TOKEN" not in display()
    finally:
        file.write_bytes(original)
    send(b"/wash --stale-copy-probe\r")
    until(r"Usage: /wash \[--entry ID\]")


def manual_review():
    send(f"/wash --entry {cut}\r".encode())
    manual_editor()
    message = correction
    if run == "manual-narrow":
        send(b"\r")
        until("Wash requires a nonempty correction")
        paste("UNSAFE_DRAFT\r")
        until("Unsafe input was refused")
        send(b"\r")
        assert all("Wash plan" not in row for row in screen())
    paste(message)
    send(b"\r")
    if run in ("manual-bytes", "manual-lines"):
        until("Wash correction exceeds 8192 bytes or 120 lines", "newline")
        # Backspace recovers a valid draft only if the previous text was retained.
        send(b"\x7f")
        send(b"\r")
        message = message[:-1]
    if run in ("manual-narrow", "manual-resize"):
        screen_until(lambda rows: any(row.startswith("Wash plan 1/") for row in rows))
        if run == "manual-resize":
            resize(22, 64)
            os.kill(pid, signal.SIGWINCH)
            screen_until(lambda rows: all("Wash plan" not in row for row in rows))
            assert all("Wash manual copy" not in row and manual_action not in row for row in screen())
            send(f"/wash --entry {cut}\r".encode())
            manual_editor()
            paste(message)
            send(b"\r")
            screen_until(lambda rows: any(row.startswith("Wash plan 1/") for row in rows))
            choose(0)
            screen_until(lambda rows: all("Wash plan" not in row for row in rows))
            assert "Wash manual copy" not in display()
            return
        choose(2)
        until("write the full corrective user message", "WASH_DRAFT_END_F409", "narrowWord")
        paste("REJECTED\u202e")
        until("Unsafe input was refused")
        paste("/changed")
        message += "/changed"
        send(b"\r")
    page_wrap = manual_plan(message)
    if run == "manual-80":
        assert page_wrap, "fixture did not wrap a logical line across pages"
    if run == "manual-narrow":
        choose(3)
        manual_editor()
        send(b"\r")
        manual_plan(message)
    if run in ("manual-80", "manual-narrow"):
        manual_view(message)
    elif run == "manual-stale":
        stale_manual_view()
    else:
        choose(0)
    assert_status_private()


def plan_screen():
    # PTY chunks can end after Cancel Wash, before the rest of the selector.
    return until(r"Wash plan \d+/\d+[\s\S]*Continue preview[\s\S]*Edit full correction|"
                 r"Wash preview complete[\s\S]*Show correction for manual copy[\s\S]*Browse cuts again",
                 "Cancel Wash")


def assert_plan(pages, selected, message):
    saved = (sessions / source_file).read_bytes()
    lines = saved.splitlines()
    assert json.loads(lines[0])["id"] == source, source_file
    leaf = json.loads(lines[-1])["id"]
    expected = [f"Source: {source}", f"Revision: {hashlib.sha256(saved).hexdigest()}",
                f"Workspace: {json.dumps(str(workspace), ensure_ascii=False)}", f"Active leaf: {leaf}"]
    expected.append(f"Last retained Pi entry: {selected or leaf}")
    expected += ["User-authored correction", *[json.dumps(line, ensure_ascii=False)
                 for line in message.split("\n")], "End of correction."]
    rendered = "\n".join(pages)
    offset = 0
    for field in expected:
        found = rendered.find(field, offset)
        assert found >= 0, field
        offset = found + len(field)
    assert "Git status unknown" not in rendered


def review(selected=cut):
    send(f"/wash --entry {selected}\r".encode())
    if run in ("tiny", "wrong-version-package-dir", "fake-suffix-cli", "env-tui-write-log",
               "env-tui-debug", "env-tui-debug-redraw"):
        seen = until(r"Relaunch with Pi 1\.6\.0 on macOS in a local\s+offline fullscreen TUI "
                     r"using all documented\s+restricted flags\.")
        assert all(marker not in seen for marker in
                   ("Wash legal cut", "Wash workspace review", "Wash plan"))
        return
    if run == "unsupported-cut":
        until("not a legal active-branch entry")
        return
    until("Wash legal cut", "First omitted", "REMOVED_SUFFIX", "2 omitted", "RETAINED_ASSISTANT",
          "Retained compaction can carry", "Retained tool pairs closed", "Use this cut")
    choose(1)
    until("Wash workspace review", "Git status unknown", "Edit full correction")
    choose(1)
    until("write the full corrective user message", "newline")
    send(b"\x1b[200~" + correction.encode() + b"\x1b[201~")
    until("Keep the exact final line")
    send(b"\r")
    pages = []
    for _ in range(12):
        seen = plan_screen()
        if "Continue preview" in seen:
            pages.append(seen)
            choose(1)
        else:
            break
    else:
        raise RuntimeError("review did not terminate")
    assert_plan(pages, selected, correction)
    manual_view(correction)
    while drain(0.08):
        pass


try:
    until("REMOVED_ASSISTANT")
    if run.startswith("manual-"):
        manual_review()
    else:
        review()
    assert b"\x1b]52;" not in log, "Pi emitted a terminal clipboard command"
    assert all(marker not in display() for marker in forbidden_handoff)
    assert not (root / "external-editor-launched").exists()
    assert not (root / "external-editor-saw-prompt").exists()
finally:
    (root / f"{run}.tty").write_bytes(log)
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    os.close(fd)
    os.waitpid(pid, 0)

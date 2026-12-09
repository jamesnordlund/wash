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
args = [node, cli, *flags, "--session-dir", str(sessions), "--session", source]
if run != "host-baseline":
    args += ["-e", str(root / "bundle" / "extension.ts")]

pid, fd = pty.fork()
if not pid:
    os.chdir(workspace)
    os.execvpe(args[0], args, os.environ)


def resize(rows=42, columns=200):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


if run == "tiny":
    resize(14, 55)
elif run in ("manual-narrow", "manual-rows-over"):
    resize(22, 64)
elif run.startswith("manual-"):
    resize(24, 80)
else:
    resize()
log = bytearray()
start = 0
# Pi can emit OSC hyperlink resets even when hyperlinks are disabled.
ansi = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
manual_action = "Show handoff for manual copy"
copy_banner = "@@WASH UI Copy payload yourself into a fresh conversation."
history_frame = "@@WASH RETAINED PI HISTORY (quoted data)"
correction_frame = "@@WASH OPERATOR CORRECTION (verbatim)"
excluded = ("REMOVED_SUFFIX", "REMOVED_ASSISTANT", "ABANDONED_BRANCH", "NEWER_DECOY",
            "WASH_CONFIG_741B", "STALE_COPY_TOKEN")
oracle = json.loads((root / "oracle.json").read_text())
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
    if run.startswith("manual-"):
        assert any(record[b"state"] == b"blocked" for record in records)
    for record in records:
        message = base64.b64decode(record.get(b"msg", b""), validate=True).decode("utf-8")
        for private in (*excluded, "RETAINED_EARLY_93A1", "RETAINED_REPLY_80B7", "WASH_DRAFT_8DE17",
                        "WASH_DRAFT_END_F409", "WASH_LINE_13E2"):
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
    until("Wash workspace review", "Git status unknown", "Edit full correction")
    choose(1)
    until("write the full corrective user message", "newline")


def assert_history(lines, selected):
    assert lines[0] == history_frame
    assert lines.count(correction_frame) == 1
    assert not any(marker in "\n".join(lines) for marker in excluded)
    end = lines.index(correction_frame)
    messages = []
    for line in lines[1:end]:
        if line in ("@@WASH ROLE user", "@@WASH ROLE assistant"):
            messages.append((line.split()[-1], []))
        else:
            assert "@" not in line, "retained text can spoof handoff framing"
            value = json.loads(line)
            assert isinstance(value, str)
            messages[-1][1].append(value)
    assert all(parts for _, parts in messages)
    assert [[role, "\n".join(parts)] for role, parts in messages] == oracle[selected]
    return lines[end + 1:]


def manual_plan(selected, message):
    rows = screen_until(lambda rows: any(re.fullmatch(r"@@WASH UI Review 1/[0-9]+", row)
                                         for row in rows))
    first = next(row for row in rows if row.startswith("@@WASH UI Review 1/"))
    total = int(first.split("/")[-1])
    assert 1 < total <= 24
    collected = []
    joined = ""
    saw_wrap = False
    for page in range(1, total + 1):
        title = f"@@WASH UI Review {page}/{total}"
        rows = screen_until(lambda rows: title in rows and
                            "@@WASH UI   Acknowledge this page" in rows)
        assert not any(manual_action in row for row in rows)
        assert copy_banner not in display()
        end = rows.index("@@WASH UI > Cancel Wash")
        assert rows[end - 1] == ""
        for row in rows[rows.index(title) + 1:end - 1]:
            assert not row or not unicodedata.category(row[0]).startswith("M")
            if row.endswith(" ↩"):
                joined += row[:-2]
                saw_wrap = True
            else:
                collected.append(joined + row)
                joined = ""
        choose(1)
    assert not joined
    rows = screen_until(lambda rows: "@@WASH UI   " + manual_action in rows)
    assert "@@WASH UI > Cancel Wash" in rows and copy_banner not in display()
    saved = (sessions / source_file).read_bytes()
    records = list(map(json.loads, saved.splitlines()))
    assert records[0]["id"] == source
    expected = [
        f"Source: {source}", f"Revision: {hashlib.sha256(saved).hexdigest()}",
        f"Directory: {json.dumps(str(sessions.resolve()), ensure_ascii=False)}",
        f"Workspace: {json.dumps(str(workspace.resolve()), ensure_ascii=False)}",
        f"Active leaf: {records[-1]['id']}", f"Last retained Pi entry: {selected}",
        "Review profile: pi-1.6.0-macos-operator-tui",
        "Use only trusted text. Inspect every line.",
        "Cancel if anything is sensitive; Wash cannot tell.",
        "Pi and terminal copy, clipboard shortcuts, debug",
        "screen dumps and recording can capture this text.",
        "Wash only displays; it does not save, copy or send.",
        "Preview only: correction is quoted here.",
        "↩ joins the next row; other rows end at LF or end.",
    ]
    head = collected.index(history_frame)
    assert collected[:head] == ["@@WASH UI " + line for line in expected]
    assert collected[-1] == "@@WASH UI End of proposed handoff."
    draft = assert_history(collected[head:-1], selected)
    assert "\n".join(map(json.loads, draft)) == message
    if run in ("manual-narrow", "manual-80"):
        assert saw_wrap, "fixture did not exercise wrapped review rows"


def manual_view(selected, message):
    choose(1)
    expected_start = 1
    collected = []
    while True:
        prefix = f"@@WASH UI Rows {expected_start}–"
        rows = screen_until(lambda rows: copy_banner in rows and
                            any(row.startswith(prefix) for row in rows))
        header = rows.index(copy_banner)
        bounds = re.fullmatch(r"@@WASH UI Rows (\d+)–(\d+)/(\d+)", rows[header + 3])
        assert bounds and rows[header + 4] == "@@WASH UI S=soft join, L=hard LF, E=payload end"
        first, last, total = map(int, bounds.groups())
        ends = rows[header + 5].removeprefix("@@WASH UI Row ends: ").split()
        region = rows[header + 6:header + 6 + len(ends)]
        assert len(region) == len(ends) == last - first + 1
        assert 1 <= first <= last <= total <= 240
        assert ends[-1] == "E" if last == total else ends[-1] in ("S", "L")
        assert all(end in ("S", "L") for end in ends[:-1])
        chunk = list(zip(region, ends))
        assert collected[first - 1:] == chunk[:len(collected) - first + 1]
        collected[first - 1:] = chunk
        if last == total:
            break
        send(b"\x1b[6~")
        expected_start = min(last + 1, total - (last - first))
    assert len(collected) == total
    assert any(end == "S" for _, end in collected)
    for row, _ in collected:
        assert not row or not unicodedata.category(row[0]).startswith("M"), "split a grapheme"
    # Addressed rows are cleared, then sent without terminal right padding. Use
    # the advertised joins, not a heuristic that could trim significant spaces.
    payload = "".join(row + ("\n" if end == "L" else "") for row, end in collected)
    assert "\n".join(assert_history(payload.split("\n"), selected)) == message
    send(b"\x1b")
    assert_closed(len(log), exposed=True)


def assert_closed(offset, exposed=False):
    screen_until(lambda rows: not any(row.startswith("@@WASH ") for row in rows))
    deadline = time.monotonic() + 2.2
    while time.monotonic() < deadline:
        drain(0.05)
    assert copy_banner not in display(offset), "unexpected copy view or late redraw"
    assert all(marker not in "\n".join(screen()) for marker in
               ("WASH_DRAFT_8DE17", "WASH_DRAFT_END_F409", "STALE_COPY_TOKEN"))
    if not exposed:
        assert copy_banner not in display(), "payload appeared without fresh consent"
    send(b"/wash --stale-copy-probe\r")
    until(r"Usage: /wash \[--entry ID\]")


def manual_review():
    send(f"/wash --entry {cut}\r".encode())
    manual_editor()
    if run == "manual-narrow":
        send(b"\x07")  # Regress Wash's captured external-editor binding only.
        paste("UNSAFE_DRAFT\u202e")
        until("Unsafe or oversized input refused")
        send(b"\r")
        assert all(not row.startswith("@@WASH UI Review") for row in screen())
    paste(correction)
    if run in ("manual-bytes", "manual-lines"):
        paste("x" if run == "manual-bytes" else "\n")
        until("Unsafe or oversized input refused")
        send(b"\r")
        assert all(not row.startswith("@@WASH UI Review") for row in screen())
        send(b"\x7f")
        paste(correction[-1])
    send(b"\r")
    if run in ("manual-rows-over", "manual-marker"):
        until("Wash handoff exceeds" if run == "manual-rows-over" else
              "Wash cannot safely display the exact handoff")
        assert_closed(len(log))
        return

    selected, message = cut, correction
    manual_plan(selected, message)
    if run == "manual-edit":
        choose(2)
        until("write the full corrective user message", "WASH_DRAFT_END_F409")
        send(b"\x1b[200~changed: \x1b[201~")
        # Pi's draft editor starts at the end of the prefilled draft.
        message += "changed: "
        send(b"\r")
        manual_plan(selected, message)
    if run == "manual-recut":
        choose(3)
        rows = screen_until(lambda rows: "> Cancel Wash" in rows and "  Next cut" in rows)
        choose(rows.index("  Next cut") - rows.index("> Cancel Wash"))
        selected = next(key for key in oracle if key != cut)
        screen_until(lambda rows: any(row.startswith(f"Entry {selected}:") for row in rows) and
                     any("RETAINED_REPLY_80B7" in row for row in rows) and
                     "  Use this cut" in rows)
        choose(1)
        until("Wash workspace review", "Edit full correction")
        choose(1)
        until("write the full corrective user message", "WASH_DRAFT_END_F409")
        send(b"\r")
        manual_plan(selected, message)
    if run in ("manual-80", "manual-narrow", "manual-edit", "manual-recut"):
        manual_view(selected, message)
    elif run in ("manual-stale-before", "manual-stale-open"):
        exposed = run.endswith("-open")
        if exposed:
            choose(1)
            screen_until(lambda rows: copy_banner in rows)
        file = sessions / source_file
        original = file.read_bytes()
        changed = original.replace(b"ABANDONED_BRANCH", b"STALE_COPY_TOKEN", 1)
        assert changed != original and len(changed) == len(original)
        try:
            file.write_bytes(changed)
            if not exposed:
                choose(1)
            until(r"Wash review is stale or unverifiable")
            screen_until(lambda rows: not any(row.startswith("@@WASH ") for row in rows))
        finally:
            file.write_bytes(original)
        assert_closed(len(log), exposed)
    elif run.startswith("manual-resize-"):
        exposed = run.endswith("-open")
        if exposed:
            choose(1)
            screen_until(lambda rows: copy_banner in rows)
        offset = len(log)
        resize(22, 64)
        os.kill(pid, signal.SIGWINCH)
        assert_closed(offset, exposed)
    else:
        choose(0)
        assert_closed(len(log))
        if run == "manual-cancel":
            send(f"/wash --entry {cut}\r".encode())
            manual_editor()
            paste(correction)
            send(b"\r")
            manual_plan(cut, correction)
            manual_view(cut, correction)


def review():
    send(f"/wash --entry {cut}\r".encode())
    if run in ("tiny", "wrong-version-package-dir", "fake-suffix-cli", "env-tui-write-log",
               "env-tui-debug", "env-tui-debug-redraw"):
        seen = until(r"Relaunch with Pi 1\.6\.0 on macOS in a local\s+offline fullscreen TUI "
                     r"using all documented\s+restricted flags\.")
        assert all(marker not in seen for marker in
                   ("Wash legal cut", "Wash workspace review", "@@WASH UI Review"))
        return
    if run == "unsupported-cut":
        until("Wash could not complete this review")
        assert not any(marker in display() for marker in
                       ("Wash legal cut", "write the full corrective user message", copy_banner))
        return
    until("Wash legal cut", "First omitted", "REMOVED_SUFFIX", "Use this cut")
    choose(1)
    until({
        "mixed-history": r"Wash cannot copy unsupported or divergent retained Pi history",
        "multiple-blocks": r"Wash cannot copy unsupported or divergent retained Pi history",
        "image-block": r"Wash cannot copy unsupported or divergent retained Pi history",
        "ignored-entry": r"Wash cannot copy unsupported or divergent retained Pi history",
        "unsafe-history": r"Wash cannot safely display the exact handoff",
        "byte-over": r"Wash handoff exceeds its message, byte or display row limits",
    }[run])
    assert copy_banner not in display() and "write the full corrective user message" not in display()


try:
    until("REMOVED_ASSISTANT")
    if run.startswith("manual-"):
        manual_review()
    elif run != "host-baseline":
        review()
    assert b"\x1b]52;" not in log, "PTY emitted a terminal clipboard command"
    assert all(marker not in display() for marker in forbidden_handoff)
    assert not (root / "external-editor-launched").exists()
    assert not (root / "external-editor-saw-prompt").exists()
    assert_status_private()
finally:
    (root / f"{run}.tty").write_bytes(log)
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    os.close(fd)
    os.waitpid(pid, 0)

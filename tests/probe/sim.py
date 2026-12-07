"""Runs the capability probe end to end without the game.

A fake game folder is made in a temporary directory. The real harness
(probe/harness/probe.mjs) is started against it, and Probe.lua runs in real Lua 5.1
against tests/probe/wow_mock.lua, with time sped up. The run passes when the harness
finishes with every report present and the checks at the bottom hold.

    .venv/Scripts/python.exe -I tests/probe/sim.py [--no-log | --late] [--keep]

--no-log closes the log lane, so the probe has to fall back to screenshots and the saved file.
--late starts the harness after the probe's first hello has gone unanswered.
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import zlib

from lupa import lua51

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HARNESS = os.path.join(ROOT, "probe", "harness", "probe.mjs")
MOCK = os.path.join(ROOT, "tests", "probe", "wow_mock.lua")
SCALE = 10          # virtual seconds per real second
STEP = 0.05         # virtual seconds per mock.advance
SLOTS = 60
NO_LOG = "--no-log" in sys.argv
KEEP = "--keep" in sys.argv
LATE = "--late" in sys.argv


class Game:
    """The fake client's process-wide state: what it knows about files, and its log buffer."""

    def __init__(self, root):
        self.root = root
        self.addons = os.path.join(root, "Interface", "AddOns")
        self.log_file = os.path.join(root, "Logs", "General.log")
        self.shots = os.path.join(root, "Screenshots")
        self.saved = os.path.join(root, "WTF", "Account", "TEST", "SavedVariables", "WowCopilotProbe.lua")
        self.buffer = bytearray()
        self.known_addons = set()
        self.known_files = set()
        self.shot_count = 0
        self.printed = []

    def launch(self):
        os.makedirs(os.path.dirname(self.log_file), exist_ok=True)
        with open(self.log_file, "wb") as handle:
            handle.write(b"12/6 12:34:56.789  [N][Connection] Client connection initialized\n")
        self.snapshot()

    def snapshot(self):
        """What exists now is what the client will know until the next snapshot."""
        self.known_addons = {name for name in os.listdir(self.addons) if os.path.isdir(os.path.join(self.addons, name))}
        self.known_files = set()
        for folder, _, files in os.walk(self.addons):
            for name in files:
                relative = os.path.relpath(os.path.join(folder, name), self.root)
                self.known_files.add(relative.replace("/", "\\").lower())

    def log(self, priority, text):
        stamp = datetime.datetime.now()
        line = "%d/%d %s.%03d  [%s][AddOn] %s\n" % (stamp.month, stamp.day, stamp.strftime("%H:%M:%S"),
                                                   stamp.microsecond // 1000, priority, text)
        self.buffer += line.encode("latin-1")
        if len(self.buffer) >= 96 * 1024:
            with open(self.log_file, "ab") as handle:
                handle.write(self.buffer)
            self.buffer = bytearray()

    def screenshot(self, fmt):
        os.makedirs(self.shots, exist_ok=True)
        self.shot_count += 1
        stamp = datetime.datetime.now().strftime("%m%d%y_%H%M%S")
        width, height = 1920, 1080
        # The mock swatch: rect 100,200,256,128 at scale 1 on a 768-unit-high screen.
        k = height / 768
        left, top, box_w, box_h = round(100 * k), round(height - 328 * k), round(256 * k), round(128 * k)
        ext = {"jpeg": "jpg", "tga": "tga", "png": "png"}.get(fmt, "jpg")
        path = os.path.join(self.shots, "WoWScrnShot_%s_%03d.%s" % (stamp, self.shot_count, ext))
        if ext == "jpg":
            data = bytes([0xFF, 0xD8, 0xFF, 0xC0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0xFF, 0xD9])
        else:
            def row(y, order):
                black, magenta = bytes(order((0, 0, 0))), bytes(order((255, 0, 255)))
                if top <= y < top + box_h:
                    return black * left + magenta * box_w + black * (width - left - box_w)
                return black * width
            if ext == "tga":
                header = bytes([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 24, 0x20])
                data = header + b"".join(row(y, lambda c: (c[2], c[1], c[0])) for y in range(height))
            else:
                raw = b"".join(b"\x00" + row(y, lambda c: c) for y in range(height))

                def chunk(kind, body):
                    return len(body).to_bytes(4, "big") + kind + body + zlib.crc32(kind + body).to_bytes(4, "big")
                header = width.to_bytes(4, "big") + height.to_bytes(4, "big") + bytes([8, 2, 0, 0, 0])
                data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 1)) + chunk(b"IEND", b"")
        with open(path, "wb") as handle:
            handle.write(data)

    def toc(self, name):
        try:
            with open(os.path.join(self.addons, name, name + ".toc"), "r", encoding="utf-8") as handle:
                return handle.read().splitlines()
        except OSError:
            return None


def run_session(game, first):
    """One UI session. Returns 'reload' or 'done'."""
    lua = lua51.LuaRuntime(encoding="latin-1", unpack_returned_tuples=True)

    def addon_files(name):
        if name not in game.known_addons:
            return None, "MISSING"
        lines = game.toc(name)
        if lines is None:
            return None, "MISSING"
        files = []
        for line in lines:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            try:
                with open(os.path.join(game.addons, name, line), "rb") as handle:
                    code = handle.read().decode("latin-1")
                if code.startswith("\xef\xbb\xbf"):
                    code = code[3:]
            except OSError:
                code = None
            files.append(lua.table_from({"chunk": "Interface/AddOns/%s/%s" % (name, line), "code": code}))
        return lua.table_from(files)

    def addon_meta(name, field):
        for line in game.toc(name) or []:
            if line.startswith("## %s:" % field):
                return line.split(":", 1)[1].strip()
        return None

    lua.globals()["__py"] = lua.table_from({
        "epoch": lambda: time.time() - lua.eval("__mock and __mock.clock or 0"),
        "print": lambda text: game.printed.append(text),
        "no_log": lambda: NO_LOG,
        "log": game.log,
        "addon_files": addon_files,
        "addon_known": lambda name: name in game.known_addons,
        "addon_meta": addon_meta,
        "addon_count": lambda: len(game.known_addons),
        "file_known": lambda path: path.replace("/", "\\").lower() in game.known_files,
        "screenshot": game.screenshot,
    })
    with open(MOCK, "r", encoding="utf-8") as handle:
        lua.execute(handle.read())
    mock = lua.globals()["__mock"]

    if os.path.exists(game.saved):
        with open(game.saved, "rb") as handle:
            lua.execute(handle.read().decode("latin-1"))
    for name in sorted(game.known_addons):
        lines = game.toc(name) or []
        if "## LoadOnDemand: 1" not in lines:
            mock.loadAddon(name)
    mock.fire("PLAYER_ENTERING_WORLD", first, not first)

    probe = lua.globals()["WowCopilotProbe"]
    clicked = set()
    deadline = time.time() + 120
    while time.time() < deadline:
        mock.advance(STEP)
        time.sleep(STEP / SCALE)
        if mock.reloadRequested:
            os.makedirs(os.path.dirname(game.saved), exist_ok=True)
            with open(game.saved, "wb") as handle:
                handle.write(mock.serialize("WowCopilotProbeDB").encode("latin-1"))
            return "reload", list(mock.errors.values())
        button = probe.button
        if button is not None and button.shown and button.text:
            label = button.text
            if label == "Close":
                return "done", list(mock.errors.values())
            if label not in clicked:
                clicked.add(label)
                mock.click(button)
    raise SystemExit("FAIL: session did not finish; panel says: %r" % (probe.text.text if probe.text else None))


def main():
    work = tempfile.mkdtemp(prefix="wcp-sim-")
    game_dir = os.path.join(work, "_forever_")
    results_dir = os.path.join(work, "results")
    os.makedirs(os.path.join(game_dir, "Interface", "AddOns"))
    node = shutil.which("node")
    subprocess.run([node, HARNESS, "install", "--game", game_dir, "--slots", str(SLOTS), "--results", results_dir], check=True)
    game = Game(game_dir)
    started = []

    def start_harness():
        started.append(subprocess.Popen(
            [node, HARNESS, "run", "--results", results_dir, "--time-scale", str(SCALE), "--max-minutes", "2"],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True))

    if LATE:
        # One handshake attempt lasts about 36 virtual seconds; the helper appears after that.
        threading.Timer(45 / SCALE, start_harness).start()
    else:
        start_harness()
        time.sleep(0.5)
    game.launch()

    errors = []
    first = True
    for _ in range(4):
        outcome, seen = run_session(game, first)
        errors += seen
        first = False
        if outcome == "done":
            break
        # The mock re-reads the AddOns folder on reload, as the wiki says clients do since 9.0.1.
        game.snapshot()
    else:
        raise SystemExit("FAIL: too many sessions")

    harness = started[0]
    try:
        output, _ = harness.communicate(timeout=60)
    except subprocess.TimeoutExpired:
        harness.kill()
        output, _ = harness.communicate()
        print(output[-3000:])
        raise SystemExit("FAIL: the harness did not finish")

    with open(os.path.join(results_dir, "state.json"), "r", encoding="utf-8") as handle:
        run = json.load(handle)["run"]
    with open(os.path.join(results_dir, "run-%s.json" % run), "r", encoding="utf-8") as handle:
        results = json.load(handle)

    failures = []

    def check(name, condition):
        if not condition:
            failures.append(name)

    saved_reports = (results.get("saved") or {}).get("db", {}).get("reports", {})
    if NO_LOG:
        reports = {stage: {name: {"data": data} for name, data in items.items()} for stage, items in saved_reports.items()}
        check("hello came through a screenshot", results["analysis"]["helloVia"] == "screenshot")
        check("no log message was seen", len(results["messages"]) == 0)
    else:
        reports = results["reports"]
        check("hello came through the log", results["analysis"]["helloVia"] == "log")
        # A helper that started late cannot judge this, and says so with null.
        check("a lone log line stays in the buffer", results["analysis"]["unpaddedLineReachesDiskAlone"] is (None if LATE else False))
        check("long lines arrive intact", [l["intact"] for l in results["longLines"]] == [True] * 4)
        check("200 buffer lines arrive", len(results["bufferLines"]) == 200)
        check("ten soak messages arrive", len(results.get("soak", [])) == 10)
        check("the probe said done", "done" in results)
    check("harness finished", results["phase"] == "finished" and harness.returncode == 0)
    if LATE:
        attempts = reports.get("A", {}).get("handshake", {}).get("data", {}).get("attempts")
        check("the handshake needed a retry (attempts: %s)" % attempts, attempts == 2)

    stage_a = reports.get("A", {})
    stage_b = reports.get("B", {})
    wanted_a = ["handshake", "env", "logflush", "slots", "errors", "signals", "encoding", "savedvars",
                "screenshots", "prereload", "reloadcalls"]
    wanted_b = ["handshake", "postreload", "addonlist", "soak", "longlines"]
    check("stage A reports: missing %s" % [n for n in wanted_a if n not in stage_a], all(n in stage_a for n in wanted_a))
    check("stage B reports: missing %s" % [n for n in wanted_b if n not in stage_b], all(n in stage_b for n in wanted_b))
    for stage, items in (("A", stage_a), ("B", stage_b)):
        for name, report in items.items():
            data = report["data"]
            check("%s/%s crashed: %s" % (stage, name, data.get("crashed")), not data.get("crashed"))
            check("%s/%s timed out" % (stage, name), not data.get("timedOut"))

    if "slots" in stage_a:
        slots = stage_a["slots"]["data"]["results"]
        check("fresh slot content ran", slots["fresh"].get("kind") == "fresh")
        check("untouched slot ran its first content", slots["untouched"].get("kind") == "initial")
        check("2 MB slot arrived whole", slots["big2m"].get("sum") == slots["big2m"].get("expectSum") and slots["big2m"].get("len") == 2 * 1024 * 1024)
        check("BOM and CRLF slot ran", slots["bomcrlf"].get("kind") == "bom-crlf")
        check("module error names the module file", "modules/Clock.lua:5:" in (slots["module"].get("moduleRun", {}).get("msg") or ""))
    if "postreload" in stage_b:
        post = stage_b["postreload"]["data"]
        check("saved payload survived the reload", post["savedVars"].get("bigOk") is True and post["savedVars"].get("listOk") is True
              and post["savedVars"].get("trickyOk") is True)
        check("slot is loadable again after reload", post["ringReset"].get("kind") == "fresh")
        check("edited file picked up", post["edit"].get("a") == "edited" and post["edit"].get("b") == "new-file")
        check("reload came from the button", post["reloadAttempt"] and post["reloadAttempt"].get("hardware") is True)
    if "reloadcalls" in stage_a:
        check("three reload calls were refused", stage_a["reloadcalls"]["data"].get("survived") is True)
    swatch = results["analysis"].get("swatch") or []
    check("swatch found where predicted", len(swatch) == 2 and all(
        s.get("found") and abs(s["found"]["left"] - s["predicted"]["left"]) <= 2 and abs(s["found"]["top"] - s["predicted"]["top"]) <= 2
        and abs(s["found"]["width"] - s["predicted"]["width"]) <= 2 for s in swatch))
    check("saved file parsed", (results.get("saved") or {}).get("db", {}).get("stage") in ("C", "done"))

    expected = ("WCP intentional", "not lua", "'=' expected", "Couldn't open", "unexpected symbol", "syntax error")
    surprises = [e for e in errors if not any(text in e for text in expected)]
    check("unexpected Lua errors: %s" % surprises[:5], not surprises)

    print("sessions ran; %d expected Lua errors; harness exit %s" % (len(errors) - len(surprises), harness.returncode))
    if failures or KEEP:
        print("work folder kept: " + work)
    else:
        shutil.rmtree(work, ignore_errors=True)
    if failures:
        print(output[-2500:])
        for failure in failures:
            print("FAIL: " + failure)
        raise SystemExit(1)
    print("PASS (%s)" % ("log lane closed" if NO_LOG else "helper started late" if LATE else "log lane open"))


if __name__ == "__main__":
    main()

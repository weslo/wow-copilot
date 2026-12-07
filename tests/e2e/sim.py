"""Runs wow-copilot end to end without the game.

A fake game folder, a fake helper home and a workspace are made in a temporary directory.
The real helper (server/cli.mjs, one process per tool call) talks to the real bridge addon and
a real workspace addon, which run in Lua 5.1 against tests/e2e/wow_mock.lua. Game time runs
ten times faster than real time.

    .venv/Scripts/python.exe -I tests/e2e/sim.py [--keep] [--verbose]

The mock follows what Phase 0 measured on the real client. A pass means the two halves agree
with each other and with those measurements, not that the game cannot surprise us.
"""
import datetime
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

from lupa import lua51

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CLI = os.path.join(ROOT, "server", "cli.mjs")
MOCK = os.path.join(ROOT, "tests", "e2e", "wow_mock.lua")
SCALE = 10
KEEP = "--keep" in sys.argv
VERBOSE = "--verbose" in sys.argv
ADDON = "TestUI"

CLOCK = '''local ADDON, ns = ...
local M = ns.NewModule("Clock")

function M:OnEnable()
    local frame = self:Frame("Frame", nil, UIParent)
    frame:SetPoint("TOP", Minimap, "BOTTOM", 0, -6)
    local text = frame:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    text:SetText(date("%H:%M"))
    self:Every(1, function() text:SetText(date("%H:%M")) end)
    TestUI_ClockShown = true
end
'''

BROKEN = '''local ADDON, ns = ...
local M = ns.NewModule("Broken")

function M:OnEnable()
    local missing = nil
    missing.field = 1
end
'''


class Game:
    """The fake client's process-wide state: what it knows about files, and its log buffer."""

    def __init__(self, root):
        self.root = root
        self.addons = os.path.join(root, "Interface", "AddOns")
        self.log_file = os.path.join(root, "Logs", "General.log")
        self.saved_dir = os.path.join(root, "WTF", "Account", "TEST", "SavedVariables")
        self.buffer = bytearray()
        self.known_addons = set()
        self.known_files = set()
        self.printed = []
        self.flushes = []

    def launch(self):
        os.makedirs(os.path.dirname(self.log_file), exist_ok=True)
        os.makedirs(self.saved_dir, exist_ok=True)
        with open(self.log_file, "wb") as handle:
            handle.write(b"12/6 12:34:56.789  [N][Connection] Client connection initialized\n")
        self.snapshot()

    def snapshot(self):
        """What exists now is what the client knows until the next login or reload."""
        self.known_addons = {name for name in os.listdir(self.addons) if os.path.isdir(os.path.join(self.addons, name))}
        self.known_files = set()
        for name in self.known_addons:
            base = os.path.join(self.addons, name)
            for folder, _, files in os.walk(base, followlinks=True):
                for file in files:
                    relative = os.path.relpath(os.path.join(folder, file), base)
                    self.known_files.add((name + "/" + relative.replace("\\", "/")).lower())

    def log(self, priority, text):
        stamp = datetime.datetime.now()
        text = text[:4089]  # the client cuts long lines
        line = "%d/%d %s.%03d  [%s][Lua] %s\n" % (stamp.month, stamp.day, stamp.strftime("%H:%M:%S"),
                                                 stamp.microsecond // 1000, priority, text)
        self.buffer += line.encode("latin-1")
        if len(self.buffer) >= 49152:  # measured: the buffer is written once it holds 48 KiB
            with open(self.log_file, "ab") as handle:
                handle.write(self.buffer)
            self.flushes.append(len(self.buffer))
            self.buffer = bytearray()

    def toc(self, name):
        try:
            with open(os.path.join(self.addons, name, name + ".toc"), "r", encoding="utf-8") as handle:
                return handle.read().splitlines()
        except OSError:
            return None

    def meta(self, name, field):
        for line in self.toc(name) or []:
            if line.startswith("## %s:" % field):
                return line.split(":", 1)[1].strip()
        return None


class Session:
    """One interface session: from login or reload to the next reload."""

    def __init__(self, game, first):
        self.game = game
        self.lua = lua = lua51.LuaRuntime(encoding="latin-1", unpack_returned_tuples=True)

        def addon_files(name):
            if name not in game.known_addons:
                return None, "MISSING"
            lines = game.toc(name)  # the TOC is read again at load time
            if lines is None:
                return None, "MISSING"
            files = []
            for line in lines:
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                relative = line.replace("\\", "/")
                code = None
                if (name + "/" + relative).lower() in game.known_files:
                    try:
                        with open(os.path.join(game.addons, name, *relative.split("/")), "rb") as handle:
                            code = handle.read().decode("latin-1")
                        if code.startswith("\xef\xbb\xbf"):
                            code = code[3:]
                    except OSError:
                        code = None
                files.append(lua.table_from({"chunk": "Interface/AddOns/%s/%s" % (name, relative), "code": code}))
            return lua.table_from(files)

        lua.globals()["__py"] = lua.table_from({
            "epoch": lambda: time.time() - lua.eval("__mock and __mock.clock or 0"),
            "print": lambda text: game.printed.append(text),
            "log": game.log,
            "addon_files": addon_files,
            "addon_count": lambda: len(game.known_addons),
        })
        with open(MOCK, "r", encoding="utf-8") as handle:
            lua.execute(handle.read())
        self.mock = lua.globals()["__mock"]

        for name in sorted(os.listdir(game.saved_dir)):
            if name.endswith(".lua"):
                with open(os.path.join(game.saved_dir, name), "rb") as handle:
                    lua.execute(handle.read().decode("latin-1"))

        loaded = set()

        def load(name):
            if name in loaded or name not in game.known_addons:
                return
            loaded.add(name)
            for field in ("Dependencies", "RequiredDeps", "OptionalDeps"):
                for dep in (game.meta(name, field) or "").split(","):
                    if dep.strip():
                        load(dep.strip())
            self.mock.loadAddon(name)

        for name in sorted(game.known_addons):
            if game.meta(name, "LoadOnDemand") != "1":
                load(name)
        self.mock.fire("PLAYER_LOGIN")
        self.mock.fire("PLAYER_ENTERING_WORLD", first, not first)

    def end(self):
        self.mock.fire("PLAYER_LOGOUT")
        for name in sorted(self.game.known_addons):
            variable = self.game.meta(name, "SavedVariables")
            if not variable or not self.mock.loaded[name]:
                continue
            text = self.mock.serialize(variable)
            if text is not None:
                with open(os.path.join(self.game.saved_dir, name + ".lua"), "wb") as handle:
                    handle.write(text.encode("latin-1"))


class Runner:
    """Runs the game in its own thread. Everything that touches Lua happens there."""

    def __init__(self, game):
        self.game = game
        self.actions = queue.Queue()
        self.stop = threading.Event()
        self.auto_reload = False
        self.sessions = 0
        self.errors = []
        self.crash = None
        self.thread = threading.Thread(target=self.run, daemon=True)

    def run(self):
        try:
            session = Session(self.game, True)
            self.sessions = 1
            last = time.time()
            while not self.stop.is_set():
                while not self.actions.empty():
                    self.actions.get()(session)
                now = time.time()
                session.mock.advance((now - last) * SCALE)
                last = now
                prompt = session.lua.globals()["WowCopilotReloadPrompt"]
                if self.auto_reload and prompt is not None and prompt.shown:
                    session.mock.click(prompt.reload)
                if session.mock.reloadRequested:
                    self.errors += list(session.mock.errors.values())
                    session.end()
                    self.game.snapshot()
                    session = Session(self.game, False)
                    self.sessions += 1
                    last = time.time()
                time.sleep(0.004)
            self.errors += list(session.mock.errors.values())
        except Exception as error:  # noqa: BLE001 - reported by the main thread
            self.crash = error

    def in_game(self, fn):
        box = queue.Queue(1)
        self.actions.put(lambda session: box.put(fn(session)))
        return box.get(timeout=20)


def main():
    work = tempfile.mkdtemp(prefix="wcp-e2e-")
    game_dir = os.path.join(work, "World of Warcraft", "_forever_")
    home = os.path.join(work, "home")
    workspace = os.path.join(work, "workspace")
    os.makedirs(os.path.join(game_dir, "Interface", "AddOns"))
    with open(os.path.join(work, "World of Warcraft", ".build.info"), "w", encoding="utf-8") as handle:
        handle.write("Branch!STRING:0|Version!STRING:0|Product!STRING:0\nus|1.60.1.99999|wowf\n")
    node = shutil.which("node")
    env = dict(os.environ, WOW_COPILOT_HOME=home, WOW_COPILOT_TIME_SCALE=str(SCALE))
    failures = []
    transcript = []

    def tool(name, cwd=workspace, **args):
        started = time.time()
        done = subprocess.run([node, CLI, name, "--json", json.dumps(args)], env=env, cwd=cwd if os.path.isdir(cwd) else work,
                              capture_output=True, text=True, encoding="utf-8", timeout=120)
        text = (done.stdout + done.stderr).strip()
        transcript.append("$ %s %s  (%.1f s, exit %d)\n%s\n" % (name, json.dumps(args), time.time() - started, done.returncode, text))
        if VERBOSE:
            print(transcript[-1])
        return text

    def check(name, condition):
        if not condition:
            failures.append(name)

    def expect(name, text, *needles):
        for needle in needles:
            check("%s: expected %r in the output" % (name, needle), needle in text)

    # --- Setup, before the game runs -------------------------------------------------
    out = tool("setup", game_dir=game_dir, workspace_dir=workspace, addon_name=ADDON, addon_title="Test UI", ring_size=60)
    expect("setup", out, "installed as AddOns\\WowCopilot", "60 slot addons", "Workspace: created", "now points")
    check("the workspace addon is linked into AddOns", os.path.isfile(os.path.join(game_dir, "Interface", "AddOns", ADDON, ADDON + ".toc")))
    out = tool("setup", game_dir=game_dir, workspace_dir=workspace)
    expect("setup again", out, "updated", "already exists", "already points")
    out = tool("doctor")
    expect("doctor", out, "Everything checks out", "ok    Workspace link")

    game = Game(game_dir)
    game.launch()
    runner = Runner(game)
    runner.thread.start()

    try:
        # --- First contact: the bridge is idle and has to be knocked awake -------------
        out = tool("status")
        expect("status", out, "Game: connected", "interface 16001", "of 60 left", ADDON + ": no modules")

        # --- Running Lua ---------------------------------------------------------------
        expect("eval expression", tool("eval", code="1 + 1"), "returned 1 value", "1: 2")
        out = tool("eval", code='local t = { a = 1, list = { 1, 2 }, f = print }\nreturn t, "two", nil')
        expect("eval values", out, "returned 3 value", "a = 1", "list = { 1, 2 }", "f = <function>", '2: "two"', "3: nil")
        out = tool("eval", code='print("hi", 5)\nerror("boom")')
        expect("eval error", out, "raised an error", "boom", "Printed:", "hi 5")
        expect("eval syntax error", tool("eval", code="return +"), "did not compile")
        expect("eval side effect", tool("eval", code='SendChatMessage("hello", "SAY")'), "Not run", "sends chat")
        expect("eval automation", tool("eval", code='CastSpellByName("Fireball")'), "Not run", "does not play the game")
        check("nothing with a side effect reached the game", "SendChatMessage" not in open(game.log_file, "rb").read().decode("latin-1"))

        # --- Build something and apply it by reload ------------------------------------
        modules = os.path.join(workspace, ADDON, "modules")
        with open(os.path.join(modules, "Clock.lua"), "w", encoding="utf-8") as handle:
            handle.write(CLOCK)
        with open(os.path.join(modules, "Broken.lua"), "w", encoding="utf-8") as handle:
            handle.write(BROKEN)
        runner.auto_reload = True
        out = tool("apply", reason="Add a clock under the minimap.")
        runner.auto_reload = False
        expect("apply", out, "Added to the TOC: modules\\Broken.lua, modules\\Clock.lua", "The interface reloaded",
               "Clock enabled", "Broken failed", "Lua errors from %s while loading: 1" % ADDON, "modules/Broken.lua:6")
        check("the game went through a reload", runner.sessions == 2)
        expect("the clock module ran", tool("eval", code="TestUI_ClockShown"), "1: true")
        out = tool("errors", all=True)
        expect("errors", out, "modules/Broken.lua:6", "attempt to index local 'missing'")

        # --- Combat: an eval waits for the fight to end --------------------------------
        runner.in_game(lambda session: session.mock.setCombat(True))
        out = tool("eval", code="return 6 * 7", timeout_seconds=4)
        expect("eval in combat", out, "in combat", "result_of")
        held = re.search(r"result_of: (\d+)", out)
        runner.in_game(lambda session: session.mock.setCombat(False))
        time.sleep(1.0)
        if held:
            expect("eval after combat", tool("eval", result_of=int(held.group(1))), "1: 42")

        # --- The kill switch, and a command that was given up on never runs late -------
        runner.in_game(lambda session: session.mock.slash("/wcp off"))
        out = tool("eval", code="WCP_TEST_LATE = true return 1", timeout_seconds=3)
        expect("eval while switched off", out, "did not answer")
        runner.in_game(lambda session: session.mock.slash("/wcp on"))
        expect("eval after switching on", tool("eval", code="WCP_TEST_LATE"), "1: nil")

        # --- A plain reload request ----------------------------------------------------
        runner.auto_reload = True
        out = tool("reload", reason="Checking the reload path.")
        runner.auto_reload = False
        expect("reload", out, "The interface reloaded", "Clock enabled")
        check("the game went through a second reload", runner.sessions == 3)

        out = tool("status")
        expect("status at the end", out, "Game: connected", "Clock enabled", "Lua errors this session: 1")
        left = re.search(r"Slots: (\d+) of 60 left", out)
        check("slots are being counted", left is not None and 0 < int(left.group(1)) < 60)
    finally:
        runner.stop.set()
        runner.thread.join(timeout=10)

    if runner.crash:
        failures.append("the mock game crashed: %r" % runner.crash)
    expected = ("Broken.lua",)
    surprises = [e for e in runner.errors if not any(text in e for text in expected)]
    check("unexpected Lua errors: %s" % surprises[:5], not surprises)
    check("the log reached the disk in buffer-sized pieces", len(game.flushes) > 5 and min(game.flushes) >= 49152)
    printed = "\n".join(game.printed)
    check("the bridge told the player it was switched off", "switched off" in printed)

    print("%d tool calls, %d interface sessions, %d log flushes, %d expected Lua errors" % (
        len(transcript), runner.sessions, len(game.flushes), len(runner.errors) - len(surprises)))
    if failures or KEEP:
        print("work folder kept: " + work)
    else:
        shutil.rmtree(work, ignore_errors=True)
    if failures:
        print("\n".join(transcript)[-6000:])
        for failure in failures:
            print("FAIL: " + failure)
        raise SystemExit(1)
    print("PASS")


if __name__ == "__main__":
    main()

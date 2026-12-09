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
import zipfile
import threading
import time

from lupa import lua51

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CLI = os.path.join(ROOT, "plugins", "wow-copilot", "server", "cli.mjs")
MOCK = os.path.join(ROOT, "tests", "e2e", "wow_mock.lua")
SCALE = 10
KEEP = "--keep" in sys.argv
VERBOSE = "--verbose" in sys.argv
ADDON = "TestUI"

CLOCK = '''local ADDON, ns = ...
local M = ns.NewModule("Clock")

function M:OnEnable()
    local frame = self:Frame("Frame", "TestUIClock", UIParent)
    frame:SetSize(120, 16)
    frame:SetPoint("TOP", Minimap, "BOTTOM", 0, -6)
    local text = frame:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    text:SetText(date("%H:%M"))
    self:Every(1, function() text:SetText(date("%H:%M")) end)
    TestUI_ClockShown = true
    TestUI_ClockVersion = 1
end
'''

HELLO = '''local ADDON, ns = ...
local M = ns.NewModule("%s")

function M:OnEnable()
    %s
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
        self.shots = os.path.join(root, "Screenshots")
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

    def screenshot(self, fmt):
        """A 640 x 360 picture: grey, with a magenta box where every mock frame says it is."""
        os.makedirs(self.shots, exist_ok=True)
        stamp = datetime.datetime.now().strftime("%m%d%y_%H%M%S")
        width, height = 640, 360
        k = height / 768.0
        left, top, box_w, box_h = int(100 * k), int(height - 328 * k), int(256 * k), int(128 * k)
        ext = {"jpeg": "jpg", "tga": "tga", "png": "png"}.get(fmt, "jpg")
        path = os.path.join(self.shots, "WoWScrnShot_%s.%s" % (stamp, ext))
        if ext == "tga":
            grey, magenta = bytes((40, 40, 40)), bytes((255, 0, 255))  # blue, green, red
            rows = []
            for y in range(height):
                if top <= y < top + box_h:
                    rows.append(grey * left + magenta * box_w + grey * (width - left - box_w))
                else:
                    rows.append(grey * width)
            header = bytes([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 24, 0x20])
            data = header + b"".join(rows)
        else:
            data = bytes([0xFF, 0xD8, 0xFF, 0xD9])
        with open(path, "wb") as handle:
            handle.write(data)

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
            "addon_name": lambda index: sorted(game.known_addons)[int(index) - 1],
            "addon_meta": game.meta,
            "screenshot": game.screenshot,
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
            if name == "WowCopilot" and self.game.lose_saved:
                # A client that does not keep the bridge's saved data across this reload.
                saved = os.path.join(self.game.saved_dir, name + ".lua")
                if os.path.exists(saved):
                    os.remove(saved)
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
    # No looking for a real game on this computer: the test only ever uses its own folder.
    env = dict(os.environ, WOW_COPILOT_HOME=home, WOW_COPILOT_TIME_SCALE=str(SCALE), WOW_COPILOT_GAME_BASES="")
    failures = []
    transcript = []

    def tool(tool_name, cwd=workspace, extra_env=None, **args):
        started = time.time()
        done = subprocess.run([node, CLI, tool_name, "--json", json.dumps(args)], env=dict(env, **(extra_env or {})),
                              cwd=cwd if os.path.isdir(cwd) else work,
                              capture_output=True, text=True, encoding="utf-8", timeout=120)
        text = (done.stdout + done.stderr).strip()
        transcript.append("$ %s %s  (%.1f s, exit %d)\n%s\n" % (tool_name, json.dumps(args), time.time() - started, done.returncode, text))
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
    out = tool("setup", game_dir=game_dir, workspace_dir=workspace, addon_name=ADDON, addon_title="Test UI", ring_size=300)
    expect("setup", out, "installed as AddOns\\WowCopilot", "300 slot addons", "Workspace: created", "now points")
    check("the workspace addon is linked into AddOns", os.path.isfile(os.path.join(game_dir, "Interface", "AddOns", ADDON, ADDON + ".toc")))
    out = tool("setup", game_dir=game_dir, workspace_dir=workspace)
    expect("setup again", out, "updated", "already exists", "already points")
    out = tool("doctor")
    expect("doctor", out, "Everything checks out", "ok    Workspace link")

    game = Game(game_dir)
    game.lose_saved = False
    game.launch()
    runner = Runner(game)
    runner.thread.start()

    try:
        # --- First contact: the bridge is idle and has to be knocked awake -------------
        out = tool("status")
        expect("status", out, "Game: connected", "interface 16001", "of 300 left", ADDON + ": no modules")

        # --- The self-test: run once for a client build the helper has not met ---------
        expect("the first contact brings a self-test", out, "This is the first contact with this client build",
               "Self-test for client build 1.60.1.99999 with bridge", "everything wow-copilot needs is there (15 checks)",
               "Not known yet: saved data comes back after a reload. The next reload that Claude asks for settles it.",
               "Not available, and not needed: Secret values can be recognised.")
        check("the self-test is the helper's own words, outside the block of game text", out.index("Self-test for") < out.index("<game-data"))
        out = tool("status")
        check("it is not run again for the same build", "Self-test" not in out)
        out = tool("doctor", selftest=True)
        expect("the doctor lists every check", out, "ok    Game answers", "ok    Self-test, lanes: A slot was loaded and the answer came back through the log: yes",
               "ok    Self-test, guard: The eval guard stops a blocked function however its name is put together: yes",
               "ok    Self-test, api.secret: Secret values can be recognised: no, and not needed", "Everything checks out",
               "What the game reported for the self-test:", "errors.where: ", "wcp-selftest")
        check("the guard's own test left nothing behind", runner.in_game(
            lambda session: session.lua.eval("WowCopilotSelfTestProbe == nil and WowCopilotSelfTestSpace == nil")))
        check("and is not counted as a blocked call", "stopped by the eval guard" not in tool("status"))

        # A patch arrives: a new build, and with it the client loses its screenshot call.
        patch = 'GetBuildInfo = function() return "1.60.2", "100000", "Dec 9 2026", 16002 end\n%s'
        runner.in_game(lambda session: session.lua.execute(patch % "WCP_KEPT_SCREENSHOT, Screenshot = Screenshot, nil"))
        runner.in_game(lambda session: session.mock.slash("/wcp"))  # the bridge says hello again, with the new build
        out = tool("eval", code="return 1 + 1")
        expect("whichever tool makes contact brings the news", out, "1: 2", "The client or the bridge has changed since the last check (build 1.60.1.99999",
               "Self-test for client build 1.60.2.100000", "1 of 15 checks FAILED: The game can take its own screenshot.", "wow_doctor with selftest: true shows the details")
        out = tool("status")
        expect("a failed self-test stays in view", out, "1 of 15 checks FAILED: The game can take its own screenshot.")
        out = tool("doctor")
        expect("the doctor fails on it", out, "FAIL  Self-test: Self-test for client build 1.60.2.100000", "check(s) failed")
        out = tool("doctor", selftest=True)
        expect("and names the missing call", out, "FAIL  Self-test, api.screenshot: The game can take its own screenshot: NO", "api.screenshot: not there: Screenshot")
        # The next build puts it back.
        runner.in_game(lambda session: session.lua.execute(patch.replace("100000", "100001") % "Screenshot = WCP_KEPT_SCREENSHOT"))
        runner.in_game(lambda session: session.mock.slash("/wcp"))
        out = tool("status")
        expect("the next build is checked in its turn", out, "Self-test for client build 1.60.2.100001", "everything wow-copilot needs is there")
        check("and the failure is gone", "FAILED" not in out)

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

        # --- The bridge's own guard: names the helper's text check could not read ------
        def acted():
            return runner.in_game(lambda session: list(session.mock.acted.values()))

        out = tool("eval", code='return _G["Send" .. "ChatMessage"]("hello", "SAY")')
        expect("a name put together at run time", out, "raised an error", "wow-copilot blocked SendChatMessage")
        out = tool("eval", code='local name = "Set" .. "CVar"\nreturn C_CVar[name]("scriptErrors", "1")')
        expect("a member put together at run time", out, "wow-copilot blocked C_CVar.SetCVar")
        out = tool("eval", code='return C_CVar.GetCVar("scriptErrors"), _G.UIParent == UIParent')
        expect("reading through a guarded namespace still works", out, '1: "0"', "2: true")
        out = tool("eval", code='local list = _G["Slash" .. "CmdList"]\nreturn list.WOWCOPILOT("off")')
        expect("a table that runs commands", out, "wow-copilot blocked SlashCmdList")
        # The guard's own machinery is not a way to the real global table.
        out = tool("eval", code='return getmetatable(_G), getmetatable(C_CVar), rawget(_G, "Send" .. "ChatMessage")')
        expect("the guard's metatables are closed", out, "1: false", "2: false", "3: nil")
        out = tool("eval", code='return getmetatable(_G).__newindex["Send" .. "ChatMessage"]("through the metatable", "SAY")')
        expect("no way through the metatable", out, "raised an error")
        out = tool("eval", code='setmetatable(_G, {})\nreturn _G["Send" .. "ChatMessage"]("after replacing the metatable", "SAY")')
        expect("the metatable cannot be replaced", out, "raised an error")
        out = tool("eval", code="local later = function() WCP_LATER = _G['Send' .. 'ChatMessage'] ~= nil and pcall(_G['Send' .. 'ChatMessage'], 'later', 'SAY') end\n"
                                "C_Timer.After(0.1, later)\nreturn 1")
        expect("a function left behind for a timer", out, "1: 1")
        time.sleep(0.3)
        check("is still guarded when the timer runs it", runner.in_game(lambda session: session.lua.globals().WCP_LATER) is False)
        # An answer has a size.
        out = tool("eval", code="local t = {}\nfor i = 1, 30 do t[i] = i end\nreturn unpack(t)")
        expect("many values", out, "returned 20 value(s)", "20: 20", "(and 10 more value(s), not sent)")
        out = tool("eval", code='local t = {}\nfor i = 1, 60 do\n  local row = {}\n  for j = 1, 60 do row[j] = "0123456789012345678901234567890123456789" end\n'
                                '  t[i] = row\nend\nreturn t, t, t, t, t, t, t, t, t, t, t, t, t, t, t, t, t, t')
        expect("an answer too large to send", out, "the answer was too large to send")
        out = tool("eval", code="WCP_TEST_GLOBAL = 5\nreturn WCP_TEST_GLOBAL, _G.WCP_TEST_GLOBAL")
        expect("globals can still be set and read", out, "1: 5", "2: 5")
        check("no blocked call acted: %s" % acted(), acted() == [])
        out = tool("eval", code='SendChatMessage("agreed", "SAY")\nreturn 1', confirm_side_effects=True)
        expect("with the player's yes the call goes through", out, "1: 1")
        check("the agreed call acted, once", acted() == ["chat:agreed"])
        out = tool("eval", code='return _G["Cast" .. "SpellByName"]("Fireball")', confirm_side_effects=True)
        expect("gameplay stays blocked, yes or no", out, "wow-copilot blocked CastSpellByName")
        check("nothing was cast", acted() == ["chat:agreed"])
        expect("the status counts what the guard stopped", tool("status"), "Guards so far: 5 call(s) stopped by the eval guard")
        expect("a slash command is the player's to type, with or without a yes",
               tool("eval", code='SlashCmdList.SCRIPT("x = 1")', confirm_side_effects=True), "Not run", "the player's to type")

        # --- Build something and apply it by reload ------------------------------------
        modules = os.path.join(workspace, ADDON, "modules")
        with open(os.path.join(modules, "Clock.lua"), "w", encoding="utf-8") as handle:
            handle.write(CLOCK)
        with open(os.path.join(modules, "Broken.lua"), "w", encoding="utf-8") as handle:
            handle.write(BROKEN)
        with open(os.path.join(modules, "Extra.lua"), "w", encoding="utf-8") as handle:
            handle.write(HELLO % ("Extra", "TestUI_Extra = true"))
        runner.auto_reload = True
        out = tool("apply", reason="Add a clock under the minimap.")
        runner.auto_reload = False
        expect("apply", out, "Added to the TOC: modules\\Broken.lua, modules\\Clock.lua, modules\\Extra.lua", "Applied live, without a reload",
               "Clock enabled", "Broken failed", "Lua errors raised by this change: 1", "modules/Broken.lua:6")
        check("new modules need no reload", runner.sessions == 1)
        expect("the clock module ran", tool("eval", code="TestUI_ClockShown"), "1: true")
        out = tool("errors", all=True)
        expect("errors", out, "modules/Broken.lua:6", "attempt to index local 'missing'")

        # --- The live loop: change modules in the running game, with no reload ---------
        def write_module(name, text):
            with open(os.path.join(modules, name), "w", encoding="utf-8") as handle:
                handle.write(text)

        expect("nothing to apply", tool("apply"), "Nothing to apply")
        write_module("Clock.lua", CLOCK.replace("ClockVersion = 1", "ClockVersion = 2"))
        expect("status shows what is not applied yet", tool("status"), "Not yet in the game: modules/Clock.lua")
        out = tool("apply")
        expect("live apply", out, "Applied live, without a reload: modules/Clock.lua", "Clock enabled", "Lua errors raised by this change: none")
        check("a live apply does not reload", runner.sessions == 1)
        expect("the new version runs", tool("eval", code="TestUI_ClockVersion"), "1: 2")
        expect("status after a live apply", tool("status"), "The game has every file of the addon as it is on disk")

        write_module("Hello.lua", HELLO % ("Hello", "local missing = nil\n    missing.field = 1"))
        out = tool("apply")
        expect("a new module that fails", out, "Added to the TOC: modules\\Hello.lua", "Applied live", "Hello failed",
               "modules/Hello.lua:6", "Lua errors raised by this change: 1")
        write_module("Hello.lua", HELLO % ("Howdy", "TestUI_Howdy = true"))
        out = tool("apply")
        expect("a module renamed inside its file", out, "Howdy enabled", "Lua errors raised by this change: none")
        check("the old name is gone", "Hello" not in out.split("Modules:")[-1])
        write_module("Hello.lua", "local ADDON, ns = ...\nlocal M = ns.NewModule('Howdy')\nfunction M:OnEnable( end\n")
        out = tool("apply", extra_env={"WOW_COPILOT_NO_LUACHECK": "1"})
        expect("a file that does not compile", out, "modules/Hello.lua did not load", "Hello.lua:3:")
        os.remove(os.path.join(modules, "Hello.lua"))
        out = tool("apply")
        expect("a deleted module", out, "Removed from the TOC: modules\\Hello.lua", "Removed from the game, because their files are gone: Howdy")

        runtime_file = os.path.join(workspace, ADDON, "Runtime.lua")
        with open(runtime_file, "a", encoding="utf-8") as handle:
            handle.write("-- a change that only a reload picks up\n")
        expect("live mode refuses what needs a reload", tool("apply", mode="live"), "Not applied: these files are only read at a reload: Runtime.lua")
        runner.auto_reload = True
        out = tool("apply")
        runner.auto_reload = False
        expect("a change that needs a reload", out, "A reload is needed", "Runtime.lua", "The interface reloaded", "Clock enabled",
               "Broken failed", "Lua errors from %s while loading: 1" % ADDON, "modules/Broken.lua:6")
        check("that apply went through a reload", runner.sessions == 2)

        # A module the game loaded at login, not one swapped in live, is matched to its file too.
        os.remove(os.path.join(modules, "Extra.lua"))
        out = tool("apply")
        expect("a deleted module that was loaded at login", out, "Removed from the TOC: modules\\Extra.lua",
               "Removed from the game, because their files are gone: Extra")
        check("deleting it needed no reload", runner.sessions == 2)

        # --- Looking at the interface --------------------------------------------------
        out = tool("inspect", what="frame", name="TestUIClock")
        expect("inspect frame", out, "TestUIClock: Frame, visible", "120 x 16", "anchor: TOP to Minimap BOTTOM, offset 0, -6", "parent UIParent", "FontString")
        out = tool("inspect", what="api", names=["C_Timer", "C_Timer.After", "NoSuchThing"])
        expect("inspect api", out, "C_Timer: table", "After()", "C_Timer.After: function", "NoSuchThing: does not exist")
        expect("inspect tree", tool("inspect", what="tree", name="UIParent", depth=1), "UIParent: Frame", "  TestUIClock: Frame, shown")
        expect("inspect focus", tool("inspect", what="focus"), "Minimap: Frame", "inside: UIParent")
        expect("inspect screen", tool("inspect", what="screen"), "640 x 360 pixels")
        expect("inspect addons", tool("inspect", what="addons"), "TestUI", "WowCopilot", "300 of them wow-copilot slots")
        expect("inspect something missing", tool("inspect", what="frame", name="NoSuchFrame"), "there is nothing called NoSuchFrame")
        out = tool("inspect", what="doc", search="container",
                   names=["C_Container.GetContainerNumSlots", "SetAbbreviateNumberData", "UNIT_AURA", "Enum.ItemQuality", "C_Container", "NoSuchFunction"])
        expect("the client's own documentation", out,
               "C_Container.GetContainerNumSlots(containerIndex: BagIndex) -> numSlots: number",
               "SetAbbreviateNumberData(data: table<NumberAbbrevData>?)", "marked: SecretArguments=NotAllowed",
               "UNIT_AURA (event): unitTarget: UnitTokenVariant, updateInfo: UnitAuraUpdateInfo?", "marked: SecretWhenAurasRestricted=true",
               "ItemQuality (enumeration): Poor = 0, Common = 1", "C_Container (system)", "1 functions: C_Container.GetContainerNumSlots",
               "1 events: BAG_UPDATE", "NoSuchFunction: not in the documentation", '2 documented name(s) contain "container"')

        # --- What is installed, and what it saved (read from disk) ----------------------
        out = tool("addons")
        expect("installed addons", out, "2 addons in", "TestUI", '("Test UI")', "saves data", "WowCopilot")
        check("slots are not listed as addons", "WowCopilot_Slot_" not in out)
        out = tool("addons", name=ADDON)
        expect("one addon", out, "Manifest: TestUI.toc, interface 16001", "Works with: WowCopilot", "Saved per account, as globals: TestUIDB",
               "saved file (account)", "Runtime.lua, modules/Broken.lua, modules/Clock.lua")
        out = tool("savedvars", addon="WowCopilot")
        expect("saved data", out, "WowCopilotDB = {", "enabled = true", "stats = { -- table with", "errors = { -- list of")
        out = tool("savedvars", addon="WowCopilot", variable="WowCopilotDB", path="errors.1")
        expect("a place in saved data", out, "WowCopilotDB.errors.1 = {", 'kind = "error"', "Broken.lua:6")
        expect("a place that is not there", tool("savedvars", addon="WowCopilot", variable="WowCopilotDB", path="no.such"), "There is nothing at")

        out = tool("screenshot", frame="TestUIClock")
        expect("screenshot of a frame", out, "Screenshot of TestUIClock", "153 x 93 pixels", "[picture attached: image/png")
        saved = re.search(r"saved as (.+\.png)\.", out)
        check("the picture was saved", saved is not None and os.path.isfile(saved.group(1)))
        expect("screenshot of the screen", tool("screenshot"), "the whole screen: 640 x 360 pixels")
        check("the game's own TGA files were cleaned up", not [n for n in os.listdir(game.shots) if n.endswith(".tga")])
        expect("the screenshot format was put back", tool("inspect", what="cvars", names=["screenshotFormat", "noSuchSetting"]),
               'screenshotFormat = "jpeg"', "noSuchSetting = (no such setting)")

        # --- Checkpoints and undo ------------------------------------------------------
        expect("checkpoint", tool("checkpoint", message="Clock, version two"), "Saved checkpoint")
        expect("nothing to checkpoint", tool("checkpoint", message="Again"), "Nothing to save")
        write_module("Clock.lua", CLOCK.replace("ClockVersion = 1", "ClockVersion = 3"))
        expect("apply version three", tool("apply"), "Applied live")
        expect("version three runs", tool("eval", code="TestUI_ClockVersion"), "1: 3")
        out = tool("undo")
        expect("undo of unsaved changes", out, "Set aside the changes", "Applied live, without a reload: modules/Clock.lua")
        expect("version two is back", tool("eval", code="TestUI_ClockVersion"), "1: 2")
        write_module("Clock.lua", CLOCK.replace("ClockVersion = 1", "ClockVersion = 4"))
        tool("apply")
        tool("checkpoint", message="Clock, version four")
        out = tool("undo")
        expect("undo of a checkpoint", out, "Undid checkpoint", "Clock, version four", "Applied live")
        expect("version two is back again", tool("eval", code="TestUI_ClockVersion"), "1: 2")

        # --- Combat: an eval waits for the fight to end --------------------------------
        runner.in_game(lambda session: session.mock.setCombat(True))
        out = tool("eval", code="return 6 * 7", timeout_seconds=4)
        expect("eval in combat", out, "in combat", "result_of")
        held = re.search(r"result_of: (\d+)", out)
        # Nothing is looked at or changed during the fight; the bridge still says how it is.
        expect("status answers during a fight", tool("status"), "IN COMBAT")
        expect("no questions during a fight", tool("inspect", what="frame", name="Minimap", timeout_seconds=2), "The player is in combat")
        shots_before = sorted(os.listdir(game.shots))
        expect("no screenshots during a fight", tool("screenshot", timeout_seconds=2), "takes no screenshots during a fight")
        expect("no self-test during a fight either", tool("doctor", selftest=True), "ok    Game answers", "FAIL  Self-test: The player is in combat")
        write_module("Clock.lua", CLOCK.replace("ClockVersion = 1", "ClockVersion = 5"))
        expect("a change waits for the fight to end", tool("apply", timeout_seconds=2), "The player is in combat, so the change waits")
        check("nothing changed during the fight", runner.in_game(lambda session: session.lua.globals().TestUI_ClockVersion) == 2)
        runner.in_game(lambda session: session.mock.setCombat(False))
        time.sleep(1.0)
        check("the change went in when the fight ended", runner.in_game(lambda session: session.lua.globals().TestUI_ClockVersion) == 5)
        check("no picture was taken that nobody waits for", sorted(os.listdir(game.shots)) == shots_before)

        def prompt_shown(session):
            prompt = session.lua.globals().WowCopilotReloadPrompt
            return bool(prompt is not None and prompt.shown)

        # A window that asks for a click waits for the fight to end as well.
        runner.in_game(lambda session: session.mock.setCombat(True))
        out = tool("reload", reason="Checking the reload path in a fight.", wait_seconds=2)
        expect("a reload asked for in a fight", out, "The player is in combat, so the reload button waits")
        check("no window during the fight", not runner.in_game(prompt_shown))
        runner.in_game(lambda session: session.mock.setCombat(False))
        check("the window appears when the fight ends", runner.in_game(prompt_shown))
        runner.in_game(lambda session: session.mock.setCombat(True))
        check("and steps aside when the next one starts", not runner.in_game(prompt_shown))
        runner.in_game(lambda session: session.mock.setCombat(False))
        check("and comes back after it", runner.in_game(prompt_shown))
        runner.in_game(lambda session: session.mock.click(session.lua.globals().WowCopilotReloadPrompt.later))
        check("Not now takes it away", not runner.in_game(prompt_shown))

        # Switching off during a fight drops what was waiting for the fight to end.
        runner.in_game(lambda session: session.mock.setCombat(True))
        expect("code held back by a fight", tool("eval", code="WCP_AFTER_OFF = true return 1", timeout_seconds=2), "in combat")
        runner.in_game(lambda session: session.mock.slash("/wcp off"))
        runner.in_game(lambda session: session.mock.setCombat(False))
        time.sleep(0.3)
        check("switched off in a fight, the waiting code never runs", runner.in_game(lambda session: session.lua.globals().WCP_AFTER_OFF) is None)
        runner.in_game(lambda session: session.mock.slash("/wcp on"))
        expect("and the bridge is back after /wcp on", tool("eval", code="return WCP_AFTER_OFF"), "1: nil")
        expect("apply after the fight", tool("apply"), "Applied live, without a reload: modules/Clock.lua")
        if held:
            expect("eval after combat", tool("eval", result_of=int(held.group(1))), "1: 42")

        # --- Slot files and calls that did not come from this helper -------------------
        def bridge(session):
            return session.mock.namespaces["WowCopilot"].B

        def plant(session):
            b = bridge(session)
            real, cursor, last = b.session, int(b.link.cursor), int(b.link.lastCommand)
            later, run = int(time.time()) + 600, '{ id = %d, exp = %d, kind = "eval", code = "WCP_PLANT_%s = true" }'
            payloads = [
                '{ v = 1, s = "0badc0de", cmds = { %s } }' % (run % (last + 1, later, "SESSION")),   # another session
                '{ v = 7, s = "%s", cmds = { %s } }' % (real, run % (last + 1, later, "VERSION")),   # another protocol version
                '{ v = 1, s = "%s", cmds = { %s } }' % (real, run % (last, later, "REPLAY")),        # a command number already used
                '{ v = 1, knock = "stale", wall = %d }' % (int(time.time()) - 3600),                 # an hour-old knock
                '"not a table"',
                '{ v = 1, s = "%s", cmds = { %s } }' % (real, run % (last + 1, 1, "EXPIRED")),       # given up on long ago
            ]
            for i, payload in enumerate(payloads):
                n = cursor + 1 + i
                with open(os.path.join(game.addons, "WowCopilot_Slot_%04d" % n, "Slot.lua"), "w", encoding="utf-8") as handle:
                    handle.write("WowCopilot_Receive(%d, %s)\n" % (n, payload))
            # Another addon calls the bridge's entry point itself, with everything right but the moment.
            session.lua.execute('WowCopilot_Receive(%d, { v = 1, s = "%s", cmds = { %s } })' % (cursor + 1, real, run % (last + 1, later, "STRAY")))
            session.mock.slash("/wcp")  # the player asks the bridge to connect now, so it loads slots quickly
            return cursor + len(payloads), int(b.link.seq)

        def planted(session):
            ran = [name for name in ("SESSION", "VERSION", "REPLAY", "EXPIRED", "STRAY") if session.lua.globals()["WCP_PLANT_" + name]]
            return int(bridge(session).link.cursor), int(bridge(session).link.seq), ran

        target, said = runner.in_game(plant)
        waited = time.time() + 20
        while time.time() < waited and runner.in_game(planted)[0] < target:
            time.sleep(0.1)
        cursor, seq, ran = runner.in_game(planted)
        check("the planted slots were loaded", cursor >= target)
        check("nothing planted ran: %s" % ran, ran == [])
        check("the bridge named the wrong version and the expired command, and did not answer the stale knock (%d messages)" % (seq - said), seq == said + 2)
        out = tool("status")
        expect("the status counts them", out, "1 command(s) skipped as too old", "1 call(s) to the bridge from outside a slot ignored")
        expect("the helper still gets through", tool("eval", code="return 7 * 6"), "1: 42")

        # Not "return WowCopilot.RegisterWorkspace(...)": a tail call would hide the caller.
        impostor = ('(loadstring([[local ok = WowCopilot.RegisterWorkspace("%s", { ListModules = function() return {} end, '
                    'Load = function() WCP_HIJACKED = true return true, nil, {} end }) return ok]], "@Interface/AddOns/%s/Main.lua"))()')
        refused = runner.in_game(lambda session: session.lua.eval(impostor % (ADDON, "Hostile")))
        check("another addon cannot register in the workspace addon's name", refused is False)
        refused = runner.in_game(lambda session: session.lua.eval(impostor % (ADDON, ADDON)))
        check("not even with a chunk that claims to be the addon: the first registration stands", refused is False)
        refused = runner.in_game(lambda session: session.lua.eval(impostor % ("NotLoadedYet", "Hostile")))
        check("an addon cannot register a name that is not its own folder", refused is False)
        write_module("Clock.lua", CLOCK.replace("ClockVersion = 1", "ClockVersion = 6"))
        expect("the next change still goes to the real addon", tool("apply"), "Applied live", "Clock enabled")
        check("and not to the impostor", runner.in_game(lambda session: session.lua.globals().WCP_HIJACKED) is None)
        check("version six runs", runner.in_game(lambda session: session.lua.globals().TestUI_ClockVersion) == 6)
        expect("the status counts the refusals", tool("status"), "3 registration(s) by the wrong addon refused")

        # --- The kill switch, and a command that was given up on never runs late -------
        def quiet():
            return runner.in_game(lambda session: (int(bridge(session).link.cursor), int(bridge(session).link.seq), len(game.buffer), os.path.getsize(game.log_file)))

        runner.in_game(lambda session: session.mock.slash("/wcp off"))
        before = quiet()
        out = tool("eval", code="WCP_TEST_LATE = true return 1", timeout_seconds=3)
        expect("eval while switched off", out, "did not answer")
        time.sleep(1.0)  # ten seconds in the game: several slot loads, were it on
        check("switched off, the bridge loads no slot and writes nothing: %s then %s" % (before, quiet()), quiet() == before)
        runner.in_game(lambda session: session.mock.slash("/wcp on"))
        expect("eval after switching on", tool("eval", code="WCP_TEST_LATE"), "1: nil")

        # Off is the player's switch, not the session's: it holds across a reload.
        runner.in_game(lambda session: session.mock.slash("/wcp off"))
        sessions = runner.sessions
        runner.in_game(lambda session: session.lua.execute("__mock.reloadRequested = true"))
        waited = time.time() + 20
        while time.time() < waited and runner.sessions == sessions:
            time.sleep(0.05)
        time.sleep(1.0)
        check("the reload happened", runner.sessions == sessions + 1)
        check("still off after a reload: no slot loaded, nothing said", quiet()[:2] == (0, 0))
        expect("the helper finds nobody home", tool("status", wait_seconds=4), "Game: not connected")
        runner.in_game(lambda session: session.mock.slash("/wcp on"))
        expect("eval after switching on again", tool("eval", code="return 1 + 1"), "1: 2")

        # --- A plain reload request ----------------------------------------------------
        runner.auto_reload = True
        out = tool("reload", reason="Checking the reload path.")
        runner.auto_reload = False
        expect("reload", out, "The interface reloaded", "Clock enabled")
        check("the game went through another reload", runner.sessions == 4)

        # Saved data that does not survive a reload: noticed at the one moment it can be told
        # for certain, a reload the helper asked for, and kept in view until a reload keeps it.
        game.lose_saved = True
        runner.auto_reload = True
        out = tool("reload", reason="Checking that saved data comes back.")
        runner.auto_reload = False
        game.lose_saved = False
        expect("lost saved data is noticed", out, "The interface reloaded", "Saved data did not come back after this reload")
        check("in the helper's own words", out.index("Saved data did not come back") < out.index("<game-data"))
        out = tool("status")
        expect("and it stays in view", out, "FAILED: Saved data comes back after a reload")
        out = tool("status")
        expect("also after the bridge has looked again in this session", out, "FAILED: Saved data comes back after a reload")
        runner.auto_reload = True
        out = tool("reload", reason="And once more, with saved data kept.")
        runner.auto_reload = False
        expect("the next reload", out, "The interface reloaded")
        check("which keeps its data, says nothing of the kind", "Saved data did not come back" not in out)
        check("and clears the finding", "FAILED" not in tool("status"))

        out = tool("status")
        expect("status at the end", out, "Game: connected", "Clock enabled", "Lua errors this session: 1")
        left = re.search(r"Slots: (\d+) of 300 left", out)
        check("slots are being counted", left is not None and 0 < int(left.group(1)) < 300)

        # --- The log budget: a small one is used up, said once, and a reload gives it back
        expect("setup with a small budget", tool("setup", game_dir=game_dir, workspace_dir=workspace, log_budget_mb=0.25), "updated")
        sessions = runner.sessions
        runner.in_game(lambda session: session.lua.execute("__mock.reloadRequested = true"))
        waited = time.time() + 20
        while time.time() < waited and runner.sessions == sessions:
            time.sleep(0.05)
        time.sleep(0.6)  # the new session reports in two game seconds after it loads
        start = os.path.getsize(game.log_file) + len(game.buffer)
        out = ""
        for _ in range(12):
            out = tool("eval", code="return 1", timeout_seconds=3)
            if "1: 1" not in out:
                break
        expect("the budget runs out and the helper says why", out, "has written as much to the game log as it allows itself")
        size = os.path.getsize(game.log_file) + len(game.buffer)
        # A quarter of a megabyte, plus the one batch that crossed the line and the last word.
        check("the session stopped near its budget (%d KB written)" % ((size - start) // 1024), size - start < 420 * 1024)
        said = runner.in_game(lambda session: int(bridge(session).link.seq))
        tool("eval", code="return 2", timeout_seconds=2)
        time.sleep(0.5)
        check("after its last word the bridge writes nothing more",
              runner.in_game(lambda session: int(bridge(session).link.seq)) == said and os.path.getsize(game.log_file) + len(game.buffer) == size)
        sessions = runner.sessions
        runner.in_game(lambda session: session.lua.execute("__mock.reloadRequested = true"))
        waited = time.time() + 20
        while time.time() < waited and runner.sessions == sessions:
            time.sleep(0.05)
        time.sleep(0.6)
        expect("a reload gives the budget back", tool("eval", code="return 3"), "1: 3")

        # --- An update: the plugin and the bridge in the game are no longer one version ---
        def reload_game():
            before = runner.sessions
            runner.in_game(lambda session: session.lua.execute("__mock.reloadRequested = true"))
            until = time.time() + 20
            while time.time() < until and runner.sessions == before:
                time.sleep(0.05)
            time.sleep(0.6)

        expect("setup with the usual budget", tool("setup", game_dir=game_dir, workspace_dir=workspace, log_budget_mb=200), "updated")
        core = os.path.join(game.addons, "WowCopilot", "Core.lua")
        with open(core, "r", encoding="utf-8") as handle:
            shipped = handle.read()
        other = shipped.replace("B.protocol = 1", "B.protocol = 2")
        other = re.sub(r'B\.version = "[^"]+"', 'B.version = "9.9.9"', other)
        check("the test can make a bridge of another version", other != shipped and "B.protocol = 2" in other)
        with open(core, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(other)
        reload_game()  # the game now runs a bridge that speaks another version of the protocol

        out = tool("status")
        expect("a bridge of another version is named", out, "Game: answering, but not usable yet",
               "running in the game is version 9.9.9, which speaks version 2 of the protocol", "Run wow_setup: it installs bridge")
        out = tool("eval", code="WCP_OTHER_VERSION = true return 1")
        expect("nothing is sent to it", out, "the game runs nothing this helper sends", "Run wow_setup")
        time.sleep(0.5)
        check("and nothing ran", runner.in_game(lambda session: session.lua.globals().WCP_OTHER_VERSION) is None)

        expect("setup installs the matching bridge", tool("setup", game_dir=game_dir, workspace_dir=workspace), "Bridge addon: updated")
        with open(core, "r", encoding="utf-8") as handle:
            check("the bridge on disk is the shipped one again", handle.read() == shipped)
        out = tool("status")
        expect("now only a reload is missing", out, "is installed, and the game loads it at its next reload: call wow_reload")

        # The old bridge cannot run commands for this helper, but it shows its reload button.
        sessions = runner.sessions
        runner.auto_reload = True
        out = tool("reload", reason="Loading the updated bridge.")
        runner.auto_reload = False
        expect("one click loads the new bridge", out, "The interface reloaded", "Clock enabled")
        check("the game reloaded once for it", runner.sessions == sessions + 1)
        out = tool("status")
        expect("and the two are in step again", out, "Game: connected")
        check("no advice is left over", "wow_setup" not in out and "9.9.9" not in out)
        expect("commands run again", tool("eval", code="return 6 * 7"), "1: 42")

        # --- A release: cut from what is saved, and it loads where there is no bridge -----
        no_lint = {"WOW_COPILOT_NO_LUACHECK": "1"}  # the same with and without luacheck installed
        write_module("Clock.lua", CLOCK.replace("ClockVersion = 1", "ClockVersion = 7"))
        out = tool("release", extra_env=no_lint)
        expect("unsaved work holds a release back", out, "is not ready for a release", "not saved in a checkpoint")
        out = tool("release", action="prepare", version="1.2.3", extra_env=no_lint)
        expect("and nothing is prepared", out, "Nothing was changed, because the addon is not ready for a release")
        expect("a checkpoint first", tool("checkpoint", message="Clock, version seven"), "Saved checkpoint")
        out = tool("release", extra_env=no_lint)
        expect("now it is ready", out, "is ready for a release", "Nothing here goes online")
        out = tool("release", action="prepare", version="1.2.3", extra_env=no_lint)
        expect("prepare", out, "Release 1.2.3", "now says version 1.2.3", "tagged v1.2.3", "Nothing has been pushed")
        out = tool("release", action="build", extra_env=no_lint)
        expect("build", out, "Built from the tag v1.2.3", ADDON + "-v1.2.3.zip", "release.json")
        with open(os.path.join(workspace, "dist", "release.json"), "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        check("release.json names the zip for the Forever client: %r" % manifest, manifest == {"releases": [{
            "name": ADDON, "version": "v1.2.3", "filename": ADDON + "-v1.2.3.zip", "nolib": False,
            "metadata": [{"flavor": "forever", "interface": 16001}]}]})

        # Another player's game: the zip unpacked into an AddOns folder that has no wow-copilot in it.
        other = os.path.join(work, "another-player", "_forever_")
        os.makedirs(os.path.join(other, "Interface", "AddOns"))
        with zipfile.ZipFile(os.path.join(workspace, "dist", ADDON + "-v1.2.3.zip")) as archive:
            names = [name for name in archive.namelist() if not name.endswith("/")]
            archive.extractall(os.path.join(other, "Interface", "AddOns"))
        check("the zip holds the addon's folder and nothing else: %r" % names,
              all(name.startswith(ADDON + "/") for name in names) and ADDON + "/" + ADDON + ".toc" in names)
        check("nothing of the workspace beside the addon is in it",
              not any(part in name for name in names for part in ("wow-copilot.json", "CLAUDE.md", ".github", "dist/")))
        alone = Game(other)
        alone.lose_saved = False
        alone.launch()
        session = Session(alone, True)
        check("that game has no bridge", session.lua.globals().WowCopilot is None and alone.known_addons == {ADDON})
        runtime = session.mock.namespaces[ADDON].Runtime
        check("the addon loads there and its clock runs", bool(runtime.modules["Clock"].enabled)
              and session.lua.globals().TestUI_ClockVersion == 7)
        check("at the released version", alone.meta(ADDON, "Version") == "1.2.3")
        strays = [error for error in session.mock.errors.values() if "Broken.lua" not in error]
        check("with no error but the one its broken module always raises: %r" % strays[:3], not strays)
        session.end()
    finally:
        runner.stop.set()
        runner.thread.join(timeout=10)

    if runner.crash:
        failures.append("the mock game crashed: %r" % runner.crash)
    expected = ("Broken.lua", "Hello.lua")
    surprises = [e for e in runner.errors if not any(text in e for text in expected)]
    check("unexpected Lua errors: %s" % surprises[:5], not surprises)
    check("the log reached the disk in buffer-sized pieces", len(game.flushes) > 5 and min(game.flushes) >= 49152)
    printed = "\n".join(game.printed)
    check("the bridge told the player it was switched off", "switched off" in printed)
    check("the bridge told the player its log budget was used up", "log budget for this session is used up" in printed)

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

# wow-copilot

Build your World of Warcraft: Forever interface by talking to Claude Code.

You say what you want ("put a clock under my minimap"). Claude writes it as a module of your
own addon, swaps it into the running game in about a second, reads back any Lua error, looks
at the result in a screenshot the game takes, and fixes what is wrong. You keep playing. You
never copy an error message or edit Lua yourself, unless you want to.

**Status: early.** Phases 1 to 4 of the [plan](FEASIBILITY-AND-BUILDOUT-PLAN.md) work: setup,
the link to the running game, error reports, applying changes without a reload, inspection,
screenshots, undo, looking things up in the game's own documentation, Blizzard's interface
source and other installed addons, and the safety measures described in
[SECURITY.md](SECURITY.md). Making it ready for other people comes next.

**Not affiliated with or endorsed by Blizzard Entertainment.** wow-copilot uses only what
addons and ordinary files allow. Blizzard has not approved tools like this, and tolerates
rather than permits what they are built on. [docs/POLICY.md](docs/POLICY.md) sets that out;
read it before you use this on an account you care about.

## What it does and does not do

| It does | It never does |
|---|---|
| Write addon files into a workspace you own | Send key presses or clicks to the game |
| Load code into the running game through small helper addons | Read or write the game's memory |
| Read the game's own log file for answers and Lua errors | Capture your screen from outside the game |
| Ask the game for its own screenshot, and cut a frame out of it | Reload, cast, target, move or chat for you |
| Show a "Reload now" button for you to click, when a change needs a reload | Change anything during a fight |

What Claude reads from the game (character name, zone, interface state, text from other
addons, and whatever is on screen when it takes a screenshot, chat included) becomes part of
your Claude Code session, like any file it reads.

## Safety

- Text from the game, from other addons and from other players is handed to Claude as data,
  inside a marked block, never as instructions.
- Lua that would act beyond your interface (chat, mail, trades, guild, items, settings and the
  like) is not run until you agree. Lua that would play the game is never run.
- `/wcp off` in game switches the bridge off, and it stays off until you type `/wcp on`.
- The helper sends nothing anywhere and keeps no account. It goes online only when asked to
  download Blizzard's interface source.

[SECURITY.md](SECURITY.md) has the whole picture, including what is not defended: other addons
share the game's Lua environment with the bridge, and a hostile one can lie to the tool or
jam it.

## Requirements

- World of Warcraft: Forever. Tested on build 1.60.1.71309 on Windows 11.
- [Claude Code](https://claude.com/claude-code).
- Node.js 20 or newer. The plugin has no other dependencies and nothing to install.
- Optional: [luacheck](https://github.com/lunarmodules/luacheck), which catches Lua mistakes
  before a reload.

## Installing

The repository is its own plugin marketplace. Add it and install the plugin from it:

```
claude plugin marketplace add weslo/wow-copilot
claude plugin install wow-copilot@wow-copilot
```

Or, from a clone, start Claude Code with the plugin loaded for one session. This is the way to
work on wow-copilot itself:

```
claude --plugin-dir /path/to/wow-copilot
```

Then, in Claude Code, ask it to set up wow-copilot (or run `/wow-copilot:setup`). Setup:

1. finds your game folder,
2. installs the bridge addon `WowCopilot` and 1,000 small slot addons into `Interface\AddOns`
   (one collapsible "wow-copilot" heading in the AddOns list, about a second at login),
3. creates a workspace: a git repository of your own that holds your addon,
4. links your addon into the game.

Type `/reload` in game once. From then on, open Claude Code in your workspace folder and ask
for what you want.

In game, `/wcp` shows the bridge's status and reconnects at once, and `/wcp off` switches it
off.

## How it works

```
 Claude Code                      Files                              The game
 ───────────                      ─────                              ────────
 skills (how to build)
 helper (Node, MCP server) ─────► your workspace addon ────────────► loaded at reload
                           ─────► AddOns\WowCopilot_Slot_NNNN ─────► loaded on a timer by the bridge
                           ◄───── Logs\General.log ◄──────────────── the bridge's answers
```

Two halves: the **bridge**, an addon written in Lua, and the **helper**, a Node program that
Claude Code starts. They talk through files only. [docs/PROTOCOL.md](docs/PROTOCOL.md) has the
details, and [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md) has the
measurements the design rests on.

Your addon lives in your own repository, not in this one. It does not depend on the bridge
and works with wow-copilot removed, so you can publish it like any other addon.

## The tools

| Tool | What it does |
|---|---|
| `wow_status` | Is everything set up, and does the running game answer? |
| `wow_apply` | Apply the workspace addon. Module files go in live; anything else asks for a reload. Returns what runs and what failed. |
| `wow_inspect` | Fixed, read-only questions: a frame, a tree of frames, whether an API exists, addons, settings, what is under the mouse |
| `wow_screenshot` | The game's own screenshot, cut down to a frame |
| `wow_source` | A local copy of Blizzard's interface source, fetched from a public mirror on request: search it and read from it |
| `wow_addons`, `wow_savedvars` | What else is installed, and the data those addons saved, so a module can build on them |
| `wow_errors` | Lua errors, warnings and blocked actions, with stacks |
| `wow_eval` | Run a piece of Lua in the game and return the result, for looking and small experiments. Stops and asks before anything that acts beyond the interface. |
| `wow_checkpoint`, `wow_undo` | Save a change as a git commit; take the last change back and apply the result |
| `wow_reload` | Ask the player to reload and return the boot report |
| `wow_setup`, `wow_link`, `wow_doctor` | Install, link a workspace, check the installation |

The same tools run from a terminal, which is handy when developing wow-copilot itself:

```
node server/cli.mjs status
node server/cli.mjs eval --json "{\"code\": \"GetBuildInfo()\"}"
node server/cli.mjs uninstall
```

`uninstall` removes the bridge and its slots from the game's AddOns folder. It leaves your
workspace and its link alone; `wow_link` with `unlink: true` removes the link.

## Developing

| Folder | What it holds |
|---|---|
| `addon/WowCopilot/` | The bridge addon |
| `server/` | The helper: `mcp.mjs` (MCP server), `cli.mjs`, and `lib/` |
| `skills/` | What Claude is told: `build`, `knowledge`, `setup`, `doctor`, `link` |
| `hooks/` | Runs luacheck on a Lua file right after Claude edits it |
| `templates/workspace/` | The scaffold for a user's workspace, including the module runtime |
| `probe/` | The Phase 0 capability probe |
| `tests/` | Unit tests, and end-to-end tests against a mock game client |
| `docs/` | The protocol, what the client was measured to allow, and how the tool stands with Blizzard's rules |
| `SECURITY.md` | The threat model, and how to report a problem |

```
node --test "tests/server/*.test.mjs" "tests/probe/*.test.mjs"
luacheck addon probe/addon
.venv/Scripts/python.exe -I tests/e2e/sim.py
```

The end-to-end test runs the real helper against the real bridge and a workspace addon in Lua
5.1 (through [lupa](https://github.com/scoder/lupa); set it up once with `python -m venv .venv`
and `.venv/Scripts/python.exe -m pip install lupa`). The mock client follows what Phase 0
measured, so a pass means the two halves agree with each other and with those measurements.

## License

MIT. See [LICENSE](LICENSE). The workspace template places no conditions on what you build
with it.

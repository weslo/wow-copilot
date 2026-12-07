# wow-copilot

Build your World of Warcraft: Forever interface by talking to Claude Code.

You say what you want ("put a clock under my minimap"). Claude writes it as a module of your
own addon, applies it to the running game, reads back any Lua error, and fixes it. You click
one button in game when a reload is needed. You never copy an error message or edit Lua
yourself, unless you want to.

**Status: early.** Phase 1 of the [plan](FEASIBILITY-AND-BUILDOUT-PLAN.md) works: setup, the
link to the running game, error reports, running Lua for inspection, and applying changes by
reload. Applying without a reload, screenshots and game knowledge come next.

**Not affiliated with or endorsed by Blizzard Entertainment.** wow-copilot uses only what
addons and ordinary files allow. Blizzard has not approved tools like this, and tolerates
rather than permits what they are built on. See [the plan's policy section](FEASIBILITY-AND-BUILDOUT-PLAN.md#4-policy-and-safety).

## What it does and does not do

| It does | It never does |
|---|---|
| Write addon files into a workspace you own | Send key presses or clicks to the game |
| Load code into the running game through small helper addons | Read or write the game's memory |
| Read the game's own log file for answers and Lua errors | Capture your screen |
| Show a "Reload now" button for you to click | Reload, cast, target, move or chat for you |

What Claude reads from the game (character name, zone, interface state, text from other
addons) becomes part of your Claude Code session, like any file it reads.

## Requirements

- World of Warcraft: Forever. Tested on build 1.60.1.71309 on Windows 11.
- [Claude Code](https://claude.com/claude-code).
- Node.js 20 or newer. The plugin has no other dependencies and nothing to install.
- Optional: [luacheck](https://github.com/lunarmodules/luacheck), which catches Lua mistakes
  before a reload.

## Installing from a local clone

Start Claude Code with the plugin loaded for one session:

```
claude --plugin-dir /path/to/wow-copilot
```

Or add the clone as a marketplace and install from it:

```
claude plugin marketplace add /path/to/wow-copilot
claude plugin install wow-copilot@wow-copilot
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
| `wow_apply` | Apply the workspace addon: update the TOC, lint, ask for a reload, return the boot report |
| `wow_errors` | Lua errors, warnings and blocked actions, with stacks |
| `wow_eval` | Run a piece of Lua in the game and return the result, for looking and small experiments |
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
| `skills/` | What Claude is told: `build`, `setup`, `doctor`, `link` |
| `templates/workspace/` | The scaffold for a user's workspace, including the module runtime |
| `probe/` | The Phase 0 capability probe |
| `tests/` | Unit tests, and end-to-end tests against a mock game client |
| `docs/` | The protocol and what the client was measured to allow |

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

# wow-copilot

Build your World of Warcraft: Forever interface by talking to Claude Code.

You say what you want ("put a clock under my minimap"). Claude writes it as a module of your
own addon, swaps it into the running game in about a second, reads back any Lua error, looks
at the result in a screenshot the game takes, and fixes what is wrong. You keep playing.

wow-copilot is a plugin for [Claude Code](https://claude.com/claude-code). With Node.js and
git installed, one line installs it:

```
claude plugin install wow-copilot --marketplace weslo/wow-copilot
```

Then start Claude Code and say "set up wow-copilot".

**[The player's guide](plugins/wow-copilot/README.md)** has everything else: what you need,
other ways to install (including without a terminal), setting up, updating, uninstalling, and
what to do when something does not work. On a Claude Code older than 2.1.292 the install is
two lines: `claude plugin marketplace add weslo/wow-copilot`, then
`claude plugin install wow-copilot@wow-copilot`.

**Status: early.** It works on the author's computer and installs cleanly into a fresh Claude
Code. It has not yet been used by many people.

**Not affiliated with or endorsed by Blizzard Entertainment.** wow-copilot uses only what
addons and ordinary files allow. Blizzard has not approved tools like this, and tolerates
rather than permits what they are built on. [docs/POLICY.md](docs/POLICY.md) sets that out.
[SECURITY.md](SECURITY.md) is the threat model, and says how to report a problem. In game,
`/wcp off` switches the tool's bridge off.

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
Claude Code starts. They talk through files only. Nothing sends input to the game or reads
its memory. [docs/PROTOCOL.md](docs/PROTOCOL.md) has the details, and
[docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md) has the measurements
the design rests on.

The addon a player builds lives in a repository of their own, not in this one.

## This repository

It is two things at once: a plugin marketplace with one plugin in it, and the workshop that
plugin is built in. Only the plugin's folder reaches someone who installs it.

| Folder | What it holds |
|---|---|
| `plugins/wow-copilot/` | **The plugin: everything that ships.** |
| `plugins/wow-copilot/addon/WowCopilot/` | The bridge addon |
| `plugins/wow-copilot/server/` | The helper: `mcp.mjs` (MCP server), `cli.mjs`, and `lib/` |
| `plugins/wow-copilot/skills/` | What Claude is told: `build`, `knowledge`, `setup`, `update`, `publish`, `uninstall`, `doctor`, `link` |
| `plugins/wow-copilot/hooks/` | Runs luacheck on a Lua file right after Claude edits it; says at the start of a session what is out of date |
| `plugins/wow-copilot/templates/` | The scaffold for a player's workspace, including the module runtime |
| `.claude-plugin/marketplace.json` | Tells Claude Code that this repository offers the plugin |
| `tests/` | Unit tests, and end-to-end tests against a mock game client |
| `probe/` | The Phase 0 capability probe |
| `docs/` | The protocol, what the client was measured to allow, and how the tool stands with Blizzard's rules |
| `FEASIBILITY-AND-BUILDOUT-PLAN.md` | The plan, phase by phase, with what each one found |

## Developing

Start Claude Code with the plugin loaded straight from a clone:

```
claude --plugin-dir /path/to/wow-copilot/plugins/wow-copilot
```

The same tools run from a terminal. Run them from a workspace folder:

```
node /path/to/wow-copilot/plugins/wow-copilot/server/cli.mjs status
node /path/to/wow-copilot/plugins/wow-copilot/server/cli.mjs doctor ping=true selftest=true
```

The checks:

```
node --test "tests/server/*.test.mjs" "tests/probe/*.test.mjs"
luacheck plugins/wow-copilot/addon probe/addon
.venv/Scripts/python.exe -I tests/e2e/sim.py
claude plugin validate . --strict
claude plugin validate plugins/wow-copilot --strict
```

(On Node 20, leave the quotes off the first line and let the shell expand the patterns; newer
versions expand them themselves.)

The end-to-end test runs the real helper against the real bridge and a workspace addon in Lua
5.1 (through [lupa](https://github.com/scoder/lupa); set it up once with `python -m venv .venv`
and `.venv/Scripts/python.exe -m pip install lupa`). The mock client follows what Phase 0
measured, so a pass means the two halves agree with each other and with those measurements.
The tests never look for a real game. [CI](.github/workflows/ci.yml) runs all of it on
Windows and Linux.

**A release** is a change of the version number in `plugins/wow-copilot/.claude-plugin/plugin.json`
and `plugins/wow-copilot/server/lib/tools.mjs`, which are the same, with a line in the
plugin's `CHANGELOG.md`. Claude Code offers an update only when that number changes. The
bridge has a number of its own, which changes only when the bridge does, so a release that
touches the helper alone does not send anyone through setup and a reload.

Everything the plugin runs has to be inside its folder: an install copies that folder and
nothing else. The tests in `tests/server/package.test.mjs` keep the folder small, readable
and free of anything that starts from outside it.

## License

MIT. See [LICENSE](LICENSE).

# Phase 0 capability probe

A throwaway addon and a small Node program that find out what the WoW: Forever client
allows, before the real tool is built on those answers. The questions are E1 to E10 in
[the plan](../FEASIBILITY-AND-BUILDOUT-PLAN.md#not-yet-verified-resolved-by-phase-0).

Not affiliated with or endorsed by Blizzard Entertainment.

## What it touches

- **Writes** only inside `Interface\AddOns`, and only folders named `WowCopilotProbe` or
  `WowCopilotProbe_*` that carry its marker line in their TOC. It never follows a link or
  junction and refuses to run if a folder with one of its names is not its own.
- **Reads** `Logs\General.log`, the `Screenshots` folder and its own
  `WTF\Account\<account>\SavedVariables\WowCopilotProbe.lua`.
- It never starts, inspects or sends input to the game process.

In game the addon sends no chat, takes no gameplay action and reads nothing about other
players. It does raise a few Lua errors on purpose, takes about ten screenshots, switches
the screenshot format setting and puts it back, and asks for two interface reloads.

## Running it

```powershell
node probe/harness/probe.mjs install --game "C:\Program Files (x86)\World of Warcraft\_forever_"
```

```powershell
node probe/harness/probe.mjs run
```

1. `install` writes the probe addon and 1,000 load-on-demand slot addons. The game finds new
   addon folders at the next login from the character list or the next `/reload`; it does not
   need a restart (learned from the first run).
2. Leave `run` going, log in or reload, and click **Start** on the probe's panel.
3. Follow the panel: one reload, a background test, an optional fight, a final reload.
4. `run` ends by itself and writes `probe/results/run-<id>.json`.

```powershell
node probe/harness/probe.mjs uninstall --purge
```

`uninstall` removes every probe folder; `--purge` also removes the probe's saved file.

## Files

| Path | What it is |
|---|---|
| `addon/WowCopilotProbe/` | The addon: `Probe.lua` (tests and panel), `Json.lua` (encoder) |
| `harness/probe.mjs` | Command line and the run loop |
| `harness/layout.mjs` | Everything written into AddOns, and the ownership checks |
| `harness/lanes.mjs` | Log follower, message frames, SavedVariables parser |
| `harness/image.mjs` | TGA and PNG reading for the screenshot checks |
| `results/` | Raw output of runs on this machine (not committed) |

## Tests

```powershell
node --test "tests/probe/*.test.mjs"
```

```powershell
.venv\Scripts\python.exe -I tests\probe\sim.py
```

`sim.py` runs the real harness and the real `Probe.lua` (in Lua 5.1, through `lupa`) against
a fake game folder and `tests/probe/wow_mock.lua`. `--no-log` closes the log lane and
`--late` starts the harness late. The mock imitates what the plan *expects* of the client,
so a pass means the two halves agree with each other, not that the game behaves that way.
Set it up once with `python -m venv .venv` and `.venv\Scripts\python.exe -m pip install lupa`.

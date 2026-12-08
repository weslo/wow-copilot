---
name: doctor
description: Check a wow-copilot installation and explain what is wrong. Use when the game does not answer, when a tool reports that something is not set up or not linked, when the self-test reported a failure, or when the user asks whether wow-copilot is working.
---

# Checking the installation

1. **Call `wow_doctor` with `ping: true`.** It changes nothing in the game. It checks the game
   folder, the bridge version, the slot ring, the interface numbers, the workspace link, the
   module list and luacheck, asks the running game for an answer, and shows the last
   self-test.
2. **Explain each failed check in plain words** and what fixes it. The tool names the fix:

   | Failed check | What it means | Fix |
   |---|---|---|
   | Game folder | Nothing is set up, the game moved, or only Retail or Classic is installed | The `setup` skill. wow-copilot works with WoW: Forever only |
   | Folder names | A folder in AddOns uses a wow-copilot name but is not its own | The player moves or renames it; setup never touches it |
   | Bridge addon, Slot ring | The installed bridge is older than the plugin, or slots are missing | The `update` skill |
   | Interface number, Addon interface number | The game was patched, so it lists the addons as out of date | The `update` skill |
   | Workspace | `wow-copilot.json` cannot be read | Restore it from git, or run setup for the folder again |
   | Workspace link | The addon is not linked into the game | `wow_link` |
   | Game answers | The game is closed, the bridge is switched off, or it stopped checking | Start the game, or type `/wcp` in game, or reload |
   | Game answers, with a note about protocol versions | The bridge running in the game is another version than this plugin | The `update` skill: setup, then one reload |
   | Self-test | A check of what this client build allows failed | See below |

3. **Offer to apply the fix**, and say what it will write before doing it.

## The self-test

The first time the game answers on a client build the helper has not met, the bridge checks
what that build still allows: the calls it depends on, error reports, the eval guard, saved
data. It only looks. The result is remembered and shown by `wow_doctor`; `wow_doctor` with
`selftest: true` runs it now and lists every check.

A failed check means a game patch changed what addons can do. Say which part no longer works
(the label says it) and that it is the tool's to fix, not the player's. Do not look for
another way to get the same effect. Checks marked "not needed" cost a convenience only.

If the game answers and the self-test passes but a feature misbehaves, this is not an
installation problem: use the `build` skill and `wow_errors`.

---
name: doctor
description: Check a wow-copilot installation and explain what is wrong. Use when the game does not answer, after a game patch, when a tool reports that something is not set up or not linked, or when the user asks whether wow-copilot is working.
---

# Checking the installation

1. **Call `wow_doctor` with `ping: true`.** It changes nothing in the game. It checks the game
   folder, the bridge version, the slot ring, the interface number, the workspace link, the
   module list and luacheck, and then asks the running game for an answer.
2. **Explain each failed check in plain words** and what fixes it. The tool names the fix:

   | Failed check | What it means | Fix |
   |---|---|---|
   | Game folder | Nothing is set up, or the game moved | The `setup` skill |
   | Folder names | A folder in AddOns uses a wow-copilot name but is not its own | The player moves or renames it; setup never touches it |
   | Bridge addon, Slot ring | The installed bridge is older than the plugin, or slots are missing | `wow_setup` again |
   | Interface number | The game was patched | `wow_setup` again |
   | Workspace link | The addon is not linked into the game | `wow_link` |
   | Game answers | The game is closed, the bridge is switched off, or it stopped checking | Start the game, or type `/wcp` in game, or reload |

3. **Offer to apply the fix**, and say what it will write before doing it.

If the game answers but a feature misbehaves, this is not an installation problem: use the
`build` skill and `wow_errors`.

---
name: uninstall
description: Remove wow-copilot from the game and, if wanted, from this computer. Use when the user asks to uninstall or remove wow-copilot, to take the bridge addon out of their AddOns folder, or to clean up before uninstalling the plugin.
---

# Removing wow-copilot

The plugin cannot clean up after itself when it is uninstalled, so do this **before** the
player removes the plugin. Their own addon is theirs and stays: it works without wow-copilot.

1. **Call `wow_uninstall`** with nothing but the options the player wants. Without `confirm`
   it only says what it would remove.

   | Option | What it adds |
   |---|---|
   | (none) | The bridge addon and its slot folders leave the game's AddOns folder |
   | `unlink: true` | The link to the player's addon leaves AddOns too, so the game stops loading their addon. The workspace stays |
   | `forget: true` | The helper's own folder goes: settings, the pictures it cut for Claude, its copy of Blizzard's interface source |

2. **Show the player what it listed** and ask which they want. Most people who are done with
   the tool but like what they built want the first row only.
3. **Call `wow_uninstall` with `confirm: true`** and the same options.
4. **Tell them what is left for them**:
   - If the game is running, the bridge stays in memory until they reload or log out.
   - The game keeps a small `WowCopilot.lua` per account in its `WTF` folder. The tool never
     changes that folder; they can delete those files with the game closed, or leave them.
   - The plugin itself is removed in Claude Code:

     ```
     claude plugin uninstall wow-copilot@wow-copilot
     claude plugin marketplace remove wow-copilot
     ```

   - Their workspace is an ordinary folder with a git repository. Nothing here deletes it.

If the plugin is already gone, the same clean-up can be done by hand: delete the folders
named `WowCopilot` and `WowCopilot_Slot_...` from `Interface\AddOns`, and the helper's folder
(`%LOCALAPPDATA%\wow-copilot` on Windows).

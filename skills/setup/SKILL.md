---
name: setup
description: Set up wow-copilot on this computer. Installs the bridge addon into the game's AddOns folder, creates the workspace repository for the player's own addon and links it into the game. Use when the user asks to set up, install or get started with wow-copilot, when wow_status says it is not set up, or after a game patch when wow_doctor says the bridge is out of date.
---

# Setting up wow-copilot

Setup writes into the player's game folder, so say what it will do and get a yes first.

1. **Call `wow_doctor`** to see what is already there.
2. **Ask the player two things**, unless a workspace already exists:
   - Where the workspace should live. It is a git repository of their own, so suggest a folder
     next to their other projects.
   - What the addon is called. This becomes its folder name (letters, digits, `_` or `-`, for
     example `MyUI`). They can also give a nicer title for the game's AddOns list, and choose
     its slash command; by default that is the name in lower case (`/myui`).
3. **Tell them what will be written**, then wait for their go-ahead:
   - `Interface\AddOns\WowCopilot`, the bridge addon, and 1,000 small `WowCopilot_Slot_NNNN`
     folders it uses to receive messages. They sit under one collapsible "wow-copilot" heading
     in the AddOns list and add about a second to login.
   - One link, `Interface\AddOns\<their addon>`, pointing at the addon folder in the workspace.
   - Nothing else in the game folder is touched, and no existing addon is changed.
4. **Call `wow_setup`** with `workspace_dir`, `addon_name` and, if they gave them,
   `addon_title` and `addon_slash`. Leave `game_dir` out; it is found automatically. If the tool reports more
   than one installation, ask which one.
5. **Ask the player to type `/reload` in game**, or to log in if the game is not running. The
   game finds new addon folders at a reload or login; it does not need a restart.
6. **Call `wow_status`** to confirm the game answers.
7. **Tell them how to carry on**: open Claude Code in the workspace folder and ask for what
   they want. In game, `/wcp` shows the bridge's status and `/wcp off` switches it off.

Running setup again is safe. It updates the bridge, repairs the slot ring and leaves the
workspace alone. After a game patch, run it again so the bridge is not listed as out of date.

wow-copilot is not affiliated with or endorsed by Blizzard Entertainment. It uses only what
addons and ordinary files allow: it never sends input to the game and never reads its memory.

---
name: setup
description: Set up wow-copilot on this computer. Installs the bridge addon into the game's AddOns folder, creates the workspace repository for the player's own addon and links it into the game. Use when the user asks to set up, install or get started with wow-copilot, when wow_status says it is not set up, or when they open a workspace they cloned from somewhere else.
---

# Setting up wow-copilot

## First: are the tools there?

The `wow_` tools come from a helper program that needs Node.js. This skill is plain text and
loads without it, so you may be reading this with no `wow_` tool available. Check before
anything else:

- **If you have the `wow_` tools**, go on to "The setup" below.
- **If you do not**, the helper did not start. Find out why with your shell tool, and tell
  the player in plain words what to do. They may never have used a terminal:
  1. Run `node --version`. No version printed means Node.js is missing. On Windows the
     player runs `winget install OpenJS.NodeJS.LTS` (or installs it from nodejs.org), then
     closes Claude Code completely and starts it again. Offer to run the install for them,
     and run it only after they say yes.
  2. If Node.js is there (version 20 or newer), run `git --version`. Claude Code needs git
     to fetch the plugin, and the player's undo is built on it: `winget install Git.Git`.
  3. If both are there and the tools are still missing, the helper failed for another
     reason: `/mcp` in Claude Code shows the server named `wow` and its error. Report what it
     says; do not guess.

  Do not try to do the tools' work by hand, such as copying files into the game folder
  yourself. Without the helper there is no setup.

## The setup

Setup writes into the player's game folder, so show them what it will do and get a yes first.
The tool can tell you exactly: `wow_setup` with `plan: true` writes nothing.

1. **Ask the player two things**, unless they already have a workspace:
   - Where the workspace should live. It is a git repository of their own that holds their
     addon. Suggest a new folder next to their other projects, or in their home folder. It
     must not be inside the game folder.
   - What the addon is called. This becomes its folder name (letters, digits, `_` or `-`, for
     example `MyUI`). They can also give a nicer title for the game's AddOns list, and choose
     its slash command; by default that is the name in lower case (`/myui`).
2. **Call `wow_setup` with `plan: true`** and their answers: `workspace_dir`, `addon_name`
   and, if they gave them, `addon_title` and `addon_slash`. Leave `game_dir` out: the game is
   found automatically. The answer says which game folder it found, what would be written
   where, and anything that stands in the way.
   - If it found no game, or more than one, ask the player where the game is and pass
     `game_dir` (the World of Warcraft folder, or the `_forever_` folder inside it).
   - wow-copilot works with **WoW: Forever only**. If the tool says the folder is Retail or
     Classic, say so plainly; do not look for a way round it.
   - If something stands in the way (a folder that is not empty, a name that is taken), sort
     that out with the player and plan again.
3. **Show the player the plan in a few lines** and wait for their go-ahead. What it comes to:
   - `Interface\AddOns\WowCopilot`, the bridge addon, and 1,000 small `WowCopilot_Slot_NNNN`
     folders it uses to receive messages. They sit under one collapsible "wow-copilot" heading
     in the game's AddOns list and add about a second to login.
   - Their workspace folder, with the addon in it.
   - One link, `Interface\AddOns\<their addon>`, pointing at the addon folder in the workspace.
   - Nothing else in the game folder is touched, and no existing addon is changed.
4. **Call `wow_setup` again without `plan`**, with the same arguments.
5. **Ask the player to type `/reload` in game**, or to log in if the game is not running. The
   game finds new addon folders at a reload or login; it does not need a restart. There is no
   "Reload now" button this first time, because the bridge that shows it is not loaded yet.
   **Wait until they say they have done it**: a tool that calls a game where nothing is
   listening waits about 40 seconds before it says so. If the addons do not show up, the
   AddOns button on the character list shows whether "wow-copilot" is there and ticked.
6. **Call `wow_status`** to confirm the game answers. The first contact also runs a short
   self-test of what this client build allows; pass on what it says if anything failed.
7. **Tell them how to carry on**: open Claude Code in the workspace folder and ask for what
   they want. In game, `/wcp` shows the bridge's status and `/wcp off` switches it off.

## Things worth knowing

- Running setup again is safe. It updates the bridge, repairs the slot ring, and in an
  existing workspace it only brings an untouched `Runtime.lua` and the TOC's interface number
  up to date. The `update` skill covers what to do after a plugin update or a game patch.
- Without git, the workspace is created but is not a repository, so `wow_checkpoint` and
  `wow_undo` do not work. Once git is installed, the first `wow_checkpoint` or the next
  `wow_setup` makes it one. If git has no name and email set, checkpoints carry a
  placeholder author until the player sets their own, and the tool says so. luacheck is
  optional.
- A workspace folder that is part of the player's own git repository is left to that
  repository: the tool makes no checkpoints there and says why. If they want checkpoints and
  undo, the workspace belongs in a folder of its own, or one their repository ignores.
- A workspace cloned from somewhere else needs only `wow_setup` with its `workspace_dir`: the
  bridge is installed if it is missing, and the addon is linked.
- Several accounts on one computer share the game folder, so the bridge loads for all of
  them. `/wcp off` switches it off for the account that types it.

wow-copilot is not affiliated with or endorsed by Blizzard Entertainment. It uses only what
addons and ordinary files allow: it never sends input to the game and never reads its memory.

# Privacy

wow-copilot runs on your computer. Its author receives nothing from it: there is no
telemetry, no account, no server of its own, and nothing in it phones home.

## What it handles, and where that stays

| What | Where it is |
|---|---|
| Your settings: which game folder, which workspace | A folder of the helper's own, `%LOCALAPPDATA%\wow-copilot` on Windows |
| Your addon | Your workspace, a git repository on your computer |
| Commands on their way into the game, and the game's answers | Small files in the game's `Interface\AddOns` folder, and the game's own `Logs\General.log`, until the game starts that file afresh |
| The bridge's on/off switch and its record of Lua errors | The game's saved-variables file for the bridge, per game account |
| Pictures the game took on request | The game's `Screenshots` folder, and the last 40 cut for Claude in the helper's folder |

None of it is sent anywhere by the plugin.

## What reaches Claude

The tools hand what they read to Claude Code, which is the point of them: Lua errors, the
state of your interface, the list of your addons, saved data of addons you ask it to build
on, and screenshots the game takes. That can include your character's name, where you are in
the game, text written by other players (chat, names), and anything visible on screen at the
moment of a screenshot. It becomes part of your Claude Code session, like any file Claude
reads, and is handled under the terms you have with Anthropic for Claude Code. The plugin adds
no other recipient.

## The one time it goes online

When you ask Claude to look something up in Blizzard's interface source, and agree to the
download, the helper runs `git` to copy that source from a public mirror on github.com. That
request carries what any `git clone` carries, and nothing about you or your game.

## If you publish your addon

That is your own step, a push to a repository of yours. The plugin lists what would become
public first, including the name and email address git has put on your addon's history.

## Removing everything

Asking Claude to "uninstall wow-copilot" removes the bridge from the game folder and, if you
choose, the helper's folder. The plugin's README says how to do the same by hand.

Questions: [open an issue](https://github.com/weslo/wow-copilot/issues).

# Changelog

What changed for people who use wow-copilot. The bridge addon in the game has a version
number of its own, which moves only when the bridge changes; each entry says whether you
need to run setup and reload.

## 0.7.0

- The plugin lives in a folder of its own in the repository, so an install brings only what
  the plugin runs, not the tests and design notes.
- Installing is one line, and the README says how to do it without a terminal.
- Setup checks first that Node.js and git are there, and says how to get them if not.
- A page on privacy, a changelog and an icon.
- Bridge unchanged (0.5.0): nothing to set up or reload.

## 0.6.0

- `wow_release` and a `publish` skill, to prepare an addon for a GitHub release. Untried: it
  has not been used against GitHub.
- Bridge unchanged (0.5.0): nothing to set up or reload.

## 0.5.0

- Setup finds the game through the Battle.net launcher's own list, names Retail and Classic
  folders and leaves them alone, and shows a plan before it writes anything.
- Several game folders and several accounts on one computer are handled.
- After a plugin update or a game patch, Claude says what is out of date when you open your
  workspace, and one setup run and one click on "Reload now" put it right.
- The bridge checks what the game still allows whenever the game's build changes.
- `wow_uninstall` removes the bridge again, after listing what it would remove.
- Checkpoints work straight after installing git, with nothing to configure.
- **Bridge 0.5.0: run setup and reload once.**

## 0.4.0

- Everything read from the game reaches Claude inside a marked block, as data.
- Lua that would act beyond your interface waits for your yes; Lua that would play the game
  is never run. The bridge enforces the same inside the game.
- Nothing is changed or looked at during a fight.
- `/wcp off` switches the bridge off until `/wcp on`, across reloads.
- **Bridge 0.4.0: run setup and reload once.**

## 0.3.0 and earlier

- 0.3.0: Claude can look things up in the game's own documentation, in Blizzard's interface
  source and in your other addons, and says up front what the game does not allow.
- 0.2.0: changes go in live without a reload; inspection, screenshots and undo.
- 0.1.0: the link between Claude Code and the running game, and Lua errors read back.

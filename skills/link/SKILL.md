---
name: link
description: Link a wow-copilot workspace addon into the game's AddOns folder, or remove that link. Use when the user cloned an existing workspace onto this computer, moved the workspace folder, wants the game to stop loading their addon without deleting it, or when a tool says the workspace is not linked.
---

# Linking a workspace into the game

The game runs the addon straight from the workspace through one link in its AddOns folder.

- **To link**: call `wow_link`. It uses the current project, or pass `workspace_dir`. It
  refuses if something else already sits at that name in AddOns, and never replaces anything.
- **To unlink**: call `wow_link` with `unlink: true`. Only the link is removed. The workspace
  and everything in it stay as they are.

Either way the game picks the change up at its next reload or login. Use `wow_reload` to ask
the player for one.

When wow-copilot is set up in more than one game folder, a workspace belongs to the one it
is linked into. `wow_link` with `game_dir` links it into another one that has been set up.

If no game folder is recorded yet, use the `setup` skill instead: it installs the bridge and
links the workspace in one go.

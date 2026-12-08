---
name: update
description: Bring a wow-copilot installation back in step after the plugin was updated or the game was patched. Use when a session starts with a note that wow-copilot needs an update, when wow_status or wow_doctor says the bridge is another version or the interface number is out of date, when the game lists the addons as out of date after a patch, or when the user asks to update wow-copilot.
---

# Updating wow-copilot

Three things have versions, and they drift apart in two ways.

| What happened | What is out of step | What puts it right |
|---|---|---|
| The plugin was updated | The bridge addon in the game folder is older than the plugin | `wow_setup`, then one reload |
| The game was patched | The interface number in the bridge's and the addon's TOC files, so the game lists them as "out of date" and may not load them | `wow_setup`, then one reload |
| Either | An untouched `Runtime.lua` in the workspace is older than the plugin's | `wow_setup` does this too |

The plugin itself is updated by the player, in Claude Code, not by a tool here:

```
claude plugin marketplace update wow-copilot
claude plugin update wow-copilot@wow-copilot
```

After that, and after any game patch:

1. **Call `wow_doctor`.** It changes nothing and names what is out of step.
2. **Call `wow_setup` with `plan: true`** and the `workspace_dir`. Tell the player in a line or
   two what it would change, and wait for their yes. Nothing a player wrote is overwritten: a
   `Runtime.lua` that was changed by hand is left alone, and the tool says so.
3. **Call `wow_setup`** without `plan`. What it changes in the workspace is saved as a
   checkpoint of its own, unless those files held unsaved changes of the player's.
4. **Call `wow_reload`** and tell the player the "Reload now" button is coming. The game
   loads the new files only at a reload.
   - If the tool says the bridge in the game is another version and cannot confirm the
     button, the button was still asked for. If the player sees none, ask them to type
     `/reload`, then call `wow_reload` with `wait_only: true`.
   - If the game is not running, there is nothing to reload: the new files load at login.
5. **Call `wow_status`.** After a game patch the first contact runs the self-test again. If a
   check failed, the patch changed what addons can do: tell the player what no longer works,
   and use `wow_doctor` with `selftest: true` for the details.

## If the game does not answer after a patch

- The AddOns button on the character list shows whether "wow-copilot" is listed as out of
  date. If it is, steps 2 to 4 fix it; ticking "Load out of date AddOns" works until then.
- If the addons are loaded and the game still does not answer, a patch may have closed one of
  the two file lanes the tool uses. `wow_doctor` with `ping: true` says what it sees. That is
  a fault to report, not something to work around: never suggest sending key presses or
  reading the game's memory instead.

# What the WoW: Forever client allows (build 71309)

Results of the Phase 0 capability probe, and the decision on how wow-copilot talks to the
game. The questions are E1 to E10 in
[the plan](../FEASIBILITY-AND-BUILDOUT-PLAN.md#not-yet-verified-resolved-by-phase-0); the
probe that asked them is in [probe/](../probe/README.md).

| | |
|---|---|
| Client | WoW: Forever 1.60.1, build 71309, interface 16001, enUS, Windows |
| Run | One run, 2026-12-06, about five minutes, run id `13174648` |
| Screen | 2560×1440, UI scale 0.64 |
| Other addons loaded | 11, including an error catcher |
| Raw data | `probe/results/run-13174648.json` on the machine that ran it (not committed) |

Everything below was measured in that one run unless it says otherwise. One run on one
machine is enough to choose a design, not enough to promise numbers.

## Results

| # | Question | Result | Answer |
|---|---|---|---|
| E1 | Does a reload pick up new files, TOC edits and new addon folders? | **Yes, all of them** | No restart is needed for anything. New folders are also found on login from the character list. |
| E2 | Does code written into a slot after login run when the slot is loaded? | **Yes** | About 5 ms per load, tested up to 2 MiB. Works in combat too (seen in Phase 1). |
| E3 | Can the game notice, without loading a slot, that something is waiting? | **No** | The game's view of a file is fixed the first time it uses it. The addon has to poll on a timer. |
| E4 | Does the log file work as the reply channel? | **Yes, with filler** | Nothing reaches the disk until 48 KiB has built up. With filler, a reply arrives in about 30 ms. Not confirmed with the game in the background. |
| E5 | Can the addon take screenshots by itself? | **Yes** | 0.6 MB JPEG in 160 ms, from a timer. A frame's position in the image can be computed exactly. |
| E6 | Can the addon reload the interface by itself? | **No** | Blocked without a click or key press. One click on an addon button works. |
| E7 | Do saved variables survive a reload at size? | **Yes** | 1.4 MB written and read back intact, on disk 0.4 s after the reload starts. |
| E8 | Are error reports good enough for hot-loaded code? | **Yes** | File name, line and stack are right for code loaded from a string. |
| E9 | Do the built-in encoders exist? | **Yes** | JSON, Base64, hex, CBOR and Deflate all work. |
| E10 | What do 1,000 slot addons cost? | **Little** | One collapsible heading in the AddOns list, and about 1 to 1.5 s at login. |

## Terms

- **Slot**: a tiny load-on-demand addon whose one Lua file the outside program rewrites.
  Loading the slot runs whatever the file holds at that moment.
- **Ring**: the numbered set of slots. The probe installed 1,000.
- **Filler**: throwaway log lines written after a message so the client's log buffer fills
  and is written to disk.
- **Helper**: the program outside the game (Node).

## Into the game: slots (E1, E2)

`C_AddOns.LoadAddOn("…_Slot_0011")` ran the content the helper had written **after** login.
A slot the helper rewrote 111 times before it was loaded ran the newest version.

| Case | `LoadAddOn` returns | What happens |
|---|---|---|
| Small file | `true, nil` | Runs. 3 to 8 ms. |
| 256 KiB string in the file | `true, nil` | Runs, checksum correct. 7.8 ms. |
| 2 MiB string in the file | `true, nil` | Runs, checksum correct. 12.2 ms. |
| UTF-8 byte order mark and CRLF line ends | `true, nil` | Runs normally. |
| Same slot loaded a second time | `true, nil` | Nothing runs (0.05 ms). A slot works once per interface session. |
| Any slot after a reload | `true, nil` | Runs again with the current content. A reload resets the whole ring. |
| Empty file | `true, nil` | Nothing runs. The client logs `[E][Lua] … is empty.` No Lua error. |
| File deleted | `true, nil` | Nothing runs. The client logs `Error loading …`. No Lua error. |
| Syntax error | `true, nil` | The error handler gets the message with file and line. |
| Runtime error | `true, nil` | Code before the error has run. The handler gets a full stack. |
| Addon that does not exist | `false, "MISSING"` | |

The return value is `true` even when nothing ran, so it cannot be used as proof. The loaded
code has to announce itself.

What the client reads when:

- **File content** is read when the file is loaded, so edits after login take effect.
- **A TOC** is read again when its addon is loaded, but a file that did not exist at login
  cannot be loaded until the next reload. The client reports it as `Error loading`.
- **TOC metadata** (`GetAddOnMetadata`) keeps its login value until the next reload.
- **A reload** picks up edited files, files newly listed in a TOC, new metadata, and new addon
  folders, both normal and load-on-demand. The addon count went from 1,012 to 1,015.
- **A login from the character list** also finds new folders. The probe's 1,003 folders were
  written while the client sat at the character list, in a client session that had been running
  for hours, and were all present at the next login. The claim that Forever needs a full
  restart for new addon folders does not hold on this build.

Loading a slot during combat was not part of the probe run, because the optional fight was
skipped. It works: in the first Phase 1 sessions in the real game, on 2026-12-06, the bridge
loaded 42 slots while the player was in combat and all 42 ran.

## Noticing that something is waiting (E3)

The helper changed files after login, and the addon then looked at them three ways.

| File, changed after login | `C_UIFileAsset.IsKnownFile` | `PlaySoundFile` | Texture size |
|---|---|---|---|
| Unchanged | `true` | `true` | 4×4, as written |
| Deleted | `true` (stale) | `nil` | About 1×1 instead of 4×4 |
| Created | `false` (stale) | `nil` | 0×0, no texture |
| Rewritten, then used for the first time | `true` | `true`, even for a file that is not audio | The new size, 8×8 |
| Deleted and rewritten every 1.5 s, after a first use | `true` every time | `true` 6 times of 6 | 4×4 6 times of 6 |

- The client's list of files is a snapshot from login. Files created later do not exist for it.
- The first use of a file reads it from disk as it is then. After that the client answers from
  memory, so repeated checks of one file never change.
- A one-time signal per file is possible: delete a file that existed at login and
  `PlaySoundFile` returns `nil`. That is no better than a slot, which is also used up once.

One gap: the helper did not record whether each of its repeated deletes succeeded, so the last
row could also mean the client kept the file open. Either way no repeatable signal was found.

## Out of the game: the log file (E4)

`C_Log.LogMessage` writes to `Logs\General.log` as `12/6 12:34:56.789  [N][Lua] text`.
`LogWarningMessage` gives `[W]` and `LogErrorMessage` gives `[E]`. Messages at Debug or Spam
priority are not written at all.

**Nothing reaches the disk by itself.**

- The client writes its log buffer only when it holds at least 48 KiB (49,152 bytes). Flushes of
  1,011-byte test lines came in batches of 49 lines, 49,539 bytes.
- There is no flush on a timer. Lines the client itself had logged were still in memory
  two and a half hours later, until the probe's filler pushed them out.
- Error priority does not force a flush. An error-level line waited 12 s for the next filler.

**With filler it is fast and exact.**

| Measure | Value |
|---|---|
| Delay from the game's log time stamp to the helper having the line | Median 28 ms, largest 46 ms (37 messages, helper polling every 40 ms) |
| Messages damaged or lost | 0 of 39, largest 7,267 bytes in 5 lines |
| Longest line that survives | 4,000 bytes. Longer lines are cut at 4,089 bytes, not wrapped. |
| Characters | UTF-8, `\|`, tab, quotes and braces arrive byte for byte |
| Disk use in the probe | 4.7 MB in 4 minutes, at 100 KB of filler per message |

The probe used 100 KB of filler per message, the figure from the Witchcraft project. The
measured threshold says 52 KB (13 lines of 4,000 bytes) is enough, and several messages can
share one filler. The client starts `General.log` afresh at each launch.

Not confirmed: behaviour with the game in the background. During the 30-second background test
the frame rate stayed between 56 and 60, with the background limit set to 30, so the game window
probably kept focus. Timers ran on time and replies arrived in 2 to 41 ms throughout.

## Screenshots (E5)

`Screenshot()` works from a timer, with no click. `SCREENSHOT_STARTED` and
`SCREENSHOT_SUCCEEDED` fire, and the file appears as
`Screenshots\WoWScrnShot_MMDDYY_HHMMSS.<ext>`. The helper, checking the folder four times a
second, saw each file within about a second of the call.

| Setting | Time until the client reports success | File size at 2560×1440 |
|---|---|---|
| JPEG, quality 3 (this machine's setting) | 162 ms | 0.58 to 0.66 MB |
| JPEG, quality 10 | 230 ms | 3.5 MB |
| TGA | 130 ms | 8.8 MB |
| PNG | 908 ms | 3.3 MB |

- The addon can switch `screenshotFormat` and `screenshotQuality` and put them back.
- No hitch worth the name: the longest frame during a shot was 52 ms, against a normal 17 ms.
- Two calls within one second produce one file, because the file name only has seconds.
- The image contains the whole interface, including addon windows and the AddOns list.
- **A frame's pixel box is `GetScaledRect()` × (image height ÷ 768)**, measured from the bottom
  left. For the probe's 256×128 test patch this gives left 1126.4, top 811.2, 307.2×153.6. It
  was found at left 1126, top 811, 308×154, with its exact colour, in both TGA and PNG.
  (The helper's own prediction in the raw data is wrong: it divided by `GetScreenHeight()`,
  which is already scaled. The helper is fixed.)

## Reload (E6)

- `C_UI.Reload()`, `ReloadUI()` and `UIReload()` called from a timer do nothing. The client
  fires `ADDON_ACTION_BLOCKED` for each; no error is raised and nothing reloads.
- `C_UI.Reload()` called from the click handler of an ordinary addon button reloads at once.
- A reload took 5.7 s from its start to the addon's first message afterwards, both times. That
  was with 1,015 addons listed; the time without the ring was not measured.

So every reload needs one click or key press from the player. Together with the project's rule
of never sending input to the game, a reload can never be hands-free.

## Saved variables (E7)

- Written at reload. The file was on disk 0.4 s after the reload began, 5.3 s before the addon's
  first message of the new session.
- A 1 MiB string, a 5,000-row list, nested tables and awkward strings (quotes, backslashes, line
  breaks, UTF-8) came back intact in game. The helper also read the 1.4 MB file directly, in
  26 ms, and the checksum matched.
- Numbers are written at full precision (`0.3333333333333333`, `9007199254740991`).
- The client keeps the previous version next to it as `.lua.bak`.

## Errors (E8)

- `seterrorhandler` can be chained next to another error-catching addon. Both received every error.
- `loadstring(code, "@Interface/AddOns/MyAddon/modules/Clock.lua")` gives messages and stack
  frames with that path and the right line. A name starting with `=` gives `name:line`; any
  other name gives `[string "name"]:line`.
- A syntax error from `loadstring` comes back as a value, with path and line.
- `debugstack` works inside the handler and shows the failing frames.
- `debuglocals` works, but at the level the probe asked for it returned the handler's own
  variables. The bridge has to ask for a deeper level to see the failing function's.
- `ADDON_ACTION_BLOCKED`, `ADDON_ACTION_FORBIDDEN`, `LUA_WARNING`, `MACRO_ACTION_BLOCKED` and
  `MACRO_ACTION_FORBIDDEN` can be registered.

## Encoders (E9)

All ten `C_EncodingUtil` functions exist: `SerializeJSON`, `DeserializeJSON`, `SerializeCBOR`,
`DeserializeCBOR`, `EncodeBase64`, `DecodeBase64`, `EncodeHex`, `DecodeHex`, `CompressString`,
`DecompressString`.

- JSON round trips in game, and Node parses the output.
- `CompressString` with Deflate turned 1,152 bytes into 31. Node reads it as raw deflate, with
  no zlib header.
- `Enum.CompressionMethod` is Deflate 0, Zlib 1, Gzip 2.
- CBOR output was produced but not decoded outside the game.

## The AddOns list and the cost of the ring (E10)

- `## Category:` puts every addon that names it under one heading with a collapse arrow. One
  click hides all 1,000 slots.
- `## Group:` indents the slots under the main addon, the way a database addon sits under its parent. It
  does not collapse them.
- Writing 1,003 folders took 2.6 s.
- Listing 1,012 addons from Lua took 4.2 ms.
- Login took 10.6 s from leaving the character list to variables loaded. Two logins earlier the
  same day, without the probe, took 9.1 and 9.6 s. That puts the ring at roughly 1 to 1.5 s per
  login, from a single sample.

## Decision: the lanes for Phases 1 and 2

| Need | Lane | Settled by |
|---|---|---|
| Commands and code into the game | The slot ring, loaded with `C_AddOns.LoadAddOn` | E2 |
| Knowing when to load the next slot | A timer in the addon that slows down when idle. No file signal. | E3 |
| Replies out of the game | `General.log`, lines of at most 4,000 bytes, one 52 KB filler per batch | E4 |
| Letting Claude see the screen | `Screenshot()` on request, JPEG at the player's own setting, cropped by `GetScaledRect()` | E5 |
| State across a reload, and large one-off data | Saved variables, read by the helper as soon as the reload starts | E7 |
| Applying changes that need a reload | A button the bridge shows; the player clicks it. Never automatic. | E6 |
| New files, modules and slot folders | Arrive at the next reload. Installing never needs a game restart. | E1 |
| Message format | The client's own JSON encoder inside the probe's framing: run id, sequence, part count, checksum | E9, E4 |
| Error reports for hot-loaded code | `loadstring` with an `@path` chunk name, a chained error handler, `debugstack` | E8 |
| Ring size to start with | 1,000 slots under one collapsed category | E10 |

Consequences for the design:

- **Each poll uses up a slot**, whether or not anything was waiting. At one poll per second a
  1,000-slot ring lasts 17 minutes; slowing to one poll every 10 s when idle makes it last hours.
  A reload gives the whole ring back. When it runs out, the bridge asks for a reload.
- **Idle delay is the poll interval.** The first command after a quiet spell can wait up to the
  idle interval. Anything the player does in game, such as a slash command, can trigger a poll
  at once.
- **A reply costs about 52 KB of log**, so chatty exchanges should batch.
- **First install is "copy the folders, then `/reload`"**, not "restart the game".

## Learned later, in use

Seen in the real game during Phases 1 and 2, on 2026-12-06.

- **A global frame name stays with the first frame that took it.** `CreateFrame` with a name
  that is already in use makes a new frame but leaves the global pointing at the old one. Code
  that replaces a named frame has to move the name itself; the workspace runtime does.
- **TGA screenshots are run-length compressed**: 9.0 MB for 2560x1440, not the 11 MB of raw
  pixels. A file is complete when it decodes, not when it reaches a size.
- **Saved module data survives a live swap**, because the runtime hands the same saved table
  to the new version of a module.
- **Slot use.** Ten changes, each applied and checked, used 115 slots in four minutes with
  the bridge's timing as of version 0.2.
- **The client ships its own API documentation.** `APIDocumentation_LoadUI()` loads it:
  6,624 functions, 1,816 events, 1,759 tables and 410 systems on this build, for about 34 MB
  and a third of a second. Entries carry the engine's restrictions as plain fields, such as
  `SecretArguments` and `SecretWhenAurasRestricted`.
- **Templates can be checked before use.** `C_XMLUtil.GetTemplateInfo(name)` says whether a
  frame template exists, without creating anything.
- **A project's root `.mcp.json` is Claude Code's, not the plugin's.** With the repository
  opened as a project, Claude Code tried to start the plugin's server from that file, where
  the plugin's path variable does not exist. The server is now named in the plugin manifest.

## Still open

Carried into Phase 1, where the bridge can check each one in normal use. Loading a slot
during combat was on this list and is settled (see "Into the game" above).

- The log lane with the game in the background. Slots do load there: by 2026-12-07 the bridge
  had loaded 25 slots while the frame rate sat at the background limit (30, with the limit
  switched on), and all 25 ran. That is a frame-rate guess, since an addon cannot ask whether
  the window has focus. Whether a reply reaches the disk as fast from the background has not
  been watched directly.
- Reload time without the ring, to know what 1,000 slots add.
- Whether releasing a texture or sound makes the client read its file again, which would give a
  repeatable signal after all. Worth an hour, not more.
- Everything here on a second machine, and on macOS.

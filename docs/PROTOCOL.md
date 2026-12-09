# How the helper and the bridge talk

Version 1. The **helper** is the Node program outside the game (`plugins/wow-copilot/server/`). The **bridge** is
the addon inside it (`plugins/wow-copilot/addon/WowCopilot`). They share no connection: everything goes through
ordinary files. The reasons for each choice are the measurements in
[CAPABILITIES-forever-71309.md](CAPABILITIES-forever-71309.md).

```
helper ── writes Lua ──► AddOns\WowCopilot_Slot_NNNN\Slot.lua ──► bridge loads the slot
helper ◄─ follows ────── Logs\General.log ◄────────────────────── bridge logs its answer
helper ── writes ──────► AddOns\WowCopilot\Session.lua ─────────► bridge reads it at each load
helper ◄─ reads ──────── WTF\...\SavedVariables\WowCopilot.lua ◄─ game writes it at logout and reload
```

## Sessions and ids

| Id | Made by | Meaning |
|---|---|---|
| Session | Bridge, at every login and reload | 8 hex digits naming one interface session |
| Command id | Helper | A whole number that only goes up. The bridge runs each id once per session. |
| Sequence | Bridge | Numbers its own messages within a session |
| Install id | Setup | 8 hex digits naming one installation; in `Config.lua` |

## Into the game: slots

The ring is a set of load-on-demand addons, `WowCopilot_Slot_0001` to `WowCopilot_Slot_NNNN`
(1,000 by default). Each holds one file, `Slot.lua`. The bridge loads them in order with
`C_AddOns.LoadAddOn`, one per timer tick. A slot can be loaded once per session, and a reload
gives the whole ring back.

A slot file is one call:

```lua
WowCopilot_Receive(12)                                             -- nothing waiting
WowCopilot_Receive(12, { v = 1, knock = "9f3a2c11", wall = 1800000000 })
WowCopilot_Receive(12, { v = 1, s = "4dd10052", cmds = { { id = 7, exp = 1800000120, kind = "eval", code = "..." } } })
```

- **Nothing waiting.** The call still happens, so the bridge can count that the slot loaded.
- **A knock** asks the bridge to say hello. The helper sends one when it does not know the
  current session. `wall` is the time it was written; the bridge ignores a knock more than 180
  seconds old, one it has answered before, and one written before its own last hello.
- **Commands** carry the session they are meant for. The bridge ignores a batch for another
  session, a command id it has already run, and a command past its `exp` time.

### Which slot?

The bridge cannot see whether a slot holds something without loading it, and the helper
cannot see which slot the bridge loads next. So:

- Every message from the bridge carries its cursor, the number of slots loaded so far.
- The helper knows the bridge's timing and works out the most slots it can have loaded since
  that message. It writes the command into every slot from the cursor up to that bound, plus
  three, and extends the range as time passes.
- The bridge runs the command from whichever of those slots it loads first, and ignores the
  copies in the others because the id is no longer new.
- If the helper gives up waiting, it puts "nothing waiting" back into those slots, so the
  command cannot run late.

For a knock the helper knows nothing about the cursor, so it writes the knock into every slot.

### Timing

Every load uses up a slot, so the bridge loads often only when a command is likely. After a
message in either direction the next load comes 1 second later, and each gap is 1.3 times the
one before, up to a cap:

| Quiet for | Longest gap between loads |
|---|---|
| Less than 3 min | 5 s |
| Less than 10 min | 10 s |
| Longer, or no helper seen yet | 30 s, fixed |

That is 5 loads in the first 10 seconds, 21 in 90 seconds and 81 in 10 minutes. The bridge
sends these numbers in its hello (`timing`), and the helper walks through the same sequence to
bound how far the bridge can have got. A conversation of ten changes, each applied and checked,
used 115 slots in the real game. (Version 0.1 loaded at fixed rates and would have used about
500.)

When a tenth of the ring is left (at most 100 slots), idle checks stop and only an active
conversation uses slots. The player can type `/wcp` to make the bridge say hello at once.

## Out of the game: the log

The bridge writes with `C_Log.LogMessage`. A message is JSON, hex-encoded, split into lines:

```
WCP2 <session> <sequence> <part>/<parts> <up to 3800 hex digits> <adler32 of the JSON, 8 hex digits>
```

The client writes its log buffer to disk only when it holds 48 KiB, so after the messages of
one frame the bridge writes 13 filler lines of 4,000 bytes (`WCPF000...`). Lines stay under
4,000 bytes because the client cuts them at 4,089.

The JSON body:

| Field | Meaning |
|---|---|
| `v` | Protocol version, 1 |
| `t` | `hello`, `reply` or `note` |
| `s`, `q` | Session and sequence |
| `c` | Cursor: slots loaded so far this session |
| `a` | Highest command id run this session |
| `e` | Time on the game's clock, seconds since 1970 |
| `d` | The content, below |

- **`hello`**: `why` (`boot`, `knock` or `user`), `bridge` (version), `install`, `ring`,
  `timing`, `reserve`, `combat`, `build`, and `up`, the seconds since the interface loaded
  (the helper uses it to tell which files the game has read). With `why = "boot"` it also carries
  `boot`: the `request` id from `Session.lua`, whether this was a `reload`, the Lua `errors`
  raised while loading, and the `workspaces` with their modules.
- **`reply`**: `id` and `kind` of the command, `ok`, and the command's own fields.
- **`note`**: something the helper should know that is not an answer to a command.
  - `deferred` (a command id) and `why = "combat"`: the command is held until the fight ends.
    With `dropped = true` it was not kept, and the helper has to send it again later.
  - `expired` (a command id): the command arrived after its `exp` and was not run.
  - `budget = "exhausted"` and `megabytes`: the bridge has written its allowance to the log
    for this session and says nothing more until a reload.
  - `versionMismatch` and `speaks`: a slot payload carried another protocol version than the
    bridge speaks. Nothing in it was run. Sent once per session.

## Commands

| Kind | Fields | Reply |
|---|---|---|
| `ping` | none | `pong`, `combat`, `remaining` |
| `status` | none | `status`: build, session, cursor, slots left, combat, error count, counters, workspaces |
| `errors` | `since`, `limit` | `errors` (id, kind, msg, stack, locals, count, at, combat), `lastId`, `dropped` |
| `eval` | `code`, `blocked` (names the code may not look up: `globals`, `members` by namespace, whole `namespaces`) | `ok`, `results` (each value described as text), `prints`, `ms`; or `error`, `stack`, `stage` |
| `load` | `addon`, `files` (each `file` and `code`), `present` (the module files that exist) | Per file: `ok`, `error`, the `modules` it declared. Also `removed`, `runtime`, `workspaces`, and the `errors` raised meanwhile. |
| `inspect` | `what` (`frame`, `tree`, `api`, `doc`, `addons`, `cvars`, `focus`, `screen`) and its `name`, `names`, `search`, `depth` or `filter` | The answer, as plain values. Nothing is run; names are only looked up. `doc` loads the client's own API documentation on first use. |
| `screenshot` | `format` (`tga` for one the helper can cut), `frame` | Sent after the client reports the file written: `ok`, `format`, `original` (the player's setting, put back), `physical`, and the frame's `rect`. |
| `reload` | `reason` | `shown`, or `waiting = "combat"`. The bridge shows a button; only the player's click reloads. |
| `selftest` | none | `checks` (each `id`, `ok`, `optional`, `detail`), `bridge`, `build`. Only looks; see [The self-test](#the-self-test). |

Nothing is changed or looked at during combat. An `eval` or `load` that arrives then is held,
announced with a `note`, and run when `PLAYER_REGEN_ENABLED` fires (at most 20 wait at once).
An `inspect` or `screenshot` is dropped with a `note`, and the helper asks again afterwards.
`ping`, `status` and `errors` are answered at any time. A `reload` is answered at once with
`shown = false` and `waiting = "combat"`, and its button appears when the fight ends.
Switching the bridge off empties the queue.

An `eval` returns at most 20 values (`more` counts the rest). A message whose JSON would be
larger than 256 KB is not sent: a `reply` is replaced by a short one with `ok = false` and an
`error` that says so, anything else by `tooLarge`.

### What an eval may not reach

The helper checks the text of an `eval` before sending it (`plugins/wow-copilot/server/lib/sidefx.mjs`) and sends
along the names of every function that acts beyond the interface. The bridge runs the code in
an environment that refuses to hand those names out, also through `_G` or a name put together
at run time, so `_G["Send" .. "ChatMessage"]` fails the same way `SendChatMessage` would have
been stopped by the helper. With the player's agreement the list shrinks to what is never
allowed: gameplay actions, functions that run text as code, and slash commands. The
environment's metatables answer through functions and are closed to `getmetatable`, so the
real global table cannot be taken out of them. This is a second guard rail,
not a sandbox: it does not see what a frame's own methods and scripts do. [SECURITY.md](../SECURITY.md)
says what that leaves open.

### Who the bridge listens to

A slot file calls the global `WowCopilot_Receive(n, payload)`. The bridge hears it only while
it is loading slot `n` itself; a call at any other time is counted and ignored. A payload is
acted on only if it carries the bridge's protocol version and, for commands, this session's
id; a command id runs once, ids only go up, and a command older than its `exp` is skipped.
(Two things are done for a payload of another version too: see
[Versions](#versions-and-what-every-version-understands).)
None of this is authentication. Other addons share the game's Lua environment and can read the
session id from the log, so the bridge cannot tell a determined addon from the helper.

### Replacing a module live

`load` hands each file to the workspace addon's own runtime (`Runtime.Load`), which the addon
registered with the bridge. The runtime compiles the code under the file's real path
(`@Interface/AddOns/<addon>/modules/Clock.lua`), so errors name the right file and line. It
takes down the module's earlier version, runs the file, starts the modules it declares, and
removes modules the file no longer declares. `present` lets it remove modules whose file was
deleted. A file is sent whole; the game never reads it from disk, so a new module needs no
reload even though the client cannot load a file that did not exist at login.

### Screenshots

The game writes the picture itself, into its `Screenshots` folder. For a picture the helper
can cut, the bridge sets `screenshotFormat` to `tga` for one shot and restores the player's
setting when the client reports the file, or at the next load if the session ended in between.
A frame's place in the picture is its `GetScaledRect()` times the picture's height over 768.
The helper cuts that box out, writes a PNG to its own folder, and deletes the TGA when the
player's own format is something else, so the file can only be its own.

## Versions, and what every version understands

Every slot payload and every message carries the protocol version, `v`. A bridge runs
commands only from a helper of its own version, and a helper reads answers only from a bridge
of its own version. After a plugin update the two differ until setup has replaced the bridge
on disk and the interface has reloaded. So that they can get back in step without the player
typing anything, three things are the same in every version and will stay so:

| What | Shape | Why |
|---|---|---|
| A knock | slot payload `{ v, knock, wall }` | A bridge of any version answers it with a hello |
| The hello | message `{ v, t = "hello", s, c, d = { bridge, ring, ... } }` | A helper of any version reads it, and so knows which bridge is running and where its slot ring stands |
| A request for the reload button | slot payload `{ v, s, reload = { id, reason } }` | A bridge of any version shows its "Reload now" button. It sends no answer |

Nothing else crosses a version boundary. The helper names the bridge that is running, says
whether setup or only a reload is missing, and `wow_reload` uses the third row to get the new
bridge loaded with one click. The reload itself is still the player's click.

The settings file in the helper's folder has its own layout number. Layout 2 (version 0.5)
keeps settings per game folder; a layout 1 file is read and carried over, and a file from a
newer layout is refused rather than guessed at.

## The self-test

`selftest` is a command like the others. The bridge answers with a list of checks, each
`{ id, ok, optional, detail }`: whether the calls it depends on exist, whether an error in
code loaded from text names its place, whether the eval guard stops a blocked function whose
name is put together at run time (tried on two things made for the test), whether saved data
comes back after a reload, and whether every slot loaded this session ran. It changes
nothing and shows nothing, and like an inspection it is not run during a fight. The helper
asks once per client build and bridge version, right after the first tool call that the game
answered, and keeps the outcome in its settings. A check that failed is made again once in
each new session.

Whether saved data survives a reload cannot be settled inside one session: a bridge that
finds no saved data cannot tell a first login from a loss. It is settled after a reload the
helper asked for. The boot report carries `previous`, the id the session before wrote into
the saved data as it ended, and the helper knows which session it asked to reload. If the
two differ, the data did not come back, and the helper says so and records it. What each check
is called is decided by the helper; from the game come only the ids, the outcomes, and a line
of detail that is passed on as outside text.

## Files the helper writes for the bridge

`Config.lua`, written by setup:

```lua
WowCopilotConfig = { v = 1, install = "0123abcd", ring = 1000, budgetMB = 200 }
```

`budgetMB` is how much the bridge may write to the log in one interface session.

`Session.lua`, written whenever a tool uses the game:

```lua
WowCopilotSession = { v = 1, server = "9c2e11aa", wall = 1800000000, expectBoot = 12 }
```

The bridge reads it once per load. If `wall` is less than 15 minutes old, a helper is in use:
the bridge sends its boot report two seconds after entering the world and starts at the fast
timing. Otherwise it stays quiet and checks a slot every 30 seconds.

## What the saved file is for

The bridge keeps its last 30 errors, the id of its last session and its counters in
`WowCopilotDB`. The helper uses the file two ways: its change time tells that a session has
ended, and `wow_errors` falls back to it when the game does not answer.

## Limits of this version

- A slot is used up by every check, whether or not anything was waiting.
- The first message after a quiet spell waits for the next idle check, up to 30 seconds.
- Other addons share the game's Lua environment. They could call `WowCopilot_Receive`
  themselves or read what the bridge receives. The helper therefore treats everything from the
  game as untrusted data, and nothing the game sends can start a command.
- A reply costs about 52 KB of log. The bridge stops sending after 200 MB in one session.
- One game client at a time. Two clients started from one game folder both load the bridge
  and both read the same slots; the helper talks to whichever said hello last.
- The bridge's saved data, and with it `/wcp off`, is per game account.

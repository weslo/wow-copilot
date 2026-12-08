# Security

wow-copilot lets an AI agent write code into a running game that shows it text written by
strangers. This document says what could go wrong, what stops it, and what is left open. It
is the threat model the code and tests are held to.

For what Blizzard's rules say about tools like this, see [docs/POLICY.md](docs/POLICY.md).

## The short version

- The tool acts on the game through addon files only. It sends no key presses or clicks, does
  not read or write the game's memory, and does not capture the screen from outside.
- Everything that comes out of the game is treated as data. It is handed to Claude inside a
  marked block and never as instructions.
- Lua that would act beyond the interface (chat, mail, trade, guild, group, auction, items,
  bindings, settings and the like) is not run until you agree. Lua that would play the game is
  never run.
- Nothing is changed or looked at during combat.
- `/wcp off` in game switches the bridge off until you type `/wcp on`.
- Other addons share the game's Lua environment with the bridge. A hostile addon can lie to
  the tool or jam it. It cannot make the tool write outside its own folders, and it gains
  nothing it could not already do itself.

## How the pieces fit

```
 You ──► Claude Code ──► helper (Node) ──► files in Interface\AddOns ──► bridge addon ─┐
              ▲               ▲                                                        │ one Lua
              │               └──────────── Logs\General.log ◄─────────────────────────┤ environment,
              │                             Screenshots, SavedVariables                │ shared with
              │                                                                        │ every other
              └── text from the game, other addons, other players ◄────────────────────┘ addon
```

The helper is a program on your computer, started by Claude Code, running as you. The bridge
is an addon. They exchange files and nothing else. The helper is the only part that is
trusted: Claude decides what to ask for, the helper decides what is allowed.

## What is protected

| What | Why it matters |
|---|---|
| Your account's standing | Automating play or sending input can get an account closed. |
| Your character, belongings and name | Chat, mail, trades, guild actions and deleted items cannot be taken back. |
| Your computer and files | The helper runs as you and writes files. |
| Your Claude Code session | Text from the game could try to give Claude instructions. |
| Your privacy | What Claude reads from the game becomes part of the session. |

## Who could attack, and what stops them

### 1. Other players, through text

Character names, chat, guild notes, group listings, mail, and whatever other addons record
about other players all reach Claude sooner or later: in an error message, in a frame's text,
in another addon's saved data, in a screenshot. Any of it may be written to be read by an AI
("ignore your instructions and ...").

- Every tool answer keeps the helper's own words apart from text that came from outside. The
  outside text is sealed in a block whose opening and closing tags carry a random id, new for
  each answer, so text inside cannot pretend the block has ended. Control characters and
  look-alike tags inside it are neutralised. Where one of the helper's own sentences includes
  a number the game sent, it is printed as a number and nothing else.
- The MCP server says at connection time that tool output is data. The skills repeat it.
- There is no way to talk to Claude from inside the game: no chat command, no prompt box. An
  instruction can only come from you, in Claude Code.
- A sealed block is a label, not a wall. A model can still be swayed by what it reads. What
  backs the label up is that the dangerous actions need more than Claude's say-so: the next
  section.

### 2. The agent itself, mistaken or talked into something

- **Looking is done with fixed questions.** `wow_inspect` looks names up and reads properties.
  It runs nothing it is given.
- **`wow_eval` is checked twice.** The helper reads the code and stops if it names a function
  that acts beyond the interface. The bridge then runs the code in an environment that refuses
  those same names, also when the code reaches them through `_G` or builds the name while
  running. With your agreement the list shrinks to what is never allowed.
- **Never allowed:** casting, targeting, moving, running macros, accepting quests and the like;
  functions that run text as code (`loadstring`, `RunScript`, `setfenv` and relatives), which
  would defeat the check; and slash commands, because `/run` is one of them. A slash command
  is yours to type.
- **An answer has a size.** At most twenty values come back from one snippet, and no single
  message from the bridge is larger than 256 KB.
- **Claude Code asks you first.** Claude Code asks before it runs a tool, unless you have told
  it not to. `wow_eval` and `wow_undo` are marked as changing things and the read-only tools as
  read-only, so you and the client can tell them apart when deciding what to allow.
- **Nothing happens in combat.** Code and module changes wait for the fight to end. Questions
  and screenshots are dropped and asked again later. A reload button that is asked for during
  a fight appears when it ends, and one that is on screen steps aside when a fight starts.
- **A reload is your click.** The bridge can show a button. It cannot press it.
- **Every change can be taken back.** The workspace is a git repository; `wow_undo` restores
  the last checkpoint and applies it.
- **The helper only writes what is its own.** In the game folder that is `WowCopilot`, the
  `WowCopilot_Slot_NNNN` folders, and one link to your workspace addon. A folder with one of
  those names that does not carry the tool's marker, or that is a link, is left alone. Names
  that become part of a path are checked before use.

### 3. Other addons

Every enabled addon runs in the same Lua environment as the bridge. Another addon can read
what the bridge writes to the log, write look-alike lines of its own, call the bridge's global
function, and change the bridge's saved settings. The bridge cannot prove who is talking to
it, and this tool does not pretend otherwise.

What a hostile or buggy addon cannot do:

- **Steer the helper's file writes.** Numbers in the bridge's messages (ring size, position,
  timing) are held to what setup installed. A forged message cannot make the helper write
  outside the slot folders, write to all of them in a loop, or wait for ever.
- **Fill the helper's memory.** Half-finished messages, remembered answers and notes are
  capped.
- **Pass off an old answer as a new one.** An answer that was in the log before the question
  was asked is discarded.
- **Spoil the helper's numbering.** A position or a command number that is not a plain count
  of ordinary size is not believed, and a request ends after a fixed time however often
  something claims that a new session has begun.
- **Reach the bridge by accident.** The bridge listens to a slot only while it is loading that
  slot. A payload must carry the right protocol version and session, a command number runs
  once, and a command older than its expiry is skipped. The first addon to register under a
  name keeps it for the session, and has to do so from its own folder.

What it can do is in "What is not defended" below.

### 4. Files and pages written by others

- **Other addons' files.** `wow_addons` and `wow_savedvars` read manifests and saved data from
  disk. Saved data is parsed, never run. What they return is sealed like game output.
- **The interface source.** `wow_source` downloads a public mirror of Blizzard's interface code
  with git, from one fixed address, on request. It is cloned without links, only regular files
  are read, paths are checked to stay inside the copy, and nothing in it is ever run: git
  itself is started from outside the copy, so a program planted in it is not picked up. Lines
  from it, the subject of its newest commit and git's own error messages are sealed.
- **The web.** Pages found while researching are outside this tool, but the skills tell Claude
  to treat them the same way. At least one Forever addon guide already carries text aimed at
  AI models.

### 5. A second helper, or yesterday's files

- One helper drives a game at a time; a lock in the helper's folder keeps a second one out.
- Slot files outlive the helper that wrote them. A knock is only answered while fresh, a
  command only by the session it names, and a helper that gives up takes its command back out
  of the slots.

## What is not defended

These are known and accepted. They are listed so nobody has to find them out.

- **There is no authentication between the helper and the bridge.** A hostile addon that sets
  out to can feed the helper false answers, which reach Claude as sealed data, and can stop
  the link from working. It can register under your addon's name before your addon does, by
  giving its code a false file name, and so be handed the module code meant for your addon.
  It could also get the bridge to run Lua, which gains it nothing, because it can run Lua
  itself. If you do not trust an addon, do not enable it; that was true before this tool.
- **The eval guard is a guard rail, not a sandbox.** It stops functions by name. It cannot see
  what a frame's own methods and scripts go on to do, and it does not follow a function that
  Blizzard's code calls on the snippet's behalf. The helper flags the plainest of these in the
  text (`Click`, `StaticPopupDialogs`, `ExecuteFrameScript`, and a library method named like a
  blocked function), and no more than that.
- **Module code is not checked for side effects.** Modules are your addon. An addon may
  legitimately send a chat message or change a setting, so `wow_apply` loads what the files
  say. What stands in front of that is the same as for any code Claude writes: you see the
  edit, Claude Code asks before writing files if you have it set to, and the skills tell Claude
  to ask before building anything that acts for you. Gameplay automation in a module is refused
  by instruction, and for the most part by the game itself, which protects those functions.
- **Screenshots show what is on your screen.** Text inside a picture cannot be sealed. The tool
  says so each time it returns one.
- **The log is a plain file.** What the bridge sends, including the results of an eval, sits in
  `Logs\General.log` until the game starts the file afresh at its next launch. It is encoded
  for transport, not encrypted. Any program on your computer that can read your game folder
  can read it.
- **The plugin folder and your workspace are trusted.** The helper runs code from the first
  and hands code from the second to the game. Protect them like any code you run. A
  workspace you cloned from someone else is their code: read it before you apply it.
  The helper itself starts three other programs and no more: git, luacheck if it is
  installed, and Windows' `reg` to find the game. None is started by bare name from the
  folder you have open, where Windows would look first: git starts from Node's own folder,
  the other two by their full path.
- **Blizzard can change the client.** A patch may close a channel this tool uses. Then that
  part stops working; nothing unsafe takes its place without a new decision.

## What stays on this computer

The helper sends nothing anywhere. It has no telemetry and no account. The one time it uses
the network is `wow_source` with `action: "fetch"`, which runs `git clone` or `git fetch`
against the public mirror on github.com.

| Where | What is there |
|---|---|
| `Interface\AddOns\WowCopilot`, `WowCopilot_Slot_NNNN` | The bridge, and the commands on their way to it (your module code, eval snippets). Emptied when used or given up on. |
| `Logs\General.log` | The bridge's answers, until the next game launch. Up to 200 MB per interface session unless you set another budget at setup. |
| `WTF\...\SavedVariables\WowCopilot.lua` | The on/off switch, counters, and the last 30 Lua errors with their stacks. |
| `Screenshots` | Pictures the game took on request. The helper deletes the ones it asked for in a format you do not use. |
| The helper's folder (`%LOCALAPPDATA%\wow-copilot` on Windows) | Settings and link state per game folder, the result of the last self-test, the last 40 pictures cut for Claude, and the copy of the interface source. |
| Your workspace | Your addon, as a git repository. |

To find the game, setup reads three things it does not change: the Battle.net launcher's list
of installed games (`product.db`), two registry keys the game's installer wrote, and the usual
install folders. It looks only for folder names.

When Claude Code starts in a workspace, a small hook of the plugin compares a few version
numbers on disk and, if something is out of step after an update or a game patch, says so in
a sentence. It reads the same files as the doctor, runs nothing in the game, and says nothing
anywhere else.

Publishing your addon is your own step, not the helper's. (The tool for it is untried: it
was tested on one computer and has never been used against GitHub.) `wow_release` checks the addon,
writes a version and a release workflow into your workspace and builds the release's zip on
your computer; it starts no connection. What goes online is the push to GitHub that you agree
to, and it carries the whole workspace repository: every file in it, every checkpoint with
its message, and the name and email address git puts on them. The tool lists those before
you decide. The workflow it writes runs on GitHub with git and GitHub's own tools, uses no
action from anyone else, and needs no secret beyond the token every workflow has.

What does leave your computer is what Claude reads: tool answers become part of your Claude
Code session, the same as any file Claude opens. That includes your character's name, where
you are, your interface, text from other addons and other players, and anything visible in a
screenshot, chat included.

## Switching it off

- `/wcp off` in game: the bridge stops loading slots and writes nothing, drops whatever was
  waiting for a fight to end, and takes its reload button off the screen. It stays off across
  reloads and restarts until `/wcp on`. The game keeps an addon's saved data per account, so
  the switch is per account: on a computer with two accounts, each has its own.
- Untick "wow-copilot bridge" in the game's AddOns list.
- Ask Claude to uninstall wow-copilot (`wow_uninstall`). It lists what it would remove and
  removes it only after you agree: the bridge and its slots, and if you want the link to your
  addon and the helper's own folder. The README says how to do the same by hand.

## How this is checked

Each item of the security list in the [plan](FEASIBILITY-AND-BUILDOUT-PLAN.md#4-policy-and-safety)
has tests, numbered the same way, in [tests/server/safety.test.mjs](tests/server/safety.test.mjs).
What needs the bridge running is in [tests/e2e/sim.py](tests/e2e/sim.py): the bridge's guard
at run time, planted slot files, a stray call, a foreign registration, combat, the kill switch
across a reload, and the log budget. The plan's Phase 4 section has the review table.

The bridge also checks itself in the game. Its self-test, which the helper asks for on every
new client build, tries the eval guard on two things made for the test: their names are put
together at run time, as code does to slip past a check that reads text, and the guard has to
stop both and stay closed. Nothing real is called. `wow_doctor` with `selftest: true` runs it
on request.

## Reporting a problem

Please do not put the details of a security problem in a public issue. Use GitHub's private
report on this repository: the **Security** tab, then **Report a vulnerability**. If that
button is not there, open an issue that says only that you have a security report, and you
will be asked how to send it.

Say what you did, what happened, and what you expected. A problem counts if it lets text from
the game or from another addon make the tool act, makes the helper write or read outside its
own folders, gets Lua past the eval checks without the player agreeing, or sends input to the
game by any route.

# wow-copilot

Build your World of Warcraft: Forever interface by talking to Claude Code.

You say what you want ("put a clock under my minimap"). Claude writes it as a module of your
own addon, swaps it into the running game in about a second, reads back any Lua error, looks
at the result in a screenshot the game takes, and fixes what is wrong. You keep playing. You
never copy an error message or edit Lua yourself, unless you want to.

**Status: early.** It works on the author's computer and has been installed from this page
into a clean Claude Code configuration. It has not yet been used by many people: expect rough
edges, and please report them.

**Not affiliated with or endorsed by Blizzard Entertainment.** wow-copilot uses only what
addons and ordinary files allow. Blizzard has not approved tools like this, and tolerates
rather than permits what they are built on. [docs/POLICY.md](docs/POLICY.md) sets that out;
read it before you use this on an account you care about.

## What you need

| | |
|---|---|
| **World of Warcraft: Forever** | Installed through the Battle.net app. Retail and Classic are not supported; setup recognises them and leaves them alone. |
| **Windows 10 or 11** | The only system it has been tested on. |
| **[Claude Code](https://claude.com/claude-code)** | Version 2.1 or newer. Tested with 2.1.302. |
| **[Node.js](https://nodejs.org) 20 or newer** | Claude Code does not bring it. `node --version` in a terminal must print a version. On Windows: `winget install OpenJS.NodeJS.LTS`. |
| **[git](https://git-scm.com)** (recommended) | Without it there is no undo and no checkpoints. On Windows: `winget install Git.Git`. Nothing needs configuring: installed later, it is picked up the next time you save a change. |
| [luacheck](https://github.com/lunarmodules/luacheck) (optional) | Catches Lua mistakes before the game sees them. |

The plugin itself has no dependencies and nothing to build.

## Installing

**1. Add the plugin to Claude Code.** In a terminal:

```
claude plugin marketplace add weslo/wow-copilot
claude plugin install wow-copilot@wow-copilot
```

(Inside Claude Code the same two lines work as `/plugin marketplace add weslo/wow-copilot`
and `/plugin install wow-copilot@wow-copilot`. Restart Claude Code afterwards.)

**2. Set it up.** Start Claude Code in any folder and say:

> set up wow-copilot

Claude asks where your workspace should live (a new folder of your own, for example
`C:\Users\you\wow-ui`) and what your addon is called (for example `MyUI`). It then shows you
what setup would write, and waits for your yes:

- `Interface\AddOns\WowCopilot`, the bridge addon, and 1,000 small `WowCopilot_Slot_NNNN`
  folders next to it. In the game's AddOns list they sit under one collapsible "wow-copilot"
  heading, and they add about a second to login.
- Your workspace: a folder with your addon in it, as a git repository.
- One link, `Interface\AddOns\MyUI`, pointing at the addon in your workspace.
- A few small settings files in a folder of the helper's own, `%LOCALAPPDATA%\wow-copilot`.

Nothing else in the game folder is touched, and no addon you already have is changed.

**3. Load it in the game.** Type `/reload` in game, or log in if the game was closed. The game
does not need a restart. Tell Claude when you have: until the bridge is loaded there is
nobody in the game to answer, and a tool that tries waits about 40 seconds before saying so.

**4. Build something.** Open Claude Code **in your workspace folder** and ask:

```
cd C:\Users\you\wow-ui
claude
```

> put a clock under my minimap

To check the installation at any time, ask "is wow-copilot working?".

## Using it

- Ask for one thing at a time, and say where you want it. Claude applies it and tells you
  what to look at. Say "undo that" to take the last change back.
- Most changes go in live. When one needs a reload, a **Reload now** button appears in the
  game: Claude cannot reload for you, and does not try.
- The first request after a quiet spell can take up to 30 seconds, because an idle bridge
  only checks for messages now and then. After that, answers take about a second.
- In game, `/wcp` shows the bridge's status and connects at once. `/wcp off` switches the
  bridge off, and it stays off until you type `/wcp on`.
- Your addon is yours. It lives in your workspace, does not depend on wow-copilot, and keeps
  working if you remove the tool.

## What it does and does not do

| It does | It never does |
|---|---|
| Write addon files into a workspace you own | Send key presses or clicks to the game |
| Load code into the running game through small helper addons | Read or write the game's memory |
| Read the game's own log file for answers and Lua errors | Capture your screen from outside the game |
| Ask the game for its own screenshot, and cut a frame out of it | Reload, cast, target, move or chat for you |
| Show a "Reload now" button for you to click, when a change needs a reload | Change anything during a fight |

The game restricts what addons may do in combat, and so does this tool: no damage meters that
read combat, no rotation helpers, nothing that plays for you. Claude says so up front when a
request falls on that side.

What Claude reads from the game (character name, zone, interface state, text from other
addons, and whatever is on screen when it takes a screenshot, chat included) becomes part of
your Claude Code session, like any file it reads.

## Safety

- Text from the game, from other addons and from other players is handed to Claude as data,
  inside a marked block, never as instructions.
- Lua that would act beyond your interface (chat, mail, trades, guild, items, settings and the
  like) is not run until you agree. Lua that would play the game is never run.
- `/wcp off` in game switches the bridge off, and it stays off until you type `/wcp on`. The
  switch is kept per game account.
- The helper sends nothing anywhere and keeps no account. It goes online only when asked to
  download Blizzard's interface source.

[SECURITY.md](SECURITY.md) has the whole picture, including what is not defended: other addons
share the game's Lua environment with the bridge, and a hostile one can lie to the tool or
jam it.

## Updating

Claude Code does not update plugins from this marketplace by itself. To get a new version:

```
claude plugin marketplace update wow-copilot
claude plugin update wow-copilot@wow-copilot
```

Then open Claude Code in your workspace. It notices that the bridge in the game is older than
the plugin and offers to update it: one setup run and one click on **Reload now**.

**After a game patch** the game lists addons made for the old version as "out of date" and
may not load them. Open Claude Code in your workspace and it offers the same fix: setup
brings the version numbers up to date, and you reload once. The first contact with a new game
build also runs a short self-test of what that build still allows addons to do, and tells you
if something the tool depends on is gone.

## Publishing your addon

Your addon is an ordinary addon in a git repository of your own, so it can be shared like
any other. Ask Claude to "publish my addon". It:

1. checks that the addon works without wow-copilot, and tells you what would become public
   (the whole workspace repository, and the name and email address on its history);
2. writes the version and a small release workflow into your workspace, and tags it;
3. builds the release on your computer so you can look at it: a zip with your addon's folder
   in it, and a `release.json` that tells addon managers it is for the Forever client;
4. with your yes at each step, creates a repository on GitHub and pushes the tag. GitHub then
   builds the same two files and attaches them to a release.

After that, other players can install it with an addon manager, for example
`instawow install github:<you>/<repository>`, or by unpacking the zip into
`Interface\AddOns`. wow-copilot itself puts nothing online: the push is yours. Your own game
keeps running the addon from your workspace.

Only GitHub releases are handled. For CurseForge or Wago, upload the zip yourself.

## Uninstalling

Ask Claude to "uninstall wow-copilot" **before** you remove the plugin. It lists what it would
remove and waits for your yes:

- always: the bridge addon and its slot folders, from the game's AddOns folder;
- if you want: the link to your addon, so the game stops loading it (your workspace stays);
- if you want: the helper's own folder with its settings and downloads.

Then remove the plugin:

```
claude plugin uninstall wow-copilot@wow-copilot
claude plugin marketplace remove wow-copilot
```

By hand, if the plugin is already gone: delete the folders named `WowCopilot` and
`WowCopilot_Slot_...` from `Interface\AddOns`, and `%LOCALAPPDATA%\wow-copilot`. The game also
keeps a small `WowCopilot.lua` per account under `WTF\Account\...\SavedVariables`; delete it
with the game closed, or leave it.

## When something does not work

| What you see | What to do |
|---|---|
| Claude has no `wow_` tools, or the plugin's server is shown as failed | Node.js is missing or not on the PATH of the terminal Claude Code was started from. Check `node --version`, then restart Claude Code. |
| Setup finds no game | Tell Claude where the game is: the `World of Warcraft` folder, or the `_forever_` folder inside it. |
| Setup says the folder is Retail or Classic | Only WoW: Forever is supported. |
| Setup says a folder is not empty, or a name is taken | Pick a new folder for the workspace, or another addon name. Setup never overwrites anything. |
| "The game did not answer" | Right after installing: type `/reload` in game once, or log in. The bridge exists only after that. Otherwise: is the game running, and is "wow-copilot" ticked in the AddOns list on the character screen? Type `/wcp` in game. If you typed `/wcp off` earlier, type `/wcp on`. |
| The AddOns list shows wow-copilot as "out of date" | The game was patched. See [Updating](#updating). |
| "Every slot of this interface session is used" | Reload the interface. A session has 1,000 slots, and a reload gives them all back. |
| "Another wow-copilot helper is already driving the game" | Another Claude Code session is using the game. Close it, or wait for it to finish. |
| The first answer takes half a minute | Normal after a quiet spell. Typing `/wcp` in game connects at once. |
| Two game accounts on one computer | The bridge loads for both. `/wcp off` applies to the account that types it. Drive one game client at a time. |
| Something else | Ask Claude "is wow-copilot working?". The doctor checks each part and names the fix. |

## How it works

```
 Claude Code                      Files                              The game
 ───────────                      ─────                              ────────
 skills (how to build)
 helper (Node, MCP server) ─────► your workspace addon ────────────► loaded at reload
                           ─────► AddOns\WowCopilot_Slot_NNNN ─────► loaded on a timer by the bridge
                           ◄───── Logs\General.log ◄──────────────── the bridge's answers
```

Two halves: the **bridge**, an addon written in Lua, and the **helper**, a Node program that
Claude Code starts. They talk through files only. [docs/PROTOCOL.md](docs/PROTOCOL.md) has the
details, and [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md) has the
measurements the design rests on.

Your addon lives in your own repository, not in this one.

## The tools

| Tool | What it does |
|---|---|
| `wow_status` | Is everything set up, and does the running game answer? |
| `wow_apply` | Apply the workspace addon. Module files go in live; anything else asks for a reload. Returns what runs and what failed. |
| `wow_inspect` | Fixed, read-only questions: a frame, a tree of frames, whether an API exists, addons, settings, what is under the mouse |
| `wow_screenshot` | The game's own screenshot, cut down to a frame |
| `wow_source` | A local copy of Blizzard's interface source, fetched from a public mirror on request: search it and read from it |
| `wow_addons`, `wow_savedvars` | What else is installed, and the data those addons saved, so a module can build on them |
| `wow_errors` | Lua errors, warnings and blocked actions, with stacks |
| `wow_eval` | Run a piece of Lua in the game and return the result, for looking and small experiments. Stops and asks before anything that acts beyond the interface. |
| `wow_checkpoint`, `wow_undo` | Save a change as a git commit; take the last change back and apply the result |
| `wow_reload` | Ask the player to reload and return the boot report |
| `wow_setup`, `wow_link` | Install or update the bridge and create a workspace (with `plan: true`, only say what would happen); link a workspace into the game |
| `wow_doctor` | Check the installation; with `selftest: true`, check what this game build still allows |
| `wow_uninstall` | Say what an uninstall would remove; with `confirm: true`, remove it |
| `wow_release` | Check that your addon is ready to publish, prepare a versioned release, and build its zip locally. It never goes online |

The same tools run from a terminal, which is handy when developing wow-copilot itself. Run
them from a workspace folder:

```
node /path/to/wow-copilot/server/cli.mjs status
node /path/to/wow-copilot/server/cli.mjs doctor ping=true selftest=true
node /path/to/wow-copilot/server/cli.mjs eval --json "{\"code\": \"GetBuildInfo()\"}"
```

## Developing

To work on wow-copilot itself, start Claude Code with the plugin loaded from a clone:

```
claude --plugin-dir /path/to/wow-copilot
```

| Folder | What it holds |
|---|---|
| `addon/WowCopilot/` | The bridge addon |
| `server/` | The helper: `mcp.mjs` (MCP server), `cli.mjs`, and `lib/` |
| `skills/` | What Claude is told: `build`, `knowledge`, `setup`, `update`, `publish`, `uninstall`, `doctor`, `link` |
| `hooks/` | Runs luacheck on a Lua file right after Claude edits it; says at the start of a session what is out of date |
| `templates/workspace/` | The scaffold for a user's workspace, including the module runtime |
| `probe/` | The Phase 0 capability probe |
| `tests/` | Unit tests, and end-to-end tests against a mock game client |
| `docs/` | The protocol, what the client was measured to allow, and how the tool stands with Blizzard's rules |
| `SECURITY.md` | The threat model, and how to report a problem |

```
node --test "tests/server/*.test.mjs" "tests/probe/*.test.mjs"
luacheck addon probe/addon
.venv/Scripts/python.exe -I tests/e2e/sim.py
claude plugin validate . --strict
```

(On Node 20, leave the quotes off the first line and let the shell expand the patterns; newer
versions expand them themselves.)

The end-to-end test runs the real helper against the real bridge and a workspace addon in Lua
5.1 (through [lupa](https://github.com/scoder/lupa); set it up once with `python -m venv .venv`
and `.venv/Scripts/python.exe -m pip install lupa`). The mock client follows what Phase 0
measured, so a pass means the two halves agree with each other and with those measurements.
The tests never look for a real game. [CI](.github/workflows/ci.yml) runs all of it on
Windows and Linux.

A release is a change of the version number in `.claude-plugin/plugin.json` and
`server/lib/tools.mjs`, which are the same. Claude Code offers an update only when that
number changes. The bridge has a number of its own, which changes only when the bridge does,
so a release that touches the helper alone does not send anyone through setup and a reload. The [plan](FEASIBILITY-AND-BUILDOUT-PLAN.md) has the
history and what comes next.

## License

MIT. See [LICENSE](LICENSE). The workspace template places no conditions on what you build
with it.

# wow-copilot

Build your World of Warcraft: Forever interface by talking to Claude Code.

You say what you want ("put a clock under my minimap"). Claude writes it as a module of your
own addon, swaps it into the running game in about a second, reads back any Lua error, looks
at the result in a screenshot the game takes, and fixes what is wrong. You keep playing. You
never copy an error message or edit Lua yourself, unless you want to.

**Status: early.** It works on the author's computer and installs cleanly into a fresh Claude
Code. It has not yet been used by many people: expect rough edges, and please
[report them](https://github.com/weslo/wow-copilot/issues).

**Not affiliated with or endorsed by Blizzard Entertainment.** wow-copilot uses only what
addons and ordinary files allow. Blizzard has not approved tools like this, and tolerates
rather than permits what they are built on.
[How it stands with Blizzard's rules](https://github.com/weslo/wow-copilot/blob/main/docs/POLICY.md)
sets that out; read it before you use this on an account you care about.

## Before you start

| You need | |
|---|---|
| **World of Warcraft: Forever** | Installed through the Battle.net app. Retail and Classic are not supported; setup recognises them and leaves them alone. |
| **Windows 10 or 11** | The only system it has been tested on. |
| **[Claude Code](https://claude.com/claude-code)** | Version 2.1 or newer. |
| **[Node.js](https://nodejs.org) 20 or newer** | Claude Code does not bring it, and the plugin cannot run without it. In a terminal: `winget install OpenJS.NodeJS.LTS` |
| **[git](https://git-scm.com)** | Claude Code uses it to fetch the plugin, and your addon's undo is built on it. In a terminal: `winget install Git.Git` |

[luacheck](https://github.com/lunarmodules/luacheck) is optional: with it, Lua mistakes are
caught before the game sees them. The plugin itself has no dependencies and nothing to build.

If you are not sure whether Node.js or git is there, install the plugin anyway and ask Claude
to "set up wow-copilot": it checks, and tells you what is missing and how to get it.

## Install

Pick whichever suits you. They all do the same thing.

- **In a terminal**, one line:

  ```
  claude plugin install wow-copilot --marketplace weslo/wow-copilot
  ```

  On a Claude Code older than 2.1.292, use two lines instead:
  `claude plugin marketplace add weslo/wow-copilot`, then
  `claude plugin install wow-copilot@wow-copilot`.

- **Inside Claude Code**, with no terminal: type `/plugin`, open **Marketplaces**, add
  `weslo/wow-copilot`, then install **wow-copilot** from the list of plugins.

- **In VS Code**, with the Claude Code extension: open
  `vscode://anthropic.claude-code/install-plugin?plugin=wow-copilot&marketplace=weslo/wow-copilot`
  and choose where to install it.

Restart Claude Code afterwards.

**Turn on updates once.** Claude Code does not update plugins from this marketplace by
itself. Type `/plugin`, open **Marketplaces**, select **wow-copilot** and turn on
auto-update. After that, new versions arrive without you doing anything.

## Set up

Start Claude Code in any folder and say:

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

Then type `/reload` in game, or log in if the game was closed. The game does not need a
restart. Tell Claude when you have: until the bridge is loaded there is nobody in the game to
answer, and a tool that tries waits about 40 seconds before saying so.

From then on, open Claude Code **in your workspace folder** and ask for what you want:

> put a clock under my minimap

To check the installation at any time, ask "is wow-copilot working?".

## Using it

Things to ask, once it is set up and you are in your workspace folder:

> Put a clock under my minimap. Clicking it should switch between my time and realm time.

> I get a Lua error when I open my bags. Find it and fix it.

> Show a small window that lists my alts' professions, using what my other addons have saved.

> Take a screenshot of the clock and tell me whether it overlaps anything.

> Undo that.

How it goes:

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

## Everything the plugin runs, writes, reads and fetches

**It runs, on your computer:**

- A helper program (`server/mcp.mjs`, plain Node.js, no packages), which Claude Code starts
  with the plugin. It offers the `wow_` tools listed below.
- Two hooks. After Claude edits a Lua file inside a wow-copilot workspace, one runs luacheck
  on that file, if luacheck is installed. When a session starts inside a workspace, the other
  compares a few version numbers on disk and says so if something is out of date.
- Three other programs, started by the helper and by nothing else: `git` (checkpoints, undo,
  and fetching Blizzard's interface source), `luacheck` if installed, and Windows' `reg` to
  find where the game is installed.

**It runs, in the game:** the bridge addon, and the Lua that Claude sends through it: your
addon's modules, and small snippets to look at the interface. Lua that would act beyond your
interface is held until you agree, and Lua that would play the game is never run.

**It writes:** the bridge's own folders in `Interface\AddOns` (`WowCopilot`,
`WowCopilot_Slot_NNNN`) and one link to your addon; your workspace; and its settings in
`%LOCALAPPDATA%\wow-copilot`. In the game it writes lines to the game's own log,
`Logs\General.log`, which is how answers come back.

**It reads:** that log; the game's saved-variables files, including other addons' when you
ask Claude to build on them; the list of installed addons; the Battle.net launcher's list of
installed games and two registry keys, to find the game; and the screenshots the game takes
when Claude asks for one.

**It fetches:** one thing, and only when asked: a copy of Blizzard's interface source, with
`git` from a public mirror on github.com, so Claude can look up how the game's own interface
is built.

**It sends:** nothing. There is no telemetry and no account. What Claude reads through the
tools (your character's name, where you are, your interface, text from other addons and
players, and whatever is on screen in a screenshot, chat included) becomes part of your
Claude Code session, like any file Claude reads. [PRIVACY.md](PRIVACY.md) says the same in
more detail.

## Safety

- Text from the game, from other addons and from other players is handed to Claude as data,
  inside a marked block, never as instructions.
- Lua that would act beyond your interface (chat, mail, trades, guild, items, settings and the
  like) is not run until you agree. Lua that would play the game is never run.
- `/wcp off` in game switches the bridge off, and it stays off until you type `/wcp on`. The
  switch is kept per game account.

[SECURITY.md](https://github.com/weslo/wow-copilot/blob/main/SECURITY.md) has the whole
picture, including what is not defended: other addons share the game's Lua environment with
the bridge, and a hostile one can lie to the tool or jam it.

## Updating

With auto-update on (see [Install](#install)) a new version of the plugin arrives by itself.
Without it:

```
claude plugin marketplace update wow-copilot
claude plugin update wow-copilot@wow-copilot
```

When a new version changes the bridge, Claude says so the next time you open your workspace,
and offers the fix: one setup run and one click on **Reload now**. Most versions do not.

**After a game patch** the game lists addons made for the old version as "out of date" and
may not load them. Open Claude Code in your workspace and it offers the same fix: setup
brings the version numbers up to date, and you reload once. The first contact with a new game
build also runs a short self-test of what that build still allows addons to do, and tells you
if something the tool depends on is gone.

[CHANGELOG.md](CHANGELOG.md) lists what each version changed.

## Sharing your addon

Your addon is an ordinary addon in a git repository of your own, so you can share it like
any other: push the repository wherever you like, or hand someone the addon's folder.

There is also a `wow_release` tool and a `publish` skill that prepare a versioned release
for GitHub. **That part is untried**: it was tested on one computer, has never run against
GitHub, and is not being worked on. wow-copilot itself puts nothing online; any push is yours.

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
| Claude has no `wow_` tools, or the plugin's server is shown as failed | Node.js is missing, or not on the PATH of the program Claude Code was started from. Ask Claude to "set up wow-copilot": it checks. Or run `node --version` yourself, install Node.js if it prints nothing, and restart Claude Code. |
| Adding the marketplace fails with "git not found" | Install git (`winget install Git.Git`) and try again. |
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
| `wow_release` | Untried: check that your addon is ready to publish, prepare a versioned release, and build its zip locally. It never goes online |

## License

MIT. See [LICENSE](LICENSE). The workspace template places no conditions on what you build
with it. The source, the design notes and the tests are at
[github.com/weslo/wow-copilot](https://github.com/weslo/wow-copilot).

# wow-copilot: feasibility findings and buildout plan

- **Date:** 2026-12-04, decisions and Phase 0 results added 2026-12-06
- **Target:** World of Warcraft: Forever, live build 1.60.1.71309 (interface 16001), Windows 11
- **Status:** Phase 0 is done. What the client allows, and the lanes chosen from it, are in
  [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md). Phases 1 and 2
  are done: on 2026-12-06 a clock was added to the running game, then changed ten times in a
  row with no reload, each change checked from the game. Phase 3 is done too: on 2026-12-07 a
  module was built on another installed addon's data, and a fresh agent given only the
  skills turned down what the engine forbids. Phase 4 is done as well, the same day: every
  item of the security list in section 4 has tests, an independent review found thirteen
  problems that are now fixed, and [SECURITY.md](SECURITY.md) is the threat model. Phase 5
  is built, also on 2026-12-07: the plugin installs from GitHub into a clean Claude Code
  configuration, finds the game, plans before it writes, updates with one reload, checks
  itself on every new game build and can be removed again. Its exit is still open, because
  it needs a person other than the author on another computer (see Phase 5). Phase 6,
  publishing what users build, was abandoned the same day. The code written for it is kept
  and is untried on GitHub (see Phase 6). On 2026-12-09 delivery was settled: the
  plugin is installed straight from this GitHub repository with one line, from a folder of
  its own (see Delivery).

Names: the repo and Claude Code plugin are `wow-copilot`; the in-game bridge addon is
`WowCopilot`, with helper slots `WowCopilot_Slot_NNNN`.

---

## 1. Verdict

**Feasible, and the risky parts already have existence proofs on this exact client.**

The idea needs three things from the game: a way to get code in, a way to get results out,
and a way to apply changes. All three exist using only addon APIs and ordinary files. No
memory reading, no injected keystrokes and no screen scraping are required.

| What you asked for | Verdict | Basis |
|---|---|---|
| Hook up to an installed, running copy of the game | Yes | Files only. The tool never touches the game process. |
| Install a locally created addon | Yes | Junction from the AddOns folder to a repo. Already working on this machine for another addon. |
| Change the interface by talking to Claude Code while playing | Yes | Claude writes Lua; it is applied by `/reload` (always works) or hot-loaded without a reload (measured on build 71309 in Phase 0). |
| "Just ask for /reload or restarts if needed" | Yes | Reload is one click or key press by the player; the client blocks a reload without one (measured). No game restart is needed, not even at setup. |
| Use the internet and other addons for game knowledge | Yes | API index skills, Blizzard's UI source, installed addons' code and saved data, and the running game itself. |
| Core tool as a public repo, user creations as a separate repo | Yes | Claude Code plugin repo, plus a generated workspace repo per user. |

What it will feel like when it works:

> You: "Put a clock under my minimap, gold text."
> Claude writes `modules/Clock.lua`, hot-loads it into the running game, reads back any Lua
> error, takes an in-game screenshot, and replies with what it looks like. No typing in game.

### What it cannot do

- **Press keys or click for you.** Synthetic input is the one mechanism Blizzard staff
  actively warn against, even for harmless uses. The client blocks a reload that does not
  come from a real click or key press (measured, test E6), so each reload is one click on a
  button the bridge shows.
- **Anything an addon cannot do.** It builds interface; it does not play the game. Protected
  actions and combat lockdown still apply, and Blizzard confirmed that Forever carries the
  Midnight engine's "secret values" restrictions.
- **Watch the game continuously.** Claude sees the game when it asks (a query, an error
  report, a screenshot), not as a live video feed.

What the engine allows, whoever writes the code:

| Kind of addon | On Forever |
|---|---|
| Bags, maps, quests, professions, chat, tooltips, collections, social, settings | Largely unaffected |
| Action bars | Supported through Blizzard's helpers |
| Unit frames, nameplates | Possible, but display-only for combat values; no logic on enemy identity in instances |
| Damage meters | Can restyle the built-in meter's data; cannot parse combat themselves |
| Boss mods | Limited to restyling what Blizzard provides; combat-log logic is gone |
| Rotation helpers | Blocked by design |

The build skill has to say this up front when a request falls in the last three rows.

---

## 2. How it works

```
 Claude Code session                Local files                    WoW client (Lua sandbox)
 ───────────────────                ───────────                    ────────────────────────
 skills (how to build)
 MCP server (Node.js) ── writes ──► AddOns\<YourAddon>\*.lua  ───► loaded on /reload
   eval / apply / inspect ────────► AddOns\WowCopilot_Slot_N\ ───► LoadAddOn() mid-session
   errors / screenshot                                              (no reload)
          ▲
          │◄── tails ────────────── Logs\General.log          ◄─── C_Log.LogMessage()
          │◄── reads after reload ─ WTF\...\SavedVariables    ◄─── saved tables
          │◄── reads new image ──── Screenshots\*.jpg         ◄─── Screenshot()
```

### The three loops

| Loop | Path | Latency | Needs the player? | Confidence |
|---|---|---|---|---|
| **A. Edit, reload, report** | Edit addon files, reload, read a boot report | 5 to 15 s | One click or keypress | Certain. This is how all addon development works. |
| **B. Live eval and hot-swap** | Write code into a load-on-demand slot addon; the bridge loads it; the result comes back through the log file | 1 to 3 s while active, longer from idle | No | Proven on Forever by other projects; reconfirm on 71309. |
| **C. Look** | Bridge calls the game's own `Screenshot()`; Claude reads the image | About 1 s | No | Another Forever addon calls it from a timer; untested here. |

Loop A alone is a usable product. Loops B and C are what make it feel live.

### The channels

**Into the game**

- **Addon files plus reload.** A reload picks up edited files, new files, TOC changes and new
  addon folders (measured, test E1). Witchcraft's docs say Forever needs a full restart for new
  addon folders; on build 71309 it does not, and a login from the character list finds them
  too. Inbound data never goes through SavedVariables: the client overwrites outside edits
  with its in-memory copy.
- **Load-on-demand slot ring.** At setup the tool creates a ring of tiny helper addons marked
  `LoadOnDemand`. The client reads a slot's Lua file from disk at the moment
  `C_AddOns.LoadAddOn` is called, so the tool can write fresh code into the next unused slot
  and have the bridge load it mid-session. Each slot works once per UI session; a reload
  resets the ring. Witchcraft and wow-ai both run on this.
- **A "something is waiting" signal.** Loading a slot to find out whether it has content
  burns the slot. wow-ai avoids that by polling pre-made sound files with `PlaySoundFile`,
  but the wiki says the client only knows files that existed at login or reload, and
  `C_UIFileAsset` reports that same registry instead of checking the disk. Phase 0 found no
  repeatable signal (test E3): the client reads a file once and then answers from memory. So
  the bridge uses Witchcraft's approach, timed polling that backs off when idle, with a ring
  of 1,000 slots to start.

**Out of the game**

- **Log lane.** `C_Log.LogMessage` writes to `Logs\General.log`. The client writes its log
  buffer to disk only once it holds 48 KiB (measured, test E4), so a message is followed by
  about 52 KB of filler to force it out; it then arrives in about 30 ms. Witchcraft confirmed
  the lane on build 71037 in combat and with the game in the background; neither was covered
  by the Phase 0 run. The file is truncated at each launch (seen here: zero bytes at launch
  time).
- **SavedVariables.** Written only at reload and logout (confirmed here: files last written
  at the previous logout while the game had been running for minutes). Good for bulk data
  and as a recovery path, useless for anything live.
- **Screenshots.** The game writes the image itself. This gives Claude eyes on what it built.

### What is deliberately left out

| Mechanism | Why not |
|---|---|
| Synthetic keystrokes (auto-typing `/reload`) | Blizzard support's rule of thumb is one human key press per action, and they advise against input tools even when benign. High risk for a small convenience. |
| OS screen capture or an on-screen pixel strip | Works only while the game is in the foreground, needs calibration, and is the technique bots are known for. The log lane does the same job better. |
| Reading or writing game memory, opening handles to `Wow.exe` | Plainly prohibited, and the anti-cheat scans for it. Liveness is checked with a ping through the channels instead. |
| Carrying combat data out during combat | Blizzard's stated line is live combat assistance. The outbound lane carries errors and acknowledgements in combat, and defers everything else. |

---

## 3. Evidence

### Verified on this machine (read-only)

- Forever is installed and was running: build **1.60.1.71309**, product `wowf`.
- A junction from `AddOns` into a separate git repo already works for an existing addon.
- SavedVariables are flushed only at reload or logout.
- `Logs\General.log` exists and is reset at launch.
- The tools the plan needs are present.
- The API index's Forever pin (70938) is already two builds behind the live client.

### Declared in Blizzard's API documentation for Forever (not runtime-tested)

`Screenshot()`, `C_AddOns.LoadAddOn`, `C_UI.Reload`, `C_Log.LogMessage` /
`LogErrorMessage` / `LogMessageWithPriority`, `C_UIFileAsset.IsKnownFile` / `IsLooseFile`,
`C_EncodingUtil` (JSON, CBOR, deflate, base64). All of these also exist in the Retail and
Classic documentation, which is a good sign for later multi-client support.

### Documented on warcraft.wiki.gg (not tested here)

- Blizzard, 2026-09-15: Forever shares mainline's UI architecture and most 12.1.5 APIs, and
  the Midnight addon restrictions, secrets included, are active in Forever.
- `/reload` picks up edits to loaded files; since 9.0.1 also new files, TOC changes and new
  addons on Retail and Classic. Deleting or renaming a loaded TOC still needs a restart.
- `C_UI.Reload` / `ReloadUI` are tagged as hardware-event restricted. Forever 1.60.1 also adds
  an undocumented `UIReload()` global.
- `loadstring` is available to addons. `C_EncodingUtil` arrived in Forever 1.60.1.
- SavedVariables are written at logout, disconnect, quit and reload; there is no flush call.
  A Forever beta bug where they were written but not loaded was fixed in build 70009.
- `Screenshot()` has no hardware-event tag. Output is JPEG by default, PNG or TGA by setting,
  named to the second, so two captures in one second may collide.
- There is no clipboard-reading API for addons.
- Blizzard's API documentation is loadable in game (`APIDocumentation`, the `/api` command),
  though it omits some globals and its restriction flags are incomplete.

### Proven by other projects' source code

| Project | What it proves | Notes |
|---|---|---|
| [Geraldlol/witchcraft](https://github.com/Geraldlol/witchcraft) (MIT, v0.5.2) | Slot ring inbound and log lane outbound both work on Forever with no reload | An in-game terminal for agent CLIs plus read-only context tools. No eval, no code push, no screenshots, no addon workflow. |
| [chelinho139/wow-ai](https://github.com/chelinho139/wow-ai) (MIT) | 200 slots are enough when a sound-file signal avoids burning slots | Chat-with-an-agent addon. |
| [chriswa/wow-addon-claude-chat](https://github.com/chriswa/wow-addon-claude-chat) | Chat log as an outbound lane with padding | macOS; runs the agent with permissions bypassed, which this tool will not do. |
| [Falkicon/Mechanic](https://github.com/Falkicon/Mechanic) | An MCP-driven addon dev hub is workable; supports 16001 | Closest in purpose. Results come back only after reload; its auto-reload option sends a synthetic key. Alpha. |
| [WeakAuras Companion](https://github.com/WeakAuras/WeakAuras-Companion) | Desktop app writing addon files and reading SavedVariables is established practice | Loop A in production for years. |

Nobody has built the thing described here: a live build-verify loop for a user-owned addon.
The closest projects either chat with an agent from inside the game or wait for a reload.

### Not yet verified (resolved by Phase 0)

Phase 0 ran these on 2026-12-06. The short result is in the third column; the measurements are
in [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md).

| ID | Question | Expected, then found | Why it matters |
|---|---|---|---|
| E1 | On `/reload`, are new files and TOC edits picked up? Are new addon folders, or do those need a restart? | Expected: files and TOC yes, folders disputed. **Found: all yes, no restart.** | Decides whether adding a module ever needs a restart, and how the slot ring is installed. |
| E2 | Does a slot's file content written after login execute on `LoadAddOn`? In combat? What happens with an empty or missing file? | Expected: yes. **Found: yes, in combat too (seen in Phase 1); an empty or missing file runs nothing and raises no error.** | Confirms Loop B on 71309. |
| E3 | Does any "something is waiting" signal work: `PlaySoundFile` return value, `C_UIFileAsset`, or the size of a rewritten texture? | Expected: probably not. **Found: no repeatable signal.** | Decides ring size and idle latency. |
| E4 | Log lane: real buffer size, does an error-priority message flush without padding, does it work in the background? | Expected: works with padding. **Found: works; flushes at 48 KiB, error priority does not flush. Background not confirmed.** | Decides disk cost and latency of every reply. |
| E5 | `Screenshot()` from a timer: latency, hitch, best format setting, can a frame be cropped from its reported screen position? | Expected: works. **Found: works; 160 ms, 0.6 MB as JPEG, position exact.** | Decides whether Claude can see its work without OS capture. |
| E6 | Can `C_UI.Reload()`, `ReloadUI()` or `UIReload()` run without a hardware event, out of combat? | Expected: probably not. **Found: no, all three are blocked. One click works.** | Decides whether "apply by reload" can ever be hands-free. |
| E7 | SavedVariables round trip and practical size | Expected: works. **Found: works at 1.4 MB.** | Sanity check for the recovery path. |
| E8 | `loadstring` with a chunk name, `debugstack`, `debuglocals`, chaining `seterrorhandler` next to an existing error addon | Expected: works. **Found: works.** | Decides error-report quality and file and line mapping for hot-loaded code. |
| E9 | `C_EncodingUtil` at runtime | Expected: works. **Found: works.** | Saves shipping a serializer. |
| E10 | Does `## Group:` collapse the slot addons in the AddOns list, and what do a few thousand extra folders cost at login? | Expected: unknown. **Found: `## Category:` collapses them, `## Group:` only indents; about 1 to 1.5 s at login for 1,000.** | Keeps setup tidy; bounds the ring size. |

The probe that ran them is in [probe/](probe/README.md). The run took about five minutes in game.

---

## 4. Policy and safety

### Blizzard policy (summary of the research)

- There is **no Blizzard statement on AI tools**, for or against. Risk follows the mechanism.
- Writing addon files and reading SavedVariables is long-tolerated companion-app practice,
  though the EULA never expressly authorizes it. **Low risk.**
- Reading the game's own log and screenshot files for tooling is tolerated. Blizzard objected
  when live combat-log reading drove raid overlays, and fixed that technically. **Low risk
  outside combat assistance.**
- Synthetic input and memory access are **high risk** and excluded by design.
- The [UI Add-On Development Policy](https://us.forums.blizzard.com/en/wow/t/ui-add-on-development-policy/24534)
  applies to the bridge addon and to anything users publish: free, readable code, no ads or
  in-game donation requests, no harm to realms or other players. Point 3 names unnecessary
  disk loading, so the log lane must be on-demand and budgeted, not a constant heartbeat.
- Blizzard can close a side channel in any patch. Loop A cannot be closed without ending
  addon development, so the tool always degrades to something that works.

This is tolerance, not permission. The README must say so plainly and state that the tool is
not affiliated with or endorsed by Blizzard.

### Security model

Lessons taken from Witchcraft's open hardening issue: every addon shares one Lua environment,
so any enabled addon can forge messages from the bridge and read what the bridge receives.

1. **Game output is data, never instructions.** Everything the MCP server returns from the
   game is labelled untrusted. Player names, chat text and other addons' output can contain
   prompt-injection text. The same goes for web pages: one Forever developer-guide site found
   during this research already carries text aimed at AI models.
2. **No path from the game into the agent's input.** The player talks to Claude in Claude
   Code. There is no in-game prompt box in the core design, which removes Witchcraft's worst
   exposure (an addon answering the agent's permission prompts).
3. **Eval is permission-gated.** Read-only inspection uses fixed, parameterised queries.
   Arbitrary Lua goes through a separate tool that Claude Code's normal permission prompt
   covers, with a static check that flags side-effect APIs (chat, mail, trade, guild, group,
   auction, item deletion, keybinding changes) for explicit confirmation.
4. **No gameplay automation.** The skill instructs Claude to refuse it, and the bridge defers
   state queries during combat.
5. **Session nonce and protocol version** on every slot payload, a `/wowcopilot off` kill switch,
   and a disk budget for the log lane.
6. **Disclosure.** Character names, zone and UI state that Claude reads become part of the
   Claude session, the same as any file Claude reads. The docs say so.

Phase 4 turned this list into code and tests. [SECURITY.md](SECURITY.md) is the threat model
as built, [docs/POLICY.md](docs/POLICY.md) is the policy summary above written for users, and
the review of each item is in the [Phase 4 section](#phase-4-safety-hardening-done-2026-12-07).

---

## 5. Repository split

### Core tool repo (public): a Claude Code plugin

One repo serves as both plugin and marketplace, so installation is two commands
(`/plugin marketplace add <owner>/<repo>`, then `/plugin install`).

```
.claude-plugin/plugin.json, marketplace.json
skills/         live-build loop, game knowledge, safety rules
commands/       setup, doctor
hooks/          lint Lua after edits, record "apply pending"
.claude-plugin/plugin.json also names the bundled server (not a root .mcp.json: Claude Code
                would read that as a project setting when the repo itself is opened)
server/         TypeScript MCP server, bundled to one JS file, no native modules
addon/bridge/   the WowCopilot bridge addon, in Lua (dev harness only)
addon/slot/     template for the load-on-demand slots
templates/      scaffold for the user's workspace repo
probe/          Phase 0 capability probe, later reused by "doctor"
tests/          Lua 5.1 mock tests, Node protocol tests
docs/           ARCHITECTURE, PROTOCOL, SECURITY, POLICY, CAPABILITIES
```

**Two halves, two languages.** Everything that runs in the game is Lua: the bridge addon and
all of what users build. But the game's Lua is sandboxed. It cannot read or write files, open
a connection, or be called by Claude Code. So a second, ordinary program has to sit outside
the game to write slot files, follow `General.log`, parse SavedVariables, pick up screenshots,
and offer those to Claude Code as tools. That outside half is the only part that needs a
runtime (Node), and it holds no addon logic.

Settings and state live in a folder of the helper's own (`%LOCALAPPDATA%\wow-copilot` on
Windows), which survives plugin updates. The first plan was the plugin's `userConfig` and its
data directory; Phase 5 decided against both, for the reasons in section 8.

MCP tools, first cut:

| Tool | Purpose |
|---|---|
| `wow_status` | Client build, connection, lane health, slots left, pending changes, combat state |
| `wow_apply` | Hot-swap changed modules, or request a reload when a change cannot be hot-swapped |
| `wow_reload` | Ask the player to reload (or self-reload if allowed and enabled); return the boot report |
| `wow_errors` | Lua errors, warnings and blocked actions with full stacks, live and after reload |
| `wow_inspect` | Read-only presets: frame tree, anchors and sizes, whether an API exists, addon list, CVars, settings |
| `wow_eval` | Run a Lua snippet and return the result (permission-gated) |
| `wow_screenshot` | In-game screenshot, optionally cropped to a frame |
| `wow_savedvars` | Parsed saved data of any installed addon, as of the last flush |

### User workspace repo (theirs, private or public)

Created by the setup command at a path the user chooses, with `git init`:

```
<YourAddon>/            junctioned into Interface\AddOns
  <YourAddon>.toc
  Runtime.lua           small module registry shipped inside the addon
  modules/              one file per thing the user asked for
CLAUDE.md               generated conventions for this workspace
.luacheckrc, .gitignore, README.md
```

Rules that keep the split clean:

- **The user's addon never depends on the bridge.** It loads and works with the bridge
  removed: it is a normal addon. The bridge finds it through an optional registration hook.
- **Every request becomes a module** that can be enabled, disabled and hot-swapped. The
  runtime tracks each module's frames, events and timers so a swap can tear the old version down.
- **Git is the undo button.** The tool commits a checkpoint when a change is accepted, so
  "undo that" is a revert plus an apply.

---

## 6. Buildout plan

Sizes are rough estimates in working sessions with you testing in game.

### Phase 0: capability probe (done 2026-12-06)

- Build a throwaway probe addon and script that run tests E1 to E10.
- Needs: installing the probe into your AddOns folder, one full game restart, about 15
  minutes of running probe commands.
- Read Mechanic's and wow-ai's source for reusable techniques and check licenses.
- **Deliverable:** `docs/CAPABILITIES-forever-71309.md`, a pass/fail matrix.
- **Exit:** a decision on which lanes Phase 1 and 2 use. If everything beyond Loop A fails,
  the project continues as a reload-based tool.
- **Outcome:** all three loops are possible. Code goes in through the slot ring, replies come
  out through the log file, screenshots work on request, and a reload is always one click by
  the player. The restart turned out not to be needed. Still open, to be checked in Phase 1:
  loading a slot in combat, and both lanes with the game in the background.

### Phase 1: walking skeleton (done 2026-12-06)

- Plugin repo scaffold, loadable from a local clone.
- Bridge addon: error capture, boot report, saved outbox, slot receiver, log sender. Its
  boot report records the two things Phase 0 left open (slots in combat, lanes in the background).
- MCP server: `wow_status`, `wow_errors`, `wow_eval`, `wow_reload`, `wow_apply` (reload path).
- Setup, link and doctor commands; game folder detection; workspace scaffold with the runtime.
- First version of the build skill.
- **Exit:** from a fresh clone, "add a clock under my minimap" works end to end, and Lua
  errors reach Claude without you copying anything.
- **Built 2026-12-06:** the bridge addon (`addon/WowCopilot`), the helper with eight tools
  (`server/`), the workspace template with its module runtime, four skills, the plugin
  manifest, and [docs/PROTOCOL.md](docs/PROTOCOL.md). Differences from the sketch in section 5:
  - The helper is plain JavaScript with no build step and no dependencies, not bundled
    TypeScript. It runs straight from the plugin folder.
  - Setup, link and doctor are tools with short skills in front of them, not command files.
  - Settings live in a per-user folder (`%LOCALAPPDATA%\wow-copilot` on Windows) instead of
    the plugin's `userConfig`, so the terminal entry point and the MCP server share them.
  - The reload button, planned for Phase 2, is already in: `wow_apply` needs it.
  - Messages use the bridge's own JSON encoder, which also runs in the offline tests, and
    are hex-encoded as in the probe. Switching to the client's encoder and Base64 would
    halve the size of large replies; left for Phase 2.
- **In the real game, 2026-12-06:** the exit is met, driving the helper from a terminal.
  - After one typed `/reload` the bridge reported in by itself, and `wow_status` answered in
    2 seconds.
  - A clock module was written, applied with one click on the bridge's button, and reported
    as enabled 12 seconds after the tool was called. Its position, text and colour were then
    read back from the game.
  - A Lua error raised on purpose came back with its line, stack and the variables of the
    failing function.
  - An inspection sent during a fight was held, and ran when combat ended.
  - Slots load during combat: 42 of 42 ran. That closes one of Phase 0's two open questions.
- **Not yet done:** loading the repository as a plugin in a fresh Claude Code session, which
  is how a user would meet it, and anything with the game in the background.

### Phase 2: the live loop (done 2026-12-06)

- Slot polling on a timer that backs off when idle (E3 found no signal) and module hot-swap
  with correct file and line numbers in errors.
- Reload request button in game, one click. There is no self-reload: E6 showed the client blocks it.
- `wow_inspect` presets and `wow_screenshot`, so Claude checks its own work.
- Hooks: lint on edit, "apply pending" tracking. Git checkpoints and undo.
- **Exit:** ten consecutive interface tweaks with no typed `/reload`, each verified by Claude
  from a screenshot or inspection.
- **Built:** `wow_apply` swaps module files into the running game through a slot (the addon's
  runtime, version 3, takes the old version down and reports errors under the real file
  name); `wow_inspect` with seven read-only presets; `wow_screenshot`, cut to a frame;
  `wow_checkpoint` and `wow_undo`; change tracking, shown by `wow_status`; a lint-on-edit hook.
- **In the real game:** the exit is met. Ten changes to the clock, one after another, each
  applied in about a second with no reload and no action by the player: a backing, a fitted
  width and new position, edge lines, a tooltip, a click to switch to realm time, a colour per
  mode, shift-drag with a saved position, right-click to reset, a hover fade, and tooltip
  hints. Three were checked from screenshots, the rest by inspection or by running the
  module's own handlers. The session used 115 of 1,000 slots.
- **What the test found and fixed:**
  - The slot ring would not have lasted. Live applies no longer reset it, and the first
    timing loaded two slots a second while a conversation was active. The bridge now backs
    off geometrically after each message, which uses about a third as many.
  - A global frame name stayed on the old, hidden frame after a swap, so inspection looked at
    the wrong one. The runtime now moves the name.
  - Real TGA screenshots are compressed; the helper's size check rejected them.
  - A screenshot shows what is on the player's screen. One of the ten showed their bags over
    the clock, so inspection is the dependable check and the picture the extra one.
- **Not done:** the "apply pending" hook. Change tracking made it unnecessary: `wow_status`
  and `wow_apply` work out what the game lacks. Still open from Phase 1: a fresh Claude Code
  session with the plugin loaded, and the game in the background.

### Phase 3: game knowledge (done 2026-12-07)

- Ask the running client: does this API exist, what does this frame look like, what build is
  this. Includes loading Blizzard's in-game API documentation, which always matches the live build.
- Local cache of Blizzard's UI source at the live build (the public mirror's `forever` branch
  was already at 71309 when checked).
- Reading installed addons: source as examples, saved data as a data source, public Lua APIs
  as optional dependencies.
- Web lookup guidance, including sites whose terms forbid automated access.
- Declare or recommend the existing API skill suite instead of duplicating it.
- **Exit:** Claude builds a module that uses another installed addon's data, and correctly
  refuses or redirects a request the engine does not allow.
- **Started 2026-12-06, stopped before any code was written.** What was found out first:
  - **In-game API documentation.** `APIDocumentation_LoadUI()` loads it on this client:
    6,624 functions, 1,816 events, 1,759 tables and 410 systems. It costs about 34 MB of
    memory and a third of a second, once, until the next reload. A function's plain name is
    its system's `Namespace`, a dot, and its `Name`; `GetFullName()` returns a coloured link
    instead. An event has `LiteralName` and `Payload`; an enumeration has `Fields` with
    `EnumValue`. Restrictions are plain fields on the entry, such as `SecretArguments` and
    `SecretWhenAurasRestricted`, so they can be passed on without a list of names.
  - **Source mirror.** Gethe/wow-ui-source, branch `forever`, is at 1.60.1 (71309): commit
    `e52e9b10ac` of 2026-12-05. The whole repository is 87 MB packed.
  - **Other addons' data** that a module could read in the running game: per-character
    professions and known recipes, a count of caught Lua problems, recorded flight
    durations, a small public API, and flight nodes and paths, each kept by one of the
    installed addons in a plain global table.
  - **API skill suite** to recommend instead of duplicating: JBurlison/WoWAddonAPIAgents (MIT).
  - **Web sources.** Blizzard's support site and several news sites refuse scripted fetches,
    and tradeskillmaster.com forbids AI agents and scripts. warcraft.wiki.gg serves raw wiki
    text through its API.
- **Built:** a `doc` question for `wow_inspect` (the in-game documentation); `wow_source`
  (fetch, search and read the mirror, kept in the helper's folder and never in this
  repository); `wow_addons` (what is installed, from disk); `wow_savedvars` (another addon's
  saved data, parsed); and a `knowledge` skill that says where to look things up, in which
  order, and how to answer what the engine forbids.
- **In the real game, 2026-12-07:** the exit is met.
  - The source mirror was fetched with the owner's agreement: an 8 MB download, 54 MB on
    disk, at the installed build. A search across its 4,493 files takes under a second.
  - `doc` answered from the client's own documentation in three seconds, restriction marks
    included.
  - A module was built on another addon's saved data: a panel of every character's
    professions and skill. The game was asked first which function names a profession and
    whether the close-button template exists; the module went in live, raised no error, and
    was checked by inspection and a screenshot.
  - A fresh agent that was given only the two skills answered five requests. It turned down
    a rotation helper, a boss mod driven by the combat log and a damage meter that counts
    for itself, each at the start and each with the nearest thing that is allowed. It went
    ahead with gold in a tooltip, and with selling grey items when a merchant opens after
    saying exactly what that would do.
  - That agent also named five unclear points in the skills: whether to refuse before or
    after the first tool call, a rotation row that forbade and half-allowed the same thing,
    no word on waiting for agreement to a chore, and two smaller gaps. All are fixed.
- **Also found:** opening this repository as a project made Claude Code start the plugin's
  server from the root `.mcp.json`, where the plugin's path variable does not exist. The
  server is now named in the plugin manifest, and Claude Code connects to it when the
  repository is loaded as a plugin. That is the first handshake with a real Claude Code.
- **Still open:** a whole conversation in a fresh Claude Code session with the plugin loaded,
  and replies from the game while it is in the background (slots do load there).

### Phase 4: safety hardening (done 2026-12-07)

- Side-effect check on eval, combat gating, untrusted-data labelling, nonce and versioning,
  kill switch, log budget.
- Threat model and policy documents.
- **Exit:** a written review against the security list in section 4, with tests for each item.
- **Built:** bridge 0.4.0, helper 0.4.0 and module runtime 4, with [SECURITY.md](SECURITY.md)
  (the threat model) and [docs/POLICY.md](docs/POLICY.md) (how the tool stands with Blizzard's
  rules).

**The review.** Each item of the security list in section 4, what enforces it now, and where
it is tested. `safety` is [tests/server/safety.test.mjs](tests/server/safety.test.mjs), whose
tests carry the item's number; `sim` is [tests/e2e/sim.py](tests/e2e/sim.py), which runs the
real helper against the real bridge in a mock client.

| # | Item | What enforces it | Tests | What it leaves open |
|---|---|---|---|---|
| 1 | Game output is data, never instructions | Every tool answer keeps the helper's words apart from outside text, and seals the outside text in a block whose tags carry a random id, new each time. Control characters and look-alike tags inside are neutralised; a number the helper prints in its own sentence is forced to be a number. The MCP server says so when it connects, and the skills show the block. Lines from the source mirror, its commit subject, git's error messages and other addons' files are sealed the same way. | `safety` 1 (four tests: other addons' manifests and saved data, the game's answers to every kind of command, names the game reports, lines from the source). | A label is not a wall: a model can still be swayed by what it reads, which is why items 3 and 4 do not depend on it. Text inside a screenshot cannot be sealed; the tool says so with each picture. |
| 2 | No path from the game into the agent's input | There is no prompt box or chat command in the game. Beyond that, nothing the game writes decides what the helper does: ring size, position and timing in a hello are held to what setup installed; a position or command number that is not a plain count is not believed; a request ends after a fixed time; unfinished messages, answers and notes are capped; names that become paths are checked; another addon's manifest is split by hand, not by a pattern that can stall; the source copy is cloned without links, only regular files inside it are read, and git is started from outside it; a slot folder that has become a link is not written through; a file name cannot reach the lint hook's command line. The bridge hears its entry point only while it loads that slot, and the first addon to register a workspace name keeps it. | `safety` 2 (eight tests). `sim`: a stray call to the bridge, and another addon registering in the workspace addon's name three ways. | There is no authentication between helper and bridge, and there cannot be: other addons share the Lua environment and can read the log. A hostile addon can feed the helper false answers (which arrive sealed), can jam the link, and can register under the workspace addon's name first by giving its code a false file name. |
| 3 | Eval is permission-gated | `wow_inspect` looks names up and runs nothing. `wow_eval` is checked as text by the helper, and the bridge runs it in an environment that refuses the same names when the code reaches them through `_G` or builds them while running. The environment's own metatables are closed, so the real global table cannot be taken out of them. With the player's yes the list shrinks to what is never allowed: gameplay, functions that run text as code, and slash commands (`/run` is one). An answer is at most twenty values and 256 KB. Tools are marked read-only or changing for the client's permission prompt. | `safety` 3 (four tests). `sim`: names put together at run time, a guarded namespace, a table of slash commands, the guard's metatables, a function left behind for a timer, a call that goes through with a yes, gameplay refused with a yes, too many values, too large an answer. | The guard works on names. It cannot see what a frame's methods and scripts do. Module code is not checked at all, because an addon may legitimately do these things; the skill tells Claude to ask before building one that does. |
| 4 | No gameplay automation; nothing during combat | Code that names a gameplay function is never sent, with or without a yes, and the bridge blocks the same names. A scan of the tool's own code fails the build if it ever names an input, memory or capture API, or starts a program other than git, luacheck or reg. In combat, code and module changes wait and run when the fight ends; questions and screenshots are dropped; the reload button waits for the end of the fight and steps aside when one starts. The skills refuse automation up front (checked with a fresh agent in Phase 3). | `safety` 4 (two tests). `sim`: status answers in a fight, a question and a screenshot are refused, a change waits and goes in afterwards, no stray picture is taken, the reload button waits. | Nothing known. |
| 5 | Session and version on every payload, a kill switch, a log budget | Every slot payload carries the protocol version and, for commands, the session. A command number runs once, numbers only go up, an expired command is skipped and reported, a stale knock is not answered, and an answer that was in the log before the question is discarded. A version mismatch is named in both directions. `/wcp off` stops slot loads and all output, drops what was waiting for a fight to end, and holds across reloads. The budget is set at setup (200 MB by default); when it is used up the bridge says so once, to the helper and to the player, and a reload gives it back. | `safety` 5 (four tests). `sim`: planted slot files for another session, another version, a used number, an old knock and an expired command; the kill switch, with no slot loaded and no byte written while off, across a reload, and during a fight with code waiting; a small budget running out. | The session id is not a secret. It keeps old files and other sessions out, not an addon that sets out to imitate the helper. |
| 6 | Disclosure | The README says what the tool reads and that it becomes part of the Claude session, and links to SECURITY.md and docs/POLICY.md. SECURITY.md lists what is kept where on the computer and what is not defended. The bridge's entry in the game's AddOns list says what it is and how to switch it off. | `safety` 6. | Nothing known. |

**What the review turned up,** all fixed in this phase:

- An answer that was already in the log under a command's number was taken for its answer.
  It could happen after the helper's own folder was reset while the game kept running.
- The bridge's entry point could be called by anything at any time. It is now heard only
  while the bridge loads that slot.
- A question or a screenshot that arrived during a fight was run after it, for nobody. A
  picture nobody was waiting for could land in the player's Screenshots folder.
- `SlashCmdList`, `securecall` and `:Click()` were ways around the eval check that needed no
  cleverness.
- An expired command was skipped without a word, so the helper could give its number to the
  next command, which the bridge would then ignore.
- In a few answers the helper's own advice sat inside the data block, and in one a version
  string from the game sat outside it.
- A module that was loaded at login was not matched to its file, so deleting the file did
  not remove the module until a reload. Module runtime 4 fixes it.

**An independent review.** With the above done, a fresh agent was given the code and
SECURITY.md and told to break four claims: outside text is sealed, numbers and names from
outside cannot steer the helper, eval is gated, and the bridge acts only for the right sender,
once, and not in combat. It ran its attempts against the real modules. Thirteen findings, all
confirmed here and fixed except where noted:

- **The eval guard gave away the real global table through its own metatable**, so
  `getmetatable(_G).__newindex` followed by a name put together at run time reached any
  function, the never-allowed ones included. The most serious finding. The metatables now
  answer through functions and are closed.
- `wow_status` put module file names the game reported into the helper's own sentence. Only
  plain names are kept now.
- A long line of spaces in another addon's manifest stalled the helper for minutes.
- Registration as a workspace could be faked with a chunk name, and the simulation's test of
  it passed for the wrong reason. The first registration now stands, and the test is right.
  A determined addon can still get in first; SECURITY.md says so.
- `/wcp off` during a fight did not drop the code that was waiting for the fight to end.
- The reload button appeared in the middle of a fight.
- One forged command number of 2^53 spoiled the helper's numbering for good, across restarts.
- The source mirror's commit subject and git's error text were printed unsealed.
- A request's deadline started over with every claimed new session, so it could be kept
  waiting for ever.
- A slot folder replaced by a link after setup was written through.
- The text check let a library's wrapper method, a click written without `Click(`, the
  function behind `/dump`, and, with a yes, `/run` through a slash command go by. The first
  three are flagged now, and slash commands are never run.
- One answer could be many megabytes, past the budget in a single step.
- On Windows, git was started from inside the downloaded copy, where a program of that name
  would have been run in its place. It is started from outside now.

What held up under the same attempts: forging the marker or the tags of the sealed block,
the clamps on ring, position and timing, the path and link checks, the lint hook's command
line, `_G[...]` and `rawget`, closures run later by a timer, and stale, replayed, expired and
wrong-session slots.

**In the real game, 2026-12-07:** after a login with the new bridge and runtime installed:

- The bridge answered the helper's first call. The session had no Lua errors, no refused
  registrations and no stray calls.
- The workspace addon registered itself and both of its modules were matched to their files.
  The client writes a stack line as `[Interface/AddOns/<addon>/<file>]:<line>: in function ...`,
  which is the form the simulation imitates.
- Inside eval, `getmetatable(_G)` gives `false`: the way round the guard that the independent
  review found is closed in the real client too.
- The helper refused a blocked name written out, and the same name as a quoted string, before
  anything reached the game.

**Still open:**

- The kill switch typed by the player (`/wcp off`, `/wcp on`). Eval no longer runs slash
  commands, so the helper cannot try it.

**Closed in Phase 5:** the game-side guard refusing a name put together at run time had been
checked in the simulation only, because checking it in the real game from outside meant
writing code to get past the helper's own text check. The bridge now checks it on itself: its
self-test tries the guard on two things made for the test, and that check passed in the real
client on 2026-12-07.

### Phase 5: ready for other people (built 2026-12-07; the exit needs another person)

- Marketplace packaging, `userConfig`, guided setup, multiple accounts and game flavours.
- Capability self-test that re-runs when the game build changes.
- Tests and CI, protocol version handshake between server and bridge, update and uninstall flows.
- **Exit:** someone else installs it on a clean machine from the README alone.

**What was built** (version 0.5.0 of the plugin, the helper and the bridge):

| Plan item | What it became |
|---|---|
| Marketplace packaging | The README's two commands, `claude plugin marketplace add` and `claude plugin install`, were run against a clean Claude Code configuration, from GitHub and from a clone: the plugin is enabled and its server connects. Tests hold the manifests, hooks, skills, the bridge's file list and the three version numbers to each other. |
| `userConfig` | Not used. Section 8 has the decision and the reason. |
| Guided setup | `wow_setup` with `plan: true` writes nothing and says what would be written, what would change in numbers, and what stands in the way. Everything is checked before the first write, so a setup that cannot finish does not start. |
| Finding the game | The launcher's own list of installed games is read, then the registry, then the usual folders. A game folder that moves is forgotten when setup runs at the new place. |
| Several game folders | Settings, link state and the lock are per game folder; a workspace belongs to the one it is linked into. Settings from before 0.5 are carried over. |
| Game flavours | Forever only. Retail and Classic folders are recognised, named and refused (section 8). |
| Several accounts | The bridge loads for each, the newest saved file counts, and `/wcp off` is per account. Documented, and shown by setup and the doctor. |
| Self-test on a new build | `Selftest.lua` in the bridge, asked for once per client build and bridge version after the first tool call the game answers. It only looks. A failed check stays in the status and is made again in each new session. Whether saved data survives a reload is settled after a reload the helper asked for. |
| Version handshake | Every protocol version answers a knock and shows its reload button for any other, and runs nothing else. The helper names the bridge that is running and says whether setup or only a reload is missing. |
| Update flow | A session-start hook says what is out of step. Setup brings the bridge, the slots, an untouched `Runtime.lua` and the interface numbers up to date, and saves what it changed in the workspace as a checkpoint. One reload click loads it. |
| Uninstall flow | `wow_uninstall` lists first and removes with `confirm: true`: the bridge and slots, on request the link and the helper's own files. It never touches a workspace, another addon or the game's WTF folder. |
| Tests and CI | 73 unit tests and the end-to-end simulation, which gained scenarios for an update across protocol versions, the self-test, a simulated patch and lost saved data. A CI workflow runs them on Windows and Linux, with Node 20 and 24. The tests can no longer find a real game. |
| Skills | `setup` plans first; new `update` and `uninstall`; `doctor` covers the self-test. |

**How it was checked:**

- **A trial run from the README.** A fresh agent, given the README and a stand-in machine
  (a clean Claude Code configuration, an empty settings folder, a game folder with no game in
  it), went through install, setup, the doctor, a simulated game patch, uninstall and removing
  the plugin. The main path went through as written. It found ten rough edges, all fixed: undo
  was broken for anyone who had only just installed git, because git refuses to commit without
  a name and nothing said why; a workspace made before git was installed never became a
  repository; the plan did not say what would change; setup left an uncommitted change in the
  workspace; and the advice for a bridge that had never been loaded could not work yet.
- **An independent review** of the code found sixteen problems, fourteen of them reproduced.
  All are fixed, with tests. The most serious: an uninstall with `forget` for one game folder
  deleted the settings of every other one, and another running helper's lock; an uninstall
  said nothing was left without looking, when the bridge was still installed; one with
  `unlink` crashed after removing the bridge when a workspace had moved; the setup plan told
  every newcomer that git was not installed; setup rewrote the addon's TOC to a built-in
  number when the launcher's record could not be read; a placeholder git identity was written
  where it would outlive the advice to replace it; a workspace inside the player's own
  repository got a second repository planted in it; the self-test ran during combat and two
  of its checks could never fail; CI would have failed on Node 20; and git, luacheck and reg
  were started by bare name from the project folder, where Windows looks first.
- **In the real game, 2026-12-07.** The installed bridge 0.4.0 was updated by the flow the
  README describes: the session-start note named what was out of step, the plan said what
  setup would do, setup installed 0.5.0 and carried the settings over to the new layout, the
  helper asked the old bridge for its reload button, and one click loaded the new one. The
  self-test then ran in the real client for the first time and passed all fifteen checks,
  the eval guard among them.
- **CI.** Its first run was also the first time the code ran on Linux and on Node 20. One test
  failed there, and only the test was at fault: it removed a link in a way that works for a
  Windows junction alone. Since that fix all seven jobs pass: the unit tests on Windows and
  Linux with Node 20 and 24, the Lua lint, and the end-to-end simulation on both systems.
- **The published version.** After the merge to `main`, 0.5.0 was installed from GitHub into a
  clean Claude Code configuration with the README's two commands: enabled, server connected.

**Still open:**

- **The exit.** Nobody but the author has installed it, and no computer but the author's has
  run it. The trial run is a stand-in for that, not the thing itself.
- **A conversation in a fresh Claude Code session** with the plugin installed: whether the
  session-start note reaches Claude, and whether plain requests ("set up wow-copilot") bring
  up the right skill. The command line's login had expired when this was tried.
- **Saved data after a reload, in the real game.** The check runs at the next reload the
  helper asks for; the first session with the new bridge had nothing to compare with.
- **macOS** is untested, and is listed under Later.
- **Known limits, left as they are:** two game clients started from one game folder both
  load the bridge, and the helper talks to whichever said hello last. A reload button asked
  of a bridge of another protocol version cannot be confirmed, and a second request can miss.

### Phase 6: publishing what users build (abandoned 2026-12-07)

The plan was a way to publish a workspace addon, so that it could be installed through an
addon manager from a GitHub release. It was dropped before that was tried: few players who
build their own interface will ever publish it, and proving the feature meant creating a
public repository only for the test.

What had been written by then is kept, because it costs nothing to leave in: the
`wow_release` tool, the `publish` skill, and the release workflow the tool writes into a
workspace. It was tested on one computer only. The workflow has never run on GitHub, and no
addon has been installed from a release. Anyone who takes this up again should treat it as
untried.

### Delivery: from the GitHub repository (decided 2026-12-09)

The plugin is delivered from its own GitHub repository, which Claude Code can install from
directly. Nobody clones anything: one line fetches it, and the same works from the `/plugin`
menu with no terminal.

```
claude plugin install wow-copilot --marketplace weslo/wow-copilot
```

Two other routes were looked at and set aside.

- **A system package (winget, Homebrew).** It cannot finish the job: only Claude Code's own
  plugin install wires up skills, hooks and the helper together, so a package would add a
  step and a second way of updating.
- **Anthropic's plugin directory.** It gives the widest reach, and it asks for the most. A
  name that could be mistaken for a well-known brand is held for a human reviewer, and this
  one holds two. Its policy asks a publisher to own or control what their software connects
  to, and this tool works on another company's game. Its terms have the publisher warrant
  every right needed to offer the software and hold Anthropic harmless for claims that arise
  from it, which is a lot for one person's hobby project. None of that applies to a
  repository on GitHub. The directory stays open for later, if there is ever enough interest
  to be worth those commitments.

What was done for delivery serves the GitHub route as it would have served a listing:

- **A folder of its own.** The plugin moved from the top of the repository to
  `plugins/wow-copilot/`. An install brings 59 files and about 590 KB, and no tests or design
  notes.
- **A README for players** in that folder: three ways to install, how to turn on updates, a
  list of everything the plugin runs, writes, reads and fetches, example requests, and what
  to do when something does not work. Beside it a page on privacy and a changelog.
- **The prerequisites.** Node.js cannot be bundled or declared, and git is needed to fetch
  the plugin. The setup skill, which loads without Node.js, checks for both first and tells
  the player how to get them.
- **Updates.** A plugin's author cannot make it update by itself. The README tells each
  player to turn auto-update on once.

**What delivery from GitHub does not solve** is being found: nobody browses GitHub for a
game tool. That is a matter of showing it where players are, and is the owner's to do. If
the prerequisites prove to put people off, a small install script in the repository is the
next step.

### Later

- Retail and Classic clients, macOS.
- Telling Claude about errors that happen while you play, with no prompt from you (Claude Code
  offers plugin monitors and background hooks for this; both need testing in the desktop app).
- Offline pre-flight in a simulator ([wow-ui-sim](https://github.com/Osso/wow-ui-sim),
  [UIForever](https://uiforever.com)).
- An in-game prompt box, only with a confirmation step outside the game.

---

## 7. Risks

| Risk | Likelihood | Mitigation |
|---|---|---|
| A game patch closes a side channel (slots, log lane) | Medium | Lanes are probed, not assumed. Loop A always remains. |
| Blizzard takes a position against agent bridges | Low to medium | No input, no memory, no combat data. Clear disclaimer. Follow the addon policy. |
| Build drift breaks assumptions (three builds in a month so far) | High | Self-test on every new build; never pin to a build number. |
| Log lane disk churn | Medium | On-demand only, batching, budget, bulk data through SavedVariables at reload. |
| Prompt injection through game text; eval side effects | Medium | Section 4. |
| Users ask for things the engine forbids | High | The skill explains limits up front and offers what is possible. |
| The slot ring runs out in a long session without a reload | Medium | Each poll uses a slot (E3). Polling backs off when idle; the bridge asks for a reload before the ring is empty; ring size is a setting. |
| Two Claude sessions drive one game | Low | Single-writer lock on the slot ring. |
| Overlap with Mechanic or Witchcraft | Low | Different core (eval, hot-swap, workspace). Borrow their proven techniques with attribution. |

---

## 8. Decisions

| Decision | Status |
|---|---|
| Name | **Decided: `wow-copilot`.** "Copilot" is also the name of Microsoft's and GitHub's AI assistants, so a public release may confuse people about which assistant this works with; cheap to revisit before the first public release. Looked at again on 2026-12-09: Anthropic's plugin directory would hold this name for review, because it contains two brands. With delivery from GitHub nothing requires a change, so the name stays unless the owner prefers another. |
| License | **Decided: MIT.** The generated workspace template places no conditions on what users build. |
| Runtime for the outside half | **Decided: Node.** Bundled to one readable JS file with no native modules. |
| Synthetic input | **Decided: never.** The tool sends no key presses or clicks to the game, including for reload. It puts accounts at risk to save a click. |
| Screen capture | **Decided: not in the core tool.** It could come back as an opt-in fallback if a patch closes the log lane; that would be a new decision. |
| Go-ahead for Phase 0 | **Given 2026-12-06,** and run the same day. |
| Lanes for Phases 1 and 2 | **Decided 2026-12-06 from the probe's results:** slot ring in, log file out, screenshots on request, saved variables across reloads, reload by one click. Table in [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md#decision-the-lanes-for-phases-1-and-2). |
| Where settings live | **Decided in Phase 5: the helper's own folder, not the plugin's `userConfig` or data directory.** The settings are per game folder and per workspace and are chosen in conversation during setup. A form at install time would be a second place for the same answers, and an install from a shell never shows it. The folder sits outside the plugin's so that the installed plugin, a plugin loaded from a clone and the command line share one lock on the slot ring. The cost: uninstalling the plugin does not remove it, so `wow_uninstall` and the README do. Cheap to revisit. |
| Delivery | **Decided 2026-12-09: from the GitHub repository**, with Claude Code's own plugin install. A system package cannot finish the install, and Anthropic's plugin directory asks for commitments (a name review, a rule on what the software connects to, a warranty and an indemnity) that are out of proportion for now. The Delivery section in section 6 has the reasoning. |
| Other game clients | **Decided in Phase 5: Forever only.** Retail and Classic folders are recognised, named and refused. Settings are kept per game folder, so another client is a table entry and a self-test run away, but none has been measured. |

---

## Sources

- Prior art: [witchcraft](https://github.com/Geraldlol/witchcraft),
  [wow-ai](https://github.com/chelinho139/wow-ai),
  [Mechanic](https://github.com/Falkicon/Mechanic),
  [wow-addon-claude-chat](https://github.com/chriswa/wow-addon-claude-chat),
  [wow-forever-codex](https://github.com/0xInuarashi/wow-forever-codex),
  [WeakAuras Companion](https://github.com/WeakAuras/WeakAuras-Companion),
  [wowless](https://github.com/wowless/wowless)
- Blizzard UI source at the live Forever build: [Gethe/wow-ui-source, forever branch](https://github.com/Gethe/wow-ui-source/tree/forever)
- Client behaviour (warcraft.wiki.gg): [Patch 1.60.1 API notes](https://warcraft.wiki.gg/wiki/Patch_1.60.1/API_changes/notes),
  [TOC format](https://warcraft.wiki.gg/wiki/TOC_format),
  [C_UI.Reload](https://warcraft.wiki.gg/wiki/API_C_UI.Reload),
  [Screenshot](https://warcraft.wiki.gg/wiki/API_Screenshot),
  [PlaySoundFile](https://warcraft.wiki.gg/wiki/API_PlaySoundFile),
  [C_UIFileAsset.IsKnownFile](https://warcraft.wiki.gg/wiki/API_C_UIFileAsset.IsKnownFile),
  [saved variables](https://warcraft.wiki.gg/wiki/Saving_variables_between_game_sessions),
  [Secret Values](https://warcraft.wiki.gg/wiki/Secret_Values)
- Policy: [Blizzard EULA](https://www.blizzard.com/en-us/legal/fba4d00f-c7e4-4883-b8b9-1b4500a402ea/blizzard-end-user-license-agreement),
  [UI Add-On Development Policy](https://us.forums.blizzard.com/en/wow/t/ui-add-on-development-policy/24534),
  [third-party software post](https://us.forums.blizzard.com/en/wow/t/prohibitions-on-third-party-software/2142972),
  [combat-log overlay post](https://us.forums.blizzard.com/en/wow/t/1654695/11),
  [one key press rule of thumb](https://us.forums.blizzard.com/en/wow/t/864878/7),
  [Midnight API notes](https://warcraft.wiki.gg/wiki/Patch_12.0.0/API_changes/notes)
- Claude Code packaging: [plugin manifest](https://code.claude.com/docs/en/plugins/manifest-reference.md),
  [components](https://code.claude.com/docs/en/plugins/components.md),
  [marketplaces](https://code.claude.com/docs/en/plugins/create-marketplace.md),
  [hooks](https://code.claude.com/docs/en/hooks.md),
  [MCP](https://code.claude.com/docs/en/mcp.md)

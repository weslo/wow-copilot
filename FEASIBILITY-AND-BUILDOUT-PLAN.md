# wow-copilot: feasibility findings and buildout plan

- **Date:** 2026-12-04, decisions and Phase 0 results added 2026-12-06
- **Target:** World of Warcraft: Forever, live build 1.60.1.71309 (interface 16001), Windows 11
- **Status:** Phase 0 is done. What the client allows, and the lanes chosen from it, are in
  [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md). Phases 1 and 2
  are done: on 2026-12-06 a clock was added to the running game, then changed ten times in a
  row with no reload, each change checked from the game. Phase 3 is done too: on 2026-12-07 a
  module was built on another installed addon's data, and a fresh agent given only the
  skills turned down what the engine forbids. Next is Phase 4.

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

---

## 5. Repository split

### Core tool repo (public): a Claude Code plugin

One repo serves as both plugin and marketplace, so installation is two commands
(`/plugin marketplace add <owner>/<repo>`, then `/plugin install`).

```
.claude-plugin/plugin.json, marketplace.json
skills/         live-build loop, game knowledge, safety rules
commands/       setup, doctor, publish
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

Per-user settings (game folder, workspace path, reload preference) use the plugin's
`userConfig`; state lives in the plugin data directory, which survives updates.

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
.pkgmeta, .github/workflows/   added when the user decides to publish
```

Rules that keep the split clean:

- **The user's addon never depends on the bridge.** It loads and works with the bridge
  removed, so it can be published as a normal addon. The bridge finds it through an optional
  registration hook.
- **Every request becomes a module** that can be enabled, disabled and hot-swapped. The
  runtime tracks each module's frames, events and timers so a swap can tear the old version down.
- **Git is the undo button.** The tool commits a checkpoint when a change is accepted, so
  "undo that" is a revert plus an apply. Publishing to GitHub is an explicit command.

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

### Phase 4: safety hardening (2 sessions; principles applied from Phase 1)

- Side-effect check on eval, combat gating, untrusted-data labelling, nonce and versioning,
  kill switch, log budget.
- Threat model and policy documents.
- **Exit:** a written review against the security list in section 4, with tests for each item.

### Phase 5: ready for other people (3 to 4 sessions)

- Marketplace packaging, `userConfig`, guided setup, multiple accounts and game flavours.
- Capability self-test that re-runs when the game build changes.
- Tests and CI, protocol version handshake between server and bridge, update and uninstall flows.
- **Exit:** someone else installs it on a clean machine from the README alone.

### Phase 6: publishing what users build (1 to 2 sessions)

- Packager workflow, release metadata addon managers understand, a check that the addon loads
  without the bridge, GitHub repo creation.
- **Exit:** a workspace addon installs through an addon manager from its GitHub release.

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
| Name | **Decided: `wow-copilot`.** "Copilot" is also the name of Microsoft's and GitHub's AI assistants, so a public release may confuse people about which assistant this works with; cheap to revisit before the first public release. |
| License | **Decided: MIT.** The generated workspace template places no conditions on what users build. |
| Runtime for the outside half | **Decided: Node.** Bundled to one readable JS file with no native modules. |
| Synthetic input | **Decided: never.** The tool sends no key presses or clicks to the game, including for reload. It puts accounts at risk to save a click. |
| Screen capture | **Decided: not in the core tool.** It could come back as an opt-in fallback if a patch closes the log lane; that would be a new decision. |
| Go-ahead for Phase 0 | **Given 2026-12-06,** and run the same day. |
| Lanes for Phases 1 and 2 | **Decided 2026-12-06 from the probe's results:** slot ring in, log file out, screenshots on request, saved variables across reloads, reload by one click. Table in [docs/CAPABILITIES-forever-71309.md](docs/CAPABILITIES-forever-71309.md#decision-the-lanes-for-phases-1-and-2). |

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

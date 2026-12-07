# wow-copilot and Blizzard's rules

**wow-copilot is not affiliated with, endorsed by or approved by Blizzard Entertainment.**
World of Warcraft is Blizzard's. This page is a reading of public rules by the people who
built the tool. It is not legal advice, and it is not a promise about what Blizzard will do.

Researched 2026-12-04. Rules change; read the sources below before relying on a line here.

## The short version

- Blizzard has said nothing about AI tools for building addons, for or against. What matters
  is how a tool touches the game.
- wow-copilot touches the game the way addon developers and companion apps have for years: it
  writes addon files, and it reads files the game itself wrote. That has long been tolerated.
  It has never been expressly permitted.
- It does not do the things Blizzard has acted against: sending input to the game, reading or
  changing the game's memory, or feeding live combat information to the player from outside.
- **Tolerated is not the same as allowed.** You use this at your own risk, as you do every
  addon manager and companion app.

## Where the rules are

| Source | What it covers |
|---|---|
| [Blizzard End User License Agreement](https://www.blizzard.com/en-us/legal/fba4d00f-c7e4-4883-b8b9-1b4500a402ea/blizzard-end-user-license-agreement), section 1.C | Cheats, bots (software that automates control of the game), hacks, other unauthorized software that changes or eases play, and "data mining": unauthorized software that reads what the game generates or stores, with an exception for the user interfaces Blizzard chooses to allow. |
| [UI Add-On Development Policy](https://us.forums.blizzard.com/en/wow/t/ui-add-on-development-policy/24534) | Eight rules for addons. Customer Support has pointed Forever players at it, so it applies to Forever. |
| [Post on third-party software](https://us.forums.blizzard.com/en/wow/t/prohibitions-on-third-party-software/2142972) (2025) | Blizzard's restatement of what outside programs may not do. |
| [Post on combat-log overlays](https://us.forums.blizzard.com/en/wow/t/1654695/11) (2023) | Reading the combat log file live to draw raid overlays was treated as a license matter, and then closed off technically. |
| [Customer Support on input](https://us.forums.blizzard.com/en/wow/t/864878/7) | The rule of thumb: one key press, one action. Support will not approve any input program. |

Blizzard's anti-cheat is described in its own agreement as looking at the game's memory, at
code attached to the game's process, at the list of running programs, and at handles to the
game's process.

## How each thing wow-copilot does lines up

| What the tool does | How it lines up |
|---|---|
| Writes addon files into `Interface\AddOns` | What every addon manager does. Long tolerated. |
| Loads small load-on-demand addons to bring code into the running game | An addon loading another addon is an ordinary addon API. Using it as a message channel is unusual, and Blizzard could close it. |
| Reads `Logs\General.log`, which the bridge writes to through the game's logging API | Reading the game's own files for tooling is tolerated. Blizzard objected when a log file was read live to help players in combat. The bridge does not look at anything during combat, and what it reports is the state of the interface being built, not the fight. |
| Asks the game for its own screenshot and reads the file | The screenshot is the game's feature. Nothing is captured from outside. |
| Reads other addons' saved data from disk | What companion apps do. |
| Shows a "Reload now" button | The reload happens on your click. The tool cannot press it. |
| Reads Blizzard's interface code from a public mirror | The mirror is a public copy of the interface code that ships with the client. It is read for reference, kept on your computer, and never redistributed by this tool. |

## What it will not do, and why

| Never | Why |
|---|---|
| Send key presses or mouse clicks to the game, including to reload | Input from a program is what Blizzard's rules on automation are about. Saving one click is not worth an account. |
| Read or write the game's memory, or attach to its process | This is what anti-cheat looks for, and what a cheat is. |
| Capture your screen from outside the game | Not needed, and it would see more than the game. |
| Cast, target, move, run macros, accept quests, or otherwise play | That is a bot. The helper refuses such code and the bridge blocks it. |
| Act during combat | Nothing is changed or looked at until the fight is over. |
| Get around the client's restrictions on addons | Where the engine says no (secret values, protected functions, combat lockdown), the answer is no. The skills tell Claude what the limits are and what can be offered instead. |

## The addon policy, point by point

The policy applies to the bridge addon, and to anything you build and share.

| The policy asks | The bridge |
|---|---|
| Addons are free | MIT-licensed, no charge, no paid tier. |
| Code is visible, not hidden or obfuscated | Plain Lua, in this repository and in your AddOns folder. Its log lines are hex-encoded so they survive the log's formatting; [PROTOCOL.md](PROTOCOL.md) documents every byte. |
| No harm to realms or other players, including needless load | It talks to no server and to no other player. It writes to disk only when asked something, checks for work on a schedule that backs off to once every 30 seconds and stops before its slots run out, and keeps to a disk budget per session. |
| No advertising | None. |
| No requests for donations in game | None. |
| No offensive content | None. |
| Follow the license agreement | See above. |
| Blizzard may disable an addon at its discretion | Understood. If a patch closes a channel, that part of the tool stops; writing addon files and reloading always remains, because that is addon development itself. |

What you build with wow-copilot is your addon, in your repository, and it does not depend on
the bridge. If you publish it, these rules apply to it as to any addon.

## If Blizzard says otherwise

If Blizzard makes a statement about tools like this, or asks for a change, the project
follows it. If you work at Blizzard and have a concern, open an issue on the repository.

## What you should know before using it

- Nobody outside Blizzard can tell you an addon or tool is safe for your account. This page
  explains why the risk is believed to be low, and no more than that.
- Support staff have said that Blizzard tends to break an addon it dislikes rather than
  penalise accounts for using it. That is a pattern, not a rule.
- Anything Claude builds for you is an addon like any other. If you ask for something that
  automates play or gets around a restriction, Claude is told to refuse, and you should not
  go looking for another way.

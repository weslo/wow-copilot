---
name: publish
description: Publish the player's addon from a wow-copilot workspace. Checks that it works without wow-copilot, prepares a versioned release, puts the workspace on GitHub and gets a release that addon managers can install. Use when the user asks to publish, release, share or upload their addon, to put it on GitHub, to make it installable with instawow or WowUp, or to cut a new version of an addon that is already published.
---

# Publishing the player's addon

**Say this to the player first:** this part of wow-copilot is untried. It was tested on one
computer only, its workflow has never run on GitHub, and nobody has installed an addon from
a release it made. It may work as described below; check each result instead of trusting it.

Publishing makes the player's work public under their name. The tool prepares everything on
their computer and **publishes nothing**: `wow_release` never goes online. What publishes is
a push to GitHub, which you run for them only after they have said yes to that step.

## 1. Check

Call `wow_release`. It says whether the addon is ready and what would become public.

- **Put right what it lists.** Unsaved work: `wow_checkpoint`. An interface number that is
  out of date: the `update` skill. A module that uses the bridge: change the module, because
  nobody who installs the addon has wow-copilot.
- **Tell the player what becomes public**, in plain words, before going on:
  - the whole workspace repository, not only the addon folder: its README, `CLAUDE.md`,
    `wow-copilot.json`, and every checkpoint with its message;
  - the name and email address on those checkpoints, which the tool lists. If they do not
    want that name or address public, say so and stop here: changing it means rewriting the
    repository's history, which is their decision and a separate job.
- **A license.** Without a LICENSE file nobody else may reuse the code. Ask which they want
  (MIT is the usual choice for addons), write the file, and save a checkpoint.
- **Blizzard's addon policy** applies to what they publish: the addon must be free, its code
  readable, and it may not advertise or ask for donations in game.
- **Other addons.** If a module reads another addon's data, players without that addon get
  an empty feature. Say so in the README, and name the addon in the TOC's `## OptionalDeps:`.

## 2. Prepare

Ask which version this is (`1.0.0` for a first release; after that the next number). Then
call `wow_release` with `action: "prepare"` and that `version`. It writes the version into
the TOC and a small release workflow into `.github/workflows/`, saves a checkpoint and tags
it `v<version>`. All of that is local.

## 3. Look at it

Call `wow_release` with `action: "build"`. It builds the release's two files into `dist/` in
the workspace: the zip, and `release.json`, which tells addon managers the zip is for the
Forever client. Tell the player what is in the zip.

The tool has checked that no module uses the bridge. If the player wants to see for
themselves that the addon works without wow-copilot: untick "wow-copilot" in the AddOns list
on the character screen, log in, try the addon, then tick it again. You cannot watch that,
since the bridge is off; they tell you how it went.

## 4. Publish: the player's step

Each of these goes online. Say what the command will do and wait for a yes before each.

1. **A repository.** `git remote -v` in the workspace shows whether there is one already. If
   not, ask for its name and whether it is public. Addon managers can only install from a
   **public** repository; a private one is a backup, not a release.
   - With the GitHub CLI (`gh auth status` shows whether it is there and signed in):
     `gh repo create <name> --public --source . --remote origin --push`
   - Without it: the player makes an empty repository on github.com and gives you its
     address. Then `git remote add origin <address>` and `git push -u origin HEAD`.
2. **The tag.** `git push origin v<version>`. That starts the workflow, which builds the zip
   and `release.json` on GitHub and attaches them to a release. It takes about a minute.
3. **Check the result.** `gh release view v<version> --json assets` (or the repository's
   Releases page) should show two files: `<Addon>-v<version>.zip` and `release.json`. If the
   workflow failed, `gh run view --log-failed` says why; fix it in the workspace, do not edit
   the release by hand.

Never force-push, never push without a yes, and never type or paste an access token.

## 5. Tell them how others install it

- With instawow: `instawow install github:<owner>/<repository>`
- With WowUp: "Install from URL", with the repository's address
- By hand: download the zip from the Releases page and unpack it into `Interface\AddOns`

Add those lines to the workspace's README under "Installing", and save a checkpoint.

**The player's own game keeps using the workspace.** `Interface\AddOns\<Addon>` on their
computer is a link to the workspace, which is how changes go in live. Do not install the
release over it with an addon manager, and do not remove the link to make room for one.

## Later versions

Build and checkpoint as usual, then repeat from step 1 with the next version number. After
"prepare", push the branch (`git push`) and the new tag.

## Limits

- GitHub releases only. CurseForge and Wago are not handled; the player can upload the zip
  from `dist/` there themselves.
- One addon folder per workspace.

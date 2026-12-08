// Getting a workspace addon ready to be published, and building what a release holds.
//
// Publishing is the player's act: a push to a repository of their own. Nothing in this file
// goes online. It checks that the addon can stand on its own, writes the version and a
// release workflow into the workspace, and builds the same zip and release.json that the
// workflow builds on GitHub, so that what would be released can be looked at first.
//
// What an addon manager needs was read from the source of instawow's GitHub resolver:
//   - a release asset named release.json:
//       { "releases": [ { "filename", "nolib", "metadata": [ { "flavor", "interface" } ] } ] }
//     with the flavor "forever" and an interface number from 16000 to 19999;
//   - a zip asset under that file name, with the addon's folder at its top and
//     <Addon>.toc inside the folder.
// WowUp reads the same file. With both in a GitHub release, "github:owner/repo" installs.
import fs from 'node:fs';
import path from 'node:path';
import { git, luacheck } from './programs.mjs';
import { listModules, repoState, tocInterfaces, tocIsCurrent, upgradeRuntime, identityArgs } from './workspace.mjs';

/** Interface numbers the Forever client uses. */
const FOREVER = { from: 16000, to: 19999, flavor: 'forever' };
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.]*)?$/;
export const WORKFLOW_PATH = '.github/workflows/release.yml';
/** The names the bridge puts into the game's global table. An addon that stands alone uses none of them. */
const BRIDGE_NAMES = /(?<![A-Za-z0-9_])(?:WowCopilot(?![A-Za-z0-9_])|WowCopilot_Receive|WowCopilotDB|WowCopilotConfig|WowCopilotSession|WowCopilotJson)/;

const isForever = (n) => n >= FOREVER.from && n <= FOREVER.to;

/** The fields of a TOC ("## Name: value") and the files it lists. */
export function readToc(text) {
  const fields = {};
  const files = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const field = /^##\s*([^:]+?)\s*:\s*(.*)$/.exec(line);
    if (field) fields[field[1].toLowerCase()] = field[2];
    else if (line !== '' && !line.startsWith('#')) files.push(line.replace(/\\/g, '/'));
  }
  return { fields, files };
}

/** Lua with its comments taken out, line for line, so that a name in a comment does not count as a use. */
function withoutComments(lua) {
  return lua.replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, (block) => block.replace(/[^\n]/g, ' ')).split('\n').map((line) => {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (c === '\\') i += 1;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '-' && line[i + 1] === '-') return line.slice(0, i);
    }
    return line;
  }).join('\n');
}

/** The names of the files in a zip, read from its directory at the end. */
export function zipEntries(data) {
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65535); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end === -1) throw new Error('not a zip file');
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const names = [];
  for (let n = 0; n < count; n++) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('the zip directory is damaged');
    const nameLength = data.readUInt16LE(at + 28);
    names.push(data.toString('utf8', at + 46, at + 46 + nameLength));
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return names;
}

/** The workflow that builds a release on GitHub when a version tag is pushed. It uses nothing but git and GitHub's own tools. */
export function releaseWorkflow(addon) {
  return `# Written by wow-copilot. When a version tag such as v1.0.0 is pushed, this builds the
# addon's zip and a release.json and attaches both to a GitHub release. Addon managers such
# as instawow and WowUp read release.json, so "github:<owner>/<repository>" installs the addon.
name: Release

on:
  push:
    tags: ['v*']

permissions:
  contents: write

env:
  ADDON: ${addon}

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Build the zip and release.json
        run: |
          set -euo pipefail
          TAG="$GITHUB_REF_NAME"
          TOC="$ADDON/$ADDON.toc"
          VERSION="$(sed -n 's/^## Version: *//p' "$TOC" | tr -d '\\r' | head -n 1)"
          case "$VERSION" in
            ''|*[!0-9A-Za-z.-]*) echo "The '## Version:' line in $TOC is not a plain version number."; exit 1 ;;
          esac
          if [ "v$VERSION" != "$TAG" ]; then
            echo "The tag $TAG does not match '## Version: $VERSION' in $TOC."
            exit 1
          fi
          # The addon's folder, and nothing else of the repository, at the top of the zip.
          git archive --format=zip --prefix="$ADDON/" -o "$ADDON-$TAG.zip" "HEAD:$ADDON"
          METADATA=""
          for N in $(sed -n 's/^## Interface: *//p' "$TOC" | tr -d '\\r' | head -n 1 | tr ',' ' '); do
            if [ "$N" -ge ${FOREVER.from} ] && [ "$N" -le ${FOREVER.to} ]; then
              METADATA="$METADATA\${METADATA:+,}{\\"flavor\\":\\"${FOREVER.flavor}\\",\\"interface\\":$N}"
            fi
          done
          if [ -z "$METADATA" ]; then
            echo "$TOC names no interface number of the Forever client."
            exit 1
          fi
          printf '{"releases":[{"name":"%s","version":"%s","filename":"%s","nolib":false,"metadata":[%s]}]}\\n' \\
            "$ADDON" "$TAG" "$ADDON-$TAG.zip" "$METADATA" > release.json
      - name: Publish the release
        env:
          GH_TOKEN: \${{ github.token }}
        run: gh release create "$GITHUB_REF_NAME" "$ADDON-$GITHUB_REF_NAME.zip" release.json --title "$GITHUB_REF_NAME" --generate-notes
`;
}

/** What goes into release.json for this addon at this version. */
export function releaseJson(addon, version, interfaces) {
  return {
    releases: [{
      name: addon, version: `v${version}`, filename: `${addon}-v${version}.zip`, nolib: false,
      metadata: interfaces.filter(isForever).map((n) => ({ flavor: FOREVER.flavor, interface: n })),
    }],
  };
}

/**
 * Looks the workspace over as a release would find it. Returns
 *   problems  what has to be put right before a release (the helper's own sentences)
 *   notes     what the player should know, and may leave as it is
 *   facts     { version, interfaces, files, bytes, tagged, workflow }
 *   listed    file names and git's own words, to be shown as outside text
 */
export function checkRelease(workspace, { templateDir, historyDir, clientInterface, needVersion = true } = {}) {
  const problems = [];
  const notes = [];
  const listed = [];
  const facts = { version: null, interfaces: [], files: 0, bytes: 0, tagged: false, workflow: 'missing' };
  const addon = workspace.addon;

  // A release is cut from what git has saved, in a repository that is the workspace's own.
  const repo = repoState(workspace.root);
  if (!repo.git) problems.push('git is not installed. A release is cut from the workspace\'s git repository.');
  else if (repo.outer) problems.push(`The workspace is part of another git repository (${repo.outer}). A release needs a repository that holds the workspace and nothing else.`);
  else if (!repo.repo || repo.commits === 0) problems.push('The workspace has no checkpoint yet. Save one with wow_checkpoint: a release is cut from what is saved.');
  const usable = repo.git && repo.repo && repo.commits > 0;
  if (usable) {
    const dirty = git(workspace.root, 'status', '--porcelain').out;
    if (dirty !== '') {
      problems.push('There are changes that are not saved in a checkpoint. A release holds what is saved, so save them with wow_checkpoint, or take them back, first.');
      listed.push('Not saved yet:', ...dirty.split('\n').slice(0, 10));
    }
  }

  // The TOC: version, interface number, and the files it names.
  let toc = null;
  try {
    toc = readToc(fs.readFileSync(workspace.toc, 'utf8'));
  } catch {
    problems.push(`${addon}\\${addon}.toc is missing.`);
  }
  if (toc) {
    const text = fs.readFileSync(workspace.toc, 'utf8');
    facts.version = VERSION.test(toc.fields.version || '') ? toc.fields.version : null;
    if (!facts.version && needVersion) problems.push('The TOC has no usable "## Version:" line. wow_release with action "prepare" and a version such as 1.0.0 writes one.');
    facts.interfaces = tocInterfaces(text);
    if (!facts.interfaces.some(isForever)) {
      problems.push(`The TOC's "## Interface:" names no number of the Forever client (${FOREVER.from} to ${FOREVER.to}), so addon managers would not offer the addon to Forever players.`);
    } else if (clientInterface && !facts.interfaces.includes(clientInterface)) {
      problems.push(`The TOC is made for interface ${facts.interfaces.join(', ')} and the client is ${clientInterface}: the game would list the addon as out of date. wow_setup with this workspace_dir brings it up to date.`);
    }
    for (const key of ['dependencies', 'requireddeps', 'requireddep']) {
      if (/(^|[\s,])WowCopilot(?![A-Za-z0-9_])/.test(toc.fields[key] || '')) {
        problems.push('The TOC names WowCopilot as a required dependency. Nobody who installs the addon has the bridge: take it out of that line (an "## OptionalDeps:" entry is fine).');
      }
    }
    for (const key of ['title', 'notes']) if (!toc.fields[key]) notes.push(`The TOC has no "## ${key[0].toUpperCase()}${key.slice(1)}:" line, which is what players see in the game's AddOns list.`);
    if (!tocIsCurrent(workspace)) problems.push('The TOC\'s module list is out of step with the modules folder. wow_apply puts it right.');
    // (quotepath off: a name with letters beyond ASCII is listed as it is, not as escapes.)
    const tracked = usable ? new Set(git(workspace.root, '-c', 'core.quotepath=off', 'ls-files', '--', addon).out.split('\n').filter(Boolean)) : null;
    for (const file of toc.files) {
      const full = path.join(workspace.addonDir, file);
      if (!fs.existsSync(full)) problems.push(`The TOC lists ${file}, which does not exist.`);
      // The game's file names do not care about case, but the repository's and the zip's do.
      else if (tracked && !tracked.has(`${addon}/${file}`)) problems.push(`The TOC lists ${file}, which git does not hold under exactly that name (check the spelling and the capital letters).`);
    }
    if (tracked) {
      facts.files = tracked.size;
      for (const file of tracked) {
        try {
          facts.bytes += fs.statSync(path.join(workspace.root, file)).size;
        } catch {
          // deleted and not yet saved: reported above
        }
      }
    }
  }

  // The addon must stand alone: nobody who installs it has the bridge.
  // Every Lua file the game loads is looked at, but for the runtime: its one use of the
  // bridge is the registration behind a check, and a changed runtime gets a note below.
  const mentions = [];
  const lua = new Set(listModules(workspace).map((line) => line.replace(/\\/g, '/')));
  for (const file of toc ? toc.files : []) if (/\.lua$/i.test(file) && file.toLowerCase() !== 'runtime.lua') lua.add(file);
  for (const relative of lua) {
    let code = '';
    try {
      code = withoutComments(fs.readFileSync(path.join(workspace.addonDir, relative), 'utf8'));
    } catch {
      continue;
    }
    code.split('\n').forEach((text, index) => {
      if (BRIDGE_NAMES.test(text)) mentions.push(`${relative}:${index + 1}`);
    });
  }
  if (mentions.length) {
    problems.push(`${mentions.length} line(s) in the addon's Lua use the bridge (WowCopilot). The addon has to work for people who do not have it: take those uses out.`);
    listed.push('Lines that use the bridge:', ...mentions.slice(0, 20));
  }
  if (templateDir && toc && fs.existsSync(path.join(workspace.addonDir, 'Runtime.lua'))) {
    const runtime = upgradeRuntime(templateDir, historyDir, workspace, facts.interfaces[0] || FOREVER.from + 1, { dryRun: true });
    if (runtime.status === 'updated') notes.push(`Runtime.lua is version ${runtime.from}; this plugin ships ${runtime.version}. wow_setup with this workspace_dir updates it.`);
    if (runtime.status === 'modified') {
      notes.push('Runtime.lua has been changed by hand. As shipped, its one use of the bridge is behind a check that the bridge is there; make sure a changed one keeps that.');
    }
  }
  const linted = luacheck(['.', '--formatter', 'plain', '--codes', '--no-color'], workspace.addonDir);
  if (linted && linted.stdout) {
    const errors = linted.stdout.split(/\r?\n/).filter((line) => /: \(E\d+\) /.test(line));
    if (errors.length) {
      problems.push(`luacheck finds ${errors.length} error(s) in the addon's Lua. The game would fail on them too.`);
      listed.push('luacheck:', ...errors.slice(0, 10));
    }
  }

  // What becomes public with the repository, beyond the addon itself.
  if (usable) {
    const authors = [...new Set(git(workspace.root, 'log', '--format=%an <%ae>').out.split('\n').filter(Boolean))];
    if (authors.length) {
      notes.push(`The repository's history carries ${authors.length === 1 ? 'one author name and email address' : `${authors.length} author names and email addresses`}. `
        + 'They become public with the repository, and are listed below.');
      listed.push('Authors in the history:', ...authors.slice(0, 10));
    }
    if (facts.version) facts.tagged = git(workspace.root, 'rev-parse', '-q', '--verify', `refs/tags/v${facts.version}`).ok;
  }
  if (!['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING'].some((name) => fs.existsSync(path.join(workspace.root, name)))) {
    notes.push('There is no LICENSE file. Without one, nobody else may reuse the code, and some addon sites ask for one. Ask the player which license they want.');
  }
  try {
    facts.workflow = fs.readFileSync(path.join(workspace.root, WORKFLOW_PATH), 'utf8').replace(/\r\n/g, '\n') === releaseWorkflow(addon) ? 'current' : 'different';
  } catch {
    // not written yet
  }
  return { problems, notes, facts, listed };
}

/**
 * Writes what a release needs into the workspace and saves it: the version in the TOC, the
 * release workflow, and a tag. Local only: nothing is pushed.
 */
export function prepareRelease(workspace, version) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error('version must look like 1.0.0 (optionally with a suffix such as 1.0.0-beta1).');
  const tag = `v${version}`;
  if (git(workspace.root, 'rev-parse', '-q', '--verify', `refs/tags/${tag}`).ok) {
    throw new Error(`The tag ${tag} exists already. A release is not made twice: choose the next version.`);
  }
  const did = [];
  const original = fs.readFileSync(workspace.toc, 'utf8');
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const text = /^## Version:.*$/m.test(original)
    ? original.replace(/^## Version:.*$/m, `## Version: ${version}`)
    : original.replace(/^(## Interface:.*)$/m, `$1${newline}## Version: ${version}`);
  if (text !== original) {
    fs.writeFileSync(workspace.toc, text);
    did.push(`${workspace.addon}.toc now says version ${version}`);
  }
  const workflow = path.join(workspace.root, WORKFLOW_PATH);
  const wanted = releaseWorkflow(workspace.addon);
  let had = null;
  try {
    had = fs.readFileSync(workflow, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    // not there yet
  }
  if (had !== wanted) {
    fs.mkdirSync(path.dirname(workflow), { recursive: true });
    fs.writeFileSync(workflow, wanted);
    did.push(`${WORKFLOW_PATH} ${had === null ? 'written' : 'brought up to date'}: it builds the release on GitHub when the tag is pushed`);
  }
  // Releases built here for a look land in dist/, which is not part of the repository.
  const ignore = path.join(workspace.root, '.gitignore');
  const ignored = fs.existsSync(ignore) ? fs.readFileSync(ignore, 'utf8') : '';
  if (!/^\/?dist\/?$/m.test(ignored)) {
    fs.writeFileSync(ignore, `${ignored}${ignored === '' || ignored.endsWith('\n') ? '' : '\n'}\n# Releases built locally by wow-copilot, for a look before publishing\ndist/\n`);
  }
  const files = ['.gitignore', WORKFLOW_PATH, `${workspace.addon}/${workspace.addon}.toc`];
  git(workspace.root, 'add', '--', ...files);
  if (git(workspace.root, 'status', '--porcelain', '--', ...files).out !== '') {
    const commit = git(workspace.root, ...identityArgs(workspace.root, workspace.addon), 'commit', '-q', '-m', `Release ${version}`, '--', ...files);
    if (!commit.ok) {
      const error = new Error('git refused the commit for the release.');
      error.detail = (commit.err || commit.out).slice(0, 1500);
      throw error;
    }
    did.push(`saved as checkpoint ${git(workspace.root, 'log', '-1', '--format=%h').out}`);
  }
  if (!git(workspace.root, 'tag', tag).ok) throw new Error(`git could not create the tag ${tag}.`);
  did.push(`tagged ${tag}`);
  return { tag, did };
}

/**
 * Builds the release as the workflow on GitHub will: <Addon>-v<version>.zip and release.json,
 * in dist/ in the workspace. From the version's tag when there is one, else from the last checkpoint.
 */
export function buildRelease(workspace) {
  const toc = readToc(fs.readFileSync(workspace.toc, 'utf8'));
  const version = toc.fields.version;
  if (!VERSION.test(version || '')) throw new Error('The TOC has no usable "## Version:" line.');
  const interfaces = tocInterfaces(fs.readFileSync(workspace.toc, 'utf8'));
  if (!interfaces.some(isForever)) throw new Error('The TOC names no interface number of the Forever client.');
  const tag = `v${version}`;
  const tagged = git(workspace.root, 'rev-parse', '-q', '--verify', `refs/tags/${tag}`).ok;
  const from = tagged ? tag : 'HEAD';
  const dist = path.join(workspace.root, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  // The folder ignores itself, so a build never makes the workspace look changed, also
  // before "prepare" has added dist/ to the workspace's own ignore file.
  fs.writeFileSync(path.join(dist, '.gitignore'), '*\n');
  const zip = path.join(dist, `${workspace.addon}-${tag}.zip`);
  const archive = git(workspace.root, 'archive', '--format=zip', `--prefix=${workspace.addon}/`, '-o', zip, `${from}:${workspace.addon}`);
  if (!archive.ok) {
    const error = new Error('git could not build the zip.');
    error.detail = (archive.err || archive.out).slice(0, 1500);
    throw error;
  }
  const json = path.join(dist, 'release.json');
  fs.writeFileSync(json, JSON.stringify(releaseJson(workspace.addon, version, interfaces)) + '\n');
  // Look at what was built: the addon's folder at the top, with its TOC in it.
  const entries = zipEntries(fs.readFileSync(zip)).filter((name) => !name.endsWith('/'));
  const outside = entries.filter((name) => !name.startsWith(`${workspace.addon}/`));
  if (outside.length || !entries.includes(`${workspace.addon}/${workspace.addon}.toc`)) {
    throw new Error(`The zip is not laid out as an addon manager expects: ${workspace.addon}/${workspace.addon}.toc has to be in it, and nothing outside ${workspace.addon}/.`);
  }
  return { zip, json, tag, tagged, from, files: entries.length, bytes: fs.statSync(zip).size, entries };
}

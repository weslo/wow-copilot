// Starting the few other programs the helper uses: git and luacheck.
//
// On Windows a program named without its folder is looked for in the current folder first.
// The helper runs in whatever project the user has open, and that may be files from someone
// else. So nothing is started by bare name from such a folder: git is started from Node's own
// folder and told where to work, and luacheck is found on the PATH here and started by its
// full path. (reg, which finds the game folder, is started by full path in game.mjs.)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** A folder that holds nothing but Node itself, to start other programs from. */
export const SAFE_CWD = path.dirname(process.execPath);

/** The full path of a program on the PATH, never one in the current folder. Null when there is none. */
export function findProgram(name) {
  const endings = process.platform === 'win32' ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    // An entry that is not a full path ("." or nothing at all) is the current folder by another name.
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const ending of endings) {
      const full = path.join(dir, name + ending.toLowerCase());
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/**
 * Runs git, in a folder when one is given: `git -C <root> ...`. Returns { ok, out, err, missing }.
 * WOW_COPILOT_NO_GIT makes it behave as on a computer without git, for the tests.
 */
export function git(root, ...args) {
  if (process.env.WOW_COPILOT_NO_GIT) return { ok: false, out: '', err: '', missing: true };
  const done = spawnSync('git', root === null ? args : ['-C', root, ...args], { cwd: SAFE_CWD, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  return { ok: !done.error && done.status === 0, out: (done.stdout || '').trim(), err: (done.stderr || '').trim(), missing: Boolean(done.error) };
}

export function hasGit() {
  return git(null, '--version').ok;
}

/**
 * Runs luacheck with the given arguments in a folder. Returns { status, stdout }, or null
 * when luacheck is not installed or cannot be started safely.
 */
export function luacheck(args, cwd) {
  if (process.env.WOW_COPILOT_NO_LUACHECK) return null;
  const program = findProgram('luacheck');
  if (!program) return null;
  const options = { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 };
  let done;
  if (/\.(bat|cmd)$/i.test(program)) {
    // Only a shell can start a .bat file. What reaches it is the program's full path and
    // arguments made of plain characters; anything else is not run at all.
    if (/[%^&|<>"!\r\n]/.test(program) || args.some((arg) => !/^[A-Za-z0-9_ .\-/]+$/.test(arg))) return null;
    done = spawnSync(`"${program}" ${args.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`, { ...options, shell: true });
  } else {
    done = spawnSync(program, args, options);
  }
  if (done.error) return null;
  return { status: done.status, stdout: done.stdout || '' };
}

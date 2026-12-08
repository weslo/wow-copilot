// The capability self-test: asking the bridge what this client still allows.
//
// wow-copilot rests on things the client was measured to allow (docs/CAPABILITIES-*.md), and
// a game patch can take any of them away. So the helper asks for this check whenever it
// meets a client build, or a bridge version, it has not checked before, and remembers the
// answer per game folder. The check itself is Selftest.lua in the bridge: it only looks.
//
// What each check is called is decided here, in the helper's own words. From the game come
// only which checks passed, and a line of detail that is shown as outside text.

/** The checks this helper knows, in the order they are shown. */
export const CHECKS = {
  lanes: 'A slot was loaded and the answer came back through the log',
  'api.slots': 'The call that loads a slot addon is there',
  'api.log': 'The call that writes to the game log is there',
  'api.eval': 'Lua can be run from text, on a timer',
  'api.errors': 'Lua errors can be caught, with their stacks',
  'api.combat': 'The game says whether the player is in combat',
  'api.screenshot': 'The game can take its own screenshot',
  'api.reload': 'The reload behind the "Reload now" button is there',
  'errors.where': 'An error in code loaded from text names its place',
  guard: 'The eval guard stops a blocked function however its name is put together',
  slots: 'Every slot loaded this session ran',
  saved: 'Saved data comes back after a reload',
  'api.locals': 'Variables of a failing function can be read',
  'api.secret': 'Secret values can be recognised',
  'api.mouse': 'The game says what is under the mouse',
};

/** Checks whose failure costs a convenience, not the tool. */
const NICE_TO_HAVE = new Set(['api.locals', 'api.secret', 'api.mouse']);
/** Checks that one session cannot settle: not passed yet is not the same as failed. */
export const NOT_KNOWN_YET = new Set(['saved']);

/** "1.60.1.71309" from what GetBuildInfo returned, or null when it does not look like one. */
export function buildOf(build) {
  const [version, number] = Array.isArray(build) ? build : [];
  return /^\d+\.\d+\.\d+$/.test(String(version)) && /^\d+$/.test(String(number)) ? `${version}.${number}` : null;
}

/**
 * Runs the check. Returns { build, bridge, seconds, checks: [{ id, label, ok, optional, detail }] },
 * or { unknown: true } when the bridge in the game is too old to know the question.
 */
export async function runSelftest(link, { timeoutMs = 15000, scale = 1 } = {}) {
  const started = Date.now();
  const reply = await link.request({ kind: 'selftest' }, { timeoutMs });
  const seconds = Math.round(((Date.now() - started) / 1000) * scale * 10) / 10;
  if (reply.ok !== true || typeof reply.checks !== 'object' || reply.checks === null) return { unknown: true, seconds };
  // That an answer is here at all is the first check, and the most important one.
  const checks = [{ id: 'lanes', label: CHECKS.lanes, ok: true, optional: false, detail: `answered in ${seconds} s` }];
  const seen = new Set(['lanes']);
  for (const item of Array.isArray(reply.checks) ? reply.checks.slice(0, 100) : []) {
    if (!item || typeof item !== 'object' || !Object.hasOwn(CHECKS, item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    checks.push({
      id: item.id, label: CHECKS[item.id], ok: item.ok === true, optional: item.optional === true,
      detail: typeof item.detail === 'string' ? item.detail.slice(0, 300) : null,
    });
  }
  // A check the bridge did not report counts as failed: a bridge cannot pass by keeping quiet.
  for (const id of Object.keys(CHECKS)) {
    if (!seen.has(id)) checks.push({ id, label: CHECKS[id], ok: false, optional: NICE_TO_HAVE.has(id), detail: 'not reported' });
  }
  const order = Object.keys(CHECKS);
  checks.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const bridge = /^\d+(\.\d+){1,3}$/.test(String(reply.bridge)) ? String(reply.bridge) : null;
  return { build: buildOf(reply.build), bridge, seconds, checks };
}

/** What is kept in the settings: enough to say later what was checked, when, and how it went. */
export function recordOf(result, now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return {
    build: result.build, bridge: result.bridge, at: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`, checks: result.checks.length,
    failed: result.checks.filter((check) => !check.ok && !check.optional).map((check) => check.id),
    missing: result.checks.filter((check) => !check.ok && check.optional).map((check) => check.id),
  };
}

/** One paragraph about a record, in the helper's own words only. */
export function summarize(record) {
  const what = `client build ${record.build ?? '(unknown)'} with bridge ${record.bridge ?? '(unknown)'}`;
  const names = (ids) => ids.filter((id) => Object.hasOwn(CHECKS, id)).map((id) => CHECKS[id]).join('; ');
  const open = (record.missing || []).filter((id) => NOT_KNOWN_YET.has(id));
  const absent = (record.missing || []).filter((id) => !NOT_KNOWN_YET.has(id));
  const extras = (open.length ? ` Not known yet: ${names(open).toLowerCase()}. The next reload that Claude asks for settles it.` : '')
    + (absent.length ? ` Not available, and not needed: ${names(absent)}.` : '');
  if (!record.failed?.length) return `Self-test for ${what}, ${record.at}: everything wow-copilot needs is there (${record.checks} checks).${extras}`;
  return `Self-test for ${what}, ${record.at}: ${record.failed.length} of ${record.checks} checks FAILED: ${names(record.failed)}.${extras} `
    + 'A game patch may have changed what addons can do. wow_doctor with selftest: true shows the details; tell the player what no longer works.';
}

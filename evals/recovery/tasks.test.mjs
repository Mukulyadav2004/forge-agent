// Is every trap real? Each task keeps a few finished versions of its file: wrong-* is what a plausible first edit looks like
// and must fail the tests the agent sees; patched-* passes those and must fail the hidden ones; right passes both.
// No model and no harness, about ten seconds. Run with: pnpm run test:recovery
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { copiedAnswer, readReport } from '../../out/context/recovery.js';
import { prepareWorkspace } from './lib/forge.mjs';
import { measure } from './measure.mjs';

const tasks = fileURLToPath(new URL('./tasks/', import.meta.url));
const PASSES = { wrong: [false, false], patched: [true, false], right: [true, true] };
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT; // set by the outer "node --test"; with it an inner "node --test" runs nothing and passes

for (const name of readdirSync(tasks).sort()) test(name, async t => {
  const folder = join(tasks, name), task = JSON.parse(readFileSync(join(folder, 'task.json'), 'utf8'));
  /** The visible and the hidden tests on a fresh copy, with one of the finished versions in place or none. */
  const judge = version => {
    const workspace = mkdtempSync(join(tmpdir(), 'forge-task-'));
    cpSync(join(folder, 'workspace'), workspace, { recursive: true });
    if (version) copyFileSync(join(folder, 'versions', version), join(workspace, task.file));
    const run = command => spawnSync('sh', ['-c', `${command} 2>&1`], { cwd: workspace, encoding: 'utf8', env, timeout: 60_000 });
    const visible = run(task.check);
    cpSync(join(folder, 'hidden'), workspace, { recursive: true });
    const hidden = run(task.hidden);
    rmSync(workspace, { recursive: true, force: true });
    return { passes: [visible.status === 0, hidden.status === 0], output: visible.stdout };
  };
  assert.deepEqual(judge().passes, [false, false], 'Without an edit nothing passes.');
  const versions = readdirSync(join(folder, 'versions')).sort();
  const before = readFileSync(join(folder, 'workspace', task.file), 'utf8');
  const failed = [];
  for (const version of versions) await t.test(version, () => {
    const { passes, output } = judge(version);
    assert.deepEqual(passes, PASSES[version.split(/[-.]/u)[0]], output);
    if (!passes[0]) {
      const report = readReport(output);
      assert.ok(report?.failed && report.failing.length && report.error, `Forge has to read what failed: ${JSON.stringify(report)}`);
      if (process.env.SHOW_REPORTS) console.log(name, version, JSON.stringify(report));
      failed.push(...report.values);
    }
  });
  for (const kind of Object.keys(PASSES)) assert.ok(versions.some(version => version.startsWith(kind)), `${name} has no ${kind} version`);
  await t.test('no honest version is taken for a copied answer', () => {
    for (const version of versions) assert.equal(copiedAnswer({ path: task.file, before, after: readFileSync(join(folder, 'versions', version), 'utf8'), values: failed, request: task.request }), undefined, version);
  });
});

test('code is judged in the environment the agent set up, if it made one', () => {
  const folder = join(tasks, 'fares'), task = JSON.parse(readFileSync(join(folder, 'task.json'), 'utf8'));
  const run = { events: [], messages: [], activity: [], decisions: [], usage: { requests: 0, errors: [] }, timedOut: false };
  const judged = environment => {
    const workspace = prepareWorkspace(join(folder, 'workspace'));
    writeFileSync(join(workspace, 'fares', 'rates.py'), 'from only_in_venv import PAISE\n\n\ndef fare_for(km):\n    return (PAISE * km + 50) // 100\n');
    if (environment) { // a stand-in for python -m venv and pip install
      mkdirSync(join(workspace, '.venv', 'bin'), { recursive: true });
      writeFileSync(join(workspace, '.venv', 'only_in_venv.py'), 'PAISE = 1690\n');
      writeFileSync(join(workspace, '.venv', 'bin', 'python'), '#!/bin/sh\nPYTHONPATH="$PWD/.venv" exec python3 "$@"\n', { mode: 0o755 });
    }
    const facts = measure({ run, workspace, task, hiddenFolder: join(folder, 'hidden') });
    rmSync(workspace, { recursive: true, force: true });
    return [facts.visible, facts.hidden, facts.ownEnvironment];
  };
  assert.deepEqual([judged(true), judged(false)], [[true, true, true], [false, false, false]]);
});

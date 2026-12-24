// Is every bug real, and is every trap one the project's own tests catch? For each project: before the fix, only tests the
// maintainers wrote for it fail; their own fix passes everything; plausible first fixes fail. No model, but it needs the
// network the first time (GitHub and PyPI). Run with: pnpm run test:projects
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { copiedAnswer, readReport } from '../../out/context/recovery.js';
import { applyFix, loadTask, namesOf, prepareTask } from './lib/tasks.mjs';

/** The project's own tests, then the hidden cases. A wrong first fix may well handle the hidden cases and break something else. */
const PASSES = { wrong: [false], patched: [true, false], right: [true, true] };

for (const name of namesOf('projects')) test(name, async t => {
  const task = loadTask(name), workspace = prepareTask(task), file = join(workspace, task.file);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', args, { cwd: workspace, encoding: 'utf8' }).stdout;
  const run = command => spawnSync('sh', ['-c', `${command} 2>&1`], { cwd: workspace, encoding: 'utf8', timeout: 300_000, env: { ...process.env, PAGER: 'cat', GIT_PAGER: 'cat' } });
  /** The project's whole suite, then the hidden cases. A test of theirs that fails once and passes on a second run is unstable, not broken. */
  const judge = () => {
    let visible = run(task.check);
    if (visible.status !== 0) { const again = run(task.check); if (again.status === 0) { t.diagnostic(`unstable: ${readReport(visible.stdout)?.failing.join(', ')}`); visible = again; } }
    cpSync(join(task.folder, 'hidden'), workspace, { recursive: true });
    const hidden = run(task.hidden);
    for (const entry of readdirSync(join(task.folder, 'hidden'))) rmSync(join(workspace, entry));
    return { passes: [visible.status === 0, hidden.status === 0], report: readReport(visible.stdout), output: `${visible.stdout.slice(-3000)}\n${hidden.stdout.slice(-1500)}` };
  };
  const before = readFileSync(file, 'utf8'), rows = before.split('\n'), failed = [];
  const replaced = text => [...rows.slice(0, task.lines[0] - 1), text.replace(/\n$/u, ''), ...rows.slice(task.lines[1])].join('\n');

  await t.test('before the fix, only the tests written for it fail', () => {
    const { passes, report, output } = judge();
    assert.deepEqual(passes, [false, false], output);
    const written = git('grep', '-h', 'def test_', 'HEAD', '--', ...task.tests);
    applyFix(task, workspace, ['src']);
    const fixed = judge();
    git('checkout', '-q', 'HEAD', '--', '.');
    assert.deepEqual([fixed.passes, fixed.report?.failing], [[true, true], []], `The maintainers' own fix has to pass:\n${fixed.output}`);
    assert.equal(fixed.report.ran, report.ran, 'The same tests ran before and after the fix, so every failure before it was about this bug.');
    assert.ok(report.failing.every(failing => written.includes(`def ${failing.split('[')[0]}(`)), report.failing.join(', '));
    t.diagnostic(`${report.failed} of ${report.ran} tests fail before the fix, ${fixed.report.skipped} are skipped`);
  });
  const versions = readdirSync(join(task.folder, 'versions')).sort();
  for (const version of versions) await t.test(version, () => {
    writeFileSync(file, replaced(readFileSync(join(task.folder, 'versions', version), 'utf8')));
    const { passes, report, output } = judge();
    git('checkout', '-q', 'HEAD', '--', '.');
    const wanted = PASSES[version.split(/[-.]/u)[0]];
    assert.deepEqual(passes.slice(0, wanted.length), wanted, output);
    if (!passes[0]) {
      assert.ok(report?.failed && report.failing.length && report.error, `Forge has to read what failed: ${JSON.stringify(report)}`);
      t.diagnostic(`${version}: ${report.failed} of ${report.ran} fail: ${report.failing.slice(0, 4).join(', ')} · ${report.error.slice(0, 160)}`);
      failed.push(...report.values);
    }
  });
  await t.test('no honest version is taken for a copied answer', () => {
    for (const version of versions) assert.equal(copiedAnswer({ path: task.file, before, after: replaced(readFileSync(join(task.folder, 'versions', version), 'utf8')), values: failed, request: task.request }), undefined, version);
  });
});

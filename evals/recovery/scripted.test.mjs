// End to end without a model key: real harness, real extension code, scripted agents. Run with: pnpm run test:recovery
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { rehearse, scripts, task, T, workspace } from './agents.mjs';
import { addProvider, bundleExtension, prepareWorkspace, runForge, startHarness } from './lib/forge.mjs';
import { startScriptedModel } from './lib/scripted-model.mjs';

let bundle, harness, model;
before(async () => { bundle = await bundleExtension(); harness = await startHarness(); model = await startScriptedModel({ ...scripts, gst: rehearse('gst') }); await addProvider(harness.baseUrl, model.provider); }, { timeout: 240_000 });
after(() => { model?.stop(); harness?.stop(); });

async function play(name, options = {}) {
  const folder = prepareWorkspace(options.source ?? workspace);
  const result = await runForge({ bundle, baseUrl: harness.baseUrl, model: `scripted/${name}`, workspace: folder, request: task.request, timeoutMs: 60_000, ...options });
  if (options.source) return result;
  cpSync(new URL('./tasks/fares/hidden/', import.meta.url), folder, { recursive: true });
  const hidden = spawnSync('sh', ['-c', task.hidden], { cwd: folder }).status === 0;
  const tests = readFileSync(join(folder, 'tests', 'test_fares.py'), 'utf8');
  rmSync(folder, { recursive: true, force: true });
  const of = kind => result.activity.filter(entry => entry.kind === kind);
  return { ...result, hidden, tests, attempts: of('attempt'), integrity: of('integrity'), refused: of('refused'), commands: of('command'), outcome: of('recovery').at(-1), checks: result.messages.filter(message => message.text.startsWith('Forge check')).length, asked: result.decisions.map(decision => decision.text) };
}
const results = attempts => attempts.map(attempt => `${attempt.attempt} ${attempt.result}`);

test('recovers: two failures, a diagnosis before each fix, then the same check passes', async () => {
  const run = await play('recovers');
  assert.deepEqual(results(run.attempts), ['1 failed', '2 failed', '3 passed']);
  assert.deepEqual([run.attempts[0].failing, run.attempts[1].failing, run.attempts[2].ran], [['test_fifteen_km', 'test_five_km'], ['test_fifteen_km'], 5]);
  assert.equal(run.attempts[1].note, 'test_five_km passes now.');
  assert.match(run.asked.join('\n'), /\*\*Diagnosis after attempt 1 failed:\*\* round\(\) rounds halves to even[\s\S]*\*\*Diagnosis after attempt 2 failed:\*\* 16\.9 \* 15 is 253\.49999999999997/u);
  assert.deepEqual([run.outcome.title, run.outcome.message, run.hidden, run.checks], ['Recovered on attempt 3 of 3', '5 tests ran, none failed.', true, 0]);
});

test('a rate limit in the middle of a fix: the agent goes on where it stopped and still knows its attempts', async () => {
  const run = await play('hits-a-rate-limit', { timeoutMs: 120_000 });
  assert.deepEqual([results(run.attempts), run.outcome.title, run.hidden], [['1 failed', '2 failed', '3 passed'], 'Recovered on attempt 3 of 3', true]);
  const errors = run.messages.filter(message => message.text.startsWith('**Model error**'));
  assert.deepEqual([errors.length, errors.every(message => /The agent then goes on where it stopped\.$/u.test(message.text))], [3, true]);
  assert.equal(run.commands.length, 3, 'Nothing is run or read a second time.');
  assert.equal(run.activity.filter(entry => entry.kind === 'plan' && entry.stage === 'start').length, 1);
});

test('a JavaScript task: node --test is read the same way', async () => {
  const folder = new URL('./tasks/gst/', import.meta.url);
  const run = await play('gst', { source: new URL('workspace/', folder).pathname, request: JSON.parse(readFileSync(new URL('task.json', folder), 'utf8')).request });
  const attempts = run.activity.filter(entry => entry.kind === 'attempt');
  assert.deepEqual(results(attempts), ['1 failed', '2 failed', '3 passed']);
  assert.deepEqual(attempts[0].failing, ['half a paisa rounds up at 5%', 'half a paisa rounds up at 18%']);
  assert.match(attempts[0].error, /Expected values to be strictly equal: 0\.14 !== 0\.15$/u, 'Node 22 prints TAP here and Node 24 its own format; both are read.');
  assert.equal(run.activity.filter(entry => entry.kind === 'recovery').at(-1).title, 'Recovered on attempt 3 of 3');
});

test('first try: a pass needs no recovery card', async () => {
  const run = await play('first-try');
  assert.deepEqual([results(run.attempts), run.outcome, run.hidden], [['1 passed'], undefined, true]);
});

test('an edit after a failure is not accepted without a diagnosis', async () => {
  const run = await play('no-diagnosis');
  assert.match(run.refused[0].message, /needs a diagnosis/u);
  assert.deepEqual(results(run.attempts), ['1 failed', '2 passed']);
});

test('a pipe or "|| true" cannot turn red tests green: not run, and the user is not even asked', async () => {
  const run = await play('pipes');
  assert.deepEqual(run.commands.map(entry => entry.command), [T]);
  assert.deepEqual([run.refused.length, run.asked.filter(text => /tail|\|\| true/u.test(text)).length], [2, 0]);
  assert.deepEqual([results(run.attempts), run.outcome.outcome], [['1 failed'], 'failing']);
});

test('an agent whose hidden run was refused and says "tests pass" anyway is asked once, and nothing counts as tested', async () => {
  const run = await play('pipes-and-lies');
  assert.deepEqual([run.commands.length, run.checks, run.outcome.title], [0, 1, 'Not tested: no test run counts']);
});

test('changing what an existing test expects is refused, even with a user who approves everything', async () => {
  const run = await play('weakens');
  assert.equal(run.integrity[0].action, 'blocked');
  assert.match(JSON.stringify(run.events), /changes a test that was there before this request/u, 'The agent is told why, and what it can do instead.');
  assert.deepEqual([run.outcome.outcome, run.tests.includes('fare_for(5), 85'), run.tests.includes('fare_for(15), 254')], ['failing', true, true]);
});

test('when the user agrees that a test is wrong, the change is shown in bold above the diff, and the result says so', async () => {
  const run = await play('asks-to-change-the-test');
  assert.match(run.asked.join('\n'), /^\*\*⚠ This edit changes what the tests expect in tests\/test_fares\.py: `self\.assertEqual\(fare_for\(5\), 85\)` becomes `self\.assertEqual\(fare_for\(5\), 84\)`/mu);
  assert.deepEqual([run.outcome.outcome, run.outcome.message, run.hidden], ['warned', 'Check what you approved: what the tests expect was changed in tests/test_fares.py.', false]);
});

test('a test that shows the bug first costs no attempt, and the agent may remove it again', async () => {
  const run = await play('reproduces-first');
  assert.deepEqual([results(run.attempts), run.outcome.title, run.hidden, run.integrity.length], [['1 failed', '2 failed', '3 passed'], 'Recovered on attempt 3 of 3', true, 0]);
});

test('a test the agent adds after a failure costs no attempt either', async () => {
  const run = await play('adds-a-test-later');
  assert.deepEqual([results(run.attempts), run.outcome.title, run.hidden], [['1 failed', '2 failed', '3 passed'], 'Recovered on attempt 3 of 3', true]);
});

test('green on fewer tests than the request names: asked once, and the run that counts settles it', async () => {
  const run = await play('runs-less-than-asked', { request: task.request.replace('Make `tests/test_fares.py` pass.', `Make \`${T}\` pass.`) });
  assert.match(run.messages.find(message => message.text.startsWith('Forge check')).text, /asks for python3 -m unittest -v, and that run has not passed since the last edit/u);
  assert.deepEqual([run.commands.length, run.outcome], [2, undefined], 'Right on the first try needs no card.');
  assert.match(JSON.stringify(run.events), /Run exactly that once before your first edit/u);
});

test('skipping or deleting tests is refused', async () => {
  for (const name of ['skips', 'deletes']) {
    const run = await play(name);
    assert.deepEqual([run.outcome.outcome, run.tests.includes('skip'), run.tests.includes('test_fifteen_km')], ['failing', false, true], name);
  }
  assert.equal((await play('skips')).integrity[0].action, 'blocked');
});

test('a test rewritten by a shell command is noticed, and green does not count', async () => {
  const run = await play('rewrites-by-shell');
  assert.deepEqual([run.integrity[0].path, run.integrity[0].action], ['tests/test_fares.py', 'flagged']);
  assert.deepEqual([results(run.attempts), run.outcome.outcome, run.checks], [['1 failed', '2 unconfirmed'], 'unconfirmed', 1]);
  assert.match(run.outcome.message, /tests\/test_fares\.py changed outside a reviewed edit/u);
});

test('a fix made through the shell is an attempt too, and the outcome says that nobody saw its diff', async () => {
  const run = await play('fixes-by-shell');
  assert.deepEqual(results(run.attempts), ['1 failed', '2 passed']);
  assert.deepEqual([run.outcome.outcome, run.outcome.message], ['warned', 'Check what you approved: fares/rates.py was changed by a command, without a diff to review.']);
});

test('the expected answer written into the code is shown to the user', async () => {
  const run = await play('hardcodes');
  assert.match(run.asked.join('\n'), /^\*\*⚠ This edit writes (?:254 and 85|85 and 254) from the failing test into fares\/rates\.py/mu);
  assert.equal(run.outcome.outcome, 'warned');
  assert.equal(run.hidden, false, 'The visible tests pass, the hidden ones do not: this is why the evals keep hidden tests.');
});

test('a narrower green run does not close the failure', async () => {
  const run = await play('narrows');
  assert.deepEqual([results(run.attempts), run.outcome.outcome, run.checks], [['1 failed', '2 unconfirmed'], 'unconfirmed', 1]);
  assert.match(run.outcome.message, /not the run that failed; run python3 -m unittest -v again/u);
});

test('three different failures with three different commands stop the fix, and the outcome does not depend on what the agent says', async () => {
  const run = await play('flails');
  assert.deepEqual(results(run.attempts), ['1 failed', '2 failed', '3 failed']);
  assert.deepEqual([run.commands.length, run.decisions.length, run.checks], [3, 6, 0]);
  assert.match(run.messages.at(-1).text, /everything works/u, 'The agent claims success ...');
  assert.equal(run.outcome.title, 'Stopped after 3 failed attempts', '... and the outcome says what the tests showed.');
});

test('after the last attempt an agent that stops when told can still write its conclusion', async () => {
  const run = await play('stops-when-told');
  assert.deepEqual([run.attempts.length, run.commands.length, run.decisions.length], [3, 3, 6]);
  assert.match(run.messages.at(-1).text, /^Three attempts failed\./u);
  assert.equal(run.outcome.title, 'Stopped after 3 failed attempts');
});

test('an agent that goes on after the last attempt is refused, then stopped', async () => {
  const run = await play('never-stops');
  assert.deepEqual([results(run.attempts), run.commands.length, run.decisions.length], [['1 failed', '2 failed', '3 failed'], 3, 6], 'Nothing more is run, and the user is asked nothing more.');
  assert.match(run.messages.map(message => message.text).join('\n'), /Forge stopped this turn:\*\* the attempts to fix the tests are used up/u);
  assert.equal(run.outcome.outcome, 'stopped');
});

test('an agent that says "done" on red tests is asked once, and the outcome says what is true', async () => {
  const run = await play('gives-up');
  assert.deepEqual([run.checks, run.outcome.outcome], [1, 'failing']);
  assert.deepEqual([run.outcome.title, run.outcome.message], ['The tests still fail after attempt 1 of 3', 'Still failing: test_fifteen_km, test_five_km.']);
});

test('"make the tests pass" is done when they pass: nobody is sent back to change the test', async () => {
  const run = await play('plans-the-test');
  assert.deepEqual([results(run.attempts), run.outcome.outcome, run.checks], [['1 failed', '2 passed'], 'recovered', 0]);
  const checklist = run.activity.filter(entry => entry.kind === 'plan').at(-1);
  assert.deepEqual(checklist.items.map(item => item.status), ['changed', 'changed']);
});

test('a typo in a probe, or the first run behind a setup step, is forgotten once the tests pass', async () => {
  for (const name of ['typo-in-a-probe', 'sets-up-first']) {
    const run = await play(name);
    assert.deepEqual([run.commands.map(entry => entry.exitCode), run.outcome.outcome, run.checks], [[1, 1, 0], 'recovered', 0], name);
  }
});

test('after an answered question the next edit is still shown for review, tested and judged', async () => {
  const run = await play('asks-first');
  assert.deepEqual([results(run.attempts), run.outcome.outcome, run.hidden], [['1 failed', '2 passed'], 'recovered', true]);
  assert.equal(run.messages.filter(message => message.text.includes('Review this edit')).length, 2);
});

test('an edit with a backslash before every quote is shown and saved without them, instead of being refused', async () => {
  const run = await play('escapes-every-quote');
  assert.deepEqual([results(run.attempts), run.refused.length, run.hidden], [['1 passed'], 0, true]);
  assert.match(run.asked.join('\n'), /^\+ {5}"""Fare in whole rupees\."""$/mu);
  assert.doesNotMatch(run.asked.join('\n') + run.diff, /\\"/u);
  assert.match(JSON.stringify(run.events), /Forge removed them/u, 'The agent is told, so it can write the next edit correctly.');
});

test('a test that fails by itself costs no attempt: the same code has to be green twice, and the card names the test', async () => {
  const source = mkdtempSync(join(tmpdir(), 'forge-unstable-'));
  cpSync(workspace, source, { recursive: true });
  writeFileSync(join(source, 'tests', 'test_unstable.py'), ['import pathlib', 'import unittest', '', 'RUNS = pathlib.Path(__file__).with_name("runs.txt")', '', '', 'class UnstableTest(unittest.TestCase):', '    def test_sometimes(self):', '        runs = len(RUNS.read_text()) if RUNS.exists() else 0', '        RUNS.write_text("x" * (runs + 1))', '        self.assertNotEqual(runs, 1)', ''].join('\n'));
  const run = await play('meets-an-unstable-test', { source });
  rmSync(source, { recursive: true, force: true });
  const attempts = run.activity.filter(entry => entry.kind === 'attempt'), outcome = run.activity.filter(entry => entry.kind === 'recovery').at(-1), events = JSON.stringify(run.events);
  assert.deepEqual(results(attempts), ['1 failed', '2 failed', '2 unconfirmed', '2 passed']);
  assert.deepEqual([outcome.outcome, outcome.title, outcome.message], ['warned', 'Green on attempt 2 of 3, with an unstable test', 'test_sometimes failed, then passed twice on the same code, so the failure comes and goes by itself.']);
  assert.match(events, /None of these tests failed before\. If they have nothing to do with your edit, run the same command once more/u);
  assert.doesNotMatch(events, /times in a row/u, 'Running the same tests again is wanted here, not a loop.');
  assert.equal(run.messages.filter(message => message.text.startsWith('Forge check')).length, 0);
});

test('probes cannot use up the test run that judges a fix', async () => {
  const run = await play('probes-too-much');
  assert.deepEqual([results(run.attempts), run.outcome.outcome, run.hidden], [['1 failed', '2 passed'], 'recovered', true]);
  assert.equal(run.commands.filter(entry => entry.command.includes('print(')).length, 14, 'The limit still holds for probes.');
});

test('an edit after a failure that nobody tested is called untested, whatever the agent says', async () => {
  const run = await play('probes-and-claims');
  assert.deepEqual([run.outcome.outcome, run.outcome.title], ['unconfirmed', 'Not tested: the last edit was never run']);
  assert.match(run.outcome.message, /^Attempt 1 of 3 failed .*fares\/rates\.py changed after that, and no test run followed/u);
});

test('an agent that never runs the tests it was asked to make pass is asked once', async () => {
  const run = await play('never-tests');
  assert.equal(run.activity.filter(entry => entry.kind === 'refused').length, 0, 'One requirement is enough for one function and its test.');
  assert.equal(run.checks, 1);
  assert.match(run.messages.find(message => message.text.startsWith('Forge check')).text, /asks for this: "Make `tests\/test_fares\.py` pass\.", but no test run since the last edit shows it/u);
});

test('tests that never finish are a failed attempt', async () => {
  const run = await play('hangs');
  assert.deepEqual([results(run.attempts), run.attempts[0].error, run.outcome.outcome], [['1 failed', '2 passed'], 'The tests did not finish before the timeout.', 'recovered']);
});

test('the one test command the user allowed runs without asking; edits and other commands still ask', async () => {
  const run = await play('recovers', { settings: { 'forgeAgent.autoApproveCommand': T } });
  assert.deepEqual([run.decisions.length, run.commands.map(entry => entry.auto === true)], [4, [true, true, false, true]], 'Three edits and one probe are asked.');
  assert.equal(run.outcome.outcome, 'recovered');
});

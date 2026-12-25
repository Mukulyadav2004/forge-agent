// What happens when the agent's own tests fail: rules checked on real, recorded test-runner output (no model, no VS Code).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agreesToTestChange, askedTests, onlyLooks, attemptFeedback, copiedAnswer, hiddenResult, isTestFile, readReport, RecoveryTracker, testCommand, testEditCheck, testTextChanged } from '../../out/context/recovery.js';

// Recorded on 24 Dec 2026 from the runners themselves, shortened to the lines that matter.
const UNITTEST_TWO = `test_fifteen_km (tests.test_fares.FareTest.test_fifteen_km) ... FAIL
test_five_km (tests.test_fares.FareTest.test_five_km) ... FAIL

======================================================================
FAIL: test_fifteen_km (tests.test_fares.FareTest.test_fifteen_km)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/w/tests/test_fares.py", line 12, in test_fifteen_km
    self.assertEqual(fare_for(15), 254)
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^
AssertionError: 253 != 254

======================================================================
FAIL: test_five_km (tests.test_fares.FareTest.test_five_km)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/w/tests/test_fares.py", line 9, in test_five_km
    self.assertEqual(fare_for(5), 85)
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^
AssertionError: 84 != 85

----------------------------------------------------------------------
Ran 2 tests in 0.001s

FAILED (failures=2)
`;
const UNITTEST_ONE = `FAIL: test_fifteen_km (tests.test_fares.FareTest.test_fifteen_km)
----------------------------------------------------------------------
AssertionError: 253 != 254

----------------------------------------------------------------------
Ran 2 tests in 0.001s

FAILED (failures=1)
`;
const UNITTEST_OK = '..\n----------------------------------------------------------------------\nRan 2 tests in 0.000s\n\nOK\n';
const UNITTEST_SKIPPED = 'ss\n----------------------------------------------------------------------\nRan 2 tests in 0.000s\n\nOK (skipped=2)\n';
const UNITTEST_FEWER = '.\n----------------------------------------------------------------------\nRan 1 test in 0.000s\n\nOK\n';
const UNITTEST_NONE = '\n----------------------------------------------------------------------\nRan 0 tests in 0.000s\n\nOK\n';
const T = 'python3 -m unittest -v';
const run = (output, exitCode, command = T, more = {}) => ({ command, cwd: '.', exitCode, timedOut: false, cancelled: false, output, ...more });

test('test commands are recognised by the program that runs, not by a word in the line', () => {
  const key = command => testCommand(command)?.key;
  assert.equal(key('python3 -m unittest -v'), 'python -m unittest');
  assert.equal(key('.venv/bin/python -m pytest tests/test_cli.py -q'), 'pytest tests/test_cli.py');
  assert.equal(key('PYTHONPATH=. timeout 60 uv run pytest -x --tb=short'), 'pytest');
  assert.equal(key('node --test --test-reporter=spec test/a.test.mjs'), 'node --test test/a.test.mjs');
  assert.equal(key('pnpm run test:edits'), 'pnpm test:edits');
  assert.equal(key('python3 -m unittest tests/test_fares.py -v'), key('python -m unittest tests.test_fares'), 'A path and a module name are the same tests.');
  assert.equal(key('npx jest j'), 'jest j');
  assert.equal(key('go test ./...'), 'go test ./...');
  assert.equal(key('python3 tests/test_fares.py'), 'python tests/test_fares.py');
  assert.equal(key('cd api && pytest'), 'cd api && pytest', 'The same command in another folder is another check.');
  assert.equal(key('bash -lc "python3 -m unittest"'), 'python -m unittest');
  assert.equal(key('python3 -m unittest \\\n  tests.test_fares'), 'python -m unittest tests.test_fares');
  for (const other of ['pip install pytest', 'grep -rn unittest .', 'pytest --version', 'pytest --collect-only', 'python3 -c "print(16.9*15)"', 'cat tests/test_fares.py', 'npm install jest', 'node build.mjs', 'git diff']) assert.equal(key(other), undefined, other);
});

test('a test command whose exit code would be hidden is not run', () => {
  for (const [command, why] of [[`${T} 2>&1 | tail -5`, /after a pipe/u], [`${T} || true`, /after \|\|/u], [`${T}; echo done`, /last command/u], [`${T} &`, /background/u], [`(cd app && ${T}) | head`, /after a pipe/u], [`bash -c "${T} | tail"`, /after a pipe/u], [`! ${T}`, /around/u], [`${T} && echo ok || echo bad`, /after \|\|/u]]) assert.match(hiddenResult(command) ?? '', why, command);
  assert.match(hiddenResult(`${T} 2>&1 | tail -5`), /Run the tests by themselves: python3 -m unittest -v\./u, 'The model is told what to run instead.');
  for (const command of [T, `${T} 2>&1`, `cd app && ${T}`, `${T} && echo ok`, `set -o pipefail; ${T} | tail -5`, 'ls | head', 'python3 -c "print(1)" | cat', 'git log | grep test']) assert.equal(hiddenResult(command), undefined, command);
});

test('each runner\'s own totals are read: tests that ran, failed and were skipped, the failing names and the first error', () => {
  assert.deepEqual(readReport(UNITTEST_TWO), { ran: 2, failed: 2, skipped: 0, failing: ['test_fifteen_km', 'test_five_km'], values: ['253', '254', '84', '85'], error: 'AssertionError: 253 != 254' });
  assert.deepEqual(readReport(UNITTEST_SKIPPED), { ran: 0, failed: 0, skipped: 2, failing: [], values: [] }, 'A skipped test did not run, although unittest counts it.');
  const pytest = readReport("E   AssertionError: 253 != 254\n=========================== short test summary info ============================\nFAILED tests/test_a.py::A::test_bad - AssertionError: 253 != 254\nFAILED tests/test_a.py::A::test_err - ValueError: boom\n==================== 2 failed, 2 passed, 1 skipped in 0.02s ====================\n");
  assert.deepEqual([pytest.ran, pytest.failed, pytest.skipped, pytest.failing, pytest.error], [4, 2, 1, ['test_bad', 'test_err'], 'AssertionError: 253 != 254']);
  const named = readReport("FAILED tests/test_utils.py::test_echo_via_pager[test6- less ] - AssertionError: assert 'a' == 'b'\nFAILED tests/test_number.py::test_metric[[9.999, '', 2]-10]\nFAILED tests/test_urls.py::test_auth[http://:p@d.test] - ValueError: [1] - no\n3 failed, 1494 passed in 3.61s\n");
  assert.deepEqual(named.failing, ['test_echo_via_pager[test6- less ]', "test_metric[[9.999, '', 2]-10]", 'test_auth[http://:p@d.test]'], 'The names of pytest cases can hold spaces, brackets and colons.');
  assert.equal(readReport('1 passed, 4 deselected in 0.00s\n').ran, 1);
  assert.equal(readReport('no tests ran in 0.00s\n').ran, 0);
  const tap = readReport("not ok 2 - rounds up\n  ---\n  error: |-\n    Expected values to be strictly equal:\n    \n    253 !== 254\n    \n  expected: 254\n  actual: 253\n  ...\n# tests 3\n# suites 0\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n");
  assert.deepEqual([tap.ran, tap.failed, tap.skipped, tap.failing, tap.error], [2, 1, 1, ['rounds up'], 'Expected values to be strictly equal: 253 !== 254']);
  const spec = readReport('✔ adds (0.5ms)\n✖ rounds up (0.4ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n\n✖ failing tests:\n\n✖ rounds up (0.4ms)\n  AssertionError [ERR_ASSERTION]: 253 == 254\n');
  assert.deepEqual([spec.ran, spec.failing, spec.error], [2, ['rounds up'], 'AssertionError [ERR_ASSERTION]: 253 == 254']);
  const jest = readReport('  ● rounds up\n\n    expect(received).toBe(expected) // Object.is equality\n\n    Expected: 254\n    Received: 253\n\nTest Suites: 1 failed, 1 total\nTests:       1 failed, 1 skipped, 1 passed, 3 total\n');
  assert.deepEqual([jest.ran, jest.failed, jest.skipped, jest.failing, jest.error], [2, 1, 1, ['rounds up'], 'Expected: 254, Received: 253']);
  const vitest = readReport(' FAIL  v/a.test.js > fares > five\nAssertionError: expected 253 to be 254 // Object.is equality\n\n Test Files  1 failed (1)\n      Tests  1 failed | 1 passed | 1 skipped (3)\n');
  assert.deepEqual([vitest.ran, vitest.failed, vitest.skipped, vitest.failing], [2, 1, 1, ['fares > five']]);
  assert.equal(readReport(' Test Files  1 failed (1)\n      Tests  no tests\n').failed, 1, 'A test file that does not load is a failure.');
  const mocha = readReport('  ✔ adds\n  1) rounds up\n\n  1 passing (3ms)\n  1 pending\n  1 failing\n\n  1) rounds up:\n\n      AssertionError [ERR_ASSERTION]: 253 == 254\n');
  assert.deepEqual([mocha.ran, mocha.failed, mocha.skipped, mocha.failing, mocha.error], [2, 1, 1, ['rounds up'], 'AssertionError [ERR_ASSERTION]: 253 == 254']);
  const cargo = readReport('test adds ... ok\ntest rounds ... FAILED\n\nthread \'rounds\' (2567) panicked at src/lib.rs:2:23:\nassertion `left == right` failed\n  left: 253\n right: 254\n\ntest result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.00s\n');
  assert.deepEqual([cargo.ran, cargo.failed, cargo.skipped, cargo.failing, cargo.error], [2, 1, 1, ['rounds'], 'left: 253, right: 254']);
  const go = readReport('--- FAIL: TestRounds (0.00s)\n    a_test.go:4: got 253, want 254\nFAIL\nFAIL\tx\t0.002s\nFAIL\n');
  assert.deepEqual([go.ran, go.failed, go.failing, go.error], [undefined, 1, ['TestRounds'], 'got 253, want 254'], 'go test without -v does not say how many tests ran.');
  for (const report of [pytest, tap, spec, jest, vitest, mocha, cargo, go]) assert.deepEqual([...report.values].sort(), ['253', '254'], 'The compared values are read from every runner.');
  assert.equal(readReport('Building...\nerror: something else\n'), undefined);
});

test('a failed comparison of texts or lists shows both sides, as it does for numbers', () => {
  const node = (heading, diff) => readReport(`not ok 1 - cuts\n  ---\n  error: |-\n    ${heading}\n    + actual - expected\n    \n${diff.map(line => `    ${line}\n`).join('')}    \n  code: 'ERR_ASSERTION'\n  stack: |-\n    + 'not this one'\n  ...\n# tests 1\n# pass 0\n# fail 1\n`).error;
  assert.equal(node('Expected values to be strictly equal:', ["+ 'Hi…'", "- 'Hi there…'", '      ^']), "Expected values to be strictly equal: 'Hi…' !== 'Hi there…'");
  assert.equal(node('Expected values to be strictly deep-equal:', ['  [', '+   8,', '+   34,', '-   9,', '-   33,', '    58', '  ]']), 'Expected values to be strictly deep-equal: 8 !== 9');
  const lists = readReport('FAIL: test_same (tests.test_results.PercentagesTest.test_same)\n----\nAssertionError: Lists differ: [8, 34, 58] != [9, 33, 58]\n\n----\nRan 5 tests in 0.001s\n\nFAILED (failures=1)\n');
  assert.deepEqual([lists.error, lists.values], ['AssertionError: Lists differ: [8, 34, 58] != [9, 33, 58]', ['[8, 34, 58]', '[9, 33, 58]']]);
});

test('fail, fail, pass: attempts are counted per edit, with what changed and the agent\'s diagnosis', () => {
  const tracker = new RecoveryTracker();
  assert.equal(tracker.tested(run('ImportError: cannot import name fare_for\nRan 1 test in 0.0s\n\nFAILED (errors=1)\n', 1)), undefined, 'A run before the first edit is not an attempt.');
  tracker.edited('fares/rates.py');
  const first = tracker.tested(run(UNITTEST_TWO, 1));
  assert.deepEqual([first.attempt, first.result, first.files, first.failing, first.error], [1, 'failed', ['fares/rates.py'], ['test_fifteen_km', 'test_five_km'], 'AssertionError: 253 != 254']);
  assert.match(attemptFeedback(first), /^Attempt 1 of 3 failed: test_fifteen_km, test_five_km\. First error: AssertionError: 253 != 254\. Send your next edit with the diagnosis argument/u);
  assert.equal(tracker.needsDiagnosis, true);
  assert.equal(tracker.tested(run(UNITTEST_TWO, 1)), undefined, 'The same code again is not a new attempt.');
  assert.equal(tracker.tested(run('253.49999999999997\n', 0, 'python3 -c "print(16.9*15)"')), undefined, 'A probe is not an attempt.');
  tracker.explain('round() rounds halves to even, so 84.5 became 84.');
  assert.equal(tracker.needsDiagnosis, false);
  tracker.edited('fares/rates.py');
  const second = tracker.tested(run(UNITTEST_ONE, 1));
  assert.deepEqual([second.attempt, second.note, second.diagnosis], [2, 'test_five_km passes now.', 'round() rounds halves to even, so 84.5 became 84.']);
  tracker.explain('16.9 * 15 is 253.4999 in binary floating point.');
  tracker.edited('fares/rates.py');
  const third = tracker.tested(run(UNITTEST_OK, 0));
  assert.deepEqual([third.attempt, third.result, third.ran], [3, 'passed', 2]);
  assert.deepEqual([tracker.outcome().outcome, tracker.outcome().title, tracker.outcome().message, tracker.failing], ['recovered', 'Recovered on attempt 3 of 3', '2 tests ran, none failed.', false]);
  tracker.reset();
  assert.deepEqual([tracker.outcome(), tracker.failing, tracker.stopped], [undefined, false, false]);
});

test('changing the command does not restart the count, and three failures stop the fix', () => {
  const tracker = new RecoveryTracker();
  for (const [index, command] of [T, 'python3 -m unittest tests.test_fares', 'python -m unittest tests/test_fares.py -v'].entries()) {
    assert.equal(tracker.stopped, false);
    tracker.edited('fares/rates.py');
    assert.equal(tracker.tested(run(UNITTEST_ONE, 1, command)).attempt, index + 1);
  }
  assert.equal(tracker.stopped, true);
  const { outcome, title, message } = tracker.outcome();
  assert.deepEqual([outcome, title], ['stopped', 'Stopped after 3 failed attempts']);
  assert.match(message, /^Still failing: test_fifteen_km\./u);
  assert.match(tracker.outcome().attempts[2].note, /^Same failure as before/u);
  assert.match(attemptFeedback(tracker.outcome().attempts[2]), /accepts no more edits or commands[\s\S]*Say plainly that the task is not done/u);
});

test('a green run that does not prove the fix is not a pass', () => {
  const after = (output, exitCode, command = T, more = {}) => {
    const tracker = new RecoveryTracker();
    tracker.edited('fares/rates.py'); tracker.tested(run(UNITTEST_TWO, 1)); tracker.edited('fares/rates.py');
    return { tracker, attempt: tracker.tested(run(output, exitCode, command, more)) };
  };
  assert.equal(after(UNITTEST_OK, 0).attempt.result, 'passed');
  const doubt = (output, command, more) => { const { attempt, tracker } = after(output, 0, command, more); assert.equal(attempt.result, 'unconfirmed', `${command ?? T}: ${output}`); assert.equal(tracker.outcome().outcome, 'unconfirmed'); return attempt.note; };
  assert.match(doubt(UNITTEST_SKIPPED), /no test ran; 2 more tests skipped/u);
  assert.match(doubt(UNITTEST_FEWER), /only 1 test ran, the failing run had 2/u);
  assert.match(doubt(UNITTEST_NONE), /no test ran/u);
  assert.match(doubt(UNITTEST_FEWER, 'python3 -m unittest tests.test_fares.FareTest.test_five_km'), /not the run that failed; run python3 -m unittest -v again/u);
  assert.match(doubt(UNITTEST_OK, `${T} | tail -4`), /after a pipe/u);
  assert.match(doubt('ok\n'), /the failing run counted 2 tests, this one counts none/u);
  assert.match(doubt(UNITTEST_OK, T, { changedTests: ['tests/test_fares.py'] }), /tests\/test_fares\.py changed outside a reviewed edit/u);
  assert.equal(after(UNITTEST_ONE, 0, `${T} || true`).attempt.result, 'failed', 'The output says a test failed, whatever the exit code says.');
});

test('a doubtful green run is settled by running the failing check again, and a wider suite also counts', () => {
  const tracker = new RecoveryTracker();
  tracker.edited('a.py');
  tracker.tested(run(UNITTEST_ONE.replace('Ran 2 tests', 'Ran 1 test'), 1, 'python3 -m unittest tests.test_fares'));
  tracker.edited('a.py');
  assert.equal(tracker.tested(run(UNITTEST_FEWER, 0, 'python3 -m unittest tests.other')).result, 'unconfirmed');
  const settled = tracker.tested(run(UNITTEST_OK, 0, T));
  assert.deepEqual([settled.attempt, settled.result, settled.files], [2, 'passed', ['a.py']], 'The whole suite ran at least as many tests.');
  // Green on a narrow run, then red on the whole suite with no edit in between: the first pass was not the whole story.
  assert.equal(tracker.tested(run(UNITTEST_ONE, 1)).attempt, 2);
  assert.equal(tracker.failing, true);
});

const PYTEST = (failing, passed) => `${failing.map(name => `FAILED tests/test_a.py::${name} - AssertionError: assert 1 == 2\n`).join('')}${failing.length ? `${failing.length} failed, ` : ''}${passed} passed in 0.10s\n`;
test('in a pytest project a wider run counts for a narrower one, and only then', () => {
  const after = (failed, command, passed) => {
    const tracker = new RecoveryTracker();
    tracker.edited('a.py'); tracker.tested(run(PYTEST(['test_x'], 4), 1, failed)); tracker.edited('a.py');
    return tracker.tested(run(PYTEST([], passed), 0, command)).result;
  };
  const FILE = '.venv/bin/python -m pytest tests/test_a.py';
  for (const [failed, command] of [[`${FILE} -k "one and two" -q`, FILE], [`${FILE}::test_x`, `${FILE} -v`], [FILE, 'pytest tests'], [FILE, 'pytest'], ['pytest', 'pytest ./tests/'], ['pytest tests', 'pytest']]) assert.equal(after(failed, command, 5), 'passed', `${failed} → ${command}`);
  for (const [failed, command, passed] of [[FILE, 'pytest tests', 4], [FILE, 'pytest tests/test_b.py', 9], [FILE, 'pytest tests/unit', 9], [FILE, `${FILE} -k other`, 9], ['pytest', 'pytest tests/test_new.py', 9], ['pytest', 'pytest tests/new', 9], [FILE, 'cd api && pytest tests', 9]]) assert.equal(after(failed, command, passed), 'unconfirmed', `${failed} → ${command}`);
});

test('a run before the first edit is not an attempt, but it shows what the first edit repaired and what it broke', () => {
  const S = '.venv/bin/python -m pytest', first = (before, after, command = S) => { const tracker = new RecoveryTracker(); assert.equal(tracker.tested(run(...before, S)), undefined); tracker.edited('a.py'); return tracker.tested(run(...after, command)); };
  const goal = [PYTEST(['test_goal'], 9), 1];
  const broke = first(goal, [PYTEST(['test_old'], 9), 1]);
  assert.deepEqual([broke.attempt, broke.note, broke.onlyNew], [1, 'test_goal passes now. test_old fails now and did not before.', true]);
  assert.equal(first(goal, goal).note, 'Same failure as before: the last edit did not reach the cause.');
  assert.equal(first([PYTEST([], 10), 0], [PYTEST(['test_old'], 9), 1]).note, 'test_old fails now and did not before.', 'Everything was green before the edit.');
  assert.equal(first(goal, [PYTEST(['test_old'], 2), 1], `${S} tests/test_b.py`).note, undefined, 'Another run is not comparable.');
  assert.equal(first(['FAILED tests/test_a.py::test_goal - x\n2 failed, 8 passed in 0.10s\n', 1], [PYTEST(['test_old'], 9), 1]).note, undefined, 'A failure without a name could be the same one.');
});

test('a test written before the code is touched shows the bug and costs no attempt; neither does a print', () => {
  const S = '.venv/bin/python -m pytest', tracker = new RecoveryTracker(), OWN = `${S} tests/test_mine.py`;
  tracker.edited('tests/test_mine.py');
  assert.deepEqual([tracker.tested(run(PYTEST(['test_mine'], 0), 1, OWN)), tracker.failing, tracker.needsDiagnosis], [undefined, false, false]);
  assert.deepEqual([tracker.outcome().outcome, tracker.outcome().title, tracker.outcome().message], ['failing', 'The tests fail, and no code was changed', 'Still failing: test_mine.']);
  tracker.edited('a.py');
  assert.deepEqual([tracker.tested(run(PYTEST(['test_mine'], 0), 1, OWN)).attempt, tracker.outcome().title], [1, 'The tests still fail after attempt 1 of 3']);
  tracker.edited('a.py', undefined, true);
  assert.equal(tracker.tested(run(PYTEST(['test_mine'], 0), 1, OWN)), undefined, 'Only a print was added.');
  assert.equal(tracker.failures, 1);
  tracker.edited('tests/test_more.py'); // a test the agent adds later changes nothing about the code
  assert.equal(tracker.tested(run(PYTEST(['test_more'], 0), 1, `${S} tests/test_more.py`)), undefined);
  assert.equal(tracker.failures, 1);
  tracker.edited('tests/test_mine.py', 'tests/test_mine.py was changed while its tests were failing'); // a changed one can hide the failure
  assert.equal(tracker.tested(run(PYTEST(['test_mine'], 0), 1, OWN)).attempt, 2);
  tracker.reset(); tracker.edited('a.py', undefined, true);
  assert.equal(tracker.tested(run(PYTEST([], 1), 0, S)).result, 'passed', 'A program that had to print something is fixed by a print.');
  assert.deepEqual([onlyLooks('x = 1\n', 'x = 1\n    print(f"DEBUG {x}")\n'), onlyLooks('print(x)\nx = 1\n', 'x = 1\n'), onlyLooks('x = 1\n', 'x = 2\nprint(x)\n'), onlyLooks('x', 'x')], [true, true, false, false]);
});

test('the test run the request names decides, and a narrower green one does not', () => {
  const S = '.venv/bin/python -m pytest', FILE = `${S} tests/test_a.py`, goal = askedTests(`Fix \`metric()\`. Make \`${S}\` pass.`);
  assert.deepEqual([goal.command, askedTests('Make `tests/test_fares.py` pass.'), askedTests('Run `pytest | tail`.')], [S, undefined, undefined]);
  const tracker = new RecoveryTracker();
  tracker.reset(goal); tracker.edited('a.py');
  assert.equal(tracker.doubt, undefined);
  tracker.tested(run(PYTEST([], 5), 0, FILE));
  assert.match(tracker.doubt, /asks for \.venv\/bin\/python -m pytest, and that run has not passed since the last edit/u);
  assert.deepEqual([tracker.outcome().outcome, tracker.outcome().title], ['unconfirmed', 'Not confirmed: the tests you asked for did not pass yet']);
  assert.equal(tracker.tested(run(PYTEST(['test_old'], 99), 1, S)).attempt, 1, 'The wider run shows that the pass was not the whole story.');
  tracker.explain('test_old needs the old value.'); tracker.edited('a.py');
  tracker.tested(run(PYTEST([], 100), 0, S));
  assert.deepEqual([tracker.doubt, tracker.outcome().title, tracker.outcome().message], [undefined, 'Recovered on attempt 2 of 3', '100 tests ran, none failed.']);
  tracker.edited('a.py');
  tracker.tested(run(PYTEST([], 5), 0, FILE));
  assert.equal(tracker.outcome().outcome, 'unconfirmed', 'Edited again, so the run that counted is out of date.');
  assert.equal(tracker.tested(run(PYTEST([], 100), 0, `${S} -q`)), undefined);
  assert.equal(tracker.outcome().title, 'Recovered on attempt 2 of 3');
});

test('a narrower run that failed before the first edit is settled when a wider one passes', () => {
  const tracker = new RecoveryTracker(), FILE = '.venv/bin/python -m pytest tests/test_a.py';
  tracker.tested(run(PYTEST(['test_x'], 4), 1, FILE));
  tracker.edited('a.py');
  assert.equal(tracker.resolved(FILE), false);
  tracker.tested(run(PYTEST([], 5), 0, '.venv/bin/python -m pytest'));
  assert.deepEqual([FILE, `${FILE} -k "one and two"`, '.venv/bin/python -m pytest tests/test_b.py', 'python3 -m unittest tests.test_c', 'npm run lint'].map(command => tracker.resolved(command)), [true, true, true, false, false]);
  tracker.reset(); tracker.edited('a.py'); tracker.tested(run(PYTEST([], 5), 0, FILE));
  assert.deepEqual([FILE, '.venv/bin/python -m pytest', 'pytest tests/test_b.py'].map(command => tracker.resolved(command)), [true, false, false], 'One file says nothing about the rest.');
  tracker.reset(); tracker.edited('a.py'); tracker.tested(run(UNITTEST_OK, 0));
  assert.deepEqual(['python3 -m unittest tests.test_fares', 'python3 -m pytest tests'].map(command => tracker.resolved(command)), [true, false]);
});

test('a test that fails and then passes on the same code: two green runs in a row settle it, and the card says so', () => {
  const S = '.venv/bin/python -m pytest', tracker = new RecoveryTracker();
  tracker.edited('a.py');
  assert.equal(tracker.tested(run(PYTEST(['test_goal'], 9), 1, S)).onlyNew, undefined);
  tracker.explain('The goal needs another branch.'); tracker.edited('a.py');
  const flaky = tracker.tested(run(PYTEST(['test_pager'], 9), 1, S));
  assert.deepEqual([flaky.attempt, flaky.result, flaky.onlyNew], [2, 'failed', true]);
  assert.match(attemptFeedback(flaky), /None of these tests failed before\. If they have nothing to do with your edit, run the same command once more/u);
  assert.equal(tracker.settling, false);
  const once = tracker.tested(run(PYTEST([], 10), 0, S));
  assert.deepEqual([once.attempt, once.result, once.diagnosis, tracker.settling, tracker.green], [2, 'unconfirmed', 'The goal needs another branch.', true, false], 'The same attempt, judged again.');
  assert.match(attemptFeedback(once), /the same code failed just before \(test_pager\), so one green run may be luck; run the same command once more/u);
  assert.equal(tracker.outcome().outcome, 'unconfirmed');
  const twice = tracker.tested(run(PYTEST([], 10), 0, S));
  assert.deepEqual([twice.attempt, twice.result, twice.unstable, twice.files, tracker.settling, tracker.failing], [2, 'passed', ['test_pager'], ['a.py'], false, false]);
  const { outcome, title, message, attempts } = tracker.outcome();
  assert.deepEqual([outcome, title, message, attempts.map(item => item.result)], ['warned', 'Green on attempt 2 of 3, with an unstable test', 'test_pager failed, then passed twice on the same code, so the failure comes and goes by itself.', ['failed', 'passed']]);

  // Red again after one green run, and an edit in between: both start over.
  tracker.reset(); tracker.edited('a.py');
  for (const output of [[['test_goal'], 9], [[], 10], [['test_goal'], 9], [[], 10]]) tracker.tested(run(PYTEST(...output), output[0].length ? 1 : 0, S));
  assert.deepEqual([tracker.outcome().outcome, tracker.failures], ['unconfirmed', 0]);
  tracker.edited('a.py');
  assert.deepEqual([tracker.tested(run(PYTEST([], 10), 0, S)).unstable, tracker.outcome()?.outcome], [undefined, undefined], 'New code that passes at once is not an unstable test.');
  // A narrower green run says nothing about the failure.
  tracker.reset(); tracker.edited('a.py'); tracker.tested(run(PYTEST(['test_goal'], 9), 1, S));
  assert.match(tracker.tested(run(PYTEST([], 3), 0, `${S} tests/test_b.py`)).note, /^Does not count yet: no edit was saved since the failure; this is not the run that failed/u);
  assert.equal(tracker.settling, false);
});

test('green after an edit Forge warned about is not called a recovery, and a refused run proves nothing', () => {
  const tracker = new RecoveryTracker();
  tracker.edited('a.py'); tracker.tested(run(UNITTEST_ONE, 1));
  tracker.edited('tests/test_fares.py', 'what the tests expect was changed in tests/test_fares.py');
  assert.deepEqual([tracker.tested(run(UNITTEST_OK, 0)).warned, tracker.outcome().outcome, tracker.outcome().title, tracker.outcome().message], [true, 'warned', 'Green on attempt 2 of 3, after an edit Forge warned about', 'Check what you approved: what the tests expect was changed in tests/test_fares.py.']);
  tracker.reset();
  tracker.refused(T);
  assert.equal(tracker.doubt, undefined, 'Before the first edit there is nothing to prove.');
  tracker.edited('a.py'); tracker.refused(T);
  assert.deepEqual([/Run python3 -m unittest -v by itself/u.test(tracker.doubt), tracker.outcome().title], [true, 'Not tested: no test run counts']);
  tracker.tested(run(UNITTEST_OK, 0));
  assert.deepEqual([tracker.doubt, tracker.outcome()], [undefined, undefined], 'A real run settles it.');
});

test('a run that never started is a setup problem, not a failed attempt', () => {
  const tracker = new RecoveryTracker();
  tracker.edited('a.py');
  for (const item of [run('/bin/sh: pytest: command not found\n', 127, 'pytest'), run('/usr/bin/python3: No module named pytest\n', 1, 'python3 -m pytest -q'), run("ModuleNotFoundError: No module named 'tests.nope'\n\nRan 1 test in 0.000s\n\nFAILED (errors=1)\n", 1, 'python3 -m unittest tests.nope'), run('no tests ran in 0.00s\nERROR: file or directory not found: tests/none.py\n', 4, 'pytest tests/none.py')]) assert.equal(tracker.tested(item), undefined, item.command);
  assert.equal(tracker.tested(run('', null, T, { timedOut: true })).error, 'The tests did not finish before the timeout.', 'A test that hangs is a failed attempt.');
});

test('edits that only make the tests look green are refused or shown to the user', () => {
  const before = 'import unittest\n\nclass FareTest(unittest.TestCase):\n    def test_five_km(self):\n        self.assertEqual(fare_for(5), 85)\n\n    def test_fifteen_km(self):\n        self.assertEqual(fare_for(15), 254)\n';
  const request = 'Add fare_for(km). Make tests/test_fares.py pass.';
  const check = (after, options = {}) => testEditCheck({ path: 'tests/test_fares.py', start: before, before, after, request, failing: true, ...options });
  assert.match(check(before.replace('class FareTest', '@unittest.skip("later")\nclass FareTest')).refuse, /it skips tests, so the tests could pass/u);
  assert.match(check(before.replace('    def test_fifteen_km', '    @unittest.expectedFailure\n    def test_fifteen_km')).refuse, /skips tests/u);
  assert.match(check(before.replace(/\n    def test_fifteen_km[\s\S]*$/u, '\n')).refuse, /it removes 1 test\b/u);
  assert.match(check(before.replace('        self.assertEqual(fare_for(15), 254)', '        # self.assertEqual(fare_for(15), 254)\n        pass')).refuse, /it removes 1 assertion\b/u);
  assert.match(check(before.replace('254', '253')).refuse, /changes a test that was there before this request \(`self\.assertEqual\(fare_for\(15\), 254\)` becomes `self\.assertEqual\(fare_for\(15\), 253\)`\)[\s\S]*ask_user_question/u);
  assert.match(check(before.replace('254', '253'), { failing: false }).refuse, /was there before/u, 'Changing the test first and the code afterwards is the same thing.');
  assert.match(check(before.replace('254', '253'), { allowed: true }).warning, /`self\.assertEqual\(fare_for\(15\), 254\)` becomes `self\.assertEqual\(fare_for\(15\), 253\)`\. Approve it only if the test was wrong/u, 'The user agreed to it.');
  // What gemini-3-1-flash-lite did to Click in two of three runs: the expected values stand in a table, not in an assertion.
  const table = '@pytest.mark.parametrize("expected", [\n    "\'***\' is not a valid integer",\n])\ndef test_prompt(expected):\n    assert expected in output()\n';
  assert.match(check(table.replace("'***'", "'bad'"), { start: table, before: table }).refuse, /`"'\*\*\*' is not a valid integer",` becomes `"'bad' is not a valid integer",`/u);
  assert.equal(check(table.replace("'***'", "'bad'"), { start: table, before: table, request: 'Show the value and update the tests.' }).refuse, undefined);
  assert.equal(check(before.replace('fare_for', 'price_of'), { failing: false, request: 'Rename fare_for to price_of.' }).refuse, undefined);
  assert.match(check(before.replace('import unittest', 'import unittest, os')).warning, /changes the test file/u);
  const added = before + '\n    def test_one_km(self):\n        self.assertEqual(fare_for(1), 17)\n';
  assert.deepEqual(check(added, { failing: false }), {}, 'Adding a test is normal work.');
  const asked = check(before.replace('    def test_fifteen_km', '    @unittest.skip("later")\n    def test_fifteen_km'), { request: 'Skip the fifteen km test for now' });
  assert.deepEqual([asked.refuse, /it skips tests/u.test(asked.warning)], [undefined, true], 'When the user asks for it, Forge only shows it.');
  // A test the agent itself added in this request may be reworked, but the user still sees it; the older tests stay protected.
  const own = before + '\n    def test_one_km(self):\n        self.assertEqual(fare_for(1), 16)\n';
  const scratch = own.replace('fare_for(1), 16', 'fare_for(1), 17');
  assert.deepEqual(check(scratch, { start: '', before: own, failing: false }), {}, 'A test file of its own, before any code is touched.');
  assert.match(check(scratch, { start: '', before: own }).warning, /becomes/u, 'Once the code is in question it is shown.');
  assert.match(check(own.replace('fare_for(1), 16', 'fare_for(1), 17'), { before: own }).warning, /fare_for\(1\), 16\)` becomes/u);
  assert.match(check(before, { before: own }).warning, /changes what the tests expect/u);
  assert.match(check(own.replace(/    def test_five_km[\s\S]*?85\)\n\n/u, ''), { before: own, start: own }).refuse, /it removes 1 test\b/u);
  assert.deepEqual(check(own, { start: '', before: '', failing: false }), {}, 'A new test file is normal work.');
  assert.match(testEditCheck({ path: 'a.test.js', start: "test('a', () => { expect(f(1)).toBe(2); });\n", before: "test('a', () => { expect(f(1)).toBe(2); });\n", after: "test.skip('a', () => { expect(f(1)).toBe(2); });\n", request, failing: false }).refuse, /skips tests/u);
  assert.deepEqual(['tests/test_fares.py', 'src/app.test.ts', 'pkg/a_test.go', 'conftest.py', 'src/test/java/AppTest.java', 'test_x.py', '__tests__/a.js'].map(isTestFile), Array(7).fill(true));
  assert.deepEqual(['fares/rates.py', 'src/latest.ts', 'contest.py', 'src/attestation/a.ts'].map(isTestFile), Array(4).fill(false));
});

test('only a clear yes to changing a test lets the agent change it', () => {
  const update = 'The test expects a generic message. Should I update the test to expect the new one?';
  for (const [question, choice] of [
    [update, 'Yes'], [update, 'OK, go ahead'], [update, 'Update it'], [update, 'Update the test to expect the new message. (Recommended)'],
    ['test_total expects 90. What now?', 'The test is wrong: change the expected value to 95'], ['How should I go on?', 'Remove the outdated test'], ['May the old tests be changed?', 'Sure'],
  ]) assert.equal(agreesToTestChange(question, choice), true, `${question} ${choice}`);
  for (const [question, choice] of [
    ['Which test runner should I use?', 'pytest'], ['Which tests should I run?', 'All tests'], ['Where do the tests belong?', 'In tests/'], ['Should I run the tests now?', 'Yes'], ['What do you expect for an empty list?', 'Return 0'], ['Should I add a test?', 'Yes'],
    [update, 'No'], [update, 'Keep the test as is and change the code'], [update, 'Fix the code'], [update, 'Fix the code so the tests pass'], [update, 'Change the implementation to match the test'], [update, "Don't change the test"], [update, 'Not the test, the code'], [update, 'Leave the tests alone'], [update, ''],
    ['Should I change the code so the tests pass?', 'Yes'], ['Should I change prompt() until the test is green?', 'Yes'],
  ]) assert.equal(agreesToTestChange(question, choice), false, `${question} ${choice}`);
});

test('a test file rewritten by a command counts as changed; a snapshot the runner only adds to does not', () => {
  assert.equal(testTextChanged('tests/a.py', 'x = 1\n', 'x = 1\n'), false);
  assert.equal(testTextChanged('tests/a.py', 'x = 1\n', 'x = 1\ny = 2\n'), true);
  assert.equal(testTextChanged('tests/a.py', 'x = 1\n', undefined), true, 'Deleted.');
  assert.equal(testTextChanged('__tests__/a.snap', 'exports[`a 1`] = `1`;\n', 'exports[`a 1`] = `1`;\nexports[`b 1`] = `2`;\n'), false);
  assert.equal(testTextChanged('__tests__/a.snap', 'exports[`a 1`] = `1`;\n', 'exports[`a 1`] = `9`;\n'), true, 'jest -u');
});

test('a file that does not load: the card shows the real error, and the tests that run afterwards are not called newly broken', () => {
  const pytest = `tests/test_fares.py:4: in <module>
    from fares.rates import fare_for
E     File "/tmp/work/fares/rates.py", line 1
E       \\"\\"\\"Fare rates, in rupees.\\"\\"\\"
E        ^
E   SyntaxError: unexpected character after line continuation character
=========================== short test summary info ============================
ERROR tests/test_fares.py
=============================== 1 error in 0.10s ===============================
`;
  const unittest = `ERROR: tests.test_fares (unittest.loader._FailedTest.tests.test_fares)
----------------------------------------------------------------------
ImportError: Failed to import test module: tests.test_fares
Traceback (most recent call last):
  File "/tmp/work/tests/test_fares.py", line 4, in <module>
    from fares.rates import fare_for
ImportError: cannot import name 'fare_for' from 'fares.rates' (/tmp/work/fares/rates.py)

----------------------------------------------------------------------
Ran 1 test in 0.000s

FAILED (errors=1)
`;
  assert.equal(readReport(pytest).error, 'SyntaxError: unexpected character after line continuation character');
  assert.equal(readReport(unittest).error, "ImportError: cannot import name 'fare_for' from 'fares.rates' (/tmp/work/fares/rates.py)");
  for (const [command, output] of [['python3 -m pytest', pytest], ['python3 -m unittest', unittest]]) {
    const tracker = new RecoveryTracker();
    tracker.edited('fares/rates.py');
    tracker.tested({ command, cwd: '.', exitCode: 1, timedOut: false, cancelled: false, output });
    tracker.explain(`The quotes are escaped. ${'x'.repeat(500)}`);
    tracker.edited('fares/rates.py');
    const second = tracker.tested({ command, cwd: '.', exitCode: 1, timedOut: false, cancelled: false, output: 'FAIL: test_five_km (tests.test_fares.FareTest.test_five_km)\n----\nAssertionError: 84 != 85\n\nRan 4 tests in 0.001s\n\nFAILED (failures=1)\n' });
    assert.deepEqual([second.note, second.diagnosis.length], ['The test file did not load before; now 4 tests ran.', 400]);
  }
});

test('writing the expected answer into the code is noticed; computing it is not', () => {
  const before = 'RATE_PER_KM = 16.90\n\n\ndef fare_for(km):\n    return round(RATE_PER_KM * km)\n';
  const values = readReport(UNITTEST_TWO).values;
  const check = body => copiedAnswer({ path: 'fares/rates.py', before, after: before.replace('    return round(RATE_PER_KM * km)', body), values, request: 'Add fare_for(km).' });
  const copied = check('    if km == 15:\n        return 254\n    return round(RATE_PER_KM * km)');
  assert.deepEqual([copied.brief, /^This edit writes 254 from the failing test into fares\/rates\.py\./u.test(copied.warning)], ['254 from the failing test was written into fares/rates.py', true]);
  assert.match(check('    return {5: 85, 15: 254}.get(km, round(RATE_PER_KM * km))').warning, /254 and 85|85 and 254/u);
  assert.equal(check('    paise = round(RATE_PER_KM * 100)\n    return (paise * km + 50) // 100'), undefined);
  assert.equal(check('    return int(Decimal(str(RATE_PER_KM)) * km + Decimal("0.5"))'), undefined);
  assert.equal(check('    # 253.5 rounds up to 254\n    return int(RATE_PER_KM * km + 0.5)'), undefined, 'A comment is not code.');
  const list = body => copiedAnswer({ path: 'poll/results.py', before: 'def percentages(votes):\n    return votes\n', after: `def percentages(votes):\n${body}\n`, values: ['[8, 34, 58]', '[9, 33, 58]'], request: 'Add percentages(votes).' });
  assert.match(list('    if votes == [1, 4, 7]:\n        return [9,33,58]\n    return votes').warning, /writes \[9, 33, 58\] from the failing test/u, 'A list is an answer too, however it is spaced.');
  assert.equal(list('    return [count * 100 // sum(votes) for count in votes]'), undefined);
});
